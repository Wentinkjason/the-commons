// What: the doc store (PHASE3-SPEC D1a). A doc is one root Y.Text named `content`. Every change is one doc_updates row
// plus docs.seq + 1 in one transaction (`UPDATE docs SET seq = seq + 1 ... RETURNING seq` serialises writers per doc;
// the doc's version is its seq). The process keeps one in-memory Y.Doc per doc in use and runs every operation on a doc
// (read, write, fold, compact, drop) on that doc's one promise chain, so a doc's operations never overlap here.
//   - Memory: at most 200 loaded docs. Loading one more folds and drops the least recently used doc that no socket holds
//     open; when every loaded doc is held, open() is refused with DocBusyError (D2 sends doc.refused {reason: 'busy'})
//     and a read or a write loads the doc for that call only. sweep() folds and drops docs idle for 60 s that no
//     socket holds (a timer, once one is wired, only calls it).
//   - FOLD (automatic: at 200 unfolded rows or 256 KB of them, when a doc is dropped, and when a socket closes it):
//     writes the merged state, the text and state_seq, deletes the folded rows, writes one `doc.edit.live` audit row per
//     actor with how many changes it folded; the epoch stays and no client is told.
//   - COMPACT: rebuilds the Y.Doc from the current text, epoch + 1, and calls onReset (D2 turns it into doc.reset
//     {epoch} to open sockets). It runs by hand (compact(), D4a), at fold time when the state is over 4 times the
//     text's UTF-8 bytes plus 64 KiB (history with no text, from churn), and before a write that would push the state
//     past 2 MiB (then the write is retried once, and is 409 "This doc is full" only if the text itself is over).
//     Nothing else calls onReset.
//   - Caps: 200,000 UTF-16 units of text (Mermaid 20,000), checked on the Y.Text's length; 2 MiB of merged state;
//     200 live docs a room; 64 MiB a room across docs.state, doc_updates and doc_versions.
//   - Every timestamp comes from the app clock (ctx.now through core/clock.ts stamp and msOf).
// Why: memory must never run ahead of the database, so a change is applied in memory, persisted, and if the persist
// fails the in-memory doc is dropped (the next call loads it again from the rows). A Yjs history grows with every edit
// (and fastest with many short-lived clients); folding keeps the rows few and compacting keeps the state near the size
// of the text, at the price of telling open editors to start over.
// How to tell it works: docs/store.test.ts (every behaviour above by name, on PGlite; the concurrent-writers test also on
// PostgreSQL when PG_TEST_URL is set) and docs/diff.test.ts.
// LOCK ORDER (core/common.ts): a write takes its room FOR KEY SHARE (step 1, 404 when the room was deleted), then its docs
// row (the seq UPDATE), then inserts its doc_updates row; a create takes the room FOR NO KEY UPDATE, so two creates in
// one room queue and the 200-docs cap holds; a fold or compact takes only its docs row FOR UPDATE, and a load takes it
// FOR SHARE, so a load never reads a state and a set of rows from two sides of a fold. None of them touches member,
// agent or board rows.
// D1b (2026-12-03): buildApp makes the app's one store (app.ts), a timer calls sweep() every DOC_SWEEP_MS, and app close
// calls shutdown(). docs/service.ts (the REST routes) hands a create and a whole-text write its WriteHooks: `guard` runs
// inside the write's transaction right after the room lock (the caller's member row read again, its rights and the
// doc's agentsWrite asked again, so a member removed or narrowed meanwhile is refused as the first check would refuse
// them), `after` writes the audit row in the same transaction. An agent's create also counts the room's agent-made
// live docs (at most MAX_AGENT_DOCS_PER_ROOM). forget() drops a copy after a delete or restore wrote the docs row.
// Two copies of one doc (an evicted entry still folding beside a new one, a transient entry, another process): the
// database decides, not memory. A write's UPDATE matches the epoch its copy holds, and a whole-text write also its seq
// (so of two PUTs at one baseVersion one is 200 and one 409); a fold matches both. A copy that misses stores nothing
// and is dropped: a whole text is made again on a fresh load, a live update is 409 DOC_RESET. The 2 MiB path asks the
// caller's guard before it compacts, and a write returns the epoch its update was made in even when its fold compacts.
// D2 (2026-12-03): listen() takes the live side (docs/socket.ts). Every stored change is told to it on the doc's chain
// right after its row commits and before any fold (StoredChange, with the caller's `origin`), and every compact too, so
// a socket that opens between two changes gets each one exactly once, in its state or relayed. openState() takes a
// socket's hold and encodes the state it lacks in one step on the chain. applyUpdate() takes `hooks` (the sender's
// rights asked again under the room lock, no audit row per keystroke) and `origin`.
// MODEL-DOCS-SPEC CAD1c (2026-12-03): the one per-kind hook. For kind `model`, createDoc and write() call
// models/text-hashes.ts recordModelText inside their transaction (after the insert, after the seq update), so every
// stored change to a model's text leaves its (doc_id, seq, sha256) row whichever door wrote it (models/source-state.test.ts).
// PHASE3-SPEC D4b (2026-12-05): replaceText takes a function of the current text too (find-and-replace edits, applied on
// the chain to the text as it stands), and hear() adds ears beside the listener on every stored change (docs/limits.ts
// DocRuns: a person's change ends agents' "in a row" run on that doc, whichever door it came by, typing included).
// What makes it stale: a second API process (each would keep its own Y.Doc; the seq and epoch checks drop a copy that
// another writer moved, and D2's fan-out rides the bus's doc channel, which only InProcessBus carries today), the canvas (K1a keeps elements in their own table), a new cap in
// the spec's "Rate limits and caps".
import { and, asc, count, eq, gt, isNull, lte, sql } from "drizzle-orm";
import * as Y from "yjs";
import {
  DOC_TEXT_MAX, MAX_AGENT_DOCS_PER_ROOM, MAX_DOCS_PER_ROOM, MERMAID_TEXT_MAX, type Actor, type DocKind,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, docs, docUpdates, docVersions, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, ROOM_NOT_FOUND, shareRoom, type Tx } from "../core/common.js";
