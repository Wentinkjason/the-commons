// What: MOD-CONTROLS-SPEC (MC) mute, suspend and ban for people in a room: issue (and change) one, lift one, the room's
// list for its owner and mods, the person's own list (GET /me/sanctions), and coming back after a suspension (return).
// Why: Jason's ask (MC "Ends with"): an owner or mod picks MUTE, SUSPEND or BAN, how long and why, and it holds on
// every way into the room; the person sees what happened, why and until when; a timed one ends by the clock with
// nobody doing anything (no background job: every check compares the clock, core/access.ts inForce).
// The owner's decisions of 2026-12-04 (PLAN.md "Decided 2026-12-04 (Jason, TG 37223 ...)" items 1-6) over the spec's
// section 11 defaults: (1) mods mute and suspend, at most 7 days; ONLY THE ROOM'S OWNER BANS (a mod's ban is 403
// "Only the room's owner can ban"); (2) the person never sees which mod did it (their views carry the role only), the
// room's owner and staff see the name; (3) a suspension ends by itself; (4) a mute quiets the person's agents in the
// room (core/access.ts assertCan); (6) a public room made private keeps everyone (the owner removes anyone by suspend or
// ban). Item 5 (an invite list with REVOKE, 7 day / 25 use defaults) is PHASE3-SPEC M1's, built 2026-12-05 in
// rooms/invites.ts: a ban's cancelled codes list there as revoked by the owner.
// Every write takes the room FOR UPDATE (lockRoom: a deleted room is the unknown-room 404) before anything it writes or
// decides on, reads both member rows again and applies every rule again under it, then: tidy the sanction rows, the saved
// seat, the member row (core/common.ts LOCK ORDER). Return first reads, unlocked, whether I have any record in the room at
// all, so a room I was never in answers exactly as an unknown id (moderation/twins.test.ts); all its rules are under the lock. Order of checks (MC section 8): signed in 401, agent key 403 (the auth hook), member or 404, DM
// 403, role 403, muted 403, the body 400, the target 404/403, the mod limits 429, then the 409s.
// How to tell it works: moderation/*.test.ts (who on whom, every status and sentence of section 8, the mute walk,
// suspend, ban, lift, the limits, the notices, the audit), rooms/delete-doors.test.ts (all five routes),
// core/lock-order.test.ts ("MC").
// What makes it stale: appeals (M4), a site-wide suspension (M7), a change to how a ban's cancelled codes are stamped
// (rooms/invites.ts lists them), a new member role, or removeSeat (rooms/service.ts) gaining work a suspension must not do.
import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  MOD_ACTIONS_PER_DAY, MOD_ACTIONS_PER_HOUR, MOD_SENTENCES as S, SANCTION_DURATION_MAX, SANCTION_DURATION_MIN,
  SANCTION_MOD_MAX, SANCTION_REASON_MAX, SANCTION_REASON_MIN,
  type Actor, type Author, type ModerationChangedEvent, type MySanction, type Room, type RoomMember, type RoomRole, type Sanction,
  type SanctionKind, type SanctionsPage,
} from "@commons/shared";
import { auditLog, invites, roomMembers, roomSanctions, rooms, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  ROOM_NOT_FOUND, audit, canonId, isModerator, isUuid, keyOf, loadAuthors, lockRoom, memberView, publish, requireMember,
  type Ctx, type MemberRow, type RequestMeta, type Tx,
} from "../core/common.js";
import { assertCan, inForce } from "../core/access.js";
import { nowOf, stamp } from "../core/clock.js";
import { isBlankText, reasonText, refuseText } from "../core/text.js";
import { isDm, announceRemoved } from "../rooms/agents.js";
import { getRoom, removeSeat, type SeatRemoved } from "../rooms/service.js";
import { unknownFieldWords, unknownKeysOf } from "../rooms/routes.js";
import { inviteRef } from "../rooms/invites.js";
import { announceReleased } from "../boards/release.js";
import { announceDropped } from "../tabletop/seats.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import { barNow, mayReturn, personIn, returnRowOf, saveSeat, savedSeatOf, takeSavedSeat, tidy, type SanctionRow } from "./seats.js";
import { writeModerationNotices } from "./notify.js";
import { inForceRow, toMySanction, toSanction } from "./views.js";

