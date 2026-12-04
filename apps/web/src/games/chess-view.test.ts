// What: SPACES-SPEC G2's board derivations (games/chess-view.ts) and a match in words (games/match-words.ts): pieces
// from a FEN, the last move replayed from SAN, the king in check, a square's words, the move list in pairs with its
// #move-n numbers, which side is at the bottom; whose move, a challenge either way, every ending in a sentence (mine as
// "You"), and the lobby's sections.
// Why: both boards, the lobby, the rail and the PLAY tab read these.
// How to tell it works: `npm test -w apps/web`. What makes it stale: MatchView or MATCH_END_REASONS changing.
import { describe, expect, it } from "vitest";
import type { MatchView } from "@commons/shared";
import { bottomSide, checkSquare, lastMoveOf, moveRows, moveText, mySide, piecesOf, squareWords } from "./chess-view";
import { challengedMe, lobbySections, opponentOf, pairWords, resultWords, statusWords } from "./match-words";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const person = (id: string, name: string) => ({ type: "user" as const, id, name, isAgent: false });
const ren = { type: "agent" as const, id: "a1", name: "Ren", isAgent: true, ownerName: "Jason" };

function view(over: Partial<MatchView> = {}): MatchView {
  return {
    id: "ABCDEFGH", game: "chess", status: "playing", visibility: "players", speed: "correspondence",
    players: [{ seat: 0, role: "white", accepted: true, member: person("u1", "Jason") }, { seat: 1, role: "black", accepted: true, member: ren }],
    createdBy: { type: "user", id: "u1" }, options: { color: "white", moveHours: 48 },
    turn: { number: 1, seat: 0, role: "white", deadline: "2026-12-06T00:00:00Z" }, yourSeat: 0, yourMove: true,
    board: { fen: START, moves: [], toMove: "white", check: false, text: "" }, moveCount: 0, rev: 1, createdAt: "2026-12-04T00:00:00Z",
    ...over,
  };
}

describe("the board", () => {
  it("reads 32 pieces from the starting FEN, White's king on e1 and Black's queen on d8", () => {
    const p = piecesOf(START);
    expect(Object.keys(p)).toHaveLength(32);
    expect(p.e1).toEqual({ kind: "K", side: "white" });
    expect(p.d8).toEqual({ kind: "Q", side: "black" });
    expect(p.e4).toBeUndefined();
  });
  it("replays the SAN list for the last move's squares", () => {
    expect(lastMoveOf([])).toBeUndefined();
    expect(lastMoveOf(["e4", "e5", "Nf3"])).toEqual({ from: "g1", to: "f3", san: "Nf3" });
    expect(lastMoveOf(["e4", "e5", "O-O"])).toBeUndefined(); // not a legal list: nothing outlined
  });
  it("finds the king in check (the side to move's)", () => {
    const fen = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3"; // fool's mate
    expect(checkSquare(fen, true)).toBe("e1");
    expect(checkSquare(fen, false)).toBeUndefined();
  });
  it("says a square for a screen reader", () => {
    expect(squareWords("e4", { kind: "P", side: "white" })).toBe("e4, white pawn");
    expect(squareWords("e5", undefined)).toBe("e5, empty");
  });
  it("pairs the moves with their #move-n numbers", () => {
    expect(moveRows(["e4", "e5", "Nf3"])).toEqual([
      { n: 1, white: { san: "e4", index: 1 }, black: { san: "e5", index: 2 } },
      { n: 2, white: { san: "Nf3", index: 3 } },
    ]);
    expect(moveText(["e4", "e5", "Nf3"])).toBe("1. e4 e5 2. Nf3");
  });
  it("puts my colour at the bottom, White for a watcher or before colours are drawn", () => {
    const black = view({ players: [{ seat: 0, role: "black", accepted: true, member: person("u1", "Jason") }, { seat: 1, role: "white", accepted: true, member: ren }] });
    expect(bottomSide(black)).toBe("black");
    expect(mySide(black)).toBe("black");
    expect(bottomSide(view({ yourSeat: undefined }))).toBe("white");
    expect(mySide(view({ players: [{ seat: 0, accepted: true, member: person("u1", "Jason") }, { seat: 1, accepted: false, member: ren }] }))).toBeUndefined();
  });
});

