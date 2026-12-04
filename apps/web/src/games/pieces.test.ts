// What: SPACES-SPEC G2's piece set as data (games/pieces.ts): every sprite is 16 x 16 in the set's letters, every letter
// a sprite uses has a colour on both sides, the SVG paths cover exactly the drawn pixels, and the classic set is the one
// registered. Why: a set is data (earnable sets later, TG 37054); a typo in a map must fail here, not on the board.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a new set (it is checked by the same loop).
import { describe, expect, it } from "vitest";
import { BOARD_COLOURS, CLASSIC_SET, PIECE_KINDS, PIECE_SETS, spritePaths } from "./pieces";

describe("the piece sets", () => {
  it("every set's six sprites are 16 rows of 16 letters from o b h s a d and .", () => {
    for (const set of Object.values(PIECE_SETS)) {
      for (const k of PIECE_KINDS) {
        const rows = set.sprites[k];
        expect(rows, `${set.id} ${k}`).toHaveLength(16);
        for (const r of rows) expect(r, `${set.id} ${k}`).toMatch(/^[obhsad.]{16}$/);
      }
    }
  });

  it("every letter used has a colour for White and Black, and both sides differ in body colour", () => {
    for (const set of Object.values(PIECE_SETS)) {
      const used = new Set(PIECE_KINDS.flatMap((k) => set.sprites[k].join("").replace(/\./g, "").split("")));
      for (const t of used) {
        expect(set.flat.white[t as "o"], `${set.id} white ${t}`).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
        expect(set.flat.black[t as "o"], `${set.id} black ${t}`).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
      }
      expect(set.flat.white.b).not.toBe(set.flat.black.b);
      expect(set.solid.white.body).not.toBe(set.solid.black.body);
    }
  });

  it("the classic set is draw.py's draft 2: cream and walnut, the amber accent on the king's cross", () => {
    expect(PIECE_SETS.classic).toBe(CLASSIC_SET);
    expect(CLASSIC_SET.flat.white.b).toBe("#f3e9d2");
    expect(CLASSIC_SET.flat.black.b).toBe("#5f3a22");
    expect(CLASSIC_SET.sprites.K[0]).toBe("......oaao......");
    expect(BOARD_COLOURS.light).toBe("#c9a27e");
    expect(BOARD_COLOURS.dark).toBe("#8a6d55");
  });

  it("spritePaths draws one 1 x 1 cell per pixel, grouped by letter, and nothing for '.'", () => {
    const paths = spritePaths(["o.", ".a"]);
    expect(paths).toEqual({ o: "M0 0h1v1h-1z", a: "M1 1h1v1h-1z" });
    const king = spritePaths(CLASSIC_SET.sprites.K);
    const cells = Object.values(king).join("").match(/M/g)?.length;
    expect(cells).toBe(CLASSIC_SET.sprites.K.join("").replace(/\./g, "").length);
  });
});
