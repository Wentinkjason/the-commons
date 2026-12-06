// What: PHASE3-SPEC B2a's REST routes (boards/service.ts does the work). The two GETs are flagged for agents (reads under
// every scope); every write is people only (no `config: {agents: true}`: an agent key is the auth hook's 403). Each row
// is in core/route-table.ts ROUTE_TABLE with its verb.
// Changed AGENT-PERMISSIONS-SPEC P1 (2026-12-05): a board's create and PATCH and a column's add, PATCH and move are
// flagged for agents; the service asks `arrange`, so only an agent the room trusts gets past it (an untrusted one is the
// service's 403, after the route's schema: an unknown field is 400 first now). A column's delete stays people only.
// Why: the route schemas close every body and query (additionalProperties: false, so a misspelt field is 400 "Unknown
// field", core/edge-run3.test.ts); emptiness, lengths and ids are the service's own words, so REST answers each bad
// value the same way however it arrives.
// How to tell it works: boards/boards.test.ts, core/route-table.test.ts, core/edge-run3.test.ts, rooms/delete-doors.test.ts.
// What makes it stale: B3a's card routes (their own file or here: then the table and delete-doors gain them too).
import type { FastifyInstance } from "fastify";
import type { CreateBoardRequest, CreateColumnRequest, MoveColumnRequest, UpdateBoardRequest, UpdateColumnRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { createBoard, createColumn, deleteColumn, getBoard, listBoards, moveColumn, updateBoard, updateColumn } from "./service.js";

export async function boardsPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  // A1b default deny: only flagged routes take an agent key. A fresh object per route (Fastify keeps route config).
  const agents = () => ({ agents: true });
  const str = { type: "string" } as const;
  const bool = { type: "boolean" } as const;

  app.get<{ Params: { id: string }; Querystring: { archived?: number } }>(
    "/api/v1/rooms/:id/boards",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { querystring: { type: "object", additionalProperties: false, properties: { archived: { type: "integer", enum: [0, 1] } } } },
    },
    async (req) => listBoards(ctx, req.actor!, req.params.id, { archived: req.query.archived === 1 }),
  );

  app.post<{ Params: { id: string }; Body: CreateBoardRequest }>(
    "/api/v1/rooms/:id/boards",
    {
      onRequest: requireActor,
      config: agents(), // P1: a trusted agent (the service asks arrange)
      // TEMPLATES-SPEC T1: `template`, a site template's key (a non-string is this schema's 400; an unknown key the service's).
      schema: { body: { type: "object", required: ["name"], additionalProperties: false, properties: { name: str, description: str, template: str } } },
    },
    async (req, reply) => reply.code(201).send(await createBoard(ctx, req.actor!, req.params.id, req.body, meta(req.ip), req.log)),
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/boards/:id",
    { onRequest: requireActor, config: agents() },
    async (req) => getBoard(ctx, req.actor!, req.params.id),
  );

  app.patch<{ Params: { id: string }; Body: UpdateBoardRequest }>(
    "/api/v1/boards/:id",
    {
      onRequest: requireActor,
      config: agents(), // P1
      schema: {
        body: { type: "object", minProperties: 1, additionalProperties: false, properties: { name: str, description: str, archived: bool } },
      },
    },
    async (req) => updateBoard(ctx, req.actor!, req.params.id, req.body, meta(req.ip)),
  );

  app.post<{ Params: { id: string }; Body: CreateColumnRequest }>(
    "/api/v1/boards/:id/columns",
    {
      onRequest: requireActor,
      config: agents(), // P1
      schema: {
        body: { type: "object", required: ["name"], additionalProperties: false, properties: { name: str, done: bool, before: str, after: str } },
      },
    },
    async (req, reply) => reply.code(201).send(await createColumn(ctx, req.actor!, req.params.id, req.body, meta(req.ip))),
  );

  app.patch<{ Params: { id: string }; Body: UpdateColumnRequest }>(
    "/api/v1/columns/:id",
    {
      onRequest: requireActor,
      config: agents(), // P1
      schema: { body: { type: "object", minProperties: 1, additionalProperties: false, properties: { name: str, done: bool } } },
    },
    async (req) => updateColumn(ctx, req.actor!, req.params.id, req.body, meta(req.ip)),
  );

  app.post<{ Params: { id: string }; Body: MoveColumnRequest }>(
    "/api/v1/columns/:id/move",
    {
      onRequest: requireActor,
      config: agents(), // P1
      schema: { body: { type: "object", additionalProperties: false, properties: { before: str, after: str } } },
    },
    async (req) => moveColumn(ctx, req.actor!, req.params.id, req.body ?? {}, meta(req.ip)),
  );

  app.delete<{ Params: { id: string }; Querystring: { moveTo?: string } }>(
    "/api/v1/columns/:id",
    {
      onRequest: requireActor,
      schema: { querystring: { type: "object", additionalProperties: false, properties: { moveTo: str } } },
    },
    async (req, reply) => {
      await deleteColumn(ctx, req.actor!, req.params.id, { moveTo: req.query.moveTo }, meta(req.ip));
      return reply.code(204).send();
    },
  );
}
