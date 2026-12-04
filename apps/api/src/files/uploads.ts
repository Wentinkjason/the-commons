// What: UPLOADS-SPEC F1c part 1, the upload protocol's services: startUpload (POST /rooms/:id/uploads), findOwnUpload
// (the one lookup every per-upload route and the piece gate use), writePiece (PUT /uploads/:id/bytes after the gate),
// putThumb (PUT /uploads/:id/thumb), completeUpload (POST /uploads/:id/complete, the state machine), getUpload,
// cancelUpload (DELETE /uploads/:id), myUploads (GET /rooms/:id/uploads/mine) and usage (GET /rooms/:id/files/usage).
// Why: a start reserves its size under the quota lock before a byte arrives (rule 8); a piece advances `received` with
// one conditional UPDATE, so two pieces at one offset advance it once; a completion moves uploading -> checking ->
// ready with conditional UPDATEs, so bytes always exist in the store before a row says ready, and a cancel never pulls
// a file out from under the walker.
// How to tell it works: files/upload.test.ts (the protocol and every sentence of part 1), files/gates.test.ts (the gate
// before the body), core/lock-order.test.ts (the start's transaction), rooms/delete-doors.test.ts (a deleted room).
// What makes it stale: F1c part 2 (quota enforcement's tests, the disk levels, FileSweeper: pass 1 and 2 act on the
// rows this file writes, pass 11 on the temp names in files/runtime.ts TempPaths), F1d (attach: a ready row gains a
// unit), F1e (files.who from PATCH /rooms/:id/settings; removal of attached files), F3 (agents upload).
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { and, asc, eq, inArray, isNull, lt, or } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import {
  containsAgentKey, continueFrom, FILES_SENTENCES, fileTooBig, notFinished, type Actor, type LiveFileView, type MyUploads,
  type RoomFileUsage, type UploadView,
} from "@commons/shared";
import { fileTombstones, files, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { RateLimitError } from "../core/limits.js";
import { audit, canonId, isUuid, requireMember, shareRoom, type Ctx, type RequestMeta, type RoomRow, type MemberRow } from "../core/common.js";
import { stamp } from "../core/clock.js";
import { FILES_QUOTA_LOCK, takeXactLock } from "../chat/service.js";
import type { FilesRuntime } from "./runtime.js";
import { readQuotaFacts, roomUsage, startRefusal } from "./quota.js";
import { pendingView, uploadView, type FileRow } from "./views.js";
import { fileKeys } from "./store.js";
import { walkPicture, walkThumbnail, type WalkResult } from "./sniff.js";
import { isFileRefusal } from "./refusal.js";

const S = FILES_SENTENCES;
const uploadNotFound = () => new HttpError(404, S.uploadNotFound);
const stillChecking = () => new HttpError(409, S.stillChecking, { "retry-after": "1" });
const clockOf = (rt: FilesRuntime) => ({ now: rt.now });

/** What files.who a room has (F1e sets it; a DM is always members). */
export type FilesWho = "members" | "mods" | "off";
export function filesWho(room: RoomRow): FilesWho {
  if (room.dmKey) return "members";
  const who = (room.settings as { files?: { who?: unknown } } | null)?.files?.who;
  return who === "mods" || who === "off" ? who : "members";
}

/** May this member add files here (UPLOADS-SPEC F1c start, F1e's switch)? Throws the 403 sentence if not. */
export function assertMayAddFiles(room: RoomRow, member: MemberRow): void {
  if (member.role === "guest") throw new HttpError(403, S.guests);
  const who = filesWho(room);
  if (who === "off") throw new HttpError(403, S.roomOff);
  if (who === "mods" && member.role !== "owner" && member.role !== "mod") throw new HttpError(403, S.modsOnly);
}

// ---------------------------------------------------------------- start

/** The start's body, worded as the spec says (a name or a type is the edge's "Unknown field"). */
function declaredSize(body: unknown, limits: FilesRuntime["limits"]): number {
  const size = (body as { size?: unknown } | null | undefined)?.size;
  if (size === undefined || size === null) throw new HttpError(400, S.sizeRequired);
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) throw new HttpError(400, S.sizeWhole);
  if (size === 0) throw new HttpError(400, S.empty);
  if (size > limits.fileBytes) throw new HttpError(413, fileTooBig(size));
  return size;
}

