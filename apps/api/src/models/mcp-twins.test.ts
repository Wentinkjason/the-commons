// What: models on the MCP door (ticket d-20261205-220722), the twins: one agent's build through REST (POST
// /docs/:id/builds, then PUT /model-builds/:id/files/stl) and through MCP (add_model_build) gives the same result and
// the same refusals. The same STL makes the same build (number, state, source state, facts, files), the same stored copy
// (the walker's rebuild, byte for byte), the same audit rows, the same model.build event and the same room line; each
// refusal is the same status and REST's sentence word for word (the MCP door may add a hint AFTER it: how to make a
// model doc, which build a refused file ended); a refused file ends the build `failed` with the same error either way.
// create_doc's model is REST's model. And as docs/mcp-twins.test.ts holds for the doc tools: a model the agent may not
// see answers add_model_build exactly as an id that names nothing, with the same SQL.
// One difference, by design: with models off, REST's model routes are the edge's 404 `Not found` (a server with them off
// shows nothing of them), and add_model_build, which is in the door's one tool list either way, answers create_doc's
// `400: Models aren't turned on here` (tested in models/mcp-build.test.ts).
// Why: "no second implementation": the tool must be REST's path, so every rule REST has holds on the door.
// How to tell it works: `npm test -w apps/api -- models/mcp-twins` (PGlite, app.inject).
// What makes it stale: a rule added to REST's build path that the tool skips (this test then fails), CAD11's second file.
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, inArray } from "drizzle-orm";
import { MODEL_SENTENCES as S, walkStl, type BuildView, type Doc } from "@commons/shared";
import { schema, type Db } from "../db/index.js";
import { auditLog, messages, modelBlobs, modelBuilds, modelFiles } from "../db/schema.js";
import { BRACKET, TRI, call, modelWorld, putFile, sha256, stl, voxelStl, type ModelWorld } from "../testing/models.js";
import { mcpCall } from "../testing/mcp.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { DOC_CREATE_AGENT, DOC_CREATE_OWNER, DOC_CREATE_ROOM } from "../docs/limits.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { NOT_A_MODEL_HINT } from "../mcp/models.js";

const statements: string[] = [];
let recording = false;
let client: PGlite;
let db: Db;
let w: ModelWorld;
const bus = new InProcessBus();
const events: BusEvent[] = [];
/** A lower file cap for this world, so the 413 twin is cheap to send through MCP (base64 of the cap and a byte). */
const CAP = 256 * 1024;

beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q) => { if (recording) statements.push(q); } } });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  db = d as unknown as Db;
  bus.subscribe((ev) => { events.push(ev); });
  w = await modelWorld(db, {
    runtime: { limits: { fileBytes: CAP } },
    app: { bus, limits: { ...PEOPLE_UNLIMITED, "agent.calls": 1_000_000, [DOC_CREATE_AGENT]: 10_000, [DOC_CREATE_OWNER]: 10_000, [DOC_CREATE_ROOM]: 10_000 } },
  });
}, 60_000);
afterAll(async () => {
  await w?.app.close();
  await client?.close();
});

const UNKNOWN = "00000000-0000-4000-8000-000000000000";
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
type Body = { source: string | null; sourceVersion?: number; note?: string };
type Answer = { status: number; error?: string; build?: BuildView };

