// What: SPACES-SPEC 4's moderation hooks and categories, the moderators' side of slice F1 (every route under
// /api/v1/admin/forums, behind the site admin's gate: anyone else, agents included, meets its 404 "Not found"):
//   - categories: make one (slug, name, description, who starts threads, agents may reply, and since 2026-12-05 agents
//     may start threads, `agentsStart`, off unless asked), change one (any of those, and its place in the order); never
//     deleted in F1 (the spec says "made and ordered"; a thread's foreign key holds it);
//   - HIDE a post with a reason its author is shown (UNHIDE puts it back); LOCK / UNLOCK, PIN / UNPIN (3 a category at
//     most), MOVE a thread (a move unpins: a pin belongs to the category it was made in); DELETE a thread (soft, kept 30
//     days: the deleted list and RESTORE), and a post's history (every text an edit or its author's delete replaced).
// Every action: one audit row (forum.hide, forum.unhide, forum.lock, forum.unlock, forum.pin, forum.unpin, forum.move,
// forum.thread.delete, forum.thread.restore, forum.category.create, forum.category.update; ids only) and, for what
// happens in a thread, a line in it naming the action, never the moderator nor the reason (forums/service.ts writeLine).
// A same-value action (hide a hidden post, lock a locked thread, restore a live one) writes nothing.
// Moderators are site admins (forums/access.ts isSiteMod; PLAN §13.3's named moderators have no column yet).
// LOCK ORDER (core/common.ts step 3f): category rows FOR UPDATE first (ascending id: a pin locks its category, a move
// both, a category change all of them), then the thread row FOR UPDATE, then the post row FOR NO KEY UPDATE, then
// step-4 rows. A pin or move that finds the thread moved meanwhile (its category isn't the one it locked) is 409.
// Why: spec 4 "Moderation hooks (in v1, before anyone outside is invited to post)".
// How to tell it works: forums/mod.test.ts, forums/twins.test.ts (the admin's routes find deleted threads; others meet
// the gate), core/route-table.test.ts, rooms/delete-doors.test.ts.
// What makes it stale: named site moderators (a second gate beside siteAdminGate), F2's /admin/forums page (it reads
// these), a category delete or archive (not in the spec), a post removal by a moderator (the spec hides, never deletes).
import { and, asc, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import {
  FORUM_LIMITS, FORUM_SENTENCES as F, FORUM_SLUG_RULE, FORUM_WHO_STARTS,
  type Actor, type CreateForumCategoryRequest, type ForumCategoryView, type ForumDeletedThreads, type ForumPostHistory,
  type ForumPostView, type ForumThreadSummary, type HideForumPostRequest, type ModForumThreadRequest, type UpdateForumCategoryRequest,
} from "@commons/shared";
import { forumCategories, forumPostRevisions, forumPosts, forumThreads } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { isBlankText, refuseText } from "../core/text.js";
import { stamp } from "../core/clock.js";
import { withdrawForumNotices } from "../notifications/write.js";
import { lockPost, lockThread, postNotFound, threadByShortId, threadNotFound, type PostRow, type ThreadRow } from "./access.js";
import { categoryBySlug, categoryViewOf, onePostView, postViews, threadSummaries, writeLine, type CategoryRow } from "./service.js";

const DAY = 86_400_000;
const target = {
  thread: (t: Pick<ThreadRow, "id">) => `forum_thread:${t.id}`,
  post: (p: Pick<PostRow, "id">) => `forum_post:${p.id}`,
  category: (c: Pick<CategoryRow, "id">) => `forum_category:${c.id}`,
};

// ---------------------------------------------------------------- categories

function slugOf(raw: unknown): string {
  if (typeof raw !== "string" || !FORUM_SLUG_RULE.test(raw)) throw new HttpError(400, F.slugRule);
  return raw;
}
function nameOf(raw: unknown): string {
  if (typeof raw !== "string" || isBlankText(raw.trim())) throw new HttpError(400, F.nameEmpty);
  const t = raw.trim();
  if (t.length > FORUM_LIMITS.categoryNameMax) throw new HttpError(400, F.nameLong);
  refuseText(t);
  return t;
}
function descriptionOf(raw: unknown): string {
  const t = typeof raw === "string" ? raw.trim() : "";
  if (t.length > FORUM_LIMITS.categoryDescriptionMax) throw new HttpError(400, F.descriptionLong);
  refuseText(t);
  return t;
}
function whoStartsOf(raw: unknown): "everyone" | "mods" {
  if (!(FORUM_WHO_STARTS as readonly unknown[]).includes(raw)) throw new HttpError(400, F.whoStartsRule);
  return raw as "everyone" | "mods";
}

/** Every category FOR UPDATE, in id order (a change of order or a new category's place is counted under them). */
const lockCategories = (tx: Tx) => tx.select().from(forumCategories).orderBy(asc(forumCategories.id)).for("update");

/** POST /admin/forums/categories: 201 the new category, last in the order. */
export async function createCategory(ctx: Ctx, admin: Actor, req: CreateForumCategoryRequest, meta: RequestMeta): Promise<ForumCategoryView> {
  const values = {
    slug: slugOf(req.slug), name: nameOf(req.name), description: descriptionOf(req.description),
    whoStarts: req.whoStarts === undefined ? "everyone" as const : whoStartsOf(req.whoStarts),
    agentsReply: req.agentsReply ?? true,
    agentsStart: req.agentsStart ?? false, // 2026-12-05: off unless the admin says so
  };
  const id = await ctx.db.transaction(async (tx) => {
    const all = await lockCategories(tx);
    if (all.some((c) => c.slug === values.slug)) throw new HttpError(409, F.slugTaken);
    const at = stamp(ctx); // created_at and updated_at, one time
    const [c] = await tx.insert(forumCategories).values({ ...values, position: all.length, createdAt: at, updatedAt: at }).returning();
    await audit(tx, ctx, admin, "forum.category.create", meta, undefined, target.category(c));
    return c.id;
  });
  return categoryViewOf(ctx.db, id);
}

/** PATCH /admin/forums/categories/:slug: any of its fields, and its place (`position`, 0 first; past the end is last). */
export async function updateCategory(
  ctx: Ctx, admin: Actor, rawSlug: string, req: UpdateForumCategoryRequest, meta: RequestMeta,
): Promise<ForumCategoryView> {
  await categoryBySlug(ctx.db, rawSlug); // the 404 first
  const patch: Partial<Pick<CategoryRow, "slug" | "name" | "description" | "whoStarts" | "agentsReply" | "agentsStart">> = {};
  if (req.slug !== undefined) patch.slug = slugOf(req.slug);
  if (req.name !== undefined) patch.name = nameOf(req.name);
  if (req.description !== undefined) patch.description = descriptionOf(req.description);
  if (req.whoStarts !== undefined) patch.whoStarts = whoStartsOf(req.whoStarts);
  if (req.agentsReply !== undefined) patch.agentsReply = req.agentsReply;
  if (req.agentsStart !== undefined) patch.agentsStart = req.agentsStart;
  const id = await ctx.db.transaction(async (tx) => {
    const all = await lockCategories(tx);
    const c = all.find((x) => x.slug === String(rawSlug).toLowerCase());
    if (!c) throw new HttpError(404, F.categoryNotFound);
    if (patch.slug !== undefined && patch.slug !== c.slug && all.some((x) => x.slug === patch.slug)) throw new HttpError(409, F.slugTaken);
    const changed = (Object.keys(patch) as (keyof typeof patch)[]).filter((k) => patch[k] !== c[k]);
    // The order: the list as it stands, this one taken out and put back at `position`, every place renumbered 0..n-1.
    const order = [...all].sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1));
    let moves: { id: string; position: number }[] = [];
    if (req.position !== undefined) {
      const rest = order.filter((x) => x.id !== c.id);
      rest.splice(Math.min(req.position, rest.length), 0, c);
      moves = rest.map((x, i) => ({ id: x.id, position: i })).filter((m) => all.find((x) => x.id === m.id)!.position !== m.position);
    }
    if (!changed.length && !moves.length) return c.id;
    const at = stamp(ctx);
    if (changed.length) await tx.update(forumCategories).set({ ...Object.fromEntries(changed.map((k) => [k, patch[k]])), updatedAt: at }).where(eq(forumCategories.id, c.id));
    for (const m of moves) await tx.update(forumCategories).set({ position: m.position, updatedAt: at }).where(eq(forumCategories.id, m.id));
    await audit(tx, ctx, admin, "forum.category.update", meta, undefined, target.category(c));
    return c.id;
  });
  return categoryViewOf(ctx.db, id);
}

