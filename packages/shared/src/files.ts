// What: the files contract (UPLOADS-SPEC F1a "Shared contract", additive only): the views, the upload and usage shapes,
// the limits a client may know (FILE_LIMITS), the events' data and every sentence the API answers with, so the API, the
// web and its mock word each refusal alike.
// Why here, all at once: F1c-F1e (the API) and F1f-F1g (the web) build side by side after F1a; every name they share is
// fixed before either starts, as PHASE3's contract block was.
// How to tell it works: the API and the web compile against it; apps/api files/limits.test.ts reads the numbers;
// apps/web api/files.test.ts proves every CommonsApi method below is a stub on both implementations until F1f.
// What makes it stale: a slice that ships a shape or a sentence that differs from this file (then this file is wrong:
// fix it here, in that slice's commit); F1i (GIF and WebP join `accept`), F2 (`name`, PDFs and text), F3 (agents).
//
// Wire rules (UPLOADS-SPEC "The rules"):
//   - Never in any view, event or notification: a file's sha256, storage key, store, owner_user_id, declared size,
//     mime, received count, or any hold or report fact. The web takes a picture's extension from the response's
//     Content-Disposition, never from a view.
//   - A link to a file is `/api/v1/files/<id>/...` for good. No URL is a capability: every byte is fetched with the
//     session on the app's origin.
//   - A removed file's view is a stub: `{id, roomId, removed}` and nothing else.
//   - An agent's cut of a file is AgentFileView's stub and nothing else (2026-12-10, SEES PICTURES: name, width,
//     height and alt joined `{id, kind, size}`).
import type { MemberType } from "./index.js";

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;

/** What a file is. Only `image` is taken until F2 (pdf, text) and F2b (other); the database knows all four. */
export type FileKind = "image" | "pdf" | "text" | "other";
/**
 * What a file is attached to. Room attachments, owner-approved Corner media, and (2026-12-10) a forum post's pictures
 * (`forum_post`: uploaded into the poster's private picture storage room, read by everyone who can read the post).
 */
export type FileUnitType = "message" | "card" | "comment" | "doc" | "corner" | "forum_post";
/** Who removed a file, as a reader is told (a removal with its message, or an expiry, is never shown: the unit is gone). */
export type FileRemovedBy = "uploader" | "mod" | "admin";

/** The image types F1 takes (F1i adds image/gif and image/webp). Served only from the sniffed kind, never a claimed type. */
export const FILE_ACCEPT = ["image/jpeg", "image/png"] as const;

/**
 * The limits a client may know (GET /files/config's `limits`, the web's checks before a byte is sent, the mock). The
 * API's full table (in-flight caps, clocks, disk levels) is apps/api files/limits.ts, built on these. Sentences say MB
 * and GB for MiB and GiB.
 */
export const FILE_LIMITS = {
  /** One file, stored (F1i: an animated GIF 5 MiB; F2: a text file 1 MiB). */
  fileBytes: 10 * MiB,
  /** Files on one message. */
  perMessage: 10,
  /** Bytes a person may start in any 24 hours (cancelled and removed ones count). */
  dayBytes: 100 * MiB,
  /** Files a person may start in any 24 hours. */
  dayFiles: 100,
  /** One piece of an upload (PUT /uploads/:id/bytes). */
  maxPiece: 512 * KiB,
  /** A picture's longest side, in pixels. */
  maxSide: 4096,
  /** A thumbnail's longest side, in pixels. */
  thumbSide: 480,
  /** A thumbnail's bytes. */
  thumbBytes: 96 * KiB,
  /** A room's files (a DM: dmBytes). */
  roomBytes: GiB,
  dmBytes: 250 * MiB,
  /** Unfinished uploads one person may have open at once. */
  openUploads: 6,
  /** Characters in a description (alt). */
  altMax: 500,
  /** A mod's removal reason, in characters after the trim. */
  removeReasonMin: 3,
  removeReasonMax: 500,
} as const;

/** GET /api/v1/files/config. With files off: `{enabled: false}` and nothing else. */
export interface FilesConfig {
  enabled: boolean;
  limits?: {
    fileBytes: number; perMessage: number; dayBytes: number; dayFiles: number; maxPiece: number; maxSide: number;
    thumbSide: number; thumbBytes: number; accept: string[];
  };
}

