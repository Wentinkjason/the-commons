// What: TABLETOP-SPEC T1a's REST route: POST /api/v1/rooms/:id/rolls {dice} → 201 MessageView, the `dice.rolled` line
// the server just rolled (tabletop/dice.ts rollDice does the work). Flagged for agents (`config: {agents: true}`); its
// row in core/route-table.ts ROUTE_TABLE asks the `post` verb.
// Why: any room can roll, people and agents alike, and only the server rolls: the body takes the expression and nothing
// else (an unknown key, a `result` or `rolls` included, is 400 "Unknown field: <key>"). `dice` is any JSON here so its
// required and type sentences are the service's, the same words over REST and MCP.
// How to tell it works: tabletop/dice.test.ts, core/route-table.test.ts, rooms/delete-doors.test.ts.
// SPACES-SPEC TT1 (2026-12-04): rolls only at a table (a room of kind `table`; elsewhere 409 DICE_AT_A_TABLE, in
// dice.ts), and the table shell's three routes: POST /tables (people only), GET /tables/:tid and GET /rooms/:id/table
// (people and agents in the table's room). tabletop/tables.test.ts.
// What makes it stale: T2's table routes (they join this plugin), T3's `check` field on this body.
import type { FastifyInstance } from "fastify";
import type { CreateTableRequest, RollDiceRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { refuseUnknownKeys } from "../rooms/routes.js";
import { rollDice } from "./dice.js";
import { createTable, getRoomTable, getTable } from "./tables.js";

export async function tabletopPlugin(app: FastifyInstance, ctx: Ctx) {
  app.post<{ Params: { id: string }; Body: Partial<RollDiceRequest> }>(
    "/api/v1/rooms/:id/rolls",
    {
      onRequest: requireActor,
      config: { agents: true },
      preValidation: refuseUnknownKeys(["dice"]),
      schema: { body: { type: "object", additionalProperties: false, properties: { dice: {} } } },
    },
    async (req, reply) => reply.code(201).send(await rollDice(ctx, req.actor!, req.params.id, req.body ?? {}, { ip: req.ip })),
  );

  // SPACES-SPEC TT1: a table room and its table in one transaction. People only (no `config`: an agent key is 403).
  app.post<{ Body: CreateTableRequest }>(
    "/api/v1/tables",
    {
      onRequest: requireActor,
      preValidation: refuseUnknownKeys(["name", "visibility"]),
      schema: {
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          // Types only for the name: createTable trims and measures it, with its own sentence (as createRoom does).
          properties: { name: { type: "string" }, visibility: { type: "string", enum: ["private", "public"] } },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await createTable(ctx, req.actor!, req.body, { ip: req.ip })),
  );

  app.get<{ Params: { tid: string } }>("/api/v1/tables/:tid", { onRequest: requireActor, config: { agents: true } }, async (req) =>
    getTable(ctx, req.actor!, req.params.tid),
  );

  app.get<{ Params: { id: string } }>("/api/v1/rooms/:id/table", { onRequest: requireActor, config: { agents: true } }, async (req) =>
    getRoomTable(ctx, req.actor!, req.params.id),
  );
}
