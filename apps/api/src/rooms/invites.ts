// What: PHASE3-SPEC M1's invite half, as the owner decided it on 2026-12-04 (PLAN.md, TG 37223 item 5: "Invite links: a
// list with REVOKE; new links last 7 days and 25 uses"). Two people-only routes (rooms/routes.ts):
//   GET  /api/v1/rooms/:id/invites               -> 200 Invite[], newest first
//   POST /api/v1/rooms/:id/invites/:code/revoke  -> 200 Invite (the code as the list now shows it to the caller)
// The 7 day / 25 use defaults are createInvite's (rooms/service.ts); `inviteStatus` here is the one rule for what a code
// is now (createInvite's `inviteValid`, accept and preview read it too).
// Who sees what: the room's owner and mods every code in the room, with who revoked one and when; anyone else in the room
// (a member, or a guest who made codes before a demotion) only the codes they made, a revoked one as `revoked` and no
// more. Who revokes: the owner and mods any code in the room; anyone their own. A revoke stamps revoked_at and revoked_by
// (never a delete), writes `invite.revoke` (target inviteRef(code), as a ban's cancelled codes do: moderation/service.ts),
// and the code is then refused as used up: accept 410 in the expired words, preview `valid: false`.
// Order of checks: signed in 401, an agent key 403 (the auth hook: neither route is flagged), a member of the room or 404,
// a DM 403, then (revoke) the code in THIS room or 404 in the unknown code's words (another room's code is unknown here),
// someone else's code without owner or mod 403, a muted mod's revoke of someone else's code 403 in the mute's words
// (MOD-CONTROLS-SPEC: a mod action stops while muted; one's own code is not, as one's own message delete is not), then
// 409 for a code that is already revoked, used up or expired.
// Locks (core/common.ts LOCK ORDER): a revoke takes the room FOR KEY SHARE first (shareRoom: 404 for a room deleted since
// the membership check; a mute, a role change and a ban take it FOR UPDATE, so none commits mid-revoke), reads its
// member row again (a plain read), then updates its one invites row; nothing ranked after (core/lock-order.test.ts).
// "Made" is the code's `invite.create` audit row's time: the invites table has no column for it, and that row has been
// written for every code since Phase 1 (no migration). A code with no such row shows no time and sorts last.
// How to tell it works: rooms/invites.test.ts; rooms/delete-doors.test.ts (both routes), moderation/walk.test.ts (a muted
// mod), core/lock-order.test.ts, core/route-table.test.ts.
// What makes it stale: an MCP tool that makes or lists codes (it gets these rules), paging (a room with thousands of
// codes: today the list is every code in the room), or the invites table gaining its own created_at.
import { createHash } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { INVITE_SENTENCES as S, type Actor, type Author, type Invite, type InviteStatus } from "@commons/shared";
import { auditLog, invites, roomMembers } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  ROOM_NOT_FOUND, audit, canonId, isModerator, keyOf, loadAuthors, requireMember, shareRoom,
  type Ctx, type RequestMeta, type Tx,
} from "../core/common.js";
import type { Db } from "../db/index.js";
import { assertNotMuted } from "../core/access.js";
import { nowOf, stamp } from "../core/clock.js";
import { isDm } from "./agents.js";

type InviteRow = typeof invites.$inferSelect;

/** What a code is at `now`: revoked, then used up, then expired, else active (the only status that lets anyone in). */
export function inviteStatus(i: Pick<InviteRow, "revokedAt" | "maxUses" | "uses" | "expiresAt">, now: Date): InviteStatus {
  if (i.revokedAt != null) return "revoked";
  if (i.maxUses != null && i.uses >= i.maxUses) return "used_up";
  if (i.expiresAt != null && i.expiresAt.getTime() <= now.getTime()) return "expired";
  return "active";
}

/** The 409 for a code that no longer works, in its own words (null: it is active). */
function endedWords(status: InviteStatus): string | null {
  return status === "revoked" ? S.alreadyRevoked : status === "used_up" ? S.usedUp : status === "expired" ? S.expired : null;
}

