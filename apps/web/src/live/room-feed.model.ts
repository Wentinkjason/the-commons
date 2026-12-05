// What: a tiny in-memory model of the server (three rooms' ordered messages, newest-first pages, edits, deletes,
// reactions, and per socket the hub's in-order frame handling: an unsubscribe takes effect at its turn, a subscribe
// lands later with its ack, events flow in order) wired to the REAL LiveSocket, the REAL openRoomFeed and HomePage's
// REAL room-list subscription (live/room-list-live.ts) the way HomePage + RoomView wire them. Test-only:
// room-feed.walk.test.ts (seeded random walks) and room-feed.test.ts (the verifiers' breaking inputs) drive it.
// Why (review round 3, 2026-12-01; round 4, 2026-12-02): the open room's catch-up broke under hand-written scenarios;
// the invariant ("once the socket is up and every request answered, scrolling to the top shows exactly the server's
// list, and the read marker never passed a message the person couldn't reach") is checked after arbitrary
// interleavings. Round 4: the model used to wire ONE permanent subscription and ONE room, so it could not see the
// class the round-4 verifier found (HomePage unsubscribes and re-subscribes the list on every room click; a stale
// ack could call the clicked room live before the hub had re-subscribed it). It now has three rooms, room clicks
// that run HomePage's effect cleanup + setup and RoomView's unmount / mount (after GET /rooms/:id answers), and a hub
// that handles one frame at a time.
// Every request is a pending object the walk can have the server READ (commit / snapshot) and later ANSWER or FAIL, so
// a page may be read early or late; every socket frame waits in a queue to be delivered or lost (a lost frame leaves
// the socket half-open: nothing more arrives until its close is reported); every op the client sends waits until
// the hub handles it.
// Test crew run 2 (2026-12-02, R4): I can leave a room through the API and rejoin it (iLeave / iRejoin). The hub
// model then does what apps/api live/hub.ts does: member.left reaches my socket and is followed by
// {op:"unsubscribed", left:true}, the room drops off the socket, a page or post there is 403 while I'm out, a
// subscribe for it is refused, and my rejoin puts it back on the socket with {op:"subscribed", auto:true} before my
// member.joined. A subscribe's ack names exactly the rooms the socket holds when the query finishes.
// How to tell it works: the walk test reports 0 broken walks; check() returns [] for a correct feed and names the
// first difference otherwise. Mutations go red: anchoring REST posts in room-feed.ts, or trusting any `subscribed`
// ack in LiveSocket (dropping the per-room `pending` count, docs/PHASE1-SPEC.md round 4).
// Stale when: RoomView/HomePage wire the feed or the socket differently (RoomView's effect order: NotificationBell
// (child) subscribes [], then the feed, then typing; HomePage: getRoom effect, then the room-list subscription), the
// API's page / hub ack / event shapes change, or LiveSocket's reconnect backoff exceeds 40 s (reconnect() waits that
// long for the retry socket).
import { vi } from "vitest";
import type { MessagePage, MessageView, Reaction } from "@commons/shared";
import { LiveSocket } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { openRoomFeed, type FeedState, type RoomFeed } from "./room-feed";
import { roomListLiveDeps, subscribeRoomList } from "./room-list-live";
import { isClientLine } from "./system-lines";

/** The room list (HomePage's rooms, in list order). ROOM is the one open at the start. */
export const ROOMS = ["r1", "r2", "r3"];
export const ROOM = ROOMS[0];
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
  id: string; roomId: string; createdAt: string; author: typeof ME; body: string; editedAt?: string; deleted?: boolean;
  reacts: Map<string, Set<string>>;
  /** The event of the last edit/delete, and of the last reaction change: null = no live socket heard it. */
  bodyFrame?: Frame | null; reactFrame?: Frame | null;
}
interface Conn {
  ws: FakeWs; rooms: Set<string>; queue: Frame[]; silent: boolean;
  /** A subscribe the hub took off the socket and whose membership query hasn't answered yet. */
  querying?: string[];
}
type Result = { ok: true; v: unknown } | { ok: false; e: unknown };
export interface Req {
  /** "room" = HomePage's GET /rooms/:id + /members for the clicked room (its answer mounts RoomView). */
  kind: "list" | "older" | "post" | "react" | "room";
  run: () => unknown;
  result?: Result;
  /** The RoomView mount that sent it (feed requests only). */
  view?: number;
  resolve: (v: any) => void;
  reject: (e: unknown) => void;
}

