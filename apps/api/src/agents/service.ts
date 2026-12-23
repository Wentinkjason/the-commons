// What: a person's own agents (PHASE2-SPEC A1a): create (with its first key), list, edit, rotate or revoke the key,
// delete. People only; someone else's agent, or a deleted one, is 404.
// Why: an agent is a member with a named human owner. Its key is shown once (create, rotate) and only its SHA-256
// is stored (agents/keys.ts). Caps hold under FOR UPDATE on the owner's users row, so concurrent creates can't slip
// past them: 5 live agents, 5 created in any 24 hours counting deleted ones (409). A person with a suspended agent
// can't create another (403) or delete that one (409): suspension isn't escaped by starting over.
// Delete is a tombstone: status 'deleted', key nulled, out of every room (member.left), name held 30 days, and its
// old messages read author.gone = true.
// Every write audits in its own transaction; targets hold ids (agent:<id>), never keys.
// Repair 2 (2026-12-01): the tombstone locks the agent row before reading its memberships, so an add that committed
// meanwhile gets its member.left too.
// Repair 3's rule C (no agent name overlapping a person's or live agent's at a word boundary) was removed by "A3
// mentions by id" (PHASE2-SPEC): typed "@name" text never reaches an agent, so names need only the one-name rule.
// How to tell it works: agents/agents.test.ts.
// A1b: an agent reads itself (getAgentSelf, MCP whoami in A6) and may change only its own avatar (updateAgentSelf);
// key use (last used, allowed_cidrs, new_ip) is agents/auth.ts.
// PHASE3-SPEC B5 (2026-12-03): deleteAgent releases the agent's card assignments in every room it leaves
// (boards/release.ts releaseSeat, in the same transaction, before holdName).
// Key expiry (2026-12-22, an outside security review; agents/key-expiry.test.ts): create and rotate take the new key's
// lifetime (keyLifetimeDays: 30, 90 or 365; absent or null = never, the default), counted from that moment on the app
// clock. A rotate never carries the old key's end over: a new key is a new choice, and a key copied forward would be born
// with less time than the owner just picked. The end can't be edited on an existing key (PATCH refuses the field): a
// longer life for a key that may have leaked would undo the reason for setting one; ROTATE KEY with a new choice is the
// way. Rotate, revoke and delete clear the end and its notice with the other key columns.
// What makes it stale: A4a (agent.access must close
// sockets on rotate, revoke and delete), Phase 3 (second key, grace rotation). A5b's site-admin suspend is
// admin/service.ts; the HAS_SUSPENDED and SUSPENDED_NO_DELETE checks here are what keep the owner from escaping it.
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  agentNameProblem, KEY_LIFETIME_DAYS, normalizeSignature, type Actor, type AgentSelfView, type AgentView, type AgentWebhookView, type CreatedAgentKey,
  type KeyLifetimeDays, type RoomMember, type SpriteAvatar,
} from "@commons/shared";
import { agentWebhookNotices, agentWebhooks, agents, notifications, roomMembers, users } from "../db/schema.js";
import { toWebhookView, webhookRowsOf } from "../webhooks/view.js";
import { HttpError } from "../errors.js";
import {
  announceAgentAccess, audit, canonId, isUuid, lockRooms, memberView, publish, publishMemberUpdated, type Ctx, type RequestMeta,
  type Tx,
} from "../core/common.js";
import { claimName, holdName } from "../core/names.js";
import { msOf, nowOf, stamp } from "../core/clock.js";
import { releaseTitles } from "../honors/service.js"; // card #15, ruling 8: a deleted agent's titles go with it
import { parseAvatar, serializeAvatar } from "../accounts/avatar.js";
import { endSql, keyExpired, keyExpiryFrom, newKey, NO_KEY_COLUMNS, type AgentRow } from "./keys.js";
import { announceReleased, releaseSeat } from "../boards/release.js";
import { announceDropped, dropMember, type Dropped } from "../tabletop/seats.js"; // TABLETOP-SPEC T2a: beside each releaseSeat
import type { CardRow } from "../boards/service.js";
import { normalizeCidrs } from "./cidr.js";
import { endAgentFriendships } from "../friends/service.js";
import { revokeAgentGrants } from "../oauth/service.js";

