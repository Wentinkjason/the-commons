// What: the 90-day address erase (owner's yes 2026-12-07; FIXES item 3). An address kept at rest is set to NULL
// IP_KEEP_DAYS after the action it came from: audit_log.ip (in bounded batches), agents.key_last_used_ip,
// oauth_grants.last_used_ip and oauth_clients.created_ip. The rest of each row stays. Younger addresses stay.
// Why: /privacy promised members a set time; before this the log kept every address with no end date.
// How to tell it works: `npm test -w apps/api -- erase-ips` (a fake clock: no real waiting).
// What makes it stale: a new column that stores an address (add it to audit/erase-ips.ts and here), or IP_KEEP_DAYS
// changing (the privacy page says the number).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { AgentView, CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, auditLog, oauthClients, oauthGrants, sessions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { withAuditGuardOff } from "../testing/audit-guard.js";
import { person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { sessionKey } from "../accounts/sessions.js";
import { eraseOldAuditIps, eraseOldKeyIps, IP_KEEP_DAYS, IP_KEEP_MS } from "./erase-ips.js";

const DAY = 24 * 60 * 60 * 1000;
const T = Date.UTC(2027, 3, 1);
const now = () => new Date(T);
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let ownerId: string;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: now, badKeyLimiter: new LoginLimiter(100_000), sessionSweepMs: 0, logger: false });
  await app.ready();
  ownerId = (await person(app, "Owner")).id;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});
beforeEach(async () => {
  await withAuditGuardOff(db, (tx) => tx.delete(auditLog)); // the 0057 guard is off for this fixture only
});

const ACTOR = "00000000-0000-4000-8000-000000000001";
async function row(ageMs: number, ip: string | null = "203.0.113.9", action = "message.create") {
  const [r] = await db.insert(auditLog).values({
    actorType: "user", actorId: ACTOR, action, roomId: ACTOR, target: "message:1", ip, at: new Date(T - ageMs), count: 3, status: 200,
  }).returning();
  return r;
}
const get = async (id: string) => (await db.select().from(auditLog).where(eq(auditLog.id, id)))[0];

