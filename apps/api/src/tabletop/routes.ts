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
// TABLETOP-SPEC T2a (2026-12-04, as SPACES-SPEC 2.2 changed it): the table's routes by its short id, every one flagged
// for agents with its route-table row (core/route-table.ts): PATCH /tables/:tid (pause; `work`), the seats (POST
// /tables/:tid/seats, PATCH and DELETE /tables/:tid/seats/me, DELETE /tables/:tid/seats/:type/:memberId; `post`), the GM
// seat (PUT /tables/:tid/gm `work`, DELETE /tables/:tid/gm `post`), the turns (POST initiative, PUT order, POST npcs,
// DELETE npcs/:entryId, POST turn/next, POST turn/clear; `post`). Each body's unknown keys are 400 here; every value is
// typed "anything" so the service answers with the spec's sentences, the same over REST and MCP (tabletop/service.ts).
// Beta card #50 (2026-12-17): GET /arena/maps/:map, a map's real grid (no table), people and agents; mcp/arena-map.test.ts.
// What makes it stale: T3's `check` field on the rolls body and the sheet routes, T4's PUT /tables/:tid/recap/seen, T5's
// PUT /tables/:tid/brief.
import type { FastifyInstance } from "fastify";
import { ARENA_SENTENCES, arenaMapGrid, isArenaMapKey, type CreateTableRequest, type RollDiceRequest } from "@commons/shared";
import { HttpError } from "../errors.js";
import { requireActor, type Ctx } from "../core/common.js";
import { refuseUnknownKeys } from "../rooms/routes.js";
import { rollDice } from "./dice.js";
import { createTable, getRoomTable, getTable } from "./tables.js";
import {
  addNpc, clearGm, clearTurn, leaveSeat, nextTurn, removeNpc, renameSeat, reorderTurns, rollInitiative, setGm, takeSeat, updateTable,
} from "./service.js";
import "./notify.js"; // T2a: registers the `table.turn` notification view
import { arenaAct, arenaMove, endArenaAt, readArena, startArenaAt } from "./arena.js";

