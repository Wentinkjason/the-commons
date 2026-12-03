// What: GET /api/v1/users/:id/profile and GET /api/v1/agents/:id/profile (profiles/service.ts has the rule).
// Why: a page per person and per agent (PHASE1-SPEC "Profiles and signatures", 2026-12-02). Both are reads: no audit row.
// Flagged for agents, who read only the people and agents they share a room with, their owner and themselves.
// Rate limit (repair 2026-12-02, review "privacy-and-links", finding 1): PROFILE_READS_PER_MINUTE page reads per caller
// (person or agent key, both routes together), then one 429 whatever the id asked for, so nobody can sample one id's
// answer hundreds of times a minute to time it. An agent key's calls also count against A5a's 300 a minute.
// How to tell it works: profiles/profiles.test.ts ("profile reads are rate-limited"). Stale when: a profile gets a write
// of its own (it lives in PATCH /me, PATCH /agents/:id and PATCH /agents/me today).
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireActor, type Ctx } from "../core/common.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { msClock } from "../core/clock.js";
import { agentProfile, personProfile } from "./service.js";

export const PROFILE_READS_PER_MINUTE = 120;
export const PROFILE_READS_LIMITED = "Too many profile reads, try again later";

export interface ProfilesOptions extends Ctx {
  /** Override for tests; default PROFILE_READS_PER_MINUTE per caller. */
  readLimiter?: LoginLimiter;
}

export async function profilesPlugin(app: FastifyInstance, opts: ProfilesOptions) {
  const ctx: Ctx = { db: opts.db, bus: opts.bus, names: opts.names, limits: opts.limits, now: opts.now };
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
}
