// What: the arena's hex math (moved verbatim from arena.ts in the 2026-12-07 split): axial coordinates, the six
// directions, distance, and the line between two hexes (sight walks it). No imports: everything else stands on this.

// ---------------------------------------------------------------- hex math

/** A hex in axial coordinates (pointy-top hexes). */
export interface Hex { q: number; r: number }
/** The six neighbours' offsets: east, west, north-west... in a fixed order (the text and the tests read it). */
export const HEX_DIRECTIONS: readonly Hex[] = Object.freeze([
  { q: 1, r: 0 }, { q: -1, r: 0 }, { q: 0, r: -1 }, { q: 1, r: -1 }, { q: -1, r: 1 }, { q: 0, r: 1 },
]);
export const hexKey = (h: Hex): string => `${h.q},${h.r}`;
export const sameHex = (a: Hex, b: Hex): boolean => a.q === b.q && a.r === b.r;
export const neighbours = (h: Hex): Hex[] => HEX_DIRECTIONS.map((d) => ({ q: h.q + d.q, r: h.r + d.r }));
/** Hexes between two hexes, walking neighbour to neighbour. */
export function hexDistance(a: Hex, b: Hex): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/** Cube rounding of fractional axial coordinates (the standard hex rounding). */
function hexRound(q: number, r: number): Hex {
  const s = -q - r;
  let rq = Math.round(q);
  let rr = Math.round(r);
  const rs = Math.round(s);
  const dq = Math.abs(rq - q);
  const dr = Math.abs(rr - r);
  const ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return { q: rq + 0, r: rr + 0 }; // +0 turns -0 into 0
}

const NUDGE = 1e-6;
/**
 * The hexes on the straight line from `a` to `b`, both ends included, sampled at every hex step between the two
 * centres. `nudge` (+1 or -1) shifts both ends by a hair the same way, so a line along the edge between two hexes picks
 * one side deterministically; shifting both ends keeps the same points, so line(b, a, n) is line(a, b, n) backwards.
 */
export function hexLine(a: Hex, b: Hex, nudge: 1 | -1 = 1): Hex[] {
  const n = hexDistance(a, b);
  // Unequal shares for q and r (s gets -3e), so no two of a point's three rounding errors tie: a tie would fall to
  // floating-point noise and differ between a-to-b and b-to-a.
  const e = NUDGE * nudge;
  const aq = a.q + e, ar = a.r + 2 * e, bq = b.q + e, br = b.r + 2 * e;
  const out: Hex[] = [];
  for (let i = 0; i <= n; i++) {
    const t = n === 0 ? 0 : i / n;
    out.push(hexRound(aq + (bq - aq) * t, ar + (br - ar) * t));
  }
  return out;
}