/** 10 since 2026-12-17: the owner had five and no room for a sixth (Gemini); it was 5. The web's copy is pages/agents-state.ts. */
export const AGENT_LIVE_CAP = 10;
export const AGENT_DAILY_CAP = 10;
export const MODEL_LABEL_MAX = 60;
export const DESCRIPTION_MAX = 500;

export const AGENT_NOT_FOUND = "Agent not found";
export const PEOPLE_ONLY = "Only people manage agents";
export const HAS_SUSPENDED = "One of your agents is suspended";
export const SUSPENDED_NO_DELETE = "A suspended agent can't be deleted";
/** Key expiry (2026-12-22): the 400 for any keyLifetimeDays but the offered ones. */
export const KEY_LIFETIME_WORDS =
  `keyLifetimeDays is ${KEY_LIFETIME_DAYS.join(", ")} (days), or null or left out for a key that never expires`;

/** A request's keyLifetimeDays: one of KEY_LIFETIME_DAYS, or null for never (absent too); anything else is 400. */
export function cleanKeyLifetime(v: unknown): KeyLifetimeDays | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "number" && (KEY_LIFETIME_DAYS as readonly number[]).includes(v)) return v as KeyLifetimeDays;
  throw new HttpError(400, KEY_LIFETIME_WORDS);
}

/**
 * `webhook` (WEBHOOK-SPEC 5.1): the agent's address as its owner sees it; passed only by the owner's GET /agents and the
 * webhook routes, never by the agent's own views (toSelfView builds from this without it).
 * Key expiry (2026-12-22): `keyExpiresAt` while the key has an end, and `keyExpired` once `nowMs` (the app clock; every
 * owner's view passes it) has reached it. toSelfView passes none: the agent's own view carries no key fields.
 */
export function toAgentView(a: AgentRow, webhook?: AgentWebhookView, nowMs?: number): AgentView {
  const avatar = parseAvatar(a.avatar);
  return {
    id: a.id,
    name: a.name,
    ...(avatar?.kind === "sprite" ? { avatar } : {}),
    ...(a.modelLabel ? { modelLabel: a.modelLabel } : {}),
    ...(a.description ? { description: a.description } : {}),
    ...(a.signature ? { signature: a.signature } : {}),
    status: a.status === "suspended" ? "suspended" : "active",
    allowedCidrs: a.allowedCidrs,
    hasKey: a.keyHash != null,
    ...(a.pilotRoomId ? { pilot: true as const } : {}),
    ...(a.keyCreatedAt && a.keyHash ? { keyCreatedAt: a.keyCreatedAt.toISOString() } : {}),
    ...(a.keyExpiresAt && a.keyHash ? { keyExpiresAt: a.keyExpiresAt.toISOString() } : {}),
    ...(a.keyHash && nowMs !== undefined && keyExpired(a, nowMs) ? { keyExpired: true as const } : {}),
    ...(a.keyLastUsedAt ? { keyLastUsedAt: a.keyLastUsedAt.toISOString() } : {}),
    ...(a.keyLastUsedIp ? { keyLastUsedIp: a.keyLastUsedIp } : {}),
    createdAt: a.createdAt.toISOString(),
    ...(webhook ? { webhook } : {}),
  };
}

function requirePerson(actor: Actor) {
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY);
}

/**
 * Mine and not deleted, else 404 (someone else's agent must look exactly like no agent). Exported for the webhook routes
 * (webhooks/service.ts), which answer the same 404.
 */
export async function ownAgent(ctx: Pick<Ctx, "db">, actor: Actor, id: string): Promise<AgentRow> {
  id = canonId(id);
  requirePerson(actor);
  if (!isUuid(id)) throw new HttpError(404, AGENT_NOT_FOUND);
  const [row] = await ctx.db
    .select()
    .from(agents)
    .where(and(eq(agents.id, id), eq(agents.ownerUserId, actor.id), ne(agents.status, "deleted")))
    .limit(1);
  if (!row) throw new HttpError(404, AGENT_NOT_FOUND);
  return row;
}

// ---------------------------------------------------------------- field rules

