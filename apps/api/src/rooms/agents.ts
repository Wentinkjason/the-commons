// What: agents in rooms (PHASE2-SPEC A2): a room's agent settings (PATCH /rooms/:id/settings), bringing your own agent
// in (POST /rooms/:id/agents), what a room lets one agent do (PATCH /rooms/:id/agents/:agentId), removing one (DELETE),
// and the list owners and mods read (GET /rooms/:id/agents). Also the removal path every other exit shares
// (dropAgentRows + announceRemoved): a person leaving takes their agents along, policy `off` empties the room of agents,
// a tombstoned agent leaves everywhere.
// Why: an agent is a member with a named human owner; the room decides how far it reaches. Its say over an agent lives
// in room_agent_state, which outlives membership, so removing and re-adding can't undo a mod's mute or block.
// Rules (A2): policy = who may bring their own agents (off | mods | members, default members since 2026-12-05, mods
// before; guests never); caps `max`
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
// Test crew run 3 (2026-12-02, bugs 5, 6 and 7; rooms/agents-run3.test.ts): only an actual restriction binds a sibling
// (post or react off, scope `mentions`; the default `since_join` never takes `full` away); a PATCH carries to siblings
// only what it tightened itself (a mute, an unmute or a no-op carries nothing), under the name of whoever made it, and
// its answer lists every sibling it changed (alsoChanged); a deleted agent's row binds nobody at add time, and the
// "muted or blocked" refusal names the agent.
// Outside review 2026-12-02, H5: updateRoomSettings and updateRoomAgent read the caller's role again under the room lock
// (roleUnderLock) and refuse as their pre-checks do, so a demotion or hand-off committed meanwhile counts
// (rooms/role-races.test.ts).
// How to tell it works: rooms/agents.test.ts (the "A2 repair 2" tests use testing/race.ts for the remove race; "rule F"
// for the siblings).
// PHASE3-SPEC B5 (2026-12-03): every removal here (removeRoomAgent, updateRoomAgent's block, policy off) ends its
// transaction with boards/release.ts releaseSeat, so the cards the agent was assigned to let go of it (one board rev,
// card.updated after commit) and a re-added agent starts clean (boards/assignees.test.ts "every way out of a room").
// UPLOADS-SPEC F1e (2026-12-03): updateRoomSettings takes `files: {who}` while files are on (mergeFilesWho, also used by
// rooms/public.ts when a room is made public); tested in files/remove.test.ts ("the room's switch").
// What makes it stale: A3 (scope starts deciding reads), A4a (the hub consumes agent.access), A5b (room audit reads
// room.agent.* rows), a join-request queue (Phase 3), or agents getting roles above member; M1's removeMember (it
// becomes the one path that deletes a member row, and the one caller of releaseSeat).
import { assertShareableRoom } from "./corner-storage.js";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type {
  Actor, AgentPermissions, AgentPolicy, AgentScope, RoomAgentSettings, RoomAgentState, RoomFilesWho, RoomMember, RoomRole, RoomSettingsView,
  UpdateRoomAgentRequest,
} from "@commons/shared";
import { FILES_SENTENCES, NEW_MEMBER_NOTIFY, ROOM_RUNS, roomRunOk } from "@commons/shared";
import { filesWho } from "../files/who.js";
import type { Db } from "../db/index.js";
import { agents, notifications, roomAgentState, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  announceAgentAccess, audit, canonId, isModerator, isUuid, keyOf, loadAuthors, lockRoom, memberView, publish, requireMember,
  ROOM_NOT_FOUND,
  type Ctx, type MemberRow, type RequestMeta, type RoomRow,
} from "../core/common.js";
import { DEFAULT_AGENT_PERMISSIONS, agentPerms, assertNotMuted, scopeOf, toPermissionsJson } from "../core/access.js";
import { nowOf, stamp, type Clocked } from "../core/clock.js";
import type { Tx } from "../core/names.js";
import { announceReleased, releaseSeat } from "../boards/release.js";
import { announceDropped, dropMember } from "../tabletop/seats.js"; // TABLETOP-SPEC T2a: beside each releaseSeat

