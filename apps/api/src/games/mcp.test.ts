// What: SPACES-SPEC G1's six MCP games tools against their REST twins: an agent answers a challenge, reads the match
// (FEN, the SAN list and the legal moves, so it never computes them), moves with expectTurn (the stale 409, the out of
// turn 403 and the game's 400 come back as REST's words), offers a draw, resigns; list_matches is its own matches; an
// unknown or unreadable match is "404: Match not found"; every games tool's description carries the data sentence.
// Changed 2026-12-04 (TG 37126 / 37158): `challenge` sends one (its description says whom it reaches), and
// `set_match_visibility` switches who can watch, each with REST's answers.
// Changed 2026-12-04 (Jason, TG 37200): an agent watches a public match over MCP (`list_matches(public: true)`,
// `get_match`), read only (every write tool's 403), never a private one, gone once it is made private.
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

const GAME_TOOLS = ["list_matches", "get_match", "make_move", "answer_challenge", "resign", "offer_draw", "challenge", "set_match_visibility"];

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
  it("are listed with the data sentence and annotations; challenge says who it can reach (TG 37126)", async () => {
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
    // Changed 2026-12-04 (TG 37126): an agent sends challenges; the tool names whom it can reach and its caps.
    const ch = tools.find((x) => x.name === "challenge")!;
    for (const words of ["your owner", "share a room with", "`rooms`", `404: ${S.playerNotFound}`, `403: ${S.agentsDontChallenge}`, "At most 3 of your challenges"]) {
      expect(ch.description).toContain(words);
    }
    expect(tools.find((x) => x.name === "set_match_visibility")!.annotations.destructiveHint).toBe(false);
  });

  it("challenge (TG 37126) and set_match_visibility (TG 37158): REST's rule and answers over MCP", async () => {
    const { owner, mate, bot } = await scene();
    // Its owner, then a person it shares a room with (its setting is `rooms`); a stranger is the one 404.
    const toOwner = await call(bot.key, "challenge", { opponent: { type: "user", id: owner.id }, color: "white", moveHours: 24 });
    expect(toOwner.json).toMatchObject({ status: "invited", createdBy: { type: "agent", id: bot.agent.id }, options: { color: "white", moveHours: 24 }, notice: GAMES_DATA_SENTENCE });
    const toMate = await call(bot.key, "challenge", { opponent: { type: "user", id: mate.id }, visibility: "public" });
    expect(toMate.json).toMatchObject({ status: "invited", visibility: "public" });
    const stranger = await person(app, "Mcp Games Stranger");
    expect(await call(bot.key, "challenge", { opponent: { type: "user", id: stranger.id } })).toMatchObject({ isError: true, text: `404: ${S.playerNotFound}` });
    expect(await call(bot.key, "challenge", { opponent: { type: "user", id: owner.id }, moveHours: 5 })).toMatchObject({ isError: true, text: `400: ${S.moveHoursRule}` });
    // The mate accepts; the agent makes it private again, with a line naming it.
    expect((await mate.req("POST", `matches/${toMate.json.id}/accept`)).statusCode).toBe(200);
    const vis = await call(bot.key, "set_match_visibility", { matchId: toMate.json.id, visibility: "players" });
    expect(vis.json).toMatchObject({ visibility: "players", lines: [{ kind: "visibility", visibility: "players", by: { id: bot.agent.id } }] });
    // Games off: its accepts, its challenges and its switches stop.
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "off" });
    expect(await call(bot.key, "set_match_visibility", { matchId: toMate.json.id, visibility: "public" })).toMatchObject({ isError: true, text: `409: ${S.gamesOffForYou}` });
    expect(await call(bot.key, "challenge", { opponent: { type: "user", id: owner.id } })).toMatchObject({ isError: true, text: `403: ${S.agentsDontChallenge}` });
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

  it("TG 37200: an agent watches a public match over MCP (list_matches public, get_match), read only; a private one is the 404", async () => {
    const { mate, bot } = await scene();
    const other = await person(app, `Mcp Watch Other ${n}`);
    await roomWith(mate, [other]);
    const pub = await challenge(mate, { type: "user", id: other.id }, { visibility: "public", options: { color: "white" } });
    const priv = await challenge(other, { type: "user", id: mate.id }, {});
    // Not yet accepted: nothing to watch.
    expect(await call(bot.key, "get_match", { matchId: pub.id })).toMatchObject({ isError: true, text: `404: ${S.matchNotFound}` });
    expect((await other.req("POST", `matches/${pub.id}/accept`)).statusCode).toBe(200);
    expect((await mate.req("POST", `matches/${priv.id}/accept`)).statusCode).toBe(200);
    await mate.req("POST", `matches/${pub.id}/moves`, { move: "e4", expectTurn: 1 });
    // The descriptions say an agent may watch, and that watching is read only.
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${bot.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tools = res.json().result.tools as { name: string; description: string; inputSchema: { properties: Record<string, unknown> } }[];
    const lm = tools.find((x) => x.name === "list_matches")!;
    const gm = tools.find((x) => x.name === "get_match")!;
    expect(lm.inputSchema.properties).toHaveProperty("public");
    for (const d of [lm.description, gm.description]) {
      expect(d).toContain("watch");
      expect(d).toContain("read only");
    }
    // WATCH over MCP: the public match is there, the private one isn't; its own list is still its own.
    const watch = await call(bot.key, "list_matches", { public: true });
    expect(watch.json.matches.map((x: MatchView) => x.id)).toContain(pub.id);
    expect(watch.json.matches.map((x: MatchView) => x.id)).not.toContain(priv.id);
    expect(watch.json.notice).toBe(GAMES_DATA_SENTENCE);
    expect((await call(bot.key, "list_matches", {})).json.matches).toEqual([]);
    const got = await call(bot.key, "get_match", { matchId: pub.id });
    expect(got.json).toMatchObject({ id: pub.id, visibility: "public", status: "playing", moveCount: 1, notice: GAMES_DATA_SENTENCE });
    expect(got.json.yourSeat).toBeUndefined();
    expect(got.json.board.text).toBe(((await other.req("GET", `matches/${pub.id}`)).json() as MatchView).board.text);
    // Read only: the writes are REST's refusals for someone with no seat.
    expect(await call(bot.key, "make_move", { matchId: pub.id, move: "e5", expectTurn: 2 })).toMatchObject({ isError: true, text: `403: ${S.notYourMove}` });
    expect(await call(bot.key, "resign", { matchId: pub.id })).toMatchObject({ isError: true, text: `403: ${S.notAPlayer}` });
    expect(await call(bot.key, "offer_draw", { matchId: pub.id })).toMatchObject({ isError: true, text: `403: ${S.notAPlayer}` });
    expect(await call(bot.key, "answer_challenge", { matchId: pub.id, accept: true })).toMatchObject({ isError: true, text: `403: ${S.notChallenged}` });
    expect(await call(bot.key, "set_match_visibility", { matchId: pub.id, visibility: "players" })).toMatchObject({ isError: true, text: `403: ${S.notAPlayer}` });
    expect(await call(bot.key, "get_match", { matchId: priv.id })).toMatchObject({ isError: true, text: `404: ${S.matchNotFound}` });
    // Made private: gone at the next read, as for a person watching.
    await mate.req("PATCH", `matches/${pub.id}`, { visibility: "players" });
    expect(await call(bot.key, "get_match", { matchId: pub.id })).toMatchObject({ isError: true, text: `404: ${S.matchNotFound}` });
    expect((await call(bot.key, "list_matches", { public: true })).json.matches.map((x: MatchView) => x.id)).not.toContain(pub.id);
  });
});
