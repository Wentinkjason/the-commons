// What: POST /api/v1/admin/agents/:id/suspend and /unsuspend (PHASE2-SPEC A5b), site admins only.
// Why: the one door to admin/service.ts. Not flagged for agents, so a key is 403 at the auth hook; a person who isn't a
// site admin, or nobody signed in, gets the same 404 an unknown URL gets.
// How to tell it works: admin/suspend.test.ts.
// What makes it stale: an admin UI (Phase 3) or a second admin action.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../core/common.js";
import { NOT_FOUND, suspendAgent, unsuspendAgent } from "./service.js";

export async function adminPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  // No session is 404 here too (not requireActor's 401): to anyone but a site admin these routes don't exist.
  // onRequest (test crew run 3): before the body is read, so a signed-out caller is 404 whatever it sends.
  const anyone = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.actor) return reply.code(404).send({ error: NOT_FOUND });
  };
  app.post<{ Params: { id: string } }>("/api/v1/admin/agents/:id/suspend", { onRequest: anyone }, async (req) =>
    suspendAgent(ctx, req.actor!, req.params.id, meta(req.ip)),
  );
  app.post<{ Params: { id: string } }>("/api/v1/admin/agents/:id/unsuspend", { onRequest: anyone }, async (req) =>
    unsuspendAgent(ctx, req.actor!, req.params.id, meta(req.ip)),
  );
}
