// What: the upload pipeline's integrity through the app (PGlite, files on in a temp folder): a published file survives a
// cleanup error after its commit (and the sweeper removes the leftover later); a final update that fails before or after
// its commit (rolled back only when surely not committed); two pieces at one offset with different bytes (the 409 has
// written nothing, the stored picture is the acknowledged bytes); a thumbnail that arrives while its picture is being
// checked (refused, the check's thumbnail kept); and a start with no fresh disk reading (503, nothing reserved). The
// piece and thumbnail races run on a real listening socket (127.0.0.1, a port the system picks), because only a body
// held back puts two requests past the gate at once, as files/gates.test.ts does.
// Why: a ready row must never point at deleted bytes, and a stored picture must be exactly the bytes the server
// acknowledged. Each case here failed on the code before files/uploads.ts split its completion at the commit, took the
// upload's lock for pieces, thumbnails and the claim, and refused starts on a stale disk reading.
// How to tell it works: `npm test -w apps/api -- files/upload-integrity`.
// What makes it stale: the temp names (runtime.ts tempPaths), the upload protocol, a second API process (the upload's
// lock is in memory: see runtime.ts uploadLocks), diskStaleMs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { connect, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { FILES_SENTENCES as S, SESSION_COOKIE, type LiveFileView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { files } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import type { Ctx } from "../core/common.js";
import { adminUsage } from "./admin.js";
import { LocalDiskStore } from "./local-store.js";
import { HALF_USED_DISK, KeyedLock } from "./runtime.js";
import { fileKeys } from "./store.js";
import { sweepTemp } from "./sweep.js";
import { walkPicture } from "./sniff.js";

const here = dirname(fileURLToPath(import.meta.url));
const fx = (name: string) => readFileSync(join(here, "fixtures", name));
const PNG = fx("chrome-canvas.png"); // 160 x 120
const THUMB = fx("chrome-canvas.jpg"); // 160 x 120: fits the picture
const OTHER_THUMB = fx("gray16.png"); // 48 x 32: a still picture, another thumbnail
const HOUR = 60 * 60_000;

/** A local store whose next put can be held at its start (a completion then sits in `checking`, its walk done). */
class PausableStore extends LocalDiskStore {
  private held: { entered: () => void; hold: Promise<void> } | null = null;
  /** Called after each put (the final update is the next database call a completion makes). */
  afterPut: (() => void) | null = null;
  pauseNextPut(): { inPut: Promise<void>; release: () => void } {
    let entered!: () => void;
    let release!: () => void;
    const inPut = new Promise<void>((r) => { entered = r; });
    const hold = new Promise<void>((r) => { release = r; });
    this.held = { entered, hold };
    return { inPut, release };
  }
  override async put(key: string, source: string | Readable, size: number): Promise<void> {
    const h = this.held;
    this.held = null;
    if (h) {
      h.entered();
      await h.hold;
    }
    await super.put(key, source, size);
    this.afterPut?.();
  }
}

