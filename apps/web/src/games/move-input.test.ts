// What: SPACES-SPEC G2's move input (games/move-input.ts): typed SAN, castling with zeros, the long form, promotions, the
// API's two sentences (off-shape text never echoed; a legal-looking move the position refuses named), the squares a
// piece may go to, tap-tap's one move or four promotions (queen first), and the CONFIRM bar's question.
// Why: the typed box and tap-tap must send exactly the SAN the server will take, and say what it would say otherwise.
// How to tell it works: `npm test -w apps/web`. What makes it stale: G1's MOVE_SHAPE changing (MOVE_SHAPE mirrors it).
import { describe, expect, it } from "vitest";
import { MATCH_SENTENCES } from "@commons/shared";
import { MOVE_SHAPE, confirmWords, movesBetween, promotionWord, readTypedMove, targetsFrom } from "./move-input";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const CASTLE = "r3k2r/pppqbppp/2np1n2/4p3/2B1P1b1/2NP1N2/PPPQ1PPP/R3K2R w KQkq - 0 1";
const PROMO = "8/4P3/8/8/8/8/k7/4K3 w - - 0 1";

describe("readTypedMove", () => {
  it("takes SAN and gives the SAN to send", () => {
    expect(readTypedMove("e4", START)).toEqual({ ok: true, san: "e4", from: "e2", to: "e4" });
    expect(readTypedMove(" Nf3 ", START)).toMatchObject({ ok: true, san: "Nf3" });
  });
  it("takes the long form and castling written with zeros", () => {
    expect(readTypedMove("e2e4", START)).toMatchObject({ ok: true, san: "e4" });
    expect(readTypedMove("0-0", CASTLE)).toMatchObject({ ok: true, san: "O-O" });
    expect(readTypedMove("0-0-0", CASTLE)).toMatchObject({ ok: true, san: "O-O-O" });
    expect(readTypedMove("O-O", CASTLE)).toMatchObject({ ok: true, san: "O-O" });
  });
  it("takes a promotion however it's written", () => {
    expect(readTypedMove("e8=Q", PROMO)).toMatchObject({ ok: true, san: "e8=Q" });
    expect(readTypedMove("e8N", PROMO)).toMatchObject({ ok: true, san: "e8=N" });
    expect(readTypedMove("e7e8q", PROMO)).toMatchObject({ ok: true, san: "e8=Q" });
  });
  it("answers the API's sentences: off-shape text is never echoed; a refused move is named", () => {
    expect(readTypedMove("hello there", START)).toEqual({ ok: false, error: MATCH_SENTENCES.moveShape });
    expect(readTypedMove("", START)).toEqual({ ok: false, error: MATCH_SENTENCES.moveShape });
    expect(readTypedMove("<b>e4</b>", START)).toEqual({ ok: false, error: "Write a move like e4, Nf3 or O-O." });
    expect(readTypedMove("Nf6", START)).toEqual({ ok: false, error: "That move isn't legal here: Nf6." });
    expect(readTypedMove("e5", START)).toEqual({ ok: false, error: MATCH_SENTENCES.illegal("e5") });
  });
  it("MOVE_SHAPE is the API's shape: SAN, the long form, castling, + # ! ?", () => {
    for (const ok of ["e4", "Nf3", "exd5", "Qh4+", "Qxf7#", "O-O", "0-0-0", "e8=Q", "e7e8q", "Nbd2", "R1e1", "e4!?"]) expect(MOVE_SHAPE.test(ok), ok).toBe(true);
    for (const bad of ["e9", "Kz1", "hello", "e4 e5", "P e4", "xx"]) expect(MOVE_SHAPE.test(bad), bad).toBe(false);
  });
});

describe("tap-tap", () => {
  it("lists where a piece may go, and nothing for an empty square or the other side's piece", () => {
    expect(targetsFrom(START, "g1").sort()).toEqual(["f3", "h3"]);
    expect(targetsFrom(START, "e2").sort()).toEqual(["e3", "e4"]);
    expect(targetsFrom(START, "e4")).toEqual([]);
    expect(targetsFrom(START, "e7")).toEqual([]);
    expect(targetsFrom(START, "zz")).toEqual([]);
  });
  it("one move between two squares, or four promotions with the queen first", () => {
    expect(movesBetween(START, "g1", "f3").map((m) => m.san)).toEqual(["Nf3"]);
    expect(movesBetween(START, "g1", "g3")).toEqual([]);
    expect(movesBetween(PROMO, "e7", "e8").map((m) => m.promotion)).toEqual(["q", "r", "b", "n"]);
  });
  it("the CONFIRM bar asks in words", () => {
    expect(confirmWords(movesBetween(START, "g1", "f3")[0])).toBe("Move knight to f3?");
    expect(confirmWords(movesBetween(CASTLE, "e1", "g1")[0])).toBe("Castle kingside?");
    expect(confirmWords(movesBetween(CASTLE, "e1", "c1")[0])).toBe("Castle queenside?");
    expect(confirmWords(movesBetween(PROMO, "e7", "e8")[0])).toBe("Promote the pawn on e8 to a queen?");
    const takes = movesBetween("rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", "e4", "d5")[0];
    expect(confirmWords(takes)).toBe("Move pawn to d5 and take the pawn?");
    expect(promotionWord("n")).toBe("KNIGHT");
    expect(promotionWord(undefined)).toBe("QUEEN");
  });
});
