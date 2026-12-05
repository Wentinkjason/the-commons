// What: live co-editing on the /ws hub (PHASE3-SPEC D2). People's sockets open a doc, send Yjs updates (base64 in the
// hub's JSON frames), get everyone else's, see each other's cursors and close it again; one update too big for a frame
// goes by POST /docs/:id/updates. Registered on the app's one hub with registerOps("doc.") (people's sockets only: an
// agent socket's doc.* op is answered {op:"error", error:"Agents edit docs over REST or MCP"}); changes, resets and
// cursors travel on the bus's own doc channel (live/bus.ts publishDoc), never as room events.
//   Ops a socket sends: doc.open {docId, sv?} -> doc.state {epoch, version, sv, canEdit, present, update | stateUrl}
//   or doc.refused {reason}; doc.update {docId, epoch, update} -> doc.ack {version}, everyone else in the doc gets
//   doc.update {version, update, by} (or stateUrl when it is large), a refusal is doc.rejected {reason} and closes the doc
//   on that socket; doc.presence {docId, cursor} -> the others get {actor, socket, cursor}; doc.close -> doc.closed.
//   The server sends doc.reset {epoch} after a compact, and doc.closed {reason} when the doc is deleted, the member
//   leaves the room or the room is deleted.
//   Every frame is judged when it arrives, not only at open: the read-scope predicate on each open, cursor and update,
//   and for an update the write verb too, asked again inside the store's write under the room lock (docs/service.ts
//   liveWriteHooks), so a member who left, was demoted, muted or lost sight of the doc stops writing at once; a leave or
//   a deleted doc or room closes the doc on their sockets, so they stop receiving its text. An update made in an old
//   epoch is refused with reason `reset` ("The doc was reset. Open it again").
// Why: typing must reach the others in well under a second without a second socket server, and a browser's bytes must
// never put anything but plain text into the doc (docs/updates.ts checkUpdate) or claim another editor's Yjs client id
// (which would make Yjs drop that editor's next change as already seen).
// How it works:
//   - Order: the store tells this module of each stored change on the doc's own chain (docs/store.ts listen), right
//     after the row commits; a socket registers itself for the doc on that same chain when its open encodes the state
//     (openState's `opened`). So each change reaches an open socket exactly once, either in its state or relayed.
//     Once registered, the open asks the membership again (a leave that landed before it registered closed nothing)
//     and only then sends doc.state; frames for the doc wait in the session's queue until then.
//   - Limits (PHASE3-SPEC "Rate limits and caps", Hub (people)): a person's editing sockets at most 8 (a ninth that opens
//     a doc closes their oldest editing socket, code 4008), 5 open docs a socket, 10 a person; more than 30 doc ops a
//     second from one socket or 512 KB of updates a minute per member per doc: "Slow down"; at most 4 client ids an
//     update and 50 new ones per member per doc per hour; cursors 10 a second, each {anchor, head} of Yjs relative
//     positions of at most 256 bytes, else dropped. No outgoing frame carries more than 256 KiB (INLINE_MAX).
//   - No audit row per keystroke (a fold writes doc.edit.live per actor); doc.updated from typing goes out at most once
//     per doc per 10 s (the first at once, the rest from sweep(), which the app's timer calls).
//   - Client ids (repair 2026-12-04): a write binds its ids to its sender, and counts the new ones, when it starts, not
//     when the store answers, so two first writes in flight under one id can't both be stored; a write that stores
//     nothing gives them back (write(), hold(), letGo()).
// How to tell it works: docs/socket.test.ts (every test in D2's Tests line by name, with real `ws` sockets and headless
// Y.Docs), docs/socket-writes.test.ts (writes in flight together), docs/two-typists.timing.test.ts (the measurement D1a
// left open; runs only with TWO_TYPISTS=1).
// What makes it stale: D3's provider (it speaks these frames; packages/shared holds their types), a second API process
// (the doc channel must cross processes, live/bus.ts's stub says how; `present` lists only this process's sockets, and
// client id owners are per process), M2b's person mute (it reaches every update through assertCan with no change here),
// M3's suspend and ban (they delete the member row; a member.left must follow, as a leave's does).
import * as Y from "yjs";
import {
  DOC_REST_UPDATE_MAX, DOC_SOCKETS_CLOSE, DOC_SOCKET_UPDATE_MAX,
  type Actor, type DocClosedReason, type DocCursor, type DocPeer, type DocRefusedReason, type DocRejectedReason,
  type PostDocUpdateResponse,
} from "@commons/shared";
import { canonId, isUuid, keyOf, type Ctx } from "../core/common.js";
import { msOf } from "../core/clock.js";
import { limitKey, type Slot } from "../core/limits.js";
import { HttpError } from "../errors.js";
import type { BusEvent, DocBusEvent } from "../live/bus.js";
import type { LiveHub, OpFrame, OpSocket } from "../live/hub.js";
import { DOC_NOT_FOUND, DOC_RESET, DocBusyError, type DocStore, type DocWrite, type StoredChange } from "./store.js";
import { checkUpdate } from "./updates.js";
import { announceDocUpdated, canEditDoc, docForMember, liveWriteHooks, refuseTextWrite } from "./service.js";
import { DOC_WRITE_PERSON } from "./limits.js";