function cleanName(name: string): string {
  const problem = agentNameProblem(name);
  if (problem) throw new HttpError(400, problem);
  return name.trim();
}

/** Agent avatars are sprites only (shown in the agent frame); a photo URL would let an agent wear a face. */
function cleanAvatar(avatar: SpriteAvatar | null): string | null {
  if (avatar === null) return null;
  if ((avatar as { kind?: unknown }).kind !== "sprite") throw new HttpError(400, "Agent avatars are sprites only");
  const a = serializeAvatar(avatar);
  if (!a.ok) throw new HttpError(400, a.error);
  return a.value;
}

/** Profiles (2026-12-02): the shared signature rule (2 lines, 140 characters, the body's invisible and key rules). */
function cleanSignature(v: unknown): string | null {
  const s = normalizeSignature(v);
  if (!s.ok) throw new HttpError(400, s.error);
  return s.value;
}

function cleanText(v: string | null, max: number, field: string): string | null {
  if (v === null) return null;
  const t = v.trim();
  if ([...t].length > max) throw new HttpError(400, `${field} max out at ${max} characters`);
  return t || null;
}

// ---------------------------------------------------------------- reads

export async function listAgents(ctx: Ctx, actor: Actor): Promise<AgentView[]> {
  requirePerson(actor);
  const rows = await ctx.db
    .select()
    .from(agents)
    .where(and(eq(agents.ownerUserId, actor.id), ne(agents.status, "deleted")))
    .orderBy(asc(agents.createdAt), asc(agents.id));
  // WEBHOOK-SPEC 5.1: the owner's list carries each agent's webhook address (never its secret).
  const hooks = await webhookRowsOf(ctx.db, rows.map((r) => r.id));
  return rows.map((r) => {
    const w = hooks.get(r.id);
    return toAgentView(r, w ? toWebhookView(w, r, msOf(ctx)) : undefined, msOf(ctx));
  });
}

// ---------------------------------------------------------------- writes

type NewAgentInput = {
  name: string; avatar?: SpriteAvatar | null; modelLabel?: string | null; description?: string | null;
  keyLifetimeDays?: KeyLifetimeDays | null; // key expiry (2026-12-22): the first key's lifetime; none = never
};
type PilotIdentity = { roomId: string; model: string; persona?: string };
async function makeAgentRow(
  ctx: Ctx,
  actor: Actor,
  input: NewAgentInput,
  meta: RequestMeta, k?: ReturnType<typeof newKey>, pilot?: PilotIdentity,
): Promise<AgentRow> {
  requirePerson(actor);
  const name = cleanName(input.name);
  const avatar = input.avatar === undefined ? null : cleanAvatar(input.avatar);
  const modelLabel = cleanText(input.modelLabel ?? null, MODEL_LABEL_MAX, "Model labels");
  const description = cleanText(input.description ?? null, DESCRIPTION_MAX, "Descriptions");

  const row = await ctx.db.transaction(async (tx) => {
    // Serialize this owner's creates: the caps below read, then insert, and two racing creates must not both pass.
    const [owner] = await tx.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, actor.id)).for("update");
    if (!owner || owner.deletedAt) throw new HttpError(404, "No such user");
    if (pilot) {
      const [existing] = await tx.select({ id: agents.id }).from(agents).where(and(
        eq(agents.ownerUserId, actor.id), eq(agents.pilotRoomId, pilot.roomId), ne(agents.status, "deleted"),
      )).limit(1);
      if (existing) throw new HttpError(409, "You already have a house agent in this pilot room");
    }
    const created = stamp(ctx); // the agent and its first key, one time (the app clock's, PHASE3-SPEC C0a)
    const keyEnd = k ? keyExpiryFrom(msOf(ctx), input.keyLifetimeDays) : null; // key expiry: counted from now
    const dayAgo = new Date(nowOf(ctx).getTime() - 24 * 60 * 60 * 1000).toISOString();
    const [c] = await tx
      .select({
        live: sql<number>`count(*) filter (where ${agents.status} <> 'deleted')::int`.mapWith(Number),
        today: sql<number>`count(*) filter (where ${agents.createdAt} > ${dayAgo}::timestamptz)::int`.mapWith(Number),
        suspended: sql<number>`count(*) filter (where ${agents.status} = 'suspended')::int`.mapWith(Number),
      })
      .from(agents)
      .where(eq(agents.ownerUserId, actor.id));
    if (c.suspended > 0) throw new HttpError(403, HAS_SUSPENDED);
    if (c.live >= AGENT_LIVE_CAP) throw new HttpError(409, `You can have ${AGENT_LIVE_CAP} agents; delete one first`);
    if (c.today >= AGENT_DAILY_CAP) throw new HttpError(409, `You can create ${AGENT_DAILY_CAP} agents a day; try again tomorrow`);
    const [row] = await tx
      .insert(agents)
      .values({
        ownerUserId: actor.id, name, avatar, modelLabel, description,
        ...(k ? { keyHash: k.hash, keyPrefix: k.prefix, keyCreatedAt: created } : {}),
        ...(keyEnd ? { keyExpiresAt: endSql(keyEnd) } : {}),
        ...(pilot ? { pilotRoomId: pilot.roomId, pilotModel: pilot.model, pilotPersona: pilot.persona ?? null } : {}),
        createdAt: created,
      })
      .returning();
    await claimName(tx, ctx.names, { type: "agent", id: row.id }, name, ctx);
    await audit(tx, ctx, actor, "agent.create", meta, undefined, `agent:${row.id}`);
    return row;
  });
  return row;
}


