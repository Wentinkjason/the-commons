// What: the views the file routes answer with, built from a `files` row: UploadView (an unfinished upload: the start's
// 201, GET /uploads/:id, uploads/mine), the pending FileView (a finished, unattached file of mine: complete's 200,
// uploads/mine), and when each runs out (expiresAt). F1d (2026-12-03): the attached view (liveView), the removed stub
// (stubView, built for one reader), fileViewFor (GET /files/:id and PATCH's answer), and attachmentsFor, the one helper
// every MessageView builder calls (the pages and the wait, postMessage's 201 and message.created, editMessage's two
// answers and message.edited).
// Why: one place that decides which columns leave the server. Never in a view (UPLOADS-SPEC F1a "Shared contract"):
// sha256, storage_key, store, owner_user_id, declared_size (an UploadView's `size` is the declared size the client sent
// itself, nothing else), mime, received outside an UploadView, any hold or report fact. A stub carries `id`, `roomId`
// and `removed` only; `canRestore`/`restoreUntil` only for a reader who may undo it, `reason` only for the uploader, the
// owner and mods. An agent's cut is the stub `{id, kind, size, name, width, height, alt}` per ready file and nothing else (rule 9).
// How to tell it works: files/upload.test.ts checks the exact key set of an UploadView and of a pending FileView;
// files/attach.test.ts the attached view, the stub and the agent's cut in every builder.
// F1e (2026-12-03): files/remove.ts writes the columns the stub reads and asks mayRestore (exported) before a restore; a
// hold keeps reading as `by: "admin"` with no reason.
// Files off after on (PLAN.md "Decided 2026-12-03 22:58" item 6, 2026-12-03): attachmentsFor takes the app's files
// switch (ctx.files, the same one the routes use) and answers no entry for any message while files are off, so every
// MessageView builder leaves `attachments` out (absent, as for a message with none: the shared type has it optional and
// the web draws nothing then). The rows are never touched; with files back on they read again (files/off-views.test.ts).
// What makes it stale: F2 (`name`), F3 (the agent's cut gains `alt` and `name`).
import { and, asc, eq, inArray } from "drizzle-orm";
import { fileNameOf, type Actor, type AgentFileView, type FileRemovedBy, type FileUnitType, type FileView, type LiveFileView, type RemovedFileView, type RoomRole, type UploadView } from "@commons/shared";
import type { Db } from "../db/index.js";
import type { Ctx } from "../core/common.js";
import { files, roomMembers } from "../db/schema.js";
import type { FilesLimits } from "./limits.js";

export type FileRow = typeof files.$inferSelect;

/** When an unfinished upload ends by itself: no byte 10 minutes after its start, or no new byte for an hour. */
export function uploadExpiresAt(row: Pick<FileRow, "received" | "createdAt" | "touchedAt">, limits: FilesLimits): Date {
  return row.received === 0
    ? new Date(row.createdAt.getTime() + limits.firstByteMs)
    : new Date(row.touchedAt.getTime() + limits.idleMs);
}

export function uploadView(row: FileRow, limits: FilesLimits): UploadView {
  return {
    id: row.id,
    roomId: row.roomId!,
    size: row.declaredSize,
    received: row.received,
    maxPiece: limits.pieceBytes,
    expiresAt: uploadExpiresAt(row, limits).toISOString(),
    state: row.state === "checking" ? "checking" : "uploading",
  };
}

/** A ready file as any person who can see it reads it (attached: no `pending`, no `expiresAt`). */
export function liveView(row: FileRow): LiveFileView {
  return {
    id: row.id,
    roomId: row.roomId!,
    kind: (row.kind ?? "image") as LiveFileView["kind"],
    size: row.size ?? 0,
    ...(row.width !== null ? { width: row.width } : {}),
    ...(row.height !== null ? { height: row.height } : {}),
    ...(row.animated ? { animated: true } : {}),
    ...(row.alt ? { alt: row.alt } : {}),
    ...(row.thumbSize !== null && row.thumbWidth !== null && row.thumbHeight !== null
      ? { thumb: { width: row.thumbWidth, height: row.thumbHeight, size: row.thumbSize } }
      : {}),
    uploader: { type: row.uploaderType, id: row.uploaderId },
    createdAt: row.createdAt.toISOString(),
  };
}

/** A finished, unattached file as its uploader sees it: gone `unattachedMs` after completion unless attached. */
export function pendingView(row: FileRow, limits: FilesLimits): LiveFileView {
  const completed = row.completedAt ?? row.touchedAt;
  return { ...liveView(row), pending: true, expiresAt: new Date(completed.getTime() + limits.unattachedMs).toISOString() };
}

/** The reader a stub is built for: who they are and their role in the file's room. Null: a room event (no reader). */
export interface FileReader { actor: Actor; role: RoomRole }

const isHeld = (row: FileRow) => row.heldAt !== null;
/** A file a person reads as its stub: removed, purged, or held (a hold reads as removed by the site's admin). */
export const isStubRow = (row: FileRow) => row.state !== "ready" || isHeld(row);
const same = (a: Actor, type: string | null, id: string | null) => a.type === type && a.id === id;

/** Who removed it, as a reader is told. A hold reads as the admin's; with its message or by expiry never reaches a view. */
function removedBy(row: FileRow): FileRemovedBy {
  if (isHeld(row)) return "admin";
  return row.removedHow === "mod" || row.removedHow === "admin" ? row.removedHow : "uploader";
}

/**
 * May this reader undo the removal now (UPLOADS-SPEC F1e restore's rule)? Inside the hour (restore_until, NULL = no
 * undo: `now`, `report`, the admin's), not held; whoever removed it, and for a mod's removal also the owner and the
 * other mods, never the uploader.
 */
