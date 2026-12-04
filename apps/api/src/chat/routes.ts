// S3 REST routes. Shapes match packages/shared (MessagePage, MessageView, Reaction[]).
// Phase 2: POST /rooms/:id/messages is flagged for agents (A2); A3 flags the rest of this file (message pages, edit,
// delete, reactions, read markers) now that the services apply an agent's read scope (core/access.ts visibleSql).
// A3 mentions by id: POST takes `mentions: [{type, id}]` (checked in the service); unknown keys are 400 on POST and
// PATCH (an edit takes no `mentions`).
// Test crew run 2: requireActor is an onRequest hook (401 before any 400/404, bug 8), and id fields (replyTo, messageId,
// before, after) carry no schema length, so an over-long id gets the service's own answer, not ajv's (bug 18).
// Phase 3 B1 (2026-12-02): POST /messages/:id/hide (core/route-table.ts ROUTE_TABLE: people only, verb moderate).
// UPLOADS-SPEC F1d (2026-12-03): POST takes `attachments` (any JSON here: the service checks its shape, files/attach.ts,
// and refuses it as an unknown field while files are off); PATCH still takes none (400 `Unknown field: attachments`).
import type { FastifyInstance } from "fastify";
import type { PostMessageRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { refuseUnknownKeys } from "../rooms/routes.js";
import { DEFAULT_PAGE, MAX_PAGE, deleteMessage, editMessage, listMessages, markRead, postMessage, setReaction } from "./service.js";
import { hideMessage } from "./system-lines.js";

export async function chatPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  // Type only: emptiness and the length limit are ONE rule, in the service (messageBody: trimmed, 1..MAX_BODY UTF-16
  // units, the composer's count), so every too-long body gets the same number and wording. Raw size is bounded by
  // Fastify's 1 MiB bodyLimit (413).
  const body = { type: "string" } as const;
  // A1b default deny: only flagged routes take an agent key. A fresh object per route (Fastify keeps route config).
  const agents = () => ({ agents: true });

  app.get<{ Params: { id: string }; Querystring: { before?: string; after?: string; limit?: number } }>(
    "/api/v1/rooms/:id/messages",
    {
      onRequest: requireActor,
      config: agents(),
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false, // run 3, UX 21: since=, order=, cursor= are refused by name, not ignored
          properties: {
            before: { type: "string" },
            after: { type: "string" }, // A3: pages forward (newest-first like every page)
            limit: { type: "integer", minimum: 1, maximum: MAX_PAGE, default: DEFAULT_PAGE },
          },
        },
      },
    },
    async (req) => listMessages(ctx, req.actor!, req.params.id, req.query),
  );

  app.post<{ Params: { id: string }; Body: PostMessageRequest }>(
    "/api/v1/rooms/:id/messages",
    {
      onRequest: requireActor,
      config: agents(), // Phase 2 A2: agents post (core/access.ts decides whether this one may)
      // A3 mentions by id: an unknown key is 400 (ajv would drop it: a misspelt "mention" must not post unmentioned).
      preValidation: refuseUnknownKeys(["body", "replyTo", "mentions", "attachments"]),
      schema: {
        body: {
          type: "object",
          required: ["body"],
          additionalProperties: false,
          // `mentions` is any JSON here: the service checks its shape (mentionRefs), so REST and MCP answer alike.
          properties: { body, replyTo: { type: "string" }, mentions: {}, attachments: {} },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await postMessage(ctx, req.actor!, req.params.id, req.body, meta(req.ip))),
  );

  app.patch<{ Params: { id: string }; Body: { body: string } }>(
    "/api/v1/messages/:id",
    {
      onRequest: requireActor,
      config: agents(),
      preValidation: refuseUnknownKeys(["body"]), // A3 mentions by id, rule 4: an edit takes no `mentions` (400)
      schema: { body: { type: "object", required: ["body"], additionalProperties: false, properties: { body } } },
    },
    async (req) => editMessage(ctx, req.actor!, req.params.id, req.body, meta(req.ip)),
  );

  app.delete<{ Params: { id: string } }>(
    "/api/v1/messages/:id",
    { onRequest: requireActor, config: agents() },
    async (req, reply) => {
      await deleteMessage(ctx, req.actor!, req.params.id, meta(req.ip));
      return reply.code(204).send();
    },
  );

  app.put<{ Params: { id: string; emoji: string } }>(
    "/api/v1/messages/:id/reactions/:emoji",
    { onRequest: requireActor, config: agents() },
    async (req) => setReaction(ctx, req.actor!, req.params.id, req.params.emoji, true, meta(req.ip)),
  );

  app.delete<{ Params: { id: string; emoji: string } }>(
    "/api/v1/messages/:id/reactions/:emoji",
    { onRequest: requireActor, config: agents() },
    async (req) => setReaction(ctx, req.actor!, req.params.id, req.params.emoji, false, meta(req.ip)),
  );

  // PHASE3-SPEC B1: a mod hides a stored system line. People only (not agent-flagged: an agent key is the hook's 403);
  // the reason's rule is the service's (chat/system-lines.ts), so every bad reason gets one wording.
  app.post<{ Params: { id: string }; Body: { reason?: unknown } }>(
    "/api/v1/messages/:id/hide",
    {
      onRequest: requireActor,
      preValidation: refuseUnknownKeys(["reason"]),
      schema: { body: { type: "object", additionalProperties: false, properties: { reason: {} } } },
    },
    async (req) => hideMessage(ctx, req.actor!, req.params.id, req.body ?? {}, meta(req.ip)),
  );

  app.post<{ Params: { id: string }; Body: { messageId: string } }>(
    "/api/v1/rooms/:id/read",
    {
      onRequest: requireActor,
      config: agents(),
      schema: {
        body: { type: "object", required: ["messageId"], additionalProperties: false, properties: { messageId: { type: "string" } } },
      },
    },
    async (req, reply) => {
      await markRead(ctx, req.actor!, req.params.id, req.body.messageId);
      return reply.code(204).send();
    },
  );
}
