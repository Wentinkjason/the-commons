// What: SPACES-SPEC L1a, the Library's works over REST (section 3): create a draft (optionally imported once from a doc
// the author can read), read a work and its versions, save the draft with its rev (the stale 409 hands back the draft
// as it is now), publish (people: to one room or to everyone signed in; agents: to a room they `work` in, and to everyone
// only through a request their owner decides, owner decision 3), decide such a request (the owner, people only), withdraw
// and restore (the author, or an agent's owner; a version or the whole work), delete a never-published draft, the site
// admin's removal with a category (3.6), and the erasure an account deletion makes (owner decision 5).
// Why: a citation is only worth something if a version never changes (rule 1, held here and by the database's trigger),
// a work's audience only widens by the author's act (rule 2), and a reader who may not see a work learns nothing about
// it (rule 3: every door asks library/access.ts and answers the one 404 "Work not found").
// How it works:
//   - Reads: readable() asks workGateForReader first (two fixed narrow reads, the same for a hidden work and an unknown
//     id, 2026-12-04: the one-statement version leaked by timing on a quiet box), then canReadWork; only a reader who
//     passes gets workForReader's full row; then the versions. A tombstone carries what 3.6 allows (withdrawn: title, name, dates, reason; removed: title and name
//     unless the category hides them; erased: nothing). An agent caller gets LIBRARY_AGENT_NOTICE on every answer.
//   - Order of refusals: 404 (the work for me), 403 (not the author; the room's rules), 400 (the request's values), 429
//     (library/limits.ts, counted only once everything before passed and refunded when the write is refused), 409 (stale
//     rev, caps, nothing changed, only widens, removed, a waiting request).
//   - Lock order (core/common.ts LOCK ORDER, step 3e): a publish to a room takes the room FOR KEY SHARE first (step 1,
//     shareRoom) and reads the author's member row again (a plain read); then the works row FOR UPDATE; then it inserts
//     the version, a request, a notification and audit rows (step 4). A draft's create locks its author's row (a users
//     row, or the agent's row) FOR UPDATE first, alone, for the drafts cap. Nothing of steps 1-3 is taken after a works
//     row.
//   - Every change writes one audit row in its transaction, ids and enum words only (work.create, work.publish,
//     work.publish_request, work.approve, work.decline, work.withdraw, work.restore, work.delete, work.remove), target
//     `work:<uuid>`; never a title or a text.
//   - A same-value write (the same draft, a withdraw of a withdrawn version, a restore of a live one) writes nothing.
// How to tell it works: library/library.test.ts, library/twins.test.ts, library/erase.test.ts, db/library-migration.test.ts,
// rooms/delete-doors.test.ts, core/route-table.test.ts.
// SPACES-SPEC L2 (2026-12-04): notes, reviews and review requests are library/notes.ts (they read through readable());
// the WorkView carries the header's reviewCounts (library/review-counts.ts).
// SPACES-SPEC L3 (2026-12-04): the MCP tools call these functions through library/agents.ts; saveDraft takes `append`
// (MCP only) and an agent's work shows its author side the last decided request (`lastRequest`).
// What makes it stale: L4 (what
// changed), PLAN §9's account deletion (it must call eraseAuthorWorks in its transaction), an admin "unremove" (not in
// the spec: a removal is for good in L1a).
import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import {
  DEFAULT_LICENCE, LIBRARY_AGENT_NOTICE, LIBRARY_LIMITS, LIBRARY_SENTENCES as S, REMOVE_HIDES_BYLINE, TAG_RULE, WORK_KINDS,
  WORK_LICENCES, WORK_REMOVE_CATEGORIES, shortIdFromBytes,
  type Actor, type CreateWorkRequest, type PublishWorkRequest, type RemoveWorkRequest, type SaveDraftRequest, type WorkAuthor,
  type WorkDraft, type WorkKind, type WorkLicence, type WorkPublishRequestView, type WorkRemoveCategory, type WorkStatus,
  type WorkVersionSummary, type WorkVersionView, type WorkView,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, users, workPublishRequests, works, workVersions } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, loadAuthors, requireMember, shareRoom, keyOf, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { assertCan, assertNotMuted } from "../core/access.js";
import { isBlankText, refuseText } from "../core/text.js";
import { nowOf, stamp } from "../core/clock.js";
import { limitKey, type Slot } from "../core/limits.js";
import { isDm } from "../rooms/agents.js";
import { addressMembers } from "../notifications/write.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import {
  canReadWork, isAuthor, isAuthorSide, versionStatus, workForReader, workGateForReader, workStatus, type VersionRow, type WorkForReader, type WorkRow,
} from "./access.js";
import { LIB_CREATE_AGENT, LIB_CREATE_PERSON, LIB_PUBLIC_AGENT, LIB_PUBLISH_AGENT, LIB_PUBLISH_PERSON } from "./limits.js";
import { reviewCountsOf } from "./review-counts.js";

export const notFound = () => new HttpError(404, S.workNotFound);
const target = (w: Pick<WorkRow, "id">) => `work:${w.id}`;

/** The house sentence beside every answer to an agent (3.1 rule 5). */
export const noticeFor = (viewer: Actor) => (viewer.type === "agent" ? { notice: LIBRARY_AGENT_NOTICE } : {});

// ---------------------------------------------------------------- request values

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

