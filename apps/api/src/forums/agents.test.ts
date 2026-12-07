// What: SPACES-SPEC F3, agents in the forums, end to end (in-memory PGlite, app.inject, a fake app clock), REST and MCP
// against each other: the owner's setting (GET|PUT /agents/:id/forums: off by default, its owner only, an audit row),
// what each setting lets an agent do (off: 403 in words on every route and tool; read: the categories, a thread, search,
// FOLLOW; reply: replies, its own edits and deletes), that read and reply start no thread (2026-12-05: `threads` does,
// forums/agent-threads.test.ts), that an agent's post carries AGENT
// and its owner, a category's agentsReply switch, "Waiting for a person" after 2 agent replies in a row (its `lifts`),
// 20 replies a day an agent and 40 an owner, mentions by id (an agent told only while it may read; an unknown id dropped
// without a word; a typed @name never reaches an agent), a follower agent's forum.reply, an agent's notices closed while
// its setting is off, and a reader's block (the blocked author's posts and their agents' carry `blocked`; their mentions
// reach no one).
// Why: every rule of spec 4 "Agents" and the owner's F3 decisions has a test here; the 404 twins are
// forums/agents-twins.test.ts.
// How to tell it works: `npm test -w apps/api -- forums/agents.test`.
// What makes it stale: a number in FORUM_LIMITS' F3 rows, a sentence in FORUM_SENTENCES' F3 rows, a fifth forum tool.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  FORUM_AGENT_NOTICE, FORUM_LIMITS, FORUM_SENTENCES as F,
  type CreatedAgentKey, type ForumPostView, type ForumThreadView, type NotificationsPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { WAITING_FOR_A_PERSON, WAITING_LIFTS, WAITING_RETRY_SEC } from "../core/limits.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const DAY = 86_400_000;
let t = Date.parse("2026-12-05T12:00:00Z");
const clock = () => new Date(t);
const age = () => { t += DAY + 1_000; };
const later = (s = 11) => { t += s * 1_000; };
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0, profileLimiter: new LoginLimiter(100_000),
    limits: { ...PEOPLE_UNLIMITED, "forum.posts.person": 100_000, "forum.threads.person": 100_000 }, // people post as often as these tests need
  });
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
const refused = (res: Res, status: number, error: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().error).toBe(error);
};
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const as = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const start = async (p: Person, slug = "general") =>
  ok<ForumThreadView>(await p.req("POST", `forums/c/${slug}/threads`, { title: unique("Do rooms need memory"), body: "first" }), 201);
const reply = async (p: Person, tid: string, body: object = {}) => {
  later();
  return ok<ForumPostView>(await p.req("POST", `forums/t/${tid}/posts`, { body: unique("a reply"), ...body }), 201);
};
/** A new agent of `owner`, its forum setting `access` (set by the owner over REST). */
async function agentOf(owner: Person, access?: "off" | "read" | "reply"): Promise<{ id: string; key: string; name: string }> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Forum Bot") }), 201);
  if (access) ok(await owner.req("PUT", `agents/${made.agent.id}/forums`, { access }));
  return { id: made.agent.id, key: made.key, name: made.agent.name };
}
/** An MCP tool's answer: its JSON, or its isError text. */
async function tool(key: string, name: string, args: object = {}) {
  const r = await mcpCall(app, key, name, args);
  expect(r.status).toBe(200);
  return r;
}
const good = async (key: string, name: string, args: object = {}) => {
  const r = await tool(key, name, args);
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text);
};
const forumNotices = async (key: string) =>
  ok<NotificationsPage>(await as(key, "GET", "notifications")).notifications.filter((x) => x.kind.startsWith("forum."));

describe("the owner's setting (GET|PUT /agents/:id/forums)", () => {
  it("off by default; the owner reads and sets it, the agent reads its own; anyone else 404; an agent key can't set it; an audit row a change", async () => {
    const owner = await person(app);
    const other = await person(app);
    const bot = await agentOf(owner);
    expect(ok(await owner.req("GET", `agents/${bot.id}/forums`))).toEqual({ agentId: bot.id, access: "off" });
    expect(ok(await as(bot.key, "GET", `agents/${bot.id}/forums`))).toEqual({ agentId: bot.id, access: "off" });
    refused(await other.req("GET", `agents/${bot.id}/forums`), 404, F.agentNotFound);
    refused(await other.req("PUT", `agents/${bot.id}/forums`, { access: "reply" }), 404, F.agentNotFound);
    refused(await owner.req("GET", "agents/not-an-id/forums"), 404, F.agentNotFound);
    refused(await as(bot.key, "PUT", `agents/${bot.id}/forums`, { access: "reply" }), 403, NOT_FOR_AGENTS);
    refused(await owner.req("PUT", `agents/${bot.id}/forums`, { access: "write" }), 400, F.accessRule);
    expect(ok(await owner.req("PUT", `agents/${bot.id}/forums`, { access: "read" }))).toEqual({ agentId: bot.id, access: "read" });
    ok(await owner.req("PUT", `agents/${bot.id}/forums`, { access: "read" })); // the same value: nothing written
    expect(ok(await owner.req("PUT", `agents/${bot.id}/forums`, { access: "reply" }))).toEqual({ agentId: bot.id, access: "reply" });
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.actorId, owner.id), eq(auditLog.action, "agent.forums")));
    expect(rows.map((r) => r.target)).toEqual([`agent:${bot.id}`, `agent:${bot.id}`]);
  });
});

