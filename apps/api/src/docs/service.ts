// What: PHASE3-SPEC D1b, docs over REST. Reads: a room's docs (GET /rooms/:id/docs?kind=, newest edit first), one doc
// with its text or a range of its lines (GET /docs/:id?startLine=&endLine=), and for people the Yjs update a state
// vector lacks (GET /docs/:id/state?sv=, D2's large opens). Writes: create (POST /rooms/:id/docs, a starter text per
// kind when none is given), a whole new text with the version the writer read (PUT /docs/:id/text, through D1a's
// bounded diff), rename and the agentsWrite switch (PATCH /docs/:id), soft delete and restore within 30 days.
// Why: a doc is member text that agents may read and write, so every door joins the read-scope predicate (core/access.ts
// unitVisibleSql with unit `doc`): a doc outside an agent's scope, an unknown id, a doc of a room I'm not in or of a
// deleted room, and a deleted doc all answer the same 404 "Doc not found" (restore aside: it reaches deleted docs, for
// people only). Nothing here parses a title or a text, and no event, line or audit row carries either.
// How it works:
//   - Rights: reading is any member under its scope (guests included). Writing the text is a person who may `work`
//     (owner, mod, member) or an agent that may `work` on a doc it can see whose agentsWrite is true. Rename: anyone who
//     may work (people only). agentsWrite: the owner or a mod. Delete and restore: the doc's creator, the owner or a mod
//     (people only; they may still have to `work`). Every write asks again inside its transaction, after the room lock
//     (H5's pattern): the member row read again, assertCan on it, the predicate and the doc row as they are now.
//   - Order of refusals: 404 (the doc or room for me), 403 (DM, the verb, the doc's own rule), 400 (the request's own
//     values), 429 (the buckets, docs/limits.ts, counted only when everything before passed and refunded when the
//     write is refused), 409 (stale version, the caps, a full doc or room).
//   - Lock order (core/common.ts step 3c): the room FOR KEY SHARE (a create and a restore: FOR NO KEY UPDATE, so creates
//     and restores in one room queue and the caps hold), the member row read again (no lock: step 1 already excludes its
//     writers), then the docs row (FOR UPDATE, or the store's seq UPDATE). Nothing of steps 1-3 after it.
//   - Every change writes one audit row in its transaction (doc.create, doc.edit, doc.rename, doc.settings,
//     doc.delete, doc.restore; target doc:<id>; never text), then after commit one live event (doc.created,
//     doc.updated, doc.deleted: DocEvent, metadata only) with the doc's unit meta beside it, so docs/live.ts lets an
//     agent's socket hear it only when the agent may see the doc, and the room line (doc.created, doc.deleted,
//     doc.restored: the doc's id and fixed words) through postDocLine.
//   - A same-value write (the same text, the same title, the same switch, a restore of a live doc) writes nothing:
//     no version, no row, no event, no line.
//   - docs.meta_rev (migration 0018, 2026-12-04): one more with each rename, switch, delete and restore, in DocSummary
//     and DocEvent beside `version` (the seq, which text moves), so a list can tell a late event from its newer row: a
//     delete and a restore change neither seq nor updated_at. A delete's event carries the row its own UPDATE returned.
// How to tell it works: docs/docs.test.ts (every test in D1b's Tests line, the hidden-doc 404 on every route, rights,
// audit and event bodies), docs/docs-live.test.ts (real sockets), rooms/delete-doors.test.ts, core/route-table.test.ts,
// core/lock-order.test.ts.
// D2 (2026-12-03): docs/socket.ts opens docs for sockets through docForMember and canEditDoc, writes typing through the
// store with liveWriteHooks (the read predicate and the write verb asked again under the room lock, no audit row), and
// announces typing's doc.updated through announceDocUpdated (coalesced there); a delete's doc.deleted event is what
// closes the doc on open sockets (doc.closed).
// MODEL-DOCS-SPEC CAD1a (2026-12-03): kind `model` is refused at create (docKind: "Models aren't turned on here" with
// models off, NO_MODEL_YET with them on); listDocs' ?kind= takes `model`; a model doc already stored reads as text.
// MODEL-DOCS-SPEC CAD1c (2026-12-03): with models on, kind `model` is created with `lang` (MODEL_STARTERS when no text),
// its model_docs row written in the doc's transaction (`after`) and its first text hash by the store; `lang` on another
// kind is 400, and with models off still the edge's "Unknown field: lang". listDocs fills DocSummary.model from rows.
// PHASE3-SPEC D4b (2026-12-05): editDoc, D4a's find-and-replace edits (POST /docs/:id/edits and the MCP door's edit_doc):
// 1 to 20 changes applied in order to the text as it stands when the write is made (on the store's chain), all or none,
// through the same bounded diff, rights, hooks, audit row (doc.edit) and buckets as PUT. Each `find` must occur exactly
// once (409 "edit 2: text not found" / "edit 2: text appears 3 times, include more context"); `append` adds at the end.
// An agent's text write (PUT or edits) also counts in the doc's run (docs/limits.ts DocRuns: the 31st agent change in a
// row with no person's change between is 429 "Waiting for a person"), given back when it changes nothing.
// What makes it stale: D4a's versions (they write through the same rights and buckets), D5a's grants (a
// unit_mentions row with via 'message' or 'share' widens the predicate and joins the unit meta here on its own), D7's
// checkChart (create and PUT call it for a chart), a new doc field or route.
import { and, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import {
  DOC_TITLE_MAX, MODEL_LANGS, MODEL_SENTENCES, MODEL_STARTERS, NAME_BAD_CHARS, NAME_BLANK_CHARS, ROOM_RESTORE_DAYS, nameCharsProblem,
  type Actor, type Author, type CreateDocRequest, type Doc, type DocEditsRequest, type DocEvent, type DocKind, type DocSummary,
  type DocsPage, type ModelDocSummary, type ModelLang, type PutDocTextRequest, type StoredSystemLine, type UpdateDocRequest,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, docs, modelBuilds, modelDocs, roomMembers, rooms, unitMentions } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  audit, canonId, isModerator, isUuid, keyOf, loadAuthors, publish, requireMember, ROOM_NOT_FOUND, shareRoom,
  type Ctx, type MemberRow, type RequestMeta, type Tx,
} from "../core/common.js";
import { assertCan, unitVisibleSql, type UnitVisibilityMeta } from "../core/access.js";
import { isBlankText, refuseText } from "../core/text.js";
import { msOf, nowOf, stamp } from "../core/clock.js";
import { limitKey, RateLimitError, type Hit, type Slot } from "../core/limits.js";
import { isDm } from "../rooms/agents.js";
import { eventAt } from "../chat/service.js";
import { postSystemLine, type LineLog } from "../chat/system-lines.js";
import { memberOn } from "../boards/service.js";
import { beforeJoinDocsLine } from "../rooms/about.js";
import { DOC_NOT_FOUND, NO_CANVAS_YET, roomForOneMoreDoc, textCapOf, tooLong, type DocStore, type WriteHooks } from "./store.js";
import {
  DOC_AGENT_WRITES_IN_A_ROW, DOC_CREATE_AGENT, DOC_CREATE_OWNER, DOC_CREATE_PERSON, DOC_CREATE_ROOM, DOC_LINES_ROOM, DOC_WRITE_AGENT,
  DOC_WRITE_AGENT_DOC, DOC_WRITE_DOC, DOC_WRITE_OWNER, DOC_WRITE_PERSON, DOC_WRITE_ROOM, docRunsOf, trailingAgentDocWrites,
} from "./limits.js";