const sameDeps = (a: readonly unknown[] | undefined, b: readonly unknown[]) =>
  !!a && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

export class Sim {
  msgs: SMsg[] = [];
  private clock = 0;
  conn?: Conn;
  live = new LiveSocket();
  /** The room HomePage has selected (the URL). */
  activeId = ROOM;
  /** The room whose RoomView is mounted (undefined while GET /rooms/:id is in flight or failed). */
  viewRoom?: string;
  feed?: RoomFeed;
  view: FeedState = { messages: [], hasMore: false, loading: true, loadingOlder: false };
  reads: string[] = [];
  problems: string[] = [];
  pending: Req[] = [];
  trace: string[] = [];
  /** GET /rooms/:id failed: HomePage shows an error until another room is clicked. */
  roomError = false;
  private readonly roomList = ROOMS.map((id) => ({ id }));
  private homeDeps?: unknown[];
  private homeOff?: () => void;
  /** HomePage's getRoom effect: bumped by its cleanup, so an older answer is ignored (its `live` flag). */
  private roomTok = 0;
  private viewOffs: (() => void)[] = [];
  /** +1 at every RoomView mount and unmount: only the mounted view's feed renders. */
  private viewGen = 0;

  constructor(public limit: number) {
    // HomePage mounts (the room list is loaded): its effects in order, getRoom for the URL's room, then the list's
    // subscription.
    this.requestRoom(this.activeId);
    this.homeEffect();
  }

  /** The app is up: the first socket opens and the hub acknowledges the room list's subscription. */
  start() {
    const ws = this.ws!;
    ws.open();
    this.conn = { ws, rooms: new Set(), queue: [], silent: false };
    this.processOps();
    this.deliverAll();
  }
  /** Someone else posts `n` messages in `room` (default: the selected one); live to me only if the hub would send it. */
  others(n: number, room = this.activeId) { for (let i = 0; i < n; i++) this.post(room, OTHER, "o"); }
  /** Reconnect, the hub acknowledges, every waiting frame is delivered: the room is live again. */
  async up() {
    await this.reconnect();
    this.processOps();
    this.deliverAll();
  }
  deliverAll() { while (this.framesWaiting) this.deliver(); }
  /** Pending requests the room view on screen sent (requests of views unmounted since are left out). */
  get onScreen(): Req[] { return this.viewRoom ? this.pending.filter((p) => p.view === this.viewGen) : []; }
  /** Pending requests of one kind, oldest first. */
  waiting(kind: Req["kind"]) { return this.pending.filter((p) => p.kind === kind); }

  // ------------------------------------------------------------------ server side

