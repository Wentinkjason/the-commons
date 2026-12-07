// S4 direct messages: open (find or create) the one DM room between two members.
// WHY: PHASE1-SPEC S4 decided a DM is just a private room with exactly two members and settings.dm = true, so every
// chat path (messages, replies, reactions, typing, unread, mentions, live events) works on it unchanged. This file
// only owns "which room is the DM for this pair" and who may open one; reads (dmWith, live name) are withDmPeers in
// rooms/service.ts, and the DM gates (no invite / no leave / no role change) sit in the existing rooms functions.
// Works when: dms/dms.test.ts passes (same pair -> same room from either side, a simultaneous open -> one room,
// self 400, stranger/unknown 404). Stale when: DMs get more than two people, agents may open DMs themselves
// (rooms.created_by references users), or "share a room first" stops being the rule for who may DM whom.
// Owner decisions 2026-12-04 (TG 37223) items 7 and 8 (outside review M8): who may open a DM now, in this order, inside
// one transaction that holds the pair's lock (blocks/pair.ts lockPair: a block, an accept or a decline for the same two
// people waits for it, and it for them), with every fact read again there (one statement, the same for every id):
//   1. a DM the pair already has opens (200), as before, block or no block (the blocked person reads it; posting there
//      is chat/service.ts's 403);
//   2. an unknown id: the stranger's 404 (DM_NOBODY);
//   3. my own request to them that hasn't lapsed (open, or declined: declining is quiet) answers 202 again, the same body
//      as when it was sent, BEFORE the block is looked at: a block reads like a decline for the request's life;
//   4. they blocked me: the stranger's 404, the same body after the same statements as an unknown id (the timing twin,
//      blocks/twins.test.ts);
//   5. they asked me (open or declined, not lapsed): my open is my yes; the DM is made and their request accepted (201);
//   6. we share a private group room (any visibility but public), or (FRIENDS, 2026-12-06, FRIENDS-SPEC question 4's
//      default) we are friends: the DM is made at once (201). Unfriending later leaves the DM as it is;
//   7. we share only a public room: a request (202 DmRequested; dms/requests.ts): one row a pair, a `dm.request`
//      notification to them through addressMembers (so canNotify's block rule holds there too);
//   7b. PEOPLE (2026-12-06): we share no room, but their page is open to everyone (so they're in my PEOPLE directory):
//      a request, the same as 7. Someone whose page is "people I share a room with" stays the stranger's 404;
//   8. anything else: the stranger's 404.
// A new DM or a new request counts against the opener's PERSON_LIMITS.newDmsPerHour (decision 9, core/limits.ts
// reservePersonWrite), taken where it is made; re-opening, asking again while it waits and every 404 never meet it.
// What makes it stale (beyond the above): DMs with agents (an agent friend's "direct line" is not built: rooms.created_by
// is a person, and a DM's rules here are two people's).
import { eq, sql } from "drizzle-orm";
import { BLOCK_SENTENCES, DM_REQUEST_LAPSE_DAYS, type Actor, type DmRequested, type Room } from "@commons/shared";
import type { Db } from "../db/index.js";
import { dmRequests, notifications, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, isUuid, keyOf, memberView, publish, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { nowOf, stamp } from "../core/clock.js";
import { reservePersonWrite, type Slot } from "../core/limits.js";
import { getRoom } from "../rooms/service.js";
import { lockPair } from "../blocks/pair.js";
import { addressMembers } from "../notifications/write.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";

/** Same answer for "no such user" and "you share no room with them": a stranger can't probe which ids exist. */
export const DM_NOBODY = "There's no one with that id you can message";
export const DM_SELF = "You can't message yourself";
/** Decision 7: a post, an edit or a new reaction in a DM whose other person blocked me (chat/service.ts). */
export const DM_BLOCKED = BLOCK_SENTENCES.dmRefused;
/** rooms.name is NOT NULL, but a DM's name is never read from here: reads show the other person's current name. */
const DM_STORED_NAME = "direct message";
/** Both members get this role: members can post, reply, react and delete their own messages, and can't moderate. */
export const DM_ROLE = "member" as const;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** The pair's identity, order-free: rooms.dm_key carries it under a unique index (migration 0002). */
export const dmKeyOf = (a: Actor, b: Actor) => [keyOf(a), keyOf(b)].sort().join("|");

export async function findDm(db: Db | Tx, dmKey: string): Promise<string | null> {
  const [row] = await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.dmKey, dmKey)).limit(1);
  return row?.id ?? null;
}

