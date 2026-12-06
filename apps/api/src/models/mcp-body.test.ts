// What: review card #17 on models on the MCP door (add_model_build's big body; mcp/routes.ts bigBodyGate and bigBody,
// mcp/models.ts takeUploadSlot), on real sockets where a body must be held back: (1) the big-body upload slot is taken in
// onRequest before a byte of the body is read and held until the response closes (models/gate.ts's rule for REST's
// PUT); (2) a big call that isn't add_model_build is 413 (create_doc, initialize, tools/list), a big batch array is
// refused from its first byte (no 11 MB read to answer 400), and a body with no Content-Length is cut at 64 KB with no
// slot taken; (3) a big body that stops arriving for MODEL_LIMITS.stallMs is cut and its slot given back, and MCP holds
// at most 1 of the 2 site-wide upload slots, so one agent can never 503 every REST upload; (5) the strict-base64 400
// echoes nothing of its input, in an answer or a log line; (6) read_doc's `model` is list_docs' DocSummary.model;
// (8) list_docs', read_doc's and create_doc's words name "model" only where the site has models on.
// Why: the review ruling on card #17 (2026-12-06): each item pinned by a test written red first.
// How to tell it works: `npm test -w apps/api -- models/mcp-body` (PGlite; listens on 127.0.0.1 port 0, never a
// protected port).
// What makes it stale: a change to the upload slots (MODEL_LIMITS uploadsSite, uploadsSiteMcp), stallMs, MCP_BODY_LIMIT,
// HTTP/2 (no Content-Length), a proxy in front that buffers bodies, CAD3 (more model tools on the door).
import { request as httpRequest } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { MODEL_SENTENCES as S, walkStl, type DocsPage } from "@commons/shared";
import type { Db } from "../db/index.js";
import { docs, modelBuilds } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { TRI, makeModel, modelWorld, putFile, startBuild, voxelStl, type ModelWorld } from "../testing/models.js";
import { mcpCall } from "../testing/mcp.js";
import { BATCHES_NOT_SUPPORTED, MCP_BODY_LIMIT, MCP_PATH, ONE_MESSAGE } from "../mcp/routes.js";
import { MCP_BIG_ONLY_BUILDS, MCP_UNMEASURED_BODY, SOURCE_PER_CALL, STL_BASE64_RULE, mcpModelBodyLimit } from "../mcp/models.js";

let db: Db;
let close: () => Promise<void>;
/** Default limits (stallMs 30 s, 2 site-wide upload slots). */
let w: ModelWorld;
/** stallMs of 400 ms, for the stall cut. */
let slow: ModelWorld;
const ports = new Map<ModelWorld, number>();
const sockets: Socket[] = [];
const logLines: string[] = [];
/** Called inside the walker (the handler is mid-call then): the slot must still be held. */
let onWalk: (() => void) | undefined;
const SLOW_STALL_MS = 400;

beforeAll(async () => {
  ({ db, close } = await testDb());
  w = await modelWorld(db, {
    runtime: { walk: (b) => { onWalk?.(); return walkStl(b); } },
    app: { logger: { level: "info", stream: { write: (s: string) => { logLines.push(s); } } } },
  });
  slow = await modelWorld(db, { runtime: { limits: { stallMs: SLOW_STALL_MS } } });
  for (const x of [w, slow]) {
    await x.app.listen({ port: 0, host: "127.0.0.1" }); // an ephemeral port: never a protected one
    ports.set(x, (x.app.server.address() as AddressInfo).port);
  }
}, 60_000);
afterAll(async () => {
  for (const s of sockets) s.destroy();
  await w?.app.close();
  await slow?.app.close();
  await close?.();
});

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const envelope = (method: string, params: object) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
const callOf = (name: string, args: object) => envelope("tools/call", { name, arguments: args });
async function until(fn: () => boolean, ms = 3000, what = "condition") {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
const pending = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<"pending">((r) => setTimeout(() => r("pending"), ms))]);

async function modelDoc(x: ModelWorld, title: string): Promise<string> {
  const r = await mcpCall(x.app, x.key, "create_doc", { roomId: x.roomId, kind: "model", title, lang: "cadquery" });
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text).id as string;
}

interface Answer { status: number; headers: string; body: string }
interface Raw { socket: Socket; answer: Promise<Answer | "closed">; closed: Promise<void> }