  private now(): string { this.clock += 1; return new Date(T0 + this.clock * 1000).toISOString(); }
  /** Rooms I'm a member of (R4: iLeave / iRejoin through the API). */
  member = new Set(ROOMS);
  private mustBeIn(room: string) {
    if (!this.member.has(room)) throw new ApiRequestError(403, "You're not in that room");
  }
  private find(id: string): SMsg {
    const m = this.msgs.find((x) => x.id === id);
    if (!m) throw new ApiRequestError(404, "not_found");
    return m;
  }
  private reactionsFor(m: SMsg): Reaction[] {
    return [...m.reacts].filter(([, who]) => who.size).map(([emoji, who]) => ({ emoji, count: who.size, mine: who.has(ME.id) }));
  }
  view_(m: SMsg, withReactions = true): MessageView {
    const v: MessageView = { id: m.id, roomId: m.roomId, author: m.author, body: m.deleted ? "" : m.body, createdAt: m.createdAt };
    if (m.editedAt && !m.deleted) v.editedAt = m.editedAt;
    if (m.deleted) v.deleted = true;
    if (withReactions) v.reactions = m.deleted ? [] : this.reactionsFor(m);
    return v;
  }
  /** Publish to my current socket if the hub would: subscribed to the room, connection alive. */
  private publish(room: string, event: string, data: unknown): Frame | null {
    const c = this.conn;
    if (!c || c.silent || c.ws.readyState !== FakeWs.OPEN || !c.rooms.has(room)) return null;
    const f: Frame = { data: { event, roomId: room, data, at: new Date(T0 + this.clock * 1000).toISOString() }, delivered: false };
    c.queue.push(f);
    return f;
  }
  post(room: string, author: typeof ME, body: string): MessageView {
    if (author.id === ME.id) this.mustBeIn(room);
    const n = this.msgs.length + 1;
    const m: SMsg = { id: `m${String(n).padStart(4, "0")}`, roomId: room, createdAt: this.now(), author, body, reacts: new Map() };
    this.msgs.push(m);
    const v = this.view_(m);
    this.publish(room, "message.created", v);
    return v;
  }
  edit(id: string) {
    const m = this.find(id);
    if (m.deleted) return;
    m.body = `${m.body}*`;
    m.editedAt = this.now();
    m.bodyFrame = this.publish(m.roomId, "message.edited", this.view_(m, false));
  }
  remove(id: string) {
    const m = this.find(id);
    if (m.deleted) return;
    this.now();
    m.deleted = true;
    m.bodyFrame = this.publish(m.roomId, "message.deleted", this.view_(m));
    m.reactFrame = m.bodyFrame;
  }
  react(id: string, emoji: string, who: string, on: boolean): Reaction[] {
    const m = this.find(id);
    if (who === ME.id) this.mustBeIn(m.roomId);
    if (m.deleted) throw new ApiRequestError(404, "not_found");
    this.now();
    const set = m.reacts.get(emoji) ?? new Set<string>();
    m.reacts.set(emoji, set);
    const had = set.has(who);
    if (on) set.add(who); else set.delete(who);
    if (had !== on) {
      m.reactFrame = this.publish(m.roomId, on ? "reaction.added" : "reaction.removed", { messageId: id, emoji, actor: OTHER, reactions: this.reactionsFor(m) });
    }
    return this.reactionsFor(m);
  }
  memberJoined(room = this.activeId) {
    this.publish(room, "member.joined", { type: "user", id: `u-x${this.clock}`, name: "X", isAgent: false, role: "member" });
  }
  msgsIn(room: string) { return this.msgs.filter((m) => m.roomId === room); }

  /**
   * R4: I leave `room` through the API (another tab, a script). My socket hears member.left, then the hub drops the
   * room and says so ({op:"unsubscribed", left:true}).
   */
  iLeave(room = this.activeId) {
    if (!this.member.delete(room)) return;
    this.publish(room, "member.left", { ...ME, role: "member" });
    const c = this.conn;
    if (c && c.rooms.delete(room) && !c.silent && c.ws.readyState === FakeWs.OPEN) {
      c.queue.push({ data: { op: "unsubscribed", roomIds: [room], left: true }, delivered: false });
    }
  }
  /** R4: I join `room` again (an invite): the hub puts it on my socket ({op:"subscribed", auto:true}), then member.joined. */
  iRejoin(room = this.activeId) {
    if (this.member.has(room)) return;
    this.member.add(room);
    const c = this.conn;
    if (c && c.ws.readyState === FakeWs.OPEN && !c.rooms.has(room)) {
      c.rooms.add(room);
      if (!c.silent) c.queue.push({ data: { op: "subscribed", roomIds: [room], refused: [], auto: true }, delivered: false });
    }
    this.publish(room, "member.joined", { ...ME, role: "member" });
  }
  page(room: string, opts: { before?: string; limit?: number }): MessagePage {
    this.mustBeIn(room);
    const limit = opts.limit ?? 50;
    const all = this.msgsIn(room);
    let end = all.length;
    if (opts.before) {
      end = all.findIndex((m) => m.id === opts.before);
      if (end < 0) throw new ApiRequestError(400, "before is not a message in this room");
    }
    const start = Math.max(0, end - limit);
    return { messages: all.slice(start, end).reverse().map((m) => this.view_(m)), hasMore: start > 0 };
  }

