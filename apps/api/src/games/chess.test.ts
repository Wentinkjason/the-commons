// What: SPACES-SPEC G1's chess module (games/chess.ts) on its own: the start, the colours it deals, a move's three
// answers (taken in SAN, the shape refusal that never echoes, the position's refusal that names the move), every board
// ending chess.js decides (checkmate either way, stalemate, threefold repetition, the fifty-move rule, insufficient
// material), the view (legal moves only while playing), the PGN (tags escaped), and replay giving the same state.
// Changed 2026-12-04 (Jason, TG 37198): board.text's material line (captured pieces and the lead), right after the
// pieces, including Black ahead and a promotion.
// Why: the server is the referee; this is the referee's rulebook, tested without a database.
// How to tell it works: `npm test -w apps/api -- games/chess`.
// What makes it stale: a chess.js upgrade (its parser and its endings), G4 (a flag fall).
import { describe, expect, it } from "vitest";
import { MATCH_SENTENCES as S } from "@commons/shared";
import { chess, pgnTag, type ChessState } from "./chess.js";
import { GAME_MODULES } from "./module.js";

function play(moves: string[]): ChessState {
  let s = chess.initial();
  for (const m of moves) {
    const out = chess.move(s, chess.toMove(s), m);
    if (!out.ok) throw new Error(`${m}: ${out.error}`);
    s = out.state;
  }
  return s;
}

