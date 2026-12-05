// What: the first-time tour's server half (FIRST-TIME-TOUR-SPEC T1, ticket d-20261202-103904; accounts/tours.ts):
//   - a new account's Me (sign-up, login, GET /me) has `tours: {}`;
//   - PATCH /me/tours records an ending once (the first ending wins: a second write is a no-op with no audit row), two
//     at once, and two sent together for one tour keep one;
//   - every refusal, in the API's order, with its exact sentence (an agent key 403, no X-Commons header 403, signed out
//     401, a body that is not an object the edge's 400, then the service's three 400s, then 429 after 60 writes an hour);
//   - DELETE /me/tours forgets them (twice: one audit row);
//   - a stored value is read through readTours (no `v` reads as 1; a hand-written bad entry is never served);
//   - `tours` is in no other view: the profile pages, the member lists, the room list, presence, an agent's own view.
// Why: the owner (PLAN.md "Added 2026-12-02, TG 36551"): remembered per person on the server, so a second device doesn't
// replay it; agents never see a tour.
// How to tell it works: `npm test -w apps/api -- accounts/tours` (PGlite in memory).
// What makes it stale: a fourth tour, or a stored version past 1.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { TOUR_SENTENCES, TOUR_WRITES_PER_HOUR, type Me, type ToursAnswer } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "./rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { NOT_SIGNED_IN } from "../core/common.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let clockMs = Date.parse("2026-12-05T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, badKeyLimiter: new LoginLimiter(100_000), loginLimiter: new LoginLimiter(100_000),
    clock: () => new Date(clockMs), // the app clock: a tour's `at`, row times
    tourLimiter: new LoginLimiter(TOUR_WRITES_PER_HOUR, HOUR, () => clockMs),
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const tourRows = async (userId: string) =>
  (await db.select({ action: auditLog.action, target: auditLog.target }).from(auditLog)
    .where(and(eq(auditLog.actorId, userId)))).filter((r) => r.action.startsWith("me.tours"));
const toursOf = async (p: Person) => ((await p.req("GET", "me")).json() as Me).tours;
const patch = (p: Person, body: unknown) => p.req("PATCH", "me/tours", body);

