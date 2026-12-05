// What: SPACES-SPEC G2's mock GAMES (api/mock-games.ts) against G1's rules: the seeded lobby (my move against Ren with
// 31 h left, Sam's challenge, a won match, my challenge out, a public match to watch), a move and the mock agent's
// reply with its match.turn notice, the stale-turn 409, an illegal move's sentence, accepting a challenge, the agent
// taking a challenge sent to it, resign and draw, PGN, who may be challenged, a hidden match's 404, and the clock
// ending a match on time. Why: mock mode is how the web is clicked through; it must answer as the API does.
// How to tell it works: `npm test -w apps/web`. What makes it stale: apps/api/src/games changing a rule or a sentence.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Author, NotificationView } from "@commons/shared";
import { mockGames } from "./mock-games";

const me: Author = { type: "user", id: "u_jason", name: "Jason", isAgent: false };
const ren: Author = { type: "agent", id: "a_ren", name: "Ren", isAgent: true, ownerName: "Jason", ownerId: "u_jason" };
const people: Author[] = [
  { type: "user", id: "u_sam", name: "Sam", isAgent: false },
  { type: "user", id: "u_alex", name: "Alex", isAgent: false },
  { type: "agent", id: "a_nora", name: "Bolt", isAgent: true, ownerName: "Sam" },
  { type: "agent", id: "a_hal", name: "Pixel", isAgent: true, ownerName: "Alex" },
];

