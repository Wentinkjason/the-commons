// What: INVITE TO A ROOM, person to person (the owner, 2026-12-06: "a directory or something where you can send an invite
// to a chat room", "no link pasting needed"). People only (none of these routes is flagged for agents: a key gets the
// auth hook's 403; MCP has no tool for it):
//   POST /api/v1/rooms/:id/person-invites {userId} -> 201 PersonInviteMade (made, and a `room.invite` in their bell), or
//        200 the same body (one is open already, or they said NO THANKS to this room in the last declineQuietDays: quiet,
//        nothing sent, so the inviter is never told they were turned down)
//   GET  /api/v1/rooms/:id/person-invites?q=       -> RoomInviteCandidates (+ INVITE's member search)
//   GET  /api/v1/people/:userId/invite-rooms       -> InviteRoomOptions (a person's INVITE TO A ROOM list)
//   POST /api/v1/invites/:code/decline             -> 204 (NO THANKS; again 204)
// JOIN is the existing POST /invites/:code/accept (rooms/service.ts), which since this slice reads a person-locked code
// as unknown to anyone but its person, and settles the bell row.
// Who may invite: the existing room rule for invite links (rooms/service.ts createInvite): a member who isn't a guest
// (owner, mod or member), not muted, not in a DM. Whom: someone the inviter could find in the directory
// (people/service.ts canFind: their page is open to everyone or we share a group room, no block either way), not in the
// room already. Anything else is the one 404 PEOPLE_SENTENCES.nobody (an unknown id, a hidden page, a block: one body).
// Limits: PEOPLE_LIMITS.invitesPerHour new invites a person an hour, counted from `invite.person` audit rows (indexed by
// actor and time; a restart forgets nothing); 429 with retryAfter. One open invite per person a room (a second POST is
// the quiet 200), and after NO THANKS none for declineQuietDays.
// The invite itself is an `invites` row with for_user_id (migration 0040_person_invites), max_uses 1, expires in
// PEOPLE_LIMITS.inviteDays: so a deleted room (410), an expired or revoked code (410), the suspension and ban bar and the
// one-use race are the code path's own. It is never listed with the room's links (rooms/invites.ts listInvites).
// Room privacy: the person invited sees the room's name and who invited them, never its members, messages or
// description (the preview of a person-locked code leaves the description out).
// Audit: `invite.person` (room, target `user:<id>`) and `invite.decline` (room, target inviteRef(code), rooms/invites.ts): neither is in a
// room's audit view (audit/service.ts ROOM_ACTIONS), so a room's owner doesn't read who was asked or who said no.
// Why: the first human member made a room and couldn't get its link to his father; now he picks him from PEOPLE.
// How to tell it works: people/invites.test.ts.
// What makes it stale: FRIENDS-SPEC FR2 (its friend invite is this with a friendship check; fold the two together), M7
// (a site-suspended person can't be invited), invites gaining a created_at (the rate could read it instead of audit).
import { assertShareableRoom, ordinaryRoom } from "../rooms/corner-storage.js";
import { randomBytes } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  INVITE_SENTENCES, PEOPLE_LIMITS, PEOPLE_SENTENCES, type Actor, type InviteRoomOptions, type NotificationView,
  type PersonInviteMade, type RoomInviteCandidates, type RoomInviteState,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { invites, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, loadAuthors, requireMember, shareRoom, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { nowOf, stamp } from "../core/clock.js";
import { settleInviteNotices } from "./settle.js";
import { assertNotMuted } from "../core/access.js";
import { RateLimitError } from "../core/limits.js";
import { isDm } from "../rooms/agents.js";
import { inviteRef, inviteStatus } from "../rooms/invites.js";
import { addressMembers } from "../notifications/write.js";
import { baseView, publishCreated, registerNotificationView, type NotificationRow, type NotificationViewBuilder } from "../notifications/service.js";
import { canFind, findPeople } from "./service.js";
import type { Presence } from "../live/presence.js";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const nobody = () => new HttpError(404, PEOPLE_SENTENCES.nobody);
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
type InviteRow = typeof invites.$inferSelect;

/** The checks every room-side call makes: a person, a member (404), not a guest (403), not a DM (403). */
async function inviterIn(ctx: Ctx, actor: Actor, rawRoomId: string) {
  if (actor.type !== "user") throw new HttpError(403, "Agents can't use this route");
  const roomId = canonId(rawRoomId);
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  await assertShareableRoom(ctx.db, roomId);
  if (member.role === "guest") throw new HttpError(403, "Guests can't invite people");
  if (isDm(room)) throw new HttpError(403, "A direct message can't have more people");
  return { room, member };
}

/**
 * What `them` is to this room now: a member, invited (an open person code, or a NO THANKS inside the quiet days: the
 * inviter reads both as "invited"), or none. Reads every person code for them in the room (a handful at most).
 */
async function statesIn(db: Db | Tx, roomId: string, ids: readonly string[], now: Date): Promise<Map<string, { state: RoomInviteState; open?: InviteRow }>> {
  const out = new Map<string, { state: RoomInviteState; open?: InviteRow }>();
  if (!ids.length) return out;
  const members = await db.select({ id: roomMembers.memberId }).from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user"), inArray(roomMembers.memberId, [...ids])));
  const codes = await db.select().from(invites).where(and(eq(invites.roomId, roomId), inArray(invites.forUserId, [...ids])));
  const quietSince = now.getTime() - PEOPLE_LIMITS.declineQuietDays * DAY_MS;
  for (const id of ids) out.set(id, { state: "none" });
  for (const c of codes) {
    const id = c.forUserId!;
    if (inviteStatus(c, now) === "active") out.set(id, { state: "invited", open: c });
    else if (c.declinedAt && c.declinedAt.getTime() > quietSince && out.get(id)?.state !== "invited") out.set(id, { state: "invited" });
  }
  for (const m of members) out.set(m.id, { state: "member" });
  return out;
}

/** How many person invites `me` made in the hour before `now`, and the oldest one's time (from the audit rows). */
async function sentInLastHour(db: Db | Tx, me: string, now: Date): Promise<{ n: number; oldest: Date | null }> {
  const since = new Date(now.getTime() - HOUR_MS);
  const [row] = rowsOf<{ n: number; oldest: Date | string | null }>(await db.execute(sql`
    select count(*)::int as n, min(at) as oldest from audit_log
    where actor_type = 'user' and actor_id = ${me}::uuid and action = 'invite.person' and at > ${since.toISOString()}::timestamptz`));
  return { n: row?.n ?? 0, oldest: row?.oldest ? new Date(row.oldest) : null };
}

/** POST /rooms/:id/person-invites. */
export async function invitePerson(
  ctx: Ctx, actor: Actor, rawRoomId: string, rawUserId: unknown, meta: RequestMeta,
): Promise<{ made: boolean; body: PersonInviteMade }> {
  const { room } = await inviterIn(ctx, actor, rawRoomId);
  const roomId = room.id;
  await assertNotMuted(ctx.db, roomId, actor, nowOf(ctx)); // after the role check, as createInvite
  const them = canonId(typeof rawUserId === "string" ? rawUserId : "");
  if (!isUuid(them)) throw nobody();
  if (them === actor.id) throw new HttpError(400, PEOPLE_SENTENCES.self);
  const found = await canFind(ctx, actor, them); // the directory's rule: page open to me, no block either way
  if (!found) throw nobody();

  const out = await ctx.db.transaction(async (tx) => {
    await shareRoom(tx, roomId); // LOCK ORDER step 1, and 404 for a room deleted since requireMember
    await assertShareableRoom(tx, roomId);
    const now = nowOf(ctx);
    await assertNotMuted(tx, roomId, actor, now);
    const [meNow] = await tx.select({ role: roomMembers.role }).from(roomMembers).where(and(
      eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, actor.id),
    )).limit(1);
    if (!meNow) throw new HttpError(404, "Room not found");
    if (meNow.role === "guest") throw new HttpError(403, "Guests can't invite people");
    const st = (await statesIn(tx, roomId, [them], now)).get(them)!;
    if (st.state === "member") throw new HttpError(409, PEOPLE_SENTENCES.already(found.name));
    const quiet = (expiresAt: Date) => ({ made: false, body: { roomId, userId: them, expiresAt: expiresAt.toISOString() }, notices: [] as NotificationRow[] });
    if (st.open) return quiet(st.open.expiresAt!);
    if (st.state === "invited") return quiet(new Date(now.getTime() + PEOPLE_LIMITS.inviteDays * DAY_MS)); // NO THANKS, quietly
    const sent = await sentInLastHour(tx, actor.id, now);
    if (sent.n >= PEOPLE_LIMITS.invitesPerHour) {
      const waitMs = Math.max(1000, (sent.oldest?.getTime() ?? now.getTime()) + HOUR_MS - now.getTime());
      throw new RateLimitError(Math.ceil(waitMs / 1000), PEOPLE_SENTENCES.tooMany(Math.max(1, Math.ceil(waitMs / 60_000))));
    }
    const code = randomBytes(9).toString("base64url"); // 12 characters, 72 bits: a room code's shape
    const expiresAt = new Date(now.getTime() + PEOPLE_LIMITS.inviteDays * DAY_MS);
    await tx.insert(invites).values({ code, roomId, createdBy: actor.id, maxUses: 1, expiresAt, forUserId: them });
    await audit(tx, ctx, actor, "invite.person", meta, roomId, `user:${them}`);
    const { created } = await addressMembers(tx, ctx, actor, [{ type: "user", id: them }], { kind: "room.invite", payload: { roomId, code } });
    return { made: true, body: { roomId, userId: them, expiresAt: expiresAt.toISOString() }, notices: created };
  });
  await publishCreated(ctx, out.notices);
  return { made: out.made, body: out.body };
}

