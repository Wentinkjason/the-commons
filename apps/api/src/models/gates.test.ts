// What: MODEL-DOCS-SPEC CAD1c part 1, the file PUT's gate before the body (models/gate.ts) on a real listening server
// (127.0.0.1, a port the system picks), with raw sockets that send a PUT's head and hold its body back. Four uploads
// (two members, two each) hold their bodies half-sent and take the 4 site-wide slots; five more PUTs send no body at
// all and are still answered: another member's PUT on someone's build (404 `Build not found`), a wrong content type
// (415), a wrong Content-Length (400 with the declared size), the 3rd from one member (429 `Slow down`) and one from a
// third member (503, Retry-After: 1). The walker never runs for any of them and the server's buffers grow by no more
// than the four half-bodies it is reading. A socket closed mid-body frees its slot; the held ones finish and are ready.
// Why: the spec's "the gate refuses before the body (a store spy sees nothing; the heap grows by no more than the
// in-flight cap with 9 withheld bodies)". app.inject can't hold a body back; a real socket can, and an answer to a PUT
// whose body never came is the proof that nothing waited on the body.
// How to tell it works: `npm test -w apps/api -- models/gates`.
// (CAD1c part 2: the default site-wide number is now 2 after the memory measurement; this file sets 4 to keep its case.)
// What makes it stale: the in-flight numbers (2 per member, 4 site-wide; CAD1c's memory measurement may drop the site
// to 2), part 2's disk level 3 at the gate, HTTP/2, a proxy in front. The pattern is files/gates.test.ts's.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, type AddressInfo, type Socket } from "node:net";
import { eq } from "drizzle-orm";
import { MODEL_SENTENCES as S, SESSION_COOKIE, notDeclaredSize, walkStl, type ModelWalk } from "@commons/shared";
import type { Db } from "../db/index.js";
import { modelBlobs, modelBuilds } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { makeModel, modelWorld, startBuild, stl, type ModelWorld } from "../testing/models.js";

/** A valid binary STL of about 1 MB (20,000 small triangles). */
const FILE = stl(Array.from({ length: 20_000 }, (_, i) => [i % 100, 0, 0, i % 100 + 1, 0, 0, i % 100, 1, 1]));
const BYTES = Buffer.from(FILE);
const HALF = Math.floor(FILE.length / 2);
const sockets: Socket[] = [];

let db: Db;
let close: () => Promise<void>;
let w: ModelWorld;
let port = 0;
const spy = { calls: 0 };
const watched = (b: Uint8Array): ModelWalk => {
  spy.calls += 1;
  return walkStl(b);
};