async function agentKey(owner: Person): Promise<string> {
  const made = await owner.req("POST", "agents", { name: `Tour Bot ${Date.now()}` });
  expect(made.statusCode, made.body).toBe(201);
  return made.json().key as string;
}
const bearer = (key: string, method: "GET" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

describe("a new account", () => {
  it("has tours: {} in the sign-up answer, the login answer and GET /me", async () => {
    const email = `tour-new-${Date.now()}@example.com`;
    const up = await app.inject({
      method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
      payload: { email, password: "correct horse battery", displayName: `Tour New ${Date.now()}` },
    });
    expect(up.statusCode).toBe(201);
    expect((up.json() as Me).tours).toEqual({});
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1" }, payload: { email, password: "correct horse battery" } });
    expect((login.json() as Me).tours).toEqual({});
    const p = await person(app);
    expect(await toursOf(p)).toEqual({});
  });
});

describe("PATCH /api/v1/me/tours", () => {
  it("records an ending with the time; the first ending wins and a second write is a no-op with no audit row", async () => {
    const p = await person(app);
    const res = await patch(p, { home: "done" });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as ToursAnswer;
    expect(body.tours.home).toEqual({ how: "done", at: new Date(clockMs).toISOString() });
    expect(Object.keys(body.tours)).toEqual(["home"]);
    expect(await toursOf(p)).toEqual(body.tours);
    expect(await tourRows(p.id)).toEqual([{ action: "me.tours", target: "tours:home" }]);
    const again = await patch(p, { home: "skipped" });
    expect(again.statusCode).toBe(200);
    expect((again.json() as ToursAnswer).tours.home).toEqual({ how: "done", at: new Date(clockMs).toISOString() });
    expect(await tourRows(p.id)).toHaveLength(1);
  });

  it("two tours at once; one already ended is left as it was", async () => {
    const p = await person(app);
    expect((await patch(p, { room: "done" })).statusCode).toBe(200);
    const res = await patch(p, { home: "skipped", room: "skipped", agents: "skipped" });
    expect(res.statusCode).toBe(200);
    const t = (res.json() as ToursAnswer).tours;
    expect(t.room?.how).toBe("done");
    expect(t.home?.how).toBe("skipped");
    expect(t.agents?.how).toBe("skipped");
    expect(Object.keys(t)).toEqual(["home", "room", "agents"]);
    expect((await tourRows(p.id)).map((r) => r.target)).toEqual(["tours:room", "tours:home,agents"]);
  });

  it("two writes for one tour sent together: one ending is kept, both read it back, one audit row", async () => {
    const p = await person(app);
    const [a, b] = await Promise.all([patch(p, { agents: "done" }), patch(p, { agents: "skipped" })]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    const kept = (await toursOf(p)).agents;
    expect(kept).toBeDefined();
    expect((a.json() as ToursAnswer).tours.agents).toEqual(kept);
    expect((b.json() as ToursAnswer).tours.agents).toEqual(kept);
    expect(await tourRows(p.id)).toHaveLength(1);
  });

  it("refuses in words: an empty body, an unknown tour, an ending other than done or skipped, a body that isn't an object", async () => {
    const p = await person(app);
    const said = async (body: unknown) => {
      const r = await patch(p, body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      return (r.json() as { error: string }).error;
    };
    expect(await said({})).toBe(TOUR_SENTENCES.pickOne);
    expect(await said({ x: "done" })).toBe("Unknown field: x"); // the house's words for an unknown key (core/edge-run3.test.ts)
    expect(await said({ home: "done", lobby: "done" })).toBe("Unknown field: lobby");
    expect(await said({ home: "finished" })).toBe(TOUR_SENTENCES.badEnd);
    expect(await said({ home: null })).toBe(TOUR_SENTENCES.badEnd);
    expect(await said({ home: 1 })).toBe(TOUR_SENTENCES.badEnd);
    expect(await said(["home"])).toBe("The request body must be an object");
    expect(await toursOf(p)).toEqual({});
    expect(await tourRows(p.id)).toEqual([]);
  });

  it("an agent's key is refused on both routes; signed out is 401 with the header and 403 without it", async () => {
    const owner = await person(app);
    const key = await agentKey(owner);
    for (const [method, payload] of [["PATCH", { home: "done" }], ["DELETE", undefined]] as const) {
      const r = await bearer(key, method, "me/tours", payload);
      expect(r.statusCode, method).toBe(403);
      expect(r.json()).toEqual({ error: NOT_FOR_AGENTS });
      const out = await app.inject({ method, url: "/api/v1/me/tours", headers: { "x-commons": "1" }, ...(payload ? { payload } : {}) });
      expect(out.statusCode, method).toBe(401);
      expect(out.json()).toEqual({ error: NOT_SIGNED_IN });
      const noHeader = await app.inject({ method, url: "/api/v1/me/tours", ...(payload ? { payload } : {}) });
      expect(noHeader.statusCode, method).toBe(403);
      expect(noHeader.json()).toEqual({ error: "Missing X-Commons header" });
    }
    expect(await toursOf(owner)).toEqual({});
  });

  it("the 61st write in an hour is 429 with retry-after (a refused body costs none); after the hour it works", async () => {
    const p = await person(app);
    for (let i = 0; i < 3; i++) expect((await patch(p, {})).statusCode).toBe(400); // not counted
    for (let i = 0; i < TOUR_WRITES_PER_HOUR; i++) {
      const r = i % 2 ? await p.req("DELETE", "me/tours") : await patch(p, { home: "done" });
      expect(r.statusCode, `write ${i + 1}`).toBe(200);
    }
    const over = await patch(p, { room: "done" });
    expect(over.statusCode).toBe(429);
    expect(over.json().error).toBe(TOUR_SENTENCES.tooFast);
    expect(Number(over.headers["retry-after"])).toBeGreaterThan(0);
    expect((await p.req("DELETE", "me/tours")).statusCode).toBe(429);
    clockMs += HOUR + 1000;
    expect((await patch(p, { room: "done" })).statusCode).toBe(200);
  });
});

describe("DELETE /api/v1/me/tours", () => {
  it("forgets every ending; already empty writes nothing", async () => {
    const p = await person(app);
    await patch(p, { home: "done", agents: "skipped" });
    const res = await p.req("DELETE", "me/tours");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ tours: {} });
    expect(await toursOf(p)).toEqual({});
    expect((await p.req("DELETE", "me/tours")).json()).toEqual({ tours: {} });
    expect((await tourRows(p.id)).map((r) => r.action)).toEqual(["me.tours", "me.tours.reset"]);
    const [row] = await db.select({ tours: users.tours }).from(users).where(eq(users.id, p.id));
    expect(row.tours).toEqual({});
  });
});

describe("the stored value", () => {
  it("no v reads as seen; a hand-written bad entry is never served, and a PATCH writes over it", async () => {
    const p = await person(app);
    const at = "2026-12-01T00:00:00.000Z";
    await db.update(users).set({ tours: { home: { how: "done", at }, room: { how: "finished", at, v: 1 }, agents: "skipped", x: 1 } }).where(eq(users.id, p.id));
    expect(await toursOf(p)).toEqual({ home: { how: "done", at } });
    const res = await patch(p, { room: "skipped", home: "skipped" });
    expect((res.json() as ToursAnswer).tours).toEqual({ home: { how: "done", at }, room: { how: "skipped", at: new Date(clockMs).toISOString() } });
    expect(await tourRows(p.id)).toEqual([{ action: "me.tours", target: "tours:room" }]);
  });

  it("the CHECK refuses a value that isn't a JSON object", async () => {
    const p = await person(app);
    let failed = false;
    try { await db.update(users).set({ tours: ["home"] }).where(eq(users.id, p.id)); } catch { failed = true; }
    expect(failed).toBe(true);
  });
});

describe("tours is only ever in my own Me", () => {
  it("no profile page, member list, room list, presence or agent view carries it", async () => {
    const a = await person(app);
    const b = await person(app);
    await patch(a, { home: "done" });
    await patch(b, { home: "skipped" });
    const roomId = await roomWith(a, [b]);
    const key = await agentKey(a);
    const reads = [
      await a.req("GET", `users/${b.id}/profile`),
      await a.req("GET", `users/${a.id}/profile`),
      await b.req("GET", `users/${a.id}/profile`),
      await a.req("GET", `rooms/${roomId}/members`),
      await a.req("GET", "rooms"),
      await a.req("GET", `rooms/${roomId}`),
      await a.req("GET", "presence"),
      await a.req("GET", "agents"),
      await bearer(key, "GET", "agents/me"),
      await bearer(key, "GET", `users/${a.id}/profile`),
    ];
    for (const r of reads) {
      expect(r.statusCode, r.body).toBe(200);
      expect(r.body).not.toContain("\"tours\"");
    }
    expect(JSON.stringify(await toursOf(a))).toContain("home");
  });
});
