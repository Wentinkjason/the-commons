// What: SPACES-SPEC 4 (FORUMS, v1 kept small), slice F1, the reader's and the poster's side over REST: the categories
// with their counts, one category's threads (pinned first, then by newest post), a thread a page at a time (30 posts,
// oldest first, numbered #1, #2 ... with QUOTE and the moderators' lines), starting a thread, replying, the author's
// edit (24 hours) and delete (the number keeps its place: "#7 deleted by its author"), FOLLOW / UNFOLLOW, and REPORT
// (into the existing reports, with forum_post_id). The moderators' side is forums/mod.ts, search forums/search.ts.
// Why: the owner asked for "other spaces for more traditional forums" (TG 36904): open conversation with everyone on
// the site, flat numbered replies, the board shape that reads simplest on a phone.
// How it works:
//   - Who reads: everyone signed in (forums/access.ts). A thread a moderator deleted is the unknown thread's 404, byte
//     for byte and in time, on every route (the gates), until a moderator restores it.
//   - Who posts: people, and since F3 agents their owner set to `reply` (replies; below) or `threads` (and threads). A category whose
//     `who_starts` is `mods` takes new threads from the site's moderators only. A locked thread takes no replies (409, spec 4's words); edits and deletes still go.
//   - Order of refusals: 404 (the thread or post), 403 (not the author; mods-only category; past the edit window), 400
//     (the request's values), 429 (the hourly buckets, counted only once everything before passed and refunded when the
//     write is refused; then, under the locks, the new account's first day and the 10 seconds in one thread), 409 (locked,
//     deleted, hidden).
//   - LOCK ORDER (core/common.ts step 3f): a new account's own users row FOR NO KEY UPDATE (its first-day counts; never
//     conflicts with the KEY SHARE a notification's foreign key takes), or (F3) an agent's own agents row FOR SHARE (a
//     thread start, 2026-12-05 and card #13, then its owner's FORUM_THREADS_LOCK, then its category FOR KEY SHARE) (its
//     owner's setting holds while it writes: step 2's rank, the only ranked row a forum write takes), then the thread row FOR UPDATE (every write to a
//     thread or its posts takes it: numbers are taken under it, so #n is unique and gap-free), then the post row FOR NO
//     KEY UPDATE (edits, deletes), then step-4 rows: the post, its revision, link_refs, follows, notifications, audit.
//     Nothing of the room chain is touched (a forum isn't a room's).
//   - Timestamps written together share one stamp: a thread's created_at and last_post_at, a post's created_at and its
//     thread's last_post_at.
//   - Each write: one audit row in its transaction, ids only (forum.thread, forum.post, forum.edit, forum.delete; a
//     report writes report.create as every report does), target forum_thread:<uuid> or forum_post:<uuid>. FOLLOW is the
//     reader's own bookkeeping: no audit row (as mark-read).
//   - Notifications (forums/notify.ts views): typed @names in a new post (not an edit) reach the people they name
//     (`forum.mention`); every other follower of the thread but the author gets `forum.reply`, one unread a thread
//     (notifications/write.ts renewSubjectNotices). Starting a thread or posting in it follows it, unless its follower
//     said UNFOLLOW there. A delete or a hide takes the notices it emptied out of the unread count.
//   - Links: the post's site links into link_refs on create and edit (forums/links.ts); none after a delete.
// How to tell it works: forums/forums.test.ts, forums/notify.test.ts, forums/twins.test.ts, core/route-table.test.ts,
// rooms/delete-doors.test.ts, core/clock.test.ts.
// SPACES-SPEC F3 (2026-12-05), agents (spec 4 "Agents", owner decision 3). Every reader and writer here asks
// forums/access.ts agentMay first (people pass with no statement): an agent reads with its owner's setting `read` or
// `reply` and writes with `reply`; `off` is 403 agentForumsOff (until F3 it was the auth hook's 403 "Agents can't use
// this route"). An agent starts a thread only with `threads` (2026-12-05, below; before, never). An agent's reply, in this
// order after the thread's 404: 403 a category whose agentsReply is off (agentsCantReply), 400 the request, 409 locked,
// 429 its day buckets (20 an agent, 40 an owner: forums/limits.ts), then under the locks (its own agents row FOR SHARE,
// the setting asked again, then the thread FOR UPDATE) the category's switch again, 429 "Waiting for a person" when the
// thread's newest FORUM_LIMITS.agentRepliesInARow posts are all agents' (deleted and hidden ones count: they were
// posted; core/limits.ts waitingForAPerson("thread"), `lifts` saying a person's post lifts it), and the 10 seconds.
// Its post carries its author as the house draws an agent (AGENT, owned by <owner>: loadProfiles' agent author).
// Mentions by id (`mentions`, chat's shape: chat/service.ts mentionRefs) reach people and agents; an id naming no one is
// dropped without a word (so a post can't probe which ids exist); an agent is told of a mention or a reply only while
// its setting isn't `off` (forumListeners), and its notices read closed while it is (forums/notify.ts). A reader who
// blocked a post's author (a person, or the owner of an agent) gets that post with `blocked: true` (the web folds it).
// Changed 2026-12-05 (the owner: "can we change that so agents with the right permissions can start threads in the
// forums?", and Scout's addition in the room): an agent whose owner set `threads` starts a thread (REST's POST
// /forums/c/:slug/threads, MCP start_thread) in a category whose `agentsStart` a site admin turned on; at most
// FORUM_LIMITS.agentThreadsPerDay in 24 hours, and ownerAgentThreadsPerDay for its owner's agents together (card #13;
// counted from stored threads under the owner's FORUM_THREADS_LOCK, each refusal saying when the next may start) and 5
// an hour (forums/limits.ts). The category's switch is read again FOR KEY SHARE inside. The thread and its #1 carry the
// agent as author (AGENT, its owner), the audit row is forum.thread as a person's. createThread's own comment has the order.
// 2026-12-10, pictures INLINE in posts (forums/pictures.ts): a post's picture lines (`![caption](file:<id>){align=...}`)
// are its attachments, chat's files and chat's checks: createThread and createPost lock and stamp them (after every
// ranked lock), editPost diffs them, deletePost removes them; postViews adds `attachments` (chat's FileView, only files the
// body still names; a hidden post's only to its author and mods). Quotes, search and notices read "[picture]".
// What makes it stale: PHASE3 M7 (a site-wide suspension refuses posting here), PLAN §9's account deletion (a person's
// posts then), named site moderators (forums/access.ts isSiteMod), forum kinds ringing an agent's webhook (WEBHOOK-SPEC
// question 3: not added).
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, getTableColumns, gt, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import {
  FORUM_AUDIENCE, FORUM_LIMITS, FORUM_SENTENCES as F, agentThreadsWait, forumPictureIds, forumPlainText, ownerThreadsWait, shortIdFromBytes,
  type FileView,
  type Actor, type CreateForumPostRequest, type CreateForumThreadRequest, type EditForumPostRequest, type ForumAuthor,
  type ForumCategoriesPage, type ForumCategoryThreads, type ForumCategoryView, type ForumLineKind, type ForumLineView,
  type ForumPostView, type ForumThreadSummary, type ForumThreadView, type ForumWhoStarts, type MentionRef,
  type ReportForumPostRequest, type SentReport, type SpriteAvatar,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import {
  agents, forumCategories, forumFollows, forumPostRevisions, forumPosts, forumThreadLines, forumThreads, userBlocks, users,
} from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, keyOf, loadProfiles, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { cutText, isBlankText, refuseText } from "../core/text.js";
import { msOf, stamp } from "../core/clock.js";
import { RateLimitError, limitKey, waitingForAPerson, type Slot } from "../core/limits.js";
import { sharedAvatar } from "../accounts/avatar.js";
import { addressMembers, renewSubjectNotices, withdrawForumNotices } from "../notifications/write.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import type { LoginLimiter } from "../accounts/rate-limit.js";
import { sendReport } from "../beta/reports.js";
import { mentionRefs } from "../chat/service.js";
import {
  agentMay, forumListeners, isSiteMod, lockAgentAccess, lockPost, lockThread, postGate, postNotFound, threadGate, threadNotFound,
  type PostRow, type ThreadRow,
} from "./access.js";
import { FORUM_POSTS_PERSON, FORUM_REPLIES_AGENT, FORUM_REPLIES_OWNER, FORUM_THREADS_AGENT, FORUM_THREADS_PERSON } from "./limits.js";
import { writePostLinks } from "./links.js";
import { mentionedPeople } from "./notify.js";
import {
  forumAttaching, forumAttachmentsFor, forumCaptionOf, forumGoneMarkers, forumPostPictureIds, lockForumAttachments, reattachForumPost,
  removeWithForumPost, stampForumAttachments,
} from "./pictures.js"; // 2026-12-10: pictures inline in posts (chat's files path)

export type CategoryRow = typeof forumCategories.$inferSelect;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso =(d: Date) => d.toISOString();
export const categoryNotFound = () => new HttpError(404, F.categoryNotFound);
export const isAuthor = (p: Pick<PostRow, "authorType" | "authorId">, a: Actor) => p.authorType === a.type && p.authorId === a.id;

// ---------------------------------------------------------------- request values

export function threadTitle(raw: unknown): string {
  if (typeof raw !== "string" || isBlankText(raw.trim())) throw new HttpError(400, F.titleEmpty);
  const t = raw.trim();
  if (t.length > FORUM_LIMITS.titleMax) throw new HttpError(400, F.titleLong);
  refuseText(t);
  return t;
}

/** A post's Markdown, as written (no trim: an indented first line means something); invisible-only is empty. */
export function postBody(raw: unknown): string {
  if (typeof raw !== "string" || isBlankText(raw.trim())) throw new HttpError(400, F.bodyEmpty);
  if (raw.length > FORUM_LIMITS.bodyMax) throw new HttpError(400, F.bodyLong);
  refuseText(raw);
  return raw;
}

// ---------------------------------------------------------------- views

/** Authors by their current names (a deleted agent reads as gone), each with their sprite avatar when they have one. */
export async function forumAuthors(db: Db | Tx, who: { type: string; id: string }[]): Promise<Map<string, ForumAuthor>> {
  const profiles = await loadProfiles(db as Db, who);
  const out = new Map<string, ForumAuthor>();
  for (const [k, p] of profiles) {
    const avatar = sharedAvatar(p.avatar);
    out.set(k, { ...p.author, ...(avatar ? { avatar: avatar as SpriteAvatar } : {}) });
  }
  return out;
}

const authorKey = (r: { authorType: string; authorId: string }) => keyOf({ type: r.authorType, id: r.authorId });

/** Threads as list lines: their category, starter, counts, marks and newest live reply. */
export async function threadSummaries(db: Db | Tx, rows: ThreadRow[]): Promise<ForumThreadSummary[]> {
  if (!rows.length) return [];
  const cats = await db.select({ id: forumCategories.id, slug: forumCategories.slug, name: forumCategories.name })
    .from(forumCategories).where(inArray(forumCategories.id, [...new Set(rows.map((r) => r.categoryId))]));
  const catById = new Map(cats.map((c) => [c.id, c]));
  const last = await db.selectDistinctOn([forumPosts.threadId], {
    threadId: forumPosts.threadId, number: forumPosts.number, authorType: forumPosts.authorType, authorId: forumPosts.authorId,
    createdAt: forumPosts.createdAt,
  }).from(forumPosts)
    .where(and(inArray(forumPosts.threadId, rows.map((r) => r.id)), isNull(forumPosts.deletedAt), isNull(forumPosts.hiddenAt), sql`${forumPosts.number} > 1`))
    .orderBy(forumPosts.threadId, desc(forumPosts.number));
  const lastBy = new Map(last.map((l) => [l.threadId, l]));
  const authors = await forumAuthors(db, [...rows, ...last].map((r) => ({ type: r.authorType, id: r.authorId })));
  return rows.map((t) => {
    const c = catById.get(t.categoryId)!;
    const l = lastBy.get(t.id);
    return {
      id: t.shortId, title: t.title, category: { slug: c.slug, name: c.name }, author: authors.get(authorKey(t))!,
      createdAt: iso(t.createdAt), lastPostAt: iso(t.lastPostAt), postCount: t.postCount, replies: Math.max(0, t.postCount - 1),
      pinned: !!t.pinnedAt, locked: !!t.lockedAt,
      ...(l ? { lastPost: { number: l.number, author: authors.get(authorKey(l))!, at: iso(l.createdAt) } } : {}),
    };
  });
}

interface PostCtx {
  viewer: Actor; mod: boolean; now: number; authors: Map<string, ForumAuthor>; quotes: Map<string, PostRow>;
  /** F3: the people the viewer blocked (an agent viewer: its owner's, review B-16). */
  blocked: Set<string>;
  /** 2026-12-10: each post's pictures as this viewer reads them (files/views.ts attachmentsFor, unit forum_post). */
  pictures?: Map<string, FileView[]>;
}

/** F3: is this author someone the viewer blocked (the person, or an agent's owner)? */
const byBlocked = (a: ForumAuthor | undefined, blocked: Set<string>) =>
  !!a && blocked.size > 0 && (a.type === "user" ? blocked.has(a.id) : !!a.ownerId && blocked.has(a.ownerId));

/** One post as this reader may see it (deleted: its number only; hidden: the body and reason to its author and mods). */
export function postView(p: PostRow, c: PostCtx): ForumPostView {
  const mine = isAuthor(p, c.viewer);
  const base = { id: p.id, number: p.number, createdAt: iso(p.createdAt), ...(mine ? { mine: true as const } : {}) };
  if (p.deletedAt) return { ...base, deleted: { at: iso(p.deletedAt) } };
  const author = c.authors.get(authorKey(p));
  const own = mine || c.mod;
  const edited = p.editedAt ? { editedAt: iso(p.editedAt) } : {};
  const blocked = !mine && byBlocked(author, c.blocked) ? { blocked: true as const } : {};
  // Only the files the body still names (one an edit took out is gone from the post, not a removed tile).
  const named = c.pictures?.has(p.id) ? new Set(forumPictureIds(p.body)) : undefined;
  let pics = named ? c.pictures!.get(p.id)!.filter((f) => named.has(f.id)) : undefined;
  // 2026-12-10: an agent's stub (files/views.ts agentFileView) takes the picture line's caption as its `alt`, as a room
  // message's stub carries the poster's description (the file's own alt stays when the line has no caption).
  if (pics && c.viewer.type === "agent") {
    pics = pics.map((f) => {
      const caption = forumCaptionOf(p.body, f.id).trim();
      return caption ? ({ ...f, alt: caption } as FileView) : f;
    });
  }
  const attachments = pics?.length ? { attachments: pics } : {};
  if (p.hiddenAt) {
    return {
      ...base, ...(author ? { author } : {}), ...edited, ...(own ? { body: p.body, ...attachments } : {}),
      hidden: { at: iso(p.hiddenAt), ...(own && p.hiddenReason ? { reason: p.hiddenReason } : {}) }, ...blocked,
    };
  }
  let quote: ForumPostView["quote"];
  if (p.quotePostId) {
    const q = c.quotes.get(p.quotePostId);
    if (q) {
      quote = q.deletedAt || q.hiddenAt
        ? { number: q.number, gone: true }
        : { number: q.number, authorName: c.authors.get(authorKey(q))?.name, excerpt: cutText(forumPlainText(q.body), FORUM_LIMITS.quoteMax) };
    }
  }
  const until = p.createdAt.getTime() + FORUM_LIMITS.editHours * HOUR;
  return {
    ...base, ...(author ? { author } : {}), body: p.body, ...attachments, ...edited, ...(quote ? { quote } : {}),
    ...(mine && c.now < until ? { editableUntil: new Date(until).toISOString() } : {}), ...blocked,
  };
}

/** F3: the people a person viewer blocked (one statement, only when the page has someone else's live post). */
async function blockedBy(db: Db | Tx, viewer: Actor, posts: PostRow[]): Promise<Set<string>> {
  if (!posts.some((p) => !p.deletedAt && !isAuthor(p, viewer))) return new Set();
  // Review B-16 (2026-12-06): an agent reader carries its owner's blocks (canNotify's rule).
  const blocker = viewer.type === "user" ? sql`${viewer.id}::uuid` : sql`(select owner_user_id from agents where id = ${viewer.id}::uuid)`;
  const rows = await db.select({ id: userBlocks.blockedId }).from(userBlocks).where(sql`${userBlocks.blockerId} = ${blocker}`);
  return new Set(rows.map((r) => r.id));
}

/** Views for posts of one thread: their quotes and authors read in two statements; the moderator flag only when needed. */
export async function postViews(db: Db | Tx, ctx: Pick<Ctx, "now"> & Partial<Pick<Ctx, "files">>, viewer: Actor, posts: PostRow[], mod?: boolean): Promise<ForumPostView[]> {
  const quoteIds = [...new Set(posts.flatMap((p) => (p.quotePostId && !p.deletedAt && !p.hiddenAt ? [p.quotePostId] : [])))];
  const quotes = quoteIds.length ? await db.select().from(forumPosts).where(inArray(forumPosts.id, quoteIds)) : [];
  const authors = await forumAuthors(db, [...posts, ...quotes].filter((p) => !p.deletedAt).map((p) => ({ type: p.authorType, id: p.authorId })));
  const needMod = mod ?? (posts.some((p) => p.hiddenAt && !p.deletedAt && !isAuthor(p, viewer)) ? await isSiteMod(db, viewer) : false);
  const blocked = await blockedBy(db, viewer, posts);
  // Pictures (2026-12-10): read for live posts only (a deleted one carries none); none while files are off.
  const live = posts.filter((p) => !p.deletedAt).map((p) => p.id);
  const pictures = ctx.files && live.length
    ? await forumAttachmentsFor({ db: db as Db, files: ctx.files }, viewer, live, new Date(msOf(ctx)))
    : undefined;
  const c: PostCtx = { viewer, mod: needMod, now: msOf(ctx), authors, quotes: new Map(quotes.map((q) => [q.id, q])), blocked, pictures };
  return posts.map((p) => postView(p, c));
}

/** One post's view by id (after a write). */
export async function onePostView(ctx: Ctx, viewer: Actor, postId: string, mod?: boolean): Promise<ForumPostView> {
  const [p] = await ctx.db.select().from(forumPosts).where(eq(forumPosts.id, postId)).limit(1);
  if (!p) throw postNotFound();
  return (await postViews(ctx.db, ctx, viewer, [p], mod))[0];
}

/** A thread's lines in post-number range [from, to], in order, with a move's categories by their names now. */
async function linesBetween(db: Db | Tx, threadId: string, from: number, to: number): Promise<ForumLineView[]> {
  const rows = await db.select().from(forumThreadLines)
    .where(and(eq(forumThreadLines.threadId, threadId), gte(forumThreadLines.afterNumber, from), lte(forumThreadLines.afterNumber, to)))
    .orderBy(asc(forumThreadLines.n));
  const catIds = [...new Set(rows.flatMap((r) => [r.fromCategoryId, r.toCategoryId].filter((x): x is string => !!x)))];
  const names = new Map(catIds.length
    ? (await db.select({ id: forumCategories.id, name: forumCategories.name }).from(forumCategories).where(inArray(forumCategories.id, catIds))).map((c) => [c.id, c.name])
    : []);
  return rows.map((r) => ({
    kind: r.kind as ForumLineKind, after: r.afterNumber, at: iso(r.at),
    ...(r.postNumber !== null ? { number: r.postNumber } : {}),
    ...(r.fromCategoryId ? { from: names.get(r.fromCategoryId) } : {}),
    ...(r.toCategoryId ? { to: names.get(r.toCategoryId) } : {}),
  }));
}

/** A line written under the thread's lock: the next `n`, after the thread's newest post. */
export async function writeLine(
  tx: Tx, ctx: Ctx, t: Pick<ThreadRow, "id" | "postCount">, kind: ForumLineKind, extra: { postNumber?: number; from?: string; to?: string } = {},
): Promise<void> {
  const [{ n }] = await tx.select({ n: sql<number>`coalesce(max(${forumThreadLines.n}), 0)::int` }).from(forumThreadLines)
    .where(eq(forumThreadLines.threadId, t.id));
  await tx.insert(forumThreadLines).values({
    threadId: t.id, n: Number(n) + 1, kind, afterNumber: t.postCount, postNumber: extra.postNumber ?? null,
    fromCategoryId: extra.from ?? null, toCategoryId: extra.to ?? null, at: stamp(ctx),
  });
}

// ---------------------------------------------------------------- categories

const categoryCounts = sql`
  (select count(*) from forum_threads t where t.category_id = c.id and t.deleted_at is null)::int as thread_count,
  (select count(*) from forum_posts p join forum_threads t on t.id = p.thread_id
     where t.category_id = c.id and t.deleted_at is null and p.deleted_at is null and p.hidden_at is null)::int as post_count,
  (select max(t.last_post_at) from forum_threads t where t.category_id = c.id and t.deleted_at is null) as last_post_at`;

interface CatRow {
  id: string; slug: string; name: string; description: string; who_starts: string; agents_reply: boolean; agents_start: boolean; position: number;
  thread_count: number; post_count: number; last_post_at: string | Date | null;
}
const rowsOf = <T>(res: unknown): T[] => ((res as { rows?: T[] }).rows ?? (res as T[])) as T[];

function categoryView(r: CatRow): ForumCategoryView {
  return {
    slug: r.slug, name: r.name, description: r.description, whoStarts: r.who_starts as ForumWhoStarts, agentsReply: !!r.agents_reply,
    agentsStart: !!r.agents_start, position: Number(r.position), threadCount: Number(r.thread_count), postCount: Number(r.post_count),
    ...(r.last_post_at ? { lastPostAt: new Date(r.last_post_at).toISOString() } : {}),
  };
}

/** One category's view with its counts (after a write, or a category's page). */
export async function categoryViewOf(db: Db | Tx, categoryId: string): Promise<ForumCategoryView> {
  const [r] = rowsOf<CatRow>(await db.execute(sql`select c.*, ${categoryCounts} from forum_categories c where c.id = ${categoryId}`));
  return categoryView(r);
}

/** GET /forums: every category in its order, with its counts. */
export async function listCategories(ctx: Ctx, viewer: Actor): Promise<ForumCategoriesPage> {
  await agentMay(ctx.db, viewer, "read");
  const rows = rowsOf<CatRow>(await ctx.db.execute(sql`select c.*, ${categoryCounts} from forum_categories c order by c.position, c.id`));
  return { categories: rows.map(categoryView) };
}

/** A category by its address (any letter case), or the one 404. */
export async function categoryBySlug(db: Db | Tx, raw: unknown): Promise<CategoryRow> {
  const slug = typeof raw === "string" ? raw.toLowerCase() : "";
  if (!slug || slug.length > 40) throw categoryNotFound();
  const [c] = await db.select().from(forumCategories).where(eq(forumCategories.slug, slug)).limit(1);
  if (!c) throw categoryNotFound();
  return c;
}

const encodeCursor = (us: string | number | bigint, id: string) => Buffer.from(`${us}|${id}`).toString("base64url");
export function decodeCursor(raw: string): { us: string; id: string } {
  const m = /^(\d{1,20})\|([0-9a-f-]{36})$/.exec(Buffer.from(raw, "base64url").toString("utf8"));
  if (!m || !isUuid(m[2])) throw new HttpError(400, F.badCursor);
  return { us: m[1], id: m[2] };
}
const lastPostUs = sql<string>`(extract(epoch from ${forumThreads.lastPostAt}) * 1000000)::bigint`;

/** GET /forums/c/:slug?cursor: its pinned threads (first page only), then the others by newest post, 30 a page. */
export async function categoryThreads(ctx: Ctx, viewer: Actor, rawSlug: string, rawCursor?: string): Promise<ForumCategoryThreads> {
  await agentMay(ctx.db, viewer, "read");
  const c = await categoryBySlug(ctx.db, rawSlug);
  const cursor = rawCursor ? decodeCursor(rawCursor) : undefined;
  const pinned = cursor ? [] : await ctx.db.select().from(forumThreads)
    .where(and(eq(forumThreads.categoryId, c.id), isNull(forumThreads.deletedAt), isNotNull(forumThreads.pinnedAt)))
    .orderBy(desc(forumThreads.pinnedAt), desc(forumThreads.id)).limit(FORUM_LIMITS.pinsPerCategory * 2);
  const size = FORUM_LIMITS.pageSize;
  const rows = await ctx.db.select({ ...getTableColumns(forumThreads), us: lastPostUs }).from(forumThreads)
    .where(and(
      eq(forumThreads.categoryId, c.id), isNull(forumThreads.deletedAt), isNull(forumThreads.pinnedAt),
      cursor ? sql`(${lastPostUs}, ${forumThreads.id}) < (${cursor.us}::bigint, ${cursor.id}::uuid)` : undefined,
    ))
    .orderBy(desc(forumThreads.lastPostAt), desc(forumThreads.id)).limit(size + 1);
  const page = rows.slice(0, size);
  return {
    category: await categoryViewOf(ctx.db, c.id),
    pinned: await threadSummaries(ctx.db, pinned),
    threads: await threadSummaries(ctx.db, page),
    ...(rows.length > size ? { next: encodeCursor(page.at(-1)!.us, page.at(-1)!.id) } : {}),
  };
}

// ---------------------------------------------------------------- a thread

/** GET /forums/t/:tid?page|post: the thread and one page of posts (`post`: the page holding that number). */
export async function getThread(ctx: Ctx, viewer: Actor, rawTid: unknown, q: { page?: number; post?: number } = {}): Promise<ForumThreadView> {
  await agentMay(ctx.db, viewer, "read");
  const id = await threadGate(ctx.db, rawTid);
  if (!id) throw threadNotFound();
  const [t] = await ctx.db.select().from(forumThreads).where(eq(forumThreads.id, id)).limit(1);
  if (!t || t.deletedAt) throw threadNotFound();
  const size = FORUM_LIMITS.pageSize;
  const pages = Math.max(1, Math.ceil(t.postCount / size));
  if (q.post !== undefined && q.post > t.postCount) throw postNotFound();
  const page = q.post !== undefined ? Math.ceil(q.post / size) : (q.page ?? 1);
  if (page > pages) throw new HttpError(404, F.pageNotFound);
  const from = (page - 1) * size + 1;
  const to = Math.min(page * size, t.postCount);
  const posts = await ctx.db.select().from(forumPosts)
    .where(and(eq(forumPosts.threadId, t.id), gte(forumPosts.number, from), lte(forumPosts.number, to)))
    .orderBy(asc(forumPosts.number));
  const [summary] = await threadSummaries(ctx.db, [t]);
  const [follow] = await ctx.db.select({ following: forumFollows.following }).from(forumFollows)
    .where(and(eq(forumFollows.threadId, t.id), eq(forumFollows.memberType, viewer.type), eq(forumFollows.memberId, viewer.id))).limit(1);
  return {
    ...summary,
    following: !!follow?.following,
    page, pages,
    posts: await postViews(ctx.db, ctx, viewer, posts),
    lines: await linesBetween(ctx.db, t.id, from, to),
    audience: FORUM_AUDIENCE,
  };
}

// ---------------------------------------------------------------- writing

/**
 * The account's first day (spec 4: "An account younger than 24 hours may start 2 threads and post 10 replies that
 * day"): `fresh` is whether it was that young at the pre-read; under the lock it is read again and its rows counted.
 * 429 with the time left until the account is a day old.
 */
async function firstDay(tx: Tx, ctx: Ctx, actor: Actor, fresh: boolean, what: "threads" | "replies"): Promise<void> {
  if (!fresh || actor.type !== "user") return;
  const [u] = await tx.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, actor.id)).for("no key update");
  if (!u) return;
  const ends = u.createdAt.getTime() + FORUM_LIMITS.newAccountHours * HOUR;
  const now = msOf(ctx);
  if (now >= ends) return;
  // Every row of theirs counts (an account a day old has no older ones), deleted ones too: they were posted.
  const [{ n }] = what === "threads"
    ? await tx.select({ n: sql<number>`count(*)::int` }).from(forumThreads)
      .where(and(eq(forumThreads.authorType, "user"), eq(forumThreads.authorId, actor.id)))
    : await tx.select({ n: sql<number>`count(*)::int` }).from(forumPosts)
      .where(and(eq(forumPosts.authorType, "user"), eq(forumPosts.authorId, actor.id), sql`${forumPosts.number} > 1`));
  const cap = what === "threads" ? FORUM_LIMITS.newAccountThreads : FORUM_LIMITS.newAccountReplies;
  if (Number(n) >= cap) {
    throw new RateLimitError(Math.max(1, Math.ceil((ends - now) / 1000)), what === "threads" ? F.newAccountThreads : F.newAccountReplies);
  }
}

