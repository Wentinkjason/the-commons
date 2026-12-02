// What: "Something wrong?" reports through the app (docs/PHASE1-SPEC.md "Closed beta gate"; in-memory PGlite,
// app.inject): POST /reports is people only (signed out 401, no CSRF header 403, an agent key 403), the text is required
// and at most 2000 characters, the page address is kept as a path (a query or #part cut off), five an hour per person
// (429 with retryAfter; another person unaffected; an hour later fine), audited with ids only; site admins list them
// (open, closed, all; newest first; the reporter's name, never an email) and close them (same value a no-op); everyone
// else gets 404.
// Why: closed-beta friends need a one-click way to say what broke, and Jason one place to read it.
// How to tell it works: all pass under `npm test -w apps/api`; written before beta/reports.ts existed (all red then).
// What makes it stale: replies to reports, attachments, or reports from agents.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { REPORTS_PER_HOUR, type CreatedAgentKey, type ReportView, type ReportsPage } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, reports, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

type App = ReturnType<typeof buildApp>;
let db: Db;
let close: () => Promise<void>;
let app: App;
let t = Date.parse("2026-12-05T12:00:00Z");
const clock = () => t;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), reportLimiter: new LoginLimiter(REPORTS_PER_HOUR, 60 * 60 * 1000, clock) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

async function admin(): Promise<Person> {
  const p = await person(app, `Report Admin ${Math.random()}`);
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, p.id));
  return p;
}
async function openReports(a: Person, state?: string): Promise<ReportView[]> {
  const res = await a.req("GET", `admin/reports${state ? `?state=${state}` : ""}`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as ReportsPage).reports;
}

describe("POST /reports", () => {
  it("people only: signed out 401, no CSRF header 403, an agent key 403", async () => {
    const body = { body: "the bell didn't ring" };
    expect((await app.inject({ method: "POST", url: "/api/v1/reports", headers: { "x-commons": "1" }, payload: body })).statusCode).toBe(401);
    const p = await person(app);
    const noCsrf = await app.inject({ method: "POST", url: "/api/v1/reports", cookies: { commons_session: p.sid }, payload: body });
    expect(noCsrf.statusCode).toBe(403);
    const agent = (await p.req("POST", "agents", { name: `Report Bot ${Math.random()}` })).json() as CreatedAgentKey;
    const key = await app.inject({ method: "POST", url: "/api/v1/reports", headers: { authorization: `Bearer ${agent.key}` }, payload: body });
    expect(key.statusCode).toBe(403);
  });

  it("stores the text, the page as a path and the version; 201 with id and time; audited with ids only", async () => {
    const p = await person(app, "Reporter One");
    const res = await p.req("POST", "reports", { body: "  The room list froze after I joined.  ", page: "/r/abc?code=SECRET#frag", appVersion: "web 1a2b3c" });
    expect(res.statusCode, res.body).toBe(201);
    const { id, createdAt } = res.json();
    expect(typeof createdAt).toBe("string");
    const [row] = await db.select().from(reports).where(eq(reports.id, id));
    expect(row).toMatchObject({ body: "The room list froze after I joined.", page: "/r/abc", appVersion: "web 1a2b3c", userId: p.id, closedAt: null });
    const audits = await db.select().from(auditLog).where(eq(auditLog.target, `report:${id}`));
    expect(audits.map((a) => [a.action, a.actorId])).toEqual([["report.create", p.id]]);
    expect(JSON.stringify(audits)).not.toContain("froze");
  });

  it("worded refusals: empty, too long, page or version too long, unknown field, not text", async () => {
    const p = await person(app);
    const cases: [unknown, string][] = [
      [{ body: "   " }, "Say what happened"],
      [{ body: "x".repeat(2001) }, "Reports max out at 2000 characters"],
      [{ body: "ok", page: `/${"p".repeat(500)}` }, "Page addresses max out at 500 characters"],
      [{ body: "ok", appVersion: "v".repeat(101) }, "Versions max out at 100 characters"],
      [{ body: "ok", cookie: "x" }, "Unknown field: cookie"],
      [{ body: 5 }, "body must be text"],
      [{}, "body is required"],
    ];
    for (const [payload, error] of cases) {
      const res = await p.req("POST", "reports", payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json()).toEqual({ error });
    }
    expect((await p.req("POST", "reports", { body: "y".repeat(2000) })).statusCode).toBe(201);
  });

  it("five an hour per person: the sixth is 429 with retryAfter, someone else is fine, an hour later fine again", async () => {
    const p = await person(app);
    const q = await person(app);
    for (let i = 0; i < REPORTS_PER_HOUR; i++) expect((await p.req("POST", "reports", { body: `report ${i}` })).statusCode).toBe(201);
    const sixth = await p.req("POST", "reports", { body: "one more" });
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json()).toMatchObject({ error: "You've sent 5 reports this hour; try again later", retryAfter: expect.any(Number) });
    expect(Number(sixth.headers["retry-after"])).toBe(sixth.json().retryAfter);
    expect((await q.req("POST", "reports", { body: "mine" })).statusCode).toBe(201);
    t += 61 * 60 * 1000;
    expect((await p.req("POST", "reports", { body: "next hour" })).statusCode).toBe(201);
  });
});

