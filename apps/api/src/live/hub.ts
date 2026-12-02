// Websocket /ws (PHASE1-SPEC S3). Cookie-authenticated through the same session hook as REST (the upgrade is a GET).
// Client -> server: {op:"subscribe"|"unsubscribe", roomIds} and {op:"typing", roomId}.
// Server -> client: ServerEvent {event, roomId, data, at} for subscribed rooms, user-scoped events (S5
// notification.created) to all of that user's sockets regardless of subscriptions, plus acks
// {op:"subscribed", roomIds, refused} / {op:"unsubscribed", roomIds} / {op:"error", error}.
// Membership is checked per room at subscribe time; a member.left event drops that member's subscription.
// Typing is relayed through the bus (never stored), throttled to 1 per 3 s per member per room.
// S4: your own member.joined subscribes your sockets to that room. S7: member.updated renames that member's
// sockets, so typing carries the new name (integration/dm-notify-profile.test.ts).
// Repair: a socket lives no longer than its session. Logout closes that session's sockets (bus session channel),
// and a socket whose session has passed its expiresAt is closed (code 4001) instead of being sent anything
// (live/session-end.test.ts). A slid session simply reconnects: the client re-authenticates on the new upgrade.
// Works when: the websocket tests in chat.test.ts pass. Stale when: agents connect here (Phase 2: key auth),
// or several API processes run (then the throttle map below is per-process and needs to move or be accepted).
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import { and, eq, inArray } from "drizzle-orm";
import type { Actor, Author, ServerEvent, TypingEvent } from "@commons/shared";
import { roomMembers } from "../db/schema.js";
import { isUuid, keyOf, requireActor, type Ctx } from "../core/common.js";
import { personalize, type ReactionBusData, type ReactionEventData } from "../chat/reactions.js";

export const TYPING_THROTTLE_MS = 3000;
const MAX_ROOMS_PER_SUBSCRIBE = 200;

interface Conn {
  socket: WebSocket; actor: Actor; key: string; author: Author; rooms: Set<string>;
  /** The session that opened this socket (absent only in tests that attach without one). */
  sessionId?: string; expiresAtMs?: number;
}

