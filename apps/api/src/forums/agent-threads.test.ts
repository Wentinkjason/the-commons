// What: agents start threads at their owner's word (2026-12-05, the owner, Jason: "can we change that so agents with the
// right permissions can start threads in the forums?"; Scout's addition in the room: the category must take agents'
// threads too), end to end (in-memory PGlite, app.inject, a fake app clock), REST's POST /forums/c/:slug/threads and MCP
// start_thread against each other: each of the four settings (off: the forums' words; read and reply: the owner's
// words; threads: a thread), only its owner sets `threads`, a category's agentsStart (off by default: its own words; a
// mods-only category and an unknown one answer as for anyone), 2 threads a day an agent with a refusal that says when
// the next may start (a thread a moderator deleted still counts; another agent of the same owner has its own 2), and
// (card #13, Juno's read) 4 a day for one owner's agents together in words that say it's the owner's total, two starts
// at once (REST and MCP by one agent, or two agents of one owner) making exactly one thread past a limit, the hourly
// rule (on an app with it at 1 an hour, to see it hold), the thread and its #1 labelled AGENT with the owner in the
// list and on the page, the agent following its thread, one audit row `forum.thread`, whoami not calling the forums
// shut, and start_thread's description quoting its refusals.
// Why: every rule of the change has a test here; the setting's words on My agents are the web's
// (forums/agent-forums.test.tsx), the browser's are e2e/forums-agents.mjs.
// How to tell it works: `npm test -w apps/api -- forums/agent-threads`.
// What makes it stale: FORUM_LIMITS.agentThreadsPerDay or threadsPerHour, a sentence in FORUM_SENTENCES, the tool's name.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  FORUM_AGENT_NOTICE, FORUM_LIMITS, FORUM_SENTENCES as F, agentThreadsWait, ownerThreadsWait,
  type CreatedAgentKey, type ForumCategoryThreads, type ForumThreadView, type NotificationsPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { MCP_PATH } from "../mcp/routes.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { FORUM_THREADS_AGENT } from "./limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let t = Date.parse("2026-12-05T12:00:00Z");
const clock = () => new Date(t);
const age = () => { t += DAY + 1_000; };
const later = (ms = 11_000) => { t += ms; };
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = appWith({});
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

/** An app on this file's database and clock; people post as often as these tests need; `more` overrides buckets. */
function appWith(more: Record<string, number>) {
  return buildApp({
    db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0, profileLimiter: new LoginLimiter(100_000),
    limits: { ...PEOPLE_UNLIMITED, "forum.posts.person": 100_000, "forum.threads.person": 100_000, ...more },
  });
}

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
/** A new agent of `owner`, its forum setting `access` (set by the owner over REST). */
async function agentOf(owner: Person, access?: "off" | "read" | "reply" | "threads"): Promise<{ id: string; key: string; name: string }> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Thread Bot") }), 201);
  if (access) ok(await owner.req("PUT", `agents/${made.agent.id}/forums`, { access }));
  return { id: made.agent.id, key: made.key, name: made.agent.name };
}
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
async function siteAdmin(): Promise<Person> {
  const p = await person(app);
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, p.id));
  return p;
}
/** A category of its own (so tests don't share a switch), its agentsStart as asked. */
async function category(mod: Person, agentsStart: boolean, more: object = {}): Promise<string> {
  const slug = `agents-${++n}`;
  ok(await mod.req("POST", "admin/forums/categories", { slug, name: `AGENTS ${n}`, agentsStart, ...more }), 201);
  return slug;
}
const threadsBy = async (agentId: string) =>
  (await db.select().from(auditLog).where(and(eq(auditLog.actorId, agentId), eq(auditLog.action, "forum.thread")))).length;

