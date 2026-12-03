// S4 direct messages: open (find or create) the one DM room between two members.
// WHY: PHASE1-SPEC S4 decided a DM is just a private room with exactly two members and settings.dm = true, so every
// chat path (messages, replies, reactions, typing, unread, mentions, live events) works on it unchanged. This file
// only owns "which room is the DM for this pair" and who may open one; reads (dmWith, live name) are withDmPeers in
// rooms/service.ts, and the DM gates (no invite / no leave / no role change) sit in the existing rooms functions.
// Written in Actors ({type, id}) so Phase 2 can let a person DM an agent: the route passes {type: "user"} today.
// Works when: dms/dms.test.ts passes (same pair -> same room from either side, a simultaneous open -> one room,
// self 400, stranger/unknown 404). Stale when: DMs get more than two people, agents may open DMs themselves
// (rooms.created_by references users), or "share a room first" stops being the rule for who may DM whom.
import { and, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Actor, Room } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, roomMembers, rooms, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, isUuid, keyOf, memberView, publish, type Ctx, type RequestMeta } from "../core/common.js";
import { nowOf, stamp } from "../core/clock.js";
import { getRoom } from "../rooms/service.js";

/** Same answer for "no such user" and "you share no room with them": a stranger can't probe which ids exist. */
export const DM_NOBODY = "There's no one with that id you can message";
export const DM_SELF = "You can't message yourself";
/** rooms.name is NOT NULL, but a DM's name is never read from here: reads show the other person's current name. */
const DM_STORED_NAME = "direct message";
/** Both members get this role: members can post, reply, react and delete their own messages, and can't moderate. */
export const DM_ROLE = "member" as const;

/** The pair's identity, order-free: rooms.dm_key carries it under a unique index (migration 0002). */
export const dmKeyOf = (a: Actor, b: Actor) => [keyOf(a), keyOf(b)].sort().join("|");

async function exists(db: Db, who: Actor): Promise<boolean> {
  const table = who.type === "user" ? users : agents;
  const [row] = await db.select({ id: table.id }).from(table).where(eq(table.id, who.id)).limit(1);
  return !!row;
}

/** Do these two currently sit in at least one room together? (The anti-cold-message rule.) */
async function shareARoom(db: Db, a: Actor, b: Actor): Promise<boolean> {
  const mine = alias(roomMembers, "mine");
  const theirs = alias(roomMembers, "theirs");
  const [row] = await db
    .select({ roomId: mine.roomId })
    .from(mine)
    .innerJoin(theirs, and(eq(theirs.roomId, mine.roomId), eq(theirs.memberType, b.type), eq(theirs.memberId, b.id)))
    .where(and(eq(mine.memberType, a.type), eq(mine.memberId, a.id)))
    .limit(1);
  return !!row;
}

async function findDm(db: Db, dmKey: string): Promise<string | null> {
  const [row] = await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.dmKey, dmKey)).limit(1);
  return row?.id ?? null;
}

/**
 * The DM between `actor` and `target`: the existing one (created: false), or a new private two-member room
 * (created: true). Uniqueness is the database's job: the insert is ON CONFLICT (dm_key) DO NOTHING, so when two
 * calls race, the loser inserts nothing, skips the members/audit rows, and returns the winner's room.
 */
export async function openDm(ctx: Ctx, actor: Actor, target: Actor, meta: RequestMeta): Promise<{ room: Room; created: boolean }> {
  if (actor.type !== "user") throw new HttpError(403, "Only people can open direct messages for now"); // rooms.created_by -> users
  if (!isUuid(target.id) || (target.type !== "user" && target.type !== "agent")) throw new HttpError(404, DM_NOBODY);
  // Canonical case before the self check and the pair key: Postgres matches uuids in any letter case, but dm_key is
  // text, so "B-ID" and "b-id" would otherwise be two pairs (a second DM per pair, and a 500 on my own id uppercased).
  target = { type: target.type, id: target.id.toLowerCase() };
  if (keyOf(actor) === keyOf(target)) throw new HttpError(400, DM_SELF);

  const dmKey = dmKeyOf(actor, target);
  const existing = await findDm(ctx.db, dmKey);
  if (existing) return { room: await getRoom(ctx, actor, existing), created: false };

  if (!(await exists(ctx.db, target)) || !(await shareARoom(ctx.db, actor, target))) throw new HttpError(404, DM_NOBODY);

  const created = await ctx.db.transaction(async (tx) => {
    const [room] = await tx
      .insert(rooms)
      .values({ name: DM_STORED_NAME, visibility: "private", createdBy: actor.id, settings: { dm: true }, dmKey, createdAt: stamp(ctx) })
      .onConflictDoNothing({ target: rooms.dmKey })
      .returning({ id: rooms.id });
    if (!room) return null; // someone else opened this pair's DM a moment ago
    const joined = stamp(ctx); // one time for both, as the column default gave them
    const members = await tx
      .insert(roomMembers)
      .values([
        { roomId: room.id, memberType: target.type, memberId: target.id, role: DM_ROLE, joinedAt: joined },
        { roomId: room.id, memberType: actor.type, memberId: actor.id, role: DM_ROLE, joinedAt: joined },
      ])
      .returning();
    await audit(tx, ctx, actor, "dm.open", meta, room.id, keyOf(target));
    return { roomId: room.id, members };
  });

  if (!created) {
    const winner = await findDm(ctx.db, dmKey);
    if (!winner) throw new HttpError(409, "Couldn't open that conversation, try again"); // the winner rolled back
    return { room: await getRoom(ctx, actor, winner), created: false };
  }

  // member.joined for both, after commit, built from the inserted rows (stored ids, never the request's spelling).
  // `joins` (live/bus.ts) puts BOTH members' open sockets in the room before the first event goes out, so each
  // person hears both joins once (test crew run 1, bug 21: the opener used to miss the other person's), and the
  // other person's screen learns about the DM and streams it without a reload.
  const at = nowOf(ctx).toISOString();
  const joins = created.members.map((m) => keyOf({ type: m.memberType, id: m.memberId }));
  for (const m of created.members) {
    await publish(ctx, { event: "member.joined", roomId: created.roomId, data: await memberView(ctx.db, m), at, joins });
  }
  return { room: await getRoom(ctx, actor, created.roomId), created: true };
}
