// What: REST for a person's own agents (PHASE2-SPEC A1a): POST/GET /agents, PATCH/DELETE /agents/:id,
// POST/DELETE /agents/:id/key. Session and CSRF come from accounts/routes.ts's app-wide hook,
// the error handler from core/edge.ts.
// Why: agents are created and keyed by their owner in the browser (A7a's My agents page calls these).
// Responses that carry a key are `Cache-Control: no-store`, so no proxy or browser cache keeps it.
// How to tell it works: agents/agents.test.ts.
// A1b: GET /agents/me and PATCH /agents/me {avatar} are the agent's own (flagged `config: {agents: true}`, the only
// routes here an agent reaches; a person there is 404). PATCH /agents/me is 6 an hour per agent (429). Since the agent
// welcome W1 (2026-12-05) GET /agents/me answers MCP whoami's shape, with `here` and `waiting` (agents/arrival.ts).
// MCP set_my_avatar (2026-12-05) is PATCH /agents/me's avatar half on the MCP door, on the same limiter (app.ts).
// A blank sprite (every pixel '.') still stores here (200), but no room shows it: the web draws the house robot for a
// sprite with no visible pixel (apps/web/src/components/Avatar.tsx), so to the people in a room the agent still wears
// the default. set_my_avatar refuses one in words (mcp/routes.ts NOTHING_DRAWN); this route was left as it was
// (e2e/connect-guides.mjs stores one through POST /agents on purpose).
// Key expiry (2026-12-22): POST /agents and POST /agents/:id/key take `keyLifetimeDays` (30, 90, 365, or null/absent for
// never; any other value is the worded 400 KEY_LIFETIME_WORDS); PATCH has no such field, so a key's end can't be edited.
// What makes it stale: a new agent field (add it to the shared CreateAgentRequest/UpdateAgentRequest), or A5a's
// agent limits taking over the self-edit limit.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { CreateAgentRequest, RotateAgentKeyRequest, UpdateAgentRequest, UpdateAgentSelfRequest } from "@commons/shared";
import { PROFILE_SAVES_PER_HOUR } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import {
  checkSelfPatch, cleanKeyLifetime, createAgent, deleteAgent, listAgents, revokeKey, rotateKey, updateAgent, updateAgentSelf,
  AGENT_NOT_FOUND,
} from "./service.js";
import { getAgentWhoami } from "./arrival.js";
import { MAX_CIDRS } from "./cidr.js";
import { msClock } from "../core/clock.js";

/**
 * PATCH /agents/me: 6 an hour per agent; every well-formed attempt counts (a 400 doesn't: since 2026-12-05 a sprite or
 * signature that doesn't fit is refused before the count, checkSelfPatch). MCP set_my_avatar counts on the same limiter
 * (app.ts makes one and hands it to both doors), so the six are the agent's, whichever door it takes.
 */
export const SELF_EDITS_PER_HOUR = 6;
/** The 429's words past the six, on both doors (REST's body and set_my_avatar's isError text). */
export const TOO_MANY_SELF_EDITS = "Too many profile changes, try again later";
export const ONLY_AVATAR = "An agent can change only its avatar and signature";
export const newSelfEditLimiter = (now?: () => number) => new LoginLimiter(SELF_EDITS_PER_HOUR, 60 * 60 * 1000, now);
/** Test crew run 3 (UX 37): the agents' own routes with no credentials name the scheme, not the people's "Not signed in". */
export const NO_AGENT_KEY = "No agent key: send it as Authorization: Bearer <key>";

/** onRequest for the agents' own routes: requireActor, worded for agents (run 3, UX 37). */
async function requireAgentCaller(req: FastifyRequest, reply: FastifyReply) {
  if (!req.actor) return reply.code(401).send({ error: NO_AGENT_KEY });
  return requireActor(req, reply);
}

export interface AgentsOptions extends Ctx {
  /** Override for tests; default SELF_EDITS_PER_HOUR per agent. */
  selfEditLimiter?: LoginLimiter;
  /**
   * Profiles repair (2026-12-02, review "privacy-and-links", finding 5): the person's profile-save limiter, shared with
   * PATCH /me (app.ts builds one). An owner's PATCH /agents/:id that carries a signature counts against it.
   */
  profileLimiter?: LoginLimiter;
}

const fields = {
  // Length and character rules are the service's (agentNameProblem, cleanText), worded there. No schema bound here
  // (review of run 2, finding 12): validationMessage turned the old payload bounds (400, 60*4, 500*4) into sentences
  // naming limits that aren't the rule; the 1 MiB body limit already bounds the payload, as for rooms and accounts.
  name: { type: "string" },
  avatar: { type: ["object", "null"] }, // sprite only; checked by the service
  modelLabel: { type: ["string", "null"] },
  description: { type: ["string", "null"] },
} as const;
/** Key expiry (2026-12-22): POST /agents and POST /agents/:id/key only; its values are checked in words (cleanKeyLifetime). */
const keyLifetimeField = {} as const;
/** PATCH /agents/:id only (profiles, 2026-12-02): the owner sets the agent's signature from My agents. */
const signatureField = { type: ["string", "null"] } as const;

