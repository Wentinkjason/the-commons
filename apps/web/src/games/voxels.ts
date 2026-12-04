// What: SPACES-SPEC G2, the 3D board's lathe (pure: no three in it). A piece's 16 x 16 sprite becomes cubes: each row
// is spun round the piece's axis into a disc as wide as the row, except the rows the set marks flat (the knight's head,
// the king's cross), which are cut out as a profile a few cubes thick; the rows the set marks notched (the rook's
// battlements, the queen's crown points) lose wedges of their outer ring. The amber accent stays amber (the centre of a
// spun row that holds it, or the cut-out's outer layers). Cubes with all six neighbours present are dropped (nobody can
// see them), and each cube's shade varies a little by a hash of where it is, so a piece looks carved, not flat, and the
// same position always draws the same picture.
// Why: the approved look (TG 37052) is chess3d.html's voxel set; this is its `voxels()` with the rules as data
// (games/pieces.ts) so a new set is new data, and with hidden cubes culled so a phone draws half as many.
// How to tell it works: games/voxels.test.ts (widths per row, the cut-out's depth, notches, culling, determinism).
// What makes it stale: a set with other rules (add them to VoxelRules), the board's square size (board-math.ts SQ).
import type { PieceKind, PieceSet } from "./pieces";

export interface Voxel {
  /** Centre of a unit cube: x across the sprite (-7.5..7.5), y up from the board (0.5 = the base row), z depth. */
  x: number;
  y: number;
  z: number;
  accent: boolean;
  /** Brightness multiplier, about 1 (0.965..1.035 for the body). */
  shade: number;
}

/**
 * The sprite rows the 3D board uses: all but the shadow row (only `d` and `.`; the lamp casts a real shadow instead).
 * Empty rows above a short piece stay, so a row's index is the sprite's own (the set's flat and notch rules use them).
 */
export function solidRows(rows: readonly string[]): string[] {
  return rows.filter((r) => !(/d/.test(r) && /^[.d]+$/.test(r)));
}

/** A small, stable hash of a cube's place to [0, 1). */
export function hash01(kind: string, x: number, y: number, z: number): number {
  let h = 2166136261 ^ kind.charCodeAt(0);
  for (const v of [x * 2, y * 2, z * 2]) {
    h = Math.imul(h ^ ((v + 64) & 0xff), 16777619);
    h ^= h >>> 13;
  }
  return ((h >>> 0) % 10007) / 10007;
}

/** Every cube of one piece, hidden ones culled. Base row at y = 0.5, so the piece stands on y = 0. */
export function buildVoxels(kind: PieceKind, set: PieceSet): Voxel[] {
  const rows = solidRows(set.sprites[kind]);
  const flat = set.voxel.flat[kind];
  const notch = set.voxel.notch[kind];
  const top = rows.length - 1;
  const isFlat = (r: number) => !!flat && r >= flat.from && r <= flat.to;
  // A spun jewel (the queen's, the bishop's) sits inside the piece once spun; its amber carries up the centre to the
  // top, so the jewel shows as a bead on the crown, as the flat sprite shows it.
  const jewelBelow = rows.map((_, r) => rows.some((row, r2) => r2 >= r && row.includes("a") && !isFlat(r2)));
  const raw: Omit<Voxel, "shade">[] = [];
  rows.forEach((row, r) => {
    const y = top - r + 0.5;
    const idx: number[] = [];
    for (let i = 0; i < row.length; i++) if (row[i] !== "." && row[i] !== "d") idx.push(i);
    if (!idx.length) return;
    if (flat && isFlat(r)) {
      for (const i of idx) {
        const narrow = flat.narrowLayers !== undefined && ((flat.narrowColMax !== undefined && i <= flat.narrowColMax) || (flat.narrowRowMax !== undefined && r <= flat.narrowRowMax));
        const layers = narrow ? flat.narrowLayers! : flat.layers;
        for (let l = 0; l < layers; l++) {
          const z = l - (layers - 1) / 2;
          raw.push({ x: i - 7.5, y, z, accent: row[i] === "a" && (layers < 3 || Math.abs(z) >= 1) });
        }
      }
      return;
    }
    const half = (idx[idx.length - 1] - idx[0] + 1) / 2;
    const accentRow = jewelBelow[r];
    const n = notch && notch.rows.includes(r) ? notch.n : 0;
    for (let gx = -8; gx < 8; gx++) {
      for (let gz = -8; gz < 8; gz++) {
        const x = gx + 0.5;
        const z = gz + 0.5;
        const d = Math.hypot(x, z);
        if (d > half) continue;
        if (n && d > half - 1.6) {
          const t = ((Math.atan2(z, x) / (2 * Math.PI) + 1) * n) % 1;
          if (t > 0.55) continue;
        }
        raw.push({ x, y, z, accent: accentRow && d < 1.2 });
      }
    }
  });
  const key = (x: number, y: number, z: number) => `${Math.round(x * 2)},${Math.round(y * 2)},${Math.round(z * 2)}`;
  const have = new Set(raw.map((v) => key(v.x, v.y, v.z)));
  const hidden = (v: Omit<Voxel, "shade">) =>
    have.has(key(v.x + 1, v.y, v.z)) && have.has(key(v.x - 1, v.y, v.z)) &&
    have.has(key(v.x, v.y + 1, v.z)) && have.has(key(v.x, v.y - 1, v.z)) &&
    have.has(key(v.x, v.y, v.z + 1)) && have.has(key(v.x, v.y, v.z - 1));
  return raw.filter((v) => !hidden(v)).map((v) => {
    const amt = v.accent ? 0.04 : 0.07;
    return { ...v, shade: 1 + (hash01(kind, v.x, v.y, v.z) - 0.5) * amt };
  });
}

/** The piece's height in cubes (its top row's y + 0.5): the pick box reads it. */
export function pieceHeight(kind: PieceKind, set: PieceSet): number {
  const rows = solidRows(set.sprites[kind]);
  const first = rows.findIndex((r) => /[^.d]/.test(r));
  return first < 0 ? 0 : rows.length - first;
}
