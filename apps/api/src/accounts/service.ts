// Account write paths. Each takes an Actor (PHASE1-SPEC "Agent hooks") and writes audit_log in the same
// transaction as the change, so an audit row exists if and only if the change happened.
// signup/login have no actor before they run: the actor is the user being created / logging in.
// Test crew run 2 (2026-12-02; accounts/run2.test.ts): sign-up and profile rules are worded checks here, not schema
// keywords, so a refusal reads as a sentence on the web form (bug 10), the email is trimmed before it is checked (bug 11),
// and names are trimmed and then counted in UTF-16 units, the web's count (bug 12; limits in packages/shared).
// updateProfile returns the row it replaced, read under its lock, so PATCH /me compares against what it really changed
// (bug 6).
// Closed beta gate (2026-12-02, docs/PHASE1-SPEC.md "Closed beta gate"): signup takes a SignupGate; in invite mode the
// site invite code is taken inside the sign-up's transaction, and an email already used answers as a bad code does.
// toMe says isSiteAdmin for a site admin.
// Repair (2026-12-02, review): signup claims the name before it inserts the users row, so in invite mode a taken name
// can't be used to ask whether an email has an account (beta/beta-gate.test.ts "a good code with a taken name").
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  BIO_MAX, DISPLAY_NAME_MAX, EMAIL_MAX, INVITE_CODE_INVALID, PASSWORD_MAX, PASSWORD_MIN, nameCharsProblem, nameKey, type Actor,
  type Me, type SignupMode,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { burnVerify, hashPassword, verifyPassword } from "./password.js";
import { createSession, deleteSession, type UserRow } from "./sessions.js";
import { parseAvatar, serializeAvatar } from "./avatar.js";
import { HttpError } from "../errors.js";
import { claimName, type NameGate } from "../core/names.js";
import { recordSiteInviteUse, takeSiteInvite } from "../beta/site-invites.js";

export interface RequestMeta { ip?: string }

/**
 * True when a field that RoomMember shows (name, avatar) actually changed; bio isn't in RoomMember. PATCH /me
 * publishes member.updated only then (S7 rule; the publish itself is core/common.ts publishMemberUpdated).
 */
export function profileChanged(before: Pick<UserRow, "displayName" | "avatar">, after: Pick<UserRow, "displayName" | "avatar">): boolean {
  return before.displayName !== after.displayName || (before.avatar ?? null) !== (after.avatar ?? null);
}

export class AccountError extends HttpError {}

export const BAD_LOGIN = "Invalid email or password";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export const EMAIL_EMPTY = "Enter your email address";
export const EMAIL_LONG = `Email addresses max out at ${EMAIL_MAX} characters`;
export const EMAIL_BAD = "That doesn't look like an email address (like name@example.com)";
export const PASSWORD_SHORT = `Passwords need at least ${PASSWORD_MIN} characters`;
export const PASSWORD_LONG = `Passwords max out at ${PASSWORD_MAX} characters`;
export const NAME_EMPTY = "Your name can't be empty";
export const NAME_LONG = `Names max out at ${DISPLAY_NAME_MAX} characters`;
export const BIO_LONG = `Bios max out at ${BIO_MAX} characters`;

// The rule the sign-up schema's `format: "email"` applied (ajv-formats, full mode), unchanged: a dot in the domain.
const EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

/** The sign-up email, trimmed and lowercased, or a 400 in words. */
export function signupEmail(raw: string): string {
  const email = normalizeEmail(raw);
  if (!email) throw new AccountError(400, EMAIL_EMPTY);
  if (email.length > EMAIL_MAX) throw new AccountError(400, EMAIL_LONG);
  if (!EMAIL.test(email)) throw new AccountError(400, EMAIL_BAD);
  return email;
}

