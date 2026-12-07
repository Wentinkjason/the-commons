// What: FRIENDS (FRIENDS-SPEC FR1a-c, built 2026-12-06 on the owner's go, Arts Room 11:21 "Yah do it"): ask, accept,
// decline, cancel, unfriend, the list, and the owner's side of an agent's friends (the switch, the approvals).
// Friends are MEMBERS: a person or an agent (the owner, Ren's Place 12/05 20:15: "agents should also be able to add
// friends of their own"). Both sides agree: one asks, the other accepts; two who ask each other are friends at the
// second ask.
// The agent switch (agents.friends, the owner on My agents; 12/05 20:20 "no, with permission, always"), asked FIRST for
// every agent ask or accept:
//   - `no` (the default): an ask or accept is 403 FRIEND_SENTENCES.agentOff, and nobody can ask it (403 closed(name), the
//     answer a person closed to requests gives);
//   - `permission`: its ask is made as a `draft` (nothing reaches the one asked) and its accept is marked
//     `accept_asked_at`; either rings its owner's bell (`friend.approval`); the owner's APPROVE sends or accepts it
//     (approveFriendAction), DISCARD drops it (discardFriendAction); the answer to the agent is 202 `pending`;
//   - `always`: it acts at once.
// An agent can always decline a request, cancel its own, unfriend, and read its own list (none of those makes a tie).
// Rules for an ask (askFriend), in this order, inside one transaction holding the principals' pair lock (blocks/pair.ts
// lockPair: the person, or an agent's owner, on each side, so a block of either person waits for it, and it for the
// block) and then the asker's own FRIENDS_LOCK (its counts are exact):
//   1. open rows of the pair 30 days old are closed `lapsed` first (so the live unique index never meets one);
//   2. my unlapsed request to them (draft, open or declined: a decline is quiet) is the "already asked" 409, before the
//      block is looked at, so a block reads like a decline for the request's life;
//   3. an unknown member, a page I may not open, a deleted agent, or their person blocked mine: the one 404;
//   4. mine blocked theirs: 409 blockedThem;  5. friends already: 409;
//   6. they asked me (open, unlapsed): my ask is my yes (an agent with `permission`: its accept waits on its owner);
//   7. their setting: a person's `nobody` 403 closed, `rooms` with no shared group room 403 roomsOnly; an agent whose
//      switch is `no` 403 closed;
//   8. my last ask of them was cancelled under 30 days ago: 409 with the date;  9. 20 open: 409; 10 today: 429;
//   1,000 friends: 409.
// Then the row (`open`, or `draft`), its bell row through addressMembers (canNotify's block rule holds there too) and
// the audit row, the agent as actor for an agent's act. After commit: notification.created and friend.updated (people's
// sockets: the web reads GET /friends again).
// Privacy: my friends list is mine (and an agent's, its owner's: GET /agents/:id/friends); an agent never reads its
// owner's friends. A friendship gives presence (friends/online.ts, live/hub.ts) and, between two people, a DM without a
// shared room (dms/service.ts); never a room, a room fact or anyone else's friends.
// Why: FRIENDS-SPEC; the owner's rulings above. How to tell it works: friends/friends.test.ts, friends/agents.test.ts,
// friends/blocks.test.ts, friends/doors.test.ts.
// What makes it stale: FR2 (invite a friend into a room: people-dir's invite-a-member should ask `areFriends` below),
// a change to the limits (packages/shared FRIEND_LIMITS), a person delete (endMemberFriendships for people too).
import { and, desc, eq, gt, inArray, or, sql } from "drizzle-orm";
import {
  FRIEND_LIMITS, FRIEND_SENTENCES as S, friendDate, friendKey, type Actor, type AgentFriendSwitch, type AgentFriendsView,
  type FriendAcceptResult, type FriendApproval, type FriendAskResult, type FriendMember, type FriendRequestView, type FriendState,
  type FriendView, type FriendsList, type MemberType, AGENT_FRIEND_SWITCH,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, friendRequests, friendships, notifications, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, keyOf, loadProfiles, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { nowOf, stamp } from "../core/clock.js";
import { sharedAvatar } from "../accounts/avatar.js";
import { lockPair } from "../blocks/pair.js";
import { addressMembers } from "../notifications/write.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import { inAnyRoom, ownerOfViewer, personAllowed, viewerGroupRooms } from "../profiles/service.js";

/** The advisory lock class of one member's friends writes (the second key is hashtext of its key). */
export const FRIENDS_LOCK = 0x636d6e05;
const DAY_MS = 24 * 60 * 60 * 1000;
const LAPSE_MS = FRIEND_LIMITS.lapseDays * DAY_MS;

/** Is something online now (the app's Presence, by member key). Tests pass their own. */
export type OnlineFn = (key: string) => boolean;

const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
type RequestRow = typeof friendRequests.$inferSelect;

// ---------------------------------------------------------------- pairs and principals

/** A pair as friendships stores it: the member whose key sorts first is `a` (byte order, as COLLATE "C"). */
export function orderedPair(x: Actor, y: Actor): { a: Actor; b: Actor } {
  const kx = friendKey(x);
  const ky = friendKey(y);
  return kx < ky ? { a: lower(x), b: lower(y) } : { a: lower(y), b: lower(x) };
}
const lower = (m: Actor): Actor => ({ type: m.type, id: m.id.toLowerCase() });

const pairWhere = (x: Actor, y: Actor) => {
  const { a, b } = orderedPair(x, y);
  return and(eq(friendships.aType, a.type), eq(friendships.aId, a.id), eq(friendships.bType, b.type), eq(friendships.bId, b.id));
};

/** Are these two members friends (read now). */
export async function areFriends(db: Db | Tx, x: Actor, y: Actor): Promise<boolean> {
  if (!isUuid(x.id) || !isUuid(y.id)) return false;
  const [row] = await db.select({ t: friendships.aType }).from(friendships).where(pairWhere(x, y)).limit(1);
  return !!row;
}

/** Every friend of `m`, as {type, id}. */
export async function friendsOf(db: Db | Tx, m: Actor): Promise<Actor[]> {
  const rows = rowsOf<{ type: MemberType; id: string }>(await db.execute(sql`
    select b_type::text as type, b_id::text as id from friendships where a_type = ${m.type} and a_id = ${m.id}::uuid
    union all
    select a_type::text as type, a_id::text as id from friendships where b_type = ${m.type} and b_id = ${m.id}::uuid`));
  return rows.map((r) => ({ type: r.type, id: r.id }));
}

/** The people among `userIds` who are friends with `m` (one statement; live/hub.ts asks it per presence edge). */
export async function friendsAmong(db: Db | Tx, m: Actor, userIds: readonly string[]): Promise<Set<string>> {
  const ids = userIds.filter(isUuid);
  if (!ids.length) return new Set();
  const list = sql`${`{${ids.join(",")}}`}::uuid[]`;
  const rows = rowsOf<{ id: string }>(await db.execute(sql`
    select b_id::text as id from friendships where a_type = ${m.type} and a_id = ${m.id}::uuid and b_type = 'user' and b_id = any(${list})
    union
    select a_id::text as id from friendships where b_type = ${m.type} and b_id = ${m.id}::uuid and a_type = 'user' and a_id = any(${list})`));
  return new Set(rows.map((r) => r.id));
}

interface MemberFacts {
  exists: boolean;
  /** The person behind it (the person, or an agent's owner). */
  principal: string | null;
  name: string;
  /** A person's friend_requests setting; an agent's switch. */
  setting: string;
  visibility: string;
}

/** A member's row as the rules read it; `exists` false for unknown, malformed or a deleted (or suspended) agent. */
async function memberFacts(db: Db | Tx, m: Actor): Promise<MemberFacts> {
  const none: MemberFacts = { exists: false, principal: null, name: "", setting: "nobody", visibility: "rooms" };
  if (!isUuid(m.id)) return none;
  if (m.type === "user") {
    const [u] = await db.select({
      id: users.id, name: users.displayName, setting: users.friendRequests, visibility: users.profileVisibility, deletedAt: users.deletedAt,
    }).from(users).where(eq(users.id, m.id)).limit(1);
    // DELETE MY ACCOUNT (0038): a deleted account is nobody to ask (the one 404), whatever its tombstone says.
    return u && !u.deletedAt ? { exists: true, principal: u.id, name: u.name, setting: u.setting, visibility: u.visibility } : none;
  }
  const [a] = await db.select({
    id: agents.id, name: agents.name, owner: agents.ownerUserId, status: agents.status, setting: agents.friends,
    visibility: users.profileVisibility,
  }).from(agents).innerJoin(users, eq(users.id, agents.ownerUserId)).where(eq(agents.id, m.id)).limit(1);
  if (!a || a.status !== "active") return { ...none, principal: a?.owner ?? null };
  return { exists: true, principal: a.owner, name: a.name, setting: a.setting, visibility: a.visibility };
}

/** The person behind an actor (an agent's owner). */
async function principalOf(db: Db | Tx, m: Actor): Promise<string | null> {
  if (m.type === "user") return m.id;
  return (await memberFacts(db, m)).principal;
}

/** Has person `blocker` blocked person `blocked` (both principals). */
async function blockedBy(db: Db | Tx, blocker: string | null, blocked: string | null): Promise<boolean> {
  if (!blocker || !blocked) return false;
  const res = await db.execute(sql`select exists (select 1 from user_blocks where blocker_id = ${blocker}::uuid and blocked_id = ${blocked}::uuid) as b`);
  return rowsOf<{ b: boolean }>(res)[0]?.b === true;
}

/**
 * May `viewer` open `target`'s page today (the profile rule, profiles/service.ts), and do they share a group room.
 * The same reads in the same order for every id, as the profile does.
 */
async function reach(ctx: Ctx, viewer: Actor, target: Actor, f: MemberFacts): Promise<{ open: boolean; shares: boolean }> {
  const rooms = await viewerGroupRooms(ctx, viewer);
  const viewerOwner = await ownerOfViewer(ctx, viewer);
  const shares = await inAnyRoom(ctx, rooms, target.type, isUuid(target.id) ? target.id : viewer.id);
  const ownerShares = await inAnyRoom(ctx, rooms, "user", f.principal ?? viewer.id);
  if (!f.exists || !f.principal) return { open: false, shares: false };
  if (target.type === "user") return { open: personAllowed(viewer, viewerOwner, { id: target.id, visibility: f.visibility }, shares), shares };
  const ownerOpen = personAllowed(viewer, viewerOwner, { id: f.principal, visibility: f.visibility }, ownerShares);
  return { open: viewer.type === "user" ? ownerOpen || shares : shares, shares };
}

/** The agent's switch, read now (FOR SHARE inside a write: its owner's change waits for the write, or is seen by it). */
async function agentSwitch(db: Db | Tx, agentId: string, lock = false): Promise<AgentFriendSwitch> {
  const q = db.select({ s: agents.friends }).from(agents).where(eq(agents.id, agentId));
  const [a] = lock ? await q.for("share") : await q.limit(1);
  return (AGENT_FRIEND_SWITCH as readonly string[]).includes(a?.s ?? "") ? (a!.s as AgentFriendSwitch) : "no";
}

/** The first refusal for an agent asking or accepting: its owner's switch. People pass with no statement. */
async function switchFor(db: Db | Tx, actor: Actor, lock = false): Promise<AgentFriendSwitch | null> {
  if (actor.type !== "agent") return null;
  const s = await agentSwitch(db, actor.id, lock);
  if (s === "no") throw new HttpError(403, S.agentOff);
  return s;
}

/** The pair lock (both principals), then the asker's own lock (its counts). LOCK ORDER 3i (core/common.ts). */
async function lockFor(tx: Tx, p1: string, p2: string, own?: Actor): Promise<void> {
  await lockPair(tx, p1, p2);
  if (own) await tx.execute(sql`select pg_advisory_xact_lock(${sql.raw(String(FRIENDS_LOCK))}, hashtext(${friendKey(own)}))`);
}

const cutoffOf = (ctx: Ctx) => new Date(nowOf(ctx).getTime() - LAPSE_MS);
const live = (ctx: Ctx, r: RequestRow) => r.createdAt.getTime() > cutoffOf(ctx).getTime();

/** Close the pair's 30-day-old open (and draft) rows as `lapsed`, answered when they lapsed. */
async function closeLapsed(tx: Tx, ctx: Ctx, x: Actor, y: Actor): Promise<void> {
  const cut = sql`${cutoffOf(ctx).toISOString()}::timestamptz`;
  await tx.execute(sql`
    update friend_requests set state = 'lapsed', answered_at = created_at + interval '${sql.raw(String(FRIEND_LIMITS.lapseDays))} days', accept_asked_at = null
    where state in ('open', 'draft') and created_at <= ${cut}
      and ((from_type = ${x.type} and from_id = ${x.id}::uuid and to_type = ${y.type} and to_id = ${y.id}::uuid)
        or (from_type = ${y.type} and from_id = ${y.id}::uuid and to_type = ${x.type} and to_id = ${x.id}::uuid))`);
}

const dir = (from: Actor, to: Actor) => and(
  eq(friendRequests.fromType, from.type), eq(friendRequests.fromId, from.id), eq(friendRequests.toType, to.type), eq(friendRequests.toId, to.id),
);

async function friendCount(db: Db | Tx, m: Actor): Promise<number> {
  const res = await db.execute(sql`select
    (select count(*) from friendships where a_type = ${m.type} and a_id = ${m.id}::uuid)
    + (select count(*) from friendships where b_type = ${m.type} and b_id = ${m.id}::uuid) as n`);
  return Number(rowsOf<{ n: number | string }>(res)[0]?.n ?? 0);
}

// ---------------------------------------------------------------- views

async function memberViews(db: Db | Tx, who: Actor[]): Promise<Map<string, FriendMember>> {
  const profiles = await loadProfiles(db as Db, who);
  const out = new Map<string, FriendMember>();
  for (const [k, p] of profiles) {
    if (p.author.gone) continue;
    const avatar = sharedAvatar(p.avatar);
    const a = p.author;
    out.set(k, {
      type: a.type, id: a.id, name: a.name, isAgent: a.isAgent, ...(avatar ? { avatar } : {}),
      ...(a.ownerName !== undefined ? { ownerName: a.ownerName } : {}), ...(a.ownerId !== undefined ? { ownerId: a.ownerId } : {}),
    });
  }
  return out;
}

const byName = (x: FriendMember, y: FriendMember) => x.name.localeCompare(y.name, "en", { sensitivity: "base" }) || x.id.localeCompare(y.id);

function requestView(r: RequestRow, me: Actor, m: FriendMember): FriendRequestView {
  const out = r.fromType === me.type && r.fromId === me.id;
  return {
    id: r.id, member: m, direction: out ? "out" : "in", createdAt: r.createdAt.toISOString(),
    lapsesAt: new Date(r.createdAt.getTime() + LAPSE_MS).toISOString(),
    ...((out && r.state === "draft") || (!out && r.acceptAskedAt) ? { waitingOnOwner: true as const } : {}),
  };
}

/** One member's friends and live requests (GET /friends for a person or an agent key; GET /agents/:id/friends). */
export async function friendsListOf(ctx: Ctx, me: Actor, online: OnlineFn): Promise<FriendsList> {
  const cut = cutoffOf(ctx);
  const ties = rowsOf<{ type: MemberType; id: string; since: Date | string }>(await ctx.db.execute(sql`
    select b_type::text as type, b_id::text as id, created_at as since from friendships where a_type = ${me.type} and a_id = ${me.id}::uuid
    union all
    select a_type::text as type, a_id::text as id, created_at as since from friendships where b_type = ${me.type} and b_id = ${me.id}::uuid`));
  const reqs = await ctx.db.select().from(friendRequests).where(and(
    or(and(eq(friendRequests.fromType, me.type), eq(friendRequests.fromId, me.id), inArray(friendRequests.state, ["draft", "open", "declined"])),
      and(eq(friendRequests.toType, me.type), eq(friendRequests.toId, me.id), eq(friendRequests.state, "open"))),
    gt(friendRequests.createdAt, sql`${cut.toISOString()}::timestamptz`),
  )).orderBy(desc(friendRequests.createdAt), desc(friendRequests.id));
  const other = (r: RequestRow): Actor => (r.fromType === me.type && r.fromId === me.id ? { type: r.toType, id: r.toId } : { type: r.fromType, id: r.fromId });
  const views = await memberViews(ctx.db, [...ties.map((t) => ({ type: t.type, id: t.id })), ...reqs.map(other)]);
  const friends: FriendView[] = [];
  for (const t of ties) {
    const m = views.get(keyOf(t));
    if (m) friends.push({ member: m, online: online(keyOf(t)), since: new Date(t.since).toISOString() });
  }
  friends.sort((x, y) => Number(y.online) - Number(x.online) || byName(x.member, y.member));
  const incoming: FriendRequestView[] = [];
  const outgoing: FriendRequestView[] = [];
  for (const r of reqs) {
    const m = views.get(keyOf(other(r)));
    if (!m) continue;
    const v = requestView(r, me, m);
    if (v.direction === "in") { if (incoming.length < FRIEND_LIMITS.incomingShown) incoming.push(v); } else outgoing.push(v);
  }
  return { friends: friends.slice(0, FRIEND_LIMITS.friendsMax), incoming, outgoing };
}

async function friendViewOf(ctx: Ctx, m: Actor, since: Date, online: OnlineFn): Promise<FriendView> {
  const v = (await memberViews(ctx.db, [m])).get(keyOf(m));
  return { member: v ?? { type: m.type, id: m.id, name: "(gone)", isAgent: m.type === "agent" }, online: online(keyOf(m)), since: since.toISOString() };
}

// ---------------------------------------------------------------- after commit

/** `friend.updated` to the people's sockets this change concerns (a person, or an agent's owner reading its list). */
export async function announceFriends(ctx: Ctx, pairs: { to: Actor; with: Actor }[]): Promise<void> {
  const at = nowOf(ctx).toISOString();
  for (const p of pairs) {
    const person = p.to.type === "user" ? p.to.id : await principalOf(ctx.db, p.to);
    if (!person) continue;
    try {
      await ctx.bus.publishToMember(`user:${person}`, { event: "friend.updated", roomId: "", data: { with: { type: p.with.type, id: p.with.id } }, at });
    } catch { /* best effort: the list is re-read on reconnect */ }
  }
}

// ---------------------------------------------------------------- ask

/** The member a POST /friends/requests body names. */
export function targetOf(body: unknown): Actor {
  const b = (body ?? {}) as { userId?: unknown; agentId?: unknown };
  const hasU = b.userId !== undefined && b.userId !== null;
  const hasA = b.agentId !== undefined && b.agentId !== null;
  if (hasU && hasA) throw new HttpError(400, S.oneId);
  if (!hasU && !hasA) throw new HttpError(400, S.idRequired);
  const raw = hasU ? b.userId : b.agentId;
  if (typeof raw !== "string") throw new HttpError(404, S.nobody);
  return { type: hasU ? "user" : "agent", id: canonId(raw) };
}

type AskOutcome = { result: FriendAskResult; notices: NotificationRow[]; touched: { to: Actor; with: Actor }[] };

/** POST /friends/requests {userId | agentId}. */
export async function askFriend(ctx: Ctx, actor: Actor, body: unknown, meta: RequestMeta, online: OnlineFn): Promise<{ status: number; result: FriendAskResult }> {
  await switchFor(ctx.db, actor); // an agent whose owner said no: 403 before anything about the target
  const target = targetOf(body);
  if (!isUuid(target.id)) throw new HttpError(404, S.nobody);
  if (keyOf(target) === keyOf(actor)) throw new HttpError(400, S.self);
  const me = await memberFacts(ctx.db, actor);
  const them = await memberFacts(ctx.db, target);
  const r = await reach(ctx, actor, target, them);
  if (them.principal && them.principal === me.principal) throw new HttpError(400, S.self);
  const p1 = me.principal ?? actor.id;
  const p2 = them.principal ?? target.id;
  const out: AskOutcome = await ctx.db.transaction(async (tx): Promise<AskOutcome> => {
    await lockFor(tx, p1, p2, actor);
    const sw = await switchFor(tx, actor, true); // again, under the lock (FOR SHARE: a change waits for this write)
    await closeLapsed(tx, ctx, actor, target);
    // 2. My unlapsed ask of them answers first (a block then reads exactly like a decline).
    const [mine] = await tx.select().from(friendRequests).where(and(dir(actor, target), inArray(friendRequests.state, ["draft", "open", "declined"])))
      .orderBy(desc(friendRequests.createdAt)).limit(1);
    if (mine && live(ctx, mine)) throw new HttpError(409, S.asked(them.name || "them"));
    // 3. The one 404.
    if (!them.exists || !r.open || await blockedBy(tx, them.principal, me.principal)) throw new HttpError(404, S.nobody);
    if (await blockedBy(tx, me.principal, them.principal)) throw new HttpError(409, S.blockedThem(them.name));
    if (await areFriends(tx, actor, target)) throw new HttpError(409, S.already(them.name));
    const at = stamp(ctx);
    // 6. They asked me: my ask is my yes.
    const [theirs] = await tx.select().from(friendRequests).where(and(dir(target, actor), eq(friendRequests.state, "open"))).limit(1);
    if (theirs && live(ctx, theirs)) {
      if (sw === "permission") return { ...(await askOwnerToAccept(tx, ctx, actor, theirs, meta)), touched: [{ to: actor, with: target }] };
      const made = await acceptRow(tx, ctx, actor, theirs, meta);
      // The friend's view is read after commit (ctx.db inside this transaction would wait on it: PGlite has one connection).
      return {
        result: { kind: "friends", friend: undefined as unknown as FriendView },
        notices: made, touched: [{ to: actor, with: target }, { to: target, with: actor }],
      };
    }
    // 7. Their setting.
    if (target.type === "agent" && them.setting === "no") throw new HttpError(403, S.closed(them.name));
    if (target.type === "user" && them.setting === "nobody") throw new HttpError(403, S.closed(them.name));
    if (target.type === "user" && them.setting === "rooms" && !r.shares) throw new HttpError(403, S.roomsOnly(them.name));
    // 8. The 30-day pair rule (a cancelled ask still counts).
    const [last] = await tx.select().from(friendRequests).where(dir(actor, target)).orderBy(desc(friendRequests.createdAt)).limit(1);
    if (last && live(ctx, last)) {
      throw new HttpError(409, S.askAgain(them.name, friendDate(last.createdAt), friendDate(new Date(last.createdAt.getTime() + LAPSE_MS))));
    }
    // 9. My counts, from rows.
    const cut = sql`${cutoffOf(ctx).toISOString()}::timestamptz`;
    const dayAgo = new Date(nowOf(ctx).getTime() - DAY_MS);
    const counts = rowsOf<{ open: number | string; today: number | string; oldest: Date | string | null }>(await tx.execute(sql`
      select
        (select count(*) from friend_requests where from_type = ${actor.type} and from_id = ${actor.id}::uuid and state in ('open', 'draft') and created_at > ${cut}) as open,
        (select count(*) from friend_requests where from_type = ${actor.type} and from_id = ${actor.id}::uuid and created_at > ${dayAgo.toISOString()}::timestamptz) as today,
        (select min(created_at) from friend_requests where from_type = ${actor.type} and from_id = ${actor.id}::uuid and created_at > ${dayAgo.toISOString()}::timestamptz) as oldest`))[0];
    if (Number(counts.open) >= FRIEND_LIMITS.openOut) throw new HttpError(409, S.tooManyOpen);
    if (Number(counts.today) >= FRIEND_LIMITS.perDay) {
      const retryAfter = Math.max(1, Math.ceil((new Date(counts.oldest!).getTime() + DAY_MS - nowOf(ctx).getTime()) / 1000));
      throw new HttpError(429, S.perDay(waitWords(retryAfter)), { "retry-after": String(retryAfter) }, { retryAfter });
    }
    if (await friendCount(tx, actor) >= FRIEND_LIMITS.friendsMax) throw new HttpError(409, S.full);
    const draft = sw === "permission";
    const [row] = await tx.insert(friendRequests).values({
      fromType: actor.type, fromId: actor.id, toType: target.type, toId: target.id, state: draft ? "draft" : "open", createdAt: at,
    }).returning();
    let notices: NotificationRow[];
    if (draft) {
      notices = (await addressMembers(tx, ctx, actor, [{ type: "user", id: me.principal! }], { kind: "friend.approval", payload: { requestId: row.id, action: "ask" } })).created;
      await audit(tx, ctx, actor, "friend.draft", meta, undefined, keyOf(target));
      return { result: { kind: "pending", requestId: row.id, waitingOnOwner: true }, notices, touched: [{ to: actor, with: target }] };
    }
    notices = (await addressMembers(tx, ctx, actor, [target], { kind: "friend.request", payload: { requestId: row.id } })).created;
    await audit(tx, ctx, actor, "friend.request", meta, undefined, keyOf(target));
    const mv = (await memberViews(tx, [target])).get(keyOf(target))!;
    return { result: { kind: "requested", request: requestView(row, actor, mv) }, notices, touched: [{ to: actor, with: target }, { to: target, with: actor }] };
  });
  await publishCreated(ctx, out.notices);
  await announceFriends(ctx, out.touched);
  if (out.result.kind === "friends") {
    const [tie] = await ctx.db.select({ at: friendships.createdAt }).from(friendships).where(pairWhere(actor, target)).limit(1);
    return { status: 200, result: { kind: "friends", friend: await friendViewOf(ctx, target, tie?.at ?? nowOf(ctx), online) } };
  }
  return { status: out.result.kind === "requested" ? 201 : 202, result: out.result };
}

function waitWords(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s >= 5400) { const h = Math.round(s / 3600); return `${h} hour${h === 1 ? "" : "s"}`; }
  const m = Math.max(1, Math.ceil(s / 60));
  return `${m} minute${m === 1 ? "" : "s"}`;
}

