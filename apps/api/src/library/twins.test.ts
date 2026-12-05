// What: SPACES-SPEC 3.1 rule 3 for the Library, the timing-twin rule of profiles: a work the reader may not see and a
// work that doesn't exist answer byte for byte the same on every work route (read, versions, a version, the draft,
// publish, withdraw, restore, delete), with the same SQL statements; the member works pages likewise for a hidden person
// and an unknown id; and in time (paired, ABBA order, a stranger in many rooms: the hidden one must not be the slower in
// most pairs). Plus the rule's two twins agree: library/access.ts workVisibleSql (selected as a value) equals canReadWork
// over a fixture of stages, authors, owners, members, guests, agent scopes and share times, and is never NULL.
// Why: a 404 that costs more for a hidden draft than for a missing id tells a stranger the draft exists.
// How to tell it works: `npm test -w apps/api -- library/twins` (about 30 s: the timing pairs).
// What makes it stale: a new work route (add it to ROUTES below), a new scope or stage (both twins change together).
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Actor, WorkView } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { canReadWork, workVisibleSql } from "./access.js";

const statements: string[] = [];
let recording = false;
let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q) => { if (recording) statements.push(q); } } });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  db = d as unknown as Db;
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, libraryReadLimiter: new LoginLimiter(100_000), limits: PEOPLE_UNLIMITED }); // 2026-12-05: 100 rooms (decision 9)
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

type Method = "GET" | "POST" | "PUT" | "DELETE";
const ROUTES: [Method, (wid: string) => string, object?][] = [
  ["GET", (w) => `works/${w}`],
  ["GET", (w) => `works/${w}/versions`],
  ["GET", (w) => `works/${w}/versions/1`],
  ["PUT", (w) => `works/${w}/draft`, { expectRev: 1, title: "taken" }],
  ["POST", (w) => `works/${w}/publish`, { stage: "public" }],
  ["POST", (w) => `works/${w}/withdraw`, {}],
  ["POST", (w) => `works/${w}/restore`, {}],
  ["DELETE", (w) => `works/${w}`],
];

async function recorded(p: Person, method: Method, url: string, body?: object) {
  statements.length = 0;
  recording = true;
  const res = await p.req(method, url, body);
  recording = false;
  return { status: res.statusCode, body: res.body, sql: [...statements] };
}

describe("the 404 twins", () => {
  it("a draft and a room work I may not see answer every work route exactly as an unknown id, with the same SQL", async () => {
    const a = await person(app);
    const s = await person(app);
    const draft = (await a.req("POST", "works", { title: "secret", body: "x" })).json() as WorkView;
    const roomId = await roomWith(a, [], "twin room");
    const shared = (await a.req("POST", "works", { title: "for the room", body: "x" })).json() as WorkView;
    expect((await a.req("POST", `works/${shared.id}/publish`, { stage: "room", roomId })).statusCode).toBe(201);
    for (const hiddenId of [draft.id, shared.id]) {
      for (const [method, url, body] of ROUTES) {
        const hidden = await recorded(s, method, url(hiddenId), body);
        const missing = await recorded(s, method, url("ZZZZZZZZ"), body);
        const label = `${method} ${url(hiddenId)}`;
        expect(hidden.status, label).toBe(404);
        expect(hidden.body, label).toBe(missing.body);
        expect(hidden.sql, label).toEqual(missing.sql);
        expect(hidden.sql.length, label).toBeGreaterThan(0);
        // A malformed id is the same 404 with no work query at all.
        const bad = await recorded(s, method, url("not-an-id"), body);
        expect(bad.body, label).toBe(missing.body);
      }
    }
  });

  it("the member works pages: a hidden person with nothing public and an unknown id, the same body and SQL", async () => {
    const a = await person(app);
    const s = await person(app);
    const roomId = await roomWith(a, [], "pat's");
    const w = (await a.req("POST", "works", { title: "room only", body: "x" })).json() as WorkView;
    expect((await a.req("POST", `works/${w.id}/publish`, { stage: "room", roomId })).statusCode).toBe(201);
    const hidden = await recorded(s, "GET", `users/${a.id}/works`);
    const missing = await recorded(s, "GET", `users/${crypto.randomUUID()}/works`);
    expect(hidden.status).toBe(404);
    expect(hidden.body).toBe(missing.body);
    expect(hidden.sql).toEqual(missing.sql);
  });

  // The same paired check profiles/profiles.test.ts makes (chance is half; a leak shows as nearly every pair).
  it("the twins take the same time, for a stranger in many rooms (paired timing)", async () => {
    const a = await person(app);
    const c = await person(app);
    for (let i = 0; i < 100; i++) await roomWith(c, [], `timing ${i}`);
    const roomId = await roomWith(a, [], "timed room");
    const w = (await a.req("POST", "works", { title: "timed", body: "x".repeat(5_000) })).json() as WorkView;
    expect((await a.req("POST", `works/${w.id}/publish`, { stage: "room", roomId })).statusCode).toBe(201);
    const timeOf = async (method: Method, u: string, body?: object) => {
      const t0 = process.hrtime.bigint();
      const res = await c.req(method, u, body);
      const dt = process.hrtime.bigint() - t0;
      expect(res.statusCode).toBe(404);
      return dt;
    };
    const unknownWork = () => "works/ZZZZZZZZ";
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
    expect(await slowerShare(`works/${w.id}`, unknownWork), "a hidden work read").toBeLessThan(0.75);
    expect(await slowerShare(`users/${a.id}/works`, () => `users/${crypto.randomUUID()}/works`), "a hidden member's works").toBeLessThan(0.75);
  }, 120_000);
});