export async function createAgent(ctx: Ctx, actor: Actor, input: NewAgentInput, meta: RequestMeta): Promise<CreatedAgentKey> {
  const k = newKey();
  return { agent: toAgentView(await makeAgentRow(ctx, actor, input, meta, k), undefined, msOf(ctx)), key: k.key };
}
export async function createPilotAgent(ctx: Ctx, actor: Actor, name: string, pilot: PilotIdentity, meta: RequestMeta): Promise<AgentView> {
  return toAgentView(await makeAgentRow(ctx, actor, { name, modelLabel: pilot.model }, meta, undefined, pilot), undefined, msOf(ctx));
}

export async function updateAgent(
  ctx: Ctx,
  actor: Actor,
  id: string,
  patch: {
    name?: string; avatar?: SpriteAvatar | null; modelLabel?: string | null; description?: string | null; allowedCidrs?: string[];
    signature?: string | null;
  },
  meta: RequestMeta,
): Promise<AgentView> {
  id = canonId(id);
  const initial = await ownAgent(ctx, actor, id); // 404 first for someone else's (or no) agent; the compared row is read under lock below
  const set: Partial<typeof agents.$inferInsert> = {};
  if (patch.name !== undefined) set.name = cleanName(patch.name);
  if (patch.avatar !== undefined) set.avatar = cleanAvatar(patch.avatar);
  if (patch.modelLabel !== undefined) {
    if (initial.pilotRoomId) throw new HttpError(403, "Set the model on the house agent's OpenRouter connection");
    set.modelLabel = cleanText(patch.modelLabel, MODEL_LABEL_MAX, "Model labels");
  }
  if (patch.description !== undefined) set.description = cleanText(patch.description, DESCRIPTION_MAX, "Descriptions");
  if (patch.allowedCidrs !== undefined) set.allowedCidrs = normalizeCidrs(patch.allowedCidrs);
  if (patch.signature !== undefined) set.signature = cleanSignature(patch.signature);
  if (Object.keys(set).length === 0) {
    throw new HttpError(400, "Nothing to update (name, avatar, modelLabel, description, allowedCidrs, signature)");
  }
  return onePerAgent(id, async () => {
    const { before, after } = await ctx.db.transaction(async (tx) => {
      const before = await lockAgentRow(tx, id);
      // Profiles repair (2026-12-02, review "privacy-and-links", finding 5): a signature equal to the stored one is no
      // write and no audit row (same-value writes are no-ops, as on PATCH /me); a save of nothing else stops here.
      if (set.signature !== undefined && set.signature === before.signature) delete set.signature;
      if (Object.keys(set).length === 0) return { before, after: before };
      const [row] = await tx
        .update(agents)
        .set(set)
        .where(and(eq(agents.id, id), ne(agents.status, "deleted")))
        .returning();
      if (!row) throw new HttpError(404, AGENT_NOT_FOUND);
      if (set.name !== undefined) await claimName(tx, ctx.names, { type: "agent", id }, set.name, ctx);
      await audit(tx, ctx, actor, "agent.update", meta, undefined, `agent:${id}`);
      return { before, after: row };
    });
    // A4a: its addresses changed, so its open sockets reconnect and meet the new list on upgrade (4401). First, before
    // publishMemberUpdated's reads (repair, A4a review): its sockets must not keep receiving across them.
    if (JSON.stringify(before.allowedCidrs) !== JSON.stringify(after.allowedCidrs)) await announceAgentAccess(ctx, id, "key");
    // What its RoomMember / Author shows changed: tell every room it's in (after commit, best-effort).
    if (memberFieldsChanged(before, after)) await publishMemberUpdated(ctx, { type: "agent", id });
    return toAgentView(after, undefined, msOf(ctx));
  });
}