const PEOPLE_ONLY = "Only people use the mod controls";
export const SANCTIONS_PAGE_DEFAULT = 50;
export const SANCTIONS_PAGE_MAX = 100;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const THIRTY_DAYS = 30 * DAY;

// ---------------------------------------------------------------- the request

interface IssueInput { targetId: string; kind: SanctionKind; reason: string; duration: number | null }

/** MC sections 3 and 8: the body's rules, each its own 400 (an unknown key, `dryRun` and `revokeInvites` included). */
export function parseIssue(raw: unknown): IssueInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, S.kindRule);
  const body = raw as Record<string, unknown>;
  const bad = unknownKeysOf(body, ["target", "kind", "reason", "duration"], { target: ["type", "id"] });
  if (bad.length) throw new HttpError(400, unknownFieldWords(bad));
  const kind = body.kind;
  if (kind !== "mute" && kind !== "suspend" && kind !== "ban") throw new HttpError(400, S.kindRule);
  const t = body.target as { type?: unknown; id?: unknown } | null | undefined;
  if (!t || typeof t !== "object" || Array.isArray(t) || typeof t.id !== "string") throw new HttpError(400, S.targetRule);
  if (t.type === "agent") throw new HttpError(400, S.agentTarget);
  if (t.type !== "user") throw new HttpError(400, S.targetRule);
  const reason = reasonText(body.reason, SANCTION_REASON_MIN, SANCTION_REASON_MAX, S.reasonRule);
  let duration: number | null = null;
  if (body.duration !== undefined && body.duration !== null) {
    if (kind === "ban") throw new HttpError(400, S.banNoEnd);
    const d = body.duration;
    if (typeof d !== "number" || !Number.isInteger(d) || d < SANCTION_DURATION_MIN || d > SANCTION_DURATION_MAX) {
      throw new HttpError(400, S.durationRule);
    }
    duration = d;
  } else if (kind === "suspend") {
    throw new HttpError(400, S.durationRule);
  }
  return { targetId: canonId(t.id), kind, reason, duration };
}

/** MC section 8: a lift's optional note, up to 500, trimmed; a blank one is none; refuseText's checks. */
export function parseLift(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, S.liftNoteRule);
  const body = raw as Record<string, unknown>;
  const bad = unknownKeysOf(body, ["reason"]);
  if (bad.length) throw new HttpError(400, unknownFieldWords(bad));
  if (body.reason === undefined || body.reason === null) return null;
  if (typeof body.reason !== "string") throw new HttpError(400, S.liftNoteRule);
  const note = body.reason.trim();
  if (!note || isBlankText(note)) return null;
  if (note.length > SANCTION_REASON_MAX) throw new HttpError(400, S.liftNoteRule);
  refuseText(note);
  return note;
}

/**
 * The owner's decisions over the issuer's role (TG 37223 item 1): only the owner bans; a mod's mute or suspension runs
 * at most 7 days, and only the owner mutes with no end. The owner has no such limit.
 */
function issuerRule(role: RoomRole, input: IssueInput): void {
  if (role === "owner") return;
  if (input.kind === "ban") throw new HttpError(403, S.ownerOnlyBan);
  if (input.kind === "mute" && (input.duration === null || input.duration > SANCTION_MOD_MAX)) throw new HttpError(403, S.ownerOnlyMuteLong);
  if (input.kind === "suspend" && (input.duration ?? 0) > SANCTION_MOD_MAX) throw new HttpError(403, S.ownerOnlySuspendLong);
}

