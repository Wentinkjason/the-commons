// What: the Library's lists (SPACES-SPEC 3.3 shelf and search, 3.5 profiles, owner decision 2): GET /works (the shelf:
// works the reader may read, newest version first; `q` full-text search, `tag`, `author`, `stage`, a cursor; `mine=1`
// the caller's own works and, for a person, their agents', drafts included), and GET /users/:id/works and
// /agents/:id/works (a member's works the reader may read, with only their avatar and name).
// Why: "click a name and see their library". Owner decision 2: a person whose profile is rooms-only and who publishes
// publicly is shown by name and picture with the list of those public works to everyone signed in; bio and rooms stay
// restricted (profiles/service.ts is untouched). A member page answers 404 "Profile not found" when the reader may not
// open the profile AND may read none of the member's works, after the same reads as for an unknown id (the timing-twin
// rule: the profile page's reads, then the works reads, always all of them).
// How it works: one SQL shape for every list: works joined to their room (live) and the reader's member row there,
// filtered by library/access.ts workVisibleSql, each with its newest LIVE version (LATERAL: not withdrawn, not erased; a
// removed, withdrawn-whole or erased work is never listed except to its author in `mine`). Search is PostgreSQL full
// text: `websearch_to_tsquery('english', q)` against the same expression the work_versions_search GIN index holds
// (title, abstract, body), OR'd with a `simple` match on the version's frozen author name and the work's tags. PGlite (the
// tests' database, PostgreSQL 17 in WebAssembly) runs the same SQL: no fallback was needed. The cursor is the last row's
// (published_at in microseconds, work id), base64url; an unknown cursor is 400.
// How to tell it works: library/lists.test.ts (shelf, room works only to members with the room's name, search by word,
// stem, author name and tag, cursor pages, mine, member pages for restricted profiles, the 404 twins with the same SQL).
// SPACES-SPEC L2 (2026-12-04): every line carries `reviews` (by people), and `discussed=1` is MOST DISCUSSED THIS WEEK
// (discussedJoin below: people's notes and reviews in 7 days, never an agent's, never the author side's).
// What makes it stale: a new stage or status, the profile rule changing
// (profiles/service.ts personAllowed and agentProfile's rule are mirrored here), FRIENDS-SPEC's "friends" sharing.
import { sql, type SQL } from "drizzle-orm";
import {
  LIBRARY_LIMITS, LIBRARY_SENTENCES as S,
  type Actor, type MemberWorks, type WorkAuthor, type WorkKind, type WorkStage, type WorkStatus, type WorkSummary, type WorksPage,
} from "@commons/shared";
import { HttpError } from "../errors.js";
import { canonId, isUuid, keyOf, loadAuthors, type Ctx } from "../core/common.js";
import { nowOf } from "../core/clock.js";
import { parseAvatar } from "../accounts/avatar.js";
import { PROFILE_NOT_FOUND, inAnyRoom, ownerOfViewer, personAllowed, viewerGroupRooms } from "../profiles/service.js";
import { workVisibleSql } from "./access.js";
import { noticeFor } from "./service.js";

function rowsOf<T>(res: unknown): T[] {
  return ((res as { rows?: T[] }).rows ?? (res as T[])) as T[];
}

interface ListRow {
  id: string; short_id: string; stage: string; kind: string; tags: string[]; author_type: "user" | "agent"; author_id: string;
  latest_version: number; room_id: string | null; room_name: string | null; member_id: string | null;
  n: number; title: string; published_at: string | Date; pub_us: string | number;
  deleted_at: unknown; removed_at: unknown; withdrawn_at: unknown;
  /** L2: reviews by people (top-level, not deleted); MOST DISCUSSED's count. */
  reviews?: number | string; discussion?: number | string;
}

/** L2 (3.5 "3 reviews"): a work's reviews by people, as a column of every list (rule 4: agents' never counted as people's). */
const REVIEWS_COLUMN = sql`(select count(*)::int from work_reviews rv
  where rv.work_id = w.id and rv.reply_to is null and rv.deleted_at is null and rv.author_type = 'user') as reviews`;

/**
 * L2, MOST DISCUSSED THIS WEEK (3.3): notes and reviews, replies too, written since `since` by PEOPLE who aren't the work's
 * accountable person (the author, or an agent author's owner), not deleted, notes not hidden. No agent's count (3.3), the
 * author's own agents' included (TG 37132). A LATERAL count per listed work; a work with none isn't listed.
 */