// ---------------------------------------------------------------- numbers and words

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** PHASE3-SPEC D2 and "Rate limits and caps" (Hub, people). Tests may lower some through DocLive's options. */
export const DOC_LIVE_LIMITS = Object.freeze({
  /** A person's sockets that hold docs open; opening on one more closes the oldest (DOC_SOCKETS_CLOSE). */
  socketsPerPerson: 8,
  docsPerSocket: 5,
  docsPerPerson: 10,
  /** doc.open, doc.update and doc.presence frames from one socket in one second (doc.close is never refused). */
  opsPerSecond: 30,
  /** Bytes of updates per member per doc in one minute (socket and REST together). */
  bytesPerMinute: 512 * 1024,
  /** Cursor frames from one socket in one second; past it they are dropped. */
  presencePerSecond: 10,
  /** Client ids a member may start using in one doc in one hour. */
  newClientsPerHour: 50,
  /** doc.updated from typing: at most one per doc in this long. */
  updatedEveryMs: 10 * SECOND,
});
export type DocLiveLimits = { -readonly [K in keyof typeof DOC_LIVE_LIMITS]: number };

/**
 * The most bytes of Yjs update sent inline in one frame. Base64 makes 4 bytes of 3, so 180 KiB of update is a frame of
 * about 240 KiB: every doc frame stays under 256 KiB, and Phase 2's 1 MiB buffered-socket cut is never reached by a doc.
 * A larger state or change is sent as `stateUrl` (GET /docs/:id/state?sv=) for the client to fetch.
 */
export const INLINE_MAX = 180 * 1024;
/** A cursor's anchor or head, as JSON, at most this many bytes. */
export const CURSOR_POSITION_MAX = 256;
/** How often the app's timer calls sweep() (the trailing doc.updated, and forgetting old counters). */
export const DOC_LIVE_SWEEP_MS = 5_000;

export const AGENTS_NO_LIVE = "Agents edit docs over REST or MCP";
export const OPEN_FIRST = "Open the doc first";
export const SLOW_DOWN = "Slow down";
export const DOC_ID_RULE = "docId must be a doc id";
export const SV_RULE = "sv must be a base64 state vector";
export const UPDATE_RULE = "update must be base64 Yjs bytes";
export const EPOCH_RULE = "epoch must be the doc's epoch from doc.state";
export const UPDATE_TOO_BIG = `One change on the socket holds at most ${DOC_SOCKET_UPDATE_MAX.toLocaleString("en-US")} bytes; send a larger one with POST /api/v1/docs/:id/updates`;
export const REST_UPDATE_TOO_BIG = "One change holds at most 512 KB. Send it in smaller pieces.";
export const SOCKET_DOCS_FULL = `At most ${DOC_LIVE_LIMITS.docsPerSocket} docs open on one connection; close one first`;
export const PERSON_DOCS_FULL = `At most ${DOC_LIVE_LIMITS.docsPerPerson} docs open at once; close one first`;
export const OLDEST_CLOSED = "You opened docs on a ninth connection, so your oldest one was closed";
export const OTHER_EDITOR = "That change uses another editor's id";
export const SAVE_FAILED = "That change could not be saved. Open the doc again";
const CURSOR_KEYS = new Set(["type", "tname", "item", "assoc"]);
/** The owner of the client ids the server itself writes with (a PUT, a restore). */
const SERVER = "server";

// ---------------------------------------------------------------- shapes

/** One doc open on one socket. `epoch`: the epoch its state was sent in; updates from another epoch don't reach it. */
interface Session {
  docId: string;
  roomId: string;
  epoch: number;
  cursor: DocCursor | null;
  /**
   * Set from the moment the open registers on the doc's chain until doc.state is sent: frames for this doc wait here,
   * so the socket gets its state first and, when the membership check after registering fails, nothing at all.
   */
  queue?: unknown[];
}

/**
 * Who writes with one Yjs client id in one doc. Bound when a write that uses it starts (before the store's await), so a
 * second write claiming it for someone else meanwhile is refused; given back when no stored change ever used it.
 */
interface ClientOwner {
  client: number;
  key: string;
  /** When it last wrote (an hour unused, it is forgotten); for one never stored, when it was bound and counted. */
  at: number;
  /** Writes in flight that use it. */
  held: number;
  /** A stored change used it: it stays bound, whatever later writes do. */
  kept: boolean;
}

/** One person's socket, from its first doc op until it is gone. */
interface SockState {
  sock: OpSocket;
  userId: string;
  docs: Map<string, Session>;
  /** When it first held a doc (the ninth-socket rule closes the oldest); reset when it holds none. */
  editingSince: number | null;
  ops: number[];
  cursors: number[];
  gone: boolean;
}

class SocketGone extends Error {}

export interface DocLiveOptions extends Partial<DocLiveLimits> {}

// ---------------------------------------------------------------- the module