/**
 * An audit row's name for a room invite code: `invite:sha256:` and the first 32 hex digits of SHA-256(code).
 * What: every audit writer for a code (make, accept, revoke, a ban's cancelled codes, NO THANKS) puts this in `target`,
 * never the code. Why: the code is a credential (it lets its holder into a private room) and audit rows are sealed for
 * good (docs/AUDIT-CHAIN-SPEC.md) and go into every dump (beta checklist item 7, 2026-12-03). A code is 72 random bits
 * (createInvite), so no one finds it from the hash by trying codes; the hash is unkeyed so SQL can compute it too
 * (madeRow). Rows written before 2026-12-23 hold `invite:<code>` and are never rewritten: readers match both
 * (inviteTargets). How to tell it works: rooms/invite-secrecy.test.ts. What makes it stale: shorter or guessable codes
 * (then a keyed hash), or the invites table gaining an id of its own (then audit that).
 */
export function inviteRef(code: string): string {
  return `invite:sha256:${createHash("sha256").update(code, "utf8").digest("hex").slice(0, 32)}`;
}

/** Both names a code's audit rows may carry: inviteRef's, and the code itself on rows written before 2026-12-23. */
export const inviteTargets = (code: string) => [inviteRef(code), `invite:${code}`];

/** The `invite.create` audit row of each code, matched on its target either way (indexed: audit_log_target_time). */
const madeRow = and(
  eq(auditLog.roomId, invites.roomId), eq(auditLog.action, "invite.create"),
  sql`${auditLog.target} in (
    'invite:sha256:' || left(encode(sha256(convert_to(${invites.code}, 'UTF8')), 'hex'), 32),
    'invite:' || ${invites.code})`,
);

/** A code as the list shows it to the caller: `staff` (the room's owner or a mod) also reads who revoked it and when. */
function inviteView(i: InviteRow, createdAt: Date | null, authors: Map<string, Author>, staff: boolean, now: Date): Invite {
  const status = inviteStatus(i, now);
  const maker = authors.get(keyOf({ type: "user", id: i.createdBy }));
  const revoker = i.revokedBy ? authors.get(keyOf({ type: "user", id: i.revokedBy })) : undefined;
  return {
    code: i.code,
    roomId: i.roomId,
    ...(i.maxUses != null ? { maxUses: i.maxUses } : {}),
    uses: i.uses,
    ...(i.expiresAt ? { expiresAt: i.expiresAt.toISOString() } : {}),
    ...(createdAt ? { createdAt: createdAt.toISOString() } : {}),
    ...(maker ? { createdBy: maker } : {}),
    status,
    valid: status === "active",
    ...(staff && i.revokedAt ? { revokedAt: i.revokedAt.toISOString(), ...(revoker ? { revokedBy: revoker } : {}) } : {}),
  };
}

/** The people a page of codes names (makers, and revokers for the owner and mods). */
function namesIn(rows: InviteRow[], staff: boolean) {
  return rows.flatMap((r) => [
    { type: "user", id: r.createdBy },
    ...(staff && r.revokedBy ? [{ type: "user", id: r.revokedBy }] : []),
  ]);
}

/** The room checks both routes make first: a person (the auth hook answers an agent key first), a member (404), not a DM. */
async function roomFor(ctx: Ctx, actor: Actor, roomId: string) {
  if (actor.type !== "user") throw new HttpError(403, S.peopleOnly);
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  if (isDm(room)) throw new HttpError(403, S.dmNone);
  return { room, member };
}

/**
 * GET /rooms/:id/invites: the room's owner and mods every code in the room, anyone else in it the codes they made.
 * Newest first by when each was made (its audit row), then by code. Expired, used up and revoked codes stay listed.
 */