/** REST's two calls, as an agent on its own machine makes them: the answer of the one that refused, or the PUT's build. */
async function viaRest(docId: string, body: Body, bytes: Uint8Array, key = w.key): Promise<Answer> {
  const start = await call(w.app, { key }, "POST", `docs/${docId}/builds`, { ...body, files: [{ format: "stl", size: bytes.length, sha256: sha256(bytes) }] });
  if (start.statusCode !== 201) return { status: start.statusCode, error: start.json().error };
  const put = await putFile(w.app, { key }, start.json().build.id, bytes);
  if (put.statusCode !== 200) return { status: put.statusCode, error: put.json().error };
  return { status: 200, build: put.json().build };
}
/** add_model_build's one call. */
async function viaMcp(docId: string, body: Body, bytes: Uint8Array, key = w.key): Promise<Answer> {
  const r = await mcpCall(w.app, key, "add_model_build", { docId, ...body, stlBase64: b64(bytes) });
  if (!r.isError) return { status: 200, build: JSON.parse(r.text).build };
  const m = /^(\d{3}): ([\s\S]*)$/.exec(r.text);
  if (!m) throw new Error(`not a door refusal: ${r.text}`);
  return { status: Number(m[1]), error: m[2] };
}
/** The same refusal: the status, and REST's sentence (the door may add a hint after it). */
function sameRefusal(rest: Answer, door: Answer, what: string) {
  expect(rest.status, `${what}: REST ${rest.error}`).not.toBe(200);
  expect(door.status, `${what}: MCP ${door.error}`).toBe(rest.status);
  const hinted = door.error === rest.error || door.error!.startsWith(`${rest.error}. `) || door.error!.startsWith(`${rest.error} (build `);
  expect(hinted, `${what}: REST "${rest.error}", MCP "${door.error}"`).toBe(true);
}
/** A model doc made over REST by the agent, and its twin made over MCP: the same doc. */
async function twinModels(title: string, text?: string): Promise<[Doc, Doc]> {
  const viaR = await call(w.app, { key: w.key }, "POST", `rooms/${w.roomId}/docs`, { kind: "model", title, lang: "cadquery", ...(text !== undefined ? { text } : {}) });
  expect(viaR.statusCode, viaR.body).toBe(201);
  const made = await mcpCall(w.app, w.key, "create_doc", { roomId: w.roomId, kind: "model", title, lang: "cadquery", ...(text !== undefined ? { text } : {}) });
  expect(made.isError, made.text).toBe(false);
  const read = await mcpCall(w.app, w.key, "read_doc", { docId: JSON.parse(made.text).id });
  const r = viaR.json() as Doc;
  const m = JSON.parse(read.text) as Doc;
  for (const k of ["kind", "title", "text", "version", "lineCount", "canEdit", "agentsWrite"] as const) expect(m[k], k).toEqual(r[k]);
  return [r, m];
}
/** A build view with what differs between two builds by nature (ids, doc, times) taken out. */
const facts = (b: BuildView) => {
  const { id: _i, docId: _d, createdAt: _c, readyAt: _r, textChangedAt: t, ...rest } = b as BuildView & { readyAt?: string; textChangedAt?: string };
  return { ...rest, ...(t !== undefined ? { textChangedAt: "(a time)" } : {}) };
};

