// What: GET /forums/search?q=&category=&author=&cursor= (SPACES-SPEC 4 "Search"): PostgreSQL full text over thread
// titles and live post bodies, newest first among matches, 30 a page. A hit is a post: one whose body matches, or a
// thread's first post when the thread's title matches. Hidden and deleted posts never match, nor anything in a deleted
// thread. `category` is a slug; `author` is `user:<id>` or `agent:<id>`; with `author` and no words it lists that
// member's live posts, newest first (what a profile's FORUMS tab reads, F2). 60 searches a minute per person.
// Why: "Do rooms need memory?" must be findable a month later, and a moderator's hide must take a post out of search at
// once, not at the next reindex: both conditions are in the query, the same as the partial GIN indexes' (forum_posts_search,
// forum_threads_search), which PostgreSQL uses for the words. PGlite (the tests' database) runs the same SQL.
// How it works: websearch_to_tsquery('english', q) against to_tsvector('english', body) and, for the first post,
// to_tsvector('english', title); the cursor is the last hit's (created_at in microseconds, post id), base64url; a cursor
// that isn't one is 400.
// How to tell it works: forums/forums.test.ts ("search").
// SPACES-SPEC F3 (2026-12-05): an agent searches with its owner's setting `read` or `reply` (forums/access.ts agentMay,
// first), 60 a minute in its own bucket (FORUM_SEARCH_AGENT); MCP search_forums calls this.
// What makes it stale: a blocked author's posts (they are listed as anyone's: the thread page folds them, search doesn't),
// ranking by relevance (newest first is the spec's order), a category made private (not in v1).
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { FORUM_LIMITS, FORUM_SENTENCES as F, forumPlainText, type Actor, type ForumSearchPage } from "@commons/shared";
import { forumCategories, forumPosts, forumThreads } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, keyOf, type Ctx } from "../core/common.js";
import { cutText } from "../core/text.js";
import { limitKey } from "../core/limits.js";
import { FORUM_SEARCH_AGENT, FORUM_SEARCH_PERSON } from "./limits.js";
import { agentMay } from "./access.js";
import { categoryBySlug, decodeCursor, forumAuthors } from "./service.js";

export interface ForumSearchQuery { q?: string; category?: string; author?: string; cursor?: string }

const postUs = sql<string>`(extract(epoch from ${forumPosts.createdAt}) * 1000000)::bigint`;

/** GET /forums/search. */
export async function searchForums(ctx: Ctx, viewer: Actor, query: ForumSearchQuery): Promise<ForumSearchPage> {
  await agentMay(ctx.db, viewer, "read");
  const q = query.q?.trim() ?? "";
  if (!q && query.author === undefined) throw new HttpError(400, F.searchEmpty);
  const filters: (SQL | undefined)[] = [isNull(forumPosts.deletedAt), isNull(forumPosts.hiddenAt), isNull(forumThreads.deletedAt)];
  if (query.author !== undefined) {
    const m = /^(user|agent):(.+)$/.exec(query.author);
    const id = m ? canonId(m[2]) : "";
    if (!m || !isUuid(id)) throw new HttpError(400, F.badAuthor);
    filters.push(eq(forumPosts.authorType, m[1] as "user" | "agent"), eq(forumPosts.authorId, id));
  }
  if (query.category !== undefined) filters.push(eq(forumThreads.categoryId, (await categoryBySlug(ctx.db, query.category)).id));
  if (q) {
    filters.push(sql`(to_tsvector('english', ${forumPosts.body}) @@ websearch_to_tsquery('english', ${q})
      or (${forumPosts.number} = 1 and to_tsvector('english', ${forumThreads.title}) @@ websearch_to_tsquery('english', ${q})))`);
  }
  const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
  if (cursor) filters.push(sql`(${postUs}, ${forumPosts.id}) < (${cursor.us}::bigint, ${cursor.id}::uuid)`);
  if (viewer.type === "agent") ctx.limits.hit(FORUM_SEARCH_AGENT, limitKey({ agent: viewer.id }));
  else ctx.limits.hit(FORUM_SEARCH_PERSON, limitKey({ person: viewer.id }));
  const size = FORUM_LIMITS.pageSize;
  const rows = await ctx.db.select({
    id: forumPosts.id, number: forumPosts.number, body: forumPosts.body, createdAt: forumPosts.createdAt, us: postUs,
    authorType: forumPosts.authorType, authorId: forumPosts.authorId,
    threadId: forumThreads.shortId, title: forumThreads.title, slug: forumCategories.slug, categoryName: forumCategories.name,
  }).from(forumPosts)
    .innerJoin(forumThreads, eq(forumThreads.id, forumPosts.threadId))
    .innerJoin(forumCategories, eq(forumCategories.id, forumThreads.categoryId))
    .where(and(...filters))
    .orderBy(sql`${forumPosts.createdAt} desc`, sql`${forumPosts.id} desc`)
    .limit(size + 1);
  const page = rows.slice(0, size);
  const authors = await forumAuthors(ctx.db, page.map((r) => ({ type: r.authorType, id: r.authorId })));
  return {
    hits: page.map((r) => ({
      thread: { id: r.threadId, title: r.title, category: { slug: r.slug, name: r.categoryName } },
      post: {
        id: r.id, number: r.number, author: authors.get(keyOf({ type: r.authorType, id: r.authorId }))!,
        excerpt: cutText(forumPlainText(r.body), FORUM_LIMITS.quoteMax), createdAt: r.createdAt.toISOString(),
      },
    })),
    ...(rows.length > size ? { next: Buffer.from(`${page.at(-1)!.us}|${page.at(-1)!.id}`).toString("base64url") } : {}),
  };
}