export class DocLive {
  readonly limits: DocLiveLimits;
  private readonly sockets = new Map<string, SockState>();
  /** Socket ids that hold each doc open (this process). */
  private readonly byDoc = new Map<string, Set<string>>();
  /** Each person's editing sockets (those holding at least one doc). */
  private readonly byPerson = new Map<string, Set<string>>();
  /** Bytes of updates per member and doc, with when (one minute kept). */
  private readonly bytes = new Map<string, { at: number; n: number }[]>();
  /** Who writes with each Yjs client id in each doc, and when it last did (an hour unused, it is forgotten). */
  private readonly owners = new Map<string, Map<number, ClientOwner>>();
  /** When a member started using a new client id in a doc (one hour kept). */
  private readonly newIds = new Map<string, number[]>();
  /** doc.updated from typing: when it last went out per doc, and the docs owed one. */
  private readonly announced = new Map<string, number>();
  private readonly owed = new Set<string>();
  private unsubscribe: (() => void)[] = [];

  constructor(private readonly ctx: Ctx, private readonly store: DocStore, opts: DocLiveOptions = {}) {
    this.limits = { ...DOC_LIVE_LIMITS };
    for (const [k, v] of Object.entries(opts) as [keyof DocLiveLimits, number | undefined][]) if (v !== undefined) this.limits[k] = v;
    store.listen({
      onWrite: (c) => this.stored(c),
      onReset: (r) => void this.ctx.bus.publishDoc({ kind: "reset", ...r }),
    });
  }

  /**
   * livePlugin's onHub (app.ts): the doc. ops on the app's one hub, and the bus subscriptions. Subscribed here, after
   * the hub's own, so a member.left reaches the member's sockets before their docs close ("after delivery").
   */
  attach(hub: Pick<LiveHub, "registerOps">): void {
    this.unsubscribe.push(hub.registerOps("doc.", (sock, frame) => this.handle(sock, frame), {
      agentError: AGENTS_NO_LIVE,
      onGone: (id) => this.socketGone(id),
    }));
    this.unsubscribe.push(this.ctx.bus.subscribeDoc((ev) => this.fromBus(ev)));
    this.unsubscribe.push(this.ctx.bus.subscribe((ev) => this.roomEvent(ev)));
  }

  close(): void {
    for (const off of this.unsubscribe.splice(0)) off();
  }

  // ------------------------------------------------ what tests look at

  /** Docs open on this socket (tests). */
  openOn(socketId: string): string[] {
    return [...(this.sockets.get(socketId)?.docs.keys() ?? [])];
  }

  /** Sockets holding this doc on this process (tests). */
  holders(docId: string): number {
    return this.byDoc.get(canonId(docId))?.size ?? 0;
  }

  // ------------------------------------------------ frames

  private async handle(sock: OpSocket, frame: OpFrame): Promise<void> {
    const st = this.stateOf(sock);
    switch (frame.op) {
      case "doc.open": return this.open(st, frame);
      case "doc.update": return this.update(st, frame);
      case "doc.presence": return this.presence(st, frame);
      case "doc.close": return this.closeOp(st, frame);
      default: return sock.send({ op: "error", error: "Unknown op" });
    }
  }

  private stateOf(sock: OpSocket): SockState {
    let st = this.sockets.get(sock.id);
    if (!st) {
      st = { sock, userId: sock.actor.id, docs: new Map(), editingSince: null, ops: [], cursors: [], gone: false };
      this.sockets.set(sock.id, st);
    }
    return st;
  }

  /** One more doc op from this socket in the last second; true when that is past the limit. */
  private tooFast(st: SockState, log: "ops" | "cursors", max: number): boolean {
    const now = msOf(this.ctx);
    const kept = st[log].filter((at) => now - at < SECOND);
    kept.push(now);
    st[log] = kept;
    return kept.length > max;
  }

