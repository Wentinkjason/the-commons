// What: SPACES-SPEC G2, the 3D chess board (the owner's approved look, TG 37052 "dead sexy, especially if you can rotate
// it"): the voxel pieces of chess3d.html on wood squares (#c9a27e / #8a6d55) on a navy frame and a dark table, under a
// warm lamp with soft shadows. Loaded by import() only on a match page in 3D, so three 0.187.0 (the copy the model viewer
// already uses; never a CDN) stays out of the shell's first load. The pieces (since 2026-12-05 the Lamplight set,
// games/pieces.ts): one merged mesh per piece kind and side (games/voxels.ts mergedMesh: only the faces no other cube
// covers, colours baked in), drawn as one InstancedMesh with an instance per piece on the board, so at most 12 draws a
// pass; one InstancedMesh for the 64 squares. Knights face their opponent, turned toward the middle. Orbit to turn (OrbitControls), pinch or
// scroll to zoom, a slow turn by itself until the first touch (never under reduced motion), FROM ABOVE and back. A tap
// (a press that didn't drag) is turned into a square by board-math.ts pickSquare (piece boxes first, then the board's
// top) and handed to the page; the page decides what it means. Marks: the last move's two squares outlined in amber,
// the selected square lit, the legal targets dotted (captures outlined), the king in check outlined in pink (the page
// also says CHECK in words), and the keyboard's square outlined in cream. A move hops the piece across (instantly under
// reduced motion). It draws on demand (frame-scheduler.ts): a frame when something changed (the pieces, a resize, the
// camera moved), while a hop or the camera's easing runs, and for the slow turn at most 30 times a second; nothing while
// the page is hidden or the board off screen, and the slow turn waits while a drawer, scrim or dialog is open, or a
// press is under way elsewhere on the page (board-holds.ts). The slow turn is the board's own (the camera turned about
// the table's axis by the seconds that passed), not OrbitControls' autoRotate, whose easing carried on turning, and
// drawing, for a dozen frames after a touch or SLOW TURN had stopped it.
// Why: the board is the slice's centrepiece; keeping three in its own lazily loaded module is the model viewer's rule.
// Render on demand (2026-12-04): a frame on every animation frame for an idle turn held the ☰ drawer's slide on the
// owner's phone ("the window darkens and does nothing"); see frame-scheduler.ts.
// How to tell it works: e2e/games.mjs (the canvas draws, a tap through the 3D board moves a piece, FLAT is one tap;
// step 12: the ☰ drawer opens over the turning board, the turn held while it is open, no frames when nothing moves);
// model/chunks.test.ts (no three in the main chunk). The pure parts are tested in voxels.test.ts, board-math.test.ts,
// frame-scheduler.test.ts and board-holds.test.ts.
// Changed 2026-12-05 (the piece redesign, phase 2): the Lamplight set, and the merge (the 32-piece opening drew 67 calls
// and 285,132 triangles a frame, shadow pass included, as one instanced cube per voxel; merged, 27 calls and 146,220;
// at 390 with the CPU throttled 6x a frame went from 25.9 ms to 12.8 ms median, e2e/chess-candidates.mjs --perf).
// stats() also says the pieces' triangles and the last frame's draw calls and triangles.
// What makes it stale: three upgrades (model/three.d.ts lists what this touches), an earnable set (PIECE_SETS: data),
// G4's live clocks (nothing here), a camera the owner prefers, more than ten pieces of one kind and side (CAPACITY).
import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DirectionalLight, Fog, Group, HemisphereLight,
  InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, PCFShadowMap, PerspectiveCamera, Quaternion,
  Raycaster, Scene, Vector2, Vector3, WebGLRenderer, type Material,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { BOARD_COLOURS, PIECE_SET, type PieceKind, type Side, type SolidSet } from "./pieces";
import { buildModel, cubeColour, hash01, mergedMesh, pickProfile, pieceHeight, pieceTurn, type ModelCube } from "./voxels";
import { FILES, SQ, pickSquare, squareCentre } from "./board-math";
import type { Position } from "./chess-view";
import { createFrameScheduler, type Hold } from "./frame-scheduler";
import { watchHolds } from "./board-holds";
import { createTapTracker } from "./tap";