import { msOf, stamp, type Clocked } from "../core/clock.js";
import { refuseText, unstorable } from "../core/text.js";
import { replaceYText, type TextDiff } from "./diff.js";
import { recordModelText } from "../models/text-hashes.js";

// ---------------------------------------------------------------- numbers and words

const KIB = 1024;
const MIB = 1024 * KIB;

/** The spec's numbers (PHASE3-SPEC D1a and "Rate limits and caps"). Tests may lower some through DocStoreOptions. */
export const DOC_STORE_LIMITS = Object.freeze({
  /** Loaded docs in this process. */
  maxLoaded: 200,
  /** A doc no socket holds is dropped after this long unused (sweep()). */
  idleMs: 60_000,
  /** Fold when this many changes wait in doc_updates ... */
  foldRows: 200,
  /** ... or when they hold this many bytes. */
  foldBytes: 256 * KIB,
  /** Merged state of one doc. */
  stateMax: 2 * MIB,
  /** docs.state + doc_updates + doc_versions of one room. */
  roomBytesMax: 64 * MIB,
  /** At fold time, compact when the state is over 4 x the text's UTF-8 bytes plus this. */
  churnFloor: 64 * KIB,
});
export type DocStoreLimits = { -readonly [K in keyof typeof DOC_STORE_LIMITS]: number };
/** D1b: how often the app's timer calls sweep() (app.ts); a doc idle for idleMs is dropped within this much more. */
export const DOC_SWEEP_MS = 15_000;

/** The one root type of a doc. */
export const DOC_ROOT = "content";

export const DOC_NOT_FOUND = "Doc not found";
export const DOC_FULL = "This doc is full";
export const ROOM_DOCS_FULL = "This room's documents are full (64 MiB)";
export const TOO_MANY_DOCS = `A room holds at most ${MAX_DOCS_PER_ROOM} docs. Archive one first.`;
/** D1b: agent-made live docs may not pass MAX_AGENT_DOCS_PER_ROOM of a room's MAX_DOCS_PER_ROOM. */
export const AGENTS_DOCS_FULL = "Agents have filled their share of this room's docs";
export const DOC_BUSY = "Too many docs are open on this server right now. Try again in a minute";
export const DOC_RESET = "The doc was reset. Open it again";
export const BAD_UPDATE = "That change does not fit this doc";
export const NO_CANVAS_YET = "Canvas docs are not built yet";
/** MODEL-DOCS-SPEC CAD1a: kind `model` with models on, until CAD1c builds model creation (docs/service.ts docKind). */
export const NO_MODEL_YET = "Model docs are not built yet";
export const staleVersion = (base: number) => `The doc changed since version ${base}, read it again`;

/** The most text a doc of this kind holds, in UTF-16 units (what Y.Text's length counts). */
export const textCapOf = (kind: DocKind): number => (kind === "mermaid" ? MERMAID_TEXT_MAX : DOC_TEXT_MAX);
export const tooLong = (kind: DocKind) =>
  kind === "mermaid"
    ? `A Mermaid diagram holds at most ${MERMAID_TEXT_MAX.toLocaleString("en-US")} characters`
    : `A doc holds at most ${DOC_TEXT_MAX.toLocaleString("en-US")} characters`;

/** Every loaded doc is held open by a socket: D2 answers doc.refused {reason: 'busy'}. */
export class DocBusyError extends HttpError {
  readonly reason = "busy" as const;
  constructor() {
    super(503, DOC_BUSY);
  }
}

const utf8 = new TextEncoder();
const utf8Bytes = (s: string): number => utf8.encode(s).length;

// ---------------------------------------------------------------- shapes

/** What a read hands back. `version` is docs.seq; `epoch` rises on every compact. */
export interface DocSnapshot {
  id: string;
  roomId: string;
  kind: DocKind;
  text: string;
  version: number;
  epoch: number;
  deleted: boolean;
}

/** What a write hands back. `update` is the Yjs update that was stored (null when nothing changed). */
export interface DocWrite {
  changed: boolean;
  version: number;
  epoch: number;
  update: Uint8Array | null;
  /** replaceText only: the diff it applied. */
  diff?: TextDiff;
}

/**
 * D1b: what a caller adds inside a write's own transaction. `guard` runs right after the room lock (LOCK ORDER step 1),
 * before anything is counted or written: it reads rows again under that lock and throws to refuse. `after` runs once
 * the row is written (the audit row). Neither runs for a write that changes nothing.
 */
export interface WriteHooks {
  guard?: (tx: Tx) => Promise<void>;
  after?: (tx: Tx, docId: string) => Promise<void>;
}

export interface CreateDocInput {
  roomId: string;
  kind: DocKind;
  title: string;
  text?: string;
  by: Actor;
  hooks?: WriteHooks;
}

/**
 * D2: one stored change, told to the listener on the doc's chain right after its row committed and before any fold, so
 * a socket that opens the doc after it gets the change in its state and one that opened before gets it here. `origin`
 * is what the caller passed (D2: the sending socket, which gets an ack instead of its own echo; `rest:<actor>` for a
 * POST; none when the server wrote the change itself). `epoch` is the epoch
 * the update was made in.
 */
export interface StoredChange {
  docId: string;
  roomId: string;
  by: Actor;
  version: number;
  epoch: number;
  update: Uint8Array;
  origin?: string;
}