  /** doc.open {docId, sv?}: the read predicate now, the limits, then the state on the doc's chain. */
  private async open(st: SockState, frame: OpFrame): Promise<void> {
    const raw = frame.docId;
    const docId = typeof raw === "string" ? canonId(raw) : "";
    const refuse = (reason: DocRefusedReason, error: string) => st.sock.send({ op: "doc.refused", docId: docId || String(raw ?? ""), reason, error });
    if (typeof raw !== "string") return refuse("invalid", DOC_ID_RULE);
    if (!isUuid(docId)) return refuse("not_found", DOC_NOT_FOUND);
    let sv: Uint8Array | undefined;
    if (frame.sv !== undefined && frame.sv !== null && frame.sv !== "") {
      sv = base64(frame.sv);
      if (!sv) return refuse("invalid", SV_RULE);
    }
    if (this.tooFast(st, "ops", this.limits.opsPerSecond)) return refuse("slow", SLOW_DOWN);
    const reopen = st.docs.has(docId);
    if (!reopen && st.docs.size >= this.limits.docsPerSocket) return refuse("limit", SOCKET_DOCS_FULL);
    if (!reopen && this.personDocs(st.userId) >= this.limits.docsPerPerson) return refuse("limit", PERSON_DOCS_FULL);
    let canEdit: boolean;
    try {
      const found = await docForMember(this.ctx.db, st.sock.actor, docId);
      canEdit = await canEditDoc(this.ctx, found.member, found.doc);
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return refuse("not_found", DOC_NOT_FOUND);
      throw err;
    }
    if (st.gone) return;
    // Another socket of this person may have opened docs while the read ran.
    if (!reopen && this.personDocs(st.userId) >= this.limits.docsPerPerson) return refuse("limit", PERSON_DOCS_FULL);
    const wasEditing = st.editingSince !== null;
    let state;
    // Whether this open takes a store hold is decided on the doc's chain, from whether the socket held the doc at that
    // moment: a leave or a close between here and there has already given back the hold `reopen` saw.
    let isNew = false;
    try {
      state = await this.store.openState(docId, {
        sv, hold: () => isNew, opened: (s) => { isNew = this.register(st, s); },
      });
    } catch (err) {
      if (err instanceof SocketGone) return;
      if (err instanceof DocBusyError) return refuse("busy", err.message);
      if (err instanceof HttpError && err.status === 404) {
        if (reopen) this.drop(st, docId, "not_found");
        return refuse("not_found", DOC_NOT_FOUND);
      }
      if (err instanceof HttpError && err.status === 400) return refuse("invalid", SV_RULE);
      throw err;
    }
    // The socket is registered now, so a member.left published from here on closes it. One published before it
    // registered closed nothing, so the membership is asked once more; the frames that came meanwhile are queued.
    const session = st.docs.get(docId);
    try {
      const found = await docForMember(this.ctx.db, st.sock.actor, docId);
      canEdit = await canEditDoc(this.ctx, found.member, found.doc);
    } catch (err) {
      if (!(err instanceof HttpError && err.status === 404)) throw err;
      if (st.docs.get(docId) === session) void this.release(st, docId);
      return refuse("not_found", DOC_NOT_FOUND);
    }
    if (st.gone) return;
    if (!session || st.docs.get(docId) !== session) return refuse("not_found", DOC_NOT_FOUND); // dropped meanwhile
    // This socket just became one of the person's editing sockets: a ninth closes their oldest (only once the open
    // succeeded, so a refused open never costs another tab its socket).
    if (!wasEditing) this.makeRoomForEditor(st);
    const big = state.update.length > INLINE_MAX;
    st.sock.send({
      op: "doc.state", docId, epoch: state.epoch, version: state.version, sv: b64(state.sv), canEdit,
      present: this.present(st, docId),
      ...(big ? { stateUrl: stateUrlOf(docId) } : { update: b64(state.update) }),
    });
    const queued = session.queue ?? [];
    delete session.queue;
    for (const frame of queued) st.sock.send(frame);
  }

  /**
   * On the doc's chain, as the state is encoded: the socket now holds the doc (or, opening again, moves to the epoch it
   * was just sent). Throws SocketGone for a socket that went meanwhile, so no hold is taken for it. True when the socket
   * did not hold the doc until now (the store then takes a hold for it). Frames for the doc queue until doc.state is out.
   */
  private register(st: SockState, s: { docId: string; roomId: string; epoch: number }): boolean {
    if (st.gone) throw new SocketGone();
    const had = st.docs.get(s.docId);
    st.docs.set(s.docId, {
      docId: s.docId, roomId: s.roomId, epoch: s.epoch, cursor: had && had.epoch === s.epoch ? had.cursor : null, queue: [],
    });
    let set = this.byDoc.get(s.docId);
    if (!set) this.byDoc.set(s.docId, (set = new Set()));
    set.add(st.sock.id);
    if (st.editingSince === null) st.editingSince = msOf(this.ctx);
    let mine = this.byPerson.get(st.userId);
    if (!mine) this.byPerson.set(st.userId, (mine = new Set()));
    mine.add(st.sock.id);
    if (!had) this.publishPresence(st, s.docId, s.epoch, null);
    return !had;
  }

  /** A person's ninth editing socket: once its first open succeeded, their oldest editing socket is closed (4008). */
  private makeRoomForEditor(st: SockState): void {
    const mine = [...(this.byPerson.get(st.userId) ?? [])]
      .map((id) => this.sockets.get(id))
      .filter((s): s is SockState => !!s && s !== st && s.editingSince !== null);
    if (mine.length < this.limits.socketsPerPerson) return;
    mine.sort((a, b) => a.editingSince! - b.editingSince!);
    for (const old of mine.slice(0, mine.length - this.limits.socketsPerPerson + 1)) old.sock.close(DOC_SOCKETS_CLOSE, OLDEST_CLOSED);
  }

  private personDocs(userId: string): number {
    let n = 0;
    for (const id of this.byPerson.get(userId) ?? []) n += this.sockets.get(id)?.docs.size ?? 0;
    return n;
  }

  /** The other sockets in the doc at this epoch, with their cursors (this process). */
  private present(st: SockState, docId: string): DocPeer[] {
    const mine = st.docs.get(docId);
    const out: DocPeer[] = [];
    for (const id of this.byDoc.get(docId) ?? []) {
      const other = this.sockets.get(id);
      const sess = other?.docs.get(docId);
      if (!other || !sess || id === st.sock.id || sess.epoch !== mine?.epoch) continue;
      out.push({ actor: { type: "user", id: other.userId }, socket: id, cursor: sess.cursor });
    }
    return out;
  }

