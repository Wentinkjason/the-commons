// Websocket /ws (PHASE1-SPEC S3). Cookie-authenticated through the same session hook as REST (the upgrade is a GET).
// Client -> server: {op:"subscribe"|"unsubscribe", roomIds} and {op:"typing", roomId}.
// Server -> client: ServerEvent {event, roomId, data, at} for subscribed rooms, plus acks
// {op:"subscribed", roomIds, refused} / {op:"unsubscribed", roomIds} / {op:"error", error}.
// Membership is checked per room at subscribe time; a member.left event drops that member's subscription.
// Typing is relayed through the bus (never stored), throttled to 1 per 3 s per member per room.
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

interface Conn { socket: WebSocket; actor: Actor; key: string; author: Author; rooms: Set<string> }

export class LiveHub {
  private conns = new Set<Conn>();
  private lastTyping = new Map<string, number>();
  private unsubscribeBus: () => void;

  constructor(private ctx: Ctx, private nowMs: () => number = Date.now) {
    this.unsubscribeBus = ctx.bus.subscribe((ev) => this.deliver(ev));
  }

  get connectionCount() {
    return this.conns.size;
  }

  attach(socket: WebSocket, actor: Actor, author: Author) {
    const conn: Conn = { socket, actor, key: keyOf(actor), author, rooms: new Set() };
    this.conns.add(conn);
    socket.on("message", (raw) => {
      void this.onMessage(conn, raw.toString()).catch(() => this.send(conn, { op: "error", error: "Internal error" }));
    });
    socket.on("close", () => this.conns.delete(conn));
    socket.on("error", () => this.conns.delete(conn));
  }

  close() {
    this.unsubscribeBus();
    this.conns.clear();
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
    for (const conn of this.conns) {
      if (!conn.rooms.has(ev.roomId)) continue;
      if (typingFrom === conn.key) continue; // don't echo your own typing
      this.send(conn, this.viewFor(ev, conn));
      if (left === conn.key) conn.rooms.delete(ev.roomId);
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
      hub.attach(socket, req.actor!, { type: "user", id: u.id, name: u.displayName, isAgent: false });
    },
  );
}
