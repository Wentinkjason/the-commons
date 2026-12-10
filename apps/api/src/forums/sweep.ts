// What: the ForumSweeper (SPACES-SPEC 4, F1): at start, the seed categories (FORUM_CATEGORY_SEED) when the forums have
// none at all; then, at start and once a day, the purge of threads a moderator deleted more than
// FORUM_LIMITS.deletedKeepDays (30) days ago, with everything in them (posts, their revisions, follows, lines: the
// cascade) and their posts' link_refs rows (ids only, no foreign key, so deleted here first). An unref'd timer on the
// app's clock (BuildAppOptions.forumSweepMs; 0 = seed only, no timer: tests call purgeOnce()); one run at a time; a
// failure is logged and never fails startup.
// Shape borrowed from games/clock.ts MatchClock and rooms/delete.ts RoomPurge (not imported).
// Why the seed lives here and not in the migration: the migration is drizzle-kit's own output (no hand-written SQL), and
// the forums must have their categories on the live box right after `db:migrate` and a restart. "When there are none"
// means an admin's later edits stand: renamed, reordered or added categories are never touched again; only a forum with
// no category at all (a new database) gets the list.
// Why the purge: spec 4's "DELETE a thread (soft, 30 days)"; after that a restore is no longer offered.
// How to tell it works: forums/mod.test.ts ("the purge"), forums/forums.test.ts ("the seed list").
// What makes it stale: a second API process (two seeds race only on the slug's unique index: one wins, the other inserts
// nothing; two purges delete the same rows harmlessly), the spec changing the keep time (FORUM_LIMITS).
import type { FastifyBaseLogger } from "fastify";
import { and, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { FORUM_CATEGORY_SEED, FORUM_LIMITS } from "@commons/shared";
import { forumCategories, forumPosts, forumThreads, linkRefs } from "../db/schema.js";
import type { Ctx } from "../core/common.js";
import { msOf, stamp } from "../core/clock.js";
import { forumGoneMarkers, removeWithThreads } from "./pictures.js";

export const FORUM_SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
const PURGE_BATCH = 200;

/** The seed list, written in one transaction when no category exists. Returns how many it wrote. */
export async function seedCategories(ctx: Ctx): Promise<number> {
  return ctx.db.transaction(async (tx) => {
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(forumCategories);
    if (Number(n) > 0) return 0;
    const at = stamp(ctx); // every seed row's created_at and updated_at, one statement
    const rows = await tx.insert(forumCategories).values(FORUM_CATEGORY_SEED.map((c, position) => ({
      slug: c.slug, name: c.name, description: c.description, whoStarts: c.whoStarts, agentsReply: true, position, createdAt: at, updatedAt: at,
    }))).onConflictDoNothing({ target: forumCategories.slug }).returning({ id: forumCategories.id });
    return rows.length;
  });
}

/** Threads deleted more than the keep time ago: their posts' link_refs, then the threads (the rest goes by cascade). */
export async function purgeDeletedThreads(ctx: Ctx): Promise<number> {
  const cut = new Date(msOf(ctx) - FORUM_LIMITS.deletedKeepDays * 24 * 60 * 60 * 1000).toISOString();
  const due = await ctx.db.select({ id: forumThreads.id }).from(forumThreads)
    .where(and(isNotNull(forumThreads.deletedAt), lt(forumThreads.deletedAt, sql`${cut}::timestamptz`)))
    .limit(PURGE_BATCH);
  if (!due.length) return 0;
  const ids = due.map((d) => d.id);
  let gone: string[] = [];
  await ctx.db.transaction(async (tx) => {
    // 2026-12-10: the threads' pictures go too (`removed`, purge due now: the files sweeper erases them).
    gone = await removeWithThreads(tx, ctx, ids);
    await tx.delete(linkRefs).where(sql`${linkRefs.sourceType} = 'forum_post' and ${linkRefs.sourceId} in (
      select ${forumPosts.id} from ${forumPosts} where ${inArray(forumPosts.threadId, ids)})`);
    await tx.delete(forumThreads).where(and(inArray(forumThreads.id, ids), isNotNull(forumThreads.deletedAt)));
  });
  await forumGoneMarkers(ctx, gone);
  return ids.length;
}

export class ForumSweeper {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<number>;

  constructor(private readonly ctx: Ctx, private readonly everyMs = FORUM_SWEEP_EVERY_MS) {}

  /** One purge now: how many threads it removed for good. A failure is logged, never thrown. */
  async purgeOnce(log?: FastifyBaseLogger): Promise<number> {
    if (this.running) return this.running;
    this.running = (async () => {
      try {
        const n = await purgeDeletedThreads(this.ctx);
        if (n && log) log.info({ purged: n }, "forums: deleted threads purged");
        return n;
      } catch (err) {
        log?.error({ err }, "forum purge failed; the next run tries again");
        return 0;
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  /** The seed (always), then unless everyMs is 0: a purge now and every everyMs (unref'd). Never throws. */
  async start(log?: FastifyBaseLogger): Promise<void> {
    try {
      const n = await seedCategories(this.ctx);
      if (n && log) log.info({ categories: n }, "forums: seed categories written");
    } catch (err) {
      log?.error({ err }, "forum seed failed; it is tried again at the next start");
    }
    if (this.everyMs <= 0) return;
    await this.purgeOnce(log);
    this.timer = setInterval(() => void this.purgeOnce(log), this.everyMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}

declare module "fastify" {
  interface FastifyInstance {
    /** The app's forum sweeper (app.ts; tests call purgeOnce). */
    forumSweeper: ForumSweeper;
  }
}
