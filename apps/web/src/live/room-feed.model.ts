// What: a tiny in-memory model of the server (one room's ordered messages, newest-first pages, edits, deletes,
// reactions, the hub's subscribe ack and its in-order event stream per socket) wired to the REAL LiveSocket and the
// REAL openRoomFeed exactly the way HomePage + RoomView wire them. Test-only: room-feed.walk.test.ts (seeded random
// walks) and room-feed.test.ts (the verifiers' breaking inputs) drive it step by step.
// Why (review round 3, 2026-12-01): the open room's catch-up broke twice under hand-written scenarios; the invariant
// ("once the socket is up and every request answered, scrolling to the top shows exactly the server's list, and the
// read marker never passed a message the person couldn't reach") is checked here after arbitrary interleavings.
// Every request is a pending object the walk can have the server READ (commit / snapshot) and later ANSWER or FAIL, so
// a page may be read early or late; every socket frame waits in a queue to be delivered or lost (a lost frame leaves
// the socket half-open: nothing more arrives until its close is reported).
// How to tell it works: the walk test reports 0 broken walks; check() returns [] for a correct feed and names the
// first difference otherwise (a mutation of room-feed.ts, e.g. anchoring REST posts, makes walks fail).
// Stale when: RoomView/HomePage wire the feed or the socket differently, the API's page / hub ack / event shapes
// change, or LiveSocket's reconnect backoff exceeds 40 s (reconnect() waits that long for the retry socket).
import { vi } from "vitest";
import type { MessagePage, MessageView, Reaction } from "@commons/shared";
import { LiveSocket } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { openRoomFeed, type FeedState, type RoomFeed } from "./room-feed";

export const ROOM = "r1";
export const ME = { type: "user" as const, id: "u-me", name: "Me", isAgent: false };
const OTHER = { type: "user" as const, id: "u-other", name: "Other", isAgent: false };
const T0 = Date.UTC(2026, 11, 1, 0, 0, 0);

export class FakeWs {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: FakeWs[] = [];
  readyState = FakeWs.CONNECTING;
  /** Ops the client sent that the server hasn't processed yet. */
  ops: { op: string; roomIds?: string[] }[] = [];
  onopen?: () => void;
  onmessage?: (m: { data: string }) => void;
  onclose?: (e: { code: number }) => void;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(s: string) { this.ops.push(JSON.parse(s)); }
  close() { this.readyState = FakeWs.CLOSED; this.onclose?.({ code: 1000 }); }
  open() { this.readyState = FakeWs.OPEN; this.onopen?.(); }
  drop(code = 1006) { this.readyState = FakeWs.CLOSED; this.onclose?.({ code }); }
}

interface Frame { data: unknown; delivered: boolean }
interface SMsg {
  id: string; createdAt: string; author: typeof ME; body: string; editedAt?: string; deleted?: boolean;
  reacts: Map<string, Set<string>>;
  /** The event of the last edit/delete, and of the last reaction change: null = no live socket heard it. */
  bodyFrame?: Frame | null; reactFrame?: Frame | null;
}
interface Conn { ws: FakeWs; rooms: Set<string>; queue: Frame[]; silent: boolean }
type Result = { ok: true; v: unknown } | { ok: false; e: unknown };
export interface Req {
  kind: "list" | "older" | "post" | "react";
  run: () => unknown;
  result?: Result;
  resolve: (v: any) => void;
  reject: (e: unknown) => void;
}

export class Sim {
  msgs: SMsg[] = [];
  private clock = 0;
  conn?: Conn;
  live = new LiveSocket();
  feed?: RoomFeed;
  view: FeedState = { messages: [], hasMore: false, loading: true, loadingOlder: false };
  reads: string[] = [];
  problems: string[] = [];
  pending: Req[] = [];
  trace: string[] = [];

  constructor(public limit: number) {
    // HomePage: one subscription for every room in the list, for as long as the page is up.
    this.live.add(["r0", ROOM], () => undefined);
  }

  /** The app is up: the first socket opens and the hub acknowledges the room list's subscription. */
  start() {
    const ws = this.ws!;
    ws.open();
    this.conn = { ws, rooms: new Set(), queue: [], silent: false };
    this.processOps();
    this.deliverAll();
  }
  /** Someone else posts `n` messages (live to me only if my socket is subscribed and alive). */
  others(n: number) { for (let i = 0; i < n; i++) this.post(OTHER, "o"); }
  /** Reconnect, the hub acknowledges, every waiting frame is delivered: the room is live again. */
  async up() {
    await this.reconnect();
    this.processOps();
    this.deliverAll();
  }
  deliverAll() { while (this.framesWaiting) this.deliver(); }
  /** Pending requests of one kind, oldest first. */
  waiting(kind: Req["kind"]) { return this.pending.filter((p) => p.kind === kind); }