  /**
   * doc.update {docId, epoch, update}: size, epoch, rates and the struct check here; the read predicate and the write
   * verb again inside the store's write; then ack. Any refusal is doc.rejected and closes the doc on this socket.
   */
  private async update(st: SockState, frame: OpFrame): Promise<void> {
    const docId = typeof frame.docId === "string" ? canonId(frame.docId) : "";
    const session = st.docs.get(docId);
    if (!session) {
      return st.sock.send({ op: "doc.rejected", docId: docId || String(frame.docId ?? ""), reason: "not_open", error: OPEN_FIRST });
    }
    const reject = (reason: DocRejectedReason, error: string) => this.reject(st, docId, reason, error);
    if (this.tooFast(st, "ops", this.limits.opsPerSecond)) return reject("slow", SLOW_DOWN);
    if (typeof frame.update !== "string") return reject("invalid", UPDATE_RULE);
    if (frame.update.length > Math.ceil(DOC_SOCKET_UPDATE_MAX / 3) * 4 + 4) return reject("too_big", UPDATE_TOO_BIG);
    const bytes = base64(frame.update);
    if (!bytes || !bytes.length) return reject("invalid", UPDATE_RULE);
    if (bytes.length > DOC_SOCKET_UPDATE_MAX) return reject("too_big", UPDATE_TOO_BIG);
    if (!Number.isSafeInteger(frame.epoch)) return reject("invalid", EPOCH_RULE);
    if (frame.epoch !== session.epoch) return reject("reset", DOC_RESET);
    try {
      const out = await this.write(st.sock.actor, docId, bytes, { epoch: session.epoch, origin: st.sock.id });
      if (st.gone || !st.docs.has(docId)) return; // closed meanwhile (a leave, a delete): no ack to a closed doc
      st.sock.send({ op: "doc.ack", docId, version: out.version });
    } catch (err) {
      if (!(err instanceof HttpError)) return reject("reset", SAVE_FAILED);
      return reject(rejectedReason(err), err.message);
    }
  }

  /**
   * One live change, from a socket or POST /docs/:id/updates: the rates, the struct check, client ids, then the store
   * (which asks the sender's rights again under the room lock). Throws HttpError: 400 invalid, 409 epoch or full, 429.
   * The change's client ids are bound to the sender (and new ones counted) BEFORE the store's await, not after it: two
   * writes in flight at once (two sockets of a person, a socket and REST, two people) each see the other's claim, so a
   * second editor's first change under an id still on its way is refused here instead of being stored too (Yjs would
   * then drop one of the two as already seen), and two writes can't both slip under newClientsPerHour. A write that
   * stores nothing (refused, or nothing new) gives back the ids it bound, and their count.
   */
  private async write(
    actor: Actor, docId: string, bytes: Uint8Array, opts: { epoch: number; origin?: string },
  ): Promise<{ version: number; epoch: number }> {
    const key = keyOf(actor);
    const now = msOf(this.ctx);
    const { clients } = checkUpdate(bytes);
    const owners = this.owners.get(docId);
    const fresh: number[] = [];
    for (const c of clients) {
      const o = owners?.get(c);
      if (o && o.key !== key) throw new HttpError(400, OTHER_EDITOR);
      if (!o) fresh.push(c);
    }
    const counter = `${key}|${docId}`;
    const spent = this.window(this.bytes, counter, now, MINUTE);
    if (spent.reduce((sum, e) => sum + e.n, 0) + bytes.length > this.limits.bytesPerMinute) throw new HttpError(429, SLOW_DOWN);
    const started = this.window(this.newIds, counter, now, HOUR);
    if (started.length + fresh.length > this.limits.newClientsPerHour) throw new HttpError(429, SLOW_DOWN);
    spent.push({ at: now, n: bytes.length });
    const held = this.hold(docId, clients, key, now, started);
    let out: DocWrite;
    try {
      out = await this.store.applyUpdate(docId, actor, bytes, {
        epoch: opts.epoch, hooks: liveWriteHooks(this.ctx, actor, docId), ...(opts.origin ? { origin: opts.origin } : {}),
      });
    } catch (err) {
      this.letGo(docId, held, false, now);
      throw err;
    }
    this.letGo(docId, held, out.changed, now);
    if (out.changed) this.typed(docId);
    return { version: out.version, epoch: out.epoch };
  }

  /**
   * A write in flight uses these client ids (write() already refused any bound to someone else): each is bound to `key`
   * now if it wasn't (and counted in `started`, the sender's new ids this hour), and held until letGo. Returns them.
   */
  private hold(docId: string, clients: number[], key: string, now: number, started: number[]): ClientOwner[] {
    let owners = this.owners.get(docId);
    if (!owners) this.owners.set(docId, (owners = new Map()));
    const held: ClientOwner[] = [];
    for (const client of clients) {
      let o = owners.get(client);
      if (!o) {
        o = { client, key, at: now, held: 0, kept: false };
        owners.set(client, o);
        started.push(now);
      }
      o.held++;
      held.push(o);
    }
    return held;
  }

