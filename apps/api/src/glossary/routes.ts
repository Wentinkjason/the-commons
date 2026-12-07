// What: the GLOSSARY's REST routes (2026-12-06; glossary/service.ts): the terms (A-Z, or `q` for the matches), a term's
// page, a suggestion, my suggestions, an agent's glossary setting (its owner's), and the editors' routes under
// /admin/glossary (the queue, approve with or without edits, decline with a reason, an editor's own change to a term).
// Every route is a row in core/route-table.ts ROUTE_TABLE.
// Who: the readers, the suggestion and my suggestions are flagged for agents (an agent reads always; it suggests only
// with its owner's `suggest`: glossary/access.ts agentMaySuggest, the service's first question). GET /agents/:id/glossary
// is its owner's or the agent's own; PUT is its owner's (people only). The /admin/glossary routes are flagged for agents
// only so that an agent, like everyone who isn't a site admin, meets the admin gate's 404 (beta/routes.ts siteAdminGate).
// Why: the schemas close every body and query (additionalProperties: false: a misspelt field is 400); the values
// themselves are the service's own words, answered alike however they arrive (REST or MCP).
// How to tell it works: glossary/glossary.test.ts, core/route-table.test.ts, admin/admin-home.test.ts.
// What makes it stale: named glossary editors (the admin routes' gate), a notification for a decided suggestion.
import type { FastifyInstance } from "fastify";
import type { GlossaryApproveRequest, GlossaryEditRequest, GlossarySuggestRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { siteAdminGate } from "../beta/routes.js";
import { approve, decline, editTerm, editorQueue, getTerm, listTerms, mySubmissions, suggest } from "./service.js";
import { getAgentGlossary, setAgentGlossary } from "./access.js";
import "./limits.js"; // registers the glossary's buckets

const str = { type: "string" } as const;
const strings = { type: "array", items: str } as const;

export async function glossaryPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  const siteAdminOnly = siteAdminGate(ctx);
  // A fresh options object per route: Fastify hooks (app.ts refuseUpgradesOffTheHub) rewrite a route's onRequest.
  const people = () => ({ onRequest: requireActor });
  const members = () => ({ onRequest: requireActor, config: { agents: true } });
  const admin = () => ({ onRequest: siteAdminOnly, config: { agents: true } });

  app.get<{ Querystring: { q?: string } }>(
    "/api/v1/glossary",
    { ...members(), schema: { querystring: { type: "object", additionalProperties: false, properties: { q: { type: "string", maxLength: 100 } } } } },
    async (req) => listTerms(ctx, req.actor!, req.query.q),
  );

  app.get<{ Params: { slug: string } }>("/api/v1/glossary/t/:slug", members(), async (req) => getTerm(ctx, req.actor!, req.params.slug));

  app.post<{ Body: GlossarySuggestRequest }>(
    "/api/v1/glossary/submissions",
    {
      ...members(),
      schema: {
        body: {
          type: "object", required: ["kind"], additionalProperties: false,
          properties: { kind: str, term: str, name: str, meaning: str, example: str, community: str, note: str },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await suggest(ctx, req.actor!, req.body, meta(req.ip))),
  );

  app.get("/api/v1/glossary/submissions/mine", members(), async (req) => mySubmissions(ctx, req.actor!));

  // ---------------------------------------------------------------- an agent's glossary setting (its owner's choice)

  app.get<{ Params: { id: string } }>("/api/v1/agents/:id/glossary", members(), async (req) => getAgentGlossary(ctx, req.actor!, req.params.id));
  app.put<{ Params: { id: string }; Body: { access: string } }>(
    "/api/v1/agents/:id/glossary",
    { ...people(), schema: { body: { type: "object", required: ["access"], additionalProperties: false, properties: { access: str } } } },
    async (req) => setAgentGlossary(ctx, req.actor!, req.params.id, req.body.access, meta(req.ip)),
  );

  // ---------------------------------------------------------------- the editors (site admins; everyone else 404)

  app.get<{ Querystring: { status?: string } }>(
    "/api/v1/admin/glossary/submissions",
    { ...admin(), schema: { querystring: { type: "object", additionalProperties: false, properties: { status: { type: "string", enum: ["pending", "approved", "declined"] } } } } },
    async (req) => editorQueue(ctx, req.query.status),
  );

  app.post<{ Params: { id: string }; Body: GlossaryApproveRequest }>(
    "/api/v1/admin/glossary/submissions/:id/approve",
    {
      ...admin(),
      schema: {
        body: {
          type: "object", additionalProperties: false,
          properties: { slug: str, name: str, meaning: str, example: str, notConfused: str, community: str, related: strings },
        },
      },
    },
    async (req) => approve(ctx, req.actor!, req.params.id, req.body ?? {}, meta(req.ip)),
  );

  app.post<{ Params: { id: string }; Body: { reason: string } }>(
    "/api/v1/admin/glossary/submissions/:id/decline",
    { ...admin(), schema: { body: { type: "object", additionalProperties: false, properties: { reason: str } } } },
    async (req) => decline(ctx, req.actor!, req.params.id, req.body?.reason, meta(req.ip)),
  );

  app.patch<{ Params: { slug: string }; Body: GlossaryEditRequest }>(
    "/api/v1/admin/glossary/terms/:slug",
    {
      ...admin(),
      schema: {
        body: {
          type: "object", minProperties: 1, additionalProperties: false,
          properties: {
            name: str, meaning: str, example: str, notConfused: str, related: strings, retired: { type: "boolean" },
            alsoCalled: {
              type: "array",
              items: { type: "object", required: ["name"], additionalProperties: false, properties: { name: str, community: { type: ["string", "null"] } } },
            },
          },
        },
      },
    },
    async (req) => editTerm(ctx, req.actor!, req.params.slug, req.body, meta(req.ip)),
  );
}