  // ------------------------------------------------------------------ server side

  private now(): string { this.clock += 1; return new Date(T0 + this.clock * 1000).toISOString(); }
  private find(id: string): SMsg {
    const m = this.msgs.find((x) => x.id === id);
    if (!m) throw new ApiRequestError(404, "not_found");
    return m;
  }
  private reactionsFor(m: SMsg): Reaction[] {
    return [...m.reacts].filter(([, who]) => who.size).map(([emoji, who]) => ({ emoji, count: who.size, mine: who.has(ME.id) }));
  }
  view_(m: SMsg, withReactions = true): MessageView {
    const v: MessageView = { id: m.id, roomId: ROOM, author: m.author, body: m.deleted ? "" : m.body, createdAt: m.createdAt };
    if (m.editedAt && !m.deleted) v.editedAt = m.editedAt;
    if (m.deleted) v.deleted = true;
    if (withReactions) v.reactions = m.deleted ? [] : this.reactionsFor(m);
    return v;
  }
  /** Publish to my current socket if the hub would: subscribed, connection alive. */
  private publish(event: string, data: unknown): Frame | null {
    const c = this.conn;
    if (!c || c.silent || c.ws.readyState !== FakeWs.OPEN || !c.rooms.has(ROOM)) return null;
    const f: Frame = { data: { event, roomId: ROOM, data, at: new Date(T0 + this.clock * 1000).toISOString() }, delivered: false };
    c.queue.push(f);
    return f;
  }
  post(author: typeof ME, body: string): MessageView {
    const n = this.msgs.length + 1;
    const m: SMsg = { id: `m${String(n).padStart(4, "0")}`, createdAt: this.now(), author, body, reacts: new Map() };
    this.msgs.push(m);
    const v = this.view_(m);
    this.publish("message.created", v);
    return v;
  }
  edit(id: string) {
    const m = this.find(id);
    if (m.deleted) return;
    m.body = `${m.body}*`;
    m.editedAt = this.now();
    m.bodyFrame = this.publish("message.edited", this.view_(m, false));
  }
  remove(id: string) {
    const m = this.find(id);
    if (m.deleted) return;
    this.now();
    m.deleted = true;
    m.bodyFrame = this.publish("message.deleted", this.view_(m));
    m.reactFrame = m.bodyFrame;
  }
  react(id: string, emoji: string, who: string, on: boolean): Reaction[] {
    const m = this.find(id);
    if (m.deleted) throw new ApiRequestError(404, "not_found");
    this.now();
    const set = m.reacts.get(emoji) ?? new Set<string>();
    m.reacts.set(emoji, set);
    const had = set.has(who);
    if (on) set.add(who); else set.delete(who);
    if (had !== on) {
      m.reactFrame = this.publish(on ? "reaction.added" : "reaction.removed", { messageId: id, emoji, actor: OTHER, reactions: this.reactionsFor(m) });
    }
    return this.reactionsFor(m);
  }
  memberJoined() {
    this.publish("member.joined", { type: "user", id: `u-x${this.clock}`, name: "X", isAgent: false, role: "member" });
  }
  page(opts: { before?: string; limit?: number }): MessagePage {
    const limit = opts.limit ?? 50;
    let end = this.msgs.length;
    if (opts.before) {
      end = this.msgs.findIndex((m) => m.id === opts.before);
      if (end < 0) throw new ApiRequestError(400, "before is not a message in this room");
    }
    const start = Math.max(0, end - limit);
    return { messages: this.msgs.slice(start, end).reverse().map((m) => this.view_(m)), hasMore: start > 0 };
  }

  // ------------------------------------------------------------------ client wiring (HomePage + RoomView)

  private request<T>(kind: Req["kind"], run: () => T): Promise<T> {
    return new Promise<T>((resolve, reject) => { this.pending.push({ kind, run, resolve, reject }); });
  }

  get roomOpen() { return !!this.feed; }

