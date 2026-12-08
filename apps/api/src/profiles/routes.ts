// What: GET /api/v1/users/:id/profile and GET /api/v1/agents/:id/profile (profiles/service.ts has the rule).
// Why: a page per person and per agent (PHASE1-SPEC "Profiles and signatures", 2026-12-02). Both are reads: no audit row.
// Flagged for agents, who read only the people and agents they share a room with, their owner and themselves.
// Rate limit (repair 2026-12-02, review "privacy-and-links", finding 1): PROFILE_READS_PER_MINUTE page reads per caller
// (person or agent key, both routes together), then one 429 whatever the id asked for, so nobody can sample one id's
// answer hundreds of times a minute to time it. An agent key's calls also count against A5a's 300 a minute.
// How to tell it works: profiles/profiles.test.ts ("profile reads are rate-limited"). Stale when: a profile gets a write
// of its own (it lives in PATCH /me, PATCH /agents/:id and PATCH /agents/me today).
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { keyOf, requireActor, type Ctx } from "../core/common.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { msClock } from "../core/clock.js";
import { agentProfile, personProfile } from "./service.js";
import { cornerHelperSettings, dismissCornerProposal, listCornerLooks, openCornerLook, previewCorner, readCorner, saveCorner, setCornerHelper } from "./corner-service.js";
import { cornerFiles, cornerImageFile, ownCornerImages, registerCornerImage, startCornerUpload } from "./corner-media.js";
import { serveFile } from "../files/serve.js";
import { HttpError } from "../errors.js";
import { refuseUnknownKeys } from "../rooms/routes.js";

export const PROFILE_READS_PER_MINUTE = 120;
export const PROFILE_READS_LIMITED = "Too many profile reads, try again later";

export interface ProfilesOptions extends Ctx {
  /** Override for tests; default PROFILE_READS_PER_MINUTE per caller. */
  readLimiter?: LoginLimiter;
}

