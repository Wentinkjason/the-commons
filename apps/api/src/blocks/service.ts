// What: the personal block (owner decision 2026-12-04 item 7, TG 37223 "Personal block (no DMs, no mentions from them):
// build now"; PHASE3-SPEC M8 as FRIENDS-SPEC FR1a refined it, without the friends parts, which aren't built):
//   PUT /blocks/:userId -> 204 (again 204: no second row, no audit), DELETE /blocks/:userId -> 204 (again 204),
//   GET /blocks -> {blocks: [{user, at}]} newest first, MAX_BLOCKS at most. People only (an agent key: the hook's 403).
//   400 self; 404 BLOCK_SENTENCES.nobody for an unknown or malformed id and for anyone I have no link with (no shared
//   group room, no DM, no DM request either way: nobody can probe which ids exist, and the 404 makes the same one
//   statement for both: blocks/twins.test.ts); 409 the 501st.
// What a block does, one way (the blocked person B toward the blocker A; A's own actions are unchanged), and the code:
//   - no notification or mention row from B or B's agents to A or A's agents, every kind but `moderation`
//     (notifications/can-notify.ts): a typed @A or an explicit id writes nothing for A, an assignment is the stranger's
//     "No such member", a challenge the stranger's 404; B's post itself goes through, and its `notified` still names A
//     (chat/service.ts), so B's answer doesn't tell;
//   - no new DM: B's POST /dms toward A is the stranger's 404, the same body after the same statements as an unknown id
//     (dms/service.ts rule 4); B's DM request to A (if open) is declined, quietly: B's re-ask answers as if it still
//     waited, until it lapses; A's own open request to B is withdrawn (`cancelled`); both requests' bell rows go;
//   - in a DM they already have: B reads it, but a post, an edit or a new reaction is 403 "You can't message this
//     person" and B's typing reaches nobody (blocks/pair.ts dmBlocked; chat/service.ts, live/hub.ts). Taking back one's
//     own reaction, or deleting one's own message, still works.
// What a block does NOT do (decided here, said in packages/shared BLOCKS): it removes nobody from any room, hides no
// message in a shared room either way, and doesn't close A's page to B (a page turning 404 while B shares a room with A
// would tell B; the page follows A's own setting). What B can still work out: a DM post's 403, a new DM's 404 where a
// request (or a DM) would have come, an assignment's 404 on a member, and a mention of A's agent showing no agent chip.
// The write takes the pair's lock (blocks/pair.ts), reads every fact again under it in one statement, then the DM room's
// row FOR UPDATE (if they have one: a post, edit or reaction in flight there finishes first; one after reads the block),
// then its own rows: the block, the requests, their notices, the audit row (`block.add`, target `user:<id>`), all
// stamped with one time. An unblock is one DELETE and its audit row (`block.remove`); it brings back no request.
// Why: the owner's word (decision 7), and the outside review's M8: a person had no way to stop someone pestering them.
// How to tell it works: blocks/blocks.test.ts, blocks/twins.test.ts, core/lock-order.test.ts ("blocks and DM requests").
// FRIENDS (2026-12-06, FRIENDS-SPEC FR1a as built; friends/service.ts endFriendsForBlock): a block also ends every
// friendship between the two people's sides (each person and their agents), declines the blocked side's open friend
// requests to the blocker's side (they read as waiting, as after a decline), withdraws the blocker's side's (and the
// blocked side's unsent drafts), and their friend.request bell rows go; after commit friend.updated to both. A friendship
// or a friend request either way is a "link" too (a requester from outside my rooms can be blocked).
// Since ship 39 (2026-12-06) a block also revokes every open person-locked room invite between the two (PEOPLE's).
// What makes it stale: MOD-CONTROLS-SPEC (its notices are canNotify's `moderation`).
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { BLOCK_SENTENCES, MAX_BLOCKS, type Actor, type BlocksList } from "@commons/shared";
import { dmRequests, invites, notifications, rooms, userBlocks, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { stamp } from "../core/clock.js";
import { sharedAvatar } from "../accounts/avatar.js";
import { dmKeyOf, knownSql } from "../dms/service.js";
import { blocksChanged, lockPair } from "./pair.js";
import { announceFriends, endFriendsForBlock, friendLinkSql } from "../friends/service.js";

const nobody = () => new HttpError(404, BLOCK_SENTENCES.nobody);
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);

interface LinkFacts {
  known: boolean; shares: boolean; dm_room: string | null; asked: boolean; blocked: boolean; friendly: boolean; invited: boolean; count: number;
}

/** Every fact a block decides on, in ONE statement, the same for every id (the timing twin). */
async function linkFacts(tx: Tx, me: string, them: string): Promise<LinkFacts> {
  const dmKey = dmKeyOf({ type: "user", id: me }, { type: "user", id: them });
  const [f] = rowsOf<LinkFacts>(await tx.execute(sql`
    select
      ${knownSql(them)} as known,
      exists (
        select 1 from room_members x
        join room_members y on y.room_id = x.room_id and y.member_type = 'user' and y.member_id = ${them}::uuid
        join rooms r on r.id = x.room_id and r.deleted_at is null and coalesce(r.settings->'dm' = 'true'::jsonb, false) = false
        where x.member_type = 'user' and x.member_id = ${me}::uuid) as shares,
      (select id from rooms where dm_key = ${dmKey}) as dm_room,
      exists (select 1 from dm_requests where (from_user_id = ${me}::uuid and to_user_id = ${them}::uuid)
                                           or (from_user_id = ${them}::uuid and to_user_id = ${me}::uuid)) as asked,
      exists (select 1 from user_blocks where blocker_id = ${me}::uuid and blocked_id = ${them}::uuid) as blocked,
      ${friendLinkSql(me, them)} as friendly,
      exists (select 1 from invites where for_user_id is not null and ((created_by = ${me}::uuid and for_user_id = ${them}::uuid)
                                                                   or (created_by = ${them}::uuid and for_user_id = ${me}::uuid))) as invited,
      (select count(*)::int from user_blocks where blocker_id = ${me}::uuid) as count`));
  return f;
}

