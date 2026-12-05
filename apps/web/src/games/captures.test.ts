// What: a player's captured row (games/captures.ts, Jason TG 37198): grouped by kind, biggest first, drawn in the other
// side's colours, the lead on whoever is ahead only, and the row in words for a screen reader.
// Why: the match page draws this under each name; the material itself is tested in packages/shared (material.test.ts).
// How to tell it works: `npm test -w apps/web -- captures`. What makes it stale: the shared Material shape, the words.
import { describe, expect, it } from "vitest";
import { materialOf } from "@commons/shared";
import { capturesOf } from "./captures";

/** 1. e4 e5 2. Nf3 Qh4 3. Nxh4 */
const NXH4 = "rnb1kbnr/pppp1ppp/8/4p3/4P2N/8/PPPP1PPP/RNBQKB1R b KQkq - 0 3";
/** 1. e4 d5 2. exd5 Qxd5 3. Nc3 Qxg2 4. Nb5 Qxh1 */
const BLACK_AHEAD = "rnb1kbnr/ppp1pppp/8/1N6/8/8/PPPP1P1P/R1BQKBNq w Qkq - 0 5";
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

describe("capturesOf (TG 37198)", () => {
  it("the start: nothing taken, no lead, said so", () => {
    expect(capturesOf(materialOf(START), "white")).toEqual({ groups: [], side: "black", lead: 0, words: "Nothing taken yet." });
  });

  it("White took the queen: Black's queen drawn on White's line with +9; Black's line has nothing", () => {
    const m = materialOf(NXH4);
    expect(capturesOf(m, "white")).toEqual({ groups: [{ kind: "Q", count: 1 }], side: "black", lead: 9, words: "Taken: a queen. Ahead by 9." });
    expect(capturesOf(m, "black")).toEqual({ groups: [], side: "white", lead: 0, words: "Nothing taken yet." });
  });

  it("grouped by kind, biggest first; the lead only on the side ahead", () => {
    const m = materialOf(BLACK_AHEAD);
    expect(capturesOf(m, "black")).toEqual({
      groups: [{ kind: "R", count: 1 }, { kind: "P", count: 2 }], side: "white", lead: 6, words: "Taken: a rook and 2 pawns. Ahead by 6.",
    });
    expect(capturesOf(m, "white")).toMatchObject({ groups: [{ kind: "P", count: 1 }], lead: 0, words: "Taken: a pawn." });
  });

  it("a lead with nothing taken (a promotion) still shows the lead; every kind said in order", () => {
    // A position made up for the count: White has all sixteen but one pawn, which is a second queen on d4.
    const m = materialOf("rnbqkbnr/pppppppp/8/8/3Q4/8/PPPPPPP1/RNBQKBNR w KQkq - 0 1");
    expect(capturesOf(m, "white")).toEqual({ groups: [], side: "black", lead: 8, words: "Ahead by 8." });
    expect(capturesOf(m, "black")).toEqual({ groups: [], side: "white", lead: 0, words: "Nothing taken yet." });
    expect(capturesOf(materialOf("4k3/8/8/8/8/8/8/Q3K3 w - - 0 1"), "white").words).toBe(
      "Taken: a queen, 2 rooks, 2 bishops, 2 knights and 8 pawns. Ahead by 9.",
    );
  });
});