// ---------------------------------------------------------------- shared reads

async function memberRow(db: Tx, roomId: string, who: Actor): Promise<MemberRow | null> {
  if (!isUuid(who.id)) return null;
  const [row] = await db.select().from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, who.type), eq(roomMembers.memberId, who.id))).limit(1);
  return row ?? null;
}

/** MC section 2, "Ban also takes someone who was in the room before": a sanction row, a saved seat, or their own audit row. */
async function wasHere(tx: Tx, roomId: string, userId: string): Promise<boolean> {
  const [s] = await tx.select({ id: roomSanctions.id }).from(roomSanctions).where(personIn(roomId, userId)).limit(1);
  if (s || await savedSeatOf(tx, roomId, userId)) return true;
  const [a] = await tx.select({ id: auditLog.id }).from(auditLog).where(and(
    eq(auditLog.roomId, roomId), eq(auditLog.actorType, "user"), eq(auditLog.actorId, userId),
    inArray(auditLog.action, ["room.create", "invite.accept", "room.join", "member.leave", "member.return"]),
  )).limit(1);
  return !!a;
}

/**
 * MC section 2, the limits on mods: 10 actions an hour and 30 a day per mod per room (an issue, a change or a lift),
 * counted from room_sanctions rows (issues by created_at, lifts by ended_at), so a restart forgets nothing. 429 with
 * `retryAfter`: the seconds until enough of them fall out of the window.
 */
async function modLimits(tx: Tx, roomId: string, userId: string, now: Date): Promise<void> {
  const since = new Date(now.getTime() - DAY);
  const issued = await tx.select({ at: roomSanctions.createdAt }).from(roomSanctions)
    .where(and(eq(roomSanctions.roomId, roomId), eq(roomSanctions.byUserId, userId), gt(roomSanctions.createdAt, since)));
  const lifted = await tx.select({ at: roomSanctions.endedAt }).from(roomSanctions).where(and(
    eq(roomSanctions.roomId, roomId), eq(roomSanctions.endedBy, userId), eq(roomSanctions.endedHow, "lifted"), gt(roomSanctions.endedAt, since),
  ));
  const t = now.getTime();
  const times = [...issued.map((r) => r.at.getTime()), ...lifted.flatMap((r) => (r.at ? [r.at.getTime()] : []))].sort((a, b) => a - b);
  const inHour = times.filter((x) => x > t - HOUR);
  let waitMs = 0;
  if (inHour.length >= MOD_ACTIONS_PER_HOUR) waitMs = Math.max(waitMs, inHour[inHour.length - MOD_ACTIONS_PER_HOUR] + HOUR - t);
  if (times.length >= MOD_ACTIONS_PER_DAY) waitMs = Math.max(waitMs, times[times.length - MOD_ACTIONS_PER_DAY] + DAY - t);
  if (inHour.length >= MOD_ACTIONS_PER_HOUR || times.length >= MOD_ACTIONS_PER_DAY) {
    const s = Math.max(1, Math.ceil(waitMs / 1000));
    throw new HttpError(429, S.tooMany, { "retry-after": String(s) }, { retryAfter: s });
  }
}

/** Who a sanction row names, for its views. */
async function authorsOf(db: Tx | Ctx["db"], rows: SanctionRow[]): Promise<Map<string, Author>> {
  return loadAuthors(db, rows.flatMap((s) => [
    { type: s.targetType, id: s.targetId },
    ...(s.byUserId ? [{ type: "user", id: s.byUserId }] : []),
    ...(s.endedBy ? [{ type: "user", id: s.endedBy }] : []),
  ]));
}

