// What: the forums' read rule (SPACES-SPEC 1.1 and 4 "Who reads": everyone signed in), its one exception (a thread a
// moderator deleted is gone for everyone outside /admin/forums for its 30 days, then purged), the 404 twins' gates, and
// who a moderator is.
// The gates: threadGate (by short id) and postGate (by post id) are each ONE narrow statement, the same text for a
// deleted thread and an unknown id, with the deleted test inside it, so both come back with no row; nothing more is read
// for a reader who gets the 404. A malformed id makes no statement at all (no row could match it). Measured
// (twins.test.ts, 5 solo runs, 2026-12-04): a thread read 0.46-0.60 of pairs slower for the deleted one, a post's edit
// and report 0.52-0.67 (its row is still found by the index and then joined away), under the house bar of 0.75.
// Moderators: a site admin (users.is_site_admin, set by `make-admin`). Spec 4's "the site moderators the owner names
// (PLAN §13.3)" has no names yet and no column: until it does, a forum moderator is a site admin.
// Why: SPACES-SPEC 1.4 step 3 (a site-level object's read rule in one function, tested against the timing-twin rule):
// a deleted thread must answer every route byte for byte as an unknown id, in the same time (forums/twins.test.ts),
// or a stranger learns that a removed thread existed.
// How to tell it works: forums/twins.test.ts (bodies, statements and paired timing), forums/forums.test.ts.
// What makes it stale: F3 (an agent reads only with forum_access: a gate per caller type), named site moderators (a
// column or a list read here, in isSiteMod), FRIENDS-SPEC blocks (a blocked author's post reads differently, not here).
import { and, eq, isNull } from "drizzle-orm";
import { FORUM_SENTENCES as F, normalShortId, type Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import { forumPosts, forumThreads, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, type Tx } from "../core/common.js";

export type ThreadRow = typeof forumThreads.$inferSelect;
export type PostRow = typeof forumPosts.$inferSelect;

export const threadNotFound = () => new HttpError(404, F.threadNotFound);
export const postNotFound = () => new HttpError(404, F.postNotFound);

/**
 * The 404 twins' gate for a thread: its uuid when it exists and isn't deleted; null for unknown, malformed and deleted.
 * The deleted test is in the statement, so a deleted thread and an unknown id both come back with no row at all
 * (2026-12-04: with the test in code, the deleted one's row made it the slower in 58-69% of the paired timings).
 */
export async function threadGate(db: Db | Tx, rawId: unknown): Promise<string | null> {
  const shortId = normalShortId(rawId);
  if (!shortId) return null;
  const [t] = await db.select({ id: forumThreads.id })
    .from(forumThreads).where(and(eq(forumThreads.shortId, shortId), isNull(forumThreads.deletedAt))).limit(1);
  return t?.id ?? null;
}

/** The 404 twins' gate for a post: its id and thread when it exists in a thread that isn't deleted; else null (no row). */
export async function postGate(db: Db | Tx, rawId: unknown): Promise<{ id: string; threadId: string } | null> {
  const id = canonId(rawId);
  if (!isUuid(id)) return null;
  const [p] = await db.select({ id: forumPosts.id, threadId: forumPosts.threadId })
    .from(forumPosts).innerJoin(forumThreads, and(eq(forumThreads.id, forumPosts.threadId), isNull(forumThreads.deletedAt)))
    .where(eq(forumPosts.id, id)).limit(1);
  return p ?? null;
}

/** A thread by its short id, deleted ones included (the moderators' routes), optionally locked FOR UPDATE. */
export async function threadByShortId(db: Db | Tx, rawId: unknown, opts: { lock?: boolean } = {}): Promise<ThreadRow | null> {
  const shortId = normalShortId(rawId);
  if (!shortId) return null;
  const q = db.select().from(forumThreads).where(eq(forumThreads.shortId, shortId)).limit(1);
  const [t] = opts.lock ? await q.for("update") : await q;
  return t ?? null;
}

/** The thread row by its uuid, FOR UPDATE: every forum write that touches a thread or its posts takes this first. */
export async function lockThread(tx: Tx, threadId: string): Promise<ThreadRow | null> {
  const [t] = await tx.select().from(forumThreads).where(eq(forumThreads.id, threadId)).for("update");
  return t ?? null;
}

/**
 * A post row FOR NO KEY UPDATE (after its thread's lock): the lock an UPDATE of its columns takes anyway, which doesn't
 * wait for a reply quoting it (that insert's foreign key takes KEY SHARE on the quoted post).
 */
export async function lockPost(tx: Tx, postId: string): Promise<PostRow | null> {
  const [p] = await tx.select().from(forumPosts).where(eq(forumPosts.id, postId)).for("no key update");
  return p ?? null;
}

/** Is the viewer one of the forums' moderators: a site admin (read now, from the database). Agents never are. */
export async function isSiteMod(db: Db | Tx, viewer: Actor): Promise<boolean> {
  if (viewer.type !== "user") return false;
  const [u] = await db.select({ admin: users.isSiteAdmin }).from(users).where(eq(users.id, viewer.id)).limit(1);
  return !!u?.admin;
}
