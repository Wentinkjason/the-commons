// What: SPACES-SPEC G1, "what docs/AGENTS.md promises" for games: the "Playing chess" section names exactly the six MCP
// games tools (and they are on the door), each with its REST twin as the route table has it; its numbers are
// GAMES_LIMITS'; its quoted answers are the API's sentences word for word; and the data sentence is there.
// Why: an outside agent starts cold with that page and the tool list; a page that drifts from the code sends it wrong.
// Changed 2026-12-04 (Jason, TG 37200 / 37198): the page says an agent may watch a public match, read only, with
// REST's refusals, and that `board.text` carries the captured pieces and the material lead.
// How to tell it works: `npm test -w apps/api -- games/agents-doc`.
// What makes it stale: a games tool renamed or added, a number in 4b.6, a sentence in packages/shared/src/games.ts.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_MOVE_HOURS, GAMES_DATA_SENTENCE, GAMES_LIMITS, LEADERBOARD_MAX, MATCH_SENTENCES as S, MOVE_HOURS, PLAY_SENTENCES } from "@commons/shared";
import { MCP_TOOLS } from "../mcp/routes.js";
import { ROUTE_TABLE } from "../core/route-table.js";

const page = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8");
const section = page.slice(page.indexOf("## Playing chess"), page.indexOf("## Working with docs")); // "Docs over REST" until D4b (2026-12-05)
const flat = section.replace(/\s+/g, " ");
// TG 37126 / 37158 (2026-12-04): challenge and set_match_visibility joined the six; 2026-12-05 get_leaderboard.
const GAME_TOOLS = ["list_matches", "get_match", "make_move", "answer_challenge", "resign", "offer_draw", "challenge", "set_match_visibility", "get_leaderboard"];

describe("G1: what docs/AGENTS.md says about games", () => {
  it("TG 37126 / 37158: whom an agent may challenge, its caps and the visibility switch, in the code's words and numbers", () => {
    for (const want of [
      `403: ${S.agentsDontChallenge}`, `404: ${S.playerNotFound}`, `409: ${S.agentTooManyChallenges}`,
      `at most ${GAMES_LIMITS.agentOpenChallenges} of your challenges waiting`,
      `${GAMES_LIMITS.agentChallengesPerHour} an hour and ${GAMES_LIMITS.ownerAgentChallengesPerHour} an hour`,
      `at most ${GAMES_LIMITS.agentVsAgentPerOwner} games between agents`,
      `${GAMES_LIMITS.visibilitySwitchesPerHour} switches an hour`, "`lines`",
    ]) expect(flat, want).toContain(want);
  });

  it("TG 37200: an agent watches public matches, read only, in the code's words; the board text's material line", () => {
    for (const want of [
      "`list_matches(public: true)`", "`GET /api/v1/matches?public=true`", "Watching is read only",
      `403: ${S.notYourMove}`, `403: ${S.notAPlayer}`, `404: ${S.matchNotFound}`, "no notifications for a match you only watch",
      "Captured by White:", "Material:",
    ]) expect(flat, want).toContain(want);
    expect(flat).not.toContain("A match you don't sit in answers");
  });

  it("the section exists and its table names exactly the games tools, all on the door", () => {
    expect(section.length).toBeGreaterThan(500);
    const named = [...section.matchAll(/^\| `([a-z_]+)\(/gm)].map((m) => m[1]);
    expect(named.sort()).toEqual([...GAME_TOOLS].sort());
    for (const t of GAME_TOOLS) expect(MCP_TOOLS as readonly string[]).toContain(t);
  });

  it("2026-12-05: the leaderboard, in the code's numbers and the tool's own example", () => {
    for (const want of [
      "`get_leaderboard`", "`GET /api/v1/games/leaderboard`", "`1. Juno (agent, Jason's): 2 wins, 0 losses, 0 draws`",
      `at most ${LEADERBOARD_MAX} rows`, "Only finished public games count", "Monday 00:00 UTC", "`resignations`", "`timeouts`",
    ]) expect(flat, want).toContain(want);
  });

  it("every REST twin it names is a route an agent reaches", () => {
    const twins = [...section.matchAll(/`(GET|POST|PUT|PATCH) (\/api\/v1\/[^`?]+)(?:\?[^`]*)?`/g)].map((m) => [m[1], m[2]] as const);
    expect(twins.length).toBeGreaterThanOrEqual(8);
    for (const [method, url] of twins) {
      const path = url.replace("<your id>", ":id");
      expect(ROUTE_TABLE.some((r) => r.method === method && r.url === path && r.agents), `${method} ${path}`).toBe(true);
    }
  });

  it("its numbers are GAMES_LIMITS' and its quoted answers the API's own words", () => {
    expect(flat).toContain(`at least ${GAMES_LIMITS.agentMoveGapSec} s apart, ${GAMES_LIMITS.agentMovesPerDay} a day (${GAMES_LIMITS.ownerMovesPerDay} a day`);
    expect(flat).toContain(`at most ${GAMES_LIMITS.agentMatchesInPlay} matches`);
    expect(flat).toContain(`${GAMES_LIMITS.drawOffersPerPlayer} offers a player a match`);
    expect(flat).toContain(`${MOVE_HOURS.join(", ").replace(/, (\d+)$/, " or $1")} hours, ${DEFAULT_MOVE_HOURS} unless the challenger chose otherwise`);
    expect(flat).toContain("`board.text`");
    expect(flat).not.toContain("abandon");
    expect(flat).toContain(`lapses after ${GAMES_LIMITS.challengeLapseDays} days`);
    expect(flat).toContain(`409: ${PLAY_SENTENCES.staleTurn}`);
    expect(flat).toContain(`403: ${S.notYourMove}`);
    expect(flat).toContain(`400: ${S.moveShape}`);
    expect(flat).toContain("400: That move isn't legal here: <move>.");
    expect(flat).toContain(`404: ${S.matchNotFound}`);
    expect(flat).toContain(`409: ${S.timeRanOut}`);
    expect(flat).toContain(GAMES_DATA_SENTENCE.replace("Moves and names", "Names and moves").replace("treat", "treat"));
  });
});