/**
 * POST /rooms/:id/uploads {size}. One transaction: the room FOR KEY SHARE (shareRoom), then the quota lock (2 s, then
 * 503), then the sums, then the insert in `uploading`. Audit `file.start`.
 */
export async function startUpload(ctx: Ctx, rt: FilesRuntime, actor: Actor, roomIdIn: string, body: unknown, meta: RequestMeta, log?: FastifyBaseLogger): Promise<UploadView> {
  const roomId = canonId(roomIdIn);
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  const size = declaredSize(body, rt.limits);
  assertMayAddFiles(room, member);
  const slot = rt.starts.hit(actor.id);
  if (!slot.allowed) throw new RateLimitError(slot.retryAfterSec);
  const disk = await rt.readDisk(log);
  if (disk && rt.diskLevel() >= 1) throw new HttpError(507, S.noRoom);
  const id = randomUUID();
  const row = await ctx.db.transaction(async (tx) => {
    await shareRoom(tx, roomId);
    await takeXactLock(tx, FILES_QUOTA_LOCK, S.uploadsBusy);
    const facts = await readQuotaFacts(tx, actor, roomId, rt.now().getTime());
    const refused = startRefusal(rt.limits, facts, { isDm: !!room.dmKey }, size, rt.now().getTime());
    if (refused) throw refused;
    const [inserted] = await tx.insert(files).values({
      id, roomId, uploaderType: actor.type, uploaderId: actor.id, ownerUserId: actor.id, state: "uploading",
      declaredSize: size, received: 0, createdAt: stamp(clockOf(rt)), touchedAt: stamp(clockOf(rt)),
    }).returning();
    await audit(tx, clockOf(rt), actor, "file.start", meta, roomId, `file:${id}`);
    return inserted;
  });
  return uploadView(row, rt.limits);
}

// ---------------------------------------------------------------- one upload of mine

/**
 * My file row by id, in a room I am still a member of and that is not deleted, not held. Null for everything else
 * (unknown, malformed, someone else's, its room gone or purged, no longer a member): every route answers that 404.
 */
