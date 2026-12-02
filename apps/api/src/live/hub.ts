// Websocket /ws (PHASE1-SPEC S3). Cookie-authenticated through the same session hook as REST (the upgrade is a GET).
// Client -> server: {op:"subscribe"|"unsubscribe", roomIds} and {op:"typing", roomId}.
// Server -> client: ServerEvent {event, roomId, data, at} for subscribed rooms, user-scoped events (S5
// notification.created) to all of that user's sockets regardless of subscriptions, plus acks
// {op:"subscribed", roomIds, refused} / {op:"unsubscribed", roomIds} / {op:"error", error}.
// Membership is checked per room at subscribe time; a member.left event drops that member's subscription.
// Typing is relayed through the bus (never stored), throttled to 1 per 3 s per member per room.
// S4: your own member.joined subscribes your sockets to that room; a bus event's `joins` hint does the same for the
// members it names (a new DM's two joins reach both people, live/bus.ts BusEvent).
// Repair: a socket lives no longer than its session. Logout closes that session's sockets (bus session channel),
// and a socket whose session has passed its expiresAt is closed (code 4001) instead of being sent anything
// (live/session-end.test.ts). A slid session simply reconnects: the client re-authenticates on the new upgrade.
// Room ids a client sends are canonicalised (canonId) so any letter case subscribes/types (core/id-case.test.ts).
// Test crew run 1 (live/test-crew-ws.test.ts): each socket's frames run one at a time in arrival order (bug 12);
// an ended socket's frames are ignored at once and the socket is cut off after CLOSE_GRACE_MS if it doesn't answer
// the close (bug 19); typing reads the typist's current name from the database, not a name cached at connect
// (bug 20); a frame that isn't a JSON object is "Unknown op", never "Internal error" (bug 22).
// Review of run 1: a member.left delivered while a subscribe's membership query is in flight keeps that room out of
// the answer (live/leave-race.test.ts); a plain GET /ws and a handshake ws refuses answer { error }
// (core/edge-review.test.ts).
// Test crew run 2 (live/run2.test.ts, 2026-12-02): every subscribe frame gets exactly one `subscribed` answer
// (SubscribedAck in packages/shared): rooms it could not take are listed in `refused`, and those worth asking again
// (hub busy, membership query failed, more than SUBSCRIBE_MAX_ROOMS in one frame: the first 200 are taken) also in
// `retry`, with `error` saying why (R2, bug 4). Frames past MAX_QUEUED_FRAMES are answered at their turn, so every
// answer goes out in frame order (bug 15); past MAX_REFUSED_FRAMES more the socket is closed 1008. A member.left of
// mine that drops a room is followed by {op:"unsubscribed", left:true}, and my own member.joined that subscribes a room
// is preceded by {op:"subscribed", auto:true}, so a client knows exactly when the room stops and starts streaming (R4).
// Works when: the websocket tests in chat.test.ts and live/*.test.ts pass. Stale when: agents connect here
// (Phase 2: key auth), or several API processes run (then the throttle map below is per-process and needs to move
// or be accepted).
import type { Socket } from "node:net";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import { and, eq, inArray } from "drizzle-orm";
import { SUBSCRIBE_MAX_ROOMS, type Actor, type ServerEvent, type SubscribedAck, type TypingEvent, type UnsubscribedAck } from "@commons/shared";
import { roomMembers } from "../db/schema.js";
import { authorOf, canonId, isUuid, keyOf, requireActor, type Ctx } from "../core/common.js";
import { writeRawError } from "../core/edge.js";
import { personalize, type ReactionBusData, type ReactionEventData } from "../chat/reactions.js";
import type { BusEvent } from "./bus.js";