/** After commit: `moderation.changed` (ids only) to the room's owner and mods, on the member channel. Best-effort. */
async function announceModeration(ctx: Ctx, roomId: string, sanctionId: string): Promise<void> {
  try {
    const staff = await ctx.db.select({ id: roomMembers.memberId }).from(roomMembers).where(and(
      eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user"), inArray(roomMembers.role, ["owner", "mod"]),
    ));
    const data: ModerationChangedEvent = { roomId, sanctionId };
    const at = nowOf(ctx).toISOString();
    for (const s of staff) {
      try {
        await ctx.bus.publishToMember(`user:${s.id}`, { event: "moderation.changed", roomId, data, at });
      } catch {
        /* one failed delivery must not stop the others */
      }
    }
  } catch {
    /* live delivery is best-effort; the list re-reads on reconnect */
  }
}

/** The room checks every sanction route makes first: a person, a member (404), not a DM (403). */
async function roomFor(ctx: Ctx, actor: Actor, roomId: string) {
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY); // the auth hook's default deny answers first
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  if (isDm(room)) throw new HttpError(403, S.dmNoMod);
  return { room, member };
}

// ---------------------------------------------------------------- issue (and change)

/**
 * POST /rooms/:id/sanctions -> 201 Sanction. MC section 4, "Issue, in one transaction". A new mute on a muted person, or
 * a new suspension on a suspended one, REPLACES it in the same step (the old row ends `superseded`; one bell row,
 * "changed"; a suspended person is never let back in between). A ban closes nothing: it sits on top of a mute or
 * suspension, which still count once it is lifted.
 */
