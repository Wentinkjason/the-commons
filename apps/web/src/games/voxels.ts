// What: SPACES-SPEC G2, the 3D pieces' builder (pure: no three in it). A piece's model (games/pieces.ts PieceModel)
// becomes cubes: each row of its side view spun round the piece's axis like a lathe (a cube at distance d from the axis
// takes the row's letter at column 8 + floor(d), so a row's outer letters are its rim and a '.' inside makes a ring),
// except the carved rows (the knight's head, the king's cross: the side view through the depth, where the front and top
// views also have a cube); then battlements and crown points are notched, the bishop's slit sawn or lit, windows painted.
// Cubes with all six neighbours present are dropped, and each cube's shade varies a little by a hash of where it is (a
// ledge, a cube with nothing on top, a little lighter), so a piece looks carved and the same place always draws the same.
// Then the merged mesh the board draws (mergedMesh): only the cube faces no other cube of the piece covers, each with
// its colour baked in (linear, as three wants vertex colours), one geometry per piece kind and side, instanced across
// the board by board3d.ts. And the knights' turn: facing the opponent, turned toward the board's middle.
// Why: the owner picked Lamplight (2026-12-05) from pictures this builder drew (e2e/chess-candidates.mjs); the merge is
// how its taller pieces stay light on a phone: the 32-piece opening drew 142,080 triangles a pass as instanced cubes
// and draws 72,624 merged, in 12 draw calls a pass instead of 32.
// How to tell it works: games/voxels.test.ts (spun rows round, carves, notches, the slit, culling, determinism, every
// cube inside its square, the merged mesh's faces, the knights' turn).
// What makes it stale: a set with rules this doesn't read (add them to PieceModel), the board's square size
// (board-math.ts SQ), three's colour management (srgbToLinear mirrors ColorManagement's sRGB to linear).
import type { ModelTone, PieceKind, PieceModel, Side, SolidSet } from "./pieces";
import type { PickRow } from "./board-math";

/** A small, stable hash of a cube's place to [0, 1). */
export function hash01(kind: string, x: number, y: number, z: number): number {
  let h = 2166136261 ^ kind.charCodeAt(0);
  for (const v of [x * 2, y * 2, z * 2]) {
    h = Math.imul(h ^ ((v + 64) & 0xff), 16777619);
    h ^= h >>> 13;
  }
  return ((h >>> 0) % 10007) / 10007;
}

export interface ModelCube {
  /** Centre of a unit cube: x across the side view (-7.5..7.5), y up from the board (0.5 = the base row), z depth. */
  x: number;
  y: number;
  z: number;
  tone: ModelTone;
  /** Brightness multiplier, about 1 (0.97..1.03, times 1.05 on a ledge; 1 for lamplight). */
  shade: number;
}

const key = (x: number, y: number, z: number) => `${Math.round(x * 2)},${Math.round(y * 2)},${Math.round(z * 2)}`;

