// What: every F1 file route, registered whether or not files are on (UPLOADS-SPEC F1a "Off"), behind one gate:
//   - signed out: 401 (requireActor), before anything else; an agent key: the auth hook's 403 (no route here is flagged,
//     rule 9), except the site admin's routes, which are flagged as beta/routes.ts's are and 404 to everyone else;
//   - files off (BuildAppOptions.files absent): the edge's 404 `Not found`, and GET /files/config {enabled: false};
//   - files on but unavailable (the sentinel, files/sentinel.ts): 503 FILES_SENTENCES.unavailable;
//   - files on and available: the route's handler. In F1a only GET /files/config has one; the others answer 501 until
//     their slice (F1c: uploads, usage; F1d: reading, describing; F1e: removal, restore, the admin's) replaces it.
// Byte routes (content, thumb) are registered with exposeHeadRoute: false and an explicit HEAD beside each (F1d: the
// automatic HEAD would run the GET and drain the stream), so HEAD meets the same gate.
// Why: one list of the routes, so files/off.test.ts can walk every one, the route table and delete-doors can name them,
// and later slices replace handlers instead of adding routes.
// How to tell it works: files/off.test.ts (every route 404 off, 401 signed out; config {enabled: false}; 503 when
// unavailable), core/route-table.test.ts (every route has its row), rooms/delete-doors.test.ts (a line each).
// What makes it stale: a slice building a route (replace its `notBuilt` with the handler and its delete-doors line with
// a real door), a route added to the spec (add it here first), F3 flagging routes for agents.
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod } from "fastify";
import { FILE_ACCEPT, FILES_SENTENCES, type FilesConfig } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { siteAdminGate } from "../beta/routes.js";
import type { FilesRuntime } from "./runtime.js";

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
  const handlerFor = (r: FileRoute): RouteHandlerMethod =>
    isConfig(r.url) ? async () => filesConfig(runtime!) : notBuilt;

  for (const r of FILE_ROUTES) {
    // A fresh options object per route: app.ts's onRoute hook rewrites a route's onRequest.
    const options = () => ({
      onRequest: [r.admin ? siteAdminGate(ctx) : requireActor, gate(r.url)],
      ...(r.admin ? { config: { agents: true } } : {}),
    });
    app.route({ method: r.method, url: r.url, ...options(), ...(r.bytes ? { exposeHeadRoute: false } : {}), handler: handlerFor(r) });
    if (r.bytes) app.route({ method: "HEAD", url: r.url, ...options(), handler: notBuilt });
  }
}
