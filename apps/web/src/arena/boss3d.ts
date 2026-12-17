// What: the arena boss's standing marks in the 3D board (arena3d.ts calls this; loaded with it, never in the shell): a
// pending mark's hexes as DANGER (vermilion hazard stripes on the floor and a bright rim, a chevron on each hex of a
// lane pointing the way it runs), the entrance ring in violet with the anchor's arrow, a lane's stop as a cream bar on
// the cairn and a crash wall as a yellow starburst with a red "!", the ground (burning with embers, ash, flooded,
// drained), the props (a bronze damper plate, a bridge switch, the drowned lantern), a red "!" over my own hero while it
// stands in a mark and a green ring on each lit move that leaves it, and a dazed boss's three still pebbles.
// Why: the owner (2026-12-11): "I want the boss fights to feel like boss fights"; a mark is fair only if it reads at a
// glance, in 3D as in FLAT, and never by colour alone (stripes, rims, chevrons, glyphs). The board's rule 1 stands:
// nothing here draws by itself; it is placed when the board draws anyway (a scene change, the camera, an animation).
// How to tell it works: e2e/arena-boss.mjs (every fixture at 390 and 1440 in 3D; the marks read apart from the amber
// moves and the pink targets); boss-model.test.ts for what is marked.
// What makes it stale: a new mark role, ground or prop kind (boss-model.ts), the board's layout (arena3d-math.ts).
import {
  BufferAttribute, BufferGeometry, Color, DataTexture, InstancedMesh, Matrix4, MeshBasicMaterial, NearestFilter, Quaternion, RepeatWrapping,
  Vector3, type Scene,
} from "three";
import { HEX_DIRECTIONS, type ArenaGroundKind } from "@commons/shared";
import { HEX_R, type ArenaLayout } from "./arena3d-math";
import type { MarkRole } from "./boss-model";
import { dazedVoxels } from "./boss-anim";
import type { P3 } from "./arena-anim";

/** What the board is told about the boss, from boss-model.ts (ArenaBoard.tsx builds it). */
export interface Boss3DScene {
  cells: readonly { key: string; role: MarkRole; dir?: number }[];
  ground: readonly { key: string; kind: ArenaGroundKind }[];
  props: readonly { key: string; prop: string; spent: boolean }[];
  /** My hero, standing in a mark (a red "!" over it). */
  alarm?: number;
  /** While it does: my lit moves that leave every mark (a green ring each). */
  safe?: readonly string[];
  /** The boss's unit while it is dazed (three still pebbles over its crown). */
  dazed?: number;
}

export const DANGER = 0xff5a36;
const DANGER_RIM = 0xff7a50;
const RISE = 0xa98bff;
const SAFE = 0x59e08a;
const CREAM = 0xf3e9d2;
const GROUND_COLOUR: Readonly<Record<ArenaGroundKind, number>> = Object.freeze({ burning: 0xd2451e, ash: 0x5d5862, flooded: 0x2f6fb0, drained: 0x8a7553 });
const CAP = 160;

