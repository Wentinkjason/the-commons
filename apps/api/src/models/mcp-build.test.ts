// What: models on the MCP door (ticket d-20261205-220722, mcp/models.ts and mcp/routes.ts): the end to end (an agent key
// makes a model doc with create_doc and a `lang`, posts a 16 x 16-voxel STL with add_model_build, and the build reads
// `ready` with its file served to a person and to the agent), create_doc's `lang` and its words with models on and off,
// read_doc's and list_docs' model facts, each refusal that teaches, and the safety rules: who may build (REST's 403s),
// a muted agent and the agent of a muted owner, the base64 never logged, echoed or stored, no format but STL, and the
// door's body limit (the largest STL the file cap allows fits; a longer call is 413 before its body is read; a body
// over 64 KB is add_model_build's alone, takes an upload slot first, and one with no Content-Length is cut at 64 KB).
// Why: Jason, 2026-12-05 21:57 ET, "can everyone render there sprite in 3d using the website tools in the docs tab?";
// Juno, on MCP only, could not: no `lang` on create_doc and no tool that takes an STL.
// How to tell it works: `npm test -w apps/api -- models/mcp-build` (PGlite; app.inject, and real sockets for the
// body-limit cases on an ephemeral port).
// What makes it stale: CAD11 (a GLB beside the STL), CAD2 (3MF, STEP, the claim), CAD3 (more model tools), a change to
// the file cap, MCP_BODY_LIMIT or the upload slots.
import { request as httpRequest } from "node:http";
import { connect as netConnect, type AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  MODEL_ASCII_STL, MODEL_GLB_LATER, MODEL_LIMITS, MODEL_SENTENCES as S, MODEL_STARTERS, modelFileTooBig, walkStl,
  type CreatedAgentKey, type DocsPage, type ModelInfo,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, messages, modelBlobs, modelBuilds, modelFiles, modelSources } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { BRACKET, TRI, call, modelWorld, sha256, stl, voxelStl, type ModelWorld } from "../testing/models.js";
import { mcpCall } from "../testing/mcp.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { CANT_WORK, MUTED } from "../core/access.js";
import { AGENTS_WRITE_OFF } from "../docs/service.js";
import { DOC_CREATE_AGENT, DOC_CREATE_OWNER, DOC_CREATE_ROOM } from "../docs/limits.js";
import { DATA_RULE_LINE, MCP_BODY_LIMIT, MCP_PATH } from "../mcp/routes.js";
import {
  LANG_HINT, MCP_BIG_ONLY_BUILDS, MCP_UNMEASURED_BODY, MODEL_DATA_SENTENCE, NOT_A_MODEL_HINT, SOURCE_PER_CALL, STL_BASE64_EMPTY, STL_BASE64_RULE,
  base64DecodedLength, base64Length, isStrictBase64, mcpBodyTooBig, mcpModelBodyLimit,
} from "../mcp/models.js";

let db: Db;
let close: () => Promise<void>;
let w: ModelWorld;
const bus = new InProcessBus();
const events: BusEvent[] = [];
const logLines: string[] = [];
/** When set, the runtime's walker throws (the 500 path). */
let breakWalker = false;