export interface Board3DScene {
  pieces: Position;
  bottom: Side;
  lastMove?: { from: string; to: string };
  selected?: string;
  targets?: readonly string[];
  check?: string;
  cursor?: string;
}
export interface Board3DOptions {
  /** The pieces' 3D half (games/pieces.ts): the app's PIECE_SET unless a page says otherwise. */
  set?: SolidSet;
  reducedMotion: boolean;
  /** A tap on the board: the square it meant. */
  onPick: (square: string) => void;
  onContextLost: () => void;
  /** The slow turn stopped (the first touch) or started. */
  onAutoTurn?: (on: boolean) => void;
}
export interface Board3D {
  show(scene: Board3DScene): void;
  setAutoTurn(on: boolean): void;
  autoTurning(): boolean;
  view(name: "player" | "top"): void;
  resize(): void;
  /** Where a square is on screen (client px): on a piece, its upper half, so a tap there means that piece. */
  screenPoint(square: string): { x: number; y: number } | undefined;
  /** autoTurn: the slow turn is wanted; turning: it is turning now (nothing holds it); frames: frames drawn. */
  stats(): {
    pieces: number; cubes: number; autoTurn: boolean; turning: boolean; holds: Hold[]; frames: number; reducedMotion: boolean;
    /** The pieces' triangles (merged meshes, one pass). */
    triangles: number;
    /** The last frame's draw calls and triangles (renderer.info, the shadow pass included). */
    drawCalls: number; frameTriangles: number;
  };
  dispose(): void;
}

const ACCENT = 0xf2a541;
const PINK = 0xef6f8c;
const CYAN = 0x6cc7e0;
const CREAM = 0xf3e9d2;
const NAVY = 0x14183a;
const HOP_MS = 520;
/** The slow turn: OrbitControls' autoRotateSpeed 0.6 as it was (2 pi / 60 x 0.6 radians a second, about 3.6 degrees). */
const TURN_RAD_PER_S = ((2 * Math.PI) / 60) * 0.6;
const UP = new Vector3(0, 1, 0);
/** Instances a kind-and-side mesh holds: ten covers every promotion (nine queens, ten rooks, bishops or knights). */
const CAPACITY = 10;

/** One piece kind and side: its merged mesh, instanced, and which square each instance stands on. */
interface KindMesh { mesh: InstancedMesh; squares: string[]; cubes: number; triangles: number }
interface Placed { kind: PieceKind; side: Side; key: string }

