// What: agents in rooms (PHASE2-SPEC A2): a room's agent settings (PATCH /rooms/:id/settings), bringing your own agent
// in (POST /rooms/:id/agents), what a room lets one agent do (PATCH /rooms/:id/agents/:agentId), removing one (DELETE),
// and the list owners and mods read (GET /rooms/:id/agents). Also the removal path every other exit shares
// (dropAgentRows + announceRemoved): a person leaving takes their agents along, policy `off` empties the room of agents,
// a tombstoned agent leaves everywhere.
// Why: an agent is a member with a named human owner; the room decides how far it reaches. Its say over an agent lives
// in room_agent_state, which outlives membership, so removing and re-adding can't undo a mod's mute or block.
// Rules (A2): policy = who may bring their own agents (off | mods | members, default mods; guests never); caps `max`
// (default 5) and `maxPerOwner` (default 2) under FOR UPDATE on the room row; a DM has no agents and no settings;
// blocked can't be re-added, and an owner with an agent muted or blocked here can't add another; `full` scope is the
// room owner's to give; an owner or mod removing someone else's agent also blocks it, its own owner only removes it.
// Every add, change or removal publishes its member.* event and agent.access (the bus's agent channel, A4a closes the
// agent's sockets on it), after commit; a removal deletes that agent's notifications for the room.
// Repair (review findings): add, permission change and remove (and rooms/service.ts leaveRoom) all take the room row
// FOR UPDATE first (lockRoom), and an add re-reads its agent FOR SHARE under it, so on Postgres a mute, block, leave or
// agent delete can't interleave with an add. The full lock order is written at the top of core/common.ts. PGlite serializes transactions, so no test can fail without the locks.
// Repair 2 (verifier findings and two decided rules, 2026-12-01): removeRoomAgent reads everything under the room lock
// and a room owner's or mod's remove writes the block even when the member row is already gone (or the agent is only
// held); a new agent starts with the strictest of its owner's room_agent_state rows here (open question 9, strictest());
// a mod can't loosen a restriction someone else set on the mod's own agent, only tighten it (open question 10).
// Repair 3 (rule F, 2026-12-02): a restriction set through PATCH on one of an owner's agents also binds that owner's
// other agents present in the room at that moment (bindSiblings, the same strictest() as the add path), each changed
// one with member.updated and agent.access.
// How to tell it works: rooms/agents.test.ts (the "A2 repair 2" tests use testing/race.ts for the remove race; "rule F"
// for the siblings).
// What makes it stale: A3 (scope starts deciding reads), A4a (the hub consumes agent.access), A5b (room audit reads
// room.agent.* rows), a join-request queue (Phase 3), or agents getting roles above member.
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type {
  Actor, AgentPermissions, AgentPolicy, AgentScope, RoomAgentSettings, RoomAgentState, RoomMember, RoomRole, RoomSettingsView,
  UpdateRoomAgentRequest,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, notifications, roomAgentState, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  announceAgentAccess, audit, canonId, isModerator, isUuid, keyOf, loadAuthors, lockRoom, memberView, publish, requireMember,
  type Ctx, type MemberRow, type RequestMeta, type RoomRow,
} from "../core/common.js";
import { DEFAULT_AGENT_PERMISSIONS, agentPerms, scopeOf, toPermissionsJson } from "../core/access.js";
import type { Tx } from "../core/names.js";

export const AGENT_MAX_LIMIT = 20;
export const AGENT_SETTINGS_DEFAULTS: RoomAgentSettings = { policy: "mods", max: 5, maxPerOwner: 2 };
const POLICIES: readonly AgentPolicy[] = ["off", "mods", "members"];

