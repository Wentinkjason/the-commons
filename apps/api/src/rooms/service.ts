// S2 rooms: create, list mine (with unread), get, members, invites, leave, role changes.
// Every write takes an Actor and writes audit_log in the same transaction; live events publish after commit.
// Request ids (room, target member) are canonicalised (canonId) at each function's edge: core/id-case.test.ts.
// Works when: rooms.test.ts + dms/dms.test.ts + core/id-case.test.ts pass. Stale when: DMs grow past two people (then withDmPeers and the DM gates in leaveRoom/changeRole need rethinking).
// Phase 2 A2: GET /rooms lists an agent's rooms by name (activity order would leak hidden posts), a Room carries its
// agentSettings, an agent leaves through members/me, a person leaving takes their agents along, agents hold member or
// guest only, and an agent joins only through its owner (rooms/agents.ts), never an invite (rooms/agents.test.ts).
// Phase 2 A3: unread counts only what the member's read scope shows (unreadSql joins visibleSql; chat/scope.test.ts).
// Test crew run 2: createRoom trims the name and description, then counts UTF-16 units (accounts/run2.test.ts), and
// publishes the creator's member.joined so their other sockets get the room (bug 7, live/run2.test.ts).
// Room delete (2026-12-02, rooms/delete.ts): a deleted room's invite code is 410 (preview and accept), and accept takes
// the room row FOR KEY SHARE before it adds a member, so no member row lands in a room being deleted.
// Public rooms (2026-12-02, rooms/public.ts): the list, the join without a code and the owner's switch live there;
// createRoom makes a room private unless the request says public (rooms/public.test.ts).
// Outside review 2026-12-02, H5: leaveRoom and changeRole read the caller's and the target's rows again under the room
// lock, check every rule again on them, and write audit rows and events only for rows an update or delete returned, so
// no interleaving leaves a room with two owners or none (rooms/role-races.test.ts).
// SPACES-SPEC TT1 (2026-12-04): every summary carries the room's `kind` (and a table room its `tableId`); GET /rooms takes
// `?kind=` (tabletop/kinds.test.ts). POST /rooms makes workspace rooms only; a table room comes from POST /tables.
// PHASE3-SPEC B5 (2026-12-03): leaveRoom ends its transaction with boards/release.ts releaseSeat for the leaver and the
// agents that leave with them: their card assignments go, each board that held one spends a rev, and open boards see
// the assignee go (card.updated after commit). boards/assignees.test.ts "an assignee leaves".
// Start here (2026-12-04, rooms/about.ts): a summary carries `welcome` while the room's welcome waits for the member, and
// a Room carries `welcomeText` (the welcome as set) for the owner and mods (rooms/start-here.test.ts).
// MOD-CONTROLS-SPEC (2026-12-04, apps/api/src/moderation/): leaveRoom's body is removeSeat, the one way a seat is taken
// out (leave, suspend, ban); createInvite, changeRole ask assertNotMuted after their role checks, and a muted person is
// never made owner (409 `Lift their mute first`); acceptInvite reads the bar after its room read (a suspended or banned
// person is 403, no use taken), refuses a revoked code (410) and seats from the saved seat; getRoom fills a person's
// myStanding (moderation/*.test.ts).
// PHASE3-SPEC M1, invites (2026-12-05, the owner's decision 5 of 2026-12-04, TG 37223): createInvite gives a code with no
// maxUses 25 uses and with no expiresIn 7 days; the list and REVOKE are rooms/invites.ts, whose inviteStatus is the one
// rule inviteValid reads (rooms/invites.test.ts).
import { assertShareableRoom, isCornerStorage, ordinaryRoom } from "./corner-storage.js";
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  INVITE_DEFAULT_SECONDS, INVITE_DEFAULT_USES, INVITE_SENTENCES,
  MOD_SENTENCES, NAME_BAD_CHARS, NAME_BLANK_CHARS, ROOM_DESCRIPTION_MAX, ROOM_NAME_MAX, nameCharsProblem,
  type Actor, type AgentScope, type MyAgentGrant, type Invite, type InvitePreview, type Room, type RoomKind, type RoomMember, type RoomRole, type RoomSummary, type RoomVisibility,
} from "@commons/shared";
import { isBlankText } from "../core/text.js";
import type { Db } from "../db/index.js";
import { invites, roomMembers, rooms, tables, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  announceAgentAccess, audit, canonId, isModerator, isUuid, keyOf, loadProfiles, memberView, publish, requireMember,
  shareRoom, toRoomMember, ROOM_NOT_FOUND,
  type Ctx, type MemberRow, type RequestMeta, type RoomRow, type Tx,
} from "../core/common.js";
import { agentSettingsOf, announceRemoved, dropAgentRows, isDm, lockRoom, ownedAgentRows } from "./agents.js";
import { filesWho } from "../files/who.js";
import { announceReleased, releaseSeat } from "../boards/release.js";
import { announceDropped, dropMember } from "../tabletop/seats.js"; // TABLETOP-SPEC T2a: beside each releaseSeat
import { agentPerms, assertNotMuted, openMute, visibleSql } from "../core/access.js";
import { barFor, standingOf, takeSavedSeat } from "../moderation/seats.js";
import { inviteRef, inviteStatus } from "./invites.js"; // M1 (2026-12-05): the invite list's one status rule
import { settleInviteNotices } from "../people/settle.js"; // PEOPLE (2026-12-06): JOIN settles the room.invite row
import { nowOf, stamp } from "../core/clock.js";
import { reservePersonWrite } from "../core/limits.js";
import { presenceIn } from "../agents/presence.js"; // PRESENCE-TURNS (2026-12-05): an agent's presence in listMembers
import type { Listening } from "../chat/wait.js";

