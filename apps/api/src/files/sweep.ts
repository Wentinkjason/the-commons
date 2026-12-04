// What: the FileSweeper (UPLOADS-SPEC F1c "FileSweeper", part 2): at start and every 5 minutes, eleven passes over the
// files rows, the tombstones and the store, each one row locked at a time with its state re-checked under the lock:
//   1. `uploading` with no byte 10 minutes after its start, or no new byte for an hour -> `gone`, temp bytes deleted,
//      a tombstone (cause `upload`) for each of its keys (a crashed completion may have left an object).
//   2. `checking` for more than 10 minutes (a crash) -> back to `uploading` (touched now: the client has an hour again).
//   3. `ready`, unattached, 24 hours after completion -> `removed` (`expired`), purge due now, marker after the commit.
//   4. `ready` whose unit is a deleted or missing message -> `removed` (`message`), purge due now, marker after.
//   5. `removed`, purge due, not held, no open report naming it -> one transaction: a tombstone per key, `purged`, alt
//      blanked, audit `file.purge` (actor: whoever removed it; the uploader for an expiry or a message's delete).
//   6. room_id NULL (its room was purged), not held, no open report -> tombstones (cause `room`), the row deleted.
//   7. due tombstones: store.delete(key), then the tombstone row (only after the store confirmed).
//   8. `gone` rows, and `purged` rows with no unit, made and last touched more than 24 hours ago -> deleted.
//   9. markers: removed, purged and held rows whose marker wasn't checked in a day get their g/ marker (put if missing);
//      a held row whose bytes are still under f/ is moved to h/.
//   10. daily: f/ and h/ listed; an object with no row and no tombstone is an ORPHAN (counted, logged, never touched); a
//      `ready` row whose original is missing is counted (`missing`); a `ready` row with a g/ marker is counted (`marked`)
//      and logged as an error. The counts stay on the sweeper (`health`) for the admin page (F1e).
//   11. daily: an entry in tmp/ older than 48 hours whose id has no `uploading` or `checking` row is deleted (the piece
//      file and its .w, .t, .t.in and .tw names; a store put's `put-<hex>` left by a crash too); one that can't be
//      removed is logged and waits for the next day, the rest still go.
// Level 2 of the disk (files/runtime.ts onDiskChecked): the sweeper runs now, and an error line every 10 minutes.
// It borrows rooms/delete.ts RoomPurge's shape: an unref'd timer, runOnce for tests, the files clock, failures logged
// and never failing startup; one run at a time. Unavailable files (the sentinel) skip the whole run.
// Why: rule 6 (a stored object is deleted only through file_tombstones and the sweeper; nothing automatic ever deletes
// bytes it merely cannot match to a row) and rule 7 (an open report or a hold keeps a file); limits counted from rows
// (rule 8) need gone and purged rows kept a day; abandoned uploads must give their reservation back.
// How to tell it works: files/sweep.test.ts (each pass by the clock; a failed store delete keeps its tombstone; a fresh
// database on a full folder deletes nothing; orphans are counted and still there after 30 days of passes; pass 5 skips
// a file an open report names). Broken by hand when written (2026-12-03): pass 5's "no open report" removed, the
// report case fails.
// What makes it stale: F1d (attach writes unit_id; pass 4 then has real messages to watch), F1e (removal, undo, holds
// and reports write what passes 5, 6 and 9 read; the admin page reads `health` and the disk level), F4 (card, comment and
// doc units in pass 4), the S3 store (no tmp/ on it; list() costs money: pass 10 would want an inventory), a second
// process (two sweepers are safe row by row, but both would log).
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { and, asc, eq, inArray, isNotNull, isNull, lt, notExists, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { FastifyBaseLogger } from "fastify";
import type { Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import { fileTombstones, files, messages, reports } from "../db/schema.js";
import { stampAt } from "../core/clock.js";
import { audit } from "../core/common.js";
import type { FilesRuntime } from "./runtime.js";
import { fileKeys, thumbKeyOf, type FileStore } from "./store.js";
import { removeTemps } from "./uploads.js";
import type { FileRow } from "./views.js";

/** Rows (or tombstones) one pass takes per run; the rest wait 5 minutes. */
export const SWEEP_BATCH = 200;
/** Passes 10 and 11 run this often (and at the first run). */
export const SWEEP_DAILY_MS = 24 * 60 * 60 * 1000;

/** What one run did, pass by pass (rows or objects acted on). */
export interface SweepRun {
  at: Date;
  expiredUploads: number; // 1
  unstuck: number; // 2
  expiredFiles: number; // 3
  messageGone: number; // 4
  purged: number; // 5
  roomGone: number; // 6
  deleted: number; // 7: objects deleted
  deleteFailed: number; // 7: store deletes that failed (their tombstones stay)
  forgotten: number; // 8
  markers: number; // 9: markers written
  moved: number; // 9: held rows moved f/ -> h/
  daily: boolean; // 10 and 11 ran
  tmpDeleted: number; // 11
}

/** Pass 10's counts (the admin page's, F1e). Never acted on by the sweeper. */
export interface StoreHealth { at: Date; orphans: number; missing: number; marked: number }

/**
 * `col` at or before `at`, at the millisecond grain rows are stamped at (core/clock.ts stampAt: a second stamp in the
 * same millisecond gets the next microsecond, so a row stamped "now" can read a few microseconds past now). Without the
 * grain a file removed with "purge due now" would miss pass 5 in the same run.
 */
function atOrBefore(col: PgColumn, at: Date): SQL {
  return lt(col, new Date(at.getTime() + 1));
}

const MS = (d: Date) => d.getTime();

/** A file's two object keys as its row knows them (its current storage key, else the keys its id would have). */
function keysOf(row: Pick<FileRow, "id" | "storageKey">): string[] {
  if (row.storageKey) return [row.storageKey, thumbKeyOf(row.storageKey)];
  const k = fileKeys(row.id);
  return [k.original, k.thumb];
}

/** The uuid a 32-hex key segment names. */
export function idFromHex(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The file id an object key belongs to (f/ab/<hex>/o, h/ab/<hex>/t, g/ab/<hex>), or null for anything else. */
export function idOfKey(key: string): string | null {
  const m = /^[fhg]\/[0-9a-f]{2}\/([0-9a-f]{32})(?:\/[ot])?$/.exec(key);
  return m ? idFromHex(m[1]) : null;
}

/** No open report names this file (rule 7). For a `where` on `files`. */
const noOpenReport = () => notExists(
  sql`(select 1 from ${reports} where ${reports.fileId} = ${files.id} and ${reports.closedAt} is null)`,
);

async function tombstone(tx: Pick<Db, "insert">, keys: string[], cause: string, nowMs: number): Promise<void> {
  for (const key of keys) {
    await tx.insert(fileTombstones).values({ storageKey: key, dueAt: stampAt(nowMs), cause, createdAt: stampAt(nowMs) }).onConflictDoNothing();
  }
}

/**
 * The candidates of one pass (ids, ascending, at most `batch`), then each in its own transaction: the row FOR UPDATE
 * with the pass's condition again (so a request that changed it meanwhile wins), and `act` on it. True from `act` counts.
 */
async function eachLocked(db: Db, cond: SQL, batch: number, act: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0], row: FileRow) => Promise<boolean>): Promise<FileRow[]> {
  const ids = await db.select({ id: files.id }).from(files).where(cond).orderBy(asc(files.id)).limit(batch);
  const done: FileRow[] = [];
  for (const { id } of ids) {
    const row = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(files).where(and(eq(files.id, id), cond)).for("update");
      if (!locked) return null;
      return (await act(tx, locked)) ? locked : null;
    });
    if (row) done.push(row);
  }
  return done;
}