export const AGENT_NOT_HERE = "That agent isn't in this room";
export const AGENT_NOT_FOUND = "Agent not found";
export const DM_NO_AGENTS = "A direct message has no agents";
export const DM_NO_SETTINGS = "A direct message has no room settings";
export const OWNER_ONLY_SETTINGS = "Only the room owner changes room settings";
export const POLICY_OFF = "This room doesn't allow agents";
export const GUESTS_NO_AGENTS = "Guests can't bring agents";
export const MODS_ONLY_AGENTS = "Only the owner and mods can bring agents here";
export const AGENT_BLOCKED = "That agent is blocked in this room";
export const AGENT_HELD = "One of your agents is muted or blocked in this room";
export const AGENT_SUSPENDED_HERE = "That agent is suspended";
export const MODS_ONLY_PERMS = "Only the room owner or a mod can change an agent's permissions";
export const OWNER_ONLY_FULL = "Only the room owner can give an agent full scope";
export const MODS_ONLY_LIST = "Only the room owner or a mod can list agent permissions";
export const CANT_REMOVE = "Only the agent's owner, the room owner or a mod can remove it";
export const PEOPLE_ONLY_AGENTS = "Only people bring agents into rooms";
export const OWN_AGENT_HELD = "Someone else restricted your agent here; only the room owner or another mod can lift it";

export const isDm = (r: Pick<RoomRow, "settings">) => (r.settings as { dm?: unknown } | null)?.dm === true;

const intIn = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

/** The room's agent settings with defaults filled in; a junk stored value reads as its default. */
export function agentSettingsOf(settings: unknown): RoomAgentSettings {
  const s = settings && typeof settings === "object" ? (settings as { agents?: unknown }).agents : undefined;
  const a = (s && typeof s === "object" && !Array.isArray(s) ? s : {}) as Record<string, unknown>;
  return {
    policy: POLICIES.includes(a.policy as AgentPolicy) ? (a.policy as AgentPolicy) : AGENT_SETTINGS_DEFAULTS.policy,
    max: intIn(a.max, 0, AGENT_MAX_LIMIT) ? a.max : AGENT_SETTINGS_DEFAULTS.max,
    maxPerOwner: intIn(a.maxPerOwner, 0, AGENT_MAX_LIMIT) ? a.maxPerOwner : AGENT_SETTINGS_DEFAULTS.maxPerOwner,
  };
}

/** Why `role` may not bring an agent under `policy`, or null when it may. Guests never; `off` nobody. */
export function policyRefusal(policy: AgentPolicy, role: RoomRole): string | null {
  if (policy === "off") return POLICY_OFF;
  if (role === "guest") return GUESTS_NO_AGENTS;
  if (policy === "mods" && !isModerator(role)) return MODS_ONLY_AGENTS;
  return null;
}

function requirePerson(actor: Actor) {
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY_AGENTS);
}

/** The room lock (LOCK ORDER step 1, core/common.ts), re-exported for the callers that import it from here. */
export { lockRoom };

const agentMember = (roomId: string, agentId: string) =>
  and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, agentId));

// ---------------------------------------------------------------- shared removal path

/**
 * Inside the caller's transaction: these agents leave the room, and their notifications for it go (A2: "Removal deletes
 * the agent's notifications for the room"). room_agent_state stays: it outlives membership.
 */
