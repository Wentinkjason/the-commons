// What: SPACES-SPEC G2's board geometry (games/board-math.ts): squares to world and back, the ray against the board's
// top and against a piece's box, which square a tap means from the player's camera (a tall piece's head wins over the
// square behind it), off-board taps, the flat board's reading order for either side, arrow-key steps, and a1 dark.
// Why: "tap a piece, then a square" in 3D is this math; a wrong square is a wrong move.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the square size or the pieces' footprint.
import { describe, expect, it } from "vitest";
import { FILES, PIECE_HALF, SQ, isLightSquare, isSquare, pickSquare, rayBox, rayPlane, squareAt, squareCentre, squaresInOrder, stepSquare, type Vec3 } from "./board-math";

const all = [...FILES].flatMap((f) => [1, 2, 3, 4, 5, 6, 7, 8].map((r) => `${f}${r}`));
const norm = (v: Vec3): Vec3 => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; };
const toward = (from: Vec3, to: Vec3): Vec3 => norm([to[0] - from[0], to[1] - from[1], to[2] - from[2]]);

describe("squares in the 3D board's world", () => {
  it("every square's centre maps back to it, and points near its edges stay on it", () => {
    for (const sq of all) {
      const [x, y, z] = squareCentre(sq);
      expect(y).toBe(0);
      expect(squareAt(x, z)).toBe(sq);
      expect(squareAt(x + SQ / 2 - 0.01, z - SQ / 2 + 0.01)).toBe(sq);
    }
  });
  it("White's first rank is toward +z, a-file toward -x", () => {
    expect(squareCentre("a1")).toEqual([-3.5 * SQ, 0, 3.5 * SQ]);
    expect(squareCentre("h8")).toEqual([3.5 * SQ, 0, -3.5 * SQ]);
  });
  it("off the board is no square", () => {
    expect(squareAt(-4 * SQ - 1, 0)).toBeUndefined();
    expect(squareAt(0, 4 * SQ + 1)).toBeUndefined();
  });
  it("isSquare and a1 dark, h1 light", () => {
    expect(isSquare("e4")).toBe(true);
    expect(isSquare("i9")).toBe(false);
    expect(isLightSquare("a1")).toBe(false);
    expect(isLightSquare("h1")).toBe(true);
    expect(isLightSquare("d1")).toBe(true);
  });
});

describe("rays", () => {
  it("rayPlane meets y = 0 ahead, and never behind or along it", () => {
    expect(rayPlane([0, 10, 0], [0, -1, 0])).toEqual([0, 0, 0]);
    expect(rayPlane([0, 10, 0], [0, 1, 0])).toBeUndefined();
    expect(rayPlane([0, 10, 0], [1, 0, 0])).toBeUndefined();
  });
  it("rayBox hits a box in front and misses one beside", () => {
    expect(rayBox([0, 5, 20], [0, 0, -1], [-1, 0, -1], [1, 10, 1])).toBeCloseTo(19);
    expect(rayBox([5, 5, 20], [0, 0, -1], [-1, 0, -1], [1, 10, 1])).toBeUndefined();
  });
});

describe("pickSquare (what a tap means)", () => {
  const camera: Vec3 = [0, 150, 178]; // the player's view from White's side

  it("straight down onto every square picks that square", () => {
    for (const sq of all) {
      const [x, , z] = squareCentre(sq);
      expect(pickSquare([x, 100, z], [0, -1, 0], [])).toBe(sq);
    }
  });

  it("from the player's camera, aiming at a square's centre picks it on an empty board", () => {
    for (const sq of all) expect(pickSquare(camera, toward(camera, squareCentre(sq)), [])).toBe(sq);
  });

  it("aiming at a piece's head picks the piece, not the square behind it", () => {
    const [x, , z] = squareCentre("e2");
    const head: Vec3 = [x, 13, z];
    const dir = toward(camera, head);
    // Without the piece the same ray lands further back on the board.
    expect(pickSquare(camera, dir, [])).not.toBe("e2");
    expect(pickSquare(camera, dir, [{ square: "e2", height: 15 }])).toBe("e2");
  });

  it("aiming over the front pieces at a back-rank piece's upper half picks the back piece", () => {
    const pieces = ["a1", "b1", "c1", "d1", "e1", "f1", "g1", "h1", "a2", "b2", "c2", "d2", "e2", "f2", "g2", "h2", "e8"].map((square) => ({ square, height: 15 }));
    const [x, , z] = squareCentre("e8");
    expect(pickSquare(camera, toward(camera, [x, 9, z]), pieces)).toBe("e8");
    const [x1, , z1] = squareCentre("d1");
    expect(pickSquare(camera, toward(camera, [x1, 9, z1]), pieces)).toBe("d1");
  });

  it("a tap off the board picks nothing", () => {
    expect(pickSquare(camera, [0, 1, 0], [])).toBeUndefined();
    expect(pickSquare([0, 100, 0], toward([0, 100, 0], [6 * SQ, 0, 0]), [])).toBeUndefined();
    expect(PIECE_HALF).toBeLessThan(SQ / 2);
  });
});

describe("the flat board's order and the arrow keys", () => {
  it("White at the bottom reads a8..h8 first; Black at the bottom reads h1..a1 first", () => {
    const w = squaresInOrder("white");
    const b = squaresInOrder("black");
    expect(w.slice(0, 2)).toEqual(["a8", "b8"]);
    expect(w.at(-1)).toBe("h1");
    expect(b.slice(0, 2)).toEqual(["h1", "g1"]);
    expect(b.at(-1)).toBe("a8");
    expect(new Set(w).size).toBe(64);
  });
  it("arrows move on screen, and stop at the edge", () => {
    expect(stepSquare("e2", "ArrowUp", "white")).toBe("e3");
    expect(stepSquare("e2", "ArrowUp", "black")).toBe("e1");
    expect(stepSquare("e2", "ArrowLeft", "white")).toBe("d2");
    expect(stepSquare("e2", "ArrowLeft", "black")).toBe("f2");
    expect(stepSquare("a8", "ArrowUp", "white")).toBe("a8");
    expect(stepSquare("h1", "ArrowRight", "white")).toBe("h1");
  });
});
