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
// Outside review 2026-12-02, H2: login's verify and sign-up's hash run inside a PasswordWork (password.ts), a bound on
// argon2 work at once (accounts/abuse-limits.test.ts).
// Owner decision 2026-12-04 item 11 (2026-12-05): changePassword, logoutEverywhere, and login/signup deleting the
// browser's previous session (accounts/password-change.test.ts).
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  ACCOUNT_SENTENCES, BIO_MAX, DISPLAY_NAME_MAX, EMAIL_MAX, INVITE_CODE_INVALID, PASSWORD_MAX, PASSWORD_MIN, PROFILE_VISIBILITIES, VISIBILITY_BAD,
  nameCharsProblem, nameKey, normalizeSignature, readTours, validateLinks, type Actor, type Me, type ProfileLink, type ProfileVisibility,
  FRIEND_REQUEST_SETTINGS, FRIEND_SENTENCES, type FriendRequestSetting,
  type SignupMode, TERMS_SENTENCES, TERMS_VERSION, checkBirthYear, checkHadBirthday, oldEnough,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { burnVerify, hashPassword, PasswordWork, sharedPasswordWork, verifyPassword } from "./password.js";
import { createSession, deleteSession, deleteUserSessions, type UserRow } from "./sessions.js";
import { parseAvatar, serializeAvatar } from "./avatar.js";
import { HttpError } from "../errors.js";
import { claimName, NAME_INVISIBLE, type NameGate } from "../core/names.js";
import { recordSiteInviteUse, takeSiteInvite } from "../beta/site-invites.js";
import { nowOf, stamp, type Clocked } from "../core/clock.js";

export interface RequestMeta { ip?: string }

/**
 * True when a field that RoomMember shows (name, avatar) actually changed; bio isn't in RoomMember. PATCH /me
 * publishes member.updated only then (S7 rule; the publish itself is core/common.ts publishMemberUpdated).
 */
export function profileChanged(before: Pick<UserRow, "displayName" | "avatar">, after: Pick<UserRow, "displayName" | "avatar">): boolean {
  return before.displayName !== after.displayName || (before.avatar ?? null) !== (after.avatar ?? null);
}

export class AccountError extends HttpError {}

export const BAD_LOGIN = ACCOUNT_SENTENCES.badLogin;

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
/**
 * Sign-up's display name, checked whole before any argon2 work or invite lookup. Outside review 2026-12-02, M3
 * (2026-12-04): the character rules (core/names.ts claimName's: "@", bidi controls, odd spaces, nothing visible) are
 * asked here too, with claimName's own words, so a name claimName would refuse costs no hash and takes no code.
 */
export function displayNameOf(raw: string): string {
  const name = raw.trim();
  if (!name) throw new AccountError(400, NAME_EMPTY);
  if (name.length > DISPLAY_NAME_MAX) throw new AccountError(400, NAME_LONG);
  const bad = nameCharsProblem(name);
  if (bad) throw new AccountError(400, bad);
  if (!nameKey(name)) throw new AccountError(400, NAME_INVISIBLE);
  return name;
}

export function checkPassword(password: string) {
  if (password.length < PASSWORD_MIN) throw new AccountError(400, PASSWORD_SHORT);
  if (password.length > PASSWORD_MAX) throw new AccountError(400, PASSWORD_LONG);
}

/**
 * GET /me's view of my own row. `termsGate` (the site's terms gate, on in production): when on and my stored terms
 * version isn't TERMS_VERSION, `termsNeeded` tells the web to show the one-time box (docs/TERMS-AND-DELETE-SPEC.md).
 * `mcpOAuth` (MCP_OAUTH=on): said only when on, so the web never asks for OAuth's routes while they don't exist.
 */