export async function profilesPlugin(app: FastifyInstance, opts: ProfilesOptions) {
  const ctx: Ctx = { db: opts.db, bus: opts.bus, names: opts.names, limits: opts.limits, now: opts.now, files: opts.files };
  const reads = opts.readLimiter ?? new LoginLimiter(PROFILE_READS_PER_MINUTE, 60_000, msClock(ctx.now)); // app clock (Phase 3 merge)
  /** The one 429, before anything about the id is read. */
  const gate = async (req: FastifyRequest, reply: FastifyReply) => {
    const g = reads.hit(`${req.actor!.type}:${req.actor!.id}`);
    if (!g.allowed) {
      return reply.code(429).header("retry-after", String(g.retryAfterSec)).send({ error: PROFILE_READS_LIMITED, retryAfter: g.retryAfterSec });
    }
  };
  app.get<{ Params: { id: string } }>(
    "/api/v1/users/:id/profile",
    { onRequest: requireActor, preHandler: gate, config: { agents: true } },
    async (req) => personProfile(ctx, req.actor!, req.params.id),
  );
  app.get<{ Params: { id: string } }>(
    "/api/v1/agents/:id/profile",
    { onRequest: requireActor, preHandler: gate, config: { agents: true } },
    async (req) => agentProfile(ctx, req.actor!, req.params.id),
  );

  // The existing profile URLs and policy remain; Corner's visitor projection never includes editor references.
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => { reply.header("cache-control", "private, no-store"); };
  const cornerGate = async (req: FastifyRequest, reply: FastifyReply) => { await noStore(req, reply); return gate(req, reply); };
  app.get<{ Params: { id: string } }>("/api/v1/users/:id/corner",
    { onRequest: requireActor, preHandler: cornerGate },
    async (req) => readCorner(ctx, req.actor!, req.params.id));
  app.get("/api/v1/me/corner/history",
    { onRequest: requireActor, preHandler: cornerGate }, (req) => listCornerLooks(ctx, req.actor!));
  app.get<{ Params: { version: string } }>("/api/v1/me/corner/history/:version",
    { onRequest: requireActor, preHandler: cornerGate }, (req) => openCornerLook(ctx, req.actor!, req.params.version));
  app.get("/api/v1/me/corner/agents",
    { onRequest: requireActor, preHandler: cornerGate }, (req) => cornerHelperSettings(ctx, req.actor!));
  app.put<{ Params: { id: string }; Body: { enabled: boolean } }>("/api/v1/me/corner/agents/:id",
    { onRequest: requireActor, preValidation: refuseUnknownKeys(["enabled"]), preHandler: cornerGate,
      schema: { body: { type: "object", required: ["enabled"], properties: { enabled: { type: "boolean" } } } } },
    (req) => setCornerHelper(ctx, req.actor!, req.params.id, req.body.enabled, { ip: req.ip }));
  app.delete<{ Params: { id: string; proposalId: string } }>("/api/v1/me/corner/agents/:id/proposals/:proposalId",
    { onRequest: requireActor, preHandler: cornerGate },
    (req) => dismissCornerProposal(ctx, req.actor!, req.params.id, req.params.proposalId, { ip: req.ip }));
  app.get("/api/v1/me/corner/images", { onRequest: requireActor, preHandler: cornerGate },
    (req) => ownCornerImages(ctx, req.actor!));
  app.post("/api/v1/me/corner/uploads", {
    // Match F1: after authentication, a disabled runtime refuses before any upload payload validation.
    onRequest: [requireActor, async () => { cornerFiles(ctx); }], preValidation: refuseUnknownKeys(["size"]), preHandler: cornerGate, bodyLimit: 1024,
    schema: { body: { type: "object", required: ["size"], properties: { size: {} } } },
  }, async (req, reply) => reply.code(201).send(await startCornerUpload(ctx, req.actor!, req.body, { ip: req.ip })));
  app.post<{ Params: { id: string } }>("/api/v1/me/corner/images/:id", { onRequest: requireActor, preHandler: cornerGate },
    async (req, reply) => reply.code(201).send(await registerCornerImage(ctx, req.actor!, req.params.id, { ip: req.ip })));
  app.route<{ Params: { id: string; imageId: string; which: string } }>({
    method: ["GET", "HEAD"], url: "/api/v1/users/:id/corner/images/:imageId/:which", exposeHeadRoute: false,
    onRequest: requireActor, preHandler: cornerGate,
    async handler(req, reply) {
      const rt = cornerFiles(ctx);
      const actor = req.actor!;
      const { which } = req.params;
      const id = req.params.id.toLowerCase(), imageId = req.params.imageId.toLowerCase();
      if (which !== "content" && which !== "thumb") throw new HttpError(404, "Not found");
      const view = await readCorner(ctx, actor, id);
      if (actor.id !== id) {
        const media = view.media;
        if (media?.banner?.id !== imageId && media?.photo?.id !== imageId && !media?.gallery?.some((image) => image.id === imageId)) {
          throw new HttpError(404, "File not found");
        }
      }
      const f = await cornerImageFile(ctx, id, imageId);
      return serveFile(req, reply, rt, f, which, keyOf(actor), req.log);
    },
  });
  app.post<{ Body: { layout: unknown } }>("/api/v1/me/corner/preview",
    { onRequest: requireActor, preValidation: refuseUnknownKeys(["layout"]), preHandler: cornerGate,
      bodyLimit: 6_144, schema: { body: { type: "object", required: ["layout"], properties: { layout: {} } } } },
    async (req) => previewCorner(ctx, req.actor!, req.body.layout));
  app.put<{ Body: { layout: unknown; baseVersion: unknown; proposalId?: unknown } }>("/api/v1/me/corner",
    { onRequest: requireActor, preValidation: refuseUnknownKeys(["layout", "baseVersion", "proposalId"]), preHandler: cornerGate,
      bodyLimit: 6_144, schema: { body: { type: "object", required: ["layout", "baseVersion"], properties: { layout: {}, baseVersion: {}, proposalId: {} } } } },
    async (req) => saveCorner(ctx, req.actor!, req.body.layout, req.body.baseVersion, { ip: req.ip }, req.body.proposalId));
}