/** A removal's g/ marker, after the commit (as a request does), stamped; a failure waits for pass 9. */
async function writeMarker(db: Db, store: FileStore, id: string, nowMs: number, log?: FastifyBaseLogger): Promise<boolean> {
  try {
    const key = fileKeys(id).gone;
    let wrote = false;
    if (!(await store.exists(key))) {
      await store.put(key, Readable.from([]), 0);
      wrote = true;
    }
    await db.update(files).set({ markerCheckedAt: stampAt(nowMs) }).where(eq(files.id, id));
    return wrote;
  } catch (err) {
    log?.error({ err, fileId: id }, "files sweep: writing a gone marker failed; the next pass tries again");
    return false;
  }
}

// ---------------------------------------------------------------- the passes (exported for files/sweep.test.ts)

/** Pass 1: abandoned uploads end (`gone`), temp bytes deleted, tombstones for any object a crashed completion left. */
export async function sweepAbandoned(db: Db, rt: FilesRuntime, nowMs: number, batch = SWEEP_BATCH): Promise<number> {
  const cond = and(eq(files.state, "uploading"), or(
    and(eq(files.received, 0), atOrBefore(files.createdAt, new Date(nowMs - rt.limits.firstByteMs))),
    atOrBefore(files.touchedAt, new Date(nowMs - rt.limits.idleMs)),
  ))!;
  const done = await eachLocked(db, cond, batch, async (tx, row) => {
    await tx.update(files).set({ state: "gone", touchedAt: stampAt(nowMs) }).where(eq(files.id, row.id));
    await tombstone(tx, keysOf({ id: row.id, storageKey: null }), "upload", nowMs);
    return true;
  });
  // Under the upload's lock, like a cancel's: a piece being written finishes first (and then finds the row `gone`).
  for (const row of done) await rt.uploadLocks.run(row.id, () => removeTemps(rt, row.id, "all"));
  return done.length;
}

