// What: SPACES-SPEC 3.1 rule 3 for L2's routes, the timing-twin rule of profiles and of library/twins.test.ts: a note, a
// review or a review request the caller may not see and an id that names nothing answer byte for byte the same, with
// the same SQL statements, and in time (paired, ABBA order, a stranger in 100 rooms: the hidden one must not be the slower
// in most pairs, under 0.75 as twins.test.ts). The twins: a note and a review on a room-stage work the caller isn't in
// (every /work-notes/:id and /work-reviews/:id route: "Note not found", "Review not found"); a request between two other
// people, and a request to a member who has since left the work's room ("Review request not found"); and the work-level
// L2 reads on that room work ("Work not found": its notes, its reviews, its requests).
// Why: on 2026-12-04 L1a shipped a hidden work that answered slower than a made-up id (twins.test.ts "paired timing"
// passed under load and failed 3 of 3 on a quiet box); L2's reads by note, review and request id are new doors to the
// same works and must not reopen it.
// How to tell it works: `npx vitest run src/library/notes-twins.test.ts` ALONE on a quiet box (no browser check, no other
// vitest): the ratios print as "L2 twins <route>: <share>"; about 40 s.
// What makes it stale: a new L2 route by id (add it to the lists below), the gates in library/notes.ts changing.
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { WorkView } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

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
  app = buildApp({
    db, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, libraryReadLimiter: new LoginLimiter(100_000),
    limits: { ...PEOPLE_UNLIMITED, "library.note.person": 100_000, "library.review.person": 100_000, "library.review_request.person": 100_000 }, // 2026-12-05: 100 rooms (decision 9)
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const UNKNOWN = "00000000-0000-4000-8000-000000000000";
const NOTE_ROUTES: [Method, (id: string) => string, object?][] = [
  ["POST", (i) => `work-notes/${i}/replies`, { body: "x" }], ["PATCH", (i) => `work-notes/${i}`, { body: "x" }], ["DELETE", (i) => `work-notes/${i}`],
  ["POST", (i) => `work-notes/${i}/hide`], ["POST", (i) => `work-notes/${i}/unhide`],
];
const REVIEW_ROUTES: [Method, (id: string) => string, object?][] = [
  ["POST", (i) => `work-reviews/${i}/replies`, { body: "x" }], ["PATCH", (i) => `work-reviews/${i}`, { body: "x" }], ["DELETE", (i) => `work-reviews/${i}`],
];
const WORK_ROUTES: [Method, (wid: string) => string, object?][] = [
  ["GET", (w) => `works/${w}/versions/1/notes`], ["POST", (w) => `works/${w}/versions/1/notes`, { block: "p-1", body: "x" }],
  ["GET", (w) => `works/${w}/reviews`], ["POST", (w) => `works/${w}/versions/1/reviews`, { verdict: "recommend", body: "x" }],
  ["GET", (w) => `works/${w}/review-requests`], ["POST", (w) => `works/${w}/review-requests`, { member: { type: "user", id: UNKNOWN } }],
];

async function recorded(p: Person, method: Method, url: string, body?: object) {
  statements.length = 0;
  recording = true;
  const res = await p.req(method, url, body);
  recording = false;
  return { status: res.statusCode, body: res.body, sql: [...statements] };
}

/** a's room-stage work with m's note and review on it, two requests (to m, and to l who then leaves), and a stranger c. */
async function world(roomsForStranger = 0) {
  const a = await person(app);
  const m = await person(app);
  const l = await person(app);
  const c = await person(app);
  for (let i = 0; i < roomsForStranger; i++) await roomWith(c, [], `timing ${i}`);
  const roomId = await roomWith(a, [m, l], "twin room");
  const w = (await a.req("POST", "works", { title: "timed", body: `${"x".repeat(5_000)}\n\nsecond` })).json() as WorkView;
  expect((await a.req("POST", `works/${w.id}/publish`, { stage: "room", roomId })).statusCode).toBe(201);
  const note = (await m.req("POST", `works/${w.id}/versions/1/notes`, { block: "p-1", body: "y".repeat(3_000) })).json() as { id: string };
  const review = (await m.req("POST", `works/${w.id}/versions/1/reviews`, { verdict: "recommend", body: "z".repeat(3_000) })).json() as { id: string };
  const toM = (await a.req("POST", `works/${w.id}/review-requests`, { member: { type: "user", id: m.id } })).json() as { id: string };
  const toL = (await a.req("POST", `works/${w.id}/review-requests`, { member: { type: "user", id: l.id } })).json() as { id: string };
  expect((await l.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
  return { a, m, l, c, wid: w.id, note: note.id, review: review.id, toM: toM.id, toL: toL.id };
}

describe("L2's 404 twins (rule 3)", () => {
  it("a hidden note, review and request answer every route by id exactly as an unknown id, with the same SQL", async () => {
    const W = await world();
    const pairs: [string, string, [Method, (id: string) => string, object?][], Person][] = [
      ["note", W.note, NOTE_ROUTES, W.c], ["review", W.review, REVIEW_ROUTES, W.c],
      ["request (not mine)", W.toM, [["DELETE", (i) => `review-requests/${i}`]], W.c],
      ["request (asked, left the room)", W.toL, [["DELETE", (i) => `review-requests/${i}`]], W.l],
    ];
    for (const [what, hiddenId, routes, who] of pairs) {
      for (const [method, url, body] of routes) {
        const hidden = await recorded(who, method, url(hiddenId), body);
        const missing = await recorded(who, method, url(UNKNOWN), body);
        const label = `${what}: ${method} ${url(hiddenId)}`;
        expect(hidden.status, label).toBe(404);
        expect(hidden.body, label).toBe(missing.body);
        expect(hidden.sql, label).toEqual(missing.sql);
        expect(hidden.sql.length, label).toBeGreaterThan(0);
        expect((await recorded(who, method, url("not-an-id"), body)).body, label).toBe(missing.body); // malformed: the same 404
      }
    }
    for (const [method, url, body] of WORK_ROUTES) {
      const hidden = await recorded(W.c, method, url(W.wid), body);
      const missing = await recorded(W.c, method, url("ZZZZZZZZ"), body);
      const label = `${method} ${url(W.wid)}`;
      expect([hidden.status, hidden.body], label).toEqual([404, JSON.stringify({ error: "Work not found" })]);
      expect(hidden.body, label).toBe(missing.body);
      expect(hidden.sql, label).toEqual(missing.sql);
    }
  });

  // The same paired check as library/twins.test.ts and profiles (chance is half; a leak shows as nearly every pair).
  it("the twins take the same time, for a stranger in many rooms (paired timing)", async () => {
    const W = await world(100);
    const timeOf = async (who: Person, method: Method, u: string, body?: object) => {
      const t0 = process.hrtime.bigint();
      const res = await who.req(method, u, body);
      const dt = process.hrtime.bigint() - t0;
      expect(res.statusCode, `${method} ${u}: ${res.body}`).toBe(404);
      return dt;
    };
    const slowerShare = async (who: Person, hidden: string, missing: string, method: Method = "GET", body?: object) => {
      for (let i = 0; i < 10; i++) { await timeOf(who, method, hidden, body); await timeOf(who, method, missing, body); }
      let hiddenSlower = 0;
      const pairs = 120;
      for (let i = 0; i < pairs; i += 2) {
        const h1 = await timeOf(who, method, hidden, body);
        const m1 = await timeOf(who, method, missing, body);
        const m2 = await timeOf(who, method, missing, body);
        const h2 = await timeOf(who, method, hidden, body);
        if (h1 > m1) hiddenSlower++;
        if (h2 > m2) hiddenSlower++;
      }
      return hiddenSlower / pairs;
    };
    const cases: [string, Person, string, string, Method, object?][] = [
      ["PATCH /work-notes/:id (a note on a room work)", W.c, `work-notes/${W.note}`, `work-notes/${UNKNOWN}`, "PATCH", { body: "x" }],
      ["PATCH /work-reviews/:id (a review on a room work)", W.c, `work-reviews/${W.review}`, `work-reviews/${UNKNOWN}`, "PATCH", { body: "x" }],
      // The lightest doors (no body to parse): where a small difference in the reads shows most.
      ["DELETE /work-notes/:id (a note on a room work)", W.c, `work-notes/${W.note}`, `work-notes/${UNKNOWN}`, "DELETE"],
      ["DELETE /work-reviews/:id (a review on a room work)", W.c, `work-reviews/${W.review}`, `work-reviews/${UNKNOWN}`, "DELETE"],
      ["DELETE /review-requests/:id (between two others)", W.c, `review-requests/${W.toM}`, `review-requests/${UNKNOWN}`, "DELETE"],
      ["DELETE /review-requests/:id (asked, left the room)", W.l, `review-requests/${W.toL}`, `review-requests/${UNKNOWN}`, "DELETE"],
      ["GET /works/:wid/versions/:n/notes", W.c, `works/${W.wid}/versions/1/notes`, "works/ZZZZZZZZ/versions/1/notes", "GET"],
      ["GET /works/:wid/reviews", W.c, `works/${W.wid}/reviews`, "works/ZZZZZZZZ/reviews", "GET"],
      ["GET /works/:wid/review-requests", W.c, `works/${W.wid}/review-requests`, "works/ZZZZZZZZ/review-requests", "GET"],
    ];
    const shares: Record<string, number> = {};
    for (const [label, who, hidden, missing, method, body] of cases) shares[label] = await slowerShare(who, hidden, missing, method, body);
    // The control, printed beside them and asserted only by twins.test.ts: L1a's own GET /works/:wid, the same readable()
    // gate the three work-level L2 reads above go through first, so their shares can be read against it.
    const control = await slowerShare(W.c, `works/${W.wid}`, "works/ZZZZZZZZ");
    for (const [label, s] of Object.entries(shares)) console.log(`L2 twins ${label}: ${s.toFixed(3)}`);
    console.log(`L2 twins control, L1a GET /works/:wid: ${control.toFixed(3)}`);
    for (const [label, s] of Object.entries(shares)) expect(s, label).toBeLessThan(0.75);
  }, 300_000);
});
