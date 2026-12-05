// What: POST /api/v1/links/resolve (SPACES-SPEC 5.2): up to 50 SiteLinks (packages/shared links.ts) in, one answer per
// link out, in order: `ok` with the chip's facts, `withdrawn` / `removed` with what 3.6 allows, or `unknown`, ONE state
// for missing, malformed, deleted and not-allowed alike (rule 3). Works (L1a) and every kind that exists today: a person
// and an agent (the profile pages' rule, widened by owner decision 2: a member with a public work the reader can read is
// named), a room (its members), a card and a doc (members of its room, an agent by its read scope: unitVisibleSql). A
// thread, a post, a table or a match is `unknown` until its space is built. Never fetches a URL.
// Why: chips in chat, docs, forums and the Library draw from this one call per page view; a chip must never tell a reader
// that a draft, a room-stage work, a private room or a hidden doc exists at an address.
// How it works: links are grouped by type; each type present makes its fixed batch of statements whatever the ids name
// (missing and hidden ids go through the same queries with the same text), and the decision is made in code. A link
// whose id isn't of its type's form, a card or doc whose `room` isn't its room, or a version that doesn't exist is
// `unknown`. 60 calls a minute per caller (library/limits.ts), counted before anything is read.
// How to tell it works: library/resolve.test.ts (every kind ok and unknown, each tombstone, the cited version vs the
// newest, the room check on cards and docs, an agent's scope, the 51-link 400, the 61st call 429, the twins' same SQL and
// bodies), library/twins.test.ts (paired timing).
// SPACES-SPEC F1 (2026-12-04): a forum thread and a forum post answer here too (resolveForums): `ok` with the thread's
// title and replies (`[THREAD] <title> · 14 replies`), or a post's number, its thread's title and its author
// (`[POST] #14 in <thread title> · <name>`), to people; `unknown` for a deleted thread, a deleted or hidden post, a number
// past the thread's, and for every agent (agents are off the forums until F3's forum_access), through the same two
// statements whatever the ids name.
// What makes it stale: TABLETOP and GAMES landing (their types answer here), L2 (a note or review link), D5a's grants
// (unitVisibleSql widens on its own), FRIENDS-SPEC blocks, F3 (an agent with forum_access reads threads and posts).
import { sql } from "drizzle-orm";
import {
  LIBRARY_LIMITS, LIBRARY_SENTENCES as S, LINK_TYPES, REMOVE_HIDES_BYLINE, linkIdOk,
  type Actor, type LinkResolution, type LinkType, type ResolveLinksResponse, type WorkRemoveCategory,
} from "@commons/shared";
import { HttpError } from "../errors.js";
import { limitKey } from "../core/limits.js";
import { unitVisibleSql } from "../core/access.js";
import { loadAuthors, type Ctx } from "../core/common.js";
import { ownerOfViewer, personAllowed, viewerGroupRooms } from "../profiles/service.js";
import { canReadWork, versionStatus } from "./access.js";
import { LIB_RESOLVE_AGENT, LIB_RESOLVE_PERSON } from "./limits.js";
import { noticeFor } from "./service.js";