export async function issueSanction(ctx: Ctx, actor: Actor, roomId: string, body: unknown, meta: RequestMeta): Promise<Sanction> {
  roomId = canonId(roomId);
  const { room, member: me } = await roomFor(ctx, actor, roomId);
  roomId = room.id;
  await assertCan(ctx.db, me, "moderate", nowOf(ctx)); // the role (403 its words), then a mute of mine (403)
  const input = parseIssue(body);
  issuerRule(me.role, input);
  // "Yourself" on the id in its plain lower-case form (changeRole once got this wrong: rooms/service.ts).
  if (input.targetId === actor.id) throw new HttpError(403, S.notYourself);
  if (!isUuid(input.targetId)) throw new HttpError(404, S.noSuchMember); // no id at all is never in any room
  const target: Actor = { type: "user", id: input.targetId };

  const out = await ctx.db.transaction(async (tx) => {
    await lockRoom(tx, roomId);
    const now = nowOf(ctx);
    const meNow = await memberRow(tx, roomId, actor);
    if (!meNow) throw new HttpError(404, ROOM_NOT_FOUND);
    await assertCan(tx, meNow, "moderate", now); // every rule again, under the lock (as changeRole does)
    issuerRule(meNow.role, input);
    await tidy(tx, roomId, target.id, now);
    const themNow = await memberRow(tx, roomId, target);
    const [open] = isUuid(target.id)
      ? await tx.select().from(roomSanctions).where(and(personIn(roomId, target.id), eq(roomSanctions.kind, input.kind), isNull(roomSanctions.endedAt))).limit(1)
      : [];
    if (!themNow) {
      // MC section 2, "Who can be targeted": mute needs a current member; suspend also takes someone already suspended
      // (a change) or whose suspension ended and who has not come back yet; ban anyone who was in the room before.
      const ok = input.kind === "mute" ? false
        : input.kind === "suspend" ? (!!open || await mayReturn(tx, roomId, target.id, now))
          : isUuid(target.id) && await wasHere(tx, roomId, target.id);
      if (!ok) throw new HttpError(404, S.noSuchMember);
    }
    // Who on whom: the owner on anyone but themselves; a mod on members and guests only. Someone not in the room now
    // counts as a member, whatever they were before. "Owner" is read from the stored row.
    const theirRole: RoomRole = themNow?.role ?? "member";
    if (theirRole === "owner") throw new HttpError(403, meNow.role === "owner" ? S.notYourself : S.membersAndGuestsOnly);
    if (meNow.role === "mod" && theirRole === "mod") throw new HttpError(403, S.membersAndGuestsOnly);
    // A mod replaces only what a mod issued (within their own 7 day limit, checked above).
    if (open && input.kind !== "ban" && meNow.role === "mod" && open.byRole !== "mod") throw new HttpError(403, S.ownerOnlyChange);
    if (meNow.role === "mod") await modLimits(tx, roomId, actor.id, now);
    if (open && input.kind === "ban") throw new HttpError(409, S.alreadyBanned);

    const at = stamp(ctx); // one stamp for the rows written together (the old row's end, the new row's start)
    if (open) {
      await tx.update(roomSanctions).set({ endedAt: at, endedBy: actor.id, endedHow: "superseded" })
        .where(and(eq(roomSanctions.id, open.id), isNull(roomSanctions.endedAt)));
    }
    const [{ name: roomName }] = await tx.select({ name: rooms.name }).from(rooms).where(eq(rooms.id, roomId));
    const expiresAt = input.duration === null ? null : new Date(now.getTime() + input.duration * 1000);
    const [row] = await tx.insert(roomSanctions).values({
      roomId, roomName, targetType: "user", targetId: target.id, kind: input.kind, reason: input.reason,
      byUserId: actor.id, byRole: meNow.role === "owner" ? "owner" : "mod", createdAt: at, expiresAt,
    }).returning();

    // Suspend and ban, only with a member row: save the seat, then take it out (their agents leave with them).
    let left: RoomMember | null = null;
    let removed: SeatRemoved | null = null;
    if (input.kind !== "mute" && themNow) {
      left = await memberView(tx, themNow);
      await saveSeat(tx, ctx, themNow);
      removed = await removeSeat(tx, ctx, actor, roomId, target, meta, { leave: false });
    }
    // A ban cancels every invite code the person made in this room (they stay cancelled if it is lifted).
    const revoked = input.kind === "ban"
      ? await tx.update(invites).set({ revokedAt: at, revokedBy: actor.id })
        .where(and(eq(invites.roomId, roomId), eq(invites.createdBy, target.id), isNull(invites.revokedAt)))
        .returning({ code: invites.code })
      : [];
    await audit(tx, ctx, actor, `room.sanction.${input.kind}`, meta, roomId, `sanction:${row.id}`);
    for (const r of revoked) await audit(tx, ctx, actor, "invite.revoke", meta, roomId, inviteRef(r.code));
    const what = open ? "changed" as const : "issued" as const;
    const toPerson = await writeModerationNotices(tx, ctx, actor, [target], { sanctionId: row.id, what, ...(open ? { replaced: open.id } : {}) });
    // The owner hears of every suspension (or ban) a mod does (MC section 2, "Limits on mods").
    let toOwner: NotificationRow[] = [];
    if (meNow.role === "mod" && input.kind !== "mute") {
      const [owner] = await tx.select({ id: roomMembers.memberId }).from(roomMembers)
        .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user"), eq(roomMembers.role, "owner"))).limit(1);
      if (owner) toOwner = await writeModerationNotices(tx, ctx, actor, [{ type: "user", id: owner.id }], { sanctionId: row.id, what });
    }
    return { row, left, removed, toPerson, toOwner, authors: await authorsOf(tx, [row]) };
  });

  // After commit, in this order: the person's notice (before any member.left, so their page can say why), then the room
  // sees them go as if they left (member.left; their agents' member.left and agent.access), then the owner's row, then
  // the staff's moderation.changed.
  await publishCreated(ctx, out.toPerson);
  if (out.left) await publish(ctx, { event: "member.left", roomId, data: out.left, at: nowOf(ctx).toISOString() });
  if (out.removed) {
    await announceRemoved(ctx, roomId, out.removed.agentsGone);
    await announceReleased(ctx, out.removed.released);
    await announceDropped(ctx, out.removed.dropped);
  }
  await publishCreated(ctx, out.toOwner);
  await announceModeration(ctx, roomId, out.row.id);
  return toSanction(out.row, out.authors, nowOf(ctx));
}