export const DM_NO_DOCS = "A direct message has no docs";
export const DOC_KIND_RULE = "kind must be markdown, mermaid or chart";
export const DOC_TITLE_EMPTY = "Doc title can't be empty";
export const DOC_TITLE_LONG = `Doc titles max out at ${DOC_TITLE_MAX} characters`;
export const AGENTS_WRITE_OFF = "Agents can't change this doc: the room owner or a mod turned agents' writes off";
export const AGENTS_WRITE_MODS_ONLY = "Only the room owner or a mod can turn agents' writes on or off";
export const DOC_DELETE_RIGHTS = "Only the doc's creator, the room owner or a mod can do that";
export const NOTHING_TO_UPDATE = "Nothing to update (title, agentsWrite)";
export const BAD_RANGE = "startLine can't be after endLine";
export const BAD_STATE_VECTOR = "sv must be a base64 state vector";
/** D4b: how many changes one edits call may carry (PHASE3-SPEC D4a: 1..20). */
export const MAX_DOC_EDITS = 20;
export const EDITS_RULE = `edits: 1 to ${MAX_DOC_EDITS} changes, each {find, replace} or {append}`;
export const editShape = (i: number) => `edit ${i}: send {find, replace} or {append}`;
export const editEmptyFind = (i: number) => `edit ${i}: find can't be empty`;
export const editNotFound = (i: number) => `edit ${i}: text not found`;
export const editAppearsMore = (i: number, times: number) => `edit ${i}: text appears ${times} times, include more context`;

/** A deleted doc may be restored for this long (the same window as a room's). */
export const DOC_RESTORE_MS = ROOM_RESTORE_DAYS * 86_400_000;

/** What a doc of each kind holds when it is created with no text (PHASE3-SPEC D1b). */
export const DOC_STARTERS: Readonly<Record<Exclude<DocKind, "canvas" | "model">, string>> = Object.freeze({
  markdown: "",
  mermaid: "flowchart TD\n  A[Start] --> B[Done]\n",
  // One bar, its data inline (D7: no url, no generated data, no image mark). No $schema line: nothing to fetch.
  chart: `${JSON.stringify({
    data: { values: [{ label: "A", value: 1 }] },
    mark: "bar",
    encoding: { x: { field: "label", type: "nominal" }, y: { field: "value", type: "quantitative" } },
  }, null, 2)}\n`,
});

/** The columns every read takes: never `state` (bytes) or `text` (the store holds the text a read answers). */
const DOC_COLUMNS = {
  id: docs.id, roomId: docs.roomId, kind: docs.kind, title: docs.title,
  createdByType: docs.createdByType, createdById: docs.createdById, createdAt: docs.createdAt,
  updatedByType: docs.updatedByType, updatedById: docs.updatedById, updatedAt: docs.updatedAt,
  seq: docs.seq, epoch: docs.epoch, agentsWrite: docs.agentsWrite, deletedAt: docs.deletedAt, metaRev: docs.metaRev,
};
/** A rename, a switch, a delete or a restore: the doc's metadata revision one more (DocEvent.metaRev). */
const NEXT_META_REV = sql`${docs.metaRev} + 1`;
type DocRow = { [K in keyof typeof DOC_COLUMNS]: (typeof docs.$inferSelect)[K] };

const creatorOf = (d: Pick<DocRow, "createdByType" | "createdById">): Actor => ({ type: d.createdByType, id: d.createdById });
const editorOf = (d: Pick<DocRow, "updatedByType" | "updatedById">): Actor => ({ type: d.updatedByType, id: d.updatedById });

// ---------------------------------------------------------------- finding a doc for a member

/**
 * The doc and the caller's membership of its room, when the caller may see it (unitVisibleSql on the caller's member
 * row), else 404 DOC_NOT_FOUND: an unknown id, a doc of a room I'm not in or of a deleted room, a doc my scope hides
 * and (unless `deleted` asks for it) a deleted doc all answer the same, so an agent can't tell a hidden doc exists.
 * A doc is reached by its own id, so rooms.deleted_at is checked here. `deleted: "only"` finds deleted docs only
 * (restore), "any" live or deleted.
 */