  /**
   * The write that held these ids is over. Stored: they are the sender's for good (and their hour starts again). Not
   * stored: an id no stored change has used and no other write still holds is free again, and no longer counted.
   */
  private letGo(docId: string, held: ClientOwner[], stored: boolean, now: number): void {
    for (const o of held) {
      o.held--;
      if (stored) {
        o.kept = true;
        o.at = now;
        continue;
      }
      if (o.kept || o.held > 0) continue;
      const owners = this.owners.get(docId);
      if (owners?.get(o.client) !== o) continue; // forgotten meanwhile (sweep)
      owners.delete(o.client);
      if (!owners.size) this.owners.delete(docId);
      const counted = this.newIds.get(`${o.key}|${docId}`);
      const i = counted?.indexOf(o.at) ?? -1;
      if (i >= 0) counted!.splice(i, 1);
    }
  }

  /** The server's own change (a PUT, a restore): its client ids are the server's, unless an editor holds one already. */
  private ownForServer(docId: string, clients: number[], now: number): void {
    let owners = this.owners.get(docId);
    if (!owners) this.owners.set(docId, (owners = new Map()));
    for (const client of clients) {
      const o = owners.get(client);
      if (o && o.key !== SERVER) continue;
      if (o) {
        o.at = now;
        o.kept = true;
      } else {
        owners.set(client, { client, key: SERVER, at: now, held: 0, kept: true });
      }
    }
  }

  /** The entries of `map[k]` younger than `ms` (the array kept in the map, so pushing to it counts). */
  private window<T extends number | { at: number }>(map: Map<string, T[]>, k: string, now: number, ms: number): T[] {
    const at = (e: T) => (typeof e === "number" ? e : e.at);
    const kept = (map.get(k) ?? []).filter((e) => now - at(e) < ms);
    map.set(k, kept);
    return kept;
  }

  /** doc.presence {docId, cursor}: dropped when not open, too fast or malformed; the read predicate asked now. */
  private async presence(st: SockState, frame: OpFrame): Promise<void> {
    const docId = typeof frame.docId === "string" ? canonId(frame.docId) : "";
    const session = st.docs.get(docId);
    if (!session) return;
    if (this.tooFast(st, "ops", this.limits.opsPerSecond)) return;
    if (this.tooFast(st, "cursors", this.limits.presencePerSecond)) return;
    const cursor = cursorOf(frame.cursor);
    if (cursor === undefined) return;
    try {
      await docForMember(this.ctx.db, st.sock.actor, docId);
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return this.drop(st, docId, "not_found");
      throw err;
    }
    const now = st.docs.get(docId);
    if (!now || st.gone) return;
    now.cursor = cursor;
    this.publishPresence(st, docId, now.epoch, cursor);
  }

  /** doc.close {docId} -> doc.closed {reason: "closed"} (also for a doc that wasn't open); the fold runs before the answer. */
  private async closeOp(st: SockState, frame: OpFrame): Promise<void> {
    const docId = typeof frame.docId === "string" ? canonId(frame.docId) : "";
    if (st.docs.has(docId)) await this.release(st, docId);
    st.sock.send({ op: "doc.closed", docId: docId || String(frame.docId ?? ""), reason: "closed" satisfies DocClosedReason });
  }

  /** doc.rejected, then the doc is closed on this socket (the hold is dropped); the client opens it again fresh. */
  private reject(st: SockState, docId: string, reason: DocRejectedReason, error: string): void {
    st.sock.send({ op: "doc.rejected", docId, reason, error });
    void this.release(st, docId);
  }

  /** The server closes the doc on this socket: doc.closed {reason}, then the hold goes. */
  private drop(st: SockState, docId: string, reason: DocClosedReason): void {
    const session = st.docs.get(docId);
    if (!session) return;
    // A doc whose state is not sent yet was never open to the client: its open is answered doc.refused instead.
    if (!session.queue) st.sock.send({ op: "doc.closed", docId, reason });
    void this.release(st, docId);
  }

  /** The socket no longer holds the doc: the others hear it left, the store loses one hold and folds. */
  private release(st: SockState, docId: string): Promise<void> {
    const session = st.docs.get(docId);
    if (!session) return Promise.resolve();
    st.docs.delete(docId);
    const set = this.byDoc.get(docId);
    set?.delete(st.sock.id);
    if (set && !set.size) this.byDoc.delete(docId);
    if (!st.docs.size) {
      st.editingSince = null;
      const mine = this.byPerson.get(st.userId);
      mine?.delete(st.sock.id);
      if (mine && !mine.size) this.byPerson.delete(st.userId);
    }
    this.publishPresence(st, docId, session.epoch, null, true);
    return this.store.close(docId).catch(() => undefined);
  }

  /** The hub says the socket is gone (closed, logged out, cut, the 4008 above): every doc it held is closed. */
  private socketGone(socketId: string): void {
    const st = this.sockets.get(socketId);
    if (!st) return;
    st.gone = true;
    for (const docId of [...st.docs.keys()]) void this.release(st, docId);
    this.sockets.delete(socketId);
  }

  // ------------------------------------------------ REST: one update too big for a frame