// ---------------------------------------------------------------- lift

/**
 * POST /rooms/:id/sanctions/:sid/lift {reason?} -> 200 Sanction. MC section 4, "Lift, in one transaction". The owner
 * lifts anything; a mod only what a mod issued, never on someone who is now a mod; nobody their own.
 */
export async function liftSanction(
  ctx: Ctx, actor: Actor, roomId: string, sanctionId: string, body: unknown, meta: RequestMeta,
): Promise<Sanction> {
  roomId = canonId(roomId);
  sanctionId = canonId(sanctionId);
  const { room, member: me } = await roomFor(ctx, actor, roomId);
  roomId = room.id;
  await assertCan(ctx.db, me, "moderate", nowOf(ctx));
  const note = parseLift(body);
  if (!isUuid(sanctionId)) throw new HttpError(404, S.noSuchSanction);

  const out = await ctx.db.transaction(async (tx) => {
    await lockRoom(tx, roomId);
    const now = nowOf(ctx);
    const meNow = await memberRow(tx, roomId, actor);
    if (!meNow) throw new HttpError(404, ROOM_NOT_FOUND);
    await assertCan(tx, meNow, "moderate", now);
    const [first] = await tx.select().from(roomSanctions).where(eq(roomSanctions.id, sanctionId)).limit(1);
    if (!first || first.roomId !== roomId) throw new HttpError(404, S.noSuchSanction); // another room's is no sanction
    await tidy(tx, roomId, first.targetId, now);
    const [row] = await tx.select().from(roomSanctions).where(eq(roomSanctions.id, sanctionId)).limit(1);
    // The person a sanction is on can't lift it (a backstop: a muted person is refused as muted above, a suspended or
    // banned one is no member).
    if (row.targetType === "user" && row.targetId === actor.id) throw new HttpError(403, S.notYourself);
    if (meNow.role === "mod") {
      if (row.byRole !== "mod") throw new HttpError(403, S.ownerOnlyLift);
      const them = await memberRow(tx, roomId, { type: "user", id: row.targetId });
      if (them && (them.role === "mod" || them.role === "owner")) throw new HttpError(403, S.membersAndGuestsOnly);
      await modLimits(tx, roomId, actor.id, now);
    }
    if (row.endedAt) throw new HttpError(409, S.alreadyEnded);
    const [ended] = await tx.update(roomSanctions)
      .set({ endedAt: stamp(ctx), endedBy: actor.id, endedHow: "lifted", endReason: note })
      .where(and(eq(roomSanctions.id, sanctionId), isNull(roomSanctions.endedAt)))
      .returning();
    if (!ended) throw new HttpError(409, S.alreadyEnded);
    await audit(tx, ctx, actor, "room.sanction.lift", meta, roomId, `sanction:${sanctionId}`);
    const toPerson = await writeModerationNotices(tx, ctx, actor, [{ type: "user", id: ended.targetId }], { sanctionId, what: "lifted" });
    return { row: ended, toPerson, authors: await authorsOf(tx, [ended]) };
  });
  await publishCreated(ctx, out.toPerson);
  await announceModeration(ctx, roomId, sanctionId);
  return toSanction(out.row, out.authors, nowOf(ctx));
}

// ---------------------------------------------------------------- the lists

/**
 * GET /rooms/:id/sanctions?state=open|all&before=&limit= (the room's owner and mods, by a plain role check: a muted mod
 * still reads it). Newest first; `open` is in force by the clock; `before` must be a sanction of this room.
 */
