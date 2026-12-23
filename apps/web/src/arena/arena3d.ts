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
// Phase 2 (2026-12-06, the owner: "We really got to focus on the animations... spell graphics"): show() takes the
// events the server's log added (arena-anim.ts) and plays them in order, drawn from the final state with what is still
// to play held back (arena-anim.ts drawnState): a walk hops hex to hex along its path; a swing lunges and tilts toward
// its target and back; a hit knocks the target back and flashes it hot, a miss sidesteps it with a grey puff; a fall
// topples the figure over and greys it; a heal warms it green. The effects are one instanced mesh of small cubes (one
// draw call): a bolt's trail and its burst in the caster's colour, a shot's dart, rising light on a heal, a ring for an
// area, dust where a unit falls. The fight camera leans in on an exchange, holds, eases back, moved for the render only
// (the person's own camera and every tap untouched), never under reduced motion or while a finger is down. My lit hexes
// wait while blows still play. Each of these is a reason to draw through the scheduler's `moving`, and stops when done.
// What makes it stale: three upgrades (model/three.d.ts lists what this touches), sprites with frames (only the first is
// drawn), more than CAPACITY units of one kind, new log entries (arena-anim.ts).
import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DataTexture, DirectionalLight, HemisphereLight,
  InstancedMesh, LinearMipmapLinearFilter, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, NearestFilter, PCFShadowMap,
  PerspectiveCamera, PointLight, Quaternion, Raycaster, RepeatWrapping, Scene, Vector2, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { ARENA_COLOURS, ARENA_FIGURES, ARENA_SPRITES, PALETTE, UNIT_STATS, hexKey, isBossKind, type ArenaMapKey, type ArenaUnitKind } from "@commons/shared";
import { mergedMesh } from "../games/voxels";
import { createFrameScheduler, type Hold } from "../games/frame-scheduler";
import { watchHolds } from "../games/board-holds";
import { createTapTracker } from "../games/tap";
import {
  APOTHEM, BASE_H, BOTTOM_Y, HEX_R, VOXEL, arenaLayout, boardMeshes, drawnUnits, brickTexture, hexWorld, letterColour, pickArena, rayFigure, rayHex,
  leanFor, leanOffset, spriteFigure, RUN_MARGIN, stoneTexture, waterTexture, TEX_SIZE, type ArenaLayout, type ArenaPick, type MeshArrays, type PickFigure, type SpriteFigure, type V3,
} from "./arena3d-math";
import {
  CAMERA_HOLD_MS, cameraWeight, createAnimQueue, drawnState, effectLight, effectVoxels, flinch, hop, isExchange, kindColour, lunge, riseOf, topple, IMPACT,
  type AnimEvent, type AnimNow, type AnimQueue, type DrawnState, type P3,
} from "./arena-anim";
import { figureMesh } from "./arena3d-boss"; // 2026-12-17 (card #8): a figure from its sprite, a boss's from its 32x32 look
// 2026-12-17 (card #8, the arena bosses): the boss's marks, ground and props (boss3d.ts) and its stage beats' voxels and
// camera (boss-anim.ts): the entrance, the rise, a phase, a mark landing in its special's look, a crash, the fall.
import { createBoss3D, type Boss3DScene } from "./boss3d";
import { BELL_HEX, stageFocus, stageLight, stageVoxels, type StagePlaces } from "./boss-anim";

type DrawnUnitLike = DrawnState["units"][number];

