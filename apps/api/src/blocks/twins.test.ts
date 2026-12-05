// What: the timing-twin rule (profiles and library/twins.test.ts) for the two 404s a block could leak through (owner
// decision 2026-12-04 item 7: the blocked person learns nothing beyond a neutral refusal):
//   - POST /dms from someone the target blocked answers exactly as an unknown id and as a stranger who shares no room:
//     the same status, the same bytes, the same SQL statements (dms/service.ts reads every fact in one statement, for
//     every id), and in time (paired, ABBA, the asker in many rooms: the blocked one must not be the slower in most pairs);
//   - asking again while my request waits answers 202 whether the person blocked me since or not, with the same SQL and
//     in time (the block reads like a decline: `known` and `blocked` read one real row for any id, dms/service.ts
//     knownSql and blockedSql; a plain `exists` was a heap fetch slower for a hit, measured 0.58 to 0.77 of pairs);
//   - a stranger and an unknown id (who exists), the same;
//   - PUT /blocks/:userId for someone I have no link with answers exactly as an unknown id: the same bytes, the same SQL,
//     and in time (nobody probes which ids exist by blocking them).
// Why: a 404 that costs more for "they blocked you" than for "no such person" tells the blocked person they're blocked.
// How to tell it works: `npm test -w apps/api -- blocks/twins` (about 30 s: the timing pairs). Run alone on a quiet box
// for the timing (the full suite's other files share the machine): five runs in a row are the check.
// What makes it stale: a new fact read before the 404 on one path only (the SQL comparison fails first).
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";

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
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), limits: PEOPLE_UNLIMITED });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

async function recorded(p: Person, method: "POST" | "PUT", url: string, body?: object) {
  statements.length = 0;
  recording = true;
  const res = await p.req(method, url, body);
  recording = false;
  return { status: res.statusCode, body: res.body, sql: [...statements] };
}

describe("the 404 twins (decision 7)", () => {
  it("POST /dms: blocked by them, an unknown id and a stranger answer alike, with the same SQL", async () => {
    const a = await person(app);
    const b = await person(app);
    const stranger = await person(app);
    const roomId = await roomWith(a, [b]);
    expect((await a.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
    expect((await a.req("PUT", `blocks/${b.id}`)).statusCode).toBe(204);
    const blocked = await recorded(b, "POST", "dms", { userId: a.id });
    const unknown = await recorded(b, "POST", "dms", { userId: crypto.randomUUID() });
    const none = await recorded(b, "POST", "dms", { userId: stranger.id });
    expect(blocked.status).toBe(404);
    expect(blocked.body).toBe(unknown.body);
    expect(blocked.body).toBe(none.body);
    expect(blocked.sql).toEqual(unknown.sql);
    expect(blocked.sql).toEqual(none.sql);
    expect(blocked.sql.length).toBeGreaterThan(0);
  });

  it("PUT /blocks/:userId: someone I have no link with and an unknown id answer alike, with the same SQL", async () => {
    const a = await person(app);
    const stranger = await person(app);
    const none = await recorded(a, "PUT", `blocks/${stranger.id}`);
    const unknown = await recorded(a, "PUT", `blocks/${crypto.randomUUID()}`);
    expect(none.status).toBe(404);
    expect(none.body).toBe(unknown.body);
    expect(none.sql).toEqual(unknown.sql);
    expect(none.sql.length).toBeGreaterThan(0);
  });

  it("asking again while a request waits: blocked since and not blocked answer alike (202), with the same SQL", async () => {
    const { b, blockedSince, notBlocked } = await askers();
    const hidden = await recorded(b, "POST", "dms", { userId: blockedSince.id });
    const open = await recorded(b, "POST", "dms", { userId: notBlocked.id });
    expect([hidden.status, open.status]).toEqual([202, 202]);
    expect(Object.keys(JSON.parse(hidden.body))).toEqual(Object.keys(JSON.parse(open.body)));
    expect(hidden.sql).toEqual(open.sql);
  });

  // The same paired check library/twins.test.ts makes (chance is half; a leak shows as nearly every pair).
  it("the twins take the same time, for an asker in many rooms (paired timing)", async () => {
    const { b, blocker, blockedSince, notBlocked } = await askers(100);
    const stranger = await person(app);
    const timeOf = async (status: number, method: "POST" | "PUT", u: string, body?: object) => {
      const t0 = process.hrtime.bigint();
      const res = await b.req(method, u, body);
      const dt = process.hrtime.bigint() - t0;
      expect(res.statusCode).toBe(status);
      return dt;
    };
    type Call = () => [string, object?];
    const slowerShare = async (status: number, method: "POST" | "PUT", hidden: Call, missing: Call) => {
      for (let i = 0; i < 10; i++) { await timeOf(status, method, ...hidden()); await timeOf(status, method, ...missing()); }
      let hiddenSlower = 0;
      const pairs = 120;
      for (let i = 0; i < pairs; i += 2) {
        const h1 = await timeOf(status, method, ...hidden());
        const m1 = await timeOf(status, method, ...missing());
        const m2 = await timeOf(status, method, ...missing());
        const h2 = await timeOf(status, method, ...hidden());
        if (h1 > m1) hiddenSlower++;
        if (h2 > m2) hiddenSlower++;
      }
      return hiddenSlower / pairs;
    };
    const unknown: Call = () => ["dms", { userId: crypto.randomUUID() }];
    const shares = {
      // A stranger (a real person who shares nothing with me) against an id that names nobody: who exists.
      exists: await slowerShare(404, "POST", () => ["dms", { userId: stranger.id }], unknown),
      // Someone who blocked me (and shares a public room with me) against an id that names nobody.
      blocked: await slowerShare(404, "POST", () => ["dms", { userId: blocker.id }], unknown),
      // Asking again while my request waits: someone who blocked me since against someone who didn't (both 202).
      reask: await slowerShare(202, "POST", () => ["dms", { userId: blockedSince.id }], () => ["dms", { userId: notBlocked.id }]),
      // PUT /blocks: someone I have no link with against an id that names nobody.
      unlinked: await slowerShare(404, "PUT", () => [`blocks/${stranger.id}`], () => [`blocks/${crypto.randomUUID()}`]),
    };
    console.log(`[twins] slower shares: ${Object.entries(shares).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ")}`);
    for (const [what, share] of Object.entries(shares)) expect(share, what).toBeLessThan(0.75);
  }, 180_000);

  /**
   * B in `rooms` rooms of their own plus #square (public) with A (who blocks B before B asks anything), S (whom B asks,
   * and who then blocks B: B's request now reads as waiting) and N (whom B asks; N blocks nobody).
   */
  async function askers(rooms = 0) {
    const b = await person(app);
    const blocker = await person(app);
    const blockedSince = await person(app);
    const notBlocked = await person(app);
    for (let i = 0; i < rooms; i++) await roomWith(b, [], `timing ${i}`);
    const square = await roomWith(blocker, [b, blockedSince, notBlocked], "the square");
    expect((await blocker.req("PATCH", `rooms/${square}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
    expect((await blocker.req("PUT", `blocks/${b.id}`)).statusCode).toBe(204);
    expect((await b.req("POST", "dms", { userId: blockedSince.id })).statusCode).toBe(202);
    expect((await b.req("POST", "dms", { userId: notBlocked.id })).statusCode).toBe(202);
    expect((await blockedSince.req("PUT", `blocks/${b.id}`)).statusCode).toBe(204);
    return { b, blocker, blockedSince, notBlocked };
  }
});