/** A raw POST /mcp with this Content-Length: the head, then `first` of the body; the rest is the test's to send. */
function raw(x: ModelWorld, length: number, first: Buffer | string = ""): Raw {
  const socket = connect(ports.get(x)!, "127.0.0.1");
  sockets.push(socket);
  let got = Buffer.alloc(0);
  let settle: (v: Answer | "closed") => void = () => {};
  const answer = new Promise<Answer | "closed">((r) => { settle = r; });
  const closed = new Promise<void>((r) => socket.once("close", () => r()));
  socket.on("data", (c: Buffer) => {
    got = Buffer.concat([got, c]);
    const text = got.toString("latin1");
    const end = text.indexOf("\r\n\r\n");
    if (end < 0) return;
    const head = text.slice(0, end);
    const len = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0);
    if (got.length - end - 4 >= len) settle({ status: Number(text.slice(9, 12)), headers: head, body: got.subarray(end + 4, end + 4 + len).toString("utf8") });
  });
  socket.on("error", () => {});
  socket.once("close", () => settle("closed"));
  socket.write([
    `POST ${MCP_PATH} HTTP/1.1`, "Host: 127.0.0.1", `Authorization: Bearer ${x.key}`, "Content-Type: application/json",
    "Accept: application/json, text/event-stream", `Content-Length: ${length}`, "", "",
  ].join("\r\n"));
  if (first.length) socket.write(first);
  return { socket, answer, closed };
}

describe("card #17, 1: the big-body upload slot", () => {
  it("is taken in onRequest before a byte of the body is read, held through the call, and given back when the response closes", async () => {
    const docId = await modelDoc(w, "Slot held");
    const body = Buffer.from(callOf("add_model_build", { docId, source: null, stlBase64: b64(voxelStl()) }));
    expect(body.length).toBeGreaterThan(MCP_BODY_LIMIT);
    expect(w.rt.uploads.inFlight).toBe(0);
    const r = raw(w, body.length); // the head only
    await until(() => w.rt.uploads.inFlight === 1, 3000, "the slot taken with no body sent");
    expect(await pending(r.answer, 200)).toBe("pending"); // nothing answered: the body is awaited
    let during = -1;
    onWalk = () => { during = w.rt.uploads.inFlight; };
    try {
      r.socket.write(body);
      const a = await r.answer;
      expect(a === "closed" ? a : a.status).toBe(200);
      expect(during, "the slot is still held while the handler walks the STL").toBe(1);
    } finally {
      onWalk = undefined;
    }
    await until(() => w.rt.uploads.inFlight === 0, 3000, "the slot given back when the response closed");
    r.socket.destroy();
  });

  it("a socket closed mid-body gives its slot back, and nothing is built", async () => {
    const docId = await modelDoc(w, "Slot dropped");
    const body = Buffer.from(callOf("add_model_build", { docId, source: null, stlBase64: b64(voxelStl()) }));
    const r = raw(w, body.length, body.subarray(0, Math.floor(body.length / 2)));
    await until(() => w.rt.uploads.inFlight === 1, 3000, "the slot taken");
    r.socket.destroy();
    await until(() => w.rt.uploads.inFlight === 0, 3000, "the slot given back on the socket's close");
    expect(await db.select().from(modelBuilds).where(eq(modelBuilds.docId, docId))).toEqual([]);
  });
});

