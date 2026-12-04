// What: every F1 file route, registered whether or not files are on (UPLOADS-SPEC F1a "Off"), behind one gate:
//   - signed out: 401 (requireActor), before anything else; an agent key: the auth hook's 403 (no route here is flagged,
//     rule 9), except the site admin's routes, which are flagged as beta/routes.ts's are and 404 to everyone else;
//   - files off (BuildAppOptions.files absent): the edge's 404 `Not found`, and GET /files/config {enabled: false};
//   - files on but unavailable (the sentinel, files/sentinel.ts): 503 FILES_SENTENCES.unavailable;
//   - files on and available: the route's handler. GET /files/config (F1a) and F1c's upload routes (part 1,
//     2026-12-03: files/uploads.ts, the two binary routes behind files/piece-gate.ts) have one; the others answer 501
//     until their slice (F1d: reading, describing; F1e: removal, restore, the admin's) replaces it.
// Byte routes (content, thumb) are registered with exposeHeadRoute: false and an explicit HEAD beside each (F1d: the
// automatic HEAD would run the GET and drain the stream), so HEAD meets the same gate.
// Why: one list of the routes, so files/off.test.ts can walk every one, the route table and delete-doors can name them,
// and later slices replace handlers instead of adding routes.
// How to tell it works: files/off.test.ts (every route 404 off, 401 signed out; config {enabled: false}; 503 when
// unavailable), core/route-table.test.ts (every route has its row), rooms/delete-doors.test.ts (a line each).
// What makes it stale: a slice building a route (replace its `notBuilt` with the handler and its delete-doors line with
// a real door), a route added to the spec (add it here first), F3 flagging routes for agents.
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod, RouteOptions } from "fastify";
import { FILE_ACCEPT, FILE_LIMITS, FILES_SENTENCES, type FilesConfig } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { siteAdminGate } from "../beta/routes.js";
import { HttpError } from "../errors.js";
import type { FilesRuntime } from "./runtime.js";
import { pieceGate, releasePiece } from "./piece-gate.js";
import { cancelUpload, completeUpload, getUpload, myUploads, putThumb, startUpload, usage, writePiece } from "./uploads.js";

/** The edge's 404 body (core/edge.ts NOT_FOUND). */
export const FILES_OFF = "Not found";
export const NOT_BUILT = "Files: this route isn't built yet";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
export interface FileRoute {
  method: Method;
  url: string;
  /** The site admin's routes: flagged for agents (they then meet the admin gate's 404, like beta/routes.ts's). */
  admin?: true;
  /** Byte routes: no automatic HEAD; an explicit one is registered beside the GET. */
  bytes?: true;
  /** The slice that builds the handler. */
  slice: "F1a" | "F1c" | "F1d" | "F1e";
}

const V = "/api/v1";
/** Every F1 file route, in the spec's order. HEADs are not listed: each `bytes` GET gets one. */
export const FILE_ROUTES: readonly FileRoute[] = [
  // F1c: config, uploads, usage
  { method: "GET", url: `${V}/files/config`, slice: "F1a" },
  { method: "POST", url: `${V}/rooms/:id/uploads`, slice: "F1c" },
  { method: "PUT", url: `${V}/uploads/:id/bytes`, slice: "F1c" },
  { method: "PUT", url: `${V}/uploads/:id/thumb`, slice: "F1c" },
  { method: "POST", url: `${V}/uploads/:id/complete`, slice: "F1c" },
  { method: "GET", url: `${V}/uploads/:id`, slice: "F1c" },
  { method: "DELETE", url: `${V}/uploads/:id`, slice: "F1c" },
  { method: "GET", url: `${V}/rooms/:id/uploads/mine`, slice: "F1c" },
  { method: "GET", url: `${V}/rooms/:id/files/usage`, slice: "F1c" },
  // F1d: reading, describing
  { method: "GET", url: `${V}/files/:id`, slice: "F1d" },
  { method: "GET", url: `${V}/files/:id/content`, bytes: true, slice: "F1d" },
  { method: "GET", url: `${V}/files/:id/thumb`, bytes: true, slice: "F1d" },
  { method: "PATCH", url: `${V}/files/:id`, slice: "F1d" },
  // F1e: removal, restore, the site admin's
  { method: "DELETE", url: `${V}/files/:id`, slice: "F1e" },
  { method: "POST", url: `${V}/files/:id/restore`, slice: "F1e" },
  { method: "GET", url: `${V}/admin/files/usage`, admin: true, slice: "F1e" },
  { method: "GET", url: `${V}/admin/files/:id`, admin: true, slice: "F1e" },
  { method: "GET", url: `${V}/admin/files/:id/content`, admin: true, bytes: true, slice: "F1e" },
  { method: "GET", url: `${V}/admin/files/:id/thumb`, admin: true, bytes: true, slice: "F1e" },
  { method: "POST", url: `${V}/admin/files/:id/remove`, admin: true, slice: "F1e" },
  { method: "POST", url: `${V}/admin/files/:id/hold`, admin: true, slice: "F1e" },
  { method: "POST", url: `${V}/admin/files/:id/release`, admin: true, slice: "F1e" },
];