export async function dropAgentRows(tx: Tx | Db, roomId: string, agentIds: string[]): Promise<void> {
  if (!agentIds.length) return;
  await tx
    .delete(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent"), inArray(roomMembers.memberId, agentIds)));
  await tx
    .delete(notifications)
    .where(and(inArray(notifications.agentId, agentIds), sql`${notifications.payload}->>'roomId' = ${roomId}`));
}

/** After commit: member.left (the RoomMember as members last saw it) and agent.access, per removed agent. */
export async function announceRemoved(ctx: Ctx, roomId: string, views: RoomMember[]): Promise<void> {
  const at = new Date().toISOString();
  for (const view of views) {
    await publish(ctx, { event: "member.left", roomId, data: view, at });
    await announceAgentAccess(ctx, view.id, "membership");
  }
}

/** A person's agents in a room, as full member rows (leaveRoom takes them along). */
export async function ownedAgentRows(db: Tx | Db, roomId: string, ownerId: string): Promise<MemberRow[]> {
  const rows = await db
    .select({ m: roomMembers })
    .from(roomMembers)
    .innerJoin(agents, eq(agents.id, roomMembers.memberId))
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent"), eq(agents.ownerUserId, ownerId)));
  return rows.map((r) => r.m);
}

// ---------------------------------------------------------------- settings

/**
 * Merge `patch` into settings.agents only, in SQL, so every other key (S4's `dm`) survives. A stored `settings` or
 * `settings.agents` that isn't an object is replaced by one (`||` on a non-object would build an array).
 */
export async function mergeAgentSettings(db: Tx | Db, roomId: string, patch: Partial<RoomAgentSettings>): Promise<unknown> {
  const [row] = await db
    .update(rooms)
    .set({
      settings: sql`(case when jsonb_typeof(${rooms.settings}) = 'object' then ${rooms.settings} else '{}'::jsonb end)
        || jsonb_build_object('agents',
             (case when jsonb_typeof(${rooms.settings}->'agents') = 'object' then ${rooms.settings}->'agents' else '{}'::jsonb end)
             || ${JSON.stringify(patch)}::jsonb)`,
    })
    .where(eq(rooms.id, roomId))
    .returning({ settings: rooms.settings });
  return row?.settings;
}

/** PATCH /rooms/:id/settings: the room owner only; a DM 403. `policy: "off"` removes every agent in the room. */
export async function updateRoomSettings(
  ctx: Ctx, actor: Actor, roomId: string, patch: Partial<RoomAgentSettings>, meta: RequestMeta,
): Promise<RoomSettingsView> {
  roomId = canonId(roomId);
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  if (isDm(room)) throw new HttpError(403, DM_NO_SETTINGS);
  if (member.role !== "owner") throw new HttpError(403, OWNER_ONLY_SETTINGS);
  const { settings, removed } = await ctx.db.transaction(async (tx) => {
    await lockRoom(tx, roomId);
    const settings = agentSettingsOf(await mergeAgentSettings(tx, roomId, patch));
    let removed: RoomMember[] = [];
    if (settings.policy === "off") {
      const rows = await tx.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent")));
      removed = await Promise.all(rows.map((r) => memberView(tx, r)));
      await dropAgentRows(tx, roomId, rows.map((r) => r.memberId));
      for (const r of rows) await audit(tx, actor, "room.agent.remove", meta, roomId, `agent:${r.memberId}`);
    }
    await audit(tx, actor, "room.settings", meta, roomId, `room:${roomId}`);
    return { settings, removed };
  });
  await announceRemoved(ctx, roomId, removed);
  return { agents: settings };
}

// ---------------------------------------------------------------- add

const SCOPE_RANK: Record<AgentScope, number> = { mentions: 0, since_join: 1, full: 2 };

/**
 * The strictest of `own` and the sibling rows (open question 9, decided 2026-12-01): post false wins, react false
 * wins, mentions beats since_join beats full; `muted` stays the agent's own (a muted sibling refuses the add).
 * `setBy` is null when nothing tightened; else who set the tightest restriction, preferring someone other than the
 * adding owner (`me`), so rule 10 (no loosening what someone else set) holds for the inherited restriction too.
 */
export function strictest(
  own: AgentPermissions, siblings: Pick<StateRow, "post" | "react" | "scope" | "setBy">[], me: string,
): { perms: AgentPermissions; setBy: string | null } {
  const perms = { ...own };
  let setBy: string | null = null;
  for (const s of siblings) {
    const scope = scopeOf(s.scope);
    // Tighter than the agent's own state in some field (then it changes the result, alone or with others).
    if (!((own.post && !s.post) || (own.react && !s.react) || SCOPE_RANK[scope] < SCOPE_RANK[own.scope])) continue;
    perms.post &&= s.post;
    perms.react &&= s.react;
    if (SCOPE_RANK[scope] < SCOPE_RANK[perms.scope]) perms.scope = scope;
    const by = s.setBy ?? me;
    if (!setBy || (setBy === me && by !== me)) setBy = by;
  }
  return { perms, setBy };
}

/**
 * POST /rooms/:id/agents: the agent's owner brings it in, when the room's policy admits their role. 201 added;
 * 200 (created: false) when it is already a member. Permissions come from its room_agent_state row, else the defaults.
 */
export async function addAgentToRoom(
  ctx: Ctx, actor: Actor, roomId: string, agentId: string, meta: RequestMeta,
): Promise<{ member: RoomMember; created: boolean }> {
  roomId = canonId(roomId);
  agentId = canonId(agentId);
  requirePerson(actor);
  const { room, member: me } = await requireMember(ctx.db, roomId, actor);
  if (!isUuid(agentId)) throw new HttpError(404, AGENT_NOT_FOUND);
  const [agent] = await ctx.db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.ownerUserId, actor.id), ne(agents.status, "deleted")))
    .limit(1);
  if (!agent) throw new HttpError(404, AGENT_NOT_FOUND); // someone else's agent looks like no agent
  if (isDm(room)) throw new HttpError(403, DM_NO_AGENTS);
  if (agent.status !== "active") throw new HttpError(403, AGENT_SUSPENDED_HERE);

  const result = await ctx.db.transaction(async (tx) => {
    // The lock serializes adds to this room, so the caps below can't be passed by two at once. Settings and my role
    // are read again under it: a policy change or demotion that committed meanwhile counts.
    const [locked] = await tx.select().from(rooms).where(eq(rooms.id, roomId)).for("update");
    const [mine] = await tx
      .select()
      .from(roomMembers)
      .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, actor.id)))
      .limit(1);
    if (!locked || locked.deletedAt || !mine) throw new HttpError(404, "Room not found"); // deleted meanwhile: rooms/delete.ts
    // Repair: the agent row again, FOR SHARE, so a delete or suspend that committed meanwhile counts, and one still in
    // flight waits for this add (then deleteAgent's member-row delete sees the row this inserts).
    const [still] = await tx
      .select({ status: agents.status })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.ownerUserId, actor.id)))
      .for("share");
    if (!still || still.status === "deleted") throw new HttpError(404, AGENT_NOT_FOUND);
    if (still.status !== "active") throw new HttpError(403, AGENT_SUSPENDED_HERE);
    const settings = agentSettingsOf(locked.settings);
    const refusal = policyRefusal(settings.policy, mine.role);
    if (refusal) throw new HttpError(403, refusal);

    const [already] = await tx.select().from(roomMembers).where(agentMember(roomId, agentId)).limit(1);
    if (already) return { row: already, created: false };

    const [state] = await tx
      .select()
      .from(roomAgentState)
      .where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, agentId)))
      .limit(1);
    if (state?.blocked) throw new HttpError(403, AGENT_BLOCKED);
    const [held] = await tx
      .select({ agentId: roomAgentState.agentId })
      .from(roomAgentState)
      .where(and(
        eq(roomAgentState.roomId, roomId), eq(roomAgentState.ownerUserId, actor.id), ne(roomAgentState.agentId, agentId),
        sql`(${roomAgentState.muted} or ${roomAgentState.blocked})`,
      ))
      .limit(1);
    if (held) throw new HttpError(403, AGENT_HELD);

    const [count] = await tx
      .select({
        total: sql<number>`count(*)::int`.mapWith(Number),
        mine: sql<number>`count(*) filter (where ${agents.ownerUserId} = ${actor.id})::int`.mapWith(Number),
      })
      .from(roomMembers)
      .innerJoin(agents, eq(agents.id, roomMembers.memberId))
      .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent")));
    if (count.total >= settings.max) throw new HttpError(409, `This room allows ${settings.max} agents`);
    if (count.mine >= settings.maxPerOwner) throw new HttpError(409, `You can bring ${settings.maxPerOwner} agents into this room`);

    const own: AgentPermissions = state
      ? { post: state.post, react: state.react, scope: scopeOf(state.scope), muted: state.muted }
      : DEFAULT_AGENT_PERMISSIONS;
    // Repair 2 (decided, open question 9): a restriction on one of my agents here binds my others. The agent starts
    // with the strictest of its own state and every other state row of mine in this room (held and deleted agents'
    // included: deleting the restricted one must not free the next). Muted and blocked already refused the add above.
    const siblings = await tx
      .select()
      .from(roomAgentState)
      .where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.ownerUserId, actor.id), ne(roomAgentState.agentId, agentId)));
    const { perms, setBy } = strictest(own, siblings, keyOf(actor));
    if (!state) {
      await tx.insert(roomAgentState).values({ roomId, agentId, ownerUserId: actor.id, ...perms, setBy }).onConflictDoNothing();
    } else if (setBy) {
      await tx
        .update(roomAgentState)
        .set({ post: perms.post, react: perms.react, scope: perms.scope, setBy, at: sql`now()` })
        .where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, agentId)));
    }
    const [row] = await tx
      .insert(roomMembers)
      .values({ roomId, memberType: "agent", memberId: agentId, role: "member", permissions: toPermissionsJson(perms) })
      .returning();
    await audit(tx, actor, "room.agent.add", meta, roomId, `agent:${agentId}`);
    return { row, created: true };
  });

  const view = await memberView(ctx.db, result.row);
  if (result.created) {
    await publish(ctx, { event: "member.joined", roomId, data: view, at: new Date().toISOString() });
    await announceAgentAccess(ctx, agentId, "membership");
  }
  return { member: view, created: result.created };
}