  /**
   * POST /docs/:id/updates {epoch, update} (people): 404 a doc I can't see; 403 no right to edit; 400 not base64 or not
   * plain text in the doc's one text, another editor's id; 413 over 512 KB; 429; 409 an old epoch, a full doc or room.
   * Everyone with the doc open gets it as doc.update (the sender's own sockets too: Yjs applies a change once).
   */
  async restUpdate(actor: Actor, docId: string, body: { epoch: number; update: string }): Promise<PostDocUpdateResponse> {
    const { doc, member } = await docForMember(this.ctx.db, actor, docId);
    await refuseTextWrite(this.ctx.db, this.ctx, member, doc);
    if (body.update.length > Math.ceil(DOC_REST_UPDATE_MAX / 3) * 4 + 4) throw new HttpError(413, REST_UPDATE_TOO_BIG);
    const bytes = base64(body.update);
    if (!bytes || !bytes.length) throw new HttpError(400, UPDATE_RULE);
    if (bytes.length > DOC_REST_UPDATE_MAX) throw new HttpError(413, REST_UPDATE_TOO_BIG);
    checkUpdate(bytes); // 400 before the buckets, so a bad change costs no write
    const slot: Slot | undefined = this.ctx.limits?.hit(DOC_WRITE_PERSON, limitKey({ person: actor.id, doc: doc.id }));
    try {
      // An origin that is no socket's id: every socket of the sender still gets the change, and stored() knows the
      // bytes came from a person (write() binds their client ids to them, never to the server).
      return await this.write(actor, doc.id, bytes, { epoch: body.epoch, origin: restOrigin(actor) });
    } catch (err) {
      if (slot) slot.failed(err);
      throw err;
    }
  }

  // ------------------------------------------------ what other parts tell this module

  /**
   * The store stored a change (on the doc's chain): out on the doc channel at once. A change with no origin is one the
   * server wrote itself (a PUT, a restore), so its client ids are the server's. A person's change, by socket or by REST,
   * always has an origin, and write() binds its ids to that person.
   */
  private stored(c: StoredChange): void {
    if (!c.origin) {
      try {
        this.ownForServer(c.docId, checkUpdate(c.update).clients, msOf(this.ctx));
      } catch {
        /* the server's own change always passes; if not, nothing is bound */
      }
    }
    void this.ctx.bus.publishDoc({
      kind: "update", docId: c.docId, roomId: c.roomId, epoch: c.epoch, version: c.version, update: c.update, by: c.by,
      ...(c.origin ? { origin: c.origin } : {}),
    });
  }

  /** The doc channel, from this process or (one day) another: frames for this process's open editors. */
  private fromBus(ev: DocBusEvent): void {
    const ids = this.byDoc.get(ev.docId);
    if (!ids) return;
    let frame: unknown;
    if (ev.kind === "update") {
      frame = {
        op: "doc.update", docId: ev.docId, epoch: ev.epoch, version: ev.version, by: { type: ev.by.type, id: ev.by.id },
        ...(ev.update.length > INLINE_MAX ? { stateUrl: stateUrlOf(ev.docId) } : { update: b64(ev.update) }),
      };
    } else if (ev.kind === "reset") {
      frame = { op: "doc.reset", docId: ev.docId, epoch: ev.epoch };
    } else {
      frame = {
        op: "doc.presence", docId: ev.docId, actor: { type: "user", id: ev.actor.id }, socket: ev.socket, cursor: ev.cursor,
        ...(ev.left ? { left: true } : {}),
      };
    }
    for (const id of ids) {
      const st = this.sockets.get(id);
      const session = st?.docs.get(ev.docId);
      if (!st || !session || st.gone) continue;
      if (ev.kind === "reset") {
        // The socket stays in the doc at its old epoch: nothing of the new epoch reaches it, and its next update is
        // refused "reset", until it opens the doc again.
        session.cursor = null;
      } else {
        if (session.epoch !== ev.epoch) continue;
        if (ev.kind === "update" && ev.origin === id) continue; // the sender gets doc.ack, never its own echo
        if (ev.kind === "presence" && ev.socket === id) continue;
      }
      if (session.queue) session.queue.push(frame); // its doc.state is not out yet
      else st.sock.send(frame);
    }
  }

  private publishPresence(st: SockState, docId: string, epoch: number, cursor: DocCursor | null, left = false): void {
    void this.ctx.bus.publishDoc({
      kind: "presence", docId, epoch, actor: { type: "user", id: st.userId }, socket: st.sock.id, cursor, ...(left ? { left: true as const } : {}),
    });
  }

  /**
   * Room events: a doc.deleted closes that doc on every socket; a member.left closes the member's docs in that room; a
   * room.deleted closes every doc of the room. Runs after the hub delivered the event (subscribed after it).
   */
  private roomEvent(ev: BusEvent): void {
    if (ev.event !== "doc.deleted" && ev.event !== "member.left" && ev.event !== "room.deleted") return;
    const leaver = ev.event === "member.left" ? keyOf(ev.data as { type: "user" | "agent"; id: string }) : null;
    const deletedDoc = ev.event === "doc.deleted" ? canonId((ev.data as { id: string }).id) : null;
    for (const st of [...this.sockets.values()]) {
      for (const session of [...st.docs.values()]) {
        if (deletedDoc) {
          if (session.docId === deletedDoc) this.drop(st, session.docId, "deleted");
        } else if (session.roomId === ev.roomId && (ev.event === "room.deleted" || leaver === `user:${st.userId}`)) {
          this.drop(st, session.docId, "left");
        }
      }
    }
  }