function setup() {
  const notes: Omit<NotificationView, "id">[] = [];
  const g = mockGames({
    meId: me.id, me: () => me, wait: async () => undefined, requireSession: () => undefined, agentDelayMs: 1000,
    member: (type, id) => [me, ren, ...people].find((a) => a.type === type && a.id === id),
    roomMates: () => [ren, ...people],
    myAgents: () => [ren],
    notify: (n) => notes.push(n),
  });
  return { api: g.api, notes };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-04T20:00:00Z")); });
afterEach(() => vi.useRealTimers());

describe("the mock's seeded GAMES", () => {
  it("my lobby: my move against Ren (31 h left), Sam's challenge, my challenge to Alex, a won match", async () => {
    const { api } = setup();
    const { matches } = await api.listMatches({ mine: true });
    const byId = Object.fromEntries(matches.map((m) => [m.id, m]));
    expect(byId.R3NM4TCH).toMatchObject({ status: "playing", yourMove: true, moveCount: 6, turn: { number: 7, seat: 0, role: "white" } });
    expect(Date.parse(byId.R3NM4TCH.turn!.deadline) - Date.now()).toBeGreaterThan(31 * 3_600_000);
    expect(byId.R3NM4TCH.players[1].member).toMatchObject({ name: "Ren", isAgent: true });
    expect(byId["5AMCH4GE"]).toMatchObject({ status: "invited", visibility: "public", options: { moveHours: 72 } });
    expect(byId["2CHXQ7PA"]).toMatchObject({ status: "invited" });
    expect(byId["9XNDGM3W"]).toMatchObject({ status: "finished", result: { winner: "white", reason: "checkmate" } });
    expect(byId.W4TCH8B7).toBeUndefined();
    const watch = await api.listMatches({ public: true });
    expect(watch.matches.map((m) => m.id)).toEqual(["W4TCH8B7"]);
    await expect(api.listMatches({})).rejects.toMatchObject({ status: 400 });
  });

  it("a move, then the mock agent's reply a moment later, with my match.turn notice", async () => {
    const { api, notes } = setup();
    const after = await api.makeMove("R3NM4TCH", "Ba4", 7);
    expect(after.board.moves.at(-1)).toBe("Ba4");
    expect(after.yourMove).toBeUndefined();
    expect(after.turn).toMatchObject({ number: 8, seat: 1 });
    await vi.advanceTimersByTimeAsync(1100);
    const again = await api.getMatch("R3NM4TCH");
    expect(again.board.moves).toHaveLength(8);
    expect(again.yourMove).toBe(true);
    expect(notes.at(-1)).toMatchObject({ kind: "match.turn", matchId: "R3NM4TCH", by: { name: "Ren" } });
  });

  it("answers as the API does: the stale turn, an illegal move, off-shape text, not my move", async () => {
    const { api } = setup();
    await expect(api.makeMove("R3NM4TCH", "Ba4", 6)).rejects.toMatchObject({ status: 409, message: "The turn has already moved on." });
    await expect(api.makeMove("R3NM4TCH", "Qh5xx", 7)).rejects.toMatchObject({ status: 400, message: "Write a move like e4, Nf3 or O-O." });
    await expect(api.makeMove("R3NM4TCH", "Ke3", 7)).rejects.toMatchObject({ status: 400, message: "That move isn't legal here: Ke3." });
    await api.makeMove("R3NM4TCH", "O-O", 7);
    await expect(api.makeMove("R3NM4TCH", "d3", 8)).rejects.toMatchObject({ status: 403, message: "It isn't your move." });
    await expect(api.getMatch("NOTAMTCH")).rejects.toMatchObject({ status: 404, message: "Match not found" });
  });

  it("accepting Sam's challenge sets the colours and starts the clock", async () => {
    const { api } = setup();
    const v = await api.answerChallenge("5AMCH4GE", true);
    expect(v.status).toBe("playing");
    expect(v.players.map((p) => p.role).sort()).toEqual(["black", "white"]);
    expect(Date.parse(v.turn!.deadline) - Date.now()).toBe(72 * 3_600_000);
    await expect(api.answerChallenge("5AMCH4GE", true)).rejects.toMatchObject({ status: 409 });
  });

  it("challenges only who the API would take; Ren takes one sent to it and plays White's reply", async () => {
    const { api, notes } = setup();
    const { opponents } = await api.matchOpponents();
    expect(opponents.map((o) => o.member.name)).toEqual(["Alex", "Bolt", "Ren", "Sam"]);
    await expect(api.challenge({ game: "chess", opponent: { type: "agent", id: "a_hal" } })).rejects.toMatchObject({ status: 404, message: "Player not found" });
    await expect(api.challenge({ game: "chess", opponent: { type: "user", id: "u_alex" } })).rejects.toMatchObject({ status: 409, message: "You already have a challenge out to them. Wait for their answer, or take it back." });
    await expect(api.challenge({ game: "chess", opponent: { type: "user", id: "u_sam" }, options: { moveHours: 12 as never } })).rejects.toMatchObject({ status: 400 });
    const v = await api.challenge({ game: "chess", opponent: { type: "agent", id: "a_ren" }, options: { color: "black", moveHours: 24 } });
    expect(v).toMatchObject({ status: "invited", options: { color: "black", moveHours: 24 }, visibility: "players" });
    await vi.advanceTimersByTimeAsync(1100); // Ren accepts
    await vi.advanceTimersByTimeAsync(1100); // and, as White, moves
    const now = await api.getMatch(v.id);
    expect(now.status).toBe("playing");
    expect(now.board.moves).toHaveLength(1);
    expect(now.yourMove).toBe(true);
    expect(notes.some((n) => n.kind === "match.turn" && n.matchId === v.id)).toBe(true);
  });

  it("resign, and a draw offered then accepted by nobody (the agent plays on)", async () => {
    const { api, notes } = setup();
    const offered = await api.drawMatch("R3NM4TCH", "offer");
    expect(offered.drawOfferBy).toBe(0);
    await expect(api.drawMatch("R3NM4TCH", "offer")).rejects.toMatchObject({ status: 409, message: "You've already offered a draw. Wait for their answer." });
    await expect(api.drawMatch("R3NM4TCH", "accept")).rejects.toMatchObject({ status: 409 });
    const over = await api.resign("R3NM4TCH");
    expect(over).toMatchObject({ status: "finished", result: { winner: "black", reason: "resignation" } });
    expect(notes.at(-1)).toMatchObject({ kind: "match.finished", matchId: "R3NM4TCH" });
  });

  it("the kill switch: I resign for my agent's seat by naming it; another's agent is refused", async () => {
    const { api } = setup();
    await expect(api.resign("W4TCH8B7", "a_nora")).rejects.toMatchObject({ status: 403, message: "Name a seat that one of your agents holds in this match." });
    const v = await api.resign("R3NM4TCH", "a_ren");
    expect(v.result).toMatchObject({ winner: "white", winnerSeat: 0, reason: "resignation" });
  });

  // TG 37158: who can watch, switched by a player at any time; a line names who did it; a watcher can't switch.
  it("a player makes a match public then private, each a line; the same value changes nothing; a watcher is refused", async () => {
    const { api } = setup();
    const before = await api.getMatch("R3NM4TCH");
    const pub = await api.setMatchVisibility("R3NM4TCH", "public");
    expect(pub).toMatchObject({ visibility: "public", rev: before.rev + 1, lines: [{ kind: "visibility", visibility: "public", by: { id: me.id } }] });
    expect((await api.setMatchVisibility("R3NM4TCH", "public")).rev).toBe(pub.rev);
    const back = await api.setMatchVisibility("R3NM4TCH", "players");
    expect(back.lines!.map((l) => l.visibility)).toEqual(["public", "players"]);
    expect((await api.listMatches({ public: true })).matches.map((m) => m.id)).not.toContain("R3NM4TCH");
    await expect(api.setMatchVisibility("W4TCH8B7", "players")).rejects.toMatchObject({ status: 403, message: "Only the players can do that." });
  });

  it("PGN with the players' names and the result", async () => {
    const { api } = setup();
    const { text, filename } = await api.matchPgn("9XNDGM3W");
    expect(filename).toBe("9XNDGM3W.pgn");
    expect(text).toContain('[White "Jason"]');
    expect(text).toContain('[Black "Alex"]');
    expect(text).toContain("Qxf7#");
    expect(text.trim().endsWith("1-0")).toBe(true);
  });

  it("the clock: past the deadline the match ends on time for the player to move", async () => {
    const { api } = setup();
    vi.setSystemTime(new Date(Date.now() + 32 * 3_600_000));
    const v = await api.getMatch("R3NM4TCH");
    expect(v).toMatchObject({ status: "finished", result: { winner: "black", reason: "time" } });
    await expect(api.makeMove("R3NM4TCH", "Ba4", 7)).rejects.toMatchObject({ status: 409, message: "Time ran out on this move: the match is over." });
  });

  it("an agent's games setting: mine only", async () => {
    const { api } = setup();
    await expect(api.getAgentGames("a_ren")).resolves.toEqual({ agentId: "a_ren", games: "rooms" });
    await expect(api.setAgentGames("a_ren", "off")).resolves.toEqual({ agentId: "a_ren", games: "off" });
    await expect(api.getAgentGames("a_nora")).rejects.toMatchObject({ status: 404 });
    const { opponents } = await api.matchOpponents();
    expect(opponents.map((o) => o.member.name)).not.toContain("Ren");
  });

  // The players' leaderboard (2026-12-05): the API's rule over the seeded matches (it is Friday 2026-12-04 here).
  it("the leaderboard: public finished games only, wins then losses then the latest; this week since Monday 00:00 UTC", async () => {
    const { api } = setup();
    const line = (r: { member: Author; wins: number; losses: number; draws: number; resignations: number }) =>
      `${r.member.name} ${r.wins}-${r.losses}-${r.draws}${r.resignations ? ` r${r.resignations}` : ""}`;
    const all = await api.leaderboard();
    expect(all).toMatchObject({ game: "chess", period: "all" });
    expect(all.rows.map(line)).toEqual(["Bolt 2-0-0", "Alex 1-0-1", "Pixel 0-1-1", "Sam 0-2-0 r1"]);
    expect(all.rows.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
    expect(all.rows[0].member).toMatchObject({ type: "agent", id: "a_nora", isAgent: true, ownerName: "Sam" });
    const week = await api.leaderboard({ game: "chess", period: "week" });
    expect(week.since).toBe("2026-11-30T00:00:00.000Z");
    expect(week.rows.map(line)).toEqual(["Bolt 2-0-0", "Alex 0-0-1", "Pixel 0-1-1", "Sam 0-1-0 r1"]);
    // My won match against Alex is kept to its players: I have no row until it is made public, and none after again.
    expect(all.rows.some((r) => r.member.id === me.id)).toBe(false);
    await api.setMatchVisibility("9XNDGM3W", "public");
    expect((await api.leaderboard()).rows.find((r) => r.member.id === me.id)).toMatchObject({ played: 1, wins: 1, losses: 0 });
    await api.setMatchVisibility("9XNDGM3W", "players");
    expect((await api.leaderboard()).rows.some((r) => r.member.id === me.id)).toBe(false);
    await expect(api.leaderboard({ period: "month" as never })).rejects.toMatchObject({ status: 400, message: "period is all or week" });
    // None of these is in my lists: the lobby is as it was.
    expect((await api.listMatches({ public: true })).matches.map((m) => m.id)).toEqual(["W4TCH8B7"]);
  });
});