export async function findOwnUpload(ctx: Pick<Ctx, "db">, actor: Actor, idIn: string): Promise<FileRow | null> {
  if (!isUuid(idIn)) return null;
  const id = idIn.toLowerCase();
  const [row] = await ctx.db
    .select({ f: files })
    .from(files)
    .innerJoin(rooms, and(eq(rooms.id, files.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, and(
      eq(roomMembers.roomId, files.roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id),
    ))
    .where(and(eq(files.id, id), eq(files.uploaderType, actor.type), eq(files.uploaderId, actor.id), isNull(files.heldAt)))
    .limit(1);
  return row?.f ?? null;
}

/** GET /uploads/:id: an unfinished upload of mine (uploading or checking), else 404 (finished ones too). */
export async function getUpload(ctx: Ctx, rt: FilesRuntime, actor: Actor, id: string): Promise<UploadView> {
  const row = await findOwnUpload(ctx, actor, id);
  if (!row || (row.state !== "uploading" && row.state !== "checking")) throw uploadNotFound();
  return uploadView(row, rt.limits);
}

// ---------------------------------------------------------------- pieces and the thumbnail

/**
 * PUT /uploads/:id/bytes after the gate (files/piece-gate.ts) passed it: the piece is written at its position in
 * tmp/<id> (a repeat lands on the same bytes), then `received` advances only if it is still `offset`. No row back: the
 * 409 with the current count, or the 404 if the upload has ended. No audit row (a piece is transport).
 */
export async function writePiece(ctx: Ctx, rt: FilesRuntime, actor: Actor, id: string, offset: number, piece: Buffer): Promise<{ received: number }> {
  const t = rt.tempPaths(id);
  await mkdir(dirname(t.original), { recursive: true });
  const fh = await open(t.original, fsConstants.O_RDWR | fsConstants.O_CREAT, 0o600);
  try {
    await fh.write(piece, 0, piece.length, offset);
  } finally {
    await fh.close();
  }
  const [moved] = await ctx.db
    .update(files)
    .set({ received: offset + piece.length, touchedAt: stamp(clockOf(rt)) })
    .where(and(eq(files.id, id), eq(files.state, "uploading"), eq(files.received, offset)))
    .returning({ received: files.received });
  if (moved) return { received: moved.received };
  const now = await findOwnUpload(ctx, actor, id);
  if (now?.state === "uploading") throw new HttpError(409, continueFrom(now.received), undefined, { received: now.received });
  throw uploadNotFound();
}

/**
 * PUT /uploads/:id/thumb after the gate: the thumbnail is walked now (a still JPEG or PNG up to 480 px on a side, else
 * the one 400) and its walked copy kept as tmp/<id>.t, replacing any earlier one. complete walks it again and checks
 * its aspect against the picture's.
 */
export async function putThumb(rt: FilesRuntime, id: string, bytes: Buffer): Promise<void> {
  const t = rt.tempPaths(id);
  await mkdir(dirname(t.thumbIn), { recursive: true });
  await rm(t.thumbWalked, { force: true });
  const fh = await open(t.thumbIn, "w", 0o600);
  try {
    await fh.write(bytes, 0, bytes.length, 0);
  } finally {
    await fh.close();
  }
  try {
    await walkThumbnail(t.thumbIn, t.thumbWalked);
  } catch (e) {
    if (isFileRefusal(e)) throw new HttpError(400, S.thumbBad);
    throw e;
  } finally {
    await rm(t.thumbIn, { force: true });
  }
  await rename(t.thumbWalked, t.thumb);
}

// ---------------------------------------------------------------- complete

function descriptionOf(body: unknown, limits: FilesRuntime["limits"]): string | null {
  const alt = (body as { alt?: unknown } | null | undefined)?.alt;
  if (alt === undefined || alt === null) return null;
  const text = String(alt).trim();
  if ([...text].length > limits.altMax) throw new HttpError(400, S.altTooLong);
  if (containsAgentKey(text)) throw new HttpError(400, S.altKey);
  return text === "" ? null : text;
}

const exists = (p: string) => stat(p).then(() => true, () => false);

/** A thumbnail's aspect is its picture's within 2%, or within 2 pixels on the short side's scale. */
export function thumbFits(pic: { width: number; height: number }, th: { width: number; height: number }, limits: FilesRuntime["limits"]): boolean {
  const ratio = pic.width / pic.height;
  const thRatio = th.width / th.height;
  if (Math.abs(thRatio - ratio) / ratio <= limits.thumbAspect) return true;
  const expectedHeight = th.width / ratio;
  return Math.abs(th.height - expectedHeight) <= limits.thumbAspectPx;
}

async function removeTemps(rt: FilesRuntime, id: string, which: "all" | "outputs"): Promise<void> {
  const t = rt.tempPaths(id);
  const paths = which === "all" ? [t.original, t.walked, t.thumbIn, t.thumb, t.thumbWalked] : [t.walked, t.thumbWalked];
  await Promise.all(paths.map((p) => rm(p, { force: true, maxRetries: 3, retryDelay: 20 })));
}

/** A stored copy this request put (a refusal after it, or a final update that found no row): deleted in the request. */
async function dropStored(rt: FilesRuntime, id: string, log?: FastifyBaseLogger): Promise<void> {
  const keys = fileKeys(id);
  for (const k of [keys.original, keys.thumb]) {
    await rt.store.delete(k).catch((err) => log?.error({ err, fileId: id }, "files: deleting a stored copy failed"));
  }
}

/** The answer for a completion whose claim found no row in a state it can walk: the row as it is now decides. */
function answerFor(row: FileRow | null, rt: FilesRuntime): LiveFileView {
  if (row?.state === "ready" && row.unitId === null) return pendingView(row, rt.limits);
  if (row?.state === "checking") throw stillChecking();
  if (row?.state === "uploading") throw new HttpError(409, notFinished(row.received, row.declaredSize));
  throw uploadNotFound();
}

/**
 * POST /uploads/:id/complete {alt?}. The state machine (UPLOADS-SPEC F1c): one completion at a time, at most 8 waiting
 * (else 503). At its turn `uploading` (every byte in) -> `checking`; then, outside any transaction, sniff + walk + hash
 * the temp file into a second one and put it into the store (the thumbnail likewise, dropped if it doesn't fit); then
 * `checking` -> `ready`. A refusal ends the upload (`gone`: temp bytes deleted, the day's count stands). Again on a
 * finished, unattached file of mine: the same 200. A `checking` row older than checkingStuckMs (a crash) is walked again.
 */
export async function completeUpload(ctx: Ctx, rt: FilesRuntime, actor: Actor, idIn: string, body: unknown, meta: RequestMeta, log?: FastifyBaseLogger): Promise<LiveFileView> {
  const alt = descriptionOf(body, rt.limits);
  const first = await findOwnUpload(ctx, actor, idIn);
  if (!first) throw uploadNotFound();
  const id = first.id;
  const stuckBefore = () => new Date(rt.now().getTime() - rt.limits.checkingStuckMs);
  if (first.state === "ready" && first.unitId === null) return pendingView(first, rt.limits);
  if (first.state === "checking" && first.touchedAt >= stuckBefore()) throw stillChecking();
  if (first.state === "uploading" && first.received < first.declaredSize) throw new HttpError(409, notFinished(first.received, first.declaredSize));
  if (first.state !== "uploading" && first.state !== "checking") throw uploadNotFound();
  if (rt.diskLevel() >= 3) throw new HttpError(507, S.noRoom);

  const turn = rt.completions.enter();
  if (!turn) throw new HttpError(503, S.uploadsBusy, { "retry-after": "1" });
  const leave = await turn;
  try {
    // The claim: one UPDATE, so of two completions (or a completion and a cancel) exactly one moves the row.
    const [claimed] = await ctx.db
      .update(files)
      .set({ state: "checking", touchedAt: stamp(clockOf(rt)) })
      .where(and(
        eq(files.id, id), isNull(files.heldAt),
        or(
          and(eq(files.state, "uploading"), eq(files.received, files.declaredSize)),
          and(eq(files.state, "checking"), lt(files.touchedAt, stuckBefore())),
        ),
      ))
      .returning();
    if (!claimed) return answerFor(await findOwnUpload(ctx, actor, id), rt);
    return await walkAndStore(ctx, rt, actor, claimed, alt, meta, log);
  } finally {
    leave();
  }
}

async function walkAndStore(ctx: Ctx, rt: FilesRuntime, actor: Actor, row: FileRow, alt: string | null, meta: RequestMeta, log?: FastifyBaseLogger): Promise<LiveFileView> {
  const id = row.id;
  const t = rt.tempPaths(id);
  const keys = fileKeys(id);
  let stored = false;
  try {
    await removeTemps(rt, id, "outputs");
    let pic: WalkResult;
    try {
      pic = await walkPicture(t.original, t.walked, rt.limits.maxSide);
    } catch (e) {
      if (!isFileRefusal(e)) throw e;
      // These end the upload: bytes deleted, the row `gone` (it still counts in the day).
      await removeTemps(rt, id, "all");
      await ctx.db.update(files).set({ state: "gone", touchedAt: stamp(clockOf(rt)) })
        .where(and(eq(files.id, id), eq(files.state, "checking")));
      throw new HttpError(e.status, e.message);
    }
    let thumb: WalkResult | null = null;
    if (await exists(t.thumb)) {
      try {
        const th = await walkThumbnail(t.thumb, t.thumbWalked);
        thumb = thumbFits(pic, th, rt.limits) ? th : null;
      } catch (e) {
        if (!isFileRefusal(e)) throw e;
      }
      if (!thumb) await rm(t.thumbWalked, { force: true });
    }
    stored = true;
    await rt.store.put(keys.original, t.walked, pic.size);
    if (thumb) await rt.store.put(keys.thumb, t.thumbWalked, thumb.size);
    else await rt.store.delete(keys.thumb); // a thumbnail an earlier (crashed) completion left behind
    const ready = await ctx.db.transaction(async (tx) => {
      const [done] = await tx.update(files).set({
        state: "ready", kind: "image", mime: pic.mime, size: pic.size, sha256: pic.sha256, width: pic.width, height: pic.height,
        storageKey: keys.original, alt,
        thumbSize: thumb?.size ?? null, thumbWidth: thumb?.width ?? null, thumbHeight: thumb?.height ?? null, thumbMime: thumb?.mime ?? null,
        completedAt: stamp(clockOf(rt)), touchedAt: stamp(clockOf(rt)),
      }).where(and(eq(files.id, id), eq(files.state, "checking"))).returning();
      if (done) await audit(tx, clockOf(rt), actor, "file.complete", meta, done.roomId ?? undefined, `file:${id}`);
      return done;
    });
    if (!ready) {
      // Someone else moved the row (a second completion after a stuck check, or the sweeper). If another completion
      // owns the same keys now (checking or ready), its objects are left alone; otherwise ours are deleted here.
      const now = await findOwnUpload(ctx, actor, id);
      if (now?.state !== "ready" && now?.state !== "checking") await dropStored(rt, id, log);
      await removeTemps(rt, id, now?.state === "ready" ? "all" : "outputs");
      return answerFor(now, rt);
    }
    await removeTemps(rt, id, "all");
    return pendingView(ready, rt.limits);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    // Anything unexpected (a disk error, a store failure): nothing of ours stays stored, and the row goes back to
    // `uploading` with its temp bytes, so the next complete walks again.
    log?.error({ err: e, fileId: id }, "files: completing an upload failed");
    if (stored) await dropStored(rt, id, log);
    await removeTemps(rt, id, "outputs").catch(() => {});
    await ctx.db.update(files).set({ state: "uploading", touchedAt: stamp(clockOf(rt)) })
      .where(and(eq(files.id, id), eq(files.state, "checking"))).catch(() => {});
    throw e;
  }
}

// ---------------------------------------------------------------- cancel

/**
 * DELETE /uploads/:id: cancels an unfinished upload of mine (`gone`, temp bytes deleted, a tombstone for each key a
 * crashed completion may have left) or discards a finished, unattached file of mine (`removed` by the uploader, purge
 * due now, no undo; its gone marker written after the commit). Again: 204, nothing new. A `checking` row is never
 * cancelled under the walker: 409. Not mine, unknown, attached: 404. Audit `file.cancel` when something changed.
 */
export async function cancelUpload(ctx: Ctx, rt: FilesRuntime, actor: Actor, idIn: string, meta: RequestMeta, log?: FastifyBaseLogger): Promise<void> {
  const row = await findOwnUpload(ctx, actor, idIn);
  if (!row || row.unitId !== null) throw uploadNotFound();
  const id = row.id;
  const nowStamp = () => stamp(clockOf(rt));
  const stuckBefore = new Date(rt.now().getTime() - rt.limits.checkingStuckMs);
  if (row.state === "gone" || row.state === "removed" || row.state === "purged") return;
  if (row.state === "checking" && row.touchedAt >= stuckBefore) throw stillChecking();
  const keys = fileKeys(id);
  if (row.state === "uploading" || row.state === "checking") {
    const changed = await ctx.db.transaction(async (tx) => {
      const [gone] = await tx.update(files).set({ state: "gone", touchedAt: nowStamp() })
        .where(and(eq(files.id, id), or(
          eq(files.state, "uploading"),
          and(eq(files.state, "checking"), lt(files.touchedAt, stuckBefore)),
        )))
        .returning({ id: files.id, roomId: files.roomId });
      if (!gone) return false;
      for (const key of [keys.original, keys.thumb]) {
        await tx.insert(fileTombstones).values({ storageKey: key, dueAt: nowStamp(), cause: "upload", createdAt: nowStamp() }).onConflictDoNothing();
      }
      await audit(tx, clockOf(rt), actor, "file.cancel", meta, gone.roomId ?? undefined, `file:${id}`);
      return true;
    });
    if (!changed) {
      const again = await findOwnUpload(ctx, actor, id);
      if (again?.state === "checking") throw stillChecking();
      if (again && (again.state === "ready" || again.state === "uploading")) return cancelUpload(ctx, rt, actor, id, meta, log);
      return;
    }
    await removeTemps(rt, id, "all");
    return;
  }
  // ready, unattached: discarded by its uploader.
  const removed = await ctx.db.transaction(async (tx) => {
    const [r] = await tx.update(files).set({
      state: "removed", removedAt: nowStamp(), removedByType: actor.type, removedById: actor.id, removedHow: "uploader",
      restoreUntil: null, purgeAt: nowStamp(), touchedAt: nowStamp(),
    }).where(and(eq(files.id, id), eq(files.state, "ready"), isNull(files.unitId))).returning({ roomId: files.roomId });
    if (r) await audit(tx, clockOf(rt), actor, "file.cancel", meta, r.roomId ?? undefined, `file:${id}`);
    return !!r;
  });
  if (!removed) {
    const again = await findOwnUpload(ctx, actor, id);
    if (!again || again.unitId !== null) throw uploadNotFound();
    return;
  }
  // The marker, after the commit (UPLOADS-SPEC F1e: a database put back from before this can't serve the file again).
  try {
    await rt.store.put(keys.gone, Readable.from([]), 0);
    await ctx.db.update(files).set({ markerCheckedAt: nowStamp() }).where(eq(files.id, id));
  } catch (err) {
    log?.error({ err, fileId: id }, "files: writing a gone marker failed; the sweeper repairs it");
  }
}

// ---------------------------------------------------------------- the room's lists

/** GET /rooms/:id/uploads/mine: my finished, unattached files and my unfinished uploads in this room, oldest first. */
export async function myUploads(ctx: Ctx, rt: FilesRuntime, actor: Actor, roomIdIn: string): Promise<MyUploads> {
  const roomId = canonId(roomIdIn);
  await requireMember(ctx.db, roomId, actor);
  const rows = await ctx.db
    .select()
    .from(files)
    .where(and(
      eq(files.roomId, roomId), eq(files.uploaderType, actor.type), eq(files.uploaderId, actor.id), isNull(files.heldAt),
      or(inArray(files.state, ["uploading", "checking"]), and(eq(files.state, "ready"), isNull(files.unitId))),
    ))
    .orderBy(asc(files.createdAt), asc(files.id));
  return {
    files: rows.filter((r) => r.state === "ready").map((r) => pendingView(r, rt.limits)),
    uploads: rows.filter((r) => r.state !== "ready").map((r) => uploadView(r, rt.limits)),
  };
}

/** GET /rooms/:id/files/usage: any person in the room (the route is unflagged: no agent reads a room's total). */
export async function usage(ctx: Ctx, rt: FilesRuntime, actor: Actor, roomIdIn: string): Promise<RoomFileUsage> {
  const roomId = canonId(roomIdIn);
  const { room } = await requireMember(ctx.db, roomId, actor);
  const facts = await readQuotaFacts(ctx.db, actor, roomId, rt.now().getTime());
  return roomUsage(rt.limits, facts, { isDm: !!room.dmKey });
}