/**
 * Review of run 2, finding 9 (bug 6's root cause on the agent routes): updateAgent and updateAgentSelf compared the
 * result with a row read before their transaction, so a save landing in between (the owner's and the agent's own, or
 * two owner tabs) wrote the old value back and announced nothing, leaving every screen on a value no longer stored.
 * Now each reads the row it replaces FOR UPDATE inside its transaction (a single agent row: outside the lock chain,
 * core/common.ts), and saves of one agent run one at a time in this process, each with its member.updated, so the last
 * event sent carries the last state committed (the same per-process limit as PATCH /me).
 */
async function lockAgentRow(tx: Tx, id: string): Promise<AgentRow> {
  const [row] = await tx.select().from(agents).where(and(eq(agents.id, id), ne(agents.status, "deleted"))).for("update");
  if (!row) throw new HttpError(404, AGENT_NOT_FOUND); // deleted since the caller's check
  return row;
}

const memberFieldsChanged = (a: AgentRow, b: AgentRow) =>
  a.name !== b.name || (a.avatar ?? null) !== (b.avatar ?? null) || (a.modelLabel ?? null) !== (b.modelLabel ?? null);

const agentSaveQueue = new Map<string, Promise<unknown>>();
function onePerAgent<T>(id: string, job: () => Promise<T>): Promise<T> {
  const prev = agentSaveQueue.get(id) ?? Promise.resolve();
  const run = prev.then(job, job);
  const tail = run.catch(() => undefined);
  agentSaveQueue.set(id, tail);
  void tail.then(() => {
    if (agentSaveQueue.get(id) === tail) agentSaveQueue.delete(id);
  });
  return run;
}

/** A new key; the old one stops working in the same statement (one key per agent). Shown only in this response. */
export async function rotateKey(
  ctx: Ctx, actor: Actor, id: string, meta: RequestMeta, opts: { keyLifetimeDays?: KeyLifetimeDays | null } = {},
): Promise<CreatedAgentKey> {
  id = canonId(id);
  const existing = await ownAgent(ctx, actor, id);
  if (existing.pilotRoomId) throw new HttpError(403, "A house agent cannot issue a Commons API key");
  const k = newKey();
  // Key expiry (2026-12-22): the new key's end is the lifetime chosen now, from now; never the old key's (see the header).
  const end = keyExpiryFrom(msOf(ctx), opts.keyLifetimeDays);
  const row = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(agents)
      .set({
        keyHash: k.hash, keyPrefix: k.prefix, keyCreatedAt: stamp(ctx), keyLastUsedAt: null, keyLastUsedIp: null,
        keyExpiresAt: end ? endSql(end) : null, keyExpiryNoticeAt: null,
      })
      .where(and(eq(agents.id, id), ne(agents.status, "deleted")))
      .returning();
    if (!row) throw new HttpError(404, AGENT_NOT_FOUND);
    await audit(tx, ctx, actor, "agent.key.rotate", meta, undefined, `agent:${id}`);
    await revokeAgentGrants(tx, ctx, actor, id, meta); // MCP OAuth (2026-12-17): a new key ends its OAuth grants too
    return row;
  });
  await announceAgentAccess(ctx, id, "key"); // A4a: sockets opened with the old key close (4401)
  return { agent: toAgentView(row, undefined, msOf(ctx)), key: k.key };
}