describe("card #17, 2: the 413s and the batch", () => {
  const inject = (payload: string) => w.app.inject({
    method: "POST", url: MCP_PATH,
    headers: { authorization: `Bearer ${w.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    payload,
  });

  it("a big (> 64 KB) tools/call naming create_doc, a big initialize and a big tools/list are 413; nothing made, no slot left", async () => {
    const pad = "x".repeat(70 * 1024);
    const before = (await db.select().from(docs).where(eq(docs.title, "Too big a doc"))).length;
    for (const payload of [
      callOf("create_doc", { roomId: w.roomId, kind: "markdown", title: "Too big a doc", text: pad }),
      envelope("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: pad, version: "1" } }),
      envelope("tools/list", { cursor: pad }),
    ]) {
      expect(Buffer.byteLength(payload)).toBeGreaterThan(MCP_BODY_LIMIT);
      const res = await inject(payload);
      expect([res.statusCode, res.json()], payload.slice(0, 60)).toEqual([413, { error: MCP_BIG_ONLY_BUILDS }]);
    }
    expect((await db.select().from(docs).where(eq(docs.title, "Too big a doc"))).length).toBe(before);
    expect(w.rt.uploads.inFlight).toBe(0);
  });

  it("a big batch array (or any big body that isn't an object) is refused from its first byte, before the rest is read", async () => {
    const docId = await modelDoc(w, "Batch");
    const length = 11_000_000;
    expect(length).toBeLessThanOrEqual(mcpModelBodyLimit(8 * 1024 * 1024));
    const one = callOf("add_model_build", { docId, source: null, stlBase64: b64(TRI) });
    for (const [first, error] of [[`[${one},`, BATCHES_NOT_SUPPORTED], [`  \r\n\t[${one}`, BATCHES_NOT_SUPPORTED], [`"${"A".repeat(100)}`, ONE_MESSAGE]] as const) {
      const r = raw(w, length, first); // 11 MB declared, a hundred-odd bytes sent
      const a = await pending(r.answer, 3000);
      expect(a, JSON.stringify(first.slice(0, 8))).toEqual(expect.objectContaining({ status: 400, body: JSON.stringify({ error }) }));
      expect(await pending(r.closed, 3000), "the connection closes: the rest of the body is never read").not.toBe("pending");
      await until(() => w.rt.uploads.inFlight === 0, 3000, "the slot given back");
    }
    expect(await db.select().from(modelBuilds).where(eq(modelBuilds.docId, docId))).toEqual([]);
  });

  it("a body with no Content-Length is cut at 64 KB as it arrives, and takes no upload slot", async () => {
    const docId = await modelDoc(w, "Chunked, no slot");
    const body = callOf("add_model_build", { docId, source: null, stlBase64: b64(voxelStl()) });
    const slots = w.rt.uploads;
    const take = slots.take.bind(slots);
    let taken = 0;
    slots.take = (who: string) => { taken += 1; return take(who); };
    try {
      const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest({
          host: "127.0.0.1", port: ports.get(w), method: "POST", path: MCP_PATH,
          headers: { authorization: `Bearer ${w.key}`, "content-type": "application/json", accept: "application/json, text/event-stream", "transfer-encoding": "chunked" },
        }, (r) => {
          let text = "";
          r.on("data", (c) => { text += c; });
          r.on("end", () => resolve({ status: r.statusCode ?? 0, body: text }));
        });
        req.on("error", reject);
        for (let i = 0; i < body.length; i += 8192) req.write(body.slice(i, i + 8192));
        req.end();
      });
      expect([res.status, JSON.parse(res.body)]).toEqual([413, { error: MCP_UNMEASURED_BODY }]);
      expect(taken, "no upload slot was asked for").toBe(0);
      expect(slots.inFlight).toBe(0);
    } finally {
      slots.take = take;
    }
    expect(await db.select().from(modelBuilds).where(eq(modelBuilds.docId, docId))).toEqual([]);
  });
});

describe("card #17, 3: a stalled upload, and MCP's share of the upload slots", () => {
  const stalled = `add_model_build's body stopped arriving: nothing came for ${SLOW_STALL_MS / 1000} s, so the call was cut; send it again`;

  it("a big body that stops arriving for stallMs is cut (408) and its slot given back; one that keeps coming goes through", async () => {
    const docId = await modelDoc(slow, "Stalls");
    const body = Buffer.from(callOf("add_model_build", { docId, source: null, stlBase64: b64(voxelStl()) }));
    for (const first of [Buffer.alloc(0), body.subarray(0, Math.floor(body.length / 2))]) {
      const r = raw(slow, body.length, first);
      await until(() => slow.rt.uploads.inFlight === 1, 3000, "the slot taken");
      const a = await pending(r.answer, SLOW_STALL_MS * 8);
      expect(a, `after ${first.length} bytes`).toEqual(expect.objectContaining({ status: 408, body: JSON.stringify({ error: stalled }) }));
      expect(await pending(r.closed, 3000), "the connection is closed").not.toBe("pending");
      await until(() => slow.rt.uploads.inFlight === 0, 3000, "the slot given back");
    }
    expect(await db.select().from(modelBuilds).where(eq(modelBuilds.docId, docId))).toEqual([]);
    // A body that trickles in four pieces, each gap under stallMs, is never cut.
    const r = raw(slow, body.length);
    const quarter = Math.ceil(body.length / 4);
    for (let i = 0; i < 4; i++) {
      await new Promise((res) => setTimeout(res, SLOW_STALL_MS / 3));
      r.socket.write(body.subarray(i * quarter, (i + 1) * quarter));
    }
    const a = await r.answer;
    expect(a === "closed" ? a : a.status).toBe(200);
    r.socket.destroy();
    await until(() => slow.rt.uploads.inFlight === 0);
  });

  it("MCP holds at most 1 of the 2 site-wide slots: a second MCP call is 503 while a person's REST PUT still gets the other", async () => {
    const docId = await modelDoc(w, "Fair share");
    const body = Buffer.from(callOf("add_model_build", { docId, source: null, stlBase64: b64(voxelStl()) }));
    const held = raw(w, body.length); // one MCP upload holding its slot, its body not sent
    await until(() => w.rt.uploads.inFlight === 1, 3000, "the first slot taken");
    try {
      const second = raw(w, body.length); // the same agent: under its own 2, so only MCP's share refuses it
      const a = await pending(second.answer, 3000);
      expect(a).toEqual(expect.objectContaining({ status: 503, body: JSON.stringify({ error: S.uploadsBusy }) }));
      expect((a as Answer).headers).toMatch(/retry-after: 1/i);
      second.socket.destroy();
      const small = await mcpCall(w.app, w.key, "add_model_build", { docId, source: null, stlBase64: b64(TRI) });
      expect(small.text.startsWith(`503: ${S.uploadsBusy}`), small.text).toBe(true);
      // A person's REST upload takes the site's other slot.
      const doc = await makeModel(w, w.o);
      const started = await startBuild(w, w.o, doc, TRI, { source: null });
      const put = await putFile(w.app, w.o, started.build.id, TRI);
      expect(put.statusCode, put.body).toBe(200);
    } finally {
      held.socket.destroy();
    }
    await until(() => w.rt.uploads.inFlight === 0, 3000, "the held slot given back");
    const after = await mcpCall(w.app, w.key, "add_model_build", { docId, source: null, stlBase64: b64(TRI) });
    expect(after.isError, after.text).toBe(false);
  });
});