/** The hub's path: the only route that may upgrade to a websocket (app.ts refuses an upgrade anywhere else, bug 9). */
export const LIVE_PATH = "/ws";
export const TYPING_THROTTLE_MS = 3000;
/** Frames waiting their turn on one socket. Past this the socket is flooding: extra frames are answered and dropped. */
export const MAX_QUEUED_FRAMES = 64;
/** Refused frames waiting for their turn to be answered (bug 15). Past this as well, the socket is closed (1008). */
export const MAX_REFUSED_FRAMES = 64;
export const TOO_MANY_FRAMES = "Too many frames at once, slow down";
export const SUBSCRIBE_FAILED = "Couldn't check membership just now, try again";
export const TOO_MANY_ROOMS = `At most ${SUBSCRIBE_MAX_ROOMS} rooms per subscribe frame`;
export const ROOM_IDS_ARRAY = "roomIds must be an array";
/** After a session ends: how long a socket gets to answer the close frame before the TCP connection is cut. */
export const CLOSE_GRACE_MS = 1000;

interface Conn {
  socket: WebSocket; actor: Actor; key: string; rooms: Set<string>;
  /** The session that opened this socket (absent only in tests that attach without one). */
  sessionId?: string; expiresAtMs?: number;
  /** Bug 12: this socket's frames, chained so each one finishes before the next starts. */
  queue: Promise<void>; queued: number;
  /** Bug 15: frames past MAX_QUEUED_FRAMES, waiting on the same chain to be refused at their turn. */
  refusing: number;
  /** Bug 19: set when the session ended. From then on nothing this socket sends is acted on. */
  ended: boolean;
  /**
   * While a subscribe's membership query is in flight: rooms this member left meanwhile (and hasn't rejoined). The
   * query may have read the row before the leave, so its answer must not subscribe them (live/leave-race.test.ts).
   */
  leftDuringSubscribe?: Set<string>;
}

/**
 * Close code for "your session ended": logout or expiry. The web client stops retrying on it, re-checks GET /me once
 * and resumes (session only slid) or signs out (apps/web LiveSocket + api/session.ts). Keep the two in step.
 */
export const SESSION_ENDED_CLOSE = 4001;

export class LiveHub {
  private conns = new Set<Conn>();
  private lastTyping = new Map<string, number>();
  private unsubscribeBus: () => void;
  private unsubscribeUsers: () => void;
  private unsubscribeSessions: () => void;

  constructor(private ctx: Ctx, private nowMs: () => number = Date.now) {
    this.unsubscribeBus = ctx.bus.subscribe((ev) => this.deliver(ev));
    this.unsubscribeUsers = ctx.bus.subscribeUsers((userId, ev) => this.deliverToUser(userId, ev));
    this.unsubscribeSessions = ctx.bus.subscribeSessionEnded((sessionId) => this.dropSession(sessionId));
  }

  get connectionCount() {
    return this.conns.size;
  }

  attach(socket: WebSocket, actor: Actor, session?: { id: string; expiresAt: Date }) {
    const conn: Conn = {
      socket, actor, key: keyOf(actor), rooms: new Set(), queue: Promise.resolve(), queued: 0, refusing: 0, ended: false,
      ...(session ? { sessionId: session.id, expiresAtMs: session.expiresAt.getTime() } : {}),
    };
    this.conns.add(conn);
    socket.on("message", (raw) => {
      if (!this.alive(conn)) return;
      const text = raw.toString();
      if (conn.queued >= MAX_QUEUED_FRAMES) {
        // Bug 15: refused at its turn, not now, so its answer can't overtake the answers of the frames before it.
        if (conn.refusing >= MAX_REFUSED_FRAMES) {
          try { conn.socket.close(1008, TOO_MANY_FRAMES); } catch { /* already closing */ }
          return;
        }
        conn.refusing++;
        conn.queue = conn.queue.then(() => {
          conn.refusing--;
          if (this.alive(conn)) this.refuse(conn, text);
        });
        return;
      }
      conn.queued++;
      // In order: a subscribe waiting on its membership query is never overtaken by the unsubscribe or typing
      // sent after it. The liveness check runs again at the frame's turn: a logout in between drops it.
      conn.queue = conn.queue.then(async () => {
        try {
          if (this.alive(conn)) await this.onMessage(conn, text);
        } catch {
          this.send(conn, { op: "error", error: "Internal error" }); // never a subscribe: onMessage answers those itself
        } finally {
          conn.queued--;
        }
      });
    });
    socket.on("close", () => this.conns.delete(conn));
    socket.on("error", () => this.conns.delete(conn));
  }

