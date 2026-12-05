// What: the match page's board size on a wide screen (games/board-size.ts boardSide): bounded by the visible height at
// 1440 x 900 and 1920 x 1080 so the board, its tools and both player lines fit; bounded by the width beside the moves
// on a tall narrow window; never under 480 or over the cap; nothing at 1100 px and down (the phone's 328 and 374 and
// the tablet's 480 stay the CSS's). Changed 2026-12-04 (repair): with the tool row's real height (`toolsAt`), the
// biggest side that fits with the row as it wraps at that side. How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import { AROUND_BOARD, BOARD_CAP, BOARD_FLOOR, COLUMN_GAP, MOVES_MIN, TOOLS_LINE, WIDE_FROM, boardSide } from "./board-size";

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
    expect(Number.isInteger(boardSide({ windowWidth: 1500, width: 1000.6, height: 777.3, toolsAt: () => 40.4 }))).toBe(true);
  });
});

// 2026-12-04 repair: the tool row wraps to two lines where the board is narrower than its contents (3D with motion on:
// 3D | FLAT, SLOW TURN, FROM ABOVE, FULL SCREEN and MAKE PUBLIC need about 600 px; measured in the browser, the row was
// two lines, 84 px, at 1101 to 1440 px wide x 800 tall), and the size assumed one line: at 1250 x 800 the bottom player
// line ended at 824 px. `toolsAt` gives the row's real height at a width; these failed on the code before (it ignored it).
describe("the board leaves room for its tool row as it really lays out", () => {
  /** A row of one 40 px line from `need` px wide, else two (40 + 8 + 36), else three under 470. */
  const row = (need: number) => (w: number) => (w >= need ? 40 : w >= 470 ? 84 : 128);
  const rest = (s: { height: number }) => s.height - (AROUND_BOARD - TOOLS_LINE);
  /** The side fits with the row at that side, and one pixel more would not (the biggest that fits), or it is the floor. */
  function biggestFitting(s: ReturnType<typeof space>, toolsAt: (w: number) => number) {
    const side = boardSide({ ...s, toolsAt })!;
    if (side > BOARD_FLOOR) {
      expect(side + toolsAt(side), `${JSON.stringify(s)}: ${side}`).toBeLessThanOrEqual(rest(s));
      const more = Math.min(side + 1, s.width - COLUMN_GAP - MOVES_MIN, BOARD_CAP);
      if (more > side) expect(more + toolsAt(more)).toBeGreaterThan(rest(s));
    }
    return side;
  }

  it("1250 x 800, motion on: two lines, so the board is a line's height smaller and the bottom line stays on screen", () => {
    const s = space(1250, 800);
    const side = biggestFitting(s, row(600));
    expect(side).toBe(rest(s) - 84);
    expect(side + 84 + AROUND_BOARD - TOOLS_LINE).toBeLessThanOrEqual(s.height);
  });

  it("where the row fits on one line at the biggest side, that side, not a line lower", () => {
    const s = space(1440, 900);
    expect(biggestFitting(s, row(600))).toBe(rest(s) - 40);
    // Room for a 610 px board on one line (the row needs 600): 610, though two lines would fit a step lower too (566).
    const tight = { ...space(1440, 900), height: 610 + 40 + (AROUND_BOARD - TOOLS_LINE) };
    expect(biggestFitting(tight, row(600))).toBe(610);
  });

  it("1101 to 1250 px x 800 and 900: every side fits with its row, the biggest that does", () => {
    for (let w = 1101; w <= 1250; w += 7) {
      for (const h of [800, 900]) for (const need of [480, 520, 600, 640]) biggestFitting(space(w, h), row(need));
    }
  });

  it("a row of three lines on a short window: the floor, as before (a short window scrolls)", () => {
    expect(boardSide({ ...space(1180, 600), toolsAt: row(900) })).toBe(BOARD_FLOOR);
  });

  it("a one-line row of TOOLS_LINE is the old size exactly", () => {
    for (const [w, h] of [[1440, 900], [1920, 1080], [1180, 800]]) {
      expect(boardSide({ ...space(w, h), toolsAt: () => TOOLS_LINE })).toBe(boardSide(space(w, h)));
    }
  });
});