export async function listSanctions(
  ctx: Ctx, actor: Actor, roomId: string, q: { state?: unknown; before?: unknown; limit?: unknown },
): Promise<SanctionsPage> {
  roomId = canonId(roomId);
  const { room, member } = await roomFor(ctx, actor, roomId);
  if (!isModerator(member.role)) throw new HttpError(403, S.modsOnly);
  const state = q.state ?? "open";
  if (state !== "open" && state !== "all") throw new HttpError(400, S.stateRule);
  const limit = q.limit === undefined ? SANCTIONS_PAGE_DEFAULT : Number(q.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > SANCTIONS_PAGE_MAX) throw new HttpError(400, S.limitRule);
  const now = nowOf(ctx);
  const before = q.before === undefined ? undefined : canonId(q.before);
  if (before !== undefined) {
    const [c] = isUuid(before)
      ? await ctx.db.select({ id: roomSanctions.id }).from(roomSanctions).where(and(eq(roomSanctions.id, before), eq(roomSanctions.roomId, room.id))).limit(1)
      : [];
    if (!c) throw new HttpError(400, S.beforeNotHere);
  }
  const rows = await ctx.db.select().from(roomSanctions).where(and(
    eq(roomSanctions.roomId, room.id),
    state === "open" ? inForce(now) : undefined,
    before ? sql`(${roomSanctions.createdAt}, ${roomSanctions.id}) < (select c.created_at, c.id from room_sanctions c where c.id = ${before}::uuid)` : undefined,
  )).orderBy(desc(roomSanctions.createdAt), desc(roomSanctions.id)).limit(limit + 1);
  const page = rows.slice(0, limit);
  const authors = await authorsOf(ctx.db, page);
  return { sanctions: page.map((s) => toSanction(s, authors, now)), hasMore: rows.length > limit };
}

/**
 * GET /me/sanctions: mine, newest first: open ones, those ended in the last 30 days (from their end time), and any with
 * `canReturn` whatever its age (someone away five weeks would otherwise be out for good with no word). A deleted or
 * purged room's rows carry the stored name and no id, and never canReturn.
 */
export async function mySanctions(ctx: Ctx, actor: Actor): Promise<MySanction[]> {
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY);
  const now = nowOf(ctx);
  const rows = await ctx.db.select({ s: roomSanctions, live: rooms.id, deletedAt: rooms.deletedAt })
    .from(roomSanctions)
    .leftJoin(rooms, eq(rooms.id, roomSanctions.roomId))
    .where(and(eq(roomSanctions.targetType, "user"), eq(roomSanctions.targetId, actor.id)))
    .orderBy(desc(roomSanctions.createdAt), desc(roomSanctions.id));
  const liveRooms = [...new Set(rows.filter((r) => r.live && !r.deletedAt).map((r) => r.s.roomId!))];
  const mine = new Set(liveRooms.length
    ? (await ctx.db.select({ roomId: roomMembers.roomId }).from(roomMembers).where(and(
      inArray(roomMembers.roomId, liveRooms), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, actor.id),
    ))).map((m) => m.roomId)
    : []);
  // canReturn sits on the suspension return rests on, in a live room I am out of, when return would seat me (seats.ts
  // returnRowOf: past a lifted ban that sat on top of it, review card #1 Juno 1).
  const returnRow = new Set<string>();
  for (const roomId of liveRooms) {
    if (mine.has(roomId)) continue;
    const row = await returnRowOf(ctx.db, roomId, actor.id, now);
    if (row) returnRow.add(row);
  }
  const [me] = await ctx.db.select({ admin: users.isSiteAdmin }).from(users).where(eq(users.id, actor.id)).limit(1);
  const authors = me?.admin ? await authorsOf(ctx.db, rows.map((r) => r.s)) : new Map<string, Author>();
  const out: MySanction[] = [];
  for (const { s, live, deletedAt } of rows) {
    const canReturn = returnRow.has(s.id);
    const endMs = s.endedAt?.getTime() ?? (s.expiresAt && s.expiresAt.getTime() <= now.getTime() ? s.expiresAt.getTime() : null);
    const recent = endMs !== null && endMs >= now.getTime() - THIRTY_DAYS;
    if (!inForceRow(s, now) && !recent && !canReturn) continue;
    const by = me?.admin && s.byUserId ? authors.get(`user:${s.byUserId}`) : undefined;
    out.push(toMySanction(s, now, { roomLive: !!live && !deletedAt, canReturn, ...(by ? { by } : {}) }));
  }
  return out;
}

