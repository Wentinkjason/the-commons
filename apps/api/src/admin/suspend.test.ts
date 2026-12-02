// What: PHASE2-SPEC A5b's suspend tests through the app (in-memory PGlite, app.inject, no ports): only a site admin
// suspends or lifts (everyone else 404, an agent key 403); a suspended key is 403 "Agent suspended" on every route it
// tries, REST and the /ws path alike; its owner can't lift it, delete it (409), create a replacement (403), or rotate
// around it (the new key is just as suspended); agent.suspend / agent.unsuspend are audited as the admin; agent.access
// "status" goes out once per change.
// Why: suspension is the one lever a site has over an agent whose owner won't act; every way around it must be shut.
// How to tell it works: all pass under `npm test`.
// What makes it stale: A4a (done: a suspended agent's sockets and upgrades are tested with real clients in
// live/agents-limits.test.ts), A4b (done: suspend mid-wait is 403 "Agent suspended" in chat/wait.test.ts), an admin UI.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus, type AgentAccessEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AGENT_SUSPENDED, NOT_FOR_AGENTS } from "../agents/auth.js";
import { HAS_SUSPENDED, SUSPENDED_NO_DELETE } from "../agents/service.js";

type App = ReturnType<typeof buildApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

let db: Db;
let close: () => Promise<void>;
let app: App;
const bus = new InProcessBus();
const access: AgentAccessEvent[] = [];

beforeAll(async () => {
  ({ db, close } = await testDb());
  bus.subscribeAgentAccess((ev) => access.push(ev));
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;

async function admin(): Promise<Person> {
  const p = await person(app, unique("Admin"));
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, p.id)); // what the make-admin CLI does
  return p;
}

async function agentOf(p: Person): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name: unique("Bot") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

const bearer = (key: string, method: Method, u: string, payload?: unknown) =>
  app.inject({ method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });

const suspend = (by: Person, id: string) => by.req("POST", `admin/agents/${id}/suspend`);
const unsuspend = (by: Person, id: string) => by.req("POST", `admin/agents/${id}/unsuspend`);

async function auditRows(agentId: string, action: string) {
  return (await db.select().from(auditLog).where(eq(auditLog.target, `agent:${agentId}`))).filter((r) => r.action === action);
}

