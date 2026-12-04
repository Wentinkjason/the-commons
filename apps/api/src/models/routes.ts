// What: every CAD1 model route (MODEL-DOCS-SPEC CAD1c's list), registered whether or not models are on (CAD1a "The
// switch"), behind one gate:
//   - signed out: 401 (requireActor), before anything else;
//   - models off (BuildAppOptions.models absent or {enabled: false}): the edge's 404 `Not found`, to a person and to an
//     agent key alike (every model route is flagged for agents, as the spec's REST table says, so an agent meets the
//     same 404 rather than the auth hook's 403);
//   - models on: the route's handler (models/service.ts).
// CAD1c part 1 (2026-12-03) builds GET /docs/:id/model, POST /docs/:id/builds, the file PUT (in a child plugin with its
// own octet-stream parser, behind models/gate.ts's gate before the body), the timeline, GET /model-builds/:id and its
// source, and the file GET and HEAD (models/serve.ts sendModelFile). Part 2 (2026-12-03) builds PATCH and DELETE of a
// build and both step routes. The models runtime (in-flight counters, the walk queue, the disk probe) is app.ts's when
// models are on (handed in as `runtime`), else made here.
// The file download route is registered with exposeHeadRoute: false and an explicit HEAD beside it (Fastify's
// automatic HEAD would run the GET and drain the stream), so HEAD meets the same gate and reads no blob. CAD2's claim
// routes are added by CAD2. `GET /docs/:id` on a model doc is D1b's route and works whatever the switch says.
// Why: one list of the routes, so models/off.test.ts can walk every one, the route table and delete-doors can name them.
// How to tell it works: models/off.test.ts (every route 404 off, 401 signed out; on, none is 501),
// models/builds.test.ts, files.test.ts, gates.test.ts, privacy.test.ts, source-state.test.ts, headers.test.ts,
// keep.test.ts, remove.test.ts, steps.test.ts, core/route-table.test.ts (every route has its row),
// rooms/delete-doors.test.ts (a line each).
// What makes it stale: CAD2 (claim routes: `notBuilt` stays for a route listed before its slice builds it), a route
// added to the spec (add it here first).
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod, RouteOptions } from "fastify";
import { MODEL_LIMITS, MODEL_SENTENCES, type ModelFormat, type PatchBuildRequest, type PostBuildRequest, type PostStepRequest } from "@commons/shared";
import { keyOf, requireActor, type Ctx } from "../core/common.js";
import { RateLimitError } from "../core/limits.js";
import { HttpError } from "../errors.js";
import { ModelsRuntime, type ModelsRuntimeOptions } from "./runtime.js";
import { releaseUpload, uploadGate } from "./gate.js";
import { sendModelFile } from "./serve.js";
import {
  fileForMember, getBuild, getBuildSource, getModel, getTimeline, patchBuild, postBuild, postStep, removeBuild, removeStep, storeFile,
} from "./service.js";

/**
 * BuildAppOptions.models: absent = off. server.ts reads MODELS_ENABLED (default off); dev-server.ts defaults it on.
 * CAD1c: `runtime` (tests pass their own, to lower the in-flight numbers, watch or break the walker, and read counters).
 * CAD1c part 2: `runtimeOptions` (the runtime made here when `runtime` isn't given: the disk path or probe, the site's
 * byte ceiling), from modelsFromEnv.
 */
export interface ModelsOptions { enabled: boolean; runtime?: ModelsRuntime; runtimeOptions?: ModelsRuntimeOptions }

/**
 * MODELS_ENABLED as server.ts (fallback off) and dev-server.ts (fallback on) read it: unset or blank is the fallback;
 * 1/true/on and 0/false/off (any case) say it; anything else throws (the server stops rather than guess).
 * CAD1c part 2: MODELS_DISK_PATH (the folder whose filesystem holds the database: statfs there for the disk levels;
 * unset: `diskPath`, the caller's default, or no disk reading at all) and MODELS_SITE_MAX_BYTES (a whole number of bytes,
 * default 1 GiB; anything else throws).
 */
