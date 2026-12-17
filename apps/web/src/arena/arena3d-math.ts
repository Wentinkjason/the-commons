// What: the hex arena's 3D board, its pure half (no three, no DOM): where each hex of a map sits in the 3D world and how
// high its top is (floor at 0, water sunk, pits deep holes, the ring of border walls low, every wall inside the ring a
// tall column), the board's static geometry as plain arrays (one mesh of stone: floors, door sills, banks and the pits'
// walls; one of water; one of brick: walls and the door arches), the pixel textures they are drawn with, a unit's
// 16x16 sprite (packages/shared ARENA_SPRITES, read when the board is drawn) as cubes a few deep, and which hex or unit a
// tap means (pickArena).
// Why: the owner (2026-12-05, 16:00 and 16:25): "get the tabletop game to be three-dimensional like the chessboard...
// keep flat as an option... 3D with three-dimensional pixel art", and the room's rule: one board, never a second combat
// system. This is a view of the same hexes: the rules, the lit moves and the targets come from the page (the engine),
// never from here. Keeping the math pure lets it be tested without WebGL (arena3d-math.test.ts), as board-math.ts is.
// The tap rule (the chess builder's lesson, review card #4: the king hid the e2 pawn): a lit hex stays tappable under a
// figure. A figure that is not a target is air to a tap; a target's figure is its own pixels (one box a run of pixels a
// row, in the figure's frame, half a cube more), never a box round it; anything else is the hex the tap's ray meets
// first (walls are solid; a pit is its hole's mouth), and that hex's lit move or target is what the tap means.
// How to tell it works: arena3d-math.test.ts (the layout against shared's map, the prism and figure ray tests, the tap
// rule with a figure in front of a lit hex, sprite cubes, geometry with no hidden faces); e2e/arena.mjs (3D taps).
// What makes it stale: a map bigger than 16 x 16 (fine, but the textures' scale was chosen for these), new tiles (TOP),
// sprites that aren't 16 rows of palette letters (spriteFigure reads any rectangle), the flat map's hex orientation.
import { ARENA_MAPS, PALETTE, hexKey, mapHexes, type ArenaMapKey, type ArenaTile, type Hex } from "@commons/shared";

// ---------------------------------------------------------------- sizes (world units; a figure's cube is VOXEL)

/** A hex's centre to corner. A sprite is 16 cubes of VOXEL, so a figure stands about as wide as its hex. */
export const HEX_R = 11;
export const APOTHEM = (HEX_R * Math.sqrt(3)) / 2;
/** One sprite pixel's cube. */
export const VOXEL = 1.05;
/** The board slab's underside (the side faces at the board's edge run down to it). */
export const BOTTOM_Y = -6;
export const WATER_Y = -1.6;
/** A pit's floor: deep enough to read as a hole from any angle the camera allows. */
export const PIT_Y = -26;
/**
 * Walls: the outer ring low (nothing outside it to hide, and it never hides the last row), every wall inside it a column,
 * lower than a figure (its head shows over one) and low enough that from the player's seat the middle of the hex behind
 * a column mostly shows (e2e/arena.mjs found a 13-high cairn hiding a lit hex's middle at 48 degrees; 11 at 52 does not).
 */
export const WALL_TALL = 11;
export const WALL_LOW = 5;
/** A figure's base (a round one for heroes, a hex for monsters), its top where the sprite's feet stand. */
export const BASE_H = 1.4;
/** The door arch: posts and a lintel over a figure's head. */
export const ARCH_H = 18;
/** The textures repeat every TEX_WORLD units: one texel a world unit, about one figure cube. */
export const TEX_WORLD = 32;

export type V3 = readonly [number, number, number];

// ---------------------------------------------------------------- the layout

export interface LaidHex {
  hex: Hex;
  key: string;
  tile: ArenaTile;
  /** The centre on the board (y up; x east; z south, as the flat map's rows go down). */
  x: number;
  z: number;
  /** What is drawn: the tile's top (a pit's is its floor). */
  top: number;
  /** What a tap meets: the top, but a pit's mouth (0), so a tap into a hole is that hole. */
  pickTop: number;
  /** On the map's outer ring (a wall there is a low one). */
  border: boolean;
}