/** D2: what the live side hears from the store. Both are called on the doc's chain and must not throw or wait. */
export interface DocStoreListener {
  onWrite?: (change: StoredChange) => void;
  onReset?: (reset: { docId: string; roomId: string; epoch: number }) => void;
}

/** D2: what a socket's open hands back: the Yjs update its state vector lacks, the doc's vector, version and epoch. */
export interface OpenedState {
  docId: string;
  roomId: string;
  update: Uint8Array;
  sv: Uint8Array;
  version: number;
  epoch: number;
}

export interface DocStoreOptions extends Partial<DocStoreLimits> {
  /** Called after a compact with the doc's new epoch (D2 sends doc.reset {epoch} to its open sockets). */
  onReset?: (reset: { docId: string; roomId: string; epoch: number }) => void;
}

/** One loaded doc. `doc` is null until loaded and after a drop. */
interface Entry {
  id: string;
  roomId: string;
  kind: DocKind;
  doc: Y.Doc | null;
  seq: number;
  epoch: number;
  deleted: boolean;
  /** Changes in doc_updates not yet folded, and their bytes. */
  rows: number;
  rowBytes: number;
  /** The merged state's size: exact after a load or fold, an upper bound (plus each stored update) between. */
  stateBytes: number;
  lastUsed: number;
  chain: Promise<unknown>;
  /** Set when the entry leaves the map: operations queued on it start again on a new entry. */
  dropped: boolean;
  /** Loaded for one call only (every loaded doc was held open): never in the map. */
  transient: boolean;
}

type Mode = "keep" | "open";
const RETRY = Symbol("retry");
/** How many times a whole-text write with no baseVersion loads the doc again after finding its copy behind. */
const STALE_TRIES = 3;

/**
 * The write's UPDATE found the docs row live but not as this copy knows it: another copy compacted it (a new epoch) or,
 * for a whole-text write, stored a change first (a new seq). Nothing was written; the copy is dropped.
 */
class StaleCopy extends Error {}

const text$ = (doc: Y.Doc): Y.Text => doc.getText(DOC_ROOT);

/** Run `fn` on `doc` and hand back the update it made (null when it changed nothing). */
function capture(doc: Y.Doc, fn: () => void): Uint8Array | null {
  const parts: Uint8Array[] = [];
  const on = (u: Uint8Array) => parts.push(u);
  doc.on("update", on);
  try {
    fn();
  } finally {
    doc.off("update", on);
  }
  if (!parts.length) return null;
  return parts.length === 1 ? parts[0] : Y.mergeUpdates(parts);
}

/** A Y.Doc holding `text` and nothing else (a new doc, a compact). */
function docFromText(text: string): Y.Doc {
  const doc = new Y.Doc();
  if (text) text$(doc).insert(0, text);
  return doc;
}

// ---------------------------------------------------------------- the store

export class DocStore {
  readonly limits: DocStoreLimits;
  private readonly loaded = new Map<string, Entry>();
  /** Open sockets per doc (D2's doc.open and doc.close), kept apart from entries so a dropped entry keeps them. */
  private readonly holds = new Map<string, number>();
  private readonly onReset?: DocStoreOptions["onReset"];
  /** D2: the live side (docs/socket.ts), set once the app's hub is up. */
  private listener: DocStoreListener = {};

  constructor(private readonly ctx: { db: Db } & Clocked, opts: DocStoreOptions = {}) {
    const { onReset, ...nums } = opts;
    this.limits = { ...DOC_STORE_LIMITS };
    for (const [k, v] of Object.entries(nums)) if (v !== undefined) this.limits[k as keyof DocStoreLimits] = v;
    this.onReset = onReset;
  }

  /** D2: who hears every stored change and every compact (docs/socket.ts DocLive). One listener; a second replaces it. */
  listen(listener: DocStoreListener): void {
    this.listener = listener;
  }

  /** PHASE3-SPEC D4b: more ears on every stored change, beside the listener (docs/limits.ts DocRuns: a person's change). */
  private readonly hearers: ((change: StoredChange) => void)[] = [];
  /** Hear every stored change from now on, as the listener does (on the doc's chain; must not throw or wait). */
  hear(fn: (change: StoredChange) => void): void {
    this.hearers.push(fn);
  }

  // ------------------------------------------------ what tests and D2 look at

  /** How many docs are loaded in this process (never over limits.maxLoaded). */
  get loadedCount(): number {
    return this.loaded.size;
  }

  isLoaded(docId: string): boolean {
    return this.loaded.has(canonId(docId));
  }

  heldCount(docId: string): number {
    return this.holds.get(canonId(docId)) ?? 0;
  }

  // ------------------------------------------------ create