/** A display name as stored: trimmed, then 1..DISPLAY_NAME_MAX UTF-16 units. Character rules are nameCharsProblem's. */
export function displayNameOf(raw: string): string {
  const name = raw.trim();
  if (!name) throw new AccountError(400, NAME_EMPTY);
  if (name.length > DISPLAY_NAME_MAX) throw new AccountError(400, NAME_LONG);
  return name;
}

function checkPassword(password: string) {
  if (password.length < PASSWORD_MIN) throw new AccountError(400, PASSWORD_SHORT);
  if (password.length > PASSWORD_MAX) throw new AccountError(400, PASSWORD_LONG);
}

export function toMe(u: UserRow): Me {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    avatar: parseAvatar(u.avatar),
    bio: u.bio,
    createdAt: u.createdAt.toISOString(),
    ...(u.isSiteAdmin ? { isSiteAdmin: true as const } : {}), // closed beta gate: the web's admin links
  };
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function audit(tx: Tx | Db, actor: Actor, action: string, meta: RequestMeta, target?: string) {
  await tx.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action, target, ip: meta.ip });
}

/**
 * Closed beta gate (2026-12-02): how sign-up is gated. "open" is S1 as it was (a code sent anyway is ignored, not
 * spent). "invite": the code is taken first, in the same transaction (beta/site-invites.ts takeSiteInvite), so a
 * refused sign-up (a wrong, used-up, expired or revoked code, or an email already used) changes nothing and spends no use.
 */
export interface SignupGate { mode: SignupMode; now: () => number }
export const EMAIL_TAKEN = "An account with that email already exists";

export async function signup(
  db: Db,
  names: Readonly<NameGate>,
  input: { email: string; password: string; displayName: string; inviteCode?: string },
  meta: RequestMeta,
  gate: SignupGate = { mode: "open", now: Date.now },
) {
  const email = signupEmail(input.email);
  checkPassword(input.password);
  const displayName = displayNameOf(input.displayName);
  // Hashed before the code is looked at, so a wrong code and a good one cost the same time up to the lookup.
  const passwordHash = await hashPassword(input.password);
  const invite = gate.mode === "invite";
  try {
    return await db.transaction(async (tx) => {
      const inviteId = invite ? await takeSiteInvite(tx, input.inviteCode, gate.now()) : null;
      if (invite && !inviteId) throw new AccountError(400, INVITE_CODE_INVALID);
      // Repair (review finding): the name is settled BEFORE the users insert, under an id made here, so a taken name
      // answers 409 whatever the email is. With the insert first, a good code plus a known name told a taken email
      // (400) from a free one (409, refunded by the limiter) for free. name_keys has no foreign key to users.
      const actor: Actor = { type: "user", id: randomUUID() };
      await claimName(tx, names, actor, displayName); // Phase 2: one name per person or live agent (409 when taken)
      const [user] = await tx
        .insert(users)
        .values({ id: actor.id, email, passwordHash, displayName })
        .returning();
      const session = await createSession(tx, user.id);
      await audit(tx, actor, "auth.signup", meta, `user:${user.id}`);
      if (inviteId) await recordSiteInviteUse(tx, inviteId, user.id, meta);
      return { user, session };
    });
  } catch (err) {
    // Invite mode: an email already used gets the code's own answer, so the answer never says whether the code was good
    // (it was, to get this far) or whether the email has an account. The rollback gives the code's use back.
    if (isUniqueViolation(err)) throw new AccountError(invite ? 400 : 409, invite ? INVITE_CODE_INVALID : EMAIL_TAKEN);
    throw err;
  }
}

/** Throws AccountError(401, BAD_LOGIN) for unknown email and wrong password alike. */
export async function login(db: Db, input: { email: string; password: string }, meta: RequestMeta) {
  const email = normalizeEmail(input.email);
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  const ok = user ? await verifyPassword(user.passwordHash, input.password) : await burnVerify(input.password);
  if (!user || !ok) throw new AccountError(401, BAD_LOGIN);
  return db.transaction(async (tx) => {
    const session = await createSession(tx, user.id);
    await audit(tx, { type: "user", id: user.id }, "auth.login", meta, `user:${user.id}`);
    return { user, session };
  });
}

