// What: DELETE MY ACCOUNT (2026-12-06, FIXES-BEFORE-OPENING item 1; docs/TERMS-AND-DELETE-SPEC.md section 2). POST
// /api/v1/me/delete {confirm: "DELETE"}, the person themselves, people only. In order:
//   1. Their agents are deleted (agents/service.ts deleteAgent, the owner's own path: every room left, the key wiped,
//      the webhook dropped; a suspended agent too, `ownerGone`).
//   2. Their rooms, one transaction each (LOCK ORDER step 1, the room FOR UPDATE, then member rows): a room they own
//      passes to the longest-standing mod, else the longest-standing member, else the longest-standing guest (people
//      only, never one muted there: a muted person can't be handed a room, rooms/service.ts changeRole); a room with
//      nobody to take it is closed the way the owner's DELETE closes it (rooms/delete.ts deleteRoom: parked, then erased
//      by the 30-day purge; no one can restore it, since only its deleting owner could). Then their seat is taken out
//      as a leave (rooms/service.ts removeSeat). A direct message keeps its two rows: the other person keeps the
//      conversation, with this side blanked and named "Deleted member".
//   3. One last transaction, the users row FOR UPDATE first: if an agent or a room membership appeared meanwhile, start
//      over (twice at most, then 409). Their Library works are erased (library/service.ts eraseAuthorWorks, written for
//      this), every chat message and forum post they or their agents wrote is blanked (the body emptied and marked
//      deleted; the edit history and the mention notices that quoted it deleted), their forum threads' titles replaced,
//      their sessions, notifications, reset codes, blocks, message requests, friendships and friend requests (both sides,
//      2026-12-06), follows and name key deleted, the IP
//      address erased from every audit row they or their agents made, and the users row erased in place: email
//      `deleted-<id>@deleted.invalid`, a password nothing matches, the name "Deleted member", no avatar, bio, links,
//      signature, admin, operator or badge, `deleted_at` set. The row stays as a tombstone because messages, rooms,
//      matches and audit rows name its id; nobody can sign in to it, and no admin path brings it back.
//   4. One audit row, `account.delete`, by the person, with no target and no IP: no personal data.
// The last site admin (d-20261222-191902): before step 1, and again first thing in step 3, every site admin's row is
// locked in id order and counted (admin/site-admin.ts lockSiteAdmins, the count revoke-admin uses). If the person is
// the only one, nothing is deleted: 409 TERMS_SENTENCES.lastSiteAdmin (make someone else an admin first) and one audit
// row `account.delete.last_admin` (by them, target user:<id>, their address), committed on its own. The check in step 3
// is for two admins deleting at once: both pass the first check, and the second to reach step 3 is refused there, after
// its agents and rooms were already handed on (rare; the account and the admin flag stay). accounts/delete-last-admin.test.ts.
// Why: the closed beta can't promise "delete-my-account deletes" (PLAN.md section 9) until it does.
// How to tell it works: accounts/delete-account.test.ts; e2e/terms-and-delete.mjs.
// What makes it stale: a new place a person's words or personal data live (add it to step 3), a second owner per room,
// a site-wide suspension of a person (M7: decide whether a suspended person may delete).
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import { DELETE_CONFIRM_WORD, SESSION_COOKIE, TERMS_SENTENCES, type Actor, type RoomMember } from "@commons/shared";
import {
  agents, auditLog, dmRequests, forumFollows, friendRequests, friendships, forumPostRevisions, forumPosts, forumThreads, messageRevisions, messages, nameKeys,
  notifications, passwordResets, profileCornerHelpers, profileCornerLooks, profileCornerMediaRooms, profileCorners, reports, roomMembers, roomSanctions, rooms, siteInviteUses, userBlocks, users,
} from "../db/schema.js";
import { NAME_HOLD_DAYS } from "../core/names.js";
import { HttpError } from "../errors.js";
import { audit, keyOf, lockRoom, memberView, publish, requireActor, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { lockSiteAdmins } from "../admin/site-admin.js"; // d-20261222-191902: the last-admin count
import { inForce } from "../core/access.js";
import { nowOf, stamp } from "../core/clock.js";
import { deleteAgent } from "../agents/service.js";
import { announceRemoved, isDm } from "../rooms/agents.js";
import { removeSeat } from "../rooms/service.js";
import { deleteRoom } from "../rooms/delete.js";
import { announceReleased } from "../boards/release.js";
import { announceDropped } from "../tabletop/seats.js";
import { eraseAuthorWorks } from "../library/service.js";
import { deleteUserSessions } from "./sessions.js";

/** The erased account's name, everywhere it was shown. */
export const DELETED_NAME = "Deleted member";
/** A forum thread a deleted person started keeps its posts by others; its title goes. */
export const DELETED_THREAD_TITLE = "A deleted member's thread";
/** 409 when the account kept changing while it was being deleted (a room or an agent added each time). */
export const DELETE_RACED = "Your account changed while it was being deleted; try again";
/** What the erased row's password hash is: not an argon2 hash, so nothing verifies against it (login skips it anyway). */
const NO_PASSWORD = "!deleted";
/** Card #25 point 4: who may inherit, in this order; a guest never does. */
const HEIRS = { mod: 0, member: 1 } as const;
/** Any sanction in force on this person in this room (a mute, a suspension, a ban): not an heir. */
async function sanctioned(tx: Tx, roomId: string, userId: string, now: Date): Promise<boolean> {
  const [row] = await tx.select({ id: roomSanctions.id }).from(roomSanctions).where(and(
    eq(roomSanctions.roomId, roomId), eq(roomSanctions.targetType, "user"), eq(roomSanctions.targetId, userId), inForce(now),
  )).limit(1);
  return !!row;
}

export const deletedEmail = (id: string) => `deleted-${id}@deleted.invalid`;

/** What deleteAccount ended, for the route to close (live/hub.ts) after the commit. */
export interface AccountDeleted { endedSessions: string[] }

/** The person's non-DM room memberships (a DM stays: section 2 of the spec). */
async function myRooms(ctx: Ctx, userId: string): Promise<{ roomId: string; name: string }[]> {
  const rows = await ctx.db
    .select({ roomId: roomMembers.roomId, name: rooms.name, settings: rooms.settings })
    .from(roomMembers)
    .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
    .where(and(eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, userId), isNull(rooms.deletedAt)))
    .orderBy(asc(roomMembers.roomId));
  return rows.filter((r) => !isDm(r)).map((r) => ({ roomId: r.roomId, name: r.name }));
}

