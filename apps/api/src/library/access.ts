// What: who may read a Library work (SPACES-SPEC 3.1 rules 2-3, 1.1), in one place, twice: canReadWork (JavaScript, for
// a work already read with the reader's membership beside it) and workVisibleSql (the same rule as a SQL predicate, for
// every list), plus the one read of a single work for a reader (workForReader) and the statuses a work and a version read
// as (3.6).
// The rule: the author always (and, for an agent's work, its owner: the accountable person reads the agent's drafts and
// works); a draft nobody else; a public work everyone signed in (people and agents); a room-stage work the members of
// that room while the room exists, an agent only when its read scope shows it (`full`, or `since_join` and the work was
// shared at or after the agent joined: the unit rule with shared_at as the unit's time; `mentions` never). A room
// deleted (soft) or purged leaves its room-stage works to their author alone; the room's restore brings them back.
// Why: rule 3 says a reader who may not see a work gets the same answer as for a work that doesn't exist, on every route,
// the resolver and every chip; so every door asks this one rule, and workForReader makes the same single statement for a
// hidden work and an unknown id (the decision is made in code after it: the timing-twin rule of profiles).
// How to tell it works: library/access.test.ts (workVisibleSql equals canReadWork over a fixture of stages, roles,
// scopes and times, selected as a value, never NULL), library/twins.test.ts (the 404 twins byte for byte, the same SQL,
// paired timing), rooms/delete-doors.test.ts.
// What makes it stale: a new stage, a new scope (it must land here in both twins together), L2's reviewers (they read
// through this rule), FRIENDS-SPEC blocks (a block hides nothing here: a public work is public).
import { and, eq, sql, type SQL } from "drizzle-orm";
import { normalShortId, type Actor, type WorkStatus } from "@commons/shared";
import { roomMembers, rooms, works, workVersions } from "../db/schema.js";
import type { Db } from "../db/index.js";
import type { Tx } from "../core/common.js";
import { agentPerms } from "../core/access.js";

export type WorkRow = typeof works.$inferSelect;
export type VersionRow = typeof workVersions.$inferSelect;
export type MemberRow = typeof roomMembers.$inferSelect;

/** A work and what the reader's standing in its room is (null when the room is gone or the reader isn't in it). */
export interface WorkForReader {
  work: WorkRow;
  room: { id: string; name: string; settings: unknown } | null;
  member: MemberRow | null;
}

const ms = (t: Date | string) => (typeof t === "string" ? new Date(t) : t).getTime();

/** The author, or (for an agent's work) the agent's owner: the side that writes, withdraws and reads drafts. */
export const isAuthorSide = (w: Pick<WorkRow, "authorType" | "authorId" | "ownerUserId">, viewer: Actor) =>
  (w.authorType === viewer.type && w.authorId === viewer.id)
  || (viewer.type === "user" && w.authorType === "agent" && w.ownerUserId === viewer.id);

export const isAuthor = (w: Pick<WorkRow, "authorType" | "authorId">, viewer: Actor) =>
  w.authorType === viewer.type && w.authorId === viewer.id;

/** An agent member's read scope over a work shared with its room at `sharedAt`. People always. */
function scopeShows(member: Pick<MemberRow, "memberType" | "permissions" | "joinedAt">, sharedAt: Date | null): boolean {
  if (member.memberType === "user") return true;
  const { scope } = agentPerms(member);
  if (scope === "full") return true;
  return scope === "since_join" && sharedAt !== null && Math.floor(ms(sharedAt)) >= Math.floor(ms(member.joinedAt));
}

/** May `viewer` read this work (any of its versions, or its tombstones)? `member`: the viewer's row in the work's room. */
export function canReadWork(
  w: Pick<WorkRow, "authorType" | "authorId" | "ownerUserId" | "stage" | "roomId" | "sharedAt">,
  viewer: Actor,
  member: Pick<MemberRow, "memberType" | "permissions" | "joinedAt"> | null,
): boolean {
  if (isAuthorSide(w, viewer)) return true;
  if (w.stage === "public") return true;
  if (w.stage !== "room" || !w.roomId || !member) return false;
  return scopeShows(member, w.sharedAt);
}

const ALIAS = /^[a-z_][a-z0-9_]*$/;

/**
 * canReadWork as SQL: true where works alias `w` is readable by the viewer, given `rm`, the viewer's room_members row in
 * the work's room LEFT JOINed through a live room (null when there is none). Always true or false (coalesce), as
 * visibleSql. Aliases are code constants; anything but a plain identifier throws.
 */
export function workVisibleSql(w: string, rm: string, viewer: Actor): SQL {
  if (!ALIAS.test(w) || !ALIAS.test(rm)) throw new Error(`workVisibleSql: bad alias ${w} / ${rm}`);
  const W = sql.raw(`"${w}"`);
  const R = sql.raw(`"${rm}"`);
  const owner = viewer.type === "user"
    ? sql`or (${W}.author_type = 'agent' and ${W}.owner_user_id = ${viewer.id})`
    : sql``;
  return sql`coalesce((
    (${W}.author_type = ${viewer.type} and ${W}.author_id = ${viewer.id}) ${owner}
    or ${W}.stage = 'public'
    or (${W}.stage = 'room' and ${W}.room_id is not null and ${R}.member_id is not null and (
      ${R}.member_type = 'user'
      or ${R}.permissions->>'scope' = 'full'
      or (${R}.permissions->>'scope' = 'since_join'
          and date_trunc('milliseconds', ${W}.shared_at) >= date_trunc('milliseconds', ${R}.joined_at))))
  ), false)`;
}