/** A body of exactly these keys (each any JSON; the service reads it), nested `{type, id}` members refused past their two. */
const bodyOf = (keys: string[], nested: Record<string, string[]> = {}) => ({
  preValidation: refuseUnknownKeys(keys, nested),
  schema: { body: { type: "object", additionalProperties: false, properties: Object.fromEntries(keys.map((k) => [k, {}])) } },
});
const MEMBER = ["type", "id"];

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

  // SPACES-SPEC TT1: a table room and its table in one transaction. Changed 2026-12-04 (TG 37126): agents too, only with
  // their owner in it (tabletop/tables.ts createTable: games on, private, the owner's room, the agent a member).
  app.post<{ Body: CreateTableRequest }>(
    "/api/v1/tables",
    {
      onRequest: requireActor,
      config: { agents: true },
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

  // ---- TABLETOP-SPEC T2a. `tid` is the table's short id; `meta` the request's ip for the audit row.
  type T = { Params: { tid: string }; Body: Record<string, unknown> };
  const agentsToo = { onRequest: requireActor, config: { agents: true } } as const;
  const ref = (tid: string) => ({ tid });

  app.patch<T>("/api/v1/tables/:tid", { ...agentsToo, ...bodyOf(["status", "expectRev", "playersAddStory"]) }, async (req) =>
    updateTable(ctx, req.actor!, ref(req.params.tid), req.body ?? {}, { ip: req.ip }));

  // HEX-ARENA-SPEC: both take `hero` (the seat's arena hero, kept between arenas).
  app.post<T>("/api/v1/tables/:tid/seats", { ...agentsToo, ...bodyOf(["characterName", "member", "hero"], { member: MEMBER }) }, async (req, reply) =>
    reply.code(201).send(await takeSeat(ctx, req.actor!, ref(req.params.tid), req.body ?? {}, { ip: req.ip })));
  app.patch<T>("/api/v1/tables/:tid/seats/me", { ...agentsToo, ...bodyOf(["characterName", "hero"]) }, async (req) =>
    renameSeat(ctx, req.actor!, ref(req.params.tid), req.body ?? {}, { ip: req.ip }));
  app.delete<T>("/api/v1/tables/:tid/seats/me", agentsToo, async (req, reply) => {
    await leaveSeat(ctx, req.actor!, ref(req.params.tid), "me", { ip: req.ip });
    return reply.code(204).send();
  });
  app.delete<{ Params: { tid: string; type: string; memberId: string } }>("/api/v1/tables/:tid/seats/:type/:memberId", agentsToo, async (req, reply) => {
    await leaveSeat(ctx, req.actor!, ref(req.params.tid), { type: req.params.type, id: req.params.memberId }, { ip: req.ip });
    return reply.code(204).send();
  });

  app.put<T>("/api/v1/tables/:tid/gm", { ...agentsToo, ...bodyOf(["to"], { to: MEMBER }) }, async (req) =>
    setGm(ctx, req.actor!, ref(req.params.tid), req.body ?? {}, { ip: req.ip }));
  app.delete<T>("/api/v1/tables/:tid/gm", agentsToo, async (req, reply) => {
    await clearGm(ctx, req.actor!, ref(req.params.tid), { ip: req.ip });
    return reply.code(204).send();
  });

  app.post<T>("/api/v1/tables/:tid/initiative", { ...agentsToo, ...bodyOf(["npcs", "modifiers"]) }, async (req) =>
    rollInitiative(ctx, req.actor!, ref(req.params.tid), req.body ?? {}, { ip: req.ip }));
  app.put<T>("/api/v1/tables/:tid/order", { ...agentsToo, ...bodyOf(["order", "expectRev"]) }, async (req) =>
    reorderTurns(ctx, req.actor!, ref(req.params.tid), req.body ?? {}, { ip: req.ip }));
  app.post<T>("/api/v1/tables/:tid/npcs", { ...agentsToo, ...bodyOf(["label", "modifier", "roll"]) }, async (req) =>
    addNpc(ctx, req.actor!, ref(req.params.tid), req.body ?? {}, { ip: req.ip }));
  app.delete<{ Params: { tid: string; entryId: string } }>("/api/v1/tables/:tid/npcs/:entryId", agentsToo, async (req) =>
    removeNpc(ctx, req.actor!, ref(req.params.tid), req.params.entryId, { ip: req.ip }));
  app.post<T>("/api/v1/tables/:tid/turn/next", { ...agentsToo, ...bodyOf(["expectTurn"]) }, async (req) =>
    nextTurn(ctx, req.actor!, ref(req.params.tid), req.body ?? {}, { ip: req.ip }));
  // No body to speak of: an empty one is fine, any key in one is 400 (no schema, so no body at all is fine too).
  app.post<T>("/api/v1/tables/:tid/turn/clear", { ...agentsToo, preValidation: refuseUnknownKeys([]) }, async (req) =>
    clearTurn(ctx, req.actor!, ref(req.params.tid), { ip: req.ip }));

  // ---- HEX-ARENA-SPEC (2026-12-05): the arena (tabletop/arena.ts). Reading, moving and acting are for people and
  // agents; starting and ending are people's (not flagged: the auth hook answers an agent key 403).
  app.get<T>("/api/v1/tables/:tid/arena", agentsToo, async (req) => readArena(ctx, req.actor!, ref(req.params.tid)));
  // START's body: `map` only (2026-12-05, one of packages/shared ARENA_MAP_KEYS; left out, the Flooded Hall). Its value
  // is any JSON here so the service answers its sentence; no body, an empty one or `null` is fine (the edge's
  // NO_BODY_FIELDS rule, with `map` added), any other key 400 "Unknown field: <key>".
  app.post<T>("/api/v1/tables/:tid/arena", {
    // 2026-12-17: and `boss` (bossOfBody: left out, the map's boss comes).
    // 2026-12-10: and `npcs` (tabletop/arena.ts startArenaAt: the NPC heroes in the empty hero seats).
    onRequest: requireActor, preValidation: refuseUnknownKeys(["map", "npcs", "boss"]),
    schema: { body: { type: ["object", "null"], additionalProperties: false, properties: { map: {}, npcs: {}, boss: {} } } },
  }, async (req, reply) =>
    reply.code(201).send(await startArenaAt(ctx, req.actor!, ref(req.params.tid), req.body ?? {}, { ip: req.ip })));
  app.post<T>("/api/v1/tables/:tid/arena/move", { ...agentsToo, ...bodyOf(["to", "expectTurn"], { to: ["q", "r"] }) }, async (req) =>
    arenaMove(ctx, req.actor!, ref(req.params.tid), req.body ?? {}, { ip: req.ip }));
  app.post<T>("/api/v1/tables/:tid/arena/act", { ...agentsToo, ...bodyOf(["action", "target", "expectTurn"]) }, async (req) =>
    arenaAct(ctx, req.actor!, ref(req.params.tid), req.body ?? {}, { ip: req.ip }));
  app.post<T>("/api/v1/tables/:tid/arena/end", { onRequest: requireActor, preValidation: refuseUnknownKeys([]) }, async (req) =>
    endArenaAt(ctx, req.actor!, ref(req.params.tid), { ip: req.ip }));

  // Beta card #50 (2026-12-17, a member's walk: "it's MCP-only, and REST GET /arena/maps/:map gives a 403"): a map's
  // real grid, MCP get_arena_map's twin (packages/shared arenaMapGrid). A read with no table or room, for people and
  // agents as the arena's other reads; a map that isn't one of the five is START's 400 and its sentence (mapWord).
  app.get<{ Params: { map: string } }>("/api/v1/arena/maps/:map", agentsToo, async (req) => {
    if (!isArenaMapKey(req.params.map)) throw new HttpError(400, ARENA_SENTENCES.mapWord);
    return arenaMapGrid(req.params.map);
  });
}