// ---------------------------------------------------------------- coming back

/**
 * POST /rooms/:id/return -> 200 Room: a person whose suspension was lifted or ran out takes their saved seat back (a
 * guest comes back a guest, a mod a member, the read marker kept), without an invite. The web calls it by itself for each
 * GET /me/sanctions row with `canReturn`. Repeating it is a 200 with nothing written. 403 while a suspension or ban is in
 * force (in their words); 404 `Room not found` when there is nothing to return to.
 */
export async function returnToRoom(ctx: Ctx, actor: Actor, roomId: string, meta: RequestMeta): Promise<Room> {
  roomId = canonId(roomId);
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY);
  if (!isUuid(roomId)) throw new HttpError(404, ROOM_NOT_FOUND);
  const seated = await ctx.db.transaction(async (tx) => {
    // A room I was never in answers exactly as an unknown id, in the same reads (moderation/twins.test.ts): my member
    // row, then whether I have any record here at all; only then the room's lock.
    if (await memberRow(tx, roomId, actor)) return null; // back already: nothing written
    const [record] = await tx.select({ id: roomSanctions.id }).from(roomSanctions).where(personIn(roomId, actor.id)).limit(1);
    if (!record) throw new HttpError(404, ROOM_NOT_FOUND);
    await lockRoom(tx, roomId); // 404 for a deleted room
    const now = nowOf(ctx);
    if (await memberRow(tx, roomId, actor)) return null; // seated meanwhile (another tab's return, an invite)
    await tidy(tx, roomId, actor.id, now);
    const bar = await barNow(tx, roomId, actor.id, now);
    if (bar) throw bar;
    if (!(await mayReturn(tx, roomId, actor.id, now))) throw new HttpError(404, ROOM_NOT_FOUND);
    const seat = await takeSavedSeat(tx, roomId, actor.id);
    const [joined] = await tx.insert(roomMembers).values({
      roomId, memberType: "user", memberId: actor.id, role: seat.role, lastReadMessageId: seat.lastReadMessageId, joinedAt: stamp(ctx),
    }).onConflictDoNothing().returning();
    if (!joined) return null;
    await audit(tx, ctx, actor, "member.return", meta, roomId, keyOf(actor));
    return memberView(tx, joined);
  });
  if (seated) await publish(ctx, { event: "member.joined", roomId, data: seated, at: nowOf(ctx).toISOString() });
  return getRoom(ctx, actor, roomId);
}

// ---------------------------------------------------------------- the audit's moderation view

/**
 * MC section 7: for GET /rooms/:id/audit?kind=moderation (audit/service.ts), the facts each `room.sanction.*` row's
 * target names, read once from the sanction record (the reason is stored there only): reason, the person, kind, end.
 */
export async function sanctionFacts(db: Ctx["db"], ids: string[]): Promise<Map<string, { reason: string; subject: Author; kind: SanctionKind; until?: string }>> {
  const out = new Map<string, { reason: string; subject: Author; kind: SanctionKind; until?: string }>();
  const wanted = [...new Set(ids.filter(isUuid).map((i) => i.toLowerCase()))];
  if (!wanted.length) return out;
  const rows = await db.select().from(roomSanctions).where(inArray(roomSanctions.id, wanted));
  const authors = await authorsOf(db, rows);
  for (const s of rows) {
    out.set(s.id, {
      reason: s.reason, subject: authors.get(`${s.targetType}:${s.targetId}`)!, kind: s.kind as SanctionKind,
      ...(s.expiresAt ? { until: s.expiresAt.toISOString() } : {}),
    });
  }
  return out;
}