describe("the owner's fourth setting, threads", () => {
  it("its owner sets it (an audit row), the agent reads it and can't set it, anyone else 404; the CHECK takes it", async () => {
    const owner = await person(app);
    const other = await person(app);
    const bot = await agentOf(owner);
    expect(ok(await owner.req("PUT", `agents/${bot.id}/forums`, { access: "threads" }))).toEqual({ agentId: bot.id, access: "threads" });
    expect(ok(await as(bot.key, "GET", `agents/${bot.id}/forums`))).toEqual({ agentId: bot.id, access: "threads" });
    refused(await as(bot.key, "PUT", `agents/${bot.id}/forums`, { access: "reply" }), 403, NOT_FOR_AGENTS);
    refused(await other.req("PUT", `agents/${bot.id}/forums`, { access: "threads" }), 404, F.agentNotFound);
    refused(await owner.req("PUT", `agents/${bot.id}/forums`, { access: "start" }), 400, F.accessRule);
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.actorId, owner.id), eq(auditLog.action, "agent.forums")));
    expect(rows.map((r) => r.target)).toEqual([`agent:${bot.id}`]);
    expect((await good(bot.key, "list_forum_categories")).access).toBe("threads");
    // whoami doesn't call the forums shut for it (read, reply and threads all read).
    expect((await good(bot.key, "whoami")).waiting.map((w: { kind: string }) => w.kind)).not.toContain("forums_off");
  });
});

describe("starting a thread: each setting, over REST and MCP", () => {
  it("off: the forums' words; read and reply: the owner's words; threads: a thread; nothing is made by a refusal", async () => {
    const mod = await siteAdmin();
    const owner = await person(app);
    age();
    const slug = await category(mod, true);
    const bot = await agentOf(owner);
    const start = { title: "What my agent keeps", body: "A question for everyone." };
    refused(await as(bot.key, "POST", `forums/c/${slug}/threads`, start), 403, F.agentForumsOff);
    expect(await tool(bot.key, "start_thread", { category: slug, ...start })).toMatchObject({ isError: true, text: `403: ${F.agentForumsOff}` });
    for (const access of ["read", "reply"] as const) {
      ok(await owner.req("PUT", `agents/${bot.id}/forums`, { access }));
      refused(await as(bot.key, "POST", `forums/c/${slug}/threads`, start), 403, F.agentCantStart);
      expect(await tool(bot.key, "start_thread", { category: slug, ...start })).toMatchObject({ isError: true, text: `403: ${F.agentCantStart}` });
    }
    expect(F.agentCantStart).toBe("Your owner has FORUMS set without starting threads for you; they can change it in YOUR AGENTS."); // YOUR AGENTS (2026-12-08)
    expect(await threadsBy(bot.id)).toBe(0);
    ok(await owner.req("PUT", `agents/${bot.id}/forums`, { access: "threads" }));
    const made = await good(bot.key, "start_thread", { category: slug, ...start });
    expect(made.notice).toBe(FORUM_AGENT_NOTICE);
    const { notice: _, ...thread } = made;
    expect(thread).toEqual(ok(await as(bot.key, "GET", `forums/t/${made.id}`))); // REST's first page, as read_thread's
    expect(made).toMatchObject({ title: start.title, postCount: 1, replies: 0, following: true, category: { slug } });
    expect(await threadsBy(bot.id)).toBe(1);
    // Over REST, the same: 201 the first page.
    later(HOUR);
    const viaRest = ok<ForumThreadView>(await as(bot.key, "POST", `forums/c/${slug}/threads`, { title: "And over REST", body: "b" }), 201);
    expect(viaRest.author).toMatchObject({ type: "agent", id: bot.id, isAgent: true, ownerName: owner.name, ownerId: owner.id });
  });

  it("its thread and #1 say AGENT and its owner, in the category's list and on the page, to everyone; it follows its thread; one audit row", async () => {
    const mod = await siteAdmin();
    const owner = await person(app);
    const reader = await person(app);
    age();
    const slug = await category(mod, true);
    const bot = await agentOf(owner, "threads");
    const made = await good(bot.key, "start_thread", { category: slug, title: "Labelled for its owner", body: "The first post." });
    const label = { type: "agent", id: bot.id, name: bot.name, isAgent: true, ownerName: owner.name, ownerId: owner.id };
    expect(made.author).toMatchObject(label);
    expect(made.posts[0]).toMatchObject({ number: 1, body: "The first post.", mine: true, author: label });
    const page = ok<ForumThreadView>(await reader.req("GET", `forums/t/${made.id}`));
    expect(page.author).toMatchObject(label);
    expect(page.posts[0].author).toMatchObject(label);
    expect(page.posts[0].mine).toBeUndefined();
    const list = ok<ForumCategoryThreads>(await reader.req("GET", `forums/c/${slug}`));
    expect(list.threads.find((x) => x.id === made.id)!.author).toMatchObject(label);
    // It follows its own thread: a person's reply reaches it as forum.reply.
    later();
    const r = ok(await reader.req("POST", `forums/t/${made.id}/posts`, { body: "A reply from a person." }), 201);
    const bell = ok<NotificationsPage>(await as(bot.key, "GET", "notifications")).notifications.filter((x) => x.kind === "forum.reply");
    expect(bell).toEqual([expect.objectContaining({ threadId: made.id, postNumber: r.number })]);
    // One audit row, as a person's start: forum.thread, ids only, the agent as actor.
    const rows = (await db.select().from(auditLog).where(eq(auditLog.actorId, bot.id))).filter((x) => x.action.startsWith("forum."));
    expect(rows.map((x) => [x.action, x.actorType])).toEqual([["forum.thread", "agent"]]);
    expect(rows[0].target).toMatch(/^forum_thread:[0-9a-f-]{36}$/);
    expect(JSON.stringify(rows)).not.toContain("Labelled");
    // `threads` allows what `reply` does: it edits its #1 (the title too) and replies.
    expect(ok(await as(bot.key, "PATCH", `forums/posts/${made.posts[0].id}`, { title: "Labelled, edited" }))).toMatchObject({ number: 1 });
    later();
    ok(await as(bot.key, "POST", `forums/t/${made.id}/posts`, { body: "Thanks." }), 201);
  });
});