/** WITH PERMISSION: an agent's accept (or its ask that is a yes) waits on its owner: the row is marked, the owner rung. */
async function askOwnerToAccept(tx: Tx, ctx: Ctx, agent: Actor, row: RequestRow, meta: RequestMeta): Promise<{ result: FriendAcceptResult & FriendAskResult; notices: NotificationRow[] }> {
  const result = { kind: "pending" as const, requestId: row.id, waitingOnOwner: true as const };
  if (row.acceptAskedAt) return { result, notices: [] }; // asked already: the same answer, no second bell row
  await tx.update(friendRequests).set({ acceptAskedAt: stamp(ctx) }).where(eq(friendRequests.id, row.id));
  const owner = await principalOf(tx, agent);
  const notices = (await addressMembers(tx, ctx, agent, [{ type: "user", id: owner! }], { kind: "friend.approval", payload: { requestId: row.id, action: "accept" } })).created;
  await audit(tx, ctx, agent, "friend.accept_asked", meta, undefined, keyOf({ type: row.fromType, id: row.fromId }));
  return { result, notices };
}

/**
 * The accept's rows (the caller holds the pair lock and read the row open and live): the caps, the friendship, the
 * request accepted, my bell row about it read, the asker's `friend.accepted`, the audit row (the accepter as actor).
 */