export interface Arena3DUnit {
  kind: ArenaUnitKind; side: "hero" | "monster"; q: number; r: number; hp: number; down?: boolean; out?: boolean;
  /** 2026-12-17: a boss's look (packages/shared bossLook: "base", "phase3", "dazed"); its figure is built from it. */
  look?: string;
  /** 2026-12-11: its max HP when the party scaling gave it its own (ArenaUnit.maxHp); absent, its kind's. */
  maxHp?: number;
  /** Standing statuses (arena v2, arena-anim.ts statusLooks): vanished (drawn dim, sparkling), shielded (a ring of light). */
  vanished?: boolean; shielded?: boolean;
  /** Arena v2's other standing effects: pinned (an arrow at its feet), chilled (frost), marked (a reticle), elixir. */
  pinned?: boolean; chilled?: boolean; marked?: boolean; elixir?: boolean;
  /** 2026-12-09: Life Tap waiting on its hit (a thin green glow round its feet). */
  lifetap?: boolean;
  /** 2026-12-10, the Warden: a Bubble on it (a pale sky dome), a Guard on it (a small silver shield at its side). */
  bubble?: boolean; guarded?: boolean;
  /** Where it faces (arena v2's backstab), as a direction {q, r}: a small arrow at its base. */
  facing?: { q: number; r: number };
  /** 2026-12-17: a dazed boss sinks one voxel (the Cairn-King's slump; its pebbles are boss3d.ts's). */
  dazed?: boolean;
}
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
  /** On a backstabber's turn: the hex behind each monster in reach (hex keys), ringed in violet. */
  behind?: readonly string[];
  /** 2026-12-17: the boss's marks, ground, props and cues (boss3d.ts). */
  boss?: Boss3DScene;
}
export interface Arena3DOptions {
  /** Reduced motion (the setting or the browser's): animations near instant, no camera moves. setMotion changes it. */
  reducedMotion: boolean;
  /** A tap that means something (a lit hex, a target). */
  onPick: (p: Exclude<ArenaPick, { kind: "none" }>) => void;
  onContextLost: () => void;
  /** A mouse over a unit's figure (undefined: over none), with the pointer's client point: the unit card. */
  onHover?: (unit: number | undefined, x: number, y: number) => void;
  /** A tap (a press that didn't drag) on a unit's figure, or off every figure (undefined): pin or hide the unit card. */
  onInspect?: (unit: number | undefined, x: number, y: number) => void;
  /** Everything handed to play has played (or was dropped): the finished arena's summary may show (card #23 (4)). */
  onIdle?: () => void;
  /**
   * 2026-12-23 (arena-pace.ts, the owner's pacing report): the queue the page owns (the panel pushes each view's events
   * into it and reads it to hold my turn; FLAT draws it too). Given, show() neither pushes nor clears it (a summon
   * growing the roster, or this board starting mid-round, no longer drops the round); not given, the board's own.
   */
  queue?: AnimQueue;
}
/** What is playing (the browser check and the tests read it). */
export interface Arena3DAnim {
  playing?: AnimEvent["kind"];
  t: number;
  pending: number;
  skipped: number;
  /** How far the fight camera leans in (0..1). */
  camera: number;
  /** Effect voxels drawn in the last frame, and the most in any frame so far. */
  voxels: number;
  maxVoxels: number;
  paused: boolean;
  /** Event kinds played so far (begun), in order (the last 40). */
  played: AnimEvent["kind"][];
}
export interface Arena3DStats {
  frames: number; drawCalls: number; frameTriangles: number;
  /** One pass's triangles: the board's meshes and the figures standing. */
  triangles: number;
  figures: number; holds: Hold[]; reducedMotion: boolean; view: "player" | "top";
  /** The camera's turn about the board (radians, 0 = from the south) and its angle from straight down. */
  azimuth: number; polar: number;
  anim: Arena3DAnim;
}
export interface Arena3D {
  /** The scene as the server has it now, and the events (arena-anim.ts) its log added since the last show, to play. */
  show(scene: Arena3DScene, events?: readonly AnimEvent[]): void;
  /** Reduced motion on or off (REDUCE MOTION, or the browser's setting changing). */
  setMotion(reduced: boolean): void;
  /** For the browser check's pictures: freeze the next `kind` event at `t` (0..1) until resume(). */
  pauseAt(kind: AnimEvent["kind"], t: number): void;
  resume(): void;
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
  /** 2026-12-17: the hex under this client point (a boss mark's card on hover or tap), if any. */
  hexAt(x: number, y: number): { q: number; r: number } | undefined;
  stats(): Arena3DStats;
  dispose(): void;
}

