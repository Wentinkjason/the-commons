// What: the password reset of the owner's decision 11 (2026-12-04, TG 37223; outside review M2). There is no email
// service, so a site admin makes a one-time code for a named person (by email) on /admin/invites and gives it to them
// directly; the person types their email, the code and a new password on /reset (reached from sign-in: "Have a reset
// code?"). The code: newInviteCode's 20 characters of Crockford base32 (100 random bits), read with the invite codes'
// normalizer and stored only as sha256 (no slow hash needed at 100 bits: beta/site-invites.ts says why), good for
// RESET_CODE_HOURS (24) and once. Making a code deletes the person's unused ones (one live code a person). Using it sets
// the password and ends EVERY session of that person. Making and using are audited (`auth.reset_code.create` by the
// admin, `auth.reset_code.use` by the person; ids only, never the code).
// Why the one refusal: an unknown email, a wrong code, an expired one, a used one and someone else's all answer
// ACCOUNT_SENTENCES.resetRefused (400) after the SAME one statement (lookupSql: it reads one real users row and one real
// password_resets row whatever was typed, compared in SQL, as dms/service.ts knownSql does), so neither the answer, the
// SQL nor the time says whether an email has an account or a code exists (accounts/reset-twins.test.ts). argon2 runs
// only for a code that matched (every cheap check first: the house rule since M3). The route counts refusals per
// address before any lookup (LoginLimiter reserve/settle, M4's pattern: accounts/reset-routes.ts).
// The Admin home (2026-12-05, ticket d-20261205-233802): listResetCodes, the codes that still work for the admin's
// "Access codes" list (who for, who made it, when it ends; never the code or its hash; its query never selects the hash).
// Card #20 (2026-12-06): revokeResetCode, a site admin's revoke, mirroring beta/site-invites.ts revokeSiteInvite: one
// conditional UPDATE of `revoked_at` (its own column, never `used_at`) plus an audit row `auth.reset_code.revoke`. A
// revoked code is refused like any other (the lookup's one statement and the use's conditional UPDATE both check
// revoked_at), so a use racing a revoke fails cleanly: whichever UPDATE takes the row first wins and the other finds it
// taken (the use: 400 resetRefused, nothing changed; the revoke: 409 resetCodeUsed).
// How to tell it works: accounts/reset-code.test.ts, accounts/reset-twins.test.ts, e2e/account-security.mjs.
// What makes it stale: an email service (the code could then go by mail), or codes that carry more than "may set a
// password" (a sign-in, a role).
// LOCK ORDER (core/common.ts "Outside the chain"): a use takes its password_resets row (the conditional UPDATE), then the
// person's users row (UPDATE), then their sessions rows (DELETE), then an audit row; a make deletes and inserts
// password_resets rows, an audit row and (review B-11) the person's notifications row, last; a revoke (card #20) takes one password_resets row (the conditional UPDATE), then
// an audit row. None touches a step 1-3 row, and nothing holding a users or sessions row waits
// on a password_resets row (CHANGE PASSWORD takes the users row, then sessions), so no cycle can close.
import { and, desc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  ACCOUNT_SENTENCES, EMAIL_MAX, RESET_CODE_HOURS, RESET_CODES_LIST_MAX, formatInviteCode, type Actor, type CreatedResetCode,
  type ResetCodeList, type ResetCodeView, type RevokedResetCode,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, passwordResets, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, type RequestMeta } from "../core/common.js";
import { stampAt } from "../core/clock.js";
import { codeHashOf, hashInviteCode, newInviteCode } from "../beta/site-invites.js";
import { hashPassword, sharedPasswordWork, type PasswordWork } from "./password.js";
import { checkPassword, EMAIL_LONG, normalizeEmail } from "./service.js";
import { deleteUserSessions } from "./sessions.js";
import { addressMembers } from "../notifications/write.js";
import type { NotificationRow } from "../notifications/service.js";