export const ROOM_NAME_EMPTY = "Room name can't be empty";
export const ROOM_NAME_LONG = `Room names max out at ${ROOM_NAME_MAX} characters`;
export const ROOM_DESCRIPTION_LONG = `Room descriptions max out at ${ROOM_DESCRIPTION_MAX} characters`;
/**
 * Test crew run 3 (bug 14): a room name gets the people and agent name rule's character checks (no line breaks,
 * control or text-direction characters, nothing blank-looking): a direction mark before "ybboL" drew as #Lobby and could
 * not be deleted by typing what the page showed. "@" and special spaces stay allowed in room names.
 */
export function roomNameProblem(name: string): string | null {
  const p = nameCharsProblem(name);
  return p === NAME_BAD_CHARS || p === NAME_BLANK_CHARS ? `Room ${p[0].toLowerCase()}${p.slice(1)}` : null;
}
export const INVITE_GONE = INVITE_SENTENCES.gone;
const INVITE_NOT_FOUND = INVITE_SENTENCES.notFound;

// Messages after my read marker, not mine, not deleted. Row comparison on (created_at, id) matches the
// message-page order exactly, so "read up to X" and "page before X" agree even when timestamps tie.
// Outer columns are written table-qualified by hand: drizzle renders ${roomMembers.roomId} unqualified in a
// single-table select, and inside this subquery an unqualified "room_id" would bind to m.room_id (always true).
// Phase 2 A3: only messages the member's read scope shows (core/access.ts visibleSql), so an agent's unread count
// can't reveal hidden posts; for people visibleSql is true.
// Phase 3 C0b (2026-12-02, PHASE3-SPEC "C0b" seams): unreadSql takes the message kinds it counts, chat by default, so a
// stored system line (B1: messages.kind 'system') is never unread chat; until B1 every row is 'chat' (core/seams.test.ts).
export type MessageKind = "chat" | "system";
const MESSAGE_KINDS: readonly MessageKind[] = ["chat", "system"];
export function unreadSql(kinds: readonly MessageKind[] = ["chat"]) {
  if (!kinds.length || kinds.some((k) => !MESSAGE_KINDS.includes(k))) throw new Error(`unreadSql: bad kinds ${kinds.join(",")}`);
  const list = sql.raw(kinds.map((k) => `'${k}'`).join(", ")); // code constants, checked above
  return sql<number>`(
  select count(*)::int from messages m
  where m.room_id = "room_members"."room_id"
    and m.kind in (${list})
    and m.deleted_at is null
    and not (m.author_type = "room_members"."member_type" and m.author_id = "room_members"."member_id")
    and ("room_members"."last_read_message_id" is null
         or (m.created_at, m.id) > (select lr.created_at, lr.id from messages lr where lr.id = "room_members"."last_read_message_id"))
    and ${visibleSql("m", "room_members")}
)`.mapWith(Number);
}

const lastActivitySql = sql`(select max(m2.created_at) from messages m2 where m2.room_id = "rooms"."id")`;

// The DB enum also has "invite" (schema draft); the REST type only knows private|public. "invite" reads as private.
export const toVisibility = (v: RoomRow["visibility"]): RoomVisibility => (v === "public" ? "public" : "private");

/**
 * Test crew run 3 (UX 17): an agent is told its own grant and, in words, what its scope lets it read (a room it had just
 * joined read as empty with nothing saying why). How many messages are hidden is never said.
 */
export const READS: Record<AgentScope, string> = {
  full: "Every message in this room, including those from before you joined",
  since_join: "Messages posted since you joined (joinedAt); earlier ones are hidden from you, and their ids answer as unknown",
  mentions: "Only messages that mention you by id; others are hidden from you, and their ids answer as unknown",
};
function grantOf(member: MemberRow): MyAgentGrant | undefined {
  if (member.memberType !== "agent") return undefined;
  const p = agentPerms(member);
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): `trusted` rides on the agent's own grant (list_rooms' myGrant) while it is on.
  return { ...p, joinedAt: member.joinedAt.toISOString(), reads: READS[p.scope], ...(member.trusted === true ? { trusted: true as const } : {}) };
}

/** SPACES-SPEC TT1: a room's kind as the contract spells it (the column's CHECK holds the two words). */
export const kindOf = (room: Pick<RoomRow, "kind">): RoomKind => (room.kind === "table" ? "table" : "workspace");
/** TT1: a table room's table short id, read beside the room (one subquery; null on a workspace room). */
export const tableIdSql = sql<string | null>`(select t.short_id from tables t where t.room_id = "rooms"."id")`;

/** TT1: the short id of the table whose room this is, or undefined (every workspace room). */
export async function tableIdOf(db: Db, room: Pick<RoomRow, "id" | "kind">): Promise<string | undefined> {
  if (kindOf(room) !== "table") return undefined;
  const [row] = await db.select({ shortId: tables.shortId }).from(tables).where(eq(tables.roomId, room.id)).limit(1);
  return row?.shortId;
}

/**
 * Start here (2026-12-04, rooms/about.ts): the welcome waiting for this member (the room has one and the member hasn't
 * been shown it). Read from the rows the view is built from, so no read costs a query more.
 */