  // ------------------------------------------------------------------ client wiring (HomePage + RoomView)

  private request<T>(kind: Req["kind"], run: () => T): Promise<T> {
    const view = this.viewGen;
    return new Promise<T>((resolve, reject) => { this.pending.push({ kind, run, resolve, reject, view }); });
  }

  get roomOpen() { return !!this.feed; }

  /** HomePage's room-list subscription effect, through the same functions the page calls (live/room-list-live.ts). */
  private homeEffect() {
    const deps = roomListLiveDeps(this.roomList);
    if (sameDeps(this.homeDeps, deps)) return;
    this.homeOff?.(); // React: the cleanup of the previous run first...
    this.homeDeps = deps;
    // ...then the setup. HomePage's own handler (unread counts, member panel, list reload) changes no subscription.
    this.homeOff = subscribeRoomList({ subscribe: (ids, fn) => this.live.add(ids, fn) }, this.roomList, () => undefined);
  }

  /** HomePage's getRoom effect setup: setRoom(undefined), then GET /rooms/:id + /members; the answer mounts RoomView. */
  private requestRoom(room: string) {
    const tok = this.roomTok;
    this.roomError = false;
    this.pending.push({
      kind: "room",
      run: () => room,
      // Synchronous on purpose (the model's step = the answer has landed and React committed the mount).
      resolve: () => { if (tok === this.roomTok && !this.viewRoom) this.mountView(room); },
      reject: () => { if (tok === this.roomTok) this.roomError = true; },
    });
  }

  /**
   * A click on another room in the list (the URL's room id changes). React commit 1: the cleanups of the effects whose
   * deps changed (getRoom's, the room-list subscription's: LiveSocket unsubscribes every listed room nobody else holds),
   * then their setups (getRoom requested, the whole list subscribed again). Commit 2: room is undefined, RoomView
   * unmounts. Its successor mounts when the "room" request answers. Returns false when the room was already selected.
   */
  click(room: string): boolean {
    if (room === this.activeId) return false;
    this.activeId = room;
    this.roomTok++; // getRoom cleanup (live = false)
    // Outside review 2026-12-02, M27: the deps no longer hold the open room, so a click re-subscribes nothing (resub is
    // false unless the list's rooms changed); kept generic so the model follows whatever room-list-live.ts says.
    const deps = roomListLiveDeps(this.roomList);
    const resub = !sameDeps(this.homeDeps, deps);
    if (resub) this.homeOff?.();
    this.requestRoom(room);
    if (resub) {
      this.homeDeps = deps;
      this.homeOff = subscribeRoomList({ subscribe: (ids, fn) => this.live.add(ids, fn) }, this.roomList, () => undefined);
    }
    this.unmountView();
    return true;
  }

  /** RoomView mounts for `room`: NotificationBell (a child: its effects run first) subscribes [], then openRoomFeed, then typing. */
  private mountView(room: string) {
    this.viewRoom = room;
    const gen = ++this.viewGen;
    this.reads = [];
    const live = this.live;
    const offBell = live.add([], () => undefined);
    const feed = openRoomFeed({
      api: {
        listMessages: (roomId, opts = {}) => this.request(opts.before ? "older" : "list", () => this.page(roomId, opts)),
        postMessage: (roomId, req) => this.request("post", () => this.post(roomId, ME, req.body)),
        addReaction: (mid, emoji) => this.request("react", () => this.react(mid, emoji, ME.id, true)),
        removeReaction: (mid, emoji) => this.request("react", () => this.react(mid, emoji, ME.id, false)),
        subscribe: (roomIds, fn) => live.add(roomIds, fn),
        isLiveFor: (roomId) => live.isLiveFor(roomId),
        onLiveChange: (fn) => live.onLiveChange(fn),
      },
      roomId: room,
      meId: ME.id,
      limit: this.limit,
      visible: () => true,
      onChange: (state) => { if (this.viewGen === gen) { this.view = state; this.checkShape(); } },
      onRead: (id) => { this.reads.push(id); this.checkRead(room, id); },
    });
    this.feed = feed;
    const offTyping = live.add([room], () => undefined); // RoomView's typing effect
    this.viewOffs = [() => feed.stop(), offTyping, offBell];
  }

