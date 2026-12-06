// What: the HTTP calls for UPLOADS-SPEC F1c-F1e's routes, each a plain wrapper of a route the spec defines exactly:
// GET /files/config, POST /rooms/:id/uploads, PUT /uploads/:id/bytes?offset=N and PUT /uploads/:id/thumb (the bytes as
// application/octet-stream, never JSON), POST /uploads/:id/complete, GET and DELETE /uploads/:id, GET
// /rooms/:id/uploads/mine and GET /rooms/:id/files/usage (F1c); GET and PATCH /files/:id and the byte addresses
// /files/:id/thumb and /content[?download=1] (F1d); DELETE /files/:id {reason?, now?, report?}, POST
// /files/:id/restore, PATCH /rooms/:id/settings {files: {who}}, and the site admin's /admin/files/... (F1e). A refusal is
// an ApiRequestError carrying the API's sentence and, beside it, `received` (a 409 piece) and `retryAfter` in seconds
// (the body's, else the Retry-After header's), which the upload queue needs and client.ts's request() drops.
// Why apart from client.ts: the binary PUT and the extras are the files' own; the rest of the client is unchanged.
// A file address is built here and nowhere else (components call api.fileUrl): `/api/v1/files/<id>/...` for good.
// How to tell it works: api/files-http.test.ts against a fake fetch (method, path, headers, body, each refusal).
// What makes it stale: the API's routes or bodies changing (apps/api/src/files/routes.ts), F2 (text pages).
import {
  API_VERSION, type AdminFileView, type AdminFilesUsage, type FilesConfig, type FileView, type MyUploads, type RoomFileUsage,
  type RoomSettingsView, type UploadView,
} from "@commons/shared";
import { ApiRequestError, type ApiErrorExtra } from "./errors";
import type { FilesApi } from "./files";

const BASE = `/api/${API_VERSION}`;
const enc = encodeURIComponent;

export type HttpFilesApi = FilesApi;

async function refusal(res: Response): Promise<ApiRequestError> {
  let code = res.statusText || "error";
  let message: string | undefined;
  const extra: ApiErrorExtra = {};
  try {
    const j = (await res.json()) as { error?: string; message?: string; received?: unknown; retryAfter?: unknown };
    code = j.error ?? code;
    message = j.message;
    if (typeof j.received === "number") extra.received = j.received;
    if (typeof j.retryAfter === "number") extra.retryAfter = j.retryAfter;
  } catch { /* non-JSON body (a proxy's 502, Node's raw 408) */ }
  if (extra.retryAfter === undefined) {
    const h = Number(res.headers.get("Retry-After"));
    if (Number.isFinite(h) && h > 0) extra.retryAfter = h;
  }
  return new ApiRequestError(res.status, code, message, extra);
}

async function call<T>(method: string, path: string, body?: { json: unknown } | { bytes: Blob }): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET") headers["X-Commons"] = "1";
  let payload: BodyInit | undefined;
  if (body && "json" in body) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body.json); }
  if (body && "bytes" in body) { headers["Content-Type"] = "application/octet-stream"; payload = body.bytes; }
  const res = await fetch(BASE + path, { method, headers, credentials: "include", body: payload });
  if (!res.ok) throw await refusal(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const httpFiles: HttpFilesApi = {
  filesConfig: () => call<FilesConfig>("GET", "/files/config"),
  filesStorage: () => call<FilesConfig>("GET", "/files/config"), // card #20: never behind HTTP_FILES_READY
  startUpload: (roomId, req) => call<UploadView>("POST", `/rooms/${enc(roomId)}/uploads`, { json: { size: req.size } }),
  putUploadPiece: (uploadId, offset, bytes) => call("PUT", `/uploads/${enc(uploadId)}/bytes?offset=${offset}`, { bytes }),
  putUploadThumb: async (uploadId, bytes) => { await call<void>("PUT", `/uploads/${enc(uploadId)}/thumb`, { bytes }); },
  completeUpload: (uploadId, req) => call<FileView>("POST", `/uploads/${enc(uploadId)}/complete`, { json: req ?? {} }),
  getUpload: (uploadId) => call<UploadView>("GET", `/uploads/${enc(uploadId)}`),
  cancelUpload: async (uploadId) => { await call<void>("DELETE", `/uploads/${enc(uploadId)}`); },
  myUploads: (roomId) => call<MyUploads>("GET", `/rooms/${enc(roomId)}/uploads/mine`),
  roomFileUsage: (roomId) => call<RoomFileUsage>("GET", `/rooms/${enc(roomId)}/files/usage`),
  // F1d: reading and describing.
  getFile: (fileId) => call<FileView>("GET", `/files/${enc(fileId)}`),
  fileUrl: (fileId, which, opts) => `${BASE}/files/${enc(fileId)}/${which}${opts?.download && which === "content" ? "?download=1" : ""}`,
  describeFile: (fileId, alt) => call<FileView>("PATCH", `/files/${enc(fileId)}`, { json: { alt } }),
  // F1e: removing, the undo, the room's switch.
  removeFile: async (fileId, req) => { await call<void>("DELETE", `/files/${enc(fileId)}`, { json: req ?? {} }); },
  restoreFile: (fileId) => call<FileView>("POST", `/files/${enc(fileId)}/restore`),
  setRoomFiles: (roomId, who) => call<RoomSettingsView>("PATCH", `/rooms/${enc(roomId)}/settings`, { json: { files: { who } } }),
  // F1e: the site admin's.
  adminFilesUsage: () => call<AdminFilesUsage>("GET", "/admin/files/usage"),
  adminGetFile: (fileId) => call<AdminFileView>("GET", `/admin/files/${enc(fileId)}`),
  adminFileUrl: (fileId, which) => `${BASE}/admin/files/${enc(fileId)}/${which}`,
  adminRemoveFile: async (fileId, reason) => { await call<void>("POST", `/admin/files/${enc(fileId)}/remove`, { json: { reason } }); },
  adminHoldFile: (fileId, reason) => call<AdminFileView>("POST", `/admin/files/${enc(fileId)}/hold`, { json: { reason } }),
  adminReleaseFile: (fileId) => call<AdminFileView>("POST", `/admin/files/${enc(fileId)}/release`),
};
