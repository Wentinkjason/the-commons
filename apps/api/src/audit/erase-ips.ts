// What: the 90-day address erase (FIXES item 3; the site owner's yes 2026-12-07). Every IP address the database keeps
// is set to NULL IP_KEEP_DAYS after the action it came from, and nothing else in its row changes (who, what, when stay):
//   - audit_log.ip, by the row's `at` (a ten-minute summary row's `at` is its window's start, so it goes up to ten
//     minutes early, never late). In batches of `batch` rows, at most `maxBatches` a run: each batch is its own short
//     UPDATE, so the first run on a log that has years of addresses holds no long lock and can't stall startup; what is
//     left goes at the next run, an hour later. The partial index audit_log_ip_at (migration 0056) holds only rows
//     still carrying an address, so a run with nothing to do is one cheap index probe.
//   - agents.key_last_used_ip by key_last_used_at, oauth_grants.last_used_ip by last_used_at (both are re-stamped at
//     least once a minute while the address stays in use), oauth_clients.created_ip by created_at. These tables are
//     small (one row an agent, a grant, a registered client): one UPDATE each.
// Run at start and hourly by the sweep in accounts/routes.ts, each step on its own so one failing never stops another.
// An account delete erases that person's audit addresses at once (accounts/delete.ts).
// Why: /privacy promised a set time; before this, addresses were kept with no end date.
// Effect on readers: agents/auth.ts touchKey and oauth/service.ts touchGrant look for an earlier `*.new_ip` row with
// the same address; an erased row matches nothing, so a key back on an address unused for 90 days writes `new_ip` once
// more (the address has been forgotten). The owner's agent card says when the key was last used, without the address.
// How to tell it works: `npm test -w apps/api -- erase-ips` (fake clock: 89 days stays, 90 and 91 go, batches, the cap
// per run, a second run changes nothing, a failing step leaves the other sweeps running).
// What makes it stale: a new column that stores an address (add it here and to the test), or IP_KEEP_DAYS changing
// (apps/web/src/legal/privacy.md says the number).
import { and, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { agents, auditLog, oauthClients, oauthGrants } from "../db/schema.js";

/** How long an address is kept after the action it came from. The privacy page says this number. */
export const IP_KEEP_DAYS = 90;
export const IP_KEEP_MS = IP_KEEP_DAYS * 24 * 60 * 60 * 1000;
/** Rows one UPDATE erases. */
export const IP_ERASE_BATCH = 2000;
/** Batches one run does at most (100,000 rows); the rest wait for the next run. */
export const IP_ERASE_MAX_BATCHES = 50;

/** The newest moment whose addresses are now due: an action at or before it is IP_KEEP_DAYS old or older. */
const cutoffOf = (now: Date) => new Date(now.getTime() - IP_KEEP_MS);

/**
 * Erase audit_log.ip on rows IP_KEEP_DAYS old or older. `erased` is how many rows changed; `more` is true when the run
 * stopped at maxBatches with rows still due (the next run carries on).
 */
export async function eraseOldAuditIps(
  db: Db, now: Date, o: { batch?: number; maxBatches?: number } = {},
): Promise<{ erased: number; more: boolean }> {
  const batch = o.batch ?? IP_ERASE_BATCH;
  const maxBatches = o.maxBatches ?? IP_ERASE_MAX_BATCHES;
  const cutoff = cutoffOf(now);
  let erased = 0;
  for (let i = 0; i < maxBatches; i++) {
    const due = db.select({ id: auditLog.id }).from(auditLog)
      .where(and(isNotNull(auditLog.ip), lte(auditLog.at, cutoff)))
      .limit(batch);
    const done = await db.update(auditLog).set({ ip: null }).where(inArray(auditLog.id, due)).returning({ id: auditLog.id });
    erased += done.length;
    if (done.length < batch) return { erased, more: false };
  }
  // The cap was reached with every batch full: look once whether anything is still due.
  const [left] = await db.select({ id: auditLog.id }).from(auditLog)
    .where(and(isNotNull(auditLog.ip), lte(auditLog.at, cutoff))).limit(1);
  return { erased, more: !!left };
}

/**
 * Erase the addresses kept beside keys and OAuth clients once their time is IP_KEEP_DAYS old or older (a stored address
 * with no time beside it, left by older code, goes too). Returns how many rows changed in each table.
 */
export async function eraseOldKeyIps(db: Db, now: Date): Promise<{ agentKeys: number; oauthGrants: number; oauthClients: number }> {
  const cutoff = cutoffOf(now);
  const a = await db.update(agents).set({ keyLastUsedIp: null })
    .where(and(isNotNull(agents.keyLastUsedIp), or(isNull(agents.keyLastUsedAt), lte(agents.keyLastUsedAt, cutoff))))
    .returning({ id: agents.id });
  const g = await db.update(oauthGrants).set({ lastUsedIp: null })
    .where(and(isNotNull(oauthGrants.lastUsedIp), or(isNull(oauthGrants.lastUsedAt), lte(oauthGrants.lastUsedAt, cutoff))))
    .returning({ id: oauthGrants.id });
  const c = await db.update(oauthClients).set({ createdIp: null })
    .where(and(isNotNull(oauthClients.createdIp), lte(oauthClients.createdAt, cutoff)))
    .returning({ id: oauthClients.id });
  return { agentKeys: a.length, oauthGrants: g.length, oauthClients: c.length };
}