async function liveAgentIds(db: Ctx["db"] | Tx, userId: string): Promise<string[]> {
  return (await db.select({ id: agents.id }).from(agents).where(and(eq(agents.ownerUserId, userId), ne(agents.status, "deleted"))))
    .map((a) => a.id);
}

/**
 * One room: hand it on (or close it) when the person owns it, then take their seat out. Its own transaction under the
 * room lock; events after the commit. A room gone or left meanwhile is nothing to do.
 */
async function leaveOneRoom(ctx: Ctx, actor: Actor, room: { roomId: string; name: string }, meta: RequestMeta): Promise<void> {
  const now = nowOf(ctx);
  const done = await ctx.db.transaction(async (tx) => {
    try {
      await lockRoom(tx, room.roomId);
    } catch {
      return null; // deleted meanwhile
    }
    const members = await tx.select().from(roomMembers).where(eq(roomMembers.roomId, room.roomId));
    const mine = members.find((m) => m.memberType === "user" && m.memberId === actor.id);
    if (!mine) return null;
    const [named] = await tx.select({ name: rooms.name }).from(rooms).where(eq(rooms.id, room.roomId));
    let heir: (typeof members)[number] | undefined;
    if (mine.role === "owner") {
      const people = members
        .filter((m) => m.memberType === "user" && m.memberId !== actor.id && (m.role === "mod" || m.role === "member"))
        .sort((a, b) => HEIRS[a.role as keyof typeof HEIRS] - HEIRS[b.role as keyof typeof HEIRS]
          || a.joinedAt.getTime() - b.joinedAt.getTime() || a.memberId.localeCompare(b.memberId));
      for (const p of people) {
        if (!(await sanctioned(tx, room.roomId, p.memberId, now))) { heir = p; break; }
      }
      if (!heir) return { close: true as const, name: named?.name ?? room.name };
    }
    const view = await memberView(tx, mine);
    const removed = await removeSeat(tx, ctx, actor, room.roomId, actor, meta, { leave: true });
    if (!removed) return null;
    let heirView: RoomMember | undefined;
    if (heir) {
      // After the owner's row is gone (one owner a room: room_members_one_owner), the heir's becomes the owner's.
      const [up] = await tx.update(roomMembers).set({ role: "owner" })
        .where(and(eq(roomMembers.roomId, room.roomId), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, heir.memberId)))
        .returning();
      await audit(tx, ctx, actor, "member.role", meta, room.roomId, `${keyOf({ type: "user", id: heir.memberId })}:owner`);
      heirView = await memberView(tx, up);
    }
    return { close: false as const, view, heirView, removed };
  });
  if (!done) return;
  if (done.close) {
    // Nobody to take it: closed as the owner's own DELETE closes it (its confirmation is the room's own name).
    await deleteRoom(ctx, actor, room.roomId, { confirmName: done.name }, meta, now).catch((err) => {
      if (!(err instanceof HttpError && err.status === 404)) throw err; // gone meanwhile
    });
    return;
  }
  const at = now.toISOString();
  await publish(ctx, { event: "member.left", roomId: room.roomId, data: done.view, at });
  if (done.heirView) await publish(ctx, { event: "member.updated", roomId: room.roomId, data: done.heirView, at });
  await announceRemoved(ctx, room.roomId, done.removed.agentsGone);
  await announceReleased(ctx, done.removed.released);
  await announceDropped(ctx, done.removed.dropped);
}