export const pendingWelcome = (room: Pick<RoomRow, "welcome">, member: Pick<MemberRow, "welcomeSeenAt">): string | undefined =>
  room.welcome && !member.welcomeSeenAt ? room.welcome : undefined;

/** Start here: the welcome as set, for whoever may change it (the owner and the mods), whether or not it waits for them. */
export const welcomeTextFor = (room: Pick<RoomRow, "welcome">, member: Pick<MemberRow, "role">): string | undefined =>
  room.welcome && isModerator(member.role) ? room.welcome : undefined;

function toSummary(room: RoomRow, member: MemberRow, unread: number, tableId?: string | null): RoomSummary {
  const grant = grantOf(member);
  const welcome = pendingWelcome(room, member);
  return {
    id: room.id,
    name: room.name,
    ...(room.description ? { description: room.description } : {}),
    visibility: toVisibility(room.visibility),
    ...(isDm(room) ? { dm: true } : {}),
    kind: kindOf(room),
    ...(tableId ? { tableId } : {}),
    unread,
    ...(member.lastReadMessageId ? { lastReadMessageId: member.lastReadMessageId } : {}),
    ...(grant ? { myGrant: grant } : {}),
    ...(welcome ? { welcome } : {}),
    // Every message rings (2026-12-05, rooms/notify.ts): my own bell setting, only when turned down (never in a DM).
    ...(member.notify === "mentions" && !isDm(room) ? { myNotify: "mentions" as const } : {}),
  };
}

/** `filesOn` (UPLOADS-SPEC F1e): the room's file switch rides along, on every room but a DM, only while files are on. */
export function toRoom(room: RoomRow, member: MemberRow, unread: number, filesOn: boolean, tableId?: string): Room {
  const welcomeText = welcomeTextFor(room, member); // start here: what the owner's and mods' settings form edits
  return {
    ...toSummary(room, member, unread, tableId), myRole: member.role, createdAt: room.createdAt.toISOString(),
    ...(isDm(room) ? {} : { agentSettings: agentSettingsOf(room.settings) }),
    ...(filesOn && !isDm(room) ? { fileSettings: { who: filesWho(room) } } : {}),
    ...(welcomeText ? { welcomeText } : {}),
  };
}

async function unreadFor(db: Db, roomId: string, actor: Actor): Promise<number> {
  const [row] = await db
    .select({ unread: unreadSql() })
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)));
  return row?.unread ?? 0;
}

export async function createRoom(
  ctx: Ctx, actor: Actor, input: { name: string; description?: string; visibility?: RoomVisibility }, meta: RequestMeta,
): Promise<Room> {
  // rooms.created_by references users; agent-created rooms wait for Phase 2.
  if (actor.type !== "user") throw new HttpError(403, "Only people can create rooms for now");
  // Trimmed, then measured in UTF-16 units, the web's count (test crew run 2, bug 12); worded here, not by the schema.
  const name = input.name.trim();
  if (isBlankText(name)) throw new HttpError(400, ROOM_NAME_EMPTY);
  if (name.length > ROOM_NAME_MAX) throw new HttpError(400, ROOM_NAME_LONG);
  const badChars = roomNameProblem(name);
  if (badChars) throw new HttpError(400, badChars);
  const description = input.description?.trim() || null;
  if (description && description.length > ROOM_DESCRIPTION_MAX) throw new HttpError(400, ROOM_DESCRIPTION_LONG);
  // Decision 9 (2026-12-04): PERSON_LIMITS.roomsPerHour, after every cheap check (a refused name costs nothing).
  const slot = reservePersonWrite(ctx, actor, "rooms");
  const { room, member, view } = await ctx.db.transaction(async (tx) => {
    const [room] = await tx
      .insert(rooms)
      .values({ name, description, visibility: input.visibility ?? "private", createdBy: actor.id, createdAt: stamp(ctx) }) // private unless asked
      .returning();
    const [member] = await tx
      .insert(roomMembers)
      .values({ roomId: room.id, memberType: actor.type, memberId: actor.id, role: "owner", joinedAt: stamp(ctx) })
      .returning();
    await audit(tx, ctx, actor, "room.create", meta, room.id, `room:${room.id}`);
    // The event's member view is read here, inside the transaction: a read after commit could fail and turn a room
    // that exists into a 500, and a second CREATE into a second room (review of run 2, finding 6).
    return { room, member, view: await memberView(tx, member) };
  }).catch(slot.failed);
  // Test crew run 2, bug 7: the creator's member.joined, after commit, so the hub subscribes every open socket of
  // theirs (another device, another tab) and the web there adds the room without a reload, as an invite accept does.
  // Nothing after the commit touches the database; publish() is best-effort.
  await publish(ctx, { event: "member.joined", roomId: room.id, data: view, at: nowOf(ctx).toISOString() });
  return toRoom(room, member, 0, !!ctx.files);
}

/**
 * Rooms I belong to, most recent activity first (rooms with no messages by creation time). An agent's are by name:
 * activity order would tell it a room had posts its read scope hides (PHASE2-SPEC A2).
 * SPACES-SPEC TT1 (2.3): `kind` lists one kind (the web's WORK list asks `workspace`, TABLETOP's `table`); without it
 * both kinds, each row saying which (agents and MCP list_rooms). A DM is always `workspace`.
 */