/** Every cube of one piece, hidden ones culled. The base row at y = 0.5, so the piece stands on y = 0. */
export function buildModel(kind: PieceKind, m: PieceModel): ModelCube[] {
  const rows = m.rows;
  const top = rows.length - 1;
  const carve = m.carve;
  const carved = (r: number) => !!carve && r >= carve.from && r <= carve.to;
  const cubes = new Map<string, { x: number; y: number; z: number; tone: ModelTone; r: number }>();
  const put = (x: number, y: number, z: number, tone: ModelTone, r: number) => cubes.set(key(x, y, z), { x, y, z, tone, r });

  rows.forEach((row, r) => {
    const y = top - r + 0.5;
    if (carve && carved(r)) {
      const front = carve.front[r - carve.from];
      for (let i = 0; i < 16; i++) {
        const c = row[i];
        if (c === ".") continue;
        for (let j = 0; j < 16; j++) {
          if (front[j] === ".") continue;
          if (carve.top && carve.top[j][i] === ".") continue;
          put(i - 7.5, y, j - 7.5, (c === "t" && front[j] === "b" ? "b" : c) as ModelTone, r);
        }
      }
      return;
    }
    let first = -1;
    let last = -1;
    for (let i = 0; i < 16; i++) if (row[i] !== ".") { if (first < 0) first = i; last = i; }
    if (first < 0) return;
    const half = (last - first + 1) / 2;
    const n = m.notch?.find((t) => r >= t.from && r <= t.to);
    for (let gx = -8; gx < 8; gx++) {
      for (let gz = -8; gz < 8; gz++) {
        const x = gx + 0.5;
        const z = gz + 0.5;
        const d = Math.hypot(x, z);
        if (d > half) continue;
        const c = row[Math.min(8 + Math.floor(d), last)];
        if (c === ".") continue;
        if (n && d > n.minR) {
          if (n.style === "axes") {
            if (Math.abs(x) < n.gap / 2 || Math.abs(z) < n.gap / 2) continue;
          } else {
            const t = ((Math.atan2(z, x) / (2 * Math.PI) + 1) * n.n + (n.phase ?? 0)) % 1;
            if (t > n.keep) continue;
          }
        }
        put(x, y, z, c as ModelTone, r);
      }
    }
  });

  // The bishop's slit: a line in the side view (column, row), through the whole depth.
  for (const s of m.slot ?? []) {
    const [ax, ay] = s.a;
    const [bx, by] = s.b;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    for (const [k, c] of [...cubes]) {
      const px = c.x + 7.5;
      const py = c.r;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const dist = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (dist <= s.width / 2) {
        if (s.tone) c.tone = s.tone;
        else cubes.delete(k);
      } else if (s.wall && dist <= s.width / 2 + 1) c.tone = s.wall;
    }
  }

  // Windows and doors: the outermost cube on each face in the band, sunk `recess` cubes, then painted.
  for (const p of m.paint ?? []) {
    for (const face of p.faces) {
      const axis = face[1] as "x" | "z";
      const sign = face[0] === "+" ? 1 : -1;
      const across = axis === "z" ? "x" : "z";
      const lines = new Map<string, { y: number; a: number; out: number[] }>();
      for (const c of cubes.values()) {
        if (c.r < p.from || c.r > p.to) continue;
        if (Math.abs(c[across]) > p.half) continue;
        if (c[axis] * sign <= 0) continue;
        const lk = `${c.y},${c[across]}`;
        const line = lines.get(lk) ?? { y: c.y, a: c[across], out: [] };
        line.out.push(c[axis] * sign);
        lines.set(lk, line);
      }
      for (const line of lines.values()) {
        const outer = Math.max(...line.out);
        const at = (o: number) => (axis === "z" ? key(line.a, line.y, o * sign) : key(o * sign, line.y, line.a));
        for (let i = 0; i < p.recess; i++) cubes.delete(at(outer - i));
        const c = cubes.get(at(outer - p.recess));
        if (c) c.tone = p.tone;
      }
    }
  }

  const have = new Set(cubes.keys());
  const out: ModelCube[] = [];
  for (const c of cubes.values()) {
    const hidden = have.has(key(c.x + 1, c.y, c.z)) && have.has(key(c.x - 1, c.y, c.z)) &&
      have.has(key(c.x, c.y + 1, c.z)) && have.has(key(c.x, c.y - 1, c.z)) &&
      have.has(key(c.x, c.y, c.z + 1)) && have.has(key(c.x, c.y, c.z - 1));
    if (hidden) continue;
    const ledge = !have.has(key(c.x, c.y + 1, c.z));
    let shade = 1 + (hash01(kind, c.x, c.y, c.z) - 0.5) * (c.tone === "g" ? 0 : 0.06);
    if (ledge && c.tone !== "g") shade *= 1.05;
    out.push({ x: c.x, y: c.y, z: c.z, tone: c.tone, shade });
  }
  return out;
}

/** A model's height in cubes (its rows from the first one drawn). */
export function modelHeight(m: PieceModel): number {
  const first = m.rows.findIndex((r) => /[^.]/.test(r));
  return first < 0 ? 0 : m.rows.length - first;
}

/**
 * What a tap can hit (board-math.ts pickSquare): for each row of cubes from the base up, the x and z its cubes' faces
 * span in the piece's own frame (a carved row keeps its own: the cross one cube either side of z = 0, the knight's
 * head off the axis toward its muzzle); the board turns the ray into the piece's frame, so the box turns with it.
 * Review card #4 (2026-12-05): the first version was one square box a row as wide as the row's farthest corner from
 * the axis, too deep for a cross and on both sides of a knight's head.
 */
export function pickProfile(cubes: readonly ModelCube[]): (PickRow | undefined)[] {
  const rows: (PickRow | undefined)[] = [];
  for (const c of cubes) {
    const i = Math.floor(c.y);
    const r = rows[i];
    if (!r) rows[i] = { x0: c.x - 0.5, x1: c.x + 0.5, z0: c.z - 0.5, z1: c.z + 0.5 };
    else {
      r.x0 = Math.min(r.x0, c.x - 0.5);
      r.x1 = Math.max(r.x1, c.x + 0.5);
      r.z0 = Math.min(r.z0, c.z - 0.5);
      r.z1 = Math.max(r.z1, c.z + 0.5);
    }
  }
  return Array.from(rows);
}