// ---------------------------------------------------------------- permissions

type StateRow = typeof roomAgentState.$inferSelect;
type Standing = Pick<AgentPermissions, "post" | "react" | "muted"> & { scope: string; blocked: boolean };

/** Does this standing hold the agent back at all (narrower than the defaults in any way)? */
const restricts = (s: Standing) =>
  !s.post || !s.react || s.muted || s.blocked || SCOPE_RANK[scopeOf(s.scope)] < SCOPE_RANK[DEFAULT_AGENT_PERMISSIONS.scope];

/** Does going from `a` to `b` widen anything: post or react back on, unmuted, unblocked, a wider scope? */
const loosens = (a: Standing, b: Standing) =>
  (!a.post && b.post) || (!a.react && b.react) || (a.muted && !b.muted) || (a.blocked && !b.blocked)
  || SCOPE_RANK[scopeOf(b.scope)] > SCOPE_RANK[scopeOf(a.scope)];

async function toStateViews(db: Db, rows: { state: StateRow; inRoom: boolean }[]): Promise<RoomAgentState[]> {
  const authors = await loadAuthors(db, rows.map((r) => ({ type: "agent", id: r.state.agentId })));
  return rows.map(({ state, inRoom }) => ({
    agent: authors.get(`agent:${state.agentId}`)!,
    inRoom,
    post: state.post,
    react: state.react,
    scope: scopeOf(state.scope),
    muted: state.muted,
    blocked: state.blocked,
    ...(state.setBy ? { setBy: state.setBy } : {}),
    at: state.at.toISOString(),
  }));
}

