// What: sendFile, the one function every file-byte answer goes through (UPLOADS-SPEC rule 4 and "Headers on every
// file-byte response"), and serveFile, what GET and HEAD of /files/:id/content and /files/:id/thumb do once
// files/access.ts fileForActor has found the file for this caller on this very request. The header set, exactly:
// Content-Type from the sniffed type only (image/jpeg or image/png in F1; anything else is never served), Content-
// Disposition `inline` (`attachment; filename="picture-<8 hex>.<ext>"` with ?download=1), X-Content-Type-Options
// nosniff, the sandbox CSP, Cross-Origin-Resource-Policy and -Opener-Policy same-origin, Referrer-Policy no-referrer,
// Cache-Control private, no-cache, ETag "<id>-o" or "<id>-t" (bytes never change for an id), Accept-Ranges none (a Range
// header is ignored: always the full 200), Vary Cookie, Authorization. A refusal carries none of them (they are set here,
// after every check).
// Why: what may be wrong with the bytes is in the bytes, not around them: an upload opened by navigation runs nothing
// as our site, and a removed member's cached copy is re-checked with the session before reuse (no-cache, and a 304 only
// after the full check). Every byte is read through the API with the session; there are no signed URLs or static paths.
// Also here (spec F1d): the `g/` marker check (a database put back from before a removal or a hold can't serve the file
// again: 404 and an error line), missing bytes of a `ready` row (404 and an error line, never a 500), the stream slots
// (6 a person: 429 `Slow down` with retryAfter 1; 32 site-wide: 503 with Retry-After 1), the stall cut (a stream that
// writes no byte to its socket for stallMs is destroyed and its slot freed), and HEAD (the header set and the row's
// length, without opening the store or taking a slot: Fastify's automatic HEAD would run the GET and drain the stream).
// How to tell it works: files/headers.test.ts (no non-JSON answer leaves the app without this file's mark, the model
// files' mark or a reason on its short list; each header on each image type; ?download=1), files/privacy.test.ts (every
// door, 304 only for a member, Range, marker, missing bytes, HEAD never opens the store, the stall, the 7th stream).
// F1e (2026-12-03): the site admin's content and thumb (`admin`: a reported or held file, removed or held by design, so
// no marker check), and a thumbnail read beside the original's current key (h/ while held).
// What makes it stale: F1i (GIF and WebP join SERVED), F2 (application/octet-stream and a cleaned name for a file that
// isn't a picture; the download fallback of gate step 6 if a real phone needs it), F4 (cards and docs serve through it),
// models/serve.ts sendModelFile and this becoming one function (the spec asks for that; models part 2 owns it now).
import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from "fastify";
import { Transform } from "node:stream";
import { FILES_SENTENCES } from "@commons/shared";
import { HttpError } from "../errors.js";
import { RateLimitError } from "../core/limits.js";
import type { FilesRuntime } from "./runtime.js";
import { fileKeys, thumbKeyOf } from "./store.js";
import type { FileRow } from "./views.js";

/** The header table, word for word (Content-Type, Content-Disposition and ETag depend on the file and the request). */
export const FILE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "cross-origin-resource-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "cache-control": "private, no-cache",
  "accept-ranges": "none",
  vary: "Cookie, Authorization",
});

/** The only types F1 ever serves, and each one's file ending (F1i adds image/gif and image/webp). */
export const SERVED_TYPES: Readonly<Record<string, string>> = Object.freeze({ "image/jpeg": "jpg", "image/png": "png" });

export type Which = "content" | "thumb";

/** The file's ETag for one of its two objects. */
export const etagOf = (fileId: string, which: Which) => `"${fileId}-${which === "content" ? "o" : "t"}"`;