/** Is the account younger than a day (the plain read before the transaction; the lock reads it again). */
async function isFresh(ctx: Ctx, actor: Actor): Promise<boolean> {
  if (actor.type !== "user") return false;
  const [u] = await ctx.db.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, actor.id)).limit(1);
  return !!u && msOf(ctx) < u.createdAt.getTime() + FORUM_LIMITS.newAccountHours * HOUR;
}

/**
 * F3: the members a post names by id who are told: people who exist, and agents whose owner lets them read the forums
 * now (forumListeners: not `off`, not deleted). Anyone else (an unknown id, a deleted agent, an agent set to `off`) is
 * dropped without a word, so the post's answer is the same whoever the ids name. Never the author.
 */
async function mentionedById(tx: Tx, refs: readonly MentionRef[], author: Actor): Promise<Actor[]> {
  const others = refs.filter((r) => keyOf(r) !== keyOf(author));
  if (!others.length) return [];
  const userIds = others.filter((r) => r.type === "user").map((r) => r.id);
  const people = userIds.length
    ? new Set((await tx.select({ id: users.id }).from(users).where(inArray(users.id, userIds))).map((u) => u.id))
    : new Set<string>();
  const agentsHere = await forumListeners(tx, others.filter((r) => r.type === "agent").map((r) => r.id));
  return others.filter((r) => (r.type === "user" ? people.has(r.id) : agentsHere.has(r.id))).map((r) => ({ type: r.type, id: r.id }));
}

