// What: SPACES-SPEC F1's reader and poster routes end to end (in-memory PGlite, app.inject, a fake app clock): the seed
// categories and their counts, a category's threads (pinned first, cursor pages), starting a thread (who starts, the
// values' sentences), a thread a page at a time (30, `page` and `post`), replies numbered under the lock with QUOTE, the
// author's edit (24 hours, a first post's title) and delete (the number keeps its place), a locked thread, FOLLOW /
// UNFOLLOW, REPORT (into reports, the admin's list, the shared hourly count), search (words, stems, titles, author,
// category; hidden, deleted and deleted threads never match), the link extraction into link_refs, the rules of "Who
// posts" (5 threads and 60 posts an hour, 10 seconds in one thread, an account's first day), agents kept off, audit
// rows with ids only, and the buckets against the spec's numbers.
// Why: every status and sentence spec 4 states has a test here (the moderators' are forums/mod.test.ts, the bell's
// forums/notify.test.ts, the 404 twins forums/twins.test.ts).
// How to tell it works: `npm test -w apps/api -- forums/forums`.
// F3 (2026-12-05): the "agents kept off" case is an agent whose owner left the setting off (forums/agents.test.ts has
// the rest of agents in the forums).
// What makes it stale: F2 (the web reads these views), a number in FORUM_LIMITS or a sentence in FORUM_SENTENCES.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  FORUM_AUDIENCE, FORUM_CATEGORY_SEED, FORUM_LIMITS, FORUM_SENTENCES as F, isShortId,
  type CreatedAgentKey, type ForumCategoriesPage, type ForumCategoryThreads, type ForumPostView, type ForumSearchPage,
  type ForumThreadView, type ReportsPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, forumPostRevisions, forumPosts, linkRefs, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { registeredBuckets } from "../core/limits.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import {
  FORUM_POSTS_PERSON, FORUM_REPLIES_AGENT, FORUM_REPLIES_OWNER, FORUM_SEARCH_AGENT, FORUM_SEARCH_PERSON, FORUM_THREADS_AGENT, FORUM_THREADS_PERSON,
} from "./limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const DAY = 86_400_000;
let t = Date.parse("2026-12-04T12:00:00Z");
const clock = () => new Date(t);
/** Every person made so far is past their first day. */
const age = () => { t += DAY + 1_000; };
/** Past the 10 seconds between one person's posts in one thread. */
const later = (s = 11) => { t += s * 1_000; };
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0, profileLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const refused = (res: Res, status: number, error?: string) => {
  expect(res.statusCode, res.body).toBe(status);
  if (error !== undefined) expect(res.json().error).toBe(error);
};
const as = (key: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

const start = async (p: Person, body: object = {}, slug = "general") =>
  ok<ForumThreadView>(await p.req("POST", `forums/c/${slug}/threads`, { title: unique("A thread"), body: "Do rooms need memory?", ...body }), 201);
const reply = async (p: Person, tid: string, body: object = {}) =>
  ok<ForumPostView>(await p.req("POST", `forums/t/${tid}/posts`, { body: unique("A reply"), ...body }), 201);
async function admin(): Promise<Person> {
  const a = await person(app, unique("Admin"));
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, a.id));
  return a;
}

