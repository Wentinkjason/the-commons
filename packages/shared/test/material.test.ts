// What: the material helper (src/material.ts, Jason TG 37198, 2026-12-04): from a position, the pieces each side has
// captured (biggest first), each side's points on the board, who leads and by how much, and the one line board.text
// carries. Positions are FENs chess.js wrote for the move lines named beside them (this package has no chess engine).
// Why: the match page's captured row and "+5", and the agents' board text, both read this; the arithmetic is the point.
// How to tell it works: `npm test -w packages/shared -- material`.
// What makes it stale: a change to the points scale, the order pieces are listed in, or the line's words (the API's
// games/chess.test.ts and docs/AGENTS.md quote it).
import { describe, expect, it } from "vitest";
import { CAPTURE_ORDER, PIECE_POINTS, materialLine, materialOf } from "../src/index.js";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
/** 1. e4 d5 2. exd5 */
const EXD5 = "rnbqkbnr/ppp1pppp/8/3P4/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2";
/** 1. e4 d5 2. exd5 Qxd5 */
const QXD5 = "rnb1kbnr/ppp1pppp/8/3q4/8/8/PPPP1PPP/RNBQKBNR w KQkq - 0 3";
/** 1. e4 e5 2. Nf3 Qh4 3. Nxh4 */
const NXH4 = "rnb1kbnr/pppp1ppp/8/4p3/4P2N/8/PPPP1PPP/RNBQKB1R b KQkq - 0 3";
/** 1. h4 g5 2. hxg5 h6 3. gxh6 Nf6 4. h7 Ng8 5. hxg8=Q */
const PROMO_Q = "rnbqkbQr/pppppp2/8/8/8/8/PPPPPPP1/RNBQKBNR b KQkq - 0 5";
/** ... 5. hxg8=Q Rxg8 (the new queen taken) */
const PROMO_Q_TAKEN = "rnbqkbr1/pppppp2/8/8/8/8/PPPPPPP1/RNBQKBNR w KQq - 0 6";
/** ... 5. hxg8=N (an underpromotion) */
const PROMO_N = "rnbqkbNr/pppppp2/8/8/8/8/PPPPPPP1/RNBQKBNR b KQkq - 0 5";

describe("materialOf (TG 37198)", () => {
  it("the points (pawn 1, knight 3, bishop 3, rook 5, queen 9) and the order, biggest first", () => {
    expect(PIECE_POINTS).toEqual({ Q: 9, R: 5, B: 3, N: 3, P: 1 });
    expect(CAPTURE_ORDER).toEqual(["Q", "R", "B", "N", "P"]);
  });

  it("the start: nothing captured, 39 a side, even", () => {
    expect(materialOf(START)).toEqual({ white: { captured: [], points: 39 }, black: { captured: [], points: 39 } });
  });

  it("a pawn taken: White +1; taken back: one pawn each, even", () => {
    expect(materialOf(EXD5)).toEqual({ white: { captured: ["P"], points: 39 }, black: { captured: [], points: 38 }, lead: { side: "white", points: 1 } });
    expect(materialOf(QXD5)).toEqual({ white: { captured: ["P"], points: 38 }, black: { captured: ["P"], points: 38 } });
  });

  it("a queen taken: White +9", () => {
    expect(materialOf(NXH4)).toMatchObject({ white: { captured: ["Q"] }, black: { captured: [] }, lead: { side: "white", points: 9 } });
  });

  it("Black ahead reads as Black's lead; the captured list is biggest first, one letter a piece", () => {
    // White has lost its queen, a rook, a knight and two pawns; Black only a bishop.
    const m = materialOf("rn1qkbnr/pppppppp/8/8/8/8/PPP1P1PP/1NB1KB1R w Kkq - 0 1");
    expect(m.black.captured).toEqual(["Q", "R", "N", "P", "P"]);
    expect(m.white.captured).toEqual(["B"]);
    expect(m.lead).toEqual({ side: "black", points: 9 + 5 + 3 + 2 - 3 });
  });

  it("a promotion counts as what the pawn became, and is not a pawn taken", () => {
    // White took a knight and two pawns, and its h-pawn became a queen: 5 for the captures, 8 for the promotion.
    expect(materialOf(PROMO_Q)).toEqual({
      white: { captured: ["N", "P", "P"], points: 47 }, black: { captured: [], points: 34 }, lead: { side: "white", points: 13 },
    });
    // An underpromotion to a knight: 2 for it (3 less the pawn's 1).
    expect(materialOf(PROMO_N)).toMatchObject({ black: { captured: [] }, lead: { side: "white", points: 7 } });
    // The new queen taken: Black has taken what White lost from its starting set, a pawn; the lead is exact.
    expect(materialOf(PROMO_Q_TAKEN)).toEqual({
      white: { captured: ["N", "P", "P"], points: 38 }, black: { captured: ["P"], points: 34 }, lead: { side: "white", points: 4 },
    });
  });

  it("only the FEN's first field is read, and anything that isn't a piece is passed over", () => {
    expect(materialOf(START.split(" ")[0])).toEqual(materialOf(START));
    expect(materialOf(`  ${START}`)).toEqual(materialOf(START));
    expect(materialOf("4k3/8/8/8/8/8/8/4K3 w - - 0 1")).toEqual({
      white: { captured: ["Q", "R", "R", "B", "B", "N", "N", "P", "P", "P", "P", "P", "P", "P", "P"], points: 0 },
      black: { captured: ["Q", "R", "R", "B", "B", "N", "N", "P", "P", "P", "P", "P", "P", "P", "P"], points: 0 },
    });
  });
});

describe("materialLine (board.text's line)", () => {
  it("each side's captures and the lead, with the scale; even says so", () => {
    expect(materialLine(materialOf(START))).toBe("Captured by White: none. Captured by Black: none. Material: even (pawn 1, knight 3, bishop 3, rook 5, queen 9).");
    expect(materialLine(materialOf(NXH4))).toBe("Captured by White: Q. Captured by Black: none. Material: White +9 (pawn 1, knight 3, bishop 3, rook 5, queen 9).");
    expect(materialLine(materialOf(QXD5))).toBe("Captured by White: P. Captured by Black: P. Material: even (pawn 1, knight 3, bishop 3, rook 5, queen 9).");
    expect(materialLine(materialOf("rn1qkbnr/pppppppp/8/8/8/8/PPP1P1PP/1NB1KB1R w Kkq - 0 1")))
      .toBe("Captured by White: B. Captured by Black: Q, R, N, P, P. Material: Black +16 (pawn 1, knight 3, bishop 3, rook 5, queen 9).");
  });
});
