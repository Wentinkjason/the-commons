// What: the gate before the body (UPLOADS-SPEC F1c), a route-level onRequest hook on PUT /uploads/:id/bytes and
// PUT /uploads/:id/thumb, run after requireActor and the files on/available gate and BEFORE a byte of the body is read:
// the content type (415), Content-Length (411; over the piece or thumbnail limit 413 in Fastify's own words; 0 the
// empty-piece 400), the offset (400s), the upload (exists, mine, `uploading`: else 404), offset == received (409 with
// `received`), offset + length within the declared size (400), the disk's third level (507, the upload kept), then a
// slot: per person (429, retryAfter 1) and site-wide (503, Retry-After: 1). The slot is released once, in onResponse or
// when the response closes (a socket that closes mid-body).
// Why: `parseAs: "buffer"` collects the whole piece before any preValidation hook or handler runs, so anything that
// can refuse a piece must run here; a stray or over-limit piece then costs no memory, and "8 pieces in flight" really
// is at most 8 x 512 KiB held at once. The gate's read of the row is from before the body: two heads can both pass it,
// so files/uploads.ts writePiece and putThumb read the row again under the upload's lock before writing a byte.
// How to tell it works: files/gates.test.ts (withheld bodies hold at most 8 slots, the 3rd from one person is 429, a
// socket closed mid-body frees its slot), files/upload.test.ts (every sentence here, nothing written on a refusal),
// files/limits.test.ts (F1c part 2: level 3 refuses a piece with 507 and keeps the upload; level 1 lets pieces in).
// What makes it stale: F3 (agents' pieces), a Fastify version that reads
// the body before onRequest hooks finish (it never has), or HTTP/2 (no Content-Length required there).
import type { FastifyReply, FastifyRequest } from "fastify";
import { continueFrom, FILES_SENTENCES } from "@commons/shared";
import { RateLimitError } from "../core/limits.js";
import { keyOf, type Ctx } from "../core/common.js";
import { HttpError } from "../errors.js";
import type { FilesRuntime } from "./runtime.js";
import { findOwnUpload } from "./uploads.js";

declare module "fastify" {
  interface FastifyRequest {
    /** The piece's bytes (the octet-stream parser puts them here; req.body stays undefined). */
    fileBytes: Buffer | null;
    /** What the gate decided: the upload's id and the piece's offset (bytes; 0 for a thumbnail). */
    filePiece: { id: string; offset: number; length: number } | null;
    /** Frees the piece slot the gate took (once). */
    fileSlot: (() => void) | null;
  }
}

/** Fastify's own words for a body over the route's limit (content-type-parser.js), answered here from the header. */
export const TOO_LARGE = "Request body is too large";

const S = FILES_SENTENCES;

export function pieceGate(ctx: Pick<Ctx, "db">, runtime: FilesRuntime | undefined, kind: "bytes" | "thumb") {
  return async function gate(req: FastifyRequest<{ Params: { id: string }; Querystring: Record<string, unknown> }>, reply: FastifyReply) {
    if (!runtime || !req.actor) return; // the gates before this one answered already
    const rt = runtime;
    const type = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/octet-stream") throw new HttpError(415, S.octetStream);
    const lengthHeader = req.headers["content-length"];
    if (lengthHeader === undefined || req.headers["transfer-encoding"] !== undefined || !/^\d+$/.test(lengthHeader)) {
      throw new HttpError(411, S.lengthRequired);
    }
    const length = Number(lengthHeader);
    const max = kind === "bytes" ? rt.limits.pieceBytes : rt.limits.thumbBytes;
    if (length > max) throw new HttpError(413, TOO_LARGE);
    if (length === 0) throw new HttpError(400, kind === "bytes" ? S.pieceEmpty : S.thumbBad);
    let offset = 0;
    if (kind === "bytes") {
      const raw = req.query?.offset;
      if (raw === undefined || raw === "") throw new HttpError(400, S.offsetRequired);
      if (typeof raw !== "string" || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new HttpError(400, S.offsetWhole);
      offset = Number(raw);
    }
    const row = await findOwnUpload(ctx, req.actor, req.params.id);
    if (!row || row.state !== "uploading") throw new HttpError(404, S.uploadNotFound);
    if (kind === "bytes") {
      if (offset !== row.received) throw new HttpError(409, continueFrom(row.received), undefined, { received: row.received });
      if (offset + length > row.declaredSize) throw new HttpError(400, S.pastSize);
    }
    if (rt.diskLevel() >= 3) throw new HttpError(507, S.noRoom);
    const slot = rt.takePiece(keyOf(req.actor));
    if (slot === "person") throw new RateLimitError(1);
    if (slot === "site") throw new HttpError(503, S.uploadsBusy, { "retry-after": "1" });
    req.fileSlot = slot;
    req.filePiece = { id: row.id, offset, length };
    reply.raw.once("close", slot); // a socket closed mid-body, or the answer written: either way, once
  };
}

/** Route-level onResponse: the slot back (the response's close does it too; whichever comes first wins). */
export async function releasePiece(req: FastifyRequest): Promise<void> {
  req.fileSlot?.();
}