export async function listMyRooms(ctx: Ctx, actor: Actor, kind?: RoomKind): Promise<RoomSummary[]> {
  const order = actor.type === "agent"
    ? [asc(rooms.name), asc(rooms.id)]
    : [desc(sql`coalesce(${lastActivitySql}, ${rooms.createdAt})`), asc(rooms.name)];
  const rows = await ctx.db
    .select({ room: rooms, member: roomMembers, unread: unreadSql(), tableId: tableIdSql })
    .from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt))) // a deleted room has no members anyway
    .where(and(eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id), ordinaryRoom(), kind ? eq(rooms.kind, kind) : undefined))
    .orderBy(...order);
  return withDmPeers(ctx.db, actor, rows.map((r) => toSummary(r.room, r.member, r.unread, r.tableId)));
}

export async function getRoom(ctx: Ctx, actor: Actor, roomId: string): Promise<Room> {
  roomId = canonId(roomId);
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  const tableId = await tableIdOf(ctx.db, room);
  const [view] = await withDmPeers(ctx.db, actor, [toRoom(room, member, await unreadFor(ctx.db, roomId, actor), !!ctx.files, tableId)]);
  // MC-A1: my open mute here, for a person only (never an agent: nothing an agent reads may say its owner is muted).
  const myStanding = actor.type === "user" ? await standingOf(ctx.db, room.id, actor.id, nowOf(ctx)) : undefined;
  return myStanding ? { ...view, myStanding } : view;
}

const ROLE_ORDER: Record<RoomRole, number> = { owner: 0, mod: 1, member: 2, guest: 3 };

/**
 * GET /rooms/:id/members and MCP list_members. PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md): given the app's wait
 * registry (`listening`), each agent's row carries its `presence` here (agents/presence.ts), read after the membership
 * check, so only someone who may read the list reads it.
 */
export async function listMembers(ctx: Ctx, actor: Actor, roomId: string, listening?: Listening): Promise<RoomMember[]> {
  roomId = canonId(roomId);
  await requireMember(ctx.db, roomId, actor);
  const rows = await ctx.db.select().from(roomMembers).where(eq(roomMembers.roomId, roomId)).orderBy(asc(roomMembers.joinedAt));
  const profiles = await loadProfiles(ctx.db, rows.map((r) => ({ type: r.memberType, id: r.memberId })));
  const agentIds = rows.filter((r) => r.memberType === "agent").map((r) => r.memberId);
  // Card #21: as this reader may see it (the owner all five states, a member three and a turn here); no record: offline.
  const presence = listening && agentIds.length ? await presenceIn(ctx, listening, roomId, agentIds, actor) : undefined;
  return rows
    .map((r) => {
      const m = toRoomMember(r, profiles.get(keyOf({ type: r.memberType, id: r.memberId }))!);
      if (r.memberType !== "agent" || !presence) return m;
      const p = presence.get(r.memberId) ?? { presence: "offline" as const, wake: "closed" as const };
      // Patch 1 (2026-12-22): `wake`, whether a message here reaches it now (agents/presence.ts), the word alone.
      return { ...m, presence: p.presence, ...(p.turnHere ? { presenceTurnHere: true as const } : {}), wake: p.wake };
    })
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]); // stable: join order within a role
}

// ---------------------------------------------------------------- invites

/** A code just made: active, valid, made now (M1 2026-12-05: `createdAt`, `status`, `valid` beside the limits). */
function toInvite(i: typeof invites.$inferSelect, now: Date): Invite {
  const status = inviteStatus(i, now);
  return {
    code: i.code,
    roomId: i.roomId,
    ...(i.maxUses != null ? { maxUses: i.maxUses } : {}),
    uses: i.uses,
    ...(i.expiresAt ? { expiresAt: i.expiresAt.toISOString() } : {}),
    createdAt: now.toISOString(),
    status,
    valid: status === "active",
  };
}

/**
 * MC-A2: a revoked code (a ban cancels the codes its person made) reads as used up: accept 410, preview valid: false.
 * M1 (2026-12-05): one rule with the invite list's status (rooms/invites.ts inviteStatus), and REVOKE revokes too.
 */
const inviteValid = (i: typeof invites.$inferSelect, now: Date) => inviteStatus(i, now) === "active";

/**
 * POST /rooms/:id/invites. PHASE3-SPEC M1, the owner's decision 5 of 2026-12-04 (PLAN.md TG 37223): a code made without
 * `maxUses` gets INVITE_DEFAULT_USES (25), without `expiresIn` INVITE_DEFAULT_SECONDS (7 days). Explicit values inside the
 * route's limits (1..1000 uses, 60 s..30 days) are kept as asked. Codes already in the database are left as they are.
 * This is the only writer of room codes (no MCP tool, cli or template makes one; cli/invite.ts makes site invites).
 */
