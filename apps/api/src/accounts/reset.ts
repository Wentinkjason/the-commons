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
// How to tell it works: accounts/reset-code.test.ts, accounts/reset-twins.test.ts, e2e/account-security.mjs.
// What makes it stale: an email service (the code could then go by mail), or codes that carry more than "may set a
// password" (a sign-in, a role).
// LOCK ORDER (core/common.ts "Outside the chain"): a use takes its password_resets row (the conditional UPDATE), then the
// person's users row (UPDATE), then their sessions rows (DELETE), then an audit row; a make deletes and inserts
// password_resets rows and an audit row. None touches a step 1-3 row, and nothing holding a users or sessions row waits
// on a password_resets row (CHANGE PASSWORD takes the users row, then sessions), so no cycle can close.
import { and, eq, gt, isNull, lte, sql } from "drizzle-orm";
import {
  ACCOUNT_SENTENCES, EMAIL_MAX, RESET_CODE_HOURS, formatInviteCode, type Actor, type CreatedResetCode,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, passwordResets, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import type { RequestMeta } from "../core/common.js";
import { stampAt } from "../core/clock.js";
import { codeHashOf, hashInviteCode, newInviteCode } from "../beta/site-invites.js";
import { hashPassword, sharedPasswordWork, type PasswordWork } from "./password.js";
import { checkPassword, EMAIL_LONG, normalizeEmail } from "./service.js";
import { deleteUserSessions } from "./sessions.js";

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
  const email = normalizeEmail(typeof rawEmail === "string" ? rawEmail : "");
  if (!email) throw new HttpError(400, RESET_EMAIL_EMPTY);
  if (email.length > EMAIL_MAX) throw new HttpError(400, EMAIL_LONG);
  const [person] = await db.select({ id: users.id, name: users.displayName, email: users.email }).from(users).where(eq(users.email, email)).limit(1);
  if (!person) throw new HttpError(404, ACCOUNT_SENTENCES.noAccount);
  const expiresAt = new Date(now + RESET_CODE_MS);
  for (let attempt = 0; ; attempt++) {
    const code = newInviteCode();
    try {
      await db.transaction(async (tx) => {
        await tx.delete(passwordResets).where(and(eq(passwordResets.userId, person.id), isNull(passwordResets.usedAt)));
        const [row] = await tx.insert(passwordResets).values({
          userId: person.id, codeHash: hashInviteCode(code), createdBy: admin.id, createdAt: new Date(now), expiresAt,
        }).returning({ id: passwordResets.id });
        await tx.insert(auditLog).values({
          actorType: admin.type, actorId: admin.id, action: "auth.reset_code.create", target: `user:${person.id}`, ip: meta.ip, at: stampAt(now),
        });
        return row;
      });
      return { code: formatInviteCode(code), expiresAt: expiresAt.toISOString(), user: person };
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
                  and r.expires_at > ${now.toISOString()}::timestamptz, false) as ok,
         r.id as reset_id, u.id as user_id
  from (select 1) one
  left join lateral (select x.id, x.email from (
      (select id, email from users where email >= ${email} order by email limit 1)
      union all (select id, email from users order by email limit 1)) x limit 1) u on true
  left join lateral (select y.id, y.user_id, y.code_hash, y.used_at, y.expires_at from (
      (select id, user_id, code_hash, used_at, expires_at from password_resets where code_hash >= ${hash} order by code_hash limit 1)
      union all (select id, user_id, code_hash, used_at, expires_at from password_resets order by code_hash limit 1)) y limit 1) r on true`;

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
    // Once: the conditional UPDATE takes the code's row; a second use racing for it waits, then finds used_at set.
    const [taken] = await tx.update(passwordResets).set({ usedAt: at })
      .where(and(eq(passwordResets.id, resetId), eq(passwordResets.userId, userId), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, at)))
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

/** The sweep's half for codes: rows past their expiry go (used ones too: their audit rows stay). The count deleted. */
export async function sweepResetCodes(db: Db, now: number): Promise<number> {
  const gone = await db.delete(passwordResets).where(lte(passwordResets.expiresAt, new Date(now))).returning({ id: passwordResets.id });
  return gone.length;
}