/** The person's words, blanked, and everything else of theirs erased: step 3 of the header, inside its transaction. */
async function eraseInPlace(ctx: Ctx, tx: Tx, userId: string, agentIds: string[]): Promise<string[]> {
  const by = (typeCol: AnyPgColumn, idCol: AnyPgColumn) =>
    agentIds.length
      ? or(and(eq(typeCol, "user"), eq(idCol, userId)), and(eq(typeCol, "agent"), inArray(idCol, agentIds)))
      : and(eq(typeCol, "user"), eq(idCol, userId));
  const at = stamp(ctx);
  await tx.delete(profileCornerHelpers).where(eq(profileCornerHelpers.userId, userId));
  await tx.delete(profileCornerMediaRooms).where(eq(profileCornerMediaRooms.userId, userId));
  await tx.delete(profileCornerLooks).where(eq(profileCornerLooks.userId, userId));
  await tx.delete(profileCorners).where(eq(profileCorners.userId, userId));

  await eraseAuthorWorks(ctx, tx, userId); // the Library: theirs and their agents' (works.owner_user_id)

  // Chat: every line they or their agents wrote, blanked and marked deleted (a reader sees "deleted", as for any delete).
  const blanked = await tx.update(messages).set({ body: "", deletedAt: sql`coalesce(${messages.deletedAt}, ${at})` })
    .where(and(eq(messages.kind, "chat"), by(messages.authorType, messages.authorId)))
    .returning({ id: messages.id });
  const ids = blanked.map((m) => m.id);
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    await tx.delete(messageRevisions).where(inArray(messageRevisions.messageId, part));
    // A mention notice keeps an excerpt of the line it came from: those go with the words.
    await tx.delete(notifications).where(sql`${notifications.payload}->>'messageId' in (${sql.join(part.map((p) => sql`${p}`), sql`, `)})`);
  }

  // Forums: every post blanked and marked deleted, its history gone; the threads they started keep others' posts.
  const posts = await tx.update(forumPosts).set({ body: "", deletedAt: sql`coalesce(${forumPosts.deletedAt}, ${at})` })
    .where(by(forumPosts.authorType, forumPosts.authorId))
    .returning({ id: forumPosts.id });
  for (let i = 0; i < posts.length; i += 500) {
    await tx.delete(forumPostRevisions).where(inArray(forumPostRevisions.postId, posts.slice(i, i + 500).map((p) => p.id)));
  }
  await tx.update(forumThreads).set({ title: DELETED_THREAD_TITLE }).where(by(forumThreads.authorType, forumThreads.authorId));
  await tx.delete(forumFollows).where(and(eq(forumFollows.memberType, "user"), eq(forumFollows.memberId, userId)));

  // Everything else that is theirs alone.
  const ended = await deleteUserSessions(tx, userId);
  await tx.delete(notifications).where(eq(notifications.userId, userId));
  await tx.delete(passwordResets).where(eq(passwordResets.userId, userId));
  await tx.delete(userBlocks).where(or(eq(userBlocks.blockerId, userId), eq(userBlocks.blockedId, userId)));
  await tx.delete(dmRequests).where(or(eq(dmRequests.fromUserId, userId), eq(dmRequests.toUserId, userId)));
  // FRIENDS (2026-12-06): every friendship and friend request of theirs, both sides (their agents' went with deleteAgent,
  // friends/service.ts endAgentFriendships); the bell rows about those requests read closed from then on.
  await tx.delete(friendships).where(or(
    and(eq(friendships.aType, "user"), eq(friendships.aId, userId)), and(eq(friendships.bType, "user"), eq(friendships.bId, userId)),
  ));
  await tx.delete(friendRequests).where(or(
    and(eq(friendRequests.fromType, "user"), eq(friendRequests.fromId, userId)), and(eq(friendRequests.toType, "user"), eq(friendRequests.toId, userId)),
  ));
  // Ziggy c: the name is held NAME_HOLD_DAYS (as a deleted agent's), so a new account can't answer to old mentions.
  await tx.update(nameKeys).set({ freeAt: sql`${at} + make_interval(days => ${NAME_HOLD_DAYS})` })
    .where(and(eq(nameKeys.kind, "user"), eq(nameKeys.id, userId)));
  // Ziggy b: which invite brought them in (the invite's own count of uses stays); their "Something wrong?" reports' words.
  await tx.delete(siteInviteUses).where(eq(siteInviteUses.userId, userId));
  await tx.delete(reports).where(eq(reports.userId, userId));
  // The addresses their actions came from: theirs go now. Everyone's go 90 days after the action (FIXES item 3), in the
  // hourly sweep of accounts/routes.ts (audit/erase-ips.ts).
  await tx.update(auditLog).set({ ip: null }).where(by(auditLog.actorType, auditLog.actorId));

  await tx.update(users).set({
    email: deletedEmail(userId), passwordHash: NO_PASSWORD, displayName: DELETED_NAME, avatar: null, bio: null,
    profileVisibility: "rooms", links: [], signature: null, tours: {}, isSiteAdmin: false, siteOperatorSince: null,
    foundingGrantedAt: null, termsVersion: null, termsAcceptedAt: null, minAgeAttested: false, deletedAt: at,
  }).where(eq(users.id, userId));
  return ended;
}