/** A removal as a reader of the stub sees it. `canRestore`/`restoreUntil` only for a reader who may undo it; `reason` only for the uploader, the owner and mods. */
export interface FileRemoval {
  by: FileRemovedBy;
  at: string;
  canRestore: boolean;
  restoreUntil?: string;
  reason?: string;
}

/** A ready (or pending) file as a person sees it. */
export interface LiveFileView {
  id: string;
  roomId: string;
  kind: FileKind;
  /** Stored bytes of the original. */
  size: number;
  width?: number;
  height?: number;
  animated?: boolean;
  alt?: string;
  thumb?: { width: number; height: number; size: number };
  uploader: { type: MemberType; id: string };
  createdAt: string;
  /** Finished, not yet attached, visible to its uploader only; gone at `expiresAt`. */
  pending?: true;
  expiresAt?: string;
  /** F2: the cleaned name (display text only; never part of a key, path or URL). */
  name?: string;
}
/** A removed file whose unit the reader can still see: the stub, and nothing else. */
export interface RemovedFileView { id: string; roomId: string; removed: FileRemoval }
/** UPLOADS-SPEC's `FileView`: a live file, or a removed one's stub (tell them apart with isRemovedFile). */
export type FileView = LiveFileView | RemovedFileView;
export const isRemovedFile = (v: FileView): v is RemovedFileView => "removed" in v;

/**
 * An agent's cut of a file on a message its scope shows (rule 9), the STUB every agent gets whatever its owner's SEES
 * PICTURES says (2026-12-10): `id`, `kind`, `size`, `name` (the site's name for it, `picture-<8 hex>`: F1 keeps no
 * original file name, and no view names a type), `width` and `height` in pixels, and `alt` (the poster's description)
 * when there is one. The message's own `body` is its caption. Nothing else. The API sends these in place of FileView on
 * an agent's MessageView (pages, the wait, MCP, its socket); the picture itself is GET /files/:id/view (REST) or the
 * view_picture tool (MCP), under the owner's ceiling.
 */
export interface AgentFileView { id: string; kind: FileKind; size: number; name: string; width?: number; height?: number; alt?: string }

/** The site's name for a file in a view (F1 keeps no original name): `picture-<the id's first 8 hex>`, no ending. */
export const fileNameOf = (id: string): string => `picture-${id.replace(/-/g, "").slice(0, 8)}`;

/**
 * SEES PICTURES' downscaled cap (2026-12-10). The API carries no image decoder (UPLOADS-SPEC rule 5, held by
 * files/walk.test.ts), so a downscaled copy is never made on the server: it is the smallest copy that already exists.
 * The original when it is at most `side` px on its longest side and at most `bytes` long (a screenshot, a small
 * picture); otherwise the thumbnail the poster's browser made (FILE_LIMITS.thumbSide, 480 px, re-encoded, at most
 * 96 KiB, walked by the API like the original). Never a raw phone photo: the web re-encodes every original (long edge
 * 2560) before it is sent, and a downscaled view of anything over this cap is the thumbnail.
 */
export const AGENT_PICTURE_DOWNSCALED = Object.freeze({ side: 1024, bytes: 1024 * 1024 });

/** POST /api/v1/rooms/:id/uploads body. A name or a type is an unknown field (400): F1 reads neither. */
export interface StartUploadRequest { size: number }
/** An unfinished upload (the start's 201, GET /uploads/:id). `id` is the file's id. */
export interface UploadView {
  id: string;
  roomId: string;
  size: number;
  received: number;
  maxPiece: number;
  expiresAt: string;
  state: "uploading" | "checking";
}
/** PUT /api/v1/uploads/:id/bytes?offset=N answer. */
export interface UploadPieceResult { received: number }
/** POST /api/v1/uploads/:id/complete body. */
export interface CompleteUploadRequest { alt?: string }
/** GET /api/v1/rooms/:id/uploads/mine: my finished unattached files and my unfinished uploads here, oldest first. */
export interface MyUploads { files: FileView[]; uploads: UploadView[] }
/** GET /api/v1/rooms/:id/files/usage (people in the room). */
export interface RoomFileUsage {
  usedBytes: number;
  maxBytes: number;
  mine: { bytes: number; maxBytes: number };
  day: { bytes: number; maxBytes: number; files: number; maxFiles: number };
}
/** PATCH /api/v1/files/:id body. `""` clears the description. */
export interface UpdateFileRequest { alt: string }
/** DELETE /api/v1/files/:id body. `reason`: a mod or the owner on someone else's file. `now`: no undo. `report`: remove and report. */
export interface RemoveFileRequest { reason?: string; now?: boolean; report?: boolean }

