// What: the hex arena's 3D board (the owner, 2026-12-05: "get the tabletop game to be three-dimensional like the
// chessboard... 3D with three-dimensional pixel art"). Loaded by import() only when a table's ARENA is shown in 3D, so
// three stays out of the shell's first load (as games/board3d.ts). The map's hexes as stone, water, brick and door
// arches (arena3d-math.ts boardMeshes: three static meshes for the whole board, drawn with small pixel textures); each
// unit's 16x16 sprite (packages/shared ARENA_SPRITES, read here when its kind first stands on the board, so new hero
// pictures need no change here) as a figure of cubes a few deep on a base (round for heroes, a hex for monsters, in
// its kind's colour), turned to face the camera; its HP bar over its head (green, pink when a third or less is left);
// a down unit lies on its back, dark, with no base and no bar; a unit that left is not drawn. Marks: my lit hexes
// (amber, pink where a target would be in reach), targets (pink fill and ring), whose turn it is (an amber ring and a
// diamond over the head), the keyboard's hex (cream ring) and a tap waiting for CONFIRM (cream ring, a stronger fill).
// Orbit to turn, pinch or scroll to zoom, two fingers or the right button to slide; FROM ABOVE and back. A tap (a press
// that didn't drag) is turned into a move or a target by arena3d-math.ts pickArena and handed to the page, which decides
// what it means; the engine (the page's legal moves) is the only judge of what is lit.
// Draws on demand only (games/frame-scheduler.ts, never turning by itself): a frame when the scene changed, the camera
// was moved, the board resized, while a figure hops or the camera eases after a drag; nothing at all otherwise, nothing
// while the page is hidden or the board off screen (games/board-holds.ts).
// Why: render on demand is rule 1 of this board (2026-12-04, the chess board's turning frames held the ☰ drawer on the
// owner's phone; 2026-12-05 the owner reported the same freeze on his Galaxy Fold 8, cause not yet known): an idle arena
// board asks the GPU for nothing. One merged mesh a figure kind, instanced, and three static meshes for the map keep a
// frame to about thirty draw calls, the shadow pass included.
// How to tell it works: e2e/arena.mjs (the 3D steps: taps through the canvas on a lit hex and a target, a lit hex behind
// a figure, rotating and switching keep units and lit hexes, the ☰ drawer at 390 under a 6x CPU throttle with no idle
// frames, draw calls and triangles beside chess's, pictures of every map); arena3d-math.test.ts for the pure half.
// What makes it stale: three upgrades (model/three.d.ts lists what this touches), phase 2 (spell effects and the fight
// camera: they add their own reasons to draw, through the scheduler's `moving`), sprites with frames (only the first is
// drawn), more than CAPACITY units of one kind.
import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DataTexture, DirectionalLight, HemisphereLight,
  InstancedMesh, LinearMipmapLinearFilter, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, NearestFilter, PCFShadowMap,
  PerspectiveCamera, Quaternion, Raycaster, RepeatWrapping, Scene, Vector2, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { ARENA_COLOURS, ARENA_SPRITES, PALETTE, UNIT_STATS, hexKey, type ArenaMapKey, type ArenaUnitKind } from "@commons/shared";
import { mergedMesh } from "../games/voxels";
import { createFrameScheduler, type Hold } from "../games/frame-scheduler";
import { watchHolds } from "../games/board-holds";
import { createTapTracker } from "../games/tap";
import {
  APOTHEM, BASE_H, BOTTOM_Y, HEX_R, VOXEL, arenaLayout, boardMeshes, drawnUnits, brickTexture, hexWorld, letterColour, pickArena, rayFigure, rayHex,
  leanFor, leanOffset, spriteFigure, stoneTexture, waterTexture, TEX_SIZE, type ArenaLayout, type ArenaPick, type MeshArrays, type PickFigure, type SpriteFigure, type V3,
} from "./arena3d-math";