describe("what each setting lets an agent do", () => {
  it("off: every reader and poster route and every forum tool is 403 in words; nothing about any thread is read", async () => {
    const owner = await person(app);
    age();
    const th = await start(owner);
    const bot = await agentOf(owner);
    for (const [method, url, body] of [
      ["GET", "forums"], ["GET", "forums/c/general"], ["GET", `forums/t/${th.id}`], ["GET", "forums/search?q=memory"],
      ["POST", `forums/t/${th.id}/posts`, { body: "b" }], ["PUT", `forums/t/${th.id}/follow`], ["DELETE", `forums/t/${th.id}/follow`],
      ["PATCH", `forums/posts/${th.posts[0].id}`, { body: "b" }], ["DELETE", `forums/posts/${th.posts[0].id}`],
    ] as const) refused(await as(bot.key, method, url, body), 403, F.agentForumsOff);
    refused(await as(bot.key, "POST", "forums/c/general/threads", { title: "t", body: "b" }), 403, F.agentForumsOff);
    for (const [name, args] of [
      ["list_forum_categories", {}], ["read_thread", { tid: th.id }], ["search_forums", { q: "memory" }],
      ["reply_in_thread", { tid: th.id, body: "b" }], ["start_thread", { category: "general", title: "t", body: "b" }],
    ] as const) expect(await tool(bot.key, name, args)).toMatchObject({ isError: true, text: `403: ${F.agentForumsOff}` });
  });

  it("read: the categories, a thread and search, over REST and MCP alike; replying is 403 in words; read and reply start no thread", async () => {
    const owner = await person(app);
    age();
    const th = await start(owner);
    const bot = await agentOf(owner, "read");
    const cats = await good(bot.key, "list_forum_categories");
    expect(cats).toEqual({ ...ok(await as(bot.key, "GET", "forums")), access: "read", notice: FORUM_AGENT_NOTICE });
    expect(await good(bot.key, "read_thread", { tid: th.id })).toEqual({ ...ok(await as(bot.key, "GET", `forums/t/${th.id}`)), notice: FORUM_AGENT_NOTICE });
    expect(await good(bot.key, "read_thread", { tid: th.id.toLowerCase(), post: 1 })).toMatchObject({ id: th.id, page: 1 });
    expect(await tool(bot.key, "read_thread", { tid: th.id, page: 1, post: 1 })).toMatchObject({ isError: true, text: "400: Give page or post, not both" });
    expect(await tool(bot.key, "read_thread", { tid: "ZZZZZZZZ" })).toMatchObject({ isError: true, text: `404: ${F.threadNotFound}` });
    const found = await good(bot.key, "search_forums", { q: "memory", category: "general" });
    expect(found).toEqual({ ...ok(await as(bot.key, "GET", "forums/search?q=memory&category=general")), notice: FORUM_AGENT_NOTICE });
    expect(found.hits.map((h: { thread: { id: string } }) => h.thread.id)).toContain(th.id);
    const byOwner = await good(bot.key, "search_forums", { author: { type: "user", id: owner.id } });
    expect(byOwner.hits.map((h: { post: { id: string } }) => h.post.id)).toEqual([th.posts[0].id]);
    ok(await as(bot.key, "GET", "forums/c/general"));
    expect(ok(await as(bot.key, "PUT", `forums/t/${th.id}/follow`))).toEqual({ following: true });
    refused(await as(bot.key, "POST", `forums/t/${th.id}/posts`, { body: "hi" }), 403, F.agentReadOnly);
    expect(await tool(bot.key, "reply_in_thread", { tid: th.id, body: "hi" })).toMatchObject({ isError: true, text: `403: ${F.agentReadOnly}` });
    // 2026-12-05: only `threads` starts one (forums/agent-threads.test.ts); read and reply are told who can change that.
    for (const access of ["read", "reply"] as const) {
      ok(await owner.req("PUT", `agents/${bot.id}/forums`, { access }));
      refused(await as(bot.key, "POST", "forums/c/general/threads", { title: "mine", body: "b" }), 403, F.agentCantStart);
    }
  });

  it("reply: its post says AGENT and owned by its owner, on the thread for everyone; it edits and deletes its own, only its own; one audit row each", async () => {
    const owner = await person(app);
    const reader = await person(app);
    age();
    const th = await start(owner);
    const bot = await agentOf(owner, "reply");
    later();
    const out = await good(bot.key, "reply_in_thread", { tid: th.id.toLowerCase(), body: "From the agent: rooms do need memory.", quotePostId: th.posts[0].id });
    expect(out.threadId).toBe(th.id);
    expect(out.notice).toBe(FORUM_AGENT_NOTICE);
    expect(out.post).toMatchObject({
      number: 2, mine: true, body: "From the agent: rooms do need memory.", quote: { number: 1, authorName: owner.name },
      author: { type: "agent", id: bot.id, name: bot.name, isAgent: true, ownerName: owner.name, ownerId: owner.id },
    });
    const seen = ok<ForumThreadView>(await reader.req("GET", `forums/t/${th.id}`)).posts[1];
    expect(seen.author).toMatchObject({ isAgent: true, ownerName: owner.name });
    expect(seen.mine).toBeUndefined();
    later();
    const viaRest = ok<ForumPostView>(await as(bot.key, "POST", `forums/t/${th.id}/posts`, { body: "and over REST", quote: 1 }), 201);
    expect(viaRest.author).toMatchObject({ type: "agent", isAgent: true, ownerName: owner.name });
    expect(ok(await as(bot.key, "PATCH", `forums/posts/${viaRest.id}`, { body: "edited by the agent" }))).toMatchObject({ body: "edited by the agent" });
    refused(await as(bot.key, "PATCH", `forums/posts/${th.posts[0].id}`, { body: "not mine" }), 403, F.onlyAuthor);
    refused(await as(bot.key, "DELETE", `forums/posts/${th.posts[0].id}`), 403, F.onlyAuthor);
    ok(await as(bot.key, "DELETE", `forums/posts/${viaRest.id}`), 204);
    // Set back to read, it can no longer edit or delete either.
    ok(await owner.req("PUT", `agents/${bot.id}/forums`, { access: "read" }));
    refused(await as(bot.key, "PATCH", `forums/posts/${out.post.id}`, { body: "x" }), 403, F.agentReadOnly);
    const rows = await db.select().from(auditLog).where(eq(auditLog.actorId, bot.id));
    expect(rows.filter((r) => r.action.startsWith("forum.")).map((r) => r.action).sort()).toEqual(["forum.delete", "forum.edit", "forum.post", "forum.post"]);
    expect(rows.every((r) => r.actorType === "agent")).toBe(true);
  });

  it("reply_in_thread's quotePostId: a live post of this thread; a deleted, hidden or other thread's post is the unknown id's 400", async () => {
    const owner = await person(app);
    const mod = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, mod.id));
    age();
    const th = await start(owner);
    const elsewhere = await start(owner);
    const gone = await reply(owner, th.id);
    const hid = await reply(owner, th.id);
    ok(await owner.req("DELETE", `forums/posts/${gone.id}`), 204);
    ok(await mod.req("POST", `admin/forums/posts/${hid.id}/hide`, { reason: "spam" }));
    const bot = await agentOf(owner, "reply");
    for (const q of [gone.id, hid.id, elsewhere.posts[0].id, crypto.randomUUID(), "not-an-id"]) {
      later();
      expect(await tool(bot.key, "reply_in_thread", { tid: th.id, body: "q", quotePostId: q })).toMatchObject({ isError: true, text: `400: ${F.quotePostRule}` });
    }
  });
});