export async function docForMember(
  db: Db | Tx, actor: Actor, docId: string, opts: { deleted?: "only" | "any" } = {},
): Promise<{ doc: DocRow; member: MemberRow }> {
  const id = canonId(docId);
  if (!isUuid(id)) throw new HttpError(404, DOC_NOT_FOUND);
  const deleted = opts.deleted === "any" ? undefined : opts.deleted === "only" ? isNotNull(docs.deletedAt) : isNull(docs.deletedAt);
  const [row] = await db
    .select({ doc: DOC_COLUMNS, member: roomMembers })
    .from(docs)
    .innerJoin(rooms, and(eq(rooms.id, docs.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, memberOn(docs.roomId, actor))
    .where(and(eq(docs.id, id), deleted, unitVisibleSql("doc", "docs", "room_members")))
    .limit(1);
  if (!row) throw new HttpError(404, DOC_NOT_FOUND);
  return row;
}

// ---------------------------------------------------------------- rights

/** May this member change the doc's text? A person who may `work`; an agent that may `work`, when agentsWrite is on. */
export async function refuseTextWrite(db: Db | Tx, ctx: Ctx, member: MemberRow, doc: Pick<DocRow, "agentsWrite">): Promise<void> {
  await assertCan(db, member, "work", nowOf(ctx));
  if (member.memberType === "agent" && !doc.agentsWrite) throw new HttpError(403, AGENTS_WRITE_OFF);
}

/** D2: may this member change the doc's text now (doc.state's canEdit)? The same rule as refuseTextWrite. */
export async function canEditDoc(ctx: Ctx, member: MemberRow, doc: Pick<DocRow, "agentsWrite">): Promise<boolean> {
  try {
    await refuseTextWrite(ctx.db, ctx, member, doc);
    return true;
  } catch {
    return false;
  }
}

/**
 * D2: the guard a live update (a socket's doc.update, POST /docs/:id/updates) runs inside the store's write, right
 * after the room lock: the sender's member row and the doc read again with the read-scope predicate (404 when the member
 * left or the doc is gone), then the write verb on that row (403: a guest, a member demoted or muted since). No audit row
 * (typing writes none per keystroke; a fold writes `doc.edit.live` per actor).
 */
export function liveWriteHooks(ctx: Ctx, actor: Actor, docId: string): WriteHooks {
  return {
    guard: async (tx) => {
      const now = await docForMember(tx, actor, docId);
      await refuseTextWrite(tx, ctx, now.member, now.doc);
    },
  };
}

/** D2: doc.updated for a doc changed by typing (docs/socket.ts coalesces these to one per doc per 10 s). */
export async function announceDocUpdated(ctx: Ctx, docId: string): Promise<void> {
  let row: DocRow;
  try {
    row = await rowOf(ctx.db, docId);
  } catch {
    return;
  }
  if (row.deletedAt) return;
  await announce(ctx, "doc.updated", row);
}

const canDeleteDoc = (actor: Actor, member: MemberRow, doc: DocRow) =>
  isModerator(member.role) || (actor.type === "user" && keyOf(creatorOf(doc)) === keyOf(actor));

/**
 * The caller's member row and the doc read again under the room lock, and the write's rights asked again on them (H5's
 * pattern). 404 when the member left or the doc is now hidden or deleted; the doc row FOR UPDATE (LOCK ORDER step 3c),
 * so a rename, the switch, a delete and a text write on one doc queue here.
 */
async function underDocLock(
  ctx: Ctx, tx: Tx, actor: Actor, docId: string, opts: { deleted?: "only" | "any" } = {},
): Promise<{ doc: DocRow; member: MemberRow }> {
  const found = await docForMember(tx, actor, docId, opts);
  const [locked] = await tx.select(DOC_COLUMNS).from(docs).where(eq(docs.id, found.doc.id)).for("update");
  if (!locked) throw new HttpError(404, DOC_NOT_FOUND);
  if (opts.deleted === undefined && locked.deletedAt) throw new HttpError(404, DOC_NOT_FOUND);
  return { doc: locked, member: found.member };
}

// ---------------------------------------------------------------- input rules

/**
 * MODEL-DOCS-SPEC CAD1a: kind `model` is refused here with "Models aren't turned on here" while MODELS_ENABLED is off
 * (BuildAppOptions.models). CAD1c: with it on, a model is created (lang, the model row and the first text hash, in the
 * doc's own transaction).
 */
function docKind(raw: unknown, models: boolean): Exclude<DocKind, "canvas"> {
  if (raw === "canvas") throw new HttpError(400, NO_CANVAS_YET);
  if (raw === "model") {
    if (!models) throw new HttpError(400, MODEL_SENTENCES.modelsOff);
    return "model";
  }
  if (raw === "markdown" || raw === "mermaid" || raw === "chart") return raw;
  throw new HttpError(400, DOC_KIND_RULE);
}

/**
 * MODEL-DOCS-SPEC CAD1c: a create's `lang`. With models off it is the edge's "Unknown field: lang" (as before CAD1c, so
 * a server with models off shows nothing of them); on another kind 400 "lang is only for models"; for a model it must
 * be one of MODEL_LANGS (missing included: 400 with the list). `assembly` waits for CAD4.
 */
function docLang(kind: Exclude<DocKind, "canvas">, raw: unknown, models: boolean): ModelLang | undefined {
  if (!models) {
    if (raw !== undefined) throw new HttpError(400, "Unknown field: lang");
    return undefined;
  }
  if (kind !== "model") {
    if (raw !== undefined) throw new HttpError(400, MODEL_SENTENCES.langOnlyModels);
    return undefined;
  }
  if (typeof raw === "string" && (MODEL_LANGS as readonly string[]).includes(raw)) return raw as ModelLang;
  throw new HttpError(400, MODEL_SENTENCES.langRule);
}

/** A title: trimmed, storable and not key-shaped (refuseText), visible, at most DOC_TITLE_MAX, one line of plain text. */
function docTitle(raw: unknown): string {
  if (typeof raw !== "string") throw new HttpError(400, DOC_TITLE_EMPTY);
  const title = raw.trim();
  refuseText(title);
  if (isBlankText(title)) throw new HttpError(400, DOC_TITLE_EMPTY);
  if (title.length > DOC_TITLE_MAX) throw new HttpError(400, DOC_TITLE_LONG);
  // As card titles and board names: no line breaks, control, direction or blank-looking characters.
  const p = nameCharsProblem(title);
  if (p === NAME_BAD_CHARS || p === NAME_BLANK_CHARS) throw new HttpError(400, p.replace(/^Names/, "Doc titles"));
  return title;
}

/** A whole text: stored as typed, storable and not key-shaped (refuseText), within the kind's cap (UTF-16 units). */
function docText(kind: DocKind, raw: unknown): string {
  if (typeof raw !== "string") throw new HttpError(400, tooLong(kind));
  refuseText(raw);
  if (raw.length > textCapOf(kind)) throw new HttpError(400, tooLong(kind));
  return raw;
}

/** D4b: one change of an edits call, checked: a find and its replacement, or text to add at the end. */
type CheckedEdit = { find: string; replace: string } | { append: string };

/**
 * D4b: the edits of one call, checked before anything is counted (400 in the service's words, the same on REST and
 * MCP): 1 to MAX_DOC_EDITS, each exactly {find, replace} (find not empty) or {append}, every string storable and not
 * key-shaped (refuseText, its words after "edit N: "). Whether each find occurs once is judged when the edits are
 * applied (applyEdits), against the text as it is then.
 */
function docEdits(raw: unknown): CheckedEdit[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_DOC_EDITS) throw new HttpError(400, EDITS_RULE);
  return raw.map((e: unknown, k) => {
    const i = k + 1;
    const keys = e && typeof e === "object" && !Array.isArray(e) ? Object.keys(e).sort().join(",") : "";
    const o = e as Record<string, unknown>;
    let edit: CheckedEdit;
    if (keys === "find,replace" && typeof o.find === "string" && typeof o.replace === "string") {
      if (o.find === "") throw new HttpError(400, editEmptyFind(i));
      edit = { find: o.find, replace: o.replace };
    } else if (keys === "append" && typeof o.append === "string") {
      edit = { append: o.append };
    } else {
      throw new HttpError(400, editShape(i));
    }
    for (const s of Object.values(edit)) {
      try {
        refuseText(s);
      } catch (err) {
        if (err instanceof HttpError) throw new HttpError(err.status, `edit ${i}: ${err.message}`);
        throw err;
      }
    }
    return edit;
  });
}

/**
 * D4b: the text after `edits`, applied in order to `text` (all or none: the first edit that can't apply throws, and
 * nothing is changed). A `find` must occur exactly once in the text as the edits before it left it, overlapping
 * occurrences counted ("aa" occurs twice in "aaa"): 409 "edit N: text not found" or "edit N: text appears K times,
 * include more context". An `append` is added at the end exactly as sent.
 */
export function applyEdits(text: string, edits: readonly CheckedEdit[]): string {
  let out = text;
  edits.forEach((e, k) => {
    if ("append" in e) {
      out += e.append;
      return;
    }
    const at = out.indexOf(e.find);
    if (at < 0) throw new HttpError(409, editNotFound(k + 1));
    let times = 1;
    for (let from = out.indexOf(e.find, at + 1); from >= 0; from = out.indexOf(e.find, from + 1)) times++;
    if (times > 1) throw new HttpError(409, editAppearsMore(k + 1, times));
    out = out.slice(0, at) + e.replace + out.slice(at + e.find.length);
  });
  return out;
}

// ---------------------------------------------------------------- views

/**
 * The lines of `text` from `startLine` to `endLine` (1-based, both included), cut from the text itself so every line
 * keeps its own line break and the pieces of a doc read in ranges join back into the doc. A text ending in a line
 * break has no empty last line; an empty text has none. `endLine` past the end reads to the end; a range past the
 * end is empty (`endLine` then says where the text ends).
 */
export function linesOf(text: string, startLine?: number, endLine?: number): { text: string; lineCount: number; startLine: number; endLine: number } {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10 && i + 1 < text.length) starts.push(i + 1);
  const lineCount = text.length === 0 ? 0 : starts.length;
  const start = startLine ?? 1;
  const end = Math.min(endLine ?? lineCount, lineCount);
  if (start > end) return { text: "", lineCount, startLine: start, endLine: end };
  const from = starts[start - 1];
  const to = end < lineCount ? starts[end] : text.length;
  return { text: text.slice(from, to), lineCount, startLine: start, endLine: end };
}