export function mayRestore(row: FileRow, reader: FileReader, now: Date): boolean {
  if (row.state !== "removed" || isHeld(row) || !row.restoreUntil || row.restoreUntil <= now) return false;
  if (same(reader.actor, row.removedByType, row.removedById)) return true;
  if (row.removedHow !== "mod") return false;
  if (same(reader.actor, row.uploaderType, row.uploaderId)) return false;
  return reader.role === "owner" || reader.role === "mod";
}

/**
 * The stub of a removed, purged or held file for one reader (`null`: a room event, which says only who removed it and
 * when). `reason` for the uploader, the owner and mods, never on the admin's or a hold (the uploader hears the admin's
 * reason in a notification, F1e; a hold is told to nobody).
 */
export function stubView(row: FileRow, reader: FileReader | null, now: Date): RemovedFileView {
  const by = removedBy(row);
  const at = (row.removedAt ?? row.heldAt ?? row.touchedAt).toISOString();
  const canRestore = reader ? mayRestore(row, reader, now) : false;
  const seesReason = !!reader && by !== "admin" && !!row.removeReason
    && (same(reader.actor, row.uploaderType, row.uploaderId) || reader.role === "owner" || reader.role === "mod");
  return {
    id: row.id,
    roomId: row.roomId!,
    removed: {
      by, at, canRestore,
      ...(canRestore ? { restoreUntil: row.restoreUntil!.toISOString() } : {}),
      ...(seesReason ? { reason: row.removeReason! } : {}),
    },
  };
}

/** GET /files/:id (and PATCH's answer): pending for my unattached file, the attached view, or the stub. */
export function fileViewFor(row: FileRow, reader: FileReader, limits: FilesLimits, now: Date): FileView {
  if (isStubRow(row)) return stubView(row, reader, now);
  return row.unitId === null ? pendingView(row, limits) : liveView(row);
}

/**
 * An agent's cut of a ready file (rule 9), the stub every agent gets whatever its owner's SEES PICTURES says
 * (2026-12-10): `{id, kind, size, name}`, `width` and `height` when known, `alt` when written, and nothing else. Built
 * from a LiveFileView only, so the socket's copy (live/hub.ts) and the pages' are the same without a read.
 */
export const agentFileView = (v: Pick<LiveFileView, "id" | "kind" | "size" | "width" | "height" | "alt">): AgentFileView => ({
  id: v.id, kind: v.kind, size: v.size, name: fileNameOf(v.id),
  ...(v.width !== undefined ? { width: v.width } : {}),
  ...(v.height !== undefined ? { height: v.height } : {}),
  ...(v.alt ? { alt: v.alt } : {}),
});

/**
 * MessageView.attachments for these messages (UPLOADS-SPEC F1d "Where the views are built"): each message's files in
 * position order, removed ones as stubs; a message with none has no entry. `viewer`: the person reading (stubs built for
 * them), an agent (the stub `{id, kind, size, name, width, height, alt}` per ready file, nothing else, no removed-file stub), or null for a room event (stubs say who and
 * when only). Callers leave deleted messages out (a deleted message carries none). Files off (`ctx.files` absent or
 * null): an empty map, nothing read, so no view carries a picture or a stub (owner's decision 2026-12-03, item 6).
 */
export async function attachmentsFor(
  ctx: Pick<Ctx, "db" | "files">, viewer: Actor | null, messageIds: string[], now: Date, unit: FileUnitType = "message",
): Promise<Map<string, FileView[]>> {
  const out = new Map<string, FileView[]>();
  if (!ctx.files) return out;
  const db = ctx.db;
  const ids = [...new Set(messageIds)];
  if (!ids.length) return out;
  const rows = await db
    .select()
    .from(files)
    .where(and(eq(files.unitType, unit), inArray(files.unitId, ids), inArray(files.state, ["ready", "removed", "purged"])))
    .orderBy(asc(files.unitId), asc(files.position), asc(files.id));
  if (!rows.length) return out;
  const roles = new Map<string, RoomRole>();
  if (viewer?.type === "user" && rows.some(isStubRow)) {
    const roomIds = [...new Set(rows.filter(isStubRow).map((r) => r.roomId!).filter(Boolean))];
    const mine = await db
      .select({ roomId: roomMembers.roomId, role: roomMembers.role })
      .from(roomMembers)
      .where(and(inArray(roomMembers.roomId, roomIds), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, viewer.id)));
    for (const m of mine) roles.set(m.roomId, m.role as RoomRole);
  }
  for (const row of rows) {
    if (!row.roomId) continue; // its room was purged: nothing reads it
    let view: FileView | AgentFileView | null;
    if (viewer?.type === "agent") view = isStubRow(row) ? null : agentFileView(liveView(row));
    else if (isStubRow(row)) {
      const role = viewer ? roles.get(row.roomId) : undefined;
      view = stubView(row, viewer && role ? { actor: viewer, role } : null, now);
    } else view = liveView(row);
    if (!view) continue;
    const list = out.get(row.unitId!);
    // The shared MessageView types attachments as FileView[]; an agent's copy holds AgentFileView (its doc says so).
    if (list) list.push(view as FileView);
    else out.set(row.unitId!, [view as FileView]);
  }
  return out;
}

/** `attachments` on a view when there are any (absent otherwise, and always on a deleted or hidden message). */
export function withAttachments<V extends { deleted?: boolean; hidden?: true; attachments?: FileView[] }>(v: V, list: FileView[] | undefined): V {
  if (!list?.length || v.deleted || v.hidden) return v;
  return { ...v, attachments: list };
}