/**
 * PATCH /rooms/:id/agents/:agentId: the room owner or a mod; `scope: "full"` the owner only. Writes room_agent_state
 * and, while the agent is in the room, its member row. `blocked: true` also removes it (a blocked member is a
 * contradiction); `blocked: false` lifts the block, and its owner may add it again.
 */
export async function updateRoomAgent(
  ctx: Ctx, actor: Actor, roomId: string, agentId: string, patch: UpdateRoomAgentRequest, meta: RequestMeta,
): Promise<RoomAgentState> {
  roomId = canonId(roomId);
  agentId = canonId(agentId);
  const { member: me } = await requireMember(ctx.db, roomId, actor);
  if (!isModerator(me.role)) throw new HttpError(403, MODS_ONLY_PERMS);
  if (patch.scope === "full" && me.role !== "owner") throw new HttpError(403, OWNER_ONLY_FULL);
  if (!isUuid(agentId)) throw new HttpError(404, AGENT_NOT_HERE);
  if (!Object.keys(patch).length) throw new HttpError(400, "Nothing to change (post, react, scope, muted, blocked)");

  const out = await ctx.db.transaction(async (tx) => {
    // Repair: every writer of an agent's standing in a room serializes on the room row, as addAgentToRoom does; else a
    // mute or block landing while an add is in flight saw no member row, and the add then committed one built from the
    // old state (the agent kept posting, or sat in the room blocked).
    await lockRoom(tx, roomId);
    const [state] = await tx
      .select()
      .from(roomAgentState)
      .where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, agentId)))
      .for("update");
    const [membership] = await tx.select().from(roomMembers).where(agentMember(roomId, agentId)).limit(1);
    if (!state && !membership) throw new HttpError(404, AGENT_NOT_HERE);
    const before = membership ? await memberView(tx, membership) : null;

    // No state row yet (an agent put in a room some other way): start from what its member row says.
    const base = state ?? {
      ...(membership ? agentPerms(membership) : DEFAULT_AGENT_PERMISSIONS),
      blocked: false,
      ownerUserId: (await tx.select({ o: agents.ownerUserId }).from(agents).where(eq(agents.id, agentId)))[0].o,
    };
    const next = {
      post: patch.post ?? base.post,
      react: patch.react ?? base.react,
      scope: patch.scope ?? scopeOf(base.scope),
      muted: patch.muted ?? base.muted,
      blocked: patch.blocked ?? base.blocked,
    };
    // Repair 2 (decided, open question 10): nobody loosens a restriction on their OWN agent that someone else set. A
    // mod who owns this agent, while the row was last set by someone else and still restricts it, may only tighten;
    // the room owner, or a mod who doesn't own it, may do either. Tightening keeps the other setter's name on the row,
    // so a self-tightening can't turn their restriction into one the owner may then lift.
    const myKey = keyOf(actor);
    const ownsIt = actor.type === "user" && base.ownerUserId === actor.id;
    const othersRestriction = !!state?.setBy && state.setBy !== myKey && restricts(base);
    if (ownsIt && me.role !== "owner" && othersRestriction && loosens(base, next)) throw new HttpError(403, OWN_AGENT_HELD);
    const setBy = ownsIt && me.role !== "owner" && othersRestriction ? state!.setBy! : myKey;
    const values = { ...next, setBy, at: sql`now()` };
    const [saved] = await tx
      .insert(roomAgentState)
      .values({ roomId, agentId, ownerUserId: base.ownerUserId, ...values })
      .onConflictDoUpdate({ target: [roomAgentState.roomId, roomAgentState.agentId], set: values })
      .returning();

    let after: MemberRow | null = null;
    if (membership && next.blocked) {
      await dropAgentRows(tx, roomId, [agentId]);
      await audit(tx, actor, "room.agent.remove", meta, roomId, `agent:${agentId}`);
    } else if (membership) {
      [after] = await tx.update(roomMembers).set({ permissions: toPermissionsJson(next) }).where(agentMember(roomId, agentId)).returning();
    }
    await audit(tx, actor, "room.agent.permissions", meta, roomId, `agent:${agentId}`);
    const siblings = await bindSiblings(tx, actor, roomId, agentId, base.ownerUserId, saved, meta);
    // Repair (A4a review): the views are built here, inside the transaction, so nothing is read between the commit and
    // the events below. Until an agent's member.updated reaches the hub its sockets still hold the old grant, and an
    // event another request publishes in that gap would be judged by it (a database round trip per agent, before).
    const afterView = after ? await memberView(tx, after) : null;
    return { saved, before, after: afterView, inRoom: !!after, siblings };
  });

  // No await on the database from here until every changed agent has its member.updated and agent.access.
  if (out.before && !out.after) {
    await announceRemoved(ctx, roomId, [out.before]);
  } else if (out.after && JSON.stringify(out.after) !== JSON.stringify(out.before)) {
    await publish(ctx, { event: "member.updated", roomId, data: out.after, at: new Date().toISOString() });
    await announceAgentAccess(ctx, agentId, "permissions");
  }
  for (const s of out.siblings) {
    if (JSON.stringify(s.after) === JSON.stringify(s.before)) continue;
    await publish(ctx, { event: "member.updated", roomId, data: s.after, at: new Date().toISOString() });
    await announceAgentAccess(ctx, s.after.id, "permissions");
  }
  return (await toStateViews(ctx.db, [{ state: out.saved, inRoom: out.inRoom }]))[0];
}