function rowsOf<T>(res: unknown): T[] {
  return ((res as { rows?: T[] }).rows ?? (res as T[])) as T[];
}
const uuids = (ids: readonly string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;
const texts = (ids: readonly string[]) => sql`${`{${ids.join(",")}}`}::text[]`;
const UNKNOWN: LinkResolution = { state: "unknown" };
const iso = (t: string | Date) => (t instanceof Date ? t : new Date(t)).toISOString();
const posInt = (v: unknown, max = 1_000_000) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max;

/** A link as the client sent it, checked: its type, its id in its type's form, its numbers whole and positive. */
interface Asked { type: LinkType; id: string; version?: number; room?: string; number?: number }
function asked(raw: unknown): Asked | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.type !== "string" || !(LINK_TYPES as readonly string[]).includes(o.type)) return null;
  const type = o.type as LinkType;
  const id = typeof o.id === "string" ? (type === "work" || type === "thread" || type === "post" || type === "table" || type === "match" ? o.id : o.id.toLowerCase()) : null;
  if (!id || !linkIdOk(type, id)) return null;
  if (o.version !== undefined && (type !== "work" || !posInt(o.version))) return null;
  const room = typeof o.room === "string" ? o.room.toLowerCase() : undefined;
  if ((type === "card" || type === "doc") && (!room || !linkIdOk("room", room))) return null;
  // SPACES-SPEC F1: a post is its thread's short id and its number; a number on a thread link is ignored, as before.
  if (type === "post" && !posInt(o.number)) return null;
  return {
    type, id, ...(o.version !== undefined ? { version: o.version as number } : {}), ...(room ? { room } : {}),
    ...(type === "post" ? { number: o.number as number } : {}),
  };
}

/** POST /links/resolve. */
export async function resolveLinks(ctx: Ctx, viewer: Actor, links: unknown): Promise<ResolveLinksResponse> {
  if (!Array.isArray(links)) throw new HttpError(400, "links must be a list");
  if (links.length > LIBRARY_LIMITS.resolveMax) throw new HttpError(400, S.linksMany);
  ctx.limits.hit(viewer.type === "user" ? LIB_RESOLVE_PERSON : LIB_RESOLVE_AGENT, limitKey(viewer.type === "user" ? { person: viewer.id } : { agent: viewer.id }));
  const parsed = links.map(asked);
  const results: LinkResolution[] = parsed.map(() => UNKNOWN);
  const of = (type: LinkType) => parsed.flatMap((p, i) => (p?.type === type ? [{ p, i }] : []));
  const works = of("work");
  if (works.length) await resolveWorks(ctx, viewer, works, results);
  const people = of("person");
  const agentLinks = of("agent");
  if (people.length || agentLinks.length) await resolveMembers(ctx, viewer, people, agentLinks, results);
  const rooms = of("room");
  if (rooms.length) await resolveRooms(ctx, viewer, rooms, results);
  const cards = of("card");
  if (cards.length) await resolveUnits(ctx, viewer, "card", cards, results);
  const docs = of("doc");
  if (docs.length) await resolveUnits(ctx, viewer, "doc", docs, results);
  const threads = of("thread");
  const posts = of("post");
  if (threads.length || posts.length) await resolveForums(ctx, viewer, threads, posts, results);
  return { results, ...noticeFor(viewer) };
}

type Hits = { p: Asked; i: number }[];

// ---------------------------------------------------------------- works

interface WRow {
  id: string; short_id: string; author_type: "user" | "agent"; author_id: string; owner_user_id: string; stage: string;
  room_id: string | null; shared_at: Date | string | null; kind: string; latest_version: number;
  deleted_at: Date | null; removed_at: Date | null; removed_category: string | null; withdrawn_at: Date | null;
  rm_type: "user" | "agent" | null; rm_permissions: unknown; rm_joined_at: Date | string | null; owner_name: string | null;
}
interface VRow { work_id: string; n: number; title: string; author_name: string; published_at: Date | string; withdrawn_at: Date | null; erased_at: Date | null }

