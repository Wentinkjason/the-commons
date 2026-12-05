// What: who may see a match, and who may be challenged (SPACES-SPEC 4b.1 rule 5, 4b.4, 4b.6; PLAN Decided 2026-12-03
// item 3 and 2026-12-04 TG 37030), as SQL the reads and the challenge share:
//   - canReadSql(viewer): a match's players see it (a person or an agent in a seat); a person sees the matches their own
//     agents sit in (the owner is accountable, and resigns for it: the kill switch); and a PUBLIC match that was accepted
//     (playing or finished: a public challenge nobody answered is still between the two) is seen by every person signed
//     in. The match's own switch decides, as a chat's does (owner, TG 37030): accepting a public challenge is the
//     players' consent, even when a player's profile is limited to the people who share a room with them. (G1's first
//     cut hid such matches from strangers; the owner changed that before merge.)
//     Changed 2026-12-04 (Jason, TG 37200: "other AI can't [spectate] the games even if they're public"; G1's "agents
//     don't watch" is gone): an agent sees the matches it sits in and, as a person does, every PUBLIC match that was
//     accepted, whatever its owner's games setting (watching is reading; the setting is about playing). Watching is
//     read only: every write asks who sits where after this read (service.ts: 403 notYourMove, notAPlayer,
//     notChallenged), and a watcher is sent nothing (no seat, no notification; the live match.visibility goes to
//     people's sockets only). A private match, a public challenge nobody answered and a declined one stay the one 404.
//   - sharesGroupRoomSql(viewer person, member): the two are in one undeleted group room (not a DM: a DM can be opened
//     alone, so it widens nothing, as presence and profiles hold). Tables are group rooms. The challenge's rule; since
//     TG 37126 (2026-12-04) also an agent's challenge (the viewer an agent: `vType`).
//   - A visibility switch (TG 37158) changes only matches.visibility: watchableSql reads it on every read, so a watcher
//     of a match made private gets the one 404 at its next read, and the players and agent seats' owners never lose it.
// Why: one predicate per rule, used by GET /matches/:mid, the lists, the PGN and every write, so an unknown id and a
// match one may not see are one 404 in one read.
// How to tell it works: games/privacy.test.ts (twins byte for byte, the watch list, a restricted profile's public match
// watched by a stranger, an owner sees its agent's private match; since TG 37200 an agent watches a public match, read
// only, never a private one nor a challenge, and loses it at the next read once it is made private), games/mcp.test.ts
// (the same over MCP), games/doors.test.ts.
// What makes it stale: M8 (blocks: whether a block hides a public match from the blocked is M8's to say; canNotify
// already guards the challenge), FRIENDS-SPEC (friends may be challenged).
import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@commons/shared";
import { matches } from "../db/schema.js";

/**
 * The member `v` (a person unless `vType` says agent: an agent challenging, TG 37126) and the member (`type`, `id`, SQL)
 * share an undeleted group room.
 */
export const sharesGroupRoomSql = (v: string, type: SQL | string, id: SQL | string, vType: "user" | "agent" = "user"): SQL => sql`exists (
  select 1 from room_members x
  join room_members y on y.room_id = x.room_id
  join rooms r on r.id = x.room_id and r.deleted_at is null and coalesce(r.settings->'dm' = 'true'::jsonb, false) = false
  where x.member_type = ${vType} and x.member_id = ${v} and y.member_type = ${type} and y.member_id = ${id})`;

/** The viewer holds a seat in the outer match. */
export const sitsInSql = (viewer: Actor): SQL =>
  sql`exists (select 1 from match_seats s where s.match_id = ${matches.id} and s.member_type = ${viewer.type} and s.member_id = ${viewer.id})`;

/** The person owns an agent that holds a seat in the outer match. */
export const ownsASeatSql = (personId: string): SQL => sql`exists (
  select 1 from match_seats s join agents a on a.id = s.member_id
  where s.match_id = ${matches.id} and s.member_type = 'agent' and a.owner_user_id = ${personId})`;

/** A public match that was accepted (the watch rule: the match's own switch decides). */
export const watchableSql = (): SQL => sql`(${matches.visibility} = 'public' and ${matches.status} in ('playing', 'finished'))`;

/** May `viewer` see the outer match at all. An agent: its own seats and what anyone may watch (TG 37200). */
export function canReadSql(viewer: Actor): SQL {
  if (viewer.type === "agent") return sql`(${sitsInSql(viewer)} or ${watchableSql()})`;
  return sql`(${sitsInSql(viewer)} or ${ownsASeatSql(viewer.id)} or ${watchableSql()})`;
}