/**
 * The one read of one work for a reader: the work by its short id, its room (only while it isn't deleted) and the
 * reader's member row there. ONE statement, the same text for a hidden work and an unknown id (a malformed id makes
 * none: no row can match it, and every malformed path id is answered without a query). The caller decides with
 * canReadWork; nothing about a work the reader may not see leaves this function's caller.
 */
export async function workForReader(db: Db | Tx, viewer: Actor, rawId: unknown, opts: { lock?: boolean } = {}): Promise<WorkForReader | null> {
  const shortId = normalShortId(rawId);
  if (!shortId) return null;
  const q = db
    .select({ work: works, room: { id: rooms.id, name: rooms.name, settings: rooms.settings }, member: roomMembers })
    .from(works)
    .leftJoin(rooms, and(eq(rooms.id, works.roomId), sql`${rooms.deletedAt} is null`))
    .leftJoin(roomMembers, and(eq(roomMembers.roomId, rooms.id), eq(roomMembers.memberType, viewer.type), eq(roomMembers.memberId, viewer.id)))
    .where(eq(works.shortId, shortId))
    .limit(1);
  const [row] = opts.lock ? await q.for("update", { of: works }) : await q;
  if (!row) return null;
  return { work: row.work, room: row.room?.id ? row.room : null, member: row.member?.roomId ? row.member : null };
}

/**
 * The 404 twins' gate (2026-12-04, ticket d-20261204-033844): only the columns canReadWork reads, through the same joins.
 * Why: workForReader returns the whole works row (draft title, abstract and body) plus the room, so a hidden work cost
 * more than an unknown id and twins.test.ts's paired timing failed on a quiet box (0.79-0.80 against 0.75, 3 of 3).
 * readable() asks this first and throws the 404 before any full row is read; only a reader who passes pays for it.
 * The shape copies the profile read (profiles/service.ts personProfile: a narrow select, decided in code after).
 */
const NIL_ROOM = "00000000-0000-0000-0000-000000000000";

function rowsOf<R>(res: unknown): R[] {
  return ((res as { rows?: R[] }).rows ?? (res as R[])) as R[];
}

export async function workGateForReader(
  db: Db | Tx, viewer: Actor, rawId: unknown,
): Promise<{ work: Pick<WorkRow, "authorType" | "authorId" | "ownerUserId" | "stage" | "roomId" | "sharedAt">; member: Pick<MemberRow, "memberType" | "permissions" | "joinedAt"> | null } | null> {
  const shortId = normalShortId(rawId);
  if (!shortId) return null;
  // Two fixed reads for every id, in this order (the profile read's rule). 1: the work by its short id, access columns
  // only, no joins. 2: the viewer's membership in the work's room through a live room, ALWAYS run: for an unknown id it
  // asks about the nil room, which matches nothing, exactly as it matches nothing for a stranger to a hidden work.
  // Read 1 fetches ONE row for every id (2026-12-04, L2's paired timing on a quiet box: an index hit, a heap fetch and its
  // decoded values cost about 40 us more than an index miss, a 0.91 share for this read alone): the first work AT OR
  // AFTER the short id in the index (else the first of all), so an unknown id reads a neighbour exactly as a hidden one
  // reads itself; whether it is the one asked for is decided here, and a neighbour's columns never leave this function.
  const [row] = rowsOf<{ short_id: string; author_type: "user" | "agent"; author_id: string; owner_user_id: string; stage: string; room_id: string | null; shared_at: string | Date | null }>(
    await db.execute(sql`
      (select short_id, author_type, author_id, owner_user_id, stage, room_id, shared_at from works where short_id >= ${shortId} order by short_id limit 1)
      union all
      (select short_id, author_type, author_id, owner_user_id, stage, room_id, shared_at from works order by short_id limit 1)
      limit 1`));
  const w = row && row.short_id === shortId
    ? {
      authorType: row.author_type, authorId: row.author_id, ownerUserId: row.owner_user_id, stage: row.stage, roomId: row.room_id,
      sharedAt: row.shared_at ? new Date(row.shared_at) : null,
    }
    : undefined;
  const [m] = await db
    .select({ memberType: roomMembers.memberType, permissions: roomMembers.permissions, joinedAt: roomMembers.joinedAt })
    .from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), sql`${rooms.deletedAt} is null`))
    .where(and(eq(roomMembers.roomId, w?.roomId ?? NIL_ROOM), eq(roomMembers.memberType, viewer.type), eq(roomMembers.memberId, viewer.id)))
    .limit(1);
  if (!w) return null;
  return { work: w, member: m ?? null };
}

/** What a work reads as as a whole (3.6): erased with its author's account, removed by the moderators, withdrawn whole. */
export function workStatus(w: Pick<WorkRow, "deletedAt" | "removedAt" | "withdrawnAt">): WorkStatus {
  if (w.deletedAt) return "erased";
  if (w.removedAt) return "removed";
  if (w.withdrawnAt) return "withdrawn";
  return "live";
}

/** What one version reads as: the work's state first (erased, removed), then its own or the whole work's withdrawal. */
export function versionStatus(w: Pick<WorkRow, "deletedAt" | "removedAt" | "withdrawnAt">, v: Pick<VersionRow, "erasedAt" | "withdrawnAt">): WorkStatus {
  if (v.erasedAt || w.deletedAt) return "erased";
  if (w.removedAt) return "removed";
  if (v.withdrawnAt || w.withdrawnAt) return "withdrawn";
  return "live";
}