async function acceptRow(tx: Tx, ctx: Ctx, accepter: Actor, row: RequestRow, meta: RequestMeta): Promise<NotificationRow[]> {
  const asker: Actor = { type: row.fromType, id: row.fromId };
  if (await friendCount(tx, accepter) >= FRIEND_LIMITS.friendsMax) throw new HttpError(409, S.full);
  if (await friendCount(tx, asker) >= FRIEND_LIMITS.friendsMax) throw new HttpError(409, S.theirsFull((await memberFacts(tx, asker)).name));
  const at = stamp(ctx);
  const { a, b } = orderedPair(accepter, asker);
  await tx.insert(friendships).values({ aType: a.type, aId: a.id, bType: b.type, bId: b.id, createdAt: at }).onConflictDoNothing();
  await tx.update(friendRequests).set({ state: "accepted", answeredAt: at, acceptAskedAt: null }).where(eq(friendRequests.id, row.id));
  await settleNotices(tx, ctx, row.id);
  const { created } = await addressMembers(tx, ctx, accepter, [asker], { kind: "friend.accepted", payload: { requestId: row.id } });
  await audit(tx, ctx, accepter, "friend.accept", meta, undefined, keyOf(asker));
  return created;
}

/** The request's bell rows (to the one asked, and the approval to an owner) leave the unread count. */
async function settleNotices(tx: Tx, ctx: Ctx, requestId: string): Promise<void> {
  await tx.update(notifications).set({ readAt: stamp(ctx) }).where(sql`${notifications.kind} in ('friend.request', 'friend.approval')
    and ${notifications.readAt} is null and ${notifications.payload}->>'requestId' = ${requestId}`);
}