describe("a match in words", () => {
  it("whose move", () => {
    expect(statusWords(view())).toBe("YOUR MOVE");
    expect(statusWords(view({ yourMove: undefined, turn: { number: 2, seat: 1, role: "black", deadline: "x" } }))).toBe("Waiting for Ren");
  });
  it("a challenge, from either side", () => {
    const invited = view({ status: "invited", turn: undefined, yourMove: undefined,
      players: [{ seat: 0, accepted: true, member: person("u2", "Sam") }, { seat: 1, accepted: false, member: person("u1", "Jason") }], yourSeat: 1 });
    expect(statusWords(invited)).toBe("CHALLENGE: YOUR ANSWER");
    expect(challengedMe(invited)).toBe(true);
    const sent = { ...invited, yourSeat: 0 };
    expect(statusWords(sent)).toBe("Waiting for Jason to answer");
    expect(challengedMe(sent)).toBe(false);
    expect(statusWords({ ...invited, status: "declined" })).toBe("Declined");
  });
  it("every ending in one sentence, mine as You", () => {
    const fin = (result: MatchView["result"], over: Partial<MatchView> = {}) => statusWords(view({ status: "finished", turn: undefined, yourMove: undefined, result, ...over }));
    expect(fin({ winner: "white", winnerSeat: 0, reason: "checkmate" })).toBe("You won by checkmate.");
    expect(fin({ winner: "black", winnerSeat: 1, reason: "checkmate" })).toBe("Ren won by checkmate.");
    expect(fin({ winner: "black", winnerSeat: 1, reason: "resignation" })).toBe("You resigned. Ren won.");
    expect(fin({ winner: "white", winnerSeat: 0, reason: "time" })).toBe("Ren's time ran out. You won on time.");
    expect(fin({ winner: "black", reason: "time" })).toBe("Your time ran out. Ren won on time.");
    expect(fin({ reason: "stalemate" })).toBe("Draw by stalemate.");
    expect(fin({ reason: "repetition" })).toBe("Draw by threefold repetition.");
    expect(fin({ reason: "fifty-moves" })).toBe("Draw by the fifty-move rule.");
    expect(fin({ reason: "insufficient-material" })).toBe("Draw: neither side can checkmate.");
    expect(fin({ reason: "agreement" })).toBe("Draw by agreement.");
    // A draw on time: the player to move ran out, and the other couldn't possibly checkmate.
    expect(fin({ reason: "time" }, { board: { fen: START, moves: [], toMove: "black", check: false, text: "" } }))
      .toBe("Draw: Ren's time ran out, but you couldn't checkmate.");
    expect(resultWords(view({ result: { reason: "time" }, yourSeat: undefined, board: { fen: START, moves: [], toMove: "white", check: false, text: "" } })))
      .toBe("Draw: Jason's time ran out, but Ren couldn't checkmate.");
  });
  it("the other player, and a watcher's pair", () => {
    expect(opponentOf(view())?.member.name).toBe("Ren");
    expect(opponentOf(view({ yourSeat: 1 }))?.member.name).toBe("Jason");
    expect(pairWords(view())).toBe("Jason v Ren");
  });
  it("sorts the lobby: my move, challenges both ways, being played, finished, and WATCH without mine", () => {
    const mine = [
      view({ id: "A" }),
      view({ id: "B", yourMove: undefined, turn: { number: 2, seat: 1, role: "black", deadline: "x" } }),
      view({ id: "C", status: "invited", yourMove: undefined, turn: undefined, yourSeat: 1, players: [{ seat: 0, accepted: true, member: person("u2", "Sam") }, { seat: 1, accepted: false, member: person("u1", "Jason") }] }),
      view({ id: "D", status: "invited", yourMove: undefined, turn: undefined, players: [{ seat: 0, accepted: true, member: person("u1", "Jason") }, { seat: 1, accepted: false, member: person("u3", "Alex") }] }),
      view({ id: "E", status: "finished", yourMove: undefined, turn: undefined, result: { reason: "agreement" } }),
      view({ id: "F", status: "declined", yourMove: undefined, turn: undefined }),
    ];
    const watch = [view({ id: "A" }), view({ id: "W", yourSeat: undefined, yourMove: undefined })];
    const s = lobbySections(mine, watch);
    expect(s.yourMove.map((m) => m.id)).toEqual(["A"]);
    expect(s.challengesToMe.map((m) => m.id)).toEqual(["C"]);
    expect(s.challengesFromMe.map((m) => m.id)).toEqual(["D"]);
    expect(s.playing.map((m) => m.id)).toEqual(["B"]);
    expect(s.finished.map((m) => m.id)).toEqual(["E"]);
    expect(s.watch.map((m) => m.id)).toEqual(["W"]);
  });
});
