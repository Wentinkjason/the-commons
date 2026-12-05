// What: SPACES-SPEC G2, the web's GAMES calls: G1's routes (apps/api/src/games/routes.ts): challenge, list (mine, one of
// my agents', or the public ones to watch), the opponents a person may challenge, one match, its PGN, accept, decline,
// move, resign, draw, and an agent's games setting; since TG 37158 (2026-12-04) the visibility switch (PATCH
// /matches/:mid). CommonsApi extends GamesApi; httpGames is the real half, api/mock-games.ts the mock's.
// Why: one interface for both halves, as every slice does (client.ts). The PGN is read as text so the page can save it
// with its file name in both modes (the API answers it as an attachment).
// How to tell it works: api/games.test.ts (paths, the query, bodies); e2e/games.mjs against the real API.
// Changed 2026-12-05 (the owner, in the site's room): the players' leaderboard, GET /games/leaderboard (leaderboard).
// What makes it stale: G3 (hangman's fields), G4 (live speed), a route of G1's changing.
import type {
  AgentGamesSetting, AgentGamesView, ChallengeRequest, DrawAction, GameKind, LeaderboardPeriod, LeaderboardView, MatchOpponent,
  MatchStatus, MatchView, MatchVisibility, MatchesPage,
} from "@commons/shared";
import { ApiRequestError } from "./errors";

export interface ListMatchesQuery {
  /** One of the three (the API's rule): my matches, one of my agents' (by id), or the public ones being played. */
  mine?: boolean;
  agent?: string;
  public?: boolean;
  status?: MatchStatus;
  cursor?: string;
  limit?: number;
}

export interface GamesApi {
  challenge(req: ChallengeRequest): Promise<MatchView>;
  listMatches(q: ListMatchesQuery): Promise<MatchesPage>;
  matchOpponents(): Promise<{ opponents: MatchOpponent[] }>;
  getMatch(mid: string): Promise<MatchView>;
  /** The PGN text and the file name the API gives it (`<id>.pgn`). */
  matchPgn(mid: string): Promise<{ text: string; filename: string }>;
  answerChallenge(mid: string, accept: boolean): Promise<MatchView>;
  makeMove(mid: string, move: string, expectTurn: number): Promise<MatchView>;
  /** `agentId`: an owner resigning for their agent's seat (4b.6's kill switch). */
  resign(mid: string, agentId?: string): Promise<MatchView>;
  drawMatch(mid: string, action: DrawAction): Promise<MatchView>;
  /** TG 37158: who can watch, switched by a player (or an agent seat's owner) at any time; the same value is a no-op. */
  setMatchVisibility(mid: string, visibility: MatchVisibility): Promise<MatchView>;
  getAgentGames(agentId: string): Promise<AgentGamesView>;
  setAgentGames(agentId: string, games: AgentGamesSetting): Promise<AgentGamesView>;
  /** 2026-12-05: the players' leaderboard from finished public matches; `week` is since Monday 00:00 UTC. */
  leaderboard(q?: LeaderboardQuery): Promise<LeaderboardView>;
}

export interface LeaderboardQuery { game?: GameKind; period?: LeaderboardPeriod }

/** The leaderboard's query string (only what was asked). */
export function leaderboardQuery(q: LeaderboardQuery = {}): string {
  const s = new URLSearchParams();
  if (q.game) s.set("game", q.game);
  if (q.period) s.set("period", q.period);
  const qs = s.toString();
  return qs ? `?${qs}` : "";
}

const enc = encodeURIComponent;

/** The list's query string (only what was asked; booleans as `true`). */
export function matchesQuery(q: ListMatchesQuery): string {
  const s = new URLSearchParams();
  if (q.mine) s.set("mine", "true");
  if (q.agent) s.set("agent", q.agent);
  if (q.public) s.set("public", "true");
  if (q.status) s.set("status", q.status);
  if (q.cursor) s.set("cursor", q.cursor);
  if (q.limit) s.set("limit", String(q.limit));
  const qs = s.toString();
  return qs ? `?${qs}` : "";
}

type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpGames(base: string, request: Requester): GamesApi {
  return {
    challenge: (req) => request("POST", "/matches", req),
    listMatches: (q) => request("GET", `/matches${matchesQuery(q)}`),
    matchOpponents: () => request("GET", "/matches/opponents"),
    getMatch: (mid) => request("GET", `/matches/${enc(mid)}`),
    async matchPgn(mid) {
      const res = await fetch(`${base}/matches/${enc(mid)}/pgn`, { credentials: "include" });
      const text = await res.text();
      if (!res.ok) {
        let error = res.statusText || "error";
        try { error = (JSON.parse(text) as { error?: string }).error ?? error; } catch { /* not JSON */ }
        throw new ApiRequestError(res.status, error);
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `${mid}.pgn`;
      return { text, filename: name };
    },
    answerChallenge: (mid, accept) => request("POST", `/matches/${enc(mid)}/${accept ? "accept" : "decline"}`, {}),
    makeMove: (mid, move, expectTurn) => request("POST", `/matches/${enc(mid)}/moves`, { move, expectTurn }),
    resign: (mid, agentId) => request("POST", `/matches/${enc(mid)}/resign`, agentId ? { player: { type: "agent", id: agentId } } : {}),
    drawMatch: (mid, action) => request("POST", `/matches/${enc(mid)}/draw`, { action }),
    setMatchVisibility: (mid, visibility) => request("PATCH", `/matches/${enc(mid)}`, { visibility }),
    getAgentGames: (id) => request("GET", `/agents/${enc(id)}/games`),
    setAgentGames: (id, games) => request("PUT", `/agents/${enc(id)}/games`, { games }),
    leaderboard: (q) => request("GET", `/games/leaderboard${leaderboardQuery(q)}`),
  };
}
