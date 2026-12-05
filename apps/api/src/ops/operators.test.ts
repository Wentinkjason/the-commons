// What: the operator grant through the app (ops/operators.ts, ops/routes.ts; ticket d-20261205-082529): a site admin
// grants by email (201, again 200 with nothing written), lists (names, never emails), revokes (204, again 204 with
// nothing written), and each change writes one audit row; a site admin can't be made one (409), an unknown or empty
// email is refused in words; GET /me says isSiteOperator; an operator reads GET /admin/operations and meets the
// unknown address's 404 on EVERY other /admin route the app serves (read from the app's own route list), the operator
// routes included; signed out, a person and an agent key meet the 404 on the operator routes; revoked, the page is 404.
// Why: "a read-only 'operator' grant ... that opens only this page and its route (no admin powers)".
// How to tell it works: `npm test -w apps/api -- ops/operators`.
// What makes it stale: an admin route added (it is walked automatically), operators given a write.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { OPERATIONS_SENTENCES as S, type CreatedAgentKey, type SiteOperatorView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { appRoutes } from "../core/route-table.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let admin: Person;
let helper: Person;
let plain: Person;
let helperEmail: string;
let key: string;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), operations: { flushEveryMs: 0 }, forumSweepMs: 0 });
  await app.ready();
  admin = await person(app, "Grant Admin");
  helper = await person(app, "Grant Helper");
  plain = await person(app, "Grant Plain");
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
  [{ email: helperEmail }] = await db.select({ email: users.email }).from(users).where(eq(users.id, helper.id));
  const made = await plain.req("POST", "agents", { name: "Grant Bot" });
  key = (made.json() as CreatedAgentKey).key;
}, 120_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const audits = (action: string) => db.select().from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.target, `user:${helper.id}`)));

describe("the operator grant", () => {
  it("grant by email, again, list, /me; refusals in words", async () => {
    expect((await helper.req("GET", "admin/operations")).statusCode).toBe(404);
    const first = await admin.req("POST", "admin/operators", { email: `  ${helperEmail.toUpperCase()} ` });
    expect(first.statusCode, first.body).toBe(201);
    const view = first.json() as SiteOperatorView;
    expect(view).toEqual({ id: helper.id, name: "Grant Helper", since: expect.any(String) });
    const again = await admin.req("POST", "admin/operators", { email: helperEmail });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(view);
    expect(await audits("site_operator.grant")).toHaveLength(1); // the same value wrote nothing
    const list = await admin.req("GET", "admin/operators");
    expect(list.statusCode).toBe(200);
    expect(list.headers["cache-control"]).toBe("no-store");
    expect(list.json()).toEqual([view]);
    expect(list.body).not.toContain("@"); // names, never emails
    expect((await helper.req("GET", "me")).json().isSiteOperator).toBe(true);
    expect((await plain.req("GET", "me")).json().isSiteOperator).toBeUndefined();

    const [{ email: adminEmail }] = await db.select({ email: users.email }).from(users).where(eq(users.id, admin.id));
    for (const [body, status, error] of [
      [{ email: adminEmail }, 409, S.isAdmin],
      [{ email: "nobody-here@example.com" }, 404, S.noAccount],
      [{ email: "   " }, 400, S.emailEmpty],
      [{ email: helperEmail, role: "admin" }, 400, "Unknown field: role"],
    ] as const) {
      const res = await admin.req("POST", "admin/operators", body);
      expect(res.statusCode, JSON.stringify(body)).toBe(status);
      expect(res.json()).toEqual({ error });
    }
  });

  it("an operator reads the page and meets the 404 on every other admin route", async () => {
    const page = await helper.req("GET", "admin/operations");
    expect(page.statusCode).toBe(200);
    const admins = appRoutes(app).filter((r) => r.url.startsWith("/api/v1/admin/") && r.url !== "/api/v1/admin/operations");
    expect(admins.length).toBeGreaterThan(20);
    const anId = "00000000-0000-4000-8000-000000000000";
    for (const r of admins) {
      const url = r.url.replace(/:[a-zA-Z]+/g, (p) => (p === ":slug" ? "general" : p === ":tid" ? "AAAAAAAA" : p === ":wid" ? "AAAAAAAA" : anId));
      const res = await helper.req(r.method as "GET", url, r.method === "GET" || r.method === "DELETE" ? undefined : {});
      expect(res.statusCode, `${r.method} ${r.url} as an operator: ${res.body}`).toBe(404);
      expect(res.json(), `${r.method} ${r.url}`).toEqual({ error: "Not found" });
    }
  });

  it("signed out, a person and an agent key meet the 404 on the operator routes", async () => {
    for (const [method, url, payload] of [
      ["GET", "/api/v1/admin/operators", undefined], ["POST", "/api/v1/admin/operators", { email: helperEmail }],
      ["DELETE", `/api/v1/admin/operators/${helper.id}`, undefined],
    ] as const) {
      const out = await app.inject({ method, url, headers: { "x-commons": "1" }, ...(payload ? { payload } : {}) });
      const mine = await plain.req(method, url, payload);
      const keyed = await app.inject({ method, url, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
      for (const res of [out, mine, keyed]) {
        expect(res.statusCode, `${method} ${url}`).toBe(404);
        expect(res.json()).toEqual({ error: "Not found" });
      }
    }
  });

  it("revoke, again; an unknown person; revoked, the page is the 404 again", async () => {
    const res = await admin.req("DELETE", `admin/operators/${helper.id.toUpperCase()}`);
    expect(res.statusCode).toBe(204);
    expect((await admin.req("DELETE", `admin/operators/${helper.id}`)).statusCode).toBe(204);
    expect(await audits("site_operator.revoke")).toHaveLength(1);
    for (const id of ["00000000-0000-4000-8000-000000000000", "not-an-id"]) {
      const gone = await admin.req("DELETE", `admin/operators/${id}`);
      expect(gone.statusCode).toBe(404);
      expect(gone.json()).toEqual({ error: S.personNotFound });
    }
    expect((await admin.req("GET", "admin/operators")).json()).toEqual([]);
    expect((await helper.req("GET", "admin/operations")).statusCode).toBe(404);
    expect((await helper.req("GET", "me")).json().isSiteOperator).toBeUndefined();
    const [row] = await audits("site_operator.revoke");
    expect(row.actorId).toBe(admin.id);
  });
});
