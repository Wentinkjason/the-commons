// What: the model page's 3D view (MODEL-DOCS-SPEC CAD1d "The viewer"), loaded by import() only on a model page, so
// three 0.187.0 (core, STLLoader, OrbitControls) is in its own chunk and never in the app's first one. One WebGLRenderer
// per page (low-power, pixel ratio at most 2), drawing on demand only (a camera move, a new mesh, a resize: never a
// loop); a neutral grey MeshStandardMaterial, a hemisphere and a directional light, and a 10 mm grid under the part
// whose size the page says in text. An STL is turned -90 degrees about X so a Z-up part stands upright in three's Y-up
// scene. Views FIT, FRONT, TOP, RIGHT and ISO; arrow keys turn by 15 degrees, + and - zoom (the page calls turn() and
// zoom()). Under reduced motion: no damping and views jump; otherwise a 300 ms camera move. A lost WebGL context is
// reported to the page (`The 3D view stopped. TAP TO DRAW AGAIN`). dispose() frees everything.
// Why: the owner's ask is to watch a part being made; the page draws the bytes the walker rebuilt (model/rules.ts
// prepareForDraw runs first: nothing unwalked reaches STLLoader) and keeps the person's camera when a new build swaps in.
// How to tell it works: e2e/models.mjs (draws in both tabs, camera kept across a build, reduced motion reported by
// motion(), WebGL off shows the fallback); model/chunks.test.ts (no three in the main chunk, no eval, new Function or
// WebAssembly in this one). What makes it stale: CAD11 (GLTFLoader and the file's base colour), CAD5 (pins by
// raycast), CAD7 (a maker's camera).
import {
  Box3, DirectionalLight, GridHelper, HemisphereLight, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Spherical,
  Vector3, WebGLRenderer, type BufferGeometry,
} from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export type ViewName = "fit" | "front" | "top" | "right" | "iso";
export interface ViewerOptions {
  reducedMotion: boolean;
  /** The browser dropped the WebGL context: the page shows TAP TO DRAW AGAIN and makes a new viewer. */
  onContextLost: () => void;
}
export interface ShowResult {
  /** The grid's side in millimetres (10 mm squares). */
  gridMm: number;
}
export interface ModelViewer {
  /** Draw the walker's rebuilt STL; `keepCamera` keeps the person's camera (a new build swapping in). */
  show(stl: Uint8Array, opts?: { keepCamera?: boolean }): ShowResult;
  /** Dim the mesh on screen (a failed or missing build is shown over it). */
  dim(on: boolean): void;
  /** Take the mesh away (a removed build: nothing of it stays drawn). */
  clear(): void;
  view(name: ViewName): void;
  /** Turn the camera about the part: `dx` around the vertical, `dy` up and down, in degrees. */
  turn(dxDeg: number, dyDeg: number): void;
  /** Move the camera closer (< 1) or further (> 1). */
  zoom(factor: number): void;
  resize(): void;
  /** For the browser check: where the camera is and looks. */
  camera(): { position: number[]; target: number[] };
  /** For the browser check: damping on or off, and how many animated camera moves have run. */
  motion(): { damping: boolean; tweens: number };
  dispose(): void;
}

const GREY = 0x9aa0a6;
const TWEEN_MS = 300;