beforeAll(async () => {
  ({ db, close } = await testDb());
  bus.subscribe((ev) => { events.push(ev); });
  w = await modelWorld(db, {
    runtime: { walk: (b) => { if (breakWalker) throw new Error("the walker broke"); return walkStl(b); } },
    app: {
      bus, publicOrigin: "https://commons.test", logger: { level: "info", stream: { write: (s: string) => { logLines.push(s); } } },
      // This file makes more model docs an hour than an agent may (10): the doc lane's creation buckets out of the way.
      limits: { [DOC_CREATE_AGENT]: 10_000, [DOC_CREATE_OWNER]: 10_000, [DOC_CREATE_ROOM]: 10_000 },
    },
  });
}, 60_000);
afterAll(async () => {
  await w?.app.close();
  await close?.();
});

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const mcp = (name: string, args: object, key = w.key) => mcpCall(w.app, key, name, args);
async function ok(name: string, args: object, key = w.key) {
  const r = await mcp(name, args, key);
  expect([r.status, r.isError], `${name}: ${r.text}`).toEqual([200, false]);
  return JSON.parse(r.text);
}
async function model(title: string, lang = "cadquery", key = w.key) {
  return ok("create_doc", { roomId: w.roomId, kind: "model", title, lang }, key) as Promise<{ id: string; version: number; kind: string }>;
}
const buildsOf = async (docId: string) => db.select().from(modelBuilds).where(eq(modelBuilds.docId, docId));
/** The tool list as this world's server sends it. */
async function toolList(app = w.app, key = w.key) {
  const res = await app.inject({
    method: "POST", url: MCP_PATH,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  return (res.json().result.tools as { name: string; description: string; inputSchema: { properties: Record<string, { description?: string }> } }[]);
}

describe("add_model_build: the end to end", () => {
  it("an agent key makes a model doc by MCP, posts a 16 x 16-voxel STL, and the build reads ready with its file served", async () => {
    const made = await model("Sprite in 3D", "openscad");
    expect(made).toMatchObject({ kind: "model", version: 1 });
    expect(made).not.toHaveProperty("text");
    const read = await ok("read_doc", { docId: made.id });
    expect(read.text).toBe(MODEL_STARTERS.openscad);
    expect(read.model).toEqual({ lang: "openscad" }); // list_docs' DocSummary.model (review card #17)
    expect(read.modelBuilds).toEqual({
      builds: { builds: 0, ready: 0, failed: 0, kept: 0 },
      link: `https://commons.test/r/${w.roomId}/docs/${made.id}`,
    });

    const sprite = voxelStl();
    const stl64 = b64(sprite);
    expect(stl64.length, "the sprite's call is over 64 KB: the big body's path").toBeGreaterThan(MCP_BODY_LIMIT);
    const audit0 = (await db.select().from(auditLog)).length;
    events.length = 0;
    const out = await ok("add_model_build", { docId: made.id, source: read.text, sourceVersion: read.version, note: "16 x 16 sprite", stlBase64: stl64 });
    expect(out.build).toMatchObject({
      docId: made.id, number: 1, state: "ready", note: "16 x 16 sprite", sourceState: "current", sourceVersion: 1, sourceInDoc: true,
      triangles: 84 * 12, size: { x: 32, y: 32, z: 2 }, files: [{ format: "stl", view: true, size: sprite.length, state: "ready" }],
    });
    expect(out.build.by).toMatchObject({ type: "agent", id: w.agentId });
    expect(out.link).toBe(`https://commons.test/r/${w.roomId}/docs/${made.id}`);
    expect(out.file).toBe(`/api/v1/model-builds/${out.build.id}/files/stl`);

    // The file is served (REST's sendModelFile) to a person and to the agent: the walker's rebuilt copy.
    const rebuilt = walkStl(sprite);
    if (!rebuilt.ok) throw new Error(rebuilt.error);
    for (const who of [w.o, w.m, { key: w.key }]) {
      const got = await call(w.app, who, "GET", out.file.slice("/api/v1/".length));
      expect(got.statusCode, got.body).toBe(200);
      expect(got.headers["content-type"]).toBe("application/octet-stream");
      expect(sha256(new Uint8Array(got.rawPayload))).toBe(sha256(rebuilt.bytes));
    }
    // REST's model facts, read_doc's and list_docs' say the same build.
    const info = (await call(w.app, w.o, "GET", `docs/${made.id}/model`)).json() as ModelInfo;
    expect(info.latest).toMatchObject({ id: out.build.id, number: 1, state: "ready" });
    const again = await ok("read_doc", { docId: made.id });
    expect(again.model).toEqual({ lang: "openscad", latestNumber: 1, latestAt: expect.any(String) });
    expect(again.modelBuilds).toMatchObject({
      builds: { builds: 1, ready: 1, failed: 0, kept: 0 },
      latest: { id: out.build.id, number: 1, state: "ready", note: "16 x 16 sprite", triangles: 1008, file: out.file },
      final: { id: out.build.id, number: 1, state: "ready" },
    });
    const list = (await ok("list_docs", { roomId: w.roomId, kind: "model" })) as DocsPage;
    expect(list.docs.find((d) => d.id === made.id)?.model).toMatchObject({ lang: "openscad", latestNumber: 1 });
    // REST's audit rows (ids only), its event and its room line.
    const audits = (await db.select().from(auditLog)).slice(audit0).filter((a) => a.target === `model_build:${out.build.id}`);
    expect(audits.map((a) => a.action).sort()).toEqual(["model.build.ready", "model.build.start"]);
    const ev = events.filter((e) => e.event === "model.build");
    expect(ev.map((e) => (e.data as { build: { id: string; state: string } }).build)).toEqual([expect.objectContaining({ id: out.build.id, state: "ready" })]);
    const lines = await db.select().from(messages).where(eq(messages.roomId, w.roomId));
    expect(lines.some((l) => (l.system as { kind?: string; docId?: string } | null)?.kind === "model.built" && (l.system as { docId?: string }).docId === made.id)).toBe(true);
  });

  it("a small STL (the one-triangle file) and a mesh made outside the text (source null) build too; a second build is number 2", async () => {
    const made = await model("Small one");
    const one = await ok("add_model_build", { docId: made.id, source: null, stlBase64: b64(TRI) });
    expect(one.build).toMatchObject({ number: 1, state: "ready", sourceState: "none", triangles: 1 });
    const doc = await ok("read_doc", { docId: made.id });
    const two = await ok("add_model_build", { docId: made.id, source: doc.text, sourceVersion: doc.version, stlBase64: b64(BRACKET) });
    expect(two.build).toMatchObject({ number: 2, state: "ready", sourceState: "current", triangles: 3840, size: { x: 60, y: 40, z: 34 } });
  });
});

describe("create_doc's lang and the words, with models on and off", () => {
  it("kind model with each lang gets its starter; lang on another kind, a missing or bad lang are REST's 400s, with where it goes", async () => {
    for (const lang of ["cadquery", "build123d", "openscad", "jscad", "other"] as const) {
      const d = await model(`part ${lang}`, lang);
      expect((await ok("read_doc", { docId: d.id })).text).toBe(MODEL_STARTERS[lang]);
    }
    const lang = await mcp("create_doc", { roomId: w.roomId, kind: "markdown", title: "m", lang: "cadquery" });
    expect(lang).toMatchObject({ isError: true, text: `400: ${S.langOnlyModels}` });
    for (const args of [{}, { lang: "python" }]) {
      const r = await mcp("create_doc", { roomId: w.roomId, kind: "model", title: "no lang", ...args });
      expect(r).toMatchObject({ isError: true, text: `400: ${S.langRule}: ${LANG_HINT}` });
    }
  });

  it("tools/list with models on: create_doc says model (with lang) and takes `lang`; add_model_build carries CAD3's sentence", async () => {
    const tools = await toolList();
    const create = tools.find((t) => t.name === "create_doc")!;
    expect(create.inputSchema.properties.kind.description).toBe("markdown, mermaid, chart, or model (with lang)");
    expect(create.description).toContain("`kind` (markdown, mermaid, chart, or model (with `lang`))");
    expect(Object.keys(create.inputSchema.properties).sort()).toEqual(["kind", "lang", "roomId", "text", "title"]);
    const build = tools.find((t) => t.name === "add_model_build")!;
    expect(build.description).toContain(MODEL_DATA_SENTENCE);
    expect(build.description.endsWith(`\n\n${DATA_RULE_LINE}`)).toBe(true);
    expect(build.description).toContain("at most 8 MB of STL (about 10.7 MB of base64");
    expect(Object.keys(build.inputSchema.properties).sort()).toEqual(["docId", "note", "source", "sourceVersion", "stlBase64"]);
    expect(tools.find((t) => t.name === "list_docs")!.inputSchema.properties.kind.description).toBe("markdown, mermaid, chart or model: only docs of that kind");
    expect(tools.find((t) => t.name === "read_doc")!.description).toContain("A model doc (`kind: \"model\"`) also carries `model`");
  });

  it("models off: create_doc's words are D4b's, `lang` is no argument, kind model is REST's 400; add_model_build says models are off", async () => {
    const { db: offDb, close: offClose } = await testDb();
    const off = await modelWorld(offDb, { app: { models: { enabled: false } } });
    try {
      const tools = await toolList(off.app, off.key);
      const create = tools.find((t) => t.name === "create_doc")!;
      expect(create.description).not.toMatch(/model/);
      expect(Object.keys(create.inputSchema.properties)).not.toContain("lang");
      expect(tools.find((t) => t.name === "add_model_build")!.description).toContain(`answers \`400: ${S.modelsOff}\``);
      expect(await mcpCall(off.app, off.key, "create_doc", { roomId: off.roomId, kind: "model", title: "x" }))
        .toMatchObject({ isError: true, text: `400: ${S.modelsOff}` });
      const rest = await call(off.app, { key: off.key }, "POST", `rooms/${off.roomId}/docs`, { kind: "model", title: "x" });
      expect([rest.statusCode, rest.json()]).toEqual([400, { error: S.modelsOff }]);
      const langArg = await mcpCall(off.app, off.key, "create_doc", { roomId: off.roomId, kind: "markdown", title: "x", lang: "cadquery" });
      expect(langArg.isError).toBe(true);
      expect(langArg.text).toContain("Unrecognized key(s) in object: 'lang'");
      expect(await mcpCall(off.app, off.key, "add_model_build", { docId: off.roomId, source: null, stlBase64: b64(TRI) }))
        .toMatchObject({ isError: true, text: `400: ${S.modelsOff}` });
    } finally {
      await off.app.close();
      await offClose();
    }
  });
});

describe("refusals that teach", () => {
  it("not a model doc: REST's 400 and how to make one; nothing built", async () => {
    const md = await ok("create_doc", { roomId: w.roomId, kind: "markdown", title: "plain" });
    const r = await mcp("add_model_build", { docId: md.id, source: null, stlBase64: b64(TRI) });
    expect(r).toMatchObject({ isError: true, text: `400: ${S.notAModel}. ${NOT_A_MODEL_HINT}` });
    expect(await buildsOf(md.id)).toEqual([]);
  });

  it("base64 junk and an empty one are refused before any build starts, and the value is never quoted", async () => {
    const d = await model("Junk");
    const good = b64(TRI);
    for (const junk of ["@@@@", `${good.slice(0, 8)} ${good.slice(8)}`, `data:model/stl;base64,${good}`, good.replace(/[+/]/g, "-").replace(/A/g, "_"), "QUFB=QUFB", "Q"]) {
      const r = await mcp("add_model_build", { docId: d.id, source: null, stlBase64: junk });
      expect(r, junk).toMatchObject({ isError: true, text: `400: ${STL_BASE64_RULE}` });
    }
    expect(await mcp("add_model_build", { docId: d.id, source: null, stlBase64: "" })).toMatchObject({ isError: true, text: `400: ${STL_BASE64_EMPTY}` });
    expect(await buildsOf(d.id)).toEqual([]);
  });

  it("too big: REST's 413 sentence with the limit in numbers, from the base64's length before a character is read", async () => {
    const d = await model("Too big");
    // One byte over the cap, and junk at the end: the length decides first (the strict check would have said base64).
    const over = `${"A".repeat(base64Length(MODEL_LIMITS.fileBytes + 1) - 4)}AAA!`;
    expect(base64DecodedLength(over)).toBeGreaterThan(MODEL_LIMITS.fileBytes);
    const r = await mcp("add_model_build", { docId: d.id, source: null, stlBase64: over });
    expect(r).toMatchObject({ isError: true, text: `413: ${modelFileTooBig(base64DecodedLength(over))}` });
    expect(r.text).toContain("Model files can be up to 8 MB each; this one is 8 MB");
    expect(await buildsOf(d.id)).toEqual([]);
  }, 60_000);

  it("a source over 48 KB in one call is CAD3's 400; nothing built", async () => {
    const d = await model("Long source");
    const r = await mcp("add_model_build", { docId: d.id, source: "x".repeat(48 * 1024 + 1), sourceVersion: 1, stlBase64: b64(TRI) });
    expect(r).toMatchObject({ isError: true, text: `400: ${SOURCE_PER_CALL}` });
    expect(await buildsOf(d.id)).toEqual([]);
  });

  it("an ASCII STL, a GLB, a NaN vertex: REST's refusal, the build ends failed (in the timeline for everyone), and why", async () => {
    const d = await model("Bad files");
    const ascii = new TextEncoder().encode("solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid x\n");
    const glb = new Uint8Array(200); glb.set(new TextEncoder().encode("glTF"), 0);
    const nan = stl([[0, 0, 0, Number.NaN, 0, 0, 0, 10, 0]]);
    const nanWalk = walkStl(nan);
    if (nanWalk.ok) throw new Error("a NaN vertex walked");
    const cases: [Uint8Array, string][] = [
      [ascii, `400: ${S.notStl} (build 1 ended failed; the people in the room see why) ${MODEL_ASCII_STL}`],
      [glb, `400: ${S.notStl} (build 2 ended failed; the people in the room see why) ${MODEL_GLB_LATER}`],
      [nan, `400: ${nanWalk.error} (build 3 ended failed; the people in the room see why)`],
    ];
    for (const [bytes, want] of cases) {
      expect(await mcp("add_model_build", { docId: d.id, source: null, stlBase64: b64(bytes) })).toMatchObject({ isError: true, text: want });
    }
    const rows = (await buildsOf(d.id)).sort((a, b) => a.number - b.number);
    expect(rows.map((b) => [b.number, b.state, b.error])).toEqual([
      [1, "failed", `The stl file was refused: ${S.notStl}`],
      [2, "failed", `The stl file was refused: ${S.notStl}`],
      [3, "failed", `The stl file was refused: ${nanWalk.error}`],
    ]);
    expect(await db.select().from(modelBlobs).where(eq(modelBlobs.buildId, rows[0].id))).toEqual([]);
    const timeline = (await call(w.app, w.m, "GET", `docs/${d.id}/timeline`)).json() as { items: { build?: { state: string } }[] };
    expect(timeline.items.map((i) => i.build?.state)).toEqual(["failed", "failed", "failed"]);
  });
});

describe("safety", () => {
  it("only where it may work: REST's 403s for work off and agentsWrite off; a hidden doc is the unknown doc", async () => {
    const d = await model("Rights");
    const args = { docId: d.id, source: null, stlBase64: b64(TRI) };
    expect((await w.o.req("PATCH", `docs/${d.id}`, { agentsWrite: false })).statusCode).toBe(200);
    expect(await mcp("add_model_build", args)).toMatchObject({ isError: true, text: `403: ${AGENTS_WRITE_OFF}` });
    expect((await w.o.req("PATCH", `docs/${d.id}`, { agentsWrite: true })).statusCode).toBe(200);
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${w.agentId}`, { work: false })).statusCode).toBe(200);
    expect(await mcp("add_model_build", args)).toMatchObject({ isError: true, text: `403: ${CANT_WORK}` });
    expect(await mcp("create_doc", { roomId: w.roomId, kind: "model", title: "x", lang: "cadquery" })).toMatchObject({ isError: true, text: `403: ${CANT_WORK}` });
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${w.agentId}`, { work: true })).statusCode).toBe(200);
    // Another room's model: the unknown doc's answer, word for word.
    const elsewhere = await w.s.req("POST", "rooms", { name: "elsewhere", visibility: "private" });
    const theirs = (await call(w.app, w.s, "POST", `rooms/${elsewhere.json().id}/docs`, { kind: "model", title: "theirs", lang: "cadquery" })).json();
    const hidden = await mcp("add_model_build", { ...args, docId: theirs.id });
    const unknown = await mcp("add_model_build", { ...args, docId: "00000000-0000-4000-8000-000000000000" });
    expect(hidden).toMatchObject({ isError: true, text: `404: ${S.docNotFound}` });
    expect(hidden.text).toBe(unknown.text);
    expect(await buildsOf(d.id)).toEqual([]);
    expect(await buildsOf(theirs.id)).toEqual([]);
  });

  it("a muted agent, and the agent of a muted owner, are refused as REST refuses them; reading goes on", async () => {
    const d = await model("Muted");
    const args = { docId: d.id, source: null, stlBase64: b64(TRI) };
    const rest = (key: string) => call(w.app, { key }, "POST", `docs/${d.id}/builds`, { source: null, files: [{ format: "stl", size: TRI.length, sha256: sha256(TRI) }] });
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${w.agentId}`, { muted: true })).statusCode).toBe(200);
    const muted = await mcp("add_model_build", args);
    const viaRest = await rest(w.key);
    expect(muted).toMatchObject({ isError: true, text: `403: ${MUTED}` });
    expect([viaRest.statusCode, viaRest.json().error]).toEqual([403, MUTED]);
    expect((await mcp("read_doc", { docId: d.id })).isError).toBe(false);
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${w.agentId}`, { muted: false })).statusCode).toBe(200);
    // The member's own agent, then the member muted by the owner (a sanction with no end).
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const mine = (await w.m.req("POST", "agents", { name: `Member's Maker ${Date.now()}` })).json() as CreatedAgentKey;
    expect((await w.m.req("POST", `rooms/${w.roomId}/agents`, { agentId: mine.agent.id })).statusCode).toBe(201);
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${mine.agent.id}`, { scope: "full" })).statusCode).toBe(200);
    expect((await mcp("add_model_build", args, mine.key)).isError).toBe(false); // before the mute it builds
    const sanction = await w.o.req("POST", `rooms/${w.roomId}/sanctions`, { target: { type: "user", id: w.m.id }, kind: "mute", reason: "Cool off" });
    expect(sanction.statusCode, sanction.body).toBe(201);
    const byMcp = await mcp("add_model_build", args, mine.key);
    const byRest = await rest(mine.key);
    expect(byMcp.isError).toBe(true);
    expect(byRest.statusCode).toBe(403);
    expect(byMcp.text).toBe(`403: ${byRest.json().error}`);
    expect((await mcp("read_doc", { docId: d.id }, mine.key)).isError).toBe(false);
    expect((await buildsOf(d.id)).length).toBe(1); // only the one before the mute
  });

  it("no format but STL: a `format` argument is refused before anything runs, and every file row is an stl", async () => {
    const d = await model("Formats");
    const r = await mcp("add_model_build", { docId: d.id, source: null, stlBase64: b64(TRI), format: "glb" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Unrecognized key(s) in object: 'format'. add_model_build takes: docId, source, sourceVersion (optional), note (optional), stlBase64");
    expect(await buildsOf(d.id)).toEqual([]);
    const formats = await db.select({ format: modelFiles.format }).from(modelFiles);
    expect(new Set(formats.map((f) => f.format))).toEqual(new Set(["stl"]));
  });

  it("the base64 is never logged, never in an answer or an error, never stored but as REST's rebuilt file", async () => {
    const d = await model("Secretless");
    const sprite = voxelStl(["#.#.", ".#.#", "#.#.", ".#.#"], 3);
    const payload = b64(sprite);
    const pieces = [payload.slice(40, 104), payload.slice(-80, -16)];
    logLines.length = 0;
    const answers: string[] = [];
    const doc = await ok("read_doc", { docId: d.id });
    // A ready build, junk, a refused walk, an unknown argument, a 500 inside the store, a hidden doc.
    answers.push((await mcp("add_model_build", { docId: d.id, source: doc.text, sourceVersion: doc.version, stlBase64: payload })).text);
    answers.push((await mcp("add_model_build", { docId: d.id, source: null, stlBase64: `${payload}#` })).text);
    const nan = new Uint8Array(sprite); new DataView(nan.buffer).setFloat32(84 + 12, Number.NaN, true);
    const nan64 = b64(nan);
    answers.push((await mcp("add_model_build", { docId: d.id, source: null, stlBase64: nan64 })).text);
    answers.push((await mcp("add_model_build", { docId: d.id, source: null, stl: payload })).text);
    answers.push((await mcp("add_model_build", { docId: d.id, source: null, stlBase64: 7 })).text);
    breakWalker = true;
    try {
      answers.push((await mcp("add_model_build", { docId: d.id, source: null, stlBase64: payload })).text);
    } finally {
      breakWalker = false;
    }
    expect(answers[5]).toBe("500: Internal error");
    expect(logLines.some((l) => l.includes("the walker broke")), "the 500 was logged").toBe(true);
    answers.push((await mcp("add_model_build", { docId: "00000000-0000-4000-8000-000000000000", source: null, stlBase64: payload })).text);
    for (const piece of [...pieces, nan64.slice(40, 104)]) {
      for (const l of logLines) expect(l.includes(piece), "a log line").toBe(false);
      answers.forEach((a, i) => expect(a.includes(piece), `answer ${i}`).toBe(false));
    }
    // Stored nowhere as text: audit rows, builds (note, error), sources, messages. The blob is the walker's copy.
    const rows = JSON.stringify([
      await db.select().from(auditLog), await db.select().from(modelBuilds), await db.select().from(modelSources), await db.select().from(messages),
    ]);
    for (const piece of pieces) expect(rows.includes(piece)).toBe(false);
    const ready = (await buildsOf(d.id)).find((b) => b.state === "ready")!;
    const [blob] = await db.select().from(modelBlobs).where(and(eq(modelBlobs.buildId, ready.id), eq(modelBlobs.format, "stl")));
    const [file] = await db.select().from(modelFiles).where(eq(modelFiles.buildId, ready.id));
    const plain = file.encoding === "gzip" ? new Uint8Array(gunzipSync(blob.bytes)) : blob.bytes;
    const rebuilt = walkStl(sprite);
    if (!rebuilt.ok) throw new Error(rebuilt.error);
    expect(sha256(plain)).toBe(sha256(rebuilt.bytes));
  });
});