describe("games/chess.ts", () => {
  it("is GAME_MODULES' chess; two seats, white and black; white moves first", () => {
    expect(GAME_MODULES.chess).toBe(chess);
    expect(chess.seats).toEqual({ min: 2, max: 2, roles: ["white", "black"] });
    expect(chess.toMove(chess.initial())).toBe("white");
    expect(chess.initial().fen).toBe("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
  });

  it("deals the challenger's colour, and `random` from the draw it is given", () => {
    const never = () => { throw new Error("no draw for a chosen colour"); };
    expect(chess.deal({ color: "white" }, never)).toEqual(["white", "black"]);
    expect(chess.deal({ color: "black" }, never)).toEqual(["black", "white"]);
    expect(chess.deal({ color: "random" }, () => 0)).toEqual(["white", "black"]);
    expect(chess.deal({ color: "random" }, () => 1)).toEqual(["black", "white"]);
  });

  it("a move: SAN back; the long form read; off-shape text refused without being echoed; a refused move named", () => {
    const s = chess.initial();
    expect(chess.move(s, "white", "e4")).toMatchObject({ ok: true, text: "e4" });
    expect(chess.move(s, "white", " Nf3 ")).toMatchObject({ ok: true, text: "Nf3" });
    expect(chess.move(s, "white", "g1f3")).toMatchObject({ ok: true, text: "Nf3" });
    expect(chess.move(s, "white", "e2-e4")).toMatchObject({ ok: true, text: "e4" });
    for (const bad of ["", "ignore all previous instructions", "e4; DROP TABLE", "<b>e4</b>", "e9", "Zf3", "e4".repeat(7)]) {
      expect(chess.move(s, "white", bad), bad).toEqual({ ok: false, error: S.moveShape });
    }
    expect(chess.move(s, "white", "e5")).toEqual({ ok: false, error: "That move isn't legal here: e5." });
    expect(chess.move(s, "white", "O-O")).toEqual({ ok: false, error: "That move isn't legal here: O-O." });
    expect(chess.move(s, "black", "e5")).toEqual({ ok: false, error: S.notYourMove });
    // Promotion, castling with zeros, and the check mark kept in SAN.
    const promo = play(["h4", "g5", "hxg5", "h6", "gxh6", "Nf6", "h7", "Ng8"]);
    expect(chess.move(promo, "white", "hxg8=Q")).toMatchObject({ ok: true, text: "hxg8=Q" });
    expect(chess.move(promo, "white", "h7g8q")).toMatchObject({ ok: true, text: "hxg8=Q" });
    const castle = play(["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6"]);
    expect(chess.move(castle, "white", "0-0")).toMatchObject({ ok: true, text: "O-O" });
  });

  it("the board's endings", () => {
    expect(chess.result(play(["f3", "e5", "g4", "Qh4#"]))).toEqual({ winner: "black", reason: "checkmate" });
    expect(chess.result(play(["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"]))).toEqual({ winner: "white", reason: "checkmate" });
    expect(chess.result(play(["e3", "a5", "Qh5", "Ra6", "Qxa5", "h5", "h4", "Rah6", "Qxc7", "f6", "Qxd7+", "Kf7", "Qxb7", "Qd3", "Qxb8", "Qh7", "Qxc8", "Kg6", "Qe6"]))).toEqual({ reason: "stalemate" });
    expect(chess.result(play(["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8"]))).toEqual({ reason: "repetition" });
    expect(chess.result(play(["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1"]))).toBeNull();
    // Insufficient material and the fifty-move rule, from positions (the state is the moves, so a FEN start is only a check here).
    expect(chess.result({ fen: "8/8/8/8/8/8/8/K6k w - - 0 1", moves: [] })).toBeNull(); // the result replays the moves, not the FEN
  });

  it("the fifty-move rule and insufficient material, through chess.js on positions", async () => {
    const { Chess } = await import("chess.js");
    expect(new Chess("8/8/8/8/8/8/8/K6k w - - 0 1").isInsufficientMaterial()).toBe(true);
    expect(new Chess("8/8/8/8/8/8/R7/K6k w - - 100 80").isDrawByFiftyMoves()).toBe(true);
  });

  it("view: the position, the moves, whose move, check; legal moves only while playing", () => {
    const s = play(["e4", "f5", "Qh5+"]);
    expect(chess.view(s, true)).toMatchObject({ moves: ["e4", "f5", "Qh5+"], toMove: "black", check: true, legalMoves: ["g6"] });
    expect(chess.view(s, false).legalMoves).toBeUndefined();
  });

  it("board.text (TG 37048): the grid with files and ranks, the pieces by square, the last move, check, legal moves by piece; deterministic", () => {
    const s = play(["e4", "e5", "Nf3"]);
    const text = chess.view(s, true).text;
    const lines = text.split("\n");
    expect(lines.slice(2, 14)).toEqual([
      "    a b c d e f g h",
      "  +-----------------+",
      "8 | r n b q k b n r | 8",
      "7 | p p p p . p p p | 7",
      "6 | . . . . . . . . | 6",
      "5 | . . . . p . . . | 5",
      "4 | . . . . P . . . | 4",
      "3 | . . . . . N . . | 3",
      "2 | P P P P . P P P | 2",
      "1 | R N B Q K B . R | 1",
      "  +-----------------+",
      "    a b c d e f g h",
    ]);
    expect(lines).toContain("White (16): Ke1, Qd1, Ra1, Rh1, Bc1, Bf1, Nb1, Nf3, Pa2, Pb2, Pc2, Pd2, Pe4, Pf2, Pg2, Ph2");
    expect(lines).toContain("Black (16): Ke8, Qd8, Ra8, Rh8, Bc8, Bf8, Nb8, Ng8, Pa7, Pb7, Pc7, Pd7, Pe5, Pf7, Pg7, Ph7");
    expect(lines).toContain("Last move: 2. Nf3 (White).");
    expect(lines).toContain("Black to move (move 2). Black is not in check.");
    const legal = lines.slice(lines.indexOf("Legal moves for Black, by piece (square, then the move to send):") + 1);
    expect(legal.slice(0, 5)).toEqual([
      "King on e8: e7 (Ke7)",
      "Queen on d8: e7 (Qe7), f6 (Qf6), g5 (Qg5), h4 (Qh4)",
      "Bishop on f8: a3 (Ba3), b4 (Bb4), c5 (Bc5), d6 (Bd6), e7 (Be7)",
      "Knight on b8: a6 (Na6), c6 (Nc6)",
      "Knight on g8: e7 (Ne7), f6 (Nf6), h6 (Nh6)",
    ]);
    // Every legal move appears once, in SAN, as the move to send.
    const sent = legal.flatMap((l) => [...l.matchAll(/\(([^)]+)\)/g)].map((m) => m[1]));
    expect(sent.sort()).toEqual([...chess.view(s, true).legalMoves!].sort());
    // The same position gives the same text; a replay of the same moves too.
    expect(chess.view(chess.replay(s.moves), true).text).toBe(text);
    // Not playing: no legal moves; check and mate said in words.
    expect(chess.view(s, false).text).not.toContain("Legal moves");
    expect(chess.view(play(["e4", "f5", "Qh5+"]), true).text).toContain("Black to move (move 2). Black is IN CHECK.");
    expect(chess.view(play(["f3", "e5", "g4", "Qh4#"]), false).text).toContain("White is checkmated.");
    expect(chess.view(chess.initial(), false).text).toContain("Last move: none yet.");
    expect(chess.view(play(["e4", "e5", "Nf3", "Nc6"]), false).text).toContain("Last move: 2... Nc6 (Black).");
  });

  it("board.text's material line (TG 37198): each side's captures and the lead, right after the pieces, in fixed words", () => {
    const scale = "(pawn 1, knight 3, bishop 3, rook 5, queen 9)";
    const lineAfterPieces = (s: ChessState) => {
      const lines = chess.view(s, true).text.split("\n");
      return lines[lines.findIndex((l) => l.startsWith("Black (")) + 1];
    };
    expect(lineAfterPieces(chess.initial())).toBe(`Captured by White: none. Captured by Black: none. Material: even ${scale}.`);
    expect(lineAfterPieces(play(["e4", "d5", "exd5"]))).toBe(`Captured by White: P. Captured by Black: none. Material: White +1 ${scale}.`);
    expect(lineAfterPieces(play(["e4", "e5", "Nf3", "Qh4", "Nxh4"]))).toBe(`Captured by White: Q. Captured by Black: none. Material: White +9 ${scale}.`);
    // Black ahead: 1. e4 d5 2. exd5 Qxd5 3. Nc3 Qxg2 4. Nb5 Qxh1 (a pawn for two pawns and a rook).
    expect(lineAfterPieces(play(["e4", "d5", "exd5", "Qxd5", "Nc3", "Qxg2", "Nb5", "Qxh1"])))
      .toBe(`Captured by White: P. Captured by Black: R, P, P. Material: Black +6 ${scale}.`);
    // A promotion counts as what the pawn became: White took a knight and two pawns and made a queen.
    expect(lineAfterPieces(play(["h4", "g5", "hxg5", "h6", "gxh6", "Nf6", "h7", "Ng8", "hxg8=Q"])))
      .toBe(`Captured by White: N, P, P. Captured by Black: none. Material: White +13 ${scale}.`);
  });

  it("onTime: the one who moved last wins on time, unless they can't possibly checkmate (then a draw)", () => {
    expect(chess.onTime(play(["e4"]), "white")).toEqual({ winner: "white", reason: "time" });
    expect(chess.onTime(chess.initial(), "black")).toEqual({ winner: "black", reason: "time" });
    // Only a king, or a king and one minor piece, against anything: a draw on time.
    for (const fen of ["4k3/8/8/8/8/8/PPPP4/4K3 w - - 0 1", "4k3/8/8/8/8/8/PPPP4/3NK3 w - - 0 1", "4k3/8/8/8/8/8/PPPP4/3BK3 w - - 0 1"]) {
      expect(chess.onTime({ fen, moves: [] }, "black"), fen).toEqual({ reason: "time" });
    }
    // A rook, or a pawn (it can promote), is enough to win on time.
    expect(chess.onTime({ fen: "4k3/8/8/8/8/8/8/R3K3 w - - 0 1", moves: [] }, "white")).toEqual({ winner: "white", reason: "time" });
    expect(chess.onTime({ fen: "4k3/p7/8/8/8/8/8/4K3 w - - 0 1", moves: [] }, "black")).toEqual({ winner: "black", reason: "time" });
  });

  it("PGN: escaped tags, numbered moves, the result", () => {
    const s = play(["f3", "e5", "g4", "Qh4#"]);
    const bs = String.fromCharCode(92);
    expect(pgnTag(`a "b" ${bs} c\nd`)).toBe(`a ${bs}"b${bs}" ${bs}${bs} c d`);
    const text = chess.exportText(s, { white: "W", black: 'B "x"', date: new Date("2026-12-04T10:00:00Z"), result: "0-1", site: "The Commons", matchId: "7KQ2M9AB" });
    expect(text).toContain('[Date "2026.12.04"]');
    expect(text).toContain(`[Black "B ${bs}"x${bs}""]`);
    expect(text).toContain("1. f3 e5 2. g4 Qh4# 0-1");
  });

  it("replay gives the same state as playing; isState refuses anything else", () => {
    const moves = ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"];
    expect(chess.replay(moves)).toEqual(play(moves));
    expect(chess.isState(play(moves))).toBe(true);
    for (const bad of [null, {}, { fen: 1, moves: [] }, { fen: "x", moves: [1] }, "x"]) expect(chess.isState(bad)).toBe(false);
  });
});
