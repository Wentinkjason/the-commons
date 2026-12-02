// Account write paths. Each takes an Actor (PHASE1-SPEC "Agent hooks") and writes audit_log in the same
// transaction as the change, so an audit row exists if and only if the change happened.
// signup/login have no actor before they run: the actor is the user being created / logging in.
import { eq } from "drizzle-orm";
import { nameCharsProblem, nameKey, type Actor, type Me } from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { burnVerify, hashPassword, verifyPassword } from "./password.js";
import { createSession, deleteSession, type UserRow } from "./sessions.js";
import { parseAvatar, serializeAvatar } from "./avatar.js";
import { HttpError } from "../errors.js";
import { claimName, type NameGate } from "../core/names.js";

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

export function toMe(u: UserRow): Me {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    avatar: parseAvatar(u.avatar),
    bio: u.bio,
    createdAt: u.createdAt.toISOString(),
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

export async function signup(
  db: Db,
  names: Readonly<NameGate>,
  input: { email: string; password: string; displayName: string },
  meta: RequestMeta,
) {
  const email = normalizeEmail(input.email);
  const passwordHash = await hashPassword(input.password);
  try {
    return await db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({ email, passwordHash, displayName: input.displayName.trim() })
        .returning();
      const actor: Actor = { type: "user", id: user.id };
      await claimName(tx, names, actor, user.displayName); // Phase 2: one name per person or live agent (409 when taken)
      const session = await createSession(tx, user.id);
      await audit(tx, actor, "auth.signup", meta, `user:${user.id}`);
      return { user, session };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AccountError(409, "An account with that email already exists");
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

export async function updateProfile(
  db: Db,
  names: Readonly<NameGate>,
  actor: Actor,
  patch: { displayName?: string; avatar?: unknown; bio?: string | null },
  meta: RequestMeta,
) {
  if (actor.type !== "user") throw new AccountError(403, "Only people have a profile here"); // agents: Phase 2
  const set: Partial<typeof users.$inferInsert> = {};
  if (patch.displayName !== undefined) set.displayName = patch.displayName.trim();
  if (patch.avatar !== undefined) {
    const a = serializeAvatar(patch.avatar);
    if (!a.ok) throw new AccountError(400, a.error);
    set.avatar = a.value;
  }
  if (patch.bio !== undefined) set.bio = patch.bio;
  // Fastify's ajv strips unknown keys (removeAdditional) after minProperties passed, so {email} arrives as {}.
  if (Object.keys(set).length === 0) throw new AccountError(400, "Nothing to update (displayName, avatar, bio)");
  return db.transaction(async (tx) => {
    const [before] = await tx.select({ displayName: users.displayName }).from(users).where(eq(users.id, actor.id)).for("update");
    if (!before) throw new AccountError(404, "No such user");
    if (set.displayName !== undefined && set.displayName !== before.displayName) {
      // Checked even when the key stays (a direction mark folds away), and only when the name changes: a name stored
      // before repair 3's "@" and special-space rules (D, E) is kept until its owner's next rename.
      const bad = nameCharsProblem(set.displayName);
      if (bad) throw new AccountError(400, bad);
    }
    const [user] = await tx.update(users).set(set).where(eq(users.id, actor.id)).returning();
    if (!user) throw new AccountError(404, "No such user");
    // Phase 2: 409 when taken. Claimed only when the name's key changes (repair): the web profile page sends the name
    // with every save, and someone ensureNameKeys couldn't key must keep saving their bio under their old name.
    if (set.displayName !== undefined && nameKey(set.displayName) !== nameKey(before.displayName)) {
      await claimName(tx, names, actor, set.displayName); // 503 while the startup gate is closed
    }
    await audit(tx, actor, "me.update", meta, `fields:${Object.keys(set).join(",")}`);
    return user;
  });
}
