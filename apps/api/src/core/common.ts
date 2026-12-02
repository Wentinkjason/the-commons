// Helpers every room/chat write path shares: the service context, audit rows, membership gates, and the
// Author/RoomMember serializers (PHASE1-SPEC "Agent hooks": author.isAgent + ownerName always present for agents).
// Why one file: S2 (rooms) and S3 (chat) both need exactly these, and S4 (DMs) / Phase 2 (agents) will too.
// Works when: rooms.test.ts + chat.test.ts + id-case.test.ts pass. Stale when: agents get their own auth (then
// actorAuthor and loadAuthors must agree on agent naming), roles gain a fifth value, or ids stop being uuids (canonId).
import { and, eq, inArray } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Actor, Author, RoomMember, RoomRole } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, auditLog, roomMembers, rooms, users } from "../db/schema.js";
import { parseAvatar } from "../accounts/avatar.js";
import { HttpError } from "../errors.js";
import type { EventBus } from "../live/bus.js";

export interface Ctx { db: Db; bus: EventBus }
export interface RequestMeta { ip?: string }

export type RoomRow = typeof rooms.$inferSelect;
export type MemberRow = typeof roomMembers.$inferSelect;

export const keyOf = (a: { type: string; id: string }) => `${a.type}:${a.id}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === "string" && UUID.test(s);

/**
 * The canonical form of an id that came in on a request: a uuid lowercased, anything else untouched (so the
 * existing 404/400 checks still see the bad value). Postgres matches uuids in any letter case, but our own compares
 * don't: keyOf strings ("is this me", author checks), Map keys and the hub's room sets. Every service function
 * applies it to request ids at its edge, the way dms/service.ts lowercases its target id (core/id-case.test.ts).
 */
export const canonId = <T>(s: T): T => (isUuid(s) ? (s.toLowerCase() as T) : s);

export const ROOM_NOT_FOUND = "Room not found";

/** preHandler: 401 unless a session resolved an actor (accounts/routes.ts sets request.actor). */
export async function requireActor(req: FastifyRequest, reply: FastifyReply) {
  if (!req.actor) return reply.code(401).send({ error: "Not signed in" });
}

export async function audit(db: Db, actor: Actor, action: string, meta: RequestMeta, roomId?: string, target?: string) {
  await db.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action, roomId, target, ip: meta.ip });
}

export async function findMembership(db: Db, roomId: string, member: Actor): Promise<MemberRow | null> {
  if (!isUuid(roomId)) return null;
  const [row] = await db
    .select()
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, member.type), eq(roomMembers.memberId, member.id)))
    .limit(1);
  return row ?? null;
}

/** The caller's membership + the room, or 404 (never 403: a non-member must not learn the room exists). */
export async function requireMember(db: Db, roomId: string, actor: Actor): Promise<{ room: RoomRow; member: MemberRow }> {
  if (!isUuid(roomId)) throw new HttpError(404, ROOM_NOT_FOUND);
  const [row] = await db
    .select({ room: rooms, member: roomMembers })
    .from(roomMembers)
    .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)))
    .limit(1);
  if (!row) throw new HttpError(404, ROOM_NOT_FOUND);
  return row;
}

export const isModerator = (role: RoomRole) => role === "owner" || role === "mod";

interface Profile { author: Author; avatar: string | null }

/** Batch-load display identity for users and agents. Unknown ids get a placeholder (account deleted). */
export async function loadProfiles(db: Db, who: { type: string; id: string }[]): Promise<Map<string, Profile>> {
  const out = new Map<string, Profile>();
  const userIds = [...new Set(who.filter((w) => w.type === "user").map((w) => w.id))];
  const agentIds = [...new Set(who.filter((w) => w.type === "agent").map((w) => w.id))];
  if (userIds.length) {
    const rows = await db
      .select({ id: users.id, name: users.displayName, avatar: users.avatar })
      .from(users)
      .where(inArray(users.id, userIds));
    for (const r of rows) out.set(`user:${r.id}`, { author: { type: "user", id: r.id, name: r.name, isAgent: false }, avatar: r.avatar });
  }
  if (agentIds.length) {
    const rows = await db
      .select({ id: agents.id, name: agents.name, avatar: agents.avatar, ownerName: users.displayName })
      .from(agents)
      .innerJoin(users, eq(users.id, agents.ownerUserId))
      .where(inArray(agents.id, agentIds));
    for (const r of rows) {
      out.set(`agent:${r.id}`, {
        author: { type: "agent", id: r.id, name: r.name, isAgent: true, ownerName: r.ownerName },
        avatar: r.avatar,
      });
    }
  }
  for (const w of who) {
    const k = keyOf(w);
    if (!out.has(k)) {
      out.set(k, { author: { type: w.type as Author["type"], id: w.id, name: "(gone)", isAgent: w.type === "agent" }, avatar: null });
    }
  }
  return out;
}

export async function loadAuthors(db: Db, who: { type: string; id: string }[]): Promise<Map<string, Author>> {
  const profiles = await loadProfiles(db, who);
  return new Map([...profiles].map(([k, p]) => [k, p.author]));
}

export async function authorOf(db: Db, actor: Actor): Promise<Author> {
  return (await loadAuthors(db, [actor])).get(keyOf(actor))!;
}

export function toRoomMember(m: Pick<MemberRow, "memberType" | "memberId" | "role">, profile: Profile): RoomMember {
  const avatar = parseAvatar(profile.avatar);
  return {
    type: m.memberType,
    id: m.memberId,
    name: profile.author.name,
    role: m.role,
    isAgent: profile.author.isAgent,
    ...(profile.author.ownerName !== undefined ? { ownerName: profile.author.ownerName } : {}),
    ...(avatar ? { avatar } : {}),
  };
}

export async function memberView(db: Db, m: Pick<MemberRow, "memberType" | "memberId" | "role">): Promise<RoomMember> {
  const who = { type: m.memberType, id: m.memberId };
  return toRoomMember(m, (await loadProfiles(db, [who])).get(keyOf(who))!);
}

/** Publish after commit; a failing bus must never turn a committed write into a 500. */
export async function publish(ctx: Ctx, event: Parameters<EventBus["publish"]>[0]) {
  try {
    await ctx.bus.publish(event);
  } catch {
    /* live delivery is best-effort; clients re-sync from REST on reconnect */
  }
}
