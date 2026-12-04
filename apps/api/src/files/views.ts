// What: the views F1c's routes answer with, built from a `files` row: UploadView (an unfinished upload: the start's
// 201, GET /uploads/:id, uploads/mine) and the pending FileView (a finished, unattached file of mine: complete's 200,
// uploads/mine), and when each runs out (expiresAt).
// Why: one place that decides which columns leave the server. Never in a view (UPLOADS-SPEC F1a "Shared contract"):
// sha256, storage_key, store, owner_user_id, declared_size (an UploadView's `size` is the declared size the client sent
// itself, nothing else), mime, received outside an UploadView, any hold or report fact.
// How to tell it works: files/upload.test.ts checks the exact key set of an UploadView and of a pending FileView.
// What makes it stale: F1d (attachmentsFor and the attached and removed views join this file), F2 (`name`), F3 (the
// agent's cut).
import type { LiveFileView, UploadView } from "@commons/shared";
import type { files } from "../db/schema.js";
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

/** A finished, unattached file as its uploader sees it: gone `unattachedMs` after completion unless attached. */
export function pendingView(row: FileRow, limits: FilesLimits): LiveFileView {
  const completed = row.completedAt ?? row.touchedAt;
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
    pending: true,
    expiresAt: new Date(completed.getTime() + limits.unattachedMs).toISOString(),
  };
}