// ---------------------------------------------------------------- posts

/** A post by id in any thread, deleted threads included (the moderators' door), or the one 404. */
async function anyPost(ctx: Ctx, rawId: unknown): Promise<PostRow> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw postNotFound();
  const [p] = await ctx.db.select().from(forumPosts).where(eq(forumPosts.id, id)).limit(1);
  if (!p) throw postNotFound();
  return p;
}

function reasonOf(raw: unknown): string {
  if (typeof raw !== "string" || isBlankText(raw.trim())) throw new HttpError(400, F.reasonEmpty);
  const t = raw.trim();
  if (t.length > FORUM_LIMITS.hideReasonMax) throw new HttpError(400, F.reasonLong);
  refuseText(t);
  return t;
}

/** POST /admin/forums/posts/:id/hide {reason}: hidden from everyone but its author and the moderators; a line says so. */
export async function hidePost(ctx: Ctx, admin: Actor, rawId: string, req: HideForumPostRequest, meta: RequestMeta): Promise<ForumPostView> {
  const pre = await anyPost(ctx, rawId);
  const reason = reasonOf(req.reason);
  await ctx.db.transaction(async (tx) => {
    const t = await lockThread(tx, pre.threadId);
    const p = await lockPost(tx, pre.id);
    if (!t || !p) throw postNotFound();
    if (p.deletedAt) throw new HttpError(409, F.postDeleted);
    if (p.hiddenAt) return;
    await tx.update(forumPosts).set({ hiddenAt: stamp(ctx), hiddenBy: admin.id, hiddenReason: reason }).where(eq(forumPosts.id, p.id));
    await writeLine(tx, ctx, t, "hidden", { postNumber: p.number });
    await withdrawForumNotices(tx, ctx, t.id, p.id);
    await audit(tx, ctx, admin, "forum.hide", meta, undefined, target.post(p));
  });
  return onePostView(ctx, admin, pre.id, true);
}