export function toMe(u: UserRow, termsGate = false, mcpOAuth = false): Me {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    avatar: parseAvatar(u.avatar),
    bio: u.bio,
    createdAt: u.createdAt.toISOString(),
    profileVisibility: u.profileVisibility === "everyone" ? "everyone" : "rooms",
    links: storedLinks(u.links),
    signature: u.signature,
    ...(u.isSiteAdmin ? { isSiteAdmin: true as const } : {}), // closed beta gate: the web's admin links
    tours: readTours(u.tours), // the first-time tour (2026-12-05, accounts/tours.ts): only ever in my own Me
    ...(u.siteOperatorSince ? { isSiteOperator: true as const } : {}), // Operations (2026-12-05): the OPERATIONS link
    friendRequests: u.friendRequests === "everyone" || u.friendRequests === "nobody" ? u.friendRequests : "rooms", // FRIENDS (2026-12-06)
    ...(u.termsVersion && u.termsAcceptedAt ? { terms: { version: u.termsVersion, acceptedAt: u.termsAcceptedAt.toISOString() } } : {}),
    ...(termsGate && u.termsVersion !== TERMS_VERSION ? { termsNeeded: true as const } : {}),
    ...(mcpOAuth ? { mcpOAuth: true as const } : {}),
  };
}

/**
 * The terms gate at sign-up (2026-12-06; owner's decisions TG 37436/37438/37491; card #25 point 2). With the gate on: the
 * birth year and "had your birthday yet this year?" (checked whole; the age is this year minus the year, less one before
 * the birthday, and must be MIN_AGE or more, else a plain 403) and the box (acceptTerms = TERMS_VERSION). Both age
 * answers are local to this function and gone when it returns: never stored, logged or queued.
 * With it off (tests, dev by default): whatever was sent is checked the same way and the box recorded if ticked, so a
 * web that sends them never meets a different rule. Nothing here is stored: the caller keeps the version and the
 * over-18 answer, never the year. Called before any argon2 work, invite lookup or name claim, so a refusal costs and
 * keeps nothing.
 */
export function signupTerms(
  input: { birthYear?: unknown; hadBirthday?: unknown; acceptTerms?: unknown }, termsGate: boolean, now: Date,
): { version: string } | null {
  const thisYear = now.getUTCFullYear();
  if (termsGate || input.birthYear !== undefined) {
    const year = checkBirthYear(input.birthYear, thisYear);
    if (!year.ok) throw new AccountError(400, year.error);
    const had = checkHadBirthday(input.hadBirthday);
    if (!had.ok) throw new AccountError(400, had.error);
    if (!oldEnough(year.value, had.value, thisYear)) throw new AccountError(403, TERMS_SENTENCES.tooYoung);
  }
  if (input.acceptTerms === TERMS_VERSION) return { version: TERMS_VERSION };
  if (termsGate || input.acceptTerms !== undefined) throw new AccountError(400, TERMS_SENTENCES.notAgreed);
  return null;
}

/**
 * POST /me/terms: the existing member's one-time box (docs/TERMS-AND-DELETE-SPEC.md). People only; `version` must be
 * TERMS_VERSION. Records the version, the time and the box's "18 or older" with one audit row (`auth.terms_accept`,
 * target `terms:<version>`); agreeing again to the version already stored writes nothing. The row as stored now.
 */
export async function acceptTerms(db: Db, actor: Actor, version: unknown, meta: RequestMeta, clock: Clocked = {}): Promise<UserRow> {
  if (actor.type !== "user") throw new AccountError(403, TERMS_SENTENCES.peopleOnly);
  if (version !== TERMS_VERSION) throw new AccountError(400, TERMS_SENTENCES.notAgreed);
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(users).where(eq(users.id, actor.id)).for("update");
    if (!before) throw new AccountError(404, "No such user");
    if (before.termsVersion === TERMS_VERSION && before.minAgeAttested) return before;
    const [user] = await tx.update(users)
      .set({ termsVersion: TERMS_VERSION, termsAcceptedAt: stamp(clock), minAgeAttested: true })
      .where(eq(users.id, actor.id)).returning();
    await audit(tx, clock, actor, "auth.terms_accept", meta, `terms:${TERMS_VERSION}`);
    return user;
  });
}

/**
 * The stored links column as the wire list (written only through validateLinks; anything else reads as none), each
 * rebuilt as { label, url, kind }: jsonb keeps an object's keys in its own order, so the same list compares equal.
 * Repair 2026-12-02 (review "privacy-and-links", finding 6): a second lock. Each stored entry is checked again by the
 * same validator and one that fails (a row written by hand, an older rule) is dropped, never served.
 */