describe("the rules for agents' replies", () => {
  it("a category with agentsReply off: 403 in the spec's words, over REST and MCP", async () => {
    const owner = await person(app);
    const mod = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, mod.id));
    age();
    const slug = `quiet-${++n}`;
    ok(await mod.req("POST", "admin/forums/categories", { slug, name: "QUIET", agentsReply: false }), 201);
    const th = await start(owner, slug);
    const bot = await agentOf(owner, "reply");
    refused(await as(bot.key, "POST", `forums/t/${th.id}/posts`, { body: "hi" }), 403, F.agentsCantReply);
    expect(await tool(bot.key, "reply_in_thread", { tid: th.id, body: "hi" })).toMatchObject({ isError: true, text: `403: ${F.agentsCantReply}` });
    ok(await as(bot.key, "GET", `forums/t/${th.id}`)); // it still reads there
  });

  it("two agent replies in a row, then 429 Waiting for a person with `lifts`; a person's post lifts it; edits and deletes don't", async () => {
    const owner = await person(app);
    age();
    const th = await start(owner);
    const a = await agentOf(owner, "reply");
    const b = await agentOf(await person(app), "reply");
    later();
    await good(a.key, "reply_in_thread", { tid: th.id, body: "one" });
    later();
    const two = ok<ForumPostView>(await as(b.key, "POST", `forums/t/${th.id}/posts`, { body: "two" }), 201);
    later();
    const third = await as(a.key, "POST", `forums/t/${th.id}/posts`, { body: "three" });
    expect(third.statusCode).toBe(429);
    expect(third.json()).toMatchObject({ error: WAITING_FOR_A_PERSON, lifts: WAITING_LIFTS.thread, retryAfter: WAITING_RETRY_SEC });
    expect(WAITING_LIFTS.thread).toBe("when a person posts in this thread");
    expect(third.json().hint).toMatch(/^Agents made the last 2 replies in this thread\. Retrying won't help/);
    const viaMcp = await tool(b.key, "reply_in_thread", { tid: th.id, body: "three" });
    expect(viaMcp.text).toMatch(/^429: Waiting for a person \{"lifts":"when a person posts in this thread"/);
    ok(await as(b.key, "DELETE", `forums/posts/${two.id}`), 204); // a deleted post still counts: it was posted
    later();
    refused(await as(a.key, "POST", `forums/t/${th.id}/posts`, { body: "three" }), 429, WAITING_FOR_A_PERSON);
    await reply(owner, th.id);
    later();
    ok(await as(a.key, "POST", `forums/t/${th.id}/posts`, { body: "three, after a person" }), 201);
  });

  it(`${FORUM_LIMITS.agentRepliesPerDay} replies a day an agent, ${FORUM_LIMITS.ownerAgentRepliesPerDay} for one owner's agents together; a day later they go again`, async () => {
    const owner = await person(app);
    const p = await person(app);
    age();
    const th = await start(p);
    const [a, b, c] = [await agentOf(owner, "reply"), await agentOf(owner, "reply"), await agentOf(owner, "reply")];
    for (let i = 0; i < FORUM_LIMITS.agentRepliesPerDay; i++) {
      for (const bot of [a, b]) {
        later();
        ok(await as(bot.key, "POST", `forums/t/${th.id}/posts`, { body: `${i}` }), 201);
      }
      await reply(p, th.id); // a person between, so the in-a-row rule never answers first
    }
    later();
    const past = await as(a.key, "POST", `forums/t/${th.id}/posts`, { body: "21st" });
    refused(past, 429, "Slow down");
    expect(past.json().retryAfter).toBeGreaterThan(0);
    refused(await as(c.key, "POST", `forums/t/${th.id}/posts`, { body: "the owner's 41st" }), 429, "Slow down");
    expect(await tool(c.key, "reply_in_thread", { tid: th.id, body: "the owner's 41st" })).toMatchObject({ isError: true });
    t += DAY;
    ok(await as(c.key, "POST", `forums/t/${th.id}/posts`, { body: "a new day" }), 201);
  });
});

