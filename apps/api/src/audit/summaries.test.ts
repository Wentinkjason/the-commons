// What: PHASE2-SPEC A5b's ten-minute summary rows. The class against an injected clock (nothing is written before its
// window ends; one row per distinct key with its count; `all` at close; a failed write is kept for the next flush; the
// key cap), and the hook through the app (in-memory PGlite, app.inject): agent.read (agent, room, IP), agent.denied
// (agent, room, status; a room the agent never had a standing in is dropped), agent.auth.failed (a wrong secret on a
// real prefix, with the IP; an unknown prefix writes nothing), a suspended key's 403s, and A5a's 429s as
// agent.rate_limited. The rows show in the owner's agent audit (with IPs) and the room's audit (without).
// Repair (2026-12-02): per-agent key and address budgets (one prober can't blind other agents; many addresses don't
// flood a room's audit), a flush failing part-way writes nothing twice, a right key from outside allowed_cidrs is
// agent.auth.failed, and a suspended key's tries spend calls (429, agent.rate_limited).
// Why: a row per read would let one agent flood the log; a summary must still say who, where and how often.
// How to tell it works: all pass under `npm test`. No test sleeps.
// What makes it stale: A4a and A6 (socket ops and MCP tools must record their own reads and denials: add cases).
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { SESSION_COOKIE, type AuditPage, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { withAuditGuardOff } from "../testing/audit-guard.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { AuditSummaries, SUMMARY_IPS_PER_AGENT, SUMMARY_KEYS_PER_AGENT, SUMMARY_WINDOW_MS } from "./summaries.js";

type App = ReturnType<typeof buildApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

const T0 = 1_800_000_000_000; // a window boundary (divisible by ten minutes)
const clock = { t: T0 };
let db: Db;
let close: () => Promise<void>;
let app: App;
let summaries: AuditSummaries;

beforeAll(async () => {
  ({ db, close } = await testDb());
  summaries = new AuditSummaries({ now: () => clock.t });
  app = buildApp({
    db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000), auditSummaries: summaries,
    agentLimits: new AgentLimits({ now: () => clock.t, table: { callsPerAgentPerMin: 40 } }),
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;
const nextWindow = () => { clock.t = (Math.floor(clock.t / SUMMARY_WINDOW_MS) + 1) * SUMMARY_WINDOW_MS + 1000; };

const bearer = (key: string, method: Method, u: string, payload?: unknown) =>
  app.inject({ method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });

async function agentIn(owner: Person, roomId: string): Promise<CreatedAgentKey> {
  const a = (await owner.req("POST", "agents", { name: unique("Sumbot") })).json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  return a;
}

const summaryRows = async (agentId: string) =>
  (await db.select().from(auditLog).where(eq(auditLog.actorId, agentId)))
    .filter((r) => r.count != null)
    .map((r) => ({ action: r.action, roomId: r.roomId, ip: r.ip, status: r.status, count: r.count, at: r.at.getTime(), target: r.target }));

describe("A5b: AuditSummaries (the class)", () => {
  it("writes nothing until the window ends, then one row per key with its count, at the window's start", async () => {
    const s = new AuditSummaries({ now: () => clock.t });
    nextWindow();
    const start = Math.floor(clock.t / SUMMARY_WINDOW_MS) * SUMMARY_WINDOW_MS;
    const agentId = "11111111-1111-4111-8111-111111111111";
    for (let i = 0; i < 5; i++) s.record("agent.read", agentId, { ip: "127.0.0.1" });
    s.record("agent.read", agentId, { ip: "10.0.0.9" });
    s.record("agent.auth.failed", agentId, { ip: "127.0.0.1" });
    expect(s.size()).toBe(3);
    expect(await s.flush(db)).toBe(0); // the window is still open
    clock.t += SUMMARY_WINDOW_MS;
    s.record("agent.read", agentId, { ip: "127.0.0.1" }); // the next window
    expect(await s.flush(db)).toBe(3);
    expect(s.size()).toBe(1);
    const rows = await summaryRows(agentId);
    expect(rows).toEqual(expect.arrayContaining([
      { action: "agent.read", roomId: null, ip: "127.0.0.1", status: null, count: 5, at: start, target: `agent:${agentId}` },
      { action: "agent.read", roomId: null, ip: "10.0.0.9", status: null, count: 1, at: start, target: `agent:${agentId}` },
      { action: "agent.auth.failed", roomId: null, ip: "127.0.0.1", status: null, count: 1, at: start, target: `agent:${agentId}` },
    ]));
    expect(rows).toHaveLength(3);
    expect(await s.flush(db, { all: true })).toBe(1); // close: the open window too
    expect(s.size()).toBe(0);
    await withAuditGuardOff(db, (tx) => tx.delete(auditLog).where(eq(auditLog.actorId, agentId)));
  });

  it("a failed write keeps the counts for the next flush; past the key cap new keys are dropped, not grown", async () => {
    const s = new AuditSummaries({ now: () => clock.t, maxKeys: 3 });
    nextWindow();
    const agentId = "22222222-2222-4222-8222-222222222222";
    s.record("agent.read", agentId, { ip: "a" });
    s.record("agent.read", agentId, { ip: "a" });
    const broken = { transaction: async () => { throw new Error("database down"); } } as unknown as Db;
    clock.t += SUMMARY_WINDOW_MS;
    await expect(s.flush(broken)).rejects.toThrow("database down");
    expect(s.size()).toBe(1);
    s.record("agent.read", agentId, { ip: "b" });
    s.record("agent.read", agentId, { ip: "c" });
    s.record("agent.read", agentId, { ip: "d" }); // the fourth key: over the cap
    s.record("agent.read", agentId, { ip: "b" }); // an existing key still counts
    expect(s.size()).toBe(3);
    expect(s.dropped).toBe(1);
    clock.t += SUMMARY_WINDOW_MS;
    expect(await s.flush(db)).toBe(3);
    const rows = await summaryRows(agentId);
    expect(rows.map((r) => [r.ip, r.count]).sort()).toEqual([["a", 2], ["b", 2], ["c", 1]]);
    await withAuditGuardOff(db, (tx) => tx.delete(auditLog).where(eq(auditLog.actorId, agentId)));
  });

  it("repair: a flush that fails after its first 500-row chunk writes nothing, so the retry never doubles a count", async () => {
    const s = new AuditSummaries({ now: () => clock.t });
    nextWindow();
    const ids = Array.from({ length: 600 }, () => randomUUID());
    for (const id of ids) s.record("agent.read", id, { ip: "127.0.0.1" });
    clock.t += SUMMARY_WINDOW_MS;
    // The second insert statement fails (a dropped connection), wherever it is sent from: the db or a transaction.
    let inserts = 0;
    const failSecond = <T extends object>(target: T): T => new Proxy(target, {
      get(t, prop, receiver) {
        if (prop === "insert") {
          return (...args: unknown[]) => {
            if (++inserts === 2) throw new Error("connection dropped");
            return (t as unknown as { insert: (...a: unknown[]) => unknown }).insert(...args);
          };
        }
        if (prop === "transaction") {
          return (fn: (tx: unknown) => Promise<unknown>) => (t as unknown as Db).transaction((tx) => fn(failSecond(tx)) as Promise<never>);
        }
        const v = Reflect.get(t, prop, receiver);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    await expect(s.flush(failSecond(db))).rejects.toThrow("connection dropped");
    expect(await s.flush(db)).toBe(600);
    const rows = await db.select().from(auditLog).where(inArray(auditLog.actorId, ids));
    expect(rows).toHaveLength(600);
    expect(rows.every((r) => r.count === 1)).toBe(true);
    await withAuditGuardOff(db, (tx) => tx.delete(auditLog).where(inArray(auditLog.actorId, ids)));
  });

  it("repair: one agent holds at most SUMMARY_KEYS_PER_AGENT keys a window; the rest fold into its roomless row", () => {
    const s = new AuditSummaries({ now: () => clock.t });
    nextWindow();
    const prober = randomUUID();
    for (let i = 0; i < 500; i++) s.record("agent.denied", prober, { roomId: randomUUID(), status: 404 });
    for (let i = 0; i < 500; i++) s.record("agent.rate_limited", prober, { roomId: randomUUID(), status: 429 });
    expect(s.size()).toBeLessThanOrEqual(SUMMARY_KEYS_PER_AGENT + 2);
    const other = randomUUID();
    s.record("agent.read", other, { roomId: randomUUID(), ip: "127.0.0.1" });
    expect(s.size()).toBeLessThanOrEqual(SUMMARY_KEYS_PER_AGENT + 3);
    expect(s.dropped).toBe(0);
  });
});

describe("A5b: summary rows through the app", () => {
  it("reads and denials, per agent, room and IP or status; a stranger room is dropped; rows show in both audits", async () => {
    nextWindow();
    const owner = await person(app, unique("Owner"));
    const roomId = await roomWith(owner);
    const otherRoom = await roomWith(await person(app));
    const a = await agentIn(owner, roomId);
    const start = Math.floor(clock.t / SUMMARY_WINDOW_MS) * SUMMARY_WINDOW_MS;

    for (let i = 0; i < 3; i++) expect((await bearer(a.key, "GET", `rooms/${roomId}/messages`)).statusCode).toBe(200);
    expect((await bearer(a.key, "GET", `rooms/${roomId}/members`)).statusCode).toBe(200);
    expect((await bearer(a.key, "GET", "agents/me")).statusCode).toBe(200);
    expect((await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "a post is not a read" })).statusCode).toBe(201);
    expect((await bearer(a.key, "GET", `rooms/${roomId}/agents`)).statusCode).toBe(403); // default deny, in its room
    expect((await bearer(a.key, "GET", `rooms/${roomId}/agents`)).statusCode).toBe(403);
    expect((await bearer(a.key, "GET", `rooms/${otherRoom}/messages`)).statusCode).toBe(404); // a room it was never in
    expect((await bearer(a.key, "GET", "rooms/00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);

    nextWindow();
    await summaries.flush(db);
    const rows = await summaryRows(a.agent.id);
    const at = start;
    const t = `agent:${a.agent.id}`;
    expect(rows).toEqual(expect.arrayContaining([
      { action: "agent.read", roomId, ip: "127.0.0.1", status: null, count: 4, at, target: t },
      { action: "agent.read", roomId: null, ip: "127.0.0.1", status: null, count: 1, at, target: t },
      { action: "agent.denied", roomId, ip: null, status: 403, count: 2, at, target: t },
      // Never in that room (no membership, no standing): the room is dropped, so no stranger's audit gets the row.
      { action: "agent.denied", roomId: null, ip: null, status: 404, count: 2, at, target: t },
    ]));
    expect(rows).toHaveLength(4);
    expect((await db.select().from(auditLog).where(eq(auditLog.roomId, otherRoom))).some((r) => r.actorId === a.agent.id)).toBe(false);

    // The owner's view has them with the IP; the room's view has its own without.
    const mine = (await owner.req("GET", `agents/${a.agent.id}/audit`)).json() as AuditPage;
    expect(mine.entries.find((e) => e.action === "agent.read" && e.roomId === roomId)).toMatchObject({ count: 4, ip: "127.0.0.1" });
    const room = (await owner.req("GET", `rooms/${roomId}/audit`)).json() as AuditPage;
    expect(room.entries.find((e) => e.action === "agent.read")).toMatchObject({ count: 4, actor: { id: a.agent.id } });
    expect(room.entries.find((e) => e.action === "agent.denied")).toMatchObject({ count: 2, status: 403 });
    for (const e of room.entries) expect(e).not.toHaveProperty("ip");
    expect(room.entries.filter((e) => e.count != null)).toHaveLength(2);
  });

  it("agent.auth.failed counts a wrong secret on a real prefix, with the IP; an unknown prefix writes nothing", async () => {
    nextWindow();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentIn(owner, roomId);
    const wrong = `${a.key.slice(0, 17)}${"A".repeat(43)}`;
    for (let i = 0; i < 3; i++) expect((await bearer(wrong, "GET", "agents/me")).statusCode).toBe(401);
    const before = (await db.select().from(auditLog)).length;
    expect((await bearer(`cmn_000000000000_${"B".repeat(43)}`, "GET", "agents/me")).statusCode).toBe(401);
    nextWindow();
    await summaries.flush(db);
    expect(await summaryRows(a.agent.id)).toEqual([
      expect.objectContaining({ action: "agent.auth.failed", roomId: null, ip: "127.0.0.1", count: 3 }),
    ]);
    expect((await db.select().from(auditLog)).length).toBe(before + 1); // the unknown prefix wrote nothing
    const mine = (await owner.req("GET", `agents/${a.agent.id}/audit`)).json() as AuditPage;
    expect(mine.entries.find((e) => e.action === "agent.auth.failed")).toMatchObject({ count: 3, ip: "127.0.0.1" });
  });

  it("a suspended key's tries are agent.denied 403; A5a's 429s are agent.rate_limited", async () => {
    nextWindow();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentIn(owner, roomId);
    const b = await agentIn(owner, roomId);
    const boss = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, boss.id));
    expect((await boss.req("POST", `admin/agents/${a.agent.id}/suspend`)).statusCode).toBe(200);
    for (let i = 0; i < 2; i++) expect((await bearer(a.key, "GET", `rooms/${roomId}/messages`)).statusCode).toBe(403);
    let limited = 0;
    for (let i = 0; i < 45; i++) if ((await bearer(b.key, "GET", `rooms/${roomId}`)).statusCode === 429) limited++;
    expect(limited).toBe(5); // the test table allows 40 calls a minute
    nextWindow();
    await summaries.flush(db);
    expect(await summaryRows(a.agent.id)).toEqual([
      expect.objectContaining({ action: "agent.denied", roomId, status: 403, count: 2 }),
    ]);
    const bRows = await summaryRows(b.agent.id);
    expect(bRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "agent.read", roomId, count: 40 }),
      expect.objectContaining({ action: "agent.rate_limited", roomId, status: 429, count: 5 }),
    ]));
    expect(bRows).toHaveLength(2);
  });

  it("repair: a correct key from outside allowed_cidrs counts as agent.auth.failed with the address (still the one 401)", async () => {
    nextWindow();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentIn(owner, roomId);
    expect((await owner.req("PATCH", `agents/${a.agent.id}`, { allowedCidrs: ["10.9.9.9/32"] })).statusCode).toBe(200);
    for (let i = 0; i < 2; i++) {
      const res = await bearer(a.key, "GET", "agents/me"); // from 127.0.0.1, outside the pin
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: "Invalid agent key" });
    }
    nextWindow();
    await summaries.flush(db);
    expect(await summaryRows(a.agent.id)).toEqual([
      expect.objectContaining({ action: "agent.auth.failed", roomId: null, ip: "127.0.0.1", status: null, count: 2 }),
    ]);
  });

  it("repair: a suspended key's tries spend calls; past the call limit they are 429 and counted as agent.rate_limited", async () => {
    nextWindow();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentIn(owner, roomId);
    const boss = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, boss.id));
    expect((await boss.req("POST", `admin/agents/${a.agent.id}/suspend`)).statusCode).toBe(200);
    const codes: number[] = [];
    for (let i = 0; i < 45; i++) codes.push((await bearer(a.key, "GET", `rooms/${roomId}/messages`)).statusCode);
    expect(codes.filter((c) => c === 403)).toHaveLength(40); // the test table allows 40 calls a minute
    expect(codes.slice(40)).toEqual([429, 429, 429, 429, 429]);
    const last = await bearer(a.key, "GET", `rooms/${roomId}/messages`);
    expect(last.json()).toEqual({ error: "Slow down", retryAfter: expect.any(Number) });
    nextWindow();
    await summaries.flush(db);
    const rows = await summaryRows(a.agent.id);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "agent.denied", roomId, status: 403, count: 40 }),
      expect.objectContaining({ action: "agent.rate_limited", roomId, status: 429, count: 6 }),
    ]));
    expect(rows).toHaveLength(2);
  });

  it("repair: an agent reading one room from many addresses writes at most SUMMARY_IPS_PER_AGENT + 1 rows for it", async () => {
    nextWindow();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentIn(owner, roomId);
    for (let i = 2; i < 22; i++) {
      const res = await app.inject({
        method: "GET", url: `/api/v1/rooms/${roomId}/messages`, remoteAddress: `127.0.0.${i}`, headers: { authorization: `Bearer ${a.key}` },
      });
      expect(res.statusCode).toBe(200);
    }
    nextWindow();
    await summaries.flush(db);
    const reads = (await summaryRows(a.agent.id)).filter((r) => r.action === "agent.read");
    expect(reads.length).toBeLessThanOrEqual(SUMMARY_IPS_PER_AGENT + 1);
    expect(reads.reduce((n, r) => n + (r.count ?? 0), 0)).toBe(20); // nothing lost, only folded
    expect(reads.filter((r) => r.ip === null)).toEqual([expect.objectContaining({ roomId, count: 20 - SUMMARY_IPS_PER_AGENT })]);
    const view = (await owner.req("GET", `rooms/${roomId}/audit?limit=100`)).json() as AuditPage;
    expect(view.entries.filter((e) => e.action === "agent.read").length).toBeLessThanOrEqual(SUMMARY_IPS_PER_AGENT + 1);
  });

  it("repair: one agent probing random room ids can't fill the shared key cap and hide another agent's rows", async () => {
    const own = await testDb();
    const s = new AuditSummaries({ now: () => clock.t, maxKeys: 300 });
    const app2 = buildApp({
      db: own.db, bus: new InProcessBus(), auditSummaries: s, badKeyLimiter: new LoginLimiter(100_000),
      agentLimits: new AgentLimits({ now: () => clock.t, table: { callsPerAgentPerMin: 100_000 } }),
    });
    await app2.ready();
    try {
      nextWindow();
      const owner = await person(app2);
      const roomId = await roomWith(owner);
      const add = async () => {
        const c = (await owner.req("POST", "agents", { name: unique("Probe") })).json() as CreatedAgentKey;
        expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: c.agent.id })).statusCode).toBe(201);
        return c;
      };
      const prober = await add();
      const reader = await add();
      const boss = await person(app2);
      await own.db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, boss.id));
      expect((await boss.req("POST", `admin/agents/${prober.agent.id}/suspend`)).statusCode).toBe(200);
      const as = (key: string, u: string) => app2.inject({ method: "GET", url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` } });
      for (let i = 0; i < 700; i++) expect((await as(prober.key, `rooms/${randomUUID()}`)).statusCode).toBe(403);
      expect(s.size()).toBeLessThanOrEqual(SUMMARY_KEYS_PER_AGENT + 4);
      expect(s.dropped).toBe(0);
      expect((await as(reader.key, `rooms/${roomId}/messages`)).statusCode).toBe(200);
      nextWindow();
      await s.flush(own.db);
      const rows = (await own.db.select().from(auditLog)).filter((r) => r.count != null);
      expect(rows.filter((r) => r.actorId === reader.agent.id)).toEqual([
        expect.objectContaining({ action: "agent.read", roomId, count: 1 }),
      ]);
      const probed = rows.filter((r) => r.actorId === prober.agent.id);
      expect(probed.reduce((n, r) => n + (r.count ?? 0), 0)).toBe(700); // every try counted, in few rows
      expect(probed.every((r) => r.action === "agent.denied" && r.roomId === null && r.status === 403)).toBe(true);
    } finally {
      await app2.close();
      await own.close();
    }
  }, 60_000);

  it("app close writes the open window", async () => {
    const own = await testDb();
    const s = new AuditSummaries({ now: () => clock.t });
    const app2 = buildApp({ db: own.db, bus: new InProcessBus(), auditSummaries: s, badKeyLimiter: new LoginLimiter(100_000) });
    await app2.ready();
    const res = await app2.inject({
      method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
      payload: { email: "close@example.com", password: "correct horse battery", displayName: "Closer" },
    });
    const sid = res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
    const created = await app2.inject({
      method: "POST", url: "/api/v1/agents", headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: sid }, payload: { name: "Closebot" },
    });
    const a = created.json() as CreatedAgentKey;
    expect((await app2.inject({ method: "GET", url: "/api/v1/agents/me", headers: { authorization: `Bearer ${a.key}` } })).statusCode).toBe(200);
    expect(s.size()).toBe(1);
    await app2.close(); // the window is still open: close writes it
    const rows = await own.db.select().from(auditLog).where(inArray(auditLog.action, ["agent.read"]));
    expect(rows).toEqual([expect.objectContaining({ actorId: a.agent.id, count: 1 })]);
    await own.close();
  }, 60_000); // its own database: timed out at 5 s once under a shared machine's load (repair run)
});