export function modelsFromEnv(env: Record<string, string | undefined>, fallback: boolean, diskPath?: string): ModelsOptions {
  const raw = env.MODELS_ENABLED?.trim().toLowerCase() ?? "";
  let enabled: boolean;
  if (raw === "") enabled = fallback;
  else if (["1", "true", "on"].includes(raw)) enabled = true;
  else if (["0", "false", "off"].includes(raw)) enabled = false;
  else throw new Error("MODELS_ENABLED must be 1 or 0 (true or false)");
  if (!enabled) return { enabled };
  const path = env.MODELS_DISK_PATH?.trim() || diskPath;
  const siteRaw = env.MODELS_SITE_MAX_BYTES?.trim() ?? "";
  if (siteRaw !== "" && (!/^\d+$/.test(siteRaw) || !Number.isSafeInteger(Number(siteRaw)) || Number(siteRaw) < 1)) {
    throw new Error("MODELS_SITE_MAX_BYTES must be a whole number of bytes");
  }
  const runtimeOptions: ModelsRuntimeOptions = {
    ...(path ? { disk: { path } } : {}),
    ...(siteRaw !== "" ? { limits: { siteBytes: Number(siteRaw) } } : {}),
  };
  return Object.keys(runtimeOptions).length ? { enabled, runtimeOptions } : { enabled };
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

const FILE_PUT = `${V}/model-builds/:id/files/:format`;
const FILE_GET = `${V}/model-builds/:id/files/:format`;

/** Body and query schemas of the routes CAD1c builds (the service words every value's rule; these close the keys). */
const SCHEMAS: Record<string, object> = {
  [`POST ${V}/docs/:id/builds`]: {
    body: {
      type: "object", additionalProperties: false, // no `required`: a hidden doc is 404 before any value is judged
      properties: { source: {}, sourceVersion: {}, note: {}, params: {}, error: {}, files: {} },
    },
  },
  [`PATCH ${V}/model-builds/:id`]: {
    body: { type: "object", additionalProperties: false, properties: { kept: {}, label: {} } },
  },
  [`POST ${V}/docs/:id/steps`]: {
    body: { type: "object", additionalProperties: false, properties: { text: {}, sourceVersion: {} } },
  },
  [`GET ${V}/docs/:id/timeline`]: {
    querystring: {
      type: "object", additionalProperties: false,
      properties: { before: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: MODEL_LIMITS.timelineMax } },
    },
  },
};

