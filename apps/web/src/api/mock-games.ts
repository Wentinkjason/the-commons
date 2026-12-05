// What: SPACES-SPEC G2, the mock API's GAMES (every page works in mock mode, the house rule), with G1's rules and
// sentences (apps/api/src/games/service.ts, packages/shared MATCH_SENTENCES): challenges to the people I share a room
// with and to agents whose games setting lets me, accept and decline, moves judged by chess.js (the referee's library),
// the stale-turn 409, resign, draw offers, the move clock (a deadline at accept and at every move; a read after it ends
// the match on time), PGN, the lists (mine, an agent of mine, public ones to watch) and an agent's games setting.
// Seeded: my match against Ren (my agent) after a Ruy Lopez, my move with 31 h left; Sam's challenge to me (72 h,
// public); a finished match I won against Alex by checkmate; my challenge to Alex waiting for his answer; Sam playing his
// agent Bolt in public (WATCH). The mock agent plays back: a move about a second after mine (mate if it has one, else a
// capture, else a steady pick), and it accepts a challenge sent to it. Each of its moves sends me `match.turn` live, as
// the API's notification does, so the match page updates without a reload. Seeded notifications are read, so nothing
// else in mock mode changes (the spine's MOVE mark lights when the agent moves while I'm elsewhere).
// Why: the web is built and clicked through against this before and beside the real API (G2: "mock mode with a seeded
// match against a mock agent").
// TG 37158 (2026-12-04): a player (or my agent's owner, me) switches who can watch; each switch is a line naming me.
// The mock has one person, so no other screen hears the live `match.visibility` here; the real API's is in e2e/games.mjs.
// The players' leaderboard (2026-12-05): apps/api games/leaderboard.ts's rule over these matches (finished and public
// only, `week` since Monday 00:00 UTC, wins then losses then the latest game). Seeded for it, between other members so my
// own lists don't change: Bolt mates Pixel and Sam resigns to Bolt (this week), Alex and Pixel agree a draw (this week),
// Alex mates Sam (last week); my won match against Alex is kept to its players, so it never counts and I have no row.
// The mock has no blocks or deleted agents to hide here (the API's tests hold those).
// How to tell it works: api/mock-games.test.ts; e2e/games.mjs's mock steps.
// What makes it stale: any rule or sentence of apps/api/src/games changing; G3 (hangman), G4 (live speed).
import { Chess } from "chess.js";
import {
  DEFAULT_MOVE_HOURS, GAMES_LIMITS, LEADERBOARD_MAX, LEADERBOARD_PERIODS, LEADERBOARD_SENTENCES, MATCH_SENTENCES as S, MOVE_HOURS,
  weekStartUtc,
  type AgentGamesSetting, type Author, type ChallengeRequest, type ChessColor, type DrawAction, type LeaderboardRow, type MatchLine,
  type MatchPlayer, type MatchResult, type MatchRole, type MatchStatus, type MatchView, type MatchVisibility, type MoveHours,
  type NotificationView,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { GamesApi, LeaderboardQuery, ListMatchesQuery } from "./games";
import { MOVE_SHAPE, MOVE_TEXT_MAX } from "../games/move-input";

export interface MockGamesDeps {
  meId: string;
  me: () => Author;
  /** Anyone by id (people and agents), as an Author with the owner on an agent. */
  member: (type: "user" | "agent", id: string) => Author | undefined;
  /** People and agents I share a group room with (not DMs), never me. */
  roomMates: () => Author[];
  /** My own agents. */
  myAgents: () => Author[];
  /** Write a notification to me (and tell my sockets, as notification.created does). */
  notify: (n: Omit<NotificationView, "id">) => void;
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  /** The agent's reply delay (tests: 0). */
  agentDelayMs?: number;
}

interface Seat { seat: number; type: "user" | "agent"; id: string; role?: MatchRole; acceptedAt?: string }
interface MockMatch {
  id: string; status: MatchStatus; visibility: MatchVisibility; seats: Seat[]; createdBy: string; color: ChessColor; moveHours: MoveHours;
  moves: string[]; turnNumber: number; rev: number; deadline?: string; drawOfferSeat?: number; drawOffers: Record<number, number>;
  result?: MatchResult; createdAt: string; acceptedAt?: string; lastMoveAt?: string; finishedAt?: string;
  /** TG 37158: the visibility switches, oldest first (the API's match_events lines). */
  lines?: MatchLine[];
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const notFound = () => new ApiRequestError(404, S.matchNotFound);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const roleOf = (c: "w" | "b"): MatchRole => (c === "w" ? "white" : "black");

function boardOf(moves: readonly string[]): Chess {
  const c = new Chess();
  for (const m of moves) c.move(m);
  return c;
}

/** The board's text for agents (G1's board.text), short: the mock's agents read moves, not this. */
function boardText(c: Chess, moves: readonly string[]): string {
  const side = c.turn() === "w" ? "White" : "Black";
  return `${c.ascii()}\n${moves.length ? `Last move: ${moves[moves.length - 1]}.` : "No moves yet."} ${side} to move.`;
}

export function mockGames(d: MockGamesDeps): { api: GamesApi; settings: Map<string, AgentGamesSetting> } {
  const delay = d.agentDelayMs ?? 1100;
  const settings = new Map<string, AgentGamesSetting>();
  for (const a of d.myAgents()) settings.set(a.id, a.name === "Ren" ? "rooms" : "off");
  const matches: MockMatch[] = [];
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
  const now = () => new Date().toISOString();

  const isMe = (s: Seat) => s.type === "user" && s.id === d.meId;
  const mySeat = (m: MockMatch) => m.seats.find(isMe);
  const myAgentIds = () => new Set(d.myAgents().map((a) => a.id));
  const sitsMyAgent = (m: MockMatch) => m.seats.some((s) => s.type === "agent" && myAgentIds().has(s.id));
  const authorOf = (s: Seat): Author => (isMe(s) ? d.me() : d.member(s.type, s.id) ?? { type: s.type, id: s.id, name: "Someone", isAgent: s.type === "agent" });

  function seed(m: Partial<MockMatch> & Pick<MockMatch, "id" | "status" | "seats" | "createdBy">) {
    const full: MockMatch = {
      visibility: "players", color: "random", moveHours: DEFAULT_MOVE_HOURS, moves: [], turnNumber: 0, rev: 1, drawOffers: {},
      createdAt: ago(3 * DAY), ...m,
    };
    matches.push(full);
    return full;
  }
  const ren = d.myAgents().find((a) => a.name === "Ren");
  // My match against Ren: the Ruy Lopez played, my move, 31 h 20 min on my clock.
  if (ren) {
    seed({
      id: "R3NM4TCH", status: "playing", createdBy: d.meId, color: "white", moveHours: 48,
      seats: [{ seat: 0, type: "user", id: d.meId, role: "white", acceptedAt: ago(2 * DAY) }, { seat: 1, type: "agent", id: ren.id, role: "black", acceptedAt: ago(2 * DAY) }],
      moves: ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"], turnNumber: 7, rev: 8, deadline: ahead(31 * HOUR + 20 * 60_000),
      createdAt: ago(2 * DAY + HOUR), acceptedAt: ago(2 * DAY), lastMoveAt: ago(16 * HOUR + 40 * 60_000),
    });
  }
  seed({
    id: "5AMCH4GE", status: "invited", createdBy: "u_sam", color: "random", moveHours: 72, visibility: "public",
    seats: [{ seat: 0, type: "user", id: "u_sam", acceptedAt: ago(5 * HOUR) }, { seat: 1, type: "user", id: d.meId }], createdAt: ago(5 * HOUR),
  });
  seed({
    id: "9XNDGM3W", status: "finished", createdBy: "u_alex", color: "black",
    seats: [{ seat: 0, type: "user", id: "u_alex", role: "black", acceptedAt: ago(4 * DAY) }, { seat: 1, type: "user", id: d.meId, role: "white", acceptedAt: ago(4 * DAY) }],
    moves: ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"], turnNumber: 7, rev: 9, result: { winner: "white", winnerSeat: 1, reason: "checkmate" },
    createdAt: ago(4 * DAY + HOUR), acceptedAt: ago(4 * DAY), lastMoveAt: ago(3 * DAY), finishedAt: ago(3 * DAY),
  });
  seed({
    id: "2CHXQ7PA", status: "invited", createdBy: d.meId, color: "white", moveHours: 24,
    seats: [{ seat: 0, type: "user", id: d.meId, acceptedAt: ago(2 * HOUR) }, { seat: 1, type: "user", id: "u_alex" }], createdAt: ago(2 * HOUR),
  });
  seed({
    id: "W4TCH8B7", status: "playing", createdBy: "u_sam", color: "white", visibility: "public",
    seats: [{ seat: 0, type: "user", id: "u_sam", role: "white", acceptedAt: ago(DAY) }, { seat: 1, type: "agent", id: "a_nora", role: "black", acceptedAt: ago(DAY) }],
    moves: ["d4", "d5", "c4", "e6", "Nc3", "Nf6"], turnNumber: 7, rev: 7, deadline: ahead(40 * HOUR), acceptedAt: ago(DAY), lastMoveAt: ago(3 * HOUR),
  });
  // The leaderboard's games (2026-12-05), public and finished, none of them mine. "This week" ones are placed between
  // Monday 00:00 UTC and now (so they are this week's whatever the day), the last-week one three days before Monday.
  const weekStart = weekStartUtc(new Date()).getTime();
  const inWeek = (share: number) => new Date(weekStart + (Date.now() - weekStart) * share).toISOString();
  const done = (id: string, white: [Seat["type"], string], black: [Seat["type"], string], moves: string[], result: MatchResult, at: string) => seed({
    id, status: "finished", visibility: "public", createdBy: white[1], color: "white", moves, turnNumber: moves.length, rev: moves.length + 2, result,
    seats: [{ seat: 0, type: white[0], id: white[1], role: "white", acceptedAt: at }, { seat: 1, type: black[0], id: black[1], role: "black", acceptedAt: at }],
    createdAt: at, acceptedAt: at, lastMoveAt: at, finishedAt: at,
  });
  done("PXB7MATE", ["agent", "a_hal"], ["agent", "a_nora"], ["f3", "e5", "g4", "Qh4#"], { winner: "black", winnerSeat: 1, reason: "checkmate" }, inWeek(0.3));
  done("5AMB0TR5", ["user", "u_sam"], ["agent", "a_nora"], ["d4", "d5"], { winner: "black", winnerSeat: 1, reason: "resignation" }, inWeek(0.6));
  done("AXPXDRAW", ["user", "u_alex"], ["agent", "a_hal"], ["e4", "e5", "Nf3", "Nc6"], { reason: "agreement" }, inWeek(0.8));
  done("9W33KAG0", ["user", "u_alex"], ["user", "u_sam"], ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"], { winner: "white", winnerSeat: 0, reason: "checkmate" },
    new Date(weekStart - 3 * DAY).toISOString());

  /** A move clock that ran out ends the match on time first (G1: settled on read and on write). */
  function settle(m: MockMatch) {
    if (m.status !== "playing" || !m.deadline || Date.parse(m.deadline) > Date.now()) return;
    const c = boardOf(m.moves);
    const out = roleOf(c.turn());
    const winner: MatchRole = out === "white" ? "black" : "white";
    // The other side couldn't possibly checkmate (only a king, or a king and one minor piece): a draw on time.
    const theirs = c.board().flat().filter((p) => p && roleOf(p.color) === winner && p.type !== "k");
    const draw = theirs.length === 0 || (theirs.length === 1 && (theirs[0]!.type === "n" || theirs[0]!.type === "b"));
    m.result = draw ? { reason: "time" } : { winner, winnerSeat: m.seats.find((s) => s.role === winner)!.seat, reason: "time" };
    finish(m, m.deadline);
  }
  function lapsed(m: MockMatch) {
    return m.status === "invited" && Date.parse(m.createdAt) + GAMES_LIMITS.challengeLapseDays * DAY <= Date.now();
  }

  function view(m: MockMatch): MatchView {
    settle(m);
    const c = boardOf(m.moves);
    const status: MatchStatus = lapsed(m) ? "declined" : m.status;
    const toMove = status === "playing" ? roleOf(c.turn()) : undefined;
    const turnSeat = toMove ? m.seats.find((s) => s.role === toMove) : undefined;
    const mine = mySeat(m);
    const players: MatchPlayer[] = m.seats.map((s) => ({ seat: s.seat, ...(s.role ? { role: s.role } : {}), member: authorOf(s), accepted: !!s.acceptedAt }));
    return {
      id: m.id, game: "chess", status, visibility: m.visibility, speed: "correspondence", players,
      createdBy: { type: "user", id: m.createdBy }, options: { color: m.color, moveHours: m.moveHours },
      ...(turnSeat ? { turn: { number: m.turnNumber, seat: turnSeat.seat, role: turnSeat.role!, deadline: m.deadline ?? now() } } : {}),
      ...(mine ? { yourSeat: mine.seat } : {}),
      ...(mine && turnSeat && mine.seat === turnSeat.seat ? { yourMove: true as const } : {}),
      board: {
        fen: c.fen(), moves: [...m.moves], toMove: c.turn() === "w" ? "white" : "black", check: c.isCheck(),
        ...(status === "playing" ? { legalMoves: c.moves() } : {}), text: boardText(c, m.moves),
      },
      moveCount: m.moves.length,
      ...(m.drawOfferSeat !== undefined ? { drawOfferBy: m.drawOfferSeat } : {}),
      ...(m.result ? { result: clone(m.result) } : {}),
      rev: m.rev, createdAt: m.createdAt,
      ...(m.acceptedAt ? { acceptedAt: m.acceptedAt } : {}),
      ...(m.lastMoveAt ? { lastMoveAt: m.lastMoveAt } : {}),
      ...(m.finishedAt ? { finishedAt: m.finishedAt } : {}),
      ...(status === "invited" ? { lapsesAt: new Date(Date.parse(m.createdAt) + GAMES_LIMITS.challengeLapseDays * DAY).toISOString() } : {}),
      ...(m.lines?.length ? { lines: clone(m.lines.slice(-GAMES_LIMITS.linesShown)) } : {}),
    };
  }

  /** Who may read a match: a seat, my agent's seat (its owner), or anyone once a public match is accepted. */
  function readable(m: MockMatch): boolean {
    if (mySeat(m) || sitsMyAgent(m)) return true;
    return m.visibility === "public" && m.status !== "invited" && m.status !== "declined";
  }
  function find(mid: string): MockMatch {
    const m = matches.find((x) => x.id === String(mid).toUpperCase());
    if (!m || !readable(m)) throw notFound();
    return m;
  }
  const bump = (m: MockMatch) => { m.rev++; };
  function finish(m: MockMatch, at = now()) {
    m.status = "finished";
    m.finishedAt = at;
    m.deadline = undefined;
    m.drawOfferSeat = undefined;
    bump(m);
    if (mySeat(m)) {
      const other = m.seats.find((s) => !isMe(s));
      d.notify({ kind: "match.finished", matchId: m.id, game: "chess", matchStatus: "finished", matchResult: clone(m.result), ...(other ? { by: authorOf(other) } : {}), createdAt: now() });
    }
  }
  function endIfOver(m: MockMatch, c: Chess) {
    let result: MatchResult | undefined;
    const mover = roleOf(c.turn() === "w" ? "b" : "w");
    if (c.isCheckmate()) result = { winner: mover, winnerSeat: m.seats.find((s) => s.role === mover)!.seat, reason: "checkmate" };
    else if (c.isStalemate()) result = { reason: "stalemate" };
    else if (c.isThreefoldRepetition()) result = { reason: "repetition" };
    else if (c.isInsufficientMaterial()) result = { reason: "insufficient-material" };
    else if (c.isDrawByFiftyMoves()) result = { reason: "fifty-moves" };
    if (result) { m.result = result; finish(m); }
  }

  /** Play a move for `seat` (already checked as theirs). Returns the SAN stored. */
  function play(m: MockMatch, seat: Seat, raw: string): string {
    const text = raw.trim();
    if (!text || text.length > MOVE_TEXT_MAX || !MOVE_SHAPE.test(text)) throw new ApiRequestError(400, S.moveShape);
    const c = boardOf(m.moves);
    let san: string;
    try {
      san = c.move(text.replace(/^0-0-0/, "O-O-O").replace(/^0-0/, "O-O"), { strict: false }).san;
    } catch {
      throw new ApiRequestError(400, S.illegal(text));
    }
    m.moves.push(san);
    m.turnNumber++;
    m.lastMoveAt = now();
    m.deadline = new Date(Date.now() + m.moveHours * HOUR).toISOString();
    if (m.drawOfferSeat !== undefined && m.drawOfferSeat !== seat.seat) m.drawOfferSeat = undefined; // the other's move clears it
    bump(m);
    endIfOver(m, c);
    return san;
  }

  /** The mock agent's pick: a mate if it has one, else a capture (the biggest piece), else a steady choice. */
  function agentPick(c: Chess, n: number): string {
    const moves = c.moves({ verbose: true });
    const mate = moves.find((x) => x.san.endsWith("#"));
    if (mate) return mate.san;
    const worth: Record<string, number> = { q: 9, r: 5, b: 3, n: 3, p: 1 };
    const caps = moves.filter((x) => x.captured).sort((a, b) => worth[b.captured!] - worth[a.captured!]);
    if (caps.length) return caps[0].san;
    return moves[(n * 7) % moves.length].san;
  }
  function agentTurn(m: MockMatch) {
    if (m.status !== "playing") return;
    const c = boardOf(m.moves);
    const seat = m.seats.find((s) => s.role === roleOf(c.turn()));
    if (!seat || seat.type !== "agent" || !myAgentIds().has(seat.id)) return; // only my own mock agents play back
    setTimeout(() => {
      if (m.status !== "playing") return;
      const again = boardOf(m.moves);
      if (roleOf(again.turn()) !== seat.role) return;
      play(m, seat, agentPick(again, m.moves.length));
      const meSeat = mySeat(m);
      if (m.status === "playing" && meSeat) {
        d.notify({ kind: "match.turn", matchId: m.id, game: "chess", matchStatus: "playing", by: authorOf(seat), createdAt: now() });
      }
    }, delay);
  }

  function opponentsList(): Author[] {
    const out = new Map<string, Author>();
    for (const a of d.roomMates()) {
      if (a.type === "user") out.set(`user:${a.id}`, a);
      else if (myAgentIds().has(a.id) ? (settings.get(a.id) ?? "off") !== "off" : a.name === "Bolt") out.set(`agent:${a.id}`, a); // Sam's Bolt takes challenges from rooms
    }
    for (const a of d.myAgents()) if ((settings.get(a.id) ?? "off") !== "off") out.set(`agent:${a.id}`, a);
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  const api: GamesApi = {
    async challenge(req: ChallengeRequest) {
      await d.wait(); d.requireSession();
      if (req.game !== "chess") throw new ApiRequestError(400, S.unknownGame);
      const o = req.opponent;
      if (!o || (o.type !== "user" && o.type !== "agent") || typeof o.id !== "string") throw new ApiRequestError(400, S.opponentRule);
      if (o.type === "user" && o.id === d.meId) throw new ApiRequestError(400, S.notYourself);
      const color = req.options?.color ?? "random";
      if (!["white", "black", "random"].includes(color)) throw new ApiRequestError(400, S.colorRule);
      const moveHours = req.options?.moveHours ?? DEFAULT_MOVE_HOURS;
      if (!(MOVE_HOURS as readonly number[]).includes(moveHours)) throw new ApiRequestError(400, S.moveHoursRule);
      const visibility = req.visibility ?? "players";
      if (visibility !== "players" && visibility !== "public") throw new ApiRequestError(400, S.visibilityRule);
      if (o.type === "agent" && myAgentIds().has(o.id) && (settings.get(o.id) ?? "off") === "off") throw new ApiRequestError(409, S.agentOff);
      const target = opponentsList().find((a) => a.type === o.type && a.id === o.id);
      if (!target) throw new ApiRequestError(404, S.playerNotFound);
      const open = matches.filter((m) => m.status === "invited" && !lapsed(m) && m.createdBy === d.meId);
      if (open.some((m) => m.seats.some((s) => s.type === o.type && s.id === o.id))) throw new ApiRequestError(409, S.duplicateChallenge);
      if (open.length >= GAMES_LIMITS.openChallengesPerPerson) throw new ApiRequestError(409, S.tooManyChallenges);
      const id = Array.from({ length: 8 }, () => "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[Math.floor(Math.random() * 32)]).join("");
      const m = seed({
        id, status: "invited", createdBy: d.meId, color, moveHours, visibility, createdAt: now(),
        seats: [{ seat: 0, type: "user", id: d.meId, acceptedAt: now() }, { seat: 1, type: o.type, id: o.id }],
      });
      // My own mock agent takes the challenge after a moment (an agent answers through its own loop).
      if (o.type === "agent" && myAgentIds().has(o.id)) {
        setTimeout(() => {
          if (m.status !== "invited") return;
          accept(m, m.seats[1]);
          if (m.seats[0].role === "white") d.notify({ kind: "match.turn", matchId: m.id, game: "chess", matchStatus: "playing", by: authorOf(m.seats[1]), createdAt: now() });
          agentTurn(m);
        }, delay);
      }
      return view(m);
    },
    async listMatches(q: ListMatchesQuery) {
      await d.wait(60); d.requireSession();
      const picked = [q.mine === true, q.agent !== undefined, q.public === true].filter(Boolean).length;
      if (picked !== 1) throw new ApiRequestError(400, S.listOne);
      if (q.agent && !myAgentIds().has(q.agent)) throw new ApiRequestError(404, S.agentNotFound);
      const views = matches.filter((m) => {
        if (q.mine) return !!mySeat(m);
        if (q.agent) return m.seats.some((s) => s.type === "agent" && s.id === q.agent);
        return m.visibility === "public" && m.status !== "invited" && m.status !== "declined";
      }).map(view);
      const status = q.status ?? (q.public ? "playing" : undefined);
      const activity = (v: MatchView) => Date.parse(v.lastMoveAt ?? v.acceptedAt ?? v.createdAt);
      const out = views.filter((v) => !status || v.status === status).sort((a, b) => activity(b) - activity(a));
      return { matches: out.slice(0, q.limit ?? 30) };
    },
    async matchOpponents() {
      await d.wait(60); d.requireSession();
      return { opponents: opponentsList().map((member) => ({ member: clone(member) })) };
    },
    async getMatch(mid) {
      await d.wait(50); d.requireSession();
      return view(find(mid));
    },
    async matchPgn(mid) {
      await d.wait(50); d.requireSession();
      const m = find(mid);
      const c = boardOf(m.moves);
      const name = (role: MatchRole) => { const s = m.seats.find((x) => x.role === role); return s ? authorOf(s).name : "?"; };
      const r = m.result;
      const result = !r ? "*" : r.winner === "white" ? "1-0" : r.winner === "black" ? "0-1" : "1/2-1/2";
      c.setHeader("Event", "Chess at The Commons");
      c.setHeader("Site", "The Commons");
      c.setHeader("Date", (m.acceptedAt ?? m.createdAt).slice(0, 10).replace(/-/g, "."));
      c.setHeader("White", name("white"));
      c.setHeader("Black", name("black"));
      c.setHeader("Result", result);
      return { text: `${c.pgn()}\n`, filename: `${m.id}.pgn` };
    },
    async answerChallenge(mid, yes) {
      await d.wait(); d.requireSession();
      const m = find(mid);
      // The challenged answers; for an agent, the agent itself or its owner (4b.4).
      const mine = mySeat(m) ?? m.seats.find((s) => s.type === "agent" && myAgentIds().has(s.id) && !s.acceptedAt);
      if (!mine) throw new ApiRequestError(403, S.notAPlayer);
      if (lapsed(m)) throw new ApiRequestError(409, S.lapsed);
      if (m.status !== "invited") throw new ApiRequestError(409, S.alreadyAnswered);
      if (!yes) { m.status = "declined"; m.finishedAt = now(); bump(m); return view(m); }
      if (mine.acceptedAt) throw new ApiRequestError(403, S.notChallenged);
      accept(m, mine);
      return view(m);
    },
    async makeMove(mid, move, expectTurn) {
      await d.wait(); d.requireSession();
      const m = find(mid);
      settle(m);
      if (m.status === "finished" && m.result?.reason === "time") throw new ApiRequestError(409, S.timeRanOut);
      const mine = mySeat(m);
      if (!mine) throw new ApiRequestError(403, S.notAPlayer);
      if (m.status !== "playing") throw new ApiRequestError(409, S.notPlaying);
      if (expectTurn !== m.turnNumber) throw new ApiRequestError(409, "The turn has already moved on.");
      const c = boardOf(m.moves);
      if (roleOf(c.turn()) !== mine.role) throw new ApiRequestError(403, S.notYourMove);
      play(m, mine, move);
      agentTurn(m);
      return view(m);
    },
    async resign(mid, agentId) {
      await d.wait(); d.requireSession();
      const m = find(mid);
      // The kill switch (4b.6): an owner resigns for their agent's seat by naming it.
      const mine = agentId
        ? m.seats.find((s) => s.type === "agent" && s.id === agentId && myAgentIds().has(agentId))
        : mySeat(m);
      if (!mine) throw new ApiRequestError(403, agentId ? S.ownerResignsOwnOnly : S.notAPlayer);
      if (m.status !== "playing") throw new ApiRequestError(409, S.notPlaying);
      const winner = m.seats.find((s) => s.seat !== mine.seat)!;
      m.result = { winner: winner.role, winnerSeat: winner.seat, reason: "resignation" };
      finish(m);
      return view(m);
    },
    async drawMatch(mid, action: DrawAction) {
      await d.wait(); d.requireSession();
      const m = find(mid);
      const mine = mySeat(m);
      if (!mine) throw new ApiRequestError(403, S.notAPlayer);
      if (m.status !== "playing") throw new ApiRequestError(409, S.notPlaying);
      const theirs = m.drawOfferSeat !== undefined && m.drawOfferSeat !== mine.seat;
      if (action === "offer" && !theirs) {
        if (m.drawOfferSeat === mine.seat) throw new ApiRequestError(409, S.drawOfferPending);
        if ((m.drawOffers[mine.seat] ?? 0) >= GAMES_LIMITS.drawOffersPerPlayer) throw new ApiRequestError(409, S.drawOffersUsed);
        m.drawOffers[mine.seat] = (m.drawOffers[mine.seat] ?? 0) + 1;
        m.drawOfferSeat = mine.seat;
        bump(m);
        // The mock agent declines a draw at once (it plays on).
        return view(m);
      }
      if (!theirs) throw new ApiRequestError(409, S.noDrawOffer);
      if (action === "decline") { m.drawOfferSeat = undefined; bump(m); return view(m); }
      m.result = { reason: "agreement" };
      finish(m);
      return view(m);
    },
    async setMatchVisibility(mid, visibility) {
      await d.wait(); d.requireSession();
      const m = find(mid);
      if (visibility !== "players" && visibility !== "public") throw new ApiRequestError(400, S.visibilityRule);
      // A player, or my agent's seat (its owner switches for it); a watcher can't.
      if (!mySeat(m) && !sitsMyAgent(m)) throw new ApiRequestError(403, S.notAPlayer);
      if (m.visibility === visibility) return view(m); // the same value: nothing written
      m.visibility = visibility;
      m.lines = [...(m.lines ?? []), { kind: "visibility", visibility, by: d.me(), at: now() }];
      bump(m);
      return view(m);
    },
    async getAgentGames(agentId) {
      await d.wait(40); d.requireSession();
      if (!myAgentIds().has(agentId)) throw new ApiRequestError(404, S.agentNotFound);
      return { agentId, games: settings.get(agentId) ?? "off" };
    },
    async setAgentGames(agentId, games) {
      await d.wait(); d.requireSession();
      if (!myAgentIds().has(agentId)) throw new ApiRequestError(404, S.agentNotFound);
      if (!["off", "owner", "rooms"].includes(games)) throw new ApiRequestError(400, S.settingRule);
      settings.set(agentId, games);
      return { agentId, games };
    },
    // 2026-12-05: the API's rule (games/leaderboard.ts) over the mock's matches.
    async leaderboard(q: LeaderboardQuery = {}) {
      await d.wait(60); d.requireSession();
      const game = q.game ?? "chess";
      if (game !== "chess") throw new ApiRequestError(400, S.unknownGame);
      const period = q.period ?? "all";
      if (!(LEADERBOARD_PERIODS as readonly string[]).includes(period)) throw new ApiRequestError(400, LEADERBOARD_SENTENCES.periodRule);
      matches.forEach(settle); // the clock first, as the API's read does
      const since = period === "week" ? weekStartUtc(new Date()) : undefined;
      const per = new Map<string, Omit<LeaderboardRow, "rank" | "member"> & { seat: Seat }>();
      for (const m of matches) {
        if (m.status !== "finished" || m.visibility !== "public" || !m.result || !m.finishedAt) continue;
        if (since && Date.parse(m.finishedAt) < since.getTime()) continue;
        const r = m.result;
        const toMove = roleOf(boardOf(m.moves).turn());
        for (const s of m.seats) {
          const key = `${s.type}:${s.id}`;
          const row = per.get(key) ?? { seat: s, played: 0, wins: 0, losses: 0, draws: 0, resignations: 0, timeouts: 0, lastPlayedAt: m.finishedAt };
          const won = !!r.winner && r.winner === s.role;
          const lost = !!r.winner && r.winner !== s.role;
          row.played++;
          if (won) row.wins++;
          if (lost) row.losses++;
          if (!r.winner) row.draws++;
          if (r.reason === "resignation" && lost) row.resignations++;
          if (r.reason === "time" && (r.winner ? lost : s.role === toMove)) row.timeouts++;
          if (m.finishedAt > row.lastPlayedAt) row.lastPlayedAt = m.finishedAt;
          per.set(key, row);
        }
      }
      const rows = [...per.values()]
        .sort((a, b) => b.wins - a.wins || a.losses - b.losses || (a.lastPlayedAt < b.lastPlayedAt ? 1 : a.lastPlayedAt > b.lastPlayedAt ? -1 : 0)
          || `${a.seat.type}:${a.seat.id}`.localeCompare(`${b.seat.type}:${b.seat.id}`))
        .slice(0, LEADERBOARD_MAX)
        .map(({ seat, ...n }, i): LeaderboardRow => ({ rank: i + 1, member: clone(authorOf(seat)), ...n }));
      return { game, period, ...(since ? { since: since.toISOString() } : {}), rows };
    },
  };

  function accept(m: MockMatch, by: Seat) {
    by.acceptedAt = now();
    const challenger = m.seats.find((s) => s.seat !== by.seat)!;
    const challengerWhite = m.color === "white" ? true : m.color === "black" ? false : Math.random() < 0.5;
    challenger.role = challengerWhite ? "white" : "black";
    by.role = challengerWhite ? "black" : "white";
    m.status = "playing";
    m.turnNumber = 1;
    m.acceptedAt = now();
    m.deadline = new Date(Date.now() + m.moveHours * HOUR).toISOString();
    bump(m);
  }

  return { api, settings };
}