export function storedLinks(v: unknown): ProfileLink[] {
  if (!Array.isArray(v)) return [];
  const out: ProfileLink[] = [];
  for (const l of v as Partial<ProfileLink>[]) {
    const one = validateLinks([{ label: l?.label, url: l?.url, kind: l?.kind }]);
    if (one.ok) out.push(one.value[0]);
  }
  return out;
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function audit(tx: Tx | Db, clock: Clocked, actor: Actor, action: string, meta: RequestMeta, target?: string) {
  await tx.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action, target, ip: meta.ip, at: stamp(clock) });
}

/**
 * Closed beta gate (2026-12-02): how sign-up is gated. "open" is S1 as it was (a code sent anyway is ignored, not
 * spent). "invite": the code is taken first, in the same transaction (beta/site-invites.ts takeSiteInvite), so a
 * refused sign-up (a wrong, used-up, expired or revoked code, or an email already used) changes nothing and spends no use.
 */
export interface SignupGate {
  mode: SignupMode; now: () => number;
  /** The terms gate (2026-12-06): sign-up needs the birth year and the box. On in production (server.ts). */
  terms?: boolean;
}
export const EMAIL_TAKEN = ACCOUNT_SENTENCES.emailTaken;

export async function signup(
  db: Db,
  names: Readonly<NameGate>,
  input: { email: string; password: string; displayName: string; inviteCode?: string; birthYear?: unknown; hadBirthday?: unknown; acceptTerms?: unknown },
  meta: RequestMeta,
  gate: SignupGate = { mode: "open", now: Date.now },
  work: PasswordWork = sharedPasswordWork,
  clock: Clocked = {},
  /** Decision 11: the session this browser already had; a sign-up that works deletes it, as a login does. */
  previous?: string | null,
) {
  const email = signupEmail(input.email);
  checkPassword(input.password);
  const displayName = displayNameOf(input.displayName);
  // The terms gate (2026-12-06): the age and the box, before any work, code or name is touched.
  const terms = signupTerms(input, gate.terms === true, nowOf(clock));
  // Hashed before the code is looked at, so a wrong code and a good one cost the same time up to the lookup.
  // Outside review 2026-12-02, H2: inside the bounded argon2 work (503 + Retry-After when it is full).
  const passwordHash = await work.run(() => hashPassword(input.password));
  const invite = gate.mode === "invite";
  try {
    return await db.transaction(async (tx) => {
      const inviteId = invite ? await takeSiteInvite(tx, input.inviteCode, gate.now()) : null;
      if (invite && !inviteId) throw new AccountError(400, INVITE_CODE_INVALID);
      // Repair (review finding): the name is settled BEFORE the users insert, under an id made here, so a taken name
      // answers 409 whatever the email is. With the insert first, a good code plus a known name told a taken email
      // (400) from a free one (409, refunded by the limiter) for free. name_keys has no foreign key to users.
      const actor: Actor = { type: "user", id: randomUUID() };
      await claimName(tx, names, actor, displayName, clock); // Phase 2: one name per person or live agent (409 when taken)
      const [user] = await tx
        .insert(users)
        .values({
          id: actor.id, email, passwordHash, displayName, createdAt: stamp(clock),
          ...(terms ? { termsVersion: terms.version, termsAcceptedAt: stamp(clock), minAgeAttested: true } : {}),
        })
        .returning();
      const ended = previous && (await deleteSession(tx, previous)) ? [previous] : [];
      const session = await createSession(tx, user.id, nowOf(clock));
      await audit(tx, clock, actor, "auth.signup", meta, `user:${user.id}`);
      if (inviteId) await recordSiteInviteUse(tx, inviteId, user.id, meta, clock);
      return { user, session, ended };
    });
  } catch (err) {
    // Invite mode: an email already used gets the code's own answer, so the answer never says whether the code was good
    // (it was, to get this far) or whether the email has an account. The rollback gives the code's use back.
    if (isUniqueViolation(err)) throw new AccountError(invite ? 400 : 409, invite ? INVITE_CODE_INVALID : EMAIL_TAKEN);
    throw err;
  }
}

/**
 * Throws AccountError(401, BAD_LOGIN) for unknown email and wrong password alike. Decision 11 (2026-12-04): `previous` is
 * the session this browser already had (the auth hook's req.sessionId, whoever it belonged to); a login that works
 * deletes it in its transaction, so one browser holds one session. `ended` lists it when it was deleted.
 */