describe("the body limit", () => {
  it("the numbers: 8 MB of STL is 11,184,812 characters of base64; the limit with models on is that plus 256 KiB", () => {
    expect(base64Length(MODEL_LIMITS.fileBytes)).toBe(11_184_812);
    expect(mcpModelBodyLimit(MODEL_LIMITS.fileBytes)).toBe(11_184_812 + 262_144);
    expect(MCP_BODY_LIMIT).toBe(65_536);
    for (const n of [1, 2, 3, 4, 50, 51, 52, 8 * 1024 * 1024]) {
      const s = Buffer.alloc(n, 7).toString("base64");
      expect([base64DecodedLength(s), isStrictBase64(s)], String(n)).toEqual([n, true]);
      expect(base64DecodedLength(s.replace(/=+$/, "")), `${n} unpadded`).toBe(n);
    }
  });

  it("the largest STL the file cap allows (8 MB, 167,770 triangles) fits in one call and reads ready", async () => {
    const d = await model("Biggest");
    const n = Math.floor((MODEL_LIMITS.fileBytes - 84) / 50);
    expect(n).toBe(167_770);
    const big = new Uint8Array(84 + 50 * n);
    const dv = new DataView(big.buffer);
    dv.setUint32(80, n, true);
    for (let i = 0; i < n; i++) {
      const rec = 84 + 50 * i;
      const x = (i % 400) * 0.5;
      const y = Math.floor(i / 400) * 0.5;
      [x, y, 0, x + 0.5, y, 0, x, y + 0.5, 0].forEach((f, k) => dv.setFloat32(rec + 12 + 4 * k, f, true));
    }
    const payload = b64(big);
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_model_build", arguments: { docId: d.id, source: null, stlBase64: payload } } });
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(mcpModelBodyLimit(MODEL_LIMITS.fileBytes));
    const r = await mcp("add_model_build", { docId: d.id, source: null, stlBase64: payload });
    expect([r.status, r.isError], r.text.slice(0, 300)).toEqual([200, false]);
    expect(JSON.parse(r.text).build).toMatchObject({ state: "ready", triangles: n });
  }, 120_000);

  it("over 64 KB and not add_model_build: 413 after the parse, before the SDK; nothing posted", async () => {
    const res = await w.app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${w.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "post_message", arguments: { roomId: w.roomId, body: "y".repeat(70 * 1024) } } }),
    });
    expect([res.statusCode, res.json()]).toEqual([413, { error: MCP_BIG_ONLY_BUILDS }]);
    expect(w.rt.uploads.inFlight).toBe(0);
  });

  describe("on a real socket", () => {
    let base: { host: string; port: number };
    beforeAll(async () => {
      await w.app.listen({ port: 0, host: "127.0.0.1" }); // an ephemeral port: never a protected one
      base = { host: "127.0.0.1", port: (w.app.server.address() as AddressInfo).port };
    });

    /** Headers only, with this Content-Length and no body: the answer, or "no answer" after `ms`. */
    function headersOnly(length: number, ms = 3000): Promise<{ status: number; body: string } | "no answer"> {
      return new Promise((resolve) => {
        const sock = netConnect(base.port, base.host);
        let got = "";
        const done = (v: { status: number; body: string } | "no answer") => { sock.destroy(); resolve(v); };
        const timer = setTimeout(() => done("no answer"), ms);
        sock.on("data", (c) => {
          got += c.toString("latin1");
          const end = got.indexOf("\r\n\r\n");
          if (end < 0) return;
          const status = Number(got.slice(9, 12));
          const len = Number(/content-length: (\d+)/i.exec(got.slice(0, end))?.[1] ?? 0);
          if (got.length - end - 4 >= len) { clearTimeout(timer); done({ status, body: got.slice(end + 4, end + 4 + len) }); }
        });
        sock.write([
          `POST ${MCP_PATH} HTTP/1.1`, `Host: ${base.host}`, `Authorization: Bearer ${w.key}`, "Content-Type: application/json",
          "Accept: application/json, text/event-stream", `Content-Length: ${length}`, "", "",
        ].join("\r\n"));
      });
    }

    it("a Content-Length over add_model_build's limit is 413 in a sentence with both limits, before a byte of body", async () => {
      const limit = mcpModelBodyLimit(MODEL_LIMITS.fileBytes);
      const r = await headersOnly(limit + 1);
      expect(r).toEqual({ status: 413, body: JSON.stringify({ error: mcpBodyTooBig(limit, MODEL_LIMITS.fileBytes) }) });
      expect(mcpBodyTooBig(limit, MODEL_LIMITS.fileBytes)).toBe(
        "A call to /mcp is at most 64 KB; add_model_build's is at most 10.9 MB, for an STL of up to 8 MB (base64 makes it a third bigger). Export at a coarser tolerance.",
      );
      // Within the limit and over 64 KB, nothing is answered until the body comes (the slot is taken, the body awaited).
      expect(await headersOnly(MCP_BODY_LIMIT + 1, 400)).toBe("no answer");
    });

    it("a body with no Content-Length is held to 64 KB as it arrives (413), and one under it goes through", async () => {
      const send = (body: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest({
          host: base.host, port: base.port, method: "POST", path: MCP_PATH,
          headers: { authorization: `Bearer ${w.key}`, "content-type": "application/json", accept: "application/json, text/event-stream", "transfer-encoding": "chunked" },
        }, (res) => {
          let text = "";
          res.on("data", (c) => { text += c; });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
        });
        req.on("error", reject);
        for (let i = 0; i < body.length; i += 8192) req.write(body.slice(i, i + 8192));
        req.end();
      });
      const d = await model("Chunked");
      const big = await send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_model_build", arguments: { docId: d.id, source: null, stlBase64: b64(voxelStl()) } } }));
      expect(big.status).toBe(413);
      expect(JSON.parse(big.body)).toEqual({ error: MCP_UNMEASURED_BODY });
      const small = await send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_model_build", arguments: { docId: d.id, source: null, stlBase64: b64(TRI) } } }));
      expect(small.status).toBe(200);
      expect(JSON.parse(small.body).result.isError).not.toBe(true);
      expect((await buildsOf(d.id)).map((b) => b.state)).toEqual(["ready"]);
    });
  });
});

