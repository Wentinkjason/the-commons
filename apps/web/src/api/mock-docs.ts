// What: PHASE3-SPEC D1b's docs and D2's live frames in the in-browser mock, answering a person as the API does: the list
// (live docs, newest text change first, `kind` checked), create (the kind, the title rule, the starters, the caps, a DM
// and a guest refused), read, PUT text with its version check, rename and the agents' switch (owner and mods), archive
// (delete) and restore within 30 days (the creator, the owner or a mod), the large-change and large-state routes, and
// doc.created | updated | deleted to the room (with the API's metadata revision, metaRev, since 2026-12-04). Its "socket" answers doc.open, doc.update, doc.presence and doc.close
// as the hub does (state for a vector, ack and no echo, refusals that close the doc, doc.closed on delete), so the doc
// page runs the same provider (live/doc-session.ts) here as against the API.
// Why: "the mock follows the same rules": the page is clicked through against the mock as against the API.
// How it works: one Y.Doc per doc, made when it is first needed; yjs is imported only then (await import), so the mock
// adds nothing to the app's first chunk. The mock's one viewer is a person; agents' scopes, rate limits, room lines and
// the 64 MiB room total do not arise here.
// How to tell it works: api/mock-docs.test.ts. What makes it stale: D1b's or D2's rules or sentences changing (change
// both), D4a's versions (not mocked: their stubs stay).
import {
  DOC_REST_UPDATE_MAX, DOC_SOCKET_UPDATE_MAX, DOC_TEXT_MAX, DOC_TITLE_MAX, MAX_DOCS_PER_ROOM, MERMAID_TEXT_MAX, NAME_BAD_CHARS,
  NAME_BLANK_CHARS, containsAgentKey, isBlankText, nameCharsProblem,
  type Author, type CreateDocRequest, type Doc, type DocEvent, type DocKind, type DocSummary, type ModelDocSummary, type PostDocUpdateRequest,
  type PostDocUpdateResponse, type PutDocTextRequest, type RoomRole, type ServerEvent, type UpdateDocRequest,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { OpFrame } from "./client";
import type { Phase3Api } from "./phase3";
import { fromB64, toB64 } from "../live/b64";

// The API's words (apps/api/src/docs/service.ts and store.ts), kept in step by hand.
const ROOM_NOT_FOUND = "Room not found";
const DOC_NOT_FOUND = "Doc not found";
const DM_NO_DOCS = "A direct message has no docs";
const CANT_WORK = "You can't change boards or docs in this room";
const DOC_KIND_RULE = "kind must be markdown, mermaid or chart";
const NO_CANVAS_YET = "Canvas docs are not built yet";
const NO_MODEL_YET = "Model docs are not built yet";
const DOC_TITLE_EMPTY = "Doc title can't be empty";
const DOC_TITLE_LONG = `Doc titles max out at ${DOC_TITLE_MAX} characters`;
const AGENTS_WRITE_MODS_ONLY = "Only the room owner or a mod can turn agents' writes on or off";
const DOC_DELETE_RIGHTS = "Only the doc's creator, the room owner or a mod can do that";
const NOTHING_TO_UPDATE = "Nothing to update (title, agentsWrite)";
const TOO_MANY_DOCS = `A room holds at most ${MAX_DOCS_PER_ROOM} docs. Archive one first.`;
const DOC_RESET = "The doc was reset. Open it again";
const OPEN_FIRST = "Open the doc first";
const UPDATE_RULE = "update must be base64 Yjs bytes";
const BAD_UPDATE = "That change does not fit this doc";
const KEY_IN_TEXT = "Text can't carry an agent key. Take it out and try again.";
const NUL_TEXT = "Text can't contain the NUL character (U+0000)";
const BROKEN_TEXT = "Text has a broken character (a lone UTF-16 surrogate)";
const staleVersion = (base: number) => `The doc changed since version ${base}, read it again`;
const tooLong = (kind: DocKind) =>
  kind === "mermaid"
    ? `A Mermaid diagram holds at most ${MERMAID_TEXT_MAX.toLocaleString("en-US")} characters`
    : `A doc holds at most ${DOC_TEXT_MAX.toLocaleString("en-US")} characters`;
const capOf = (kind: DocKind) => (kind === "mermaid" ? MERMAID_TEXT_MAX : DOC_TEXT_MAX);
const RESTORE_DAYS = 30;
const UPDATED_EVERY_MS = 10_000;

/** The API's starters (apps/api/src/docs/service.ts DOC_STARTERS). */
export const MOCK_DOC_STARTERS: Readonly<Record<"markdown" | "mermaid" | "chart", string>> = {
  markdown: "",
  mermaid: "flowchart TD\n  A[Start] --> B[Done]\n",
  chart: `${JSON.stringify({
    data: { values: [{ label: "A", value: 1 }] },
    mark: "bar",
    encoding: { x: { field: "label", type: "nominal" }, y: { field: "value", type: "quantitative" } },
  }, null, 2)}\n`,
};

export type MockDocsApi = Pick<Phase3Api,
  "listDocs" | "createDoc" | "getDoc" | "putDocText" | "updateDoc" | "deleteDoc" | "restoreDoc" | "postDocUpdate" | "docState">;

export interface MockDocsDeps {
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  /** The room as I'm in it (throws otherwise): whether it is a DM and my role. */
  room: (roomId: string) => { id: string; dm?: boolean; myRole: RoomRole };
  me: () => Author;
  emit: (event: ServerEvent["event"], roomId: string, data: unknown) => void;
  now?: () => number;
  /** MODEL-DOCS-SPEC CAD1d: run before every read (the models mock seeds its model doc here, only while it is on). */
  before?: () => Promise<void>;
  /** CAD1d: a model doc's DocSummary.model (absent while models are off, as the API sends it). */
  modelOf?: (docId: string) => ModelDocSummary | undefined;
}

/** CAD1d: a doc put in by the models mock (its seeded model), as the API's store would hold it. */
export interface SeedDoc {
  id: string;
  roomId: string;
  kind: DocKind;
  title: string;
  /** The text's versions, oldest first: the doc's version is their count. */
  texts: string[];
  createdBy: Author;
  updatedBy: Author;
  updatedAt: string;
}

type YModule = typeof import("yjs");
type YDoc = InstanceType<YModule["Doc"]>;

interface MockDoc {
  id: string;
  roomId: string;
  kind: DocKind;
  title: string;
  createdBy: Author;
  updatedBy: Author;
  updatedAt: string;
  version: number;
  epoch: number;
  agentsWrite: boolean;
  deletedAt?: number;
  /** docs.meta_rev: one more with each rename, switch, archive and restore, as the API counts it. */
  metaRev: number;
  ydoc: YDoc;
}

const refuse = (status: number, sentence: string): never => { throw new ApiRequestError(status, sentence); };

function refuseText(s: string) {
  if (s.includes("\u0000")) refuse(400, NUL_TEXT);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) { const n = s.charCodeAt(i + 1); if (!(n >= 0xdc00 && n <= 0xdfff)) refuse(400, BROKEN_TEXT); i++; continue; }
    if (c >= 0xdc00 && c <= 0xdfff) refuse(400, BROKEN_TEXT);
  }
  if (containsAgentKey(s)) refuse(400, KEY_IN_TEXT);
}