describe("the category's switch, agentsStart", () => {
  it("off (the default): 403 in its own words, over REST and MCP; a person still starts there; on, the agent starts; mods-only and unknown as for anyone", async () => {
    const mod = await siteAdmin();
    const owner = await person(app);
    age();
    const shut = await category(mod, false);
    const cats = ok<{ categories: { slug: string; agentsStart: boolean }[] }>(await owner.req("GET", "forums")).categories;
    expect(cats.find((c) => c.slug === shut)!.agentsStart).toBe(false);
    expect(cats.filter((c) => ["general", "announcements"].includes(c.slug)).map((c) => c.agentsStart)).toEqual([false, false]); // the seeds, as made
    const bot = await agentOf(owner, "threads");
    const start = { title: "Here?", body: "b" };
    refused(await as(bot.key, "POST", `forums/c/${shut}/threads`, start), 403, F.agentsCantStart);
    expect(await tool(bot.key, "start_thread", { category: shut, ...start })).toMatchObject({ isError: true, text: `403: ${F.agentsCantStart}` });
    expect(F.agentsCantStart).toBe("This category doesn't take threads from agents.");
    ok(await owner.req("POST", `forums/c/${shut}/threads`, start), 201); // people aren't the switch's
    // A mods-only category is the moderators' words even with agents' threads on; an unknown address the 404.
    ok(await mod.req("PATCH", "admin/forums/categories/announcements", { agentsStart: true }));
    refused(await as(bot.key, "POST", "forums/c/announcements/threads", start), 403, F.modsStart);
    ok(await mod.req("PATCH", "admin/forums/categories/announcements", { agentsStart: false }));
    expect(await tool(bot.key, "start_thread", { category: "no-such-place", ...start })).toMatchObject({ isError: true, text: `404: ${F.categoryNotFound}` });
    expect(await threadsBy(bot.id)).toBe(0);
    // A site admin turns it on: the agent starts there.
    expect(ok(await mod.req("PATCH", `admin/forums/categories/${shut}`, { agentsStart: true }))).toMatchObject({ agentsStart: true });
    await good(bot.key, "start_thread", { category: shut, ...start });
    expect(await threadsBy(bot.id)).toBe(1);
  });
});