/** Pass 2: a check stuck past checkingStuckMs (a crash) goes back to `uploading`; the next complete walks again. */
export async function sweepStuck(db: Db, rt: FilesRuntime, nowMs: number, batch = SWEEP_BATCH): Promise<number> {
  const cond = and(eq(files.state, "checking"), atOrBefore(files.touchedAt, new Date(nowMs - rt.limits.checkingStuckMs)))!;
  const done = await eachLocked(db, cond, batch, async (tx, row) => {
    await tx.update(files).set({ state: "uploading", touchedAt: stampAt(nowMs) }).where(eq(files.id, row.id));
    return true;
  });
  return done.length;
}

/** Passes 3 and 4 share this: `ready` -> `removed` with a reason, purge due now, no undo, the marker after the commit. */
async function removeReady(db: Db, rt: FilesRuntime, cond: SQL, how: "expired" | "message", nowMs: number, batch: number, log?: FastifyBaseLogger): Promise<number> {
  const done = await eachLocked(db, cond, batch, async (tx, row) => {
    await tx.update(files).set({
      state: "removed", removedAt: stampAt(nowMs), removedHow: how, restoreUntil: null, purgeAt: stampAt(nowMs), touchedAt: stampAt(nowMs),
    }).where(eq(files.id, row.id));
    return true;
  });
  for (const row of done) await writeMarker(db, rt.store, row.id, nowMs, log);
  return done.length;
}

/** Pass 3: a finished file nobody attached within a day is removed (`expired`). */
export function sweepUnattached(db: Db, rt: FilesRuntime, nowMs: number, batch = SWEEP_BATCH, log?: FastifyBaseLogger): Promise<number> {
  const cond = and(eq(files.state, "ready"), isNull(files.unitId), atOrBefore(files.completedAt, new Date(nowMs - rt.limits.unattachedMs)))!;
  return removeReady(db, rt, cond, "expired", nowMs, batch, log);
}