export async function modelsPlugin(app: FastifyInstance, opts: ModelsPluginOptions) {
  const { ctx } = opts;
  const on = opts.models?.enabled === true;
  const runtime = on ? (opts.models?.runtime ?? new ModelsRuntime(opts.models?.runtimeOptions)) : undefined;

  /** Off: the edge's 404. Runs after requireActor, so a signed-out caller is 401 first. */
  const gate = async (_req: FastifyRequest, reply: FastifyReply) => {
    if (!on) return reply.code(404).send({ error: MODELS_OFF });
  };
  const notBuilt: RouteHandlerMethod = async (_req, reply) => reply.code(501).send({ error: NOT_BUILT });
  const meta = (req: FastifyRequest) => ({ ip: req.ip });
  type Req = FastifyRequest<{ Params: { id: string; format: string }; Body: unknown; Querystring: { before?: string; limit?: number } }>;

  /** GET and HEAD of a file: found for this caller (404 `File not found`), then a download slot (GET only), then sent. */
  const download = async (req: Req, reply: FastifyReply, rt: ModelsRuntime) => {
    const f = await fileForMember(ctx, req.actor!, req.params.id, req.params.format);
    let release: (() => void) | undefined;
    if (req.method !== "HEAD") {
      const slot = rt.downloads.take(keyOf(req.actor!));
      if (slot === "member") throw new RateLimitError(1);
      if (slot === "site") throw new HttpError(503, MODEL_SENTENCES.downloadsBusy, { "retry-after": "1" });
      release = slot;
    }
    return sendModelFile(ctx.db, req, reply, f, { stallMs: rt.limits.stallMs, release });
  };

  // CAD1c part 1. PATCH and DELETE of a build and both step routes are part 2 (501 until then).
  const built: Record<string, (req: Req, reply: FastifyReply, rt: ModelsRuntime) => Promise<unknown>> = {
    [`GET ${V}/docs/:id/model`]: async (req) => getModel(ctx, req.actor!, req.params.id),
    [`POST ${V}/docs/:id/builds`]: async (req, reply, rt) =>
      reply.code(201).send(await postBuild(ctx, rt, req.actor!, req.params.id, req.body as PostBuildRequest, meta(req))),
    [`PUT ${FILE_PUT}`]: async (req, _reply, rt) => {
      const up = req.modelUpload!;
      const bytes = req.modelBytes;
      if (!bytes) throw new HttpError(400, MODEL_SENTENCES.lengthRequired); // Fastify held the body to its Content-Length
      return storeFile(ctx, rt, req.actor!, up.build, up.format as ModelFormat, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), meta(req));
    },
    [`GET ${V}/docs/:id/timeline`]: async (req) => getTimeline(ctx, req.actor!, req.params.id, req.query),
    [`GET ${V}/model-builds/:id`]: async (req) => getBuild(ctx, req.actor!, req.params.id),
    [`GET ${V}/model-builds/:id/source`]: async (req) => getBuildSource(ctx, req.actor!, req.params.id),
    [`GET ${FILE_GET}`]: download,
    [`HEAD ${FILE_GET}`]: download,
    // CAD1c part 2
    [`PATCH ${V}/model-builds/:id`]: async (req) => patchBuild(ctx, req.actor!, req.params.id, req.body as PatchBuildRequest, meta(req)),
    [`DELETE ${V}/model-builds/:id`]: async (req, reply) => {
      await removeBuild(ctx, req.actor!, req.params.id, meta(req));
      return reply.code(204).send();
    },
    [`POST ${V}/docs/:id/steps`]: async (req, reply) =>
      reply.code(201).send(await postStep(ctx, req.actor!, req.params.id, req.body as PostStepRequest, meta(req))),
    [`DELETE ${V}/model-steps/:id`]: async (req, reply) => {
      await removeStep(ctx, req.actor!, req.params.id, meta(req));
      return reply.code(204).send();
    },
  };
  const handlerFor = (method: string, url: string): RouteHandlerMethod => {
    const h = built[`${method} ${url}`];
    if (!h || !runtime) return notBuilt;
    return (async (req: Req, reply: FastifyReply) => h(req, reply, runtime)) as RouteHandlerMethod;
  };

  const register = (target: FastifyInstance, r: ModelRoute, method: Method) => {
    const put = method === "PUT" && r.url === FILE_PUT;
    // A fresh options object per route: app.ts's onRoute hook rewrites a route's onRequest.
    const options = () => ({
      onRequest: [requireActor, gate, ...(put ? [uploadGate(ctx, runtime)] : [])],
      ...(put ? { onResponse: releaseUpload, bodyLimit: runtime?.limits.fileBytes ?? MODEL_LIMITS.fileBytes } : {}),
      config: { agents: true },
      ...(SCHEMAS[`${method} ${r.url}`] ? { schema: SCHEMAS[`${method} ${r.url}`] } : {}),
    });
    target.route({
      method, url: r.url, ...options(), ...(r.bytes && method === "GET" ? { exposeHeadRoute: false } : {}), handler: handlerFor(method, r.url),
    } as RouteOptions);
  };

  for (const r of MODEL_ROUTES) {
    if (r.method === "PUT" && r.url === FILE_PUT) continue;
    register(app, r, r.method);
    if (r.bytes) register(app, r, "HEAD");
  }

  // The file PUT, in a child plugin with its own application/octet-stream parser: the bytes go onto req.modelBytes and
  // req.body stays undefined, so the edge's text walk never sees them (UPLOADS F1c's arrangement). The child keeps the
  // edge's JSON and `*` parsers (a JSON body never gets that far: the gate answers 415 before the body is read). The
  // route's bodyLimit is Fastify's floor for a body longer than its header (the gate refused a wrong Content-Length).
  await app.register(async (child) => {
    child.decorateRequest("modelBytes", null);
    child.decorateRequest("modelUpload", null);
    child.decorateRequest("modelSlot", null);
    child.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (req, body, done) => {
      req.modelBytes = body as Buffer;
      done(null, undefined);
    });
    for (const r of MODEL_ROUTES) if (r.method === "PUT" && r.url === FILE_PUT) register(child, r, "PUT");
  });
}