export function createViewer(canvas: HTMLCanvasElement, opts: ViewerOptions): ModelViewer {
  // Throws when WebGL can't start; the page shows `This device can't draw 3D here.`
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power", alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  const scene = new Scene();
  scene.background = null;
  const camera = new PerspectiveCamera(40, 4 / 3, 0.1, 100_000);
  camera.position.set(80, 60, 80);
  scene.add(new HemisphereLight(0xffffff, 0x444455, 1.6));
  const sun = new DirectionalLight(0xffffff, 1.8);
  sun.position.set(1, 2, 1.5);
  scene.add(sun);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = !opts.reducedMotion;
  controls.dampingFactor = 0.12;
  controls.screenSpacePanning = true;
  const material = new MeshStandardMaterial({ color: GREY, roughness: 0.6, metalness: 0.1 });
  let mesh: Mesh | undefined;
  let grid: GridHelper | undefined;
  let radius = 50;
  let frame = 0;
  let tweenFrame = 0;
  let tweens = 0;
  let disposed = false;
  const loader = new STLLoader();

  const draw = () => {
    frame = 0;
    if (disposed) return;
    const moving = controls.enableDamping ? controls.update() : false;
    renderer.render(scene, camera);
    if (moving) request();
  };
  const request = () => { if (!frame && !disposed) frame = requestAnimationFrame(draw); };
  controls.addEventListener("change", request);

  const lost = (e: Event) => { e.preventDefault(); opts.onContextLost(); };
  canvas.addEventListener("webglcontextlost", lost);

  function resize() {
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    request();
  }
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : undefined;
  ro?.observe(canvas);

  /** Where the camera goes for a view, looking at the part's middle. */
  function placeFor(name: ViewName): { pos: Vector3; target: Vector3 } {
    const target = new Vector3(0, mesh ? centerY : 0, 0);
    const d = (radius / Math.sin(((camera.fov / 2) * Math.PI) / 180)) * 1.15;
    const dir = name === "front" ? new Vector3(0, 0, 1)
      : name === "top" ? new Vector3(0, 1, 0.0001)
        : name === "right" ? new Vector3(1, 0, 0)
          : name === "iso" ? new Vector3(1, 0.8, 1)
            : (() => { const v = camera.position.clone().sub(controls.target); return v.length() > 0 ? v : new Vector3(1, 0.8, 1); })();
    const len = dir.length();
    return { pos: target.clone().add(dir.multiplyScalar(d / len)), target };
  }
  let centerY = 0;

  function moveTo(pos: Vector3, target: Vector3) {
    cancelAnimationFrame(tweenFrame);
    if (opts.reducedMotion) {
      camera.position.copy(pos);
      controls.target.copy(target);
      controls.update();
      request();
      return;
    }
    tweens++;
    const p0 = camera.position.clone();
    const t0 = controls.target.clone();
    const start = performance.now();
    const step = () => {
      if (disposed) return;
      const k = Math.min(1, (performance.now() - start) / TWEEN_MS);
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      camera.position.lerpVectors(p0, pos, e);
      controls.target.lerpVectors(t0, target, e);
      controls.update();
      request();
      if (k < 1) tweenFrame = requestAnimationFrame(step);
    };
    tweenFrame = requestAnimationFrame(step);
  }

  function show(stl: Uint8Array, o: { keepCamera?: boolean } = {}): ShowResult {
    const buf = stl.buffer.slice(stl.byteOffset, stl.byteOffset + stl.byteLength) as ArrayBuffer;
    const geometry: BufferGeometry = loader.parse(buf);
    const next = new Mesh(geometry, material);
    next.rotation.x = -Math.PI / 2; // STL is Z-up; three is Y-up
    next.updateMatrixWorld(true);
    const box = new Box3().setFromObject(next);
    const size = box.getSize(new Vector3());
    const center = box.getCenter(new Vector3());
    // The part sits on the grid, centred over it.
    next.position.set(-center.x, -box.min.y, -center.z);
    next.updateMatrixWorld(true);
    if (mesh) { scene.remove(mesh); mesh.geometry.dispose(); }
    mesh = next;
    scene.add(mesh);
    radius = Math.max(1, size.length() / 2);
    centerY = size.y / 2;
    const gridMm = Math.max(20, Math.ceil((Math.max(size.x, size.z) * 1.5) / 10) * 10);
    if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); }
    grid = new GridHelper(gridMm, gridMm / 10, 0x6b7280, 0x3a3f4a);
    scene.add(grid);
    controls.minDistance = radius * 0.2;
    controls.maxDistance = radius * 40;
    camera.near = Math.max(0.01, radius / 100);
    camera.far = radius * 200;
    camera.updateProjectionMatrix();
    if (!o.keepCamera) {
      const { pos, target } = placeFor("iso");
      camera.position.copy(pos);
      controls.target.copy(target);
      controls.update();
    }
    resize();
    return { gridMm };
  }

  return {
    show,
    dim(on) {
      material.transparent = on;
      material.opacity = on ? 0.3 : 1;
      material.needsUpdate = true;
      request();
    },
    clear() {
      if (mesh) { scene.remove(mesh); mesh.geometry.dispose(); mesh = undefined; }
      request();
    },
    view(name) {
      const { pos, target } = placeFor(name);
      moveTo(pos, target);
    },
    turn(dxDeg, dyDeg) {
      const offset = camera.position.clone().sub(controls.target);
      const s = new Spherical().setFromVector3(offset);
      s.theta += (dxDeg * Math.PI) / 180;
      s.phi = Math.min(Math.PI - 0.01, Math.max(0.01, s.phi + (dyDeg * Math.PI) / 180));
      offset.setFromSpherical(s);
      camera.position.copy(controls.target).add(offset);
      controls.update();
      request();
    },
    zoom(factor) {
      const offset = camera.position.clone().sub(controls.target).multiplyScalar(factor);
      const len = Math.min(controls.maxDistance, Math.max(controls.minDistance, offset.length()));
      offset.multiplyScalar(len / Math.max(1e-6, offset.length()));
      camera.position.copy(controls.target).add(offset);
      controls.update();
      request();
    },
    resize,
    camera: () => ({ position: camera.position.toArray(), target: controls.target.toArray() }),
    motion: () => ({ damping: controls.enableDamping, tweens }),
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      cancelAnimationFrame(tweenFrame);
      ro?.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      controls.removeEventListener("change", request);
      controls.dispose();
      if (mesh) { scene.remove(mesh); mesh.geometry.dispose(); }
      if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); }
      material.dispose();
      renderer.dispose();
    },
  };
}