/** When a request sent at `ms` (or earlier) has lapsed, read on the app clock. */
export const lapseCutoff = (ctx: Pick<Ctx, "now">) => new Date(nowOf(ctx).getTime() - DM_REQUEST_LAPSE_DAYS * DAY_MS);

const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);

interface PairFacts {
  known: boolean;
  private_room: boolean;
  public_room: boolean;
  friends: boolean;
  open_page: boolean;
  blocked: boolean;
  mine_id: string | null;
  mine_state: string | null;
  mine_at: string | null;
  mine_live: boolean | null;
  theirs_id: string | null;
  theirs_state: string | null;
  theirs_live: boolean | null;
}

/**
 * "Does this person exist", as one real row read for ANY id (library/notes.ts rowAtOrAfter's way, 2026-12-04): the users
 * row at or after the id in its index, else the first one, compared in SQL. A plain `exists` is an index miss for an
 * unknown id and a hit plus a heap fetch for a real one: measurably slower on PGlite (about 40 us), which is what a
 * timing probe would read.
 */
export const knownSql = (them: string) => sql`coalesce((select u.id = ${them}::uuid from (
    (select id from users where id >= ${them}::uuid order by id limit 1)
    union all (select id from users order by id limit 1)) u limit 1), false)`;

/**
 * PEOPLE (2026-12-06): "is this person's page open to everyone", read the way knownSql reads (the row at or after the id,
 * else the first one), so an unknown id and a real one cost the same.
 */
export const openPageSql = (them: string) => sql`coalesce((select u.id = ${them}::uuid and u.profile_visibility = 'everyone' from (
    (select id, profile_visibility from users where id >= ${them}::uuid order by id limit 1)
    union all (select id, profile_visibility from users order by id limit 1)) u limit 1), false)`;

/**
 * "Has `blocker` blocked `blocked`", read the same way (the row at or after the pair in the primary key, else the first):
 * a re-ask while blocked and one while not cost the same, so a block can't be timed behind the "request sent" answer.
 */
export const blockedSql = (blocker: string, blocked: string) => sql`coalesce((select b.blocker_id = ${blocker}::uuid and b.blocked_id = ${blocked}::uuid from (
    (select blocker_id, blocked_id from user_blocks where (blocker_id, blocked_id) >= (${blocker}::uuid, ${blocked}::uuid)
      order by blocker_id, blocked_id limit 1)
    union all (select blocker_id, blocked_id from user_blocks order by blocker_id, blocked_id limit 1)) b limit 1), false)`;

/**
 * Everything openDm decides on, in ONE statement, the same statement for every id (an unknown one, a stranger, someone
 * who blocked me): the timing twin needs the reads not to depend on who the id names. `known` and `blocked` read one
 * real row whatever the id (knownSql, blockedSql).
 */
async function pairFacts(tx: Tx, me: string, them: string, cutoff: Date): Promise<PairFacts> {
  const shared = (pub: boolean) => sql`exists (
    select 1 from room_members x
    join room_members y on y.room_id = x.room_id and y.member_type = 'user' and y.member_id = ${them}::uuid
    join rooms r on r.id = x.room_id and r.deleted_at is null and coalesce(r.settings->'dm' = 'true'::jsonb, false) = false
      and ${pub ? sql`r.visibility = 'public'` : sql`r.visibility <> 'public'`}
    where x.member_type = 'user' and x.member_id = ${me}::uuid)`;
  const cut = sql`${cutoff.toISOString()}::timestamptz`;
  const [f] = rowsOf<PairFacts>(await tx.execute(sql`
    select
      ${knownSql(them)} as known,
      ${shared(false)} as private_room,
      ${shared(true)} as public_room,
      exists (select 1 from friendships where a_type = 'user' and b_type = 'user'
        and a_id = least(${me}::uuid, ${them}::uuid) and b_id = greatest(${me}::uuid, ${them}::uuid)) as friends,
      ${openPageSql(them)} as open_page,
      ${blockedSql(them, me)} as blocked,
      m.id as mine_id, m.state as mine_state, m.created_at as mine_at, m.created_at > ${cut} as mine_live,
      t.id as theirs_id, t.state as theirs_state, t.created_at > ${cut} as theirs_live
    from (select 1) one
    left join dm_requests m on m.from_user_id = ${me}::uuid and m.to_user_id = ${them}::uuid
    left join dm_requests t on t.from_user_id = ${them}::uuid and t.to_user_id = ${me}::uuid`));
  return f;
}

