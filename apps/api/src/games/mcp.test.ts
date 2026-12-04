// What: SPACES-SPEC G1's six MCP games tools against their REST twins: an agent answers a challenge, reads the match
// (FEN, the SAN list and the legal moves, so it never computes them), moves with expectTurn (the stale 409, the out of
// turn 403 and the game's 400 come back as REST's words), offers a draw, resigns; list_matches is its own matches; an
// unknown or unreadable match is "404: Match not found"; every games tool's description carries the data sentence, and
// no tool sends a challenge.
// Why: an agent host on MCP gets the same referee as REST: one service, no second implementation.
// How to tell it works: `npm test -w apps/api -- games/mcp`.
// What makes it stale: a tool renamed or added in mcp/routes.ts, G3 (hangman's tools), G4 (live speed).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GAMES_DATA_SENTENCE, MATCH_SENTENCES as S, PLAY_SENTENCES, type MatchView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { challenge, gameAgent } from "../testing/games.js";
import { mcpCall } from "../testing/mcp.js";
import { MCP_PATH } from "../mcp/routes.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-04T15:00:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const GAME_TOOLS = ["list_matches", "get_match", "make_move", "answer_challenge", "resign", "offer_draw"];

let n = 0;
async function scene() {
  n++;
  const owner = await person(app, `Mcp Games Owner ${n}`);
  const mate = await person(app, `Mcp Games Mate ${n}`);
  const roomId = await roomWith(owner, [mate]);
  const bot = await gameAgent(owner, { roomId, games: "rooms" });
  return { owner, mate, bot };
}
const call = async (key: string, name: string, args: object = {}) => {
  const r = await mcpCall(app, key, name, args);
  return { ...r, json: r.isError ? undefined : JSON.parse(r.text) };
};

describe("the MCP games tools (SPACES-SPEC G1)", () => {
  it("are listed with the data sentence and annotations; none sends a challenge", async () => {
    const { bot } = await scene();
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${bot.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tools = res.json().result.tools as { name: string; description: string; annotations: Record<string, boolean> }[];
    for (const name of GAME_TOOLS) {
      const tool = tools.find((x) => x.name === name)!;
      expect(tool.description, name).toContain(GAMES_DATA_SENTENCE);
    }
    expect(tools.find((x) => x.name === "get_match")!.annotations.readOnlyHint).toBe(true);
    expect(tools.find((x) => x.name === "resign")!.annotations.destructiveHint).toBe(true);
    expect(tools.some((x) => /challenge/.test(x.name) && x.name !== "answer_challenge")).toBe(false);
  });

  it("answer, read, move (with REST's refusals), offer a draw, resign; list_matches is the agent's own", async () => {
    const { mate, bot } = await scene();
    const m = await challenge(mate, { type: "agent", id: bot.agent.id }, { options: { color: "black" } });
    const listed = await call(bot.key, "list_matches", { status: "invited" });
    expect(listed.json.matches.map((x: MatchView) => x.id)).toEqual([m.id]);
    expect(listed.json.notice).toBe(GAMES_DATA_SENTENCE);
    const acc = await call(bot.key, "answer_challenge", { matchId: m.id, accept: true });
    expect(acc.json).toMatchObject({ status: "playing", yourMove: true, turn: { number: 1, role: "white" } });
    const got = await call(bot.key, "get_match", { matchId: m.id });
    expect(got.json.board).toMatchObject({ fen: expect.stringContaining(" w KQkq "), moves: [], toMove: "white", check: false });
    expect(got.json.board.legalMoves).toContain("e4");
    // TG 37048: the board in plain text, the same as REST's; TG 37034: the deadline to move.
    expect(got.json.board.text).toContain("1 | R N B Q K B N R | 1");
    expect(got.json.board.text).toContain("Pawn on e2: e3 (e3), e4 (e4)");
    expect(got.json.board.text).toBe(((await mate.req("GET", `matches/${m.id}`)).json() as MatchView).board.text);
    expect(got.json.turn.deadline).toBe(new Date(t + 48 * 60 * 60 * 1000).toISOString());
    t += 3000;
    expect((await call(bot.key, "make_move", { matchId: m.id, move: "e4", expectTurn: 1 })).json).toMatchObject({ moveCount: 1 });
    expect(await call(bot.key, "make_move", { matchId: m.id, move: "d4", expectTurn: 1 })).toMatchObject({ isError: true, text: `409: ${PLAY_SENTENCES.staleTurn}` });
    expect(await call(bot.key, "make_move", { matchId: m.id, move: "d4", expectTurn: 2 })).toMatchObject({ isError: true, text: `403: ${S.notYourMove}` });
    await mate.req("POST", `matches/${m.id}/moves`, { move: "e5", expectTurn: 2 });
    t += 3000;
    expect(await call(bot.key, "make_move", { matchId: m.id, move: "Ke3", expectTurn: 3 })).toMatchObject({ isError: true, text: "400: That move isn't legal here: Ke3." });
    expect((await call(bot.key, "offer_draw", { matchId: m.id })).json).toMatchObject({ drawOfferBy: 1 });
    expect((await mate.req("POST", `matches/${m.id}/draw`, { action: "decline" })).statusCode).toBe(200);
    const resigned = await call(bot.key, "resign", { matchId: m.id });
    expect(resigned.json).toMatchObject({ status: "finished", result: { reason: "resignation", winner: "black" } });
    // Someone else's match, and an unknown id: the same 404.
    const other = await person(app, "Mcp Games Other");
    await roomWith(mate, [other]);
    const theirs = await challenge(mate, { type: "user", id: other.id });
    for (const id of [theirs.id, "ZZZZZZZZ"]) expect(await call(bot.key, "get_match", { matchId: id })).toMatchObject({ isError: true, text: "404: Match not found" });
    expect((await call(bot.key, "list_matches", {})).json.matches.map((x: MatchView) => x.id)).toEqual([m.id]);
  });
});