describe("card #17, 5: nothing of the value comes back or is logged", () => {
  it("the strict-base64 400 never echoes its input (a marker string), small or big, nor does the source's 400", async () => {
    const docId = await modelDoc(w, "Marker");
    const marker = "CARD17zqxMARKER";
    logLines.length = 0;
    const answers: string[] = [];
    for (const stlBase64 of [`QUJD${marker}-_`, `${marker}~${"A".repeat(80 * 1024)}~${marker}`, `data:model/stl;base64,${marker}`]) {
      const r = await mcpCall(w.app, w.key, "add_model_build", { docId, source: null, stlBase64 });
      expect(r.text).toBe(`400: ${STL_BASE64_RULE}`);
      answers.push(r.text);
    }
    const src = await mcpCall(w.app, w.key, "add_model_build", { docId, source: `${marker}${"s".repeat(49 * 1024)}`, sourceVersion: 1, stlBase64: b64(TRI) });
    expect(src.text).toBe(`400: ${SOURCE_PER_CALL}`);
    answers.push(src.text);
    // A build that goes through with the marker in its source: the source is stored (REST's), never logged.
    const ok = await mcpCall(w.app, w.key, "add_model_build", { docId, source: `// ${marker}`, stlBase64: b64(TRI) });
    answers.push(ok.text);
    expect(logLines.length, "the log has lines to look at").toBeGreaterThan(0);
    for (const l of logLines) expect(l.includes(marker), l.slice(0, 200)).toBe(false);
    for (const a of answers.slice(0, 4)) expect(a.includes(marker)).toBe(false);
    expect(await db.select().from(modelBuilds).where(eq(modelBuilds.docId, docId))).toHaveLength(ok.isError ? 0 : 1);
  });
});

describe("card #17, 6: read_doc's model is list_docs' DocSummary.model", () => {
  it("the same shape and values, before and after a build", async () => {
    const docId = await modelDoc(w, "Same shape");
    const entry = async () => ((JSON.parse((await mcpCall(w.app, w.key, "list_docs", { roomId: w.roomId, kind: "model" })).text) as DocsPage)
      .docs.find((d) => d.id === docId)!.model);
    const read = async () => JSON.parse((await mcpCall(w.app, w.key, "read_doc", { docId })).text).model;
    expect(await entry()).toEqual({ lang: "cadquery" });
    expect(await read()).toEqual(await entry());
    const built = await mcpCall(w.app, w.key, "add_model_build", { docId, source: null, stlBase64: b64(TRI) });
    expect(built.isError, built.text).toBe(false);
    const listed = await entry();
    expect(listed).toEqual({ lang: "cadquery", latestNumber: 1, latestAt: expect.any(String) });
    expect(await read()).toEqual(listed);
  });
});

describe("card #17, 8: the words name model only where models are on", () => {
  async function words(x: ModelWorld) {
    const res = await x.app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${x.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: envelope("tools/list", {}),
    });
    const tools = res.json().result.tools as { name: string; description: string; inputSchema: unknown }[];
    return Object.fromEntries(["list_docs", "read_doc", "create_doc"].map((n) => {
      const t = tools.find((x2) => x2.name === n)!;
      return [n, `${t.description}\n${JSON.stringify(t.inputSchema)}`];
    }));
  }

  it("models off: list_docs, read_doc and create_doc never say model; models on: each does", async () => {
    const { db: offDb, close: offClose } = await testDb();
    const off = await modelWorld(offDb, { app: { models: { enabled: false } } });
    try {
      for (const [name, text] of Object.entries(await words(off))) expect(text, name).not.toMatch(/model/i);
    } finally {
      await off.app.close();
      await offClose();
    }
    for (const [name, text] of Object.entries(await words(w))) expect(text, name).toMatch(/\bmodel\b/);
  });
});