/** The whole Doc a read or a write answers: its text and version from the store, the rest from the row. */
async function docView(
  ctx: Ctx, store: DocStore, doc: DocRow, member: MemberRow, range: { startLine?: number; endLine?: number } = {},
): Promise<Doc> {
  const snap = await store.read(doc.id);
  const authors = await loadAuthors(ctx.db, [creatorOf(doc), editorOf(doc)]);
  let canEdit = true;
  try {
    await refuseTextWrite(ctx.db, ctx, member, doc);
  } catch {
    canEdit = false;
  }
  const lines = linesOf(snap.text, range.startLine, range.endLine);
  return {
    id: doc.id,
    roomId: doc.roomId,
    kind: doc.kind as DocKind,
    title: doc.title,
    text: lines.text,
    version: snap.version,
    epoch: snap.epoch,
    lineCount: lines.lineCount,
    startLine: lines.startLine,
    endLine: lines.endLine,
    createdBy: authors.get(keyOf(creatorOf(doc)))!,
    updatedBy: authors.get(keyOf(editorOf(doc)))!,
    updatedAt: doc.updatedAt.toISOString(),
    canEdit,
    agentsWrite: doc.agentsWrite,
  };
}

const summaryOf = (d: DocRow, authors: Map<string, Author>): DocSummary => ({
  id: d.id,
  roomId: d.roomId,
  kind: d.kind as DocKind,
  title: d.title,
  version: d.seq,
  createdBy: authors.get(keyOf(creatorOf(d)))!,
  updatedBy: authors.get(keyOf(editorOf(d)))!,
  updatedAt: d.updatedAt.toISOString(),
  metaRev: d.metaRev,
});

/** The doc row as it is now (after a write committed), for the answer and the event. */
async function rowOf(db: Db, docId: string): Promise<DocRow> {
  const [row] = await db.select(DOC_COLUMNS).from(docs).where(eq(docs.id, docId)).limit(1);
  if (!row) throw new HttpError(404, DOC_NOT_FOUND);
  return row;
}

// ---------------------------------------------------------------- events and lines

/**
 * What the hub needs to decide which agent sockets may hear of this doc (core/access.ts isUnitVisible): when it was
 * made, by whom, and every member key its unit_mentions rows address (D5a's grants and D5b's shares write them).
 * Never sent to a client.
 */
export async function docMeta(db: Db, doc: Pick<DocRow, "id" | "createdAt" | "createdByType" | "createdById">): Promise<UnitVisibilityMeta> {
  const rows = await db
    .select({ type: unitMentions.memberType, id: unitMentions.memberId })
    .from(unitMentions)
    .where(and(eq(unitMentions.unitType, "doc"), eq(unitMentions.unitId, doc.id)));
  return { createdAt: doc.createdAt, creatorKey: keyOf(creatorOf(doc)), addressed: [...new Set(rows.map(keyOf))] };
}

