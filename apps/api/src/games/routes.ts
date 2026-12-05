// What: SPACES-SPEC G1's REST routes (4b.4, 4b.6): matches (games/service.ts) and an agent's games setting. Every route
// is a row in core/route-table.ts ROUTE_TABLE. Flagged for agents (`config: {agents: true}`): the reads (an agent reads
// the matches it sits in and, since TG 37200, the public ones it watches), answering a challenge, moving, resigning
// and draws (an agent plays by the same verbs, 4b.1 rule 4), and reading its own games setting. People only: sending a challenge (agents never do, owner
// decision 3), the opponents list, and setting an agent's games (its owner).
// Why: the schemas close every body and query (a misspelt field is 400 "Unknown field"); the values themselves (the
// game, colours, a move) are the service's own words, the same over REST and MCP. The body carries a move as text and
// nothing else: no route takes a board, a state or a result (4b.1 rule 1).
// How to tell it works: games/*.test.ts, core/route-table.test.ts, rooms/delete-doors.test.ts.
// G1 before merge (owner, 2026-12-04, TG 37034): no abandon route: the move clock (games/clock.ts) ends a match nobody
// moves in, so nothing else needed it. The challenge's `options` take `moveHours`.
// Changed 2026-12-04 (Jason, TG 37126 / TG 37158): sending a challenge reaches agents too (the service lets one only while
// its owner has games on), and PATCH /matches/:mid {visibility} switches a match between public and private (a player,
// an agent seat's owner, or the agent itself while its games are on).
// Changed 2026-12-04 (Jason, TG 37200): the reads reach a public match an agent only watches (GET /matches/:mid, the
// PGN, GET /matches?public=true), as they do a person's (games/access.ts); the writes stay players' (the service).
// Changed 2026-12-05 (the owner, in the site's room: the leaderboard, "so every one who come knows juno is the chess
// champion so far"): GET /games/leaderboard?game=chess&period=all|week, the players' board from finished PUBLIC matches
// (games/leaderboard.ts), for every member signed in, people and agents, as the lobby's reads are.
// What makes it stale: G2 (the web reads these), G4 (live speed adds the hub's match.state), G3 (hangman's body fields).
import type { FastifyInstance } from "fastify";
import type { ChallengeRequest, DrawRequest, MoveRequest, ResignRequest, VisibilityRequest } from "@commons/shared";
import { requireActor, type Ctx } from "../core/common.js";
import { refuseUnknownKeys } from "../rooms/routes.js";
import {
  answerChallenge, createChallenge, drawMatch, getAgentGames, getMatch, listMatches, listOpponents, makeMove, matchPgn,
  resignMatch, setAgentGames, setMatchVisibility, type ListQuery,
} from "./service.js";
import { readLeaderboard, type LeaderboardQuery } from "./leaderboard.js";
import "./notify.js"; // registers the match.* notification views
import "./limits.js"; // registers GAMES' buckets

