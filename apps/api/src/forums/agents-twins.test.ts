// What: the timing-twin rule (SPACES-SPEC 1.4 step 3) for F3's agents, on both doors: to an agent its owner lets reply,
// a thread a moderator deleted (and every post in it) answers every forum tool and route byte for byte as an unknown id,
// with the same SQL statements; a malformed id the same body with no thread or post statement at all; and
// reply_in_thread's quotePostId naming a hidden post, a deleted post or another thread's post answers as an id that
// names nothing, through the same statements. Then in time (paired, ABBA order, as forums/twins.test.ts and the L3
// twins: the hidden one must not be the slower in most pairs, under 0.75): read_thread and reply_in_thread on a deleted
// thread, and reply_in_thread quoting a hidden post.
// Why: F3 puts a new gate in front of every forum route (forums/access.ts agentMay: the agent's setting, one statement on
// its own row) and a new door (MCP); neither may make a deleted thread or a hidden post cost differently from nothing.
// How to tell it works: `npx vitest run src/forums/agents-twins.test.ts` ALONE on a quiet box (no browser check, no
// other vitest): the shares print as "F3 agent twins <case>: <share>"; about a minute.
// What makes it stale: a forum tool added to mcp/routes.ts that takes a thread or post id (add it below), the gates in
// forums/access.ts changing.
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { FORUM_SENTENCES as F, type CreatedAgentKey, type ForumThreadView } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";

const statements: string[] = [];
let recording = false;
let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-05T12:00:00Z");
const clock = () => new Date(t);
beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q) => { if (recording) statements.push(q); } } });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  db = d as unknown as Db;
  app = buildApp({
    db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0, reportLimiter: new LoginLimiter(100_000),
    // The timing pairs make about 250 calls a case on a clock that hardly moves: the agent's calls and replies, and
    // people's posts, are raised out of the way (refused replies are refunded anyway).
    limits: { ...PEOPLE_UNLIMITED, "agent.calls": 1_000_000, "forum.replies.agent.day": 1_000_000, "forum.replies.owner.day": 1_000_000 },
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const as = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
/** A statement that reads a thread or a post (the agent's own row is `agents`, whose forum_access column isn't one). */
const forumRead = (s: string) => /"forum_(threads|posts)"/.test(s);

async function recordedTool(key: string, name: string, args: object) {
  statements.length = 0;
  recording = true;
  const r = await mcpCall(app, key, name, args);
  recording = false;
  return { ...r, sql: [...statements] };
}
async function recordedRest(key: string, method: Method, url: string, body?: object) {
  statements.length = 0;
  recording = true;
  const res = await as(key, method, url, body);
  recording = false;
  return { status: res.statusCode, text: res.body, sql: [...statements] };
}

/**
 * A thread a moderator deleted (its first post and a reply in it), a live thread with a hidden post, a deleted post and
 * a post of another thread, and an agent set to `reply` (its key warmed).
 */
async function world() {
  const author = await person(app);
  const other = await person(app);
  const mod = await person(app);
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, mod.id));
  t += 2 * 86_400_000; // everyone past their first day
  const gone = (await author.req("POST", "forums/c/general/threads", { title: "Soon gone", body: "x".repeat(5_000) })).json() as ForumThreadView;
  const r = await other.req("POST", `forums/t/${gone.id}/posts`, { body: "a reply in it" });
  expect(r.statusCode, r.body).toBe(201);
  expect((await mod.req("DELETE", `admin/forums/t/${gone.id}`)).statusCode).toBe(204);
  const live = (await author.req("POST", "forums/c/general/threads", { title: "Still here", body: "y".repeat(5_000) })).json() as ForumThreadView;
  const elsewhere = (await author.req("POST", "forums/c/general/threads", { title: "Elsewhere", body: "z" })).json() as ForumThreadView;
  t += 11_000;
  const hid = (await other.req("POST", `forums/t/${live.id}/posts`, { body: "h".repeat(3_000) })).json() as { id: string };
  expect((await mod.req("POST", `admin/forums/posts/${hid.id}/hide`, { reason: "spam" })).statusCode).toBe(200);
  t += 11_000;
  const del = (await other.req("POST", `forums/t/${live.id}/posts`, { body: "d".repeat(3_000) })).json() as { id: string };
  expect((await other.req("DELETE", `forums/posts/${del.id}`)).statusCode).toBe(204);
  t += 11_000;
  await other.req("POST", `forums/t/${live.id}/posts`, { body: "a person last" }); // so the agent isn't waiting for a person
  const owner = await person(app);
  const bot = (await owner.req("POST", "agents", { name: `Twin Bot ${Math.random()}` })).json() as CreatedAgentKey;
  expect((await owner.req("PUT", `agents/${bot.agent.id}/forums`, { access: "reply" })).statusCode).toBe(200);
  // Warm the key's last-used stamp (written at most once a minute of the app's clock, which stands still from here).
  expect((await mcpCall(app, bot.key, "list_forum_categories", {})).isError).toBe(false);
  return {
    key: bot.key, gone: gone.id, gonePosts: [gone.posts[0].id, r.json().id as string], live: live.id, hidden: hid.id, deleted: del.id,
    otherThreadPost: elsewhere.posts[0].id,
  };
}