/** Does If-None-Match name this ETag (a list, `*`, or a weak copy of it)? */
export function matchesEtag(header: string | string[] | undefined, etag: string): boolean {
  const raw = Array.isArray(header) ? header.join(",") : header ?? "";
  return raw.split(",").map((s) => s.trim().replace(/^W\//, "")).some((t) => t === etag || t === "*");
}

/** The replies sendFile answered (files/headers.test.ts: every non-JSON answer must be one of these, or a model file's). */
const marked = new WeakSet<object>();
export const isFileReply = (reply: FastifyReply) => marked.has(reply.raw);

const notFound = () => new HttpError(404, FILES_SENTENCES.fileNotFound);

/** What one answer sends: the object's key, its type, its row length (HEAD) and the names it is sent under. */
export interface FilePick { key: string; mime: string; rowSize: number }
export function pickOf(f: FileRow, which: Which): FilePick | null {
  if (which === "thumb") {
    if (f.thumbSize === null || !f.thumbMime) return null; // no thumbnail: 404, never the original
    // F1e: beside the original's current key (f/, or h/ while held: the admin reads a held file's thumbnail there).
    return { key: f.storageKey ? thumbKeyOf(f.storageKey) : fileKeys(f.id).thumb, mime: f.thumbMime, rowSize: f.thumbSize };
  }
  if (!f.storageKey || !f.mime || f.size === null) return null;
  return { key: f.storageKey, mime: f.mime, rowSize: f.size };
}

/** Writes the header set (and the mark) on a member's answer. */
function headersFor(reply: FastifyReply, f: FileRow, which: Which, mime: string, download: boolean) {
  marked.add(reply.raw);
  reply.headers(FILE_HEADERS);
  reply.header("content-type", mime);
  reply.header("content-disposition", download ? `attachment; filename="picture-${f.id.replace(/-/g, "").slice(0, 8)}.${SERVED_TYPES[mime]}"` : "inline");
  reply.header("etag", etagOf(f.id, which));
}

/**
 * A stream whose socket takes no byte for `stallMs` is cut: the response is destroyed (its slot is freed by the
 * response's close). Progress is the socket's bytesWritten (what Node has handed it, queued bytes included, which stops
 * growing once the client stops reading) plus what passed this transform, read every quarter of `stallMs` (real time:
 * a socket's silence is measured by the wall, not the app's clock); a finished response stops the watch.
 */
function stallWatch(reply: FastifyReply, stallMs: number): Transform {
  let passed = 0;
  let last = -1;
  let movedAt = Date.now();
  const res = reply.raw;
  const progress = () => passed + (res.socket?.bytesWritten ?? 0);
  const timer = setInterval(() => {
    if (res.writableFinished || res.destroyed) {
      clearInterval(timer);
      return;
    }
    const now = progress();
    if (now !== last) {
      last = now;
      movedAt = Date.now();
    } else if (Date.now() - movedAt >= stallMs) {
      clearInterval(timer);
      res.destroy(new Error("file stream stalled"));
    }
  }, Math.max(5, Math.floor(stallMs / 4)));
  timer.unref?.();
  const stop = () => clearInterval(timer);
  res.once("close", stop);
  res.once("finish", stop);
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      passed += chunk.length;
      cb(null, chunk);
    },
  });
}

/**
 * GET or HEAD of a file's content or thumbnail for a caller fileForActor already found it for. HEAD: the header set
 * and the row's length, no store, no slot. GET: the marker and the bytes are checked (404 and an error line), a
 * matching If-None-Match is the 304 (after those checks), then a slot (429, 503), then the bytes.
 */
export async function serveFile(
  req: FastifyRequest, reply: FastifyReply, rt: FilesRuntime, f: FileRow, which: Which, who: string, log: FastifyBaseLogger,
  opts: { admin?: boolean } = {},
) {
  const pick = pickOf(f, which);
  if (!pick) throw notFound();
  if (!SERVED_TYPES[pick.mime]) {
    log.error({ fileId: f.id }, "files: a ready file has a type that is never served");
    throw notFound();
  }
  const download = which === "content" && (req.query as { download?: unknown } | undefined)?.download === "1";
  if (req.method === "HEAD") {
    headersFor(reply, f, which, pick.mime, download);
    reply.header("content-length", String(pick.rowSize));
    return reply.code(200).send();
  }
  // The site admin's read (F1e: a reported or held file) is of a file that is removed or held by design: no marker check.
  if (!opts.admin && await rt.store.exists(fileKeys(f.id).gone)) {
    log.error({ fileId: f.id }, "files: a ready file carries a gone marker; not served (run files:check)");
    throw notFound();
  }
  if (matchesEtag(req.headers["if-none-match"], etagOf(f.id, which))) {
    if (!(await rt.store.exists(pick.key))) {
      log.error({ fileId: f.id, which }, "files: a ready file's bytes are missing; not served (run files:check)");
      throw notFound();
    }
    headersFor(reply, f, which, pick.mime, download);
    reply.removeHeader("content-type");
    return reply.code(304).send();
  }
  const slot = rt.streams.take(who);
  if (slot === "member") throw new RateLimitError(1);
  if (slot === "site") throw new HttpError(503, FILES_SENTENCES.downloadsBusy, { "retry-after": "1" });
  let got;
  try {
    got = await rt.store.get(pick.key);
  } catch (err) {
    slot();
    throw err;
  }
  if (!got) {
    slot();
    log.error({ fileId: f.id, which }, "files: a ready file's bytes are missing; not served (run files:check)");
    throw notFound();
  }
  reply.raw.once("close", slot);
  headersFor(reply, f, which, pick.mime, download);
  reply.header("content-length", String(got.size));
  const out = stallWatch(reply, rt.limits.stallMs);
  got.stream.on("error", (err) => out.destroy(err));
  out.on("close", () => got.stream.destroy());
  return reply.code(200).send(got.stream.pipe(out));
}