export const RESET_CODE_MS = RESET_CODE_HOURS * 60 * 60 * 1000;
export const RESET_EMAIL_EMPTY = "Type the email address the person signs in with";
/** The lookup key for a code that can't be one (wrong characters or length): sha256 hex is never 64 zeros. */
const NO_CODE = "0".repeat(64);

const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);

/**
 * Site admins: a reset code for the person whose email this is. 404 ACCOUNT_SENTENCES.noAccount when nobody has it (an
 * admin may know; the route is 404 to everyone else). The person's unused codes go first; the code is returned this once.
 */
export async function makeResetCode(db: Db, admin: Actor, rawEmail: unknown, now: number, meta: RequestMeta = {}): Promise<CreatedResetCode> {
  return (await makeResetCodeNoticed(db, admin, rawEmail, now, meta)).made;
}

/**
 * makeResetCode, with the notification rows it wrote (the route publishes them after commit). Review B-11 (2026-12-06):
 * another site admin's account is refused (403 resetCodeAdmin: one admin can't take over another; the shell's
 * cli/reset-code.ts makes theirs), and the person's bell gets `account.reset_code` (from the admin, a kind no block
 * stops: notifications/can-notify.ts ALWAYS_WRITTEN), so an admin's reset is never silent. `admin` null: the shell made it
 * (cli/reset-code.ts: any account, created_by NULL, no audit row since the shell is the record; the bell line is written).
 */
export async function makeResetCodeNoticed(
  db: Db, admin: Actor | null, rawEmail: unknown, now: number, meta: RequestMeta = {},
): Promise<{ made: CreatedResetCode; created: NotificationRow[] }> {
  const email = normalizeEmail(typeof rawEmail === "string" ? rawEmail : "");
  if (!email) throw new HttpError(400, RESET_EMAIL_EMPTY);
  if (email.length > EMAIL_MAX) throw new HttpError(400, EMAIL_LONG);
  const [found] = await db.select({ id: users.id, name: users.displayName, email: users.email, admin: users.isSiteAdmin })
    .from(users).where(eq(users.email, email)).limit(1);
  if (!found) throw new HttpError(404, ACCOUNT_SENTENCES.noAccount);
  if (admin && found.admin && found.id !== admin.id) throw new HttpError(403, ACCOUNT_SENTENCES.resetCodeAdmin);
  const person = { id: found.id, name: found.name, email: found.email };
  const expiresAt = new Date(now + RESET_CODE_MS);
  for (let attempt = 0; ; attempt++) {
    const code = newInviteCode();
    try {
      const created = await db.transaction(async (tx) => {
        await tx.delete(passwordResets).where(and(eq(passwordResets.userId, person.id), isNull(passwordResets.usedAt)));
        const [row] = await tx.insert(passwordResets).values({
          userId: person.id, codeHash: hashInviteCode(code), createdBy: admin?.id ?? null, createdAt: new Date(now), expiresAt,
        }).returning({ id: passwordResets.id });
        if (admin) {
          await tx.insert(auditLog).values({
            actorType: admin.type, actorId: admin.id, action: "auth.reset_code.create", target: `user:${person.id}`, ip: meta.ip, at: stampAt(now),
          });
        }
        // Review B-11: the person hears of it, whoever made it (an admin, themselves, the shell).
        const from: Actor = admin ?? { type: "user", id: person.id };
        const told = await addressMembers(tx, { now: () => new Date(now) }, from, [{ type: "user", id: person.id }], {
          kind: "account.reset_code", payload: { resetId: row.id },
        });
        return told.created;
      });
      return { made: { code: formatInviteCode(code), expiresAt: expiresAt.toISOString(), user: person }, created };
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      if (attempt === 0 && (e?.code === "23505" || e?.cause?.code === "23505")) continue; // two codes, one hash: 2^-100
      throw err;
    }
  }
}