export interface Arena3DUnit { kind: ArenaUnitKind; side: "hero" | "monster"; q: number; r: number; hp: number; down?: boolean; out?: boolean }
export interface Arena3DScene {
  map: ArenaMapKey;
  /** Every unit by its number (the arena's `units`). */
  units: readonly Arena3DUnit[];
  /** Whose turn it is. */
  now?: number;
  /** My lit hexes (legal moves): `reach`, a target would be in reach from there. */
  moves: readonly { q: number; r: number; reach: boolean }[];
  /** The units a tap would attack (or heal, while healing). */
  targets: readonly number[];
  /** The keyboard's hex on the board's text twin (a hex key). */
  cursor?: string;
  /** A tap waiting for CONFIRM (a hex key). */
  pending?: string;
}
export interface Arena3DOptions {
  reducedMotion: boolean;
  /** A tap that means something (a lit hex, a target). */
  onPick: (p: Exclude<ArenaPick, { kind: "none" }>) => void;
  onContextLost: () => void;
}
export interface Arena3DStats {
  frames: number; drawCalls: number; frameTriangles: number;
  /** One pass's triangles: the board's meshes and the figures standing. */
  triangles: number;
  figures: number; holds: Hold[]; reducedMotion: boolean; view: "player" | "top";
  /** The camera's turn about the board (radians, 0 = from the south) and its angle from straight down. */
  azimuth: number; polar: number;
}
export interface Arena3D {
  show(scene: Arena3DScene): void;
  view(name: "player" | "top"): void;
  resize(): void;
  /** Where a hex's top centre is on screen (client px). */
  screenPoint(q: number, r: number): { x: number; y: number } | undefined;
  /** Points across a hex's top on screen: its centre, then six half way out and six three quarters out. */
  hexPoints(q: number, r: number): { x: number; y: number }[];
  /** What a tap at this client point would mean. */
  pickAt(x: number, y: number): ArenaPick;
  /** A point on screen inside this hex's top where a unit's figure is drawn over it (and which unit), if any. */
  coveredPoint(q: number, r: number): { x: number; y: number; unit: number } | undefined;
  /** The unit whose figure is drawn at this client point (its pixels, in front of the board), if any. */
  figureAt(x: number, y: number): number | undefined;
  /** The units as drawn: their hex, down or not, and where their feet are on screen. */
  placed(): { unit: number; q: number; r: number; down: boolean; x: number; y: number }[];
  /** The lit hexes and target hexes as drawn (hex keys). */
  marks(): { lit: string[]; targets: string[]; now?: string; cursor?: string; pending?: string };
  stats(): Arena3DStats;
  dispose(): void;
}

const ACCENT = 0xf2a541;
const PINK = 0xef6f8c;
const CREAM = 0xf3e9d2;
const GREEN = 0x7bd389;
const HOP_MS = 420;
const HOP_UP = 8;
/** Units of one kind a mesh holds before it is made again bigger. */
const CAPACITY = 8;
const MARKS = 260;
const UP = new Vector3(0, 1, 0);
const ZAXIS = new Vector3(0, 0, 1);
const XAXIS = new Vector3(1, 0, 0);
/** The player's seat: how far above the board's plane the camera looks down (radians), wide and tall screens. */
const EL_WIDE = 0.9;
const EL_TALL = 0.96;
const MAX_POLAR = 1.15;
/** Figures a little brighter than their palette: lit from above, their fronts would read darker than the flat tokens. */
const FIGURE_LIFT = 1.22;

function geometryOf(a: MeshArrays | { positions: Float32Array; normals: Float32Array; colours: Float32Array; index: Uint32Array }, uvs?: number[]): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(a.positions instanceof Float32Array ? a.positions : new Float32Array(a.positions), 3));
  g.setAttribute("normal", new BufferAttribute(a.normals instanceof Float32Array ? a.normals : new Float32Array(a.normals), 3));
  g.setAttribute("color", new BufferAttribute(a.colours instanceof Float32Array ? a.colours : new Float32Array(a.colours), 3));
  if (uvs) g.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  g.setIndex(new BufferAttribute(a.index instanceof Uint32Array ? a.index : new Uint32Array(a.index), 1));
  return g;
}

