// What: UPLOADS-SPEC F1e, the site admin's file routes (behind beta/routes.ts siteAdminGate in files/routes.ts: 404 `Not
// found` to everyone else, agents included):
//   - adminUsage (GET /admin/files/usage): numbers and ids only, from rows, the runtime's disk reading and the sweeper's
//     last store scan (orphans, missing, markedReady; 0 before the first daily scan).
//   - the report-bound door (adminFile): a file an OPEN report names, or a held one; anything else is the 404 `File not
//     found` (an admin does not browse private rooms). Each read through it audits `file.admin.view`: GET /admin/files/:id
//     (AdminFileView: metadata, sha256, state, hold), and the content and thumb (GET and HEAD) through serveFile with the
//     same header set (files/serve.ts `admin`: no marker check, the bytes under f/ or h/).
//   - adminRemove (POST /admin/files/:id/remove {reason}): removed by the admin, no undo, purge due now (the sweeper still
//     keeps it while an open report names it or it is held); the uploader is notified with the reason; audit
//     `file.remove.admin`; `file.removed` by the admin to the room.
//   - holdFile (POST /admin/files/:id/hold {reason}): in order, the row is marked held (unfetchable from that commit), the
//     marker is put, the two objects move from f/ to h/, storage_key follows (the sweeper's pass 9 finishes a hold a crash
//     interrupted). Held: skipped by every purge (files/sweep.ts passes 5 and 6, so the room purge path too) and by
//     `files:check --fix`; h/ is left out of the off-box backup (F1h). The uploader is not told. Audit `file.hold`. The
//     room reads it as `file.removed` by the admin.
//   - releaseFile (POST /admin/files/:id/release): moved back to f/ under the row lock, the marker deleted when the file
//     is ready again (a removed one keeps it), back to what it was. Audit `file.release`; the room reads `file.restored`
//     (or `file.removed` as it was, for a removed one).
// Why: rule 7 (an open report or a hold keeps a file; an admin hold makes it unfetchable by everyone and keeps it out of
// every purge and the backup) and "An admin browsing private rooms: report-bound, audited".
// How to tell it works: files/hold.test.ts (the admin routes 404 for a file no open report names and write
// `file.admin.view` when they answer; a held file is 404 on every door, lives under h/, survives its room's purge and a
// `--fix`, comes back on release; a hold interrupted after the commit is finished by the sweeper).
// What makes it stale: the admin page (web: the usage numbers and the mods' instruction; not built in F1e), F3 (an
// agent's file notifies its owner), a legal answer on holds and the backup (F1h), the S3 store (move is a copy there).
import { Readable } from "node:stream";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import {
  FILES_SENTENCES, type Actor, type AdminFileView, type AdminFilesUsage, type FileRemovedBy, type FileRestoredEvent, type FileKind,
} from "@commons/shared";
import { files, reports } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, isUuid, publish, type Ctx, type RequestMeta } from "../core/common.js";
import { stamp, stampAt, type Clocked } from "../core/clock.js";
import type { FilesRuntime } from "./runtime.js";
import type { FileSweeper } from "./sweep.js";
import { HOLDING } from "./quota.js";
import { fileKeys } from "./store.js";
import { afterRemoval, notifyUploader, removalReason } from "./remove.js";
import { liveView, type FileRow } from "./views.js";

const S = FILES_SENTENCES;
const notFound = () => new HttpError(404, S.fileNotFound);
const held = sql`coalesce(${files.size}, ${files.declaredSize}) + coalesce(${files.thumbSize}, 0)`;
const count = sql<number>`count(*)::int`.mapWith(Number);