export async function listInvites(ctx: Ctx, actor: Actor, roomId: string): Promise<Invite[]> {
  roomId = canonId(roomId);
  const { room, member } = await roomFor(ctx, actor, roomId);
  const staff = isModerator(member.role);
  const rows = await ctx.db.select({ invite: invites, createdAt: auditLog.at })
    .from(invites)
    .leftJoin(auditLog, madeRow)
    // PEOPLE (2026-12-06): a person-locked code (INVITE TO A ROOM) is not a link: never listed here.
    .where(and(eq(invites.roomId, room.id), isNull(invites.forUserId), staff ? undefined : eq(invites.createdBy, actor.id)))
    .orderBy(sql`${auditLog.at} desc nulls last`, asc(invites.code));
  const authors = await loadAuthors(ctx.db, namesIn(rows.map((r) => r.invite), staff));
  const now = nowOf(ctx);
  return rows.map((r) => inviteView(r.invite, r.createdAt, authors, staff, now));
}

/** The code's row in this room, or null (another room's code is no code here). */
async function codeIn(db: Db | Tx, roomId: string, code: string): Promise<InviteRow | null> {
  const [row] = await db.select().from(invites).where(and(eq(invites.code, code), eq(invites.roomId, roomId))).limit(1);
  return row ?? null;
}

/**
 * POST /rooms/:id/invites/:code/revoke: the owner and mods revoke any code in the room, anyone their own. The row is kept
 * (revoked_at, revoked_by), an `invite.revoke` audit row written; accept then answers 410 and preview `valid: false`.
 */
export async function revokeInvite(ctx: Ctx, actor: Actor, roomId: string, code: string, meta: RequestMeta): Promise<Invite> {
  roomId = canonId(roomId);
  const { room, member } = await roomFor(ctx, actor, roomId);
  roomId = room.id;
  const found = await codeIn(ctx.db, roomId, code);
  if (!found) throw new HttpError(404, S.notFound);
  const mine = found.createdBy === actor.id;
  if (!mine && !isModerator(member.role)) throw new HttpError(403, S.notYours);
  // Someone else's code is a mod action: MOD-CONTROLS-SPEC stops those while the mod is muted. One's own code is not
  // refused (as deleting one's own message is not): the owner hasn't decided it, so nothing new is refused.
  if (!mine) await assertNotMuted(ctx.db, roomId, actor, nowOf(ctx));
  const ended = endedWords(inviteStatus(found, nowOf(ctx)));
  if (ended) throw new HttpError(409, ended);

  const out = await ctx.db.transaction(async (tx) => {
    await shareRoom(tx, roomId); // LOCK ORDER step 1 (and 404 for a room deleted since requireMember)
    const now = nowOf(ctx);
    // My row again, under the room's KEY SHARE: a role change, a suspension or a ban that committed since the read above
    // is seen here, and none can commit while this holds.
    const [meNow] = await tx.select().from(roomMembers).where(and(
      eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, actor.id),
    )).limit(1);
    if (!meNow) throw new HttpError(404, ROOM_NOT_FOUND);
    if (!mine) {
      if (!isModerator(meNow.role)) throw new HttpError(403, S.notYours);
      await assertNotMuted(tx, roomId, actor, now);
    }
    // One UPDATE that takes only a code still active, so two revokes (or a revoke and the last use) can't both land.
    const [row] = await tx.update(invites)
      .set({ revokedAt: stamp(ctx), revokedBy: actor.id })
      .where(and(
        eq(invites.code, code), eq(invites.roomId, roomId), isNull(invites.revokedAt),
        or(isNull(invites.expiresAt), gt(invites.expiresAt, now)),
        or(isNull(invites.maxUses), lt(invites.uses, invites.maxUses)),
      ))
      .returning();
    if (!row) {
      const again = await codeIn(tx, roomId, code);
      if (!again) throw new HttpError(404, S.notFound);
      throw new HttpError(409, endedWords(inviteStatus(again, now)) ?? S.alreadyRevoked);
    }
    await audit(tx, ctx, actor, "invite.revoke", meta, roomId, inviteRef(code));
    const [made] = await tx.select({ at: auditLog.at }).from(auditLog).where(and(
      eq(auditLog.roomId, roomId), eq(auditLog.action, "invite.create"), inArray(auditLog.target, inviteTargets(code)),
    )).limit(1);
    const staff = isModerator(meNow.role);
    const authors = await loadAuthors(tx, namesIn([row], staff));
    return inviteView(row, made?.at ?? null, authors, staff, now);
  });
  return out;
}
