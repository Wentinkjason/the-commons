// What: SPACES-SPEC G2, the board's geometry, pure (no three, no DOM): where a square sits in the 3D board's world, which
// square a point on the board is, and which square a tap means: the ray from the camera through the tapped pixel is
// tested against each piece's box first (a tap on a tall piece's head means that piece, not the square behind it), then
// against the board's top. Also the order the flat board draws its squares in for either side at the bottom.
// Why: picking in 3D ("tap a piece, then a square") must land on the square a person meant at any angle the board has
// been turned to; keeping the math here lets it be tested without WebGL.
// How to tell it works: games/board-math.test.ts.
// What makes it stale: the board's square size or the pieces' footprint changing (SQ, PIECE_HALF).

export const FILES = "abcdefgh";
/** One square's side in world units (a sprite is 16 cubes wide, so a piece fills its square). */
export const SQ = 16;
/** Half a piece's footprint for picking (the widest row is 12 cubes; a little more is kinder to a thumb). */
export const PIECE_HALF = 7;

export type Vec3 = readonly [number, number, number];

export function isSquare(s: string): boolean {
  return /^[a-h][1-8]$/.test(s);
}

/** The centre of a square on the board's top (y = 0). White's first rank is toward +z. */
export function squareCentre(square: string): Vec3 {
  const f = FILES.indexOf(square[0]);
  const r = Number(square[1]) - 1;
  return [(f - 3.5) * SQ, 0, (3.5 - r) * SQ];
}

/** The square under a point on the board's top, or undefined off the board. */
export function squareAt(x: number, z: number): string | undefined {
  const f = Math.floor(x / SQ + 4);
  const r = Math.floor(4 - z / SQ);
  if (f < 0 || f > 7 || r < 0 || r > 7) return undefined;
  return `${FILES[f]}${r + 1}`;
}

/** Where a ray meets the plane y = `y0` (going forward), or undefined. */
export function rayPlane(origin: Vec3, dir: Vec3, y0 = 0): Vec3 | undefined {
  if (Math.abs(dir[1]) < 1e-9) return undefined;
  const t = (y0 - origin[1]) / dir[1];
  if (t < 0) return undefined;
  return [origin[0] + dir[0] * t, y0, origin[2] + dir[2] * t];
}

/** The distance along a ray to an axis-aligned box (slab method), or undefined when it misses. */
export function rayBox(origin: Vec3, dir: Vec3, min: Vec3, max: Vec3): number | undefined {
  let t0 = -Infinity;
  let t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dir[i]) < 1e-12) {
      if (origin[i] < min[i] || origin[i] > max[i]) return undefined;
      continue;
    }
    const a = (min[i] - origin[i]) / dir[i];
    const b = (max[i] - origin[i]) / dir[i];
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  if (t1 < Math.max(t0, 0)) return undefined;
  return Math.max(t0, 0);
}

/**
 * The square a tap means: the nearest piece box the ray passes through (each `{square, height}` stands on its square,
 * PIECE_HALF either side), else the square where the ray meets the board's top, else undefined (off the board).
 */
export function pickSquare(origin: Vec3, dir: Vec3, pieces: readonly { square: string; height: number }[]): string | undefined {
  let best: { square: string; t: number } | undefined;
  for (const p of pieces) {
    const [cx, , cz] = squareCentre(p.square);
    const t = rayBox(origin, dir, [cx - PIECE_HALF, 0, cz - PIECE_HALF], [cx + PIECE_HALF, p.height, cz + PIECE_HALF]);
    if (t !== undefined && (!best || t < best.t)) best = { square: p.square, t };
  }
  if (best) return best.square;
  const hit = rayPlane(origin, dir, 0);
  return hit ? squareAt(hit[0], hit[2]) : undefined;
}

/** The 64 squares in reading order (top row first, left to right) for a board with `bottom` nearest the reader. */
export function squaresInOrder(bottom: "white" | "black"): string[] {
  const out: string[] = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const rank = bottom === "white" ? 8 - row : row + 1;
      const file = bottom === "white" ? FILES[col] : FILES[7 - col];
      out.push(`${file}${rank}`);
    }
  }
  return out;
}

/** a1 is dark. */
export function isLightSquare(square: string): boolean {
  return (FILES.indexOf(square[0]) + Number(square[1])) % 2 === 0;
}

/** The square one step from `square` on the screen (for arrow keys on the drawn grid), or the same square at an edge. */
export function stepSquare(square: string, key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight", bottom: "white" | "black"): string {
  const order = squaresInOrder(bottom);
  const i = order.indexOf(square);
  if (i < 0) return square;
  const row = Math.floor(i / 8);
  const col = i % 8;
  const [r2, c2] = key === "ArrowUp" ? [row - 1, col] : key === "ArrowDown" ? [row + 1, col] : key === "ArrowLeft" ? [row, col - 1] : [row, col + 1];
  if (r2 < 0 || r2 > 7 || c2 < 0 || c2 > 7) return square;
  return order[r2 * 8 + c2];
}