export const AGENT_MAX_LIMIT = 20;
// The owner's decision of 2026-12-05 (TG 37270, "That's how it should work"): in a room, any member may bring their own
// agent by default (it was "mods"). Settings are stored only once an owner saves AGENT SETTINGS and every read fills
// this in (agentSettingsOf), so every room that never saved them reads "members" too; a room set to "mods" or "off"
// keeps it. The web mirrors this (apps/web/src/components/room-agents.ts, api/mock-room-agents.ts).
// The brakes (decided 2026-12-05, the owner in Ren's Place): `postsInARow` (agents' chat posts in a row before they wait
// for a person, default 15, 1-100) and `cardCommentsInARow` (agents' comments in a row on one card, default 4, 1-50),
// packages/shared ROOM_RUNS. Set by the room's OWNER only, as `policy` and `max` are (updateRoomSettings below: the owner,
// asked again under the room lock; mods never change room settings). Stored beside them, no migration; a missing or
// out-of-range stored value reads as the default. core/limits.ts and boards/comments.ts read them on every agent post
// and comment, so a change counts from the next one. Wakes (what rings an agent) are its owner's alone: not here.
export const AGENT_SETTINGS_DEFAULTS: RoomAgentSettings = {
  policy: "members", max: 5, maxPerOwner: 2,
  postsInARow: ROOM_RUNS.postsInARow.default, cardCommentsInARow: ROOM_RUNS.cardCommentsInARow.default,
};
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
/** AGENT_HELD naming the agent (test crew run 3, bug 6: the 403 named none, and the owner couldn't tell which). */
export const agentHeld = (name: string) => `${AGENT_HELD}: ${name}`;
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
    postsInARow: roomRunOk("postsInARow", a.postsInARow) ? a.postsInARow : AGENT_SETTINGS_DEFAULTS.postsInARow,
    cardCommentsInARow: roomRunOk("cardCommentsInARow", a.cardCommentsInARow) ? a.cardCommentsInARow : AGENT_SETTINGS_DEFAULTS.cardCommentsInARow,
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

/**
 * The caller's role in the room, read inside the caller's transaction after lockRoom; the unknown-room 404 when they
 * are no longer a member, as requireMember answers. Outside review 2026-12-02, H5: updateRoomSettings and
 * updateRoomAgent checked the role requireMember read before their transaction, so a demotion or hand-off that
 * committed in between still let the write land (removeRoomAgent and addAgentToRoom already read it here).
 */
async function roleUnderLock(tx: Tx, roomId: string, actor: Actor): Promise<RoomRole> {
  const [me] = await tx
    .select({ role: roomMembers.role })
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)))
    .limit(1);
  if (!me) throw new HttpError(404, ROOM_NOT_FOUND);
  return me.role;
}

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
  const at = nowOf(ctx).toISOString();
  for (const view of views) {
    await publish(ctx, { event: "member.left", roomId, data: view, at });
    await announceAgentAccess(ctx, view.id, "membership", roomId);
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

/**
 * UPLOADS-SPEC F1e: set settings.files.who, keeping every other key (as mergeAgentSettings does for agents). Also the
 * make-public path (rooms/public.ts), which sets `mods` in its own transaction.
 */
export async function mergeFilesWho(db: Tx | Db, roomId: string, who: RoomFilesWho): Promise<unknown> {
  const [row] = await db
    .update(rooms)
    .set({
      settings: sql`(case when jsonb_typeof(${rooms.settings}) = 'object' then ${rooms.settings} else '{}'::jsonb end)
        || jsonb_build_object('files', jsonb_build_object('who', ${who}::text))`,
    })
    .where(eq(rooms.id, roomId))
    .returning({ settings: rooms.settings });
  return row?.settings;
}

/** PATCH /rooms/:id/settings's `files` as sent (UPLOADS-SPEC F1e): `{who}` with one of the three words, else the 400. */
export function filesSettingOf(raw: unknown): RoomFilesWho {
  const who = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { who?: unknown }).who : undefined;
  if (who !== "members" && who !== "mods" && who !== "off") throw new HttpError(400, FILES_SENTENCES.whoBad);
  return who;
}

/**
 * PATCH /rooms/:id/settings: the room owner only; a DM 403. `policy: "off"` removes every agent in the room.
 * UPLOADS-SPEC F1e (files on only; `filesOn`): `files: {who}` too, and the body needs at least one of the two. A files
 * switch set to the value it has writes nothing and audits nothing (a body with `agents` audits as before).
 */
