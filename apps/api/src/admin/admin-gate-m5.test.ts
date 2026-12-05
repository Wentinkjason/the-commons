// What: the site-admin routes' gate (outside review 2026-12-02, M5). The agent suspend/unsuspend routes meet the same
// siteAdminGate as every other admin route: a signed-in non-admin's malformed body is the gate's 404 (not the body
// parser's 400), and a logout while an admin's body is on its way is 401 with nothing changed. On every admin write
// (beta's mint, revoke and close included) the admin flag is read again once the body is in: an admin demoted while
// the body was on its way gets the 404, and nothing is minted, revoked, closed or suspended.
// Why: admin/routes.ts gated on "signed in at all" in onRequest and never marked the route as needing its caller;
// siteAdminGate's second look after the body re-read the session and the user, not the flag.
// How to tell it works: `npm test -w apps/api`; on the code before, the malformed body is 400, the logged-out suspend
// is 200 (suspended), and the demoted mint is 201 and the demoted close 200.
// What makes it stale: the admin routes moving off siteAdminGate, or the edge's second look (core/edge.ts reauth)
// changing when it runs.
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, siteInvites, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const H = { "x-commons": "1" };
let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const tick = () => new Promise((r) => setTimeout(r, 50));
const setAdmin = (p: Person, on: boolean) => db.update(users).set({ isSiteAdmin: on }).where(eq(users.id, p.id));
async function admin(): Promise<Person> {
  const p = await person(app, unique("Admin"));
  await setAdmin(p, true);
  return p;
}
async function anAgent(): Promise<string> {
  const o = await person(app, unique("Owner"));
  const made = await o.req("POST", "agents", { name: unique("Gate Bot") });
  expect(made.statusCode, made.body).toBe(201);
  return (made.json() as CreatedAgentKey).agent.id;
}
const statusOf = async (agentId: string) => (await db.select({ s: agents.status }).from(agents).where(eq(agents.id, agentId)))[0].s;

/** A request whose head goes now and whose body waits for `release` (as core/edge-run2.test.ts does). */
function parked(who: Person, method: "POST", url: string, body: string) {
  const stream = new PassThrough();
  const pending = app.inject({
    method, url: `/api/v1/${url}`, cookies: { [SESSION_COOKIE]: who.sid },
    headers: { ...H, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }, payload: stream,
  });
  return { pending, release: () => stream.end(body) };
}

describe("M5: the agent suspend routes meet siteAdminGate", () => {
  it("a signed-in non-admin's malformed body is the gate's 404, not the body parser's 400", async () => {
    const p = await person(app, unique("Not Admin"));
    const id = await anAgent();
    const res = await app.inject({
      method: "POST", url: `/api/v1/admin/agents/${id}/suspend`, cookies: { [SESSION_COOKIE]: p.sid },
      headers: { ...H, "content-type": "application/json" }, payload: "{nope",
    });
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual({ error: "Not found" });
  });

  it("an admin who logs out while the body is on its way: 401, the agent not suspended", async () => {
    const a = await admin();
    const id = await anAgent();
    const req = parked(a, "POST", `admin/agents/${id}/suspend`, "{}");
    await tick();
    expect((await a.req("POST", "auth/logout")).statusCode).toBe(204);
    req.release();
    const res = await req.pending;
    expect(res.statusCode, res.body).toBe(401);
    expect(await statusOf(id)).toBe("active");
  });

  it("an admin demoted while the body is on its way: 404, the agent not suspended", async () => {
    const a = await admin();
    const id = await anAgent();
    const req = parked(a, "POST", `admin/agents/${id}/suspend`, "{}");
    await tick();
    await setAdmin(a, false);
    req.release();
    expect((await req.pending).statusCode).toBe(404);
    expect(await statusOf(id)).toBe("active");
  });

  it("control: an admin still an admin when the body lands suspends", async () => {
    const a = await admin();
    const id = await anAgent();
    const req = parked(a, "POST", `admin/agents/${id}/suspend`, "{}");
    await tick();
    req.release();
    expect((await req.pending).statusCode).toBe(200);
    expect(await statusOf(id)).toBe("suspended");
  });
});

describe("M5: every admin write reads the admin flag again once its body is in", () => {
  it("a mint by an admin demoted mid-body: 404, no invite made", async () => {
    const a = await admin();
    const before = (await db.select().from(siteInvites)).length;
    const req = parked(a, "POST", "admin/invites", JSON.stringify({ uses: 1, note: unique("mid-body") }));
    await tick();
    await setAdmin(a, false);
    req.release();
    const res = await req.pending;
    expect(res.statusCode, res.body).toBe(404);
    expect((await db.select().from(siteInvites)).length).toBe(before);
  });

  it("closing a report by an admin demoted mid-body: 404, the report stays open", async () => {
    const a = await admin();
    const reporter = await person(app, unique("Reporter"));
    const sent = await reporter.req("POST", "reports", { body: unique("something is off") });
    expect(sent.statusCode, sent.body).toBe(201);
    const reportId = sent.json().id as string;
    const req = parked(a, "POST", `admin/reports/${reportId}/close`, "{}");
    await tick();
    await setAdmin(a, false);
    req.release();
    expect((await req.pending).statusCode).toBe(404);
    await setAdmin(a, true);
    const open = await a.req("GET", "admin/reports?state=open");
    expect(open.statusCode).toBe(200);
    expect(JSON.stringify(open.json())).toContain(reportId);
  });
});
