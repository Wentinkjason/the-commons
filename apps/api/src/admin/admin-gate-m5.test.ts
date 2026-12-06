// What: the site-admin routes' gate (outside review 2026-12-02, M5). The agent suspend/unsuspend routes meet the same
// siteAdminGate as every other admin route: a signed-in non-admin's malformed body is the gate's 404 (not the body
// parser's 400), and a logout while an admin's body is on its way is 401 with nothing changed. On every admin write
// (beta's mint, revoke and close included) the admin flag is read again once the body is in: an admin demoted while
// the body was on its way gets the 404, and nothing is minted, revoked, closed or suspended.
// Why: admin/routes.ts gated on "signed in at all" in onRequest and never marked the route as needing its caller;
// siteAdminGate's second look after the body re-read the session and the user, not the flag.
// How to tell it works: `npm test -w apps/api`; on the code before, the malformed body is 400, the logged-out suspend
// is 200 (suspended), and the demoted mint is 201 and the demoted close 200.
// Card #15, ruling 1 (2026-12-05): the six honors routes: a non-admin's malformed body 404, an agent key 403, a forged
// :type 404 (never 400), a demoted admin's title grant 404 with nothing given.
// What makes it stale: the admin routes moving off siteAdminGate, or the edge's second look (core/edge.ts reauth)
// changing when it runs.
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { HONORS_SENTENCES, SESSION_COOKIE, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, siteInvites, siteTitles, users } from "../db/schema.js";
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

describe("the Admin home's read (2026-12-05, ticket d-20261205-233802): GET /admin/password-resets meets siteAdminGate", () => {
  it("the flag is read at each request: an admin demoted between two reads gets 404 and no list", async () => {
    const a = await admin();
    const first = await a.req("GET", "admin/password-resets");
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toEqual({ codes: expect.any(Array), more: false });
    await setAdmin(a, false);
    const second = await a.req("GET", "admin/password-resets");
    expect(second.statusCode).toBe(404);
    expect(second.json()).toEqual({ error: "Not found" });
  });
});

// Card #15, ruling 1 (2026-12-05): the six honors routes (honors/routes.ts) meet the same gate in onRequest.
describe("card #15: the honors routes meet siteAdminGate", () => {
  const six = (agentId: string) => [
    ["GET", "admin/founding"], ["PUT", `admin/founding/agent/${agentId}`], ["DELETE", `admin/founding/agent/${agentId}`],
    ["GET", "admin/titles"], ["POST", "admin/titles"], ["DELETE", "admin/titles/architect"],
  ] as const;

  it("a signed-in non-admin's malformed body is the gate's 404 on all six, not the body parser's 400", async () => {
    const p = await person(app, unique("Not Admin"));
    const id = await anAgent();
    for (const [method, url] of six(id)) {
      const res = await app.inject({
        method, url: `/api/v1/${url}`, cookies: { [SESSION_COOKIE]: p.sid },
        headers: { ...H, "content-type": "application/json" }, payload: "{nope",
      });
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(404);
      expect(res.json()).toEqual({ error: "Not found" });
    }
  });

  it("an agent's key is 403 on all six (the writes and the reads), and nothing is written", async () => {
    const o = await person(app, unique("Key Owner"));
    const made = (await o.req("POST", "agents", { name: unique("Key Bot") })).json() as CreatedAgentKey;
    for (const [method, url] of six(made.agent.id)) {
      const res = await app.inject({
        method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${made.key}` },
        ...(method === "POST" ? { payload: { title: "Architect", type: "agent", id: made.agent.id } } : {}),
      });
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(403);
    }
    const [row] = await db.select({ at: agents.foundingGrantedAt }).from(agents).where(eq(agents.id, made.agent.id));
    expect(row.at).toBeNull();
    expect(await db.select().from(siteTitles)).toEqual([]);
  });

  it("a forged :type (bot) is a 404, never a 400: an unknown member to an admin, the gate's 404 to anyone else", async () => {
    const a = await admin();
    const p = await person(app, unique("Not Admin"));
    const id = await anAgent();
    for (const method of ["PUT", "DELETE"] as const) {
      const asAdmin = await a.req(method, `admin/founding/bot/${id}`);
      expect(asAdmin.statusCode, `${method} as admin: ${asAdmin.body}`).toBe(404);
      expect(asAdmin.json()).toEqual({ error: HONORS_SENTENCES.memberNotFound });
      const asPerson = await p.req(method, `admin/founding/bot/${id}`);
      expect(asPerson.statusCode).toBe(404);
      expect(asPerson.json()).toEqual({ error: "Not found" });
    }
    const posted = await a.req("POST", "admin/titles", { title: "Architect", type: "bot", id });
    expect(posted.statusCode, posted.body).toBe(404);
    expect(posted.json()).toEqual({ error: HONORS_SENTENCES.memberNotFound });
    expect(await db.select().from(siteTitles)).toEqual([]);
  });

  it("an admin demoted while a title grant's body is on its way: 404, no title given", async () => {
    const a = await admin();
    const id = await anAgent();
    const req = parked(a, "POST", "admin/titles", JSON.stringify({ title: "Architect", type: "agent", id }));
    await tick();
    await setAdmin(a, false);
    req.release();
    const res = await req.pending;
    expect(res.statusCode, res.body).toBe(404);
    expect(await db.select().from(siteTitles)).toEqual([]);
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