export function createBoard3D(canvas: HTMLCanvasElement, opts: Board3DOptions): Board3D {
  // Throws when WebGL can't start; the page falls back to the flat board.
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const scene = new Scene();
  scene.background = new Color(0x10142f);
  scene.fog = new Fog(0x10142f, 420, 900);
  const camera = new PerspectiveCamera(38, 1, 1, 2000);
  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 4, 0);
  controls.enableDamping = !opts.reducedMotion;
  controls.dampingFactor = 0.12;
  controls.enablePan = false;
  controls.maxPolarAngle = 1.35;
  controls.minDistance = 90;
  controls.maxDistance = 520;

  // The lamp (warm, from the left and above, casting soft shadows), the sky's fill and a cool rim from behind.
  scene.add(new HemisphereLight(0xfff1d6, 0x1d2350, 1.5));
  const lamp = new DirectionalLight(0xffe2b0, 2.1);
  lamp.position.set(-90, 220, 120);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(1024, 1024); // 2048 once the board is 600 px or more (resize)
  Object.assign(lamp.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 10, far: 600 });
  lamp.shadow.camera.updateProjectionMatrix();
  lamp.shadow.bias = -0.0005;
  scene.add(lamp);
  const rim = new DirectionalLight(0x6cc7e0, 0.7);
  rim.position.set(120, 80, -160);
  scene.add(rim);

  const owned: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => { owned.push(x); return x; };
  const cube = own(new BoxGeometry(1, 1, 1));
  const m4 = new Matrix4();

  // The board: 64 squares as one InstancedMesh, the navy frame, the table.
  {
    const tiles = new InstancedMesh(cube, own(new MeshLambertMaterial()), 64);
    let i = 0;
    for (let f = 0; f < 8; f++) {
      for (let r = 0; r < 8; r++) {
        const [x, , z] = squareCentre(`${FILES[f]}${r + 1}`);
        tiles.setMatrixAt(i, m4.compose(new Vector3(x, -1, z), new Quaternion(), new Vector3(SQ, 2, SQ)));
        const light = (f + r) % 2 === 1;
        tiles.setColorAt(i, new Color(light ? BOARD_COLOURS.light3d : BOARD_COLOURS.dark3d).multiplyScalar(1 + (hash01("t", f, r, 0) - 0.5) * 0.06));
        i++;
      }
    }
    tiles.receiveShadow = true;
    tiles.computeBoundingSphere();
    owned.push(tiles);
    scene.add(tiles);
    const frame = new Mesh(own(new BoxGeometry(8 * SQ + 12, 6, 8 * SQ + 12)), own(new MeshLambertMaterial({ color: BOARD_COLOURS.frame3d })));
    frame.position.y = -4.6;
    frame.receiveShadow = true;
    scene.add(frame);
    const table = new Mesh(own(new CylinderGeometry(150, 150, 4, 48)), own(new MeshLambertMaterial({ color: BOARD_COLOURS.table3d })));
    table.position.y = -9.6;
    table.receiveShadow = true;
    scene.add(table);
  }

  // ---------------------------------------------------------------- pieces
  // One merged mesh per kind and side (made the first time one stands on the board), instanced: an instance per piece.
  const set = opts.set ?? PIECE_SET;
  const pieceMat = own(new MeshLambertMaterial({ vertexColors: true }));
  const cubesOf = new Map<PieceKind, ModelCube[]>();
  const modelOf = (k: PieceKind) => cubesOf.get(k) ?? (cubesOf.set(k, buildModel(k, set.models[k])), cubesOf.get(k)!);
  const kinds = new Map<string, KindMesh>();
  const placed = new Map<string, Placed>();
  let cubes = 0;
  let triangles = 0;
  const heightOf = (k: PieceKind) => pieceHeight(k, set);
  const profiles = new Map<PieceKind, ReturnType<typeof pickProfile>>();
  const profileOf = (k: PieceKind) => profiles.get(k) ?? (profiles.set(k, pickProfile(modelOf(k))), profiles.get(k)!);

  function kindMesh(kind: PieceKind, side: Side): KindMesh {
    const key = `${kind}${side}`;
    let km = kinds.get(key);
    if (km) return km;
    const model = modelOf(kind);
    const merged = mergedMesh(model, (c) => cubeColour(set, side, c));
    const g = own(new BufferGeometry());
    g.setAttribute("position", new BufferAttribute(merged.positions, 3));
    g.setAttribute("normal", new BufferAttribute(merged.normals, 3));
    g.setAttribute("color", new BufferAttribute(merged.colours, 3));
    g.setIndex(new BufferAttribute(merged.index, 1));
    const mesh = new InstancedMesh(g, pieceMat, CAPACITY);
    mesh.count = 0;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false; // its instances stand all over the board; the board is always in view
    owned.push(mesh);
    scene.add(mesh);
    km = { mesh, squares: [], cubes: model.length, triangles: merged.triangles };
    kinds.set(key, km);
    return km;
  }
  const turnQ = new Quaternion();
  const one = new Vector3(1, 1, 1);
  /** Stand the piece on `square` at `pos` (a hop's point on the way; its square's centre otherwise). */
  function setAt(square: string, pos: Vector3) {
    const p = placed.get(square);
    if (!p) return;
    const km = kinds.get(p.key)!;
    const i = km.squares.indexOf(square);
    turnQ.setFromAxisAngle(UP, pieceTurn(p.kind, p.side, square, set.knightAngle));
    km.mesh.setMatrixAt(i, m4.compose(pos, turnQ, one));
    km.mesh.instanceMatrix.needsUpdate = true;
  }
  function add(square: string, kind: PieceKind, side: Side) {
    const km = kindMesh(kind, side);
    if (km.squares.length >= CAPACITY) return; // more than ten of a kind can't happen in chess
    km.squares.push(square);
    km.mesh.count = km.squares.length;
    placed.set(square, { kind, side, key: `${kind}${side}` });
    const [x, , z] = squareCentre(square);
    setAt(square, new Vector3(x, 0, z));
    cubes += km.cubes;
    triangles += km.triangles;
  }
  function drop(square: string) {
    const p = placed.get(square);
    if (!p) return;
    const km = kinds.get(p.key)!;
    const i = km.squares.indexOf(square);
    const last = km.squares.length - 1;
    if (i !== last) { // the last instance takes the dropped one's place
      km.mesh.getMatrixAt(last, m4);
      km.mesh.setMatrixAt(i, m4);
      km.squares[i] = km.squares[last];
    }
    km.squares.pop();
    km.mesh.count = km.squares.length;
    km.mesh.instanceMatrix.needsUpdate = true;
    placed.delete(square);
    cubes -= km.cubes;
    triangles -= km.triangles;
    if (hop?.square === square) hop = undefined;
  }

  // ---------------------------------------------------------------- marks
  const marks = new Group();
  scene.add(marks);
  const markMats = new Map<string, Material>();
  const markMat = (color: number, opacity = 1) => {
    const k = `${color}:${opacity}`;
    if (!markMats.has(k)) markMats.set(k, own(new MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: opacity >= 1 })));
    return markMats.get(k)!;
  };
  const barX = own(new BoxGeometry(SQ, 0.8, 1.4));
  const barZ = own(new BoxGeometry(1.4, 0.8, SQ));
  const plate = own(new BoxGeometry(SQ - 1, 0.5, SQ - 1));
  const dot = own(new CylinderGeometry(2.4, 2.4, 0.8, 20));
  function outline(square: string, color: number, inset = 0, y = 0.45) {
    const [x, , z] = squareCentre(square);
    const h = SQ / 2 - 0.7 - inset;
    for (const [g, dx, dz] of [[barX, 0, -h], [barX, 0, h], [barZ, -h, 0], [barZ, h, 0]] as const) {
      const m = new Mesh(g, markMat(color));
      m.position.set(x + dx, y, z + dz);
      if (inset) m.scale.set(g === barX ? (SQ - 2 * inset) / SQ : 1, 1, g === barZ ? (SQ - 2 * inset) / SQ : 1);
      marks.add(m);
    }
  }
  function drawMarks(s: Board3DScene) {
    for (const c of [...marks.children]) marks.remove(c);
    if (s.lastMove) { outline(s.lastMove.from, ACCENT); outline(s.lastMove.to, ACCENT); }
    if (s.selected) {
      const [x, , z] = squareCentre(s.selected);
      const m = new Mesh(plate, markMat(ACCENT, 0.55));
      m.position.set(x, 0.27, z);
      marks.add(m);
    }
    for (const t of s.targets ?? []) {
      if (s.pieces[t]) { outline(t, CYAN, 1.2, 0.5); continue; }
      const [x, , z] = squareCentre(t);
      const m = new Mesh(dot, markMat(NAVY, 0.6));
      m.position.set(x, 0.42, z);
      marks.add(m);
    }
    if (s.check) outline(s.check, PINK, 0.6, 0.55);
    if (s.cursor) outline(s.cursor, CREAM, 2.2, 0.6);
  }

  // ---------------------------------------------------------------- camera
  let bottom: Side = "white";
  /** The player's seat: behind their own pieces, looking down about 50 degrees, far enough that the near corners fit. */
  function playerView(): { pos: Vector3; target: Vector3 } {
    const aspect = Math.max(0.5, camera.aspect);
    const el = 0.87;
    const dist = 232 / Math.min(1, Math.max(0.6, aspect));
    const sign = bottom === "white" ? 1 : -1;
    const t = new Vector3(0, 0, 5 * sign);
    return { pos: new Vector3(0, dist * Math.sin(el), t.z + dist * Math.cos(el) * sign), target: t };
  }
  function topView(): { pos: Vector3; target: Vector3 } {
    const aspect = Math.max(0.5, camera.aspect);
    const h = 214 / Math.min(1, aspect);
    // Straight down with White (or Black, for its player) at the bottom of the screen.
    return { pos: new Vector3(0, h, bottom === "white" ? 0.01 : -0.01), target: new Vector3(0, 0, 0) };
  }
  let viewName: "player" | "top" = "player";
  function goTo(v: { pos: Vector3; target: Vector3 }) {
    camera.position.copy(v.pos);
    controls.target.copy(v.target);
    controls.update();
  }

  // ---------------------------------------------------------------- drawing (on demand: frame-scheduler.ts)
  let hop: { square: string; from: Vector3; to: Vector3; t0: number } | undefined;
  const hopAt = new Vector3();
  /** The slow turn is wanted (never under reduced motion; the first touch, FROM ABOVE or SLOW TURN stop it). */
  let turnWanted = !opts.reducedMotion;
  /** True inside a frame: the camera's "change" there is this frame's own, not a reason for another. */
  let drawing = false;
  const offset = new Vector3();
  let lastFrame = { calls: 0, triangles: 0 };
  const sched = createFrameScheduler({
    clock: { request: (cb) => requestAnimationFrame(cb), cancel: (id) => cancelAnimationFrame(id) },
    draw({ now, turn }) {
      let more = false;
      if (hop) {
        // max(0): a frame's time can be a hair before the performance.now() the hop started at.
        const k = Math.min(1, Math.max(0, (now - hop.t0) / HOP_MS));
        const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        hopAt.lerpVectors(hop.from, hop.to, e);
        hopAt.y = Math.sin(Math.PI * k) * 12;
        if (k >= 1) { setAt(hop.square, hop.to); hop = undefined; } else { setAt(hop.square, hopAt); more = true; }
      }
      if (turn > 0) {
        // Turn the camera about the table's upright axis through the target (as autoRotate did: the same way round).
        offset.copy(camera.position).sub(controls.target).applyAxisAngle(UP, -TURN_RAD_PER_S * turn);
        camera.position.copy(controls.target).add(offset);
      }
      drawing = true;
      const moved = controls.update(); // easing after a drag; picks up the turned camera
      drawing = false;
      renderer.render(scene, camera);
      // What the last frame cost the GPU (the shadow pass included): stats() reports it.
      lastFrame = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
      // Easing keeps frames coming until it settles. A turn frame always "moved": the turn's own pace carries it.
      return more || (controls.enableDamping && moved && turn === 0);
    },
  });
  sched.setTurn(turnWanted);
  const request = () => sched.invalidate();
  const onChange = () => { if (!drawing) request(); }; // a drag or a wheel moved the camera
  controls.addEventListener("change", onChange);
  // The board's box (ChessBoard's .chess-board: the board and its tools) is its own: a press there isn't "elsewhere".
  const stopHolds = watchHolds(canvas.parentElement ?? canvas, (h, on) => sched.hold(h, on), { own: canvas.closest(".chess-board") });

  function resize() {
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    // Sharp at any size: the screen's pixel ratio again (a zoom, full screen on another monitor), and a finer shadow
    // map once the board is big.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    const map = Math.min(w, h) < 600 ? 1024 : 2048;
    if (lamp.shadow.mapSize.x !== map) lamp.shadow.mapSize.set(map, map); // three resizes its shadow map to match
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (!touched) goTo(viewName === "top" ? topView() : playerView());
    request();
  }
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : undefined;
  ro?.observe(canvas);

  function setTurn(on: boolean) {
    turnWanted = on && !opts.reducedMotion;
    sched.setTurn(turnWanted);
    opts.onAutoTurn?.(turnWanted);
  }

  // A press that didn't drag is a tap; any press stops the slow turn (the person has taken the board).
  let touched = false;
  // (games/tap.ts, 2026-12-05 review card #14: a press the browser cancels is forgotten, so its lift is never a move.)
  const taps = createTapTracker();
  const onDown = (e: PointerEvent) => {
    taps.down(e);
    if (turnWanted) setTurn(false);
    touched = true;
  };
  const onCancel = () => taps.cancel();
  const onUp = (e: PointerEvent) => {
    if (!taps.up(e)) return;
    const sq = squareAtClient(e.clientX, e.clientY);
    if (sq) opts.onPick(sq);
  };
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onCancel);
  const lost = (e: Event) => { e.preventDefault(); opts.onContextLost(); };
  canvas.addEventListener("webglcontextlost", lost);

  const raycaster = new Raycaster();
  let current: Board3DScene = { pieces: {}, bottom: "white" };
  function squareAtClient(cx: number, cy: number): string | undefined {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return undefined;
    raycaster.setFromCamera(new Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), camera);
    const o = raycaster.ray.origin;
    const dir = raycaster.ray.direction;
    const occupied = Object.entries(current.pieces).map(([square, p]) => ({
      square, height: heightOf(p.kind), profile: profileOf(p.kind), turn: pieceTurn(p.kind, p.side, square, set.knightAngle),
    }));
    return pickSquare([o.x, o.y, o.z], [dir.x, dir.y, dir.z], occupied);
  }

  function show(s: Board3DScene) {
    const prev = current;
    current = s;
    if (s.bottom !== bottom) {
      bottom = s.bottom;
      goTo(viewName === "top" ? topView() : playerView());
    }
    // Keep the pieces that stayed; drop what changed; make what's new.
    for (const [sq, pm] of [...placed]) {
      const p = s.pieces[sq];
      if (!p || p.kind !== pm.kind || p.side !== pm.side) drop(sq);
    }
    let made: string | undefined;
    for (const [sq, p] of Object.entries(s.pieces)) {
      if (placed.has(sq)) continue;
      add(sq, p.kind, p.side);
      if (s.lastMove?.to === sq) made = sq;
    }
    // A new last move hops its piece from where it was (never under reduced motion, never on the first draw).
    const fresh = s.lastMove && (s.lastMove.from !== prev.lastMove?.from || s.lastMove.to !== prev.lastMove?.to);
    if (fresh && made && placed.has(made) && !opts.reducedMotion && Object.keys(prev.pieces).length && prev.pieces[s.lastMove!.from]) {
      const [fx, , fz] = squareCentre(s.lastMove!.from);
      const [tx, , tz] = squareCentre(made);
      hop = { square: made, from: new Vector3(fx, 0, fz), to: new Vector3(tx, 0, tz), t0: performance.now() };
      setAt(made, hop.from);
    }
    drawMarks(s);
    request();
  }

  goTo(playerView());
  resize();

  return {
    show,
    setAutoTurn: setTurn,
    autoTurning: () => turnWanted,
    view(name) {
      viewName = name;
      touched = false;
      if (turnWanted) setTurn(false);
      goTo(name === "top" ? topView() : playerView());
      request();
    },
    resize,
    screenPoint(square) {
      const r = canvas.getBoundingClientRect();
      const p = current.pieces[square];
      const [x, , z] = squareCentre(square);
      const v = new Vector3(x, p ? heightOf(p.kind) * 0.6 : 0, z).project(camera);
      return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
    },
    stats: () => ({
      pieces: placed.size, cubes, autoTurn: turnWanted, turning: sched.turning(), holds: sched.holds(), frames: sched.frames(),
      reducedMotion: opts.reducedMotion, triangles, drawCalls: lastFrame.calls, frameTriangles: lastFrame.triangles,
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
      for (const sq of [...placed.keys()]) drop(sq);
      for (const o of owned) o.dispose();
      renderer.dispose();
    },
  };
}