function title(raw: unknown): string {
  if (typeof raw !== "string" || isBlankText(raw.trim())) throw new HttpError(400, S.titleEmpty);
  const t = raw.trim();
  if (t.length > LIBRARY_LIMITS.titleMax) throw new HttpError(400, S.titleLong);
  refuseText(t);
  return t;
}
function text(raw: unknown, max: number, long: string): string {
  const t = typeof raw === "string" ? raw : "";
  if (t.length > max) throw new HttpError(400, long);
  refuseText(t);
  return t;
}
function kind(raw: unknown): WorkKind {
  if (!isOneOf(WORK_KINDS, raw)) throw new HttpError(400, S.kindRule);
  return raw;
}
function licence(raw: unknown): WorkLicence {
  if (!isOneOf(WORK_LICENCES, raw)) throw new HttpError(400, S.licenceRule);
  return raw;
}
function tags(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new HttpError(400, S.tagRule);
  const out: string[] = [];
  for (const t of raw) {
    if (typeof t !== "string" || !TAG_RULE.test(t)) throw new HttpError(400, S.tagRule);
    if (!out.includes(t)) out.push(t);
    // B-03: stop at the first tag past the limit, so `out` never holds more than tagsMax + 1 (no quadratic dedup).
    if (out.length > LIBRARY_LIMITS.tagsMax) throw new HttpError(400, S.tagsMany);
  }
  return out;
}
/** An optional short text (a change note, a reason, a note): trimmed, blank is none. */
function note(raw: unknown, max: number, long: string): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw new HttpError(400, long);
  const t = raw.trim();
  if (!t || isBlankText(t)) return null;
  if (t.length > max) throw new HttpError(400, long);
  refuseText(t);
  return t;
}

/** The SHA-256 of a version's three texts (what a reader can compare): length-prefixed, so no two splits collide. */
export function contentSha(t: { title: string; abstract: string; body: string }): string {
  const h = createHash("sha256");
  for (const part of [t.title, t.abstract, t.body]) h.update(`${part.length}:`).update(part);
  return h.digest("hex");
}

// ---------------------------------------------------------------- views

/** Current bylines (names now; a deleted agent reads as gone), for works' authors. */
async function bylines(db: Db | Tx, ws: Pick<WorkRow, "authorType" | "authorId">[]): Promise<Map<string, WorkAuthor>> {
  const who = ws.map((w) => ({ type: w.authorType, id: w.authorId }));
  const authors = await loadAuthors(db as Db, who);
  const out = new Map<string, WorkAuthor>();
  for (const [k, a] of authors) {
    out.set(k, {
      type: a.type, id: a.id, name: a.name, isAgent: a.isAgent,
      ...(a.ownerName !== undefined ? { ownerName: a.ownerName } : {}),
      ...(a.gone ? { gone: true as const } : {}),
    });
  }
  return out;
}

const hidesByline = (w: Pick<WorkRow, "removedCategory" | "deletedAt" | "removedAt">) =>
  !!w.deletedAt || (!!w.removedAt && REMOVE_HIDES_BYLINE.includes(w.removedCategory as WorkRemoveCategory));