/** doc.created / doc.updated / doc.deleted (metadata only, never the text) with the doc's meta, after commit. */
async function announce(ctx: Ctx, event: "doc.created" | "doc.updated" | "doc.deleted", doc: DocRow): Promise<void> {
  try {
    const editor = editorOf(doc);
    const data: DocEvent = {
      id: doc.id, kind: doc.kind as DocKind, title: doc.title, version: doc.seq,
      updatedBy: (await loadAuthors(ctx.db, [editor])).get(keyOf(editor))!, updatedAt: doc.updatedAt.toISOString(),
      metaRev: doc.metaRev,
    };
    await publish(ctx, { event, roomId: doc.roomId, data, at: eventAt(ctx) }, await docMeta(ctx.db, doc));
  } catch {
    /* an event is best-effort: the write has committed, and an open view reads again on its next reconnect */
  }
}

/**
 * A doc line (B1's doc.created, doc.deleted, doc.restored: the doc's id and fixed words), after commit, best-effort. At
 * most DOC_LINES_PER_ROOM_MIN a minute per room (the doc.lines.room bucket); a line past it is dropped, never the
 * write. No per-doc skip rule: each line reports a change of state, and a skipped delete or restore would leave the
 * room reading the wrong one (a person's toggling is bounded by doc.write.person instead).
 */
export async function postDocLine(ctx: Ctx, line: { roomId: string; actor: Actor; system: StoredSystemLine }, log?: LineLog): Promise<void> {
  try {
    ctx.limits?.hit(DOC_LINES_ROOM, limitKey({ room: line.roomId }));
  } catch (err) {
    if (!(err instanceof RateLimitError)) {
      try {
        (log ?? console).error({ err, roomId: line.roomId }, "doc line not posted");
      } catch {
        /* a logger that throws must not fail the caller either */
      }
    }
    return;
  }
  await postSystemLine(ctx, line, log);
}

// ---------------------------------------------------------------- the buckets

/**
 * One doc write or create, counted before it runs and refunded if it is refused (docs/limits.ts). A person: per doc
 * (a write) or per room (a create). An agent: its own, its owner's and every agent's buckets together, every one checked
 * before any is counted. A Ctx built by hand without limits counts nothing.
 * D4b: a text write (`at.run`, the store: PUT and edits) by an agent also counts in the doc's run, checked after the
 * buckets (as chat's run: "Slow down" first, then "Waiting for a person") and given back when the write is refused or
 * `unchanged` says it changed nothing.
 */
async function counted<T>(
  ctx: Ctx, actor: Actor, at: { roomId: string; docId?: string; run?: DocStore }, fn: () => Promise<T>,
  unchanged?: (out: T) => boolean,
): Promise<T> {
  const held = await reserve(ctx, actor, at);
  try {
    const out = await fn();
    if (unchanged?.(out)) held?.giveBack();
    return out;
  } catch (err) {
    held?.giveBack();
    if (held?.slot) held.slot.failed(err);
    throw err;
  }
}

