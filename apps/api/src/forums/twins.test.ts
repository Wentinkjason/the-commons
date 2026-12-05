// What: the timing-twin rule for the forums (SPACES-SPEC 1.4 step 3; forums/access.ts threadGate and postGate): a thread
// a moderator deleted (and every post in it) answers every reader's and poster's route byte for byte as an unknown id,
// with the same SQL statements, to a stranger and to its own author alike; a malformed id is the same body with no forum
// statement at all; the link resolver answers both `unknown` through the same statements; and in time (paired, ABBA
// order: the deleted one must not be the slower in most pairs) on a thread read, a reply, a post's edit and a report.
// Why: a 404 that costs more for a deleted thread than for a missing id tells a stranger the thread existed (a Library
// read leaked exactly this way on 12/4: library/twins.test.ts).
// How to tell it works: `npm test -w apps/api -- forums/twins` (about 30 s: the timing pairs). Run it alone on a quiet
// box for the timing numbers to mean anything.
// F3 (2026-12-05): the same twins for an agent (its setting read first, one statement whatever the id) are
// forums/agents-twins.test.ts, on REST and MCP.
// What makes it stale: a new forum route by thread or post id (add it to THREAD_ROUTES or POST_ROUTES).
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { ForumThreadView } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

const statements: string[] = [];
let recording = false;
let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-04T12:00:00Z");
const clock = () => new Date(t);
beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q) => { if (recording) statements.push(q); } } });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  db = d as unknown as Db;
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0, reportLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const THREAD_ROUTES: [Method, (tid: string) => string, object?][] = [
  ["GET", (x) => `forums/t/${x}`],
  ["GET", (x) => `forums/t/${x}?post=1`],
  ["POST", (x) => `forums/t/${x}/posts`, { body: "a reply" }],
  ["PUT", (x) => `forums/t/${x}/follow`],
  ["DELETE", (x) => `forums/t/${x}/follow`],
];
const POST_ROUTES: [Method, (id: string) => string, object?][] = [
  ["PATCH", (x) => `forums/posts/${x}`, { body: "edited" }],
  ["DELETE", (x) => `forums/posts/${x}`],
  ["POST", (x) => `forums/posts/${x}/report`, { body: "bad" }],
];

async function recorded(p: Person, method: Method, url: string, body?: object) {
  statements.length = 0;
  recording = true;
  const res = await p.req(method, url, body);
  recording = false;
  return { status: res.statusCode, body: res.body, sql: [...statements] };
}

async function deletedThread(): Promise<{ author: Person; th: ForumThreadView; replyId: string }> {
  const author = await person(app);
  const other = await person(app);
  const mod = await person(app);
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, mod.id));
  t += 2 * 86_400_000; // everyone past their first day
  const th = (await author.req("POST", "forums/c/general/threads", { title: "Soon gone", body: "x".repeat(5_000) })).json() as ForumThreadView;
  const r = await other.req("POST", `forums/t/${th.id}/posts`, { body: "a reply in it" });
  expect(r.statusCode, r.body).toBe(201);
  expect((await mod.req("DELETE", `admin/forums/t/${th.id}`)).statusCode).toBe(204);
  return { author, th, replyId: r.json().id };
}