const ACCENT = 0xf2a541;
const PINK = 0xef6f8c;
const CREAM = 0xf3e9d2;
const VIOLET = 0x9a7dff;
/** Attack looks drawn in their action's own colour (a firebolt's orange, frost's ice), not the attacker's. */
const ACTION_COLOURED = new Set(["bolt", "frost", "splash", "lob", "pin", "backstab"]);
const GREEN = 0x7bd389;
const HOP_UP = 5;
/** A swing's lunge toward its target and a hit's knock back (world units: a hex is 2 x APOTHEM, about 19). */
const LUNGE = 6.5;
const KNOCK = 2.6;
const SIDESTEP = 4;
/** The most effect voxels one frame draws (one instanced mesh: one draw call, whatever is playing). */
const VOXELS = 500;
const GLOW_VOXELS = 1200;
/** The impact flash's brightest (a point light; its strength 0..1 from arena-anim.ts effectLight). */
const FLASH = 5200;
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
interface KindMesh { mesh: InstancedMesh; fig: SpriteFigure; triangles: number; units: number[]; capacity: number; look?: string }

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
  function kindMesh(kind: ArenaUnitKind, need: number, look?: string): KindMesh {
    let km = kinds.get(kind);
    // 2026-12-17 (card #8): a boss's look changing (a phase, dazed) is a new figure; more room keeps the one it has.
    const same = !!km && km.look === look;
    if (km && same && km.capacity >= need) return km;
    // The sprite as it is now (ARENA_SPRITES is read here, when the kind first stands on the board; a boss's 32x32 look,
    // arena3d-boss.ts figureMesh).
    const built = same ? undefined : figureMesh(kind, look, FIGURE_LIFT);
    const fig = built ? built.fig : km!.fig;
    const triangles = built ? built.merged.triangles : km!.triangles;
    const g = built ? own(geometryOf(built.merged)) : km!.mesh.geometry;
    if (km) { scene.remove(km.mesh); km.mesh.dispose(); if (built) km.mesh.geometry.dispose(); }
    const capacity = Math.max(CAPACITY, need);
    const mesh = new InstancedMesh(g, figMat, capacity);
    mesh.count = 0;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false; // its instances stand all over the board, and the board is in view
    for (let i = 0; i < capacity; i++) mesh.setColorAt(i, WHITE);
    scene.add(mesh);
    km = { mesh, fig, triangles, units: [], capacity, look };
    kinds.set(kind, km);
    return km;
  }
  const WHITE = new Color(0xffffff);
  const DOWN = new Color(0x6b6f86);
  const VANISHED = new Color(0x2a2f5c);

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
  const bossLayer = createBoss3D(scene, own); // 2026-12-17: the boss's marks, ground and props

  // ---------------------------------------------------------------- effects (arena-anim.ts effectVoxels: bolts, bursts, light)
  // Two meshes of small cubes, two draw calls whatever plays: solid (debris, droplets, dust) and glow (added to what is
  // behind: trails, bursts, light; a glow cube fades by going dark). Plus one point light for an impact's flash, always in
  // the scene at strength 0 (adding a light later would rebuild every material's shader mid-fight).
  const fxBox = own(new BoxGeometry(1, 1, 1));
  const fx = new InstancedMesh(fxBox, own(new MeshLambertMaterial({ vertexColors: false })), VOXELS);
  const fxGlow = new InstancedMesh(fxBox, own(new MeshBasicMaterial({ toneMapped: false, transparent: true, depthWrite: false, blending: AdditiveBlending })), GLOW_VOXELS);
  for (let i = 0; i < VOXELS; i++) fx.setColorAt(i, WHITE);
  for (let i = 0; i < GLOW_VOXELS; i++) fxGlow.setColorAt(i, WHITE);
  for (const m of [fx, fxGlow]) { m.count = 0; m.frustumCulled = false; owned.push(m); scene.add(m); }
  fx.castShadow = true;
  const flashLight = new PointLight(0xffffff, 0, 140, 1.6);
  scene.add(flashLight);
  const fxColour = new Color();

  // ---------------------------------------------------------------- state
  let current: Arena3DScene | undefined;
  /** Where each unit is drawn (its hex as the server has it): what placed() reports. */
  const drawnAt = new Map<number, { q: number; r: number }>();
  /** The animations (arena-anim.ts): the server's log entries played in order; the final state always wins. */
  let reduced = opts.reducedMotion;
  const external = !!opts.queue;
  const queue = opts.queue ?? createAnimQueue({ reduced });
  /** What plays this frame (set in draw, read by placeUnits). */
  let animNow: AnimNow | undefined;
  let paused: { kind: AnimEvent["kind"]; t: number; frozen?: AnimNow; frozenAt?: number } | undefined;
  const played: AnimEvent["kind"][] = [];
  let lastPlayed: AnimEvent | undefined;
  let fxCount = 0;
  let fxMax = 0;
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

  /** A unit's feet as drawn now: between two hexes on a walk (its hop's lift), else on its hex. */
  function feetOf(u: DrawnUnitLike): { x: number; z: number; floor: number; lift: number } {
    const l = layout!;
    const top = (h: { q: number; r: number }) => Math.max(0, l.byKey.get(hexKey(h))?.top ?? 0);
    if (u.walk) {
      const [ax, az] = hexWorld(l, u.walk.from);
      const [bx, bz] = hexWorld(l, u.walk.to);
      const k = u.walk.k;
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      return { x: ax + (bx - ax) * e, z: az + (bz - az) * e, floor: top(u.walk.from) + (top(u.walk.to) - top(u.walk.from)) * e, lift: hop(k) * HOP_UP };
    }
    const [x, z] = hexWorld(l, u);
    return { x, z, floor: top(u), lift: 0 };
  }

  /** A unit's chest as drawn now (where a bolt leaves and lands), and the floor under it. */
  function chestOf(d: DrawnState["units"], i: number): { chest: P3; floor: P3 } {
    const u = d[i];
    const s = current!;
    const f = feetOf(u);
    const h = (kinds.get(s.units[i]?.kind)?.fig.height ?? 14) * VOXEL;
    return { chest: [f.x, f.floor + BASE_H + h * 0.55, f.z], floor: [f.x, f.floor + 0.2, f.z] };
  }

  /**
   * Every figure, base, bar and the gem at `yaw`, as drawn this moment (arena-anim.ts drawnState: the final state with the
   * blows still to play held back), the current event's moves on its figures, and its effect's voxels.
   */
  function placeUnits(yaw: number): void {
    const s = current;
    if (!s || !layout) return;
    for (const km of kinds.values()) km.units = [];
    const disp = drawnState(s.units, animNow, animNow ? queue.waiting() : []);
    const shown = drawnUnits(disp.units);
    const need = new Map<ArenaUnitKind, number>();
    for (const i of shown) need.set(s.units[i].kind, (need.get(s.units[i].kind) ?? 0) + 1);
    for (const [k, n] of need) kindMesh(k, n, s.units.find((x) => x.kind === k)?.look); // a boss's look (one boss a map)
    let nh = 0, nm = 0, nb = 0;
    nowGem.count = 0;
    figureTriangles = 0;
    figureCount = 0;
    const yawQ = q4.setFromAxisAngle(UP, yaw);
    const one = s3.set(VOXEL, VOXEL, VOXEL);
    const lean = leanFor(camPolar());
    const ev = animNow?.event;
    const t = animNow?.t ?? 0;
    /** Flat direction from unit a to unit b as drawn (unit length), or undefined on one hex. */
    const towards = (a: number, b: number): Vector3 | undefined => {
      const fa = feetOf(disp.units[a]);
      const fb = feetOf(disp.units[b]);
      const d = new Vector3(fb.x - fa.x, 0, fb.z - fa.z);
      return d.lengthSq() > 1e-6 ? d.normalize() : undefined;
    };
    for (const i of shown) {
      const u = { ...s.units[i], ...disp.units[i] };
      const km = kinds.get(u.kind)!;
      const f = feetOf(disp.units[i]);
      let x = f.x, z = f.z;
      const floor = f.floor;
      let lift = f.lift;
      // The current event's move on this figure: an offset of its feet, a tilt about them, a flash of its colour.
      let tilt: Quaternion | undefined;
      let flash = 0;
      let fall = 0;
      let glow = 0;
      let tint0 = 0; // a raise: darker while it is still coming up
      const vanished = !!s.units[i].vanished;
      let fade = vanished ? 1 : 0;
      if (ev && ev.kind === "swap" && (ev.unit === i || ev.other === i)) {
        // Intercept: the two pass each other, each stepping a little aside (opposite sides) at the middle.
        const w = disp.units[i].walk;
        if (w && layout) {
          const [ax, az] = hexWorld(layout, w.from);
          const [bx, bz] = hexWorld(layout, w.to);
          const d = new Vector3(bx - ax, 0, bz - az);
          if (d.lengthSq() > 1e-6) {
            d.normalize();
            const side = (ev.unit === i ? 1 : -1) * SIDESTEP * Math.sin(Math.PI * w.k);
            x += -d.z * side;
            z += d.x * side;
          }
        }
      } else if (ev && ev.kind === "blink" && ev.unit === i) fade = 1 - Math.abs(t - 0.5) * 2; // gone at the middle
      else if (ev && ev.kind === "status" && ev.unit === i && ev.look.style === "vanish") fade = vanished ? Math.min(1, t * 1.4) : 1 - t;
      else if (ev && ev.kind === "status" && ev.unit === i) glow = Math.sin(Math.PI * t) * 0.6;
      else if (ev && ev.kind === "turn" && ev.unit === i) glow = Math.sin(Math.PI * t) * 0.45; // 2026-12-23: its turn comes
      if (ev && (ev.kind === "melee" || ev.kind === "shot" || ev.kind === "hit") && ev.unit === i && ev.target !== i) {
        const dir = towards(i, ev.target);
        if (dir) {
          const k = ev.kind === "melee" ? lunge(t) : ev.kind === "hit" ? 0.25 * lunge(t, IMPACT.hit) : 0.35 * lunge(t, IMPACT.shot);
          x += dir.x * LUNGE * k;
          z += dir.z * LUNGE * k;
          tilt = new Quaternion().setFromAxisAngle(new Vector3().crossVectors(UP, dir).normalize(), (ev.kind === "melee" ? 0.42 : 0.18) * k);
        }
        if (ev.kind === "shot") lift += 2.2 * Math.sin(Math.PI * Math.min(1, t / IMPACT.shot)); // the cast: up on its toes
      } else if (ev && (ev.kind === "melee" || ev.kind === "shot" || (ev.kind === "hit" && ev.look.style !== "mark")) && ev.target === i) {
        const I = IMPACT[ev.kind];
        const dir = towards(ev.unit, i);
        if (ev.kind !== "hit" && ev.blocked) {
          // Blocked by its shield: it braces (a small push back), no hot flash.
          const k = flinch(t, I);
          if (dir) { x += dir.x * KNOCK * 0.5 * k; z += dir.z * KNOCK * 0.5 * k; }
        } else if (ev.kind !== "hit" && ev.outcome === "miss") {
          // A miss: a quick sidestep, out of the way and back.
          const k = flinch(t, I - 0.12);
          if (dir) { x += -dir.z * SIDESTEP * k; z += dir.x * SIDESTEP * k; }
        } else {
          const k = flinch(t, I);
          flash = k;
          if (dir) {
            const crit = ev.kind !== "hit" && ev.outcome === "crit" ? 1.6 : 1;
            x += dir.x * KNOCK * k * crit;
            z += dir.z * KNOCK * k * crit;
            tilt = new Quaternion().setFromAxisAngle(new Vector3().crossVectors(UP, dir).normalize(), 0.22 * k);
          }
        }
      } else if (ev && ev.kind === "down" && ev.unit === i && ev.crumble) {
        // Round 2 (2026-12-23; the owner read every loss of a pet as a one-shot): a crumble on schedule is not a fall. The
        // bones sink straight down into the floor in a puff of bone dust (effectVoxels), darkening, and are gone after
        // (the scene has it `out`); a kill topples over and lies there.
        lift -= t * t * (km.fig.height * VOXEL + BASE_H + 1);
        tint0 = 0.45 * t;
      } else if (ev && ev.kind === "down" && ev.unit === i) {
        fall = topple(t);
        // Over to the camera's right, about its feet (where it then lies, head to the right).
        tilt = new Quaternion().setFromAxisAngle(new Vector3(Math.sin(yaw), 0, Math.cos(yaw)), -fall * Math.PI / 2);
      } else if (ev && ev.kind === "heal" && ev.target === i) glow = Math.sin(Math.PI * t);
      // 2026-12-09, a raise: the figure comes up out of the floor through its ring (the floor hides what is still under).
      let sunk = 0;
      if (ev && ev.kind === "raise" && ev.unit === i) {
        sunk = riseOf(t, reduced);
        lift -= sunk * (km.fig.height * VOXEL + BASE_H + 1);
        if (sunk) tint0 = 0.55 * sunk;
      }
      if (s.units[i].dazed) lift -= VOXEL; // 2026-12-17: a dazed boss slumps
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
      if (tilt) {
        // Turned about its feet: the swing's lean in, the hit's rock back, the fall over.
        const pivot = new Vector3(x, feet, z);
        pose.pos.sub(pivot).applyQuaternion(tilt).add(pivot);
        pose.q.premultiply(tilt);
        if (fall) pose.pos.y -= fall * (BASE_H + lift); // and down onto the floor as it goes over
      }
      km.mesh.setMatrixAt(slot, m4.compose(pose.pos, pose.q, one));
      // A hit flashes it hot white-red; a heal warms it green; a fall darkens it to the down grey.
      const tint = fxColour.copy(WHITE);
      if (flash) tint.setRGB(1 + 1.6 * flash, 1 + 0.5 * flash, 1 + 0.4 * flash);
      else if (glow) tint.setRGB(1 + 0.25 * glow, 1 + 0.7 * glow, 1 + 0.35 * glow);
      else if (fall) tint.lerp(DOWN, fall);
      if (tint0) tint.lerp(DOWN, tint0);
      // Vanished (arena v2's Vanish): drawn dim and cold, as if half there (its shimmer is in the glow mesh).
      if (fade) tint.lerp(VANISHED, 0.75 * fade);
      km.mesh.setColorAt(slot, tint);
      // Its base: round for a hero, a hex for a monster, in its kind's colour.
      const base = u.side === "hero" ? baseHero : baseMonster;
      const bi = u.side === "hero" ? nb++ : nm++;
      base.setMatrixAt(bi, m4.compose(new Vector3(x, floor + lift + BASE_H / 2, z), new Quaternion(), new Vector3(1, 1, 1)));
      base.setColorAt(bi, new Color(PALETTE[ARENA_COLOURS[u.kind]]?.hex ?? "#8a8fb5").multiplyScalar(0.85));
      if (fall > 0.3 || sunk > 0.2) continue; // going over, or still rising: no bar, no gem
      // The HP bar over its head, turned (and leaned) with it to the camera: the back, then the fill from its left end.
      const max = u.maxHp ?? UNIT_STATS[u.kind]?.hp ?? Math.max(1, u.hp);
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
    placeEffects(disp);
  }

  /**
   * The current event's effect (arena-anim.ts effectVoxels and effectLight) into the solid and glow meshes and the flash
   * light; and what stands without playing (drawn on every frame the board draws anyway, never a reason to draw): a
   * shield's ring of light, a vanished unit's few sparkles, a monster's facing (a small arrow at its base, arena v2).
   */
  function placeEffects(disp: DrawnState) {
    const s = current;
    let n = 0;
    let g = 0;
    const ident = new Quaternion();
    const put = (x: number, y: number, z: number, size: number, colour: number, glow: boolean) => {
      if (glow) {
        if (g >= GLOW_VOXELS) return;
        fxGlow.setMatrixAt(g, m4.compose(new Vector3(x, y, z), ident, new Vector3(size, size, size)));
        fxGlow.setColorAt(g++, fxColour.setHex(colour));
      } else {
        if (n >= VOXELS) return;
        fx.setMatrixAt(n, m4.compose(new Vector3(x, y, z), ident, new Vector3(size, size, size)));
        fx.setColorAt(n++, fxColour.setHex(colour));
      }
    };
    let light: ReturnType<typeof effectLight>;
    const ev = animNow?.event;
    const actor = ev ? (ev.kind === "swap" ? ev.unit : ev.unit) : undefined;
    const drawsFx = ev && ev.kind !== "swap" && (ev.kind !== "walk" || ev.how === "dash");
    if (s && ev && ev.kind === "stage" && layout) {
      // 2026-12-17: a boss's beat (boss-anim.ts): its hexes' floors, its centre (the Bell's two notes ring from the Bell),
      // the boss's chest and the harmed unit's.
      const boss = ev.unit >= 0 && disp.units[ev.unit] ? chestOf(disp.units, ev.unit) : undefined;
      const bell = ev.beat === "land" && (ev.special === "lownote" || ev.special === "highnote");
      const sp: StagePlaces = {
        floors: (ev.hexes ?? []).map(floorOfHex), hex: APOTHEM * 2,
        ...(ev.at ? { at: floorOfHex(ev.at) } : bell ? { at: floorOfHex(BELL_HEX) } : boss ? { at: boss.floor } : {}),
        ...(boss ? { chest: boss.chest, bossFloor: boss.floor } : {}),
        ...(ev.target !== undefined && disp.units[ev.target] ? { target: chestOf(disp.units, ev.target).chest } : {}),
      };
      for (const v of stageVoxels(ev, animNow!.t, sp)) put(v.x, v.y, v.z, v.size, v.colour, !!v.glow);
      light = stageLight(ev, animNow!.t, sp);
    } else if (s && ev && ev.kind !== "stage" && drawsFx && actor !== undefined && disp.units[actor]) {
      const target = "target" in ev ? ev.target : ev.unit;
      let a = chestOf(disp.units, actor);
      let b = disp.units[target] ? chestOf(disp.units, target) : a;
      if (ev.kind === "blink" && layout) {
        // A blink's two ends are its hexes, not where the figure is drawn this moment.
        const at = (h: { q: number; r: number }) => { const f = floorOfHex(h); return { chest: [f[0], f[1] + BASE_H + 9, f[2]] as P3, floor: f }; };
        a = at(ev.from);
        b = at(ev.to);
      }
      const places = {
        from: a.chest, to: b.chest, floorFrom: a.floor, floorTo: b.floor, hex: APOTHEM * 2, colour: kindColour(s.units[actor]?.kind ?? ""),
        ...(ev.kind === "area" && layout ? { floorAt: floorOfHex(ev.center), targets: ev.targets.filter((x) => disp.units[x]).map((x) => chestOf(disp.units, x).floor) } : {}),
      };
      if ((ev.kind === "area" || ev.kind === "status" || ev.kind === "hit") && ev.look.colour) places.colour = ev.look.colour;
      if ((ev.kind === "shot" || ev.kind === "melee") && ACTION_COLOURED.has(ev.look.style)) places.colour = ev.look.colour;
      for (const v of effectVoxels(ev, animNow!.t, places)) put(v.x, v.y, v.z, v.size, v.colour, !!v.glow);
      light = effectLight(ev, animNow!.t, places);
    }
    fxCount = n + g;
    fxMax = Math.max(fxMax, fxCount);
    // Standing looks (no animation of their own: still while nothing plays).
    if (s && layout) {
      for (const i of drawnUnits(disp.units)) {
        const u = s.units[i];
        const d = disp.units[i];
        if (d.down) continue;
        const f = feetOf(d);
        if (u.shielded) {
          for (let k = 0; k < 18; k++) {
            const a = (k / 18) * Math.PI * 2;
            put(f.x + Math.cos(a) * 7.4, f.floor + BASE_H + 0.6 + (k % 2) * 0.5, f.z + Math.sin(a) * 7.4, 0.7, 0x4d86b0, true);
          }
        }
        if (u.vanished) {
          for (let k = 0; k < 10; k++) {
            const a = k * 2.4;
            put(f.x + Math.cos(a) * 4, f.floor + 3 + ((k * 5) % 15), f.z + Math.sin(a) * 4, 0.5, 0x5a4a9a, true);
          }
        }
        if (u.pinned) {
          // Pinned (Pinning Shot, until its next turn): the arrow standing in the floor at its feet.
          for (let k = 0; k < 5; k++) put(f.x + 4, f.floor + 0.5 + k * 0.8, f.z + 3, 0.7, k === 4 ? 0xe8e2cf : 0x8a6d55, false);
        }
        if (u.chilled) {
          // Chilled (Frost Ray): frost round its base.
          for (let k = 0; k < 16; k++) {
            const a = (k / 16) * Math.PI * 2;
            put(f.x + Math.cos(a) * 6, f.floor + BASE_H + 0.3, f.z + Math.sin(a) * 6, k % 3 ? 0.8 : 1.1, k % 3 ? 0x4f8fb0 : 0xbfefff, true);
          }
        }
        if (u.elixir) {
          // Elixir (+1 to hit): a golden glow at its base.
          for (let k = 0; k < 14; k++) {
            const a = (k / 14) * Math.PI * 2 + 0.2;
            put(f.x + Math.cos(a) * 6.6, f.floor + BASE_H + 1, f.z + Math.sin(a) * 6.6, 0.55, 0x8a6d1e, true);
          }
        }
        if (u.lifetap) {
          // Life Tap (2026-12-09, Scout): a thin neon green glow round its feet, gone once its hit pays out or it expires.
          // (Ren, 12/9: brighter and thicker at the feet; two rings, still feet-only.)
          for (let k = 0; k < 28; k++) {
            const a = (k / 28) * Math.PI * 2;
            put(f.x + Math.cos(a) * 5.6, f.floor + BASE_H + 0.5, f.z + Math.sin(a) * 5.6, 0.95, 0x3fd870, true);
            if (k % 2 === 0) put(f.x + Math.cos(a) * 4.6, f.floor + BASE_H + 0.4, f.z + Math.sin(a) * 4.6, 0.7, 0x2a9a50, true);
          }
        }
        if (u.bubble) {
          // Bubble (the Warden, 12/10): a thin dome of pale sky round the whole figure, open at the feet.
          const h = (kinds.get(u.kind)?.fig.height ?? 14) * VOXEL + 3;
          for (let ring = 0; ring < 4; ring++) {
            const lat = (ring + 1) / 5; // from the waist up to the crown
            const rr = 7.2 * Math.sqrt(1 - lat * lat) + 1.4;
            const y = f.floor + BASE_H + h * (0.35 + 0.65 * lat);
            const count = 16 - ring * 3;
            for (let k = 0; k < count; k++) {
              const a = (k / count) * Math.PI * 2 + ring * 0.4;
              put(f.x + Math.cos(a) * rr, y, f.z + Math.sin(a) * rr, 0.55, 0x5fb8d8, true);
            }
          }
        }
        if (u.guarded) {
          // Guarded (the Warden's Guard): a small silver kite shield standing on the floor at its side.
          for (const [dy, w] of [[0.6, 0], [1.4, 1], [2.2, 1], [3.0, 1], [3.8, 0]] as const) {
            for (let k = -w; k <= w; k++) put(f.x - 5.4, f.floor + BASE_H + dy, f.z + 3 + k * 0.8, 0.75, dy === 2.2 && k === 0 ? 0x8a6d1e : 0x9aa6b8, true);
          }
        }
        if (u.marked) {
          // Marked (Mark Target: heroes +2 to hit it): a red reticle over its head.
          const top = f.floor + BASE_H + (kinds.get(u.kind)?.fig.height ?? 14) * VOXEL + 7;
          for (let k = 0; k < 12; k++) {
            const a = (k / 12) * Math.PI * 2;
            put(f.x + Math.cos(a) * 2.6, top, f.z + Math.sin(a) * 2.6, 0.45, 0x8a2f45, true);
          }
          for (const [dx, dz] of [[3.6, 0], [-3.6, 0], [0, 3.6], [0, -3.6]] as const) put(f.x + dx, top, f.z + dz, 0.45, 0x8a2f45, true);
        }
        if (u.facing) {
          // A small arrow on the floor at its base's edge, pointing where it faces.
          const [hx, hz] = hexWorld(layout, d);
          const [fx2, fz2] = hexWorld(layout, { q: d.q + u.facing.q, r: d.r + u.facing.r });
          const dx = fx2 - hx, dz = fz2 - hz, len = Math.hypot(dx, dz) || 1;
          const ux = dx / len, uz = dz / len;
          for (const [along, across, size] of [[8.2, 0, 1.1], [7.2, 0.9, 0.8], [7.2, -0.9, 0.8], [6.4, 0, 0.8]] as const) {
            put(f.x + ux * along - uz * across, f.floor + 0.5, f.z + uz * along + ux * across, size, 0xef6f8c, true);
          }
        }
      }
    }
    if (s?.boss && layout) {
      // 2026-12-17: the boss's standing glyphs (a lane's stop, a crash wall, props, embers, my "!", a dazed boss's pebbles).
      bossLayer.standing(layout, s.boss, put, (i) => {
        const d = disp.units[i];
        if (!d || d.down || !s.units[i]) return undefined;
        const f = feetOf(d);
        return [f.x, f.floor + BASE_H + (kinds.get(s.units[i].kind)?.fig.height ?? 14) * VOXEL, f.z];
      });
    }
    flashLight.intensity = light && !reduced ? FLASH * light.strength : 0;
    if (light) { flashLight.position.set(light.at[0], light.at[1], light.at[2]); flashLight.color.setHex(light.colour); }
    fx.count = n;
    fxGlow.count = g;
    for (const m of [fx, fxGlow]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }
  /** A hex's floor point (an area's center). */
  function floorOfHex(h: { q: number; r: number }): P3 {
    const [x, z] = hexWorld(layout!, h);
    return [x, Math.max(0, layout!.byKey.get(hexKey(h))?.top ?? 0) + 0.2, z];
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
    for (const k of s.behind ?? []) { ring(k, VIOLET, 0.86, 0.1); ring(k, VIOLET, 0.7, 0.1); }
    bossLayer.draw(layout, s.boss); // 2026-12-17: the boss's marks, ground and props, under the moves' own fills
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
  // The fight camera: on an exchange (a swing, a shot, a heal of another) it leans in toward the two, holds, and eases
  // back; drawn by moving the camera for the render only, so the person's own camera (and every tap) is untouched.
  let camW = 0;
  let focusUntil = -Infinity;
  const focus = new Vector3();
  let focusSep = 0;
  let pressing = false;
  let lastNow: number | undefined;
  let wasBusy = false;
  const saved = { pos: new Vector3(), q: new Quaternion() };
  const sched = createFrameScheduler({
    clock: { request: (cb) => requestAnimationFrame(cb), cancel: (id) => cancelAnimationFrame(id) },
    draw({ now }) {
      const dt = lastNow === undefined ? 16 : Math.min(100, now - lastNow);
      lastNow = now;
      drawing = true;
      const moved = controls.update(); // easing after a drag
      drawing = false;
      // What plays: the queue at this moment, or the frozen moment the browser check asked for.
      if (paused?.frozen) animNow = paused.frozen;
      else {
        animNow = queue.step(now);
        if (paused && animNow && animNow.event.kind === paused.kind && animNow.t >= paused.t) { paused.frozen = animNow; paused.frozenAt = now; }
      }
      if (animNow && animNow.event !== lastPlayed) {
        lastPlayed = animNow.event;
        played.push(animNow.event.kind);
        if (played.length > 40) played.shift();
      }
      if (wasBusy && !queue.busy() && !paused?.frozen) opts.onIdle?.();
      wasBusy = queue.busy();
      placeUnits(camYaw());
      // (Card #23 (4): my lit hexes and targets show while blows still play: the backlog never delays a legal turn, and a
      // tap always means the final state's move: picks never read the drawn units.)
      // The fight camera's goal: in on an exchange (and CAMERA_HOLD_MS after), out otherwise; never under reduced
      // motion, never while a finger or the mouse is down on the board (the person's camera wins).
      const ex = animNow && isExchange(animNow.event) ? animNow.event : undefined;
      const areaEv = animNow && animNow.event.kind === "area" ? animNow.event
        : animNow && animNow.event.kind === "stage" && current && !reduced ? stageFocus(animNow.event, current.units) // 2026-12-17: a boss's beat
        // and a boss coming up out of its hex: the camera stays in on it (its 32x32 look is the moment).
        : animNow && animNow.event.kind === "raise" && current && !reduced && isBossKind(current.units[animNow.event.unit]?.kind) ? { center: animNow.event.at, radius: 1.6 } : undefined;
      if (areaEv && current && layout) {
        // An area: the camera leans in on its center, far enough back to hold its whole radius.
        const c = floorOfHex(areaEv.center);
        const mid = new Vector3(c[0], 0, c[2]);
        if (camW < 0.01) focus.copy(mid); else focus.lerp(mid, Math.min(1, dt / 120));
        focusSep = areaEv.radius * APOTHEM * 1.7; // its whole radius in frame, and close enough to read
        focusUntil = now + CAMERA_HOLD_MS;
      } else if (ex && current && layout) {
        const d = drawnState(current.units, animNow, queue.waiting());
        const a = chestOf(d.units, ex.unit).floor;
        const b = d.units[ex.target] ? chestOf(d.units, ex.target).floor : a;
        const mid = new Vector3((a[0] + b[0]) / 2, 0, (a[2] + b[2]) / 2);
        if (camW < 0.01) focus.copy(mid); else focus.lerp(mid, Math.min(1, dt / 120));
        focusSep = Math.hypot(a[0] - b[0], a[2] - b[2]);
        focusUntil = now + CAMERA_HOLD_MS;
      }
      const goal = reduced ? 0 : paused?.frozen ? (ex || areaEv ? 1 : 0) : !pressing && now < focusUntil ? 1 : 0;
      camW = reduced ? 0 : paused?.frozen ? goal : cameraWeight(camW, goal, dt);
      if (camW > 0) {
        saved.pos.copy(camera.position);
        saved.q.copy(camera.quaternion);
        const off = camera.position.clone().sub(controls.target);
        const dist = off.length();
        // In to about half the distance (never so close the pair leaves the frame), the aim most of the way to them.
        const zoom = Math.max(0.5, Math.min(0.9, (focusSep * 2.4 + 100) / Math.max(1, dist)));
        const aim = controls.target.clone().lerp(focus, 0.8 * camW);
        camera.position.copy(aim).add(off.multiplyScalar(1 + (zoom - 1) * camW));
        camera.lookAt(aim);
        camera.updateMatrixWorld(true);
      }
      renderer.render(scene, camera);
      if (camW > 0) {
        camera.position.copy(saved.pos);
        camera.quaternion.copy(saved.q);
        camera.updateMatrixWorld(true);
      }
      lastFrame = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
      if (paused?.frozen) return false; // a frozen moment: one frame, then nothing until resume()
      return queue.busy() || camW > 0 || (controls.enableDamping && moved);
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
  const onDown = (e: PointerEvent) => { pressing = true; taps.down(e); };
  const onCancel = () => { pressing = false; taps.cancel(); };
  const onUp = (e: PointerEvent) => {
    pressing = false;
    if (!taps.up(e)) return;
    const p = pickAt(e.clientX, e.clientY);
    if (p.kind !== "none") opts.onPick(p);
    // The unit card: a tap on a figure pins it, a tap anywhere else hides it (after the pick, which it never blocks).
    opts.onInspect?.(figureAt(e.clientX, e.clientY), e.clientX, e.clientY);
  };
  /** The unit whose standing figure is drawn at this client point (its pixels, `margin` cubes round them), if any. */
  function figureAt(x: number, y: number, margin = RUN_MARGIN): number | undefined {
    const ray = rayAt(x, y);
    if (!layout || !ray) return undefined;
    const hit = rayHex(layout, ray.o, ray.d);
    let best: { unit: number; t: number } | undefined;
    for (const f of pickFigures()) {
      const t = rayFigure(ray.o, ray.d, f, margin);
      if (t !== undefined && (!hit || t < hit.t) && (!best || t < best.t)) best = { unit: f.unit, t };
    }
    return best?.unit;
  }
  // Hover (a mouse only, no button down): the figure under the pointer, once an animation frame at most.
  let hoverAt: { x: number; y: number } | undefined;
  let hoverFrame = 0;
  let hovered: number | undefined;
  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || e.buttons || !opts.onHover) return;
    hoverAt = { x: e.clientX, y: e.clientY };
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      if (!hoverAt) return;
      const u = figureAt(hoverAt.x, hoverAt.y);
      if (u !== undefined || hovered !== undefined) opts.onHover?.(u, hoverAt.x, hoverAt.y);
      hovered = u;
    });
  };
  const onLeave = () => {
    hoverAt = undefined;
    if (hovered !== undefined) opts.onHover?.(undefined, 0, 0);
    hovered = undefined;
  };
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onCancel);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);
  const lost = (e: Event) => { e.preventDefault(); opts.onContextLost(); };
  canvas.addEventListener("webglcontextlost", lost);

  function toScreen(p: Vector3): { x: number; y: number } {
    const r = canvas.getBoundingClientRect();
    camera.updateMatrixWorld(true);
    const v = p.clone().project(camera);
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }

  function show(s: Arena3DScene, events: readonly AnimEvent[] = []) {
    const prev = current;
    const first = !layout || layout.map !== s.map;
    if (first) buildBoard(s.map);
    // A new map or a different roster: nothing to play (the board is drawn as it is now). 2026-12-23: with the page's
    // queue, the page decides (a summon's raise grows the roster mid-round, and must still play).
    if (!external && (first || !prev || prev.units.length !== s.units.length)) queue.clear();
    current = s;
    // The server's new log entries play in order (a walk hex to hex, a swing, a bolt, a fall); the final state wins.
    if (!external && !first && prev && events.length) queue.push(events.filter((e) => validEvent(e, s)), performance.now());
    s.units.forEach((u, i) => drawnAt.set(i, { q: u.q, r: u.r }));
    for (const k of [...drawnAt.keys()]) if (k >= s.units.length) drawnAt.delete(k);
    drawMarks(s);
    if (first) { touched = false; goTo(seat()); }
    if (!queue.busy()) { animNow = undefined; placeUnits(camYaw()); }
    request();
  }
  /** An event this scene can draw: every unit it names is on the board. */
  const validEvent = (e: AnimEvent, s: Arena3DScene) => e.kind === "stage" || // 2026-12-17: a boss's beat names hexes, not always a unit
    !!s.units[e.unit] && (!("target" in e) || !!s.units[e.target]) && (e.kind !== "area" || e.targets.every((t) => !!s.units[t]));

  resize();

  return {
    show,
    setMotion(on) {
      if (on === reduced) return;
      reduced = on;
      queue.setReduced(on);
      controls.enableDamping = !on;
      // Card #23 (5): turned on mid-queue, the camera snaps back, the effects stop, the board catches up at once.
      if (on) { camW = 0; focusUntil = -Infinity; queue.clear(); paused = undefined; animNow = undefined; }
      request();
    },
    pauseAt(kind, t) { paused = { kind, t }; },
    resume() {
      // Frozen: the queue goes on from the moment it stood at (nothing after it is skipped for the pause's length).
      if (paused?.frozenAt !== undefined) queue.delay(performance.now() - paused.frozenAt);
      paused = undefined;
      request();
    },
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
    hexAt(x, y) {
      const ray = rayAt(x, y);
      const hit = layout && ray ? rayHex(layout, ray.o, ray.d) : undefined;
      return hit ? { q: hit.hex.hex.q, r: hit.hex.hex.r } : undefined;
    },
    figureAt: (x, y) => figureAt(x, y, 0),
    stats: () => ({
      frames: sched.frames(), drawCalls: lastFrame.calls, frameTriangles: lastFrame.triangles,
      triangles: boardTriangles + figureTriangles, figures: figureCount, holds: sched.holds(), reducedMotion: reduced,
      view: viewName, azimuth: camYaw(), polar: Math.acos(Math.max(-1, Math.min(1, (camera.position.y - controls.target.y) / Math.max(1e-6, camera.position.clone().sub(controls.target).length())))),
      anim: {
        ...(animNow ? { playing: animNow.event.kind } : {}), t: animNow?.t ?? 0, pending: queue.pending().length, skipped: queue.skipped(),
        camera: camW, voxels: fxCount, maxVoxels: fxMax, paused: !!paused?.frozen, played: [...played],
      },
    }),
    dispose() {
      sched.dispose();
      stopHolds();
      ro?.disconnect();
      if (hoverFrame) cancelAnimationFrame(hoverFrame);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onCancel);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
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