/** A flat pointy-top hexagon facing up with uvs (so a texture lies the same way on every hex), or a ring of one. */
function hexGeometry(size: number, inner = 0): BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const corner = (i: number, s: number) => { const a = (Math.PI / 180) * (60 * i - 30); return [s * Math.cos(a), 0, s * Math.sin(a)]; };
  const push = (p: number[]) => { pos.push(...p); uv.push(p[0] / HEX_R + 0.5, p[2] / HEX_R + 0.5); };
  if (inner <= 0) {
    push([0, 0, 0]);
    for (let i = 0; i < 6; i++) push(corner(i, size));
    for (let i = 0; i < 6; i++) idx.push(0, 1 + ((i + 1) % 6), 1 + i);
  } else {
    for (let i = 0; i < 6; i++) { push(corner(i, size)); push(corner(i, inner)); }
    for (let i = 0; i < 6; i++) { const a = i * 2, b = ((i + 1) % 6) * 2; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute("normal", new BufferAttribute(new Float32Array(pos.map((_, i) => (i % 3 === 1 ? 1 : 0))), 3));
  g.setAttribute("uv", new BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(new BufferAttribute(new Uint32Array(idx), 1));
  return g;
}

/** Hazard stripes: white bands on a faint white (the instance's colour tints both), diagonal, 16 texels square. */
function stripeTexture(): DataTexture {
  const n = 16;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const band = ((x + y) % 8) < 4;
      const o = (y * n + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = band ? 255 : 150;
      data[o + 3] = band ? 235 : 60;
    }
  }
  const t = new DataTexture(data, n, n);
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.magFilter = NearestFilter;
  t.minFilter = NearestFilter;
  t.repeat.set(2, 2);
  t.needsUpdate = true;
  return t;
}

type Put = (x: number, y: number, z: number, size: number, colour: number, glow: boolean) => void;

export interface Boss3D {
  /** The hex fills and rims (on each show). */
  draw(layout: ArenaLayout, b: Boss3DScene | undefined): void;
  /** The standing glyphs as effect voxels (each frame the board draws). `head` a unit's crown point as drawn. */
  standing(layout: ArenaLayout, b: Boss3DScene | undefined, put: Put, head: (unit: number) => P3 | undefined): void;
}

export function createBoss3D(scene: Scene, own: <T extends { dispose(): void }>(x: T) => T): Boss3D {
  const stripes = own(stripeTexture());
  const fills = new InstancedMesh(own(hexGeometry(HEX_R - 0.9)), own(new MeshBasicMaterial({ map: stripes, transparent: true, depthWrite: false })), CAP);
  const ground = new InstancedMesh(own(hexGeometry(HEX_R - 0.6)), own(new MeshBasicMaterial({ transparent: true, opacity: 0.78, depthWrite: false })), CAP);
  // The rims (danger, the entrance ring, the safe moves) ignore depth and draw last: a telegraph reads through a figure
  // standing on it or in front of it (a boss's 32x32 look covers its neighbours), as games draw an area warning.
  const rims = new InstancedMesh(own(hexGeometry(HEX_R - 0.4, HEX_R - 2.3)), own(new MeshBasicMaterial({ depthTest: false })), CAP * 2);
  rims.renderOrder = 10;
  // Drawn under the lit moves' and targets' own fills (arena3d.ts's renderOrder 0): the amber and pink stay on top.
  ground.renderOrder = -2;
  fills.renderOrder = -1;
  for (const m of [fills, ground, rims]) { m.count = 0; m.frustumCulled = false; own(m); scene.add(m); }
  const m4 = new Matrix4();
  const ident = new Quaternion();
  const c = new Color();

  function draw(layout: ArenaLayout, b: Boss3DScene | undefined) {
    let nf = 0, ng = 0, nr = 0;
    const top = (k: string) => Math.max(layout.byKey.get(k)?.top ?? 0, -2);
    const place = (mesh: InstancedMesh, i: number, k: string, lift: number, colour: number, scale = 1) => {
      const h = layout.byKey.get(k);
      if (!h) return false;
      mesh.setMatrixAt(i, m4.compose(new Vector3(h.x, top(k) + lift, h.z), ident, new Vector3(scale, 1, scale)));
      mesh.setColorAt(i, c.setHex(colour));
      return true;
    };
    for (const g of b?.ground ?? []) if (ng < CAP && place(ground, ng, g.key, 0.05, GROUND_COLOUR[g.kind] ?? 0x5d5862)) ng++;
    for (const cell of b?.cells ?? []) {
      if (cell.role === "stop" || cell.role === "crash") continue; // a wall's top: its glyph, never a floor's stripes
      const colour = cell.role === "hit" ? DANGER : RISE;
      if (nf < CAP && place(fills, nf, cell.key, 0.09, colour)) nf++;
      // Its rim inside a lit move's amber ring and above it (arena3d.ts draws that at +0.22): both read, the amber
      // fill never washes the danger to orange.
      if (nr < CAP * 2 && place(rims, nr, cell.key, 0.3, cell.role === "hit" ? DANGER_RIM : RISE, 0.84)) nr++;
    }
    for (const k of b?.safe ?? []) if (nr < CAP * 2 && place(rims, nr, k, 0.2, SAFE, 0.62)) nr++;
    fills.count = nf;
    ground.count = ng;
    rims.count = nr;
    for (const m of [fills, ground, rims]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  function standing(layout: ArenaLayout, b: Boss3DScene | undefined, put: Put, head: (unit: number) => P3 | undefined) {
    if (!b) return;
    const at = (k: string): P3 | undefined => { const h = layout.byKey.get(k); return h ? [h.x, Math.max(h.top, 0), h.z] : undefined; };
    for (const cell of b.cells) {
      const f = at(cell.key);
      if (!f) continue;
      if (cell.role === "stop") {
        // The lane's end: a cream bar standing across the cairn's top ("it stops here").
        for (let i = -2; i <= 2; i++) for (let j = 0; j < 2; j++) put(f[0] + i * 1.5, f[1] + 1 + j * 1.5, f[2], 1.4, CREAM, false);
      } else if (cell.role === "crash") {
        // A crash wall: a yellow starburst on its top and a red "!" over it (he runs in, he is dazed).
        for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; const r = i % 2 ? 4.5 : 2.6; put(f[0] + Math.cos(a) * r, f[1] + 1.2, f[2] + Math.sin(a) * r, 1.2, 0xffe27a, true); }
        for (let j = 0; j < 4; j++) put(f[0], f[1] + 5 + j * 1.5, f[2], 1.4, DANGER, true);
        put(f[0], f[1] + 3, f[2], 1.4, DANGER, true);
      } else if (cell.role === "anchor") {
        // Where it stands up: a violet arrow rising out of the floor.
        for (let j = 0; j < 5; j++) put(f[0], f[1] + 1 + j * 1.4, f[2], 1.2, RISE, true);
        for (const d of [-1, 1]) for (let j = 1; j <= 2; j++) put(f[0] + d * j * 1.3, f[1] + 1 + (5 - j) * 1.4, f[2], 1.1, RISE, true);
      } else if (cell.role === "hit" && cell.dir !== undefined) {
        // A lane's way: a chevron on the floor pointing where it runs.
        const h = layout.byKey.get(cell.key)!;
        const d = HEX_DIRECTIONS[cell.dir] ?? HEX_DIRECTIONS[0];
        const dx = Math.sqrt(3) * (d.q + d.r / 2), dz = 1.5 * d.r;
        const len = Math.hypot(dx, dz) || 1;
        const ux = dx / len, uz = dz / len;
        for (const [along, across] of [[2.6, 0], [1.3, 1.3], [1.3, -1.3], [0, 2.6], [0, -2.6]] as const) {
          put(h.x + ux * along - uz * across, f[1] + 0.5, h.z + uz * along + ux * across, 1.1, 0xffd2b0, true);
        }
      }
    }
    for (const g of b.ground) {
      const f = at(g.key);
      if (!f) continue;
      if (g.kind === "burning") {
        // Still embers (the board draws on demand: a fire that flickered would draw forever).
        for (let i = 0; i < 6; i++) { const a = i * 1.7; put(f[0] + Math.cos(a) * (2 + i % 3), f[1] + 0.8 + (i % 3) * 1.6, f[2] + Math.sin(a) * (2 + i % 3), 1.1 - (i % 3) * 0.2, i % 2 ? 0xffb347 : 0xff5a1e, true); }
      } else if (g.kind === "ash") {
        for (let i = 0; i < 4; i++) { const a = i * 2.1 + 0.5; put(f[0] + Math.cos(a) * 4, f[1] + 0.4, f[2] + Math.sin(a) * 4, 0.9, 0x8d8794, false); }
      }
    }
    for (const p of b.props) {
      const f = at(p.key);
      if (!f) continue;
      const dull = p.spent ? 0x5d5862 : 0;
      if (p.prop === "plate") {
        // A bronze plate as wide as a base, its gold boss raised, a gold glow round its rim (it reads through the stripes).
        for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; put(f[0] + Math.cos(a) * 5.4, f[1] + 0.9, f[2] + Math.sin(a) * 5.4, 1.8, dull || 0xb07a3a, false); }
        for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; put(f[0] + Math.cos(a) * 3, f[1] + 0.9, f[2] + Math.sin(a) * 3, 1.8, dull || 0x8a5d2a, false); }
        put(f[0], f[1] + 1.4, f[2], 3.2, dull || 0xd9a441, false);
        if (!p.spent) for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2 + 0.2; put(f[0] + Math.cos(a) * 6.6, f[1] + 1.2, f[2] + Math.sin(a) * 6.6, 0.8, 0x8a6d1e, true); }
      } else if (p.prop === "switch") {
        put(f[0], f[1] + 0.8, f[2], 2.2, 0x55607a, false);
        for (let j = 1; j <= 4; j++) put(f[0] + j * 0.7, f[1] + 1 + j * 1.3, f[2], 0.9, 0x9aa6b8, false);
        put(f[0] + 3.4, f[1] + 6.6, f[2], 1.5, dull || 0xd8343c, !p.spent);
      } else if (p.prop === "lantern") {
        put(f[0], f[1] + 1, f[2], 2.6, 0x3a3a46, false);
        put(f[0], f[1] + 3.4, f[2], 2.4, dull || 0xf2a541, !p.spent);
        put(f[0], f[1] + 5.4, f[2], 1.4, 0x3a3a46, false);
        if (!p.spent) for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; put(f[0] + Math.cos(a) * 3.6, f[1] + 3.4, f[2] + Math.sin(a) * 3.6, 0.8, 0x8a5d1e, true); }
      } else {
        put(f[0], f[1] + 1, f[2], 2, dull || 0xc9a77c, false);
      }
    }
    if (b.alarm !== undefined) {
      // My hero stands in a mark: a red "!" over its head (MOVE).
      const h = head(b.alarm);
      if (h) {
        // Tall and solid (a lit "!" reads from the far end of the board), a white core in a red glow.
        for (let j = 0; j < 5; j++) { put(h[0], h[1] + 8 + j * 2, h[2], 2.4, DANGER, false); put(h[0], h[1] + 8 + j * 2, h[2], 3.2, 0x7a1d0e, true); }
        put(h[0], h[1] + 4, h[2], 2.4, DANGER, false);
        put(h[0], h[1] + 4, h[2], 3.2, 0x7a1d0e, true);
      }
    }
    if (b.dazed !== undefined) {
      const h = head(b.dazed);
      if (h) for (const v of dazedVoxels(h)) put(v.x, v.y, v.z, v.size, v.colour, !!v.glow);
    }
  }

  return { draw, standing };
}
