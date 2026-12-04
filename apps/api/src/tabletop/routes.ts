// What: TABLETOP-SPEC T1a's REST route: POST /api/v1/rooms/:id/rolls {dice} → 201 MessageView, the `dice.rolled` line
// the server just rolled (tabletop/dice.ts rollDice does the work). Flagged for agents (`config: {agents: true}`); its
// row in core/route-table.ts ROUTE_TABLE asks the `post` verb.
// Why: any room can roll, people and agents alike, and only the server rolls: the body takes the expression and nothing
// else (an unknown key, a `result` or `rolls` included, is 400 "Unknown field: <key>"). `dice` is any JSON here so its
// required and type sentences are the service's, the same words over REST and MCP.
// How to tell it works: tabletop/dice.test.ts, core/route-table.test.ts, rooms/delete-doors.test.ts.
// What makes it stale: T2's table routes (they join this plugin), T3's `check` field on this body.
import type { FastifyInstance } from "fastify";
import type { RollDiceRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { refuseUnknownKeys } from "../rooms/routes.js";
import { rollDice } from "./dice.js";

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
}
