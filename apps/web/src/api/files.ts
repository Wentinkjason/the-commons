// What: UPLOADS-SPEC F1a's web contract: every file method CommonsApi gains (config, uploads and their pieces, reading,
// describing, removing and restoring, the site admin's), each a stub on BOTH implementations (client.ts httpApi and
// mock.ts mockApi spread filesNotBuilt()) that rejects with FilesNotBuiltError, or throws it for the two that return
// an address (fileUrl, adminFileUrl). F1f makes both implementations real (the mock with Blobs in memory).
// Why: the web slices (F1f, F1g) start once the shared contract is in, against an API built in parallel (F1c-F1e); a stub
// that rejects (never one that quietly resolves) can't make a page look finished. Components never build a file
// address themselves: they call api.fileUrl(id, "thumb" | "content").
// How to tell it works: api/files.test.ts; `npm run typecheck -w apps/web` (FILES_NAMES must name every method).
// What makes it stale: F1f building the calls (they leave the stub list), a method F1f or F1g needs that isn't here
// (add it here first, with its shared types).
// F1g (2026-12-03): every method is built on both implementations now (api/files-http.ts, api/mock-files.ts); setRoomFiles
// joined for the room owner's switch. filesNotBuilt() stays as the base a later method lands on.
import type {
  AdminFileView, AdminFilesUsage, CompleteUploadRequest, FileView, FilesConfig, MyUploads, RemoveFileRequest, RoomFileUsage,
  RoomFilesWho, RoomSettingsView, StartUploadRequest, UploadPieceResult, UploadView,
} from "@commons/shared";

export interface FilesApi {
  /** GET /files/config: {enabled: false} while files are off. */
  filesConfig(): Promise<FilesConfig>;
  /**
   * Card #20 (2026-12-06): GET /files/config asked of the API itself, whatever the web's own upload switch says
   * (client.ts HTTP_FILES_READY): whether THIS SERVER stores files. The Admin home's FILE STORAGE row reads it.
   */
  filesStorage(): Promise<FilesConfig>;
  // ---- Uploads (F1c)
  startUpload(roomId: string, req: StartUploadRequest): Promise<UploadView>;
  /** PUT /uploads/:id/bytes?offset=N, application/octet-stream, 1 byte to maxPiece. */
  putUploadPiece(uploadId: string, offset: number, bytes: Blob): Promise<UploadPieceResult>;
  /** PUT /uploads/:id/thumb: a JPEG or PNG of at most thumbSide pixels and thumbBytes. */
  putUploadThumb(uploadId: string, bytes: Blob): Promise<void>;
  completeUpload(uploadId: string, req?: CompleteUploadRequest): Promise<FileView>;
  getUpload(uploadId: string): Promise<UploadView>;
  /** Cancels an unfinished upload or discards a finished, unattached file of mine (204, again 204). */
  cancelUpload(uploadId: string): Promise<void>;
  myUploads(roomId: string): Promise<MyUploads>;
  roomFileUsage(roomId: string): Promise<RoomFileUsage>;
  // ---- Reading and describing (F1d)
  getFile(fileId: string): Promise<FileView>;
  /** The address of a file's bytes on the app's origin (`/api/v1/files/<id>/...`); the mock answers a blob: address. */
  fileUrl(fileId: string, which: "thumb" | "content", opts?: { download?: boolean }): string;
  describeFile(fileId: string, alt: string): Promise<FileView>;
  // ---- Removing and restoring (F1e)
  removeFile(fileId: string, req?: RemoveFileRequest): Promise<void>;
  restoreFile(fileId: string): Promise<FileView>;
  /** F1g: the room owner's switch, PATCH /rooms/:id/settings {files: {who}} (members, mods or off; never a DM). */
  setRoomFiles(roomId: string, who: RoomFilesWho): Promise<RoomSettingsView>;
  // ---- The site admin's (F1e)
  adminFilesUsage(): Promise<AdminFilesUsage>;
  adminGetFile(fileId: string): Promise<AdminFileView>;
  adminFileUrl(fileId: string, which: "thumb" | "content"): string;
  adminRemoveFile(fileId: string, reason: string): Promise<void>;
  adminHoldFile(fileId: string, reason: string): Promise<AdminFileView>;
  adminReleaseFile(fileId: string): Promise<AdminFileView>;
}

/** Every FilesApi method, once (the type makes the list complete: a missing or extra name doesn't compile). */
const FILES_NAMES: Record<keyof FilesApi, true> = {
  filesConfig: true, filesStorage: true, startUpload: true, putUploadPiece: true, putUploadThumb: true, completeUpload: true, getUpload: true,
  cancelUpload: true, myUploads: true, roomFileUsage: true, getFile: true, fileUrl: true, describeFile: true, removeFile: true,
  restoreFile: true, setRoomFiles: true, adminFilesUsage: true, adminGetFile: true, adminFileUrl: true, adminRemoveFile: true, adminHoldFile: true,
  adminReleaseFile: true,
};
export const FILES_METHODS = Object.keys(FILES_NAMES) as (keyof FilesApi)[];
/** The two that return an address rather than a promise: their stub throws. */
export const FILES_SYNC_METHODS: readonly (keyof FilesApi)[] = ["fileUrl", "adminFileUrl"];

/** What a files stub rejects (or throws) with: the method has nothing behind it yet. */
export class FilesNotBuiltError extends Error {
  constructor(readonly method: string) {
    super(`${method} isn't built yet (files)`);
    this.name = "FilesNotBuiltError";
  }
}

/** A stub for every files method: each call rejects (fileUrl and adminFileUrl throw) and sends nothing. */
export function filesNotBuilt(): FilesApi {
  const stubs: Record<string, (...args: unknown[]) => unknown> = {};
  for (const name of FILES_METHODS) {
    stubs[name] = FILES_SYNC_METHODS.includes(name)
      ? () => { throw new FilesNotBuiltError(name); }
      : () => Promise.reject(new FilesNotBuiltError(name));
  }
  return stubs as unknown as FilesApi;
}