/**
 * Everything a reset decides on, in ONE statement, the same for any email and any code: the users row at or after the
 * email in its unique index (else the first), the password_resets row at or after the code's hash (else the first), and
 * whether they make a live code for that person. A plain lookup would be an index miss for an unknown email or code and
 * a hit plus a heap fetch for a real one (dms/service.ts knownSql measured about 40 us on PGlite).
 */
const lookupSql = (email: string, hash: string, now: Date) => sql`
  select coalesce(u.email = ${email} and r.code_hash = ${hash} and r.user_id = u.id and r.used_at is null
                  and r.revoked_at is null and r.expires_at > ${now.toISOString()}::timestamptz, false) as ok,
         r.id as reset_id, u.id as user_id
  from (select 1) one
  left join lateral (select x.id, x.email from (
      (select id, email from users where email >= ${email} order by email limit 1)
      union all (select id, email from users order by email limit 1)) x limit 1) u on true
  left join lateral (select y.id, y.user_id, y.code_hash, y.used_at, y.revoked_at, y.expires_at from (
      (select id, user_id, code_hash, used_at, revoked_at, expires_at from password_resets where code_hash >= ${hash} order by code_hash limit 1)
      union all (select id, user_id, code_hash, used_at, revoked_at, expires_at from password_resets order by code_hash limit 1)) y limit 1) r on true`;

/**
 * POST /auth/reset's work: the new password set and every session of the person ended, or 400 resetRefused. Cheap
 * checks (the email's length, the new password's length) come before the lookup; argon2 only after a code matched.
 * Returns the person and the stored keys of the sessions it ended.
 */
export async function resetWithCode(
  db: Db, input: { email: string; code: string; newPassword: string }, meta: RequestMeta, now: number,
  work: PasswordWork = sharedPasswordWork,
): Promise<{ userId: string; ended: string[] }> {
  const email = normalizeEmail(input.email);
  if (email.length > EMAIL_MAX) throw new HttpError(400, EMAIL_LONG);
  checkPassword(input.newPassword);
  const hash = codeHashOf(input.code) ?? NO_CODE;
  const at = new Date(now);
  const [found] = rowsOf<{ ok: boolean; reset_id: string | null; user_id: string | null }>(await db.execute(lookupSql(email, hash, at)));
  if (!found?.ok || !found.reset_id || !found.user_id) throw new HttpError(400, ACCOUNT_SENTENCES.resetRefused);
  const resetId = found.reset_id;
  const userId = found.user_id;
  const passwordHash = await work.run(() => hashPassword(input.newPassword));
  return db.transaction(async (tx) => {
    // Once: the conditional UPDATE takes the code's row; a second use racing for it waits, then finds used_at set. A
    // revoke that landed after the lookup (card #20) leaves revoked_at set, so this finds nothing and refuses too.
    const [taken] = await tx.update(passwordResets).set({ usedAt: at })
      .where(and(
        eq(passwordResets.id, resetId), eq(passwordResets.userId, userId), isNull(passwordResets.usedAt), isNull(passwordResets.revokedAt),
        gt(passwordResets.expiresAt, at),
      ))
      .returning({ id: passwordResets.id });
    if (!taken) throw new HttpError(400, ACCOUNT_SENTENCES.resetRefused);
    await tx.update(users).set({ passwordHash }).where(eq(users.id, userId));
    const ended = await deleteUserSessions(tx, userId);
    await tx.insert(auditLog).values({
      actorType: "user", actorId: userId, action: "auth.reset_code.use", target: `user:${userId}`, ip: meta.ip, at: stampAt(now),
    });
    return { userId, ended };
  });
}

/**
 * The Admin home (ticket d-20261205-233802, docs/ADMIN.md): the codes that still work (not used, not expired), newest
 * first, at most RESET_CODES_LIST_MAX. A read only: no code (only its hash is kept, and the hash isn't sent either), no
 * revoke. Whose it is (name and email, as the make answer said) and who made it.
 */