/** GET /admin/files/usage. */
export async function adminUsage(ctx: Ctx, rt: FilesRuntime, sweeper: FileSweeper | null): Promise<AdminFilesUsage> {
  const holding = inArray(files.state, [...HOLDING]);
  const [site] = await ctx.db.select({ bytes: sql<number>`coalesce(sum(${held}), 0)::bigint`.mapWith(Number), n: count }).from(files).where(holding);
  const top = await ctx.db
    .select({ roomId: files.roomId, bytes: sql<number>`coalesce(sum(${held}), 0)::bigint`.mapWith(Number), n: count })
    .from(files)
    .where(and(holding, isNotNull(files.roomId)))
    .groupBy(files.roomId)
    .orderBy(desc(sql`coalesce(sum(${held}), 0)`), files.roomId)
    .limit(20);
  const [pending] = await ctx.db.select({ n: count }).from(files).where(and(eq(files.state, "ready"), isNull(files.unitId), isNull(files.heldAt)));
  const [awaiting] = await ctx.db.select({ n: count }).from(files).where(eq(files.state, "removed"));
  const [heldN] = await ctx.db.select({ n: count }).from(files).where(isNotNull(files.heldAt));
  const disk = rt.disk;
  const level = rt.diskLevel();
  const bytes = site?.bytes ?? 0;
  // unavailable: the folder isn't this database's (every file route 503s); low: the disk's second level or past (sweep
  // now, alarm; at the third pieces stop too); stopped: new uploads stop (the disk's first level, the site ceiling, or no
  // disk reading for diskStaleMs: files/runtime.ts diskFresh).
  const state: AdminFilesUsage["state"] = !rt.available() ? "unavailable"
    : level >= 2 ? "low"
      : level === 1 || !rt.diskFresh() || bytes >= rt.limits.siteBytes ? "stopped" : "ok";
  const health = sweeper?.health;
  return {
    bytes, maxBytes: rt.limits.siteBytes, files: site?.n ?? 0,
    diskUsedPercent: disk ? Math.round(disk.usedPercent * 10) / 10 : 0, diskFreeBytes: disk ? disk.freeBytes : 0, state,
    rooms: top.map((r) => ({ roomId: r.roomId!, bytes: r.bytes, files: r.n })),
    pending: pending?.n ?? 0, awaitingPurge: awaiting?.n ?? 0, held: heldN?.n ?? 0,
    orphans: health?.orphans ?? 0, missing: health?.missing ?? 0, markedReady: health?.marked ?? 0,
  };
}

/** The admin's door: the row of a file an OPEN report names, or a held one; null for anything else. */
async function reportedOrHeld(ctx: Ctx, idIn: unknown): Promise<FileRow | null> {
  if (!isUuid(idIn)) return null;
  const id = idIn.toLowerCase();
  const [row] = await ctx.db.select().from(files).where(and(eq(files.id, id), sql`(${files.heldAt} is not null or exists (
    select 1 from ${reports} where ${reports.fileId} = ${files.id} and ${reports.closedAt} is null))`)).limit(1);
  return row ?? null;
}

export function adminView(row: FileRow): AdminFileView {
  return {
    id: row.id,
    ...(row.roomId ? { roomId: row.roomId } : {}),
    ...(row.kind ? { kind: row.kind as FileKind } : {}),
    ...(row.size !== null ? { size: row.size } : {}),
    ...(row.width !== null ? { width: row.width } : {}),
    ...(row.height !== null ? { height: row.height } : {}),
    ...(row.sha256 ? { sha256: row.sha256 } : {}),
    state: row.state as AdminFileView["state"],
    uploader: { type: row.uploaderType, id: row.uploaderId },
    createdAt: row.createdAt.toISOString(),
    ...(row.heldAt ? { held: { at: row.heldAt.toISOString(), ...(row.holdReason ? { reason: row.holdReason } : {}) } } : {}),
  };
}

const viewed = (ctx: Ctx, rt: FilesRuntime, actor: Actor, row: FileRow, meta: RequestMeta) =>
  audit(ctx.db, { now: rt.now }, actor, "file.admin.view", meta, row.roomId ?? undefined, `file:${row.id}`);

/** GET /admin/files/:id. */
export async function adminFile(ctx: Ctx, rt: FilesRuntime, actor: Actor, id: string, meta: RequestMeta): Promise<AdminFileView> {
  const row = await reportedOrHeld(ctx, id);
  if (!row) throw notFound();
  await viewed(ctx, rt, actor, row, meta);
  return adminView(row);
}

