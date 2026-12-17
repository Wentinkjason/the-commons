// What: a short local declaration of the part of three 0.187.0 the model viewer uses (model/viewer.ts): the renderer,
// scene, camera, two lights, the grey material, a mesh, the grid, a few math classes, and the two addons (STLLoader,
// OrbitControls). Only the members viewer.ts touches are declared.
// Why: MODEL-DOCS-SPEC decision 3 recommends no `@types/three` (it pulls six packages into the dev install, one of them
// a physics engine); the owner approved `three` alone. A wrong declaration here fails at run time, not at compile time,
// so viewer.ts keeps to plain, long-stable three API.
// How to tell it works: `npm run typecheck -w apps/web`; the browser check draws a part (e2e/models.mjs).
// What makes it stale: viewer.ts using a member not declared here (declare it, checked against
// node_modules/three/src), a three upgrade that renames one, CAD11 adding GLTFLoader.
// SPACES-SPEC G2 (2026-12-04): the chess board (games/board3d.ts) adds what it touches, each checked against
// node_modules/three/src 0.187: Vector2, Vector3.project, Color.multiplyScalar, Object3D's shadows, scale and
// userData, Group, Fog, the light's shadow camera, BoxGeometry, CylinderGeometry, MeshLambertMaterial,
// MeshBasicMaterial, Matrix4, Quaternion, InstancedMesh, Raycaster, the renderer's shadowMap and PCFShadowMap
// (PCFSoftShadowMap is removed in 0.187: three warns and uses PCF), and OrbitControls' auto-turn and polar limits.
// 2026-12-04 (render on demand, games/frame-scheduler.ts): Vector3.applyAxisAngle (the board turns its own camera now)
// and the shadow's mapSize.x (the shadow map follows the board's size, full screen included).
// 2026-12-05 (the Lamplight pieces, merged): BufferAttribute, BufferGeometry's constructor, setAttribute and setIndex,
// MeshLambertMaterial's vertexColors, Object3D.frustumCulled, Quaternion.setFromAxisAngle, InstancedMesh.getMatrixAt
// and the renderer's info.render (calls and triangles), each checked against node_modules/three/src 0.187.
// 2026-12-05 (the hex arena in 3D, arena/arena3d.ts): DataTexture and the Texture members it sets (wrapS, wrapT,
// magFilter, minFilter, generateMipmaps, needsUpdate), NearestFilter, LinearMipmapLinearFilter, RepeatWrapping, a
// material's `map`, Quaternion.multiplyQuaternions and multiply, and Vector3.applyQuaternion, each checked against
// node_modules/three/src 0.187 (DataTexture's constructor defaults: NearestFilter both ways, generateMipmaps false,
// flipY false).
// 2026-12-06 (the arena's animations, arena/arena3d.ts phase 2): Vector3 lengthSq, normalize, crossVectors and lerp;
// Quaternion premultiply and copy; Object3D.quaternion (the fight camera saved and put back round a render); Color copy,
// setHex, setRGB and lerp (a hit's flash, the effect voxels); MeshBasicMaterial's toneMapped; each checked against
// node_modules/three/src 0.187.
// 2026-12-06 (card #23 and the richer effects): AdditiveBlending and MeshBasicMaterial's blending (the glow voxels),
// PointLight (the impact flash: constructor(color, intensity, distance, decay), intensity, color), checked against 0.187.
declare module "three" {
  export const PCFShadowMap: number;
  export const AdditiveBlending: number;
  export const NearestFilter: number;
  export const LinearMipmapLinearFilter: number;
  export const RepeatWrapping: number;
  // 2026-12-17 (card #8, the boss's hazard stripes, arena/boss3d.ts): Texture.repeat, MeshBasicMaterial's map and
  // Object3D.renderOrder, and depthTest (the danger rims drawn through figures), each checked against node_modules/three/src 0.187.
  export class Texture {
    wrapS: number; wrapT: number; magFilter: number; minFilter: number;
    repeat: Vector2;
    generateMipmaps: boolean;
    needsUpdate: boolean;
    dispose(): void;
  }
  export class DataTexture extends Texture {
    constructor(data: Uint8Array | null, width: number, height: number);
  }
  export class Vector2 {
    constructor(x?: number, y?: number);
    x: number; y: number;
    set(x: number, y: number): this;
  }
  export class Vector3 {
    constructor(x?: number, y?: number, z?: number);
    x: number; y: number; z: number;
    set(x: number, y: number, z: number): this;
    copy(v: Vector3): this;
    clone(): Vector3;
    add(v: Vector3): this;
    sub(v: Vector3): this;
    multiplyScalar(s: number): this;
    length(): number;
    lerpVectors(a: Vector3, b: Vector3, t: number): this;
    applyAxisAngle(axis: Vector3, angle: number): this;
    applyQuaternion(q: Quaternion): this;
    lengthSq(): number;
    normalize(): this;
    crossVectors(a: Vector3, b: Vector3): this;
    lerp(v: Vector3, t: number): this;
    setFromSpherical(s: Spherical): this;
    project(camera: Camera): this;
    toArray(): [number, number, number];
  }
  export class Quaternion {
    constructor(x?: number, y?: number, z?: number, w?: number);
    setFromAxisAngle(axis: Vector3, angle: number): this;
    multiplyQuaternions(a: Quaternion, b: Quaternion): this;
    multiply(q: Quaternion): this;
    premultiply(q: Quaternion): this;
    copy(q: Quaternion): this;
  }
  export class Matrix4 {
    constructor();
    makeTranslation(x: number, y: number, z: number): this;
    compose(position: Vector3, quaternion: Quaternion, scale: Vector3): this;
  }
  export class Fog { constructor(color: number, near?: number, far?: number); }
  export class Spherical {
    constructor(radius?: number, phi?: number, theta?: number);
    radius: number; phi: number; theta: number;
    setFromVector3(v: Vector3): this;
    makeSafe(): this;
  }
  export class Box3 {
    constructor();
    min: Vector3; max: Vector3;
    setFromObject(o: Object3D): this;
    getSize(target: Vector3): Vector3;
    getCenter(target: Vector3): Vector3;
    isEmpty(): boolean;
  }
  export class Color {
    constructor(c?: number | string);
    multiplyScalar(s: number): this;
    copy(c: Color): this;
    setHex(hex: number): this;
    setRGB(r: number, g: number, b: number): this;
    lerp(c: Color, t: number): this;
  }
  export class Object3D {
    position: Vector3;
    quaternion: Quaternion;
    rotation: { x: number; y: number; z: number };
    scale: Vector3;
    visible: boolean;
    frustumCulled: boolean;
    renderOrder: number;
    castShadow: boolean;
    receiveShadow: boolean;
    userData: Record<string, unknown>;
    children: Object3D[];
    add(...o: Object3D[]): this;
    remove(...o: Object3D[]): this;
    updateMatrixWorld(force?: boolean): void;
  }
  export class Group extends Object3D { constructor(); }
  export class Scene extends Object3D { background: Color | null; fog: Fog | null; }
  export class Camera extends Object3D {
    up: Vector3;
    lookAt(x: number | Vector3, y?: number, z?: number): void;
  }
  export class PerspectiveCamera extends Camera {
    constructor(fov?: number, aspect?: number, near?: number, far?: number);
    fov: number; aspect: number; near: number; far: number;
    updateProjectionMatrix(): void;
  }
  export class PointLight extends Object3D {
    constructor(color?: number, intensity?: number, distance?: number, decay?: number);
    intensity: number;
    color: Color;
  }
  export class HemisphereLight extends Object3D { constructor(sky?: number, ground?: number, intensity?: number); }
  export class DirectionalLight extends Object3D {
    constructor(color?: number, intensity?: number);
    shadow: {
      mapSize: { x: number; y: number; set(w: number, h: number): void };
      camera: { left: number; right: number; top: number; bottom: number; near: number; far: number; updateProjectionMatrix(): void };
      bias: number;
    };
  }
  export class BufferAttribute {
    constructor(array: Float32Array | Uint32Array | Uint16Array, itemSize: number, normalized?: boolean);
  }
  export class BufferGeometry {
    constructor();
    setAttribute(name: string, attribute: BufferAttribute): this;
    setIndex(index: BufferAttribute | null): this;
    computeBoundingBox(): void;
    computeVertexNormals(): void;
    dispose(): void;
  }
  export class BoxGeometry extends BufferGeometry { constructor(w?: number, h?: number, d?: number); }
  export class CylinderGeometry extends BufferGeometry { constructor(radiusTop?: number, radiusBottom?: number, height?: number, radialSegments?: number); }
  export class Material {
    transparent: boolean;
    opacity: number;
    needsUpdate: boolean;
    dispose(): void;
  }
  export class MeshStandardMaterial extends Material {
    constructor(p?: { color?: number; roughness?: number; metalness?: number; flatShading?: boolean });
  }
  export class MeshLambertMaterial extends Material { constructor(p?: { color?: number; vertexColors?: boolean; map?: Texture | null }); }
  export class MeshBasicMaterial extends Material {
    constructor(p?: { color?: number; transparent?: boolean; opacity?: number; depthWrite?: boolean; toneMapped?: boolean; blending?: number; map?: Texture | null; depthTest?: boolean });
  }
  export class Mesh extends Object3D {
    constructor(g?: BufferGeometry, m?: Material);
    geometry: BufferGeometry;
    material: Material;
  }
  export class InstancedMesh extends Mesh {
    constructor(g: BufferGeometry, m: Material, count: number);
    count: number;
    instanceMatrix: { needsUpdate: boolean };
    instanceColor: { needsUpdate: boolean } | null;
    setMatrixAt(i: number, m: Matrix4): void;
    getMatrixAt(i: number, m: Matrix4): void;
    setColorAt(i: number, c: Color): void;
    computeBoundingSphere(): void;
    dispose(): this;
  }
  export class Raycaster {
    constructor();
    ray: { origin: Vector3; direction: Vector3 };
    setFromCamera(coords: Vector2, camera: Camera): void;
  }
  export class GridHelper extends Object3D {
    constructor(size?: number, divisions?: number, color1?: number, color2?: number);
    geometry: BufferGeometry;
    material: Material;
    dispose(): void;
  }
  export class WebGLRenderer {
    constructor(p?: { canvas?: HTMLCanvasElement; antialias?: boolean; powerPreference?: string; alpha?: boolean; failIfMajorPerformanceCaveat?: boolean });
    domElement: HTMLCanvasElement;
    shadowMap: { enabled: boolean; type: number };
    info: { render: { calls: number; triangles: number } };
    setPixelRatio(r: number): void;
    setSize(w: number, h: number, updateStyle?: boolean): void;
    setClearColor(c: number, alpha?: number): void;
    render(scene: Scene, camera: Camera): void;
    dispose(): void;
    forceContextLoss(): void;
  }
}

declare module "three/examples/jsm/loaders/STLLoader.js" {
  import type { BufferGeometry } from "three";
  export class STLLoader {
    constructor();
    parse(data: ArrayBuffer | string): BufferGeometry;
  }
}

declare module "three/examples/jsm/controls/OrbitControls.js" {
  import type { Camera, Vector3 } from "three";
  export class OrbitControls {
    constructor(camera: Camera, dom?: HTMLElement);
    target: Vector3;
    enableDamping: boolean;
    dampingFactor: number;
    enablePan: boolean;
    screenSpacePanning: boolean;
    minDistance: number;
    maxDistance: number;
    minPolarAngle: number;
    maxPolarAngle: number;
    autoRotate: boolean;
    autoRotateSpeed: number;
    update(): boolean;
    addEventListener(type: "change" | "start" | "end", fn: () => void): void;
    removeEventListener(type: "change" | "start" | "end", fn: () => void): void;
    dispose(): void;
  }
}