/**
 * Repair 3, rule F (open question 9 extended, PHASE2-SPEC "A1a-A3 repair 3"): a restriction set on one of an owner's
 * agents in a room binds, at that moment, that owner's other agents present in the room, by the add path's rule
 * (strictest(): post false wins, react false wins, `mentions` beats `since_join` beats `full`; `muted` and `blocked` stay
 * each agent's own). Each sibling that tightens gets its room_agent_state row and member row written in the caller's
 * transaction (under its room lock) and is returned, its after-view built here too, for member.updated + agent.access
 * right after commit. Nothing loosens a sibling. Its `set_by` is who set the restriction it inherits, except that a
 * restriction someone other than the agents' owner already holds on that sibling keeps its setter, so open question 10
 * can't be sidestepped through a sibling. Agents of that owner not in the room are left alone: addAgentToRoom binds them when they come in.
 */
async function bindSiblings(
  tx: Tx, actor: Actor, roomId: string, agentId: string, ownerUserId: string, saved: StateRow, meta: RequestMeta,
): Promise<{ before: RoomMember; after: RoomMember }[]> {
  const ownerKey = `user:${ownerUserId}`;
  const out: { before: RoomMember; after: RoomMember }[] = [];
  for (const row of (await ownedAgentRows(tx, roomId, ownerUserId)).filter((r) => r.memberId !== agentId)) {
    const [state] = await tx
      .select()
      .from(roomAgentState)
      .where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, row.memberId)))
      .for("update");
    const own: AgentPermissions = state
      ? { post: state.post, react: state.react, scope: scopeOf(state.scope), muted: state.muted }
      : agentPerms(row);
    const { perms, setBy: by } = strictest(own, [saved], ownerKey);
    if (!by) continue; // already as strict
    const keepsOthers = by === ownerKey && !!state?.setBy && state.setBy !== ownerKey && restricts(state);
    const values = { post: perms.post, react: perms.react, scope: perms.scope, setBy: keepsOthers ? state!.setBy! : by, at: sql`now()` };
    await tx
      .insert(roomAgentState)
      .values({ roomId, agentId: row.memberId, ownerUserId, ...own, blocked: false, ...values })
      .onConflictDoUpdate({ target: [roomAgentState.roomId, roomAgentState.agentId], set: values });
    const before = await memberView(tx, row);
    const [after] = await tx
      .update(roomMembers)
      .set({ permissions: toPermissionsJson(perms) })
      .where(agentMember(roomId, row.memberId))
      .returning();
    await audit(tx, actor, "room.agent.permissions", meta, roomId, `agent:${row.memberId}`);
    out.push({ before, after: await memberView(tx, after) }); // built here: no read after the commit (updateRoomAgent)
  }
  return out;
}