  close() {
    this.unsubscribeBus();
    this.unsubscribeUsers();
    this.unsubscribeSessions();
    this.conns.clear();
  }

  /** Logout: close every socket that session opened (on this process; the bus brings it to the others). */
  dropSession(sessionId: string) {
    for (const conn of this.conns) if (conn.sessionId === sessionId) this.end(conn);
  }

  /** False (and the socket closed) once the session ended or its expiry has passed. */
  private alive(conn: Conn): boolean {
    if (conn.ended) return false;
    if (conn.expiresAtMs === undefined || this.nowMs() < conn.expiresAtMs) return true;
    this.end(conn);
    return false;
  }

  /**
   * The session is over: stop acting on this socket now (not when the close handshake finishes), ask it to close,
   * and cut the connection if it hasn't closed within CLOSE_GRACE_MS (a client may ignore the close frame; the ws
   * library alone would wait 30 s).
   */
  private end(conn: Conn) {
    if (conn.ended) return;
    conn.ended = true;
    conn.rooms.clear();
    this.conns.delete(conn);
    const { socket } = conn;
    try {
      socket.close(SESSION_ENDED_CLOSE, "Session ended");
    } catch {
      /* already closing */
    }
    const cut = setTimeout(() => {
      if (socket.readyState !== socket.CLOSED) {
        try {
          socket.terminate();
        } catch {
          /* already gone */
        }
      }
    }, CLOSE_GRACE_MS);
    cut.unref?.();
  }

  /**
   * A frame that came while MAX_QUEUED_FRAMES were waiting, answered at its turn and not acted on. A subscribe still
   * gets its one `subscribed`, every room in `refused` and `retry` (R2: the client counts it off and asks again later).
   */
  private refuse(conn: Conn, raw: string) {
    let msg: { op?: unknown; roomIds?: unknown } | undefined;
    try {
      msg = JSON.parse(raw);
    } catch { /* answered below */ }
    if (msg && typeof msg === "object" && msg.op === "subscribe") {
      const ids = Array.isArray(msg.roomIds) ? this.idsOf(msg.roomIds) : [];
      return this.send(conn, { op: "subscribed", roomIds: [], refused: ids, ...(ids.length ? { retry: ids } : {}), error: TOO_MANY_FRAMES } satisfies SubscribedAck);
    }
    this.send(conn, { op: "error", error: TOO_MANY_FRAMES });
  }

  /** The room ids of a frame: strings only, canonical case (conn.rooms and every event use the stored id), deduplicated. */
  private idsOf(roomIds: unknown[]): string[] {
    return [...new Set(roomIds.filter((x): x is string => typeof x === "string").map(canonId))];
  }

  private send(conn: Conn, msg: unknown) {
    if (!conn.ended && conn.socket.readyState === conn.socket.OPEN) conn.socket.send(JSON.stringify(msg));
  }