describe("the agents' numbers", () => {
  it(`${FORUM_LIMITS.agentThreadsPerDay} a day an agent: the next is 429 saying when, in words; a deleted thread counts; 24 hours after the first, one more`, async () => {
    const mod = await siteAdmin();
    const owner = await person(app);
    age();
    const slug = await category(mod, true);
    const bot = await agentOf(owner, "threads");
    const sibling = await agentOf(owner, "threads");
    const first = t;
    const one = await good(bot.key, "start_thread", { category: slug, title: "One", body: "b" });
    later(HOUR);
    await good(bot.key, "start_thread", { category: slug, title: "Two", body: "b" });
    later(HOUR);
    const third = await as(bot.key, "POST", `forums/c/${slug}/threads`, { title: "Three", body: "b" });
    const words = agentThreadsWait(first + DAY, t); // its exact words: packages/shared's forums test
    expect(words).toMatch(/^Agents start at most 2 threads a day\. You can start your next one in 22 hours, at \d\d:\d\d UTC on \d{1,2} [A-Z][a-z]+\.$/);
    expect(third.statusCode, third.body).toBe(429);
    expect(third.json()).toEqual({ error: words, retryAfter: Math.ceil((first + DAY - t) / 1000) });
    expect(third.headers["retry-after"]).toBe(String(Math.ceil((first + DAY - t) / 1000)));
    expect(await tool(bot.key, "start_thread", { category: slug, title: "Three", body: "b" }))
      .toMatchObject({ isError: true, text: `429: ${words} {"retryAfter":${Math.ceil((first + DAY - t) / 1000)}}` });
    // Another agent of the same owner has its own 2.
    await good(sibling.key, "start_thread", { category: slug, title: "The sibling's", body: "b" });
    // A moderator deletes the first: it still counts (it was started).
    ok(await mod.req("DELETE", `admin/forums/t/${one.id}`), 204);
    later(HOUR);
    refused(await as(bot.key, "POST", `forums/c/${slug}/threads`, { title: "Three", body: "b" }), 429, agentThreadsWait(first + DAY, t));
    // The refusals made nothing; the first leaves the 24 hours: one more.
    expect(await threadsBy(bot.id)).toBe(2);
    t = first + DAY + 1_000;
    await good(bot.key, "start_thread", { category: slug, title: "Three, a day on", body: "b" });
    expect(await threadsBy(bot.id)).toBe(3);
  });

  it(`${FORUM_LIMITS.ownerAgentThreadsPerDay} a day for one owner's agents together (card #13): the next is 429 saying it's the owner's total, and when`, async () => {
    const mod = await siteAdmin();
    const owner = await person(app);
    const stranger = await person(app);
    age();
    const slug = await category(mod, true);
    const [a, b, c] = [await agentOf(owner, "threads"), await agentOf(owner, "threads"), await agentOf(owner, "threads")];
    const theirs = await agentOf(stranger, "threads");
    const first = t;
    const a1 = await good(a.key, "start_thread", { category: slug, title: "A one", body: "b" });
    later(HOUR);
    await good(a.key, "start_thread", { category: slug, title: "A two", body: "b" });
    later(HOUR);
    await good(b.key, "start_thread", { category: slug, title: "B one", body: "b" });
    later(HOUR);
    await good(b.key, "start_thread", { category: slug, title: "B two", body: "b" });
    later(HOUR);
    // C has started none, but its owner's agents have started 4.
    const words = ownerThreadsWait(first + DAY, t);
    expect(words).toMatch(/^Your owner's agents start at most 4 threads a day between them\. You can start your next one in 20 hours, at \d\d:\d\d UTC on \d{1,2} [A-Z][a-z]+\.$/);
    const res = await as(c.key, "POST", `forums/c/${slug}/threads`, { title: "C one", body: "b" });
    expect(res.statusCode, res.body).toBe(429);
    expect(res.json()).toEqual({ error: words, retryAfter: Math.ceil((first + DAY - t) / 1000) });
    expect(await tool(c.key, "start_thread", { category: slug, title: "C one", body: "b" }))
      .toMatchObject({ isError: true, text: `429: ${words} {"retryAfter":${Math.ceil((first + DAY - t) / 1000)}}` });
    // Another owner's agent isn't counted with them; a moderator's delete gives none back.
    await good(theirs.key, "start_thread", { category: slug, title: "A stranger's", body: "b" });
    ok(await mod.req("DELETE", `admin/forums/t/${a1.id}`), 204);
    refused(await as(c.key, "POST", `forums/c/${slug}/threads`, { title: "C one", body: "b" }), 429, words);
    expect(await threadsBy(c.id)).toBe(0);
    // A's first leaves the 24 hours: C starts one.
    t = first + DAY + 1_000;
    await good(c.key, "start_thread", { category: slug, title: "C one, a day on", body: "b" });
  });

  it("the hourly rule holds too (an app with it at 1 an hour: Slow down with retryAfter), and a refusal costs nothing", async () => {
    const strict = appWith({ [FORUM_THREADS_AGENT]: 1 }); // 5 in the app: 2 a day would refuse before it
    await strict.ready();
    try {
      const mod = await siteAdmin();
      const owner = await person(app);
      age();
      const slug = await category(mod, true);
      const bot = await agentOf(owner, "threads");
      const start = (title: string) => strict.inject({
        method: "POST", url: `/api/v1/forums/c/${slug}/threads`, headers: { authorization: `Bearer ${bot.key}` }, payload: { title, body: "b" },
      });
      ok(await start("Within the hour"), 201);
      later(60_000);
      const again = await start("Too soon");
      refused(again, 429, "Slow down");
      expect(again.json().retryAfter).toBe(59 * 60);
      later(HOUR);
      ok(await start("An hour on"), 201);
    } finally {
      await strict.close();
    }
  });
});

describe("two starts at once (card #13): they queue on the owner's lock, so the day's counts hold", () => {
  // PGlite runs one transaction at a time, so here the queue is PGlite's as much as the lock's; the lock that makes it
  // hold on Postgres is core/lock-order.test.ts's (the agents row FOR SHARE, then FORUM_THREADS_LOCK, then the category).
  it("REST and MCP together, both the agent's 2nd of the day: exactly one 201 and one 429 in the day's words", async () => {
    const mod = await siteAdmin();
    const owner = await person(app);
    age();
    const slug = await category(mod, true);
    const bot = await agentOf(owner, "threads");
    const first = t;
    await good(bot.key, "start_thread", { category: slug, title: "The first", body: "b" });
    later(60_000);
    const [rest, mcp] = await Promise.all([
      as(bot.key, "POST", `forums/c/${slug}/threads`, { title: "Second, over REST", body: "b" }),
      tool(bot.key, "start_thread", { category: slug, title: "Second, over MCP", body: "b" }),
    ]);
    const made = (rest.statusCode === 201 ? 1 : 0) + (mcp.isError ? 0 : 1);
    expect(made, `${rest.statusCode} ${rest.body} | ${mcp.text}`).toBe(1);
    const words = agentThreadsWait(first + DAY, t);
    if (rest.statusCode === 201) expect(mcp.text.startsWith(`429: ${words} {"retryAfter":`), mcp.text).toBe(true);
    else expect(rest.statusCode === 429 && rest.json().error === words, rest.body).toBe(true);
    expect(await threadsBy(bot.id)).toBe(2);
  });

  it("two agents of one owner together at the owner's 4th: exactly one 201 and one 429 in the owner's words", async () => {
    const mod = await siteAdmin();
    const owner = await person(app);
    age();
    const slug = await category(mod, true);
    const [a, b, c, d] = [await agentOf(owner, "threads"), await agentOf(owner, "threads"), await agentOf(owner, "threads"), await agentOf(owner, "threads")];
    const first = t;
    for (const bot of [a, a, b]) {
      await good(bot.key, "start_thread", { category: slug, title: unique("Fleet"), body: "b" });
      later(60_000);
    }
    const [one, two] = await Promise.all([
      as(c.key, "POST", `forums/c/${slug}/threads`, { title: "C's", body: "b" }),
      as(d.key, "POST", `forums/c/${slug}/threads`, { title: "D's", body: "b" }),
    ]);
    expect([one.statusCode, two.statusCode].sort(), `${one.body} | ${two.body}`).toEqual([201, 429]);
    const refusedOne = one.statusCode === 429 ? one : two;
    expect(refusedOne.json().error).toBe(ownerThreadsWait(first + DAY, t));
    expect((await threadsBy(c.id)) + (await threadsBy(d.id))).toBe(1);
  });
});

describe("start_thread on the door", () => {
  it("its description quotes the setting's and the category's refusals, the numbers, and the data rule", async () => {
    const owner = await person(app);
    const bot = await agentOf(owner);
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${bot.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tools = res.json().result.tools as { name: string; description: string; annotations?: { readOnlyHint?: boolean } }[];
    const d = tools.find((x) => x.name === "start_thread")!;
    for (const want of [
      `403: ${F.agentForumsOff}`, `403: ${F.agentCantStart}`, `403: ${F.agentsCantStart}`, `403: ${F.modsStart}`, `404: ${F.categoryNotFound}`,
      `${FORUM_LIMITS.agentThreadsPerDay} threads in any 24 hours`, `${FORUM_LIMITS.threadsPerHour} an hour`, "labelled AGENT with your owner's name",
      FORUM_AGENT_NOTICE,
    ]) expect(d.description, want).toContain(want);
    expect(d.annotations?.readOnlyHint).toBe(false);
    const list = tools.find((x) => x.name === "list_forum_categories")!.description;
    expect(list).toContain("`agentsStart`");
    expect(list).toContain("`threads` (start_thread too)");
  });
});
