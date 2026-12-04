// What: sendModelFile, the one function every model-file byte goes through (MODEL-DOCS-SPEC rule 6 and "Headers on every
// model-file byte response"), on the app's origin, after the route has checked the session on that very request
// (requireActor) and found the file through docForMember (models/service.ts fileForMember). The header set, exactly:
// Content-Type application/octet-stream; Content-Disposition attachment with `<title slug>-build<n>.<ext>`;
// Content-Encoding gzip only when the copy is stored gzipped and the request allows gzip (otherwise the stored copy is
// streamed through zlib.createGunzip and the body is the plain file); X-Content-Type-Options nosniff; the sandbox CSP;
// Cross-Origin-Resource-Policy same-origin; Referrer-Policy no-referrer; Cache-Control private, no-store; no ETag;
// Accept-Ranges none (a Range header is ignored: always the full 200); Vary Cookie, Authorization, Accept-Encoding.
// A refusal carries none of them (they are set here, after every check). The bytes are read in 1 MiB slices with
// substring() (model_blobs.bytes is STORAGE EXTERNAL), so a download never holds a whole blob, and a stream that writes
// nothing for 30 s is cut. HEAD sends the same headers and the length from the row without reading the blob.
// Why: what may be wrong with the bytes is in the bytes, not around them: a model file opened by navigation downloads
// and never renders, a private room's file is never written to the browser's disk cache, and there are no signed URLs
// or static paths (a link is /api/v1/model-builds/<id>/files/<format> for good, and every byte asks for the session).
// How to tell it works: models/files.test.ts (each header by name; gzip and identity; no Accept-Encoding is the plain
// rebuilt file; Range gets a full 200; HEAD reads no blob), models/headers.test.ts (no non-JSON answer leaves the app
// without this function's mark, but D1b's state read).
// What makes it stale: UPLOADS F1d's sendFile (then the two become one function with one test, as the spec says),
// CAD11 and CAD2 (the extensions of GLB, 3MF and STEP are already here), a header the spec's table changes.
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ModelFormat } from "@commons/shared";
import type { Db } from "../db/index.js";
import { blobSlice, type ModelFileForSend } from "./service.js";

/** Bytes read per query. */
export const SLICE_BYTES = 1024 * 1024;

/** The header table, word for word (Content-Disposition and Content-Encoding depend on the file and the request). */
export const MODEL_FILE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "content-type": "application/octet-stream",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "cache-control": "private, no-store",
  "accept-ranges": "none",
  vary: "Cookie, Authorization, Accept-Encoding",
});

const EXT: Record<ModelFormat, string> = { stl: "stl", glb: "glb", "3mf": "3mf", step: "step" };

/**
 * The title's slug for a file name: NFKD with its combining marks dropped (so "Ü" is "u", not "u" and a break), ASCII
 * lower-case [a-z0-9]+ joined by `-`, at most 40 characters, else `model`.
 */
export function titleSlug(title: string): string {
  const words = title.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const slug = words.join("-").slice(0, 40).replace(/-+$/, "");
  return slug || "model";
}

export const modelFileName = (f: Pick<ModelFileForSend, "title" | "number" | "format">) => `${titleSlug(f.title)}-build${f.number}.${EXT[f.format]}`;

/** Does this request's Accept-Encoding take gzip (a `q=0` refuses it)? */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header.join(",") : header ?? "";
  for (const part of raw.split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";").map((s) => s.trim());
    if (name !== "gzip" && name !== "x-gzip" && name !== "*") continue;
    const q = params.find((p) => p.startsWith("q="));
    if (q && Number(q.slice(2)) === 0) continue;
    return true;
  }
  return false;
}

/** The replies sendModelFile answered (models/headers.test.ts: every non-JSON answer must be one of these). */
const marked = new WeakSet<object>();
export const isModelFileReply = (reply: FastifyReply) => marked.has(reply.raw);

/**
 * The stored copy as a stream of 1 MiB slices. A blob gone mid-download (removed in part 2) ends the stream with an
 * error, so the client sees a cut, never a short file passed off as whole. Nothing pulled for `stallMs`: cut.
 */
function blobStream(db: Db, f: ModelFileForSend, stallMs: number): Readable {
  let offset = 0;
  let reading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stream = new Readable({
    read() {
      if (timer) clearTimeout(timer);
      if (reading) return;
      reading = true;
      void (async () => {
        try {
          if (offset >= f.storedSize) {
            stream.push(null);
            return;
          }
          const length = Math.min(SLICE_BYTES, f.storedSize - offset);
          const part = await blobSlice(db, f.buildId, f.format, offset, length);
          if (!part || part.length !== length) throw new Error("model file gone mid-download");
          offset += length;
          reading = false;
          if (!stream.destroyed) {
            timer = setTimeout(() => stream.destroy(new Error("model file download stalled")), stallMs);
            timer.unref?.();
          }
          stream.push(Buffer.from(part.buffer, part.byteOffset, part.byteLength));
        } catch (err) {
          stream.destroy(err as Error);
        }
      })();
    },
    destroy(err, cb) {
      if (timer) clearTimeout(timer);
      cb(err);
    },
  });
  return stream;
}

/**
 * Sends one model file with the spec's headers. Call only after the session and docForMember checks. `release` frees
 * the download slot, once, when the response ends or its socket closes.
 */
export function sendModelFile(
  db: Db, req: FastifyRequest, reply: FastifyReply, f: ModelFileForSend, opts: { stallMs: number; release?: () => void },
) {
  marked.add(reply.raw);
  if (opts.release) reply.raw.once("close", opts.release);
  const gzipOut = f.encoding === "gzip" && acceptsGzip(req.headers["accept-encoding"]);
  reply.headers(MODEL_FILE_HEADERS);
  reply.header("content-disposition", `attachment; filename="${modelFileName(f)}"`);
  if (gzipOut) reply.header("content-encoding", "gzip");
  reply.header("content-length", String(gzipOut || f.encoding === "identity" ? f.storedSize : f.size));
  reply.removeHeader("etag");
  reply.code(200);
  if (req.method === "HEAD") return reply.send();
  const stored = blobStream(db, f, opts.stallMs);
  if (f.encoding === "identity" || gzipOut) return reply.send(stored);
  const gunzip = createGunzip();
  stored.on("error", (err) => gunzip.destroy(err));
  return reply.send(stored.pipe(gunzip));
}