/** GET /rooms/:id/person-invites?q=: the directory (its rule exactly) as this room sees it, at most 20. */
export async function roomInviteCandidates(ctx: Ctx, actor: Actor, rawRoomId: string, q: unknown, presence?: Presence): Promise<RoomInviteCandidates> {
  const { room } = await inviterIn(ctx, actor, rawRoomId);
  const page = await findPeople(ctx, actor, { q, limit: 20, presence });
  const states = await statesIn(ctx.db, room.id, page.people.map((p) => p.id), nowOf(ctx));
  return { people: page.people.map((p) => ({ ...p, state: states.get(p.id)?.state ?? "none" })) };
}

/** GET /people/:userId/invite-rooms: my group rooms where I may invite (not a guest, not a DM), with their state in each. */
export async function inviteRoomsFor(ctx: Ctx, actor: Actor, rawUserId: string): Promise<InviteRoomOptions> {
  if (actor.type !== "user") throw new HttpError(403, "Agents can't use this route");
  const found = await canFind(ctx, actor, rawUserId);
  if (!found) throw nobody();
  const mine = await ctx.db.select({ id: rooms.id, name: rooms.name, settings: rooms.settings })
    .from(roomMembers)
    .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
    .where(and(
      eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, actor.id), isNull(rooms.deletedAt), ordinaryRoom(),
      sql`${roomMembers.role} <> 'guest'`, sql`coalesce(${rooms.settings}->'dm' = 'true'::jsonb, false) = false`,
    ))
    .orderBy(sql`lower(${rooms.name})`, rooms.id)
    .limit(PEOPLE_LIMITS.roomsMax);
  const now = nowOf(ctx);
  const out: InviteRoomOptions["rooms"] = [];
  for (const r of mine) {
    const st = (await statesIn(ctx.db, r.id, [found.id], now)).get(found.id)!;
    out.push({ id: r.id, name: r.name, state: st.state });
  }
  return { rooms: out };
}

