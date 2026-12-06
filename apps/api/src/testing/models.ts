// What: test helpers for MODEL-DOCS-SPEC CAD1c (test-only; excluded from the tsc build with the rest of src/testing): an
// app with models on and its own ModelsRuntime, a room with an owner, a member, a guest-less stranger and a full-scope
// agent, a model created through the API, binary STLs (the CAD1b bracket fixture and small hand-made ones), and the two
// calls a build takes (POST /docs/:id/builds, then PUT the file).
// Why: builds, files, privacy, source-state and headers tests all need the same world; one place keeps them honest.
// How to tell it works: the model tests that use it pass.
// What makes it stale: a change to the build protocol (CAD11's second file, CAD2's claim), people.ts's helpers.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SESSION_COOKIE, type CreatedAgentKey, type Doc, type PostBuildResponse } from "@commons/shared";
import { buildApp, type BuildAppOptions } from "../app.js";
import type { Db } from "../db/index.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { ModelsRuntime, type ModelsRuntimeOptions } from "../models/runtime.js";
import { person, roomWith, type Person } from "./people.js";

export type App = ReturnType<typeof buildApp>;

/** The research's CadQuery bracket, CAD1b's fixture (3,840 triangles; 60 x 40 x 34 mm, as CAD1b measured it). */
export const BRACKET = new Uint8Array(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../../packages/shared/test/fixtures/model/bracket_t0.1.stl")));

export const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** A binary STL of these triangles (9 numbers each), with `header`, a normal and an attribute word planted as given. */
export function stl(tris: number[][], opts: { header?: string; normal?: number[]; attr?: number } = {}): Uint8Array {
  const out = new Uint8Array(84 + 50 * tris.length);
  const dv = new DataView(out.buffer);
  if (opts.header) out.set(new TextEncoder().encode(opts.header).subarray(0, 80), 0);
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => {
    const rec = 84 + 50 * i;
    (opts.normal ?? [0, 0, 0]).forEach((f, k) => dv.setFloat32(rec + 4 * k, f, true));
    t.forEach((f, k) => dv.setFloat32(rec + 12 + 4 * k, f, true));
    dv.setUint16(rec + 48, opts.attr ?? 0, true);
  });
  return out;
}

/** One small triangle. */
export const TRI = stl([[0, 0, 0, 10, 0, 0, 0, 10, 0]]);

/** A box's 12 triangles, two a face. */
function boxTris(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number[][] {
  const p = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  return faces.flatMap(([a, b, c, d]) => [[...p[a], ...p[b], ...p[c]], [...p[a], ...p[c], ...p[d]]]);
}

/**
 * 2026-12-05 (models on the MCP door): a 16 x 16 sprite, '#' a voxel, rows from the top: a full border (so the part is
 * the whole 16 x 16), two eyes, a nose and a smile. 84 voxels.
 */
export const SPRITE_16: readonly string[] = [
  "################",
  "#..............#",
  "#..##......##..#",
  "#..##......##..#",
  "#..............#",
  "#......##......#",
  "#......##......#",
  "#..............#",
  "#.#..........#.#",
  "#..#........#..#",
  "#...########...#",
  "#..............#",
  "#..............#",
  "#..............#",
  "#..............#",
  "################",
];

/** A sprite as a binary STL: each '#' a cube `mm` on a side (12 triangles each), Z up, one layer high. */
export function voxelStl(rows: readonly string[] = SPRITE_16, mm = 2): Uint8Array {
  const tris: number[][] = [];
  rows.forEach((row, r) => [...row].forEach((ch, c) => {
    if (ch === "#") tris.push(...boxTris(c * mm, (rows.length - 1 - r) * mm, 0, (c + 1) * mm, (rows.length - r) * mm, mm));
  }));
  return stl(tris);
}

export interface ModelWorld {
  app: App;
  rt: ModelsRuntime;
  /** The room's owner, a member, a person outside the room. */
  o: Person; m: Person; s: Person;
  roomId: string;
  /** A full-scope agent in the room, owned by the owner. */
  agentId: string; key: string;
}

let bots = 0;

export async function modelWorld(
  db: Db, opts: { runtime?: ModelsRuntimeOptions; app?: Partial<BuildAppOptions>; beforeReady?: (app: App) => void } = {},
): Promise<ModelWorld> {
  // No sweep timer in tests (they call app.modelSweeper.runOnce()).
  const rt = new ModelsRuntime({ ...opts.runtime, limits: { sweepEveryMs: 0, ...opts.runtime?.limits } });
  const app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, models: { enabled: true, runtime: rt }, ...opts.app });
  opts.beforeReady?.(app);
  await app.ready();
  const o = await person(app);
  const m = await person(app);
  const s = await person(app);
  const roomId = await roomWith(o, [m]);
  const made = (await o.req("POST", "agents", { name: `Model Maker ${++bots}` })).json() as CreatedAgentKey;
  const added = await o.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id });
  if (added.statusCode !== 201) throw new Error(`add agent failed: ${added.body}`);
  const scope = await o.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope: "full" });
  if (scope.statusCode !== 200) throw new Error(`scope failed: ${scope.body}`);
  return { app, rt, o, m, s, roomId, agentId: made.agent.id, key: made.key };
}