export interface ArenaLayout {
  map: ArenaMapKey;
  cols: number;
  rows: number;
  hexes: LaidHex[];
  byKey: Map<string, LaidHex>;
  /** The board's extent: x and z of its outer corners (hex corners included). */
  minX: number; maxX: number; minZ: number; maxZ: number;
  /** Where the map's heroes start, on average (the player's side of the board). */
  heroSide: { x: number; z: number };
  /** Axial to the board's centre (the map is centred on 0, 0). */
  cx: number; cz: number;
}

/** A tile's drawn top. */
export function topOf(tile: ArenaTile, border: boolean): number {
  return tile === "water" ? WATER_Y : tile === "pit" ? PIT_Y : tile === "wall" ? (border ? WALL_LOW : WALL_TALL) : 0;
}

/** A hex's centre on the board before centring (pointy-top, as arena-model.ts hexCenter with y as z). */
const rawX = (h: Hex) => HEX_R * Math.sqrt(3) * (h.q + h.r / 2);
const rawZ = (h: Hex) => HEX_R * 1.5 * h.r;

const layouts = new Map<ArenaMapKey, ArenaLayout>();

/** The map laid out on the board, centred on 0, 0 (cached per map). */
export function arenaLayout(map: ArenaMapKey): ArenaLayout {
  const had = layouts.get(map);
  if (had) return had;
  const m = ARENA_MAPS[map];
  const rows = m.rows.length;
  const cols = Math.max(...m.rows.map((r) => r.length));
  const cx = (HEX_R * Math.sqrt(3) * (cols - 0.5)) / 2;
  const cz = (HEX_R * 1.5 * (rows - 1)) / 2;
  const hexes: LaidHex[] = mapHexes(m).map(({ hex, tile }) => {
    const row = hex.r;
    const col = hex.q + Math.floor(row / 2);
    const border = row === 0 || row === rows - 1 || col === 0 || col === m.rows[row].length - 1;
    const top = topOf(tile, border);
    return { hex, key: hexKey(hex), tile, x: rawX(hex) - cx, z: rawZ(hex) - cz, top, pickTop: tile === "pit" ? 0 : top, border };
  });
  const byKey = new Map(hexes.map((h) => [h.key, h]));
  const xs = hexes.map((h) => h.x);
  const zs = hexes.map((h) => h.z);
  const spawns = m.heroSpawns.map((h) => ({ x: rawX(h) - cx, z: rawZ(h) - cz }));
  const heroSide = {
    x: spawns.reduce((s, p) => s + p.x, 0) / Math.max(1, spawns.length),
    z: spawns.reduce((s, p) => s + p.z, 0) / Math.max(1, spawns.length),
  };
  const out: ArenaLayout = {
    map, cols, rows, hexes, byKey, cx, cz, heroSide,
    minX: Math.min(...xs) - APOTHEM, maxX: Math.max(...xs) + APOTHEM, minZ: Math.min(...zs) - HEX_R, maxZ: Math.max(...zs) + HEX_R,
  };
  layouts.set(map, out);
  return out;
}

/** A hex's centre on the board (x, z), laid out or not (a unit on the map always is). */
export function hexWorld(l: Pick<ArenaLayout, "cx" | "cz">, h: Hex): [number, number] {
  return [rawX(h) - l.cx, rawZ(h) - l.cz];
}

/** Cube rounding of fractional axial coordinates (the standard hex rounding, as shared's hexRound). */
export function roundHex(q: number, r: number): Hex {
  const s = -q - r;
  let rq = Math.round(q);
  let rr = Math.round(r);
  const rs = Math.round(s);
  const dq = Math.abs(rq - q);
  const dr = Math.abs(rr - r);
  const ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return { q: rq + 0, r: rr + 0 };
}

/** The hex under a point of the board's plane (x, z), on the map or not. */
export function hexAtPoint(l: Pick<ArenaLayout, "cx" | "cz">, x: number, z: number): Hex {
  const r = (z + l.cz) / (HEX_R * 1.5);
  const q = (x + l.cx) / (HEX_R * Math.sqrt(3)) - r / 2;
  return roundHex(q, r);
}

/**
 * The six sides of a pointy-top hex, in corner order: side i runs from corner i to corner i + 1, and faces the
 * neighbour at SIDE_DIRS[i] (east, south-east, south-west, west, north-west, north-east; z grows south).
 */