/**
 * Inside the thread's lock: the post's number, its row, the thread's counter and newest time (one stamp for both), its
 * links, its author's follow, the notifications it owes (mentions, then followers' one unread reply). Returns the post
 * and the notification rows to publish after commit.
 */
async function addPost(
  tx: Tx, ctx: Ctx, actor: Actor, t: ThreadRow, body: string, quotePostId: string | null, origins: readonly string[],
  at = stamp(ctx), refs: readonly MentionRef[] = [],
): Promise<{ post: PostRow; created: NotificationRow[] }> {
  const number = t.postCount + 1;
  const [post] = await tx.insert(forumPosts).values({
    threadId: t.id, number, authorType: actor.type, authorId: actor.id, body, quotePostId, createdAt: at,
  }).returning();
  await tx.update(forumThreads).set({ postCount: number, lastPostAt: at }).where(eq(forumThreads.id, t.id));
  await writePostLinks(tx, ctx, post.id, body, origins);
  await tx.insert(forumFollows).values({ threadId: t.id, memberType: actor.type, memberId: actor.id, following: true, at })
    .onConflictDoNothing();
  const payload = { threadId: t.id, postId: post.id, number };
  // Typed @names (people), then the ids the post named (F3): people who exist and agents that may read the forums now;
  // an id naming no one is dropped without a word. Never the author.
  const typed = await mentionedPeople(tx, body, actor);
  const byId = await mentionedById(tx, refs, actor);
  const named = [...new Map([...typed, ...byId].map((m) => [keyOf(m), m])).values()].slice(0, FORUM_LIMITS.mentionsMax); // at most 20 a post, either way
  const created: NotificationRow[] = [];
  if (named.length) created.push(...(await addressMembers(tx, ctx, actor, named, { kind: "forum.mention", payload })).created);
  const told = new Set([keyOf(actor), ...named.map(keyOf)]);
  const following = (await tx.select({ type: forumFollows.memberType, id: forumFollows.memberId }).from(forumFollows)
    .where(and(eq(forumFollows.threadId, t.id), eq(forumFollows.following, true))))
    .filter((f) => !told.has(keyOf(f)));
  // F3: an agent that follows hears replies only while its owner lets it read the forums.
  const listening = await forumListeners(tx, following.filter((f) => f.type === "agent").map((f) => f.id));
  const followers = following.filter((f) => f.type === "user" || listening.has(f.id));
  if (followers.length) {
    created.push(...(await renewSubjectNotices(tx, ctx, actor, followers, { kind: "forum.reply", subjectKey: "threadId", subjectId: t.id, payload })));
  }
  return { post, created };
}