export async function createInvite(
  ctx: Ctx, actor: Actor, roomId: string, input: { maxUses?: number; expiresIn?: number }, meta: RequestMeta,
): Promise<Invite> {
  roomId = canonId(roomId);
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  await assertShareableRoom(ctx.db, roomId);
  if (member.role === "guest") throw new HttpError(403, "Guests can't invite people");
  await assertNotMuted(ctx.db, roomId, actor, nowOf(ctx)); // MC-A1: after the role check, which keeps its words
  if (isDm(room)) throw new HttpError(403, "A direct message can't have more people");
  if (actor.type !== "user") throw new HttpError(403, "Only people can create invites for now"); // invites.created_by -> users
  const code = randomBytes(9).toString("base64url"); // 12 chars, 72 bits
  const made = nowOf(ctx);
  const expiresAt = new Date(made.getTime() + (input.expiresIn ?? INVITE_DEFAULT_SECONDS) * 1000); // M1: 7 days unless asked
  const maxUses = input.maxUses ?? INVITE_DEFAULT_USES; // M1: 25 uses unless asked
  const slot = reservePersonWrite(ctx, actor, "invites"); // decision 9 (2026-12-04): PERSON_LIMITS.invitesPerHour
  const inv = await ctx.db.transaction(async (tx) => {
    // Room delete repair (2026-12-02, verifier): the room FOR KEY SHARE first (LOCK ORDER step 1; the invite's foreign
    // key takes the same lock anyway), and a delete that committed since requireMember is the unknown-room 404 here
    // instead of a new invite in the deleted room.
    await shareRoom(tx, roomId);
    await assertShareableRoom(tx, roomId);
    // MC-A1: the mute again under the room's KEY SHARE (a mute takes the room FOR UPDATE first, so one that committed
    // since the check above is seen here, and none can commit while this holds).
    await assertNotMuted(tx, roomId, actor, nowOf(ctx));
    const [inv] = await tx
      .insert(invites)
      .values({ code, roomId, createdBy: actor.id, maxUses, expiresAt })
      .returning();
    await audit(tx, ctx, actor, "invite.create", meta, roomId, inviteRef(code));
    return inv;
  }).catch(slot.failed);
  return toInvite(inv, made);
}

/** Public preview (no session needed): holding the code is what lets you see the room's name. */
export async function previewInvite(ctx: Ctx, code: string, viewer?: Actor | null): Promise<InvitePreview> {
  const [row] = await ctx.db
    .select({ invite: invites, room: rooms, invitedBy: users.displayName })
    .from(invites)
    .innerJoin(rooms, eq(rooms.id, invites.roomId))
    .leftJoin(users, eq(users.id, invites.createdBy))
    .where(eq(invites.code, code))
    .limit(1);
  if (!row || await isCornerStorage(ctx.db, row.room.id)) throw new HttpError(404, INVITE_NOT_FOUND);
  // PEOPLE (2026-12-06, people/invites.ts): a code made for one person is unknown to anyone else (signed in or not).
  const forOne = row.invite.forUserId != null;
  if (forOne && !(viewer?.type === "user" && viewer.id === row.invite.forUserId)) throw new HttpError(404, INVITE_NOT_FOUND);
  // Room delete (2026-12-02): a deleted room's code says what an expired one says, and names no room.
  if (row.room.deletedAt) throw new HttpError(410, INVITE_GONE);
  return {
    code,
    // PEOPLE: the person invited sees the room's name and who asked, never its description (room privacy).
    room: { id: row.room.id, name: row.room.name, ...(row.room.description && !forOne ? { description: row.room.description } : {}) },
    ...(row.invitedBy ? { invitedBy: row.invitedBy } : {}),
    valid: inviteValid(row.invite, nowOf(ctx)),
  };
}

export async function acceptInvite(ctx: Ctx, actor: Actor, code: string, meta: RequestMeta): Promise<Room> {
  // Phase 2 A2: an agent joins only when its owner adds it (POST /rooms/:id/agents), under the room's agent policy.
  if (actor.type !== "user") throw new HttpError(403, "Agents join rooms through their owner");
  const result = await ctx.db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invites).where(eq(invites.code, code)).limit(1);
    if (!inv) throw new HttpError(404, INVITE_NOT_FOUND);
    // PEOPLE (2026-12-06): a person-locked code is unknown to anyone but its person (people/invites.ts).
    if (inv.forUserId != null && inv.forUserId !== actor.id) throw new HttpError(404, INVITE_NOT_FOUND);
    // Room delete (2026-12-02): the room row FOR KEY SHARE (what the member insert's foreign key takes anyway, taken
    // first), so a delete waits for this accept and then parks its new member too, or committed first and the code is
    // expired. A deleted room's former member is no member either (their row is parked): the same 410.
    const [room] = await tx.select({ deletedAt: rooms.deletedAt }).from(rooms).where(eq(rooms.id, inv.roomId)).for("key share");
    if (!room || room.deletedAt) throw new HttpError(410, INVITE_GONE);
    if (await isCornerStorage(tx, inv.roomId)) throw new HttpError(404, INVITE_NOT_FOUND);
    const already = await tx
      .select()
      .from(roomMembers)
      .where(and(eq(roomMembers.roomId, inv.roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)))
      .limit(1);
    if (already.length) return { roomId: inv.roomId, joined: null }; // re-accepting doesn't burn a use
    // MC-A2: a suspended or banned person is refused here, after the room read and "already a member" and before a use
    // is taken (moderation/seats.ts barFor: tidy, then the bar; 403 in its words).
    const barred = await barFor(tx, inv.roomId, actor.id, nowOf(ctx));
    if (barred) throw barred;
    if (!inviteValid(inv, nowOf(ctx))) throw new HttpError(410, INVITE_GONE);
    // Conditional increment: two people racing for the last use can't both get in. MC-A2: nor a code revoked meanwhile.
    const bumped = await tx
      .update(invites)
      .set({ uses: sql`${invites.uses} + 1` })
      .where(and(eq(invites.code, code), isNull(invites.revokedAt), sql`(${invites.maxUses} is null or ${invites.uses} < ${invites.maxUses})`))
      .returning({ code: invites.code });
    if (!bumped.length) throw new HttpError(410, INVITE_GONE);
    // MC-A2: seated from the saved seat a suspension or ban kept (a guest comes back a guest, the read marker kept; the
    // row is deleted once used), else a member as before.
    const seat = await takeSavedSeat(tx, inv.roomId, actor.id);
    const [joined] = await tx
      .insert(roomMembers)
      .values({
        roomId: inv.roomId, memberType: actor.type, memberId: actor.id, role: seat.role, lastReadMessageId: seat.lastReadMessageId,
        joinedAt: stamp(ctx),
      })
      .returning();
    await audit(tx, ctx, actor, "invite.accept", meta, inv.roomId, inviteRef(code));
    if (inv.forUserId != null) await settleInviteNotices(tx, ctx, code); // PEOPLE: JOIN settles its bell row
    return { roomId: inv.roomId, joined };
  });
  if (result.joined) {
    const member = await memberView(ctx.db, result.joined);
    await publish(ctx, { event: "member.joined", roomId: result.roomId, data: member, at: nowOf(ctx).toISOString() });
  }
  return getRoom(ctx, actor, result.roomId);
}