beforeAll(async () => {
  ({ db, close } = await testDb());
  // The gate's mechanics with 4 site-wide slots (the spec's first number; the measurement made the default 2).
  w = await modelWorld(db, { runtime: { walk: watched, limits: { uploadsSite: 4 } } });
  await w.app.listen({ port: 0, host: "127.0.0.1" });
  port = (w.app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  for (const s of sockets) s.destroy();
  await w?.app.close();
  await close?.();
});

interface Held { socket: Socket; answer: Promise<string>; finish: () => void }

/** A raw PUT of a build's STL: the head (headers as given), then `send` bytes of the body, the rest held back. */
function rawPut(p: Person, buildId: string, send: number, headers: Record<string, string> = {}): Held {
  const socket = connect(port, "127.0.0.1");
  sockets.push(socket);
  let got = "";
  const answer = new Promise<string>((resolve) => {
    socket.on("data", (d) => {
      got += d.toString("latin1");
      if (/\r\n\r\n/.test(got)) {
        const m = /content-length: (\d+)/i.exec(got);
        const body = got.split("\r\n\r\n")[1] ?? "";
        if (!m || body.length >= Number(m[1])) resolve(got);
      }
    });
    socket.on("close", () => resolve(got));
    socket.on("error", () => resolve(got || "RESET"));
  });
  const head = { "Content-Type": "application/octet-stream", "Content-Length": String(FILE.length), ...headers };
  socket.write([
    `PUT /api/v1/model-builds/${buildId}/files/stl HTTP/1.1`, "Host: 127.0.0.1", `Cookie: ${SESSION_COOKIE}=${p.sid}`, "X-Commons: 1",
    ...Object.entries(head).map(([k, v]) => `${k}: ${v}`), "", "",
  ].join("\r\n"));
  if (send > 0) socket.write(BYTES.subarray(0, send));
  return { socket, answer, finish: () => socket.write(BYTES.subarray(send)) };
}

const status = (raw: string) => Number(/^HTTP\/1\.1 (\d{3})/.exec(raw)?.[1] ?? 0);
const header = (raw: string, name: string) => new RegExp(`^${name}: (.*)$`, "im").exec(raw)?.[1]?.trim();
const bodyOf = (raw: string) => JSON.parse(raw.split("\r\n\r\n")[1] || "null");

async function until(what: string, f: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("the gate before the body (models/gate.ts) on real sockets", () => {
  it("4 held uploads take the 4 slots; 5 more with no body sent are answered; nothing is walked or stored for them", async () => {
    const third = await person(w.app);
    const code = (await w.o.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    expect((await third.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    const doc = await makeModel(w);
    const start = async (p: Person) => (await startBuild(w, p, doc, FILE, { source: null })).build.id;
    const o = [await start(w.o), await start(w.o), await start(w.o)];
    const m = [await start(w.m), await start(w.m)];
    const t = await start(third);
    const before = process.memoryUsage().arrayBuffers;
    const walked = spy.calls;

    // Two members, two uploads each, half of each body sent: the 4 site-wide slots.
    const held = [rawPut(w.o, o[0], HALF), rawPut(w.o, o[1], HALF), rawPut(w.m, m[0], HALF), rawPut(w.m, m[1], HALF)];
    await until("4 slots taken", () => w.rt.uploads.inFlight === 4);

    // Five more, not a byte of body sent, each answered from the gate.
    const refusals: [Held, number, unknown][] = [
      [rawPut(w.m, o[2], 0), 404, { error: S.buildNotFound }], // someone else's build
      [rawPut(w.o, o[2], 0, { "Content-Type": "text/plain" }), 415, { error: S.octetStream }],
      [rawPut(w.o, o[2], 0, { "Content-Length": String(FILE.length + 1) }), 400, { error: notDeclaredSize(FILE.length) }],
      [rawPut(w.o, o[2], 0), 429, { error: S.slowDown, retryAfter: 1 }], // the 3rd from one member
      [rawPut(third, t, 0), 503, { error: S.uploadsBusy }], // the 5th site-wide
    ];
    for (const [h, code, body] of refusals) {
      const raw = await h.answer;
      expect(status(raw), raw.slice(0, 200)).toBe(code);
      expect(bodyOf(raw)).toEqual(body);
      if (code === 503) expect(header(raw, "retry-after")).toBe("1");
      h.socket.destroy();
    }
    expect(w.rt.uploads.inFlight).toBe(4);
    expect(spy.calls, "the walker ran for a refused PUT").toBe(walked);
    for (const id of [o[2], t]) {
      expect(await db.select({ f: modelBlobs.format }).from(modelBlobs).where(eq(modelBlobs.buildId, id))).toEqual([]);
      expect((await db.select().from(modelBuilds).where(eq(modelBuilds.id, id)))[0].state).toBe("uploading");
    }
    // Memory: what the server holds is the 4 half-bodies it is reading (2 MiB of slack for buffers and the test's own).
    const grown = process.memoryUsage().arrayBuffers - before;
    expect(grown, `array buffers grew by ${grown} bytes`).toBeLessThan(4 * FILE.length + 2 * 1024 * 1024);

    // A socket closed mid-body frees its slot, once; then the third member's upload goes through whole.
    held[0].socket.destroy();
    await until("the slot freed", () => w.rt.uploads.inFlight === 3);
    const late = rawPut(third, t, FILE.length);
    const lateRaw = await late.answer;
    expect(status(lateRaw), lateRaw.slice(0, 300)).toBe(200);
    expect(bodyOf(lateRaw)).toMatchObject({ format: "stl", state: "ready", build: { state: "ready", triangles: 20_000 } });
    late.socket.destroy();

    // The held ones finish and are ready; every slot comes back.
    for (const h of held.slice(1)) h.finish();
    const answers = await Promise.all(held.slice(1).map((h) => h.answer));
    expect(answers.map(status)).toEqual([200, 200, 200]);
    for (const h of held) h.socket.destroy();
    await until("every slot back", () => w.rt.uploads.inFlight === 0);
    // The build whose socket was cut is still uploading and takes its file now.
    const again = rawPut(w.o, o[0], FILE.length);
    expect(status(await again.answer)).toBe(200);
    again.socket.destroy();
  }, 30_000);
});
