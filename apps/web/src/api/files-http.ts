// What: the HTTP calls for UPLOADS-SPEC F1c's routes, each a plain wrapper of a route the spec defines exactly:
// GET /files/config, POST /rooms/:id/uploads, PUT /uploads/:id/bytes?offset=N and PUT /uploads/:id/thumb (the bytes as
// application/octet-stream, never JSON), POST /uploads/:id/complete, GET and DELETE /uploads/:id, GET
// /rooms/:id/uploads/mine and GET /rooms/:id/files/usage. A refusal is an ApiRequestError carrying the API's sentence
// and, beside it, `received` (a 409 piece) and `retryAfter` in seconds (the body's, else the Retry-After header's), which
// the upload queue needs and client.ts's request() drops. F1d's and F1e's calls (reading, describing, removing, the
// admin's) stay stubs (api/files.ts) until those routes are on main.
// Why apart from client.ts: the binary PUT and the extras are the files' own; the rest of the client is unchanged.
// How to tell it works: api/files-http.test.ts against a fake fetch (method, path, headers, body, each refusal).
// What makes it stale: F1c's routes or bodies changing as built (the API builder is coding them in parallel against the
// same spec: check its routes.ts when it lands), F1d (getFile, fileUrl, describeFile join here).
import { API_VERSION, type FilesConfig, type FileView, type MyUploads, type RoomFileUsage, type UploadView } from "@commons/shared";
import { ApiRequestError, type ApiErrorExtra } from "./errors";
import type { FilesApi } from "./files";

const BASE = `/api/${API_VERSION}`;
const enc = encodeURIComponent;

export type HttpFilesApi = Pick<FilesApi,
  "filesConfig" | "startUpload" | "putUploadPiece" | "putUploadThumb" | "completeUpload" | "getUpload" | "cancelUpload" | "myUploads" | "roomFileUsage">;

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
  startUpload: (roomId, req) => call<UploadView>("POST", `/rooms/${enc(roomId)}/uploads`, { json: { size: req.size } }),
  putUploadPiece: (uploadId, offset, bytes) => call("PUT", `/uploads/${enc(uploadId)}/bytes?offset=${offset}`, { bytes }),
  putUploadThumb: async (uploadId, bytes) => { await call<void>("PUT", `/uploads/${enc(uploadId)}/thumb`, { bytes }); },
  completeUpload: (uploadId, req) => call<FileView>("POST", `/uploads/${enc(uploadId)}/complete`, { json: req ?? {} }),
  getUpload: (uploadId) => call<UploadView>("GET", `/uploads/${enc(uploadId)}`),
  cancelUpload: async (uploadId) => { await call<void>("DELETE", `/uploads/${enc(uploadId)}`); },
  myUploads: (roomId) => call<MyUploads>("GET", `/rooms/${enc(roomId)}/uploads/mine`),
  roomFileUsage: (roomId) => call<RoomFileUsage>("GET", `/rooms/${enc(roomId)}/files/usage`),
};