/** Pass 4: a file whose message is deleted or missing is removed (`message`). A message's delete is one-way: no lock on it. */
export function sweepMessageGone(db: Db, rt: FilesRuntime, nowMs: number, batch = SWEEP_BATCH, log?: FastifyBaseLogger): Promise<number> {
  const live = sql`(select 1 from ${messages} where ${messages.id} = ${files.unitId} and ${messages.deletedAt} is null)`;
  const cond = and(eq(files.state, "ready"), eq(files.unitType, "message"), notExists(live))!;
  return removeReady(db, rt, cond, "message", nowMs, batch, log);
}

const CAUSE: Record<string, string> = { uploader: "removed", mod: "removed", admin: "removed", expired: "expired", message: "message" };

/** Pass 5: a removed file whose purge is due, not held, no open report: tombstones, `purged`, alt blanked, audited. */
export async function sweepPurge(db: Db, rt: FilesRuntime, nowMs: number, batch = SWEEP_BATCH): Promise<number> {
  const cond = and(eq(files.state, "removed"), atOrBefore(files.purgeAt, new Date(nowMs)), isNull(files.heldAt), noOpenReport())!;
  const done = await eachLocked(db, cond, batch, async (tx, row) => {
    await tombstone(tx, keysOf(row), CAUSE[row.removedHow ?? ""] ?? "removed", nowMs);
    await tx.update(files).set({ state: "purged", purgedAt: stampAt(nowMs), alt: null, touchedAt: stampAt(nowMs) }).where(eq(files.id, row.id));
    const actor: Actor = row.removedByType && row.removedById
      ? { type: row.removedByType, id: row.removedById }
      : { type: row.uploaderType, id: row.uploaderId };
    await audit(tx, { now: () => new Date(nowMs) }, actor, "file.purge", {}, row.roomId ?? undefined, `file:${row.id}`);
    return true;
  });
  return done.length;
}

/** Pass 6: a file whose room was purged (room_id NULL), not held, no open report: tombstones, then the row deleted. */
export async function sweepRoomGone(db: Db, rt: FilesRuntime, nowMs: number, batch = SWEEP_BATCH): Promise<number> {
  const cond = and(isNull(files.roomId), isNull(files.heldAt), noOpenReport())!;
  const done = await eachLocked(db, cond, batch, async (tx, row) => {
    await tombstone(tx, keysOf(row), "room", nowMs);
    await tx.delete(files).where(eq(files.id, row.id));
    return true;
  });
  for (const row of done) await removeTemps(rt, row.id, "all").catch(() => undefined);
  return done.length;
}

/**
 * Pass 7: due tombstones. The object is deleted, then the tombstone (only after the store confirmed); a failed delete
 * keeps its tombstone for the next pass. A safety net: a key whose row still holds live bytes (uploading, checking,
 * ready, removed, or held) is never deleted; that is logged as an error and the tombstone stays.
 */
export async function sweepTombstones(db: Db, rt: FilesRuntime, nowMs: number, batch = SWEEP_BATCH, log?: FastifyBaseLogger): Promise<{ deleted: number; failed: number }> {
  const due = await db.select().from(fileTombstones).where(atOrBefore(fileTombstones.dueAt, new Date(nowMs))).orderBy(asc(fileTombstones.dueAt), asc(fileTombstones.storageKey)).limit(batch);
  let deleted = 0;
  let failed = 0;
  for (const t of due) {
    const id = idOfKey(t.storageKey);
    if (id) {
      const [live] = await db.select({ id: files.id }).from(files).where(and(eq(files.id, id), or(
        inArray(files.state, ["uploading", "checking", "ready", "removed"]), isNotNull(files.heldAt),
      ))).limit(1);
      if (live) {
        log?.error({ fileId: id, cause: t.cause }, "files sweep: a tombstone names a file that still holds its bytes; kept, not deleted");
        failed += 1;
        continue;
      }
    }
    try {
      await rt.store.delete(t.storageKey);
    } catch (err) {
      log?.error({ err, cause: t.cause }, "files sweep: a store delete failed; its tombstone stays for the next pass");
      failed += 1;
      continue;
    }
    // By key and still due (a read-back Date has lost the stamp's microseconds, so not by equal due_at).
    await db.delete(fileTombstones).where(and(eq(fileTombstones.storageKey, t.storageKey), atOrBefore(fileTombstones.dueAt, new Date(nowMs))));
    deleted += 1;
  }
  return { deleted, failed };
}