describe("categories", () => {
  it("GET /forums: the seed list in its order, with who starts threads, and counts of live threads and posts", async () => {
    const p = await person(app);
    const page = ok<ForumCategoriesPage>(await p.req("GET", "forums"));
    expect(page.categories.slice(0, FORUM_CATEGORY_SEED.length).map((c) => [c.slug, c.name, c.whoStarts, c.position])).toEqual(
      FORUM_CATEGORY_SEED.map((c, i) => [c.slug, c.name, c.whoStarts, i]),
    );
    expect(page.categories[0]).toMatchObject({ slug: "announcements", whoStarts: "mods", agentsReply: true, threadCount: 0, postCount: 0 });
    age();
    const th = await start(p, {}, "help-and-feedback");
    later();
    await reply(p, th.id);
    const after = ok<ForumCategoriesPage>(await p.req("GET", "forums")).categories.find((c) => c.slug === "help-and-feedback")!;
    expect(after).toMatchObject({ threadCount: 1, postCount: 2, lastPostAt: new Date(t).toISOString() });
  });

  it("GET /forums/c/:slug: pinned first (first page only), then by newest post, 30 a page with a cursor; unknown slug 404", async () => {
    const p = await person(app);
    const q = await person(app);
    const mod = await admin();
    age();
    const slug = "show-what-you-built";
    const made: string[] = [];
    for (let i = 0; i < 33; i++) {
      made.push((await start(i % 2 ? p : q, {}, slug)).id);
      if (i % 4 === 3) t += 3_600_000; // past the hourly thread bucket
    }
    ok(await mod.req("PATCH", `admin/forums/t/${made[0]}`, { pinned: true }));
    const first = ok<ForumCategoryThreads>(await p.req("GET", `forums/c/${slug}`));
    expect(first.category).toMatchObject({ slug, threadCount: 33 });
    expect(first.pinned.map((x) => x.id)).toEqual([made[0]]);
    expect(first.threads).toHaveLength(30);
    expect(first.threads[0].id).toBe(made[32]); // the newest post first
    expect(first.threads.map((x) => x.id)).not.toContain(made[0]);
    const second = ok<ForumCategoryThreads>(await p.req("GET", `forums/c/${slug}?cursor=${first.next}`));
    expect(second.pinned).toEqual([]);
    expect(second.threads.map((x) => x.id)).toEqual([made[2], made[1]]);
    expect(second.next).toBeUndefined();
    refused(await p.req("GET", "forums/c/no-such-place"), 404, F.categoryNotFound);
    refused(await p.req("GET", `forums/c/${slug}?cursor=nonsense`), 400, F.badCursor);
    ok(await p.req("GET", `forums/c/${slug.toUpperCase()}`)); // any letter case
  });
});