export async function updateRoomSettings(
  ctx: Ctx, actor: Actor, roomId: string, patch: Partial<RoomAgentSettings> | undefined, meta: RequestMeta, filesIn?: unknown,
): Promise<RoomSettingsView> {
  roomId = canonId(roomId);
  const filesOn = !!ctx.files;
  if (filesOn && patch === undefined && filesIn === undefined) throw new HttpError(400, FILES_SENTENCES.settingsEmpty);
  const filesWant = filesOn && filesIn !== undefined ? filesSettingOf(filesIn) : undefined;
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  if (isDm(room)) throw new HttpError(403, DM_NO_SETTINGS);
  if (member.role !== "owner") throw new HttpError(403, OWNER_ONLY_SETTINGS);
  const { settings, removed, released, dropped, who } = await ctx.db.transaction(async (tx) => {
    await lockRoom(tx, roomId);
    // Outside review 2026-12-02, H5: my role again, under the lock: an owner whose hand-off committed since
    // requireMember is a mod now, and changed the settings anyway. The same answers as above for what is found.
    if ((await roleUnderLock(tx, roomId, actor)) !== "owner") throw new HttpError(403, OWNER_ONLY_SETTINGS);
    const [locked] = await tx.select().from(rooms).where(eq(rooms.id, roomId));
    let who = filesWho(locked);
    let filesChanged = false;
    if (filesWant !== undefined && filesWant !== who) {
      await mergeFilesWho(tx, roomId, filesWant);
      who = filesWant;
      filesChanged = true;
    }
    const settings = patch !== undefined ? agentSettingsOf(await mergeAgentSettings(tx, roomId, patch)) : agentSettingsOf(locked.settings);
    let removed: RoomMember[] = [];
    if (patch !== undefined && settings.policy === "off") {
      const rows = await tx.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent")));
      removed = await Promise.all(rows.map((r) => memberView(tx, r)));
      await dropAgentRows(tx, roomId, rows.map((r) => r.memberId));
      for (const r of rows) await audit(tx, ctx, actor, "room.agent.remove", meta, roomId, `agent:${r.memberId}`);
    }
    if (patch !== undefined || filesChanged) await audit(tx, ctx, actor, "room.settings", meta, roomId, `room:${roomId}`);
    // PHASE3-SPEC B5: the cards those agents were assigned to let go of them (boards/release.ts), last: board locks
    // come after every member row (LOCK ORDER step 3b).
    const leaving = removed.map((r) => ({ roomId, member: { type: "agent" as const, id: r.id } }));
    const released = await releaseSeat(tx, ctx, actor, leaving);
    const dropped = await dropMember(tx, ctx, actor, leaving); // TABLETOP-SPEC T2a: and their seats at the table (step 3d)
    return { settings, removed, released, dropped, who };
  });
  await announceRemoved(ctx, roomId, removed);
  await announceReleased(ctx, released);
  await announceDropped(ctx, dropped);
  return { agents: settings, ...(filesOn ? { files: { who } } : {}) };
}

// ---------------------------------------------------------------- add

const SCOPE_RANK: Record<AgentScope, number> = { mentions: 0, since_join: 1, full: 2 };

/** A stored scope when it is a restriction (narrower than the default `since_join`), else null (run 3, bug 5). */
const restrictedScope = (raw: string): AgentScope | null => {
  const s = scopeOf(raw);
  return SCOPE_RANK[s] < SCOPE_RANK[DEFAULT_AGENT_PERMISSIONS.scope] ? s : null;
};

/**
 * The strictest of `own` and the sibling rows (open question 9, decided 2026-12-01): post false wins, react false
 * wins, `mentions` beats since_join and full (since test crew run 3 a sibling at the default since_join narrows
 * nobody); `muted` stays the agent's own (a muted sibling refuses the add).
 * `setBy` is null when nothing tightened; else who set the tightest restriction, preferring someone other than the
 * adding owner (`me`), so rule 10 (no loosening what someone else set) holds for the inherited restriction too.
 */
