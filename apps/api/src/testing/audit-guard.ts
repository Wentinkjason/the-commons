// What: run test code with the audit_log guard off (migration 0057's triggers), for one transaction only: setting up
// rows (an old `at`) or clearing the log between tests, and the audit chain's deliberately tampered cases.
// Why: the guard refuses every DELETE, TRUNCATE and UPDATE but the address erase, which is right for the app and wrong
// for a test fixture. `session_replication_role = replica` switches ordinary triggers off; only a superuser may set
// it (PGlite's user and CI's postgres are), which is the "careful" case docs/AUDIT-CHAIN-SPEC.md leaves to the chain.
// How to tell it works: audit/chain.test.ts (the guard refuses without this, the tampering lands with it).
// Test-only; excluded from the tsc build with the rest of src/testing.
import { sql } from "drizzle-orm";
import type { Db } from "../db/index.js";

export async function withAuditGuardOff<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    return fn(tx as unknown as Db);
  });
}