// ---------------------------------------------------------------- leave + roles

/**
 * Leave a room (people and, Phase 2 A2, agents). A person's agents in the room leave with them, in the same
 * transaction (member.left each); an agent leaving loses its notifications for the room. room_agent_state stays.
 */
export async function leaveRoom(ctx: Ctx, actor: Actor, roomId: string, meta: RequestMeta): Promise<void> {
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  roomId = room.id; // the stored id: member.left goes out under it, and the hub's room sets hold stored ids
  if (isDm(room)) throw new HttpError(409, DM_CANT_LEAVE); // S4
  if (member.role === "owner") throw new HttpError(409, OWNER_CANT_LEAVE);
  const { view, agentsGone, released, dropped } = await ctx.db.transaction(async (tx) => {
    // Repair: the room lock addAgentToRoom holds, so an add racing this leave either commits first (and its agent is
    // among `mine` below) or reads no membership for me and is 404; never an agent left behind in a room its owner left.
    await lockRoom(tx, roomId);
    // Outside review 2026-12-02, H5: my row again, under the lock. A hand-off to me that committed since requireMember
    // made me the owner (leaving then left the room with no owner), and a leave of mine that committed meanwhile left
    // nothing to delete (this one still wrote member.leave and published member.left). Same answers as above.
    const meNow = and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id));
    const [myRow] = await tx.select().from(roomMembers).where(meNow).limit(1);
    if (!myRow) throw new HttpError(404, ROOM_NOT_FOUND);
    if (myRow.role === "owner") throw new HttpError(409, OWNER_CANT_LEAVE);
    const view = await memberView(tx, myRow); // the role as it stood at the leave, not as requireMember read it
    const removed = await removeSeat(tx, ctx, actor, roomId, actor, meta, { leave: true });
    if (!removed) throw new HttpError(404, ROOM_NOT_FOUND); // H5: no audit row or member.left for a leave that wasn't
    return { view, ...removed };
  });
  // The websocket hub drops the leaver's subscription to this room when it sees this event.
  await publish(ctx, { event: "member.left", roomId, data: view, at: nowOf(ctx).toISOString() });
  if (actor.type === "agent") await announceAgentAccess(ctx, actor.id, "membership", roomId);
  await announceRemoved(ctx, roomId, agentsGone);
  await announceReleased(ctx, released); // B5: open boards see the assignee go (card.updated, a higher rev)
  await announceDropped(ctx, dropped); // T2a: the table's game.state, and the notice of whoever's turn it now is
}

/** What removeSeat took out, for the caller to announce after its commit (announceRemoved, announceReleased, announceDropped). */
export interface SeatRemoved {
  agentsGone: RoomMember[];
  released: Awaited<ReturnType<typeof releaseSeat>>;
  dropped: Awaited<ReturnType<typeof dropMember>>;
}

/**
 * MOD-CONTROLS-SPEC section 5 (MC-A2): the one way a member's seat is taken out, inside the caller's transaction, which
 * already holds the room FOR UPDATE (lockRoom). Used by leaveRoom (`leave: true`, which also writes the leaver's
 * member.leave audit row, exactly as before) and by a suspension or ban (moderation/service.ts, `leave: false`: the
 * sanction's own audit row says what happened). It deletes `who`'s member row; a person's agents in the room leave with
 * them (their member rows and notifications for the room go; room_agent_state stays, so a re-add gets the old settings),
 * one `room.agent.remove` row each by `by`; then (LOCK ORDER steps 3b and 3d) their cards and table seats let go of them.
 * Returns null, writing nothing, when there was no member row to delete.
 * B5's card-assignment cleanup is releaseSeat here; anything a later slice must undo when someone leaves goes here too.
 */