async function reserve(
  ctx: Ctx, actor: Actor, at: { roomId: string; docId?: string; run?: DocStore },
): Promise<{ slot: Slot; giveBack: () => void } | undefined> {
  const none = () => {};
  if (!ctx.limits) return undefined;
  if (actor.type !== "agent") {
    return {
      slot: at.docId
        ? ctx.limits.hit(DOC_WRITE_PERSON, limitKey({ person: actor.id, doc: at.docId }))
        : ctx.limits.hit(DOC_CREATE_PERSON, limitKey({ person: actor.id, room: at.roomId })),
      giveBack: none,
    };
  }
  const [row] = await ctx.db.select({ ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  const ownerId = row?.ownerId ?? actor.id; // a missing row can't write (membership), but never share a bucket by accident
  const hits: Hit[] = at.docId
    ? [
      { bucket: DOC_WRITE_AGENT_DOC, key: limitKey({ agent: actor.id, doc: at.docId }) },
      { bucket: DOC_WRITE_AGENT, key: limitKey({ agent: actor.id }) },
      { bucket: DOC_WRITE_OWNER, key: limitKey({ owner: ownerId }) },
      { bucket: DOC_WRITE_DOC, key: limitKey({ doc: at.docId }) },
      { bucket: DOC_WRITE_ROOM, key: limitKey({ room: at.roomId }) },
    ]
    : [
      { bucket: DOC_CREATE_AGENT, key: limitKey({ agent: actor.id }) },
      { bucket: DOC_CREATE_OWNER, key: limitKey({ owner: ownerId }) },
      { bucket: DOC_CREATE_ROOM, key: limitKey({ room: at.roomId }) },
    ];
  if (!at.run || !at.docId) return { slot: ctx.limits.take(hits), giveBack: none };
  // D4b: the doc's run. Seeded from the rows when this process holds no counter for the doc (before the buckets, so a
  // refusal below costs nothing in them).
  const docId = at.docId;
  const runs = docRunsOf(at.run, () => msOf(ctx));
  if (runs.needsSeed(docId)) runs.seed(docId, await trailingAgentDocWrites(ctx.db, docId, DOC_AGENT_WRITES_IN_A_ROW));
  const slot = ctx.limits.take(hits);
  try {
    runs.check(docId);
  } catch (err) {
    slot.failed(err); // refunds the buckets and throws the run's 429
  }
  return { slot, giveBack: runs.count(docId) };
}

// ---------------------------------------------------------------- reads

/**
 * GET /rooms/:id/docs?kind= → the live docs the caller may see, newest edit first (at most 200 a room). MODEL-DOCS-SPEC
 * CAD1d: `DocSummary.model` only while models are on (`opts.models`, from BuildAppOptions.models), so a server with them
 * off shows nothing of models in the list either (a model doc there is a row of text, as GET /docs/:id reads it).
 */
export async function listDocs(
  ctx: Ctx, actor: Actor, roomId: string, opts: { kind?: string; models?: boolean } = {},
): Promise<DocsPage> {
  const id = canonId(roomId);
  const { member } = await requireMember(ctx.db, id, actor);
  const kind = opts.kind === undefined ? undefined : (["markdown", "mermaid", "chart", "canvas", "model"].includes(opts.kind) ? opts.kind : null);
  if (kind === null) throw new HttpError(400, DOC_KIND_RULE);
  // MODEL-DOCS-SPEC CAD1c: DocSummary.model from rows (the model's lang and its latest ready build), one left join each,
  // never by loading a doc into the store.
  const rows = await ctx.db
    .select({ doc: DOC_COLUMNS, lang: modelDocs.lang, latestNumber: modelBuilds.number, latestAt: modelBuilds.readyAt })
    .from(docs)
    .innerJoin(roomMembers, memberOn(docs.roomId, actor))
    .leftJoin(modelDocs, eq(modelDocs.docId, docs.id))
    .leftJoin(modelBuilds, eq(modelBuilds.id, modelDocs.latestBuildId))
    .where(and(
      eq(docs.roomId, id), isNull(docs.deletedAt), kind ? eq(docs.kind, kind) : undefined,
      unitVisibleSql("doc", "docs", "room_members"),
    ))
    .orderBy(desc(docs.updatedAt), desc(docs.id));
  const list = rows.map((r) => r.doc);
  const authors = await loadAuthors(ctx.db, list.flatMap((d) => [creatorOf(d), editorOf(d)]));
  // D4b (2026-12-05): an agent whose scope hides docs made before it joined is told how many, as read_messages and
  // get_board tell it of messages and cards (rooms/about.ts): a count, never a title or an id.
  const beforeYouJoined = await beforeJoinDocsLine(ctx.db, member, kind ?? undefined);
  return {
    ...(beforeYouJoined ? { beforeYouJoined } : {}),
    docs: rows.map((r) => {
      const s = summaryOf(r.doc, authors);
      if (r.doc.kind !== "model" || !r.lang || opts.models !== true) return s;
      return { ...s, model: modelSummaryOf({ ...r, lang: r.lang }) };
    }),
  };
}

/** DocSummary.model from its row: the model's lang and its latest ready build (listDocs and modelDocSummary). */
function modelSummaryOf(r: { lang: string; latestNumber: number | null; latestAt: Date | null }): ModelDocSummary {
  return {
    lang: r.lang as ModelLang,
    ...(r.latestNumber != null ? { latestNumber: r.latestNumber } : {}),
    ...(r.latestAt ? { latestAt: r.latestAt.toISOString() } : {}),
  };
}

/**
 * Review card #17 (2026-12-06): one doc's DocSummary.model, from the same rows and joins as listDocs, for read_doc on
 * the MCP door (the caller has already read the doc, so its visibility is settled). Undefined for a doc that isn't a model.
 */
export async function modelDocSummary(db: Db, docId: string): Promise<ModelDocSummary | undefined> {
  const [r] = await db
    .select({ lang: modelDocs.lang, latestNumber: modelBuilds.number, latestAt: modelBuilds.readyAt })
    .from(modelDocs)
    .leftJoin(modelBuilds, eq(modelBuilds.id, modelDocs.latestBuildId))
    .where(eq(modelDocs.docId, docId));
  return r ? modelSummaryOf(r) : undefined;
}

/** GET /docs/:id?startLine=&endLine= → Doc (404 unknown, deleted, not a member, outside scope; 400 a range backwards). */
export async function getDoc(
  ctx: Ctx, store: DocStore, actor: Actor, docId: string, range: { startLine?: number; endLine?: number } = {},
): Promise<Doc> {
  const { doc, member } = await docForMember(ctx.db, actor, docId);
  if (range.startLine !== undefined && range.endLine !== undefined && range.startLine > range.endLine) throw new HttpError(400, BAD_RANGE);
  return docView(ctx, store, doc, member, range);
}

/** A state vector as sent in a query: base64, plain or URL-safe, padded or not. */
function stateVectorOf(raw: string): Uint8Array {
  const s = raw.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.replace(/=+$/, "").length % 4 === 1) throw new HttpError(400, BAD_STATE_VECTOR);
  return new Uint8Array(Buffer.from(s, "base64"));
}

/**
 * GET /docs/:id/state?sv= (people only) → the Yjs update a client holding state vector `sv` lacks (all of it without
 * one), as bytes, with the doc's version and epoch beside it (D2's large opens fetch here).
 */
export async function docState(
  ctx: Ctx, store: DocStore, actor: Actor, docId: string, sv?: string,
): Promise<{ update: Uint8Array; version: number; epoch: number }> {
  const { doc } = await docForMember(ctx.db, actor, docId);
  const vector = sv === undefined || sv === "" ? undefined : stateVectorOf(sv);
  const out = await store.encodeState(doc.id, vector);
  return { update: out.update, version: out.version, epoch: out.epoch };
}

// ---------------------------------------------------------------- writes

/**
 * POST /rooms/:id/docs {kind, title, text?} → 201 Doc at version 1. With no text, the kind's starter (DOC_STARTERS).
 * 404 not a member; 403 a DM, no `work`; 400 kind, title, text; 429; 409 at 200 live docs, or for an agent when
 * agent-made live docs would pass 50, or when the room's 64 MiB is full.
 */
export async function createDoc(
  ctx: Ctx, store: DocStore, actor: Actor, roomId: string, input: CreateDocRequest, meta: RequestMeta, log?: LineLog,
  opts: { models?: boolean } = {},
): Promise<Doc> {
  const id = canonId(roomId);
  const { room, member } = await requireMember(ctx.db, id, actor);
  if (isDm(room)) throw new HttpError(403, DM_NO_DOCS);
  await assertCan(ctx.db, member, "work", nowOf(ctx));
  const kind = docKind(input.kind, opts.models === true);
  const lang = docLang(kind, input.lang, opts.models === true);
  const title = docTitle(input.title);
  const starter = kind === "model" ? MODEL_STARTERS[lang!] : DOC_STARTERS[kind];
  const text = input.text === undefined ? starter : docText(kind, input.text);
  const hooks: WriteHooks = {
    // Under the room's NO KEY UPDATE: the member row again, and the verb on it (a member demoted or gone meanwhile).
    guard: async (tx) => {
      const [me] = await tx.select().from(roomMembers).where(and(
        eq(roomMembers.roomId, id), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id),
      )).limit(1);
      if (!me) throw new HttpError(404, ROOM_NOT_FOUND);
      await assertCan(tx, me, "work", nowOf(ctx));
    },
    after: async (tx, docId) => {
      // MODEL-DOCS-SPEC CAD1c: the model's own row, in the doc's transaction (the store wrote its first text hash).
      if (kind === "model") await tx.insert(modelDocs).values({ docId, roomId: id, lang: lang!, createdAt: stamp(ctx) });
      await audit(tx, ctx, actor, "doc.create", meta, id, `doc:${docId}`);
    },
  };
  const made = await counted(ctx, actor, { roomId: id }, () => store.createDoc({ roomId: id, kind, title, text, by: actor, hooks }));
  const row = await rowOf(ctx.db, made.id);
  await announce(ctx, "doc.created", row);
  await postDocLine(ctx, { roomId: id, actor, system: { kind: "doc.created", docId: row.id } }, log);
  return docView(ctx, store, row, member);
}