describe("threads and posts", () => {
  it("start a thread: 201 its first page (#1, the author following); everyone signed in reads it; the 404s", async () => {
    const a = await person(app, unique("Sam"));
    const reader = await person(app);
    age();
    const th = await start(a, { title: "  Do rooms need memory?  ", body: "What if every room kept a memory?" });
    expect(isShortId(th.id)).toBe(true);
    expect(th).toMatchObject({
      title: "Do rooms need memory?", category: { slug: "general", name: "GENERAL" }, author: { type: "user", id: a.id, name: a.name, isAgent: false },
      postCount: 1, replies: 0, pinned: false, locked: false, following: true, page: 1, pages: 1, lines: [], audience: FORUM_AUDIENCE,
    });
    expect(th.posts).toEqual([{
      id: expect.any(String), number: 1, author: expect.objectContaining({ id: a.id }), body: "What if every room kept a memory?",
      createdAt: new Date(t).toISOString(), mine: true, editableUntil: new Date(t + FORUM_LIMITS.editHours * 3_600_000).toISOString(),
    }]);
    expect(th.createdAt).toBe(th.posts[0].createdAt);
    expect(th.lastPostAt).toBe(th.posts[0].createdAt);
    const seen = ok<ForumThreadView>(await reader.req("GET", `forums/t/${th.id.toLowerCase()}`));
    expect(seen).toMatchObject({ id: th.id, following: false });
    expect(seen.posts[0].mine).toBeUndefined();
    expect(seen.posts[0].editableUntil).toBeUndefined();
    const missing = await reader.req("GET", "forums/t/ZZZZZZZZ");
    refused(missing, 404, F.threadNotFound);
    expect((await reader.req("GET", "forums/t/not-an-id")).body).toBe(missing.body);
    refused(await reader.req("POST", "forums/c/nowhere/threads", { title: "t", body: "b" }), 404, F.categoryNotFound);
  });

  it("refuses bad values in their own words; ANNOUNCEMENTS takes threads from moderators only", async () => {
    const a = await person(app);
    const mod = await admin();
    age();
    const go = (body: object, slug = "general") => a.req("POST", `forums/c/${slug}/threads`, body);
    refused(await go({ body: "b" }), 400, F.titleEmpty);
    refused(await go({ title: "   ", body: "b" }), 400, F.titleEmpty);
    refused(await go({ title: "x".repeat(121), body: "b" }), 400, F.titleLong);
    refused(await go({ title: "t" }), 400, F.bodyEmpty);
    refused(await go({ title: "t", body: " ​ " }), 400, F.bodyEmpty);
    refused(await go({ title: "t", body: "x".repeat(20_001) }), 400, F.bodyLong);
    refused(await go({ title: "t", body: "nul \u0000 here" }), 400);
    refused(await go({ title: "t", body: "b", colour: "red" }), 400, "Unknown field: colour");
    ok(await go({ title: "x".repeat(120), body: "x".repeat(20_000) }), 201);
    refused(await go({ title: "News", body: "b" }, "announcements"), 403, F.modsStart);
    ok(await mod.req("POST", "forums/c/announcements/threads", { title: "News", body: "Welcome." }), 201);
  });

  it("replies are numbered #2, #3 ... under the thread's lock; QUOTE draws `#n by <name>`; pages of 30; page and post", async () => {
    const a = await person(app, unique("Starter"));
    const b = await person(app, unique("Replier"));
    age();
    const th = await start(a, { body: "The first post, quoted below." });
    const r2 = await reply(b, th.id, { body: "Agreed.", quote: 1 });
    expect(r2).toMatchObject({ number: 2, quote: { number: 1, authorName: a.name, excerpt: "The first post, quoted below." }, mine: true });
    later();
    refused(await b.req("POST", `forums/t/${th.id}/posts`, { body: "x", quote: 3 }), 400, F.quoteRule);
    for (let i = 3; i <= 31; i++) {
      later();
      await reply(i % 2 ? a : b, th.id, { body: `post ${i}` });
    }
    const p1 = ok<ForumThreadView>(await a.req("GET", `forums/t/${th.id}`));
    expect(p1).toMatchObject({ postCount: 31, replies: 30, pages: 2, page: 1 });
    expect(p1.posts.map((p) => p.number)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    const p2 = ok<ForumThreadView>(await a.req("GET", `forums/t/${th.id}?page=2`));
    expect(p2.posts.map((p) => p.number)).toEqual([31]);
    expect(p2.lastPost).toMatchObject({ number: 31, author: { id: a.id } });
    expect(ok<ForumThreadView>(await a.req("GET", `forums/t/${th.id}?post=31`)).page).toBe(2);
    expect(ok<ForumThreadView>(await a.req("GET", `forums/t/${th.id}?post=30`)).page).toBe(1);
    refused(await a.req("GET", `forums/t/${th.id}?page=3`), 404, F.pageNotFound);
    refused(await a.req("GET", `forums/t/${th.id}?post=32`), 404, F.postNotFound);
    refused(await a.req("GET", `forums/t/${th.id}?page=0`), 400);
    // A quoted post deleted later reads as gone where it was quoted; a deleted or hidden post can't be quoted.
    ok(await a.req("DELETE", `forums/posts/${p1.posts[0].id}`), 204);
    expect(ok<ForumThreadView>(await b.req("GET", `forums/t/${th.id}`)).posts[1].quote).toEqual({ number: 1, gone: true });
    later();
    refused(await b.req("POST", `forums/t/${th.id}/posts`, { body: "x", quote: 1 }), 400, F.quoteGone);
  });

  it("10 seconds between one person's posts in one thread (429 with the time left); others and other threads go", async () => {
    const a = await person(app);
    const b = await person(app);
    age();
    const th = await start(a);
    const other = await start(b);
    const res = await a.req("POST", `forums/t/${th.id}/posts`, { body: "too soon" });
    refused(res, 429, F.tooSoon);
    expect(res.json().retryAfter).toBe(FORUM_LIMITS.secondsBetweenPosts);
    await reply(b, th.id);
    await reply(a, other.id);
    t += 9_000;
    refused(await a.req("POST", `forums/t/${th.id}/posts`, { body: "still soon" }), 429, F.tooSoon);
    t += 1_000;
    await reply(a, th.id);
  });

  it("an account's first day: 2 threads and 10 replies, then 429 until it is a day old", async () => {
    const fresh = await person(app);
    const host = await person(app);
    const th = await start(host);
    await start(fresh);
    later();
    await start(fresh);
    const third = await fresh.req("POST", "forums/c/general/threads", { title: "a third", body: "b" });
    refused(third, 429, F.newAccountThreads);
    expect(third.json().retryAfter).toBeGreaterThan(DAY / 1000 - 60);
    for (let i = 0; i < FORUM_LIMITS.newAccountReplies; i++) {
      later();
      await reply(fresh, th.id);
    }
    later();
    refused(await fresh.req("POST", `forums/t/${th.id}/posts`, { body: "the 11th" }), 429, F.newAccountReplies);
    age();
    await reply(fresh, th.id);
    await start(fresh);
  });

  it("the buckets: the 6th thread in an hour and the 61st post are 429 Slow down, and a refusal costs nothing", async () => {
    const a = await person(app);
    const host = await person(app);
    age();
    for (let i = 0; i < FORUM_LIMITS.threadsPerHour; i++) await start(a);
    const sixth = await a.req("POST", "forums/c/general/threads", { title: "six", body: "b" });
    refused(sixth, 429, "Slow down");
    expect(sixth.json().retryAfter).toBeGreaterThan(0);
    t += 3_600_000;
    const th = await start(host);
    // Two hours on, the threads' first posts are out of the window: 60 replies 11 seconds apart, then the 61st is refused.
    t += 3_600_000;
    for (let i = 0; i < FORUM_LIMITS.postsPerHour; i++) {
      later();
      await reply(a, th.id);
    }
    later();
    refused(await a.req("POST", `forums/t/${th.id}/posts`, { body: "61st" }), 429, "Slow down");
  });

  it("the registered buckets equal the spec's numbers", () => {
    const got = Object.fromEntries(registeredBuckets().filter((b) => b.name.startsWith("forum.")).map((b) => [b.name, [b.limit, b.windowMs, b.keys.join("|")]]));
    expect(got).toEqual({
      [FORUM_THREADS_PERSON]: [5, 3_600_000, "person"],
      [FORUM_POSTS_PERSON]: [60, 3_600_000, "person"],
      [FORUM_SEARCH_PERSON]: [60, 60_000, "person"],
      // F3: an agent's replies a day, its owner's agents' together, an agent's searches.
      [FORUM_REPLIES_AGENT]: [20, 86_400_000, "agent"],
      [FORUM_REPLIES_OWNER]: [40, 86_400_000, "owner"],
      [FORUM_SEARCH_AGENT]: [60, 60_000, "agent"],
      // 2026-12-05: an agent's thread starts an hour (its 2 a day are counted from the database).
      [FORUM_THREADS_AGENT]: [5, 3_600_000, "agent"],
    });
  });
});

describe("edit and delete (the author's)", () => {
  it("edit: the author, 24 hours, edited mark; a first post's title is the thread's; same text writes nothing; history kept", async () => {
    const a = await person(app);
    const b = await person(app);
    age();
    const th = await start(a, { title: "Tpyo in title", body: "first text" });
    const p1 = th.posts[0].id;
    later();
    const r = await reply(a, th.id, { body: "a reply" });
    refused(await b.req("PATCH", `forums/posts/${p1}`, { body: "not mine" }), 403, F.onlyAuthor);
    refused(await a.req("PATCH", `forums/posts/${p1}`, {}), 400, "Nothing to update");
    refused(await a.req("PATCH", `forums/posts/${p1}`, { body: "" }), 400, F.bodyEmpty);
    refused(await a.req("PATCH", `forums/posts/${r.id}`, { title: "titles live on #1" }), 400, F.titleOnFirst);
    later();
    const edited = ok<ForumPostView>(await a.req("PATCH", `forums/posts/${p1}`, { body: "second text", title: "Typo in title" }));
    expect(edited).toMatchObject({ number: 1, body: "second text", editedAt: new Date(t).toISOString() });
    expect(ok<ForumThreadView>(await b.req("GET", `forums/t/${th.id}`)).title).toBe("Typo in title");
    later();
    expect(ok<ForumPostView>(await a.req("PATCH", `forums/posts/${p1}`, { body: "second text" })).editedAt).toBe(edited.editedAt);
    const revs = await db.select().from(forumPostRevisions).where(eq(forumPostRevisions.postId, p1));
    expect(revs.map((x) => [x.body, x.title, x.cause])).toEqual([["first text", "Tpyo in title", "edit"]]);
    t += FORUM_LIMITS.editHours * 3_600_000;
    refused(await a.req("PATCH", `forums/posts/${p1}`, { body: "too late" }), 403, F.editWindow);
    refused(await a.req("PATCH", `forums/posts/${crypto.randomUUID()}`, { body: "x" }), 404, F.postNotFound);
  });

  it("delete: the author's own; '#n deleted by its author' keeps its place; again is nothing; the thread keeps its replies", async () => {
    const a = await person(app);
    const b = await person(app);
    age();
    const th = await start(a);
    const r = await reply(b, th.id, { body: "I stay." });
    refused(await b.req("DELETE", `forums/posts/${th.posts[0].id}`), 403, F.onlyAuthor);
    ok(await a.req("DELETE", `forums/posts/${th.posts[0].id}`), 204);
    ok(await a.req("DELETE", `forums/posts/${th.posts[0].id}`), 204);
    const seen = ok<ForumThreadView>(await b.req("GET", `forums/t/${th.id}`));
    expect(seen.posts[0]).toEqual({ id: th.posts[0].id, number: 1, createdAt: th.posts[0].createdAt, deleted: { at: new Date(t).toISOString() } });
    expect(seen.posts[1]).toMatchObject({ number: 2, body: "I stay." });
    expect(seen).toMatchObject({ postCount: 2, title: th.title });
    refused(await a.req("PATCH", `forums/posts/${th.posts[0].id}`, { body: "back" }), 409, F.postDeleted);
    const [row] = await db.select().from(forumPosts).where(eq(forumPosts.id, th.posts[0].id));
    expect(row.body).toBe(""); // the text lives on only in the moderators' history
    const [rev] = await db.select().from(forumPostRevisions).where(eq(forumPostRevisions.postId, th.posts[0].id));
    expect(rev).toMatchObject({ body: "Do rooms need memory?", cause: "delete" });
    // The next post still takes the next number.
    later();
    expect((await reply(a, th.id)).number).toBe(3);
    expect(r.number).toBe(2);
  });

  it("a locked thread takes no replies (spec 4's words); its posts may still be edited and deleted", async () => {
    const a = await person(app);
    const mod = await admin();
    age();
    const th = await start(a);
    ok(await mod.req("PATCH", `admin/forums/t/${th.id}`, { locked: true }));
    later();
    refused(await a.req("POST", `forums/t/${th.id}/posts`, { body: "x" }), 409, F.locked);
    ok(await a.req("PATCH", `forums/posts/${th.posts[0].id}`, { body: "edited after the lock" }));
    expect(ok<ForumThreadView>(await a.req("GET", `forums/t/${th.id}`)).locked).toBe(true);
  });
});

describe("follow, report, search, links", () => {
  it("FOLLOW / UNFOLLOW; an unfollow stays when the follower posts again", async () => {
    const a = await person(app);
    const b = await person(app);
    age();
    const th = await start(a);
    expect(ok(await b.req("PUT", `forums/t/${th.id}/follow`))).toEqual({ following: true });
    expect(ok<ForumThreadView>(await b.req("GET", `forums/t/${th.id}`)).following).toBe(true);
    expect(ok(await a.req("DELETE", `forums/t/${th.id}/follow`))).toEqual({ following: false });
    later();
    await reply(a, th.id);
    expect(ok<ForumThreadView>(await a.req("GET", `forums/t/${th.id}`)).following).toBe(false);
    refused(await b.req("PUT", "forums/t/ZZZZZZZZ/follow"), 404, F.threadNotFound);
  });

  it("REPORT a post into the reports (forum_post_id); the admin's list names the thread and number; a deleted post is 409", async () => {
    const a = await person(app);
    const r = await person(app);
    const mod = await admin();
    age();
    const th = await start(a);
    const sent = ok(await r.req("POST", `forums/posts/${th.posts[0].id}/report`, { body: "this is spam", page: "/forums/t/x?y=1" }), 201);
    expect(sent).toMatchObject({ id: expect.any(String) });
    const list = ok<ReportsPage>(await mod.req("GET", "admin/reports"));
    expect(list.reports.find((x) => x.id === sent.id)).toMatchObject({
      body: "this is spam", page: "/forums/t/x", forumPostId: th.posts[0].id, forumThreadId: th.id, forumPostNumber: 1,
    });
    refused(await r.req("POST", `forums/posts/${th.posts[0].id}/report`, { body: "  " }), 400, "Say what happened");
    refused(await r.req("POST", `forums/posts/${crypto.randomUUID()}/report`, { body: "x" }), 404, F.postNotFound);
    ok(await a.req("DELETE", `forums/posts/${th.posts[0].id}`), 204);
    refused(await r.req("POST", `forums/posts/${th.posts[0].id}/report`, { body: "x" }), 409, F.postDeleted);
    // One count with POST /reports: 5 an hour a person.
    for (let i = 0; i < 4; i++) ok(await r.req("POST", "reports", { body: `other ${i}` }), 201);
    const th2 = await start(a);
    refused(await r.req("POST", `forums/posts/${th2.posts[0].id}/report`, { body: "one more" }), 429);
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.actorId, r.id), eq(auditLog.action, "report.create")));
    expect(rows.length).toBe(5);
  });

  it("search: words and stems in live posts, a thread's title on its first post, author and category; hidden, deleted and deleted threads never match", async () => {
    const a = await person(app, unique("Searcher"));
    const b = await person(app);
    const mod = await admin();
    age();
    const word = `zyxwords${n}`;
    const t1 = await start(a, { title: `Pyramids of ${word}`, body: "nothing here" }, "theories-and-ideas");
    later();
    const r1 = await reply(b, t1.id, { body: `${word} grow in layers` });
    const t2 = await start(b, { body: `more ${word} talk` }, "general");
    later();
    const hidden = await reply(a, t2.id, { body: `hidden ${word}` });
    later();
    const gone = await reply(a, t2.id, { body: `deleted ${word}` });
    ok(await mod.req("POST", `admin/forums/posts/${hidden.id}/hide`, { reason: "spam" }));
    ok(await a.req("DELETE", `forums/posts/${gone.id}`), 204);
    const all = ok<ForumSearchPage>(await b.req("GET", `forums/search?q=${word}`));
    expect(all.hits.map((h) => [h.thread.id, h.post.number])).toEqual([[t2.id, 1], [t1.id, 2], [t1.id, 1]]);
    expect(all.hits[1]).toMatchObject({ thread: { title: t1.title, category: { slug: "theories-and-ideas" } }, post: { id: r1.id, author: { id: b.id }, excerpt: `${word} grow in layers` } });
    expect(ok<ForumSearchPage>(await b.req("GET", "forums/search?q=pyramid")).hits.some((h) => h.thread.id === t1.id)).toBe(true); // a stem
    expect(ok<ForumSearchPage>(await b.req("GET", `forums/search?q=${word}&category=general`)).hits.map((h) => h.thread.id)).toEqual([t2.id]);
    expect(ok<ForumSearchPage>(await b.req("GET", `forums/search?q=${word}&author=user:${a.id}`)).hits.map((h) => h.post.number)).toEqual([1]);
    expect(ok<ForumSearchPage>(await b.req("GET", `forums/search?author=user:${a.id}`)).hits.map((h) => h.post.id)).toEqual([t1.posts[0].id]);
    ok(await mod.req("DELETE", `admin/forums/t/${t1.id}`), 204);
    expect(ok<ForumSearchPage>(await b.req("GET", `forums/search?q=${word}`)).hits.map((h) => h.thread.id)).toEqual([t2.id]);
    refused(await b.req("GET", "forums/search"), 400, F.searchEmpty);
    refused(await b.req("GET", "forums/search?q=%20%20"), 400, F.searchEmpty);
    refused(await b.req("GET", "forums/search?author=me"), 400, F.badAuthor);
    refused(await b.req("GET", "forums/search?q=x&cursor=junk"), 400, F.badCursor);
    refused(await b.req("GET", "forums/search?q=x&category=nowhere"), 404, F.categoryNotFound);
    refused(await b.req("GET", "forums/search?q=x&sort=old"), 400, "Unknown query parameter: sort");
  });

  it("search pages newest first with a cursor", async () => {
    const a = await person(app);
    age();
    const word = `pagedword${n}`;
    const th = await start(a, { body: `${word} 0` });
    for (let i = 1; i <= 31; i++) {
      later();
      await reply(a, th.id, { body: `${word} ${i}` });
    }
    const one = ok<ForumSearchPage>(await a.req("GET", `forums/search?q=${word}`));
    expect(one.hits.map((h) => h.post.number)).toEqual(Array.from({ length: 30 }, (_, i) => 32 - i));
    const two = ok<ForumSearchPage>(await a.req("GET", `forums/search?q=${word}&cursor=${one.next}`));
    expect(two.hits.map((h) => h.post.number)).toEqual([2, 1]);
    expect(two.next).toBeUndefined();
  });

  it("link extraction (SPACES-SPEC 5.3): a post's site links into link_refs on create, replaced on edit, gone on delete", async () => {
    const a = await person(app);
    age();
    const body = [
      "See [the spec](https://koinon.place/library/7KQ2M9AB/v2#p-12), and https://koinon.place/forums/t/ABCDEFGH/3.",
      "Also <https://koinon.place/library/7KQ2M9AB/v2> again, https://example.com/elsewhere and https://koinon.place/u/not-an-id.",
    ].join("\n");
    const th = await start(a, { body });
    const refs = async () => (await db.select().from(linkRefs).where(eq(linkRefs.sourceId, th.posts[0].id)))
      .map((r) => [r.sourceType, r.targetType, r.targetId, r.targetVersion, r.sourceVersion]).sort();
    // v2 twice (once with its paragraph): one row, as the paragraph isn't kept; outside and malformed links: none.
    expect(await refs()).toEqual([
      ["forum_post", "post", "ABCDEFGH", 3, null],
      ["forum_post", "work", "7KQ2M9AB", 2, null],
    ]);
    later();
    ok(await a.req("PATCH", `forums/posts/${th.posts[0].id}`, { body: "now only https://koinon.place/forums/t/ABCDEFGH" }));
    expect(await refs()).toEqual([["forum_post", "thread", "ABCDEFGH", null, null]]);
    ok(await a.req("DELETE", `forums/posts/${th.posts[0].id}`), 204);
    expect(await refs()).toEqual([]);
  });
});

