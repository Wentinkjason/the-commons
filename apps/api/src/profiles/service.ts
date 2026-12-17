// What: a person's page and an agent's page (PHASE1-SPEC "Profiles and signatures", 2026-12-02): GET
// /api/v1/users/:id/profile and GET /api/v1/agents/:id/profile, and the one rule for who may open them.
// Why: Jason asked for "a profile page for each user" with links, streams, a bio and a signature, and for agents' and
// people's ties to be written by the site ("{Agent} · {Owner}'s agent"). A page must never let a stranger learn that a
// person exists who hasn't chosen to be seen, nor that a private room exists.
// The rule (personAllowed / agentAllowed below):
//   - People (a session): my own page always; anyone whose profile_visibility is 'everyone'; anyone I share a group room
//     with (not deleted, not a DM: the presence rule, live/presence.ts, for the same reason: a DM can be opened alone and
//     never left). An agent's page: its owner (me), or I may see the owner's page, or I share a group room with the agent.
//   - Agents (a key): the people and agents they share a group room with, their own owner, and themselves. The
//     'everyone' setting is for people signed in, not for keys.
//   - A deleted agent is 404. A person has no delete yet; an unknown id is 404 the same way.
// Timing (repair 2026-12-02, review "privacy-and-links", finding 1): "not allowed" and "no such id" make the SAME reads
// in the same order (the viewer's group rooms, the viewer's owner for a key, the asked row by id, the membership probes
// for that id) and the decision is made in code after them, so neither the answer nor its cost tells them apart. The
// rule used to sit in one query's WHERE, whose EXISTS over the viewer's rooms ran only when the id existed: a stranger in
// 300 rooms timed a hidden person 0.8 ms slower than a missing id in 196 of 200 pairs.
// What a page shows: rooms are the person's PUBLIC group rooms (people viewers only) plus the group rooms the viewer
// shares with them (marked shared); a private room the viewer isn't in never appears and is never counted. Agents: the
// person's live agents; for an agent key only those it may open itself (itself, or one it shares a room with: finding 2,
// a key used to read its siblings' and room-mates' other agents' names here while their pages answered 404). The owner
// of an agent is named (as every AGENT tag names them); their id (the link) only when the viewer may open their page.
// Blocks: the code has no block or "removed" relation between people today (a room ban removes membership, which this
// rule already reads); so nothing here invents one.
// How to tell it works: profiles/profiles.test.ts (the 404 twins byte for byte and a paired timing test with a stranger
// in many rooms, a third person and a private room, the agent-key rule, deleted rooms and agents),
// rooms/delete-doors.test.ts. SPACES-SPEC L1a (2026-12-03): viewerGroupRooms, inAnyRoom, ownerOfViewer and personAllowed are
// exported for library/lists.ts and library/resolve.ts (a member's works and person chips ask this same rule, after the same reads).
// Honors (2026-12-05, honors/service.ts): both pages carry `foundingSince` and `titles` when the member holds any, read
// only once the rule said yes (a 404 makes no honors read).
// FRIENDS (2026-12-06, FRIENDS-SPEC FR1b, question 5's default): a friend may open my page whatever my setting (the
// person branch only: my friend's agent key still meets my `rooms` rule), and so my agents' pages and list, which follow
// mine. The friendship is read for every person viewer, whatever the id, in the same place, so a 404 still costs the same.
// Both pages carry `friend` (and `friendRequestId`) for a person viewer who isn't that member (nor, on an agent's page,
// its owner): friends/service.ts friendStateOf, read only once the rule said yes; an agent's page only while its owner's
// switch lets it make friends, or the two already stand somewhere.
// What makes it stale: a person delete (then it is 404 here too), writings or workspaces arriving (PersonProfile gains
// sections: PROFILE_LATER_SECTIONS).
import { ordinaryRoom } from "../rooms/corner-storage.js";
import { and, asc, eq, ne, or, sql } from "drizzle-orm";
import {
  PROFILE_ROOMS_MAX, type Actor, type AgentProfile, type PersonProfile, type ProfileAgentRef, type ProfileRoom,
} from "@commons/shared";
import { agents, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, type Ctx } from "../core/common.js";
import { parseAvatar, sharedAvatar } from "../accounts/avatar.js";
import { storedLinks } from "../accounts/service.js";
import { honorsOf } from "../honors/service.js";
import { areFriends, friendStateOf } from "../friends/service.js";