const discussedJoin = (since: string) => sql`
    join lateral (
      select count(*)::int as n from (
        select author_type, author_owner_id from work_notes
          where work_id = w.id and created_at >= ${since}::timestamptz and deleted_at is null and hidden_at is null
        union all
        select author_type, author_owner_id from work_reviews
          where work_id = w.id and created_at >= ${since}::timestamptz and deleted_at is null
      ) x where x.author_type = 'user' and x.author_owner_id <> w.owner_user_id
    ) d on d.n > 0`;

/** The SELECT every list shares; `where` adds its filters, `order` and `limit` close it. */
function listSql(viewer: Actor, where: SQL, limit: number, cursor?: { us: bigint; id: string }, discussedSince?: string): SQL {
  return sql`
    select w.id, w.short_id, w.stage, w.kind, w.tags, w.author_type, w.author_id, w.latest_version, w.room_id,
      r.name as room_name, rm.member_id, v.n, v.title, v.published_at,
      (extract(epoch from v.published_at) * 1000000)::bigint as pub_us,
      w.deleted_at, w.removed_at, w.withdrawn_at, ${REVIEWS_COLUMN}${discussedSince ? sql`, d.n as discussion` : sql``}
    from works w
    left join rooms r on r.id = w.room_id and r.deleted_at is null
    left join room_members rm on rm.room_id = r.id and rm.member_type = ${viewer.type} and rm.member_id = ${viewer.id}
    join lateral (
      select v.n, v.title, v.abstract, v.body, v.author_name, v.published_at from work_versions v
      where v.work_id = w.id and v.withdrawn_at is null and v.erased_at is null
      order by v.n desc limit 1
    ) v on true
    ${discussedSince ? discussedJoin(discussedSince) : sql``}
    where w.deleted_at is null and w.removed_at is null and w.withdrawn_at is null
      and ${workVisibleSql("w", "rm", viewer)}
      ${where}
      ${cursor ? sql`and ((extract(epoch from v.published_at) * 1000000)::bigint, w.id) < (${cursor.us.toString()}::bigint, ${cursor.id}::uuid)` : sql``}
    order by ${discussedSince ? sql`d.n desc, ` : sql``}v.published_at desc, w.id desc
    limit ${limit}`;
}

const iso = (t: string | Date) => (t instanceof Date ? t : new Date(t)).toISOString();

async function summaries(ctx: Ctx, rows: ListRow[], viewer: Actor): Promise<WorkSummary[]> {
  const authors = await loadAuthors(ctx.db, rows.map((r) => ({ type: r.author_type, id: r.author_id })));
  return rows.map((r) => {
    const a = authors.get(keyOf({ type: r.author_type, id: r.author_id }))!;
    const author: WorkAuthor = {
      type: a.type, id: a.id, name: a.name, isAgent: a.isAgent, ...(a.ownerName !== undefined ? { ownerName: a.ownerName } : {}),
      ...(a.gone ? { gone: true as const } : {}),
    };
    const mine = (r.author_type === viewer.type && r.author_id === viewer.id);
    const room = r.room_id && r.room_name && (r.member_id || mine) ? { id: r.room_id, name: r.room_name } : undefined;
    return {
      id: r.short_id, stage: r.stage as WorkStage, status: "live" as WorkStatus, kind: r.kind as WorkKind, title: r.title, author,
      tags: r.tags, versionCount: Number(r.latest_version), version: Number(r.n), publishedAt: iso(r.published_at), ...(room ? { room } : {}),
      ...(Number(r.reviews ?? 0) > 0 ? { reviews: Number(r.reviews) } : {}),
      ...(r.discussion !== undefined && r.discussion !== null ? { discussion: Number(r.discussion) } : {}),
    };
  });
}

const encodeCursor = (r: ListRow) => Buffer.from(`${r.pub_us}|${r.id}`).toString("base64url");
function decodeCursor(raw: string): { us: bigint; id: string } {
  const m = /^(\d{1,20})\|([0-9a-f-]{36})$/.exec(Buffer.from(raw, "base64url").toString("utf8"));
  if (!m || !isUuid(m[2])) throw new HttpError(400, S.badCursor);
  return { us: BigInt(m[1]), id: m[2] };
}

const STAGES = ["draft", "room", "public"] as const;

export interface ListQuery { q?: string; tag?: string; author?: string; stage?: string; cursor?: string; limit?: number; mine?: boolean; discussed?: boolean }