export async function removeSeat(
  tx: Tx, ctx: Ctx, by: Actor, roomId: string, who: Actor, meta: RequestMeta, opts: { leave: boolean },
): Promise<SeatRemoved | null> {
  const where = and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, who.type), eq(roomMembers.memberId, who.id));
  const gone = await tx.delete(roomMembers).where(where).returning({ id: roomMembers.memberId });
  if (!gone.length) return null;
  if (opts.leave) await audit(tx, ctx, who, "member.leave", meta, roomId, keyOf(who));
  if (who.type === "agent") {
    await dropAgentRows(tx, roomId, [who.id]); // its notifications for the room
    // PHASE3-SPEC B5: the cards it was assigned to let go of it (boards/release.ts), last: the board locks come
    // after every member row (LOCK ORDER step 3b).
    const released = await releaseSeat(tx, ctx, by, [{ roomId, member: who }]);
    // TABLETOP-SPEC T2a: right after it, its seat, turn entry and GM seat at this room's table (step 3d).
    const dropped = await dropMember(tx, ctx, by, [{ roomId, member: who }]);
    return { agentsGone: [], released, dropped };
  }
  const mine = await ownedAgentRows(tx, roomId, who.id);
  const views = await Promise.all(mine.map((m) => memberView(tx, m)));
  await dropAgentRows(tx, roomId, mine.map((m) => m.memberId));
  for (const m of mine) await audit(tx, ctx, by, "room.agent.remove", meta, roomId, `agent:${m.memberId}`);
  // B5: their cards and their agents' cards let go of them, last (as above).
  const seats = [who, ...mine.map((m): Actor => ({ type: "agent", id: m.memberId }))].map((member) => ({ roomId, member }));
  const released = await releaseSeat(tx, ctx, by, seats);
  const dropped = await dropMember(tx, ctx, by, seats); // T2a: and their seats at the table (tabletop/seats.ts)
  return { agentsGone: views, released, dropped };
}

/**
 * Role rules (PHASE1-SPEC S2): the owner may set anyone to any role; a mod may only move members/guests
 * between member and guest; members and guests change nothing. One owner per room: making someone else owner
 * hands the room off and the old owner becomes a mod, in the same transaction.
 */
export async function changeRole(
  ctx: Ctx, actor: Actor, roomId: string, target: Actor, role: RoomRole, meta: RequestMeta,
): Promise<RoomMember> {
  // Canonical case first: the "is this me" check below is a string compare, while Postgres finds the row in any
  // case. Without this an owner sending their own id UPPERCASED demoted themselves and left the room ownerless.
  roomId = canonId(roomId);
  target = { type: target.type, id: canonId(target.id) };
  const { room, member: me } = await requireMember(ctx.db, roomId, actor);
  if (isDm(room)) throw new HttpError(403, DM_NO_ROLES); // S4
  if (!isModerator(me.role)) throw new HttpError(403, MODS_ONLY_ROLES);
  await assertNotMuted(ctx.db, roomId, actor, nowOf(ctx)); // MC-A1: a muted mod changes no role
  if (target.type !== "user" && target.type !== "agent") throw new HttpError(404, NO_SUCH_MEMBER);
  const [them] = isUuid(target.id)
    ? await ctx.db
        .select()
        .from(roomMembers)
        .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, target.type), eq(roomMembers.memberId, target.id)))
        .limit(1)
    : [];
  if (!them) throw new HttpError(404, NO_SUCH_MEMBER);
  assertRoleRules(actor, me, them, role);

  if (them.role === role) return memberView(ctx.db, them);
  // MC-A1: never hand the room to a muted person (an owner can't be muted, so nobody could ever lift it).
  if (role === "owner" && them.memberType === "user" && await openMute(ctx.db, roomId, them.memberId, nowOf(ctx))) {
    throw new HttpError(409, LIFT_MUTE_FIRST);
  }

  // Repair (2026-12-02, verifier): a role change was never live, so a new mod's open tab gained its controls only on a
  // reload. The changed rows' views are built inside the transaction and go out as member.updated after the commit (the
  // old owner's row first on a hand-off, then the target's), to everyone in the room: roles are what the member list
  // already shows them.
  const changed = await ctx.db.transaction(async (tx) => {
    // LOCK ORDER (core/common.ts): the room row before the two member rows, so a hand-off can't cross a post that
    // holds both people's rows FOR SHARE (it mentioned them) while waiting on one of them.
    await lockRoom(tx, roomId);
    // Outside review 2026-12-02, H5: both rows again, under the lock, and every rule again on them. What requireMember
    // and the read above saw may be stale by now: a second hand-off by the same owner (who is a mod since the first
    // committed) made a second owner; a hand-off crossing its target's leave updated no target row and left no owner;
    // a mod demoted to guest meanwhile still changed roles. A refusal here is the one the checks above give that state.
    const meWhere = and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id));
    const themWhere = and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, target.type), eq(roomMembers.memberId, target.id));
    const [meNow] = await tx.select().from(roomMembers).where(meWhere).limit(1);
    if (!meNow) throw new HttpError(404, ROOM_NOT_FOUND);
    if (!isModerator(meNow.role)) throw new HttpError(403, MODS_ONLY_ROLES);
    await assertNotMuted(tx, roomId, actor, nowOf(ctx)); // MC-A1: again under the lock (a mute takes it too)
    const [themNow] = await tx.select().from(roomMembers).where(themWhere).limit(1);
    if (!themNow) throw new HttpError(404, NO_SUCH_MEMBER);
    assertRoleRules(actor, meNow, themNow, role);
    if (themNow.role === role) return { views: [await memberView(tx, themNow)], wrote: false }; // another change got there first
    // MC-A1: the hand-off to a muted person refused again under the lock (a mute that committed meanwhile counts).
    if (role === "owner" && themNow.memberType === "user" && await openMute(tx, roomId, themNow.memberId, nowOf(ctx))) {
      throw new HttpError(409, LIFT_MUTE_FIRST);
    }

    // H5: the row counts are checked before any audit row: no audit row and no event for a write that didn't happen.
    // Under the lock both rows were just read, so a miss here means something changed member rows without the lock.
    const views: RoomMember[] = [];
    if (role === "owner") {
      const [stepped] = await tx.update(roomMembers).set({ role: "mod" }).where(meWhere).returning();
      if (!stepped) throw new HttpError(404, ROOM_NOT_FOUND);
      await audit(tx, ctx, actor, "member.role", meta, roomId, `${keyOf(actor)}:mod`);
      views.push(await memberView(tx, stepped));
    }
    const [updated] = await tx.update(roomMembers).set({ role }).where(themWhere).returning();
    if (!updated) throw new HttpError(404, NO_SUCH_MEMBER);
    // H5 follow-up (2026-12-04): a hand-off is the one write that moves the owner role, so it ends by counting the
    // owners: exactly one, or the whole hand-off rolls back. Nothing in the code path above can make two, but a row
    // written some other way (a future writer without the room lock, a hand edit) would otherwise be carried forward
    // silently. Since 2026-12-05 (owner decision 2026-12-04 item 15) the database guards it too: room_members_one_owner
    // refuses a second owner row at its statement, and the deferred trigger room_members_owner_kept refuses a COMMIT that
    // leaves a live room with none (migration `<n>_accounts_owner_guard`, db/owner-guard.test.ts). This count stays.
    if (role === "owner") await assertOneOwner(tx, roomId);
    await audit(tx, ctx, actor, "member.role", meta, roomId, `${keyOf(target)}:${role}`);
    views.push(await memberView(tx, updated));
    return { views, wrote: true };
  });
  const last = changed.views[changed.views.length - 1];
  if (!changed.wrote) return last; // H5: the same-role no-op, as above: no event
  const at = nowOf(ctx).toISOString();
  for (const view of changed.views) await publish(ctx, { event: "member.updated", roomId, data: view, at });
  if (them.memberType === "agent") await announceAgentAccess(ctx, them.memberId, "permissions", roomId); // A2: its standing changed
  return last;
}