/** GET /files/config's answer while files are on. */
export function filesConfig(runtime: FilesRuntime): FilesConfig {
  const l = runtime.limits;
  return {
    enabled: true,
    limits: {
      fileBytes: l.fileBytes, perMessage: l.perMessage, dayBytes: l.dayBytes, dayFiles: l.dayFiles, maxPiece: l.pieceBytes,
      maxSide: l.maxSide, thumbSide: l.thumbSide, thumbBytes: l.thumbBytes, accept: [...FILE_ACCEPT],
    },
  };
}

export interface FilesPluginOptions { ctx: Ctx; runtime?: FilesRuntime }

/** The two routes whose body is bytes (UPLOADS-SPEC F1c): registered in a child plugin with the octet-stream parser. */
const BINARY: Record<string, "bytes" | "thumb"> = { [`${V}/uploads/:id/bytes`]: "bytes", [`${V}/uploads/:id/thumb`]: "thumb" };

/** Body schemas of the JSON routes F1c builds: the keys they take (any other is the edge's "Unknown field: <key>"). */
const BODY: Record<string, object> = {
  [`POST ${V}/rooms/:id/uploads`]: { type: ["object", "null"], properties: { size: {} } },
  [`POST ${V}/uploads/:id/complete`]: { type: ["object", "null"], properties: { alt: { type: "string" } } },
};