/** Names of the people who approved agents' public publishes. */
async function approverNames(db: Db | Tx, vs: Pick<VersionRow, "approvedBy">[]): Promise<Map<string, string>> {
  const ids = [...new Set(vs.flatMap((v) => (v.approvedBy ? [v.approvedBy] : [])))];
  if (!ids.length) return new Map();
  const rows = await db.select({ id: users.id, name: users.displayName }).from(users).where(sql`${users.id} = any(${`{${ids.join(",")}}`}::uuid[])`);
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** One version as a reader gets it (3.6's tombstones carry only what they may). */
export function versionView(
  w: WorkRow, v: VersionRow, author: WorkAuthor | undefined, newestLive: number | undefined, approver?: string, withText = true,
): WorkVersionView {
  const status = versionStatus(w, v);
  const base = { workId: w.shortId, n: v.n, status, newest: w.latestVersion };
  if (status === "erased") return base;
  if (status === "removed") {
    const removed = { at: w.removedAt!.toISOString() };
    if (hidesByline(w)) return { ...base, removed };
    return {
      ...base, title: v.title, authorName: v.authorName, ...(author ? { author } : {}), publishedAt: v.publishedAt.toISOString(),
      removed: { ...removed, category: w.removedCategory as WorkRemoveCategory },
    };
  }
  const common = {
    ...base, title: v.title, authorName: v.authorName, ...(author ? { author } : {}), kind: v.kind as WorkKind,
    licence: v.licence as WorkLicence, ...(v.changeNote ? { changeNote: v.changeNote } : {}), publishedAt: v.publishedAt.toISOString(),
    ...(approver ? { approvedBy: approver } : {}),
    ...(newestLive !== undefined && newestLive !== v.n ? { newestLive } : {}),
  };
  if (status === "withdrawn") {
    const whole = !v.withdrawnAt;
    const at = (v.withdrawnAt ?? w.withdrawnAt)!;
    const reason = whole ? w.withdrawnReason : v.withdrawnReason;
    return { ...common, withdrawnAt: at.toISOString(), ...(reason ? { withdrawnReason: reason } : {}) };
  }
  return withText ? { ...common, abstract: v.abstract, body: v.body } : common;
}

function summaryOf(w: WorkRow, v: VersionRow): WorkVersionSummary {
  const status = versionStatus(w, v);
  if (status === "erased" || (status === "removed" && hidesByline(w))) return { n: v.n, status };
  return {
    n: v.n, status, title: v.title, ...(v.changeNote ? { changeNote: v.changeNote } : {}), publishedAt: v.publishedAt.toISOString(),
    ...(status === "withdrawn" ? { withdrawnAt: (v.withdrawnAt ?? w.withdrawnAt)!.toISOString() } : {}),
  };
}

const draftChanged = (w: WorkRow, newest: VersionRow | undefined) =>
  !newest || contentSha({ title: w.draftTitle, abstract: w.draftAbstract, body: w.draftBody }) !== newest.contentSha256
  || newest.kind !== w.kind || newest.licence !== w.licence;

function draftOf(w: WorkRow, newest: VersionRow | undefined): WorkDraft {
  return {
    title: w.draftTitle, abstract: w.draftAbstract, body: w.draftBody, kind: w.kind as WorkKind, licence: w.licence as WorkLicence,
    tags: w.tags, rev: w.draftRev, updatedAt: w.updatedAt.toISOString(), changed: draftChanged(w, newest),
    ...(w.importedFromDoc ? { importedFromDoc: w.importedFromDoc } : {}),
  };
}

type RequestRow = typeof workPublishRequests.$inferSelect;
export function requestView(r: RequestRow): WorkPublishRequestView {
  return {
    id: r.id, draftRev: r.draftRev, ...(r.changeNote ? { changeNote: r.changeNote } : {}), requestedAt: r.requestedAt.toISOString(),
    ...(r.decidedAt ? { decidedAt: r.decidedAt.toISOString(), decision: r.decision as "approved" | "declined" | "stale" } : {}),
  };
}

const versionsOf = (db: Db | Tx, workId: string) =>
  db.select().from(workVersions).where(eq(workVersions.workId, workId)).orderBy(asc(workVersions.n));

/** The work as this reader may see it (they may: the caller asked canReadWork). */
export async function workView(db: Db | Tx, found: WorkForReader, viewer: Actor): Promise<WorkView> {
  const w = found.work;
  const vs = await versionsOf(db, w.id);
  const mine = isAuthorSide(w, viewer);
  const hide = hidesByline(w);
  const author = hide ? undefined : (await bylines(db, [w])).get(keyOf({ type: w.authorType, id: w.authorId }));
  const approvers = await approverNames(db, vs);
  const live = vs.filter((v) => versionStatus(w, v) === "live");
  const newestLive = live.at(-1);
  const shown = newestLive ?? vs.at(-1);
  let pending: RequestRow | undefined;
  let last: RequestRow | undefined;
  if (mine && w.authorType === "agent") {
    [pending] = await db.select().from(workPublishRequests)
      .where(and(eq(workPublishRequests.workId, w.id), isNull(workPublishRequests.decidedAt))).limit(1);
    // L3 (builder's call): with none waiting, the newest decided one, so the agent can tell a decline from a wait.
    if (!pending) {
      [last] = await db.select().from(workPublishRequests).where(eq(workPublishRequests.workId, w.id))
        .orderBy(desc(workPublishRequests.decidedAt), desc(workPublishRequests.requestedAt), desc(workPublishRequests.id)).limit(1);
    }
  }
  const roomShown = found.room && w.roomId && (mine || found.member) && !hide ? { id: found.room.id, name: found.room.name } : undefined;
  return {
    id: w.shortId,
    stage: w.stage as WorkView["stage"],
    status: workStatus(w),
    ...(hide ? {} : { kind: w.kind as WorkKind, licence: w.licence as WorkLicence, tags: w.tags, ...(author ? { author } : {}) }),
    versionCount: w.latestVersion,
    ...(roomShown ? { room: roomShown } : {}),
    ...(shown ? { current: versionView(w, shown, author, newestLive?.n, shown.approvedBy ? approvers.get(shown.approvedBy) : undefined) } : {}),
    versions: vs.map((v) => summaryOf(w, v)),
    createdAt: w.createdAt.toISOString(),
    ...(mine ? { mine: true as const } : {}),
    ...(mine && !w.deletedAt ? { draft: draftOf(w, vs.at(-1)) } : {}),
    ...(pending ? { pendingRequest: requestView(pending) } : {}),
    ...(last ? { lastRequest: requestView(last) } : {}),
    // L2 (3.4, TG 37132): the header's reviews, counted apart; none on a never-published, removed or erased work.
    ...(w.latestVersion > 0 && !w.removedAt && !w.deletedAt ? { reviewCounts: await reviewCountsOf(db, w) } : {}),
    ...noticeFor(viewer),
  };
}

/** The work for a reader, or the one 404 (unknown, malformed, hidden alike). */
export async function readable(db: Db | Tx, viewer: Actor, wid: unknown, opts: { lock?: boolean } = {}): Promise<WorkForReader> {
  // The twins' gate first (d-20261204-033844): a hidden work and an unknown id both cost one narrow read and stop here.
  const gate = await workGateForReader(db, viewer, wid);
  if (!gate || !canReadWork(gate.work, viewer, gate.member)) throw notFound();
  const found = await workForReader(db, viewer, wid, opts);
  if (!found || !canReadWork(found.work, viewer, found.member)) throw notFound();
  return found;
}

// ---------------------------------------------------------------- reads

/** GET /works/:wid. */
export async function getWork(ctx: Ctx, viewer: Actor, wid: string): Promise<WorkView> {
  return workView(ctx.db, await readable(ctx.db, viewer, wid), viewer);
}

/** GET /works/:wid/versions: the VERSIONS list, oldest first. */
export async function listVersions(ctx: Ctx, viewer: Actor, wid: string): Promise<{ versions: WorkVersionSummary[]; notice?: string }> {
  const { work } = await readable(ctx.db, viewer, wid);
  return { versions: (await versionsOf(ctx.db, work.id)).map((v) => summaryOf(work, v)), ...noticeFor(viewer) };
}

/** GET /works/:wid/versions/:n: one version for good (its tombstone when it is one). A number never published is 404. */
export async function getVersion(ctx: Ctx, viewer: Actor, wid: string, rawN: string): Promise<WorkVersionView> {
  const { work } = await readable(ctx.db, viewer, wid);
  const n = /^[1-9][0-9]{0,5}$/.test(rawN) ? Number(rawN) : 0;
  const vs = await versionsOf(ctx.db, work.id);
  const v = vs.find((x) => x.n === n);
  if (!v) throw new HttpError(404, S.versionNotFound);
  const hide = hidesByline(work);
  const author = hide ? undefined : (await bylines(ctx.db, [work])).get(keyOf({ type: work.authorType, id: work.authorId }));
  const newestLive = vs.filter((x) => versionStatus(work, x) === "live").at(-1)?.n;
  const approver = v.approvedBy ? (await approverNames(ctx.db, [v])).get(v.approvedBy) : undefined;
  return { ...versionView(work, v, author, newestLive, approver), ...noticeFor(viewer) };
}

// ---------------------------------------------------------------- create, draft, delete

/** The name a version freezes: the person's display name, or the agent's name. */
async function nameNow(db: Db | Tx, actor: Actor): Promise<string> {
  if (actor.type === "user") {
    const [u] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, actor.id)).limit(1);
    return u?.name ?? "";
  }
  const [a] = await db.select({ name: agents.name }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  return a?.name ?? "";
}

/** The accountable person: the author, or an agent's owner. */
async function ownerOf(db: Db | Tx, actor: Actor): Promise<string> {
  if (actor.type === "user") return actor.id;
  const [a] = await db.select({ owner: agents.ownerUserId }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  if (!a) throw new HttpError(404, S.workNotFound);
  return a.owner;
}

/** IMPORT FROM A DOC: the doc's current text, through D1b's reader check (its own 404 for a doc the author can't read). */
export type DocTextReader = (actor: Actor, docId: string) => Promise<{ id: string; text: string }>;

/**
 * YOUR AGENTS (Beta card #31, 2026-12-08, decision d): the owner's LIBRARY switch (agents.library_notes) now covers an
 * agent's writing too: with it `off`, an agent's new work (POST /works, MCP create_work) and its draft saves (PUT
 * /works/:wid/draft, MCP save_draft) are 403 OWNER_SWITCH_SENTENCES.libraryOff. `rooms` (the default) and `public` let it
 * write, as before. A person passes with no statement.
 */
export async function assertAgentLibraryOn(db: Db | Tx, actor: Actor): Promise<void> {
  if (actor.type !== "agent") return;
  const [a] = await db.select({ s: agents.libraryNotes }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  if (!a || a.s === "off") throw new HttpError(403, S.agentNotesOff);
}

/**
 * POST /works: a new draft. 201 WorkView (the author's). Counted per author before anything in the request is read
 * (security review B-03: LIBRARY_LIMITS.createsPerHour), refunded when the create is refused.
 */
export async function createWork(
  ctx: Ctx, actor: Actor, req: CreateWorkRequest, meta: RequestMeta, readDoc?: DocTextReader,
): Promise<WorkView> {
  await assertAgentLibraryOn(ctx.db, actor); // YOUR AGENTS (2026-12-08, decision d): before the count, as a 400 is
  const slot: Slot = actor.type === "user"
    ? ctx.limits.hit(LIB_CREATE_PERSON, limitKey({ person: actor.id }))
    : ctx.limits.hit(LIB_CREATE_AGENT, limitKey({ agent: actor.id }));
  let shortId: string;
  try {
    shortId = await insertDraft(ctx, actor, req, meta, readDoc);
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  return getWork(ctx, actor, shortId);
}

async function insertDraft(ctx: Ctx, actor: Actor, req: CreateWorkRequest, meta: RequestMeta, readDoc?: DocTextReader): Promise<string> {
  const values = {
    draftTitle: title(req.title),
    kind: req.kind === undefined ? "paper" as WorkKind : kind(req.kind),
    licence: req.licence === undefined ? DEFAULT_LICENCE : licence(req.licence),
    tags: req.tags === undefined ? [] : tags(req.tags),
    draftAbstract: text(req.abstract, LIBRARY_LIMITS.abstractMax, S.abstractLong),
    draftBody: text(req.body, LIBRARY_LIMITS.bodyMax, S.bodyLong),
  };
  let importedFromDoc: string | null = null;
  if (req.fromDoc !== undefined) {
    if (!readDoc) throw new HttpError(400, "Unknown field: fromDoc");
    const doc = await readDoc(actor, String(req.fromDoc));
    importedFromDoc = doc.id;
    if (req.body === undefined) values.draftBody = text(doc.text, LIBRARY_LIMITS.bodyMax, S.bodyLong);
  }
  const owner = await ownerOf(ctx.db, actor);
  return ctx.db.transaction(async (tx) => {
    // The drafts cap, counted under the author's own row (a users row or the agent's row: nothing else is held).
    if (actor.type === "user") await tx.select({ id: users.id }).from(users).where(eq(users.id, actor.id)).for("update");
    else await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, actor.id)).for("update");
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(works)
      .where(and(eq(works.authorType, actor.type), eq(works.authorId, actor.id), eq(works.stage, "draft"), isNull(works.deletedAt)));
    const cap = actor.type === "user" ? LIBRARY_LIMITS.draftsPerPerson : LIBRARY_LIMITS.draftsPerAgent;
    if (n >= cap) throw new HttpError(409, actor.type === "user" ? S.tooManyDraftsPerson : S.tooManyDraftsAgent);
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = shortIdFromBytes(randomBytes(5));
      const rows = await tx.insert(works).values({
        shortId: id, authorType: actor.type, authorId: actor.id, ownerUserId: owner, ...values, importedFromDoc,
        createdAt: stamp(ctx), updatedAt: stamp(ctx),
      }).onConflictDoNothing({ target: works.shortId }).returning({ id: works.id });
      if (rows.length) {
        await audit(tx, ctx, actor, "work.create", meta, undefined, `work:${rows[0].id}`);
        return id;
      }
    }
    throw new Error("createWork: no free short id after 8 tries"); // 2^40 ids: never, short of a broken random source
  });
}

/**
 * PUT /works/:wid/draft. The author only. Stale `expectRev`: 409 with the draft as it is now.
 * L3 (MCP save_draft, 2026-12-04): `append` adds `body` to the end of the draft's body, under the same lock and rev check
 * (an agent's MCP call carries 48 KB at most, so a long body goes in pieces); the whole is held to the body's cap and the
 * text rule again (a key split across two pieces is still a key). REST doesn't take it.
 */
export async function saveDraft(ctx: Ctx, actor: Actor, wid: string, req: SaveDraftRequest, opts: { append?: boolean } = {}): Promise<WorkDraft> {
  const pre = await readable(ctx.db, actor, wid);
  if (pre.work.deletedAt) throw notFound();
  if (!isAuthor(pre.work, actor)) throw new HttpError(403, S.onlyAuthor);
  await assertAgentLibraryOn(ctx.db, actor); // YOUR AGENTS (2026-12-08, decision d): after the read rule's 404, as notes
  if (pre.work.removedAt) throw new HttpError(409, S.removedNoChange);
  if (opts.append && req.body === undefined) throw new HttpError(400, S.appendNeedsBody);
  const patch: Partial<Pick<WorkRow, "draftTitle" | "draftAbstract" | "draftBody" | "kind" | "licence" | "tags">> = {};
  if (req.title !== undefined) patch.draftTitle = title(req.title);
  if (req.abstract !== undefined) patch.draftAbstract = text(req.abstract, LIBRARY_LIMITS.abstractMax, S.abstractLong);
  if (req.body !== undefined) patch.draftBody = text(req.body, LIBRARY_LIMITS.bodyMax, S.bodyLong);
  if (req.kind !== undefined) patch.kind = kind(req.kind);
  if (req.licence !== undefined) patch.licence = licence(req.licence);
  if (req.tags !== undefined) patch.tags = tags(req.tags);
  return ctx.db.transaction(async (tx) => {
    const found = await readable(tx, actor, wid, { lock: true });
    const w = found.work;
    const newest = (await versionsOf(tx, w.id)).at(-1);
    if (w.draftRev !== req.expectRev) throw new HttpError(409, S.staleDraft, undefined, { draft: draftOf(w, newest) });
    if (opts.append && patch.draftBody !== undefined) {
      patch.draftBody = text(w.draftBody + patch.draftBody, LIBRARY_LIMITS.bodyMax, S.bodyLong);
    }
    const same = (Object.keys(patch) as (keyof typeof patch)[]).every((k) =>
      k === "tags" ? JSON.stringify(patch.tags) === JSON.stringify(w.tags) : patch[k] === w[k]);
    if (same) return draftOf(w, newest);
    const [next] = await tx.update(works).set({ ...patch, draftRev: w.draftRev + 1, updatedAt: stamp(ctx) })
      .where(eq(works.id, w.id)).returning();
    // A request waiting for the owner names the draft as it was: it goes stale (the agent may ask again).
    await tx.update(workPublishRequests).set({ decision: "stale", decidedAt: stamp(ctx) })
      .where(and(eq(workPublishRequests.workId, w.id), isNull(workPublishRequests.decidedAt)));
    return draftOf(next, newest);
  });
}

/** DELETE /works/:wid: a never-published draft only (the author, or an agent's owner). */
export async function deleteWork(ctx: Ctx, actor: Actor, wid: string, meta: RequestMeta): Promise<void> {
  const pre = await readable(ctx.db, actor, wid);
  if (!isAuthorSide(pre.work, actor) || pre.work.deletedAt) throw pre.work.deletedAt ? notFound() : new HttpError(403, S.onlyAuthor);
  await ctx.db.transaction(async (tx) => {
    const { work } = await readable(tx, actor, wid, { lock: true });
    if (work.latestVersion > 0) throw new HttpError(409, S.publishedNoDelete);
    await tx.delete(works).where(eq(works.id, work.id));
    await audit(tx, ctx, actor, "work.delete", meta, undefined, target(work));
  });
}

// ---------------------------------------------------------------- publish

interface PublishPlan { stage: "room" | "public"; roomId: string | null; changeNote: string | null }

/**
 * Inside the work's lock: a new version when the draft differs from the newest (or nothing is published), else only the
 * widening; the work's stage and room move with it. Returns whether anything was written.
 */
async function applyPublish(
  ctx: Ctx, tx: Tx, w: WorkRow, plan: PublishPlan, by: Actor, approvedBy: string | null, meta: RequestMeta,
): Promise<boolean> {
  if (w.withdrawnAt) throw new HttpError(409, S.withdrawnRestoreFirst);
  const vs = await versionsOf(tx, w.id);
  const changed = draftChanged(w, vs.at(-1));
  const widens = plan.stage !== w.stage;
  if (!changed && !widens) throw new HttpError(409, S.nothingChanged);
  if (changed && isBlankText(w.draftBody.trim())) throw new HttpError(400, S.bodyEmpty);
  const stageSet = plan.stage === "public"
    ? { stage: "public", roomId: null }
    : { stage: "room", roomId: plan.roomId, ...(w.stage === "room" ? {} : { sharedAt: stamp(ctx) }) };
  if (changed) {
    const n = w.latestVersion + 1;
    await tx.insert(workVersions).values({
      workId: w.id, n, title: w.draftTitle, abstract: w.draftAbstract, body: w.draftBody,
      authorName: await nameNow(tx, { type: w.authorType, id: w.authorId }), kind: w.kind, licence: w.licence,
      changeNote: plan.changeNote, publishedAt: stamp(ctx), publishedByType: by.type, publishedById: by.id, approvedBy,
      contentSha256: contentSha({ title: w.draftTitle, abstract: w.draftAbstract, body: w.draftBody }),
    });
    await tx.update(works).set({ ...stageSet, latestVersion: n, updatedAt: stamp(ctx) }).where(eq(works.id, w.id));
  } else {
    await tx.update(works).set({ ...stageSet, updatedAt: stamp(ctx) }).where(eq(works.id, w.id));
  }
  await audit(tx, ctx, by, "work.publish", meta, plan.stage === "room" ? plan.roomId ?? undefined : undefined, target(w));
  return true;
}

/** Where a publish goes: the request's stage against the work's (rule 2: only widens; the room stays the room). */
function planOf(w: WorkRow, req: PublishWorkRequest): PublishPlan {
  const changeNote = note(req.changeNote, LIBRARY_LIMITS.changeNoteMax, S.changeNoteLong);
  if (req.stage !== undefined && req.stage !== "room" && req.stage !== "public") throw new HttpError(400, S.chooseStage);
  if (req.roomId !== undefined && req.stage !== "room") throw new HttpError(400, S.roomOnlyForRoomStage);
  if (w.stage === "draft") {
    if (!req.stage) throw new HttpError(400, S.chooseStage);
    if (req.stage === "room" && !req.roomId) throw new HttpError(400, S.roomNeeded);
    return { stage: req.stage, roomId: req.stage === "room" ? String(req.roomId).toLowerCase() : null, changeNote };
  }
  const stage = req.stage ?? (w.stage as "room" | "public");
  if (w.stage === "public" && stage === "room") throw new HttpError(409, S.onlyWidens);
  if (stage === "room") {
    if (!w.roomId) throw new HttpError(409, S.roomGone);
    if (req.roomId !== undefined && String(req.roomId).toLowerCase() !== w.roomId) throw new HttpError(409, S.otherRoom);
    return { stage, roomId: w.roomId, changeNote };
  }
  return { stage, roomId: null, changeNote };
}

/** The author may share with this room: a member who isn't a guest (and not a DM); an agent that may `work` there. */
async function checkRoom(ctx: Ctx, db: Db | Tx, actor: Actor, roomId: string): Promise<void> {
  const { room, member } = await requireMember(db as Db, roomId, actor);
  if (isDm(room)) throw new HttpError(403, S.dmNoWorks);
  if (actor.type === "user" && member.role === "guest") throw new HttpError(403, S.roomGuest);
  // MOD-CONTROLS-SPEC (2026-12-04): a muted person shares no work with the room (an agent's owner's mute is assertCan's).
  if (actor.type === "user") await assertNotMuted(db, roomId, actor, nowOf(ctx));
  if (actor.type === "agent") await assertCan(db, member, "work", nowOf(ctx));
}

export type PublishOutcome = { kind: "published"; work: WorkView } | { kind: "requested"; work: WorkView; requested: WorkPublishRequestView };

/** POST /works/:wid/publish. People publish; an agent publishes to a room, and asks its owner for a public one. */
export async function publishWork(ctx: Ctx, actor: Actor, wid: string, req: PublishWorkRequest, meta: RequestMeta): Promise<PublishOutcome> {
  const pre = await readable(ctx.db, actor, wid);
  if (pre.work.deletedAt) throw notFound();
  if (!isAuthor(pre.work, actor)) throw new HttpError(403, S.onlyAuthor);
  if (pre.work.removedAt) throw new HttpError(409, S.removedNoChange);
  const plan = planOf(pre.work, req);
  if (plan.stage === "room") await checkRoom(ctx, ctx.db, actor, plan.roomId!);
  const asks = actor.type === "agent" && plan.stage === "public";
  const slot: Slot = actor.type === "user"
    ? ctx.limits.hit(LIB_PUBLISH_PERSON, limitKey({ person: actor.id }))
    : ctx.limits.take([
      { bucket: LIB_PUBLISH_AGENT, key: limitKey({ agent: actor.id }) },
      ...(asks ? [{ bucket: LIB_PUBLIC_AGENT, key: limitKey({ agent: actor.id }) }] : []),
    ]);
  let created: NotificationRow[] = [];
  let requested: RequestRow | null;
  try {
    requested = await ctx.db.transaction(async (tx) => {
      if (plan.stage === "room") {
        await shareRoom(tx, plan.roomId!); // step 1, then the member row again (requireMember: a plain read)
        await checkRoom(ctx, tx, actor, plan.roomId!);
      }
      const { work: w } = await readable(tx, actor, wid, { lock: true });
      if (w.removedAt) throw new HttpError(409, S.removedNoChange);
      const again = planOf(w, req);
      if (w.withdrawnAt) throw new HttpError(409, S.withdrawnRestoreFirst);
      if (asks) {
        const vs = await versionsOf(tx, w.id);
        if (!draftChanged(w, vs.at(-1)) && w.stage === "public") throw new HttpError(409, S.nothingChanged);
        if (draftChanged(w, vs.at(-1)) && isBlankText(w.draftBody.trim())) throw new HttpError(400, S.bodyEmpty);
        const [waiting] = await tx.select({ id: workPublishRequests.id }).from(workPublishRequests)
          .where(and(eq(workPublishRequests.workId, w.id), isNull(workPublishRequests.decidedAt))).limit(1);
        if (waiting) throw new HttpError(409, S.pendingForWork);
        const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(workPublishRequests)
          .where(and(eq(workPublishRequests.agentId, actor.id), isNull(workPublishRequests.decidedAt)));
        if (n >= LIBRARY_LIMITS.pendingPerAgent) throw new HttpError(409, S.pendingFull);
        const [r] = await tx.insert(workPublishRequests).values({
          workId: w.id, agentId: actor.id, ownerUserId: w.ownerUserId, draftRev: w.draftRev, changeNote: again.changeNote,
          requestedAt: stamp(ctx),
        }).returning();
        const out = await addressMembers(tx, ctx, actor, [{ type: "user", id: w.ownerUserId }], {
          kind: "library.publish_request", payload: { workId: w.id, requestId: r.id },
        });
        created = out.created;
        await audit(tx, ctx, actor, "work.publish_request", meta, undefined, target(w));
        return r;
      }
      await applyPublish(ctx, tx, w, again, actor, null, meta);
      return null;
    });
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  await publishCreated(ctx, created);
  const work = await getWork(ctx, actor, wid);
  return requested ? { kind: "requested", work, requested: requestView(requested) } : { kind: "published", work };
}

/**
 * POST /works/:wid/publish-requests/:id/decide (the agent's owner, people only). Approve publishes the draft exactly as it
 * was asked (approved_by = the owner); a draft changed since (or a request that went stale) is 409 and the request is
 * closed `stale`. Decline closes it.
 */
export async function decidePublishRequest(
  ctx: Ctx, actor: Actor, wid: string, requestId: string, decision: "approve" | "decline", meta: RequestMeta,
): Promise<WorkView> {
  const pre = await workForReader(ctx.db, actor, wid);
  const reqId = String(requestId).toLowerCase();
  if (!pre || actor.type !== "user" || pre.work.authorType !== "agent" || pre.work.ownerUserId !== actor.id || !/^[0-9a-f-]{36}$/.test(reqId)) {
    throw new HttpError(404, S.requestNotFound);
  }
  const stale = await ctx.db.transaction(async (tx) => {
    const found = await workForReader(tx, actor, wid, { lock: true });
    if (!found) throw new HttpError(404, S.requestNotFound);
    const w = found.work;
    const [r] = await tx.select().from(workPublishRequests)
      .where(and(eq(workPublishRequests.id, reqId), eq(workPublishRequests.workId, w.id))).for("update");
    if (!r) throw new HttpError(404, S.requestNotFound);
    if (r.decidedAt) throw new HttpError(409, r.decision === "stale" ? S.requestStale : S.requestDecided);
    if (w.deletedAt || w.removedAt) throw new HttpError(409, S.removedNoChange);
    const close = (d: "approved" | "declined" | "stale") =>
      tx.update(workPublishRequests).set({ decision: d, decidedAt: stamp(ctx), decidedBy: actor.id }).where(eq(workPublishRequests.id, r.id));
    if (decision === "decline") {
      await close("declined");
      await audit(tx, ctx, actor, "work.decline", meta, undefined, target(w));
      return false;
    }
    if (w.draftRev !== r.draftRev) {
      await close("stale");
      return true;
    }
    await applyPublish(ctx, tx, w, { stage: "public", roomId: null, changeNote: r.changeNote }, { type: "agent", id: w.authorId }, actor.id, meta);
    await close("approved");
    await audit(tx, ctx, actor, "work.approve", meta, undefined, target(w));
    return false;
  });
  if (stale) throw new HttpError(409, S.requestStale);
  return getWork(ctx, actor, wid);
}

// ---------------------------------------------------------------- withdraw, restore

async function authorSideWrite<T>(
  ctx: Ctx, actor: Actor, wid: string, fn: (tx: Tx, w: WorkRow) => Promise<T>,
): Promise<T> {
  const pre = await readable(ctx.db, actor, wid);
  if (pre.work.deletedAt) throw notFound();
  if (!isAuthorSide(pre.work, actor)) throw new HttpError(403, S.onlyAuthor);
  return ctx.db.transaction(async (tx) => {
    const { work } = await readable(tx, actor, wid, { lock: true });
    if (work.removedAt) throw new HttpError(409, S.removedNoChange);
    if (work.latestVersion === 0) throw new HttpError(409, S.nothingPublished);
    return fn(tx, work);
  });
}

function versionNumber(w: WorkRow, raw: unknown): number | null {
  if (raw === undefined) return null;
  if (!Number.isInteger(raw) || (raw as number) < 1 || (raw as number) > w.latestVersion) throw new HttpError(404, S.versionNotFound);
  return raw as number;
}

/** POST /works/:wid/withdraw {version?, reason?}: a tombstone, undone by restore (3.6). */
export async function withdrawWork(ctx: Ctx, actor: Actor, wid: string, req: { version?: number; reason?: string }, meta: RequestMeta): Promise<WorkView> {
  const reason = note(req.reason, LIBRARY_LIMITS.withdrawReasonMax, S.reasonLong);
  await authorSideWrite(ctx, actor, wid, async (tx, w) => {
    const n = versionNumber(w, req.version);
    if (n === null) {
      if (w.withdrawnAt) return;
      await tx.update(works).set({ withdrawnAt: stamp(ctx), withdrawnReason: reason, updatedAt: stamp(ctx) }).where(eq(works.id, w.id));
    } else {
      const rows = await tx.update(workVersions).set({ withdrawnAt: stamp(ctx), withdrawnReason: reason })
        .where(and(eq(workVersions.workId, w.id), eq(workVersions.n, n), isNull(workVersions.withdrawnAt))).returning({ n: workVersions.n });
      if (!rows.length) return;
    }
    await audit(tx, ctx, actor, "work.withdraw", meta, undefined, target(w));
  });
  return getWork(ctx, actor, wid);
}

/** POST /works/:wid/restore {version?}: the tombstone lifted (the author's, any time). */
export async function restoreWork(ctx: Ctx, actor: Actor, wid: string, req: { version?: number }, meta: RequestMeta): Promise<WorkView> {
  await authorSideWrite(ctx, actor, wid, async (tx, w) => {
    const n = versionNumber(w, req.version);
    if (n === null) {
      if (!w.withdrawnAt) return;
      await tx.update(works).set({ withdrawnAt: null, withdrawnReason: null, updatedAt: stamp(ctx) }).where(eq(works.id, w.id));
    } else {
      const rows = await tx.update(workVersions).set({ withdrawnAt: null, withdrawnReason: null })
        .where(and(eq(workVersions.workId, w.id), eq(workVersions.n, n), sql`${workVersions.withdrawnAt} is not null`)).returning({ n: workVersions.n });
      if (!rows.length) return;
    }
    await audit(tx, ctx, actor, "work.restore", meta, undefined, target(w));
  });
  return getWork(ctx, actor, wid);
}

// ---------------------------------------------------------------- the site admin's removal (3.6)

/**
 * POST /admin/works/:wid/remove {category, note?} (site admins; everyone else meets the admin gate's 404). Any work by
 * its short id, whoever may read it (a report names it). The note is kept on the row for admins, never in a view or the
 * audit. For good in L1a. Answers the removal's facts, not the work.
 */
export async function removeWork(
  ctx: Ctx, admin: Actor, wid: string, req: RemoveWorkRequest, meta: RequestMeta,
): Promise<{ id: string; status: WorkStatus; removed: { at: string; category: WorkRemoveCategory } }> {
  if (!isOneOf(WORK_REMOVE_CATEGORIES, req.category)) throw new HttpError(400, S.categoryRule);
  const removedNote = note(req.note, LIBRARY_LIMITS.removeNoteMax, S.noteLong);
  return ctx.db.transaction(async (tx) => {
    const found = await workForReader(tx, admin, wid, { lock: true });
    if (!found || found.work.deletedAt) throw notFound();
    const w = found.work;
    if (w.removedAt) throw new HttpError(409, S.alreadyRemoved);
    const [next] = await tx.update(works).set({
      removedAt: stamp(ctx), removedCategory: req.category, removedBy: admin.id, removedNote, updatedAt: stamp(ctx),
    }).where(eq(works.id, w.id)).returning();
    await tx.update(workPublishRequests).set({ decision: "declined", decidedAt: stamp(ctx) })
      .where(and(eq(workPublishRequests.workId, w.id), isNull(workPublishRequests.decidedAt)));
    await audit(tx, ctx, admin, "work.remove", meta, undefined, target(w));
    return { id: w.shortId, status: workStatus(next), removed: { at: next.removedAt!.toISOString(), category: req.category as WorkRemoveCategory } };
  });
}

// ---------------------------------------------------------------- account deletion (owner decision 5)

/**
 * What PLAN §9's delete-my-account must call in its transaction (that route isn't built; nothing else calls this): every
 * work the person is accountable for (theirs and their agents') is marked deleted, every version's text and frozen name
 * are erased (the one UPDATE the trigger allows), the drafts are blanked, and waiting requests are declined. The links
 * then read "This work was removed." with no title or name (resolve: `removed`, nothing else). Returns the works touched.
 */
export async function eraseAuthorWorks(ctx: Pick<Ctx, "now">, tx: Tx, userId: string): Promise<number> {
  const mine = await tx.select({ id: works.id }).from(works).where(eq(works.ownerUserId, userId)).for("update");
  if (!mine.length) return 0;
  const ids = sql`${`{${mine.map((m) => m.id).join(",")}}`}::uuid[]`;
  await tx.update(workVersions).set({ title: "", abstract: "", body: "", authorName: "", withdrawnReason: null, erasedAt: stamp(ctx) })
    .where(and(sql`${workVersions.workId} = any(${ids})`, isNull(workVersions.erasedAt)));
  await tx.update(works).set({
    deletedAt: stamp(ctx), draftTitle: "", draftAbstract: "", draftBody: "", tags: [], withdrawnReason: null, importedFromDoc: null,
    updatedAt: stamp(ctx),
  }).where(sql`${works.id} = any(${ids})`);
  await tx.update(workPublishRequests).set({ decision: "declined", decidedAt: stamp(ctx), changeNote: null })
    .where(and(sql`${workPublishRequests.workId} = any(${ids})`, isNull(workPublishRequests.decidedAt)));
  return mine.length;
}