  private async onMessage(conn: Conn, raw: string) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return this.send(conn, { op: "error", error: "Not JSON" });
    }
    // Bug 22: null, numbers, strings, booleans and arrays parse fine but are no frame (null used to throw on .op).
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return this.send(conn, { op: "error", error: "Unknown op" });
    }
    const msg = parsed as { op?: unknown; roomIds?: unknown; roomId?: unknown };
    if (msg.op === "unsubscribe") {
      if (!Array.isArray(msg.roomIds)) return this.send(conn, { op: "error", error: ROOM_IDS_ARRAY });
      const ids = this.idsOf(msg.roomIds); // no database work: any number is fine
      ids.forEach((id) => conn.rooms.delete(id));
      return this.send(conn, { op: "unsubscribed", roomIds: ids } satisfies UnsubscribedAck);
    }
    if (msg.op === "subscribe") {
      // R2: whatever happens, this frame gets exactly one `subscribed`.
      if (!Array.isArray(msg.roomIds)) {
        return this.send(conn, { op: "subscribed", roomIds: [], refused: [], error: ROOM_IDS_ARRAY } satisfies SubscribedAck);
      }
      const ids = this.idsOf(msg.roomIds);
      // Bug 4: the first SUBSCRIBE_MAX_ROOMS are taken, the rest are answered "ask again" (the web sends chunks).
      const taken = ids.slice(0, SUBSCRIBE_MAX_ROOMS);
      const retry = new Set(ids.slice(SUBSCRIBE_MAX_ROOMS));
      let error = retry.size ? TOO_MANY_ROOMS : undefined;
      const candidates = taken.filter(isUuid);
      // Frames run one at a time per socket, so at most one subscribe per socket is ever in flight.
      const leftMeanwhile = (conn.leftDuringSubscribe = new Set());
      let rows: { roomId: string }[] = [];
      try {
        rows = candidates.length ? await this.membership(conn.actor, candidates) : [];
      } catch {
        // R2: the membership query failed. Nothing is known about these rooms: refused, worth asking again.
        candidates.forEach((id) => retry.add(id));
        error = SUBSCRIBE_FAILED;
      } finally {
        conn.leftDuringSubscribe = undefined;
      }
      if (conn.ended) return; // the session ended while the query ran
      // A member.left delivered while the query ran found the room not yet subscribed, so deliver() couldn't drop it.
      rows.forEach((r) => { if (!leftMeanwhile.has(r.roomId)) conn.rooms.add(r.roomId); });
      // What this socket holds now: also a room my own member.joined subscribed while the query ran (R4).
      const ok = new Set(taken.filter((id) => conn.rooms.has(id)));
      const refused = ids.filter((id) => !ok.has(id));
      const again = refused.filter((id) => retry.has(id));
      return this.send(conn, {
        op: "subscribed", roomIds: [...ok], refused, ...(again.length ? { retry: again, error } : {}),
      } satisfies SubscribedAck);
    }
    if (msg.op === "typing") {
      const roomId = canonId(msg.roomId);
      if (typeof roomId !== "string" || !conn.rooms.has(roomId)) {
        return this.send(conn, { op: "error", error: "Subscribe to a room before typing in it" });
      }
      const k = `${conn.key}:${roomId}`;
      const t = this.nowMs();
      const last = this.lastTyping.get(k);
      if (last !== undefined && t - last < TYPING_THROTTLE_MS) return; // dropped silently
      this.lastTyping.set(k, t);
      if (this.lastTyping.size > 10_000) this.pruneTyping(t);
      // Bug 20: the name as it is now. A name cached at connect missed renames made while in no room (no
      // member.updated reaches anyone then). One primary-key read per relayed typing, at most 1 per 3 s per room.
      const actor = await authorOf(this.ctx.db, conn.actor);
      if (!this.alive(conn) || !conn.rooms.has(roomId)) return; // ended or left while the name loaded
      const data: TypingEvent = { roomId, actor };
      await this.ctx.bus.publish({ event: "typing", roomId, data, at: new Date(t).toISOString() });
      return;
    }
    return this.send(conn, { op: "error", error: "Unknown op" });
  }

  /** The rooms of `roomIds` this member is in. A method so a test can make it fail (live/run2.test.ts, R2). */
  protected membership(actor: Actor, roomIds: string[]): Promise<{ roomId: string }[]> {
    return this.ctx.db
      .select({ roomId: roomMembers.roomId })
      .from(roomMembers)
      .where(and(eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id), inArray(roomMembers.roomId, roomIds)));
  }

  private pruneTyping(t: number) {
    for (const [k, at] of this.lastTyping) if (t - at >= TYPING_THROTTLE_MS) this.lastTyping.delete(k);
  }

  private deliver(busEv: BusEvent) {
    const { joins: hinted, ...ev } = busEv; // the routing hint never goes out to a client
    const typingFrom = ev.event === "typing" ? keyOf((ev.data as TypingEvent).actor) : null;
    const left = ev.event === "member.left" ? keyOf(ev.data as { type: string; id: string }) : null;
    // S4: your own member.joined subscribes your open sockets to that room (a DM someone just opened with you,
    // or an invite accepted in another tab), so it streams without a reload. The event itself proves membership.
    // `joins` names more members the publisher just added (both people of a new DM), so the first of the DM's two
    // joins reaches the second person too (bug 21).
    const joins = new Set(hinted ?? []);
    if (ev.event === "member.joined") joins.add(keyOf(ev.data as { type: string; id: string }));
    for (const conn of this.conns) {
      if (!this.alive(conn)) continue;
      // A subscribe in flight must not add a room this member left meanwhile; a rejoin after the leave undoes that.
      if (left === conn.key) conn.leftDuringSubscribe?.add(ev.roomId);
      if (joins.has(conn.key)) {
        conn.leftDuringSubscribe?.delete(ev.roomId);
        if (!conn.rooms.has(ev.roomId)) {
          conn.rooms.add(ev.roomId);
          // R4: from here on this socket carries the room, so say so before the event (no subscribe frame asked).
          this.send(conn, { op: "subscribed", roomIds: [ev.roomId], refused: [], auto: true } satisfies SubscribedAck);
        }
      }
      if (!conn.rooms.has(ev.roomId)) continue;
      if (typingFrom === conn.key) continue; // don't echo your own typing
      this.send(conn, this.viewFor(ev, conn));
      if (left === conn.key) {
        conn.rooms.delete(ev.roomId);
        // R4: the room stopped streaming on this socket. A client that kept calling it live would anchor what comes
        // after a rejoin to what came before the leave, across messages it never got.
        this.send(conn, { op: "unsubscribed", roomIds: [ev.roomId], left: true } satisfies UnsubscribedAck);
      }
    }
  }

  /** S5 user channel: every socket of that user, whatever rooms it subscribed to (or none); nobody else. */
  private deliverToUser(userId: string, ev: ServerEvent) {
    for (const conn of this.conns) {
      if (conn.actor.type === "user" && conn.actor.id === userId && this.alive(conn)) this.send(conn, ev);
    }
  }

  /** Reaction events carry viewer-neutral tallies on the bus; each socket gets its own `mine` flags. */
  private viewFor(ev: ServerEvent, conn: Conn): ServerEvent {
    if (ev.event !== "reaction.added" && ev.event !== "reaction.removed") return ev;
    const d = ev.data as ReactionBusData;
    const data: ReactionEventData = { messageId: d.messageId, emoji: d.emoji, actor: d.actor, reactions: personalize(d.tallies, conn.key) };
    return { ...ev, data };
  }
}