  /** RoomView mounts (room.id changes to this room): one openRoomFeed, exactly as the component calls it. */
  openRoom() {
    if (this.feed) return;
    this.reads = [];
    const live = this.live;
    this.feed = openRoomFeed({
      api: {
        listMessages: (_roomId, opts = {}) => this.request(opts.before ? "older" : "list", () => this.page(opts)),
        postMessage: (_roomId, req) => this.request("post", () => this.post(ME, req.body)),
        addReaction: (mid, emoji) => this.request("react", () => this.react(mid, emoji, ME.id, true)),
        removeReaction: (mid, emoji) => this.request("react", () => this.react(mid, emoji, ME.id, false)),
        subscribe: (roomIds, fn) => live.add(roomIds, fn),
        isLiveFor: (roomId) => live.isLiveFor(roomId),
        onLiveChange: (fn) => live.onLiveChange(fn),
      },
      roomId: ROOM,
      meId: ME.id,
      limit: this.limit,
      visible: () => true,
      onChange: (state) => { this.view = state; this.checkShape(); },
      onRead: (id) => { this.reads.push(id); this.checkRead(id); },
    });
  }

  /** RoomView unmounts (switched to another room). Its requests may still answer; they must be ignored. */
  leaveRoom() {
    this.feed?.stop();
    this.feed = undefined;
    this.view = { messages: [], hasMore: false, loading: true, loadingOlder: false };
  }

  // ------------------------------------------------------------------ the socket

  get ws(): FakeWs | undefined { return FakeWs.all[FakeWs.all.length - 1]; }
  get socketOpen(): boolean { return !!this.ws && this.ws.readyState === FakeWs.OPEN; }

  /** The browser reports the close now (an ordinary drop, or the late close of a half-open socket). */
  drop() {
    if (!this.socketOpen) return;
    this.conn = undefined;
    this.ws!.drop();
  }
  /** The connection dies without a close event: nothing more is delivered, sends go nowhere. */
  goSilent() {
    if (this.conn && this.socketOpen) { this.conn.silent = true; this.conn.queue = []; }
  }
  get silent() { return !!this.conn?.silent; }
  /** LiveSocket's retry timer fires (time passes until it does) and the server accepts the new socket. */
  async reconnect() {
    for (let i = 0; i < 80 && !(this.ws && this.ws.readyState === FakeWs.CONNECTING); i++) await vi.advanceTimersByTimeAsync(500);
    const ws = this.ws;
    if (!ws || ws.readyState !== FakeWs.CONNECTING) return;
    this.conn = { ws, rooms: new Set(), queue: [], silent: false };
    ws.open();
  }
  /** The hub handles the ops the client sent (subscribe acks join the event stream at this point). */
  processOps() {
    const c = this.conn;
    if (!c || c.ws.readyState !== FakeWs.OPEN) return;
    const ops = c.ws.ops;
    c.ws.ops = [];
    if (c.silent) return;
    for (const op of ops) {
      if (op.op === "subscribe") {
        op.roomIds?.forEach((r) => c.rooms.add(r));
        c.queue.push({ data: { op: "subscribed", roomIds: op.roomIds ?? [], refused: [] }, delivered: false });
      } else if (op.op === "unsubscribe") {
        op.roomIds?.forEach((r) => c.rooms.delete(r));
        c.queue.push({ data: { op: "unsubscribed", roomIds: op.roomIds ?? [] }, delivered: false });
      }
    }
  }
  get framesWaiting() { return this.conn?.queue.length ?? 0; }
  deliver() {
    const c = this.conn;
    if (!c || c.silent || c.ws.readyState !== FakeWs.OPEN) return;
    const f = c.queue.shift();
    if (!f) return;
    f.delivered = true;
    c.ws.onmessage?.({ data: JSON.stringify(f.data) });
  }

  // ------------------------------------------------------------------ requests

  read(r: Req) {
    if (r.result) return;
    try { r.result = { ok: true, v: r.run() }; } catch (e) { r.result = { ok: false, e }; }
  }
  answer(r: Req) {
    this.read(r);
    this.pending = this.pending.filter((x) => x !== r);
    if (r.result!.ok) r.resolve(r.result!.v); else r.reject(r.result!.e);
  }
  fail(r: Req) {
    this.pending = this.pending.filter((x) => x !== r);
    r.reject(new TypeError("Failed to fetch"));
  }

  // ------------------------------------------------------------------ my actions

  iPost() { void this.feed?.send(`mine ${this.msgs.length}`).catch(() => undefined); }
  iReact(pick: (n: number) => number) {
    const ms = this.view.messages.filter((m) => !m.system && !m.deleted);
    if (!this.feed || !ms.length) return;
    void this.feed.toggleReaction(ms[pick(ms.length)], ["👍", "🎉"][pick(2)]).catch(() => undefined);
  }
  scrollUp() { if (this.feed) void this.feed.loadOlder(); }

  // ------------------------------------------------------------------ checks