/** No key at all until the next rotate. Idempotent: revoking a revoked key changes and audits nothing. */
export async function revokeKey(ctx: Ctx, actor: Actor, id: string, meta: RequestMeta): Promise<AgentView> {
  id = canonId(id);
  const before = await ownAgent(ctx, actor, id);
  if (before.keyHash == null) return toAgentView(before, undefined, msOf(ctx));
  const row = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(agents)
      .set({ ...NO_KEY_COLUMNS })
      .where(and(eq(agents.id, id), ne(agents.status, "deleted")))
      .returning();
    if (!row) throw new HttpError(404, AGENT_NOT_FOUND);
    await audit(tx, ctx, actor, "agent.key.revoke", meta, undefined, `agent:${id}`);
    await revokeAgentGrants(tx, ctx, actor, id, meta); // MCP OAuth (2026-12-17): so do its OAuth grants
    return row;
  });
  await announceAgentAccess(ctx, id, "key"); // A4a: its open sockets close (4401)
  return toAgentView(row, undefined, msOf(ctx));
}

/** deleteAgent starts over this many times when the agent's rooms change under it, then answers 409. */
const ROOM_SET_RETRIES = 4;
export const ROOMS_CHANGED = "That agent's rooms changed while it was being deleted; try again";

/**
 * Tombstone. Leaves every room (member.left each, after commit); the name stays held NAME_HOLD_DAYS.
 * DELETE MY ACCOUNT (2026-12-06, accounts/delete.ts) passes `ownerGone`: the owner's account is going, so a suspended
 * agent goes too (a suspension holds the owner's hands, not the account's end; nothing of the agent is left to suspend).
 */