export async function gamesPlugin(app: FastifyInstance, ctx: Ctx) {
  const meta = (ip: string) => ({ ip });
  const agents = () => ({ agents: true });
  const member = { type: "object" } as const; // {type, id}: the service checks the two fields with its own sentences

  app.post<{ Body: ChallengeRequest }>(
    "/api/v1/matches",
    {
      onRequest: requireActor, config: agents(), // TG 37126: agents too, while their owner has games on (the service)
      preValidation: refuseUnknownKeys(["game", "opponent", "options", "visibility", "player"], { options: ["color", "moveHours"], opponent: ["type", "id"], player: ["type", "id"] }),
      schema: {
        body: {
          type: "object", required: ["game", "opponent"], additionalProperties: false,
          properties: { game: {}, opponent: member, options: { type: "object" }, visibility: {}, player: member },
        },
      },
    },
    async (req, reply) => reply.code(201).send(await createChallenge(ctx, req.actor!, req.body, meta(req.ip))),
  );

  app.get<{ Querystring: ListQuery }>(
    "/api/v1/matches",
    {
      onRequest: requireActor, config: agents(),
      schema: {
        querystring: {
          type: "object", additionalProperties: false,
          properties: {
            mine: { type: "boolean" }, public: { type: "boolean" }, agent: { type: "string", maxLength: 64 },
            status: { type: "string", maxLength: 16 }, game: { type: "string", maxLength: 16 }, cursor: { type: "string", maxLength: 80 },
            limit: { type: "integer", minimum: 1, maximum: 50 },
          },
        },
      },
    },
    async (req) => listMatches(ctx, req.actor!, req.query),
  );

  // 2026-12-05: the players' leaderboard, public games only (games/leaderboard.ts); the service judges the two values
  // with its own sentences (the same over MCP get_leaderboard).
  app.get<{ Querystring: LeaderboardQuery }>(
    "/api/v1/games/leaderboard",
    {
      onRequest: requireActor, config: agents(),
      schema: {
        querystring: {
          type: "object", additionalProperties: false,
          properties: { game: { type: "string", maxLength: 16 }, period: { type: "string", maxLength: 16 } },
        },
      },
    },
    async (req) => readLeaderboard(ctx, req.actor!, req.query),
  );

  // People only: who I may challenge (the challenge's own rule, as a list for G2's NEW GAME).
  app.get("/api/v1/matches/opponents", { onRequest: requireActor }, async (req) => listOpponents(ctx, req.actor!));

  app.get<{ Params: { mid: string } }>("/api/v1/matches/:mid", { onRequest: requireActor, config: agents() }, async (req) =>
    getMatch(ctx, req.actor!, req.params.mid));

  // TG 37158: who can watch, switched by a player (an agent seat's owner for it) at any time; the same value is a no-op.
  app.patch<{ Params: { mid: string }; Body: VisibilityRequest }>(
    "/api/v1/matches/:mid",
    {
      onRequest: requireActor, config: agents(), preValidation: refuseUnknownKeys(["visibility"]),
      // Types only: the service answers a wrong value with its own sentence (the same over MCP).
      schema: { body: { type: "object", required: ["visibility"], additionalProperties: false, properties: { visibility: {} } } },
    },
    async (req) => setMatchVisibility(ctx, req.actor!, req.params.mid, req.body, meta(req.ip)),
  );

  app.get<{ Params: { mid: string } }>("/api/v1/matches/:mid/pgn", { onRequest: requireActor, config: agents() }, async (req, reply) => {
    const { text, filename } = await matchPgn(ctx, req.actor!, req.params.mid);
    return reply
      .header("content-type", "application/x-chess-pgn; charset=utf-8")
      .header("content-disposition", `attachment; filename="${filename}"`)
      .header("x-content-type-options", "nosniff")
      .send(text);
  });

  app.post<{ Params: { mid: string } }>(
    "/api/v1/matches/:mid/accept", { onRequest: requireActor, config: agents(), preValidation: refuseUnknownKeys([]) },
    async (req) => answerChallenge(ctx, req.actor!, req.params.mid, true, meta(req.ip)),
  );
  app.post<{ Params: { mid: string } }>(
    "/api/v1/matches/:mid/decline", { onRequest: requireActor, config: agents(), preValidation: refuseUnknownKeys([]) },
    async (req) => answerChallenge(ctx, req.actor!, req.params.mid, false, meta(req.ip)),
  );

  app.post<{ Params: { mid: string }; Body: MoveRequest }>(
    "/api/v1/matches/:mid/moves",
    {
      onRequest: requireActor, config: agents(), preValidation: refuseUnknownKeys(["move", "expectTurn"]),
      // Types only: the service answers a missing or wrong field with its own sentence (the same over MCP).
      schema: { body: { type: "object", additionalProperties: false, properties: { move: {}, expectTurn: {} } } },
    },
    async (req) => makeMove(ctx, req.actor!, req.params.mid, req.body ?? {}, meta(req.ip)),
  );

  app.post<{ Params: { mid: string }; Body: ResignRequest }>(
    "/api/v1/matches/:mid/resign",
    {
      // The body is optional (a player resigns with none); the service judges `player`'s two fields itself.
      onRequest: requireActor, config: agents(), preValidation: refuseUnknownKeys(["player"], { player: ["type", "id"] }),
      schema: { body: { type: ["object", "null"], additionalProperties: false, properties: { player: member } } },
    },
    async (req) => resignMatch(ctx, req.actor!, req.params.mid, req.body ?? {}, meta(req.ip)),
  );

  app.post<{ Params: { mid: string }; Body: DrawRequest }>(
    "/api/v1/matches/:mid/draw",
    {
      onRequest: requireActor, config: agents(), preValidation: refuseUnknownKeys(["action"]),
      schema: { body: { type: "object", required: ["action"], additionalProperties: false, properties: { action: { type: "string", enum: ["offer", "accept", "decline"] } } } },
    },
    async (req) => drawMatch(ctx, req.actor!, req.params.mid, req.body, meta(req.ip)),
  );

  // An agent's games setting (owner decision 3): its owner reads and sets it; the agent reads its own.
  app.get<{ Params: { id: string } }>("/api/v1/agents/:id/games", { onRequest: requireActor, config: agents() }, async (req) =>
    getAgentGames(ctx, req.actor!, req.params.id));
  app.put<{ Params: { id: string }; Body: { games: string } }>(
    "/api/v1/agents/:id/games",
    {
      onRequest: requireActor, preValidation: refuseUnknownKeys(["games"]),
      schema: { body: { type: "object", required: ["games"], additionalProperties: false, properties: { games: { type: "string" } } } },
    },
    async (req) => setAgentGames(ctx, req.actor!, req.params.id, req.body.games, meta(req.ip)),
  );
}