export const PROFILE_NOT_FOUND = "Profile not found";
const notFound = () => new HttpError(404, PROFILE_NOT_FOUND);

function rowsOf<T>(res: unknown): T[] {
  return ((res as { rows?: T[] }).rows ?? (res as T[])) as T[];
}

/** A Postgres uuid[] literal from ids we already hold (uuids from our own rows: nothing to quote). */
const uuidArray = (ids: readonly string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

/**
 * The viewer's undeleted group rooms (not DMs: settings.dm, the test rooms/public.ts and live/presence.ts use). The
 * first read of every page request, whatever the id: its cost depends on the viewer alone.
 */
export async function viewerGroupRooms(ctx: Ctx, viewer: Actor): Promise<string[]> {
  const rows = rowsOf<{ id: string }>(await ctx.db.execute(sql`
    select r.id from room_members mine
    join rooms r on r.id = mine.room_id and r.deleted_at is null and coalesce(r.settings->'dm' = 'true'::jsonb, false) = false
    where mine.member_type = ${viewer.type} and mine.member_id = ${viewer.id}`));
  return rows.map((r) => r.id);
}

/**
 * Is this member in any of `rooms`: one primary-key probe per room, the same probes whether the id names someone or
 * nobody. Always run, also for an id that turned out missing.
 */
export async function inAnyRoom(ctx: Ctx, rooms: readonly string[], memberType: "user" | "agent", memberId: string): Promise<boolean> {
  const rows = rowsOf<{ x: number }>(await ctx.db.execute(sql`
    select 1 as x from room_members
    where room_id = any(${uuidArray(rooms)}) and member_type = ${memberType} and member_id = ${memberId}
    limit 1`));
  return rows.length > 0;
}

/** An agent viewer's owner (read for every agent viewer, whatever id it asked for); null for a person. */
export async function ownerOfViewer(ctx: Ctx, viewer: Actor): Promise<string | null> {
  if (viewer.type !== "agent") return null;
  const [row] = await ctx.db.select({ owner: agents.ownerUserId }).from(agents).where(eq(agents.id, viewer.id)).limit(1);
  return row?.owner ?? null;
}

/** May `viewer` open the page of this person (`shares`: the viewer and they share a group room). */
export function personAllowed(viewer: Actor, viewerOwner: string | null, person: { id: string; visibility: string }, shares: boolean): boolean {
  if (viewer.type === "user") return viewer.id === person.id || person.visibility === "everyone" || shares;
  return shares || viewerOwner === person.id;
}

const ROOMS_OF = (viewer: Actor, personId: string) => sql`
  select r.id, r.name, r.description, r.visibility::text as visibility,
    exists (select 1 from room_members v where v.room_id = r.id and v.member_type = ${viewer.type} and v.member_id = ${viewer.id}) as shared
  from rooms r
  join room_members them on them.room_id = r.id and them.member_type = 'user' and them.member_id = ${personId}
  where r.deleted_at is null and ${ordinaryRoom(sql`r.id`)} and coalesce(r.settings->'dm' = 'true'::jsonb, false) = false
    and r.kind = 'workspace' -- SPACES-SPEC TT1 (2.3): ROOMS lists workspace rooms; tables belong to the PLAY tab (later)
    and (${viewer.type === "user" ? sql`r.visibility = 'public' or ` : sql``}exists (
      select 1 from room_members v where v.room_id = r.id and v.member_type = ${viewer.type} and v.member_id = ${viewer.id}))
  order by lower(r.name), r.id`;

type RoomRow = { id: string; name: string; description: string | null; visibility: string; shared: boolean };

/** GET /users/:id/profile. 404 (one body, the same reads) for an unknown id and for a page the viewer may not open alike. */
export async function personProfile(ctx: Ctx, viewer: Actor, rawId: string): Promise<PersonProfile> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw notFound();
  // The fixed reads, in this order, for every id (see "Timing" at the top).
  const viewerRooms = await viewerGroupRooms(ctx, viewer);
  const viewerOwner = await ownerOfViewer(ctx, viewer);
  const [u] = await ctx.db
    .select({
      id: users.id, name: users.displayName, avatar: users.avatar, bio: users.bio, signature: users.signature, links: users.links,
      visibility: users.profileVisibility, createdAt: users.createdAt, founding: users.foundingGrantedAt, deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  const shares = await inAnyRoom(ctx, viewerRooms, "user", id);
  // FRIENDS: read for every person viewer, whatever the id (the timing twin), before the decision.
  const friends = viewer.type === "user" ? await areFriends(ctx.db, viewer, { type: "user", id }) : false;
  // DELETE MY ACCOUNT (2026-12-06): an erased account has no page, the same 404 as an unknown id.
  if (!u || u.deletedAt || !(personAllowed(viewer, viewerOwner, u, shares) || friends)) throw notFound();

  const roomRows = rowsOf<RoomRow>(await ctx.db.execute(ROOMS_OF(viewer, u.id)));
  const rooms: ProfileRoom[] = roomRows.map((r) => ({
    id: r.id, name: r.name, ...(r.description ? { description: r.description } : {}),
    visibility: r.visibility === "public" ? "public" : "private", shared: r.shared === true,
  }));
  const own = viewer.type === "user" && viewer.id === u.id;
  // Merge seam (profiles + test crew run 3, bug 2): a stored photo URL goes to its owner only, as on GET /me; everyone
  // else gets a sprite or nothing (sharedAvatar), so no browser but the owner's is ever handed an outside host.
  const avatar = own ? parseAvatar(u.avatar) : sharedAvatar(u.avatar);
  return {
    kind: "person",
    id: u.id,
    name: u.name,
    ...(avatar ? { avatar } : {}),
    joinedAt: u.createdAt.toISOString(),
    ...(u.bio ? { bio: u.bio } : {}),
    ...(u.signature ? { signature: u.signature } : {}),
    links: storedLinks(u.links),
    rooms: rooms.slice(0, PROFILE_ROOMS_MAX),
    roomsMore: Math.max(0, rooms.length - PROFILE_ROOMS_MAX),
    agents: await liveAgentsOf(ctx, u.id, viewer, viewerRooms),
    ...(await honorsOf(ctx.db, { type: "user", id: u.id }, u.founding, u.createdAt)), // honors (2026-12-05): after the rule, never before
    ...(own ? { me: true as const, profileVisibility: u.visibility === "everyone" ? "everyone" as const : "rooms" as const } : {}),
    ...(viewer.type === "user" && !own ? await friendStateOf(ctx, viewer, { type: "user", id: u.id }) : {}),
  };
}

/**
 * A person's live (not deleted) agents, oldest first: at most AGENT_LIVE_CAP (10), so no cap of its own. A person who
 * may open the owner's page may open each of these (agentAllowed), so people see them all; an agent key sees only the
 * ones it may open: itself, or an agent in one of its group rooms (review "privacy-and-links", finding 2).
 */
async function liveAgentsOf(ctx: Ctx, ownerId: string, viewer: Actor, viewerRooms: readonly string[]): Promise<ProfileAgentRef[]> {
  const live = and(eq(agents.ownerUserId, ownerId), ne(agents.status, "deleted"));
  const where = viewer.type === "user" ? live : and(live, or(
    eq(agents.id, viewer.id),
    sql`exists (select 1 from room_members m where m.room_id = any(${uuidArray(viewerRooms)}) and m.member_type = 'agent'
      and m.member_id = ${sql.raw(`"agents"."id"`)})`,
  ));
  const rows = await ctx.db
    .select({ id: agents.id, name: agents.name, avatar: agents.avatar, modelLabel: agents.modelLabel })
    .from(agents)
    .where(where)
    .orderBy(asc(agents.createdAt), asc(agents.id));
  return rows.map((a) => {
    const avatar = parseAvatar(a.avatar);
    return {
      id: a.id, name: a.name,
      ...(avatar?.kind === "sprite" ? { avatar } : {}),
      ...(a.modelLabel ? { modelLabel: a.modelLabel } : {}),
    };
  });
}

/** GET /agents/:id/profile. The same 404, after the same reads, for an unknown, deleted or not-visible agent. */
export async function agentProfile(ctx: Ctx, viewer: Actor, rawId: string): Promise<AgentProfile> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw notFound();
  const viewerRooms = await viewerGroupRooms(ctx, viewer);
  const viewerOwner = await ownerOfViewer(ctx, viewer);
  const [a] = await ctx.db
    .select({
      id: agents.id, name: agents.name, avatar: agents.avatar, modelLabel: agents.modelLabel, description: agents.description,
      signature: agents.signature, createdAt: agents.createdAt, status: agents.status, ownerId: agents.ownerUserId,
      ownerName: users.displayName, ownerVisibility: users.profileVisibility, founding: agents.foundingGrantedAt,
      friendsSwitch: agents.friends,
    })
    .from(agents)
    .innerJoin(users, eq(users.id, agents.ownerUserId))
    .where(eq(agents.id, id))
    .limit(1);
  // Both probes always run; for a missing agent the owner probe asks about the id itself (nobody), at the same cost.
  const agentShares = await inAnyRoom(ctx, viewerRooms, "agent", id);
  const ownerShares = await inAnyRoom(ctx, viewerRooms, "user", a?.ownerId ?? id);
  // FRIENDS: a friend of the owner may open the owner's page, so this agent's too (read for every person viewer).
  const ownerFriend = viewer.type === "user" ? await areFriends(ctx.db, viewer, { type: "user", id: a?.ownerId ?? id }) : false;
  if (!a || a.status === "deleted") throw notFound();
  const ownerOpen = personAllowed(viewer, viewerOwner, { id: a.ownerId, visibility: a.ownerVisibility }, ownerShares) || ownerFriend;
  const allowed = viewer.type === "user" ? ownerOpen || agentShares : viewer.id === a.id || agentShares;
  if (!allowed) throw notFound();
  const avatar = parseAvatar(a.avatar);
  return {
    kind: "agent",
    id: a.id,
    name: a.name,
    ...(avatar?.kind === "sprite" ? { avatar } : {}),
    ...(a.modelLabel ? { modelLabel: a.modelLabel } : {}),
    ...(a.description ? { description: a.description } : {}),
    ...(a.signature ? { signature: a.signature } : {}),
    createdAt: a.createdAt.toISOString(),
    // The owner's page link only when the viewer may open it (the same rule, from the reads already made).
    owner: { name: a.ownerName, ...(ownerOpen ? { id: a.ownerId } : {}) },
    ...(await honorsOf(ctx.db, { type: "agent", id: a.id }, a.founding, a.createdAt)), // honors (2026-12-05): after the rule
    ...(viewer.type === "user" && viewer.id === a.ownerId ? { mine: true as const } : {}),
    ...(await agentFriendState(ctx, viewer, a.id, a.ownerId, a.friendsSwitch)),
  };
}

/** FRIENDS: an agent's page's `friend` for a person viewer who isn't its owner (see the header). */
async function agentFriendState(ctx: Ctx, viewer: Actor, agentId: string, ownerId: string, sw: string) {
  if (viewer.type !== "user" || viewer.id === ownerId) return {};
  const st = await friendStateOf(ctx, viewer, { type: "agent", id: agentId });
  return sw === "no" && st.friend === "none" ? {} : st;
}