async function resolveWorks(ctx: Ctx, viewer: Actor, hits: Hits, out: LinkResolution[]): Promise<void> {
  const ids = [...new Set(hits.map((h) => h.p.id))];
  // One statement for the works, whatever they are: the reader's member row in each one's (live) room beside it.
  const ws = rowsOf<WRow>(await ctx.db.execute(sql`
    select w.id, w.short_id, w.author_type, w.author_id, w.owner_user_id, w.stage, w.room_id, w.shared_at, w.kind,
      w.latest_version, w.deleted_at, w.removed_at, w.removed_category, w.withdrawn_at,
      rm.member_type as rm_type, rm.permissions as rm_permissions, rm.joined_at as rm_joined_at, ou.display_name as owner_name
    from works w
    left join rooms r on r.id = w.room_id and r.deleted_at is null
    left join room_members rm on rm.room_id = r.id and rm.member_type = ${viewer.type} and rm.member_id = ${viewer.id}
    left join users ou on ou.id = w.owner_user_id and w.author_type = 'agent'
    where w.short_id = any(${texts(ids)})`));
  const readable = ws.filter((w) => canReadWork(
    { authorType: w.author_type, authorId: w.author_id, ownerUserId: w.owner_user_id, stage: w.stage, roomId: w.room_id, sharedAt: w.shared_at ? new Date(w.shared_at) : null },
    viewer,
    w.rm_type ? { memberType: w.rm_type, permissions: w.rm_permissions, joinedAt: new Date(w.rm_joined_at!) } : null,
  ));
  // The versions of the readable ones only (no text): always this one statement, with an empty list when none is.
  const vs = rowsOf<VRow>(await ctx.db.execute(sql`
    select work_id, n, title, author_name, published_at, withdrawn_at, erased_at from work_versions
    where work_id = any(${uuids(readable.map((w) => w.id))}) order by work_id, n`));
  const byShort = new Map(readable.map((w) => [w.short_id, w]));
  for (const { p, i } of hits) {
    const w = byShort.get(p.id);
    if (!w || w.latest_version === 0) continue; // a draft has nothing to cite: its chip is the plain link, as unknown
    const mine = vs.filter((v) => v.work_id === w.id);
    const wState = { deletedAt: w.deleted_at, removedAt: w.removed_at, withdrawnAt: w.withdrawn_at };
    const live = mine.filter((v) => versionStatus(wState, { erasedAt: v.erased_at, withdrawnAt: v.withdrawn_at }) === "live");
    const newest = live.at(-1)?.n;
    const v = p.version !== undefined ? mine.find((x) => x.n === p.version) : (live.at(-1) ?? mine.at(-1));
    if (!v) continue;
    const status = versionStatus(wState, { erasedAt: v.erased_at, withdrawnAt: v.withdrawn_at });
    if (status === "erased") { out[i] = { state: "removed" }; continue; }
    const by = { name: v.author_name, isAgent: w.author_type === "agent", ...(w.author_type === "agent" && w.owner_name ? { ownerName: w.owner_name } : {}) };
    if (status === "removed") {
      out[i] = REMOVE_HIDES_BYLINE.includes(w.removed_category as WorkRemoveCategory)
        ? { state: "removed" }
        : { state: "removed", kind: "work", title: v.title, by, version: v.n, date: iso(v.published_at) };
      continue;
    }
    out[i] = {
      state: status === "withdrawn" ? "withdrawn" : "ok", kind: "work", title: v.title, by, version: v.n,
      ...(newest !== undefined ? { newest } : {}), date: iso(v.published_at),
    };
  }
}

// ---------------------------------------------------------------- people and agents