  /** RoomView unmounts: its effects' cleanups (the feed stops, typing and the bell unsubscribe). */
  private unmountView() {
    if (!this.viewRoom) return;
    const offs = this.viewOffs;
    this.viewOffs = [];
    this.viewGen++;
    this.feed = undefined;
    this.viewRoom = undefined;
    this.view = { messages: [], hasMore: false, loading: true, loadingOlder: false };
    offs.forEach((f) => f());
  }

  /**
   * RoomView mounts for the selected room now: GET /rooms/:id answers. If it had failed (HomePage shows an error and
   * re-running needs a change of room), the person clicks another room and back first.
   */
  openRoom() {
    if (this.viewRoom) return;
    const newest = (room: string) => [...this.pending].reverse().find((p) => p.kind === "room" && p.run() === room);
    let r = newest(this.activeId);
    if (!r || this.roomError) {
      const back = this.activeId;
      this.click(ROOMS.find((x) => x !== back)!);
      this.click(back);
      r = newest(back);
    }
    // Older "room" requests (rooms clicked through) are stale: answering them changes nothing.
    this.answer(r!);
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
  /** The socket the hub is serving (the newest one once it opened). */
  private get served(): Conn | undefined {
    const c = this.conn;
    return c && c.ws === this.ws && c.ws.readyState === FakeWs.OPEN ? c : undefined;
  }
  /**
   * Ops the client sent on the current socket that the hub hasn't finished: a subscribe whose membership query is in
   * flight comes first as op "subscribing".
   */
  get opsWaiting(): { op: string; roomIds?: string[] }[] {
    const c = this.served;
    if (!c) return [];
    return c.querying ? [{ op: "subscribing", roomIds: c.querying }, ...c.ws.ops] : c.ws.ops;
  }
  /**
   * The hub takes one step on the current socket, frames strictly in order (apps/api live/hub.ts): an unsubscribe
   * takes effect at its turn; a subscribe first starts its membership query (nothing after it is handled meanwhile),
   * and a later step finishes it: the rooms are added and its ack joins the event stream at that point.
   */
  processOne(): boolean {
    const c = this.served;
    if (!c) return false;
    if (c.querying) {
      const ids = c.querying;
      c.querying = undefined;
      if (c.silent) return true;
      // As the hub: the rooms I'm in are added; the ack names what the socket holds now (R4: a rejoin meanwhile too).
      ids.forEach((r) => { if (this.member.has(r)) c.rooms.add(r); });
      const ok = ids.filter((r) => c.rooms.has(r));
      c.queue.push({ data: { op: "subscribed", roomIds: ok, refused: ids.filter((r) => !ok.includes(r)) }, delivered: false });
      return true;
    }
    const op = c.ws.ops.shift();
    if (!op) return false;
    if (c.silent) return true;
    if (op.op === "subscribe") {
      c.querying = op.roomIds ?? [];
    } else if (op.op === "unsubscribe") {
      op.roomIds?.forEach((r) => c.rooms.delete(r));
      c.queue.push({ data: { op: "unsubscribed", roomIds: op.roomIds ?? [] }, delivered: false });
    }
    return true;
  }
  /** The hub handles every op the client sent so far. */
  processOps() { while (this.processOne()) { /* in order */ } }
  /** Frames the current connection can still deliver (none once it closed or went half-open). */
  get framesWaiting() {
    const c = this.conn;
    return c && !c.silent && c.ws.readyState === FakeWs.OPEN ? c.queue.length : 0;
  }
  /** An ack for a subscribe is still on the wire: sent by the client and not handled, or handled and not delivered. */
  get ackOnTheWire(): boolean {
    const c = this.served;
    if (!c || c.silent) return false;
    return !!c.querying || c.ws.ops.some((o) => o.op === "subscribe") ||
      c.queue.some((f) => (f.data as { op?: string }).op === "subscribed");
  }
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

  /** The server's list for the room on screen (the selected one while none is mounted). */
  serverIds(room = this.viewRoom ?? this.activeId) { return this.msgsIn(room).map((m) => m.id); }
  shownIds() { return this.view.messages.filter((m) => !isClientLine(m)).map((m) => m.id); }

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
    const foreign = this.view.messages.find((m) => !isClientLine(m) && m.roomId !== this.viewRoom);
    if (foreign) this.problems.push(`message ${foreign.id} of room ${foreign.roomId} shown in ${this.viewRoom}`);
  }