/** A flat hexagon (pointy-top, `size` centre to corner) or a hexagonal ring from `inner` to `size`, facing up. */
function flatHex(size: number, inner = 0): BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const corner = (i: number, s: number) => { const a = (Math.PI / 180) * (60 * i - 30); return [s * Math.cos(a), 0, s * Math.sin(a)]; };
  if (inner <= 0) {
    pos.push(0, 0, 0);
    for (let i = 0; i < 6; i++) pos.push(...corner(i, size));
    for (let i = 0; i < 6; i++) idx.push(0, 1 + ((i + 1) % 6), 1 + i);
  } else {
    for (let i = 0; i < 6; i++) pos.push(...corner(i, size), ...corner(i, inner));
    for (let i = 0; i < 6; i++) {
      const a = i * 2, b = ((i + 1) % 6) * 2;
      idx.push(a, a + 1, b, b, a + 1, b + 1); // counter-clockwise seen from above (the corners run clockwise)
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute("normal", new BufferAttribute(new Float32Array(pos.map((_, i) => (i % 3 === 1 ? 1 : 0))), 3));
  g.setIndex(new BufferAttribute(new Uint32Array(idx), 1));
  return g;
}

/**
 * A figure's base: an upright prism of `sides` (16 round, 6 a hex: pointy toward z, as the hexes), its top dark and its
 * rim bright, so the instance's colour (its kind's) shows as a coloured rim round a dark top, as the flat map's token.
 */
function baseGeometry(sides: number, r: number, h: number): BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const at = (i: number, rr: number) => [rr * Math.sin((i / sides) * Math.PI * 2), rr * Math.cos((i / sides) * Math.PI * 2)];
  // The top: a fan, dark.
  const top = 0.3;
  pos.push(0, h / 2, 0); nor.push(0, 1, 0); col.push(top, top, top);
  for (let i = 0; i < sides; i++) { const [x, z] = at(i, r * 0.86); pos.push(x, h / 2, z); nor.push(0, 1, 0); col.push(top, top, top); }
  for (let i = 0; i < sides; i++) idx.push(0, 1 + i, 1 + ((i + 1) % sides));
  // The rim: a bevel from the top's edge out and down to the full radius, then the side down to the floor.
  const ring = (y: number, rr: number) => { const s = pos.length / 3; for (let i = 0; i < sides; i++) { const [x, z] = at(i, rr); pos.push(x, y, z); const [nx, nz] = at(i, 1); nor.push(nx, 0.4, nz); col.push(1, 1, 1); } return s; };
  const r0 = ring(h / 2, r * 0.86);
  const r1 = ring(h / 6, r);
  const r2 = ring(-h / 2, r);
  for (const [a, b] of [[r0, r1], [r1, r2]]) {
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      idx.push(a + i, b + i, a + j, a + j, b + i, b + j);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute("normal", new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute("color", new BufferAttribute(new Float32Array(col), 3));
  g.setIndex(new BufferAttribute(new Uint32Array(idx), 1));
  return g;
}

function pixelTexture(data: Uint8Array): DataTexture {
  const t = new DataTexture(data, TEX_SIZE, TEX_SIZE);
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.magFilter = NearestFilter; // crisp pixels up close
  t.minFilter = LinearMipmapLinearFilter; // no shimmer far off
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** A kind's figure mesh: its sprite in cubes, merged, instanced; which unit each instance is. */
interface KindMesh { mesh: InstancedMesh; fig: SpriteFigure; triangles: number; units: number[]; capacity: number }

export function createArena3D(canvas: HTMLCanvasElement, opts: Arena3DOptions): Arena3D {
  // Throws when WebGL can't start; the page falls back to the flat map.
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const scene = new Scene();
  scene.background = new Color(0x10142f);
  const camera = new PerspectiveCamera(36, 1, 1, 3000);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = !opts.reducedMotion;
  controls.dampingFactor = 0.12;
  controls.enablePan = true;
  controls.screenSpacePanning = false; // slide along the board, not up off it
  controls.minPolarAngle = 0;
  controls.maxPolarAngle = MAX_POLAR;

  // The lamp (warm, from the west and above, casting soft shadows), the sky's fill and a cool rim from behind.
  scene.add(new HemisphereLight(0xfff1d6, 0x1d2350, 1.55));
  const lamp = new DirectionalLight(0xffe2b0, 1.9);
  lamp.position.set(-140, 240, 110);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(1024, 1024);
  Object.assign(lamp.shadow.camera, { left: -170, right: 170, top: 170, bottom: -170, near: 10, far: 800 });
  lamp.shadow.camera.updateProjectionMatrix();
  lamp.shadow.bias = -0.0006;
  scene.add(lamp);
  const rim = new DirectionalLight(0x6cc7e0, 0.55);
  rim.position.set(160, 90, -200);
  scene.add(rim);

  const owned: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => { owned.push(x); return x; };
  const m4 = new Matrix4();
  const q4 = new Quaternion();
  const q5 = new Quaternion();
  const v3 = new Vector3();
  const s3 = new Vector3();

  // ---------------------------------------------------------------- the board (made again when the map changes)
  const stoneTex = own(pixelTexture(stoneTexture()));
  const brickTex = own(pixelTexture(brickTexture()));
  const waterTex = own(pixelTexture(waterTexture()));
  const stoneMat = own(new MeshLambertMaterial({ vertexColors: true, map: stoneTex }));
  const brickMat = own(new MeshLambertMaterial({ vertexColors: true, map: brickTex }));
  const waterMat = own(new MeshLambertMaterial({ vertexColors: true, map: waterTex }));
  const table = new Mesh(own(new CylinderGeometry(300, 300, 2, 48)), own(new MeshLambertMaterial({ color: 0x171b40 })));
  table.position.y = BOTTOM_Y - 1.2;
  table.receiveShadow = true;
  scene.add(table);
  let layout: ArenaLayout | undefined;
  let boardParts: Mesh[] = [];
  let boardTriangles = 0;
  function buildBoard(map: ArenaMapKey) {
    for (const p of boardParts) { scene.remove(p); p.geometry.dispose(); }
    boardParts = [];
    layout = arenaLayout(map);
    const meshes = boardMeshes(layout);
    boardTriangles = 0;
    for (const [arrays, mat, cast] of [[meshes.stone, stoneMat, false], [meshes.water, waterMat, false], [meshes.brick, brickMat, true]] as const) {
      if (!arrays.index.length) continue;
      const g = geometryOf(arrays, arrays.uvs);
      const mesh = new Mesh(g, mat);
      mesh.receiveShadow = true;
      mesh.castShadow = cast;
      scene.add(mesh);
      boardParts.push(mesh);
      boardTriangles += arrays.index.length / 3;
    }
  }

  // ---------------------------------------------------------------- figures
  const figMat = own(new MeshLambertMaterial({ vertexColors: true }));
  const kinds = new Map<ArenaUnitKind, KindMesh>();
  function kindMesh(kind: ArenaUnitKind, need: number): KindMesh {
    let km = kinds.get(kind);
    if (km && km.capacity >= need) return km;
    // The sprite as it is now (ARENA_SPRITES is read here, when the kind first stands on the board).
    const fig = km?.fig ?? spriteFigure(ARENA_SPRITES[kind]);
    const merged = mergedMesh(fig.cubes, (c) => letterColour(c.ch, c.shade * FIGURE_LIFT));
    const g = km ? km.mesh.geometry : own(geometryOf(merged));
    if (km) { scene.remove(km.mesh); km.mesh.dispose(); }
    const capacity = Math.max(CAPACITY, need);
    const mesh = new InstancedMesh(g, figMat, capacity);
    mesh.count = 0;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false; // its instances stand all over the board, and the board is in view
    for (let i = 0; i < capacity; i++) mesh.setColorAt(i, WHITE);
    scene.add(mesh);
    km = { mesh, fig, triangles: merged.triangles, units: [], capacity };
    kinds.set(kind, km);
    return km;
  }
  const WHITE = new Color(0xffffff);
  const DOWN = new Color(0x6b6f86);

  const baseMat = own(new MeshLambertMaterial({ vertexColors: true }));
  const baseHero = new InstancedMesh(own(baseGeometry(16, 6.2, BASE_H)), baseMat, 16);
  const baseMonster = new InstancedMesh(own(baseGeometry(6, 6.8, BASE_H)), baseMat, 16);
  const barBox = own(new BoxGeometry(1, 1, 1));
  const barBack = new InstancedMesh(barBox, own(new MeshBasicMaterial()), 16);
  const barFill = new InstancedMesh(barBox, own(new MeshBasicMaterial()), 16);
  const nowGem = new InstancedMesh(own(new BoxGeometry(2.4, 2.4, 2.4)), own(new MeshBasicMaterial()), 1);
  for (const m of [baseHero, baseMonster, barBack, barFill, nowGem]) {
    m.count = 0;
    m.frustumCulled = false;
    owned.push(m);
    scene.add(m);
  }
  baseHero.castShadow = true;
  baseMonster.castShadow = true;
  baseHero.receiveShadow = true;
  baseMonster.receiveShadow = true;
  nowGem.setColorAt(0, new Color(ACCENT));

  // ---------------------------------------------------------------- marks (lit hexes, targets, now, cursor)
  const fills = new InstancedMesh(own(flatHex(HEX_R - 0.9)), own(new MeshBasicMaterial({ transparent: true, opacity: 0.5, depthWrite: false })), MARKS);
  const rings = new InstancedMesh(own(flatHex(HEX_R - 0.7, HEX_R - 2.1)), own(new MeshBasicMaterial()), MARKS);
  for (const m of [fills, rings]) { m.count = 0; m.frustumCulled = false; owned.push(m); scene.add(m); }

  // ---------------------------------------------------------------- state
  let current: Arena3DScene | undefined;
  /** Where each unit is drawn: its hex now, and a hop under way. */
  const drawnAt = new Map<number, { q: number; r: number }>();
  const hops = new Map<number, { from: [number, number]; to: [number, number]; t0: number }>();
  let figureTriangles = 0;
  let figureCount = 0;
  let marks: { lit: string[]; targets: string[]; now?: string; cursor?: string; pending?: string } = { lit: [], targets: [] };

  /** The units drawn (arena3d-math.ts drawnUnits): the standing ones, and a down one only where nobody stands. */
  const visible = (s: Arena3DScene): number[] => drawnUnits(s.units);

  const camYaw = () => Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z);
  const camPolar = () => {
    const off = camera.position.clone().sub(controls.target);
    return Math.acos(Math.max(-1, Math.min(1, off.y / Math.max(1e-6, off.length()))));
  };

  /**
   * A standing figure's pose: its feet's point and its turn, facing the camera's yaw and leaning back by `lean`
   * (arena3d-math.ts leanFor: none from the player's seat, face up from straight above). The pick reads the same pose.
   */
  function standPose(x: number, feet: number, z: number, fig: SpriteFigure, yaw: number, lean: number) {
    const [ox, oy, oz] = leanOffset(fig.height, fig.halfDepth, lean);
    const off = new Vector3(ox, oy, oz).applyAxisAngle(UP, yaw);
    const q = new Quaternion().multiplyQuaternions(new Quaternion().setFromAxisAngle(UP, yaw), new Quaternion().setFromAxisAngle(XAXIS, -lean));
    return { pos: new Vector3(x + off.x, feet + off.y, z + off.z), q };
  }

  /** Every figure, base, bar and the gem at `yaw`; true while a hop is under way. */
  function placeUnits(yaw: number, now: number): boolean {
    const s = current;
    if (!s || !layout) return false;
    let hopping = false;
    for (const km of kinds.values()) km.units = [];
    const shown = visible(s);
    const need = new Map<ArenaUnitKind, number>();
    for (const i of shown) need.set(s.units[i].kind, (need.get(s.units[i].kind) ?? 0) + 1);
    for (const [k, n] of need) kindMesh(k, n);
    let nh = 0, nm = 0, nb = 0;
    nowGem.count = 0;
    figureTriangles = 0;
    figureCount = 0;
    const yawQ = q4.setFromAxisAngle(UP, yaw);
    const one = s3.set(VOXEL, VOXEL, VOXEL);
    const lean = leanFor(camPolar());
    for (const i of shown) {
      const u = s.units[i];
      const km = kinds.get(u.kind)!;
      let [x, z] = hexWorld(layout, u);
      let lift = 0;
      const hop = hops.get(i);
      if (hop) {
        const k = Math.min(1, Math.max(0, (now - hop.t0) / HOP_MS));
        const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        x = hop.from[0] + (hop.to[0] - hop.from[0]) * e;
        z = hop.from[1] + (hop.to[1] - hop.from[1]) * e;
        lift = Math.sin(Math.PI * k) * HOP_UP;
        if (k >= 1) hops.delete(i); else hopping = true;
      }
      const floor = Math.max(0, layout.byKey.get(hexKey(u))?.top ?? 0);
      const slot = km.units.length;
      km.units.push(i);
      figureTriangles += km.triangles;
      figureCount++;
      if (u.down) {
        // Fallen: on its side across its hex, face up, its head to the camera's right, dark; no base, no bar. (Lying
        // on its back with its head away read as a dark figure still standing, from the player's seat.)
        const f = km.fig;
        const roll = new Quaternion().setFromAxisAngle(ZAXIS, -Math.PI / 2);
        const tip = q5.setFromAxisAngle(XAXIS, -Math.PI / 2);
        const q = new Quaternion().multiplyQuaternions(yawQ, tip).multiply(roll);
        const off = v3.set((-f.height * VOXEL) / 2, f.halfDepth * VOXEL, (-(f.left + f.right) / 2) * VOXEL).applyAxisAngle(UP, yaw);
        km.mesh.setMatrixAt(slot, m4.compose(new Vector3(x + off.x, floor + off.y, z + off.z), q, one));
        km.mesh.setColorAt(slot, DOWN);
        continue;
      }
      const feet = floor + BASE_H + lift;
      const pose = standPose(x, feet, z, km.fig, yaw, lean);
      km.mesh.setMatrixAt(slot, m4.compose(pose.pos, pose.q, one));
      km.mesh.setColorAt(slot, WHITE);
      // Its base: round for a hero, a hex for a monster, in its kind's colour.
      const base = u.side === "hero" ? baseHero : baseMonster;
      const bi = u.side === "hero" ? nb++ : nm++;
      base.setMatrixAt(bi, m4.compose(new Vector3(x, floor + lift + BASE_H / 2, z), new Quaternion(), new Vector3(1, 1, 1)));
      base.setColorAt(bi, new Color(PALETTE[ARENA_COLOURS[u.kind]]?.hex ?? "#8a8fb5").multiplyScalar(0.85));
      // The HP bar over its head, turned (and leaned) with it to the camera: the back, then the fill from its left end.
      const max = UNIT_STATS[u.kind].hp;
      const frac = Math.max(0, Math.min(1, u.hp / max));
      const head = km.fig.height * VOXEL + 2.6;
      // (Lifted as the figure leans: lying face up from above, a bar by a low wall would sink under the wall's top.)
      const at = (dx: number, dy: number, dz: number) => new Vector3(dx, dy, dz).applyQuaternion(pose.q).add(pose.pos).add(new Vector3(0, 7 * Math.sin(lean), 0));
      const BW = 12;
      barBack.setMatrixAt(nh, m4.compose(at(0, head, 0), pose.q, new Vector3(BW + 0.8, 2.2, 1)));
      barBack.setColorAt(nh, new Color(0x0b0e24));
      barFill.setMatrixAt(nh, m4.compose(at(-BW / 2 + (BW * frac) / 2, head, 0.35), pose.q, new Vector3(Math.max(0.01, BW * frac), 1.4, 1)));
      barFill.setColorAt(nh, new Color(u.hp * 3 <= max ? PINK : GREEN));
      nh++;
      if (i === s.now) {
        const gem = new Quaternion().multiplyQuaternions(pose.q, q5.setFromAxisAngle(ZAXIS, Math.PI / 4));
        nowGem.setMatrixAt(0, m4.compose(at(0, head + 4, 0), gem, new Vector3(1, 1.25, 1)));
        nowGem.count = 1;
      }
    }
    baseHero.count = nb;
    baseMonster.count = nm;
    barBack.count = nh;
    barFill.count = nh;
    for (const m of [baseHero, baseMonster, barBack, barFill, nowGem]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    for (const km of kinds.values()) {
      km.mesh.count = km.units.length;
      km.mesh.instanceMatrix.needsUpdate = true;
      if (km.mesh.instanceColor) km.mesh.instanceColor.needsUpdate = true;
    }
    return hopping;
  }

  function drawMarks(s: Arena3DScene) {
    if (!layout) return;
    let nf = 0;
    let nr = 0;
    const one = new Vector3(1, 1, 1);
    const ident = new Quaternion();
    const yOf = (k: string) => Math.max(layout!.byKey.get(k)?.top ?? 0, -2) + 0.14;
    const fill = (k: string, colour: number) => {
      const h = layout!.byKey.get(k);
      if (!h || nf >= MARKS) return;
      fills.setMatrixAt(nf, m4.compose(new Vector3(h.x, yOf(k), h.z), ident, one));
      fills.setColorAt(nf, new Color(colour));
      nf++;
    };
    const ring = (k: string, colour: number, scale = 1, lift = 0.08) => {
      const h = layout!.byKey.get(k);
      if (!h || nr >= MARKS) return;
      rings.setMatrixAt(nr, m4.compose(new Vector3(h.x, yOf(k) + lift, h.z), ident, new Vector3(scale, 1, scale)));
      rings.setColorAt(nr, new Color(colour));
      nr++;
    };
    const lit = s.moves.map((m) => hexKey(m));
    const targets = s.targets.flatMap((t) => (s.units[t] ? [hexKey(s.units[t])] : []));
    s.moves.forEach((m, i) => { fill(lit[i], m.reach ? PINK : ACCENT); ring(lit[i], m.reach ? PINK : ACCENT); });
    for (const k of targets) { fill(k, PINK); ring(k, PINK, 1, 0.1); ring(k, PINK, 0.9, 0.1); }
    const nowUnit = s.now !== undefined ? s.units[s.now] : undefined;
    const nowKey = nowUnit && !nowUnit.down && !nowUnit.out ? hexKey(nowUnit) : undefined;
    if (nowKey) { ring(nowKey, ACCENT, 1, 0.12); ring(nowKey, ACCENT, 0.9, 0.12); }
    if (s.pending) { fill(s.pending, CREAM); ring(s.pending, CREAM, 0.8, 0.16); }
    if (s.cursor) ring(s.cursor, CREAM, 0.72, 0.18);
    fills.count = nf;
    rings.count = nr;
    for (const m of [fills, rings]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    marks = { lit, targets, ...(nowKey ? { now: nowKey } : {}), ...(s.cursor ? { cursor: s.cursor } : {}), ...(s.pending ? { pending: s.pending } : {}) };
  }

  // ---------------------------------------------------------------- camera
  let viewName: "player" | "top" = "player";
  let touched = false;
  /** True inside the board's own camera moves (a frame, a fit): the camera's "change" there is not a person's. */
  let drawing = false;
  /** The bounding points the view must hold: the board's corners, from its underside to a figure's head. */
  function bounds(): Vector3[] {
    const l = layout!;
    const out: Vector3[] = [];
    for (const x of [l.minX, l.maxX]) for (const z of [l.minZ, l.maxZ]) for (const y of [BOTTOM_Y, 16]) out.push(new Vector3(x, y, z));
    return out;
  }
  /**
   * The camera at this turn and angle from straight down, as close as holds the whole board with a margin, its middle
   * slid along the board until the board's picture sits in the middle of the screen (the far side looks smaller, so a
   * camera on the board's centre leaves a band of empty sky).
   */
  function fit(azimuth: number, polar: number): { pos: Vector3; target: Vector3; dist: number } {
    const target = new Vector3(0, 0, 0);
    const pts = bounds();
    const dir = new Vector3(Math.sin(polar) * Math.sin(azimuth), Math.cos(polar), Math.sin(polar) * Math.cos(azimuth));
    /** Away from the camera along the board: moving the middle that way moves the picture down the screen. */
    const away = new Vector3(-Math.sin(azimuth), 0, -Math.cos(azimuth));
    const place = (d: number) => {
      camera.position.copy(target).add(dir.clone().multiplyScalar(d));
      camera.lookAt(target);
      camera.updateMatrixWorld(true);
      return pts.map((p) => p.clone().project(camera));
    };
    const holds = (d: number) => place(d).every((v) => Math.abs(v.x) <= 0.97 && Math.abs(v.y) <= 0.95 && v.z < 1);
    let dist = 3000;
    for (let pass = 0; pass < 4; pass++) {
      let lo = 40;
      let hi = 3000;
      for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (holds(mid)) hi = mid; else lo = mid; }
      dist = hi;
      const ys = place(dist).map((v) => v.y);
      const mid = (Math.min(...ys) + Math.max(...ys)) / 2;
      if (Math.abs(mid) < 0.01) break;
      const half = dist * Math.tan((camera.fov * Math.PI) / 360);
      target.add(away.clone().multiplyScalar((mid * half) / Math.max(0.3, Math.cos(polar))));
    }
    return { pos: target.clone().add(dir.clone().multiplyScalar(dist)), target, dist };
  }
  function playerSeat() {
    const l = layout!;
    // A wide board is seen from the south; a tall one from the heroes' end, so the map's long side runs up the screen.
    if (camera.aspect >= 0.95) return fit(0, Math.PI / 2 - EL_WIDE);
    return fit(l.heroSide.x <= 0 ? -Math.PI / 2 : Math.PI / 2, Math.PI / 2 - EL_TALL);
  }
  function goTo(v: { pos: Vector3; target: Vector3; dist: number }) {
    controls.minDistance = v.dist * 0.4;
    controls.maxDistance = v.dist * 1.7;
    camera.position.copy(v.pos);
    controls.target.copy(v.target);
    drawing = true; // the board's own move, not a person's: it doesn't count as touched
    controls.update();
    drawing = false;
  }
  const seat = () => (viewName === "top" ? fit(0, 0.0001) : playerSeat());

  // ---------------------------------------------------------------- drawing (on demand: frame-scheduler.ts)
  let lastFrame = { calls: 0, triangles: 0 };
  const sched = createFrameScheduler({
    clock: { request: (cb) => requestAnimationFrame(cb), cancel: (id) => cancelAnimationFrame(id) },
    draw({ now }) {
      drawing = true;
      const moved = controls.update(); // easing after a drag
      drawing = false;
      const hopping = placeUnits(camYaw(), now);
      renderer.render(scene, camera);
      lastFrame = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
      return hopping || (controls.enableDamping && moved);
    },
  });
  sched.setTurn(false); // never turns by itself
  const request = () => sched.invalidate();
  const onChange = () => {
    if (drawing) return;
    touched = true;
    // Keep the camera's middle on the board (a slide can't carry it off into the dark).
    if (layout) {
      const t = controls.target;
      const cx = Math.max(layout.minX, Math.min(layout.maxX, t.x));
      const cz = Math.max(layout.minZ, Math.min(layout.maxZ, t.z));
      if (cx !== t.x || cz !== t.z || t.y !== 0) {
        const d = new Vector3(cx - t.x, -t.y, cz - t.z);
        t.add(d);
        camera.position.add(d);
      }
    }
    request();
  };
  controls.addEventListener("change", onChange);
  const stopHolds = watchHolds(canvas.parentElement ?? canvas, (h, on) => sched.hold(h, on), { own: canvas.closest(".arena-board") });

  function resize() {
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    const map = Math.min(w, h) < 600 ? 1024 : 2048;
    if (lamp.shadow.mapSize.x !== map) lamp.shadow.mapSize.set(map, map);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (layout && !touched) goTo(seat());
    request();
  }
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : undefined;
  ro?.observe(canvas);

  // ---------------------------------------------------------------- taps
  const raycaster = new Raycaster();
  function rayAt(cx: number, cy: number): { o: V3; d: V3 } | undefined {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return undefined;
    camera.updateMatrixWorld(true);
    raycaster.setFromCamera(new Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), camera);
    const o = raycaster.ray.origin;
    const d = raycaster.ray.direction;
    return { o: [o.x, o.y, o.z], d: [d.x, d.y, d.z] };
  }
  /** Units as pick figures (feet, yaw, runs); `only` limits them (the targets, for a tap). */
  function pickFigures(only?: ReadonlySet<number>): PickFigure[] {
    const s = current;
    if (!s || !layout) return [];
    const yaw = camYaw();
    const lean = leanFor(camPolar());
    return visible(s).flatMap((i) => {
      const u = s.units[i];
      if (u.down || (only && !only.has(i))) return [];
      const km = kinds.get(u.kind);
      if (!km) return [];
      const [x, z] = hexWorld(layout!, u);
      const floor = Math.max(0, layout!.byKey.get(hexKey(u))?.top ?? 0);
      const { pos } = standPose(x, floor + BASE_H, z, km.fig, yaw, lean); // where it is drawn (its hop over, as a tap waits for)
      return [{ unit: i, x: pos.x, y: pos.y, z: pos.z, yaw, lean, runs: km.fig.runs, halfDepth: km.fig.halfDepth }];
    });
  }
  function pickAt(cx: number, cy: number): ArenaPick {
    const s = current;
    const ray = rayAt(cx, cy);
    if (!s || !layout || !ray) return { kind: "none" };
    const targets = new Set(s.targets.filter((t) => s.units[t] && !s.units[t].down && !s.units[t].out));
    return pickArena(ray.o, ray.d, {
      layout,
      lit: new Set(s.moves.map((m) => hexKey(m))),
      targetAt: new Map([...targets].map((t) => [hexKey(s.units[t]), t])),
      figures: pickFigures(targets),
    });
  }

  // A tap (games/tap.ts): a press the browser cancels is forgotten, so its lift is never a move or an attack.
  const taps = createTapTracker();
  const onDown = (e: PointerEvent) => taps.down(e);
  const onCancel = () => taps.cancel();
  const onUp = (e: PointerEvent) => {
    if (!taps.up(e)) return;
    const p = pickAt(e.clientX, e.clientY);
    if (p.kind !== "none") opts.onPick(p);
  };
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onCancel);
  const lost = (e: Event) => { e.preventDefault(); opts.onContextLost(); };
  canvas.addEventListener("webglcontextlost", lost);

  function toScreen(p: Vector3): { x: number; y: number } {
    const r = canvas.getBoundingClientRect();
    camera.updateMatrixWorld(true);
    const v = p.clone().project(camera);
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }

  function show(s: Arena3DScene) {
    const prev = current;
    const first = !layout || layout.map !== s.map;
    if (first) buildBoard(s.map);
    current = s;
    // A unit on a new hex hops there from where it was drawn (never under reduced motion, never on the first draw).
    const now = performance.now();
    s.units.forEach((u, i) => {
      const was = drawnAt.get(i);
      if (prev && !first && was && (was.q !== u.q || was.r !== u.r) && !opts.reducedMotion && !u.down && !u.out) {
        hops.set(i, { from: hexWorld(layout!, was), to: hexWorld(layout!, u), t0: now });
      } else if (!was || was.q !== u.q || was.r !== u.r) hops.delete(i);
      drawnAt.set(i, { q: u.q, r: u.r });
    });
    for (const k of [...drawnAt.keys()]) if (k >= s.units.length) drawnAt.delete(k);
    drawMarks(s);
    if (first) { touched = false; goTo(seat()); }
    placeUnits(camYaw(), now);
    request();
  }

  resize();

  return {
    show,
    view(name) {
      viewName = name;
      touched = false;
      if (layout) goTo(seat());
      request();
    },
    resize,
    screenPoint(q, r) {
      if (!layout) return undefined;
      const h = layout.byKey.get(hexKey({ q, r }));
      if (!h) return undefined;
      return toScreen(new Vector3(h.x, h.pickTop + 0.2, h.z));
    },
    hexPoints(q, r) {
      if (!layout) return [];
      const h = layout.byKey.get(hexKey({ q, r }));
      if (!h) return [];
      const out = [toScreen(new Vector3(h.x, h.pickTop + 0.2, h.z))];
      for (const f of [0.45, 0.75]) {
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i;
          out.push(toScreen(new Vector3(h.x + Math.sin(a) * APOTHEM * f, h.pickTop + 0.2, h.z + Math.cos(a) * APOTHEM * f)));
        }
      }
      return out;
    },
    pickAt,
    coveredPoint(q, r) {
      if (!layout || !current) return undefined;
      const h = layout.byKey.get(hexKey({ q, r }));
      if (!h) return undefined;
      const figs = pickFigures();
      // Points across the hex's top, the outer ones first (a figure in front covers the near rim); the first where the
      // ray meets this hex's top and a figure's pixels before it.
      for (const f of [0.75, 0.6, 0.45, 0.3, 0.15]) {
        for (let i = 0; i < 24; i++) {
          const a = (i / 24) * Math.PI * 2;
          const p = toScreen(new Vector3(h.x + Math.cos(a) * HEX_R * 0.8 * f, Math.max(h.top, 0), h.z + Math.sin(a) * HEX_R * 0.8 * f));
          const ray = rayAt(p.x, p.y);
          if (!ray) continue;
          const hit = rayHex(layout, ray.o, ray.d);
          if (!hit || hit.hex.key !== h.key) continue;
          for (const fg of figs) {
            const t = rayFigure(ray.o, ray.d, fg, 0); // its pixels exactly (drawn over the hex), no margin
            if (t !== undefined && t < hit.t) return { x: p.x, y: p.y, unit: fg.unit };
          }
        }
      }
      return undefined;
    },
    placed() {
      const s = current;
      if (!s || !layout) return [];
      return visible(s).map((i) => {
        const u = s.units[i];
        const [x, z] = hexWorld(layout!, u);
        const p = toScreen(new Vector3(x, 0, z));
        return { unit: i, q: drawnAt.get(i)?.q ?? u.q, r: drawnAt.get(i)?.r ?? u.r, down: !!u.down, x: p.x, y: p.y };
      });
    },
    marks: () => ({ ...marks, lit: [...marks.lit], targets: [...marks.targets] }),
    figureAt(x, y) {
      const ray = rayAt(x, y);
      if (!layout || !ray) return undefined;
      const hit = rayHex(layout, ray.o, ray.d);
      let best: { unit: number; t: number } | undefined;
      for (const f of pickFigures()) {
        const t = rayFigure(ray.o, ray.d, f, 0);
        if (t !== undefined && (!hit || t < hit.t) && (!best || t < best.t)) best = { unit: f.unit, t };
      }
      return best?.unit;
    },
    stats: () => ({
      frames: sched.frames(), drawCalls: lastFrame.calls, frameTriangles: lastFrame.triangles,
      triangles: boardTriangles + figureTriangles, figures: figureCount, holds: sched.holds(), reducedMotion: opts.reducedMotion,
      view: viewName, azimuth: camYaw(), polar: Math.acos(Math.max(-1, Math.min(1, (camera.position.y - controls.target.y) / Math.max(1e-6, camera.position.clone().sub(controls.target).length())))),
    }),
    dispose() {
      sched.dispose();
      stopHolds();
      ro?.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onCancel);
      canvas.removeEventListener("webglcontextlost", lost);
      controls.removeEventListener("change", onChange);
      controls.dispose();
      for (const p of boardParts) p.geometry.dispose();
      for (const km of kinds.values()) km.mesh.dispose();
      for (const o of owned) o.dispose();
      renderer.dispose();
    },
  };
}
