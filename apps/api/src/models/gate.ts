// What: the gate before the body of PUT /model-builds/:id/files/:format (MODEL-DOCS-SPEC CAD1c), a route-level onRequest
// hook run after requireActor (401 first) and the models switch, BEFORE a byte of the body is read, in the spec's order
// so nothing about a build is said to anyone but its maker: the build exists, is the caller's, is `uploading` and inside
// its 10 minutes (else 404 `Build not found`, the same answer for every other case, before the declared size is read);
// the content type (415); Content-Length present (411) and equal to the declared size (400); this format declared (404
// `File not found` when the build never declared it) and still waiting (409 `That file is already in`); the disk's
// third level (95% used and under 3 GiB free: 507, the build kept `uploading`; CAD1c part 2); then an upload
// slot: 2 per member (429 `Slow down`, retryAfter 1) and 2 site-wide (503 with Retry-After: 1; 4 until CAD1c part 2's
// memory measurement put four uploads past 400 MB, see MODEL_LIMITS.uploadsSite). The slot is released
// once, when the answer is written or the socket closes (a body cut off mid-way).
// Why: the octet-stream parser (`parseAs: "buffer"`) collects the whole body before any preValidation hook or handler
// runs, so anything that can refuse a file must run here; a refused PUT then costs no body memory, and "4 uploads in
// flight" really is at most (site-wide slots) x 8 MiB of bodies held at once.
// How to tell it works: models/files.test.ts (each refusal; a store spy sees nothing for a refused PUT; the 3rd from one
// member 429 and the 5th site-wide 503), models/gates.test.ts (on real sockets: 9 withheld bodies, 4 held in the slots
// and 5 answered with no body sent; the walker never runs for them; a socket closed mid-body frees its slot),
// models/privacy.test.ts (a stranger's wrong content type and
// wrong Content-Length are the 404, never the 415 or the size sentence).
// What makes it stale: HTTP/2 (no Content-Length required there), a Fastify that reads the body before onRequest hooks finish (it never has).
// The idea is files/piece-gate.ts's, copied (not imported) as the brief asks.
import type { FastifyReply, FastifyRequest } from "fastify";
import { MODEL_SENTENCES, notDeclaredSize, type ModelFormat } from "@commons/shared";
import { RateLimitError } from "../core/limits.js";
import { keyOf, type Ctx } from "../core/common.js";
import { HttpError } from "../errors.js";
import type { ModelsRuntime } from "./runtime.js";
import { ownUploadingBuild } from "./service.js";

type BuildRow = NonNullable<Awaited<ReturnType<typeof ownUploadingBuild>>>["build"];

declare module "fastify" {
  interface FastifyRequest {
    /** The file's bytes (the octet-stream parser puts them here; req.body stays undefined, so the edge never walks them). */
    modelBytes: Buffer | null;
    /** What the gate found: the caller's uploading build and the format. */
    modelUpload: { build: BuildRow; format: ModelFormat } | null;
    /** Frees the upload slot the gate took (once). */
    modelSlot: (() => void) | null;
  }
}

const S = MODEL_SENTENCES;

export function uploadGate(ctx: Ctx, runtime: ModelsRuntime | undefined) {
  return async function gate(req: FastifyRequest<{ Params: { id: string; format: string } }>, reply: FastifyReply) {
    if (!runtime || !req.actor) return; // the gates before this one answered already
    const found = await ownUploadingBuild(ctx, runtime, req.actor, req.params.id, req.params.format);
    if (!found) throw new HttpError(404, S.buildNotFound);
    const type = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/octet-stream") throw new HttpError(415, S.octetStream);
    const lengthHeader = req.headers["content-length"];
    if (lengthHeader === undefined || req.headers["transfer-encoding"] !== undefined || !/^\d+$/.test(lengthHeader)) {
      throw new HttpError(411, S.lengthRequired);
    }
    if (!found.file) throw new HttpError(404, S.fileNotFound);
    if (Number(lengthHeader) !== found.file.declaredSize) throw new HttpError(400, notDeclaredSize(found.file.declaredSize));
    if (found.file.state !== "waiting") throw new HttpError(409, S.fileAlreadyIn);
    // CAD1c part 2: the disk's third level stops file PUTs too (the build stays `uploading` until it expires).
    if ((await runtime.diskLevel()) >= 3) throw new HttpError(507, S.noRoom);
    const slot = runtime.uploads.take(keyOf(req.actor));
    if (slot === "member") throw new RateLimitError(1);
    if (slot === "site") throw new HttpError(503, S.uploadsBusy, { "retry-after": "1" });
    req.modelSlot = slot;
    req.modelUpload = { build: found.build, format: found.file.format as ModelFormat };
    reply.raw.once("close", slot); // a socket closed mid-body, or the answer written: either way, once
  };
}

/** Route-level onResponse: the slot back (the response's close does it too; whichever comes first wins). */
export async function releaseUpload(req: FastifyRequest): Promise<void> {
  req.modelSlot?.();
}