/** POST /invites/:code/decline: NO THANKS, by the person the code is for. Quiet (the inviter is told nothing); again 204. */
export async function declinePersonInvite(ctx: Ctx, actor: Actor, code: string, meta: RequestMeta): Promise<void> {
  if (actor.type !== "user") throw new HttpError(403, INVITE_SENTENCES.peopleOnly);
  await ctx.db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invites).where(eq(invites.code, code)).limit(1).for("update");
    if (!inv || inv.forUserId !== actor.id) throw new HttpError(404, INVITE_SENTENCES.notFound);
    if (inv.declinedAt) return; // again: nothing changes, no second audit row
    if (inviteStatus(inv, nowOf(ctx)) !== "active") throw new HttpError(410, INVITE_SENTENCES.gone);
    const at = stamp(ctx);
    await tx.update(invites).set({ declinedAt: at, revokedAt: at, revokedBy: actor.id }).where(eq(invites.code, code));
    await settleInviteNotices(tx, ctx, code);
    await audit(tx, ctx, actor, "invite.decline", meta, inv.roomId, inviteRef(code));
  });
}

// ---------------------------------------------------------------- the notification

/**
 * `room.invite` rows (payload `{roomId, code}`, ids only) as the person invited reads them now: `by` the inviter,
 * `roomName` the room's name now, and `inviteState` open (with `inviteCode`: JOIN and NO THANKS take it), joined (with
 * `roomId` while still a member: the row opens the room) or declined. Closed (nothing else) when the code is gone,
 * isn't the reader's, the room is deleted, the code expired or was revoked unanswered, or the inviter is gone.
 */
