// What: the personal block's routes (owner decision 2026-12-04 item 7): GET /api/v1/blocks, PUT and DELETE
// /api/v1/blocks/:userId. People only: none is flagged for agents (a key gets the auth hook's 403 "Agents can't use this
// route"); the rules are blocks/service.ts's. Session and CSRF hooks are app-wide (accounts/routes.ts).
// How to tell it works: blocks/blocks.test.ts. What makes it stale: an agent acting for its owner here (FRIENDS-SPEC
// question 6 would flag the routes).
import type { FastifyInstance } from "fastify";
import { requireActor, type Ctx } from "../core/common.js";
import { blockPerson, listBlocks, unblockPerson } from "./service.js";

export async function blocksPlugin(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/v1/blocks", { onRequest: requireActor }, async (req) => listBlocks(ctx, req.actor!));
  app.put<{ Params: { userId: string } }>("/api/v1/blocks/:userId", { onRequest: requireActor }, async (req, reply) => {
    await blockPerson(ctx, req.actor!, req.params.userId, { ip: req.ip });
    return reply.code(204).send();
  });
  app.delete<{ Params: { userId: string } }>("/api/v1/blocks/:userId", { onRequest: requireActor }, async (req, reply) => {
    await unblockPerson(ctx, req.actor!, req.params.userId, { ip: req.ip });
    return reply.code(204).send();
  });
}
