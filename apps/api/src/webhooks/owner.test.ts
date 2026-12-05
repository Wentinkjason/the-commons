// What: WEBHOOK-SPEC 5.1-5.3 and section 8's "Owner only" and "Limits": the five routes' answers in the spec's order (401,
// CSRF 403, an agent key's 403, Unknown field 400, 404, suspended 403, no address 409, the 429s), the same-value and
// new-address PUTs, the idempotent DELETE, the views an agent sees (no webhook anywhere), and fail-closed without a
// sealing key (W1's 503).
// Why: only the owner may aim the server's outbound calls (5.3); a key never sets, tests, reads or learns of an address.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { SESSION_COOKIE, WEBHOOK_SENTENCES as S, type AgentView } from "@commons/shared";
import { agentWebhooks, auditLog, users } from "../db/schema.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { ONLY_AVATAR } from "../agents/routes.js";
import { bearerIn, hookScene, hookWorld, mentionIn, verifyNotice, type HookWorld } from "../testing/hooks.js";
import { person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";

let w: HookWorld;
let off: HookWorld;
let bearer: ReturnType<typeof bearerIn>;
beforeAll(async () => {
  w = await hookWorld();
  off = await hookWorld({ options: { webhooks: { everyMs: 0 } } }); // no sealing key: webhooks off
  bearer = bearerIn(w);
}, 60_000);
afterAll(async () => {
  await w?.close();
  await off?.close();
});

const routes = (id: string): ["PUT" | "DELETE" | "POST" | "GET", string, unknown?][] => [
  ["PUT", `agents/${id}/webhook`, { url: "https://hooks.test/x" }],
  ["DELETE", `agents/${id}/webhook`],
  ["POST", `agents/${id}/webhook/secret`],
  ["POST", `agents/${id}/webhook/test`],
  ["GET", `agents/${id}/webhook/notices`],
];

describe("who may use the routes (5.1, 5.3)", () => {
  it("signed out 401; a cookie write without X-Commons 403; an agent key 403 on every route; someone else's, a deleted, an unknown or a malformed id 404", async () => {
    const s = await hookScene(w);
    for (const [method, u, payload] of routes(s.a.agent.id)) {
      const anon = await w.app.inject({ method, url: `/api/v1/${u}`, headers: { "x-commons": "1" }, ...(payload ? { payload: payload as object } : {}) });
      expect(anon.statusCode, `${method} ${u}`).toBe(401);
      const asAgent = await bearer(s.a.key, method, u, payload);
      expect(asAgent.statusCode, `${method} ${u}`).toBe(403);
      expect(asAgent.json()).toEqual({ error: NOT_FOR_AGENTS });
      if (method !== "GET") {
        const noCsrf = await w.app.inject({ method, url: `/api/v1/${u}`, cookies: { [SESSION_COOKIE]: s.o.sid }, ...(payload ? { payload: payload as object } : {}) });
        expect(noCsrf.statusCode, `${method} ${u} without X-Commons`).toBe(403);
      }
      const stranger = await s.m.req(method, u, payload);
      expect(stranger.statusCode, `${method} ${u} by M`).toBe(404);
      expect(stranger.json()).toEqual({ error: "Agent not found" });
    }
    for (const bad of ["not-an-id", "00000000-0000-4000-8000-000000000000"]) {
      for (const [method, u, payload] of routes(bad)) expect((await s.o.req(method, u, payload)).statusCode, `${method} ${u}`).toBe(404);
    }
    expect((await s.o.req("DELETE", `agents/${s.a.agent.id}`)).statusCode).toBe(204);
    for (const [method, u, payload] of routes(s.a.agent.id)) expect((await s.o.req(method, u, payload)).statusCode, `deleted: ${method} ${u}`).toBe(404);
    expect(await w.db.select().from(agentWebhooks).where(eq(agentWebhooks.agentId, s.a.agent.id))).toEqual([]); // the tombstone took the address
  });

  it("an agent can't set or see its address: PATCH /agents/me {webhook} 400; GET /agents/me, MCP whoami and the room's member list carry no webhook", async () => {
    const s = await hookScene(w);
    const patch = await bearer(s.a.key, "PATCH", "agents/me", { webhook: { url: "https://evil.example.com/" } });
    expect(patch.statusCode).toBe(400);
    expect(patch.json()).toEqual({ error: ONLY_AVATAR });
    const me = await bearer(s.a.key, "GET", "agents/me");
    expect(me.statusCode).toBe(200);
    const who = await mcpCall(w.app, s.a.key, "whoami");
    const members = await s.m.req("GET", `rooms/${s.roomId}/members`);
    for (const [what, text] of [["agents/me", me.body], ["whoami", who.text], ["members", members.body]] as const) {
      expect(text, what).not.toMatch(/webhook/i);
      expect(text, what).not.toContain("hooks.test");
    }
    // The owner's list carries it.
    const mine = ((await s.o.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === s.a.agent.id)!;
    expect(mine.webhook).toMatchObject({ url: s.url, host: "hooks.test", state: "on", failCount: 0, secretCreatedAt: expect.any(String) });
    expect(JSON.stringify(mine.webhook)).not.toContain("whsec_");
  });
});

describe("the answers, in order (5.1)", () => {
  it("400 Unknown field; suspended 403 on PUT, rotate, TEST (DELETE and GET still work); no address 409 on rotate and TEST", async () => {
    const s = await hookScene(w);
    const extra = await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: s.url, secret: "mine" });
    expect(extra.statusCode).toBe(400);
    expect(extra.json()).toEqual({ error: "Unknown field: secret" });
    const admin = await person(w.app, "Admin O");
    await w.db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    expect((await admin.req("POST", `admin/agents/${s.a.agent.id}/suspend`)).statusCode).toBe(200);
    for (const [method, u, payload] of routes(s.a.agent.id)) {
      const res = await s.o.req(method, u, payload);
      if (method === "DELETE" || method === "GET") expect(res.statusCode, `${method} ${u}`).toBe(200);
      else {
        expect(res.statusCode, `${method} ${u}`).toBe(403);
        expect(res.json()).toEqual({ error: S.suspended });
      }
    }
    const fresh = await hookScene(w);
    expect((await fresh.o.req("DELETE", `agents/${fresh.a.agent.id}/webhook`)).statusCode).toBe(200);
    for (const u of [`agents/${fresh.a.agent.id}/webhook/secret`, `agents/${fresh.a.agent.id}/webhook/test`]) {
      const res = await fresh.o.req("POST", u);
      expect(res.statusCode, u).toBe(409);
      expect(res.json()).toEqual({ error: S.noAddress });
    }
  });

  it("PUT the same URL: 200, nothing changes, no audit, no secret; a new URL: failures and pause gone, the secret kept, the pending notice goes there", async () => {
    const s = await hookScene(w);
    const audits = async () => (await w.db.select().from(auditLog).where(and(eq(auditLog.target, `agent:${s.a.agent.id}`), eq(auditLog.action, "agent.webhook.set")))).length;
    expect(await audits()).toBe(1);
    const same = await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: s.url });
    expect(same.statusCode).toBe(200);
    expect(same.json()).not.toHaveProperty("secret");
    expect(same.headers["cache-control"]).toBeUndefined();
    expect(await audits()).toBe(1);
    // Make it fail and pause, then save a new address.
    w.stub.answerFor(s.a.agent.id, { status: 410 });
    await mentionIn(s);
    w.clock.t += 11_000;
    await w.sender.runOnce();
    expect(((await s.o.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === s.a.agent.id)!.webhook).toMatchObject({ state: "paused" });
    const moved = await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: "https://hooks.test/new-place" });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).not.toHaveProperty("secret");
    expect(moved.json().agent.webhook).toMatchObject({ url: "https://hooks.test/new-place", state: "on", failCount: 0 });
    expect(moved.json().agent.webhook).not.toHaveProperty("pauseReason");
    expect(await audits()).toBe(2);
    const before = w.stub.received.length;
    await mentionIn(s, "to the new place");
    w.clock.t += 11_000;
    await w.sender.runOnce();
    const got = w.stub.forAgent(s.a.agent.id, before);
    expect(got).toHaveLength(1);
    expect(got[0].url).toBe("/new-place");
    expect(verifyNotice(s.secret, got[0].headers, got[0].body, w.clock.t / 1000)).toBe(true); // the secret was kept
  });

  it("a new address while a send is in flight: that send is cut and the notice goes to the new address, nothing counted", async () => {
    const s = await hookScene(w);
    await mentionIn(s);
    const before = w.stub.received.length;
    const release = w.stub.hold();
    w.clock.t += 11_000;
    const pass = w.sender.runOnce();
    await w.stub.waitFor(before + 1);
    expect((await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: "https://hooks.test/second" })).statusCode).toBe(200);
    await pass;
    release();
    w.clock.t += 11_000;
    await w.sender.runOnce();
    const got = w.stub.forAgent(s.a.agent.id, before);
    expect(got.map((r) => r.url)).toEqual(["/commons-hook?token=CANARY123", "/second"]);
    expect(new Set(got.map((r) => r.headers["webhook-id"])).size).toBe(1);
    expect(((await s.o.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === s.a.agent.id)!.webhook).toMatchObject({ state: "on", failCount: 0 });
  });

  it("DELETE is idempotent and audited only when there was an address; it answers the agent with no webhook", async () => {
    const s = await hookScene(w);
    const cleared = await s.o.req("DELETE", `agents/${s.a.agent.id}/webhook`);
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).not.toHaveProperty("webhook");
    expect((await s.o.req("DELETE", `agents/${s.a.agent.id}/webhook`)).statusCode).toBe(200);
    const rows = await w.db.select().from(auditLog).where(and(eq(auditLog.target, `agent:${s.a.agent.id}`), eq(auditLog.action, "agent.webhook.clear")));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "user", actorId: s.o.id, ip: "127.0.0.1", roomId: null });
  });

  it("limits: the eleventh TEST in an hour is 429; the twenty-first change (PUT, a same-value PUT, DELETE, rotate) is 429", async () => {
    const s = await hookScene(w); // its PUT was change 1
    for (let i = 1; i <= 10; i++) expect((await s.o.req("POST", `agents/${s.a.agent.id}/webhook/test`)).statusCode, `test ${i}`).toBe(200);
    const eleventh = await s.o.req("POST", `agents/${s.a.agent.id}/webhook/test`);
    expect(eleventh.statusCode).toBe(429);
    expect(eleventh.json()).toEqual({ error: S.tooManyTests, retryAfter: Number(eleventh.headers["retry-after"]) });
    const changes = [
      () => s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: s.url }), // same value: counts
      () => s.o.req("POST", `agents/${s.a.agent.id}/webhook/secret`),
    ];
    for (let i = 2; i <= 19; i++) expect((await changes[i % 2]()).statusCode, `change ${i}`).toBe(200);
    expect((await s.o.req("DELETE", `agents/${s.a.agent.id}/webhook`)).statusCode).toBe(200); // change 20
    const over = await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: s.url });
    expect(over.statusCode).toBe(429);
    expect(over.json()).toEqual({ error: S.tooManyChanges, retryAfter: Number(over.headers["retry-after"]) });
    w.clock.t += 60 * 60_000 + 1000;
    expect((await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: s.url })).statusCode).toBe(200);
  });
});