/** A request that still waits for an answer, or was declined (which the asker reads as waiting), and hasn't lapsed. */
const waiting = (state: string | null, live: boolean | null) => (state === "open" || state === "declined") && live === true;

/**
 * The DM's rows: the room (created_by `opener`), both members at one joined time, ON CONFLICT (dm_key) DO NOTHING (a
 * second API process that made it a moment ago wins; then null). Inside the caller's transaction, under the pair lock.
 */
export async function insertDm(
  tx: Tx, ctx: Ctx, opener: Actor, other: Actor, dmKey: string,
): Promise<{ roomId: string; members: (typeof roomMembers.$inferSelect)[] } | null> {
  const [room] = await tx
    .insert(rooms)
    .values({ name: DM_STORED_NAME, visibility: "private", createdBy: opener.id, settings: { dm: true }, dmKey, createdAt: stamp(ctx) })
    .onConflictDoNothing({ target: rooms.dmKey })
    .returning({ id: rooms.id });
  if (!room) return null;
  const joined = stamp(ctx); // one time for both, as the column default gave them
  const members = await tx
    .insert(roomMembers)
    .values([
      { roomId: room.id, memberType: other.type, memberId: other.id, role: DM_ROLE, joinedAt: joined },
      { roomId: room.id, memberType: opener.type, memberId: opener.id, role: DM_ROLE, joinedAt: joined },
    ])
    .returning();
  return { roomId: room.id, members };
}

/**
 * member.joined for both, after commit, built from the inserted rows (stored ids, never the request's spelling).
 * `joins` (live/bus.ts) puts BOTH members' open sockets in the room before the first event goes out, so each person
 * hears both joins once (test crew run 1, bug 21: the opener used to miss the other person's), and the other person's
 * screen learns about the DM and streams it without a reload.
 */
export async function announceDm(ctx: Ctx, roomId: string, members: (typeof roomMembers.$inferSelect)[]): Promise<void> {
  const at = nowOf(ctx).toISOString();
  const joins = members.map((m) => keyOf({ type: m.memberType, id: m.memberId }));
  for (const m of members) {
    await publish(ctx, { event: "member.joined", roomId, data: await memberView(ctx.db, m), at, joins });
  }
}

/** A dm.request notice is settled (its request answered): unread rows of it leave the unread count. */
export async function settleRequestNotices(tx: Tx, at: ReturnType<typeof stamp>, requestId: string): Promise<void> {
  await tx.update(notifications).set({ readAt: at })
    .where(sql`${notifications.kind} = 'dm.request' and ${notifications.readAt} is null and ${notifications.payload}->>'requestId' = ${requestId}`);
}

export type OpenDmResult =
  | { room: Room; created: boolean; requested?: undefined }
  | { room?: undefined; created: false; requested: DmRequested };

type Decided =
  | { kind: "existing"; roomId: string }
  | { kind: "created"; roomId: string; members: (typeof roomMembers.$inferSelect)[] }
  | { kind: "requested"; requested: DmRequested; notices: NotificationRow[] };

/**
 * The DM between `actor` and `target`, or a request for one (see the header for the order of the rules). Uniqueness is
 * the database's job as well as the lock's: the room insert is ON CONFLICT (dm_key) DO NOTHING, so when a second process
 * races, the loser inserts nothing and returns the winner's room.
 */