/** POST /admin/forums/posts/:id/unhide: shown again (its reason dropped); a line says so. */
export async function unhidePost(ctx: Ctx, admin: Actor, rawId: string, meta: RequestMeta): Promise<ForumPostView> {
  const pre = await anyPost(ctx, rawId);
  await ctx.db.transaction(async (tx) => {
    const t = await lockThread(tx, pre.threadId);
    const p = await lockPost(tx, pre.id);
    if (!t || !p) throw postNotFound();
    if (!p.hiddenAt) return;
    await tx.update(forumPosts).set({ hiddenAt: null, hiddenBy: null, hiddenReason: null }).where(eq(forumPosts.id, p.id));
    await writeLine(tx, ctx, t, "unhidden", { postNumber: p.number });
    await audit(tx, ctx, admin, "forum.unhide", meta, undefined, target.post(p));
  });
  return onePostView(ctx, admin, pre.id, true);
}

/** GET /admin/forums/posts/:id/history: the post as a moderator sees it and every text replaced, oldest first. */
export async function postHistory(ctx: Ctx, admin: Actor, rawId: string): Promise<ForumPostHistory> {
  const p = await anyPost(ctx, rawId);
  const [t] = await ctx.db.select({ shortId: forumThreads.shortId, title: forumThreads.title }).from(forumThreads).where(eq(forumThreads.id, p.threadId));
  const revs = await ctx.db.select().from(forumPostRevisions).where(eq(forumPostRevisions.postId, p.id))
    .orderBy(asc(forumPostRevisions.replacedAt), asc(forumPostRevisions.id));
  return {
    post: (await postViews(ctx.db, ctx, admin, [p], true))[0],
    thread: { id: t.shortId, title: t.title },
    revisions: revs.map((r) => ({
      body: r.body, ...(r.title !== null ? { title: r.title } : {}), cause: r.cause as "edit" | "delete", replacedAt: r.replacedAt.toISOString(),
    })),
  };
}

// ---------------------------------------------------------------- threads

/** A live thread by short id for a moderator (a deleted one is 404 here: restore it first), or the one 404. */
async function liveThreadFor(ctx: Ctx, rawTid: unknown): Promise<ThreadRow> {
  const t = await threadByShortId(ctx.db, rawTid);
  if (!t || t.deletedAt) throw threadNotFound();
  return t;
}

async function summaryOf(ctx: Ctx, threadId: string): Promise<ForumThreadSummary> {
  const [t] = await ctx.db.select().from(forumThreads).where(eq(forumThreads.id, threadId));
  return (await threadSummaries(ctx.db, [t]))[0];
}

/**
 * PATCH /admin/forums/t/:tid {locked?, pinned?, category?}: in that order of effect, move (unpins), lock or unlock, pin
 * or unpin. Each change that changes something: a line and an audit row. 3 pins a category at most (409).
 */