describe("the 404 twins", () => {
  it("a deleted thread and its posts answer every route exactly as an unknown id, with the same SQL, to a stranger and to its author", async () => {
    const { author, th, replyId } = await deletedThread();
    const stranger = await person(app);
    t += 60_000;
    for (const who of [stranger, author]) {
      for (const [method, url, body] of THREAD_ROUTES) {
        const hidden = await recorded(who, method, url(th.id), body);
        const missing = await recorded(who, method, url("ZZZZZZZZ"), body);
        const label = `${method} ${url(th.id)}`;
        expect(hidden.status, label).toBe(404);
        expect(hidden.body, label).toBe(missing.body);
        expect(hidden.sql, label).toEqual(missing.sql);
        expect(hidden.sql.some((s) => /forum_threads/.test(s)), label).toBe(true);
        const bad = await recorded(who, method, url("not-an-id"), body);
        expect(bad.body, label).toBe(missing.body);
        expect(bad.sql.some((s) => /forum_/.test(s)), label).toBe(false);
      }
      for (const [method, url, body] of POST_ROUTES) {
        for (const postId of [th.posts[0].id, replyId]) {
          const hidden = await recorded(who, method, url(postId), body);
          const missing = await recorded(who, method, url(crypto.randomUUID()), body);
          const label = `${method} ${url(postId)}`;
          expect(hidden.status, label).toBe(404);
          expect(hidden.body, label).toBe(missing.body);
          expect(hidden.sql, label).toEqual(missing.sql);
          const bad = await recorded(who, method, url("not-an-id"), body);
          expect(bad.body, label).toBe(missing.body);
          expect(bad.sql.some((s) => /forum_/.test(s)), label).toBe(false);
        }
      }
    }
  });

  it("the link resolver: a deleted thread and its post are `unknown` through the same statements as unknown ids", async () => {
    const { th } = await deletedThread();
    const reader = await person(app);
    const ask = (id: string) => recorded(reader, "POST", "links/resolve", { links: [{ type: "thread", id }, { type: "post", id, number: 1 }] });
    const hidden = await ask(th.id);
    const missing = await ask("ZZZZZZZZ");
    expect(hidden.status).toBe(200);
    expect(JSON.parse(hidden.body).results).toEqual([{ state: "unknown" }, { state: "unknown" }]);
    expect(hidden.body).toBe(missing.body);
    expect(hidden.sql).toEqual(missing.sql);
  });

  // The same paired check the Library's twins make (chance is half; a leak shows as nearly every pair).
  it("the twins take the same time (paired timing): a thread read, a reply, an edit and a report", async () => {
    const { th, replyId } = await deletedThread();
    const c = await person(app);
    t += 2 * 86_400_000;
    const timeOf = async (method: Method, u: string, body?: object) => {
      const t0 = process.hrtime.bigint();
      const res = await c.req(method, u, body);
      const dt = process.hrtime.bigint() - t0;
      expect(res.statusCode).toBe(404);
      return dt;
    };
    const slowerShare = async (hidden: string, missing: () => string, method: Method = "GET", body?: object) => {
      for (let i = 0; i < 10; i++) { await timeOf(method, hidden, body); await timeOf(method, missing(), body); }
      let hiddenSlower = 0;
      const pairs = 120;
      for (let i = 0; i < pairs; i += 2) {
        const h1 = await timeOf(method, hidden, body);
        const m1 = await timeOf(method, missing(), body);
        const m2 = await timeOf(method, missing(), body);
        const h2 = await timeOf(method, hidden, body);
        if (h1 > m1) hiddenSlower++;
        if (h2 > m2) hiddenSlower++;
      }
      return hiddenSlower / pairs;
    };
    const ratios = {
      read: await slowerShare(`forums/t/${th.id}`, () => "forums/t/ZZZZZZZZ"),
      reply: await slowerShare(`forums/t/${th.id}/posts`, () => "forums/t/ZZZZZZZZ/posts", "POST", { body: "x" }),
      edit: await slowerShare(`forums/posts/${replyId}`, () => `forums/posts/${crypto.randomUUID()}`, "PATCH", { body: "x" }),
      report: await slowerShare(`forums/posts/${replyId}/report`, () => `forums/posts/${crypto.randomUUID()}/report`, "POST", { body: "x" }),
    };
    console.log(`forum twins, share of pairs where the deleted one was slower: ${JSON.stringify(ratios)}`);
    for (const [k, v] of Object.entries(ratios)) expect(v, k).toBeLessThan(0.75);
  }, 180_000);
});