describe("audit_log.ip is erased IP_KEEP_DAYS after the action", () => {
  it("is 90 days, one constant", () => {
    expect(IP_KEEP_DAYS).toBe(90);
    expect(IP_KEEP_MS).toBe(90 * DAY);
  });

  it("migration 0056 made the partial index the erase searches by (only rows still carrying an address)", async () => {
    const res = await db.execute(sql`select indexdef from pg_indexes where indexname = 'audit_log_ip_at'`);
    const rows = (res as unknown as { rows: { indexdef: string }[] }).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].indexdef).toMatch(/ON public\.audit_log USING btree \(at\) WHERE \(ip IS NOT NULL\)/);
  });

  it("89 days stays, 91 goes; the rest of the erased row is untouched", async () => {
    const young = await row(89 * DAY);
    const old = await row(91 * DAY);
    const r = await eraseOldAuditIps(db, now());
    expect(r).toEqual({ erased: 1, more: false });
    expect((await get(young.id)).ip).toBe("203.0.113.9");
    // Audit chain (migration 0057): the address's salt goes with it; its commitment stays, so the row's seal still holds.
    expect(old.ipSalt).not.toBeNull();
    expect(await get(old.id)).toEqual({ ...old, ip: null, ipSalt: null });
  });

  it("the boundary: exactly 90 days goes, 1 ms younger stays", async () => {
    const edge = await row(90 * DAY);
    const inside = await row(90 * DAY - 1);
    await eraseOldAuditIps(db, now());
    expect((await get(edge.id)).ip).toBeNull();
    expect((await get(inside.id)).ip).toBe("203.0.113.9");
  });

  it("more rows than one batch: every old row is erased in batches, and young rows are not touched", async () => {
    const olds = [];
    for (let i = 0; i < 10; i++) olds.push(await row(100 * DAY + i));
    const young = await row(DAY);
    const r = await eraseOldAuditIps(db, now(), { batch: 3 });
    expect(r).toEqual({ erased: 10, more: false });
    for (const o of olds) expect((await get(o.id)).ip).toBeNull();
    expect((await get(young.id)).ip).toBe("203.0.113.9");
  });

  it("one run does at most maxBatches batches and says more is left; the next run carries on", async () => {
    for (let i = 0; i < 10; i++) await row(100 * DAY + i);
    expect(await eraseOldAuditIps(db, now(), { batch: 3, maxBatches: 2 })).toEqual({ erased: 6, more: true });
    expect(await eraseOldAuditIps(db, now(), { batch: 3, maxBatches: 2 })).toEqual({ erased: 4, more: false });
    const left = await db.select({ ip: auditLog.ip }).from(auditLog);
    expect(left.every((r) => r.ip === null)).toBe(true);
  });

  it("a second run is a no-op: nothing erased, no row changed", async () => {
    await row(91 * DAY);
    await row(91 * DAY, null);
    await row(DAY);
    await eraseOldAuditIps(db, now());
    const before = await db.select().from(auditLog);
    expect(await eraseOldAuditIps(db, now())).toEqual({ erased: 0, more: false });
    expect(await db.select().from(auditLog)).toEqual(before);
  });

  it("a key used again from an address only an erased row knew: 200, and agent.key.new_ip is written afresh", async () => {
    // agents/auth.ts touchKey reads "used from" out of audit_log.ip; NULL matches nothing, so the address reads as new.
    const p = await person(app);
    const made = await p.req("POST", "agents", { name: "Forgetful" });
    expect(made.statusCode, made.body).toBe(201);
    const { agent, key } = made.json() as CreatedAgentKey;
    const use = () => app.inject({ method: "GET", url: "/api/v1/agents/me", headers: { authorization: `Bearer ${key}` } });
    const newIps = async () => (await db.select().from(auditLog).where(eq(auditLog.actorId, agent.id)))
      .filter((r) => r.action === "agent.key.new_ip").map((r) => r.ip);
    expect((await use()).statusCode).toBe(200);
    expect(await newIps()).toEqual(["127.0.0.1"]);

    // 120 days pass with no use: both the audit row's address and the key's last-used address are erased.
    await withAuditGuardOff(db, (tx) => tx.update(auditLog).set({ at: new Date(T - 120 * DAY) }).where(eq(auditLog.actorId, agent.id)));
    // (The key is made older too, so touchKey's "since the key was made" can't be what hides the old row.)
    await db.update(agents).set({ keyCreatedAt: new Date(T - 200 * DAY), keyLastUsedAt: new Date(T - 120 * DAY) }).where(eq(agents.id, agent.id));
    await eraseOldAuditIps(db, now());
    await eraseOldKeyIps(db, now());
    expect(await newIps()).toEqual([null]);
    const view = ((await p.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === agent.id)!;
    expect(view.keyLastUsedIp).toBeUndefined();
    expect(view.keyLastUsedAt).toBe(new Date(T - 120 * DAY).toISOString());

    expect((await use()).statusCode).toBe(200);
    expect((await newIps()).sort()).toEqual(["127.0.0.1", null]);
  });
});