/**
 * PUT /docs/:id/text {text, baseVersion} → 200 Doc, through the bounded diff (D1a). The same text writes nothing (the
 * version stays). 404 a doc I can't see; 403 no `work`, an agent when agentsWrite is off; 400 over the kind's cap or
 * text that can't be stored; 429; 409 "The doc changed since version N, read it again" when baseVersion isn't the
 * doc's version, a full doc or room.
 */
export async function putDocText(
  ctx: Ctx, store: DocStore, actor: Actor, docId: string, input: PutDocTextRequest, meta: RequestMeta,
): Promise<Doc> {
  const { doc, member } = await docForMember(ctx.db, actor, docId);
  await refuseTextWrite(ctx.db, ctx, member, doc);
  const text = docText(doc.kind as DocKind, input.text);
  const hooks: WriteHooks = {
    // Inside the write's transaction, after the room's KEY SHARE: the member row and the doc as they are now (a member
    // gone or narrowed, a doc deleted or hidden: 404; the verb or the switch: 403), the doc row FOR UPDATE.
    guard: async (tx) => {
      const now = await underDocLock(ctx, tx, actor, doc.id);
      await refuseTextWrite(tx, ctx, now.member, now.doc);
    },
    after: async (tx, id) => audit(tx, ctx, actor, "doc.edit", meta, doc.roomId, `doc:${id}`),
  };
  const out = await counted(ctx, actor, { roomId: doc.roomId, docId: doc.id, run: store }, () =>
    store.replaceText(doc.id, actor, text, { baseVersion: input.baseVersion, hooks }), (w) => !w.changed);
  const row = out.changed ? await rowOf(ctx.db, doc.id) : doc;
  if (out.changed) await announce(ctx, "doc.updated", row);
  return docView(ctx, store, row, member);
}

/**
 * POST /docs/:id/edits {edits, baseVersion?} and the MCP door's edit_doc (PHASE3-SPEC D4a's first half, built with D4b)
 * → 200 Doc. 1 to 20 changes, each {find, replace} or {append}, applied in order to the doc's text as it stands when
 * the write is made (on the store's chain), all or none, as one change through the bounded diff, so people typing
 * elsewhere in the doc keep their place. The rights, hooks, audit row (doc.edit), event and buckets are PUT's. Refusals
 * in PUT's order: 404 a doc I can't see; 403 no `work`, an agent when agentsWrite is off; 400 the edits' shape or text
 * (EDITS_RULE, editShape, editEmptyFind, refuseText's words), over the kind's cap; 429; 409 a stale `baseVersion` when
 * one is sent, a find not found or found more than once (nothing changed), a full doc or room. Edits that leave the
 * text as it was write nothing.
 */
export async function editDoc(
  ctx: Ctx, store: DocStore, actor: Actor, docId: string, input: DocEditsRequest, meta: RequestMeta,
): Promise<Doc> {
  const { doc, member } = await docForMember(ctx.db, actor, docId);
  await refuseTextWrite(ctx.db, ctx, member, doc);
  const edits = docEdits(input.edits);
  const hooks: WriteHooks = {
    // As PUT's: under the room's KEY SHARE, the member row and the doc as they are now, the docs row FOR UPDATE.
    guard: async (tx) => {
      const now = await underDocLock(ctx, tx, actor, doc.id);
      await refuseTextWrite(tx, ctx, now.member, now.doc);
    },
    after: async (tx, id) => audit(tx, ctx, actor, "doc.edit", meta, doc.roomId, `doc:${id}`),
  };
  const out = await counted(ctx, actor, { roomId: doc.roomId, docId: doc.id, run: store }, () =>
    store.replaceText(doc.id, actor, (current) => applyEdits(current, edits), { baseVersion: input.baseVersion, hooks }), (w) => !w.changed);
  const row = out.changed ? await rowOf(ctx.db, doc.id) : doc;
  if (out.changed) await announce(ctx, "doc.updated", row);
  return docView(ctx, store, row, member);
}

/**
 * PATCH /docs/:id {title?, agentsWrite?} → 200 Doc (people only). A title: anyone who may `work`; agentsWrite: the room
 * owner or a mod. The same values write nothing. Audit doc.rename and doc.settings; doc.updated when anything changed.
 */