/** Pass 8: gone rows, and purged rows with no unit, made and last touched more than keepGoneMs ago: deleted. */
export async function sweepForget(db: Db, rt: FilesRuntime, nowMs: number, batch = SWEEP_BATCH): Promise<number> {
  const before = new Date(nowMs - rt.limits.keepGoneMs);
  const cond = and(
    or(eq(files.state, "gone"), and(eq(files.state, "purged"), isNull(files.unitId))),
    isNull(files.heldAt), atOrBefore(files.createdAt, before), atOrBefore(files.touchedAt, before),
  )!;
  const done = await eachLocked(db, cond, batch, async (tx, row) => {
    await tx.delete(files).where(eq(files.id, row.id));
    return true;
  });
  return done.length;
}

/**
 * Pass 9: markers. Rows removed, purged or held whose marker was checked over a day ago (or never) get their g/ marker
 * if it is missing, and the stamp; a held row whose original is still under f/ is moved to h/ (its thumbnail too) under
 * its row lock. The sweeper never deletes a marker.
 */
export async function sweepMarkers(db: Db, rt: FilesRuntime, nowMs: number, batch = SWEEP_BATCH, log?: FastifyBaseLogger): Promise<{ markers: number; moved: number }> {
  const cond = and(
    or(inArray(files.state, ["removed", "purged"]), isNotNull(files.heldAt)),
    or(isNull(files.markerCheckedAt), atOrBefore(files.markerCheckedAt, new Date(nowMs - rt.limits.markerRecheckMs))),
  )!;
  const rows = await db.select({ id: files.id }).from(files).where(cond).orderBy(asc(files.id)).limit(batch);
  let markers = 0;
  let moved = 0;
  for (const { id } of rows) {
    try {
      const didMove = await db.transaction(async (tx) => {
        const [row] = await tx.select().from(files).where(and(eq(files.id, id), isNotNull(files.heldAt))).for("update");
        if (!row?.storageKey?.startsWith("f/")) return false;
        const k = fileKeys(id);
        await rt.store.move(row.storageKey, k.heldOriginal);
        if (await rt.store.exists(k.thumb)) await rt.store.move(k.thumb, k.heldThumb);
        await tx.update(files).set({ storageKey: k.heldOriginal }).where(eq(files.id, id));
        return true;
      });
      if (didMove) moved += 1;
    } catch (err) {
      log?.error({ err, fileId: id }, "files sweep: moving a held file's bytes to h/ failed; the next pass tries again");
      continue; // no stamp: the row comes back next pass
    }
    if (await writeMarker(db, rt.store, id, nowMs, log)) markers += 1;
  }
  return { markers, moved };
}

// ---------------------------------------------------------------- the store scan (pass 10 and files:check)

export interface StoreScan {
  /** Objects under f/ in all (the denominator of files:check's 5% cap). */
  objects: number;
  /** f/ objects with no files row and no tombstone. */
  orphans: { key: string }[];
  /** `ready` rows whose original is not in the store (completed before the listing began). */
  missing: Pick<FileRow, "id" | "storageKey" | "size" | "thumbSize">[];
  /** `ready` rows that carry a g/ marker. */
  marked: Pick<FileRow, "id">[];
  /** Held rows, and whether their original exists. */
  held: { id: string; bytes: boolean }[];
  /** `ready` rows in all (the denominator of the missing cap). */
  readyRows: number;
}

