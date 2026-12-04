// What: the ModelSweeper (MODEL-DOCS-SPEC CAD1c "The sweep"), an unref'd timer each minute on the app's clock with
// runOnce for tests, two passes, each one row at a time with its condition asked again under that row's lock:
//   1. an `uploading` build older than 10 minutes becomes `failed` (`The upload didn't finish within 10 minutes`), its
//      blobs deleted and its files `removed` (models/service.ts failBuild: one transaction on the build row, audited as
//      the maker's model.build.fail), and model.build goes out (none for a deleted doc). No room line.
//   2. a model doc deleted more than 30 days ago (D1b has no doc purge): its blobs are erased, its files and builds
//      marked `removed` (removed_how `doc_purge`, no remover), its source rows deleted and latest_build_id cleared, in
//      one transaction holding the doc row FOR UPDATE with deleted_at checked again, so a restore that won the race
//      keeps everything. The builds stay as stubs beside the doc's text; nothing is published (the doc is deleted).
// A room's purge cascades through the foreign keys and needs nothing here.
// Shape borrowed from files/sweep.ts FileSweeper (not imported): one run at a time, a pass that fails is logged and the
// next still runs, startup never fails on it.
// Why: an abandoned upload must give its reservation back (its declared size counts in every budget until then), and a
// deleted model's bytes must leave the live database within the window the spec promises (rule 7).
// How to tell it works: models/sweep.test.ts (the 10-minute expiry by the clock with its event; the 30-day erase after a
// doc delete; a restore before it keeps everything).
// What makes it stale: D1b gaining a doc purge (pass 2 then only has to delete blobs before it), CAD9 (bytes in the file
// store: the erase goes through tombstones), a second API process (two sweepers are safe row by row).
import { and, asc, eq, isNotNull, lte, ne, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { MODEL_SENTENCES as S } from "@commons/shared";
import type { Db } from "../db/index.js";
import { docs, modelBlobs, modelBuilds, modelDocs, modelFiles, modelSources } from "../db/schema.js";
import { msOf, stampAt } from "../core/clock.js";
import type { Ctx } from "../core/common.js";
import type { ModelsRuntime } from "./runtime.js";
import { failBuild } from "./service.js";

/** Rows one pass takes per run; the rest wait a minute. */
export const MODEL_SWEEP_BATCH = 200;

export interface ModelSweepRun { at: Date; expired: number; erased: number }

/** Pass 1: uploads past their 10 minutes end `failed` (failBuild asks `uploading` again under the build row). */
export async function sweepExpiredUploads(ctx: Ctx, rt: ModelsRuntime, nowMs: number, batch = MODEL_SWEEP_BATCH): Promise<number> {
  const due = await ctx.db.select({ id: modelBuilds.id, byType: modelBuilds.byType, byId: modelBuilds.byId }).from(modelBuilds)
    .where(and(eq(modelBuilds.state, "uploading"), lte(modelBuilds.createdAt, new Date(nowMs - rt.limits.uploadMs))))
    .orderBy(asc(modelBuilds.createdAt)).limit(batch);
  let n = 0;
  for (const b of due) {
    if (await failBuild(ctx, { type: b.byType, id: b.byId }, b.id, S.uploadExpired, {})) n += 1;
  }
  return n;
}

/** Pass 2: a model doc deleted more than deletedEraseMs ago loses its bytes; its builds stay as stubs. */
export async function sweepDeletedModels(db: Db, rt: ModelsRuntime, nowMs: number, batch = MODEL_SWEEP_BATCH): Promise<number> {
  const cutoff = new Date(nowMs - rt.limits.deletedEraseMs);
  // Deleted model docs that still hold a live build or a source row.
  const due = await db.select({ id: docs.id }).from(docs)
    .innerJoin(modelDocs, eq(modelDocs.docId, docs.id))
    .where(and(isNotNull(docs.deletedAt), lte(docs.deletedAt, cutoff), sql`(
      exists (select 1 from model_builds b where b.doc_id = ${docs.id} and b.state <> 'removed')
      or exists (select 1 from model_sources s where s.doc_id = ${docs.id}))`))
    .orderBy(asc(docs.id)).limit(batch);
  let n = 0;
  for (const { id } of due) {
    const erased = await db.transaction(async (tx) => {
      const [doc] = await tx.select({ id: docs.id }).from(docs)
        .where(and(eq(docs.id, id), isNotNull(docs.deletedAt), lte(docs.deletedAt, cutoff))).for("update");
      if (!doc) return false; // restored meanwhile
      const live = await tx.select({ id: modelBuilds.id }).from(modelBuilds).where(and(eq(modelBuilds.docId, id), ne(modelBuilds.state, "removed")));
      const [src] = await tx.select({ sha: modelSources.sha256 }).from(modelSources).where(eq(modelSources.docId, id)).limit(1);
      if (!live.length && !src) return false;
      for (const b of live) {
        await tx.delete(modelBlobs).where(eq(modelBlobs.buildId, b.id));
        await tx.update(modelFiles).set({ state: "removed" }).where(and(eq(modelFiles.buildId, b.id), ne(modelFiles.state, "removed")));
      }
      if (live.length) {
        await tx.update(modelBuilds).set({ state: "removed", removedAt: stampAt(nowMs), removedHow: "doc_purge" })
          .where(and(eq(modelBuilds.docId, id), ne(modelBuilds.state, "removed")));
      }
      await tx.delete(modelSources).where(eq(modelSources.docId, id));
      await tx.update(modelDocs).set({ latestBuildId: null }).where(eq(modelDocs.docId, id));
      return true;
    });
    if (erased) n += 1;
  }
  return n;
}

export class ModelSweeper {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<ModelSweepRun | null>;
  last?: ModelSweepRun;

  constructor(private readonly ctx: Ctx, private readonly rt: ModelsRuntime) {}

  /** One run now, both passes. Each pass's failure is logged and the next still runs; nothing is thrown. */
  async runOnce(log?: FastifyBaseLogger): Promise<ModelSweepRun | null> {
    if (this.running) return this.running;
    this.running = (async () => {
      try {
        const nowMs = msOf(this.ctx);
        const run: ModelSweepRun = { at: new Date(nowMs), expired: 0, erased: 0 };
        try {
          run.expired = await sweepExpiredUploads(this.ctx, this.rt, nowMs);
        } catch (err) {
          log?.error({ err, pass: "expired uploads" }, "models sweep: a pass failed; the next run tries again");
        }
        try {
          run.erased = await sweepDeletedModels(this.ctx.db, this.rt, nowMs);
        } catch (err) {
          log?.error({ err, pass: "deleted models" }, "models sweep: a pass failed; the next run tries again");
        }
        this.last = run;
        return run;
      } catch (err) {
        log?.error({ err }, "models sweep failed");
        return null;
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  /** Unless the runtime's sweepEveryMs is 0: run now and then every sweepEveryMs (unref'd). Startup never fails on it. */
  async start(log?: FastifyBaseLogger): Promise<void> {
    const every = this.rt.limits.sweepEveryMs;
    if (every <= 0) return;
    await this.runOnce(log);
    this.timer = setInterval(() => void this.runOnce(log), every);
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
    /** The app's model sweeper, or null with models off (app.ts; tests call runOnce). */
    modelSweeper: ModelSweeper | null;
  }
}