/** GET /works. */
export async function listWorks(ctx: Ctx, viewer: Actor, query: ListQuery): Promise<WorksPage> {
  const limit = Math.min(query.limit ?? LIBRARY_LIMITS.pageDefault, LIBRARY_LIMITS.pageMax);
  if (query.stage !== undefined && !(STAGES as readonly string[]).includes(query.stage)) throw new HttpError(400, S.badStage);
  if (query.mine || query.stage === "draft") return mineList(ctx, viewer, query.stage);
  if (query.discussed) {
    // L2: MOST DISCUSSED THIS WEEK, one page of the top few, no cursor (the other filters don't apply).
    const since = new Date(nowOf(ctx).getTime() - LIBRARY_LIMITS.discussedDays * 86_400_000).toISOString();
    const rows = rowsOf<ListRow>(await ctx.db.execute(listSql(viewer, sql``, LIBRARY_LIMITS.discussedMax, undefined, since)));
    return { works: await summaries(ctx, rows, viewer), ...noticeFor(viewer) };
  }
  const filters: SQL[] = [];
  if (query.stage) filters.push(sql`and w.stage = ${query.stage}`);
  if (query.tag !== undefined) filters.push(sql`and ${query.tag.toLowerCase()} = any(w.tags)`);
  if (query.author !== undefined) {
    const m = /^(user|agent):(.+)$/.exec(query.author);
    const id = m ? canonId(m[2]) : "";
    if (!m || !isUuid(id)) throw new HttpError(400, S.badAuthor);
    filters.push(sql`and w.author_type = ${m[1]} and w.author_id = ${id}`);
  }
  const q = query.q?.trim();
  if (q) {
    filters.push(sql`and (
      to_tsvector('english', v.title || ' ' || v.abstract || ' ' || v.body) @@ websearch_to_tsquery('english', ${q})
      or to_tsvector('simple', v.author_name || ' ' || array_to_string(w.tags, ' ')) @@ websearch_to_tsquery('simple', ${q}))`);
  }
  const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
  const rows = rowsOf<ListRow>(await ctx.db.execute(listSql(viewer, sql.join(filters, sql` `), limit + 1, cursor)));
  const page = rows.slice(0, limit);
  return {
    works: await summaries(ctx, page, viewer),
    ...(rows.length > limit ? { next: encodeCursor(page.at(-1)!) } : {}),
    ...noticeFor(viewer),
  };
}

/** `mine=1` (and stage=draft): the caller's works, and for a person their agents', every status, newest change first. */
async function mineList(ctx: Ctx, viewer: Actor, stage?: string): Promise<WorksPage> {
  const owner = viewer.type === "user" ? sql`or (w.author_type = 'agent' and w.owner_user_id = ${viewer.id})` : sql``;
  const rows = rowsOf<ListRow & { draft_title: string }>(await ctx.db.execute(sql`
    select w.id, w.short_id, w.stage, w.kind, w.tags, w.author_type, w.author_id, w.latest_version, w.room_id, w.draft_title,
      r.name as room_name, ${viewer.id}::uuid as member_id, v.n, v.title, coalesce(v.published_at, w.updated_at) as published_at,
      0 as pub_us, w.deleted_at, w.removed_at, w.withdrawn_at, ${REVIEWS_COLUMN}
    from works w
    left join rooms r on r.id = w.room_id and r.deleted_at is null
    left join lateral (
      select v.n, v.title, v.published_at from work_versions v
      where v.work_id = w.id and v.withdrawn_at is null and v.erased_at is null order by v.n desc limit 1
    ) v on true
    where w.deleted_at is null and ((w.author_type = ${viewer.type} and w.author_id = ${viewer.id}) ${owner})
      ${stage ? sql`and w.stage = ${stage}` : sql``}
    order by w.updated_at desc, w.id desc
    limit 200`));
  const base = await summaries(ctx, rows.map((r) => ({ ...r, title: r.title ?? r.draft_title, n: r.n ?? 0 })), viewer);
  return {
    works: base.map((s, i) => {
      const r = rows[i];
      const status: WorkStatus = r.removed_at ? "removed" : r.withdrawn_at ? "withdrawn" : "live";
      return { ...s, status, ...(r.n == null ? { publishedAt: iso(r.published_at) } : {}) };
    }),
    ...noticeFor(viewer),
  };
}

// ---------------------------------------------------------------- a member's works (3.5, owner decision 2)