async function collect(store: FileStore, prefix: string): Promise<string[]> {
  const out: string[] = [];
  for await (const k of store.list(prefix)) out.push(k);
  return out;
}

/** In chunks, so an IN list never grows past a few hundred ids. */
async function inChunks<T>(items: string[], size: number, fn: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await fn(items.slice(i, i + size))));
  return out;
}

/** List f/, h/ and g/ and compare them with the rows and the tombstones. Reads only; changes nothing. */
export async function scanStore(db: Db, store: FileStore, nowMs: number): Promise<StoreScan> {
  const listedAt = new Date(nowMs);
  const fKeys = await collect(store, "f/");
  const hKeys = await collect(store, "h/");
  const gKeys = await collect(store, "g/");
  const present = new Set([...fKeys, ...hKeys]);

  const ids = [...new Set(fKeys.map(idOfKey).filter((x): x is string => x !== null))];
  const known = new Set((await inChunks(ids, 500, (c) => db.select({ id: files.id }).from(files).where(inArray(files.id, c)))).map((r) => r.id));
  const stones = new Set((await inChunks(fKeys, 500, (c) => db.select({ k: fileTombstones.storageKey }).from(fileTombstones).where(inArray(fileTombstones.storageKey, c)))).map((r) => r.k));
  const orphans = fKeys.filter((k) => {
    const id = idOfKey(k);
    return !stones.has(k) && (id === null || !known.has(id));
  }).map((key) => ({ key }));

  // Held rows are listed on their own (below) and never counted as missing or marked: files:check never touches them.
  const ready = await db.select({ id: files.id, storageKey: files.storageKey, size: files.size, thumbSize: files.thumbSize, completedAt: files.completedAt })
    .from(files).where(and(eq(files.state, "ready"), isNull(files.heldAt)));
  const missing = ready
    .filter((r) => r.completedAt !== null && MS(r.completedAt) <= MS(listedAt) && (!r.storageKey || !present.has(r.storageKey)))
    .map(({ id, storageKey, size, thumbSize }) => ({ id, storageKey, size, thumbSize }));

  const markedIds = [...new Set(gKeys.map(idOfKey).filter((x): x is string => x !== null))];
  const marked = await inChunks(markedIds, 500, (c) => db.select({ id: files.id }).from(files)
    .where(and(inArray(files.id, c), eq(files.state, "ready"), isNull(files.heldAt))));

  const heldRows = await db.select({ id: files.id, storageKey: files.storageKey }).from(files).where(isNotNull(files.heldAt));
  const held = heldRows.map((r) => ({ id: r.id, bytes: !!r.storageKey && present.has(r.storageKey) }));

  return { objects: fKeys.length, orphans, missing, marked, held, readyRows: ready.length };
}

/** Pass 10: the scan's counts, logged; nothing is tombstoned or deleted (files:check --fix is the only way). */
export async function sweepScan(db: Db, rt: FilesRuntime, nowMs: number, log?: FastifyBaseLogger): Promise<StoreHealth> {
  const s = await scanStore(db, rt.store, nowMs);
  const health: StoreHealth = { at: new Date(nowMs), orphans: s.orphans.length, missing: s.missing.length, marked: s.marked.length };
  if (health.orphans) log?.warn({ orphans: health.orphans }, "files sweep: objects with no row (orphans); run files:check");
  if (health.missing) log?.error({ missing: health.missing }, "files sweep: ready files whose bytes are missing; run files:check");
  if (health.marked) log?.error({ marked: health.marked }, "files sweep: ready files that carry a gone marker (kept unservable); run files:check");
  return health;
}

/** tmp/ names that belong to an upload: <32 hex> and its .w, .t, .t.in, .tw. */
const TEMP_NAME = /^([0-9a-f]{32})(?:\.w|\.t|\.t\.in|\.tw)?$/;
/** A store put's temp name (files/local-store.ts put). */
const PUT_NAME = /^put-[0-9a-f]+$/;

