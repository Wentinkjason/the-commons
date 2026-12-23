// What: the audit:verify CLI (docs/AUDIT-CHAIN-SPEC.md). Intact: one line, exit 0. Broken: the first broken place,
// exit 1. --expect: the kept seal (full hash, or the backup tag's 16 hex) must match; a wrong one is exit 1. A bad
// argument, a store it can't open and a store without migration 0057 are exit 2 and check nothing. It changes nothing.
// Why: the chain is only worth something when someone runs the check and believes its exit code.
// How to tell it works: `npm test -w apps/api -- audit-verify`.
// What makes it stale: the CLI's words (the backup docs and DEPLOY.md quote them).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Db } from "../db/index.js";
import { schema } from "../db/index.js";
import { auditLog } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { withAuditGuardOff } from "../testing/audit-guard.js";
import { sealAudit } from "../audit/chain.js";
import { main, parseArgs, USAGE, type AuditVerifyDeps } from "./audit-verify.js";

const T = Date.UTC(2027, 3, 1);
const ACTOR = "00000000-0000-4000-8000-000000000001";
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
  await db.insert(auditLog).values(Array.from({ length: 12 }, (_, i) => ({
    actorType: "user" as const, actorId: ACTOR, action: `act.${i}`, ip: "203.0.113.4", at: new Date(T - 86_400_000 + i * 1000),
  })));
  await sealAudit(db, new Date(T), { batch: 5 });
  await db.insert(auditLog).values({ actorType: "user", actorId: ACTOR, action: "late.enough", at: new Date(T) });
});

function deps(store: Db = db) {
  const out: string[] = [];
  const err: string[] = [];
  let closed = 0;
  const d: AuditVerifyDeps = {
    open: async () => ({ db: store, describe: "PGlite (test)", close: async () => { closed++; }, migrate: async () => { throw new Error("verify must not migrate"); } }),
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  };
  return { d, out, err, closed: () => closed };
}

const newestHash = async () => {
  const res = await db.execute(sql`select hash from audit_seals order by seq desc limit 1`);
  return ((res as unknown as { rows: { hash: string }[] }).rows)[0].hash;
};

describe("audit:verify", () => {
  it("intact: one line naming the seals, the rows waiting and the newest seal; exit 0; the store closed", async () => {
    const t = deps();
    expect(await main([], {}, t.d)).toBe(0);
    expect(t.out[0]).toBe("Store: PGlite (test)");
    expect(t.out[1]).toMatch(/^audit chain intact: 3 seal\(s\), 12 row\(s\); 1 newer row\(s\) not sealed yet \(since .*\); newest seal #3 [0-9a-f]{64}$/);
    expect(t.closed()).toBe(1);
  });

  it("broken: the first broken place, exit 1", async () => {
    const [r] = await db.select().from(auditLog).where(eq(auditLog.action, "act.7"));
    await withAuditGuardOff(db, (tx) => tx.update(auditLog).set({ action: "nothing.happened" }).where(eq(auditLog.id, r.id)));
    const t = deps();
    expect(await main([], {}, t.d)).toBe(1);
    expect(t.out[1]).toMatch(new RegExp(`^audit chain BROKEN: seal #2 .*row ${r.id} at position 3 is not what was sealed`));
    expect(t.out[2]).toBe("(checked before it: 1 seal(s), 5 row(s))");
  });

  it("--expect: the full hash or the backup tag's 16 hex pass; another hash or a missing seal is exit 1", async () => {
    const hash = await newestHash();
    for (const arg of [`3:${hash}`, `3:${hash.slice(0, 16)}`, `2:${(await db.execute(sql`select hash from audit_seals where seq = 2`) as unknown as { rows: { hash: string }[] }).rows[0].hash}`]) {
      const t = deps();
      expect(await main(["--", "--expect", arg], {}, t.d)).toBe(0);
      expect(t.out[1]).toMatch(/matches the kept seal/);
    }
    const wrong = deps();
    expect(await main(["--expect", `3:${"0".repeat(16)}`], {}, wrong.d)).toBe(1);
    expect(wrong.out[1]).toBe("audit chain BROKEN: seal #3 is not the one kept off the box (the chain was re-sealed)");
    const gone = deps();
    expect(await main(["--expect", `9:${hash}`], {}, gone.d)).toBe(1);
    expect(gone.out[1]).toMatch(/the seal kept off the box, #9, is not in the chain/);
  });

  it("a bad argument: the usage, exit 2, nothing opened", async () => {
    expect(parseArgs(["--fix"])).toBe(USAGE);
    expect(parseArgs(["--expect", "3:xyz"])).toMatch(/--expect takes/);
    expect(parseArgs(["--expect", "3:abcd"])).toMatch(/--expect takes/); // under 16 hex: too short to mean anything
    let opened = 0;
    const t = deps();
    t.d.open = async () => { opened++; throw new Error("no"); };
    expect(await main(["--fix"], {}, t.d)).toBe(2);
    expect(opened).toBe(0);
    expect(await main([], {}, t.d)).toBe(2);
    expect(t.err.at(-1)).toBe("Couldn't open the store: no");
  });

  it("a store without migration 0057: said so, exit 2", async () => {
    const client = new PGlite();
    try {
      const bare = drizzle(client, { schema }) as unknown as Db;
      await client.exec("create table audit_log (id uuid primary key, at timestamptz)");
      const t = deps(bare);
      expect(await main([], {}, t.d)).toBe(2);
      expect(t.err[0]).toMatch(/no audit chain yet \(migration 0057/);
    } finally {
      await client.close();
    }
  });
});