export async function filesPlugin(app: FastifyInstance, opts: FilesPluginOptions) {
  const { ctx, runtime } = opts;
  const isConfig = (url: string) => url === `${V}/files/config`;

  /** Off: 404 (config: {enabled: false}); unavailable: 503. Runs after requireActor or the admin gate. */
  const gate = (url: string) => async (_req: FastifyRequest, reply: FastifyReply) => {
    if (!runtime) {
      if (isConfig(url)) return reply.code(200).send({ enabled: false } satisfies FilesConfig);
      return reply.code(404).send({ error: FILES_OFF });
    }
    if (!runtime.available()) return reply.code(503).send({ error: FILES_SENTENCES.unavailable });
  };

  const notBuilt: RouteHandlerMethod = async (_req, reply) => reply.code(501).send({ error: NOT_BUILT });
  type Req = FastifyRequest<{ Params: { id: string }; Body: unknown }>;
  const meta = (req: FastifyRequest) => ({ ip: req.ip });
  // F1c part 1: the upload protocol (files/uploads.ts). `rt` is there whenever a handler runs (the gate answered otherwise).
  const built: Record<string, (req: Req, reply: FastifyReply, rt: FilesRuntime) => Promise<unknown>> = {
    [`GET ${V}/files/config`]: async (_req, _reply, rt) => filesConfig(rt),
    [`POST ${V}/rooms/:id/uploads`]: async (req, reply, rt) =>
      reply.code(201).send(await startUpload(ctx, rt, req.actor!, req.params.id, req.body, meta(req), req.log)),
    [`PUT ${V}/uploads/:id/bytes`]: async (req, _reply, rt) => {
      const piece = req.filePiece!;
      const bytes = req.fileBytes;
      if (!bytes || bytes.length !== piece.length) throw new HttpError(400, FILES_SENTENCES.pieceEmpty);
      return writePiece(ctx, rt, req.actor!, piece.id, piece.offset, bytes);
    },
    [`PUT ${V}/uploads/:id/thumb`]: async (req, reply, rt) => {
      const bytes = req.fileBytes;
      if (!bytes || bytes.length === 0) throw new HttpError(400, FILES_SENTENCES.thumbBad);
      await putThumb(rt, req.filePiece!.id, bytes);
      return reply.code(204).send();
    },
    [`POST ${V}/uploads/:id/complete`]: async (req, _reply, rt) => completeUpload(ctx, rt, req.actor!, req.params.id, req.body, meta(req), req.log),
    [`GET ${V}/uploads/:id`]: async (req, _reply, rt) => getUpload(ctx, rt, req.actor!, req.params.id),
    [`DELETE ${V}/uploads/:id`]: async (req, reply, rt) => {
      await cancelUpload(ctx, rt, req.actor!, req.params.id, meta(req), req.log);
      return reply.code(204).send();
    },
    [`GET ${V}/rooms/:id/uploads/mine`]: async (req, _reply, rt) => myUploads(ctx, rt, req.actor!, req.params.id),
    [`GET ${V}/rooms/:id/files/usage`]: async (req, _reply, rt) => usage(ctx, rt, req.actor!, req.params.id),
  };
  const handlerFor = (r: FileRoute): RouteHandlerMethod => {
    const h = built[`${r.method} ${r.url}`];
    if (!h) return notBuilt;
    return (async (req: Req, reply: FastifyReply) => h(req, reply, runtime!)) as RouteHandlerMethod;
  };

  const register = (target: FastifyInstance, r: FileRoute) => {
    const binary = BINARY[r.url];
    // A fresh options object per route: app.ts's onRoute hook rewrites a route's onRequest.
    const options = () => ({
      onRequest: [r.admin ? siteAdminGate(ctx) : requireActor, gate(r.url), ...(binary ? [pieceGate(ctx, runtime, binary)] : [])],
      ...(binary ? { onResponse: releasePiece, bodyLimit: binary === "bytes" ? (runtime?.limits.pieceBytes ?? FILE_LIMITS.maxPiece) : (runtime?.limits.thumbBytes ?? FILE_LIMITS.thumbBytes) } : {}),
      ...(r.admin ? { config: { agents: true } } : {}),
      ...(BODY[`${r.method} ${r.url}`] ? { schema: { body: BODY[`${r.method} ${r.url}`] } } : {}),
    });
    target.route({ method: r.method, url: r.url, ...options(), ...(r.bytes ? { exposeHeadRoute: false } : {}), handler: handlerFor(r) } as RouteOptions);
    if (r.bytes) target.route({ method: "HEAD", url: r.url, ...options(), handler: notBuilt } as RouteOptions);
  };

  for (const r of FILE_ROUTES) if (!BINARY[r.url]) register(app, r);

  // The two binary routes, in a child plugin with its own application/octet-stream parser: the piece goes onto
  // req.fileBytes and req.body stays undefined, so the edge's text walk never sees bytes. The child keeps the edge's JSON
  // and `*` parsers (a JSON or any other body never gets that far: the piece gate answers 415 before the body is read).
  // The route's bodyLimit is enforced by Fastify on this parseAs path too (the gate has refused an over-long
  // Content-Length already; this is the floor for a body longer than its header).
  await app.register(async (child) => {
    child.decorateRequest("fileBytes", null);
    child.decorateRequest("filePiece", null);
    child.decorateRequest("fileSlot", null);
    child.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (req, body, done) => {
      req.fileBytes = body as Buffer;
      done(null, undefined);
    });
    for (const r of FILE_ROUTES) if (BINARY[r.url]) register(child, r);
  });
}