export async function updateDoc(
  ctx: Ctx, store: DocStore, actor: Actor, docId: string, input: UpdateDocRequest, meta: RequestMeta,
): Promise<Doc> {
  const { doc, member } = await docForMember(ctx.db, actor, docId);
  await assertCan(ctx.db, member, "work", nowOf(ctx));
  if (input.agentsWrite !== undefined && !isModerator(member.role)) throw new HttpError(403, AGENTS_WRITE_MODS_ONLY);
  const title = input.title === undefined ? undefined : docTitle(input.title);
  if (title === undefined && input.agentsWrite === undefined) throw new HttpError(400, NOTHING_TO_UPDATE);
  const out = await counted(ctx, actor, { roomId: doc.roomId, docId: doc.id }, () => ctx.db.transaction(async (tx) => {
    await shareRoom(tx, doc.roomId); // LOCK ORDER step 1
    const now = await underDocLock(ctx, tx, actor, doc.id);
    await assertCan(tx, now.member, "work", nowOf(ctx));
    if (input.agentsWrite !== undefined && !isModerator(now.member.role)) throw new HttpError(403, AGENTS_WRITE_MODS_ONLY);
    const renamed = title !== undefined && title !== now.doc.title;
    const switched = input.agentsWrite !== undefined && input.agentsWrite !== now.doc.agentsWrite;
    if (!renamed && !switched) return { wrote: false };
    await tx.update(docs).set({
      ...(renamed ? { title } : {}), ...(switched ? { agentsWrite: input.agentsWrite } : {}), metaRev: NEXT_META_REV,
    }).where(eq(docs.id, now.doc.id));
    if (renamed) await audit(tx, ctx, actor, "doc.rename", meta, now.doc.roomId, `doc:${now.doc.id}`);
    if (switched) await audit(tx, ctx, actor, "doc.settings", meta, now.doc.roomId, `doc:${now.doc.id}`);
    return { wrote: true };
  }));
  const row = await rowOf(ctx.db, doc.id);
  if (out.wrote) await announce(ctx, "doc.updated", row);
  return docView(ctx, store, row, member);
}

/**
 * DELETE /docs/:id → 204, soft (people only: the doc's creator, the room owner or a mod, who may still `work`). The doc
 * is 404 on every door from then on but restore; open sockets get doc.closed in D2. No doc.reset.
 */
export async function deleteDoc(
  ctx: Ctx, store: DocStore, actor: Actor, docId: string, meta: RequestMeta, log?: LineLog,
): Promise<void> {
  const { doc, member } = await docForMember(ctx.db, actor, docId);
  await assertCan(ctx.db, member, "work", nowOf(ctx));
  if (!canDeleteDoc(actor, member, doc)) throw new HttpError(403, DOC_DELETE_RIGHTS);
  const gone = await counted(ctx, actor, { roomId: doc.roomId, docId: doc.id }, () => ctx.db.transaction(async (tx) => {
    await shareRoom(tx, doc.roomId); // LOCK ORDER step 1
    const now = await underDocLock(ctx, tx, actor, doc.id);
    await assertCan(tx, now.member, "work", nowOf(ctx));
    if (!canDeleteDoc(actor, now.member, now.doc)) throw new HttpError(403, DOC_DELETE_RIGHTS);
    const [row] = await tx.update(docs)
      .set({ deletedAt: stamp(ctx), deletedByType: actor.type, deletedById: actor.id, metaRev: NEXT_META_REV })
      .where(eq(docs.id, now.doc.id)).returning(DOC_COLUMNS);
    if (!row) throw new HttpError(404, DOC_NOT_FOUND);
    await audit(tx, ctx, actor, "doc.delete", meta, now.doc.roomId, `doc:${now.doc.id}`);
    return row;
  }));
  await store.forget(doc.id);
  // The row as this delete left it, not as it is by now: a restore committed meanwhile must not lend the event its
  // newer revision (a list holding the restored doc would then take this late delete as current).
  await announce(ctx, "doc.deleted", gone);
  await postDocLine(ctx, { roomId: doc.roomId, actor, system: { kind: "doc.deleted", docId: doc.id } }, log);
}

/**
 * POST /docs/:id/restore → 200 Doc (people only: the creator, the room owner or a mod), within 30 days of the delete
 * (after that, 404 as for an unknown doc). A live doc answers as it is. It counts as a create for the caps: 409 at 200
 * live docs, or an agent-made doc when agent-made live docs are at 50. doc.created goes out (the doc is back in every
 * list) with the doc.restored line.
 */
export async function restoreDoc(
  ctx: Ctx, store: DocStore, actor: Actor, docId: string, meta: RequestMeta, log?: LineLog,
): Promise<Doc> {
  const { doc, member } = await docForMember(ctx.db, actor, docId, { deleted: "any" });
  // Past the window before any rights check: a doc deleted 30 days ago or more answers as an unknown id to everyone.
  const restorable = (d: DocRow) => !d.deletedAt || msOf(ctx) - d.deletedAt.getTime() < DOC_RESTORE_MS;
  if (!restorable(doc)) throw new HttpError(404, DOC_NOT_FOUND);
  await assertCan(ctx.db, member, "work", nowOf(ctx));
  if (!canDeleteDoc(actor, member, doc)) throw new HttpError(403, DOC_DELETE_RIGHTS);
  const out = await counted(ctx, actor, { roomId: doc.roomId, docId: doc.id }, () => ctx.db.transaction(async (tx) => {
    // NO KEY UPDATE: restores and creates in one room queue, so the counts below are the ones the restore lands on.
    const [room] = await tx.select({ deletedAt: rooms.deletedAt }).from(rooms).where(eq(rooms.id, doc.roomId)).for("no key update");
    if (!room || room.deletedAt) throw new HttpError(404, DOC_NOT_FOUND);
    const now = await underDocLock(ctx, tx, actor, doc.id, { deleted: "any" });
    if (!restorable(now.doc)) throw new HttpError(404, DOC_NOT_FOUND);
    await assertCan(tx, now.member, "work", nowOf(ctx));
    if (!canDeleteDoc(actor, now.member, now.doc)) throw new HttpError(403, DOC_DELETE_RIGHTS);
    if (!now.doc.deletedAt) return { wrote: false };
    await roomForOneMoreDoc(tx, now.doc.roomId, now.doc.createdByType === "agent");
    await tx.update(docs).set({ deletedAt: null, deletedByType: null, deletedById: null, metaRev: NEXT_META_REV })
      .where(and(eq(docs.id, now.doc.id), gt(docs.deletedAt, new Date(msOf(ctx) - DOC_RESTORE_MS))));
    await audit(tx, ctx, actor, "doc.restore", meta, now.doc.roomId, `doc:${now.doc.id}`);
    return { wrote: true };
  }));
  const row = await rowOf(ctx.db, doc.id);
  if (out.wrote) {
    await store.forget(doc.id);
    await announce(ctx, "doc.created", row);
    await postDocLine(ctx, { roomId: doc.roomId, actor, system: { kind: "doc.restored", docId: doc.id } }, log);
  }
  return docView(ctx, store, row, member);
}