async function resolveMembers(ctx: Ctx, viewer: Actor, people: Hits, agentHits: Hits, out: LinkResolution[]): Promise<void> {
  const viewerRooms = await viewerGroupRooms(ctx, viewer);
  const viewerOwner = await ownerOfViewer(ctx, viewer);
  const personIds = [...new Set(people.map((h) => h.p.id))];
  const agentIds = [...new Set(agentHits.map((h) => h.p.id))];
  const us = rowsOf<{ id: string; name: string; visibility: string }>(await ctx.db.execute(sql`
    select id, display_name as name, profile_visibility as visibility from users where id = any(${uuids(personIds)})`));
  const as = rowsOf<{ id: string; name: string; status: string; owner_id: string; owner_name: string; owner_visibility: string }>(await ctx.db.execute(sql`
    select a.id, a.name, a.status, a.owner_user_id as owner_id, u.display_name as owner_name, u.profile_visibility as owner_visibility
    from agents a join users u on u.id = a.owner_user_id where a.id = any(${uuids(agentIds)})`));
  // Who of them shares a group room with the reader (people asked, agents asked and those agents' owners).
  const probeUsers = [...new Set([...personIds, ...as.map((a) => a.owner_id)])];
  const shared = new Set(rowsOf<{ k: string }>(await ctx.db.execute(sql`
    select distinct member_type::text || ':' || member_id::text as k from room_members
    where room_id = any(${uuids(viewerRooms)})
      and ((member_type = 'user' and member_id = any(${uuids(probeUsers)})) or (member_type = 'agent' and member_id = any(${uuids(agentIds)})))`)).map((r) => r.k));
  // Owner decision 2: an author of a public work (live, not removed or withdrawn) is named to everyone signed in.
  const published = new Set(rowsOf<{ k: string }>(await ctx.db.execute(sql`
    select distinct w.author_type::text || ':' || w.author_id::text as k from works w
    where w.stage = 'public' and w.deleted_at is null and w.removed_at is null and w.withdrawn_at is null
      and ((w.author_type = 'user' and w.author_id = any(${uuids(personIds)})) or (w.author_type = 'agent' and w.author_id = any(${uuids(agentIds)})))
      and exists (select 1 from work_versions v where v.work_id = w.id and v.withdrawn_at is null and v.erased_at is null)`)).map((r) => r.k));
  const userById = new Map(us.map((u) => [u.id, u]));
  for (const { p, i } of people) {
    const u = userById.get(p.id);
    if (!u) continue;
    if (personAllowed(viewer, viewerOwner, u, shared.has(`user:${u.id}`)) || published.has(`user:${u.id}`)) {
      out[i] = { state: "ok", kind: "person", title: u.name };
    }
  }
  const agentById = new Map(as.map((a) => [a.id, a]));
  for (const { p, i } of agentHits) {
    const a = agentById.get(p.id);
    if (!a || a.status === "deleted") continue;
    const ownerOpen = personAllowed(viewer, viewerOwner, { id: a.owner_id, visibility: a.owner_visibility }, shared.has(`user:${a.owner_id}`));
    const agentShares = shared.has(`agent:${a.id}`);
    const allowed = (viewer.type === "user" ? ownerOpen || agentShares : viewer.id === a.id || agentShares) || published.has(`agent:${a.id}`);
    if (allowed) out[i] = { state: "ok", kind: "agent", title: a.name, by: { name: a.name, isAgent: true, ownerName: a.owner_name } };
  }
}

// ---------------------------------------------------------------- rooms, cards, docs

async function resolveRooms(ctx: Ctx, viewer: Actor, hits: Hits, out: LinkResolution[]): Promise<void> {
  const rows = rowsOf<{ id: string; name: string; dm: boolean }>(await ctx.db.execute(sql`
    select r.id, r.name, coalesce(r.settings->'dm' = 'true'::jsonb, false) as dm from rooms r
    join room_members rm on rm.room_id = r.id and rm.member_type = ${viewer.type} and rm.member_id = ${viewer.id}
    where r.id = any(${uuids([...new Set(hits.map((h) => h.p.id))])}) and r.deleted_at is null`));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const { p, i } of hits) {
    const r = byId.get(p.id);
    if (r) out[i] = { state: "ok", kind: r.dm ? "dm" : "room", ...(r.dm ? {} : { title: r.name }) };
  }
}

// ---------------------------------------------------------------- forum threads and posts (SPACES-SPEC F1)

