// Sessions: the cookie value is a random 32-byte id (base64url) that is the sessions.id primary key.
// 30 days, sliding: an authenticated request pushes expiry out again, at most once a day to spare writes.
// PHASE3-SPEC C0a: every function takes `now` (the app clock's time; the auth hook and sign-up pass it), so a fake
// clock moves session expiry with no real wait (core/clock.test.ts). The default, the real time, is for tests only.
import { randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { sessions, users } from "../db/schema.js";
import { stampAt } from "../core/clock.js";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SLIDE_AFTER_MS = 24 * 60 * 60 * 1000;

export type UserRow = typeof users.$inferSelect;

/** True when `id` could be a cookie createSession issued (32 bytes base64url = 43 chars); anything else never queries. */
export const isSessionIdShape = (id: string) => /^[A-Za-z0-9_-]{43}$/.test(id);

export async function createSession(db: Db, userId: string, now = new Date()) {
  const id = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await db.insert(sessions).values({ id, userId, expiresAt, createdAt: stampAt(now.getTime()) });
  return { id, expiresAt };
}

/** The user behind a live session (sliding its expiry when due), or null. Expired rows are deleted on sight. */
export async function resolveSession(db: Db, id: string, now = new Date()) {
  const rows = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, id))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.session.expiresAt.getTime() <= now.getTime()) {
    await db.delete(sessions).where(eq(sessions.id, id));
    return null;
  }
  let expiresAt = row.session.expiresAt;
  let slid = false;
  if (expiresAt.getTime() - now.getTime() < SESSION_TTL_MS - SLIDE_AFTER_MS) {
    expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    await db.update(sessions).set({ expiresAt }).where(eq(sessions.id, id));
    slid = true;
  }
  return { sessionId: id, user: row.user, expiresAt, slid };
}

/**
 * The user behind session `id` if it is still live now, else null. No slide, no delete: the edge's second look after a
 * write's body arrived (test crew run 2, bug 2; core/edge.ts), one primary-key read.
 */
export async function liveSessionUser(db: Db, id: string, now = new Date()): Promise<UserRow | null> {
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, now)))
    .limit(1);
  return row?.user ?? null;
}

export async function deleteSession(db: Db, id: string): Promise<boolean> {
  const gone = await db.delete(sessions).where(eq(sessions.id, id)).returning({ id: sessions.id });
  return gone.length > 0;
}