export function strictest(
  own: AgentPermissions, siblings: Pick<StateRow, "post" | "react" | "work" | "scope" | "setBy">[], me: string,
): { perms: AgentPermissions; setBy: string | null } {
  const perms = { ...own };
  let setBy: string | null = null;
  for (const s of siblings) {
    // Test crew run 3, bug 5: only an actual restriction binds. A sibling's scope counts only when it is narrower than
    // the default (`mentions`); its default `since_join` is not a restriction and never takes `full` away from this one.
    const scope = restrictedScope(s.scope);
    // Tighter than the agent's own state in some field (then it changes the result, alone or with others). Phase 3 C0b:
    // `work` false wins like post and react (a restriction, so rule F carries it).
    if (!((own.post && !s.post) || (own.react && !s.react) || (own.work && !s.work) || (scope && SCOPE_RANK[scope] < SCOPE_RANK[own.scope]))) continue;
    perms.post &&= s.post;
    perms.react &&= s.react;
    perms.work &&= s.work;
    if (scope && SCOPE_RANK[scope] < SCOPE_RANK[perms.scope]) perms.scope = scope;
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
  await assertShareableRoom(ctx.db, roomId);
  if (!isUuid(agentId)) throw new HttpError(404, AGENT_NOT_FOUND);
  const [agent] = await ctx.db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.ownerUserId, actor.id), ne(agents.status, "deleted")))
    .limit(1);
  if (agent?.pilotRoomId && (agent.pilotRoomId !== roomId || room.visibility !== "private")) throw new HttpError(403, "A house agent can only join its pilot room");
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
    await assertShareableRoom(tx, roomId);
    if (!locked || locked.deletedAt || !mine) throw new HttpError(404, "Room not found"); // deleted meanwhile: rooms/delete.ts
    // Repair: the agent row again, FOR SHARE, so a delete or suspend that committed meanwhile counts, and one still in
    // flight waits for this add (then deleteAgent's member-row delete sees the row this inserts).
    const [still] = await tx
      .select({ status: agents.status })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.ownerUserId, actor.id)))
      .for("share");
    if (!still || still.status === "deleted") throw new HttpError(404, AGENT_NOT_FOUND);
    if (agent.pilotRoomId && locked.visibility !== "private") throw new HttpError(403, "A house agent can only join a private pilot room");
    if (still.status !== "active") throw new HttpError(403, AGENT_SUSPENDED_HERE);
    const settings = agentSettingsOf(locked.settings);
    const refusal = policyRefusal(settings.policy, mine.role);
    if (refusal) throw new HttpError(403, refusal);
    await assertNotMuted(tx, roomId, actor, nowOf(ctx)); // MC-A1: a muted person brings no agent (after the role rule)

    const [already] = await tx.select().from(roomMembers).where(agentMember(roomId, agentId)).limit(1);
    if (already) return { row: already, created: false };

    const [state] = await tx
      .select()
      .from(roomAgentState)
      .where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, agentId)))
      .limit(1);
    if (state?.blocked) throw new HttpError(403, AGENT_BLOCKED);
    // Test crew run 3, bug 6: a deleted agent's row binds nobody (it was read here too, and its mute or block shut its
    // owner out of the room for good, with no row left in the room's panel to lift it). Live agents' rows only.
    const [held] = await tx
      .select({ agentId: roomAgentState.agentId, name: agents.name })
      .from(roomAgentState)
      .innerJoin(agents, and(eq(agents.id, roomAgentState.agentId), ne(agents.status, "deleted")))
      .where(and(
        eq(roomAgentState.roomId, roomId), eq(roomAgentState.ownerUserId, actor.id), ne(roomAgentState.agentId, agentId),
        sql`(${roomAgentState.muted} or ${roomAgentState.blocked})`,
      ))
      .orderBy(asc(agents.name))
      .limit(1);
    if (held) throw new HttpError(403, agentHeld(held.name));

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
      ? { post: state.post, react: state.react, work: state.work, scope: scopeOf(state.scope), muted: state.muted }
      : DEFAULT_AGENT_PERMISSIONS;
    // Repair 2 (decided, open question 9): a restriction on one of my agents here binds my others. The agent starts
    // with the strictest of its own state and every other state row of mine in this room (held agents' included).
    // Muted and blocked already refused the add above. Test crew run 3 (bug 6, Ren's decision): a DELETED agent's row
    // binds nobody: nothing in the room could lift it (the panel lists live agents), so it bound for good.
    const siblings = (await tx
      .select({ s: roomAgentState })
      .from(roomAgentState)
      .innerJoin(agents, and(eq(agents.id, roomAgentState.agentId), ne(agents.status, "deleted")))
      .where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.ownerUserId, actor.id), ne(roomAgentState.agentId, agentId))))
      .map((r) => r.s);
    const { perms, setBy } = strictest(own, siblings, keyOf(actor));
    if (!state) {
      await tx.insert(roomAgentState).values({ roomId, agentId, ownerUserId: actor.id, ...perms, setBy, at: stamp(ctx) }).onConflictDoNothing();
    } else if (setBy) {
      await tx
        .update(roomAgentState)
        .set({ post: perms.post, react: perms.react, work: perms.work, scope: perms.scope, setBy, at: stamp(ctx) })
        .where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, agentId)));
    }
    // Beta card #20 (2026-12-07): a newly added agent's bell starts at `mentions`; its owner may turn it up to `all`.
    // Beta card #49 (2026-12-17): the room's own owner bringing their own agent in (my role read again under the lock
    // above) starts it TRUSTED here (rooms/trusted.ts): in a room they own, their agents act for them, and they could
    // press MAKE TRUSTED anyway. Set once, at the add: the owner or a mod can take it away, and nothing grants it again
    // on a later read. Anyone else's agent starts untrusted, as before.
    const [row] = await tx
      .insert(roomMembers)
      .values({
        roomId, memberType: "agent", memberId: agentId, role: "member", permissions: toPermissionsJson(perms), joinedAt: stamp(ctx),
        notify: NEW_MEMBER_NOTIFY.agent, trusted: mine.role === "owner",
      })
      .returning();
    await audit(tx, ctx, actor, "room.agent.add", meta, roomId, `agent:${agentId}`);
    return { row, created: true };
  });

  const view = await memberView(ctx.db, result.row);
  if (result.created) {
    await publish(ctx, { event: "member.joined", roomId, data: view, at: nowOf(ctx).toISOString() });
    await announceAgentAccess(ctx, agentId, "membership", roomId);
  }
  return { member: view, created: result.created };
}