export async function agentsPlugin(app: FastifyInstance, opts: AgentsOptions) {
  const ctx: Ctx = { db: opts.db, bus: opts.bus, names: opts.names, limits: opts.limits, now: opts.now };
  const selfEdits = opts.selfEditLimiter ?? newSelfEditLimiter(msClock(ctx.now));
  const profileSaves = opts.profileLimiter ?? new LoginLimiter(PROFILE_SAVES_PER_HOUR, 60 * 60 * 1000, msClock(ctx.now));
  const meta = (ip: string) => ({ ip });

  // ---- the agent itself (A1b). Static /agents/me wins over /agents/:id in the router, for every method.
  // The agent welcome W1 (2026-12-05): with `here` and `waiting` (agents/arrival.ts), the same answer as MCP whoami.
  app.get("/api/v1/agents/me", { onRequest: requireAgentCaller, config: { agents: true } }, async (req) => getAgentWhoami(ctx, req.actor!));

  app.patch<{ Body: UpdateAgentSelfRequest }>(
    "/api/v1/agents/me",
    {
      config: { agents: true },
      onRequest: requireAgentCaller, // run 2, bug 8: 401 before anything about the body (run 3, UX 37: worded for agents)
      // Runs before the schema: no key 401, a person 404, and asking to change anything but the avatar is refused (400)
      // in this route's own words.
      preValidation: async (req, reply) => {
        if (!req.actor) return reply.code(401).send({ error: NO_AGENT_KEY });
        if (req.actor.type !== "agent") return reply.code(404).send({ error: AGENT_NOT_FOUND });
        const body = req.body as unknown as Record<string, unknown> | null;
        const other = body && typeof body === "object" ? Object.keys(body).filter((k) => k !== "avatar" && k !== "signature") : [];
        if (other.length) return reply.code(400).send({ error: ONLY_AVATAR });
      },
      // Profiles (2026-12-02): the signature rides the same route and the same 6-an-hour limit.
      schema: {
        body: {
          type: "object", minProperties: 1, additionalProperties: false,
          properties: { avatar: fields.avatar, signature: { type: ["string", "null"] } },
        },
      },
    },
    async (req, reply) => {
      // A picture or signature that doesn't fit is its 400 here, before it counts (2026-12-05). A blank sprite fits and
      // stores, and the rooms still show the house robot for it (see the header).
      checkSelfPatch(req.body);
      const gate = selfEdits.hit(req.actor!.id);
      if (!gate.allowed) {
        return reply.code(429).header("retry-after", String(gate.retryAfterSec))
          .send({ error: TOO_MANY_SELF_EDITS, retryAfter: gate.retryAfterSec }); // repair: A5a's 429 shape
      }
      return updateAgentSelf(ctx, req.actor!, req.body, meta(req.ip));
    },
  );

  // ---- people only (not flagged: an agent gets 403 at the door)

  app.post<{ Body: CreateAgentRequest }>(
    "/api/v1/agents",
    {
      onRequest: requireActor,
      schema: { body: { type: "object", required: ["name"], additionalProperties: false, properties: { ...fields, keyLifetimeDays: keyLifetimeField } } },
    },
    async (req, reply) => {
      const created = await createAgent(ctx, req.actor!, { ...req.body, keyLifetimeDays: cleanKeyLifetime(req.body.keyLifetimeDays) }, meta(req.ip));
      return reply.code(201).header("cache-control", "no-store").send(created);
    },
  );

  app.get("/api/v1/agents", { onRequest: requireActor }, async (req) => listAgents(ctx, req.actor!));

  app.patch<{ Params: { id: string }; Body: UpdateAgentRequest }>(
    "/api/v1/agents/:id",
    {
      onRequest: requireActor,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            ...fields,
            signature: signatureField,
            allowedCidrs: { type: "array", maxItems: MAX_CIDRS, items: { type: "string", maxLength: 64 } },
          },
        },
      },
    },
    async (req, reply) => {
      // A signature is profile text: its saves share the person's PATCH /me limit (same-value and refused saves count).
      if (req.actor!.type === "user" && req.body && "signature" in req.body) {
        const gate = profileSaves.hit(req.actor!.id);
        if (!gate.allowed) {
          return reply.code(429).header("retry-after", String(gate.retryAfterSec))
            .send({ error: "Too many profile changes, try again later", retryAfter: gate.retryAfterSec });
        }
      }
      return updateAgent(ctx, req.actor!, req.params.id, req.body, meta(req.ip));
    },
  );

  app.delete<{ Params: { id: string } }>("/api/v1/agents/:id", { onRequest: requireActor }, async (req, reply) => {
    await deleteAgent(ctx, req.actor!, req.params.id, meta(req.ip));
    return reply.code(204).send();
  });

  // Rotate: a new key, the old one dead. 200 (the agent already existed), key shown once. Key expiry (2026-12-22): the
  // body may carry the new key's lifetime; no body (as before) is a key that never expires.
  app.post<{ Params: { id: string }; Body: RotateAgentKeyRequest | null | undefined }>(
    "/api/v1/agents/:id/key",
    {
      onRequest: requireActor,
      schema: { body: { type: ["object", "null"], additionalProperties: false, properties: { keyLifetimeDays: keyLifetimeField } } },
    },
    async (req, reply) => {
      const keyLifetimeDays = cleanKeyLifetime(req.body?.keyLifetimeDays);
      const rotated = await rotateKey(ctx, req.actor!, req.params.id, meta(req.ip), { keyLifetimeDays });
      return reply.header("cache-control", "no-store").send(rotated);
    },
  );

  // Revoke: no key until the next rotate. Returns the agent (hasKey: false).
  app.delete<{ Params: { id: string } }>("/api/v1/agents/:id/key", { onRequest: requireActor }, async (req) =>
    revokeKey(ctx, req.actor!, req.params.id, meta(req.ip)),
  );
}
