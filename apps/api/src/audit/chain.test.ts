// What: the audit chain (docs/AUDIT-CHAIN-SPEC.md, migration 0057). The guard refuses changing or removing audit rows
// and seals; with the guard switched off (testing/audit-guard.ts, the "not careful" writer who can), verify names the
// first broken place for a changed action, a changed time, a deleted row, an inserted old row, a swapped pair, a
// changed address, a changed seal and a removed newest seal (with the seal kept off the box). The legitimate changes
// do NOT trip it: the 90-day address erase, an account delete, summary rows, a rolled-back write, two sealers at once.
// Why: the outside security review (approved 2026-12-07).
// How to tell it works: `npm test -w apps/api -- audit/chain`. The 200,000-row cost: `AUDIT_CHAIN_COST=1 npm test -w
// apps/api -- audit/chain` (skipped otherwise; it takes about a minute).
// What makes it stale: a new audit_log column (add it to rowDigest and a tampered case here).
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema } from "../db/index.js";
import { DELETE_CONFIRM_WORD } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, auditSeals } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { withAuditGuardOff } from "../testing/audit-guard.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { eraseOldAuditIps, IP_KEEP_MS } from "./erase-ips.js";
import { AuditSummaries, SUMMARY_WINDOW_MS } from "./summaries.js";
import { SEAL_LAG_MS, sealAudit, verifyAudit } from "./chain.js";

const DAY = 24 * 60 * 60 * 1000;
const T = Date.UTC(2027, 3, 1);
const ACTOR = "00000000-0000-4000-8000-000000000001";
const ROOM = "00000000-0000-4000-8000-0000000000aa";
let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => {
  await close?.();
});
beforeEach(async () => {
  await withAuditGuardOff(db, async (tx) => {
    await tx.execute(sql`truncate audit_log`);
    await tx.execute(sql`truncate audit_seals`);
  });
});

/** `n` rows a second apart, the first at `start`, each with an address; returns them in (at, id) order. */
async function rows(n: number, start = T - 10 * DAY) {
  const values = Array.from({ length: n }, (_, i) => ({
    actorType: "user" as const, actorId: ACTOR, action: `act.${i}`, roomId: ROOM, target: `thing:${i}`,
    ip: `203.0.113.${i % 250}`, at: new Date(start + i * 1000),
  }));
  const out = [];
  for (let i = 0; i < values.length; i += 500) out.push(...await db.insert(auditLog).values(values.slice(i, i + 500)).returning());
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}
const sealNow = (o: { batch?: number } = {}) => sealAudit(db, new Date(T), { batch: o.batch ?? 10 });
const tamper = (fn: (tx: Db) => Promise<unknown>) => withAuditGuardOff(db, async (tx) => { await fn(tx); });

describe("the guard (migration 0057)", () => {
  it("refuses changing, deleting or truncating audit rows, and changing or removing seals", async () => {
    const [r] = await rows(3);
    await sealNow();
    await expect(db.update(auditLog).set({ action: "nothing.happened" }).where(eq(auditLog.id, r.id))).rejects.toThrow(/append-only/);
    await expect(db.update(auditLog).set({ ip: "198.51.100.1" }).where(eq(auditLog.id, r.id))).rejects.toThrow(/append-only/);
    await expect(db.update(auditLog).set({ ip: null, at: new Date(T) }).where(eq(auditLog.id, r.id))).rejects.toThrow(/append-only/);
    await expect(db.delete(auditLog).where(eq(auditLog.id, r.id))).rejects.toThrow(/append-only/);
    await expect(db.execute(sql`truncate audit_log`)).rejects.toThrow(/append-only/);
    await expect(db.update(auditSeals).set({ hash: "0" })).rejects.toThrow(/append-only/);
    await expect(db.delete(auditSeals)).rejects.toThrow(/append-only/);
    await expect(db.execute(sql`truncate audit_seals`)).rejects.toThrow(/append-only/);
    expect(await db.select().from(auditLog)).toHaveLength(3);
    expect((await verifyAudit(db)).ok).toBe(true);
  });

  it("makes each address's salt and commitment itself, whatever the insert sent; erasing takes the salt too", async () => {
    const [r] = await db.insert(auditLog).values({
      actorType: "user", actorId: ACTOR, action: "a", ip: "203.0.113.7", ipSalt: "00", ipCommit: "ff", at: new Date(T - DAY),
    }).returning();
    expect(r.ipSalt).toMatch(/^[0-9a-f]{32}$/);
    expect(r.ipCommit).toMatch(/^[0-9a-f]{64}$/);
    const [none] = await db.insert(auditLog).values({ actorType: "user", actorId: ACTOR, action: "b", ipSalt: "00", ipCommit: "ff" }).returning();
    expect([none.ipSalt, none.ipCommit]).toEqual([null, null]);
    await db.update(auditLog).set({ ip: null }).where(eq(auditLog.id, r.id));
    const [after] = await db.select().from(auditLog).where(eq(auditLog.id, r.id));
    expect([after.ip, after.ipSalt, after.ipCommit]).toEqual([null, null, r.ipCommit]);
  });
});