export const SIDE_DIRS: readonly Hex[] = [
  { q: 1, r: 0 }, { q: 0, r: 1 }, { q: -1, r: 1 }, { q: -1, r: 0 }, { q: 0, r: -1 }, { q: 1, r: -1 },
];
/** Corner i of a hex `size` from its centre (x, z offsets): at (60 i - 30) degrees, as the flat map draws them. */
export function hexCorner(i: number, size = HEX_R): [number, number] {
  const a = (Math.PI / 180) * (60 * i - 30);
  return [size * Math.cos(a), size * Math.sin(a)];
}

// ---------------------------------------------------------------- rays

/** The three pairs of parallel sides of a pointy-top hex: each pair's normal in (x, z). */
const SLABS: readonly (readonly [number, number])[] = [[1, 0], [0.5, Math.sqrt(3) / 2], [0.5, -Math.sqrt(3) / 2]];

/**
 * Where a ray enters an upright hex prism (centre cx, cz; from y0 to y1; `apothem` centre to side), as its distance
 * along the ray, or undefined when it misses (or the prism is wholly behind it). Three slabs for the sides, one for y.
 */
export function rayHexPrism(o: V3, d: V3, cx: number, cz: number, y0: number, y1: number, apothem = APOTHEM): number | undefined {
  let t0 = -Infinity;
  let t1 = Infinity;
  for (const [nx, nz] of SLABS) {
    const po = nx * (o[0] - cx) + nz * (o[2] - cz);
    const pd = nx * d[0] + nz * d[2];
    if (Math.abs(pd) < 1e-12) {
      if (Math.abs(po) > apothem) return undefined;
      continue;
    }
    const a = (-apothem - po) / pd;
    const b = (apothem - po) / pd;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  if (Math.abs(d[1]) < 1e-12) {
    if (o[1] < y0 || o[1] > y1) return undefined;
  } else {
    const a = (y0 - o[1]) / d[1];
    const b = (y1 - o[1]) / d[1];
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  if (t1 < Math.max(t0, 0)) return undefined;
  return Math.max(t0, 0);
}

/** The distance along a ray to an axis-aligned box (slab method), or undefined when it misses. */
export function rayBox(o: V3, d: V3, lo: V3, hi: V3): number | undefined {
  let t0 = -Infinity;
  let t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-12) {
      if (o[i] < lo[i] || o[i] > hi[i]) return undefined;
      continue;
    }
    const a = (lo[i] - o[i]) / d[i];
    const b = (hi[i] - o[i]) / d[i];
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  if (t1 < Math.max(t0, 0)) return undefined;
  return Math.max(t0, 0);
}

/** The first hex a ray meets (its pick prism, walls solid, pits by their mouth), with the distance. */
export function rayHex(l: ArenaLayout, o: V3, d: V3): { hex: LaidHex; t: number } | undefined {
  let best: { hex: LaidHex; t: number } | undefined;
  for (const h of l.hexes) {
    const t = rayHexPrism(o, d, h.x, h.z, BOTTOM_Y, h.pickTop);
    if (t !== undefined && (!best || t < best.t)) best = { hex: h, t };
  }
  return best;
}

// ---------------------------------------------------------------- figures (a unit's sprite in cubes)

export interface FigureCube { x: number; y: number; z: number; ch: string; shade: number }
/** One run of pixels in one row, in cubes in the figure's frame: x0..x1 across, y0..y1 up from its feet. */
export interface RunBox { x0: number; x1: number; y0: number; y1: number }
export interface SpriteFigure {
  cubes: FigureCube[];
  /** Height and width in cubes (the opaque rows and columns). */
  height: number;
  width: number;
  /** Half the deepest part's depth, in cubes. */
  halfDepth: number;
  /** Its left and right edges in cubes off the feet's middle. */
  left: number;
  right: number;
  runs: RunBox[];
}

/** An edge pixel (a clear or missing neighbour across, up or down) is DEPTH_EDGE cubes deep, the rest DEPTH_IN. */
export const DEPTH_EDGE = 2;
export const DEPTH_IN = 4;

/** A small stable hash of a cube's place to [0, 1) (so the same figure always shades the same). */
function hash01(a: number, b: number, c: number): number {
  let h = 2166136261;
  for (const v of [a * 2, b * 2, c * 2]) {
    h = Math.imul(h ^ ((v + 64) & 0xff), 16777619);
    h ^= h >>> 13;
  }
  return ((h >>> 0) % 10007) / 10007;
}

const opaque = (ch: string | undefined) => !!ch && ch !== "." && !!PALETTE[ch];

/**
 * A sprite's rows as a figure of cubes: each opaque pixel a column of cubes through the depth (DEPTH_EDGE at the
 * silhouette's edge, DEPTH_IN inside, so it reads rounded), centred on z = 0; x centred on the feet (the lowest two
 * opaque rows), y = 0 at the lowest opaque row's foot. Reads any rectangle of palette letters. `depth` (2026-12-17, a
 * boss's 32x32 look, arena3d-boss.ts): its own edge and inside depths, in its cubes.
 */
export function spriteFigure(rows: readonly string[], depth: { edge: number; inner: number } = { edge: DEPTH_EDGE, inner: DEPTH_IN }): SpriteFigure {
  const h = rows.length;
  const w = Math.max(0, ...rows.map((r) => r.length));
  const at = (x: number, y: number) => (y < 0 || y >= h ? undefined : rows[y][x]);
  let low = -1;
  let high = h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!opaque(at(x, y))) continue;
      if (high === h) high = y;
      low = y;
    }
  }
  if (low < 0) return { cubes: [], height: 0, width: 0, halfDepth: 0, left: 0, right: 0, runs: [] };
  // The feet: the lowest two opaque rows' columns (boots, a hem; above them an arm or a weapon may reach out), their middle.
  let f0 = w;
  let f1 = -1;
  let c0 = w;
  let c1 = -1;
  for (let y = high; y <= low; y++) {
    for (let x = 0; x < w; x++) {
      if (!opaque(at(x, y))) continue;
      c0 = Math.min(c0, x); c1 = Math.max(c1, x);
      if (y > low - 2) { f0 = Math.min(f0, x); f1 = Math.max(f1, x); }
    }
  }
  const mid = (f0 + f1 + 1) / 2;
  const cubes: FigureCube[] = [];
  const runs: RunBox[] = [];
  for (let y = high; y <= low; y++) {
    const up = low - y; // 0 = the foot row
    let runStart = -1;
    for (let x = 0; x <= w; x++) {
      const ch = x < w ? at(x, y) : undefined;
      const on = opaque(ch);
      if (on && runStart < 0) runStart = x;
      if (!on && runStart >= 0) { runs.push({ x0: runStart - mid, x1: x - mid, y0: up, y1: up + 1 }); runStart = -1; }
      if (!on) continue;
      const edge = !opaque(at(x - 1, y)) || !opaque(at(x + 1, y)) || !opaque(at(x, y - 1)) || !opaque(at(x, y + 1));
      const deep = edge ? depth.edge : depth.inner;
      for (let k = 0; k < deep; k++) {
        const z = k - deep / 2 + 0.5;
        const cx = x - mid + 0.5;
        const cy = up + 0.5;
        cubes.push({ x: cx, y: cy, z, ch: ch!, shade: 1 + (hash01(cx, cy, z) - 0.5) * 0.08 });
      }
    }
  }
  return { cubes, height: low - high + 1, width: c1 - c0 + 1, halfDepth: depth.inner / 2, left: c0 - mid, right: c1 + 1 - mid, runs };
}

