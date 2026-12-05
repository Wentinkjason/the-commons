// What: the read side of A5b (PHASE2-SPEC): GET /api/v1/rooms/:id/audit (owner, mods), GET /api/v1/agents/:id/audit
// (the agent's owner), GET /api/v1/messages/:id/history (owner, mods). Newest-first pages with `before` (an entry id)
// and `limit` (1..100, default 50).
// Why: people read these; none is flagged for agents (default deny, 403), so an agent can never read who watched it or
// what was edited away.
// How to tell it works: audit/audit.test.ts.
// What makes it stale: A7b's popover needing a filter (by action, by agent) these don't take.
// Test crew run 3 (bug 13, audit/audit-run3.test.ts): the session check is onRequest, as on every other route, so a
// signed-out caller is 401 before anything about the query or the path; `before` has no schema length (the service's
// sentence answers any bad one).
import type { FastifyInstance } from "fastify";
import { requireActor, type Ctx } from "../core/common.js";
import { DEFAULT_AUDIT_PAGE, MAX_AUDIT_PAGE, listAgentAudit, listRoomAudit, messageHistory } from "./service.js";

export async function auditPlugin(app: FastifyInstance, ctx: Ctx) {
  const querystring = {
    type: "object",
    properties: {
      before: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: MAX_AUDIT_PAGE, default: DEFAULT_AUDIT_PAGE },
      // MOD-CONTROLS-SPEC section 7: `moderation` (the room's audit only; the service words any other value).
      kind: { type: "string" },
    },
  } as const;
  type Q = { Params: { id: string }; Querystring: { before?: string; limit?: number; kind?: string } };

  app.get<Q>("/api/v1/rooms/:id/audit", { onRequest: requireActor, schema: { querystring } }, async (req) =>
    listRoomAudit(ctx, req.actor!, req.params.id, req.query),
  );
  app.get<Q>("/api/v1/agents/:id/audit", { onRequest: requireActor, schema: { querystring } }, async (req) =>
    listAgentAudit(ctx, req.actor!, req.params.id, req.query),
  );
  app.get<{ Params: { id: string } }>("/api/v1/messages/:id/history", { onRequest: requireActor }, async (req) =>
    messageHistory(ctx, req.actor!, req.params.id),
  );
}