  /**
   * A new doc at version 1 and epoch 1, its text stored as a folded state (no doc_updates row). 409 at 200 live docs a
   * room or when its state would pass the room's 64 MiB; 404 when the room is gone. Titles and who may create are D1b's.
   */
  async createDoc(input: CreateDocInput): Promise<DocSnapshot> {
    const roomId = canonId(input.roomId);
    if (!isUuid(roomId)) throw new HttpError(404, ROOM_NOT_FOUND);
    if (input.kind === "canvas") throw new HttpError(400, NO_CANVAS_YET);
    const text = input.text ?? "";
    this.checkText(input.kind, text);
    const fresh = docFromText(text);
    const state = Y.encodeStateAsUpdate(fresh);
    fresh.destroy();
    const id = await this.ctx.db.transaction(async (tx) => {
      // NO KEY UPDATE: two creates in one room queue here, so the count below is the count the insert lands on.
      const [room] = await tx.select({ id: rooms.id, deletedAt: rooms.deletedAt }).from(rooms).where(eq(rooms.id, roomId)).for("no key update");
      if (!room || room.deletedAt) throw new HttpError(404, ROOM_NOT_FOUND);
      await input.hooks?.guard?.(tx);
      await roomForOneMoreDoc(tx, roomId, input.by.type === "agent");
      await this.checkRoomBytes(tx, roomId, state.length);
      const at = stamp(this.ctx);
      const [row] = await tx.insert(docs).values({
        roomId, kind: input.kind, title: input.title,
        createdByType: input.by.type, createdById: input.by.id, createdAt: at,
        updatedByType: input.by.type, updatedById: input.by.id, updatedAt: at,
        seq: 1, text, state, stateSeq: 1, epoch: 1,
      }).returning({ id: docs.id });
      // MODEL-DOCS-SPEC CAD1c: a model's first text-hash row, in the doc's own transaction.
      if (input.kind === "model") await recordModelText(tx, row.id, 1, text, at);
      await input.hooks?.after?.(tx, row.id);
      return row.id;
    });
    return { id, roomId, kind: input.kind, text, version: 1, epoch: 1, deleted: false };
  }

  // ------------------------------------------------ reads

  /** The doc as it is now (deleted ones too: `deleted` says so; who may see it is D1b's). 404 for an unknown id. */
  read(docId: string): Promise<DocSnapshot> {
    return this.run(docId, "keep", async (e) => this.snapshot(e));
  }

  /** The Yjs update a client holding state vector `sv` lacks (all of it without one), for D1b's GET /docs/:id/state. */
  encodeState(docId: string, sv?: Uint8Array): Promise<{ update: Uint8Array; sv: Uint8Array; version: number; epoch: number }> {
    return this.run(docId, "keep", async (e) => {
      let update: Uint8Array;
      try {
        update = sv ? Y.encodeStateAsUpdate(e.doc!, sv) : Y.encodeStateAsUpdate(e.doc!);
      } catch {
        throw new HttpError(400, "That state vector can't be read");
      }
      return { update, sv: Y.encodeStateVector(e.doc!), version: e.seq, epoch: e.epoch };
    });
  }

  // ------------------------------------------------ sockets (D2)

  /** A socket opens the doc: it stays loaded until every holder closes it. DocBusyError when every loaded doc is held. */
  open(docId: string): Promise<DocSnapshot> {
    return this.run(docId, "open", async (e) => {
      if (e.deleted) throw new HttpError(404, DOC_NOT_FOUND);
      this.holds.set(e.id, (this.holds.get(e.id) ?? 0) + 1);
      return this.snapshot(e);
    });
  }

  /**
   * D2: a socket opens (or opens again) the doc and gets the update its state vector `sv` lacks (all of it without one).
   * `hold` takes one hold (a first open; a re-open on the same socket keeps the one it has); as a function it is asked on
   * the chain, after `opened`, so the caller decides from what is true then. `opened` runs on the doc's chain once the
   * state is encoded, before any later change to the doc, so the live side registers the socket there and misses
   * nothing. DocBusyError when every loaded doc is held; 404 for a deleted doc; 400 for a vector that can't be read.
   */
  openState(
    docId: string, opts: { sv?: Uint8Array; hold: boolean | (() => boolean); opened?: (s: OpenedState) => void },
  ): Promise<OpenedState> {
    return this.run(docId, "open", async (e) => {
      if (e.deleted) throw new HttpError(404, DOC_NOT_FOUND);
      let update: Uint8Array;
      try {
        update = opts.sv ? Y.encodeStateAsUpdate(e.doc!, opts.sv) : Y.encodeStateAsUpdate(e.doc!);
      } catch {
        throw new HttpError(400, "That state vector can't be read");
      }
      const out: OpenedState = { docId: e.id, roomId: e.roomId, update, sv: Y.encodeStateVector(e.doc!), version: e.seq, epoch: e.epoch };
      opts.opened?.(out); // first: if it throws, no hold was taken
      if (typeof opts.hold === "function" ? opts.hold() : opts.hold) this.holds.set(e.id, (this.holds.get(e.id) ?? 0) + 1);
      return out;
    });
  }

  /** A socket closes the doc: one hold less, then a fold (the spec's "on close"). */
  async close(docId: string): Promise<void> {
    const id = canonId(docId);
    const held = this.holds.get(id) ?? 0;
    if (held <= 1) this.holds.delete(id);
    else this.holds.set(id, held - 1);
    const e = this.loaded.get(id);
    if (!e) return;
    await this.enqueue(e, async () => {
      if (!e.dropped && e.doc) await this.foldQuietly(e);
    });
  }

  // ------------------------------------------------ writes

  /**
   * Make the doc's text `text` through the bounded diff (docs/diff.ts), as one change. The same text is a no-op (no row,
   * no new version). 400 over the kind's cap or for text that can't be stored; 409 on a stale `baseVersion`, when the
   * room is full, or when the text itself is over the state cap; 404 for an unknown or deleted doc or room.
   * PHASE3-SPEC D4b (2026-12-05): `text` may be a function of the doc's current text (find-and-replace edits): it runs
   * on the doc's chain, after the baseVersion check, against the text as it stands when the change is applied (again on
   * a fresh load if this copy turns out behind), and throws to refuse with nothing changed.
   */
  replaceText(
    docId: string, by: Actor, text: string | ((current: string) => string),
    opts: { baseVersion?: number; hooks?: WriteHooks; origin?: string } = {},
  ): Promise<DocWrite> {
    let tries = 0;
    return this.run(docId, "keep", async (e) => {
      if (e.deleted) throw new HttpError(404, DOC_NOT_FOUND);
      if (opts.baseVersion !== undefined && opts.baseVersion !== e.seq) throw new HttpError(409, staleVersion(opts.baseVersion));
      const next = typeof text === "function" ? text(text$(e.doc!).toString()) : text;
      this.checkText(e.kind, next);
      let diff: TextDiff | undefined;
      const change = (doc: Y.Doc) => capture(doc, () => { diff = replaceYText(text$(doc), next); });
      try {
        // The diff was taken against this copy's text, so the database must still be at this copy's seq and epoch.
        const out = await this.write(e, by, change, true, false, opts.hooks, true, opts.origin);
        return { ...out, ...(diff ? { diff } : {}) };
      } catch (err) {
        if (!(err instanceof StaleCopy)) throw err;
        // This copy was behind (another copy wrote or compacted). Load the doc again: the baseVersion check then
        // answers 409 if the version moved, and a write with no baseVersion is made on the current text.
        if (++tries >= STALE_TRIES) throw new HttpError(409, staleVersion(opts.baseVersion ?? e.seq));
        return RETRY;
      }
    });
  }