/**
 * Pass 11: tmp/ entries older than tmpMaxAgeMs (by their modified time, on the files clock) whose id has no `uploading`
 * or `checking` row are deleted; a crashed put's put-<hex> too. Anything else in tmp/ is left alone and logged. An entry
 * that can't be removed is logged and tried again at the next daily run; the others still go. (A completion whose temp
 * cleanup fails after its commit leaves its names for this pass.)
 */
export async function sweepTemp(db: Db, rt: FilesRuntime, nowMs: number, log?: FastifyBaseLogger): Promise<number> {
  let root: string;
  try {
    root = join(rt.tmpRoot, "tmp");
  } catch {
    return 0; // no local folder (an S3 store): nothing to sweep here
  }
  let names: string[];
  try {
    names = await readdir(root);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return 0;
    throw err;
  }
  const old: { name: string; id: string | null }[] = [];
  let strange = 0;
  for (const name of names) {
    const m = TEMP_NAME.exec(name);
    if (!m && !PUT_NAME.test(name)) {
      strange += 1;
      continue;
    }
    const st = await stat(join(root, name)).catch(() => null);
    if (!st || nowMs - st.mtimeMs < rt.limits.tmpMaxAgeMs) continue;
    old.push({ name, id: m ? idFromHex(m[1]) : null });
  }
  if (strange) log?.warn({ entries: strange }, "files sweep: tmp/ holds entries that aren't upload temp names; left alone");
  const ids = [...new Set(old.map((o) => o.id).filter((x): x is string => x !== null))];
  const live = new Set((await inChunks(ids, 500, (c) => db.select({ id: files.id }).from(files)
    .where(and(inArray(files.id, c), inArray(files.state, ["uploading", "checking"]))))).map((r) => r.id));
  let n = 0;
  for (const o of old) {
    if (o.id && live.has(o.id)) continue;
    try {
      await rm(join(root, o.name), { force: true, maxRetries: 3, retryDelay: 20 });
      n += 1;
    } catch (err) {
      log?.warn({ err, entry: o.name }, "files sweep: a tmp/ entry couldn't be removed; the next daily run tries again");
    }
  }
  return n;
}

// ---------------------------------------------------------------- the sweeper

export interface FileSweeperOptions {
  /** Cadence (default the limits' sweepEveryMs, 5 minutes). 0: no timer and no run at start (tests call runOnce). */
  everyMs?: number;
  /** Passes 10 and 11 (default daily). */
  dailyMs?: number;
  batch?: number;
  onRun?: (run: SweepRun) => void;
}

declare module "fastify" {
  interface FastifyInstance {
    /** The app's file sweeper, or null with files off (app.ts; tests call runOnce). */
    fileSweeper: FileSweeper | null;
  }
}

export class FileSweeper {
  private readonly everyMs: number;
  private readonly dailyMs: number;
  private readonly batch: number;
  private readonly onRun?: (run: SweepRun) => void;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<SweepRun | null>;
  private lastDailyMs = -Infinity;
  private lastAlarmMs = -Infinity;
  private watching = false;
  private stopped = false;
  /** Pass 10's last counts (F1e's admin page), undefined before the first daily run. */
  health?: StoreHealth;
  /** The last run's counts. */
  last?: SweepRun;

  constructor(private readonly rt: FilesRuntime, opts: FileSweeperOptions = {}) {
    this.everyMs = opts.everyMs ?? rt.limits.sweepEveryMs;
    this.dailyMs = opts.dailyMs ?? SWEEP_DAILY_MS;
    this.batch = opts.batch ?? SWEEP_BATCH;
    this.onRun = opts.onRun;
  }

