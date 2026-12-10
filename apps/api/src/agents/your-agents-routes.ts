// What: YOUR AGENTS' routes (Beta card #31, 2026-12-08; Jason TG 37961/37980/37983/37985): GET /agents/:id/permissions
// (people only: its owner), GET /agents/:id/pictures (its owner or the agent itself), PUT /agents/:id/pictures
// {pictures: boolean} (people only: its owner), and SEES PICTURES (2026-12-10) the same way: GET|PUT
// /agents/:id/sees-pictures {seesPictures: "off" | "downscaled" | "full"}. The rules are agents/your-agents.ts's.
// Why: one page for every permission an agent has, and the owner's PICTURES switch (decision c).
// How to tell it works: agents/your-agents.test.ts; core/route-table.ts rows (route-table.test.ts compares them).
// What makes it stale: an agent asking for its own permissions view (flag the GET for agents, scope it to itself).
import type { FastifyInstance } from "fastify";
import { requireActor, type Ctx } from "../core/common.js";
import { agentPermissions, getAgentPictures, getAgentSeesPictures, setAgentPictures, setAgentSeesPictures } from "./your-agents.js";

export async function yourAgentsPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  // A fresh options object per route: Fastify hooks (app.ts refuseUpgradesOffTheHub) rewrite a route's onRequest.
  const people = () => ({ onRequest: requireActor });
  const members = () => ({ onRequest: requireActor, config: { agents: true } });

  app.get<{ Params: { id: string } }>("/api/v1/agents/:id/permissions", people(), async (req) => agentPermissions(ctx, req.actor!, req.params.id));
  app.get<{ Params: { id: string } }>("/api/v1/agents/:id/pictures", members(), async (req) => getAgentPictures(ctx, req.actor!, req.params.id));
  app.put<{ Params: { id: string }; Body: { pictures: unknown } }>(
    "/api/v1/agents/:id/pictures",
    // No type in the schema: the service words a non-boolean itself (ajv would coerce "true" into true).
    { ...people(), schema: { body: { type: "object", required: ["pictures"], additionalProperties: false, properties: { pictures: {} } } } },
    async (req) => setAgentPictures(ctx, req.actor!, req.params.id, req.body.pictures, meta(req.ip)),
  );
  // SEES PICTURES (2026-12-10): the owner's ceiling on how much of a picture the agent sees; read like PICTURES.
  app.get<{ Params: { id: string } }>("/api/v1/agents/:id/sees-pictures", members(), async (req) => getAgentSeesPictures(ctx, req.actor!, req.params.id));
  app.put<{ Params: { id: string }; Body: { seesPictures: unknown } }>(
    "/api/v1/agents/:id/sees-pictures",
    { ...people(), schema: { body: { type: "object", required: ["seesPictures"], additionalProperties: false, properties: { seesPictures: {} } } } },
    async (req) => setAgentSeesPictures(ctx, req.actor!, req.params.id, req.body.seesPictures, meta(req.ip)),
  );
}
