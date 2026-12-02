// S3 REST routes. Shapes match packages/shared (MessagePage, MessageView, Reaction[]).
import type { FastifyInstance } from "fastify";
import type { PostMessageRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { DEFAULT_PAGE, MAX_PAGE, deleteMessage, editMessage, listMessages, markRead, postMessage, setReaction } from "./service.js";

export async function chatPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  // Type only: emptiness and the length limit are ONE rule, in the service (messageBody: trimmed, 1..MAX_BODY UTF-16
  // units, the composer's count), so every too-long body gets the same number and wording. Raw size is bounded by
  // Fastify's 1 MiB bodyLimit (413).
  const body = { type: "string" } as const;

  app.get<{ Params: { id: string }; Querystring: { before?: string; limit?: number } }>(
    "/api/v1/rooms/:id/messages",
    {
      preHandler: requireActor,
      schema: {
        querystring: {
          type: "object",
          properties: {
            before: { type: "string", maxLength: 64 },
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
      preHandler: requireActor,
      schema: {
        body: {
          type: "object",
          required: ["body"],
          additionalProperties: false,
          properties: { body, replyTo: { type: "string", maxLength: 64 } },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await postMessage(ctx, req.actor!, req.params.id, req.body, meta(req.ip))),
  );

  app.patch<{ Params: { id: string }; Body: { body: string } }>(
    "/api/v1/messages/:id",
    {
      preHandler: requireActor,
      schema: { body: { type: "object", required: ["body"], additionalProperties: false, properties: { body } } },
    },
    async (req) => editMessage(ctx, req.actor!, req.params.id, req.body, meta(req.ip)),
  );

  app.delete<{ Params: { id: string } }>("/api/v1/messages/:id", { preHandler: requireActor }, async (req, reply) => {
    await deleteMessage(ctx, req.actor!, req.params.id, meta(req.ip));
    return reply.code(204).send();
  });

  app.put<{ Params: { id: string; emoji: string } }>(
    "/api/v1/messages/:id/reactions/:emoji",
    { preHandler: requireActor },
    async (req) => setReaction(ctx, req.actor!, req.params.id, req.params.emoji, true, meta(req.ip)),
  );

  app.delete<{ Params: { id: string; emoji: string } }>(
    "/api/v1/messages/:id/reactions/:emoji",
    { preHandler: requireActor },
    async (req) => setReaction(ctx, req.actor!, req.params.id, req.params.emoji, false, meta(req.ip)),
  );

  app.post<{ Params: { id: string }; Body: { messageId: string } }>(
    "/api/v1/rooms/:id/read",
    {
      preHandler: requireActor,
      schema: {
        body: { type: "object", required: ["messageId"], additionalProperties: false, properties: { messageId: { type: "string", maxLength: 64 } } },
      },
    },
    async (req, reply) => {
      await markRead(ctx, req.actor!, req.params.id, req.body.messageId);
      return reply.code(204).send();
    },
  );
}