  /**
   * One run now, every pass in order (10 and 11 when a day has passed since they last ran). Skipped (null) while files
   * are unavailable. Each pass's failure is logged and the next pass still runs; nothing is thrown.
   */
  async runOnce(db: Db, log?: FastifyBaseLogger): Promise<SweepRun | null> {
    if (this.running) return this.running; // one at a time
    this.running = (async () => {
      try {
        if (!this.rt.available()) return null;
        const nowMs = this.rt.now().getTime();
        const b = this.batch;
        const run: SweepRun = {
          at: new Date(nowMs), expiredUploads: 0, unstuck: 0, expiredFiles: 0, messageGone: 0, purged: 0, roomGone: 0,
          deleted: 0, deleteFailed: 0, forgotten: 0, markers: 0, moved: 0, daily: false, tmpDeleted: 0,
        };
        const pass = async (name: string, fn: () => Promise<void>) => {
          try {
            await fn();
          } catch (err) {
            log?.error({ err, pass: name }, "files sweep: a pass failed; the next run tries again");
          }
        };
        await pass("1", async () => { run.expiredUploads = await sweepAbandoned(db, this.rt, nowMs, b); });
        await pass("2", async () => { run.unstuck = await sweepStuck(db, this.rt, nowMs, b); });
        await pass("3", async () => { run.expiredFiles = await sweepUnattached(db, this.rt, nowMs, b, log); });
        await pass("4", async () => { run.messageGone = await sweepMessageGone(db, this.rt, nowMs, b, log); });
        await pass("5", async () => { run.purged = await sweepPurge(db, this.rt, nowMs, b); });
        await pass("6", async () => { run.roomGone = await sweepRoomGone(db, this.rt, nowMs, b); });
        await pass("7", async () => {
          const r = await sweepTombstones(db, this.rt, nowMs, b, log);
          run.deleted = r.deleted;
          run.deleteFailed = r.failed;
        });
        await pass("8", async () => { run.forgotten = await sweepForget(db, this.rt, nowMs, b); });
        await pass("9", async () => {
          const r = await sweepMarkers(db, this.rt, nowMs, b, log);
          run.markers = r.markers;
          run.moved = r.moved;
        });
        if (nowMs - this.lastDailyMs >= this.dailyMs) {
          this.lastDailyMs = nowMs;
          run.daily = true;
          await pass("10", async () => { this.health = await sweepScan(db, this.rt, nowMs, log); });
          await pass("11", async () => { run.tmpDeleted = await sweepTemp(db, this.rt, nowMs, log); });
        }
        this.last = run;
        this.onRun?.(run);
        return run;
      } catch (err) {
        log?.error({ err }, "files sweep failed");
        return null;
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  /**
   * The disk's level after each check (files/runtime.ts onDiskChecked): at level 2 or 3 the sweeper runs now, and an
   * error line goes out at most every alarmEveryMs while it stays there.
   */
  watchDisk(db: Db, log?: FastifyBaseLogger): void {
    if (this.watching) return;
    this.watching = true;
    this.rt.onDiskChecked((level) => {
      if (this.stopped) return;
      if (level < 2) {
        this.lastAlarmMs = -Infinity;
        return;
      }
      const ms = this.rt.now().getTime();
      if (ms - this.lastAlarmMs >= this.rt.limits.alarmEveryMs) {
        this.lastAlarmMs = ms;
        log?.error({ level, disk: this.rt.disk }, "files disk is low (level 2 or past): sweeping now; uploads stop at level 1, pieces at level 3");
      }
      void this.runOnce(db, log);
    });
  }

  /** Watch the disk; then, unless everyMs is 0, run now and every everyMs (unref'd). Startup never fails on it. */
  async start(db: Db, log?: FastifyBaseLogger): Promise<void> {
    this.watchDisk(db, log);
    if (this.everyMs <= 0) return;
    await this.runOnce(db, log);
    this.timer = setInterval(() => void this.runOnce(db, log), this.everyMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true; // a disk check that lands after this starts no run
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}