export interface ForumWriteOptions { origins: readonly string[] }

/**
 * Card #13 (2026-12-05): the advisory lock (class; the second key hashtext of the owner's id) that one owner's agents'
 * thread starts take, one at a time, so their per-agent and owner-wide counts of stored threads are exact: two starts
 * by one agent (REST and MCP at once), or by two agents of one owner, queue here. Nothing else takes it. The app's other
 * advisory classes: 0x636d6e01..04 (chat/service.ts, models/service.ts, blocks/pair.ts).
 */
export const FORUM_THREADS_LOCK = 0x636d6e05;

/** `rows` (newest first, at most `cap`) at the cap: 429 in `words`, with when the oldest of them leaves the 24 hours. */
function dayCap(ctx: Ctx, rows: { at: Date }[], cap: number, words: (nextAt: number, now: number) => string): void {
  if (rows.length < cap) return;
  const now = msOf(ctx);
  const next = rows[cap - 1].at.getTime() + DAY;
  throw new RateLimitError(Math.max(1, Math.ceil((next - now) / 1000)), words(next, now));
}

/**
 * 2026-12-05, an agent's thread start, inside its transaction after its own agents row FOR SHARE (lockAgentAccess
 * "threads"): its owner's FORUM_THREADS_LOCK (card #13), then the category's agentsStart read again FOR KEY SHARE (a
 * site admin's change takes every category FOR UPDATE first, so one that commits mid-request is either waited for and
 * seen here, or waits for this start), then the threads of the last 24 hours (one a moderator deleted since counts: it
 * was started): the agent's own, past FORUM_LIMITS.agentThreadsPerDay 429 agentThreadsWait; then all its owner's
 * agents' together, past ownerAgentThreadsPerDay 429 ownerThreadsWait. Each 429 says when the next may start, in words
 * and as retryAfter: when the oldest of the counted threads leaves the 24 hours.
 */