export async function listResetCodes(db: Db, now: number): Promise<ResetCodeList> {
  const rows = await viewQuery(db)
    .where(and(isNull(passwordResets.usedAt), isNull(passwordResets.revokedAt), gt(passwordResets.expiresAt, new Date(now))))
    .orderBy(desc(passwordResets.createdAt), desc(passwordResets.id))
    .limit(RESET_CODES_LIST_MAX + 1);
  return { codes: rows.slice(0, RESET_CODES_LIST_MAX).map(viewOf), more: rows.length > RESET_CODES_LIST_MAX };
}

/**
 * The columns a view is made of, and nothing else: never `code_hash` (card #20: reset-code.test.ts reads the SQL), so the
 * hash can't reach an answer by a later change to a map.
 */
function viewQuery(db: Db) {
  const maker = alias(users, "maker");
  return db
    .select({
      id: passwordResets.id, createdAt: passwordResets.createdAt, expiresAt: passwordResets.expiresAt, usedAt: passwordResets.usedAt,
      revokedAt: passwordResets.revokedAt, userId: users.id, userName: users.displayName, userEmail: users.email, makerId: maker.id,
      makerName: maker.displayName,
    })
    .from(passwordResets)
    .innerJoin(users, eq(users.id, passwordResets.userId))
    .leftJoin(maker, eq(maker.id, passwordResets.createdBy))
    .$dynamic();
}
type ViewRow = Awaited<ReturnType<typeof viewQuery>>[number];
const viewOf = (r: ViewRow): ResetCodeView => ({
  id: r.id,
  user: { id: r.userId, name: r.userName, email: r.userEmail },
  createdBy: r.makerId && r.makerName !== null ? { id: r.makerId, name: r.makerName } : null,
  createdAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt.toISOString(),
});

/**
 * Card #20 (2026-12-06): a site admin revokes a reset code, as revokeSiteInvite does an invite. One conditional UPDATE
 * (not revoked, not used) sets revoked_at, with an audit row `auth.reset_code.revoke` (target `password_reset:<id>`, never
 * the code). Again: the same answer, the first revokedAt, no second audit row. No such code (a malformed id, one swept
 * after its expiry, or one deleted by a newer code for the same person): 404 resetCodeNotFound. Used first: 409
 * resetCodeUsed, nothing changed (a use racing this revoke takes the row first, or finds revoked_at set and refuses).
 */
export async function revokeResetCode(db: Db, actor: Actor, rawId: string, now: number, meta: RequestMeta = {}): Promise<RevokedResetCode> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw new HttpError(404, ACCOUNT_SENTENCES.resetCodeNotFound);
  await db.transaction(async (tx) => {
    const [changed] = await tx.update(passwordResets).set({ revokedAt: new Date(now) })
      .where(and(eq(passwordResets.id, id), isNull(passwordResets.revokedAt), isNull(passwordResets.usedAt)))
      .returning({ id: passwordResets.id });
    if (changed) {
      await tx.insert(auditLog).values({
        actorType: actor.type, actorId: actor.id, action: "auth.reset_code.revoke", target: `password_reset:${id}`, ip: meta.ip, at: stampAt(now),
      });
    }
  });
  const [row] = await viewQuery(db).where(eq(passwordResets.id, id)).limit(1);
  if (!row) throw new HttpError(404, ACCOUNT_SENTENCES.resetCodeNotFound);
  if (!row.revokedAt) throw new HttpError(409, ACCOUNT_SENTENCES.resetCodeUsed);
  return { ...viewOf(row), revokedAt: row.revokedAt.toISOString() };
}

/** The sweep's half for codes: rows past their expiry go (used ones too: their audit rows stay). The count deleted. */
export async function sweepResetCodes(db: Db, now: number): Promise<number> {
  const gone = await db.delete(passwordResets).where(lte(passwordResets.expiresAt, new Date(now))).returning({ id: passwordResets.id });
  return gone.length;
}