  /**
   * Apply one Yjs update from an editor (D2's doc.update and POST /docs/:id/updates; D2 checks the update's structs
   * first). An update that leaves pending structs or deletes, passes the text cap or holds text that can't be stored is
   * refused and the in-memory doc reloaded. `epoch`, when given, must be the doc's (409 otherwise). When the update would
   * push the state past 2 MiB the doc is compacted and the update refused (409 DOC_RESET): it was made against the old
   * epoch, so the editor opens again and sends its text afresh.
   * D2: `hooks.guard` asks the sender's rights again inside the write's transaction (a member gone, demoted or muted
   * since the frame arrived is refused there and nothing is stored); `origin` is handed to the listener.
   */
  applyUpdate(
    docId: string, by: Actor, update: Uint8Array, opts: { epoch?: number; hooks?: WriteHooks; origin?: string } = {},
  ): Promise<DocWrite> {
    return this.run(docId, "keep", async (e) => {
      if (e.deleted) throw new HttpError(404, DOC_NOT_FOUND);
      if (opts.epoch !== undefined && opts.epoch !== e.epoch) throw new HttpError(409, DOC_RESET);
      const change = (doc: Y.Doc) => {
        let made: Uint8Array | null;
        try {
          made = capture(doc, () => Y.applyUpdate(doc, update));
        } catch {
          throw new HttpError(400, BAD_UPDATE);
        }
        if (doc.store.pendingStructs || doc.store.pendingDs) throw new HttpError(400, BAD_UPDATE);
        const t = text$(doc);
        if (t.length > textCapOf(e.kind)) throw new HttpError(400, tooLong(e.kind));
        const why = unstorable(t.toString());
        if (why) throw new HttpError(400, why);
        return made;
      };
      try {
        return await this.write(e, by, change, false, false, opts.hooks, false, opts.origin);
      } catch (err) {
        // Another copy compacted the doc: the update names the old epoch's items, so the editor opens it again.
        if (err instanceof StaleCopy) throw new HttpError(409, DOC_RESET);
        throw err;
      }
    });
  }

  // ------------------------------------------------ fold, compact, sweep

  /** Fold now (tests; the automatic folds call the same code). */
  fold(docId: string): Promise<void> {
    return this.run(docId, "keep", async (e) => { await this.settle(e, "fold"); });
  }

  /** Compact by hand (D4a): rebuild from the text, epoch + 1, onReset. Returns the new epoch. */
  compact(docId: string): Promise<number> {
    return this.run(docId, "keep", async (e) => {
      if (e.deleted) throw new HttpError(404, DOC_NOT_FOUND);
      await this.settle(e, "compact");
      return e.epoch;
    });
  }

  /** Fold and drop every doc no socket holds that has gone unused for limits.idleMs. Resolves when they are folded. */
  async sweep(now: number = msOf(this.ctx)): Promise<void> {
    const idle = [...this.loaded.values()].filter((e) => !this.heldCount(e.id) && now - e.lastUsed >= this.limits.idleMs);
    await Promise.all(idle.map((e) => this.evict(e)));
  }

  /**
   * D1b: the docs row changed outside this store (a delete or a restore set deleted_at): fold and drop the loaded copy,
   * so the next call reads the row again. Resolves once the copy is gone.
   */
  async forget(docId: string): Promise<void> {
    const e = this.loaded.get(canonId(docId));
    if (e) await this.evict(e);
  }

  /** Fold and drop every loaded doc (shutdown). */
  async shutdown(): Promise<void> {
    await Promise.all([...this.loaded.values()].map((e) => this.evict(e)));
    this.holds.clear();
  }

  // ------------------------------------------------ the chain

  /**
   * Run `fn` on the doc's chain, loading it first. A call that finds its entry dropped (evicted, or dropped after a
   * failed persist) while it waited starts again on a fresh entry, which loads the doc from the database; so does a
   * call whose `fn` hands back RETRY (it dropped the entry itself).
   */
  private async run<T>(docId: string, mode: Mode, fn: (e: Entry) => Promise<T | typeof RETRY>): Promise<T> {
    const id = canonId(docId);
    if (!isUuid(id)) throw new HttpError(404, DOC_NOT_FOUND);
    for (;;) {
      const e = this.entryFor(id, mode);
      const out = await this.enqueue(e, async () => {
        if (e.dropped) return RETRY;
        if (!e.doc) {
          try {
            await this.load(e);
          } catch (err) {
            this.drop(e);
            throw err;
          }
        }
        e.lastUsed = msOf(this.ctx);
        try {
          return await fn(e);
        } finally {
          e.lastUsed = msOf(this.ctx);
          if (e.transient) {
            e.doc?.destroy();
            e.doc = null;
          }
        }
      });
      if (out !== RETRY) return out as T;
    }
  }

