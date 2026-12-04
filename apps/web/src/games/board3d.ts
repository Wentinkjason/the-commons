// What: SPACES-SPEC G2, the 3D chess board (the owner's approved look, TG 37052 "dead sexy, especially if you can rotate
// it"): the voxel pieces of chess3d.html on wood squares (#c9a27e / #8a6d55) on a navy frame and a dark table, under a
// warm lamp with soft shadows. Loaded by import() only on a match page in 3D, so three 0.187.0 (the copy the model viewer
// already uses; never a CDN) stays out of the shell's first load. One InstancedMesh per piece on the board (its cubes
// from games/voxels.ts, one shared cube and material), one for the 64 squares. Orbit to turn (OrbitControls), pinch or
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
// What makes it stale: three upgrades (model/three.d.ts lists what this touches), an earnable set (PIECE_SETS: data),
// G4's live clocks (nothing here), a camera the owner prefers.
import {
  BoxGeometry, Color, CylinderGeometry, DirectionalLight, Fog, Group, HemisphereLight, InstancedMesh, Matrix4, Mesh,
  MeshBasicMaterial, MeshLambertMaterial, PCFShadowMap, PerspectiveCamera, Quaternion, Raycaster, Scene, Vector2, Vector3,
  WebGLRenderer, type Material,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { BOARD_COLOURS, type PieceKind, type PieceSet, type Side } from "./pieces";
import { buildVoxels, hash01, pieceHeight, type Voxel } from "./voxels";
import { FILES, SQ, pickSquare, squareCentre } from "./board-math";
import type { Position } from "./chess-view";
import { createFrameScheduler, type Hold } from "./frame-scheduler";
import { watchHolds } from "./board-holds";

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
  set: PieceSet;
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
  stats(): { pieces: number; cubes: number; autoTurn: boolean; turning: boolean; holds: Hold[]; frames: number; reducedMotion: boolean };
  dispose(): void;
}

const ACCENT = 0xf2a541;
const PINK = 0xef6f8c;
const CYAN = 0x6cc7e0;
const CREAM = 0xf3e9d2;
const NAVY = 0x14183a;
const HOP_MS = 520;
const TAP_PX = 6;
const TAP_MS = 650;
/** The slow turn: OrbitControls' autoRotateSpeed 0.6 as it was (2 pi / 60 x 0.6 radians a second, about 3.6 degrees). */
const TURN_RAD_PER_S = ((2 * Math.PI) / 60) * 0.6;
const UP = new Vector3(0, 1, 0);