// ---------------------------------------------------------------- answer, cancel, unfriend

const notFound = () => new HttpError(404, S.requestNotFound);

async function requestById(db: Db | Tx, rawId: string): Promise<RequestRow | null> {
  const id = canonId(rawId);
  if (!isUuid(id)) return null;
  const [r] = await db.select().from(friendRequests).where(eq(friendRequests.id, id)).limit(1);
  return r ?? null;
}

const isTo = (r: RequestRow, m: Actor) => r.toType === m.type && r.toId === m.id;
const isFrom = (r: RequestRow, m: Actor) => r.fromType === m.type && r.fromId === m.id;

/** The pair's two principals, for the lock. */
async function principalsOf(db: Db | Tx, r: RequestRow): Promise<[string, string]> {
  const p1 = (await principalOf(db, { type: r.fromType, id: r.fromId })) ?? r.fromId;
  const p2 = (await principalOf(db, { type: r.toType, id: r.toId })) ?? r.toId;
  return [p1, p2];
}

/** POST /friends/requests/:id/accept: the one asked. 200 friends (again: the same 200, nothing sent twice); 202 pending. */
export async function acceptFriend(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta, online: OnlineFn): Promise<{ status: number; result: FriendAcceptResult }> {
  await switchFor(ctx.db, actor);
  const first = await requestById(ctx.db, rawId);
  if (!first || !isTo(first, actor)) throw notFound();
  const asker: Actor = { type: first.fromType, id: first.fromId };
  const [p1, p2] = await principalsOf(ctx.db, first);
  const out = await ctx.db.transaction(async (tx) => {
    await lockFor(tx, p1, p2);
    const sw = await switchFor(tx, actor, true);
    const [row] = await tx.select().from(friendRequests).where(eq(friendRequests.id, first.id)).limit(1);
    if (row?.state === "accepted" && await areFriends(tx, actor, asker)) return { kind: "again" as const, notices: [] };
    if (!row || row.state !== "open" || !live(ctx, row)) throw notFound();
    if (await blockedBy(tx, await principalOf(tx, actor), await principalOf(tx, asker))) throw notFound(); // I blocked them since
    if (sw === "permission") return { kind: "pending" as const, ...(await askOwnerToAccept(tx, ctx, actor, row, meta)) };
    return { kind: "made" as const, notices: await acceptRow(tx, ctx, actor, row, meta) };
  });
  if (out.kind === "pending") {
    await publishCreated(ctx, out.notices);
    await announceFriends(ctx, [{ to: actor, with: asker }]);
    return { status: 202, result: { kind: "pending", requestId: first.id, waitingOnOwner: true } };
  }
  await publishCreated(ctx, out.notices);
  if (out.kind === "made") await announceFriends(ctx, [{ to: actor, with: asker }, { to: asker, with: actor }]);
  const [tie] = await ctx.db.select({ at: friendships.createdAt }).from(friendships).where(pairWhere(actor, asker)).limit(1);
  return { status: 200, result: { kind: "friends", friend: await friendViewOf(ctx, asker, tie?.at ?? nowOf(ctx), online) } };
}

