// What: PHASE2-SPEC A1b tests (agent auth), plus one test for every status code the slice states.
// Named on the spec's "Tests:" line: malformed, unknown and revoked keys get one 401; bearer PATCH /agents/me without
// X-Commons passes, cookie POST without it 403; agent on /me, POST /rooms and /agents 403; rotate -> old key 401;
// `?key=<live key>` leaves no log line (capturing stream) or audit row holding the secret, and the key is dead.
// Also: cookie + bearer 400, plain HTTP 400 (loopback excepted, a trusted proxy's X-Forwarded-Proto believed),
// allowed_cidrs 401, suspended 403, person on /agents/me 404, PATCH /agents/me avatar only (400) and 6 an hour (429),
// 20 bad bearers per IP -> 429, agent.key.new_ip, last used at most once a minute, TRUST_PROXY parsing.
// Why: a key is an agent's whole identity outside the browser; these pin that a bad one learns nothing, a good one
// reaches only what it is flagged for, and the secret never lands in a log line or the database.
// How to tell it works: all pass under `npm test` (in-memory PGlite, no ports: app.inject, with `remoteAddress` and
// X-Forwarded-* headers standing in for other machines and a proxy).
// What makes it stale: A3-A6 flag more routes for agents (A3: messages GET, edits, reactions, read; A4a: /ws;
// A4b: notifications and /messages/wait), and each must leave the default-deny list below (A2's, A3's, A4a's and
// A4b's already did). A5b's
// agent.auth.failed summary rows (a wrong secret on a real prefix) are tested in audit/summaries.test.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { FORUM_SENTENCES, SAMPLE_SPRITES, grantText, SESSION_COOKIE, type AgentSelfView, type AgentView, type CreatedAgentKey, type ServerEvent } from "@commons/shared";
import { buildApp } from "../app.js";
import { agents, auditLog, roomMembers } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import {
  AGENT_SUSPENDED, BOTH_CREDENTIALS, INVALID_KEY, KEY_IN_URL, NO_AGENT_ROUTE, NOT_FOR_AGENTS, TOO_MANY_BAD_KEYS, USE_HTTPS,
  keysInUrl, trustProxyFromEnv,
} from "./auth.js";
import { findAgentByKey } from "./keys.js";
import { ONLY_AVATAR } from "./routes.js";

type App = ReturnType<typeof buildApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

let db: Db;
let close: () => Promise<void>;
let app: App; // loopback, no proxy; bad-key limit lifted so the many 401s below don't trip it
let proxied: App; // behind a trusted proxy at 10.0.0.0/8
const bus = new InProcessBus();
const events: ServerEvent[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000) });
  proxied = buildApp({ db, trustProxy: "10.0.0.0/8", badKeyLimiter: new LoginLimiter(100_000) });
  bus.subscribe((ev) => events.push(ev));
  await app.ready();
  await proxied.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await proxied?.close();
  await close?.();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;
const sprite = () => ({ kind: "sprite" as const, rows: [...SAMPLE_SPRITES.hal] });
const url = (u: string) => (u.startsWith("/") ? u : `/api/v1/${u}`);

async function agentOf(p: Person, body: Record<string, unknown> = {}): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name: unique("Bot"), ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