/** Origin check against cross-site websocket hijacking: a browser Origin must be this host (Caddy/Vite keep Host). */
function sameOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser clients (tests, future agent SDK) send none
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

export async function livePlugin(app: FastifyInstance, ctx: Ctx) {
  const hub = new LiveHub(ctx);
  app.addHook("onClose", async () => hub.close());

  // A handshake the ws library refuses (bad Sec-WebSocket-Version or -Key, ...) was answered in plain text; with a
  // listener on this event ws hands us the socket instead, and the answer is the app's { error } (edge-review.test.ts).
  app.websocketServer.on("wsClientError", (err: Error, socket: Socket) => {
    const version = /Sec-WebSocket-Version/i.test(err.message);
    writeRawError(socket, /HTTP method/i.test(err.message) ? 405 : 400, err.message, version ? { "Sec-WebSocket-Version": "13, 8" } : {});
  });

  app.route({
    method: "GET",
    url: LIVE_PATH,
    preHandler: async (req, reply) => {
      if (!sameOrigin(req)) return reply.code(403).send({ error: "Cross-origin websocket refused" });
      return requireActor(req, reply);
    },
    // A plain GET (no upgrade) from a signed-in person. The plugin's own fallback was a 404 with an empty body.
    handler: async (_req, reply) => reply.code(404).send({ error: "Not found" }),
    wsHandler: (socket, req) => {
      const session = req.sessionId && req.sessionExpiresAt ? { id: req.sessionId, expiresAt: req.sessionExpiresAt } : undefined;
      hub.attach(socket, req.actor!, session);
    },
  });
}