/** A palette letter's colour for a vertex: linear RGB times the cube's shade (three wants vertex colours linear). */
export function letterColour(ch: string, shade = 1): [number, number, number] {
  const hex = PALETTE[ch]?.hex ?? "#ff00ff";
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => srgbLinear(v / 255) * shade) as [number, number, number];
}
/** sRGB 0..1 to linear, as three's ColorManagement does (games/voxels.ts srgbToLinear, kept here to stay pure of it). */
export function srgbLinear(c: number): number {
  return c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
}
const hexRgb = (hex: number, mul = 1): [number, number, number] =>
  [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((v) => srgbLinear(v / 255) * mul) as [number, number, number];

/** How far past a run's pixels a tap still means the figure (half a cube). */
export const RUN_MARGIN = 0.5;

/** A figure on the board for picking: its feet's point, the yaw and lean it is drawn at, its runs in cubes. */
export interface PickFigure { unit: number; x: number; y: number; z: number; yaw: number; lean?: number; runs: readonly RunBox[]; halfDepth: number }

/**
 * How far a standing figure leans back toward the camera (radians), by the camera's angle from straight down: none
 * from the player's seat (about 0.6 and lower), lying face up when looking straight down (FROM ABOVE), so a figure seen
 * from above shows its picture, not the top of its head.
 */
export const LEAN_FROM = 0.5;
export function leanFor(polar: number): number {
  return polar >= LEAN_FROM ? 0 : ((LEAN_FROM - Math.max(0, polar)) / LEAN_FROM) * (Math.PI / 2);
}

/**
 * Where a standing figure's feet go for a lean (the board's frame before its yaw): back up by its half depth and
 * toward the camera by half its height times the lean's sine, so a figure lying face up lies on its own hex.
 */
export function leanOffset(heightCubes: number, halfDepth: number, lean: number): V3 {
  const s = Math.sin(lean);
  return [0, halfDepth * VOXEL * s, ((heightCubes * VOXEL) / 2) * s];
}

/**
 * The distance along a ray to a figure's pixels (a box a run, in its frame: off its feet, turned back by its yaw and
 * then its lean, one cube VOXEL; `margin` cubes more each way: RUN_MARGIN for a thumb, 0 for "drawn here"), or
 * undefined when the ray passes between them.
 */
export function rayFigure(o: V3, d: V3, f: PickFigure, margin = RUN_MARGIN): number | undefined {
  // Three turns a point about y by `yaw` as x' = x cos + z sin, z' = -x sin + z cos; this is its inverse.
  const c = Math.cos(f.yaw);
  const s = Math.sin(f.yaw);
  const ox = o[0] - f.x;
  const oz = o[2] - f.z;
  let lo: V3 = [(ox * c - oz * s) / VOXEL, (o[1] - f.y) / VOXEL, (ox * s + oz * c) / VOXEL];
  let ld: V3 = [d[0] * c - d[2] * s, d[1], d[0] * s + d[2] * c];
  if (f.lean) {
    // The figure leans back by a turn of -lean about its x axis; undo it with +lean (y' = y cos - z sin, z' = y sin + z cos).
    const lc = Math.cos(f.lean);
    const ls = Math.sin(f.lean);
    lo = [lo[0], lo[1] * lc - lo[2] * ls, lo[1] * ls + lo[2] * lc];
    ld = [ld[0], ld[1] * lc - ld[2] * ls, ld[1] * ls + ld[2] * lc];
  }
  let best: number | undefined;
  const zd = f.halfDepth + margin;
  for (const r of f.runs) {
    const t = rayBox(lo, ld, [r.x0 - margin, r.y0, -zd], [r.x1 + margin, r.y1, zd]);
    if (t !== undefined && (best === undefined || t < best)) best = t;
  }
  // The ray was scaled into cubes (its origin divided by VOXEL, its direction not), so a distance comes back x VOXEL.
  return best === undefined ? undefined : best * VOXEL;
}

// ---------------------------------------------------------------- what a tap means

export type ArenaPick =
  | { kind: "move"; q: number; r: number }
  | { kind: "target"; unit: number }
  | { kind: "none"; hex?: Hex };

/**
 * The units the board draws, by number: every unit standing (not down, not gone), and a down unit only where nobody
 * stands on its hex (the last one down there). A unit that left is never drawn. So a down figure and a live one never
 * share a hex on the board, and the live one is the one a tap there can mean (review card #14: Goblin 2 down and Ogre 2
 * alive both at 1,6).
 */
export function drawnUnits(units: readonly { q: number; r: number; down?: boolean; out?: boolean }[]): number[] {
  const standing = new Set(units.flatMap((u) => (!u.down && !u.out ? [hexKey(u)] : [])));
  const downAt = new Map<string, number>();
  units.forEach((u, i) => { if (u.down && !u.out && !standing.has(hexKey(u))) downAt.set(hexKey(u), i); });
  return units.flatMap((u, i) => (u.out ? [] : u.down ? (downAt.get(hexKey(u)) === i ? [i] : []) : [i]));
}

export interface PickScene {
  layout: ArenaLayout;
  /** The lit hexes (my moves), by hex key. */
  lit: ReadonlySet<string>;
  /** The targets (attack, or heal while healing) by the hex they stand on. */
  targetAt: ReadonlyMap<string, number>;
  /** The targets' figures (only targets: every other figure is air to a tap). */
  figures: readonly PickFigure[];
}

/**
 * What a tap along this ray means: the nearest of the first hex it meets and the targets' figures. A target's figure
 * first: that target. A hex: its lit move, else the target standing on it, else nothing (the hex, for the cursor).
 * Figures that aren't targets are never in the way, so a lit hex behind one is still the hex (review card #4). Where
 * the ray lands on a lit hex, a target's figure wins only by its drawn pixels, never by the half cube a thumb gets
 * round them (review card #14: a lit hex's own uncovered pixels win over a figure in front of it).
 */
export function pickArena(o: V3, d: V3, s: PickScene): ArenaPick {
  const hit = rayHex(s.layout, o, d);
  const onLit = !!hit && s.lit.has(hit.hex.key);
  let fig: { unit: number; t: number } | undefined;
  for (const f of s.figures) {
    const t = rayFigure(o, d, f, onLit ? 0 : RUN_MARGIN);
    if (t !== undefined && (!fig || t < fig.t)) fig = { unit: f.unit, t };
  }
  if (fig && (!hit || fig.t <= hit.t)) return { kind: "target", unit: fig.unit };
  if (!hit) return { kind: "none" };
  const k = hit.hex.key;
  if (s.lit.has(k)) return { kind: "move", q: hit.hex.hex.q, r: hit.hex.hex.r };
  const u = s.targetAt.get(k);
  if (u !== undefined) return { kind: "target", unit: u };
  return { kind: "none", hex: hit.hex.hex };
}

// ---------------------------------------------------------------- the board's static geometry

/** A mesh as plain arrays: three floats a vertex for position, normal and colour (linear), two for uv. */
export interface MeshArrays { positions: number[]; normals: number[]; colours: number[]; uvs: number[]; index: number[] }
const emptyMesh = (): MeshArrays => ({ positions: [], normals: [], colours: [], uvs: [], index: [] });

/** A flat polygon (3 or 4 corners) facing `n`: its corners turned round if they wind the other way. */
function face(m: MeshArrays, pts: V3[], n: V3, uv: (p: V3) => [number, number], col: (p: V3) => readonly [number, number, number]) {
  const [a, b, c] = pts;
  const cr = [
    (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
    (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
  ];
  const ps = cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] < 0 ? [...pts].reverse() : pts;
  const base = m.positions.length / 3;
  for (const p of ps) {
    m.positions.push(p[0], p[1], p[2]);
    m.normals.push(n[0], n[1], n[2]);
    const [u, v] = uv(p);
    m.uvs.push(u, v);
    const cc = col(p);
    m.colours.push(cc[0], cc[1], cc[2]);
  }
  for (let i = 1; i + 1 < ps.length; i++) m.index.push(base, base + i, base + i + 1);
}

/** The tiles' colours (the flat map's TILE_FILL family, a little brighter where a lamp lights them). */
export const TILE_RGB = Object.freeze({
  floor: 0x3b4489, door: 0x8a6d55, water: 0x2f5f9e, waterBank: 0x2a3f78, pitFloor: 0x05060f,
  wallSide: 0x28306e, wallTop: 0x3a4494, lowSide: 0x2b3474, lowTop: 0x46519f, archPost: 0x8a6d55, archTop: 0xc9a27e,
});

/** Darker with depth below the floor (a pit's walls fade to black). */
const depthShade = (y: number) => (y >= -2 ? 1 : Math.max(0.1, 1 - ((-2 - y) / (-2 - PIT_Y)) * 0.9));

export interface BoardMeshes { stone: MeshArrays; water: MeshArrays; brick: MeshArrays }

/**
 * The board's static meshes: every hex's top at its height, and a side wherever the neighbour across it stands lower
 * (or off the map), from this top down to the neighbour's (or the slab's underside), so a pit's walls are its
 * neighbours' sides running down into the dark and water sits under its banks. No face is drawn where a neighbour as
 * high covers it. Walls and arches go in `brick`, water's surface in `water`, the rest in `stone`. UVs are the board's
 * own (TEX_WORLD units a repeat), so the stone and brick run on across hexes. Each hex's colour varies a few percent
 * by a hash of where it is.
 */
export function boardMeshes(l: ArenaLayout): BoardMeshes {
  const out: BoardMeshes = { stone: emptyMesh(), water: emptyMesh(), brick: emptyMesh() };
  const topUv = (p: V3): [number, number] => [p[0] / TEX_WORLD, p[2] / TEX_WORLD];
  for (const h of l.hexes) {
    const vary = 1 + (hash01(h.hex.q, h.hex.r, 7) - 0.5) * 0.08;
    const corners = [0, 1, 2, 3, 4, 5].map((i) => hexCorner(i)).map(([dx, dz]) => [h.x + dx, h.z + dz] as const);
    const wall = h.tile === "wall";
    const target = wall ? out.brick : h.tile === "water" ? out.water : out.stone;
    const topHex = h.tile === "pit" ? TILE_RGB.pitFloor : wall ? (h.border ? TILE_RGB.lowTop : TILE_RGB.wallTop) : TILE_RGB[h.tile === "door" ? "door" : h.tile === "water" ? "water" : "floor"];
    const topCol = hexRgb(topHex, vary);
    face(target, corners.map(([x, z]) => [x, h.top, z] as V3), [0, 1, 0], topUv, () => topCol);
    // Sides, where the neighbour is lower or off the map.
    for (let i = 0; i < 6; i++) {
      const dir = SIDE_DIRS[i];
      const n = l.byKey.get(hexKey({ q: h.hex.q + dir.q, r: h.hex.r + dir.r }));
      const below = n ? n.top : BOTTOM_Y;
      if (below >= h.top) continue;
      const [ax, az] = corners[i];
      const [bx, bz] = corners[(i + 1) % 6];
      const mx = (ax + bx) / 2 - h.x;
      const mz = (az + bz) / 2 - h.z;
      const len = Math.hypot(mx, mz);
      const nrm: V3 = [mx / len, 0, mz / len];
      // Along the side: the board's own coordinate across this face (x for a north or south facing side, else z).
      const along = Math.abs(nrm[2]) > Math.abs(nrm[0]) ? 0 : 2;
      const uv = (p: V3): [number, number] => [p[along] / TEX_WORLD, p[1] / TEX_WORLD];
      const sideHex = wall ? (h.border ? TILE_RGB.lowSide : TILE_RGB.wallSide) : h.tile === "water" ? TILE_RGB.waterBank : h.tile === "door" ? TILE_RGB.door : TILE_RGB.floor;
      const sideBase = hexRgb(sideHex, vary * (wall ? 1 : 0.8));
      const col = (p: V3) => sideBase.map((c) => c * depthShade(p[1])) as [number, number, number];
      const sideMesh = wall ? out.brick : out.stone;
      face(sideMesh, [[ax, h.top, az], [bx, h.top, bz], [bx, below, bz], [ax, below, az]], nrm, uv, col);
    }
    if (h.tile === "door") arch(out.brick, l, h);
  }
  return out;
}

/** A hex's three axes, each a pair of opposite neighbours: east-west first (a tie goes to it). */
const AXES: readonly (readonly [Hex, Hex])[] = [[{ q: 1, r: 0 }, { q: -1, r: 0 }], [{ q: 1, r: -1 }, { q: -1, r: 1 }], [{ q: 0, r: -1 }, { q: 0, r: 1 }]];

/**
 * The way through a door: the hex axis with walkable ground at both ends (a gate between two floors), else with it at
 * one end and the map's edge at the other (a door in the outer wall), else walkable at one end; a tie goes east-west.
 * Returned as the board's direction along it.
 */
export function doorWay(l: ArenaLayout, h: LaidHex): [number, number] {
  const at = (d: Hex) => l.byKey.get(hexKey({ q: h.hex.q + d.q, r: h.hex.r + d.r }));
  const walk = (n: LaidHex | undefined) => !!n && n.tile !== "wall" && n.tile !== "pit";
  let best: { score: number; d: Hex } | undefined;
  for (const [a, b] of AXES) {
    const na = at(a);
    const nb = at(b);
    const score = (walk(na) && walk(nb) ? 2 : walk(na) || walk(nb) ? 1 : 0) + ((walk(na) && !nb) || (walk(nb) && !na) ? 0.5 : 0);
    if (!best || score > best.score) best = { score, d: walk(na) || !walk(nb) ? a : b };
  }
  const [x, z] = hexWorld(l, { q: h.hex.q + best!.d.q, r: h.hex.r + best!.d.r });
  return [x - h.x, z - h.z];
}

/** A door's arch: two posts and a lintel across the way through (doorWay). */
function arch(m: MeshArrays, l: ArenaLayout, h: LaidHex) {
  const [px, pz] = doorWay(l, h);
  const len = Math.hypot(px, pz);
  // Across the way (where the posts stand) and along it.
  const ax = -pz / len;
  const az = px / len;
  const wx = px / len;
  const wz = pz / len;
  const span = APOTHEM - 1.6;
  const post = 1.5; // half a post's width
  const box = (c: V3, half: V3, hex: number) => {
    // A box turned so its x runs across the way and z along it; five faces (none underneath).
    const col = hexRgb(hex);
    const P = (sx: number, sy: number, sz: number): V3 => [c[0] + ax * sx * half[0] + wx * sz * half[2], c[1] + sy * half[1], c[2] + az * sx * half[0] + wz * sz * half[2]];
    const uvA = (p: V3): [number, number] => [(p[0] * ax + p[2] * az) / TEX_WORLD, p[1] / TEX_WORLD];
    const uvW = (p: V3): [number, number] => [(p[0] * wx + p[2] * wz) / TEX_WORLD, p[1] / TEX_WORLD];
    const uvT = (p: V3): [number, number] => [p[0] / TEX_WORLD, p[2] / TEX_WORLD];
    const k = () => col;
    face(m, [P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1)], [wx, 0, wz], uvA, k);
    face(m, [P(-1, -1, -1), P(1, -1, -1), P(1, 1, -1), P(-1, 1, -1)], [-wx, 0, -wz], uvA, k);
    face(m, [P(1, -1, -1), P(1, -1, 1), P(1, 1, 1), P(1, 1, -1)], [ax, 0, az], uvW, k);
    face(m, [P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1)], [-ax, 0, -az], uvW, k);
    face(m, [P(-1, 1, -1), P(1, 1, -1), P(1, 1, 1), P(-1, 1, 1)], [0, 1, 0], uvT, k);
  };
  for (const side of [-1, 1]) {
    box([h.x + ax * side * span, (ARCH_H - 2.6) / 2, h.z + az * side * span], [post, (ARCH_H - 2.6) / 2, post], TILE_RGB.archPost);
  }
  box([h.x, ARCH_H - 1.3, h.z], [span + post, 1.3, post + 0.3], TILE_RGB.archTop);
}