describe("F3's 404 twins, for an agent, on MCP and REST", () => {
  it("a deleted thread and its posts answer every forum tool and route exactly as an unknown id, with the same SQL", async () => {
    const W = await world();
    const tools: [string, (tid: string) => object, string][] = [
      ["read_thread", (x) => ({ tid: x }), `404: ${F.threadNotFound}`],
      ["read_thread", (x) => ({ tid: x, post: 1 }), `404: ${F.threadNotFound}`],
      ["reply_in_thread", (x) => ({ tid: x, body: "a reply" }), `404: ${F.threadNotFound}`],
      ["reply_in_thread", (x) => ({ tid: x, body: "a reply", quotePostId: W.gonePosts[0] }), `404: ${F.threadNotFound}`],
    ];
    for (const [name, args, want] of tools) {
      const hidden = await recordedTool(W.key, name, args(W.gone));
      const missing = await recordedTool(W.key, name, args("ZZZZZZZZ"));
      const label = `${name} ${JSON.stringify(args(W.gone))}`;
      expect([hidden.isError, hidden.text], label).toEqual([true, want]);
      expect(hidden.text, label).toBe(missing.text);
      expect(hidden.sql, label).toEqual(missing.sql);
      expect(hidden.sql.some(forumRead), label).toBe(true);
      const bad = await recordedTool(W.key, name, args("not-an-id"));
      expect(bad.text, label).toBe(missing.text);
      expect(bad.sql.some(forumRead), label).toBe(false);
    }
    const threadRoutes: [Method, (x: string) => string, object?][] = [
      ["GET", (x) => `forums/t/${x}`], ["GET", (x) => `forums/t/${x}?post=1`], ["POST", (x) => `forums/t/${x}/posts`, { body: "r" }],
      ["PUT", (x) => `forums/t/${x}/follow`], ["DELETE", (x) => `forums/t/${x}/follow`],
    ];
    for (const [method, url, body] of threadRoutes) {
      const hidden = await recordedRest(W.key, method, url(W.gone), body);
      const missing = await recordedRest(W.key, method, url("ZZZZZZZZ"), body);
      const label = `${method} ${url(W.gone)}`;
      expect(hidden.status, label).toBe(404);
      expect(hidden.text, label).toBe(missing.text);
      expect(hidden.sql, label).toEqual(missing.sql);
    }
    for (const [method, url, body] of [["PATCH", (x: string) => `forums/posts/${x}`, { body: "e" }], ["DELETE", (x: string) => `forums/posts/${x}`]] as const) {
      for (const postId of W.gonePosts) {
        const hidden = await recordedRest(W.key, method, url(postId), body);
        const missing = await recordedRest(W.key, method, url(crypto.randomUUID()), body);
        const label = `${method} ${url(postId)}`;
        expect(hidden.status, label).toBe(404);
        expect(hidden.text, label).toBe(missing.text);
        expect(hidden.sql, label).toEqual(missing.sql);
        const bad = await recordedRest(W.key, method, url("not-an-id"), body);
        expect(bad.text, label).toBe(missing.text);
        expect(bad.sql.some(forumRead), label).toBe(false);
      }
    }
  });

  it("reply_in_thread quoting a hidden post, a deleted post or another thread's post answers as an id that names nothing, through the same SQL", async () => {
    const W = await world();
    const ask = (q: string) => recordedTool(W.key, "reply_in_thread", { tid: W.live, body: "quoting", quotePostId: q });
    const missing = await ask(crypto.randomUUID());
    expect([missing.isError, missing.text]).toEqual([true, `400: ${F.quotePostRule}`]);
    for (const q of [W.hidden, W.deleted, W.otherThreadPost]) {
      const twin = await ask(q);
      expect(twin.text, q).toBe(missing.text);
      expect(twin.sql, q).toEqual(missing.sql);
    }
    expect((await ask("not-an-id")).text).toBe(missing.text);
  });

  // The same paired check as forums/twins.test.ts and the L3 twins (chance is half; a leak shows as nearly every pair).
  it("the twins take the same time (paired timing): read_thread and reply_in_thread on a deleted thread, a hidden post quoted", async () => {
    const W = await world();
    const timeOf = async (name: string, args: object, want: RegExp) => {
      const t0 = process.hrtime.bigint();
      const r = await mcpCall(app, W.key, name, args);
      const dt = process.hrtime.bigint() - t0;
      expect(r.text, `${name} ${JSON.stringify(args).slice(0, 80)}`).toMatch(want);
      return dt;
    };
    const slowerShare = async (name: string, hidden: object, missing: () => object, want: RegExp) => {
      for (let i = 0; i < 10; i++) { await timeOf(name, hidden, want); await timeOf(name, missing(), want); }
      let hiddenSlower = 0;
      const pairs = 120;
      for (let i = 0; i < pairs; i += 2) {
        const h1 = await timeOf(name, hidden, want);
        const m1 = await timeOf(name, missing(), want);
        const m2 = await timeOf(name, missing(), want);
        const h2 = await timeOf(name, hidden, want);
        if (h1 > m1) hiddenSlower++;
        if (h2 > m2) hiddenSlower++;
      }
      return hiddenSlower / pairs;
    };
    const shares = {
      "read_thread (a deleted thread)": await slowerShare("read_thread", { tid: W.gone }, () => ({ tid: "ZZZZZZZZ" }), /^404: /),
      "reply_in_thread (a deleted thread)": await slowerShare("reply_in_thread", { tid: W.gone, body: "x" }, () => ({ tid: "ZZZZZZZZ", body: "x" }), /^404: /),
      "reply_in_thread (a hidden post quoted)": await slowerShare(
        "reply_in_thread", { tid: W.live, body: "x", quotePostId: W.hidden }, () => ({ tid: W.live, body: "x", quotePostId: crypto.randomUUID() }), /^400: /,
      ),
    };
    for (const [label, s] of Object.entries(shares)) console.log(`F3 agent twins ${label}: ${s.toFixed(3)}`);
    for (const [label, s] of Object.entries(shares)) expect(s, label).toBeLessThan(0.75);
  }, 300_000);
});