/** GET and HEAD of /admin/files/:id/content and /thumb: the row to serve (its bytes not yet purged), audited. */
export async function adminFileForBytes(ctx: Ctx, rt: FilesRuntime, actor: Actor, id: string, meta: RequestMeta): Promise<FileRow> {
  const row = await reportedOrHeld(ctx, id);
  if (!row || (row.state !== "ready" && row.state !== "removed")) throw notFound();
  await viewed(ctx, rt, actor, row, meta);
  return row;
}

/** POST /admin/files/:id/remove {reason}: 204. */
export async function adminRemove(
  ctx: Ctx, rt: FilesRuntime, actor: Actor, id: string, body: unknown, meta: RequestMeta, log?: FastifyBaseLogger,
): Promise<void> {
  const first = await reportedOrHeld(ctx, id);
  if (!first) throw notFound();
  const reason = removalReason((body as { reason?: unknown } | null)?.reason, rt.limits);
  const clock: Clocked = { now: rt.now };
  const atMs = rt.now().getTime();
  const done = await ctx.db.transaction(async (tx) => {
    // The one files row (no room lock: the admin's door is not a room's, and its room may be deleted or purged).
    const [row] = await tx.select().from(files).where(eq(files.id, first.id)).for("update");
    if (!row || (row.state !== "ready" && row.state !== "removed")) return null; // purged or gone: nothing left to remove
    if (row.state === "removed" && row.removedHow === "admin") return null; // the same removal again: nothing new
    const [u] = await tx.update(files).set({
      state: "removed", removedAt: stampAt(atMs), removedByType: actor.type, removedById: actor.id, removedHow: "admin",
      removeReason: reason, restoreUntil: null, purgeAt: stampAt(atMs), touchedAt: stampAt(atMs),
    }).where(eq(files.id, row.id)).returning();
    await audit(tx, clock, actor, "file.remove.admin", meta, u.roomId ?? undefined, `file:${u.id}`);
    return { row: u, wasHeld: row.heldAt !== null, created: await notifyUploader(tx, clock, actor, u) };
  });
  if (!done) return;
  // A held file already reads to the room as removed by the admin: no second event.
  await afterRemoval(ctx, rt, done.row, done.wasHeld ? null : "admin", done.created, log);
}

/** POST /admin/files/:id/hold {reason}: 200 with the admin's view. Again on a held file: the same view, nothing new. */
export async function holdFile(
  ctx: Ctx, rt: FilesRuntime, actor: Actor, id: string, body: unknown, meta: RequestMeta, log?: FastifyBaseLogger,
): Promise<AdminFileView> {
  const first = await reportedOrHeld(ctx, id);
  if (!first) throw notFound();
  const reason = removalReason((body as { reason?: unknown } | null)?.reason, rt.limits, S.holdReason);
  if (first.heldAt) return adminView(first);
  if (first.state !== "ready" && first.state !== "removed") throw notFound(); // no bytes left to hold
  const clock: Clocked = { now: rt.now };
  const changed = await ctx.db.transaction(async (tx) => {
    const [row] = await tx.select().from(files).where(eq(files.id, first.id)).for("update");
    if (!row || row.heldAt || (row.state !== "ready" && row.state !== "removed")) return null;
    const [u] = await tx.update(files).set({ heldAt: stamp(clock), heldBy: actor.id, holdReason: reason, markerCheckedAt: null })
      .where(eq(files.id, row.id)).returning();
    await audit(tx, clock, actor, "file.hold", meta, u.roomId ?? undefined, `file:${u.id}`);
    return u;
  });
  if (!changed) {
    const [now] = await ctx.db.select().from(files).where(eq(files.id, first.id));
    if (!now || !now.heldAt) throw notFound();
    return adminView(now);
  }
  // Unfetchable since that commit (its marker_checked_at was cleared there). Then the marker, then the room hears it as
  // removed by the admin (a hold is told to nobody else), then the bytes to h/ with the row's key and the marker's stamp
  // after them. A failure or a crash anywhere past the commit leaves marker_checked_at empty, so the sweeper's next pass
  // 9 finishes it (the marker, and the bytes still under f/).
  try {
    await rt.store.put(fileKeys(changed.id).gone, Readable.from([]), 0);
  } catch (err) {
    log?.error({ err, fileId: changed.id }, "files: writing a held file's marker failed; the sweeper finishes it");
  }
  await afterRemoval(ctx, rt, changed, "admin", [], log, { marker: false });
  let row = changed;
  try {
    row = await moveHeld(ctx, rt, changed.id, "hold", async () => ({ markerCheckedAt: stamp(clock) }));
  } catch (err) {
    log?.error({ err, fileId: changed.id }, "files: moving a held file's bytes to h/ failed; the sweeper finishes it");
  }
  return adminView(row);
}