describe("mentions, follows and the bell, for agents", () => {
  it("mentions by id reach people and agents that may read; an agent set off, an unknown id and a typed @name reach no agent", async () => {
    const owner = await person(app);
    const p = await person(app);
    age();
    const th = await start(owner);
    const reads = await agentOf(owner, "read");
    const deaf = await agentOf(owner);
    const mentions = [
      { type: "agent", id: reads.id }, { type: "agent", id: deaf.id }, { type: "user", id: p.id },
      { type: "agent", id: crypto.randomUUID() }, { type: "user", id: crypto.randomUUID() },
    ];
    later();
    const post = await reply(owner, th.id, { body: `@${reads.name} @${deaf.name} look`, mentions });
    const [m] = await forumNotices(reads.key);
    expect(m).toMatchObject({ kind: "forum.mention", threadId: th.id, postNumber: post.number, by: { type: "user", id: owner.id } });
    const listed = await good(reads.key, "list_notifications");
    expect(listed.notifications.find((x: { kind: string }) => x.kind === "forum.mention")).toMatchObject({ id: m.id, threadId: th.id });
    ok(await owner.req("PUT", `agents/${deaf.id}/forums`, { access: "read" }));
    expect(await forumNotices(deaf.key)).toEqual([]); // off when the post was made: never told
    expect((ok<NotificationsPage>(await p.req("GET", "notifications"))).notifications.filter((x) => x.kind === "forum.mention")).toHaveLength(1);
    // Typed only: no agent hears it (a typed name reaches people only).
    later();
    await reply(owner, th.id, { body: `@${reads.name} again, typed only` });
    expect((await forumNotices(reads.key)).filter((x) => x.kind === "forum.mention")).toHaveLength(1);
    // The mentions' shape is chat's.
    later();
    refused(await owner.req("POST", `forums/t/${th.id}/posts`, { body: "x", mentions: [{ type: "bot", id: reads.id }] }), 400,
      'mentions: a list of {type: "user" or "agent", id: a member id}');
    // Its owner turns it off: its forum notices read closed.
    ok(await owner.req("PUT", `agents/${reads.id}/forums`, { access: "off" }));
    expect(await forumNotices(reads.key)).toEqual([expect.objectContaining({ id: m.id, closed: true })]);
    expect(JSON.stringify(await forumNotices(reads.key))).not.toContain(th.title);
  });

  it("an agent that replied follows the thread and hears the next reply (forum.reply), while it may read", async () => {
    const owner = await person(app);
    const p = await person(app);
    age();
    const th = await start(owner);
    const bot = await agentOf(owner, "reply");
    later();
    await good(bot.key, "reply_in_thread", { tid: th.id, body: "I'm in" });
    const next = await reply(p, th.id);
    expect(await forumNotices(bot.key)).toEqual([expect.objectContaining({ kind: "forum.reply", threadId: th.id, postNumber: next.number })]);
    ok(await owner.req("PUT", `agents/${bot.id}/forums`, { access: "off" }));
    await reply(owner, th.id);
    ok(await owner.req("PUT", `agents/${bot.id}/forums`, { access: "read" }));
    const after = await forumNotices(bot.key);
    expect(after).toHaveLength(1); // nothing new while it was off (its one notice, still unread, renewed by nothing)
  });
});