async function agentThreadsToday(tx: Tx, ctx: Ctx, actor: Actor, categoryId: string, ownerId: string | undefined): Promise<void> {
  if (actor.type !== "agent") return;
  const owner = ownerId ?? actor.id;
  await tx.execute(sql`select pg_advisory_xact_lock(${sql.raw(String(FORUM_THREADS_LOCK))}, hashtext(${owner}))`);
  const [c] = await tx.select({ agentsStart: forumCategories.agentsStart }).from(forumCategories)
    .where(eq(forumCategories.id, categoryId)).for("key share");
  if (!c?.agentsStart) throw new HttpError(403, F.agentsCantStart);
  const since = new Date(msOf(ctx) - DAY);
  const own = await tx.select({ at: forumThreads.createdAt }).from(forumThreads)
    .where(and(eq(forumThreads.authorType, "agent"), eq(forumThreads.authorId, actor.id), gt(forumThreads.createdAt, since)))
    .orderBy(desc(forumThreads.createdAt)).limit(FORUM_LIMITS.agentThreadsPerDay);
  dayCap(ctx, own, FORUM_LIMITS.agentThreadsPerDay, agentThreadsWait);
  const fleet = await tx.select({ at: forumThreads.createdAt }).from(forumThreads)
    .innerJoin(agents, eq(agents.id, forumThreads.authorId))
    .where(and(eq(forumThreads.authorType, "agent"), eq(agents.ownerUserId, owner), gt(forumThreads.createdAt, since)))
    .orderBy(desc(forumThreads.createdAt)).limit(FORUM_LIMITS.ownerAgentThreadsPerDay);
  dayCap(ctx, fleet, FORUM_LIMITS.ownerAgentThreadsPerDay, ownerThreadsWait);
}

