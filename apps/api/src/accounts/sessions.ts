// Sessions: the cookie value is a random 32-byte token (base64url, 43 characters). 30 days, sliding: an authenticated
// request pushes expiry out again, at most once a day to spare writes.
// Outside review 2026-12-02, M1 (2026-12-04): the database keeps sha256(token) as hex (64 characters) in sessions.id,
// never the token, as agent keys and site invites already were: a database read or a backup dump no longer hands out
// live sessions. The session's id everywhere inside the API (req.sessionId, logout, the hub's sockets, the bus's
// session.ended) is that stored key; only the cookie carries the token. No migration and nobody signed out: a row from
// before (its id the 43-character token itself) is found by the token once and re-keyed to its hash on that request
// (resolveSession); rows nobody presents again simply expire, or DEPLOY.md's one-line UPDATE re-keys them all at once.
// Rolling the code back past this signs everyone out once (old code looks the token up and finds only hashes).
// PHASE3-SPEC C0a: every function takes `now` (the app clock's time; the auth hook and sign-up pass it), so a fake
// clock moves session expiry with no real wait (core/clock.test.ts). The default, the real time, is for tests only.
// Owner decision 2026-12-04 item 11 (outside review M2): a session also ends SESSION_MAX_DAYS (90) after the sign-in that
// made it (sessions.created_at), however much it is used: the slide never moves expires_at past that cap, and a row
// older than the cap is refused and deleted when presented whatever its expires_at says (rows slid before this change).
// deleteUserSessions ends every session of a person (or all but one); sweepSessions deletes ended rows (app start,
// then hourly: accounts/routes.ts), so rows nobody presents again no longer wait forever. accounts/session-cap.test.ts.
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lte, ne, or } from "drizzle-orm";
import { SESSION_MAX_DAYS, SESSION_SLIDE_DAYS } from "@commons/shared";
import type { Db } from "../db/index.js";
import { sessions, users } from "../db/schema.js";
import { stampAt } from "../core/clock.js";

const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = SESSION_SLIDE_DAYS * DAY_MS;
/** Decision 11: the absolute cap, from the session's created_at. */
export const SESSION_MAX_MS = SESSION_MAX_DAYS * DAY_MS;
const SLIDE_AFTER_MS = 24 * 60 * 60 * 1000;

export type UserRow = typeof users.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** True when `id` could be a cookie createSession issued (32 bytes base64url = 43 chars); anything else never queries. */
export const isSessionIdShape = (id: string) => /^[A-Za-z0-9_-]{43}$/.test(id);

/** M1: what sessions.id holds for a cookie token: sha256 of it, hex. Never 43 characters, so never a token. */
export const sessionKey = (token: string) => createHash("sha256").update(token).digest("hex");

/** `id` is the cookie's token (shown once, here); `key` is what the database and the rest of the API call it. */
export async function createSession(db: Db | Tx, userId: string, now = new Date()) {
  const id = randomBytes(32).toString("base64url");
  const key = sessionKey(id);
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await db.insert(sessions).values({ id: key, userId, expiresAt, createdAt: stampAt(now.getTime()) });
  return { id, key, expiresAt };
}

/**
 * The user behind the cookie `token` (sliding its expiry when due), or null. Expired rows are deleted on sight, and so
 * are rows past the 90-day cap (decision 11). `sessionId` is the stored key (M1); a row stored before M1 under the token
 * itself is re-keyed here, once.
 */
export async function resolveSession(db: Db, token: string, now = new Date()) {
  const key = sessionKey(token);
  const find = (id: string) => db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, id))
    .limit(1);
  let [row] = await find(key);
  if (!row) {
    // M1: a session from before hashing, stored under the token. Re-keyed to its hash now (the token is no longer in
    // the database). A parallel request (a page load sends several) may re-key it between this request's two reads:
    // then the key is read once more before the answer is "no session".
    const [legacy] = await find(token);
    if (legacy) {
      row = legacy;
      await db.update(sessions).set({ id: key }).where(eq(sessions.id, token));
    } else {
      [row] = await find(key);
      if (!row) return null;
    }
  }
  const cap = row.session.createdAt.getTime() + SESSION_MAX_MS; // decision 11
  if (row.session.expiresAt.getTime() <= now.getTime() || cap <= now.getTime()) {
    await db.delete(sessions).where(eq(sessions.id, key));
    return null;
  }
  let expiresAt = row.session.expiresAt;
  let slid = false;
  if (expiresAt.getTime() - now.getTime() < SESSION_TTL_MS - SLIDE_AFTER_MS) {
    const next = Math.min(now.getTime() + SESSION_TTL_MS, cap); // decision 11: never past the cap
    if (next > expiresAt.getTime()) {
      expiresAt = new Date(next);
      await db.update(sessions).set({ expiresAt }).where(eq(sessions.id, key));
      slid = true;
    }
  }
  return { sessionId: key, token, user: row.user, expiresAt, slid };
}

/**
 * The user behind session `id` if it is still live now, else null. No slide, no delete: the edge's second look after a
 * write's body arrived (test crew run 2, bug 2; core/edge.ts), one primary-key read. Decision 11: the cap counts too.
 */
export async function liveSessionUser(db: Db, id: string, now = new Date()): Promise<UserRow | null> {
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, now), gt(sessions.createdAt, new Date(now.getTime() - SESSION_MAX_MS))))
    .limit(1);
  return row?.user ?? null;
}

export async function deleteSession(db: Db | Tx, id: string): Promise<boolean> {
  const gone = await db.delete(sessions).where(eq(sessions.id, id)).returning({ id: sessions.id });
  return gone.length > 0;
}

/**
 * Decision 11: end every session of `userId` (SIGN OUT EVERYWHERE, a reset by code), or every one but `keep` (CHANGE
 * PASSWORD keeps the one making the change). The stored keys of the rows it deleted, for the hub (bus session.ended).
 * One statement on sessions_user.
 */
export async function deleteUserSessions(db: Db | Tx, userId: string, keep?: string): Promise<string[]> {
  const where = keep ? and(eq(sessions.userId, userId), ne(sessions.id, keep)) : eq(sessions.userId, userId);
  const gone = await db.delete(sessions).where(where).returning({ id: sessions.id });
  return gone.map((g) => g.id);
}

/** Decision 11: delete every ended row (past expires_at, or past the cap). One statement; the count it deleted. */
export async function sweepSessions(db: Db, now = new Date()): Promise<number> {
  const gone = await db.delete(sessions)
    .where(or(lte(sessions.expiresAt, now), lte(sessions.createdAt, new Date(now.getTime() - SESSION_MAX_MS))))
    .returning({ id: sessions.id });
  return gone.length;
}