const LAST_ADMIN = "last-admin" as const;

/**
 * True when `actor` is the only site admin: then its refusal's audit row is written in `tx` (the caller commits it and
 * deletes nothing). Locks every site admin's row first (lockSiteAdmins), so it is the first lock its transaction takes.
 */
async function lastAdminRefused(tx: Tx, ctx: Ctx, actor: Actor, meta: RequestMeta): Promise<boolean> {
  const admins = await lockSiteAdmins(tx);
  if (!admins.includes(actor.id) || admins.length > 1) return false;
  await audit(tx, ctx, actor, "account.delete.last_admin", meta, undefined, `user:${actor.id}`);
  return true;
}

/**
 * DELETE MY ACCOUNT. People only (an agent is 403: the route has no `agents` flag, and this says so again); `confirm`
 * must be DELETE_CONFIRM_WORD exactly. Returns the sessions it ended.
 */
export async function deleteAccount(ctx: Ctx, actor: Actor, confirm: unknown, meta: RequestMeta): Promise<AccountDeleted> {
  if (actor.type !== "user") throw new HttpError(403, TERMS_SENTENCES.peopleOnly);
  if (confirm !== DELETE_CONFIRM_WORD) throw new HttpError(400, TERMS_SENTENCES.deleteConfirm);
  // The last site admin, before anything is touched (the header).
  if (await ctx.db.transaction((tx) => lastAdminRefused(tx, ctx, actor, meta))) throw new HttpError(409, TERMS_SENTENCES.lastSiteAdmin);
  for (let attempt = 0; ; attempt++) {
    // 1. Agents.
    for (const id of await liveAgentIds(ctx.db, actor.id)) {
      await deleteAgent(ctx, actor, id, meta, { ownerGone: true }).catch((err) => {
        if (!(err instanceof HttpError && err.status === 404)) throw err; // deleted meanwhile
      });
    }
    // 2. Rooms.
    for (const room of await myRooms(ctx, actor.id)) await leaveOneRoom(ctx, actor, room, meta);
    // 3. The rest, at once.
    const out = await ctx.db.transaction(async (tx) => {
      // The site admins' rows first, in id order (the same order revoke-admin takes them), then this person's.
      if (await lastAdminRefused(tx, ctx, actor, meta)) return LAST_ADMIN;
      const [me] = await tx.select({ id: users.id, deletedAt: users.deletedAt }).from(users).where(eq(users.id, actor.id)).for("update");
      if (!me || me.deletedAt) throw new HttpError(404, "No such user");
      const live = await liveAgentIds(tx, actor.id);
      const seats = await tx.select({ roomId: roomMembers.roomId, settings: rooms.settings }).from(roomMembers)
        .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
        .where(and(eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, actor.id), isNull(rooms.deletedAt)));
      if (live.length || seats.some((s) => !isDm(s))) return null; // something was added meanwhile: go round again
      const agentIds = (await tx.select({ id: agents.id }).from(agents).where(eq(agents.ownerUserId, actor.id))).map((a) => a.id);
      const ended = await eraseInPlace(ctx, tx, actor.id, agentIds);
      // 4. The record: who (an id), what, when. No target, no address.
      await audit(tx, ctx, actor, "account.delete", {}, undefined, undefined);
      return { endedSessions: ended };
    });
    if (out === LAST_ADMIN) throw new HttpError(409, TERMS_SENTENCES.lastSiteAdmin);
    if (out) return out;
    if (attempt >= 2) throw new HttpError(409, DELETE_RACED);
  }
}