export async function modThread(ctx: Ctx, admin: Actor, rawTid: string, req: ModForumThreadRequest, meta: RequestMeta): Promise<ForumThreadSummary> {
  if (req.locked === undefined && req.pinned === undefined && req.category === undefined) throw new HttpError(400, F.nothingToChange);
  const pre = await liveThreadFor(ctx, rawTid);
  const to = req.category !== undefined ? await categoryBySlug(ctx.db, req.category) : undefined;
  const moving = !!to && to.id !== pre.categoryId;
  const cats = [...new Set([...(req.pinned !== undefined || moving ? [pre.categoryId] : []), ...(moving ? [to!.id] : [])])].sort();
  await ctx.db.transaction(async (tx) => {
    if (cats.length) {
      await tx.select({ id: forumCategories.id }).from(forumCategories)
        .where(sql`${forumCategories.id} = any(${`{${cats.join(",")}}`}::uuid[])`).orderBy(asc(forumCategories.id)).for("update");
    }
    const t = await lockThread(tx, pre.id);
    if (!t || t.deletedAt) throw threadNotFound();
    if (cats.length && t.categoryId !== pre.categoryId) throw new HttpError(409, F.threadMoved);
    let categoryId = t.categoryId;
    let pinned = !!t.pinnedAt;
    if (moving) {
      await tx.update(forumThreads).set({ categoryId: to!.id, pinnedAt: null }).where(eq(forumThreads.id, t.id));
      await writeLine(tx, ctx, t, "moved", { from: t.categoryId, to: to!.id });
      await audit(tx, ctx, admin, "forum.move", meta, undefined, target.thread(t));
      categoryId = to!.id;
      pinned = false;
    }
    if (req.locked !== undefined && req.locked !== !!t.lockedAt) {
      await tx.update(forumThreads).set({ lockedAt: req.locked ? stamp(ctx) : null }).where(eq(forumThreads.id, t.id));
      await writeLine(tx, ctx, t, req.locked ? "locked" : "unlocked");
      await audit(tx, ctx, admin, req.locked ? "forum.lock" : "forum.unlock", meta, undefined, target.thread(t));
    }
    if (req.pinned !== undefined && req.pinned !== pinned) {
      if (req.pinned) {
        const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(forumThreads).where(and(
          eq(forumThreads.categoryId, categoryId), isNotNull(forumThreads.pinnedAt), sql`${forumThreads.deletedAt} is null`, ne(forumThreads.id, t.id),
        ));
        if (Number(n) >= FORUM_LIMITS.pinsPerCategory) throw new HttpError(409, F.pinsFull);
      }
      await tx.update(forumThreads).set({ pinnedAt: req.pinned ? stamp(ctx) : null }).where(eq(forumThreads.id, t.id));
      await writeLine(tx, ctx, t, req.pinned ? "pinned" : "unpinned");
      await audit(tx, ctx, admin, req.pinned ? "forum.pin" : "forum.unpin", meta, undefined, target.thread(t));
    }
  });
  return summaryOf(ctx, pre.id);
}

/**
 * DELETE /admin/forums/t/:tid: gone for everyone outside /admin/forums (the unknown thread's 404 on every route), its pin
 * dropped and its unread notices out of the unread count; kept FORUM_LIMITS.deletedKeepDays days for a restore, then
 * purged (forums/sweep.ts). Again: nothing.
 */
export async function deleteThread(ctx: Ctx, admin: Actor, rawTid: string, meta: RequestMeta): Promise<void> {
  const pre = await threadByShortId(ctx.db, rawTid);
  if (!pre) throw threadNotFound();
  await ctx.db.transaction(async (tx) => {
    const t = await lockThread(tx, pre.id);
    if (!t) throw threadNotFound();
    if (t.deletedAt) return;
    await tx.update(forumThreads).set({ deletedAt: stamp(ctx), pinnedAt: null }).where(eq(forumThreads.id, t.id));
    await withdrawForumNotices(tx, ctx, t.id);
    await audit(tx, ctx, admin, "forum.thread.delete", meta, undefined, target.thread(t));
  });
}

/** POST /admin/forums/t/:tid/restore: a deleted thread back (until it is purged); a line says so. A live one: nothing. */
export async function restoreThread(ctx: Ctx, admin: Actor, rawTid: string, meta: RequestMeta): Promise<ForumThreadSummary> {
  const pre = await threadByShortId(ctx.db, rawTid);
  if (!pre) throw threadNotFound();
  await ctx.db.transaction(async (tx) => {
    const t = await lockThread(tx, pre.id);
    if (!t) throw threadNotFound();
    if (!t.deletedAt) return;
    await tx.update(forumThreads).set({ deletedAt: null }).where(eq(forumThreads.id, t.id));
    await writeLine(tx, ctx, t, "restored");
    await audit(tx, ctx, admin, "forum.thread.restore", meta, undefined, target.thread(t));
  });
  return summaryOf(ctx, pre.id);
}

/** GET /admin/forums/deleted: the threads waiting to be purged, newest delete first (at most 200), and when each goes. */
export async function deletedThreads(ctx: Ctx): Promise<ForumDeletedThreads> {
  const rows = await ctx.db.select().from(forumThreads).where(isNotNull(forumThreads.deletedAt))
    .orderBy(desc(forumThreads.deletedAt), desc(forumThreads.id)).limit(200);
  const sums = await threadSummaries(ctx.db, rows);
  const keep = FORUM_LIMITS.deletedKeepDays * DAY;
  return {
    threads: rows.map((t, i) => ({
      ...sums[i], deletedAt: t.deletedAt!.toISOString(), purgeAt: new Date(t.deletedAt!.getTime() + keep).toISOString(),
    })),
  };
}
