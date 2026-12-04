// What: every CAD1 model route (MODEL-DOCS-SPEC CAD1c's list), registered whether or not models are on (CAD1a "The
// switch"), behind one gate:
//   - signed out: 401 (requireActor), before anything else;
//   - models off (BuildAppOptions.models absent or {enabled: false}): the edge's 404 `Not found`, to a person and to an
//     agent key alike (every model route is flagged for agents, as the spec's REST table says, so an agent meets the
//     same 404 rather than the auth hook's 403);
//   - models on: the route's handler. In CAD1a none has one: each answers 501 until CAD1c replaces it.
// The file download route is registered with exposeHeadRoute: false and an explicit HEAD beside it (CAD1c: Fastify's
// automatic HEAD would run the GET and drain the stream), so HEAD meets the same gate. CAD2's claim routes are added
// by CAD2. `GET /docs/:id` on a model doc is D1b's route and works whatever the switch says (text is text).
// Why: one list of the routes, so models/off.test.ts can walk every one, the route table and delete-doors can name them,
// and CAD1c replaces handlers instead of adding routes.
// How to tell it works: models/off.test.ts (every route 404 off, 401 signed out, 501 on; a model doc still reads as
// text), core/route-table.test.ts (every route has its row), rooms/delete-doors.test.ts (a line each).
// What makes it stale: CAD1c building a route (replace `notBuilt` with its handler, its route-table row gains its verb,
// its delete-doors line becomes a real door), CAD2 (claim routes), a route added to the spec (add it here first).
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod } from "fastify";
import { requireActor, type Ctx } from "../core/common.js";

/** BuildAppOptions.models: absent = off. server.ts reads MODELS_ENABLED (default off); dev-server.ts defaults it on. */
export interface ModelsOptions { enabled: boolean }

/**
 * MODELS_ENABLED as server.ts (fallback off) and dev-server.ts (fallback on) read it: unset or blank is the fallback;
 * 1/true/on and 0/false/off (any case) say it; anything else throws (the server stops rather than guess).
 */
export function modelsFromEnv(env: Record<string, string | undefined>, fallback: boolean): ModelsOptions {
  const raw = env.MODELS_ENABLED?.trim().toLowerCase() ?? "";
  if (raw === "") return { enabled: fallback };
  if (["1", "true", "on"].includes(raw)) return { enabled: true };
  if (["0", "false", "off"].includes(raw)) return { enabled: false };
  throw new Error("MODELS_ENABLED must be 1 or 0 (true or false)");
}

/** The edge's 404 body (core/edge.ts NOT_FOUND). */
export const MODELS_OFF = "Not found";
export const NOT_BUILT = "Models: this route isn't built yet";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
export interface ModelRoute {
  method: Method;
  url: string;
  /** The byte download: no automatic HEAD; an explicit one is registered beside the GET. */
  bytes?: true;
  /** The slice that builds the handler. */
  slice: "CAD1c";
}

const V = "/api/v1";
/** Every CAD1 model route, in the spec's order. HEADs are not listed: the `bytes` GET gets one. All flagged for agents. */
export const MODEL_ROUTES: readonly ModelRoute[] = [
  { method: "GET", url: `${V}/docs/:id/model`, slice: "CAD1c" },
  { method: "POST", url: `${V}/docs/:id/builds`, slice: "CAD1c" },
  { method: "PUT", url: `${V}/model-builds/:id/files/:format`, slice: "CAD1c" },
  { method: "GET", url: `${V}/docs/:id/timeline`, slice: "CAD1c" },
  { method: "GET", url: `${V}/model-builds/:id`, slice: "CAD1c" },
  { method: "GET", url: `${V}/model-builds/:id/source`, slice: "CAD1c" },
  { method: "GET", url: `${V}/model-builds/:id/files/:format`, bytes: true, slice: "CAD1c" },
  { method: "PATCH", url: `${V}/model-builds/:id`, slice: "CAD1c" },
  { method: "DELETE", url: `${V}/model-builds/:id`, slice: "CAD1c" },
  { method: "POST", url: `${V}/docs/:id/steps`, slice: "CAD1c" },
  { method: "DELETE", url: `${V}/model-steps/:id`, slice: "CAD1c" },
];

/** True for a URL MODEL_ROUTES names (route-table, delete-doors and edge tests leave these to models/off.test.ts). */
export const isModelRoute = (method: string, url: string) => MODEL_ROUTES.some((r) => r.url === url && (r.method === method || (r.bytes && method === "HEAD")));

export interface ModelsPluginOptions { ctx: Ctx; models?: ModelsOptions }

export async function modelsPlugin(app: FastifyInstance, opts: ModelsPluginOptions) {
  const on = opts.models?.enabled === true;

  /** Off: the edge's 404. Runs after requireActor, so a signed-out caller is 401 first. */
  const gate = async (_req: FastifyRequest, reply: FastifyReply) => {
    if (!on) return reply.code(404).send({ error: MODELS_OFF });
  };
  const notBuilt: RouteHandlerMethod = async (_req, reply) => reply.code(501).send({ error: NOT_BUILT });

  for (const r of MODEL_ROUTES) {
    // A fresh options object per route: app.ts's onRoute hook rewrites a route's onRequest.
    const options = () => ({ onRequest: [requireActor, gate], config: { agents: true } });
    app.route({ method: r.method, url: r.url, ...options(), ...(r.bytes ? { exposeHeadRoute: false } : {}), handler: notBuilt });
    if (r.bytes) app.route({ method: "HEAD", url: r.url, ...options(), handler: notBuilt });
  }
}
