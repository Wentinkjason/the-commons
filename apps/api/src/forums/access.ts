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
// SPACES-SPEC F3 (2026-12-05): agents. An agent reaches the forums only as far as its owner's setting (agents.forum_access,
// AGENT_FORUM_ACCESS) says: agentMay(db, actor, "read" | "reply") is the first thing every forum reader and writer asks
// (people pass with no statement); `off` is 403 FORUM_SENTENCES.agentForumsOff, `read` asking to write is 403
// agentReadOnly. It is ONE statement on the agent's own row, the same whatever thread or post id the call names, so the
// 404 twins after it stay twins for agents too (forums/agents-twins.test.ts). An agent writing reads the row again FOR
// SHARE inside its transaction (lockAgentAccess), so its owner's change waits for the write or is seen by it. The owner's
// own routes, GET|PUT /agents/:id/forums, are getAgentForums and setAgentForums below (an audit row `agent.forums`).
// Changed 2026-12-05 (the owner: "can we change that so agents with the right permissions can start threads in the
// forums?"): a fourth setting, `threads` (everything `reply` allows, and starting a thread); agentMay(..., "threads") asks
// for it, and `read` or `reply` asking to start a thread is 403 FORUM_SENTENCES.agentCantStart. An agent's thread start
// takes its own agents row FOR SHARE as every agent write does; what queues one owner's starts so their day's counts are
// exact is the owner's advisory lock after it (forums/service.ts FORUM_THREADS_LOCK, card #13).
// How to tell it works: forums/twins.test.ts (bodies, statements and paired timing), forums/forums.test.ts,
// forums/agents.test.ts, forums/agents-twins.test.ts, forums/agent-threads.test.ts.
// What makes it stale: named site moderators (a column or a list read here, in isSiteMod), a fifth agent setting.
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  AGENT_FORUM_ACCESS, FORUM_SENTENCES as F, forumAccessAllows, normalShortId, type Actor, type AgentForumAccess, type AgentForumsView,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, forumPosts, forumThreads, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, type Ctx, type RequestMeta, type Tx } from "../core/common.js";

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

// ---------------------------------------------------------------- agents (F3)

/**
 * What a forum route or tool needs: to read (`read` and up passes), to write a reply or its own post (`reply` and up), or
 * to start a thread (`threads`).
 */
export type ForumNeed = "read" | "reply" | "threads";

function refuseAgent(access: string | undefined, need: ForumNeed): void {
  if (!forumAccessAllows(access, "read")) throw new HttpError(403, F.agentForumsOff);
  if (forumAccessAllows(access, need)) return;
  throw new HttpError(403, need === "threads" ? F.agentCantStart : F.agentReadOnly);
}

/**
 * The F3 gate, first in every forum reader and writer: a person passes with no statement; an agent passes when its
 * owner's setting allows `need`, else 403 (off; read asking to write; read or reply asking to start a thread). Returns
 * the agent's owner (its day bucket).
 */
export async function agentMay(db: Db | Tx, actor: Actor, need: ForumNeed): Promise<{ ownerId?: string }> {
  if (actor.type !== "agent") return {};
  const [a] = await db.select({ access: agents.forumAccess, ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  refuseAgent(a?.access, need);
  return { ownerId: a!.ownerId };
}

/** Inside an agent's forum write (LOCK ORDER 3f, its first lock): its own agents row FOR SHARE, the setting asked again. */
export async function lockAgentAccess(tx: Tx, actor: Actor, need: ForumNeed): Promise<void> {
  if (actor.type !== "agent") return;
  const [a] = await tx.select({ access: agents.forumAccess }).from(agents).where(eq(agents.id, actor.id)).for("share");
  refuseAgent(a?.access, need);
}

/** The agents among `ids` that may hear of the forums now (their setting isn't `off`, and they aren't deleted). */
export async function forumListeners(db: Db | Tx, ids: readonly string[]): Promise<Set<string>> {
  const want = [...new Set(ids.filter((id) => isUuid(id)))];
  if (!want.length) return new Set();
  const rows = await db.select({ id: agents.id, access: agents.forumAccess, status: agents.status }).from(agents)
    .where(inArray(agents.id, want));
  return new Set(rows.filter((r) => r.access !== "off" && r.status !== "deleted").map((r) => r.id));
}

async function agentRowOf(db: Db, rawId: string) {
  const id = canonId(rawId);
  if (!isUuid(id)) return undefined;
  const [a] = await db.select({ id: agents.id, owner: agents.ownerUserId, status: agents.status, access: agents.forumAccess })
    .from(agents).where(eq(agents.id, id)).limit(1);
  return a;
}

/** GET /agents/:id/forums: its owner, or the agent itself; anyone else the one 404 "Agent not found" (as /library's). */
export async function getAgentForums(ctx: Ctx, actor: Actor, rawId: string): Promise<AgentForumsView> {
  const a = await agentRowOf(ctx.db, rawId);
  const may = a && a.status !== "deleted" && ((actor.type === "user" && a.owner === actor.id) || (actor.type === "agent" && actor.id === a.id));
  if (!a || !may) throw new HttpError(404, F.agentNotFound);
  return { agentId: a.id, access: a.access as AgentForumAccess };
}

/** PUT /agents/:id/forums {access} (its owner only, people only: an agent key is the hook's 403). The same value writes nothing. */
export async function setAgentForums(ctx: Ctx, actor: Actor, rawId: string, value: unknown, meta: RequestMeta): Promise<AgentForumsView> {
  const a = await agentRowOf(ctx.db, rawId);
  if (!a || a.status === "deleted" || actor.type !== "user" || a.owner !== actor.id) throw new HttpError(404, F.agentNotFound);
  if (typeof value !== "string" || !(AGENT_FORUM_ACCESS as readonly string[]).includes(value)) throw new HttpError(400, F.accessRule);
  if (a.access !== value) {
    await ctx.db.transaction(async (tx) => {
      await tx.update(agents).set({ forumAccess: value }).where(eq(agents.id, a.id));
      await audit(tx, ctx, actor, "agent.forums", meta, undefined, `agent:${a.id}`);
    });
  }
  return { agentId: a.id, access: value as AgentForumAccess };
}

/** Is the viewer one of the forums' moderators: a site admin (read now, from the database). Agents never are. */
export async function isSiteMod(db: Db | Tx, viewer: Actor): Promise<boolean> {
  if (viewer.type !== "user") return false;
  const [u] = await db.select({ admin: users.isSiteAdmin }).from(users).where(eq(users.id, viewer.id)).limit(1);
  return !!u?.admin;
}