/** The database as the app sees it, with one completion's final transaction made to fail before or after its commit. */
const commitFault: { mode: null | "before" | "after" } = { mode: null };
function faultyDb(db: Db): Db {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === "transaction" && commitFault.mode) {
        const mode = commitFault.mode;
        commitFault.mode = null; // one transaction only
        return async (fn: Parameters<Db["transaction"]>[0]) => {
          if (mode === "before") throw new Error("the connection closed before COMMIT");
          await target.transaction(fn);
          throw new Error("the connection closed after COMMIT, its answer lost");
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let store: PausableStore;
let app: ReturnType<typeof buildApp>;
let port = 0;
let scratch = "";
const sockets: Socket[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  store = new PausableStore(tf.root);
  app = buildApp({ db: faultyDb(db), badKeyLimiter: new LoginLimiter(100_000), files: { ...tf.files, store } });
  await app.listen({ port: 0, host: "127.0.0.1" });
  port = (app.server.address() as AddressInfo).port;
  scratch = mkdtempSync(join(tmpdir(), "commons-integrity-test-"));
}, 60_000);
afterAll(async () => {
  for (const s of sockets) s.destroy();
  await app?.close();
  await store?.closeStreams();
  await tf?.close();
  await close?.();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const send = (p: Person, url: string, bytes: Buffer) => app.inject({
  method: "PUT", url: `/api/v1/${url}`, payload: bytes,
  headers: { "x-commons": "1", "content-type": "application/octet-stream" }, cookies: { [SESSION_COOKIE]: p.sid },
});
async function started(p: Person, roomId: string, size: number): Promise<string> {
  const res = await p.req("POST", `rooms/${roomId}/uploads`, { size });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}
/** Started with every byte of PNG in, not completed. */
async function uploaded(p: Person, roomId: string): Promise<string> {
  const id = await started(p, roomId, PNG.length);
  expect((await send(p, `uploads/${id}/bytes?offset=0`, PNG)).statusCode).toBe(200);
  return id;
}
const rowOf = async (id: string) => (await db.select().from(files).where(eq(files.id, id)))[0];
let n = 0;
/** What the walker stores for `bytes` (the copy a correct upload must equal). */
async function walked(bytes: Buffer): Promise<Buffer> {
  const src = join(scratch, `${++n}.in`);
  const dst = join(scratch, `${n}.out`);
  writeFileSync(src, bytes);
  await walkPicture(src, dst);
  return readFileSync(dst);
}
async function storedBytes(id: string, which: "original" | "thumb" = "original"): Promise<Buffer | null> {
  const got = await tf.store.get(fileKeys(id)[which]);
  if (!got) return null;
  const chunks: Buffer[] = [];
  for await (const c of got.stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** A raw PUT on a real socket: the head now (it meets the gate), the body only when `finish` is called. */
function held(p: Person, path: string, body: Buffer): { answer: Promise<string>; finish: () => void } {
  const socket = connect(port, "127.0.0.1");
  sockets.push(socket);
  let got = "";
  const answer = new Promise<string>((resolve) => {
    socket.on("data", (d) => {
      got += d.toString("latin1");
      const m = /content-length: (\d+)/i.exec(got);
      const parts = got.split("\r\n\r\n");
      if (parts.length > 1 && /^HTTP\/1\.1 204/.test(got)) resolve(got); // no body to wait for
      if (m && parts.length > 1 && parts[1].length >= Number(m[1])) resolve(got);
    });
    socket.on("close", () => resolve(got));
    socket.on("error", () => resolve(got || "RESET"));
  });
  socket.write([
    `PUT /api/v1/${path} HTTP/1.1`, "Host: 127.0.0.1", `Cookie: ${SESSION_COOKIE}=${p.sid}`, "X-Commons: 1",
    "Content-Type: application/octet-stream", `Content-Length: ${body.length}`, "", "",
  ].join("\r\n"));
  return { answer, finish: () => socket.write(body) };
}
const status = (raw: string) => Number(/^HTTP\/1\.1 (\d{3})/.exec(raw)?.[1] ?? 0);
const bodyOf = (raw: string) => JSON.parse(raw.split("\r\n\r\n")[1] || "null");
async function until(what: string, f: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("a completion's failures before and after its commit", () => {
  it("a published file survives a temp cleanup that fails after the commit; the sweeper removes the leftover later", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const id = await uploaded(p, roomId);
    // One of the temp names can't be removed after the commit (a folder in its place: rm refuses it, as a scanner's
    // EBUSY or an EIO would).
    const t = app.filesRuntime!.tempPaths(id);
    mkdirSync(t.thumbIn, { recursive: true });
    writeFileSync(join(t.thumbIn, "busy"), "x");
    const done = await p.req("POST", `uploads/${id}/complete`, {});
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ id, pending: true, width: 160, height: 120 });
    const row = await rowOf(id);
    expect(row.state).toBe("ready");
    expect(row.storageKey).toBe(fileKeys(id).original);
    expect((await storedBytes(id))?.equals(await walked(PNG))).toBe(true);
    expect(existsSync(t.original)).toBe(false); // the other temp names went
    expect(existsSync(t.thumbIn)).toBe(true); // the one that couldn't is left for the sweeper
    // A retry answers the same view (nothing was undone).
    expect((await p.req("POST", `uploads/${id}/complete`, {})).json()).toEqual(done.json());

    // The sweeper's temp pass, two days on: the entry it can't remove is logged and left, the others still go.
    const stray = join(tf.root, "tmp", "0".repeat(32));
    writeFileSync(stray, "an abandoned upload's bytes");
    const old = new Date(Date.now() - 49 * HOUR);
    utimesSync(stray, old, old);
    utimesSync(t.thumbIn, old, old);
    const later = Date.now() + 49 * HOUR;
    expect(await sweepTemp(db, app.filesRuntime!, later)).toBe(1);
    expect(existsSync(stray)).toBe(false);
    expect(existsSync(t.thumbIn)).toBe(true);
    // Once the name can be removed, the next run removes it; the published file is untouched throughout.
    rmSync(t.thumbIn, { recursive: true, force: true });
    writeFileSync(t.thumbIn, "left over");
    utimesSync(t.thumbIn, old, old);
    expect(await sweepTemp(db, app.filesRuntime!, later)).toBe(1);
    expect(existsSync(t.thumbIn)).toBe(false);
    expect(await tf.store.exists(fileKeys(id).original)).toBe(true);
    expect((await rowOf(id)).state).toBe("ready");
  });

  it("a final update whose answer is lost after it committed keeps the stored copy; the retry answers ready", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const id = await uploaded(p, roomId);
    store.afterPut = () => { commitFault.mode = "after"; store.afterPut = null; };
    const done = await p.req("POST", `uploads/${id}/complete`, {});
    expect(done.statusCode).toBe(500); // the request can't know it committed
    const row = await rowOf(id);
    expect(row.state).toBe("ready");
    expect((await storedBytes(id))?.equals(await walked(PNG))).toBe(true);
    expect(existsSync(app.filesRuntime!.tempPaths(id).original)).toBe(false);
    const again = await p.req("POST", `uploads/${id}/complete`, {});
    expect(again.statusCode, again.body).toBe(200);
    expect((again.json() as LiveFileView).id).toBe(id);
    expect(await tf.store.exists(fileKeys(id).original)).toBe(true);
  });

  it("a final update that fails before its commit rolls back: nothing stored, the row `uploading`, the next complete succeeds", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const id = await uploaded(p, roomId);
    store.afterPut = () => { commitFault.mode = "before"; store.afterPut = null; };
    const done = await p.req("POST", `uploads/${id}/complete`, {});
    expect(done.statusCode).toBe(500);
    expect((await rowOf(id)).state).toBe("uploading");
    expect(await tf.store.exists(fileKeys(id).original)).toBe(false);
    expect(existsSync(app.filesRuntime!.tempPaths(id).original)).toBe(true); // the bytes kept for the next walk
    const again = await p.req("POST", `uploads/${id}/complete`, {});
    expect(again.statusCode, again.body).toBe(200);
    expect((await rowOf(id)).state).toBe("ready");
    expect((await storedBytes(id))?.equals(await walked(PNG))).toBe(true);
  });
});

describe("one writer at a time per upload", () => {
  it("two pieces at one offset with different bytes: the 409 has written nothing, and the stored picture is the 200's bytes", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const id = await started(p, roomId, PNG.length);
    const other = Buffer.alloc(PNG.length, 0x42);
    // Both heads reach the gate while `received` is 0, so both pass it; both bodies are held.
    const a = held(p, `uploads/${id}/bytes?offset=0`, PNG);
    const b = held(p, `uploads/${id}/bytes?offset=0`, other);
    const rt = app.filesRuntime!;
    await until("both pieces past the gate", () => rt.piecesInFlight.all === 2);
    a.finish();
    expect(status(await a.answer)).toBe(200);
    b.finish();
    const refused = await b.answer;
    expect(status(refused)).toBe(409);
    expect(bodyOf(refused)).toMatchObject({ received: PNG.length });
    expect(readFileSync(rt.tempPaths(id).original).equals(PNG)).toBe(true);
    const done = await p.req("POST", `uploads/${id}/complete`, {});
    expect(done.statusCode, done.body).toBe(200);
    expect((await storedBytes(id))?.equals(await walked(PNG))).toBe(true);
    expect(rt.uploadLocks.size).toBe(0);
  });

  it("a thumbnail that arrives while its picture is being checked is refused, and the check keeps the thumbnail it walked", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const id = await uploaded(p, roomId);
    expect((await send(p, `uploads/${id}/thumb`, THUMB)).statusCode).toBe(204);
    const late = held(p, `uploads/${id}/thumb`, OTHER_THUMB); // its head passes the gate while the row is `uploading`
    const rt = app.filesRuntime!;
    await until("the thumbnail past the gate", () => rt.piecesInFlight.all === 1);
    const pause = store.pauseNextPut();
    const completing = p.req("POST", `uploads/${id}/complete`, {});
    await pause.inPut; // walked, the picture's put waiting: the row is `checking`
    expect((await rowOf(id)).state).toBe("checking");
    late.finish();
    const answer = await late.answer;
    expect(status(answer)).toBe(404);
    expect(bodyOf(answer)).toEqual({ error: S.uploadNotFound });
    pause.release();
    const done = await completing;
    expect(done.statusCode, done.body).toBe(200);
    expect((done.json() as LiveFileView).thumb).toEqual({ width: 160, height: 120, size: (await storedBytes(id, "thumb"))!.length });
    const t = rt.tempPaths(id);
    for (const path of [t.thumb, t.thumbIn, t.thumbWalked]) expect(existsSync(path), path).toBe(false);
  });

  it("KeyedLock: one holder per key in arrival order, other keys don't wait, a throw frees the key, no entry kept", async () => {
    const lock = new KeyedLock();
    const order: string[] = [];
    let openA!: () => void;
    const gateA = new Promise<void>((r) => { openA = r; });
    const a1 = lock.run("a", async () => { order.push("a1 in"); await gateA; order.push("a1 out"); });
    const a2 = lock.run("a", async () => { order.push("a2"); throw new Error("boom"); }).then(() => "resolved", (e: Error) => e.message);
    const a3 = lock.run("a", async () => { order.push("a3"); return 3; });
    const b = lock.run("b", async () => { order.push("b"); });
    await b;
    expect(order).toEqual(["a1 in", "b"]);
    expect(lock.size).toBe(1);
    openA();
    await a1;
    expect(await a2).toBe("boom");
    expect(await a3).toBe(3);
    expect(order).toEqual(["a1 in", "b", "a1 out", "a2", "a3"]);
    expect(lock.size).toBe(0);
  });
});