/**
 * DELETE /rooms/:id/agents/:agentId. The agent's own owner removes it (no block, even when they are a mod: it's their
 * agent); the room owner or a mod removing someone else's agent also blocks it. Anyone else 403.
 * Repair 2: everything is read under the room lock, and a room owner's or mod's remove writes the block whether or not
 * a member row is still there. Before, the member row was read before the lock, so when the agent's owner removed it
 * first, the mod's remove found nothing to delete, returned 204 and wrote no block, and the owner could re-add it. An
 * agent the room holds (a state row, not in the room, not blocked) can be blocked this way too; one already blocked
 * and out of the room, or one the room has no say over, is 404, and its own owner removing an agent that is out is 404.
 */
export async function removeRoomAgent(ctx: Ctx, actor: Actor, roomId: string, agentId: string, meta: RequestMeta): Promise<void> {
  roomId = canonId(roomId);
  agentId = canonId(agentId);
  await requireMember(ctx.db, roomId, actor);
  if (!isUuid(agentId)) throw new HttpError(404, AGENT_NOT_HERE);

  const view = await ctx.db.transaction(async (tx) => {
    await lockRoom(tx, roomId); // serialized with adds, permission changes and other removes (see updateRoomAgent)
    const [me] = await tx
      .select({ role: roomMembers.role })
      .from(roomMembers)
      .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)))
      .limit(1);
    if (!me) throw new HttpError(404, "Room not found");
    const [membership] = await tx.select().from(roomMembers).where(agentMember(roomId, agentId)).limit(1);
    const [state] = await tx
      .select()
      .from(roomAgentState)
      .where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, agentId)))
      .limit(1);
    if (!membership && !state) throw new HttpError(404, AGENT_NOT_HERE);
    const [agent] = await tx.select({ ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, agentId)).limit(1);
    const ownerId = agent?.ownerId ?? state!.ownerUserId;
    const ownsIt = actor.type === "user" && ownerId === actor.id;
    if (!ownsIt && !isModerator(me.role)) throw new HttpError(403, CANT_REMOVE);
    if (!membership && (ownsIt || state!.blocked)) throw new HttpError(404, AGENT_NOT_HERE);

    let view: RoomMember | null = null;
    if (membership) {
      view = await memberView(tx, membership);
      await dropAgentRows(tx, roomId, [agentId]); // the member row and its notifications for this room
      await audit(tx, actor, "room.agent.remove", meta, roomId, `agent:${agentId}`);
    }
    if (!ownsIt) {
      const block = { blocked: true, setBy: keyOf(actor), at: sql`now()` };
      await tx
        .insert(roomAgentState)
        .values({ roomId, agentId, ownerUserId: ownerId, ...(membership ? agentPerms(membership) : DEFAULT_AGENT_PERMISSIONS), ...block })
        .onConflictDoUpdate({ target: [roomAgentState.roomId, roomAgentState.agentId], set: block });
      await audit(tx, actor, "room.agent.permissions", meta, roomId, `agent:${agentId}`);
    }
    return view;
  });
  if (view) await announceRemoved(ctx, roomId, [view]);
}