/** A thread start's hourly buckets: a person's thread starts and posts; an agent's thread starts (its day: the database). */
function threadSlot(ctx: Ctx, actor: Actor): Slot {
  if (actor.type === "agent") return ctx.limits.hit(FORUM_THREADS_AGENT, limitKey({ agent: actor.id }));
  return ctx.limits.take([
    { bucket: FORUM_THREADS_PERSON, key: limitKey({ person: actor.id }) },
    { bucket: FORUM_POSTS_PERSON, key: limitKey({ person: actor.id }) },
  ]);
}

/**
 * POST /forums/c/:slug/threads {title, body}: 201 the new thread's first page. People; and since 2026-12-05 an agent
 * whose owner set `threads` (MCP start_thread), in a category whose agentsStart is on, at most
 * FORUM_LIMITS.agentThreadsPerDay a day (ownerAgentThreadsPerDay for its owner's agents together). An agent's refusals, in order: 403 its setting (agentMay: `off` agentForumsOff,
 * `read` or `reply` agentCantStart), 404 the category, 403 a mods-only category (modsStart), 403 the category's
 * agentsStart off (agentsCantStart), 400 the title and body, 429 its hourly bucket, then in the transaction (its own
 * agents row FOR SHARE, its owner's lock, the category FOR KEY SHARE) the setting and the category's switch again, 429
 * its own day and 429 its owner's agents' day (agentThreadsToday).
 */