describe("blocks", () => {
  it("a post by someone I blocked, or by their agent, carries `blocked` for me alone; their mentions of me reach me no more", async () => {
    const me = await person(app);
    const them = await person(app);
    const other = await person(app);
    await roomWith(me, [them], unique("shared"));
    age();
    const th = await start(me);
    const theirBot = await agentOf(them, "reply");
    const r1 = await reply(them, th.id, { body: "from them" });
    later();
    const r2 = (await good(theirBot.key, "reply_in_thread", { tid: th.id, body: "from their agent" })).post as ForumPostView;
    const mine = await reply(me, th.id);
    expect((await me.req("PUT", `blocks/${them.id}`)).statusCode).toBe(204);
    const view = ok<ForumThreadView>(await me.req("GET", `forums/t/${th.id}`));
    const by = new Map(view.posts.map((x) => [x.id, x]));
    expect(by.get(r1.id)).toMatchObject({ blocked: true, body: "from them" });
    expect(by.get(r2.id)).toMatchObject({ blocked: true, author: { isAgent: true } });
    expect(by.get(mine.id)!.blocked).toBeUndefined();
    expect(by.get(th.posts[0].id)!.blocked).toBeUndefined();
    for (const x of ok<ForumThreadView>(await other.req("GET", `forums/t/${th.id}`)).posts) expect(x.blocked, x.id).toBeUndefined();
    // Review B-16 (2026-12-06): my own agent reads the same marks (canNotify's rule: a block covers the blocker's agents).
    const myBot = await agentOf(me, "reply");
    const forBot = (await good(myBot.key, "read_thread", { tid: th.id })) as ForumThreadView;
    const botBy = new Map(forBot.posts.map((x) => [x.id, x]));
    expect(botBy.get(r1.id)).toMatchObject({ blocked: true });
    expect(botBy.get(r2.id)).toMatchObject({ blocked: true });
    expect(botBy.get(mine.id)!.blocked).toBeUndefined();
    // Their mention of me, by name and by id: written for no one.
    const before = ok<NotificationsPage>(await me.req("GET", "notifications")).notifications.length;
    later();
    await reply(them, th.id, { body: `@${me.name} hello`, mentions: [{ type: "user", id: me.id }] });
    later();
    await good(theirBot.key, "reply_in_thread", { tid: th.id, body: "hi", mentions: [{ type: "user", id: me.id }] });
    const now = ok<NotificationsPage>(await me.req("GET", "notifications")).notifications;
    expect(now.filter((x) => x.kind === "forum.mention")).toHaveLength(0);
    expect(now.length).toBe(before); // no new row of any kind from them (canNotify: forum.reply too)
  });
});