/** PUT /blocks/:userId. True when a block was made, false when it was already there. */
export async function blockPerson(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta): Promise<boolean> {
  if (actor.type !== "user") throw new HttpError(403, "Agents can't use this route");
  const them = canonId(rawId);
  if (!isUuid(them)) throw nobody();
  if (them === actor.id) throw new HttpError(400, BLOCK_SENTENCES.self);
  const out = await ctx.db.transaction(async (tx) => {
    await lockPair(tx, actor.id, them);
    const f = await linkFacts(tx, actor.id, them);
    // A link: a shared group room, a DM, a DM request, a friendship or friend request (FRIENDS), a person-locked room
    // invite either way (PEOPLE, ship 39: someone who invited me from the directory can be blocked).
    if (!f.known || !(f.shares || f.dm_room || f.asked || f.friendly || f.invited)) throw nobody();
    if (f.blocked) return { made: false, touched: [] };
    if (f.count >= MAX_BLOCKS) throw new HttpError(409, BLOCK_SENTENCES.full);
    // LOCK ORDER (core/common.ts, "blocks and DM requests"): the DM's room row FOR UPDATE, so a post, edit or reaction
    // holding its KEY SHARE finishes first, and one that starts after reads the block in its own transaction.
    if (f.dm_room) await tx.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, f.dm_room)).for("update");
    const at = stamp(ctx); // the block, the requests' answers: one time
    await tx.insert(userBlocks).values({ blockerId: actor.id, blockedId: them, createdAt: at }).onConflictDoNothing();
    const theirs = await tx.update(dmRequests).set({ state: "declined", answeredAt: at })
      .where(and(eq(dmRequests.fromUserId, them), eq(dmRequests.toUserId, actor.id), eq(dmRequests.state, "open")))
      .returning({ id: dmRequests.id });
    const mine = await tx.update(dmRequests).set({ state: "cancelled", answeredAt: at })
      .where(and(eq(dmRequests.fromUserId, actor.id), eq(dmRequests.toUserId, them), eq(dmRequests.state, "open")))
      .returning({ id: dmRequests.id });
    for (const r of [...theirs, ...mine]) {
      await tx.delete(notifications).where(sql`${notifications.kind} = 'dm.request' and ${notifications.payload}->>'requestId' = ${r.id}`);
    }
    const touched = await endFriendsForBlock(tx, ctx, actor.id, them); // FRIENDS: friendships, requests, their bell rows
    // PEOPLE x FRIENDS (2026-12-06, ship 39): every open person-locked room invite between the two, either way, is revoked
    // (the code then answers as expired, and its room.invite row reads closed). Agents never send one.
    await tx.update(invites).set({ revokedAt: at, revokedBy: actor.id }).where(and(
      isNull(invites.revokedAt), isNull(invites.declinedAt),
      or(and(eq(invites.createdBy, actor.id), eq(invites.forUserId, them)), and(eq(invites.createdBy, them), eq(invites.forUserId, actor.id))),
    ));
    await audit(tx, ctx, actor, "block.add", meta, undefined, `user:${them}`);
    return { made: true, touched };
  });
  if (out.made) blocksChanged(); // B-07: live/hub.ts reads the DM's block again on the next typing frame
  await announceFriends(ctx, [{ to: actor, with: { type: "user", id: them } }, ...out.touched]);
  return out.made;
}

/** DELETE /blocks/:userId: the row only (no request comes back). Again, or for an id never blocked: 204, nothing written. */
export async function unblockPerson(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta): Promise<boolean> {
  if (actor.type !== "user") throw new HttpError(403, "Agents can't use this route");
  const them = canonId(rawId);
  if (!isUuid(them)) return false;
  const removed = await ctx.db.transaction(async (tx) => {
    const gone = await tx.delete(userBlocks)
      .where(and(eq(userBlocks.blockerId, actor.id), eq(userBlocks.blockedId, them)))
      .returning({ id: userBlocks.blockedId });
    if (!gone.length) return false;
    await audit(tx, ctx, actor, "block.remove", meta, undefined, `user:${them}`);
    return true;
  });
  if (removed) blocksChanged(); // B-07: as blockPerson
  return removed;
}

/** GET /blocks: mine, newest first. */
export async function listBlocks(ctx: Ctx, actor: Actor): Promise<BlocksList> {
  if (actor.type !== "user") return { blocks: [] };
  const rows = await ctx.db
    .select({ id: users.id, name: users.displayName, avatar: users.avatar, at: userBlocks.createdAt })
    .from(userBlocks)
    .innerJoin(users, eq(users.id, userBlocks.blockedId))
    .where(eq(userBlocks.blockerId, actor.id))
    .orderBy(desc(userBlocks.createdAt), desc(userBlocks.blockedId))
    .limit(MAX_BLOCKS);
  return {
    blocks: rows.map((r) => {
      const avatar = sharedAvatar(r.avatar);
      return { user: { id: r.id, name: r.name, ...(avatar ? { avatar } : {}) }, at: r.at.toISOString() };
    }),
  };
}