export async function login(
  db: Db, input: { email: string; password: string }, meta: RequestMeta, work: PasswordWork = sharedPasswordWork, clock: Clocked = {},
  previous?: string | null,
) {
  const email = normalizeEmail(input.email);
  // DELETE MY ACCOUNT (2026-12-06): an erased account is no account (its email is deleted-<id>@deleted.invalid and its
  // hash is no argon2 hash), answered exactly as an unknown email.
  const [found] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  const user = found && !found.deletedAt ? found : undefined;
  // Outside review 2026-12-02, H2: both branches take the same bounded argon2 work, so a full queue answers 503 alike
  // for a known and an unknown email.
  const ok = await work.run(() => (user ? verifyPassword(user.passwordHash, input.password) : burnVerify(input.password)));
  if (!user || !ok) throw new AccountError(401, BAD_LOGIN);
  return db.transaction(async (tx) => {
    const ended = previous && (await deleteSession(tx, previous)) ? [previous] : [];
    const session = await createSession(tx, user.id, nowOf(clock));
    await audit(tx, clock, { type: "user", id: user.id }, "auth.login", meta, `user:${user.id}`);
    return { user, session, ended };
  });
}

export async function logout(db: Db, actor: Actor, sessionId: string, meta: RequestMeta, clock: Clocked = {}) {
  await db.transaction(async (tx) => {
    const removed = await deleteSession(tx, sessionId);
    if (removed) await audit(tx, clock, actor, "auth.logout", meta, `user:${actor.id}`);
  });
}

/**
 * Decision 11: SIGN OUT EVERYWHERE. Every session of the person ends, the caller's included; one audit row
 * (`auth.logout_all`, target `user:<id>`), written only when a session ended. The stored keys of the sessions it ended.
 */
export async function logoutEverywhere(db: Db, actor: Actor, meta: RequestMeta, clock: Clocked = {}): Promise<string[]> {
  if (actor.type !== "user") throw new AccountError(403, "Only people have sessions here");
  return db.transaction(async (tx) => {
    const ended = await deleteUserSessions(tx, actor.id);
    if (ended.length) await audit(tx, clock, actor, "auth.logout_all", meta, `user:${actor.id}`);
    return ended;
  });
}

/**
 * Decision 11: CHANGE PASSWORD. Every cheap check first (the new password's length, that it differs from the one typed
 * as current), so a bad request costs no argon2 (the house rule since M3); then the current password is verified and the
 * new one hashed, each inside the bounded PasswordWork (H2). The save is a compare-and-set on the hash just verified: a
 * second change that landed meanwhile makes this one 409 instead of silently replacing it. Every OTHER session of the
 * person ends (whoever had the old password is out); the one making the change stays signed in. Agents' API keys are
 * not sessions and stay (an agent's key is its own, rotated on My agents). Audit `auth.password_change`.
 * Returns the stored keys of the sessions it ended. Wrong current password: 400 ACCOUNT_SENTENCES.currentWrong (the
 * route counts it against the person's limiter).
 */
export async function changePassword(
  db: Db, actor: Actor, keep: string, input: { currentPassword: string; newPassword: string }, meta: RequestMeta,
  work: PasswordWork = sharedPasswordWork, clock: Clocked = {},
): Promise<string[]> {
  if (actor.type !== "user") throw new AccountError(403, "Only people have a password here");
  checkPassword(input.newPassword);
  if (input.newPassword === input.currentPassword) throw new AccountError(400, ACCOUNT_SENTENCES.samePassword);
  const [row] = await db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, actor.id)).limit(1);
  if (!row) throw new AccountError(404, "No such user");
  const ok = await work.run(() => verifyPassword(row.hash, input.currentPassword));
  if (!ok) throw new AccountError(400, ACCOUNT_SENTENCES.currentWrong);
  const passwordHash = await work.run(() => hashPassword(input.newPassword));
  return db.transaction(async (tx) => {
    const [saved] = await tx.update(users).set({ passwordHash })
      .where(and(eq(users.id, actor.id), eq(users.passwordHash, row.hash))).returning({ id: users.id });
    if (!saved) throw new AccountError(409, ACCOUNT_SENTENCES.changedMeanwhile);
    const ended = await deleteUserSessions(tx, actor.id, keep);
    await audit(tx, clock, actor, "auth.password_change", meta, `user:${actor.id}`);
    return ended;
  });
}