/** Close code for "your session ended": logout or expiry. The client reconnects; a dead cookie gets a 401 then. */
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

  attach(socket: WebSocket, actor: Actor, author: Author, session?: { id: string; expiresAt: Date }) {
    const conn: Conn = {
      socket, actor, key: keyOf(actor), author, rooms: new Set(),
      ...(session ? { sessionId: session.id, expiresAtMs: session.expiresAt.getTime() } : {}),
    };
    this.conns.add(conn);
    socket.on("message", (raw) => {
      if (!this.alive(conn)) return;
      void this.onMessage(conn, raw.toString()).catch(() => this.send(conn, { op: "error", error: "Internal error" }));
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

  /** False (and the socket closed) once the session's expiry has passed. */
  private alive(conn: Conn): boolean {
    if (conn.expiresAtMs === undefined || this.nowMs() < conn.expiresAtMs) return true;
    this.end(conn);
    return false;
  }

  private end(conn: Conn) {
    this.conns.delete(conn);
    try {
      conn.socket.close(SESSION_ENDED_CLOSE, "Session ended");
    } catch {
      /* already closing */
    }
  }

  private send(conn: Conn, msg: unknown) {
    if (conn.socket.readyState === conn.socket.OPEN) conn.socket.send(JSON.stringify(msg));
  }

  private async onMessage(conn: Conn, raw: string) {
    let msg: { op?: unknown; roomIds?: unknown; roomId?: unknown };
    try {
      msg = JSON.parse(raw);
    } catch {
      return this.send(conn, { op: "error", error: "Not JSON" });
    }
    if (msg.op === "subscribe" || msg.op === "unsubscribe") {
      if (!Array.isArray(msg.roomIds) || msg.roomIds.length > MAX_ROOMS_PER_SUBSCRIBE) {
        return this.send(conn, { op: "error", error: `roomIds must be an array of at most ${MAX_ROOMS_PER_SUBSCRIBE}` });
      }
      const ids = [...new Set(msg.roomIds.filter((x): x is string => typeof x === "string"))];
      if (msg.op === "unsubscribe") {
        ids.forEach((id) => conn.rooms.delete(id));
        return this.send(conn, { op: "unsubscribed", roomIds: ids });
      }
      const candidates = ids.filter(isUuid);
      const rows = candidates.length
        ? await this.ctx.db
            .select({ roomId: roomMembers.roomId })
            .from(roomMembers)
            .where(and(eq(roomMembers.memberType, conn.actor.type), eq(roomMembers.memberId, conn.actor.id), inArray(roomMembers.roomId, candidates)))
        : [];
      const ok = new Set(rows.map((r) => r.roomId));
      ok.forEach((id) => conn.rooms.add(id));
      return this.send(conn, { op: "subscribed", roomIds: [...ok], refused: ids.filter((id) => !ok.has(id)) });
    }
    if (msg.op === "typing") {
      const roomId = msg.roomId;
      if (typeof roomId !== "string" || !conn.rooms.has(roomId)) {
        return this.send(conn, { op: "error", error: "Subscribe to a room before typing in it" });
      }
      const k = `${conn.key}:${roomId}`;
      const t = this.nowMs();
      const last = this.lastTyping.get(k);
      if (last !== undefined && t - last < TYPING_THROTTLE_MS) return; // dropped silently
      this.lastTyping.set(k, t);
      if (this.lastTyping.size > 10_000) this.pruneTyping(t);
      const data: TypingEvent = { roomId, actor: conn.author };
      await this.ctx.bus.publish({ event: "typing", roomId, data, at: new Date(t).toISOString() });
      return;
    }
    return this.send(conn, { op: "error", error: "Unknown op" });
  }

  private pruneTyping(t: number) {
    for (const [k, at] of this.lastTyping) if (t - at >= TYPING_THROTTLE_MS) this.lastTyping.delete(k);
  }

  private deliver(ev: ServerEvent) {
    const typingFrom = ev.event === "typing" ? keyOf((ev.data as TypingEvent).actor) : null;
    const left = ev.event === "member.left" ? keyOf(ev.data as { type: string; id: string }) : null;
    // S4: your own member.joined subscribes your open sockets to that room (a DM someone just opened with you,
    // or an invite accepted in another tab), so it streams without a reload. The event itself proves membership.
    const joined = ev.event === "member.joined" ? keyOf(ev.data as { type: string; id: string }) : null;
    // S7: a renamed member's sockets take the new name, so their typing events stop carrying the old one.
    const renamed = ev.event === "member.updated" ? (ev.data as { type: string; id: string; name: string }) : null;
    const renamedKey = renamed ? keyOf(renamed) : null;
    for (const conn of this.conns) {
      if (!this.alive(conn)) continue;
      if (joined === conn.key) conn.rooms.add(ev.roomId);
      if (renamed && renamedKey === conn.key) conn.author = { ...conn.author, name: renamed.name };
      if (!conn.rooms.has(ev.roomId)) continue;
      if (typingFrom === conn.key) continue; // don't echo your own typing
      this.send(conn, this.viewFor(ev, conn));
      if (left === conn.key) conn.rooms.delete(ev.roomId);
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

  app.get(
    "/ws",
    {
      websocket: true,
      preHandler: async (req, reply) => {
        if (!sameOrigin(req)) return reply.code(403).send({ error: "Cross-origin websocket refused" });
        return requireActor(req, reply);
      },
    },
    (socket, req) => {
      const u = req.user!;
      const session = req.sessionId && req.sessionExpiresAt ? { id: req.sessionId, expiresAt: req.sessionExpiresAt } : undefined;
      hub.attach(socket, req.actor!, { type: "user", id: u.id, name: u.displayName, isAgent: false }, session);
    },
  );
}