function titleOf(raw: unknown): string {
  if (typeof raw !== "string") return refuse(400, DOC_TITLE_EMPTY);
  const t = raw.trim();
  refuseText(t);
  if (isBlankText(t)) refuse(400, DOC_TITLE_EMPTY);
  if (t.length > DOC_TITLE_MAX) refuse(400, DOC_TITLE_LONG);
  const p = nameCharsProblem(t);
  if (p === NAME_BAD_CHARS || p === NAME_BLANK_CHARS) refuse(400, p.replace(/^Names/, "Doc titles"));
  return t;
}

function kindOf(raw: unknown): Exclude<DocKind, "canvas" | "model"> {
  if (raw === "canvas") refuse(400, NO_CANVAS_YET);
  // MODEL-DOCS-SPEC CAD1a: the API's answer with models on, until CAD1c (CAD1d gives the mock its seeded model).
  if (raw === "model") refuse(400, NO_MODEL_YET);
  if (raw === "markdown" || raw === "mermaid" || raw === "chart") return raw;
  return refuse(400, DOC_KIND_RULE);
}

export function mockDocs(deps: MockDocsDeps) {
  const docs: MockDoc[] = [];
  let seq = 0;
  const now = () => deps.now?.() ?? Date.now();
  const iso = () => new Date(now()).toISOString();
  let Y: YModule | undefined;
  const yjs = async () => (Y ??= await import("yjs"));
  const textOf = (d: MockDoc) => d.ydoc.getText("content").toString();

  // The mock's socket: op listeners, which docs it holds open, and the trailing doc.updated per doc.
  const opListeners = new Set<{ prefix: string; fn: (f: OpFrame) => void }>();
  const open = new Map<string, number>(); // docId -> epoch it was opened at
  const announced = new Map<string, number>();
  const owed = new Map<string, ReturnType<typeof setTimeout>>();
  const tell = (f: Record<string, unknown>) => {
    const frame = f as OpFrame;
    // Asynchronous, as a socket is: the page never hears an answer inside its own send.
    setTimeout(() => opListeners.forEach((l) => { if (frame.op.startsWith(l.prefix)) { try { l.fn(frame); } catch { /* one listener must not stop the others */ } } }), 0);
  };

  function roomFor(roomId: string) {
    try { return deps.room(roomId); } catch { return refuse(404, ROOM_NOT_FOUND); }
  }
  /** The doc and my room, or 404 (unknown, deleted unless asked, a room I'm not in: one answer). */
  function docFor(docId: string, opts: { deleted?: boolean } = {}): { d: MockDoc; role: RoomRole; dm?: boolean } {
    const d = docs.find((x) => x.id === docId);
    if (!d || (d.deletedAt !== undefined && !opts.deleted)) return refuse(404, DOC_NOT_FOUND);
    let r: { dm?: boolean; myRole: RoomRole };
    try { r = deps.room(d.roomId); } catch { return refuse(404, DOC_NOT_FOUND); }
    return { d, role: r.myRole, dm: r.dm };
  }
  const mayWork = (role: RoomRole) => { if (role === "guest") refuse(403, CANT_WORK); };
  const mayDelete = (d: MockDoc, role: RoomRole) => {
    if (role === "owner" || role === "mod") return;
    const me = deps.me();
    if (!(d.createdBy.type === "user" && d.createdBy.id === me.id)) refuse(403, DOC_DELETE_RIGHTS);
  };

  const summaryOf = (d: MockDoc): DocSummary => {
    const model = d.kind === "model" ? deps.modelOf?.(d.id) : undefined;
    return {
      id: d.id, roomId: d.roomId, kind: d.kind, title: d.title, version: d.version,
      createdBy: { ...d.createdBy }, updatedBy: { ...d.updatedBy }, updatedAt: d.updatedAt, metaRev: d.metaRev, ...(model ? { model } : {}),
    };
  };
  const seedFirst = () => deps.before?.() ?? Promise.resolve();
  const eventOf = (d: MockDoc): DocEvent => ({
    id: d.id, kind: d.kind, title: d.title, version: d.version, updatedBy: { ...d.updatedBy }, updatedAt: d.updatedAt, metaRev: d.metaRev,
  });
  function viewOf(d: MockDoc, role: RoomRole, range: { startLine?: number; endLine?: number } = {}): Doc {
    const text = textOf(d);
    const lines = text === "" ? [] : text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const start = range.startLine ?? 1;
    const end = Math.min(range.endLine ?? lines.length, lines.length);
    const ranged = range.startLine !== undefined || range.endLine !== undefined;
    return {
      ...summaryOf(d), text: ranged ? lines.slice(start - 1, end).join("") : text, epoch: d.epoch, lineCount: lines.length,
      startLine: start, endLine: ranged ? end : lines.length, canEdit: role !== "guest", agentsWrite: d.agentsWrite,
    };
  }

  /** A stored change: version + 1, my name on it, and doc.updated (the first at once, then at most one per 10 s). */
  function changed(d: MockDoc, typed: boolean) {
    d.version++;
    d.updatedBy = deps.me();
    d.updatedAt = iso();
    if (!typed) return deps.emit("doc.updated", d.roomId, eventOf(d));
    const last = announced.get(d.id);
    if (last === undefined || now() - last >= UPDATED_EVERY_MS) {
      announced.set(d.id, now());
      deps.emit("doc.updated", d.roomId, eventOf(d));
    } else if (!owed.has(d.id)) {
      owed.set(d.id, setTimeout(() => {
        owed.delete(d.id);
        announced.set(d.id, now());
        if (d.deletedAt === undefined) deps.emit("doc.updated", d.roomId, eventOf(d));
      }, UPDATED_EVERY_MS - (now() - last)));
    }
  }

  /** Apply one Yjs change as the hub checks it: plain text in the one text, the cap, nothing left pending. */
  async function applyChange(d: MockDoc, bytes: Uint8Array): Promise<void> {
    const y = await yjs();
    const trial = new y.Doc();
    y.applyUpdate(trial, y.encodeStateAsUpdate(d.ydoc));
    try { y.applyUpdate(trial, bytes); } catch { refuse(400, BAD_UPDATE); }
    const store = (trial as unknown as { store: { pendingStructs: unknown; pendingDs: unknown } }).store;
    if (store.pendingStructs || store.pendingDs) refuse(400, BAD_UPDATE);
    if (trial.share.size > 1 || [...trial.share.keys()].some((k) => k !== "content")) refuse(400, BAD_UPDATE);
    const text = trial.getText("content").toString();
    if (text.length > capOf(d.kind)) refuse(409, "This doc is full");
    refuseText(text);
    y.applyUpdate(d.ydoc, bytes, "mock-socket");
  }

  /** Every open editor but `except` hears a change made elsewhere (PUT, REST update): as the hub relays it. */
  function relay(d: MockDoc, update: Uint8Array) {
    if (open.get(d.id) !== d.epoch) return;
    tell({ op: "doc.update", docId: d.id, epoch: d.epoch, version: d.version, by: { type: "user", id: deps.me().id }, update: toB64(update) });
  }

  const api: MockDocsApi = {
    async listDocs(roomId, kind) {
      await deps.wait(); deps.requireSession(); await seedFirst();
      roomFor(roomId);
      if (kind !== undefined && kind !== "markdown" && kind !== "mermaid" && kind !== "chart" && kind !== "model") {
        if (kind === "canvas") return { docs: [] };
        refuse(400, DOC_KIND_RULE);
      }
      const list = docs.filter((d) => d.roomId === roomId && d.deletedAt === undefined && (!kind || d.kind === kind));
      list.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? 1 : -1));
      return { docs: list.map(summaryOf) };
    },
    async createDoc(roomId, req: CreateDocRequest) {
      await deps.wait(); deps.requireSession(); await seedFirst();
      const r = roomFor(roomId);
      if (r.dm) refuse(403, DM_NO_DOCS);
      mayWork(r.myRole);
      const kind = kindOf(req?.kind);
      const title = titleOf(req?.title);
      const text = req?.text === undefined ? MOCK_DOC_STARTERS[kind] : req.text;
      if (typeof text !== "string" || text.length > capOf(kind)) refuse(400, tooLong(kind));
      refuseText(text);
      if (docs.filter((d) => d.roomId === roomId && d.deletedAt === undefined).length >= MAX_DOCS_PER_ROOM) refuse(409, TOO_MANY_DOCS);
      const y = await yjs();
      const ydoc = new y.Doc();
      if (text) ydoc.getText("content").insert(0, text);
      const me = deps.me();
      const d: MockDoc = {
        id: `doc_${now().toString(36)}_${++seq}`, roomId, kind, title, createdBy: me, updatedBy: me, updatedAt: iso(), version: 1, epoch: 1,
        agentsWrite: true, metaRev: 0, ydoc,
      };
      docs.push(d);
      deps.emit("doc.created", roomId, eventOf(d));
      return viewOf(d, r.myRole);
    },
    async getDoc(docId, range = {}) {
      await deps.wait(); deps.requireSession(); await seedFirst();
      const { d, role } = docFor(docId);
      if (range.startLine !== undefined && range.endLine !== undefined && range.startLine > range.endLine) refuse(400, "startLine can't be after endLine");
      return viewOf(d, role, range);
    },
    async putDocText(docId, req: PutDocTextRequest) {
      await deps.wait(); deps.requireSession(); await seedFirst();
      const { d, role } = docFor(docId);
      mayWork(role);
      const text = req?.text;
      if (typeof text !== "string" || text.length > capOf(d.kind)) refuse(400, tooLong(d.kind));
      refuseText(text);
      if (req.baseVersion !== d.version) refuse(409, staleVersion(req.baseVersion));
      const old = textOf(d);
      if (old === text) return viewOf(d, role);
      const y = await yjs();
      const before = y.encodeStateVector(d.ydoc);
      let s = 0;
      while (s < old.length && s < text.length && old[s] === text[s]) s++;
      let eo = old.length;
      let en = text.length;
      while (eo > s && en > s && old[eo - 1] === text[en - 1]) { eo--; en--; }
      d.ydoc.transact(() => {
        const t = d.ydoc.getText("content");
        if (eo > s) t.delete(s, eo - s);
        if (en > s) t.insert(s, text.slice(s, en));
      }, "mock-rest");
      changed(d, false);
      relay(d, y.encodeStateAsUpdate(d.ydoc, before));
      return viewOf(d, role);
    },
    async updateDoc(docId, patch: UpdateDocRequest) {
      await deps.wait(); deps.requireSession(); await seedFirst();
      const { d, role } = docFor(docId);
      mayWork(role);
      if (patch?.agentsWrite !== undefined && role !== "owner" && role !== "mod") refuse(403, AGENTS_WRITE_MODS_ONLY);
      const title = patch?.title === undefined ? undefined : titleOf(patch.title);
      if (title === undefined && patch?.agentsWrite === undefined) refuse(400, NOTHING_TO_UPDATE);
      const sameTitle = title === undefined || title === d.title;
      const sameSwitch = patch.agentsWrite === undefined || patch.agentsWrite === d.agentsWrite;
      if (sameTitle && sameSwitch) return viewOf(d, role);
      if (title !== undefined) d.title = title;
      if (patch.agentsWrite !== undefined) d.agentsWrite = patch.agentsWrite;
      d.metaRev++;
      // A rename or a switch changes neither the version nor who changed the text last (D1b decision 3).
      deps.emit("doc.updated", d.roomId, eventOf(d));
      return viewOf(d, role);
    },
    async deleteDoc(docId) {
      await deps.wait(); deps.requireSession(); await seedFirst();
      const { d, role } = docFor(docId);
      mayWork(role);
      mayDelete(d, role);
      d.deletedAt = now();
      d.metaRev++;
      deps.emit("doc.deleted", d.roomId, eventOf(d));
      if (open.has(d.id)) { open.delete(d.id); tell({ op: "doc.closed", docId: d.id, reason: "deleted" }); }
    },
    async restoreDoc(docId) {
      await deps.wait(); deps.requireSession(); await seedFirst();
      const { d, role } = docFor(docId, { deleted: true });
      if (d.deletedAt !== undefined && now() - d.deletedAt >= RESTORE_DAYS * 86_400_000) refuse(404, DOC_NOT_FOUND);
      mayWork(role);
      mayDelete(d, role);
      if (d.deletedAt === undefined) return viewOf(d, role);
      if (docs.filter((x) => x.roomId === d.roomId && x.deletedAt === undefined).length >= MAX_DOCS_PER_ROOM) refuse(409, TOO_MANY_DOCS);
      d.deletedAt = undefined;
      d.metaRev++;
      deps.emit("doc.created", d.roomId, eventOf(d));
      return viewOf(d, role);
    },
    async postDocUpdate(docId, req: PostDocUpdateRequest): Promise<PostDocUpdateResponse> {
      await deps.wait(); deps.requireSession(); await seedFirst();
      const { d, role } = docFor(docId);
      mayWork(role);
      const bytes = typeof req?.update === "string" ? fromB64(req.update) : undefined;
      if (!bytes || !bytes.length) return refuse(400, UPDATE_RULE);
      if (bytes.length > DOC_REST_UPDATE_MAX) refuse(413, "One change holds at most 512 KB. Send it in smaller pieces.");
      if (req.epoch !== d.epoch) refuse(409, DOC_RESET);
      await applyChange(d, bytes);
      changed(d, true);
      relay(d, bytes); // the sender's own socket too: Yjs applies a change once
      return { version: d.version, epoch: d.epoch };
    },
    async docState(docId, sv) {
      await deps.wait(); deps.requireSession(); await seedFirst();
      const { d } = docFor(docId);
      const y = await yjs();
      return { update: y.encodeStateAsUpdate(d.ydoc, sv), epoch: d.epoch, version: d.version };
    },
  };

  /** The mock's doc frames, as the hub answers them (apps/api/src/docs/socket.ts). Always "sent": the mock never drops. */
  function sendOp(frame: OpFrame): boolean {
    void (async () => {
      const docId = typeof frame.docId === "string" ? frame.docId : "";
      if (frame.op === "doc.open") {
        await seedFirst();
        let found: { d: MockDoc; role: RoomRole };
        try { found = docFor(docId); } catch { return tell({ op: "doc.refused", docId, reason: "not_found", error: DOC_NOT_FOUND }); }
        const y = await yjs();
        const sv = typeof frame.sv === "string" && frame.sv ? fromB64(frame.sv) : undefined;
        open.set(docId, found.d.epoch);
        tell({
          op: "doc.state", docId, epoch: found.d.epoch, version: found.d.version, sv: toB64(y.encodeStateVector(found.d.ydoc)),
          canEdit: found.role !== "guest", present: [], update: toB64(y.encodeStateAsUpdate(found.d.ydoc, sv)),
        });
      } else if (frame.op === "doc.update") {
        const at = open.get(docId);
        if (at === undefined) return tell({ op: "doc.rejected", docId, reason: "not_open", error: OPEN_FIRST });
        const reject = (reason: string, error: string) => { open.delete(docId); tell({ op: "doc.rejected", docId, reason, error }); };
        let found: { d: MockDoc; role: RoomRole };
        try { found = docFor(docId); } catch { return reject("not_found", DOC_NOT_FOUND); }
        if (frame.epoch !== found.d.epoch) return reject("reset", DOC_RESET);
        if (found.role === "guest") return reject("forbidden", CANT_WORK);
        const bytes = typeof frame.update === "string" ? fromB64(frame.update) : undefined;
        if (!bytes || !bytes.length) return reject("invalid", UPDATE_RULE);
        if (bytes.length > DOC_SOCKET_UPDATE_MAX) return reject("too_big", "Send a change this large by REST");
        try { await applyChange(found.d, bytes); } catch (e) {
          const status = e instanceof ApiRequestError ? e.status : 400;
          return reject(status === 409 ? "full" : "invalid", e instanceof Error ? e.message : BAD_UPDATE);
        }
        changed(found.d, true);
        tell({ op: "doc.ack", docId, version: found.d.version }); // never the sender's own echo
      } else if (frame.op === "doc.close") {
        open.delete(docId);
        tell({ op: "doc.closed", docId, reason: "closed" });
      }
      // doc.presence: the mock has no other editor to tell.
    })();
    return true;
  }

  function onOp(prefix: string, fn: (f: OpFrame) => void): () => void {
    const entry = { prefix, fn };
    opListeners.add(entry);
    return () => { opListeners.delete(entry); };
  }

  /** CAD1d: put a doc in as if its versions had been written (the models mock's seed). Once per id. */
  async function seedDoc(s: SeedDoc): Promise<void> {
    if (docs.some((d) => d.id === s.id)) return;
    const y = await yjs();
    const ydoc = new y.Doc();
    const text = s.texts[s.texts.length - 1] ?? "";
    if (text) ydoc.getText("content").insert(0, text);
    docs.push({
      id: s.id, roomId: s.roomId, kind: s.kind, title: s.title, createdBy: s.createdBy, updatedBy: s.updatedBy, updatedAt: s.updatedAt,
      version: Math.max(1, s.texts.length), epoch: 1, agentsWrite: true, metaRev: 0, ydoc,
    });
  }
  /** CAD1d: a doc as the store holds it (for the models mock's hashes and checks), or undefined. */
  function peek(docId: string): { roomId: string; kind: DocKind; title: string; version: number; text: string; deleted: boolean } | undefined {
    const d = docs.find((x) => x.id === docId);
    return d && { roomId: d.roomId, kind: d.kind, title: d.title, version: d.version, text: textOf(d), deleted: d.deletedAt !== undefined };
  }

  return { api, sendOp, onOp, seedDoc, peek };
}