  private enqueue<T>(e: Entry, fn: () => Promise<T>): Promise<T> {
    const p = e.chain.then(fn);
    e.chain = p.catch(() => undefined);
    return p;
  }

  /** The doc's entry: loaded, newly admitted (evicting the least recently used unheld doc when full), or transient. */
  private entryFor(id: string, mode: Mode): Entry {
    const had = this.loaded.get(id);
    if (had) return had;
    const fresh: Entry = {
      id, roomId: "", kind: "markdown", doc: null, seq: 0, epoch: 0, deleted: false, rows: 0, rowBytes: 0, stateBytes: 0,
      lastUsed: msOf(this.ctx), chain: Promise.resolve(), dropped: false, transient: false,
    };
    if (this.loaded.size >= this.limits.maxLoaded) {
      let victim: Entry | null = null;
      for (const e of this.loaded.values()) {
        if (this.heldCount(e.id)) continue;
        if (!victim || e.lastUsed < victim.lastUsed) victim = e;
      }
      if (!victim) {
        if (mode === "open") throw new DocBusyError();
        fresh.transient = true; // a REST read or write: loaded for this call only
        return fresh;
      }
      void this.evict(victim);
    }
    this.loaded.set(id, fresh);
    return fresh;
  }

  /** Take the entry out of the map at once; fold it once the operation running on it (if any) is done. */
  private evict(e: Entry): Promise<void> {
    if (this.loaded.get(e.id) === e) this.loaded.delete(e.id);
    e.dropped = true;
    return this.enqueue(e, async () => {
      try {
        if (e.doc) await this.foldQuietly(e);
      } finally {
        e.doc?.destroy();
        e.doc = null;
      }
    });
  }

  /** Forget the in-memory doc now (memory may be ahead of the database): the next call loads it again. */
  private drop(e: Entry): void {
    if (this.loaded.get(e.id) === e) this.loaded.delete(e.id);
    e.dropped = true;
    e.doc?.destroy();
    e.doc = null;
  }

  // ------------------------------------------------ load and persist

  /**
   * Load the doc: its folded state plus every row after state_seq, read under one FOR SHARE on the docs row so a fold
   * can't commit between the two reads.
   */
  private async load(e: Entry): Promise<void> {
    const got = await this.ctx.db.transaction(async (tx) => {
      const [row] = await tx.select({
        roomId: docs.roomId, kind: docs.kind, seq: docs.seq, text: docs.text, state: docs.state, stateSeq: docs.stateSeq,
        epoch: docs.epoch, deletedAt: docs.deletedAt,
      }).from(docs).where(eq(docs.id, e.id)).for("share");
      if (!row) return null;
      const rows = await tx.select({ update: docUpdates.update }).from(docUpdates)
        .where(and(eq(docUpdates.docId, e.id), gt(docUpdates.seq, row.stateSeq))).orderBy(asc(docUpdates.seq));
      return { row, rows };
    });
    if (!got) throw new HttpError(404, DOC_NOT_FOUND);
    const { row, rows } = got;
    let doc: Y.Doc;
    if (row.state) {
      doc = new Y.Doc();
      Y.applyUpdate(doc, row.state);
    } else {
      // No state stored (a row written outside this store): build it from the text and store it, so every later update
      // refers to items the database has.
      doc = docFromText(row.text);
      if (row.text) {
        const done = await this.ctx.db.update(docs).set({ state: Y.encodeStateAsUpdate(doc) })
          .where(and(eq(docs.id, e.id), isNull(docs.state))).returning({ id: docs.id });
        if (!done.length) {
          doc.destroy();
          return this.load(e); // another writer stored one first: read it
        }
      }
    }
    let rowBytes = 0;
    for (const r of rows) {
      Y.applyUpdate(doc, r.update);
      rowBytes += r.update.length;
    }
    e.doc?.destroy();
    e.doc = doc;
    e.roomId = row.roomId;
    e.kind = row.kind as DocKind;
    e.seq = row.seq;
    e.epoch = row.epoch;
    e.deleted = row.deletedAt !== null;
    e.rows = rows.length;
    e.rowBytes = rowBytes;
    e.stateBytes = Y.encodeStateAsUpdate(doc).length;
  }