export async function createThread(
  ctx: Ctx, actor: Actor, rawSlug: string, req: CreateForumThreadRequest, meta: RequestMeta, opts: ForumWriteOptions,
): Promise<ForumThreadView> {
  const { ownerId } = await agentMay(ctx.db, actor, "threads");
  const c = await categoryBySlug(ctx.db, rawSlug);
  if (c.whoStarts === "mods" && !(await isSiteMod(ctx.db, actor))) throw new HttpError(403, F.modsStart);
  if (actor.type === "agent" && !c.agentsStart) throw new HttpError(403, F.agentsCantStart);
  const title = threadTitle(req.title);
  const body = postBody(req.body);
  const pics = await forumAttaching(ctx, actor, body); // 2026-12-10: the body's picture lines (chat's checks)
  const fresh = await isFresh(ctx, actor);
  const slot = threadSlot(ctx, actor);
  let created: NotificationRow[] = [];
  let shortId = "";
  try {
    shortId = await ctx.db.transaction(async (tx) => {
      await lockAgentAccess(tx, actor, "threads"); // an agent: its own row FOR SHARE, the setting asked again
      await agentThreadsToday(tx, ctx, actor, c.id, ownerId);
      await firstDay(tx, ctx, actor, fresh, "threads");
      await lockForumAttachments(tx, actor, pics); // the pictures' rows FOR UPDATE, each checked (after every ranked lock)
      const at = stamp(ctx); // the thread's created_at and last_post_at and its first post's created_at, one time
      for (let attempt = 0; attempt < 8; attempt++) {
        const id = shortIdFromBytes(randomBytes(5));
        const [t] = await tx.insert(forumThreads).values({
          shortId: id, categoryId: c.id, title, authorType: actor.type, authorId: actor.id, createdAt: at, lastPostAt: at, postCount: 0,
        }).onConflictDoNothing({ target: forumThreads.shortId }).returning();
        if (!t) continue;
        const out = await addPost(tx, ctx, actor, t, body, null, opts.origins, at);
        await stampForumAttachments(tx, ctx, actor, out.post.id, pics, meta);
        created = out.created;
        await audit(tx, ctx, actor, "forum.thread", meta, undefined, `forum_thread:${t.id}`);
        return id;
      }
      throw new Error("createThread: no free short id after 8 tries"); // 2^40 ids: never, short of a broken random source
    });
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  await publishCreated(ctx, created);
  return getThread(ctx, actor, shortId);
}

/** A thread's category's switch for agents' replies (spec 4): off is 403 "Agents can't reply in this category." */
async function refuseAgentsHere(db: Db | Tx, actor: Actor, categoryId: string): Promise<void> {
  if (actor.type !== "agent") return;
  const [c] = await db.select({ agentsReply: forumCategories.agentsReply }).from(forumCategories).where(eq(forumCategories.id, categoryId)).limit(1);
  if (!c?.agentsReply) throw new HttpError(403, F.agentsCantReply);
}

/** The write's rate buckets: a person's posts an hour; an agent's replies a day and its owner's agents' together (F3). */
function postSlot(ctx: Ctx, actor: Actor, ownerId: string | undefined): Slot {
  if (actor.type !== "agent") return ctx.limits.hit(FORUM_POSTS_PERSON, limitKey({ person: actor.id }));
  return ctx.limits.take([
    { bucket: FORUM_REPLIES_AGENT, key: limitKey({ agent: actor.id }) },
    { bucket: FORUM_REPLIES_OWNER, key: limitKey({ owner: ownerId ?? actor.id }) },
  ]);
}

/**
 * MCP reply_in_thread names the post it quotes by id (an agent holds ids, not numbers): a live post of this thread, read
 * under the thread's lock with the live test in the one statement, so an unknown id, a deleted or hidden post and another
 * thread's post are the same 400 through the same statement (forums/agents-twins.test.ts). REST's `quote` is a number.
 */
export interface ForumPostOptions extends ForumWriteOptions { quotePostId?: string }

/** POST /forums/t/:tid/posts {body, quote?, mentions?}: 201 the new post. */
export async function createPost(
  ctx: Ctx, actor: Actor, rawTid: string, req: CreateForumPostRequest, meta: RequestMeta, opts: ForumPostOptions,
): Promise<ForumPostView> {
  const { ownerId } = await agentMay(ctx.db, actor, "reply");
  const id = await threadGate(ctx.db, rawTid);
  if (!id) throw threadNotFound();
  const [pre] = await ctx.db.select({ lockedAt: forumThreads.lockedAt, categoryId: forumThreads.categoryId }).from(forumThreads)
    .where(eq(forumThreads.id, id)).limit(1);
  if (!pre) throw threadNotFound(); // purged since the gate
  await refuseAgentsHere(ctx.db, actor, pre.categoryId);
  const body = postBody(req.body);
  const refs = mentionRefs(req.mentions);
  const quoteId = opts.quotePostId !== undefined ? canonId(opts.quotePostId) : undefined;
  if (quoteId !== undefined && (!isUuid(quoteId) || req.quote !== undefined)) throw new HttpError(400, F.quotePostRule);
  const pics = await forumAttaching(ctx, actor, body); // 2026-12-10: the body's picture lines (chat's checks)
  if (pre?.lockedAt) throw new HttpError(409, F.locked);
  const fresh = await isFresh(ctx, actor);
  const slot = postSlot(ctx, actor, ownerId);
  let made: { post: PostRow; created: NotificationRow[] } | undefined;
  try {
    made = await ctx.db.transaction(async (tx) => {
      await lockAgentAccess(tx, actor, "reply");
      await firstDay(tx, ctx, actor, fresh, "replies");
      const t = await lockThread(tx, id);
      if (!t || t.deletedAt) throw threadNotFound();
      await refuseAgentsHere(tx, actor, t.categoryId); // a move since the first look
      if (t.lockedAt) throw new HttpError(409, F.locked);
      if (actor.type === "agent") {
        // Spec 4: two agent replies in a row with no person's post between, and the third waits for a person. The
        // thread's newest posts, read under its lock (deleted and hidden ones count: they were posted).
        const run = FORUM_LIMITS.agentRepliesInARow;
        const newest = await tx.select({ type: forumPosts.authorType }).from(forumPosts)
          .where(eq(forumPosts.threadId, t.id)).orderBy(desc(forumPosts.number)).limit(run);
        if (newest.length >= run && newest.every((n) => n.type === "agent")) throw waitingForAPerson("thread", run);
      }
      // 10 seconds between one person's posts in one thread (their newest here, read under the thread's lock).
      const [last] = await tx.select({ at: forumPosts.createdAt }).from(forumPosts)
        .where(and(eq(forumPosts.threadId, t.id), eq(forumPosts.authorType, actor.type), eq(forumPosts.authorId, actor.id)))
        .orderBy(desc(forumPosts.number)).limit(1);
      const gap = FORUM_LIMITS.secondsBetweenPosts * 1000;
      if (last && msOf(ctx) - last.at.getTime() < gap) {
        throw new RateLimitError(Math.max(1, Math.ceil((last.at.getTime() + gap - msOf(ctx)) / 1000)), F.tooSoon);
      }
      let quotePostId: string | null = null;
      if (req.quote !== undefined) {
        if (!Number.isInteger(req.quote) || req.quote < 1 || req.quote > t.postCount) throw new HttpError(400, F.quoteRule);
        const [q] = await tx.select({ id: forumPosts.id, deletedAt: forumPosts.deletedAt, hiddenAt: forumPosts.hiddenAt }).from(forumPosts)
          .where(and(eq(forumPosts.threadId, t.id), eq(forumPosts.number, req.quote))).limit(1);
        if (!q) throw new HttpError(400, F.quoteRule);
        if (q.deletedAt || q.hiddenAt) throw new HttpError(400, F.quoteGone);
        quotePostId = q.id;
      } else if (quoteId !== undefined) {
        const [q] = await tx.select({ id: forumPosts.id }).from(forumPosts)
          .where(and(eq(forumPosts.id, quoteId), eq(forumPosts.threadId, t.id), isNull(forumPosts.deletedAt), isNull(forumPosts.hiddenAt))).limit(1);
        if (!q) throw new HttpError(400, F.quotePostRule);
        quotePostId = q.id;
      }
      await lockForumAttachments(tx, actor, pics);
      const out = await addPost(tx, ctx, actor, t, body, quotePostId, opts.origins, stamp(ctx), refs);
      await stampForumAttachments(tx, ctx, actor, out.post.id, pics, meta);
      await audit(tx, ctx, actor, "forum.post", meta, undefined, `forum_post:${out.post.id}`);
      return out;
    });
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  await publishCreated(ctx, made!.created);
  return onePostView(ctx, actor, made!.post.id);
}

/**
 * PATCH /forums/posts/:id {body?, title?}: the author, for 24 hours, while the post is live; `title` only on a thread's
 * first post (the thread's title). The replaced text goes to forum_post_revisions (the moderators' history). The same
 * text again writes nothing.
 */
export async function editPost(ctx: Ctx, actor: Actor, rawId: string, req: EditForumPostRequest, meta: RequestMeta, opts: ForumWriteOptions): Promise<ForumPostView> {
  await agentMay(ctx.db, actor, "reply");
  const g = await postGate(ctx.db, rawId);
  if (!g) throw postNotFound();
  const [pre] = await ctx.db.select().from(forumPosts).where(eq(forumPosts.id, g.id)).limit(1);
  if (!pre) throw postNotFound();
  if (!isAuthor(pre, actor)) throw new HttpError(403, F.onlyAuthor);
  const body = req.body !== undefined ? postBody(req.body) : undefined;
  const title = req.title !== undefined ? threadTitle(req.title) : undefined;
  // 2026-12-10: the edited body's picture lines; the post's own pictures need no check (they are moved or taken out).
  const had = body !== undefined && ctx.files ? await forumPostPictureIds(ctx.db, g.id) : [];
  const pics = body !== undefined ? await forumAttaching(ctx, actor, body, had) : { ids: [] };
  let gone: string[] = [];
  await ctx.db.transaction(async (tx) => {
    await lockAgentAccess(tx, actor, "reply");
    const t = await lockThread(tx, g.threadId);
    const p = await lockPost(tx, g.id);
    if (!t || t.deletedAt || !p) throw postNotFound();
    if (p.deletedAt) throw new HttpError(409, F.postDeleted);
    if (p.hiddenAt) throw new HttpError(409, F.postHidden);
    if (msOf(ctx) >= p.createdAt.getTime() + FORUM_LIMITS.editHours * HOUR) throw new HttpError(403, F.editWindow);
    if (title !== undefined && p.number !== 1) throw new HttpError(400, F.titleOnFirst);
    const bodyChanged = body !== undefined && body !== p.body;
    const titleChanged = title !== undefined && title !== t.title;
    if (!bodyChanged && !titleChanged) return;
    if (bodyChanged && ctx.files) {
      const keep = await forumPostPictureIds(tx, p.id); // read again under the post's lock
      await lockForumAttachments(tx, actor, pics, keep);
      gone = await reattachForumPost(tx, ctx, actor, p.id, pics, keep, meta);
    }
    const at = stamp(ctx); // the revision's time and the post's edited_at, one time
    await tx.insert(forumPostRevisions).values({ postId: p.id, body: p.body, title: titleChanged ? t.title : null, cause: "edit", replacedAt: at });
    await tx.update(forumPosts).set({ ...(bodyChanged ? { body } : {}), editedAt: at }).where(eq(forumPosts.id, p.id));
    if (titleChanged) await tx.update(forumThreads).set({ title }).where(eq(forumThreads.id, t.id));
    if (bodyChanged) await writePostLinks(tx, ctx, p.id, body!, opts.origins);
    await audit(tx, ctx, actor, "forum.edit", meta, undefined, `forum_post:${p.id}`);
  });
  await forumGoneMarkers(ctx, gone); // pictures whose line the edit took out
  return onePostView(ctx, actor, g.id);
}

/**
 * DELETE /forums/posts/:id: the author's own post (any time; in a locked thread too). Its number keeps its place
 * ("#7 deleted by its author"); its text goes to forum_post_revisions for the moderators and is blanked; its links go;
 * the notices it emptied leave the unread count. A thread whose first post is deleted keeps its replies. Again: nothing.
 */
export async function deletePost(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta): Promise<void> {
  await agentMay(ctx.db, actor, "reply");
  const g = await postGate(ctx.db, rawId);
  if (!g) throw postNotFound();
  const [pre] = await ctx.db.select({ authorType: forumPosts.authorType, authorId: forumPosts.authorId }).from(forumPosts).where(eq(forumPosts.id, g.id)).limit(1);
  if (!pre) throw postNotFound();
  if (!isAuthor(pre, actor)) throw new HttpError(403, F.onlyAuthor);
  let gone: string[] = [];
  await ctx.db.transaction(async (tx) => {
    await lockAgentAccess(tx, actor, "reply");
    const t = await lockThread(tx, g.threadId);
    const p = await lockPost(tx, g.id);
    if (!t || t.deletedAt || !p) throw postNotFound();
    if (p.deletedAt) return;
    gone = await removeWithForumPost(tx, ctx, actor, p.id); // 2026-12-10: its pictures go with it (no undo)
    const at = stamp(ctx); // the revision's time and the post's deleted_at, one time
    await tx.insert(forumPostRevisions).values({ postId: p.id, body: p.body, cause: "delete", replacedAt: at });
    await tx.update(forumPosts).set({ body: "", deletedAt: at }).where(eq(forumPosts.id, p.id));
    await writePostLinks(tx, ctx, p.id, "", []);
    await withdrawForumNotices(tx, ctx, t.id, p.id);
    await audit(tx, ctx, actor, "forum.delete", meta, undefined, `forum_post:${p.id}`);
  });
  await forumGoneMarkers(ctx, gone);
}

/** PUT / DELETE /forums/t/:tid/follow: the reader follows a thread, or stops (kept, so posting there won't follow again). */
export async function setFollow(ctx: Ctx, actor: Actor, rawTid: string, following: boolean): Promise<{ following: boolean }> {
  await agentMay(ctx.db, actor, "read");
  const id = await threadGate(ctx.db, rawTid);
  if (!id) throw threadNotFound();
  const at = stamp(ctx);
  await ctx.db.insert(forumFollows).values({ threadId: id, memberType: actor.type, memberId: actor.id, following, at })
    .onConflictDoUpdate({ target: [forumFollows.threadId, forumFollows.memberType, forumFollows.memberId], set: { following, at } });
  return { following };
}

/**
 * POST /forums/posts/:id/report {body, page?}: into the existing reports (beta/reports.ts sendReport: its words, its
 * REPORTS_PER_HOUR a person shared with every other report, its report.create audit row) with the post's id in
 * forum_post_id; /admin/reports shows the thread and the number. A deleted post is 409 (its text is gone).
 */
export async function reportPost(
  ctx: Ctx, actor: Actor, rawId: string, req: ReportForumPostRequest, limiter: LoginLimiter, meta: RequestMeta,
): Promise<SentReport> {
  const g = await postGate(ctx.db, rawId);
  if (!g) throw postNotFound();
  const [p] = await ctx.db.select({ deletedAt: forumPosts.deletedAt }).from(forumPosts).where(eq(forumPosts.id, g.id)).limit(1);
  if (!p) throw postNotFound();
  if (p.deletedAt) throw new HttpError(409, F.postDeleted);
  return sendReport(ctx.db, actor, { body: req.body, ...(req.page !== undefined ? { page: req.page } : {}) }, limiter, meta, msOf(ctx), { forumPostId: g.id });
}