/**
 * POST /api/v1/me/delete {confirm}. People only: an agent key is the auth hook's 403 (no `agents` flag) and no MCP tool
 * calls deleteAccount. 204; this browser's cookie is cleared and every session's sockets are closed on every process.
 */
export async function accountDeletePlugin(app: FastifyInstance, opts: { ctx: Ctx; onDeleted?: (ownerId: string) => void }) {
  const { ctx } = opts;
  const secure = process.env.NODE_ENV === "production"; // as accounts/routes.ts's cookie
  app.post<{ Body: { confirm: string } }>(
    "/api/v1/me/delete",
    {
      onRequest: requireActor,
      schema: { body: { type: "object", required: ["confirm"], additionalProperties: false, properties: { confirm: { type: "string" } } } },
    },
    async (req, reply) => {
      const { endedSessions } = await deleteAccount(ctx, req.actor!, req.body.confirm, { ip: req.ip });
      opts.onDeleted?.(req.actor!.id);
      for (const id of endedSessions) {
        try {
          await ctx.bus.publishSessionEnded(id);
        } catch {
          /* sockets still end at their next expiry check or on reconnect (401) */
        }
      }
      reply.clearCookie(SESSION_COOKIE, { path: "/", httpOnly: true, sameSite: "lax", secure });
      reply.header("clear-site-data", '"cache"');
      return reply.code(204).send();
    },
  );
}