describe("sealing and verify", () => {
  it("seals in batches, in (at, id) order, and verify reads intact", async () => {
    await rows(25);
    const r = await sealNow();
    expect(r).toEqual({ seals: 3, rows: 25, more: false, raced: false });
    const v = await verifyAudit(db);
    expect(v).toMatchObject({ ok: true, seals: 3, sealedRows: 25, unsealed: 0, newest: { seq: 3 } });
    // A second run has nothing to do.
    expect((await sealNow()).seals).toBe(0);
  });

  it("leaves the newest SEAL_LAG_MS unsealed, and says how many rows wait", async () => {
    await rows(5, T - 2 * SEAL_LAG_MS);
    await rows(4, T - SEAL_LAG_MS + 1000);
    await sealNow();
    const v = await verifyAudit(db);
    expect(v).toMatchObject({ ok: true, sealedRows: 5, unsealed: 4 });
    expect(v.unsealedSince).not.toBeNull();
  });

  it("stops at maxBatches and carries on at the next run", async () => {
    await rows(35);
    expect(await sealAudit(db, new Date(T), { batch: 10, maxBatches: 2 })).toMatchObject({ seals: 2, rows: 20, more: true });
    expect(await sealAudit(db, new Date(T), { batch: 10, maxBatches: 2 })).toMatchObject({ seals: 2, rows: 15, more: false });
    expect((await verifyAudit(db)).sealedRows).toBe(35);
  });
});