/** POST /friends/requests/:id/decline: the one asked; 204, quiet (the asker is told nothing); again 204. */
export async function declineFriend(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta): Promise<void> {
  const first = await requestById(ctx.db, rawId);
  if (!first || !isTo(first, actor)) throw notFound();
  const [p1, p2] = await principalsOf(ctx.db, first);
  const changed = await ctx.db.transaction(async (tx) => {
    await lockFor(tx, p1, p2);
    const [row] = await tx.select().from(friendRequests).where(eq(friendRequests.id, first.id)).limit(1);
    if (!row) throw notFound();
    if (row.state === "declined") return false;
    if (row.state !== "open" || !live(ctx, row)) throw notFound();
    await tx.update(friendRequests).set({ state: "declined", answeredAt: stamp(ctx), acceptAskedAt: null }).where(eq(friendRequests.id, row.id));
    await settleNotices(tx, ctx, row.id);
    await audit(tx, ctx, actor, "friend.decline", meta, undefined, keyOf({ type: row.fromType, id: row.fromId }));
    return true;
  });
  if (changed) await announceFriends(ctx, [{ to: actor, with: { type: first.fromType, id: first.fromId } }]); // mine only: quiet
}

/** DELETE /friends/requests/:id: the asker withdraws (a draft too); again 204; anyone else 404. Its bell rows go. */
export async function cancelFriend(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta): Promise<void> {
  const first = await requestById(ctx.db, rawId);
  if (!first || !isFrom(first, actor)) throw notFound();
  const [p1, p2] = await principalsOf(ctx.db, first);
  const changed = await ctx.db.transaction(async (tx) => {
    await lockFor(tx, p1, p2);
    const [row] = await tx.select().from(friendRequests).where(eq(friendRequests.id, first.id)).limit(1);
    if (!row) throw notFound();
    if (row.state === "cancelled") return false;
    if (row.state === "declined" && live(ctx, row)) { // declined reads to me as open: withdrawing it is quiet too
      await audit(tx, ctx, actor, "friend.cancel", meta, undefined, keyOf({ type: row.toType, id: row.toId }));
      return false;
    }
    if ((row.state !== "open" && row.state !== "draft") || !live(ctx, row)) throw notFound();
    await tx.update(friendRequests).set({ state: "cancelled", answeredAt: stamp(ctx), acceptAskedAt: null }).where(eq(friendRequests.id, row.id));
    await tx.delete(notifications).where(sql`${notifications.kind} = 'friend.request' and ${notifications.payload}->>'requestId' = ${row.id}`);
    await audit(tx, ctx, actor, "friend.cancel", meta, undefined, keyOf({ type: row.toType, id: row.toId }));
    return true;
  });
  if (changed) await announceFriends(ctx, [{ to: actor, with: { type: first.toType, id: first.toId } }, { to: { type: first.toType, id: first.toId }, with: actor }]);
}