  // ------------------------------------------------ doc.updated from typing, and upkeep

  /** A typed change: doc.updated now if none went out for this doc in the last 10 s, else owed to sweep(). */
  private typed(docId: string): void {
    const now = msOf(this.ctx);
    const last = this.announced.get(docId);
    if (last !== undefined && now - last < this.limits.updatedEveryMs) {
      this.owed.add(docId);
      return;
    }
    this.announced.set(docId, now);
    this.owed.delete(docId);
    void announceDocUpdated(this.ctx, docId);
  }

  /**
   * The app's timer calls this (DOC_LIVE_SWEEP_MS): the doc.updated each doc is owed once its 10 s have passed, and
   * counters past their window forgotten. Resolves when the owed events are out.
   */
  async sweep(now: number = msOf(this.ctx)): Promise<void> {
    const due: string[] = [];
    for (const docId of this.owed) {
      const last = this.announced.get(docId) ?? 0;
      if (now - last >= this.limits.updatedEveryMs) due.push(docId);
    }
    for (const docId of due) {
      this.owed.delete(docId);
      this.announced.set(docId, now);
    }
    for (const [docId, at] of this.announced) if (!this.owed.has(docId) && now - at >= this.limits.updatedEveryMs) this.announced.delete(docId);
    for (const [k, list] of this.bytes) if (!list.some((e) => now - e.at < MINUTE)) this.bytes.delete(k);
    for (const [k, list] of this.newIds) if (!list.some((at) => now - at < HOUR)) this.newIds.delete(k);
    for (const [docId, owners] of this.owners) {
      for (const [c, o] of owners) if (o.held === 0 && now - o.at >= HOUR) owners.delete(c);
      if (!owners.size) this.owners.delete(docId);
    }
    await Promise.all(due.map((docId) => announceDocUpdated(this.ctx, docId)));
  }
}

// ---------------------------------------------------------------- helpers

/** The reason word a refusal's HttpError maps to. */
function rejectedReason(err: HttpError): DocRejectedReason {
  if (err.status === 400) return "invalid";
  if (err.status === 403) return "forbidden";
  if (err.status === 404) return "not_found";
  if (err.status === 429) return "slow";
  if (err.status === 409) return err.message === DOC_RESET ? "reset" : "full";
  if (err.status === 413) return "too_big";
  return "reset";
}

const stateUrlOf = (docId: string) => `/api/v1/docs/${docId}/state`;
/** The origin of a change sent by POST /docs/:id/updates. Socket ids are base 36, so this never equals one. */
const restOrigin = (actor: Actor) => `rest:${keyOf(actor)}`;
const b64 = (u: Uint8Array) => Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString("base64");

/** Base64 (plain or URL-safe, padded or not) to bytes, or undefined when it isn't. */
function base64(raw: unknown): Uint8Array | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.replace(/=+$/, "").length % 4 === 1) return undefined;
  return new Uint8Array(Buffer.from(s, "base64"));
}

/** A relative position as Y.relativePositionToJSON writes it, at most CURSOR_POSITION_MAX bytes, rebuilt key by key. */
function positionOf(v: unknown): Record<string, unknown> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  let json: string;
  try {
    json = JSON.stringify(v);
  } catch {
    return undefined;
  }
  if (Buffer.byteLength(json) > CURSOR_POSITION_MAX) return undefined;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => !CURSOR_KEYS.has(k))) return undefined;
  const id = (x: unknown): { client: number; clock: number } | null | undefined => {
    if (x === undefined || x === null) return null;
    if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
    const r = x as Record<string, unknown>;
    if (Object.keys(r).length !== 2 || !isCount(r.client) || !isCount(r.clock)) return undefined;
    return { client: r.client as number, clock: r.clock as number };
  };
  const type = id(o.type);
  const item = id(o.item);
  if (type === undefined || item === undefined) return undefined;
  if (o.tname !== undefined && o.tname !== null && typeof o.tname !== "string") return undefined;
  if (o.assoc !== undefined && !Number.isSafeInteger(o.assoc)) return undefined;
  const out: Record<string, unknown> = {};
  if (type) out.type = type;
  if (typeof o.tname === "string") out.tname = o.tname;
  if (item) out.item = item;
  if (o.assoc !== undefined) out.assoc = o.assoc;
  try {
    Y.createRelativePositionFromJSON(out);
  } catch {
    return undefined;
  }
  return out;
}

const isCount = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

/** A cursor {anchor, head} (or null: no cursor), rebuilt from checked parts; undefined when malformed (then dropped). */
function cursorOf(v: unknown): DocCursor | null | undefined {
  if (v === null) return null;
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).length !== 2 || !("anchor" in o) || !("head" in o)) return undefined;
  const anchor = positionOf(o.anchor);
  const head = positionOf(o.head);
  if (!anchor || !head) return undefined;
  return { anchor, head };
}