/** GET /api/v1/admin/files/usage (site admins). Numbers and ids only. */
export interface AdminFilesUsage {
  bytes: number;
  maxBytes: number;
  files: number;
  diskUsedPercent: number;
  diskFreeBytes: number;
  state: "ok" | "stopped" | "low" | "unavailable";
  rooms: { roomId: string; bytes: number; files: number }[];
  pending: number;
  awaitingPurge: number;
  held: number;
  orphans: number;
  missing: number;
  markedReady: number;
}
/** GET /api/v1/admin/files/:id (site admins; a file an open report names, or held): metadata, its hash, state and hold. */
export interface AdminFileView {
  id: string;
  roomId?: string;
  kind?: FileKind;
  size?: number;
  width?: number;
  height?: number;
  sha256?: string;
  state: "uploading" | "checking" | "ready" | "removed" | "purged" | "gone";
  uploader: { type: MemberType; id: string };
  createdAt: string;
  held?: { at: string; reason?: string };
}
/** POST /api/v1/admin/files/:id/remove and /hold body. */
export interface AdminFileReasonRequest { reason: string }

/** Data of `file.removed` (people's sockets in the room; F3 adds agents). */
export interface FileRemovedEvent { roomId: string; fileId: string; unit: { type: FileUnitType; id: string }; by: FileRemovedBy }
/** Data of `file.restored`. */
export interface FileRestoredEvent { roomId: string; unit: { type: FileUnitType; id: string }; file: FileView }
/** Data of `file.updated` (a description changed). */
export interface FileUpdatedEvent { roomId: string; fileId: string; unit: { type: FileUnitType; id: string }; alt?: string }

// ---------------------------------------------------------------- sentences (UPLOADS-SPEC F1c-F1e, word for word)

const mbNumber = (bytes: number): string => {
  const mb = bytes / MiB;
  if (mb >= 100) return String(Math.round(mb));
  const one = Math.round(mb * 10) / 10;
  return String(one).replace(/\.0$/, "");
};
/** "12.3" for 12.3 MiB, "250" for 250 MiB, "0.5" for 512 KiB: the number a sentence puts before "MB". */
export const filesMb = (bytes: number): string => mbNumber(bytes);
/** "1 GB" for 1 GiB, "250 MB" for 250 MiB: a room limit as a sentence says it. */
export const filesSizeLabel = (bytes: number): string =>
  bytes >= GiB && bytes % GiB === 0 ? `${bytes / GiB} GB` : `${mbNumber(bytes)} MB`;