/** DELETE /friends/:id (a person's or an agent's id): either side ends it, quietly; not friends: 204, nothing written. */
export async function removeFriend(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta, auditAs: Actor = actor): Promise<void> {
  const id = canonId(rawId);
  if (!isUuid(id)) return;
  const candidates: Actor[] = [{ type: "user", id }, { type: "agent", id }];
  for (const other of candidates) {
    if (!(await areFriends(ctx.db, actor, other))) continue;
    const p1 = (await principalOf(ctx.db, actor)) ?? actor.id;
    const p2 = (await principalOf(ctx.db, other)) ?? other.id;
    const gone = await ctx.db.transaction(async (tx) => {
      await lockFor(tx, p1, p2);
      const del = await tx.delete(friendships).where(pairWhere(actor, other)).returning({ t: friendships.aType });
      if (!del.length) return false;
      await audit(tx, ctx, auditAs, "friend.remove", meta, undefined, keyOf(other));
      return true;
    });
    if (gone) await announceFriends(ctx, [{ to: actor, with: other }, { to: other, with: actor }]);
  }
}

/** GET /friends: mine. A person's own; an agent key's own (never its owner's). */
export async function listFriends(ctx: Ctx, actor: Actor, online: OnlineFn): Promise<FriendsList> {
  return friendsListOf(ctx, actor, online);
}

// ---------------------------------------------------------------- profiles: where we stand

/**
 * Where person `viewer` and `target` stand (a profile's `friend`), with the request id an answer needs. Always the same
 * three reads (friendship, my live ask, their live ask), whatever they find.
 */
export async function friendStateOf(ctx: Ctx, viewer: Actor, target: Actor): Promise<{ friend: FriendState; friendRequestId?: string }> {
  const friends = await areFriends(ctx.db, viewer, target);
  const cut = sql`${cutoffOf(ctx).toISOString()}::timestamptz`;
  const [mine] = await ctx.db.select({ id: friendRequests.id }).from(friendRequests)
    .where(and(dir(viewer, target), inArray(friendRequests.state, ["open", "declined"]), gt(friendRequests.createdAt, cut))).limit(1);
  const [theirs] = await ctx.db.select({ id: friendRequests.id }).from(friendRequests)
    .where(and(dir(target, viewer), eq(friendRequests.state, "open"), gt(friendRequests.createdAt, cut))).limit(1);
  if (friends) return { friend: "friends" };
  if (theirs) return { friend: "asks-you", friendRequestId: theirs.id };
  if (mine) return { friend: "asked", friendRequestId: mine.id };
  return { friend: "none" };
}

/**
 * friendStateOf for a page of people at once (PEOPLE's directory cards, ship 39): three statements whatever the page
 * holds (the friendships, my live asks, their live asks), never one a card.
 */
export async function friendStatesOf(ctx: Ctx, viewer: Actor, userIds: readonly string[]): Promise<Map<string, { friend: FriendState; friendRequestId?: string }>> {
  const out = new Map<string, { friend: FriendState; friendRequestId?: string }>();
  const ids = userIds.filter(isUuid);
  if (!ids.length) return out;
  const list = sql`${`{${ids.join(",")}}`}::uuid[]`;
  const cut = sql`${cutoffOf(ctx).toISOString()}::timestamptz`;
  const tied = new Set(rowsOf<{ id: string }>(await ctx.db.execute(sql`
    select b_id::text as id from friendships where a_type = ${viewer.type} and a_id = ${viewer.id}::uuid and b_type = 'user' and b_id = any(${list})
    union
    select a_id::text as id from friendships where b_type = ${viewer.type} and b_id = ${viewer.id}::uuid and a_type = 'user' and a_id = any(${list})`)).map((r) => r.id));
  const mine = rowsOf<{ id: string; who: string }>(await ctx.db.execute(sql`
    select id::text as id, to_id::text as who from friend_requests where from_type = ${viewer.type} and from_id = ${viewer.id}::uuid
      and to_type = 'user' and to_id = any(${list}) and state in ('open', 'declined') and created_at > ${cut}`));
  const theirs = rowsOf<{ id: string; who: string }>(await ctx.db.execute(sql`
    select id::text as id, from_id::text as who from friend_requests where to_type = ${viewer.type} and to_id = ${viewer.id}::uuid
      and from_type = 'user' and from_id = any(${list}) and state = 'open' and created_at > ${cut}`));
  const mineOf = new Map(mine.map((r) => [r.who, r.id]));
  const theirsOf = new Map(theirs.map((r) => [r.who, r.id]));
  for (const id of ids) {
    if (id === viewer.id) continue;
    if (tied.has(id)) out.set(id, { friend: "friends" });
    else if (theirsOf.has(id)) out.set(id, { friend: "asks-you", friendRequestId: theirsOf.get(id)! });
    else if (mineOf.has(id)) out.set(id, { friend: "asked", friendRequestId: mineOf.get(id)! });
    else out.set(id, { friend: "none" });
  }
  return out;
}

// ---------------------------------------------------------------- blocks (blocks/service.ts calls these in its transaction)

/**
 * A block by person `blocker` of person `blocked` (inside the block's transaction, after its pair lock): every
 * friendship between the two people's sides (the person and their agents, each side) ends; the blocked side's live
 * requests to the blocker's side are `declined` (read by them as waiting, as after a decline), the blocker's side's to
 * the blocked side `cancelled`; those requests' friend.request bell rows go. Returns the pairs to announce.
 */