export async function deleteAgent(ctx: Ctx, actor: Actor, id: string, meta: RequestMeta, opts: { ownerGone?: boolean } = {}): Promise<void> {
  id = canonId(id);
  const before = await ownAgent(ctx, actor, id);
  const deletable = (status: string | undefined) => status === "active" || (opts.ownerGone === true && status === "suspended");
  if (!deletable(before.status)) throw new HttpError(409, SUSPENDED_NO_DELETE);
  // LOCK ORDER (core/common.ts): every room the agent is in (ascending id), THEN the agent row, then its member rows.
  // Before 2026-12-02 the agent row came first and its member rows were deleted under no room lock: against a post
  // that mentioned it (member row FOR SHARE, then the notification's FK lock on the agent) that was a deadlock.
  // The rooms are read before the transaction; if an add committed in between (a membership in a room we didn't
  // lock), we start over rather than lock that room after the agent row.
  let views: { roomId: string; view: RoomMember }[] | null = null;
  let released: CardRow[] = []; // PHASE3-SPEC B5: the cards that lost it as an assignee (boards/release.ts)
  let dropped: Dropped[] = []; // TABLETOP-SPEC T2a: the tables it left (tabletop/seats.ts)
  for (let attempt = 0; views === null; attempt++) {
    const roomIds = (await ctx.db
      .select({ roomId: roomMembers.roomId })
      .from(roomMembers)
      .where(and(eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, id)))).map((r) => r.roomId);
    views = await ctx.db.transaction(async (tx) => {
      await lockRooms(tx, roomIds);
      // Repair 2: the agent row next. An add in flight holds it FOR SHARE (rooms/agents.ts), so this waits for that add
      // to commit, and the membership read below (a new statement, READ COMMITTED) sees the row it inserted.
      const [locked] = await tx.select({ status: agents.status }).from(agents).where(eq(agents.id, id)).for("update");
      if (!deletable(locked?.status)) throw new HttpError(409, SUSPENDED_NO_DELETE); // suspended (or deleted) since the read above
      // RoomMember views are built before the delete, so member.left shows the agent as members last saw it.
      const memberships = await tx
        .select()
        .from(roomMembers)
        .where(and(eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, id)));
      if (memberships.some((m) => !roomIds.includes(m.roomId))) {
        if (attempt >= ROOM_SET_RETRIES) throw new HttpError(409, ROOMS_CHANGED);
        return null; // a room joined since the read above: end this transaction (nothing written) and start over
      }
      const views = await Promise.all(memberships.map(async (m) => ({ roomId: m.roomId, view: await memberView(tx, m) })));
      await tx
        .update(agents)
        .set({ status: "deleted", ...NO_KEY_COLUMNS, pilotPersona: null })
        .where(eq(agents.id, id));
      // Every row removed here gets its member.left: the delete returns what it removed, and the views cover it.
      const gone = await tx
        .delete(roomMembers)
        .where(and(eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, id)))
        .returning();
      for (const g of gone) if (!views.some((v) => v.roomId === g.roomId)) views.push({ roomId: g.roomId, view: await memberView(tx, g) });
      // A2: a removal deletes the agent's notifications for the room; a tombstone leaves every room.
      await tx.delete(notifications).where(eq(notifications.agentId, id));
      // FRIENDS (2026-12-06): a tombstone fires no cascade (friendships' pairs have no foreign key): its friendships end
      // and its live friend requests close here.
      await endAgentFriendships(tx, ctx, id);
      // B5: every room it leaves lets go of its cards: board locks come after the rooms, the agent row and its member
      // rows (LOCK ORDER step 3b; every one of those rooms is locked FOR UPDATE above, so no board write of theirs is
      // in flight), and before holdName, which stays the last lock this transaction waits for.
      const leaving = gone.map((g) => ({ roomId: g.roomId, member: { type: "agent" as const, id } }));
      released = await releaseSeat(tx, ctx, actor, leaving);
      // TABLETOP-SPEC T2a: right after it, its seats, turn entries and GM seats at those rooms' tables (step 3d, the
      // tables in id order), still before holdName.
      dropped = await dropMember(tx, ctx, actor, leaving);
      // WEBHOOK-SPEC 4.6: a tombstone isn't a row delete, so the cascade never fires: its address goes here, and its
      // pending notice is skipped (agent_off). A send in flight is cut by the sender on the agent.access published below.
      // LOCK ORDER step 5 (the webhook rows), after everything above and before holdName; only when it has an address
      // (a plain read: the agent row is held FOR UPDATE, so no owner's PUT can add one meanwhile).
      const [hook] = await tx.select({ agentId: agentWebhooks.agentId }).from(agentWebhooks).where(eq(agentWebhooks.agentId, id));
      if (hook) {
        await tx.delete(agentWebhooks).where(eq(agentWebhooks.agentId, id));
        await tx.update(agentWebhookNotices).set({ state: "skipped", lastError: "agent_off", finishedAt: stamp(ctx) })
          .where(and(eq(agentWebhookNotices.agentId, id), inArray(agentWebhookNotices.state, ["queued", "retry"])));
      }
      // Honors (card #15, ruling 8): its one-of-a-kind titles are released with it (a title.<slug>.release row each, as
      // the one deleting), so a deleted agent never holds a title another must be given. Unranked rows, before holdName.
      await releaseTitles(tx, actor, { type: "agent", id }, msOf(ctx), meta);
      // MCP OAuth (2026-12-17): a tombstone ends its OAuth grants (their rows only; before holdName, the last lock).
      await revokeAgentGrants(tx, ctx, actor, id, meta);
      await holdName(tx, id, ctx);
      await audit(tx, ctx, actor, "agent.delete", meta, undefined, `agent:${id}`);
      return views;
    });
  }
  const at = nowOf(ctx).toISOString();
  for (const { roomId, view } of views ?? []) await publish(ctx, { event: "member.left", roomId, data: view, at });
  await announceReleased(ctx, released);
  await announceDropped(ctx, dropped);
  // Test crew run 3 (UX 33): announced as a key change, so its sockets close 4401 ("your key is dead"), not 4403 (which
  // says reconnect and subscribe again, a try that could only be 401 and spends one of its address's bad-key tries).
  await announceAgentAccess(ctx, id, "key");
}

// ---------------------------------------------------------------- the agent itself (A1b)