type ProfilePatch = {
  displayName?: string; avatar?: unknown; bio?: string | null;
  profileVisibility?: string; links?: unknown; signature?: unknown;
  /** FRIENDS (2026-12-06): who may ask me to be friends. */
  friendRequests?: string;
};

/** Profiles (2026-12-02): the PATCH /me fields that are rate-limited (PROFILE_SAVES_PER_HOUR) and no-ops when unchanged. */
export const PROFILE_FIELDS = ["profileVisibility", "links", "signature", "friendRequests"] as const;
export const touchesProfileFields = (patch: object) => PROFILE_FIELDS.some((k) => k in patch);

/** PATCH /me's write; the new row. */
export async function updateProfile(db: Db, names: Readonly<NameGate>, actor: Actor, patch: ProfilePatch, meta: RequestMeta, clock: Clocked = {}): Promise<UserRow> {
  return (await updateProfileChange(db, names, actor, patch, meta, clock)).user;
}

/** The same write, also returning the row it replaced (read FOR UPDATE inside the transaction). */
export async function updateProfileChange(
  db: Db,
  names: Readonly<NameGate>,
  actor: Actor,
  patch: ProfilePatch,
  meta: RequestMeta,
  clock: Clocked = {},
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
  // Profiles (2026-12-02): worded by the shared validator (packages/shared/src/profile.ts), the web's own check.
  const profile: { profileVisibility?: ProfileVisibility; links?: ProfileLink[]; signature?: string | null; friendRequests?: FriendRequestSetting } = {};
  if (patch.friendRequests !== undefined) { // FRIENDS (2026-12-06)
    if (!(FRIEND_REQUEST_SETTINGS as readonly string[]).includes(patch.friendRequests)) throw new AccountError(400, FRIEND_SENTENCES.settingRule);
    profile.friendRequests = patch.friendRequests as FriendRequestSetting;
  }
  if (patch.profileVisibility !== undefined) {
    if (!(PROFILE_VISIBILITIES as readonly string[]).includes(patch.profileVisibility)) throw new AccountError(400, VISIBILITY_BAD);
    profile.profileVisibility = patch.profileVisibility as ProfileVisibility;
  }
  if (patch.links !== undefined) {
    const v = validateLinks(patch.links);
    if (!v.ok) throw new AccountError(400, v.error);
    profile.links = v.value;
  }
  if (patch.signature !== undefined) {
    const v = normalizeSignature(patch.signature);
    if (!v.ok) throw new AccountError(400, v.error);
    profile.signature = v.value;
  }
  // Fastify's ajv strips unknown keys (removeAdditional) after minProperties passed, so {email} arrives as {}.
  if (Object.keys(set).length === 0 && Object.keys(profile).length === 0) {
    throw new AccountError(400, "Nothing to update (displayName, avatar, bio, profileVisibility, links, signature, friendRequests)");
  }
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
    // Profiles: a new field equal to what is stored is no write and no audit field (same-value writes are no-ops). The
    // older fields keep their behaviour: every save of them is audited (accounts/profile-live.test.ts expects it).
    if (profile.profileVisibility !== undefined && profile.profileVisibility !== before.profileVisibility) set.profileVisibility = profile.profileVisibility;
    if (profile.links !== undefined && JSON.stringify(profile.links) !== JSON.stringify(storedLinks(before.links))) set.links = profile.links;
    if (profile.signature !== undefined && profile.signature !== before.signature) set.signature = profile.signature;
    if (profile.friendRequests !== undefined && profile.friendRequests !== before.friendRequests) set.friendRequests = profile.friendRequests;
    if (Object.keys(set).length === 0) return { before, user: before };
    const [user] = await tx.update(users).set(set).where(eq(users.id, actor.id)).returning();
    if (!user) throw new AccountError(404, "No such user");
    // Phase 2: 409 when taken. Claimed only when the name's key changes (repair): the web profile page sends the name
    // with every save, and someone ensureNameKeys couldn't key must keep saving their bio under their old name.
    if (set.displayName !== undefined && nameKey(set.displayName) !== nameKey(before.displayName)) {
      await claimName(tx, names, actor, set.displayName, clock); // 503 while the startup gate is closed
    }
    await audit(tx, clock, actor, "me.update", meta, `fields:${Object.keys(set).join(",")}`);
    return { before, user };
  });
}