  /**
   * One change: `change` mutates the in-memory doc and hands back its update (null: nothing changed); then the state cap,
   * then the row. Any refusal or failure after the in-memory doc changed drops it, so memory never runs ahead of the
   * database. `retry`: a change that can be made again on a compacted doc (a whole text), so the state cap compacts
   * and retries once; a raw update can't be (it names the old epoch's items), so it is refused with DOC_RESET.
   * The UPDATE matches only the epoch this copy holds, and with `sameSeq` (a whole text, diffed against this copy) only
   * its seq too: a copy another one compacted or wrote past stores nothing and StaleCopy is thrown. (Two copies of one
   * doc exist when an evicted entry is still folding beside a new one, for a transient entry, and across processes.)
   */
  private async write(
    e: Entry, by: Actor, change: (doc: Y.Doc) => Uint8Array | null, retry: boolean, compacted = false, hooks?: WriteHooks,
    sameSeq = false, origin?: string,
  ): Promise<DocWrite> {
    let update: Uint8Array | null;
    try {
      update = change(e.doc!);
    } catch (err) {
      this.drop(e);
      throw err;
    }
    if (!update) return { changed: false, version: e.seq, epoch: e.epoch, update: null };

    if (e.stateBytes + update.length > this.limits.stateMax) {
      const actual = Y.encodeStateAsUpdate(e.doc!).length;
      if (actual > this.limits.stateMax) {
        if (utf8Bytes(text$(e.doc!).toString()) > this.limits.stateMax) {
          this.drop(e); // the change is in memory only; the database still has the doc as it was
          throw new HttpError(409, DOC_FULL);
        }
        if (!compacted) {
          // Forget the change (load the doc again from the database), compact it, and make the change once more on the
          // compacted doc. A raw update can't be made again (it names the old epoch's items): it is refused instead.
          e.doc!.destroy();
          e.doc = null;
          try {
            // The caller's rights first, under the room lock as in the write itself: a caller the guard would refuse
            // must not reset the doc for every open editor.
            if (hooks?.guard) {
              await this.ctx.db.transaction(async (tx) => {
                await shareRoom(tx, e.roomId);
                await hooks.guard!(tx);
              });
            }
            await this.load(e);
            await this.settle(e, "compact");
          } catch (err) {
            this.drop(e);
            throw err;
          }
          if (e.dropped || !retry) throw new HttpError(409, DOC_RESET); // dropped: another writer moved the doc meanwhile
          return this.write(e, by, change, false, true, hooks, sameSeq, origin);
        }
        // Already compacted once in this call and the text itself is within the cap: the write goes ahead (the spec's
        // "409 only if the text itself is over").
      }
      e.stateBytes = actual;
    }

    // MODEL-DOCS-SPEC CAD1c: a model's text after this change, for its text-hash row (the change is in memory already).
    const modelText = e.kind === "model" ? text$(e.doc!).toString() : null;
    let stored: { seq: number };
    try {
      stored = await this.ctx.db.transaction(async (tx) => {
        await shareRoom(tx, e.roomId); // LOCK ORDER step 1; 404 when the room was deleted
        await hooks?.guard?.(tx); // D1b: rights asked again under the room lock
        const at = stamp(this.ctx);
        const [row] = await tx.update(docs)
          .set({ seq: sql`${docs.seq} + 1`, updatedByType: by.type, updatedById: by.id, updatedAt: at })
          .where(and(
            eq(docs.id, e.id), isNull(docs.deletedAt), eq(docs.epoch, e.epoch), ...(sameSeq ? [eq(docs.seq, e.seq)] : []),
          ))
          .returning({ seq: docs.seq });
        if (!row) {
          const [live] = await tx.select({ id: docs.id }).from(docs).where(and(eq(docs.id, e.id), isNull(docs.deletedAt)));
          if (!live) throw new HttpError(404, DOC_NOT_FOUND);
          throw new StaleCopy();
        }
        await this.checkRoomBytes(tx, e.roomId, update!.length);
        await tx.insert(docUpdates).values({ docId: e.id, seq: row.seq, update: update!, actorType: by.type, actorId: by.id, at: stamp(this.ctx) });
        // MODEL-DOCS-SPEC CAD1c: the per-kind hook, after the seq update: one text-hash row for a model's new text.
        if (modelText !== null) await recordModelText(tx, e.id, row.seq, modelText, at);
        await hooks?.after?.(tx, e.id);
        return row;
      });
    } catch (err) {
      this.drop(e);
      throw err;
    }

    const epoch = e.epoch;
    // D2: the change is stored; the live side relays it now, on this chain, before a fold could compact the doc.
    this.told({ docId: e.id, roomId: e.roomId, by, version: stored.seq, epoch, update, ...(origin ? { origin } : {}) });
    if (stored.seq !== e.seq + 1) {
      // Another writer (another process, or a dropped entry finishing) stored changes this doc has not seen: the row
      // is safe in the database; this copy is behind, so drop it and let the next call load them all.
      this.drop(e);
      return { changed: true, version: stored.seq, epoch, update };
    }
    e.seq = stored.seq;
    e.rows++;
    e.rowBytes += update.length;
    e.stateBytes += update.length;
    // `epoch` was read before this fold: if the fold compacts, `update` still belongs to the epoch it was made in, and
    // D2 relays it under that epoch (editors already reset to the new one leave it).
    if (e.rows >= this.limits.foldRows || e.rowBytes >= this.limits.foldBytes) await this.foldQuietly(e);
    return { changed: true, version: stored.seq, epoch, update };
  }

  /** D2: tell the listener of a stored change; a listener that throws never fails the write (it has committed). */
  private told(change: StoredChange): void {
    try {
      this.listener.onWrite?.(change);
    } catch {
      /* relaying is best-effort: an editor that missed it meets the version gap on its next open */
    }
    for (const hear of this.hearers) {
      try {
        hear(change);
      } catch {
        /* the same: the change has committed */
      }
    }
  }

  /** A fold that never fails the call it runs in: the rows stay and the next fold tries again. */
  private async foldQuietly(e: Entry): Promise<void> {
    try {
      await this.settle(e, "fold");
    } catch {
      /* the database is unchanged by a failed fold; memory still equals it */
    }
  }