/** GET /rooms/:id/agents (room owner and mods): every agent this room has a say over, in the room first, then held. */
export async function listRoomAgents(ctx: Ctx, actor: Actor, roomId: string): Promise<RoomAgentState[]> {
  roomId = canonId(roomId);
  const { member: me } = await requireMember(ctx.db, roomId, actor);
  if (!isModerator(me.role)) throw new HttpError(403, MODS_ONLY_LIST);
  const states = await ctx.db
    .select()
    .from(roomAgentState)
    .where(eq(roomAgentState.roomId, roomId))
    .orderBy(asc(roomAgentState.at), asc(roomAgentState.agentId));
  const members = await ctx.db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent")));
  const inRoom = new Map(members.map((m) => [m.memberId, m]));
  const rows = states.map((state) => ({ state, inRoom: inRoom.has(state.agentId) }));
  // A member with no state row (put in some other way) is listed from its member row.
  const known = new Set(states.map((s) => s.agentId));
  const extra = members.filter((m) => !known.has(m.memberId));
  if (extra.length) {
    const owners = await ctx.db
      .select({ id: agents.id, ownerUserId: agents.ownerUserId })
      .from(agents)
      .where(inArray(agents.id, extra.map((m) => m.memberId)));
    const ownerOf = new Map(owners.map((o) => [o.id, o.ownerUserId]));
    for (const m of extra) {
      rows.push({
        state: {
          roomId, agentId: m.memberId, ownerUserId: ownerOf.get(m.memberId) ?? "", ...agentPerms(m), blocked: false,
          setBy: null, at: m.joinedAt,
        },
        inRoom: true,
      });
    }
  }
  rows.sort((a, b) => Number(b.inRoom) - Number(a.inRoom)); // stable: oldest change first within each group
  return toStateViews(ctx.db, rows);
}