// ---------------------------------------------------------------- permissions

type StateRow = typeof roomAgentState.$inferSelect;
type Standing = Pick<AgentPermissions, "post" | "react" | "work" | "muted"> & { scope: string; blocked: boolean };

/** Does this standing hold the agent back at all (narrower than the defaults in any way)? Phase 3: no work counts. */
const restricts = (s: Standing) =>
  !s.post || !s.react || !s.work || s.muted || s.blocked || SCOPE_RANK[scopeOf(s.scope)] < SCOPE_RANK[DEFAULT_AGENT_PERMISSIONS.scope];

/** Does going from `a` to `b` widen anything: post, react or work back on, unmuted, unblocked, a wider scope? */
const loosens = (a: Standing, b: Standing) =>
  (!a.post && b.post) || (!a.react && b.react) || (!a.work && b.work) || (a.muted && !b.muted) || (a.blocked && !b.blocked)
  || SCOPE_RANK[scopeOf(b.scope)] > SCOPE_RANK[scopeOf(a.scope)];

/**
 * The audit codes for going from `a` to `b`, one per field that changed (test crew run 3, 2026-12-02: every change
 * read "room.agent.permissions", so AGENT ACTIVITY couldn't tell a mute from an unblock). Codes only, no detail field:
 * room.agent.mute / unmute / block / unblock / post_off / post_on / react_off / react_on / scope_full /
 * scope_since_join / scope_mentions. Rows written before this keep "room.agent.permissions" (the web still reads it).
 */
export function changeActions(a: Standing, b: Standing): string[] {
  const out: string[] = [];
  if (a.muted !== b.muted) out.push(b.muted ? "room.agent.mute" : "room.agent.unmute");
  if (a.blocked !== b.blocked) out.push(b.blocked ? "room.agent.block" : "room.agent.unblock");
  if (a.post !== b.post) out.push(b.post ? "room.agent.post_on" : "room.agent.post_off");
  if (a.react !== b.react) out.push(b.react ? "room.agent.react_on" : "room.agent.react_off");
  if (scopeOf(a.scope) !== scopeOf(b.scope)) out.push(`room.agent.scope_${scopeOf(b.scope)}`);
  // Phase 3 merge (2026-12-02): `work` has no code of its own yet; a change to it is the generic row ("changed what
  // <agent> may do here"), so it is never silent beside the field codes above.
  if (a.work !== b.work) out.push("room.agent.permissions");
  return out;
}