/** A piece's height in cubes: the pick box and screenPoint read it. */
export function pieceHeight(kind: PieceKind, set: SolidSet): number {
  return modelHeight(set.models[kind]);
}

/**
 * The board's turn for a piece (radians about the upright axis): a knight faces its opponent (its muzzle, at -x in the
 * map, toward Black's side for White, -z, and toward White's for Black, +z), turned `angle` degrees toward the board's
 * middle (files a-d toward h, e-h toward a), so both players see its profile; the rest stand as built.
 */
export function pieceTurn(kind: PieceKind, side: Side, square: string, angle = 0): number {
  if (kind !== "N") return 0;
  const s = "abcd".includes(square[0]) ? 1 : -1;
  const t = (angle * Math.PI) / 180;
  return side === "white" ? -Math.PI / 2 - s * t : Math.PI / 2 + s * t;
}

/** sRGB 0..1 to linear, as three's ColorManagement converts a hex colour. */
export function srgbToLinear(c: number): number {
  return c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
}

/** A cube's colour for a side: the palette's letter, in linear RGB, times its shade (and the glow for lamplight). */
export function cubeColour(set: SolidSet, side: Side, c: ModelCube): [number, number, number] {
  const hex = set.palette[side][c.tone];
  const mul = c.shade * (c.tone === "g" ? set.glow : 1);
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((v) => srgbToLinear(v / 255) * mul) as [number, number, number];
}

export interface MergedMesh {
  /** Three floats a vertex: position, the face's normal, the cube's colour (linear). Four vertices a face. */
  positions: Float32Array;
  normals: Float32Array;
  colours: Float32Array;
  /** Two triangles a face. */
  index: Uint32Array;
  faces: number;
  triangles: number;
}

/** The six faces of a unit cube: the outward normal and its four corners (counter-clockwise seen from outside). */
const FACES: readonly { n: readonly [number, number, number]; corners: readonly (readonly [number, number, number])[] }[] = [
  { n: [1, 0, 0], corners: [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]] },
  { n: [-1, 0, 0], corners: [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]] },
  { n: [0, 1, 0], corners: [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]] },
  { n: [0, -1, 0], corners: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]] },
  { n: [0, 0, 1], corners: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
  { n: [0, 0, -1], corners: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]] },
];

/**
 * One piece as one mesh: every cube face that no other cube of the piece covers, each a quad of two triangles in the
 * cube's colour. Hidden faces (between two cubes) are never drawn, so a piece is about half the triangles its cubes
 * would be one by one. Any cube with a centre will do (2026-12-05: the hex arena's figures, arena/arena3d-math.ts, pass
 * their sprite's cubes with the palette letter in place of a tone).
 */
export function mergedMesh<C extends { x: number; y: number; z: number } = ModelCube>(
  cubes: readonly C[], colourOf: (c: C) => readonly [number, number, number],
): MergedMesh {
  const have = new Set(cubes.map((c) => key(c.x, c.y, c.z)));
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  let faces = 0;
  for (const c of cubes) {
    const rgb = colourOf(c);
    for (const f of FACES) {
      if (have.has(key(c.x + f.n[0], c.y + f.n[1], c.z + f.n[2]))) continue;
      const base = faces * 4;
      for (const [dx, dy, dz] of f.corners) {
        pos.push(c.x + dx, c.y + dy, c.z + dz);
        nor.push(f.n[0], f.n[1], f.n[2]);
        col.push(rgb[0], rgb[1], rgb[2]);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      faces++;
    }
  }
  return {
    positions: new Float32Array(pos), normals: new Float32Array(nor), colours: new Float32Array(col),
    index: new Uint32Array(idx), faces, triangles: faces * 2,
  };
}

/** Cubes, the triangles they cost drawn one by one (12 a cube) and merged (2 a face no other cube covers). */
export function geometryOf(cubes: readonly { x: number; y: number; z: number }[]): { cubes: number; triangles: number; mergedTriangles: number } {
  const have = new Set(cubes.map((c) => key(c.x, c.y, c.z)));
  let faces = 0;
  for (const c of cubes) for (const f of FACES) if (!have.has(key(c.x + f.n[0], c.y + f.n[1], c.z + f.n[2]))) faces++;
  return { cubes: cubes.length, triangles: cubes.length * 12, mergedTriangles: faces * 2 };
}