/** A caller: a person, or an agent's key. */
export type Who = Person | { key: string };

export function call(app: App, who: Who | null, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD", url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const auth = who && "key" in who ? { authorization: `Bearer ${who.key}` } : {};
  return app.inject({
    method, url: url.startsWith("/") ? url : `/api/v1/${url}`,
    headers: { "x-commons": "1", ...auth, ...headers },
    ...(who && "sid" in who ? { cookies: { [SESSION_COOKIE]: who.sid } } : {}),
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

/** POST /rooms/:id/docs a model; its Doc. */
export async function makeModel(w: ModelWorld, who: Who = w.o, body: Record<string, unknown> = {}): Promise<Doc> {
  const res = await call(w.app, who, "POST", `rooms/${w.roomId}/docs`, { kind: "model", title: "Bracket", lang: "cadquery", ...body });
  if (res.statusCode !== 201) throw new Error(`model create failed: ${res.statusCode} ${res.body}`);
  return res.json() as Doc;
}

/** The PUT of a build's file as octet-stream (headers override; the body as given). */
export function putFile(app: App, who: Who, buildId: string, bytes: Uint8Array, headers: Record<string, string> = {}, format = "stl") {
  const auth = "key" in who ? { authorization: `Bearer ${who.key}` } : {};
  return app.inject({
    method: "PUT", url: `/api/v1/model-builds/${buildId}/files/${format}`,
    headers: { "x-commons": "1", "content-type": "application/octet-stream", ...auth, ...headers },
    ...("sid" in who ? { cookies: { [SESSION_COOKIE]: who.sid } } : {}),
    payload: Buffer.from(bytes),
  });
}

/** POST a build declaring `bytes` as its STL (with the doc's current text as its source unless told otherwise). */
export async function startBuild(
  w: ModelWorld, who: Who, doc: { id: string }, bytes: Uint8Array, body: Record<string, unknown> = {},
): Promise<PostBuildResponse> {
  let src: Record<string, unknown> = {};
  if (!("source" in body)) {
    const cur = (await call(w.app, who, "GET", `docs/${doc.id}`)).json() as Doc;
    src = { source: cur.text, sourceVersion: cur.version };
  }
  const res = await call(w.app, who, "POST", `docs/${doc.id}/builds`, {
    ...src, files: [{ format: "stl", size: bytes.length, sha256: sha256(bytes) }], ...body,
  });
  if (res.statusCode !== 201) throw new Error(`build start failed: ${res.statusCode} ${res.body}`);
  return res.json() as PostBuildResponse;
}

/** A build through ready: start, then PUT the file; the PUT's answer. */
export async function fullBuild(w: ModelWorld, who: Who, doc: { id: string }, bytes: Uint8Array = TRI, body: Record<string, unknown> = {}) {
  const started = await startBuild(w, who, doc, bytes, body);
  const put = await putFile(w.app, who, started.build.id, bytes);
  if (put.statusCode !== 200) throw new Error(`file put failed: ${put.statusCode} ${put.body}`);
  return { started, put: put.json() as { format: string; state: string; build?: import("@commons/shared").BuildView } };
}