export async function logout(db: Db, actor: Actor, sessionId: string, meta: RequestMeta) {
  await db.transaction(async (tx) => {
    const removed = await deleteSession(tx, sessionId);
    if (removed) await audit(tx, actor, "auth.logout", meta, `user:${actor.id}`);
  });
}

type ProfilePatch = { displayName?: string; avatar?: unknown; bio?: string | null };

/** PATCH /me's write; the new row. */
export async function updateProfile(db: Db, names: Readonly<NameGate>, actor: Actor, patch: ProfilePatch, meta: RequestMeta): Promise<UserRow> {
  return (await updateProfileChange(db, names, actor, patch, meta)).user;
}

/** The same write, also returning the row it replaced (read FOR UPDATE inside the transaction). */
export async function updateProfileChange(
  db: Db,
  names: Readonly<NameGate>,
  actor: Actor,
  patch: ProfilePatch,
  meta: RequestMeta,
): Promise<{ before: UserRow; user: UserRow }> {
  if (actor.type !== "user") throw new AccountError(403, "Only people have a profile here"); // agents: Phase 2
  const set: Partial<typeof users.$inferInsert> = {};
  if (patch.displayName !== undefined) {
    // Trimmed and non-empty here; the length is checked under the lock, and only when the name changes (below).
    set.displayName = patch.displayName.trim();
    if (!set.displayName) throw new AccountError(400, NAME_EMPTY);
  }
  if (patch.avatar !== undefined) {
    const a = serializeAvatar(patch.avatar);
    if (!a.ok) throw new AccountError(400, a.error);
    set.avatar = a.value;
  }
  if (patch.bio !== undefined) set.bio = patch.bio;
  // Fastify's ajv strips unknown keys (removeAdditional) after minProperties passed, so {email} arrives as {}.
  if (Object.keys(set).length === 0) throw new AccountError(400, "Nothing to update (displayName, avatar, bio)");
  return db.transaction(async (tx) => {
    // The whole row, under the lock: PATCH /me compares it with the result to decide whether to announce (run 2, bug 6;
    // the row the auth hook read when the request's head arrived can be older than a save that committed since).
    const [before] = await tx.select().from(users).where(eq(users.id, actor.id)).for("update");
    if (!before) throw new AccountError(404, "No such user");
    if (set.displayName !== undefined && set.displayName !== before.displayName) {
      // Checked even when the key stays (a direction mark folds away), and only when the name changes: a name stored
      // before repair 3's "@" and special-space rules (D, E), or before run 2 counted UTF-16 units (bug 12: 41-80
      // astral characters were allowed), is kept until its owner's next rename. The web sends the name with every save.
      if (set.displayName.length > DISPLAY_NAME_MAX) throw new AccountError(400, NAME_LONG);
      const bad = nameCharsProblem(set.displayName);
      if (bad) throw new AccountError(400, bad);
    }
    // The same for a bio stored when 1000 code points were allowed: re-sending it unchanged is not a new bio.
    if (set.bio != null && set.bio !== before.bio && set.bio.length > BIO_MAX) throw new AccountError(400, BIO_LONG);
    const [user] = await tx.update(users).set(set).where(eq(users.id, actor.id)).returning();
    if (!user) throw new AccountError(404, "No such user");
    // Phase 2: 409 when taken. Claimed only when the name's key changes (repair): the web profile page sends the name
    // with every save, and someone ensureNameKeys couldn't key must keep saving their bio under their old name.
    if (set.displayName !== undefined && nameKey(set.displayName) !== nameKey(before.displayName)) {
      await claimName(tx, names, actor, set.displayName); // 503 while the startup gate is closed
    }
    await audit(tx, actor, "me.update", meta, `fields:${Object.keys(set).join(",")}`);
    return { before, user };
  });
}
