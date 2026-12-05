// What: MOD-CONTROLS-SPEC (MC) section 4's helpers for the doors outside this folder: tidying a person's run-out
// sanction rows (tidy), the bar a suspended or banned person meets at invite accept, public JOIN and return (barFor),
// the saved seat a suspension or ban keeps and the one helper that seats a person from it (saveSeat, takeSavedSeat),
// and a person's open mute as GET /rooms/:id shows it (standingOf).
// Why: the spec keeps every read of the sanction tables (room_sanctions, room_member_state) in apps/api/src/moderation/
// and core/access.ts, with the doors calling helpers from here; and the order inside any write that touches a person in a
// room is always the same: tidy the sanction rows, then the saved seat, then the member row (core/common.ts LOCK ORDER,
// core/lock-order.test.ts "MC").
// How to tell it works: moderation/suspend-ban.test.ts (accept and JOIN refused with the use count unchanged, a guest
// returns a guest, a read marker kept, the saved seat deleted once used, a lifted ban over a suspension passed over and
// one that took the seat not), moderation/mute.test.ts (myStanding).
// What makes it stale: M1's sticky guest demotion on a plain leave (then leaveRoom saves a seat too), a second kind of
// bar (a site suspension: M7), or room_member_state gaining a column a return must restore.
import { and, desc, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { MOD_SENTENCES, type RoomRole, type RoomStanding } from "@commons/shared";
import type { Db } from "../db/index.js";
import { roomMemberState, roomSanctions } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { inForce } from "../core/access.js";
import type { MemberRow, Tx } from "../core/common.js";
import { stamp, type Clocked } from "../core/clock.js";

export type SanctionRow = typeof roomSanctions.$inferSelect;

/** The rows of one person in one room (a person is the only target: agents use the agent controls). */
export const personIn = (roomId: string, userId: string) =>
  and(eq(roomSanctions.roomId, roomId), eq(roomSanctions.targetType, "user"), eq(roomSanctions.targetId, userId))!;

/**
 * MC section 4, "Tidying": close this person's run-out rows in this room (ended_at = expires_at, ended_how = expired;
 * ended_by stays empty: nobody acted). Every write that touches the person in the room does it first (issue, lift,
 * return, invite accept, public join), so the one-open-row index (room_sanctions_open) never blocks a new action.
 */
export async function tidy(tx: Tx, roomId: string, userId: string, now: Date): Promise<void> {
  await tx.update(roomSanctions)
    .set({ endedAt: sql`${roomSanctions.expiresAt}`, endedHow: "expired" })
    .where(and(personIn(roomId, userId), isNull(roomSanctions.endedAt), isNotNull(roomSanctions.expiresAt), lte(roomSanctions.expiresAt, now)));
}

/** The person's suspension or ban in force here at `now`, as the refusal the spec words (section 8), or null. */
async function barOf(db: Db | Tx, roomId: string, userId: string, now: Date): Promise<HttpError | null> {
  const open = await db.select({ kind: roomSanctions.kind, expiresAt: roomSanctions.expiresAt }).from(roomSanctions)
    .where(and(personIn(roomId, userId), inArray(roomSanctions.kind, ["suspend", "ban"]), inForce(now)));
  if (open.some((s) => s.kind === "ban")) return new HttpError(403, MOD_SENTENCES.banned);
  const suspended = open.find((s) => s.kind === "suspend");
  if (suspended?.expiresAt) return new HttpError(403, MOD_SENTENCES.suspendedUntil(suspended.expiresAt.toISOString()));
  return null;
}

/**
 * MC section 5: invite accept and public JOIN, inside their transaction AFTER their own room read (never before), and
 * before a use is taken or a row is written: tidy, then the bar (403 banned, 403 suspended until <ISO>), or null.
 */
export async function barFor(tx: Tx, roomId: string, userId: string, now: Date): Promise<HttpError | null> {
  await tidy(tx, roomId, userId, now);
  return barOf(tx, roomId, userId, now);
}

/** The bar without tidying (return's route reads it after its own tidy). */
export const barNow = barOf;

/**
 * MC section 4, issue step 5: a suspension or ban of someone with a member row keeps their seat: `role_cap` guest when
 * they were a guest (a mod comes back a member), their read marker, when they left. Written before the member row goes
 * (LOCK ORDER: the saved seat, then the member row). Someone with no member row is never passed here, so a ban of a
 * person already out leaves their saved seat alone (an empty one would overwrite a guest's cap).
 */
export async function saveSeat(tx: Tx, clock: Clocked, member: MemberRow): Promise<void> {
  const at = stamp(clock);
  const values = {
    roleCap: member.role === "guest" ? "guest" : null, lastReadMessageId: member.lastReadMessageId, leftAt: at, updatedAt: at,
  };
  await tx.insert(roomMemberState).values({ roomId: member.roomId, userId: member.memberId, ...values })
    .onConflictDoUpdate({ target: [roomMemberState.roomId, roomMemberState.userId], set: values });
}

/**
 * MC section 4, "Coming back": the one helper that seats a person from their saved seat (invite accept, public join,
 * return). Used only while `left_at` is set; then the row is DELETED, so a later plain leave and rejoin can't pick up an
 * old guest cap or read marker. Returns what the new member row takes: guest if capped (else member), the read marker.
 */
export async function takeSavedSeat(tx: Tx, roomId: string, userId: string): Promise<{ role: RoomRole; lastReadMessageId: string | null }> {
  const [seat] = await tx.delete(roomMemberState)
    .where(and(eq(roomMemberState.roomId, roomId), eq(roomMemberState.userId, userId)))
    .returning();
  if (!seat?.leftAt) return { role: "member", lastReadMessageId: null };
  return { role: seat.roleCap === "guest" ? "guest" : "member", lastReadMessageId: seat.lastReadMessageId };
}

/** The saved seat, read (for return's rule and the ban's proof). */
export async function savedSeatOf(db: Db | Tx, roomId: string, userId: string) {
  const [seat] = await db.select().from(roomMemberState)
    .where(and(eq(roomMemberState.roomId, roomId), eq(roomMemberState.userId, userId))).limit(1);
  return seat ?? null;
}

/**
 * MC section 4, "When return works": the newest suspend-or-ban record of this person here is a suspension that was
 * lifted or has run out (by the clock, tidied or not), no ban is in force, and the saved seat has `left_at`. The caller
 * checks the rest (no member row, the room not deleted). Returns that suspension's id (GET /me/sanctions puts
 * `canReturn` on it), or null.
 *
 * A lifted ban issued while the person was already out (after their saved seat was written) sat on top of what took them
 * out and closes nothing (service.ts issueSanction), so the newest is looked for past it (review card #1, Juno 1:
 * suspend, ban, lift the ban, and return was 404 forever once the suspension ran out). A lifted ban that took their seat
 * still counts: return stays 404 and a fresh invite is the way back. Compared in SQL: row stamps are microseconds
 * (core/clock.ts), and a ban that takes a seat writes the seat a microsecond after its own row; a Date holds milliseconds.
 */
export async function returnRowOf(db: Db | Tx, roomId: string, userId: string, now: Date): Promise<string | null> {
  const seat = await savedSeatOf(db, roomId, userId);
  if (!seat?.leftAt) return null;
  const seatLeft = sql`(select s.left_at from room_member_state s where s.room_id = ${roomId}::uuid and s.user_id = ${userId}::uuid)`;
  const liftedOnTop = sql`coalesce(${roomSanctions.kind} = 'ban' and ${roomSanctions.endedHow} = 'lifted' and ${roomSanctions.createdAt} > ${seatLeft}, false)`;
  const [newest] = await db.select().from(roomSanctions)
    .where(and(personIn(roomId, userId), inArray(roomSanctions.kind, ["suspend", "ban"]), sql`not ${liftedOnTop}`))
    .orderBy(desc(roomSanctions.createdAt), desc(roomSanctions.id)).limit(1);
  if (!newest || newest.kind !== "suspend") return null;
  const over = newest.endedHow === "lifted" || newest.endedHow === "expired"
    || (newest.endedAt === null && newest.expiresAt !== null && newest.expiresAt.getTime() <= now.getTime());
  if (!over) return null;
  return (await barOf(db, roomId, userId, now)) === null ? newest.id : null;
}

/** Whether return would seat this person (returnRowOf found the record it rests on). */
export async function mayReturn(db: Db | Tx, roomId: string, userId: string, now: Date): Promise<boolean> {
  return (await returnRowOf(db, roomId, userId, now)) !== null;
}

/**
 * MC section 4, "Filled in on existing reads": Room.myStanding on GET /rooms/:id, for a PERSON only (never an agent: room
 * rows also go to agents, and nothing an agent reads may say its owner is muted). Their open mute: the reason, the
 * issuer's role, until when. No `by` (owner's decision 2026-12-04, TG 37223 item 2: the person reads "a mod").
 */
export async function standingOf(db: Db, roomId: string, userId: string, now: Date): Promise<RoomStanding | undefined> {
  const [mute] = await db.select().from(roomSanctions)
    .where(and(personIn(roomId, userId), eq(roomSanctions.kind, "mute"), inForce(now))).limit(1);
  if (!mute) return undefined;
  return {
    sanctionId: mute.id, kind: "mute", reason: mute.reason, byRole: mute.byRole === "owner" ? "owner" : "mod",
    ...(mute.expiresAt ? { until: mute.expiresAt.toISOString() } : {}), appealed: false,
  };
}