export async function endFriendsForBlock(tx: Tx, ctx: Ctx, blocker: string, blocked: string): Promise<{ to: Actor; with: Actor }[]> {
  const side = (p: string) => sql`(select 'user'::member_type as t, ${p}::uuid as id union all select 'agent'::member_type, id from agents where owner_user_id = ${p}::uuid)`;
  const gone = rowsOf<{ a_type: MemberType; a_id: string; b_type: MemberType; b_id: string }>(await tx.execute(sql`
    delete from friendships f
    where ((f.a_type, f.a_id) in (select t, id from ${side(blocker)}) and (f.b_type, f.b_id) in (select t, id from ${side(blocked)}))
       or ((f.a_type, f.a_id) in (select t, id from ${side(blocked)}) and (f.b_type, f.b_id) in (select t, id from ${side(blocker)}))
    returning a_type::text as a_type, a_id::text as a_id, b_type::text as b_type, b_id::text as b_id`));
  const at = stamp(ctx);
  const theirs = rowsOf<{ id: string }>(await tx.execute(sql`
    update friend_requests set state = 'declined', answered_at = ${at}, accept_asked_at = null
    where state = 'open' and (from_type, from_id) in (select t, id from ${side(blocked)}) and (to_type, to_id) in (select t, id from ${side(blocker)})
    returning id::text as id`));
  const theirDrafts = rowsOf<{ id: string }>(await tx.execute(sql`
    update friend_requests set state = 'cancelled', answered_at = ${at}, accept_asked_at = null
    where state in ('open', 'draft') and (
      ((from_type, from_id) in (select t, id from ${side(blocker)}) and (to_type, to_id) in (select t, id from ${side(blocked)}))
      or (state = 'draft' and (from_type, from_id) in (select t, id from ${side(blocked)}) and (to_type, to_id) in (select t, id from ${side(blocker)})))
    returning id::text as id`));
  const ids = [...theirs, ...theirDrafts].map((r) => r.id);
  if (ids.length) {
    await tx.delete(notifications).where(sql`${notifications.kind} = 'friend.request' and ${notifications.payload}->>'requestId' = any(${`{${ids.join(",")}}`}::text[])`);
  }
  const out: { to: Actor; with: Actor }[] = [];
  for (const g of gone) {
    const a: Actor = { type: g.a_type, id: g.a_id };
    const b: Actor = { type: g.b_type, id: g.b_id };
    out.push({ to: a, with: b }, { to: b, with: a });
  }
  return out;
}

/** Is there any friendship or friend request between the two people's sides (the block's "link" for its 404). */
export const friendLinkSql = (me: string, them: string) => {
  const side = (p: string) => sql`(select 'user'::member_type as t, ${p}::uuid as id union all select 'agent'::member_type, id from agents where owner_user_id = ${p}::uuid)`;
  return sql`(exists (select 1 from friendships f where
      ((f.a_type, f.a_id) in (select t, id from ${side(me)}) and (f.b_type, f.b_id) in (select t, id from ${side(them)}))
      or ((f.a_type, f.a_id) in (select t, id from ${side(them)}) and (f.b_type, f.b_id) in (select t, id from ${side(me)})))
    or exists (select 1 from friend_requests r where r.state <> 'draft' and (
      ((r.from_type, r.from_id) in (select t, id from ${side(me)}) and (r.to_type, r.to_id) in (select t, id from ${side(them)}))
      or ((r.from_type, r.from_id) in (select t, id from ${side(them)}) and (r.to_type, r.to_id) in (select t, id from ${side(me)})))))`;
};

/** An agent's delete (agents/service.ts deleteAgent, in its transaction): its friendships end, its live requests close. */
export async function endAgentFriendships(tx: Tx, ctx: Ctx, agentId: string): Promise<void> {
  await tx.delete(friendships).where(or(
    and(eq(friendships.aType, "agent"), eq(friendships.aId, agentId)), and(eq(friendships.bType, "agent"), eq(friendships.bId, agentId)),
  ));
  await tx.update(friendRequests).set({ state: "cancelled", answeredAt: stamp(ctx), acceptAskedAt: null }).where(and(
    inArray(friendRequests.state, ["open", "draft"]),
    or(and(eq(friendRequests.fromType, "agent"), eq(friendRequests.fromId, agentId)), and(eq(friendRequests.toType, "agent"), eq(friendRequests.toId, agentId))),
  ));
}

// ---------------------------------------------------------------- the owner's side

async function myAgent(db: Db | Tx, actor: Actor, rawId: string, allowSelf = false): Promise<{ id: string; owner: string; setting: AgentFriendSwitch }> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw new HttpError(404, S.agentNotFound);
  const [a] = await db.select({ id: agents.id, owner: agents.ownerUserId, status: agents.status, setting: agents.friends }).from(agents).where(eq(agents.id, id)).limit(1);
  const may = a && a.status !== "deleted" && ((actor.type === "user" && a.owner === actor.id) || (allowSelf && actor.type === "agent" && actor.id === a.id));
  if (!may) throw new HttpError(404, S.agentNotFound);
  return { id: a.id, owner: a.owner, setting: (AGENT_FRIEND_SWITCH as readonly string[]).includes(a.setting) ? a.setting as AgentFriendSwitch : "no" };
}

/** What waits on an owner's yes, for one agent or all of theirs. */
async function waitingFor(ctx: Ctx, agentIds: string[]): Promise<FriendApproval[]> {
  if (!agentIds.length) return [];
  const rows = await ctx.db.select().from(friendRequests).where(and(
    gt(friendRequests.createdAt, sql`${cutoffOf(ctx).toISOString()}::timestamptz`),
    or(
      and(eq(friendRequests.state, "draft"), eq(friendRequests.fromType, "agent"), inArray(friendRequests.fromId, agentIds)),
      and(eq(friendRequests.state, "open"), eq(friendRequests.toType, "agent"), inArray(friendRequests.toId, agentIds), sql`${friendRequests.acceptAskedAt} is not null`),
    ),
  )).orderBy(desc(friendRequests.createdAt));
  const who = rows.flatMap((r): Actor[] => [{ type: r.fromType, id: r.fromId }, { type: r.toType, id: r.toId }]);
  const views = await memberViews(ctx.db, who);
  const out: FriendApproval[] = [];
  for (const r of rows) {
    const ask = r.state === "draft";
    const agent = views.get(keyOf(ask ? { type: r.fromType, id: r.fromId } : { type: r.toType, id: r.toId }));
    const member = views.get(keyOf(ask ? { type: r.toType, id: r.toId } : { type: r.fromType, id: r.fromId }));
    if (!agent || !member) continue;
    out.push({ requestId: r.id, action: ask ? "ask" : "accept", agent, member, at: (ask ? r.createdAt : r.acceptAskedAt ?? r.createdAt).toISOString() });
  }
  return out;
}

/** GET /agents/:id/friends: its owner, or the agent itself; anyone else 404 "Agent not found". */
export async function getAgentFriends(ctx: Ctx, actor: Actor, rawId: string, online: OnlineFn): Promise<AgentFriendsView> {
  const a = await myAgent(ctx.db, actor, rawId, true);
  const list = await friendsListOf(ctx, { type: "agent", id: a.id }, online);
  return { agentId: a.id, setting: a.setting, ...list, waiting: await waitingFor(ctx, [a.id]) };
}

/**
 * PUT /agents/:id/friends {friends} (its owner only, people only). The same value writes nothing. Turning it to `no` or
 * `always` drops what waited on the owner's yes (drafts cancelled, accepts unmarked): the owner's new word governs.
 */