/** Agent only; a person asking is 404 (there is no "me" agent for them). agents/arrival.ts (whoami's here and waiting) reads it too. */
export async function selfRow(ctx: Ctx, actor: Actor): Promise<{ agent: AgentRow; ownerName: string }> {
  if (actor.type !== "agent") throw new HttpError(404, AGENT_NOT_FOUND);
  const [row] = await ctx.db
    .select({ agent: agents, ownerName: users.displayName })
    .from(agents)
    .innerJoin(users, eq(users.id, agents.ownerUserId))
    .where(and(eq(agents.id, actor.id), ne(agents.status, "deleted")))
    .limit(1);
  if (!row) throw new HttpError(404, AGENT_NOT_FOUND);
  return row;
}

export function toSelfView(a: AgentRow, ownerName: string): AgentSelfView {
  const v = toAgentView(a);
  return {
    id: v.id, name: v.name,
    ...(v.avatar ? { avatar: v.avatar } : {}),
    ...(v.modelLabel ? { modelLabel: v.modelLabel } : {}),
    ...(v.description ? { description: v.description } : {}),
    ...(v.signature ? { signature: v.signature } : {}),
    status: v.status,
    owner: { id: a.ownerUserId, name: ownerName },
    createdAt: v.createdAt,
  };
}

/** GET /agents/me (and A6's whoami): who I am and who owns me. No key fields, no allowed addresses. */
export async function getAgentSelf(ctx: Ctx, actor: Actor): Promise<AgentSelfView> {
  const { agent, ownerName } = await selfRow(ctx, actor);
  return toSelfView(agent, ownerName);
}

/**
 * The agent's own picture (2026-12-05, MCP set_my_avatar): the field rules of an agent's self-edit, judged with no
 * database and no write, so both doors (PATCH /agents/me and set_my_avatar) refuse a picture or signature that doesn't
 * fit BEFORE it counts against the 6 an hour (agents/routes.ts SELF_EDITS_PER_HOUR: "a 400 doesn't"). Until then a
 * refused sprite was judged inside updateAgentSelf, after the limiter, and cost one of the six. Throws the same 400s
 * updateAgentSelf would.
 */
export function checkSelfPatch(patch: { avatar?: SpriteAvatar | null; signature?: string | null }): void {
  if (patch.avatar !== undefined) cleanAvatar(patch.avatar);
  if (patch.signature !== undefined) cleanSignature(patch.signature);
}

/**
 * PATCH /agents/me: the avatar only (sprite or null). Never name or description: a leaked key must not be able to
 * turn the agent into "Jason". Audited as the agent; member.updated to its rooms when the avatar changed.
 * MCP set_my_avatar (2026-12-05) calls it too, after the same limiter.
 */
export async function updateAgentSelf(
  ctx: Ctx, actor: Actor, patch: { avatar?: SpriteAvatar | null; signature?: string | null }, meta: RequestMeta,
): Promise<AgentSelfView> {
  const { ownerName } = await selfRow(ctx, actor);
  // Profiles (2026-12-02): the signature too, by the shared rule; the site writes "{Agent} · {Owner}'s agent" beside it.
  const set: Partial<typeof agents.$inferInsert> = {};
  if (patch.avatar !== undefined) set.avatar = cleanAvatar(patch.avatar);
  if (patch.signature !== undefined) set.signature = cleanSignature(patch.signature);
  if (Object.keys(set).length === 0) throw new HttpError(400, "Nothing to update (avatar, signature)");
  return onePerAgent(actor.id, async () => {
    // The row this save replaces, under its lock (finding 9), not the one selfRow read before the transaction.
    const { before, after } = await ctx.db.transaction(async (tx) => {
      const before = await lockAgentRow(tx, actor.id);
      // Profiles repair (2026-12-02): the same signature again, and nothing else, is no write and no audit row.
      if (set.avatar === undefined && set.signature === before.signature && before.status === "active") return { before, after: before };
      const [row] = await tx
        .update(agents)
        .set(set)
        .where(and(eq(agents.id, actor.id), eq(agents.status, "active")))
        .returning();
      if (!row) throw new HttpError(404, AGENT_NOT_FOUND);
      await audit(tx, ctx, actor, "agent.update", meta, undefined, `agent:${actor.id}`);
      return { before, after: row };
    });
    if ((before.avatar ?? null) !== (after.avatar ?? null)) await publishMemberUpdated(ctx, actor);
    return toSelfView(after, ownerName);
  });
}