describe("a start needs a fresh disk reading", () => {
  let failing = false;
  let ms = Date.now();
  let app2: ReturnType<typeof buildApp>;
  beforeAll(async () => {
    // The same database and folder (so the sentinel matches), its own probe and clock.
    app2 = buildApp({
      db, clock: () => new Date(ms), badKeyLimiter: new LoginLimiter(100_000),
      files: { ...tf.files, disk: { probe: async () => { if (failing) throw new Error("statfs: EIO"); return HALF_USED_DISK; } } },
    });
    await app2.ready();
  });
  afterAll(async () => { await app2?.close(); });

  const rowsIn = async (roomId: string) => (await db.select().from(files).where(eq(files.roomId, roomId))).length;

  it("with no reading at all (the probe failing from the start), a start is 503 and reserves nothing; chat still works", async () => {
    const p = await person(app2);
    const roomId = await roomWith(p);
    // An app whose probe has never answered: no reading at all.
    const lonely = buildApp({
      db, clock: () => new Date(ms), badKeyLimiter: new LoginLimiter(100_000),
      files: { ...tf.files, disk: { probe: async () => { throw new Error("statfs: EIO"); } } },
    });
    try {
      await lonely.ready();
      await lonely.filesRuntime!.check(db);
      expect(lonely.filesRuntime!.available()).toBe(true);
      expect(lonely.filesRuntime!.disk).toBeUndefined();
      const as = (method: "POST", url: string, payload: object) => lonely.inject({
        method, url: `/api/v1/${url}`, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: p.sid }, payload,
      });
      const res = await as("POST", `rooms/${roomId}/uploads`, { size: 1024 * 1024 });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: S.unavailable });
      expect(res.headers["retry-after"]).toBe("30");
      expect(await rowsIn(roomId)).toBe(0);
      expect((await as("POST", `rooms/${roomId}/messages`, { body: "still talking" })).statusCode).toBe(201);
    } finally {
      await lonely.close();
    }
  });

  it("a failing probe: the last good reading carries starts for 5 minutes, then they stop until a reading comes back", async () => {
    const p = await person(app2);
    const roomId = await roomWith(p);
    const rt = app2.filesRuntime!;
    await rt.check(db); // a good reading now
    expect(rt.diskFresh()).toBe(true);
    failing = true;
    try {
      ms += 5 * 60_000; // exactly the grace: still fresh
      expect((await p.req("POST", `rooms/${roomId}/uploads`, { size: 10 })).statusCode).toBe(201);
      ms += 1;
      const stale = await p.req("POST", `rooms/${roomId}/uploads`, { size: 10 });
      expect(stale.statusCode).toBe(503);
      expect(stale.json()).toEqual({ error: S.unavailable });
      await rt.check(db); // the 30 s check fails too: still stale
      expect((await p.req("POST", `rooms/${roomId}/uploads`, { size: 10 })).statusCode).toBe(503);
      expect(await rowsIn(roomId)).toBe(1);
      expect((await adminUsage({ db } as Ctx, rt, null)).state).toBe("stopped"); // the admin's page says uploads stopped
    } finally {
      failing = false;
    }
    // The start reads the disk itself: the first good reading lets starts in again.
    expect((await p.req("POST", `rooms/${roomId}/uploads`, { size: 10 })).statusCode).toBe(201);
    expect(await rowsIn(roomId)).toBe(2);
    expect((await adminUsage({ db } as Ctx, rt, null)).state).toBe("ok");
  });
});