describe("the twins: REST's build and add_model_build", () => {
  it("the same STL: the same build, the same stored copy, audit rows, event and room line; create_doc's model is REST's", async () => {
    const [r, m] = await twinModels("Twin bracket");
    events.length = 0;
    const viaR = await viaRest(r.id, { source: r.text, sourceVersion: r.version, note: "the bracket" }, BRACKET);
    const viaM = await viaMcp(m.id, { source: m.text, sourceVersion: m.version, note: "the bracket" }, BRACKET);
    expect(viaR.status).toBe(200);
    expect(viaM.status).toBe(200);
    expect(facts(viaM.build!)).toEqual(facts(viaR.build!));
    expect(viaM.build).toMatchObject({ number: 1, state: "ready", sourceState: "current", triangles: 3840 });
    // The stored copy: the walker's rebuild, the same row facts and the same bytes.
    const files = await db.select().from(modelFiles).where(inArray(modelFiles.buildId, [viaR.build!.id, viaM.build!.id]));
    const row = (id: string) => { const { buildId: _b, receivedAt: _t, ...f } = files.find((x) => x.buildId === id)!; return f; };
    expect(row(viaM.build!.id)).toEqual(row(viaR.build!.id));
    const blobs = await db.select().from(modelBlobs).where(inArray(modelBlobs.buildId, [viaR.build!.id, viaM.build!.id]));
    expect(blobs).toHaveLength(2);
    expect(sha256(blobs[0].bytes)).toBe(sha256(blobs[1].bytes));
    const walked = walkStl(BRACKET);
    if (!walked.ok) throw new Error(walked.error);
    expect(row(viaM.build!.id).sha256).toBe(sha256(walked.bytes));
    // The audit rows (ids only), the event, the room line.
    const audits = await db.select().from(auditLog).where(inArray(auditLog.target, [`model_build:${viaR.build!.id}`, `model_build:${viaM.build!.id}`]));
    const actions = (id: string) => audits.filter((a) => a.target === `model_build:${id}`).map((a) => [a.action, a.actorType, a.actorId, a.roomId]).sort();
    expect(actions(viaM.build!.id)).toEqual(actions(viaR.build!.id));
    expect(actions(viaM.build!.id).map((a) => a[0])).toEqual(["model.build.ready", "model.build.start"]);
    const built = events.filter((e) => e.event === "model.build").map((e) => e.data as { docId: string; build: BuildView });
    expect(built.map((e) => e.docId)).toEqual([r.id, m.id]);
    expect(facts(built[1].build)).toEqual(facts(built[0].build));
    const lines = (await db.select().from(messages).where(eq(messages.roomId, w.roomId)))
      .map((l) => l.system as { kind?: string; docId?: string } | null).filter((s) => s?.kind === "model.built");
    for (const doc of [r, m]) expect(lines.filter((s) => s!.docId === doc.id), doc.id).toHaveLength(1);
    // A second build on each: number 2 both ways, from the same older text (`based_on` after a text change).
    const put = await call(w.app, { key: w.key }, "PUT", `docs/${r.id}/text`, { text: `${r.text}# v2\n`, baseVersion: r.version });
    const putM = await mcpCall(w.app, w.key, "replace_doc", { docId: m.id, text: `${m.text}# v2\n`, baseVersion: m.version });
    expect([put.statusCode, putM.isError]).toEqual([200, false]);
    const r2 = await viaRest(r.id, { source: r.text, sourceVersion: r.version }, TRI);
    const m2 = await viaMcp(m.id, { source: m.text, sourceVersion: m.version }, TRI);
    expect(facts(m2.build!)).toEqual(facts(r2.build!));
    expect(m2.build).toMatchObject({ number: 2, sourceState: "based_on", sourceVersion: 1, sourceInDoc: true });
  });

  it("the same refusals, in REST's words: the doors, the rights, the values, the size, and a refused file", async () => {
    const md = (await call(w.app, w.o, "POST", `rooms/${w.roomId}/docs`, { kind: "markdown", title: "plain twin" })).json() as Doc;
    const other = await w.s.req("POST", "rooms", { name: "elsewhere", visibility: "private" });
    const theirs = (await call(w.app, w.s, "POST", `rooms/${other.json().id}/docs`, { kind: "model", title: "theirs", lang: "cadquery" })).json() as Doc;
    const key = `key = "cmn_0123456789ab_${"A".repeat(43)}"`;
    const nan = stl([[0, 0, 0, Number.NaN, 0, 0, 0, 10, 0]]);
    const ascii = new TextEncoder().encode("solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid x\n");
    const glb = new Uint8Array(200); glb.set(new TextEncoder().encode("glTF"), 0);
    const overCap = new Uint8Array(CAP + 1);
    type Case = { what: string; doc?: (r: Doc) => string; body?: (r: Doc) => Body; bytes?: Uint8Array; before?: (r: Doc) => Promise<void>; after?: (r: Doc) => Promise<void>; failed?: true };
    const cases: Case[] = [
      { what: "an unknown doc", doc: () => UNKNOWN },
      { what: "a malformed id", doc: () => "not-a-doc" },
      { what: "another room's model", doc: () => theirs.id },
      { what: "a markdown doc", doc: () => md.id },
      {
        what: "agentsWrite off",
        before: async (r) => { expect((await w.o.req("PATCH", `docs/${r.id}`, { agentsWrite: false })).statusCode).toBe(200); },
        after: async (r) => { expect((await w.o.req("PATCH", `docs/${r.id}`, { agentsWrite: true })).statusCode).toBe(200); },
      },
      {
        what: "work off",
        before: async () => { expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${w.agentId}`, { work: false })).statusCode).toBe(200); },
        after: async () => { expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${w.agentId}`, { work: true })).statusCode).toBe(200); },
      },
      {
        what: "the agent muted",
        before: async () => { expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${w.agentId}`, { muted: true })).statusCode).toBe(200); },
        after: async () => { expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${w.agentId}`, { muted: false })).statusCode).toBe(200); },
      },
      { what: "sourceVersion past the doc's", body: (r) => ({ source: r.text, sourceVersion: r.version + 1 }) },
      { what: "a source with no sourceVersion", body: (r) => ({ source: r.text }) },
      { what: "a note over two lines", body: () => ({ source: null, note: "one\ntwo" }) },
      { what: "a note of 281 characters", body: () => ({ source: null, note: "n".repeat(281) }) },
      { what: "a source carrying an agent key", body: () => ({ source: key, sourceVersion: 1 }) },
      { what: "a file over the cap", bytes: overCap },
      { what: "an ASCII STL", bytes: ascii, failed: true },
      { what: "a GLB", bytes: glb, failed: true },
      { what: "a NaN vertex", bytes: nan, failed: true },
    ];
    for (const c of cases) {
      const [r, m] = await twinModels(`Refusal twin: ${c.what}`);
      await c.before?.(r);
      await c.before?.(m);
      const bytes = c.bytes ?? TRI;
      const rest = await viaRest(c.doc ? c.doc(r) : r.id, c.body ? c.body(r) : { source: null }, bytes);
      const door = await viaMcp(c.doc ? c.doc(m) : m.id, c.body ? c.body(m) : { source: null }, bytes);
      await c.after?.(r);
      await c.after?.(m);
      sameRefusal(rest, door, c.what);
      if (c.what === "a markdown doc") expect(door.error).toBe(`${S.notAModel}. ${NOT_A_MODEL_HINT}`);
      // A refused file ended a build `failed` on both, with the same error; otherwise nothing was built on either.
      const rows = async (doc: Doc) => db.select({ state: modelBuilds.state, error: modelBuilds.error, number: modelBuilds.number }).from(modelBuilds).where(eq(modelBuilds.docId, doc.id));
      if (c.failed) {
        expect(await rows(m), c.what).toEqual(await rows(r));
        expect((await rows(m))[0], c.what).toMatchObject({ state: "failed", number: 1 });
      } else if (!c.doc) {
        expect(await rows(r), c.what).toEqual([]);
        expect(await rows(m), c.what).toEqual([]);
      }
    }
  });
});

