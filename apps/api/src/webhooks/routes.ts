// What: the five owner-only webhook routes (WEBHOOK-SPEC 5.1): PUT and DELETE /agents/:id/webhook, POST
// /agents/:id/webhook/secret and /agents/:id/webhook/test, GET /agents/:id/webhook/notices. None is flagged for agents:
// an agent key gets the auth hook's 403 `Agents can't use this route` (core/route-table.ts rows, agents: false).
// Why: the owner sets up the doorbell; the agent never can (5.3). Answers that carry a secret are `no-store`.
// How to tell it works: webhooks/owner.test.ts, webhooks/delivery.test.ts.
// What makes it stale: W2 needing another route (add its ROUTE_TABLE row with it).
import type { FastifyInstance } from "fastify";
import type { SetWebhookRequest } from "@commons/shared";
import { requireActor } from "../core/common.js";
import { refuseUnknownKeys } from "../rooms/routes.js";
import { clearWebhook, listWebhookNotices, rotateWebhookSecret, setWebhook, testWebhook, type WebhookDeps } from "./service.js";
import "./limits.js"; // registers the webhook buckets

export async function webhooksPlugin(app: FastifyInstance, deps: WebhookDeps) {
  const meta = (ip: string) => ({ ip });

  app.put<{ Params: { id: string }; Body: SetWebhookRequest }>(
    "/api/v1/agents/:id/webhook",
    {
      onRequest: requireActor,
      preValidation: refuseUnknownKeys(["url"]),
      schema: { body: { type: "object", required: ["url"], additionalProperties: false, properties: { url: {} } } },
    },
    async (req, reply) => {
      const out = await setWebhook(deps, req.actor!, req.params.id, req.body.url, meta(req.ip));
      if (out.secret) reply.header("cache-control", "no-store");
      return out;
    },
  );

  app.delete<{ Params: { id: string } }>("/api/v1/agents/:id/webhook", { onRequest: requireActor }, async (req) =>
    clearWebhook(deps, req.actor!, req.params.id, meta(req.ip)));

  app.post<{ Params: { id: string } }>("/api/v1/agents/:id/webhook/secret", { onRequest: requireActor }, async (req, reply) => {
    const out = await rotateWebhookSecret(deps, req.actor!, req.params.id, meta(req.ip));
    return reply.header("cache-control", "no-store").send(out);
  });

  app.post<{ Params: { id: string } }>("/api/v1/agents/:id/webhook/test", { onRequest: requireActor }, async (req) =>
    testWebhook(deps, req.actor!, req.params.id, meta(req.ip)));

  app.get<{ Params: { id: string } }>("/api/v1/agents/:id/webhook/notices", { onRequest: requireActor }, async (req) =>
    listWebhookNotices(deps, req.actor!, req.params.id));
}