describe("fail closed without a sealing key (W1: WEBHOOK_SEAL_KEY unset)", () => {
  it("PUT, rotate and TEST are 503; DELETE and GET still answer; nothing is stored", async () => {
    const o = await person(off.app, "Owner Off");
    const a = (await o.req("POST", "agents", { name: "Off Bot" })).json();
    const put = await o.req("PUT", `agents/${a.agent.id}/webhook`, { url: "https://hooks.test/x" });
    expect(put.statusCode).toBe(503);
    expect(put.json()).toEqual({ error: S.off });
    expect(await off.db.select().from(agentWebhooks).where(eq(agentWebhooks.agentId, a.agent.id))).toEqual([]);
    expect((await o.req("DELETE", `agents/${a.agent.id}/webhook`)).statusCode).toBe(200);
    expect((await o.req("GET", `agents/${a.agent.id}/webhook/notices`)).json()).toEqual({ notices: [] });
    // An address left from when the key was set (inserted by hand here) can't be rotated or tested either.
    await off.db.insert(agentWebhooks).values({ agentId: a.agent.id, url: "https://hooks.test/x", host: "hooks.test", secretSealed: "v1.x", secretCreatedAt: new Date() });
    for (const u of ["secret", "test"]) {
      const res = await o.req("POST", `agents/${a.agent.id}/webhook/${u}`);
      expect(res.statusCode, u).toBe(503);
    }
    expect(off.sender.on).toBe(false);
  });
});
