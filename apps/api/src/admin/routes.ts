// What: POST /api/v1/admin/agents/:id/suspend and /unsuspend (PHASE2-SPEC A5b), site admins only.
// Why: the one door to admin/service.ts. Not flagged for agents, so a key is 403 at the auth hook; a person who isn't a
// site admin, or nobody signed in, gets the same 404 an unknown URL gets.
// How to tell it works: admin/suspend.test.ts, admin/admin-gate-m5.test.ts.
// What makes it stale: an admin UI (Phase 3) or a second admin action.
// Outside review 2026-12-02, M5 (2026-12-04): the gate is beta/routes.ts siteAdminGate, as every other admin route's:
// the admin flag is read in onRequest (before the body: a non-admin's malformed body is the same 404, not the body
// parser's 400), the route is marked as needing its caller (a logout while the body is on its way is 401), and the
// flag is read again once the body is in. It was a "signed in at all" check here.
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../core/common.js";
import { siteAdminGate } from "../beta/routes.js";
import { suspendAgent, unsuspendAgent } from "./service.js";

export async function adminPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  // A fresh options object per route: Fastify hooks (app.ts refuseUpgradesOffTheHub) rewrite a route's onRequest.
  const admin = () => ({ onRequest: siteAdminGate(ctx) });
  app.post<{ Params: { id: string } }>("/api/v1/admin/agents/:id/suspend", admin(), async (req) =>
    suspendAgent(ctx, req.actor!, req.params.id, meta(req.ip)),
  );
  app.post<{ Params: { id: string } }>("/api/v1/admin/agents/:id/unsuspend", admin(), async (req) =>
    unsuspendAgent(ctx, req.actor!, req.params.id, meta(req.ip)),
  );
}