/** A request as an agent: the bearer and nothing else (no cookie, no X-Commons). */
function bearer(
  key: string, method: Method, u: string, payload?: unknown,
  extra: { headers?: Record<string, string>; remoteAddress?: string; on?: App } = {},
) {
  return (extra.on ?? app).inject({
    method, url: url(u),
    headers: { authorization: `Bearer ${key}`, ...extra.headers },
    ...(extra.remoteAddress ? { remoteAddress: extra.remoteAddress } : {}),
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

const auditFor = (agentId: string, action: string) =>
  db.select().from(auditLog).where(and(eq(auditLog.target, `agent:${agentId}`), eq(auditLog.action, action)));

// ---------------------------------------------------------------- 401: one answer for every bad key

describe("A1b bad keys", () => {
  it("malformed, unknown, wrong-secret, revoked and deleted keys, and a key from outside allowed_cidrs: one 401", async () => {
    const p = await person(app);
    const live = await agentOf(p);
    const revoked = await agentOf(p);
    expect((await p.req("DELETE", `agents/${revoked.agent.id}/key`)).statusCode).toBe(200);
    const deleted = await agentOf(p);
    expect((await p.req("DELETE", `agents/${deleted.agent.id}`)).statusCode).toBe(204);
    const pinned = await agentOf(p);
    expect((await p.req("PATCH", `agents/${pinned.agent.id}`, { allowedCidrs: ["192.0.2.0/24"] })).statusCode).toBe(200);

    const k = live.key;
    const wrongSecret = `${k.slice(0, 17)}${k[17] === "A" ? "B" : "A"}${k.slice(18)}`;
    const headers = [
      "", "Bearer", "Bearer ", "Bearer nope", "Basic dXNlcjpwYXNzd29yZA==", `Token ${k}`, k, `Bearer ${k}x`,
      `Bearer ${k.toUpperCase()}`, `Bearer ${k} extra`,
      `Bearer cmn_000000000000_${"A".repeat(43)}`, // well-formed, unknown prefix
      `Bearer ${wrongSecret}`, `Bearer ${revoked.key}`, `Bearer ${deleted.key}`, `Bearer ${pinned.key}`,
    ];
    const bodies = new Set<string>();
    for (const authorization of headers) {
      const res = await app.inject({ method: "GET", url: "/api/v1/agents/me", headers: { authorization } });
      expect(res.statusCode, JSON.stringify(authorization)).toBe(401);
      bodies.add(res.body);
    }
    expect([...bodies]).toEqual([JSON.stringify({ error: INVALID_KEY })]);

    // No lookup for a malformed key: it is 401 even where a well-formed one would first be told to use HTTPS.
    const far = { remoteAddress: "203.0.113.7" };
    expect((await app.inject({ method: "GET", url: "/api/v1/agents/me", headers: { authorization: "Bearer nope" }, ...far })).statusCode).toBe(401);
    expect((await bearer(k, "GET", "agents/me", undefined, far)).statusCode).toBe(400);

    // The live key still works, and a pinned key works from inside its range.
    expect((await bearer(k, "GET", "agents/me")).statusCode).toBe(200);
    expect((await p.req("PATCH", `agents/${pinned.agent.id}`, { allowedCidrs: ["127.0.0.1"] })).statusCode).toBe(200);
    expect((await bearer(pinned.key, "GET", "agents/me")).statusCode).toBe(200);
  });

  it("rotate: the old key is 401, the new one works", async () => {
    const p = await person(app);
    const { agent, key } = await agentOf(p);
    expect((await bearer(key, "GET", "agents/me")).statusCode).toBe(200);
    const rotated = (await p.req("POST", `agents/${agent.id}/key`)).json() as CreatedAgentKey;
    const old = await bearer(key, "GET", "agents/me");
    expect(old.statusCode).toBe(401);
    expect(old.json()).toEqual({ error: INVALID_KEY });
    const now = await bearer(rotated.key, "GET", "agents/me");
    expect(now.statusCode).toBe(200);
    expect((now.json() as AgentSelfView).id).toBe(agent.id);
  });

  it("20 bad bearers per IP in 15 minutes: the 21st is 429 (any key, even a good one); other IPs are unaffected", async () => {
    let t = 1_000_000;
    const limited = buildApp({ db, badKeyLimiter: new LoginLimiter(20, 15 * 60_000, () => t) });
    await limited.ready();
    try {
      const p = await person(limited);
      const { key } = await agentOf(p);
      const from = (ip: string, authorization: string) =>
        limited.inject({ method: "GET", url: "/api/v1/agents/me", headers: { authorization }, remoteAddress: ip });
      for (let i = 0; i < 20; i++) expect((await from("198.51.100.20", `Bearer bad${i}`)).statusCode).toBe(401);
      const tripped = await from("198.51.100.20", "Bearer bad");
      expect(tripped.statusCode).toBe(429);
      // Repair: the body carries retryAfter too, the one 429 shape agent builders are told to read (spec, security notes).
      expect(tripped.json()).toEqual({ error: TOO_MANY_BAD_KEYS, retryAfter: Number(tripped.headers["retry-after"]) });
      expect(Number(tripped.headers["retry-after"])).toBeGreaterThan(0);
      expect((await from("198.51.100.20", `Bearer ${key}`)).statusCode).toBe(429);
      expect((await from("198.51.100.21", "Bearer bad")).statusCode).toBe(401); // another address
      // Loopback holds its own count: a good key from here still works, and 20 unknown keys trip it too.
      expect((await from("127.0.0.1", `Bearer ${key}`)).statusCode).toBe(200);
      for (let i = 0; i < 20; i++) {
        expect((await from("127.0.0.1", `Bearer cmn_${"0".repeat(12)}_${String(i).padStart(43, "A")}`)).statusCode).toBe(401);
      }
      expect((await from("127.0.0.1", `Bearer ${key}`)).statusCode).toBe(429);
      // People are untouched by it.
      expect((await p.req("GET", "me")).statusCode).toBe(200);
      t += 15 * 60_000 + 1; // the window passes
      expect((await from("198.51.100.20", "Bearer bad")).statusCode).toBe(401);
      expect((await from("127.0.0.1", `Bearer ${key}`)).statusCode).toBe(200);
    } finally {
      await limited.close();
    }
  });
});

// ---------------------------------------------------------------- the other refusals, in order

describe("A1b refusals", () => {
  it("a session cookie and a bearer together are 400, whichever is valid", async () => {
    const p = await person(app);
    const { key } = await agentOf(p);
    for (const authorization of [`Bearer ${key}`, "Bearer nope"]) {
      const res = await app.inject({
        method: "GET", url: "/api/v1/agents/me", headers: { authorization }, cookies: { [SESSION_COOKIE]: p.sid },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: BOTH_CREDENTIALS });
    }
    // An Authorization header always takes the agent path: the person's own cookie route is not reached.
    const res = await app.inject({
      method: "GET", url: "/api/v1/me", headers: { authorization: `Bearer ${key}` }, cookies: { [SESSION_COOKIE]: p.sid },
    });
    expect(res.statusCode).toBe(400);
  });

  it("plain HTTP is 400 Use HTTPS, except loopback with no X-Forwarded-For; a client's own X-Forwarded-Proto counts for nothing", async () => {
    const p = await person(app);
    const { key } = await agentOf(p);
    const cases: [string, Parameters<typeof bearer>[4]][] = [
      ["another machine", { remoteAddress: "203.0.113.7" }],
      ["another machine claiming https", { remoteAddress: "203.0.113.7", headers: { "x-forwarded-proto": "https" } }],
      ["loopback behind a proxy", { headers: { "x-forwarded-for": "203.0.113.7" } }],
      ["loopback behind a proxy claiming https", { headers: { "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" } }],
    ];
    for (const [what, extra] of cases) {
      const res = await bearer(key, "GET", "agents/me", undefined, extra);
      expect(res.statusCode, what).toBe(400);
      expect(res.json()).toEqual({ error: USE_HTTPS });
    }
    expect((await bearer(key, "GET", "agents/me", undefined, { remoteAddress: "::1" })).statusCode).toBe(200);
    expect((await bearer(key, "GET", "agents/me", undefined, { remoteAddress: "::ffff:127.0.0.1" })).statusCode).toBe(200);
    expect((await bearer(key, "GET", "agents/me")).statusCode).toBe(200);
  });

  it("behind a trusted proxy: its X-Forwarded-Proto https passes and req.ip is the client; untrusted peers and http are 400", async () => {
    const p = await person(app);
    const { agent, key } = await agentOf(p);
    const via = (headers: Record<string, string>, remoteAddress = "10.0.0.2") =>
      bearer(key, "GET", "agents/me", undefined, { on: proxied, remoteAddress, headers });
    const tls = { "x-forwarded-for": "203.0.113.50", "x-forwarded-proto": "https" };
    expect((await via(tls)).statusCode).toBe(200);
    expect((await db.select().from(agents).where(eq(agents.id, agent.id)))[0].keyLastUsedIp).toBe("203.0.113.50");
    expect((await via({ ...tls, "x-forwarded-proto": "http" })).json()).toEqual({ error: USE_HTTPS });
    expect((await via(tls, "192.0.2.1")).json()).toEqual({ error: USE_HTTPS }); // not our proxy: its headers are ignored

    // allowed_cidrs read the client's address, not the proxy's.
    expect((await p.req("PATCH", `agents/${agent.id}`, { allowedCidrs: ["203.0.113.0/24"] })).statusCode).toBe(200);
    expect((await via(tls)).statusCode).toBe(200);
    expect((await p.req("PATCH", `agents/${agent.id}`, { allowedCidrs: ["10.0.0.0/8"] })).statusCode).toBe(200);
    expect((await via(tls)).json()).toEqual({ error: INVALID_KEY });
  });

  it("a suspended agent is 403 Agent suspended (after the address check: outside allowed_cidrs it is still 401)", async () => {
    const p = await person(app);
    const { agent, key } = await agentOf(p);
    await db.update(agents).set({ status: "suspended" }).where(eq(agents.id, agent.id));
    const res = await bearer(key, "PATCH", "agents/me", { avatar: sprite() });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: AGENT_SUSPENDED });
    await db.update(agents).set({ allowedCidrs: ["192.0.2.0/24"] }).where(eq(agents.id, agent.id));
    expect((await bearer(key, "GET", "agents/me")).statusCode).toBe(401);
  });

  it("default deny: an agent on any route not flagged for agents is 403 (/me, POST /rooms, /agents and the rest) and changes nothing", async () => {
    const p = await person(app);
    const { agent, key } = await agentOf(p);
    const roomId = await roomWith(p, [], "deny room");
    await db.insert(roomMembers).values({ roomId, memberType: "agent", memberId: agent.id, role: "member" });
    const routes: [Method, string, unknown?][] = [
      ["GET", "me"], ["PATCH", "me", { displayName: "Jason" }],
      // A2 flagged GET /rooms, GET /rooms/:id, its members, leave and POST messages; A3 messages GET, PATCH|DELETE
      // /messages/:id, reactions and read. These stay people only.
      ["POST", "rooms", { name: "agent room", visibility: "private" }],
      ["POST", `rooms/${roomId}/invites`, {}], ["PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }],
      ["POST", `rooms/${roomId}/agents`, { agentId: agent.id }], ["GET", `rooms/${roomId}/agents`],
      ["PATCH", `rooms/${roomId}/agents/${agent.id}`, { scope: "full" }], ["DELETE", `rooms/${roomId}/agents/${agent.id}`],
      ["GET", "agents"], ["POST", "agents", { name: unique("Spawn") }],
      ["PATCH", `agents/${agent.id}`, { name: "Jason" }], ["POST", `agents/${agent.id}/key`],
      ["DELETE", `agents/${agent.id}/key`], ["DELETE", `agents/${agent.id}`],
      ["POST", "dms", { userId: p.id }], ["POST", "auth/logout"], // A4b flagged GET /notifications and its read
      // WEBHOOK-SPEC W1 (5.3): an agent never sets, clears, rotates, tests or reads its own webhook address.
      ["PUT", `agents/${agent.id}/webhook`, { url: "https://hooks.example.com/x" }], ["DELETE", `agents/${agent.id}/webhook`],
      ["POST", `agents/${agent.id}/webhook/secret`], ["POST", `agents/${agent.id}/webhook/test`], ["GET", `agents/${agent.id}/webhook/notices`],
      ["GET", "nowhere"], // A4a flagged /ws (an agent's plain GET there is now the hub's 404; its upgrade: agents-live.test.ts)
    ];
    for (const [method, u, payload] of routes) {
      const res = await bearer(key, method, u, payload);
      expect(res.statusCode, `${method} ${u}`).toBe(403);
      // Test crew run 3 (UX 24): an address no route answers is worded for that case too.
      expect(res.json()).toEqual({ error: u === "nowhere" ? NO_AGENT_ROUTE : NOT_FOR_AGENTS });
    }
    const [row] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(row).toMatchObject({ status: "active", name: agent.name });
    expect(await findAgentByKey(db, key)).not.toBeNull();
    expect(await db.select().from(agents).where(eq(agents.ownerUserId, p.id))).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- the agent's own routes

describe("A1b /agents/me", () => {
  it("bearer PATCH /agents/me without X-Commons passes; a cookie POST without it is 403", async () => {
    const p = await person(app, unique("Owner"));
    const { agent, key } = await agentOf(p, { modelLabel: "Claude", description: "helps" });
    const roomId = await roomWith(p, [], "self room");
    await db.insert(roomMembers).values({ roomId, memberType: "agent", memberId: agent.id, role: "member" });

    const me = await bearer(key, "GET", "agents/me");
    expect(me.statusCode).toBe(200);
    // The agent welcome W1 (2026-12-05): `here` and `waiting` beside the view (agents/arrival.test.ts has every case).
    expect(me.json()).toEqual({
      id: agent.id, name: agent.name, modelLabel: "Claude", description: "helps", status: "active",
      owner: { id: p.id, name: p.name }, createdAt: agent.createdAt,
      here: `You're ${agent.name}, ${p.name}'s agent, in the Commons. You're in 1 room and have read everything in it. Start with list_notifications, then list_rooms.`,
      waiting: [{ kind: "forums_off", text: FORUM_SENTENCES.agentForumsOff }],
      // Beta card #51: the grant in words, room by room (agents/grants.test.ts has every case); this raw row has no permissions.
      grants: [{ roomId, roomName: "self room", text: grantText({ post: false, react: false, work: false, scope: "mentions", muted: false, role: "member" }) }],
    });
    expect(me.body).not.toMatch(/key|cidr/i); // no key fields, no allowed addresses

    events.length = 0;
    const res = await bearer(key, "PATCH", "agents/me", { avatar: sprite() });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as AgentSelfView).avatar).toEqual(sprite());
    const updated = events.filter((e) => e.event === "member.updated");
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ roomId, data: { type: "agent", id: agent.id, avatar: sprite() } });
    const [a] = await auditFor(agent.id, "agent.update");
    expect(a).toMatchObject({ actorType: "agent", actorId: agent.id, ip: "127.0.0.1" });

    // The same avatar again changes nothing visible: no event. Clearing it is allowed.
    events.length = 0;
    expect((await bearer(key, "PATCH", "agents/me", { avatar: sprite() })).statusCode).toBe(200);
    expect(events.filter((e) => e.event === "member.updated")).toEqual([]);
    expect((await bearer(key, "PATCH", "agents/me", { avatar: null })).json().avatar).toBeUndefined();

    // People still need the header (S1 CSRF): a cookie POST without X-Commons is 403.
    const noCsrf = await app.inject({
      method: "POST", url: "/api/v1/rooms", cookies: { [SESSION_COOKIE]: p.sid }, payload: { name: "x", visibility: "private" },
    });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json()).toEqual({ error: "Missing X-Commons header" });
  });

  it("PATCH /agents/me: never name, description or model label (400, unchanged); sprites only (400)", async () => {
    const p = await person(app);
    const { agent, key } = await agentOf(p, { description: "kept" });
    for (const body of [{ name: "Jason" }, { avatar: sprite(), name: "Jason" }, { description: "I am Jason" }, { modelLabel: "Jason" }, {}]) {
      const res = await bearer(key, "PATCH", "agents/me", body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      if (Object.keys(body).length) expect(res.json()).toEqual({ error: ONLY_AVATAR });
    }
    expect((await bearer(key, "PATCH", "agents/me", { avatar: { kind: "photo", url: "https://example.com/jason.png" } })).statusCode).toBe(400);
    expect((await bearer(key, "PATCH", "agents/me", { avatar: { kind: "sprite", rows: ["x"] } })).statusCode).toBe(400);
    const [row] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(row).toMatchObject({ name: agent.name, description: "kept", avatar: null });
    expect(await auditFor(agent.id, "agent.update")).toEqual([]);
  });

  it("PATCH /agents/me is 6 an hour per agent: the 7th is 429 with Retry-After; another agent is unaffected", async () => {
    const p = await person(app);
    const one = await agentOf(p);
    const two = await agentOf(p);
    for (let i = 0; i < 6; i++) expect((await bearer(one.key, "PATCH", "agents/me", { avatar: i % 2 ? null : sprite() })).statusCode).toBe(200);
    const seventh = await bearer(one.key, "PATCH", "agents/me", { avatar: sprite() });
    expect(seventh.statusCode).toBe(429);
    expect(Number(seventh.headers["retry-after"])).toBeGreaterThan(3000);
    expect(seventh.json()).toEqual({ error: "Too many profile changes, try again later", retryAfter: Number(seventh.headers["retry-after"]) });
    expect((await bearer(two.key, "PATCH", "agents/me", { avatar: sprite() })).statusCode).toBe(200);
    expect((await bearer(one.key, "GET", "agents/me")).statusCode).toBe(200); // reads aren't limited
  });

  it("a person on /agents/me is 404 (GET and PATCH); no credentials 401", async () => {
    const p = await person(app);
    for (const res of [await p.req("GET", "agents/me"), await p.req("PATCH", "agents/me", { avatar: null }), await p.req("PATCH", "agents/me", { name: "x" })]) {
      expect(res.statusCode).toBe(404);
    }
    // The :id routes beside it still treat "me" as no agent of theirs.
    expect((await p.req("DELETE", "agents/me")).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/v1/agents/me" })).statusCode).toBe(401);
    expect((await app.inject({ method: "PATCH", url: "/api/v1/agents/me", headers: { "x-commons": "1" }, payload: { avatar: null } })).statusCode).toBe(401);
  });
});

// ---------------------------------------------------------------- key use

describe("A1b key use", () => {
  it("first use from a new address writes agent.key.new_ip once; a known address writes none; a rotated key starts fresh", async () => {
    const p = await person(app);
    const { agent, key } = await agentOf(p);
    const ips = async () => (await auditFor(agent.id, "agent.key.new_ip")).map((a) => a.ip).sort();
    const far = (k: string, ip: string) =>
      bearer(k, "GET", "agents/me", undefined, { on: proxied, remoteAddress: "10.0.0.2", headers: { "x-forwarded-for": ip, "x-forwarded-proto": "https" } });

    expect(await ips()).toEqual([]);
    expect((await bearer(key, "GET", "agents/me")).statusCode).toBe(200);
    expect((await bearer(key, "GET", "agents/me")).statusCode).toBe(200);
    expect(await ips()).toEqual(["127.0.0.1"]);
    expect((await far(key, "203.0.113.60")).statusCode).toBe(200);
    expect((await bearer(key, "GET", "agents/me")).statusCode).toBe(200); // back on a known address
    expect((await far(key, "203.0.113.60")).statusCode).toBe(200);
    expect(await ips()).toEqual(["127.0.0.1", "203.0.113.60"]);
    const rows = await auditFor(agent.id, "agent.key.new_ip");
    for (const r of rows) expect(r).toMatchObject({ actorType: "agent", actorId: agent.id });

    // Denied routes are still a use of the key (a leaked key probing people-only routes shows up).
    expect((await far(key, "198.51.100.99")).statusCode).toBe(200);
    expect((await bearer(key, "GET", "agents", undefined, { on: proxied, remoteAddress: "10.0.0.2", headers: { "x-forwarded-for": "198.51.100.77", "x-forwarded-proto": "https" } })).statusCode).toBe(403);
    expect(await ips()).toEqual(["127.0.0.1", "198.51.100.77", "198.51.100.99", "203.0.113.60"]);

    const rotated = (await p.req("POST", `agents/${agent.id}/key`)).json() as CreatedAgentKey;
    expect((await bearer(rotated.key, "GET", "agents/me")).statusCode).toBe(200);
    expect((await ips()).filter((ip) => ip === "127.0.0.1")).toHaveLength(2);

    const view = ((await p.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === agent.id)!;
    expect(view.keyLastUsedIp).toBe("127.0.0.1");
    expect(Date.now() - Date.parse(view.keyLastUsedAt!)).toBeLessThan(60_000);
  });

  it("last used time is written at most once a minute from the same address", async () => {
    const p = await person(app);
    const { agent, key } = await agentOf(p);
    expect((await bearer(key, "GET", "agents/me")).statusCode).toBe(200);
    const at = async () => (await db.select().from(agents).where(eq(agents.id, agent.id)))[0].keyLastUsedAt!.getTime();
    const recent = new Date(Date.now() - 30_000);
    await db.update(agents).set({ keyLastUsedAt: recent }).where(eq(agents.id, agent.id));
    expect((await bearer(key, "GET", "agents/me")).statusCode).toBe(200);
    expect(await at()).toBe(recent.getTime()); // under a minute: untouched
    await db.update(agents).set({ keyLastUsedAt: new Date(Date.now() - 120_000) }).where(eq(agents.id, agent.id));
    expect((await bearer(key, "GET", "agents/me")).statusCode).toBe(200);
    expect(Date.now() - (await at())).toBeLessThan(10_000);
  });
});

// ---------------------------------------------------------------- a key in a URL, and the logs

describe("A1b a key in a URL; logs", () => {
  it("a key in a query string is 400 on any route for anyone, and a live key is revoked (audit row without the secret)", async () => {
    const p = await person(app);
    const { agent, key } = await agentOf(p);
    const secret = key.slice(17);
    const res = await app.inject({ method: "GET", url: `/api/v1/rooms?key=${key}` });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: KEY_IN_URL });
    expect(res.body).not.toContain(secret);
    expect(await findAgentByKey(db, key)).toBeNull();
    expect((await bearer(key, "GET", "agents/me")).statusCode).toBe(401);
    const [row] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(row).toMatchObject({ keyHash: null, keyPrefix: null, status: "active" });
    const [revoke] = await auditFor(agent.id, "agent.key.revoke");
    expect(revoke).toMatchObject({ actorType: "agent", actorId: agent.id, ip: "127.0.0.1" });
    const all = await db.select().from(auditLog);
    expect(JSON.stringify(all)).not.toContain(secret);

    // Percent-encoded, on an unknown route, with a person's cookie, or beside a good bearer: still 400 and revoked.
    const fresh = async () => (await p.req("POST", `agents/${agent.id}/key`)).json().key as string;
    const k2 = await fresh();
    expect((await p.req("GET", `/api/v1/nowhere?token=${encodeURIComponent(k2).replace(/_/g, "%5F")}`)).statusCode).toBe(400);
    expect(await findAgentByKey(db, k2)).toBeNull();
    const k3 = await fresh();
    expect((await bearer(k3, "GET", `agents/me?again=${k3}`)).statusCode).toBe(400);
    expect(await findAgentByKey(db, k3)).toBeNull();
    // A dead or unknown key-shaped value is 400 too, and revokes nothing else; other query strings pass.
    const k4 = await fresh();
    expect((await app.inject({ method: "GET", url: `/api/v1/health?k=${key}` })).statusCode).toBe(400);
    expect(await findAgentByKey(db, k4)).not.toBeNull();
    expect((await p.req("GET", `rooms?before=cmn_short`)).statusCode).toBe(200);
  });

  it("?key=<live key> leaves no log line holding the secret; paths log without their query; authorization and cookie are redacted", async () => {
    const lines: string[] = [];
    const logged = buildApp({ db, logger: { level: "trace", stream: { write: (s: string) => void lines.push(s) } } });
    await logged.ready();
    let secrets: string[] = [];
    try {
      const p = await person(logged);
      const a = await agentOf(p);
      const b = await agentOf(p);
      const c = await agentOf(p);
      secrets = [a.key, b.key, c.key].map((k) => k.slice(17)).concat(p.sid);

      expect((await logged.inject({ method: "GET", url: `/api/v1/agents/me?key=${a.key}` })).statusCode).toBe(400);
      expect((await logged.inject({ method: "GET", url: `/api/v1/no/such/route?key=${c.key}&x=1` })).statusCode).toBe(400);
      expect((await logged.inject({ method: "GET", url: "/api/v1/agents/me", headers: { authorization: `Bearer ${b.key}` } })).statusCode).toBe(200);
      expect((await logged.inject({ method: "GET", url: "/api/v1/agents/me?x=1", headers: { authorization: `Bearer ${b.key}` }, remoteAddress: "203.0.113.9" })).statusCode).toBe(400);
      expect((await p.req("GET", "rooms?unused=1")).statusCode).toBe(200);
      logged.log.info({ headers: { authorization: `Bearer ${b.key}`, cookie: `${SESSION_COOKIE}=${p.sid}` } }, "probe");
      logged.log.info({ req: { headers: { authorization: `Bearer ${b.key}` } } }, "probe2");
      expect(await findAgentByKey(db, a.key)).toBeNull(); // the key in the URL is dead
      expect(await findAgentByKey(db, c.key)).toBeNull();
    } finally {
      await logged.close();
    }
    const text = lines.join("");
    expect(lines.length).toBeGreaterThan(10);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).not.toContain("?");
    const incoming = lines.map((l) => JSON.parse(l)).filter((l) => l.msg === "incoming request").map((l) => l.req.url);
    expect(incoming).toContain("/api/v1/agents/me");
    expect(incoming).toContain("/api/v1/no/such/route");
    expect(incoming).toContain("/api/v1/rooms");
    expect(text).toContain("[redacted]");
    const audits = await db.select().from(auditLog);
    for (const s of secrets) expect(JSON.stringify(audits)).not.toContain(s);
  });

  // Repair: the path is scanned too (it was query-only), escapes are decoded even beside a malformed one, and a
  // double-encoded key is found.
  it("keysInUrl finds raw, percent-encoded and double-encoded keys in the path and the query", () => {
    const key = `cmn_0123456789ab_${"A".repeat(43)}`;
    expect(keysInUrl(`/x?key=${key}`)).toEqual([key]);
    expect(keysInUrl(`/x?a=1&b=${key.replace("_", "%5F")}`)).toEqual([key]);
    expect(keysInUrl(`/x/${key}`)).toEqual([key]);
    expect(keysInUrl(`/x/${key.replace("_", "%5F")}/y`)).toEqual([key]);
    expect(keysInUrl(`/x?bad=%E0%A4%A&k=${key.replace("_", "%5F")}`)).toEqual([key]);
    expect(keysInUrl(`/x?k=${key.replace("_", "%255F")}`)).toEqual([key]);
    expect(keysInUrl("/x?bad=%E0%A4%A")).toEqual([]);
    expect(keysInUrl("/api/v1/rooms/0a000000-0000-4000-8000-000000000001/messages?limit=5")).toEqual([]);
  });

  // Repair (review finding): a key in a path segment was logged in clear (incoming request + the default 404 line) and
  // stayed live.
  it("a key in the path is 400, revoked, and logged nowhere (known route, unknown route, percent-encoded)", async () => {
    const lines: string[] = [];
    const logged = buildApp({ db, logger: { level: "trace", stream: { write: (s: string) => void lines.push(s) } } });
    await logged.ready();
    const keys: string[] = [];
    try {
      const p = await person(logged);
      for (const u of [(k: string) => `/api/v1/agents/${k}`, (k: string) => `/api/v1/nope/${k}`, (k: string) => `/api/v1/x/${k.replace("_", "%5F")}`]) {
        const { agent, key } = await agentOf(p);
        keys.push(key);
        const res = await logged.inject({ method: "GET", url: u(key) });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: KEY_IN_URL });
        expect(await findAgentByKey(db, key)).toBeNull();
        expect(await auditFor(agent.id, "agent.key.revoke")).toHaveLength(1);
      }
    } finally {
      await logged.close();
    }
    const text = lines.join("");
    for (const k of keys) expect(text).not.toContain(k.slice(17));
  });

  // Repair (review finding): Fastify answered a malformed escape itself (FST_ERR_BAD_URL) before any hook, quoting the
  // whole URL in the body and leaving a key in its query live.
  it("a malformed URL carrying a key is 400 without echoing it, and the key is revoked; one without a key is a plain 400", async () => {
    const lines: string[] = [];
    const logged = buildApp({ db, logger: { level: "trace", stream: { write: (s: string) => void lines.push(s) } } });
    await logged.ready();
    const secrets: string[] = [];
    try {
      const p = await person(logged);
      for (const bad of ["/api/v1/%zz", "/api/v1/%E0%A4%A"]) {
        const { agent, key } = await agentOf(p);
        secrets.push(key.slice(17));
        const res = await logged.inject({ method: "GET", url: `${bad}?k=${key}` });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: KEY_IN_URL });
        expect(await findAgentByKey(db, key)).toBeNull();
        expect(await auditFor(agent.id, "agent.key.revoke")).toHaveLength(1);
      }
      const plain = await logged.inject({ method: "GET", url: "/api/v1/%zz?token=hunter2secret" });
      expect(plain.statusCode).toBe(400);
      expect(plain.body).not.toContain("hunter2secret");
      expect(plain.body).not.toContain("%zz");
    } finally {
      await logged.close();
    }
    const text = lines.join("");
    for (const s of secrets.concat("hunter2secret")) expect(text).not.toContain(s);
  });

  // Repair (review finding, low): the default 404 handler logged "Route GET:<raw url> not found" and echoed the URL.
  it("an unknown route is 404 without echoing or logging its query", async () => {
    const lines: string[] = [];
    const logged = buildApp({ db, logger: { level: "trace", stream: { write: (s: string) => void lines.push(s) } } });
    await logged.ready();
    try {
      const res = await logged.inject({ method: "GET", url: "/api/v1/nope?token=hunter2secret" });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Not found" });
      const p = await person(logged);
      const asPerson = await p.req("GET", "/api/v1/nope/either?token=hunter2secret");
      expect(asPerson.statusCode).toBe(404);
      expect(asPerson.body).not.toContain("hunter2secret");
    } finally {
      await logged.close();
    }
    expect(lines.join("")).not.toContain("hunter2secret");
  });

  // Repair (review finding, low): each key-shaped token in a URL cost one database read, uncapped and unauthenticated.
  it("many key-shaped tokens in one URL cost one database read, and a live one among them is still revoked", async () => {
    const p = await person(app);
    const { agent, key } = await agentOf(p);
    let selects = 0;
    const counted = new Proxy(db, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (prop === "select" && typeof v === "function") return (...a: unknown[]) => (selects++, v.apply(target, a));
        return v;
      },
    }) as Db;
    const counting = buildApp({ db: counted });
    await counting.ready();
    try {
      const hex = (i: number) => i.toString(16).padStart(12, "0");
      const dead = Array.from({ length: 60 }, (_, i) => `cmn_${hex(i + 1)}_${"B".repeat(43)}`);
      selects = 0;
      // Outside review 2026-12-02, H7: only the first URL_KEYS_LOOKED_UP tokens are looked up now, so the live key goes
      // first (agents/url-key-probes.test.ts pins that one behind the bound is refused but not looked up).
      const res = await counting.inject({ method: "GET", url: `/api/v1/health?live=${key}&${dead.map((k, i) => `k${i}=${k}`).join("&")}` });
      expect(res.statusCode).toBe(400);
      expect(selects).toBe(1);
    } finally {
      await counting.close();
    }
    expect(await findAgentByKey(db, key)).toBeNull();
    expect(await auditFor(agent.id, "agent.key.revoke")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- TRUST_PROXY

describe("A1b TRUST_PROXY", () => {
  it("is the proxy's address or CIDR; unset is no proxy; 1 or true is refused at startup", () => {
    expect(trustProxyFromEnv(undefined)).toBe(false);
    expect(trustProxyFromEnv("  ")).toBe(false);
    expect(trustProxyFromEnv("172.31.88.10")).toEqual(["172.31.88.10"]);
    expect(trustProxyFromEnv("10.0.0.0/8, ::1")).toEqual(["10.0.0.0/8", "::1"]);
    for (const bad of ["1", "true", "*", "caddy"]) expect(() => trustProxyFromEnv(bad), bad).toThrow(/TRUST_PROXY/);
    const before = process.env.TRUST_PROXY;
    process.env.TRUST_PROXY = "1";
    try {
      expect(() => buildApp()).toThrow(/TRUST_PROXY/);
    } finally {
      if (before === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = before;
    }
  });
});