  serverIds() { return this.msgs.map((m) => m.id); }
  shownIds() { return this.view.messages.filter((m) => !m.system).map((m) => m.id); }

  private checkShape() {
    const ids = this.view.messages.map((m) => m.id);
    if (new Set(ids).size !== ids.length) this.problems.push(`duplicate in feed: ${ids.join(",")}`);
    for (let i = 1; i < this.view.messages.length; i++) {
      const a = this.view.messages[i - 1];
      const b = this.view.messages[i];
      if (a.createdAt > b.createdAt || (a.createdAt === b.createdAt && a.id > b.id)) {
        this.problems.push(`feed out of order at ${a.id}, ${b.id}`);
        break;
      }
    }
  }

  /** The read marker may only land where nothing below it is a hole the person can't scroll to. */
  private checkRead(id: string) {
    const shown = this.shownIds();
    const at = shown.indexOf(id);
    if (at < 0) { this.problems.push(`read marker on ${id}, which is not in the feed`); return; }
    const below = shown.slice(0, at + 1);
    const all = this.serverIds();
    const i0 = all.indexOf(below[0]);
    if (all.slice(i0, i0 + below.length).join() !== below.join()) {
      const missing = all.slice(i0, all.indexOf(id)).filter((x) => !below.includes(x));
      this.problems.push(`read marker ${id} passed ${missing.length} unseen (first ${missing[0]})`);
    } else if (i0 > 0 && !this.view.hasMore) {
      this.problems.push(`read marker ${id} with "the beginning" shown over ${i0} older messages`);
    }
  }

  /** Socket up, everything answered and delivered, retries run out of reasons, then scroll up to the top. */
  async settle(flush: () => Promise<void>) {
    if (!this.feed) this.openRoom();
    let quiet = 0;
    for (let round = 0; round < 40 && quiet < 2; round++) {
      if (this.silent) this.drop();
      if (!this.socketOpen) await this.reconnect();
      this.processOps();
      while (this.framesWaiting) this.deliver();
      for (const r of [...this.pending]) this.answer(r);
      await flush();
      const busy = this.pending.length || this.framesWaiting || (this.ws?.ops.length ?? 0) || !this.live.isLiveFor(ROOM);
      quiet = busy ? 0 : quiet + 1;
      await vi.advanceTimersByTimeAsync(31_000);
      await flush();
    }
    for (let guard = 0; this.view.hasMore && guard < 400; guard++) {
      this.scrollUp();
      await flush();
      for (const r of [...this.pending]) this.answer(r);
      await flush();
    }
  }

  /** The verdict after settle(): [] when the feed is exactly the server's list (see the header for content rules). */
  check(): string[] {
    const out = [...this.problems];
    const all = this.serverIds();
    const shown = this.shownIds();
    if (this.view.loading) out.push("still loading");
    if (this.view.hasMore) out.push("hasMore still on after scrolling to the top");
    if (shown.join() !== all.join()) {
      const missing = all.filter((id) => !shown.includes(id));
      const extra = shown.filter((id) => !all.includes(id));
      out.push(`feed != server: ${missing.length} missing (first ${missing[0]}), ${extra.length} extra, shown ${shown.length} of ${all.length}`);
      return out;
    }
    const newest = new Set(all.slice(-this.limit));
    for (const sm of this.msgs) {
      const mine = this.view.messages.find((m) => m.id === sm.id)!;
      const want = this.view_(sm);
      // A change whose live event never reached me is only re-read for the newest page (spec: deferred, see docs).
      const bodyKnown = newest.has(sm.id) || sm.bodyFrame === undefined || !!sm.bodyFrame?.delivered;
      if (bodyKnown && (mine.body !== want.body || !!mine.deleted !== !!want.deleted || mine.editedAt !== want.editedAt)) {
        out.push(`stale text on ${sm.id}: shown "${mine.body}"${mine.deleted ? " (deleted)" : ""}, server "${want.body}"${want.deleted ? " (deleted)" : ""}`);
      }
      const reactKnown = newest.has(sm.id) || sm.reactFrame === undefined || !!sm.reactFrame?.delivered;
      const norm = (rs: Reaction[] | undefined) => JSON.stringify([...(rs ?? [])].sort((a, b) => (a.emoji < b.emoji ? -1 : 1)));
      if (reactKnown && norm(mine.reactions) !== norm(want.reactions)) {
        out.push(`stale reactions on ${sm.id}: shown ${norm(mine.reactions)}, server ${norm(want.reactions)}`);
      }
    }
    return out;
  }
}