  /** The read marker may only land where nothing below it is a hole the person can't scroll to. */
  private checkRead(room: string, id: string) {
    if (room !== this.viewRoom) { this.problems.push(`read marker moved in ${room} after its view unmounted`); return; }
    const shown = this.shownIds();
    const at = shown.indexOf(id);
    if (at < 0) { this.problems.push(`read marker on ${id}, which is not in the feed`); return; }
    const below = shown.slice(0, at + 1);
    const all = this.serverIds(room);
    const i0 = all.indexOf(below[0]);
    if (all.slice(i0, i0 + below.length).join() !== below.join()) {
      const missing = all.slice(i0, all.indexOf(id)).filter((x) => !below.includes(x));
      this.problems.push(`read marker ${id} in ${room} passed ${missing.length} unseen (first ${missing[0]})`);
    } else if (i0 > 0 && !this.view.hasMore) {
      this.problems.push(`read marker ${id} with "the beginning" shown over ${i0} older messages`);
    }
  }

  /** Socket up, everything handled, answered and delivered, retries run out of reasons, then scroll up to the top. */
  async settle(flush: () => Promise<void>) {
    for (const r of ROOMS) this.iRejoin(r); // R4: the verdict is about a room I'm in
    if (!this.feed) this.openRoom();
    let quiet = 0;
    for (let round = 0; round < 40 && quiet < 2; round++) {
      if (this.silent) this.drop();
      if (!this.socketOpen) await this.reconnect();
      this.processOps();
      while (this.framesWaiting) this.deliver();
      for (const r of [...this.pending]) this.answer(r);
      if (!this.feed) this.openRoom();
      await flush();
      const busy = this.pending.length || this.framesWaiting || this.opsWaiting.length || !this.feed ||
        !this.live.isLiveFor(this.viewRoom!);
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

  /**
   * LiveSocket's contract (isLiveFor): a room called live has every later event of it sent to me, in order, so the hub
   * must hold it on the socket I'm reading. Returns the first room the client calls live that the hub doesn't hold
   * (a half-open socket is exempt: its close is still coming).
   */
  liveLie(): string | undefined {
    const c = this.served;
    if (!c || c.silent) return undefined;
    // R4: the hub dropped a room I left and its {op:"unsubscribed", left} is still on the wire: that close is coming.
    const leaving = (r: string) => c.queue.some((f) => {
      const d = f.data as { op?: string; left?: boolean; roomIds?: string[] };
      return d.op === "unsubscribed" && d.left && d.roomIds?.includes(r);
    });
    return ROOMS.find((r) => this.live.isLiveFor(r) && !c.rooms.has(r) && !leaving(r));
  }

  /** The verdict after settle(): [] when the feed is exactly the server's list (see the header for content rules). */
  check(): string[] {
    const out = [...this.problems];
    if (!this.viewRoom) { out.push("no room on screen"); return out; }
    const room = this.viewRoom;
    const all = this.serverIds(room);
    const shown = this.shownIds();
    if (!this.live.isLiveFor(room)) out.push(`${room} never became live again`);
    if (this.view.loading) out.push("still loading");
    if (this.view.hasMore) out.push("hasMore still on after scrolling to the top");
    if (shown.join() !== all.join()) {
      const missing = all.filter((id) => !shown.includes(id));
      const extra = shown.filter((id) => !all.includes(id));
      out.push(`feed of ${room} != server: ${missing.length} missing (first ${missing[0]}), ${extra.length} extra, shown ${shown.length} of ${all.length}`);
      return out;
    }
    const newest = new Set(all.slice(-this.limit));
    for (const sm of this.msgsIn(room)) {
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