export async function openDm(ctx: Ctx, actor: Actor, target: Actor, meta: RequestMeta): Promise<OpenDmResult> {
  if (actor.type !== "user") throw new HttpError(403, "Only people can open direct messages for now"); // rooms.created_by -> users
  if (!isUuid(target.id) || (target.type !== "user" && target.type !== "agent")) throw new HttpError(404, DM_NOBODY);
  // Canonical case before the self check and the pair key: Postgres matches uuids in any letter case, but dm_key is
  // text, so "B-ID" and "b-id" would otherwise be two pairs (a second DM per pair, and a 500 on my own id uppercased).
  target = { type: target.type, id: target.id.toLowerCase() };
  if (keyOf(actor) === keyOf(target)) throw new HttpError(400, DM_SELF);

  const dmKey = dmKeyOf(actor, target);
  const existing = await findDm(ctx.db, dmKey);
  if (existing) return { room: await getRoom(ctx, actor, existing), created: false };
  if (target.type !== "user") throw new HttpError(404, DM_NOBODY); // no DMs with agents (the route sends people only)

  // Decision 9: only a new DM or a new request counts, taken right where it is made (inside the transaction, so a re-open,
  // a re-ask while it waits and every 404 never meet the limit); a write that then fails gives it back.
  let slot: Slot | undefined;
  const me = actor.id;
  const them = target.id;
  const decided: Decided = await ctx.db.transaction(async (tx): Promise<Decided> => {
    await lockPair(tx, me, them);
    // A second process (or the other person) may have made it since the read above: under the lock, look again.
    const again = await findDm(tx, dmKey);
    if (again) return { kind: "existing", roomId: again };
    const f = await pairFacts(tx, me, them, lapseCutoff(ctx));
    if (!f.known) throw new HttpError(404, DM_NOBODY);
    if (f.mine_id && waiting(f.mine_state, f.mine_live)) {
      return { kind: "requested", requested: requestedBody(them, f.mine_at!), notices: [] };
    }
    if (f.blocked) throw new HttpError(404, DM_NOBODY);
    const theirs = f.theirs_id && waiting(f.theirs_state, f.theirs_live) ? f.theirs_id : null;
    if (theirs || f.private_room || f.friends) {
      slot = reservePersonWrite(ctx, actor, "dms");
      const made = await insertDm(tx, ctx, actor, target, dmKey);
      if (!made) {
        refund(slot); // the other process made it: nothing new of mine
        const winner = await findDm(tx, dmKey);
        if (!winner) throw new HttpError(409, "Couldn't open that conversation, try again"); // the winner rolled back
        return { kind: "existing", roomId: winner };
      }
      if (theirs) {
        const at = stamp(ctx); // the request's answer and its notice's read time: one stamp
        await tx.update(dmRequests).set({ state: "accepted", answeredAt: at }).where(eq(dmRequests.id, theirs));
        await settleRequestNotices(tx, at, theirs);
      }
      await audit(tx, ctx, actor, "dm.open", meta, made.roomId, keyOf(target));
      return { kind: "created", ...made };
    }
    // PEOPLE (2026-12-06): someone found in the directory with no room shared (their page is open to everyone) gets a
    // request too, never a DM at once: the directory's MESSAGE is a knock, and they answer it.
    if (!f.public_room && !f.open_page) throw new HttpError(404, DM_NOBODY);
    // Decision 8: we share only a public room. One row a pair: a lapsed, withdrawn or old answered one opens again.
    slot = reservePersonWrite(ctx, actor, "dms");
    const at = stamp(ctx);
    const [req] = await tx.insert(dmRequests)
      .values({ fromUserId: me, toUserId: them, state: "open", createdAt: at })
      .onConflictDoUpdate({ target: [dmRequests.fromUserId, dmRequests.toUserId], set: { state: "open", createdAt: at, answeredAt: null } })
      .returning({ id: dmRequests.id, createdAt: dmRequests.createdAt });
    // An old notice of this row (a request that lapsed and is asked again) goes: one row a request in their bell.
    await tx.delete(notifications).where(sql`${notifications.kind} = 'dm.request' and ${notifications.payload}->>'requestId' = ${req.id}`);
    const { created } = await addressMembers(tx, ctx, actor, [target], { kind: "dm.request", payload: { requestId: req.id } });
    await audit(tx, ctx, actor, "dm.request", meta, undefined, keyOf(target));
    return { kind: "requested", requested: requestedBody(them, req.createdAt), notices: created };
  }).catch((err: unknown) => {
    if (slot) slot.failed(err);
    throw err;
  });

  if (decided.kind === "requested") {
    await publishCreated(ctx, decided.notices);
    return { created: false, requested: decided.requested };
  }
  if (decided.kind === "created") await announceDm(ctx, decided.roomId, decided.members);
  return { room: await getRoom(ctx, actor, decided.roomId), created: decided.kind === "created" };
}

/** Give a slot back without throwing (Slot.failed refunds, then rethrows what it is handed). */
export function refund(slot: { failed: (e: unknown) => never }): void {
  try { slot.failed(REFUNDED); } catch (e) { if (e !== REFUNDED) throw e; }
}
const REFUNDED = Symbol("refunded");

function requestedBody(userId: string, at: Date | string): DmRequested {
  return { requested: true, userId, requestedAt: new Date(at).toISOString() };
}