  /**
   * FOLD or COMPACT the entry. Fold: the merged state, the text and state_seq written, folded rows deleted, one
   * `doc.edit.live` audit row per actor with its count; a fold whose state has grown past 4 x the text's UTF-8 bytes
   * plus 64 KiB compacts instead. Compact: the same, from a Y.Doc rebuilt from the text, epoch + 1, then onReset.
   * Under the docs row FOR UPDATE; if the row's seq or epoch is not this entry's, another writer moved it: the entry is
   * dropped and nothing is written.
   */
  private async settle(e: Entry, mode: "fold" | "compact"): Promise<void> {
    if (!e.doc) return;
    if (mode === "fold" && e.rows === 0) return;
    const text = text$(e.doc).toString();
    let state = Y.encodeStateAsUpdate(e.doc);
    const compact = mode === "compact" || state.length > 4 * utf8Bytes(text) + this.limits.churnFloor;
    let fresh: Y.Doc | null = null;
    if (compact) {
      fresh = docFromText(text);
      state = Y.encodeStateAsUpdate(fresh);
    }
    const seq = e.seq;
    const epoch = e.epoch;
    const out = await this.ctx.db.transaction(async (tx) => {
      const [row] = await tx.select({ seq: docs.seq, epoch: docs.epoch, roomId: docs.roomId }).from(docs).where(eq(docs.id, e.id)).for("update");
      if (!row) return { gone: true as const };
      // A compact leaves seq alone, so the epoch is what tells a copy another one compacted from the current one.
      if (row.seq !== seq || row.epoch !== epoch) return { stale: true as const };
      const byActor = await tx.select({ type: docUpdates.actorType, id: docUpdates.actorId, n: count() }).from(docUpdates)
        .where(and(eq(docUpdates.docId, e.id), lte(docUpdates.seq, seq)))
        .groupBy(docUpdates.actorType, docUpdates.actorId)
        .orderBy(docUpdates.actorType, docUpdates.actorId);
      for (const a of byActor) {
        await tx.insert(auditLog).values({
          actorType: a.type, actorId: a.id, action: "doc.edit.live", roomId: row.roomId, target: `doc:${e.id}`,
          count: Number(a.n), at: stamp(this.ctx),
        });
      }
      const [set] = await tx.update(docs)
        .set({ state, text, stateSeq: seq, ...(compact ? { epoch: sql`${docs.epoch} + 1` } : {}) })
        .where(eq(docs.id, e.id))
        .returning({ epoch: docs.epoch });
      await tx.delete(docUpdates).where(and(eq(docUpdates.docId, e.id), lte(docUpdates.seq, seq)));
      return { epoch: set.epoch, roomId: row.roomId };
    }).catch((err) => {
      fresh?.destroy();
      throw err;
    });
    if ("gone" in out || "stale" in out) {
      fresh?.destroy();
      this.drop(e);
      return;
    }
    e.rows = 0;
    e.rowBytes = 0;
    e.stateBytes = state.length;
    if (compact && fresh) {
      e.doc.destroy();
      e.doc = fresh;
      e.epoch = out.epoch;
      const reset = { docId: e.id, roomId: out.roomId, epoch: out.epoch };
      try {
        this.onReset?.(reset);
      } catch {
        /* telling open sockets is best-effort: they meet the new epoch on their next update */
      }
      try {
        this.listener.onReset?.(reset); // D2: doc.reset {epoch} to the open sockets
      } catch {
        /* the same rule */
      }
    }
  }

  // ------------------------------------------------ checks

  private snapshot(e: Entry): DocSnapshot {
    return { id: e.id, roomId: e.roomId, kind: e.kind, text: text$(e.doc!).toString(), version: e.seq, epoch: e.epoch, deleted: e.deleted };
  }

  /** A whole text for a doc of this kind: storable, no agent key, within the kind's cap (400 otherwise). */
  private checkText(kind: DocKind, text: string): void {
    refuseText(text);
    if (text.length > textCapOf(kind)) throw new HttpError(400, tooLong(kind));
  }

  /** 409 when `adding` more bytes would take the room past its budget (docs.state, doc_updates, doc_versions). */
  private async checkRoomBytes(tx: Tx, roomId: string, adding: number): Promise<void> {
    const used = await roomDocBytes(tx, roomId);
    if (used + adding > this.limits.roomBytesMax) throw new HttpError(409, ROOM_DOCS_FULL);
  }
}

/**
 * 409 unless one more live doc fits the room (MAX_DOCS_PER_ROOM), and (an agent's) one more agent-made one
 * (MAX_AGENT_DOCS_PER_ROOM, D1b). Under the room's NO KEY UPDATE (a create, docs/service.ts's restore), so two of them
 * in one room queue and the counts are the ones the write lands on.
 */
export async function roomForOneMoreDoc(tx: Tx, roomId: string, byAgent: boolean): Promise<void> {
  const live = and(eq(docs.roomId, roomId), isNull(docs.deletedAt));
  const [{ n }] = await tx.select({ n: count() }).from(docs).where(live);
  if (Number(n) >= MAX_DOCS_PER_ROOM) throw new HttpError(409, TOO_MANY_DOCS);
  if (!byAgent) return;
  const [{ agentMade }] = await tx.select({ agentMade: count() }).from(docs).where(and(live, eq(docs.createdByType, "agent")));
  if (Number(agentMade) >= MAX_AGENT_DOCS_PER_ROOM) throw new HttpError(409, AGENTS_DOCS_FULL);
}

/**
 * The bytes a room's documents hold, as the 64 MiB budget counts them: every doc's folded state, its unfolded rows and
 * its saved versions' text (deleted docs too, until they are purged). Canvas rows join in K1a.
 */
export async function roomDocBytes(db: Db | Tx, roomId: string): Promise<number> {
  // One statement (a write runs it every time): three sums as scalar subqueries, read off the room's own row. Written
  // with aliases of its own (drizzle leaves column names unqualified inside sql``, which is ambiguous here).
  const [r] = await db.select({
    n: sql<number>`(
      (select coalesce(sum(octet_length(d.state)), 0) from docs d where d.room_id = ${roomId})
      + (select coalesce(sum(octet_length(u."update")), 0) from doc_updates u join docs d on d.id = u.doc_id where d.room_id = ${roomId})
      + (select coalesce(sum(octet_length(v.text)), 0) from doc_versions v join docs d on d.id = v.doc_id where d.room_id = ${roomId})
    )::bigint`.mapWith(Number),
  }).from(rooms).where(eq(rooms.id, roomId));
  return r?.n ?? 0;
}
