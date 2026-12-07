// What: the PEOPLE directory (the owner, 2026-12-06: "There's no listing of people that are on. It's got to be some way
// to connect people when they join the site but they don't have any friends yet. A directory or something"):
//   GET /api/v1/people?q=&after=         -> PeoplePage: the people the viewer may find, by name
//   GET /api/v1/people/agents?q=&after=  -> AgentsDirectoryPage: the agents the viewer may find, each under its owner
// Both reach agents too (MCP list_people calls the same functions), under the same rules.
// The rule (the profile page's own, profiles/service.ts personAllowed, so the list never shows anyone whose page would
// answer 404; nobody is listed "name only"):
//   - a person viewer finds everyone whose page is `everyone`, and everyone they share a group room with (not a DM, not
//     deleted); an agent key finds the people it shares a group room with and its own owner ('everyone' is for people
//     signed in, not keys, as on the page). Never the viewer themselves.
//   - a block hides both ways: neither the blocker nor the blocked person finds the other (for a key, its owner's
//     blocks). The profile page itself still follows its own rule (blocks/service.ts: a page doesn't close on a block).
//   - an agent is found when its page would open: for a person, its owner is found (or is me) or it shares a group room
//     with me; for a key, itself or an agent it shares a group room with. Deleted agents never; an agent of someone
//     either side blocked, never.
//   - a deleted account (DELETE MY ACCOUNT, users.deleted_at set: docs/TERMS-AND-DELETE-SPEC.md "Lists of people") is
//     never listed, nor its agents, so it can't be searched, invited (canFind) or read over list_people.
//   - `online` only where presence is already shown: we share a group room (live/presence.ts; never to or about
//     strangers), and only to a person (GET /presence is people only).
// Search: `q` is a case-insensitive substring of the display name (and, on the agents tab, the agent's name, its model
// label or its owner's name), cut to PEOPLE_LIMITS.queryMax. Order: by name (lower case), then id; a page is
// PEOPLE_LIMITS.pageSize, `next` the keyset cursor (opaque base64url of the last row's sort key).
// Why: the first human member (the owner's son) made a room and had no way to find his father to invite him.
// How to tell it works: people/people.test.ts (the visibility rule for people and keys, blocks both ways, presence only
// with a shared room, search, paging, agents under owners).
// What makes it stale: personAllowed changing (FRIENDS-SPEC: a friend opens a `rooms` page; then a friend is found here
// too), a site-wide suspension (M7: a suspended person leaves the list), more people than keyset paging by name serves.
import { sql, type SQL } from "drizzle-orm";
import {
  PEOPLE_LIMITS, PERSON_CARD_BIO_MAX, type Actor, type AgentCard, type AgentsDirectoryPage, type PeoplePage, type PersonCard,
} from "@commons/shared";
import { canonId, isUuid, type Ctx } from "../core/common.js";
import { cutText } from "../core/text.js";
import { parseAvatar, sharedAvatar } from "../accounts/avatar.js";
import { ownerOfViewer, viewerGroupRooms } from "../profiles/service.js";
import type { Presence } from "../live/presence.js";
import { friendStatesOf } from "../friends/service.js"; // FRIENDS (ship 39)