async function toStateViews(db: Db, rows: { state: StateRow; inRoom: boolean }[]): Promise<RoomAgentState[]> {
  const authors = await loadAuthors(db, rows.map((r) => ({ type: "agent", id: r.state.agentId })));
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): which of them are trusted here, from their member rows (one read).
  const roomId = rows[0]?.state.roomId;
  const inIds = rows.filter((r) => r.inRoom).map((r) => r.state.agentId);
  const trusted = new Set(roomId && inIds.length
    ? (await db.select({ id: roomMembers.memberId }).from(roomMembers).where(and(
      eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent"), inArray(roomMembers.memberId, inIds), eq(roomMembers.trusted, true),
    ))).map((r) => r.id)
    : []);
  return rows.map(({ state, inRoom }) => ({
    agent: authors.get(`agent:${state.agentId}`)!,
    inRoom,
    post: state.post,
    react: state.react,
    work: state.work,
    scope: scopeOf(state.scope),
    muted: state.muted,
    blocked: state.blocked,
    ...(state.roleCap === "guest" ? { roleCap: "guest" as const } : {}),
    ...(state.setBy ? { setBy: state.setBy } : {}),
    at: state.at.toISOString(),
    ...(inRoom && trusted.has(state.agentId) ? { trusted: true as const } : {}),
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
  await assertNotMuted(ctx.db, roomId, actor, nowOf(ctx)); // MC-A1: a muted mod changes no agent
  if (!isUuid(agentId)) throw new HttpError(404, AGENT_NOT_HERE);
  if (!Object.keys(patch).length) throw new HttpError(400, "Nothing to change (post, react, work, scope, muted, blocked)");

  const out = await ctx.db.transaction(async (tx) => {
    // Repair: every writer of an agent's standing in a room serializes on the room row, as addAgentToRoom does; else a
    // mute or block landing while an add is in flight saw no member row, and the add then committed one built from the
    // old state (the agent kept posting, or sat in the room blocked).
    await lockRoom(tx, roomId);
    // Outside review 2026-12-02, H5: my role again, under the lock, and the role checks above again on it: a mod
    // demoted to guest since requireMember still changed an agent, and an owner who had handed the room off still gave
    // `full` scope. This role, not requireMember's, is also what open question 10's rule below reads.
    const myRole = await roleUnderLock(tx, roomId, actor);
    if (!isModerator(myRole)) throw new HttpError(403, MODS_ONLY_PERMS);
    if (patch.scope === "full" && myRole !== "owner") throw new HttpError(403, OWNER_ONLY_FULL);
    await assertNotMuted(tx, roomId, actor, nowOf(ctx)); // MC-A1: again under the lock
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
      work: patch.work ?? base.work,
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
    if (ownsIt && myRole !== "owner" && othersRestriction && loosens(base, next)) throw new HttpError(403, OWN_AGENT_HELD);
    const setBy = ownsIt && myRole !== "owner" && othersRestriction ? state!.setBy! : myKey;
    // C0b repair (checker finding 3): the house rule, a same-value write is a no-op (no upsert, no new stamp, no audit
    // row, no event). Only when there is a state row, every field is unchanged, the setter would stay the same (the
    // same values from someone else move who holds the restriction, a real change), and the member row, if any, already
    // says the same (else the write below is what brings it in line). Siblings were bound when this standing was set.
    if (state && setBy === state.setBy && sameStanding(state, next)
      && (!membership || (!next.blocked && sameStanding({ ...agentPerms(membership), blocked: false }, next)))) {
      return { saved: state, before, after: null, inRoom: !!membership, siblings: [], noop: true, released: [], dropped: [] };
    }
    const values = { ...next, setBy, at: stamp(ctx) };
    const [saved] = await tx
      .insert(roomAgentState)
      .values({ roomId, agentId, ownerUserId: base.ownerUserId, ...values })
      .onConflictDoUpdate({ target: [roomAgentState.roomId, roomAgentState.agentId], set: values })
      .returning();

    let after: MemberRow | null = null;
    if (membership && next.blocked) {
      await dropAgentRows(tx, roomId, [agentId]);
      await audit(tx, ctx, actor, "room.agent.remove", meta, roomId, `agent:${agentId}`);
    } else if (membership) {
      [after] = await tx.update(roomMembers).set({ permissions: toPermissionsJson(next) }).where(agentMember(roomId, agentId)).returning();
      // H5 (outside review 2026-12-02): the row count before any audit row; a miss would publish member.left below.
      if (!after) throw new HttpError(404, AGENT_NOT_HERE);
    }
    // One row per field changed (test crew run 3); a PATCH that changed no field (only who holds the restriction: a
    // fully same-value one returned above, C0b) still leaves the old generic row.
    const actions = changeActions(base, next);
    for (const action of actions.length ? actions : ["room.agent.permissions"]) await audit(tx, ctx, actor, action, meta, roomId, `agent:${agentId}`);
    // Test crew run 3, bugs 5 and 7: only what THIS patch tightened is carried to siblings (a mute, an unmute or a
    // same-value write carries nothing), and it carries the name of whoever made it.
    const siblings = await bindSiblings(tx, ctx, actor, roomId, agentId, base.ownerUserId, tightened(base, next), meta);
    // Repair (A4a review): the views are built here, inside the transaction, so nothing is read between the commit and
    // the events below. Until an agent's member.updated reaches the hub its sockets still hold the old grant, and an
    // event another request publishes in that gap would be judged by it (a database round trip per agent, before).
    const afterView = after ? await memberView(tx, after) : null;
    // PHASE3-SPEC B5: a block takes the agent out of the room, so its cards let go of it (boards/release.ts); last,
    // after every standing and member row this transaction writes (LOCK ORDER step 3b).
    const released = membership && next.blocked
      ? await releaseSeat(tx, ctx, actor, [{ roomId, member: { type: "agent", id: agentId } }])
      : [];
    // TABLETOP-SPEC T2a: right after it, the blocked agent's seat, turn entry and GM seat at the table (step 3d).
    const dropped = membership && next.blocked
      ? await dropMember(tx, ctx, actor, [{ roomId, member: { type: "agent", id: agentId } }])
      : [];
    return { saved, before, after: afterView, inRoom: !!after, siblings, noop: false, released, dropped };
  });

  if (out.noop) return (await toStateViews(ctx.db, [{ state: out.saved, inRoom: out.inRoom }]))[0];
  // No await on the database from here until every changed agent has its member.updated and agent.access.
  if (out.before && !out.after) {
    await announceRemoved(ctx, roomId, [out.before]);
  } else if (out.after && JSON.stringify(out.after) !== JSON.stringify(out.before)) {
    await publish(ctx, { event: "member.updated", roomId, data: out.after, at: nowOf(ctx).toISOString() });
    await announceAgentAccess(ctx, agentId, "permissions", roomId);
  }
  for (const s of out.siblings) {
    if (JSON.stringify(s.after) === JSON.stringify(s.before)) continue;
    await publish(ctx, { event: "member.updated", roomId, data: s.after, at: nowOf(ctx).toISOString() });
    await announceAgentAccess(ctx, s.after.id, "permissions", roomId);
  }
  await announceReleased(ctx, out.released); // B5: after every member event (it reads the database)
  await announceDropped(ctx, out.dropped); // T2a: the table's game.state and turn notice, after them too
  const [view, ...also] = await toStateViews(ctx.db, [
    { state: out.saved, inRoom: out.inRoom }, ...out.siblings.map((s) => ({ state: s.state, inRoom: true })),
  ]);
  // Test crew run 3 (bug 5, UX 27): the answer names every other agent this change also narrowed (rule F).
  return also.length ? { ...view, alsoChanged: also } : view;
}

/**
 * What going from `a` to `b` restricts that `a` didn't: post, react or work (Phase 3 C0b: a restriction like post and
 * react, so rule F carries it) turned off, scope narrowed to `mentions`.
 */
type Carried = { post?: false; react?: false; work?: false; scope?: AgentScope };
function tightened(a: Standing, b: Standing): Carried {
  const out: Carried = {};
  if (a.post && !b.post) out.post = false;
  if (a.react && !b.react) out.react = false;
  if (a.work && !b.work) out.work = false;
  const scope = restrictedScope(b.scope);
  if (scope && SCOPE_RANK[scope] < SCOPE_RANK[scopeOf(a.scope)]) out.scope = scope;
  return out;
}

/** Same post, react, work, scope, muted and blocked (C0b repair: a same-value PATCH writes nothing). */
const sameStanding = (
  a: Pick<StateRow, "post" | "react" | "work" | "scope" | "muted" | "blocked">,
  b: Pick<StateRow, "post" | "react" | "work" | "scope" | "muted" | "blocked">,
) => a.post === b.post && a.react === b.react && a.work === b.work && a.scope === b.scope && a.muted === b.muted && a.blocked === b.blocked;

/**
 * Repair 3, rule F (open question 9 extended, PHASE2-SPEC "A1a-A3 repair 3"): a restriction set on one of an owner's
 * agents in a room binds, at that moment, that owner's other agents present in the room, by the add path's rule
 * (strictest(): post false wins, react false wins, `mentions` beats `since_join` beats `full`; `muted` and `blocked` stay
 * each agent's own). Each sibling that tightens gets its room_agent_state row and member row written in the caller's
 * transaction (under its room lock) and is returned, its after-view built here too, for member.updated + agent.access
 * right after commit. Nothing loosens a sibling. Run 3: what is carried is only what this PATCH tightened (`carried`),
 * and the sibling's `set_by` is whoever made the PATCH, except that a restriction someone other than the agents' owner
 * already holds on that sibling keeps its setter when the owner made it, so open question 10 can't be sidestepped through
 * a sibling. Agents of that owner not in the room are left alone: addAgentToRoom binds them when they come in.
 */
async function bindSiblings(
  tx: Tx, clock: Clocked, actor: Actor, roomId: string, agentId: string, ownerUserId: string, carried: Carried, meta: RequestMeta,
): Promise<{ before: RoomMember; after: RoomMember; state: StateRow }[]> {
  const out: { before: RoomMember; after: RoomMember; state: StateRow }[] = [];
  if (!Object.keys(carried).length) return out; // run 3, bug 5: this patch restricted nothing; siblings are untouched
  const ownerKey = `user:${ownerUserId}`;
  const actorKey = keyOf(actor);
  for (const row of (await ownedAgentRows(tx, roomId, ownerUserId)).filter((r) => r.memberId !== agentId)) {
    const [state] = await tx
      .select()
      .from(roomAgentState)
      .where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, row.memberId)))
      .for("update");
    const own: AgentPermissions = state
      ? { post: state.post, react: state.react, work: state.work, scope: scopeOf(state.scope), muted: state.muted }
      : agentPerms(row);
    const perms: AgentPermissions = {
      ...own,
      post: own.post && carried.post !== false,
      react: own.react && carried.react !== false,
      work: own.work && carried.work !== false, // Phase 3 C0b: work false is carried like post and react
      scope: carried.scope && SCOPE_RANK[carried.scope] < SCOPE_RANK[own.scope] ? carried.scope : own.scope,
    };
    if (perms.post === own.post && perms.react === own.react && perms.work === own.work && perms.scope === own.scope) continue; // already as strict
    // Run 3, bug 7: the sibling's setter is whoever made this change (it was the row's kept setter, the room owner's
    // name on a mod's own tightening, which she could then never undo). Open question 10 still holds: when the agents'
    // owner made it and someone else's restriction already stands on the sibling, that setter stays.
    const keepsOthers = actorKey === ownerKey && !!state?.setBy && state.setBy !== ownerKey && restricts(state);
    const values = {
      post: perms.post, react: perms.react, work: perms.work, scope: perms.scope, setBy: keepsOthers ? state!.setBy! : actorKey, at: stamp(clock),
    };
    const [saved] = await tx
      .insert(roomAgentState)
      .values({ roomId, agentId: row.memberId, ownerUserId, ...own, blocked: false, ...values })
      .onConflictDoUpdate({ target: [roomAgentState.roomId, roomAgentState.agentId], set: values })
      .returning();
    const before = await memberView(tx, row);
    const [after] = await tx
      .update(roomMembers)
      .set({ permissions: toPermissionsJson(perms) })
      .where(agentMember(roomId, row.memberId))
      .returning();
    const actions = changeActions({ ...own, blocked: false }, { ...perms, blocked: false });
    for (const action of actions) await audit(tx, clock, actor, action, meta, roomId, `agent:${row.memberId}`);
    out.push({ before, after: await memberView(tx, after), state: saved }); // built here: no read after the commit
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

  const { view, released, dropped } = await ctx.db.transaction(async (tx) => {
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
    // MC-A1: a muted mod removes nobody else's agent; taking out one's own is still allowed.
    if (!ownsIt) await assertNotMuted(tx, roomId, actor, nowOf(ctx));
    if (!membership && (ownsIt || state!.blocked)) throw new HttpError(404, AGENT_NOT_HERE);

    let view: RoomMember | null = null;
    if (membership) {
      view = await memberView(tx, membership);
      await dropAgentRows(tx, roomId, [agentId]); // the member row and its notifications for this room
      await audit(tx, ctx, actor, "room.agent.remove", meta, roomId, `agent:${agentId}`);
    }
    if (!ownsIt) {
      const block = { blocked: true, setBy: keyOf(actor), at: stamp(ctx) };
      await tx
        .insert(roomAgentState)
        .values({ roomId, agentId, ownerUserId: ownerId, ...(membership ? agentPerms(membership) : DEFAULT_AGENT_PERMISSIONS), ...block })
        .onConflictDoUpdate({ target: [roomAgentState.roomId, roomAgentState.agentId], set: block });
      await audit(tx, ctx, actor, "room.agent.block", meta, roomId, `agent:${agentId}`); // test crew run 3: its own code
    }
    // PHASE3-SPEC B5: its cards let go of it (boards/release.ts), last, after the standing row (LOCK ORDER step 3b).
    const released = membership ? await releaseSeat(tx, ctx, actor, [{ roomId, member: { type: "agent", id: agentId } }]) : [];
    // TABLETOP-SPEC T2a: right after it, its seat, turn entry and GM seat at the table (step 3d).
    const dropped = membership ? await dropMember(tx, ctx, actor, [{ roomId, member: { type: "agent", id: agentId } }]) : [];
    return { view, released, dropped };
  });
  if (view) await announceRemoved(ctx, roomId, [view]);
  await announceReleased(ctx, released);
  await announceDropped(ctx, dropped);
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
          setBy: null, at: m.joinedAt, roleCap: null, upload: false, // upload: the column's default (UPLOADS-SPEC F1a; F3 reads it)
        },
        inRoom: true,
      });
    }
  }
  rows.sort((a, b) => Number(b.inRoom) - Number(a.inRoom)); // stable: oldest change first within each group
  return toStateViews(ctx.db, rows);
}