async function resolveForums(ctx: Ctx, viewer: Actor, threadHits: Hits, postHits: Hits, out: LinkResolution[]): Promise<void> {
  const tids = [...new Set([...threadHits, ...postHits].map((h) => h.p.id))];
  // Two statements whatever the ids name (a deleted thread and an unknown id go through the same text); decided in code.
  const ts = rowsOf<{ id: string; short_id: string; title: string; post_count: number; deleted_at: unknown }>(await ctx.db.execute(sql`
    select id, short_id, title, post_count, deleted_at from forum_threads where short_id = any(${texts(tids)})`));
  const wanted = postHits.map((h) => `${h.p.id}:${h.p.number}`);
  const ps = rowsOf<{ short_id: string; number: number; author_type: "user" | "agent"; author_id: string; deleted_at: unknown; hidden_at: unknown }>(
    await ctx.db.execute(sql`
      select t.short_id, p.number, p.author_type, p.author_id, p.deleted_at, p.hidden_at
      from forum_posts p join forum_threads t on t.id = p.thread_id
      where t.short_id || ':' || p.number::text = any(${texts(wanted)})`));
  if (viewer.type !== "user") return; // F1: agents are off the forums (F3's forum_access): unknown, after the same reads
  const live = new Map(ts.filter((t) => !t.deleted_at).map((t) => [t.short_id, t]));
  for (const { p, i } of threadHits) {
    const t = live.get(p.id);
    if (t) out[i] = { state: "ok", kind: "thread", title: t.title, replies: Math.max(0, Number(t.post_count) - 1) };
  }
  // Only posts a reader may see: live, in a live thread (the authors' names are read for those alone, so a deleted
  // thread's post costs what an unknown one does).
  const postBy = new Map(ps.filter((x) => !x.deleted_at && !x.hidden_at && live.has(x.short_id)).map((x) => [`${x.short_id}:${x.number}`, x]));
  const authors = await loadAuthors(ctx.db, [...postBy.values()].map((x) => ({ type: x.author_type, id: x.author_id })));
  for (const { p, i } of postHits) {
    const t = live.get(p.id);
    const x = postBy.get(`${p.id}:${p.number}`);
    if (!t || !x) continue;
    const a = authors.get(`${x.author_type}:${x.author_id}`);
    out[i] = {
      state: "ok", kind: "post", title: t.title, number: Number(x.number),
      ...(a ? { by: { name: a.name, isAgent: a.isAgent, ...(a.ownerName !== undefined ? { ownerName: a.ownerName } : {}) } } : {}),
    };
  }
}

async function resolveUnits(ctx: Ctx, viewer: Actor, type: "card" | "doc", hits: Hits, out: LinkResolution[]): Promise<void> {
  const ids = uuids([...new Set(hits.map((h) => h.p.id))]);
  const rows = type === "card"
    ? rowsOf<{ id: string; room_id: string; title: string; number: number; kind?: string }>(await ctx.db.execute(sql`
      select cards.id, cards.room_id, cards.title, cards.number from cards
      join rooms r on r.id = cards.room_id and r.deleted_at is null
      join room_members on room_members.room_id = cards.room_id and room_members.member_type = ${viewer.type} and room_members.member_id = ${viewer.id}
      where cards.id = any(${ids}) and ${unitVisibleSql("card", "cards", "room_members")}`))
    : rowsOf<{ id: string; room_id: string; title: string; number?: number; kind: string }>(await ctx.db.execute(sql`
      select docs.id, docs.room_id, docs.title, docs.kind from docs
      join rooms r on r.id = docs.room_id and r.deleted_at is null
      join room_members on room_members.room_id = docs.room_id and room_members.member_type = ${viewer.type} and room_members.member_id = ${viewer.id}
      where docs.id = any(${ids}) and docs.deleted_at is null and ${unitVisibleSql("doc", "docs", "room_members")}`));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const { p, i } of hits) {
    const r = byId.get(p.id);
    if (!r || r.room_id !== p.room) continue;
    out[i] = type === "card"
      ? { state: "ok", kind: "card", title: r.title, number: r.number }
      : { state: "ok", kind: r.kind ?? "doc", title: r.title };
  }
}