export const roomInviteViews: NotificationViewBuilder = async (db: Db, rows: NotificationRow[], opts): Promise<NotificationView[]> => {
  const now = opts.now ?? new Date();
  const codes = [...new Set(rows.flatMap((r) => {
    const c = (r.payload as { code?: unknown } | null)?.code;
    return typeof c === "string" && c.length <= 64 ? [c] : [];
  }))];
  const found = codes.length
    ? await db.select({ invite: invites, roomName: rooms.name, deletedAt: rooms.deletedAt })
      .from(invites).innerJoin(rooms, eq(rooms.id, invites.roomId)).where(inArray(invites.code, codes))
    : [];
  const byCode = new Map(found.map((f) => [f.invite.code, f]));
  const authors = await loadAuthors(db, found.map((f) => ({ type: "user", id: f.invite.createdBy })));
  const pairs = found.filter((f) => f.invite.forUserId).map((f) => sql`(${f.invite.roomId}::uuid, ${f.invite.forUserId}::uuid)`);
  const memberRows = pairs.length
    ? rowsOf<{ room_id: string; member_id: string }>(await db.execute(sql`
      select room_id, member_id from room_members where member_type = 'user' and (room_id, member_id) in (${sql.join(pairs, sql`, `)})`))
    : [];
  const isMember = new Set(memberRows.map((m) => `${m.room_id}|${m.member_id}`));
  return rows.map((row) => {
    const c = (row.payload as { code?: unknown } | null)?.code;
    const f = typeof c === "string" ? byCode.get(c) : undefined;
    const by = f ? authors.get(`user:${f.invite.createdBy}`) : undefined;
    if (!f || !by || by.gone || f.deletedAt || !f.invite.forUserId || row.userId !== f.invite.forUserId) {
      return { ...baseView(row), closed: true as const };
    }
    const inv = f.invite;
    const member = isMember.has(`${inv.roomId}|${inv.forUserId}`);
    const base = { ...baseView(row), by, roomName: f.roomName };
    if (inv.declinedAt) return { ...base, inviteState: "declined" as const };
    if (member || inv.uses > 0) return { ...base, inviteState: "joined" as const, ...(member ? { roomId: inv.roomId } : {}) };
    if (inviteStatus(inv, now) === "active") return { ...base, inviteState: "open" as const, inviteCode: inv.code };
    return { ...baseView(row), closed: true as const };
  });
};

registerNotificationView("room.invite", roomInviteViews);


