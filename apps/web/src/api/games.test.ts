// What: SPACES-SPEC G2's web calls (api/games.ts): every G1 route's method, path and body through client.ts's request,
// the list's query (only what was asked; booleans as `true`), and the PGN read as text with the API's file name (and
// the API's sentence on a refusal). Why: the real half has no other check before the browser.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a G1 route changing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "./errors";
import { httpGames, matchesQuery } from "./games";

afterEach(() => vi.unstubAllGlobals());

describe("httpGames", () => {
  const calls: unknown[][] = [];
  const request = (async (...a: unknown[]) => { calls.push(a); return {}; }) as never;
  const g = httpGames("/api/v1", request);

  it("sends each call to G1's route", async () => {
    calls.length = 0;
    await g.challenge({ game: "chess", opponent: { type: "user", id: "u2" }, options: { color: "white", moveHours: 24 }, visibility: "public" });
    await g.listMatches({ mine: true, limit: 50 });
    await g.matchOpponents();
    await g.getMatch("R3NM4TCH");
    await g.answerChallenge("R3NM4TCH", true);
    await g.answerChallenge("R3NM4TCH", false);
    await g.makeMove("R3NM4TCH", "Nf3", 7);
    await g.resign("R3NM4TCH");
    await g.resign("R3NM4TCH", "a1");
    await g.drawMatch("R3NM4TCH", "offer");
    await g.setMatchVisibility("R3NM4TCH", "public"); // TG 37158
    await g.getAgentGames("a1");
    await g.setAgentGames("a1", "rooms");
    await g.leaderboard(); // 2026-12-05: the players' leaderboard
    await g.leaderboard({ game: "chess", period: "week" });
    expect(calls).toEqual([
      ["POST", "/matches", { game: "chess", opponent: { type: "user", id: "u2" }, options: { color: "white", moveHours: 24 }, visibility: "public" }],
      ["GET", "/matches?mine=true&limit=50"],
      ["GET", "/matches/opponents"],
      ["GET", "/matches/R3NM4TCH"],
      ["POST", "/matches/R3NM4TCH/accept", {}],
      ["POST", "/matches/R3NM4TCH/decline", {}],
      ["POST", "/matches/R3NM4TCH/moves", { move: "Nf3", expectTurn: 7 }],
      ["POST", "/matches/R3NM4TCH/resign", {}],
      ["POST", "/matches/R3NM4TCH/resign", { player: { type: "agent", id: "a1" } }],
      ["POST", "/matches/R3NM4TCH/draw", { action: "offer" }],
      ["PATCH", "/matches/R3NM4TCH", { visibility: "public" }],
      ["GET", "/agents/a1/games"],
      ["PUT", "/agents/a1/games", { games: "rooms" }],
      ["GET", "/games/leaderboard"],
      ["GET", "/games/leaderboard?game=chess&period=week"],
    ]);
  });

  it("asks the list only what was asked", () => {
    expect(matchesQuery({ mine: true })).toBe("?mine=true");
    expect(matchesQuery({ public: true, status: "finished", cursor: "1_x", limit: 50 })).toBe("?public=true&status=finished&cursor=1_x&limit=50");
    expect(matchesQuery({ agent: "a1" })).toBe("?agent=a1");
    expect(matchesQuery({})).toBe("");
  });

  it("reads the PGN as text with the API's file name, and the API's sentence when refused", async () => {
    const fetchMock = vi.fn(async (url: string) => (url.endsWith("/matches/R3NM4TCH/pgn")
      ? new Response('[Event "x"]\n\n1. e4 *\n', { status: 200, headers: { "content-disposition": 'attachment; filename="R3NM4TCH.pgn"' } })
      : new Response(JSON.stringify({ error: "Match not found" }), { status: 404 })));
    vi.stubGlobal("fetch", fetchMock);
    await expect(g.matchPgn("R3NM4TCH")).resolves.toEqual({ text: '[Event "x"]\n\n1. e4 *\n', filename: "R3NM4TCH.pgn" });
    const refused = await g.matchPgn("NOPE").catch((e) => e);
    expect(refused).toBeInstanceOf(ApiRequestError);
    expect(refused.status).toBe(404);
    expect(refused.message).toBe("Match not found");
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toMatchObject({ credentials: "include" });
  });
});
