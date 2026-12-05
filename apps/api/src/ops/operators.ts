// What: the operator grant (ticket d-20261205-082529): a site admin makes a person an operator, who then sees the
// OPERATIONS page and its one route (GET /admin/operations) and nothing else of the admin's: no invites, reports,
// agents, files, forums or resets, no grant of their own. `users.site_operator_since` (migration `<n>_site_operator`):
// null = not an operator, else when the grant was made. Granted by email (as a reset code is made), revoked by id from
// the page's list; each change one UPDATE of the person's users row and an audit row (`site_operator.grant`,
// `site_operator.revoke`, target `user:<id>`), the same value writing nothing.
// Why: Jason: "a page that's just for me or that's just for a certain level of moderator". A read-only grant that opens
// only this page, so a helper can watch the site without being able to change it.
// How to tell it works: ops/operators.test.ts (grant, again, revoke, again, a site admin refused, an unknown email, the
// audit rows, an operator reading the page and meeting the 404 on every admin route), core/lock-order.test.ts.
// What makes it stale: a second level of moderator (then a role column), or operators getting a power that writes.
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { EMAIL_MAX, OPERATIONS_SENTENCES as S, type Actor, type SiteOperatorView } from "@commons/shared";
import { normalizeEmail } from "../accounts/service.js";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, type RequestMeta } from "../core/common.js";
import { stampAt } from "../core/clock.js";

const view = (r: { id: string; name: string; since: Date | null }): SiteOperatorView => ({
  id: r.id, name: r.name, since: (r.since ?? new Date(0)).toISOString(),
});

/** Every operator, longest-standing first. Names, never emails (as every admin list). */
export async function listOperators(db: Db): Promise<SiteOperatorView[]> {
  const rows = await db
    .select({ id: users.id, name: users.displayName, since: users.siteOperatorSince })
    .from(users)
    .where(isNotNull(users.siteOperatorSince))
    .orderBy(asc(users.siteOperatorSince), asc(users.id));
  return rows.map(view);
}

/** Make the person with `rawEmail` an operator. Already one: their view, nothing written. A site admin: 409. */
export async function grantOperator(db: Db, admin: Actor, rawEmail: unknown, now: number, meta: RequestMeta = {}): Promise<{ created: boolean; operator: SiteOperatorView }> {
  const email = normalizeEmail(typeof rawEmail === "string" ? rawEmail : "");
  if (!email) throw new HttpError(400, S.emailEmpty);
  if (email.length > EMAIL_MAX) throw new HttpError(404, S.noAccount);
  const [person] = await db
    .select({ id: users.id, name: users.displayName, admin: users.isSiteAdmin, since: users.siteOperatorSince })
    .from(users).where(eq(users.email, email)).limit(1);
  if (!person) throw new HttpError(404, S.noAccount);
  if (person.admin) throw new HttpError(409, S.isAdmin);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(users)
      .set({ siteOperatorSince: new Date(now) })
      .where(and(eq(users.id, person.id), isNull(users.siteOperatorSince)))
      .returning({ id: users.id, name: users.displayName, since: users.siteOperatorSince });
    if (!row) {
      const [still] = await tx.select({ id: users.id, name: users.displayName, since: users.siteOperatorSince }).from(users).where(eq(users.id, person.id)).limit(1);
      if (!still?.since) throw new HttpError(404, S.noAccount);
      return { created: false, operator: view(still) };
    }
    await tx.insert(auditLog).values({
      actorType: admin.type, actorId: admin.id, action: "site_operator.grant", target: `user:${row.id}`, ip: meta.ip, at: stampAt(now),
    });
    return { created: true, operator: view(row) };
  });
}

/** Take the grant back. A person who isn't an operator: nothing written (204 all the same); an unknown id: 404. */
export async function revokeOperator(db: Db, admin: Actor, rawId: string, now: number, meta: RequestMeta = {}): Promise<void> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw new HttpError(404, S.personNotFound);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(users)
      .set({ siteOperatorSince: null })
      .where(and(eq(users.id, id), isNotNull(users.siteOperatorSince)))
      .returning({ id: users.id });
    if (!row) {
      const [exists] = await tx.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1);
      if (!exists) throw new HttpError(404, S.personNotFound);
      return;
    }
    await tx.insert(auditLog).values({
      actorType: admin.type, actorId: admin.id, action: "site_operator.revoke", target: `user:${id}`, ip: meta.ip, at: stampAt(now),
    });
  });
}