describe("the addresses kept beside keys and OAuth clients", () => {
  it("agents.key_last_used_ip: last used 91 days ago goes (the time stays), 89 days stays", async () => {
    const [stale] = await db.insert(agents).values({
      ownerUserId: ownerId, name: "Stale", keyLastUsedAt: new Date(T - 91 * DAY), keyLastUsedIp: "198.51.100.1",
    }).returning();
    const [fresh] = await db.insert(agents).values({
      ownerUserId: ownerId, name: "Fresh", keyLastUsedAt: new Date(T - 89 * DAY), keyLastUsedIp: "198.51.100.2",
    }).returning();
    const [edge] = await db.insert(agents).values({
      ownerUserId: ownerId, name: "Edge", keyLastUsedAt: new Date(T - 90 * DAY), keyLastUsedIp: "198.51.100.3",
    }).returning();
    const r = await eraseOldKeyIps(db, now());
    expect(r.agentKeys).toBe(2);
    const by = async (id: string) => (await db.select().from(agents).where(eq(agents.id, id)))[0];
    expect(await by(stale.id)).toEqual({ ...stale, keyLastUsedIp: null });
    expect((await by(fresh.id)).keyLastUsedIp).toBe("198.51.100.2");
    expect((await by(edge.id)).keyLastUsedIp).toBeNull();
    expect((await eraseOldKeyIps(db, now())).agentKeys).toBe(0);
  });

  it("oauth_grants.last_used_ip by last_used_at, oauth_clients.created_ip by created_at; the rest of each row stays", async () => {
    const [agent] = await db.insert(agents).values({ ownerUserId: ownerId, name: "Connector" }).returning();
    const [oldClient] = await db.insert(oauthClients).values({
      name: "Old", redirectUris: ["https://a.example/cb"], createdIp: "192.0.2.1", createdAt: new Date(T - 91 * DAY),
    }).returning();
    const [newClient] = await db.insert(oauthClients).values({
      name: "New", redirectUris: ["https://b.example/cb"], createdIp: "192.0.2.2", createdAt: new Date(T - 89 * DAY),
    }).returning();
    const [oldGrant] = await db.insert(oauthGrants).values({
      clientId: oldClient.id, agentId: agent.id, userId: ownerId, resource: "https://x/mcp", createdAt: new Date(T - 120 * DAY),
      lastUsedAt: new Date(T - 91 * DAY), lastUsedIp: "192.0.2.3",
    }).returning();
    const [newGrant] = await db.insert(oauthGrants).values({
      clientId: newClient.id, agentId: agent.id, userId: ownerId, resource: "https://x/mcp", createdAt: new Date(T - 120 * DAY),
      lastUsedAt: new Date(T - 89 * DAY), lastUsedIp: "192.0.2.4",
    }).returning();
    const r = await eraseOldKeyIps(db, now());
    expect(r).toMatchObject({ oauthGrants: 1, oauthClients: 1 });
    const client = async (id: string) => (await db.select().from(oauthClients).where(eq(oauthClients.id, id)))[0];
    const grant = async (id: string) => (await db.select().from(oauthGrants).where(eq(oauthGrants.id, id)))[0];
    expect(await client(oldClient.id)).toEqual({ ...oldClient, createdIp: null });
    expect((await client(newClient.id)).createdIp).toBe("192.0.2.2");
    expect(await grant(oldGrant.id)).toEqual({ ...oldGrant, lastUsedIp: null });
    expect((await grant(newGrant.id)).lastUsedIp).toBe("192.0.2.4");
    expect(await eraseOldKeyIps(db, now())).toEqual({ agentKeys: 0, oauthGrants: 0, oauthClients: 0 });
  });
});

describe("the hourly sweep (accounts/routes.ts)", () => {
  it("erases old addresses at start", async () => {
    const old = await row(91 * DAY);
    const second = buildApp({ db, clock: now, badKeyLimiter: new LoginLimiter(100_000), logger: false });
    await second.ready();
    try {
      expect((await get(old.id)).ip).toBeNull();
    } finally {
      await second.close();
    }
  });

  it("a failing address erase stops neither startup nor the other sweeps", async () => {
    const p = await person(app);
    await db.update(sessions).set({ expiresAt: new Date(T - 1) }).where(eq(sessions.id, sessionKey(p.sid)));
    const [a] = await db.insert(agents).values({
      ownerUserId: ownerId, name: "Sweepme", keyLastUsedAt: new Date(T - 91 * DAY), keyLastUsedIp: "198.51.100.9",
    }).returning();
    const old = await row(91 * DAY);
    // Every UPDATE of audit_log throws: the audit step fails; sessions and the key addresses must still be swept.
    const broken = new Proxy(db, {
      get(target, prop) {
        if (prop === "update") {
          return (table: unknown) => {
            if (table === auditLog) throw new Error("audit_log is unwritable in this test");
            return target.update(table as typeof agents);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as Db;
    const second = buildApp({ db: broken, clock: now, badKeyLimiter: new LoginLimiter(100_000), logger: false });
    await second.ready();
    try {
      expect((await get(old.id)).ip).toBe("203.0.113.9");
      expect(await db.select().from(sessions).where(eq(sessions.id, sessionKey(p.sid)))).toHaveLength(0);
      expect((await db.select().from(agents).where(eq(agents.id, a.id)))[0].keyLastUsedIp).toBeNull();
    } finally {
      await second.close();
    }
  });
});