describe("admin reports", () => {
  it("a site admin lists open reports newest first with the reporter's name (no email) and closes them", async () => {
    const a = await admin();
    const p = await person(app, "Reporter Two");
    const first = (await p.req("POST", "reports", { body: "first thing" })).json();
    t += 1000;
    const second = (await p.req("POST", "reports", { body: "second thing", page: "/browse" })).json();
    const open = await openReports(a);
    const ids = open.map((r) => r.id);
    expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id));
    const view = open.find((r) => r.id === second.id)!;
    expect(view).toEqual({ id: second.id, body: "second thing", page: "/browse", createdAt: second.createdAt, by: { id: p.id, name: "Reporter Two" } });
    expect(JSON.stringify(open)).not.toContain("@example.com");

    const c1 = await a.req("POST", `admin/reports/${first.id.toUpperCase()}/close`);
    expect(c1.statusCode, c1.body).toBe(200);
    expect(c1.json()).toMatchObject({ id: first.id, closedAt: expect.any(String), closedBy: { id: a.id } });
    const c2 = await a.req("POST", `admin/reports/${first.id}/close`);
    expect(c2.json()).toEqual(c1.json());
    const audits = await db.select().from(auditLog).where(eq(auditLog.target, `report:${first.id}`));
    expect(audits.map((r) => r.action).sort()).toEqual(["report.close", "report.create"]);
    expect((await openReports(a)).map((r) => r.id)).not.toContain(first.id);
    expect((await openReports(a, "closed")).map((r) => r.id)).toContain(first.id);
    expect((await openReports(a, "all")).map((r) => r.id)).toEqual(expect.arrayContaining([first.id, second.id]));
    const bad = await a.req("GET", "admin/reports?state=done");
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: "state must be one of: open, closed, all" });
    for (const id of ["00000000-0000-4000-8000-000000000000", "nope"]) {
      const x = await a.req("POST", `admin/reports/${id}/close`);
      expect(x.statusCode).toBe(404);
      expect(x.json()).toEqual({ error: "Report not found" });
    }
  });

  it("a person who isn't a site admin gets 404 for the list and for close", async () => {
    const p = await person(app);
    const id = (await p.req("POST", "reports", { body: "mine" })).json().id;
    for (const [m, u] of [["GET", "admin/reports"], ["POST", `admin/reports/${id}/close`]] as const) {
      const res = await p.req(m, u);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Not found" });
    }
    expect((await db.select().from(reports).where(eq(reports.id, id)))[0].closedAt).toBeNull();
  });
});