type Tx = Parameters<Parameters<Ctx["db"]["transaction"]>[0]>[0];

/**
 * The bytes of a held file to h/ ("hold") or back to f/ ("release"), and storage_key after them, under the row lock;
 * `extra` adds columns to that same update (and may write in the transaction). The store's move is fine when it was done
 * before (the source gone, the destination there), so a retry after a failed commit finishes.
 */
async function moveHeld(
  ctx: Ctx, rt: FilesRuntime, id: string, to: "hold" | "release", extra?: (tx: Tx, row: FileRow) => Promise<Record<string, unknown>>,
): Promise<FileRow> {
  const k = fileKeys(id);
  const [from, dest, fromThumb, destThumb] = to === "hold"
    ? [k.original, k.heldOriginal, k.thumb, k.heldThumb]
    : [k.heldOriginal, k.original, k.heldThumb, k.thumb];
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx.select().from(files).where(eq(files.id, id)).for("update");
    if (!row) throw notFound();
    if (to === "hold" && !row.heldAt) return row; // released meanwhile
    const moving = row.storageKey === from;
    if (moving) {
      await rt.store.move(from, dest);
      if (await rt.store.exists(fromThumb)) await rt.store.move(fromThumb, destThumb);
    }
    const set: Record<string, unknown> = { ...(moving ? { storageKey: dest } : {}), ...(extra ? await extra(tx, row) : {}) };
    if (!Object.keys(set).length) return row;
    const [u] = await tx.update(files).set(set as never).where(eq(files.id, id)).returning();
    return u;
  });
}

/** POST /admin/files/:id/release: 200 with the admin's view. Not held: the same view, nothing new. */
export async function releaseFile(
  ctx: Ctx, rt: FilesRuntime, actor: Actor, id: string, meta: RequestMeta, _log?: FastifyBaseLogger,
): Promise<AdminFileView> {
  const first = await reportedOrHeld(ctx, id);
  if (!first) throw notFound();
  if (!first.heldAt) return adminView(first);
  const clock: Clocked = { now: rt.now };
  let released = false;
  // In the row's transaction: the bytes back under f/, the marker deleted when the file is ready again (a ready row with
  // a marker is never served), then the hold cleared, audited and committed.
  const row = await moveHeld(ctx, rt, first.id, "release", async (tx, r) => {
    if (!r.heldAt) return {};
    if (r.state === "ready") await rt.store.delete(fileKeys(r.id).gone);
    await audit(tx, clock, actor, "file.release", meta, r.roomId ?? undefined, `file:${r.id}`);
    released = true;
    return { heldAt: null, heldBy: null, holdReason: null, ...(r.state === "ready" ? { markerCheckedAt: null } : {}) };
  });
  if (!released) return adminView(row);
  if (row.roomId && row.unitType && row.unitId) {
    const unit = { type: row.unitType as FileRestoredEvent["unit"]["type"], id: row.unitId };
    if (row.state === "ready") {
      const data: FileRestoredEvent = { roomId: row.roomId, unit, file: liveView(row) };
      await publish(ctx, { event: "file.restored", roomId: row.roomId, data, at: rt.now().toISOString() });
    } else if (row.state === "removed") {
      const by: FileRemovedBy = row.removedHow === "mod" || row.removedHow === "admin" ? row.removedHow : "uploader";
      await publish(ctx, { event: "file.removed", roomId: row.roomId, data: { roomId: row.roomId, fileId: row.id, unit, by }, at: rt.now().toISOString() });
    }
  }
  return adminView(row);
}