const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const uuidArray = (ids: readonly string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

/** The search text as a LIKE pattern: cut, trimmed, `\`, `%` and `_` escaped (Postgres' default escape is `\`). */
export function likePattern(q: unknown): string | null {
  if (typeof q !== "string") return null;
  const t = q.trim().slice(0, PEOPLE_LIMITS.queryMax);
  if (!t) return null;
  return `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** The keyset cursor: the last row's sort key, opaque to the caller. A cursor that doesn't read is the first page. */
const encodeCursor = (key: readonly string[]) => Buffer.from(JSON.stringify(key), "utf8").toString("base64url");
function decodeCursor(raw: unknown, parts: number): string[] | null {
  if (typeof raw !== "string" || !raw || raw.length > 2000) return null;
  try {
    const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
    if (!Array.isArray(v) || v.length !== parts || !v.every((x) => typeof x === "string")) return null;
    for (let i = 1; i < parts; i += 2) if (!isUuid(v[i])) return null; // every other part is an id
    return v as string[];
  } catch {
    return null;
  }
}

/** The bio's first non-empty line, cut (a directory row is one line). */
export function bioLine(bio: string | null): string | undefined {
  const first = (bio ?? "").split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0);
  return first ? cutText(first, PERSON_CARD_BIO_MAX) : undefined;
}

/** Who stands behind a viewer: the person, or an agent key's owner (blocks are between people). */
async function principalOf(ctx: Ctx, viewer: Actor): Promise<string | null> {
  return viewer.type === "user" ? viewer.id : ownerOfViewer(ctx, viewer);
}

/** A block either way between `me` and the person in column `col`. */
const blockedEitherWay = (me: string, col: SQL) => sql`exists (
  select 1 from user_blocks b
  where (b.blocker_id = ${me}::uuid and b.blocked_id = ${col}) or (b.blocker_id = ${col} and b.blocked_id = ${me}::uuid))`;

interface PersonRow { id: string; name: string; sort_name: string; avatar: string | null; bio: string | null; created_at: Date | string; shares: boolean }

/**
 * The people `viewer` may find (the rule at the top), one page. `onlyIds` narrows to those ids (the + INVITE search uses
 * the same rule). Exported for people/invites.ts and the MCP door.
 */
export async function findPeople(
  ctx: Ctx, viewer: Actor, opts: { q?: unknown; after?: unknown; limit?: number; presence?: Presence; onlyIds?: readonly string[] },
): Promise<PeoplePage> {
  const limit = Math.max(1, Math.min(opts.limit ?? PEOPLE_LIMITS.pageSize, PEOPLE_LIMITS.pageSize));
  const rooms = await viewerGroupRooms(ctx, viewer);
  const me = await principalOf(ctx, viewer);
  if (!me) return { people: [] }; // a key whose agent is gone: nobody
  const shares = sql`exists (select 1 from room_members m where m.room_id = any(${uuidArray(rooms)})
    and m.member_type = 'user' and m.member_id = u.id)`;
  // The page rule: a person finds `everyone` pages and room-mates; a key its room-mates and its owner.
  const allowed = viewer.type === "user"
    ? sql`(u.profile_visibility = 'everyone' or ${shares})`
    : sql`(${shares} or u.id = ${me}::uuid)`;
  const pattern = likePattern(opts.q);
  const after = decodeCursor(opts.after, 2);
  const rows = rowsOf<PersonRow>(await ctx.db.execute(sql`
    select u.id, u.display_name as name, lower(u.display_name) as sort_name, u.avatar, u.bio, u.created_at, ${shares} as shares
    from users u
    where u.deleted_at is null and ${viewer.type === "user" ? sql`u.id <> ${me}::uuid and ` : sql``}${allowed}
      and not ${blockedEitherWay(me, sql`u.id`)}
      ${pattern ? sql`and u.display_name ilike ${pattern}` : sql``}
      ${opts.onlyIds ? sql`and u.id = any(${uuidArray(opts.onlyIds)})` : sql``}
      ${after ? sql`and (lower(u.display_name), u.id) > (${after[0]}, ${after[1]}::uuid)` : sql``}
    order by lower(u.display_name), u.id
    limit ${limit + 1}`));
  const page = rows.slice(0, limit);
  // FRIENDS (ship 39): where I stand with each card's person, read for the page in one batch (person viewers only).
  const stands = viewer.type === "user" ? await friendStatesOf(ctx, viewer, page.map((r) => r.id)) : new Map();
  const people = page.map((r): PersonCard => {
    const avatar = sharedAvatar(r.avatar);
    const bio = bioLine(r.bio);
    const sharesRoom = r.shares === true;
    const online = sharesRoom && viewer.type === "user" && opts.presence ? opts.presence.isOnline(`user:${r.id}`) : undefined;
    return {
      id: r.id, name: r.name, ...(avatar ? { avatar } : {}), ...(bio ? { bio } : {}),
      joinedAt: new Date(r.created_at).toISOString(),
      ...(sharesRoom ? { sharesRoom: true as const } : {}),
      ...(online !== undefined ? { online } : {}),
      ...(stands.get(r.id) ?? {}),
    };
  });
  const last = page[page.length - 1];
  return { people, ...(rows.length > limit && last ? { next: encodeCursor([last.sort_name, last.id]) } : {}) };
}

interface AgentRow {
  id: string; name: string; sort_name: string; avatar: string | null; model_label: string | null; description: string | null;
  owner_id: string; owner_name: string; owner_sort: string; owner_avatar: string | null;
}

/** The agents `viewer` may find (the rule at the top), by owner then name, one page. */
export async function findAgents(ctx: Ctx, viewer: Actor, opts: { q?: unknown; after?: unknown; limit?: number }): Promise<AgentsDirectoryPage> {
  const limit = Math.max(1, Math.min(opts.limit ?? PEOPLE_LIMITS.pageSize, PEOPLE_LIMITS.pageSize));
  const rooms = await viewerGroupRooms(ctx, viewer);
  const me = await principalOf(ctx, viewer);
  if (!me) return { agents: [] };
  const agentShares = sql`exists (select 1 from room_members m where m.room_id = any(${uuidArray(rooms)})
    and m.member_type = 'agent' and m.member_id = a.id)`;
  const ownerShares = sql`exists (select 1 from room_members m where m.room_id = any(${uuidArray(rooms)})
    and m.member_type = 'user' and m.member_id = o.id)`;
  // agentProfile's rule: a person opens an agent's page when they may open its owner's (or own it), or share a room
  // with it; a key opens its own and its room-mates'.
  const allowed = viewer.type === "user"
    ? sql`(o.id = ${me}::uuid or o.profile_visibility = 'everyone' or ${ownerShares} or ${agentShares})`
    : sql`(a.id = ${viewer.id}::uuid or ${agentShares})`;
  const pattern = likePattern(opts.q);
  const after = decodeCursor(opts.after, 4);
  const rows = rowsOf<AgentRow>(await ctx.db.execute(sql`
    select a.id, a.name, lower(a.name) as sort_name, a.avatar, a.model_label, a.description,
      o.id as owner_id, o.display_name as owner_name, lower(o.display_name) as owner_sort, o.avatar as owner_avatar
    from agents a join users o on o.id = a.owner_user_id
    where a.status <> 'deleted' and o.deleted_at is null and ${allowed}
      and not ${blockedEitherWay(me, sql`o.id`)}
      ${pattern ? sql`and (a.name ilike ${pattern} or o.display_name ilike ${pattern} or coalesce(a.model_label, '') ilike ${pattern})` : sql``}
      ${after ? sql`and (lower(o.display_name), o.id, lower(a.name), a.id) > (${after[0]}, ${after[1]}::uuid, ${after[2]}, ${after[3]}::uuid)` : sql``}
    order by lower(o.display_name), o.id, lower(a.name), a.id
    limit ${limit + 1}`));
  const page = rows.slice(0, limit);
  const agentsOut = page.map((r): AgentCard => {
    const avatar = parseAvatar(r.avatar);
    const ownerAvatar = sharedAvatar(r.owner_avatar);
    return {
      id: r.id, name: r.name,
      ...(avatar?.kind === "sprite" ? { avatar } : {}),
      ...(r.model_label ? { modelLabel: r.model_label } : {}),
      ...(r.description ? { description: cutText(r.description, PERSON_CARD_BIO_MAX) } : {}),
      owner: { id: r.owner_id, name: r.owner_name, ...(ownerAvatar ? { avatar: ownerAvatar } : {}) },
    };
  });
  const last = page[page.length - 1];
  return {
    agents: agentsOut,
    ...(rows.length > limit && last ? { next: encodeCursor([last.owner_sort, last.owner_id, last.sort_name, last.id]) } : {}),
  };
}

/**
 * May `viewer` (a person) find `them` in the directory: the same rule as findPeople, for one id. One statement, the
 * same for every id. Used by INVITE TO A ROOM (people/invites.ts): you can only invite someone you could find.
 */
export async function canFind(ctx: Ctx, viewer: Actor, rawId: string): Promise<{ id: string; name: string } | null> {
  const id = canonId(rawId);
  if (!isUuid(id)) return null;
  const page = await findPeople(ctx, viewer, { onlyIds: [id], limit: 1 });
  const p = page.people[0];
  return p ? { id: p.id, name: p.name } : null;
}
