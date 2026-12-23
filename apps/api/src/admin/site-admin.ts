// What: setting and clearing users.is_site_admin, the flag the two shell commands change (cli/make-admin.ts grants,
// cli/revoke-admin.ts takes it away; cli/site-admin.ts runs both). Each change is one UPDATE and one audit row in one
// transaction, through core/common.ts audit(): action `site_admin.grant.shell` or `site_admin.revoke.shell`, target
// `user:<id>`, no room, no address. The same value again writes nothing.
// The audit row's actor: the shell has no user, and audit_log.actor_id is NOT NULL, so the row names the person it was
// done to as both actor and target, and the action's `.shell` says it came from the box's shell, not from them. Readers
// that treat the actor as "who did this" read SHELL_ACTIONS apart: the person's data export (accounts/export.ts says
// `who: "the server's shell"` and gives no address) and the "active people" count (beta/numbers.ts leaves them out).
// No fake user and no migration (audit_log's schema is another change's).
// Revoke refuses to take the flag from the last site admin unless `allowLast` (the CLI's --last): with none left, nobody
// can open the admin pages until make-admin runs again. Every site admin's row is locked (FOR UPDATE, id order) before
// the count, so two revokes at once can't each see the other still there (QUALITY Q02).
// Why: the outside review (approved 2026-12-07): the flag was granted with no record and taken away by a hand UPDATE.
// How to tell it works: cli/make-admin.test.ts (the grant's row), cli/revoke-admin.test.ts (revoke, the last-admin
// refusal, two at once, power gone on the next request), accounts/export.test.ts, beta/numbers.test.ts.
// What makes it stale: an admin route that grants or revokes the flag (then the actor is that admin, not the person), a
// "system" actor type in audit_log (then the rows can say so in the actor), a second admin level.
import { asc, and, eq } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { normalizeEmail } from "../accounts/service.js";
import { audit, type Tx } from "../core/common.js";
import type { Clocked } from "../core/clock.js";

/** The flag set at the server's shell (cli/make-admin.ts). */
export const SITE_ADMIN_GRANT_SHELL = "site_admin.grant.shell";
/** The flag taken away at the server's shell (cli/revoke-admin.ts). */
export const SITE_ADMIN_REVOKE_SHELL = "site_admin.revoke.shell";
/** Audit actions whose actor is the person the shell acted on, not someone who acted. */
export const SHELL_ACTIONS: readonly string[] = [SITE_ADMIN_GRANT_SHELL, SITE_ADMIN_REVOKE_SHELL];
/** How the person's data export names the actor of a SHELL_ACTIONS row. */
export const SHELL_WHO = "the server's shell";

export type SiteAdminResult =
  | { result: "unknown" }
  | { result: "made" | "already" | "taken" | "not" | "last"; id: string; name: string; adminsLeft?: number };

/**
 * Every site admin's id, each row locked FOR UPDATE in id order: the count the last-admin rules read (revoke here, and
 * DELETE MY ACCOUNT, accounts/delete.ts). Locking the whole set before counting is what stops two at once each seeing
 * the other still there; one order everywhere keeps two of them from waiting on each other.
 */
export async function lockSiteAdmins(tx: Tx): Promise<string[]> {
  const rows = await tx.select({ id: users.id }).from(users).where(eq(users.isSiteAdmin, true)).orderBy(asc(users.id)).for("update");
  return rows.map((r) => r.id);
}

/** Find the person by email (folded like login). */
async function find(db: Db | Tx, email: string) {
  const [u] = await db
    .select({ id: users.id, name: users.displayName, admin: users.isSiteAdmin })
    .from(users)
    .where(eq(users.email, normalizeEmail(email)))
    .limit(1);
  return u;
}

/** Set the flag and write its audit row. `already` when it was set: nothing written. */
export async function grantSiteAdmin(db: Db, email: string, clock: Clocked = {}): Promise<SiteAdminResult> {
  const u = await find(db, email);
  if (!u) return { result: "unknown" };
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(users)
      .set({ isSiteAdmin: true })
      .where(and(eq(users.id, u.id), eq(users.isSiteAdmin, false)))
      .returning({ id: users.id });
    if (!row) return { result: "already" as const, id: u.id, name: u.name };
    await audit(tx, clock, { type: "user", id: u.id }, SITE_ADMIN_GRANT_SHELL, {}, undefined, `user:${u.id}`);
    return { result: "made" as const, id: u.id, name: u.name };
  });
}

/**
 * Clear the flag and write its audit row. `not` when it wasn't set; `last` (nothing written) when they are the only
 * site admin and `allowLast` is not given. `adminsLeft` on `taken`: how many site admins remain.
 */
export async function revokeSiteAdmin(db: Db, email: string, opts: { allowLast?: boolean } & Clocked = {}): Promise<SiteAdminResult> {
  const u = await find(db, email);
  if (!u) return { result: "unknown" };
  return db.transaction(async (tx) => {
    // Every site admin's row, locked in id order before counting (the aggregate is what the rule protects).
    const admins = (await lockSiteAdmins(tx)).map((id) => ({ id }));
    if (!admins.some((a) => a.id === u.id)) return { result: "not" as const, id: u.id, name: u.name };
    if (admins.length <= 1 && !opts.allowLast) return { result: "last" as const, id: u.id, name: u.name };
    await tx.update(users).set({ isSiteAdmin: false }).where(eq(users.id, u.id));
    await audit(tx, opts, { type: "user", id: u.id }, SITE_ADMIN_REVOKE_SHELL, {}, undefined, `user:${u.id}`);
    return { result: "taken" as const, id: u.id, name: u.name, adminsLeft: admins.length - 1 };
  });
}