describe("the read rule's two twins agree (workVisibleSql and canReadWork)", () => {
  it("over stages, authors, owners, members, guests, agent scopes and share times; never NULL", async () => {
    const U = "11111111-1111-4111-8111-11111111111";
    const A = "55555555-5555-4555-8555-55555555555";
    const author: Actor = { type: "user", id: `${U}1` };
    const agentAuthor: Actor = { type: "agent", id: `${A}1` };
    const shared = new Date("2026-12-03T12:00:00.000Z");
    const works = [
      ...(["draft", "public"] as const).map((stage) => ({ stage, roomId: null, sharedAt: null })),
      { stage: "room" as const, roomId: "r", sharedAt: shared },
      { stage: "room" as const, roomId: null, sharedAt: shared }, // its room purged
    ].flatMap((w) => [
      { ...w, authorType: author.type, authorId: author.id, ownerUserId: author.id },
      { ...w, authorType: agentAuthor.type, authorId: agentAuthor.id, ownerUserId: `${U}2` },
    ]);
    const viewers: Actor[] = [author, agentAuthor, { type: "user", id: `${U}2` }, { type: "user", id: `${U}3` }, { type: "agent", id: `${A}2` }];
    const members = [
      null,
      ...["owner", "guest"].map((role) => ({ memberType: "user" as const, role, permissions: {}, joinedAt: new Date(shared.getTime() + 5_000) })),
      ...[{ scope: "full" }, { scope: "since_join" }, { scope: "mentions" }, {}, "junk"].flatMap((permissions) =>
        [shared.getTime() - 1_000, shared.getTime(), shared.getTime() + 1_000].map((ms) => ({ memberType: "agent" as const, role: "member", permissions, joinedAt: new Date(ms) }))),
    ];
    let cases = 0;
    for (const w of works) {
      for (const viewer of viewers) {
        for (const m of members) {
          if (m && m.memberType !== viewer.type) continue;
          const js = canReadWork(w, viewer, m && w.roomId ? m : null);
          const res = await db.execute(sql`
            with w as (select ${w.authorType}::member_type as author_type, ${w.authorId}::uuid as author_id, ${w.ownerUserId}::uuid as owner_user_id,
                         ${w.stage}::text as stage, ${w.roomId ? "33333333-3333-4333-8333-333333333331" : null}::uuid as room_id,
                         ${w.sharedAt ? w.sharedAt.toISOString() : null}::timestamptz as shared_at),
                 rm as (select * from (values (1)) x(one)
                        left join (select ${m?.memberType ?? null}::member_type as member_type, ${m ? viewer.id : null}::uuid as member_id,
                                          ${m ? JSON.stringify(m.permissions) : null}::jsonb as permissions,
                                          ${m ? m.joinedAt.toISOString() : null}::timestamptz as joined_at) y
                          on ${!!(m && w.roomId)})
            select ${workVisibleSql("w", "rm", viewer)} as v from w, rm`);
          const v = ((res as unknown as { rows?: { v: boolean }[] }).rows ?? (res as unknown as { v: boolean }[]))[0].v;
          expect(v, JSON.stringify({ w, viewer, m })).toBe(js);
          cases++;
        }
      }
    }
    expect(cases).toBeGreaterThan(100);
  });
});