describe("the upload slots (REST's PUT gate's: 2 per member, 2 site-wide)", () => {
  it("a big call takes its slot before its body is read (429, 503 in the gate's words); a small call takes one before the build starts", async () => {
    for (const [limits, status, error] of [[{ uploadsPerMember: 0 }, 429, S.slowDown], [{ uploadsSite: 0 }, 503, S.uploadsBusy]] as const) {
      const { db: d2, close: c2 } = await testDb();
      const x = await modelWorld(d2, { runtime: { limits } });
      try {
        const doc = (await call(x.app, { key: x.key }, "POST", `rooms/${x.roomId}/docs`, { kind: "model", title: "slots", lang: "cadquery" })).json();
        const big = await x.app.inject({
          method: "POST", url: MCP_PATH,
          headers: { authorization: `Bearer ${x.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
          payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_model_build", arguments: { docId: doc.id, source: null, stlBase64: b64(voxelStl()) } } }),
        });
        expect(big.statusCode, big.body).toBe(status);
        expect(big.json().error).toBe(error);
        const small = await mcpCall(x.app, x.key, "add_model_build", { docId: doc.id, source: null, stlBase64: b64(TRI) });
        expect(small.isError).toBe(true);
        expect(small.text.startsWith(`${status}: ${error}`), small.text).toBe(true);
        expect(await d2.select().from(modelBuilds)).toEqual([]);
        expect(x.rt.uploads.inFlight).toBe(0);
      } finally {
        await x.app.close();
        await c2();
      }
    }
  });
});
