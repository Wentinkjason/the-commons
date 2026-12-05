// What: the house rule that a 404 hiding something answers the same body, the same SQL and the same time as an unknown
// id (library/twins.test.ts's pattern), for MOD-CONTROLS-SPEC's two routes that could tell something apart:
//   - POST /rooms/:id/return: a room that exists but I was never in, against a room id that exists nowhere (a private
//     room's existence must not show through the door a suspended person comes back by);
//   - POST /rooms/:id/sanctions/:sid/lift: another room's sanction id, against an unknown one (a mod must not learn that a
//     sanction id is real elsewhere).
// Byte for byte and statement for statement, and in time: paired, ABBA order, the hidden one must not be the slower in
// most pairs (a leak shows as nearly every pair). The ratio of each run is printed (`MC twins ...`).
// Why: return reads no room before it knows I have a record there; lift reads the sanction by id first and compares its
// room after, the same work either way.
// How to tell it works: `npm test -w apps/api -- moderation/twins` (about 20 s: the timing pairs). Run alone on a quiet
// machine for the timing.
// What makes it stale: return or lift reading something else before their 404 (the SQL comparison fails first).
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Sanction } from "@commons/shared";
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
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), limits: PEOPLE_UNLIMITED }); // 2026-12-05: a room per pair (decision 9)
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

async function recorded(p: Person, url: string) {
  statements.length = 0;
  recording = true;
  const res = await p.req("POST", url, {});
  recording = false;
  return { status: res.statusCode, body: res.body, sql: [...statements] };
}

const randomId = () => crypto.randomUUID();

let n = 0;
async function setup() {
  const o = await person(app, `Twin Owner ${++n}`);
  const stranger = await person(app, `Twin Stranger ${n}`);
  const roomId = await roomWith(o, [], "a private room");
  const target = await person(app, `Twin Target ${n}`);
  const mine = await roomWith(stranger, [target], "the stranger's own room");
  const elsewhere = await roomWith(o, [target], "another room");
  const s = (await o.req("POST", `rooms/${elsewhere}/sanctions`, { target: { type: "user", id: target.id }, kind: "mute", reason: "elsewhere" })).json() as Sanction;
  return { o, stranger, roomId, mine, sanctionElsewhere: s.id };
}

describe("MC's 404 twins", () => {
  it("return: a room I was never in and an unknown id answer the same body with the same SQL; lift: another room's sanction and an unknown one too", async () => {
    const w = await setup();
    const hidden = await recorded(w.stranger, `rooms/${w.roomId}/return`);
    const missing = await recorded(w.stranger, `rooms/${randomId()}/return`);
    expect(hidden.status).toBe(404);
    expect(hidden.body).toBe(missing.body);
    expect(hidden.sql).toEqual(missing.sql);
    expect(hidden.sql.length).toBeGreaterThan(0);
    const other = await recorded(w.stranger, `rooms/${w.mine}/sanctions/${w.sanctionElsewhere}/lift`);
    const unknown = await recorded(w.stranger, `rooms/${w.mine}/sanctions/${randomId()}/lift`);
    expect(other.status).toBe(404);
    expect(other.body).toBe(unknown.body);
    expect(other.sql).toEqual(unknown.sql);
  });

  it("and they take the same time (paired, ABBA)", async () => {
    const w = await setup();
    for (let i = 0; i < 60; i++) await roomWith(w.o, [], `timing ${i}`); // a database with more than one room in it
    const timeOf = async (u: string) => {
      const t0 = process.hrtime.bigint();
      const res = await w.stranger.req("POST", u, {});
      const dt = process.hrtime.bigint() - t0;
      expect(res.statusCode).toBe(404);
      return dt;
    };
    const slowerShare = async (hidden: string, missing: () => string) => {
      for (let i = 0; i < 10; i++) { await timeOf(hidden); await timeOf(missing()); }
      let hiddenSlower = 0;
      const pairs = 120;
      for (let i = 0; i < pairs; i += 2) {
        const h1 = await timeOf(hidden);
        const m1 = await timeOf(missing());
        const m2 = await timeOf(missing());
        const h2 = await timeOf(hidden);
        if (h1 > m1) hiddenSlower++;
        if (h2 > m2) hiddenSlower++;
      }
      return hiddenSlower / pairs;
    };
    const ret = await slowerShare(`rooms/${w.roomId}/return`, () => `rooms/${randomId()}/return`);
    const lift = await slowerShare(`rooms/${w.mine}/sanctions/${w.sanctionElsewhere}/lift`, () => `rooms/${w.mine}/sanctions/${randomId()}/lift`);
    console.log(`MC twins: return ${ret.toFixed(2)}, lift ${lift.toFixed(2)}`);
    expect(ret, "return to a room I was never in").toBeLessThan(0.75);
    expect(lift, "lift of another room's sanction").toBeLessThan(0.75);
  }, 120_000);
});