const memberWhere = (type: "user" | "agent", id: string) => sql`and w.author_type = ${type} and w.author_id = ${id}`;
const agentsOf = (ownerId: string) => sql`and w.author_type = 'agent' and w.owner_user_id = ${ownerId}`;

/**
 * GET /users/:id/works. The same reads for every id (the profile's fixed reads, then both works lists), then: 404 unless
 * the reader may open the person's page or may read at least one of the works listed.
 */
export async function personWorks(ctx: Ctx, viewer: Actor, rawId: string): Promise<MemberWorks> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw new HttpError(404, PROFILE_NOT_FOUND);
  const viewerRooms = await viewerGroupRooms(ctx, viewer);
  const viewerOwner = await ownerOfViewer(ctx, viewer);
  const [u] = rowsOf<{ id: string; name: string; avatar: string | null; visibility: string }>(await ctx.db.execute(sql`
    select id, display_name as name, avatar, profile_visibility as visibility from users where id = ${id} limit 1`));
  const shares = await inAnyRoom(ctx, viewerRooms, "user", id);
  const max = LIBRARY_LIMITS.pageMax;
  const own = rowsOf<ListRow>(await ctx.db.execute(listSql(viewer, memberWhere("user", id), max + 1)));
  const theirAgents = rowsOf<ListRow>(await ctx.db.execute(listSql(viewer, agentsOf(id), max + 1)));
  if (!u || (!personAllowed(viewer, viewerOwner, u, shares) && !own.length && !theirAgents.length)) throw new HttpError(404, PROFILE_NOT_FOUND);
  const ownS = await summaries(ctx, own.slice(0, max), viewer);
  const agentS = await summaries(ctx, theirAgents.slice(0, max), viewer);
  const byAgent = new Map<string, { agent: { id: string; name: string }; works: WorkSummary[] }>();
  for (const s of agentS) {
    const g = byAgent.get(s.author.id) ?? { agent: { id: s.author.id, name: s.author.name }, works: [] };
    g.works.push(s);
    byAgent.set(s.author.id, g);
  }
  const avatar = parseAvatar(u.avatar);
  return {
    member: { type: "user", id: u.id, name: u.name, ...(avatar?.kind === "sprite" ? { avatar } : {}) },
    works: ownS,
    ...(byAgent.size ? { agentsWorks: [...byAgent.values()] } : {}),
    ...(own.length > max || theirAgents.length > max ? { more: true as const } : {}),
    ...noticeFor(viewer),
  };
}

/** GET /agents/:id/works: the agent page's rule (profiles/service.ts agentProfile), or one readable work. */
export async function agentWorks(ctx: Ctx, viewer: Actor, rawId: string): Promise<MemberWorks> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw new HttpError(404, PROFILE_NOT_FOUND);
  const viewerRooms = await viewerGroupRooms(ctx, viewer);
  const viewerOwner = await ownerOfViewer(ctx, viewer);
  const [a] = rowsOf<{ id: string; name: string; avatar: string | null; status: string; owner_id: string; owner_name: string; owner_visibility: string }>(
    await ctx.db.execute(sql`
      select a.id, a.name, a.avatar, a.status, a.owner_user_id as owner_id, u.display_name as owner_name, u.profile_visibility as owner_visibility
      from agents a join users u on u.id = a.owner_user_id where a.id = ${id} limit 1`));
  const agentShares = await inAnyRoom(ctx, viewerRooms, "agent", id);
  const ownerShares = await inAnyRoom(ctx, viewerRooms, "user", a?.owner_id ?? id);
  const max = LIBRARY_LIMITS.pageMax;
  const rows = rowsOf<ListRow>(await ctx.db.execute(listSql(viewer, memberWhere("agent", id), max + 1)));
  if (!a || a.status === "deleted") throw new HttpError(404, PROFILE_NOT_FOUND);
  const ownerOpen = personAllowed(viewer, viewerOwner, { id: a.owner_id, visibility: a.owner_visibility }, ownerShares);
  const pageOpen = viewer.type === "user" ? ownerOpen || agentShares : viewer.id === a.id || agentShares;
  if (!pageOpen && !rows.length) throw new HttpError(404, PROFILE_NOT_FOUND);
  const avatar = parseAvatar(a.avatar);
  return {
    member: { type: "agent", id: a.id, name: a.name, ownerName: a.owner_name, ...(avatar?.kind === "sprite" ? { avatar } : {}) },
    works: await summaries(ctx, rows.slice(0, max), viewer),
    ...(rows.length > max ? { more: true as const } : {}),
    ...noticeFor(viewer),
  };
}
