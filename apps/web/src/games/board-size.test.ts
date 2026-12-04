// What: the match page's board size on a wide screen (games/board-size.ts boardSide): bounded by the visible height at
// 1440 x 900 and 1920 x 1080 so the board, its tools and both player lines fit; bounded by the width beside the moves
// on a tall narrow window; never under 480 or over the cap; nothing at 1100 px and down (the phone's 328 and 374 and
// the tablet's 480 stay the CSS's). How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import { AROUND_BOARD, BOARD_CAP, BOARD_FLOOR, COLUMN_GAP, MOVES_MIN, WIDE_FROM, boardSide } from "./board-size";

/** The match body's inner box in the shell: the window less the spine and rail (284), the header (59), its padding. */
const space = (w: number, h: number) => ({ windowWidth: w, width: w - 284 - 48 - 11, height: h - 59 - 16 });

describe("the match page's board size", () => {
  it("1440 x 900 and 1920 x 1080: as tall as fits with its tools and both player lines", () => {
    const at1440 = boardSide(space(1440, 900))!;
    expect(at1440).toBe(900 - 59 - 16 - AROUND_BOARD);
    expect(at1440).toBeGreaterThan(640);
    const at1920 = boardSide(space(1920, 1080))!;
    expect(at1920).toBe(1080 - 59 - 16 - AROUND_BOARD);
    expect(at1920).toBeGreaterThan(820);
    // Everything in the column fits the body's visible height.
    for (const [w, h] of [[1440, 900], [1920, 1080], [1280, 720], [2560, 1440]]) {
      const s = space(w, h);
      const side = boardSide(s)!;
      if (side > BOARD_FLOOR) expect(side + AROUND_BOARD).toBeLessThanOrEqual(s.height);
      expect(side + COLUMN_GAP + MOVES_MIN).toBeLessThanOrEqual(Math.max(s.width, BOARD_FLOOR + COLUMN_GAP + MOVES_MIN));
    }
  });

  it("a tall, narrow window: bounded by the width beside the moves", () => {
    const s = space(1200, 1600);
    expect(boardSide(s)).toBe(s.width - COLUMN_GAP - MOVES_MIN);
  });

  it("never under today's 480 (a short window scrolls, as before), never over the cap", () => {
    expect(boardSide(space(1440, 500))).toBe(BOARD_FLOOR);
    expect(boardSide(space(1200, 400))).toBe(BOARD_FLOOR);
    expect(boardSide(space(5120, 2880))).toBe(BOARD_CAP);
  });

  it("1100 px and down, and nonsense: undefined, so the CSS's sizes stand (328 at 344, 374 at 390, 480 at 768)", () => {
    for (const w of [344, 390, 768, 1024, 1100]) expect(boardSide(space(w, 900))).toBeUndefined();
    expect(boardSide(space(WIDE_FROM, 900))).toBeGreaterThanOrEqual(BOARD_FLOOR);
    expect(boardSide({ windowWidth: 1440, width: 0, height: 800 })).toBeUndefined();
    expect(boardSide({ windowWidth: 1440, width: NaN, height: 800 })).toBeUndefined();
    expect(boardSide({ windowWidth: NaN, width: 900, height: 800 })).toBeUndefined();
  });

  it("whole pixels", () => {
    expect(Number.isInteger(boardSide({ windowWidth: 1500, width: 1000.6, height: 777.3 }))).toBe(true);
  });
});
