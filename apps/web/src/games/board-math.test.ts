// What: SPACES-SPEC G2's board geometry (games/board-math.ts): squares to world and back, the ray against the board's
// top and against a piece's box, which square a tap means from the player's camera (a tall piece's head wins over the
// square behind it), off-board taps, the flat board's reading order for either side, arrow-key steps, and a1 dark.
// Why: "tap a piece, then a square" in 3D is this math; a wrong square is a wrong move.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the square size or the pieces' footprint.
import { describe, expect, it } from "vitest";
import { FILES, PIECE_HALF, SQ, isLightSquare, isSquare, pickSquare, rayBox, rayPlane, squareAt, squareCentre, squaresInOrder, stepSquare, type Vec3 } from "./board-math";
import { PIECE_SET, type PieceKind, type Side, type SolidSet } from "./pieces";
import { CANDIDATES } from "./pieces-candidates";
import { buildModel, pickProfile, pieceHeight, pieceTurn } from "./voxels";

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

// The Lamplight pieces as the 3D board stands them (board3d.ts squareAtClient): each with its row-by-row profile and its
// turn; `at` takes a point in the piece's own frame (as voxels.ts builds it) to the world.
function stood(square: string, kind: PieceKind, side: Side = "white", set: SolidSet = PIECE_SET) {
  const cubes = buildModel(kind, set.models[kind]);
  const turn = pieceTurn(kind, side, square, set.knightAngle);
  const [cx, , cz] = squareCentre(square);
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  return {
    square, height: pieceHeight(kind, set), profile: pickProfile(cubes), turn, cubes,
    /** Three's turn about y: x' = x cos + z sin, z' = -x sin + z cos; then onto the square. */
    at: (p: Vec3): Vec3 => [cx + p[0] * c + p[2] * s, p[1], cz - p[0] * s + p[2] * c],
    /** A direction in the piece's frame, in the world. */
    dir: (d: Vec3): Vec3 => norm([d[0] * c + d[2] * s, d[1], -d[0] * s + d[2] * c]),
  };
}
/** A ray that passes through `p` going along `d`, starting 200 back. */
const through = (p: Vec3, d: Vec3): [Vec3, Vec3] => [[p[0] - d[0] * 200, p[1] - d[1] * 200, p[2] - d[2] * 200], d];

describe("pickSquare with each piece's profile (2026-12-05, the Lamplight set; review card #4)", () => {
  // The board's own default camera (board3d.ts playerView, a square canvas: 232 away, 0.87 rad up, aiming at z = 5).
  const player: Vec3 = [0, 232 * Math.sin(0.87), 5 + 232 * Math.cos(0.87)];

  it("a tap beside a tall piece's slim top reaches the piece behind it; the piece's own body and cross still pick it", () => {
    // The 25-cube king on e1, the 14-cube pawn on e2; screenPoint aims at 0.6 of the pawn's height.
    const king = stood("e1", "K");
    const pawn = stood("e2", "P");
    const pieces = [king, pawn];
    const pawnHead = toward(player, pawn.at([0, 8.4, 0]));
    expect(pickSquare(player, pawnHead, pieces)).toBe("e2");
    // As one box 25 tall the king hid the pawn.
    expect(pickSquare(player, pawnHead, pieces.map(({ square, height }) => ({ square, height })))).toBe("e1");
    expect(pickSquare(player, toward(player, king.at([0, 10, 0])), pieces)).toBe("e1");
    expect(pickSquare(player, toward(player, king.at([0, 23, 0])), pieces)).toBe("e1");
  });

  it("Juno 1 (too deep): from the side, air in front of the king's cross reaches the square behind", () => {
    // The cross is carved one cube either side of z = 0; its arms are the rows whose cubes reach x = +-2.5.
    const king = stood("b4", "K");
    const armsY = Math.max(...king.cubes.filter((c) => c.tone === "g" && Math.abs(c.x) === 2.5).map((c) => c.y));
    const down: Vec3 = norm([1, -0.3, 0]); // a side camera, looking along +x a little down: lands on g4 past the king
    for (const dz of [4, 2.5]) {
      const [o, d] = through(king.at([0, armsY, dz]), down);
      expect(pickSquare(o, d, [king]), `air ${dz} in front of the cross`).toBe("g4");
    }
    // Through the cross itself, the king.
    const [o, d] = through(king.at([0, armsY, 0]), down);
    expect(pickSquare(o, d, [king])).toBe("b4");
  });

  it("Juno 2 (off-centre): a tap on the knight's outermost muzzle cube picks the knight; the air across its head doesn't", () => {
    for (const [square, side] of [["b1", "white"], ["g1", "white"], ["b8", "black"], ["g8", "black"]] as const) {
      const knight = stood(square, "N", side);
      // The muzzle: the cube farthest toward -x (the map's column 1) in the head's rows; along the piece's own z, from
      // its side, so nothing else of the knight is on the way.
      const tipX = Math.min(...knight.cubes.map((c) => c.x));
      const tip = knight.cubes.find((c) => c.x === tipX && c.y > 10)!;
      const [o, d] = through(knight.at([tip.x, tip.y, 0]), knight.dir([0, 0, 1]));
      expect(pickSquare(o, d, [knight]), `${square} muzzle`).toBe(square);
      // The same row on the far side of the axis, behind the head, is air: nothing of that row reaches x = +6.
      const row = knight.cubes.filter((c) => c.y === tip.y);
      expect(Math.max(...row.map((c) => c.x)), `${square} row`).toBeLessThan(6);
      const [o2, d2] = through(knight.at([-tip.x, tip.y, 0]), knight.dir([0, 0, 1]));
      expect(pickSquare(o2, d2, [knight]), `${square} air across the head`).toBeUndefined();
    }
  });

  it("Juno 3 (the cap): a row's box reaches half a cube past its outermost cube, to the square's own edge and no further", () => {
    // Candidate B's castle has the widest rows of any set: 14 cubes, its outermost cubes' faces at x = +-7.
    const castle = stood("d4", "R", "white", CANDIDATES.find((c) => c.id === "B")!);
    const along: Vec3 = [0, 0, 1];
    for (const [x, hit] of [[6.9, true], [7.4, true], [7.8, false]] as const) {
      const [o, d] = through(castle.at([x, 0.5, 0]), castle.dir(along));
      expect(pickSquare(o, d, [castle]), `x = ${x}`).toBe(hit ? "d4" : undefined);
    }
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