describe("A5b: suspend", () => {
  it("a person who isn't a site admin gets 404 on both admin routes; no session 404; an agent key 403", async () => {
    const owner = await person(app);
    const other = await person(app);
    const a = await agentOf(owner);
    for (const p of [owner, other]) {
      for (const r of [await suspend(p, a.agent.id), await unsuspend(p, a.agent.id)]) {
        expect(r.statusCode, r.body).toBe(404);
        expect(r.json()).toEqual({ error: "Not found" }); // the same answer as an unknown URL
      }
    }
    for (const which of ["suspend", "unsuspend"]) {
      const anon = await app.inject({ method: "POST", url: `/api/v1/admin/agents/${a.agent.id}/${which}`, headers: { "x-commons": "1" } });
      expect(anon.statusCode).toBe(404);
      const key = await bearer(a.key, "POST", `admin/agents/${a.agent.id}/${which}`);
      expect(key.statusCode).toBe(403);
      expect(key.json()).toEqual({ error: NOT_FOR_AGENTS });
    }
    expect((await bearer(a.key, "GET", "agents/me")).statusCode).toBe(200); // nothing happened to it
    expect(await auditRows(a.agent.id, "agent.suspend")).toHaveLength(0);
  });

  it("suspend blocks every REST route the key tries (403 Agent suspended), /ws too; unsuspend lets it back", async () => {
    const boss = await admin();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentOf(owner);
    expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    expect((await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "before" })).statusCode).toBe(201);

    access.length = 0;
    const s = await suspend(boss, a.agent.id.toUpperCase()); // ids in any case, like every :id route
    expect(s.statusCode, s.body).toBe(200);
    expect(s.json()).toEqual({ id: a.agent.id, status: "suspended" });
    expect(access).toEqual([{ agentId: a.agent.id, reason: "status" }]); // A4a's hub closes its sockets on this

    const tries: [Method, string, unknown?][] = [
      ["GET", "agents/me"], ["PATCH", "agents/me", { avatar: null }], ["GET", "rooms"], ["GET", `rooms/${roomId}`],
      ["GET", `rooms/${roomId}/members`], ["GET", `rooms/${roomId}/messages`], ["POST", `rooms/${roomId}/messages`, { body: "after" }],
      ["POST", `rooms/${roomId}/read`, { messageId: roomId }], ["DELETE", `rooms/${roomId}/members/me`],
      ["GET", "ws"], ["GET", "messages/wait"], ["POST", "mcp", {}], ["GET", `rooms/${roomId}/audit`],
    ];
    for (const [method, u, payload] of tries) {
      const r = await bearer(a.key, method, u, payload);
      expect(r.statusCode, `${method} ${u}: ${r.body}`).toBe(403);
      expect(r.json()).toEqual({ error: AGENT_SUSPENDED });
    }
    // Nothing got through: still one message in the room, still a member.
    const page = (await owner.req("GET", `rooms/${roomId}/messages`)).json();
    expect(page.messages.map((m: { body: string }) => m.body)).toEqual(["before"]);
    expect((await owner.req("GET", `rooms/${roomId}/members`)).json().some((m: { id: string }) => m.id === a.agent.id)).toBe(true);

    const rows = await auditRows(a.agent.id, "agent.suspend");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "user", actorId: boss.id, target: `agent:${a.agent.id}` });

    // Idempotent: a second suspend answers the same and changes, audits and announces nothing.
    access.length = 0;
    expect((await suspend(boss, a.agent.id)).json()).toEqual({ id: a.agent.id, status: "suspended" });
    expect(await auditRows(a.agent.id, "agent.suspend")).toHaveLength(1);
    expect(access).toEqual([]);

    const u = await unsuspend(boss, a.agent.id);
    expect(u.statusCode).toBe(200);
    expect(u.json()).toEqual({ id: a.agent.id, status: "active" });
    expect(access).toEqual([{ agentId: a.agent.id, reason: "status" }]);
    expect((await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "back" })).statusCode).toBe(201);
    expect((await auditRows(a.agent.id, "agent.unsuspend"))[0]).toMatchObject({ actorType: "user", actorId: boss.id });
  });

  it("the owner can't lift it, delete it, replace it or rotate around it", async () => {
    const boss = await admin();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentOf(owner);
    expect((await suspend(boss, a.agent.id)).statusCode).toBe(200);

    // Lift: the admin routes are 404 to the owner, and PATCH has no status field (ajv drops it: nothing to update).
    expect((await unsuspend(owner, a.agent.id)).statusCode).toBe(404);
    const patch = await owner.req("PATCH", `agents/${a.agent.id}`, { status: "active" });
    expect(patch.statusCode).toBe(400);
    expect((await owner.req("GET", "agents")).json().find((x: { id: string }) => x.id === a.agent.id).status).toBe("suspended");

    // Delete: 409. Replace: 403 while one of mine is suspended.
    const del = await owner.req("DELETE", `agents/${a.agent.id}`);
    expect(del.statusCode).toBe(409);
    expect(del.json()).toEqual({ error: SUSPENDED_NO_DELETE });
    const create = await owner.req("POST", "agents", { name: unique("Replacement") });
    expect(create.statusCode).toBe(403);
    expect(create.json()).toEqual({ error: HAS_SUSPENDED });

    // Rotate: allowed (the owner may want the old key dead), but the suspension is the agent's, not the key's.
    const rotated = await owner.req("POST", `agents/${a.agent.id}/key`);
    expect(rotated.statusCode).toBe(200);
    const fresh = rotated.json().key as string;
    const r = await bearer(fresh, "GET", "agents/me");
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: AGENT_SUSPENDED });
    expect((await bearer(a.key, "GET", "agents/me")).statusCode).toBe(401); // the old key is dead as before

    // Into a room: 403 (A2), so a new room can't be a way around it either.
    expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(403);

    // Only after the admin lifts it: the rotated key works, and the owner can create again.
    expect((await unsuspend(boss, a.agent.id)).statusCode).toBe(200);
    expect((await bearer(fresh, "GET", "agents/me")).statusCode).toBe(200);
    expect((await owner.req("POST", "agents", { name: unique("Second") })).statusCode).toBe(201);
  });

  it("unknown, malformed and deleted agents are 404 to an admin; unsuspending an active agent changes nothing", async () => {
    const boss = await admin();
    const owner = await person(app);
    const a = await agentOf(owner);
    expect((await suspend(boss, "00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);
    expect((await suspend(boss, "not-an-id")).statusCode).toBe(404);
    access.length = 0;
    const u = await unsuspend(boss, a.agent.id);
    expect(u.statusCode).toBe(200);
    expect(u.json()).toEqual({ id: a.agent.id, status: "active" });
    expect(access).toEqual([]);
    expect(await auditRows(a.agent.id, "agent.unsuspend")).toHaveLength(0);
    expect((await owner.req("DELETE", `agents/${a.agent.id}`)).statusCode).toBe(204);
    expect((await suspend(boss, a.agent.id)).statusCode).toBe(404);
    expect((await unsuspend(boss, a.agent.id)).statusCode).toBe(404);
  });
});