/** H5 follow-up: the room has exactly one owner now (inside the hand-off's transaction, under the room lock), else 409. */
export const OWNER_COUNT_WRONG = "The room's owner changed meanwhile; reload and try again";
async function assertOneOwner(tx: Db, roomId: string): Promise<void> {
  const rows = await tx.select({ id: roomMembers.memberId }).from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.role, "owner")));
  if (rows.length !== 1) throw new HttpError(409, OWNER_COUNT_WRONG);
}

/**
 * The S2 role rules for `me` setting `them` to `role`, past the moderator check; throws what changeRole has always
 * answered. One function because changeRole applies them twice (outside review 2026-12-02, H5): on its first reads,
 * and again on the rows it reads under the room lock.
 */
function assertRoleRules(actor: Actor, me: MemberRow, them: MemberRow, role: RoomRole): void {
  // Phase 2 A2: agents hold member or guest only (room_members_agent_role CHECK too).
  if (them.memberType === "agent" && (role === "owner" || role === "mod")) throw new HttpError(403, AGENT_ROLES);
  // Compared on the stored row (canonical ids), not on what the request typed.
  const self = keyOf({ type: them.memberType, id: them.memberId }) === keyOf(actor);

  if (me.role === "mod") {
    if (role === "owner" || role === "mod") throw new HttpError(403, "Mods can only set member or guest");
    if (them.role === "owner" || them.role === "mod") throw new HttpError(403, "Mods can only change members and guests");
  } else if (self || them.role === "owner") {
    // One owner, always: the owner's row only changes through a hand-off (someone else made owner). The role on the
    // row is checked too, so no id spelling can ever reach an update that leaves the room without an owner.
    throw new HttpError(409, "Make someone else owner to step down");
  }
}

// ---------------------------------------------------------------- S4 direct messages
// A DM is a private room with exactly two members and settings.dm = true (dms/service.ts creates them). Its name
// is never stored: every read shows the other person's display name as it is right now, plus dmWith.

const DM_CANT_LEAVE = "You can't leave a direct message";
// Named once, since leaveRoom and changeRole give them twice: before the transaction and again under the room lock
// (outside review 2026-12-02, H5).
const OWNER_CANT_LEAVE = "Hand the room to someone else before leaving";
const MODS_ONLY_ROLES = "Only the owner or a mod can change roles";
const NO_SUCH_MEMBER = "No such member";
/** MC-A1 (MOD-CONTROLS-SPEC section 2, "Handing the room on"): the 409 for making a muted person the owner. */
export const LIFT_MUTE_FIRST = MOD_SENTENCES.liftMuteFirst;
export const AGENT_ROLES = "Agents can only be members or guests";
const DM_NO_ROLES = "Roles don't change in a direct message";

/** Fill `dmWith` + `name` (the other member, read live) on the DM rows of a room list; other rows pass through. */
export async function withDmPeers<T extends RoomSummary>(db: Db, actor: Actor, list: T[]): Promise<T[]> {
  const dmIds = list.filter((r) => r.dm).map((r) => r.id);
  if (!dmIds.length) return list;
  const others = await db
    .select()
    .from(roomMembers)
    .where(
      and(
        inArray(roomMembers.roomId, dmIds),
        sql`not (${roomMembers.memberType} = ${actor.type} and ${roomMembers.memberId} = ${actor.id})`,
      ),
    );
  const profiles = await loadProfiles(db, others.map((o) => ({ type: o.memberType, id: o.memberId })));
  const peer = new Map(others.map((o) => [o.roomId, toRoomMember(o, profiles.get(keyOf({ type: o.memberType, id: o.memberId }))!)]));
  return list.map((r) => {
    const dmWith = r.dm ? peer.get(r.id) : undefined;
    return dmWith ? { ...r, name: dmWith.name, dmWith } : r;
  });
}