describe("tampered with the guard off: verify names the first broken place", () => {
  let list: Awaited<ReturnType<typeof rows>>;
  beforeEach(async () => {
    list = await rows(30);
    await sealNow();
    expect((await verifyAudit(db)).ok).toBe(true);
  });

  it("a changed action", async () => {
    await tamper((tx) => tx.update(auditLog).set({ action: "nothing.happened" }).where(eq(auditLog.id, list[14].id)));
    const v = await verifyAudit(db);
    expect(v.ok).toBe(false);
    expect(v.broken).toMatch(/^seal #2 /);
    expect(v.broken).toContain(`row ${list[14].id} at position 5 is not what was sealed`);
  });

  it("a changed time (one microsecond, inside the same seal)", async () => {
    await tamper((tx) => tx.execute(sql`update audit_log set at = at + interval '1 microsecond' where id = ${list[3].id}`));
    const v = await verifyAudit(db);
    expect(v.broken).toMatch(/^seal #1 .*position 4 is not what was sealed/);
  });

  it("a time moved into another seal's range", async () => {
    await tamper((tx) => tx.update(auditLog).set({ at: list[25].at }).where(eq(auditLog.id, list[2].id)));
    const v = await verifyAudit(db);
    expect(v.ok).toBe(false);
    expect(v.broken).toMatch(/^seal #1 .*position 3.* is gone/);
  });

  it("a deleted row", async () => {
    await tamper((tx) => tx.delete(auditLog).where(eq(auditLog.id, list[21].id)));
    const v = await verifyAudit(db);
    expect(v.broken).toMatch(/^seal #3 .*position 2, just before row .* is gone/);
  });

  it("the last row of a seal deleted", async () => {
    await tamper((tx) => tx.delete(auditLog).where(eq(auditLog.id, list[29].id)));
    expect((await verifyAudit(db)).broken).toMatch(/^seal #3 .*sealed at position 10 and after are gone/);
  });

  it("an inserted old row (dated inside a sealed range)", async () => {
    const [x] = await db.insert(auditLog).values({
      actorType: "user", actorId: ACTOR, action: "admin.grant", target: "user:x", at: new Date(list[6].at.getTime() + 500),
    }).returning();
    const v = await verifyAudit(db);
    expect(v.broken).toMatch(/^seal #1 /);
    expect(v.broken).toContain(`row ${x.id}`);
    expect(v.broken).toContain("is not in the seal: inserted after it was sealed");
  });

  it("an inserted row dated before everything", async () => {
    await db.insert(auditLog).values({ actorType: "user", actorId: ACTOR, action: "first", at: new Date(T - 400 * DAY) });
    expect((await verifyAudit(db)).broken).toMatch(/^seal #1 \(rows from the start .*not in the seal/);
  });

  it("a swapped pair (two rows' actions traded)", async () => {
    const [a, b] = [list[11], list[12]];
    await tamper(async (tx) => {
      await tx.update(auditLog).set({ action: b.action }).where(eq(auditLog.id, a.id));
      await tx.update(auditLog).set({ action: a.action }).where(eq(auditLog.id, b.id));
    });
    expect((await verifyAudit(db)).broken).toMatch(new RegExp(`^seal #2 .*row ${a.id} at position 2 is not what was sealed`));
  });

  it("a swapped pair (two rows' times traded)", async () => {
    const [a, b] = [list[16], list[17]];
    await tamper(async (tx) => {
      await tx.update(auditLog).set({ at: b.at }).where(eq(auditLog.id, a.id));
      await tx.update(auditLog).set({ at: a.at }).where(eq(auditLog.id, b.id));
    });
    expect((await verifyAudit(db)).broken).toMatch(new RegExp(`^seal #2 .*row ${b.id} at position 7 is not what was sealed`));
  });

  it("a changed address (the hash never held it; its commitment did)", async () => {
    await tamper((tx) => tx.update(auditLog).set({ ip: "198.51.100.66" }).where(eq(auditLog.id, list[8].id)));
    expect((await verifyAudit(db)).broken).toMatch(new RegExp(`^seal #1 .*row ${list[8].id}: its address does not match its commitment`));
  });

  it("an address put back on an erased row", async () => {
    await eraseOldAuditIps(db, new Date(T + IP_KEEP_MS));
    await tamper((tx) => tx.update(auditLog).set({ ip: "203.0.113.1" }).where(eq(auditLog.id, list[0].id)));
    expect((await verifyAudit(db)).broken).toMatch(new RegExp(`row ${list[0].id}: it has an address but no salt`));
  });

  it("a changed seal, and a seal removed from the middle", async () => {
    await tamper((tx) => tx.execute(sql`update audit_seals set row_count = row_count where seq = 2`)); // a no-op is fine
    expect((await verifyAudit(db)).ok).toBe(true);
    await tamper((tx) => tx.execute(sql`update audit_seals set sealed_at = sealed_at + interval '1 second' where seq = 2`));
    expect((await verifyAudit(db)).broken).toBe("seal #2 was changed (its hash does not match what it holds)");
    await tamper((tx) => tx.execute(sql`delete from audit_seals where seq = 2`));
    expect((await verifyAudit(db)).broken).toBe("seal #2 is missing (the next one is #3)");
  });

  it("the newest seal removed: only the seal kept off the box catches it", async () => {
    const kept = (await verifyAudit(db)).newest!;
    await tamper(async (tx) => {
      await tx.delete(auditLog).where(eq(auditLog.id, list[25].id));
      await tx.execute(sql`delete from audit_seals where seq = 3`);
    });
    const plain = await verifyAudit(db);
    expect(plain).toMatchObject({ ok: true, seals: 2, unsealed: 9 }); // looks like rows not yet sealed
    expect((await verifyAudit(db, { expect: kept })).broken).toMatch(/^the seal kept off the box, #3, is not in the chain/);
  });

  it("the whole chain re-sealed after a change: only the seal kept off the box catches it", async () => {
    const kept = (await verifyAudit(db)).newest!;
    await tamper(async (tx) => {
      await tx.update(auditLog).set({ action: "nothing.happened" }).where(eq(auditLog.id, list[4].id));
      await tx.execute(sql`truncate audit_seals`);
    });
    await sealNow();
    expect((await verifyAudit(db)).ok).toBe(true);
    expect((await verifyAudit(db, { expect: kept })).broken).toBe("seal #3 is not the one kept off the box (the chain was re-sealed)");
  });
});

describe("legitimate changes do not trip it", () => {
  it("the 90-day address erase, in its batches", async () => {
    await rows(30);
    await sealNow();
    const r = await eraseOldAuditIps(db, new Date(T + IP_KEEP_MS), { batch: 7 });
    expect(r.erased).toBe(30);
    expect(await db.select().from(auditLog).where(sql`ip is not null or ip_salt is not null`)).toHaveLength(0);
    expect(await verifyAudit(db)).toMatchObject({ ok: true, sealedRows: 30 });
  });

  it("an account delete (its addresses erased at once), sealed before and after", async () => {
    const app = buildApp({ db, clock: () => new Date(T - DAY), badKeyLimiter: new LoginLimiter(100_000), sessionSweepMs: 0, logger: false });
    await app.ready();
    try {
      const ada = await person(app);
      await person(app);
      const theirs = await db.select().from(auditLog).where(eq(auditLog.actorId, ada.id));
      expect(theirs.some((r) => r.ip !== null)).toBe(true);
      await sealNow();
      const res = await ada.req("POST", "me/delete", { confirm: DELETE_CONFIRM_WORD });
      expect(res.statusCode).toBeLessThan(300);
      const after = await db.select().from(auditLog).where(eq(auditLog.actorId, ada.id));
      expect(after.filter((r) => r.ip !== null || r.ipSalt !== null)).toHaveLength(0);
      await sealAudit(db, new Date(T + DAY));
      expect(await verifyAudit(db)).toMatchObject({ ok: true, unsealed: 0 });
    } finally {
      await app.close();
    }
  });

  it("summary rows: written after their window, never sealed past a window still held", async () => {
    let now = T - DAY;
    const s = new AuditSummaries({ now: () => now });
    const agent = "00000000-0000-4000-8000-0000000000bb";
    s.record("agent.read", agent, { roomId: ROOM, ip: "203.0.113.5" });
    const windowStart = Math.floor(now / SUMMARY_WINDOW_MS) * SUMMARY_WINDOW_MS;
    // Ordinary rows before the window and a minute into it (written at once, as every other action is).
    await rows(3, T - 2 * DAY);
    await rows(1, windowStart + 60_000);
    // The sealer runs an hour later, with the window still held (a flush that kept failing): it stops before it.
    now += 60 * 60_000;
    expect(s.oldestHeld()).toBe(windowStart);
    expect(await sealAudit(db, new Date(now), { holdBefore: new Date(s.oldestHeld()!) })).toMatchObject({ rows: 3 });
    expect(await s.flush(db)).toBe(1);
    expect(s.oldestHeld()).toBeNull();
    await sealAudit(db, new Date(now + SEAL_LAG_MS * 2));
    expect(await verifyAudit(db)).toMatchObject({ ok: true, sealedRows: 5, unsealed: 0 });
  });

  it("a held window ignored would have been caught (the check above is not vacuous)", async () => {
    let now = T - DAY;
    const s = new AuditSummaries({ now: () => now });
    s.record("agent.read", "00000000-0000-4000-8000-0000000000bb", { roomId: ROOM });
    const windowStart = Math.floor(now / SUMMARY_WINDOW_MS) * SUMMARY_WINDOW_MS;
    await rows(3, T - 2 * DAY);
    await rows(1, windowStart + 60_000);
    now += 60 * 60_000;
    expect(await sealAudit(db, new Date(now))).toMatchObject({ rows: 4 });
    await s.flush(db);
    expect((await verifyAudit(db)).broken).toMatch(/agent\.read\) is not in the seal: inserted after it was sealed, or written late/);
  });

  /** `db` whose transaction() first waits for `gate`, then runs (or, with `fail`, throws): a flush held mid-write. */
  function gated(fail = false) {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let entered!: () => void;
    const inside = new Promise<void>((r) => { entered = r; });
    const wrapped = new Proxy(db, {
      get(target, prop) {
        if (prop === "transaction") {
          return async (fn: (tx: Db) => Promise<unknown>) => {
            entered();
            await gate;
            if (fail) throw new Error("the database is still down");
            return target.transaction(fn as never);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as Db;
    return { wrapped, release, inside };
  }

  it("a retried summary window being written when the seal runs is not sealed past (review 2026-12-22)", async () => {
    let now = T - DAY;
    const s = new AuditSummaries({ now: () => now });
    s.record("agent.read", "00000000-0000-4000-8000-0000000000bb", { roomId: ROOM });
    const windowStart = Math.floor(now / SUMMARY_WINDOW_MS) * SUMMARY_WINDOW_MS;
    await rows(1, windowStart + 60_000); // an ordinary row in the window, written at once
    now += 60 * 60_000; // the database was down an hour: the window is far older than SEAL_LAG_MS
    const g = gated();
    const flushing = s.flush(g.wrapped);
    await g.inside; // the window is taken and its write is open
    const held = s.oldestHeld(); // what the app's seal tick would read now
    await sealAudit(db, new Date(now), { holdBefore: held === null ? null : new Date(held) });
    g.release();
    expect(await flushing).toBe(1);
    expect(s.oldestHeld()).toBeNull();
    await sealAudit(db, new Date(now + SEAL_LAG_MS * 2));
    const v = await verifyAudit(db);
    expect(v.broken).toBeUndefined();
    expect(v).toMatchObject({ ok: true, sealedRows: 2, unsealed: 0 });
    expect(held).toBe(windowStart);
  });

  it("a failed write puts the window back before it stops counting as written; the retry lands later", async () => {
    let now = T - DAY;
    const s = new AuditSummaries({ now: () => now });
    s.record("agent.read", "00000000-0000-4000-8000-0000000000bb", { roomId: ROOM });
    const windowStart = Math.floor(now / SUMMARY_WINDOW_MS) * SUMMARY_WINDOW_MS;
    await rows(1, windowStart + 60_000);
    now += 60 * 60_000;
    const g = gated(true);
    const flushing = s.flush(g.wrapped);
    await g.inside;
    expect(s.oldestHeld()).toBe(windowStart);
    g.release();
    await expect(flushing).rejects.toThrow("still down");
    expect(s.oldestHeld()).toBe(windowStart); // held again
    await sealAudit(db, new Date(now), { holdBefore: new Date(s.oldestHeld()!) });
    now += 60_000;
    expect(await s.flush(db)).toBe(1); // the retry
    await sealAudit(db, new Date(now + SEAL_LAG_MS * 2));
    expect(await verifyAudit(db)).toMatchObject({ ok: true, sealedRows: 2, unsealed: 0 });
  });

  it("the app's sealer runs on its timer and holds before the app's own summary window", async () => {
    const summaries = new AuditSummaries({ now: () => T - DAY });
    summaries.record("agent.denied", "00000000-0000-4000-8000-0000000000bb", { status: 403 });
    const windowStart = Math.floor((T - DAY) / SUMMARY_WINDOW_MS) * SUMMARY_WINDOW_MS;
    await rows(3, T - 2 * DAY);
    await rows(2, windowStart + 60_000);
    const app = buildApp({
      db, clock: () => new Date(T), auditSummaries: summaries, auditSealMs: 25,
      badKeyLimiter: new LoginLimiter(100_000), sessionSweepMs: 0, logger: false,
    });
    await app.ready();
    try {
      for (let i = 0; i < 200 && !(await db.select().from(auditSeals)).length; i++) await new Promise((r) => setTimeout(r, 10));
      expect((await verifyAudit(db))).toMatchObject({ ok: true, sealedRows: 3, unsealed: 2 });
    } finally {
      await app.close(); // the summary's final flush writes its row (at = windowStart)
    }
    await sealAudit(db, new Date(T));
    expect(await verifyAudit(db)).toMatchObject({ ok: true, sealedRows: 6, unsealed: 0 });
  });

  it("a rolled-back write is never sealed", async () => {
    await rows(3);
    await expect(db.transaction(async (tx) => {
      await tx.insert(auditLog).values({ actorType: "user", actorId: ACTOR, action: "rolled.back", at: new Date(T - 5 * DAY) });
      throw new Error("roll back");
    })).rejects.toThrow("roll back");
    await sealNow();
    expect(await verifyAudit(db)).toMatchObject({ ok: true, sealedRows: 3 });
  });

  it("two sealers at once: one seal per number, the chain intact", async () => {
    await rows(40);
    const [a, b] = await Promise.all([sealNow(), sealNow()]);
    expect(a.rows + b.rows).toBeGreaterThanOrEqual(40);
    const seqs = (await db.select({ seq: auditSeals.seq }).from(auditSeals)).map((s) => s.seq).sort((x, y) => x - y);
    expect(seqs).toEqual([1, 2, 3, 4]);
    expect(await verifyAudit(db)).toMatchObject({ ok: true, sealedRows: 40 });
  });
});

describe("migration 0057 on a database that ran 0000-0056 and holds audit rows", () => {
  it("gives each kept address its salt and commitment, leaves erased ones bare, and the first seal takes them as they stand", async () => {
    const full = fileURLToPath(new URL("../../drizzle", import.meta.url));
    const old = mkdtempSync(join(tmpdir(), "commons-mig57-"));
    const client = new PGlite();
    try {
      cpSync(full, old, { recursive: true });
      const journal = JSON.parse(readFileSync(join(old, "meta", "_journal.json"), "utf8"));
      journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 57);
      expect(journal.entries.at(-1).tag).toBe("0056_ip_erase");
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const before = drizzle(client, { schema });
      await migrate(before, { migrationsFolder: old });
      await client.exec(`insert into audit_log (actor_type, actor_id, action, ip, at) values
        ('user', '${ACTOR}', 'kept', '203.0.113.8', '2027-01-01T00:00:00.123456Z'),
        ('user', '${ACTOR}', 'erased', null, '2026-09-01T00:00:00Z'),
        ('agent', '${ACTOR}', 'agent.read', '2001:db8::1', '2027-01-02T00:00:00Z')`);
      // Before 0057 nothing stops a delete: the guard is new.
      await client.exec(`delete from audit_log where action = 'nothing'`);

      await migrate(before, { migrationsFolder: full });
      const got = (await client.query<{ action: string; ip: string | null; ip_salt: string | null; ip_commit: string | null }>(
        "select action, ip, ip_salt, ip_commit from audit_log order by at")).rows;
      expect(got.map((r) => [r.action, r.ip_salt === null, r.ip_commit === null])).toEqual([
        ["erased", true, true], ["kept", false, false], ["agent.read", false, false],
      ]);
      for (const r of got.filter((x) => x.ip)) {
        expect(r.ip_commit).toBe(createHash("sha256").update(Buffer.concat([Buffer.from(r.ip_salt!, "hex"), Buffer.from(r.ip!)])).digest("hex"));
      }
      expect(new Set(got.map((r) => r.ip_salt)).size).toBe(3); // two salts and one NULL: each row its own salt
      const mdb = before as unknown as Db;
      await expect(client.exec(`delete from audit_log`)).rejects.toThrow(/append-only/);
      expect(await sealAudit(mdb, new Date(T))).toMatchObject({ seals: 1, rows: 3 });
      expect(await verifyAudit(mdb)).toMatchObject({ ok: true, sealedRows: 3 });
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!process.env.AUDIT_CHAIN_COST)("cost on 200,000 rows", () => {
  it("seals and verifies", async () => {
    const fill = (q: Db) => q.execute(sql`insert into audit_log (actor_type, actor_id, action, room_id, target, ip, at)
      select 'user', ${ACTOR}::uuid, 'message.create', ${ROOM}::uuid, 'message:' || g, '203.0.113.' || (g % 250),
        ${new Date(T - 30 * DAY).toISOString()}::timestamptz + g * interval '10 milliseconds'
      from generate_series(1, 200000) g`);
    // The same insert with the triggers off, for the trigger's share of the cost.
    const b0 = Date.now();
    await withAuditGuardOff(db, (tx) => fill(tx));
    const bare = Date.now() - b0;
    await withAuditGuardOff(db, (tx) => tx.execute(sql`truncate audit_log`));
    console.log(`AUDIT CHAIN COST: insert 200k with no trigger ${bare} ms`);
    const t0 = Date.now();
    await fill(db);
    const t1 = Date.now();
    const sealed = await sealAudit(db, new Date(T));
    const t2 = Date.now();
    const v = await verifyAudit(db);
    const t3 = Date.now();
    const [size] = (await db.execute(sql`select pg_total_relation_size('audit_seals') as seals,
      pg_relation_size('audit_log_at_id') as idx`) as unknown as { rows: { seals: number; idx: number }[] }).rows;
    console.log(`AUDIT CHAIN COST: insert 200k with the trigger ${t1 - t0} ms; seal ${t2 - t1} ms (${sealed.seals} seals); verify ${t3 - t2} ms; audit_seals ${size.seals} bytes; audit_log_at_id ${size.idx} bytes`);
    expect(sealed).toMatchObject({ seals: 200, rows: 200_000 });
    expect(v).toMatchObject({ ok: true, sealedRows: 200_000 });
  }, 600_000);
});