interface PieceMesh { mesh: InstancedMesh; kind: PieceKind; side: Side }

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
  const solid = own(new MeshLambertMaterial());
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
  const voxelCache = new Map<PieceKind, Voxel[]>();
  const voxelsOf = (k: PieceKind) => voxelCache.get(k) ?? (voxelCache.set(k, buildVoxels(k, opts.set)), voxelCache.get(k)!);
  const meshes = new Map<string, PieceMesh>();
  let cubes = 0;

  function makePiece(kind: PieceKind, side: Side): InstancedMesh {
    const vs = voxelsOf(kind);
    const mesh = new InstancedMesh(cube, solid, vs.length);
    const { body, accent } = opts.set.solid[side];
    vs.forEach((v, i) => {
      mesh.setMatrixAt(i, m4.makeTranslation(v.x, v.y, v.z));
      mesh.setColorAt(i, new Color(v.accent ? accent : body).multiplyScalar(v.shade));
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    cubes += vs.length;
    return mesh;
  }
  function place(pm: PieceMesh, square: string) {
    const [x, , z] = squareCentre(square);
    pm.mesh.position.set(x, 0, z);
    // The knight's head is a flat profile facing left: turn it to face the board's middle, so both players see it
    // side on (chess3d.html faceIn).
    pm.mesh.rotation.y = pm.kind === "N" && "abcd".includes(square[0]) ? Math.PI : 0;
  }
  function drop(square: string) {
    const pm = meshes.get(square);
    if (!pm) return;
    scene.remove(pm.mesh);
    cubes -= pm.mesh.count;
    pm.mesh.dispose();
    meshes.delete(square);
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
  let hop: { pm: PieceMesh; from: Vector3; to: Vector3; t0: number } | undefined;
  /** The slow turn is wanted (never under reduced motion; the first touch, FROM ABOVE or SLOW TURN stop it). */
  let turnWanted = !opts.reducedMotion;
  /** True inside a frame: the camera's "change" there is this frame's own, not a reason for another. */
  let drawing = false;
  const offset = new Vector3();
  const sched = createFrameScheduler({
    clock: { request: (cb) => requestAnimationFrame(cb), cancel: (id) => cancelAnimationFrame(id) },
    draw({ now, turn }) {
      let more = false;
      if (hop) {
        // max(0): a frame's time can be a hair before the performance.now() the hop started at.
        const k = Math.min(1, Math.max(0, (now - hop.t0) / HOP_MS));
        const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        hop.pm.mesh.position.lerpVectors(hop.from, hop.to, e);
        hop.pm.mesh.position.y = Math.sin(Math.PI * k) * 12;
        if (k >= 1) { hop.pm.mesh.position.copy(hop.to); hop = undefined; } else more = true;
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
  let down: { x: number; y: number; t: number; id: number } | undefined;
  const onDown = (e: PointerEvent) => {
    down = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
    if (turnWanted) setTurn(false);
    touched = true;
  };
  const onUp = (e: PointerEvent) => {
    const d0 = down;
    down = undefined;
    if (!d0 || d0.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - d0.x, e.clientY - d0.y) > TAP_PX || performance.now() - d0.t > TAP_MS) return;
    const sq = squareAtClient(e.clientX, e.clientY);
    if (sq) opts.onPick(sq);
  };
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointerup", onUp);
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
    const occupied = Object.entries(current.pieces).map(([square, p]) => ({ square, height: pieceHeight(p.kind, opts.set) }));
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
    for (const [sq, pm] of [...meshes]) {
      const p = s.pieces[sq];
      if (!p || p.kind !== pm.kind || p.side !== pm.side) drop(sq);
    }
    let made: { sq: string; pm: PieceMesh } | undefined;
    for (const [sq, p] of Object.entries(s.pieces)) {
      if (meshes.has(sq)) continue;
      const pm: PieceMesh = { mesh: makePiece(p.kind, p.side), kind: p.kind, side: p.side };
      place(pm, sq);
      scene.add(pm.mesh);
      meshes.set(sq, pm);
      if (s.lastMove?.to === sq) made = { sq, pm };
    }
    // A new last move hops its piece from where it was (never under reduced motion, never on the first draw).
    const fresh = s.lastMove && (s.lastMove.from !== prev.lastMove?.from || s.lastMove.to !== prev.lastMove?.to);
    if (fresh && made && !opts.reducedMotion && Object.keys(prev.pieces).length && prev.pieces[s.lastMove!.from]) {
      const [fx, , fz] = squareCentre(s.lastMove!.from);
      const to = made.pm.mesh.position.clone();
      hop = { pm: made.pm, from: new Vector3(fx, 0, fz), to, t0: performance.now() };
      made.pm.mesh.position.set(fx, 0, fz);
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
      const v = new Vector3(x, p ? pieceHeight(p.kind, opts.set) * 0.6 : 0, z).project(camera);
      return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
    },
    stats: () => ({
      pieces: meshes.size, cubes, autoTurn: turnWanted, turning: sched.turning(), holds: sched.holds(), frames: sched.frames(),
      reducedMotion: opts.reducedMotion,
    }),
    dispose() {
      sched.dispose();
      stopHolds();
      ro?.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("webglcontextlost", lost);
      controls.removeEventListener("change", onChange);
      controls.dispose();
      for (const sq of [...meshes.keys()]) drop(sq);
      for (const o of owned) o.dispose();
      renderer.dispose();
    },
  };
}