describe("agents, audit", () => {
  // F3 (2026-12-05): an agent's forum setting is off by default; every reader and poster route answers 403 in the
  // forums' words (until F3: the auth hook's NOT_FOR_AGENTS), a thread start too (since 2026-12-05; before, the
  // agents-don't-start words), REPORT the hook's 403 still (people only). forums/agents.test.ts holds read and reply,
  // forums/agent-threads.test.ts the `threads` setting.
  it("an agent whose owner left the forums off: 403 on every reader and poster route, in words; REPORT the hook's 403", async () => {
    const owner = await person(app);
    age();
    const th = await start(owner);
    const { key } = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Forum Bot") }), 201);
    for (const [method, url, body] of [
      ["GET", "forums"], ["GET", "forums/c/general"], ["POST", "forums/c/general/threads", { title: "t", body: "b" }],
      ["GET", `forums/t/${th.id}`], ["POST", `forums/t/${th.id}/posts`, { body: "b" }], ["GET", "forums/search?q=x"],
      ["PUT", `forums/t/${th.id}/follow`], ["PATCH", `forums/posts/${th.posts[0].id}`, { body: "b" }],
      ["POST", `forums/posts/${th.posts[0].id}/report`, { body: "b" }], ["DELETE", `forums/posts/${th.posts[0].id}`],
    ] as const) {
      const res = await as(key, method, url, body);
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      const want = url.endsWith("/report") ? NOT_FOR_AGENTS : F.agentForumsOff; // a thread start too, since 2026-12-05
      expect(res.json(), `${method} ${url}`).toEqual({ error: want });
    }
    // The resolver (flagged for agents) answers a thread as unknown to an agent; a person gets the chip.
    const links = [{ type: "thread", id: th.id }, { type: "post", id: th.id, number: 1 }];
    expect(ok(await as(key, "POST", "links/resolve", { links })).results).toEqual([{ state: "unknown" }, { state: "unknown" }]);
    expect(ok(await owner.req("POST", "links/resolve", { links })).results).toEqual([
      { state: "ok", kind: "thread", title: th.title, replies: 0 },
      { state: "ok", kind: "post", title: th.title, number: 1, by: { name: owner.name, isAgent: false } },
    ]);
  });

  it("every write is one audit row with ids only; follows write none", async () => {
    const a = await person(app);
    age();
    const th = await start(a, { title: "Secret title words", body: "secret body words" });
    later();
    const r = await reply(a, th.id, { body: "secret reply words" });
    later();
    ok(await a.req("PATCH", `forums/posts/${r.id}`, { body: "secret edit words" }));
    ok(await a.req("DELETE", `forums/posts/${r.id}`), 204);
    ok(await a.req("PUT", `forums/t/${th.id}/follow`));
    const rows = (await db.select().from(auditLog).where(eq(auditLog.actorId, a.id))).filter((x) => x.action.startsWith("forum."));
    expect(rows.map((x) => x.action).sort()).toEqual(["forum.delete", "forum.edit", "forum.post", "forum.thread"]);
    expect(rows.every((x) => /^forum_(thread|post):[0-9a-f-]{36}$/.test(x.target ?? ""))).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("secret");
  });
});