// ---------------------------------------------------------------- textures (brightness, multiplied into the colours)

/** A square texture's texels as RGBA bytes, from a brightness per texel (0..1). */
function texture(size: number, at: (x: number, y: number) => number): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = Math.round(Math.max(0, Math.min(1, at(x, y))) * 255);
      const i = (y * size + x) * 4;
      out[i] = v; out[i + 1] = v; out[i + 2] = v; out[i + 3] = 255;
    }
  }
  return out;
}

export const TEX_SIZE = 32;

/** Flagstones: blocks of 8 x 6 texels, every other course offset half a block, dark joints, a little grain. */
export function stoneTexture(): Uint8Array {
  return texture(TEX_SIZE, (x, y) => {
    const course = Math.floor(y / 6);
    const bx = (x + (course % 2) * 4) % TEX_SIZE;
    if (y % 6 === 5 || bx % 8 === 7) return 0.7;
    const block = hash01(Math.floor(bx / 8), course, 3);
    return 0.86 + block * 0.1 + (hash01(x, y, 1) - 0.5) * 0.06;
  });
}

/** Bricks: courses of 4 texels, bricks 8 long, offset every other course, mortar darker. */
export function brickTexture(): Uint8Array {
  return texture(TEX_SIZE, (x, y) => {
    const course = Math.floor(y / 4);
    const bx = (x + (course % 2) * 4) % TEX_SIZE;
    if (y % 4 === 3 || bx % 8 === 7) return 0.62;
    return 0.85 + hash01(Math.floor(bx / 8), course, 5) * 0.13 + (hash01(x, y, 2) - 0.5) * 0.05;
  });
}

/** Water: still, with short light ripples in pixel steps (no animation: the board draws only when something changes). */
export function waterTexture(): Uint8Array {
  return texture(TEX_SIZE, (x, y) => {
    const band = (y + Math.floor(x / 8) * 3) % 8;
    const ripple = band === 0 && (x + y) % 16 < 6;
    return ripple ? 1 : 0.78 + (hash01(x, y, 4) - 0.5) * 0.05;
  });
}