describe("the 404 twins on add_model_build (as docs/mcp-twins.test.ts holds for the doc tools)", () => {
  it("a model in a room the agent isn't in, and one made before it joined (since_join), answer as an unknown id, with the same SQL", async () => {
    const before = (await call(w.app, w.o, "POST", `rooms/${w.roomId}/docs`, { kind: "model", title: "before the twin agent", lang: "cadquery" })).json() as Doc;
    const made = (await w.o.req("POST", "agents", { name: `Twin Model Bot ${Math.random()}` })).json() as { agent: { id: string }; key: string };
    expect((await w.o.req("POST", `rooms/${w.roomId}/agents`, { agentId: made.agent.id })).statusCode).toBe(201);
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${made.agent.id}`, { scope: "since_join" })).statusCode).toBe(200);
    const other = await w.s.req("POST", "rooms", { name: "not the agent's", visibility: "private" });
    const theirs = (await call(w.app, w.s, "POST", `rooms/${other.json().id}/docs`, { kind: "model", title: "theirs", lang: "cadquery" })).json() as Doc;
    expect((await mcpCall(w.app, made.key, "list_rooms", {})).isError).toBe(false); // warm the key's last-used stamp
    const recorded = async (docId: string) => {
      statements.length = 0;
      recording = true;
      const r = await mcpCall(w.app, made.key, "add_model_build", { docId, source: null, stlBase64: b64(voxelStl(["#"], 1)) });
      recording = false;
      return { ...r, sql: [...statements] };
    };
    for (const hiddenId of [before.id, theirs.id]) {
      const hidden = await recorded(hiddenId);
      const missing = await recorded(UNKNOWN);
      expect([hidden.status, hidden.isError, hidden.text]).toEqual([200, true, `404: ${S.docNotFound}`]);
      expect(hidden.text).toBe(missing.text);
      expect(hidden.sql).toEqual(missing.sql);
      expect(hidden.sql.length).toBeGreaterThan(0);
    }
    expect(await db.select().from(modelBuilds).where(inArray(modelBuilds.docId, [before.id, theirs.id]))).toEqual([]);
  });
});
