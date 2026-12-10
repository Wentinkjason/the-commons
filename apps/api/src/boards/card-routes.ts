// What: PHASE3-SPEC B3a's REST routes for cards (boards/cards.ts does the work). Every card route but the history is
// flagged for agents (`config: {agents: true}`): they read under their scope and, with the `work` permission, create,
// edit, archive and restore. GET /cards/:id/history is people only (the room owner and mods read it; an agent key is the
// auth hook's 403). Each row is in core/route-table.ts ROUTE_TABLE with its verb.
// Why: the route schemas close every body and query (additionalProperties: false: a misspelt field is 400 "Unknown
// field", core/edge-run3.test.ts); emptiness, lengths and ids are the service's own words, so a bad value is answered the
// same however it arrives. Paging numbers are integers in range here, so the service never sees a junk cursor.
// How to tell it works: boards/cards.test.ts, core/route-table.test.ts, core/edge-run3.test.ts, rooms/delete-doors.test.ts.
// B4a (2026-12-03): POST /cards/:id/move {columnId, before?, after?}, agent-flagged like the other card writes; its
// body is closed too (boards/card-moves.test.ts).
// B5 (2026-12-03, boards/assignees.ts): PUT and DELETE /cards/:id/assignees/:type/:memberId (no body: the assignee
// is the URL's type and id) and GET /cards/mine[?roomId=], all agent-flagged: an agent assigns and removes only itself
// and lists its own cards (boards/assignees.test.ts).
// B6 (2026-12-03, boards/comments.ts): GET and POST /cards/:id/comments, PATCH and DELETE /card-comments/:id, all
// agent-flagged (an agent lists, posts, edits its own and deletes its own), and GET /card-comments/:id/history, people
// only like the card's. `mentions` is any JSON here: the service checks its shape in chat's words, so REST and (X1) MCP
// answer alike; a misspelt key is 400 "Unknown field" (boards/comments.test.ts).
// What makes it stale: a new card route.
import type { FastifyInstance } from "fastify";
import type { CreateCardRequest, CreateCommentRequest, MoveCardRequest, UpdateCardRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { archiveCard, cardActivity, cardHistory, createCard, getCard, listCards, moveCard, PAGE_MAX, restoreCard, updateCard } from "./cards.js";
import { assignCard, myCards, unassignCard } from "./assignees.js";
import { commentHistory, createComment, deleteComment, editComment, listComments } from "./comments.js";

export async function cardsPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  // A1b default deny: only flagged routes take an agent key. A fresh object per route (Fastify keeps route config).
  const agents = () => ({ agents: true });
  const str = { type: "string" } as const;
  const limit = { type: "integer", minimum: 1, maximum: PAGE_MAX } as const;
  // Ceilings on purpose: cards.number is int4 and card_events.id is bigint, and a cursor past either reached Postgres
  // and came back as a 500 (review 2026-12-03). Past the ceiling is a 400 like any other bad paging value.
  const beforeNumber = { type: "integer", minimum: 1, maximum: 2147483647 } as const;
  const beforeEvent = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;
  // card_comments.seq is bigint, read as a number: the same ceiling.
  const beforeSeq = beforeEvent;

  app.post<{ Params: { id: string }; Body: CreateCardRequest }>(
    "/api/v1/boards/:id/cards",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { body: { type: "object", required: ["title"], additionalProperties: false, properties: { title: str, body: str, columnId: str } } },
    },
    async (req, reply) => reply.code(201).send(await createCard(ctx, req.actor!, req.params.id, req.body, meta(req.ip), req.log)),
  );

  app.get<{ Params: { id: string }; Querystring: { archived?: number; before?: number; limit?: number } }>(
    "/api/v1/boards/:id/cards",
    {
      onRequest: requireActor,
      config: agents(),
      schema: {
        querystring: {
          type: "object", additionalProperties: false, properties: { archived: { type: "integer", enum: [0, 1] }, before: beforeNumber, limit },
        },
      },
    },
    async (req) => listCards(ctx, req.actor!, req.params.id, { archived: req.query.archived === 1, before: req.query.before, limit: req.query.limit }),
  );

  // B5: the cards assigned to the caller. A fixed path beside /cards/:id: the router takes the fixed one first.
  app.get<{ Querystring: { roomId?: string } }>(
    "/api/v1/cards/mine",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { querystring: { type: "object", additionalProperties: false, properties: { roomId: str } } },
    },
    async (req) => myCards(ctx, req.actor!, { roomId: req.query.roomId }),
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/cards/:id",
    { onRequest: requireActor, config: agents() },
    async (req) => getCard(ctx, req.actor!, req.params.id),
  );

  // B5: assign and unassign. The assignee is the URL's (type, id), never anything typed into a body.
  app.put<{ Params: { id: string; type: string; memberId: string } }>(
    "/api/v1/cards/:id/assignees/:type/:memberId",
    { onRequest: requireActor, config: agents() },
    async (req) => assignCard(ctx, req.actor!, req.params.id, req.params.type, req.params.memberId, meta(req.ip), req.log),
  );

  app.delete<{ Params: { id: string; type: string; memberId: string } }>(
    "/api/v1/cards/:id/assignees/:type/:memberId",
    { onRequest: requireActor, config: agents() },
    async (req) => unassignCard(ctx, req.actor!, req.params.id, req.params.type, req.params.memberId, meta(req.ip)),
  );

  app.patch<{ Params: { id: string }; Body: UpdateCardRequest }>(
    "/api/v1/cards/:id",
    {
      onRequest: requireActor,
      config: agents(),
      schema: {
        body: {
          type: "object", required: ["version"], additionalProperties: false,
          properties: { version: { type: "integer", minimum: 1 }, title: str, body: str },
        },
      },
    },
    async (req) => updateCard(ctx, req.actor!, req.params.id, req.body, meta(req.ip), req.log),
  );

  // B4a: where the card goes, as intent; the server makes the key. A hint that is not a string is the schema's 400.
  app.post<{ Params: { id: string }; Body: MoveCardRequest }>(
    "/api/v1/cards/:id/move",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { body: { type: "object", required: ["columnId"], additionalProperties: false, properties: { columnId: str, before: str, after: str } } },
    },
    async (req) => moveCard(ctx, req.actor!, req.params.id, req.body, meta(req.ip), req.log),
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/cards/:id/archive",
    { onRequest: requireActor, config: agents() },
    async (req) => archiveCard(ctx, req.actor!, req.params.id, meta(req.ip), req.log),
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/cards/:id/restore",
    { onRequest: requireActor, config: agents() },
    async (req) => restoreCard(ctx, req.actor!, req.params.id, meta(req.ip)),
  );

  app.get<{ Params: { id: string }; Querystring: { before?: number; limit?: number } }>(
    "/api/v1/cards/:id/activity",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { querystring: { type: "object", additionalProperties: false, properties: { before: beforeEvent, limit } } },
    },
    async (req) => cardActivity(ctx, req.actor!, req.params.id, { before: req.query.before, limit: req.query.limit }),
  );

  // People only: the owner and mods read what edits replaced (an agent never reads card history, PHASE3-SPEC).
  app.get<{ Params: { id: string } }>(
    "/api/v1/cards/:id/history",
    { onRequest: requireActor },
    async (req) => cardHistory(ctx, req.actor!, req.params.id),
  );

  // ---- B6: comments. Newest first on seq; `before` is a seq.
  app.get<{ Params: { id: string }; Querystring: { before?: number; limit?: number } }>(
    "/api/v1/cards/:id/comments",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { querystring: { type: "object", additionalProperties: false, properties: { before: beforeSeq, limit } } },
    },
    async (req) => listComments(ctx, req.actor!, req.params.id, { before: req.query.before, limit: req.query.limit }),
  );

  app.post<{ Params: { id: string }; Body: CreateCommentRequest }>(
    "/api/v1/cards/:id/comments",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { body: { type: "object", required: ["body"], additionalProperties: false, properties: { body: str, mentions: {} } } },
    },
    async (req, reply) => reply.code(201).send(await createComment(ctx, req.actor!, req.params.id, req.body, meta(req.ip), req.log)),
  );

  // An edit takes the text only: no `mentions` (an edit never addresses anyone), so that key is 400 like any unknown one.
  app.patch<{ Params: { id: string }; Body: { body: string } }>(
    "/api/v1/card-comments/:id",
    {
      onRequest: requireActor,
      config: agents(),
      schema: { body: { type: "object", required: ["body"], additionalProperties: false, properties: { body: str } } },
    },
    async (req) => editComment(ctx, req.actor!, req.params.id, req.body, meta(req.ip)),
  );

  app.delete<{ Params: { id: string } }>(
    "/api/v1/card-comments/:id",
    { onRequest: requireActor, config: agents() },
    async (req, reply) => {
      await deleteComment(ctx, req.actor!, req.params.id, meta(req.ip));
      return reply.code(204).send();
    },
  );

  // People only: the owner and mods read what edits and deletes replaced (an agent's comment's first text included).
  app.get<{ Params: { id: string } }>(
    "/api/v1/card-comments/:id/history",
    { onRequest: requireActor },
    async (req) => commentHistory(ctx, req.actor!, req.params.id),
  );
}