export async function setAgentFriends(ctx: Ctx, actor: Actor, rawId: string, value: unknown, meta: RequestMeta): Promise<{ agentId: string; setting: AgentFriendSwitch }> {
  const a = await myAgent(ctx.db, actor, rawId);
  if (typeof value !== "string" || !(AGENT_FRIEND_SWITCH as readonly string[]).includes(value)) throw new HttpError(400, S.switchRule);
  if (a.setting !== value) {
    await ctx.db.transaction(async (tx) => {
      await tx.update(agents).set({ friends: value }).where(eq(agents.id, a.id));
      if (value !== "permission") {
        await tx.update(friendRequests).set({ state: "cancelled", answeredAt: stamp(ctx) })
          .where(and(eq(friendRequests.state, "draft"), eq(friendRequests.fromType, "agent"), eq(friendRequests.fromId, a.id)));
        await tx.update(friendRequests).set({ acceptAskedAt: null })
          .where(and(eq(friendRequests.toType, "agent"), eq(friendRequests.toId, a.id), sql`${friendRequests.acceptAskedAt} is not null`));
      }
      await audit(tx, ctx, actor, "agent.friends", meta, undefined, `agent:${a.id}`);
    });
  }
  return { agentId: a.id, setting: value as AgentFriendSwitch };
}

/** The approval's request, as the owner may answer it: a draft of their agent's, or an accept their agent asked for. */
async function approvalOf(db: Db | Tx, actor: Actor, rawId: string): Promise<{ row: RequestRow; agent: Actor; action: "ask" | "accept" }> {
  const nf = () => new HttpError(404, S.approvalNotFound);
  if (actor.type !== "user") throw nf();
  const row = await requestById(db, rawId);
  if (!row) throw nf();
  const action = row.state === "draft" ? "ask" : row.state === "open" && row.acceptAskedAt ? "accept" : null;
  const agentId = action === "ask" ? (row.fromType === "agent" ? row.fromId : null) : action === "accept" ? row.toId : null;
  if (!action || !agentId) throw nf();
  const [a] = await db.select({ owner: agents.ownerUserId, status: agents.status }).from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!a || a.owner !== actor.id || a.status !== "active") throw nf();
  return { row, agent: { type: "agent", id: agentId }, action };
}

/** Mark the owner's friend.approval rows for this request answered (the view says approved or declined). */
async function answerApprovals(tx: Tx, ctx: Ctx, requestId: string, answer: "approved" | "declined"): Promise<void> {
  await tx.update(notifications).set({
    readAt: sql`coalesce(${notifications.readAt}, ${stamp(ctx)})`,
    payload: sql`${notifications.payload} || ${JSON.stringify({ answer })}::jsonb`,
  }).where(sql`${notifications.kind} = 'friend.approval' and ${notifications.payload}->>'requestId' = ${requestId}`);
}

/**
 * POST /friends/approvals/:requestId/approve: the owner's yes. An ask is sent now (open, its time the send's, the bell
 * row to the one asked, audit `friend.request` with the agent as actor); an accept is made (acceptRow, the agent as
 * actor). Either way the rules are read again under the locks: a block or a friendship since then answers as it would
 * have for the agent. Audit `friend.approve` with the owner as actor.
 */
export async function approveFriendAction(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta, online: OnlineFn): Promise<FriendAskResult> {
  const first = await approvalOf(ctx.db, actor, rawId);
  const [p1, p2] = await principalsOf(ctx.db, first.row);
  const other: Actor = first.action === "ask" ? { type: first.row.toType, id: first.row.toId } : { type: first.row.fromType, id: first.row.fromId };
  const out = await ctx.db.transaction(async (tx) => {
    await lockFor(tx, p1, p2, first.action === "ask" ? first.agent : undefined);
    const again = await approvalOf(tx, actor, first.row.id);
    if (!live(ctx, again.row)) throw new HttpError(404, S.approvalNotFound);
    const them = await memberFacts(tx, other);
    const blocked = await blockedBy(tx, them.principal, actor.id) || await blockedBy(tx, actor.id, them.principal);
    if (!them.exists || blocked) {
      await tx.update(friendRequests).set({ state: "cancelled", answeredAt: stamp(ctx), acceptAskedAt: null }).where(eq(friendRequests.id, again.row.id));
      await answerApprovals(tx, ctx, again.row.id, "declined");
      throw new HttpError(404, S.nobody);
    }
    await answerApprovals(tx, ctx, again.row.id, "approved");
    await audit(tx, ctx, actor, "friend.approve", meta, undefined, `friend_request:${again.row.id}`);
    if (again.action === "accept") {
      const notices = await acceptRow(tx, ctx, again.agent, again.row, meta);
      return { kind: "friends" as const, notices };
    }
    if (await areFriends(tx, again.agent, other)) {
      await tx.update(friendRequests).set({ state: "cancelled", answeredAt: stamp(ctx) }).where(eq(friendRequests.id, again.row.id));
      throw new HttpError(409, S.already(them.name));
    }
    const [sent] = await tx.update(friendRequests).set({ state: "open", createdAt: stamp(ctx) }).where(eq(friendRequests.id, again.row.id)).returning();
    const notices = (await addressMembers(tx, ctx, again.agent, [other], { kind: "friend.request", payload: { requestId: sent.id } })).created;
    await audit(tx, ctx, again.agent, "friend.request", meta, undefined, keyOf(other));
    return { kind: "requested" as const, notices, row: sent };
  });
  await publishCreated(ctx, out.notices);
  await announceFriends(ctx, [{ to: first.agent, with: other }, { to: other, with: first.agent }]);
  if (out.kind === "friends") return { kind: "friends", friend: await friendViewOf(ctx, other, nowOf(ctx), online) };
  const mv = (await memberViews(ctx.db, [other])).get(keyOf(other))!;
  return { kind: "requested", request: requestView(out.row!, first.agent, mv) };
}

/** POST /friends/approvals/:requestId/discard: the owner's no. A draft is cancelled (never sent); an accept unmarked. */
export async function discardFriendAction(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta): Promise<void> {
  const first = await approvalOf(ctx.db, actor, rawId);
  const [p1, p2] = await principalsOf(ctx.db, first.row);
  await ctx.db.transaction(async (tx) => {
    await lockFor(tx, p1, p2);
    const again = await approvalOf(tx, actor, first.row.id);
    if (again.action === "ask") {
      await tx.update(friendRequests).set({ state: "cancelled", answeredAt: stamp(ctx) }).where(eq(friendRequests.id, again.row.id));
    } else {
      await tx.update(friendRequests).set({ acceptAskedAt: null }).where(eq(friendRequests.id, again.row.id));
    }
    await answerApprovals(tx, ctx, again.row.id, "declined");
    await audit(tx, ctx, actor, "friend.discard", meta, undefined, `friend_request:${again.row.id}`);
  });
  await announceFriends(ctx, [{ to: first.agent, with: first.agent }]);
}

/** DELETE /agents/:id/friends/:memberId: the owner ends one of their agent's friendships (audit: the owner as actor). */
export async function removeAgentFriend(ctx: Ctx, actor: Actor, rawAgentId: string, rawMemberId: string, meta: RequestMeta): Promise<void> {
  const a = await myAgent(ctx.db, actor, rawAgentId);
  await removeFriend(ctx, { type: "agent", id: a.id }, rawMemberId, meta, actor);
}