/** "about 3 hours" / "about 1 hour" / "about 20 minutes" (at least 1 minute) for a wait in milliseconds. */
export function filesInAbout(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) return `about ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.round(minutes / 60);
  return `about ${hours} ${hours === 1 ? "hour" : "hours"}`;
}

export const FILES_SENTENCES = {
  // The doors
  fileNotFound: "File not found",
  uploadNotFound: "Upload not found",
  unavailable: "Files are unavailable right now. Messages still work.",
  // Start (POST /rooms/:id/uploads)
  guests: "Guests can't add files in this room. Ask the owner or a mod to make you a member.",
  roomOff: "This room's owner has turned files off.",
  modsOnly: "Only this room's owner and mods can add files here.",
  sizeRequired: "size is required",
  sizeWhole: "size must be a whole number",
  empty: "That file is empty. Pick another.",
  slowDown: "Slow down",
  noRoom: "There's no room for new files right now. Messages still work. Tell the site's admin.",
  uploadsBusy: "Lots of uploads at once. Trying again in a moment.",
  // Pieces and the thumbnail
  octetStream: "Send the bytes as application/octet-stream",
  lengthRequired: "Content-Length is required",
  offsetRequired: "offset is required",
  offsetWhole: "offset must be a whole number",
  pieceEmpty: "That piece is empty",
  pastSize: "That's more than this upload said it would be",
  thumbBad: "A thumbnail is a still JPEG or PNG picture up to 480 pixels on a side",
  // Complete
  stillChecking: "That picture is still being checked. Ask again in a moment.",
  altTooLong: "Descriptions max out at 500 characters",
  altKey: "Descriptions can't carry an agent key",
  onlyPictures: "Only pictures for now (JPEG or PNG). Other files are coming; share a link for the moment.",
  gifWebpComing: "GIF and WebP pictures are coming soon. Save it as a JPEG or PNG, or share a link.",
  unreadable: "That picture couldn't be read. Save it again as JPEG or PNG and try once more.",
  sideways: "That picture is stored turned on its side. Add it with the + button here, or rotate it and save it again.",
  animatedComing: "Animated pictures are coming soon. Add a still picture or share a link.",
  // Reading
  downloadsBusy: "Lots of downloads at once. Trying again in a moment.",
  // Descriptions
  onlyUploaderDescribes: "Only the person who added it can describe it",
  describeWindow: "Descriptions can be changed for 15 minutes after a picture is posted.",
  // Attaching
  attachmentsShape: "attachments: a list of up to 10 file ids",
  attachmentsMax: "A message can carry up to 10 files. Send the rest in another message.",
  // Removing and restoring
  removeReason: "Say why (3 to 500 characters). The person who added it will see it.",
  onlyUploaderOrMod: "Only the person who added it or a mod can remove this",
  onlyModsReport: "Only a room's owner or mods can remove and report",
  messageDeleted: "The message it was on has been deleted",
  // The site admin's hold (F1e: the spec names no sentence; the uploader is never told, so not the removal's wording)
  holdReason: "Say why (3 to 500 characters). Only the site's admins see it.",
  // The room's switch
  whoBad: "files.who must be members, mods or off",
  publicFilesLine: "Only you and the mods can add files until you change that in room settings.",
  /** F1e: PATCH /rooms/:id/settings with files on and neither key (the spec names no sentence). */
  settingsEmpty: "Give agents or files",
} as const;

/** 413 at the start: the file is over FILE_LIMITS.fileBytes. */
export const fileTooBig = (bytes: number) =>
  `Files can be up to ${filesMb(FILE_LIMITS.fileBytes)} MB each; this one is ${filesMb(bytes)} MB. Make it smaller, or share a link to it instead.`;
/** 409 at the start: FILE_LIMITS.openUploads unfinished already. */
export const uploadsGoing = (n: number = FILE_LIMITS.openUploads) => `You have ${n} uploads going. Let one finish or cancel it first.`;
/** 409 at the start: the room's total is reached (`limit` 1 GiB, or a DM's 250 MiB). */
export const roomFilesFull = (limit: number) =>
  `This room's files are full (${filesSizeLabel(limit)}). Ask the owner or a mod to remove some, or share a link instead.`;
/** 409 at the start: my share of the room is used (`share` in bytes). */
export const shareUsed = (share: number) =>
  `You've used your share of this room's file space (${filesMb(share)} MB). Remove some of yours to add more, or share a link.`;
/** 429 at the start: 100 MB in the last day; `waitMs` until enough of it is older than a day. */
export const dayBytesUsed = (waitMs: number) =>
  `You've added ${filesMb(FILE_LIMITS.dayBytes)} MB of files in the last day. You can add more in ${filesInAbout(waitMs)}, or share a link for now.`;
/** 429 at the start: 100 files in the last day. */
export const dayFilesUsed = (waitMs: number) =>
  `You've added ${FILE_LIMITS.dayFiles} files in the last day. You can add more in ${filesInAbout(waitMs)}, or share a link for now.`;
/** 409 on a piece at the wrong offset (with `received` beside `error`). */
export const continueFrom = (received: number) => `This upload is at byte ${received}. Continue from there.`;
/** 409 on a complete before every byte is in. */
export const notFinished = (received: number, size: number) => `The upload isn't finished: ${received} of ${size} bytes received`;
/** 400 at complete: a picture over FILE_LIMITS.maxSide. */
export const pictureTooLarge = (w: number, h: number) =>
  `That picture is ${w} x ${h} pixels. Pictures can be up to ${FILE_LIMITS.maxSide} on a side; make it smaller and try again.`;
/** 400 at attach: one sentence for every reason an id can't be attached. */
export const attachmentNotYours = (i: number) => `attachments[${i}] is not a file you added to this room`;
