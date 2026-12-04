// What: UPLOADS-SPEC F1c part 1's protocol through the app (PGlite, app.inject, files on in one temp folder): start,
// pieces, the thumbnail, complete (the state machine and every refusal that ends an upload), resume, cancel, my list and
// the room's usage, with every sentence part 1 answers.
// Why: the spec's test list for files/upload.test.ts, plus the start's and the gate's sentences (the gate's slots are in
// files/gates.test.ts, the quota matrix in F1c part 2's files/limits.test.ts).
// How to tell it works: `npm test -w apps/api -- files/upload`. Broken by hand when written (2026-12-03): the gate's
// offset check removed ("a wrong offset" and "a piece sent twice" fail), the single-advance UPDATE's `received = offset`
// removed ("two pieces at one offset" fails).
// What makes it stale: F1c part 2 (quota and disk refusals get their own file), F1d (attach: a ready file stops being
// pending), F1e (files.who set through PATCH /rooms/:id/settings instead of the database here).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import { and, eq } from "drizzle-orm";
import {
  continueFrom, FILES_SENTENCES as S, fileTooBig, notFinished, pictureTooLarge, SESSION_COOKIE, uploadsGoing,
  type LiveFileView, type UploadView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, files, fileTombstones, rooms } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { LocalDiskStore } from "./local-store.js";
import { fileKeys } from "./store.js";
import { walkPicture } from "./sniff.js";

const here = dirname(fileURLToPath(import.meta.url));
const fx = (name: string) => readFileSync(join(here, "fixtures", name));
const PNG = fx("chrome-canvas.png"); // 160 x 120
const THUMB = fx("chrome-canvas.jpg"); // 160 x 120: the same aspect
const WIDE_THUMB = fx("gray16.png"); // 48 x 32: not the picture's aspect
const KiB = 1024;
const MiB = 1024 * KiB;

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let t = Date.parse("2026-12-03T12:00:00.000Z");
const clock = () => new Date(t);
let app: ReturnType<typeof buildApp>;
let scratch = "";

const newApp = async (store?: LocalDiskStore) => {
  const a = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), files: { ...tf.files, ...(store ? { store } : {}) } });
  await a.ready();
  return a;
};

beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  app = await newApp();
  scratch = mkdtempSync(join(tmpdir(), "commons-upload-test-"));
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

type A = ReturnType<typeof buildApp>;
const cookie = (p: Person) => ({ [SESSION_COOKIE]: p.sid });
const json = (a: A, p: Person, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) =>
  a.inject({ method, url: `/api/v1/${url}`, headers: { "x-commons": "1" }, cookies: cookie(p), ...(payload !== undefined ? { payload: payload as object } : {}) });
const piece = (a: A, p: Person, id: string, offset: number | string | null, bytes: Buffer | Readable, headers: Record<string, string> = {}) =>
  a.inject({
    method: "PUT", url: `/api/v1/uploads/${id}/bytes${offset === null ? "" : `?offset=${offset}`}`,
    headers: { "x-commons": "1", "content-type": "application/octet-stream", ...headers }, cookies: cookie(p), payload: bytes,
  });
const thumb = (a: A, p: Person, id: string, bytes: Buffer) =>
  a.inject({ method: "PUT", url: `/api/v1/uploads/${id}/thumb`, headers: { "x-commons": "1", "content-type": "application/octet-stream" }, cookies: cookie(p), payload: bytes });

/** A fresh person in a fresh room (each test its own, so no one meets the 30-a-minute start window or 6 open uploads). */
async function fresh(others: Person[] = []) {
  const o = await person(app);
  const roomId = await roomWith(o, others);
  return { o, roomId };
}
async function start(p: Person, roomId: string, size: number, a: A = app): Promise<UploadView> {
  const res = await json(a, p, "POST", `rooms/${roomId}/uploads`, { size });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as UploadView;
}
/** Start, send `bytes` in pieces of `step`, complete. */
async function upload(p: Person, roomId: string, bytes: Buffer, opts: { step?: number; thumb?: Buffer; alt?: string } = {}) {
  const up = await start(p, roomId, bytes.length);
  const step = opts.step ?? 512 * KiB;
  for (let off = 0; off < bytes.length; off += step) {
    const res = await piece(app, p, up.id, off, bytes.subarray(off, off + step));
    expect(res.statusCode, res.body).toBe(200);
  }
  if (opts.thumb) expect((await thumb(app, p, up.id, opts.thumb)).statusCode).toBe(204);
  const done = await json(app, p, "POST", `uploads/${up.id}/complete`, opts.alt !== undefined ? { alt: opts.alt } : {});
  return { up, done };
}
/** What the walker stores for `bytes` (the deterministic copy a correct upload must equal). */
let n = 0;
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
const tempOf = (id: string) => join(tf.root, "tmp", id.replace(/-/g, ""));
const rowOf = async (id: string) => (await db.select().from(files).where(eq(files.id, id)))[0];
const auditsFor = async (id: string) =>
  (await db.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.target, `file:${id}`))).map((r) => r.action);

// ---------- PNG surgery for the refusal corpus (CRCs recomputed) ----------
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
/** The fixture PNG with its IHDR saying w x h. */
function pngSaying(w: number, h: number): Buffer {
  const ihdrData = Buffer.from(PNG.subarray(16, 29));
  ihdrData.writeUInt32BE(w, 0);
  ihdrData.writeUInt32BE(h, 4);
  return Buffer.concat([PNG.subarray(0, 8), pngChunk("IHDR", ihdrData), PNG.subarray(33)]);
}
/** The fixture PNG with an acTL right after IHDR (an APNG). */
const apng = () => Buffer.concat([PNG.subarray(0, 33), pngChunk("acTL", Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])), PNG.subarray(33)]);

const UPLOAD_KEYS = ["expiresAt", "id", "maxPiece", "received", "roomId", "size", "state"];
const PENDING_KEYS = ["createdAt", "expiresAt", "height", "id", "kind", "pending", "roomId", "size", "uploader", "width"];

describe("the upload protocol (UPLOADS-SPEC F1c part 1)", () => {
  it("start, three pieces, complete: the views' exact keys, the bytes stored as walked, temp bytes gone, audited", async () => {
    const { o, roomId } = await fresh();
    const up = await start(o, roomId, PNG.length);
    expect(Object.keys(up).sort()).toEqual(UPLOAD_KEYS);
    expect(up).toMatchObject({ roomId, size: PNG.length, received: 0, maxPiece: 524_288, state: "uploading" });
    expect(up.expiresAt).toBe(new Date(t + 10 * 60_000).toISOString()); // no byte 10 minutes after the start
    const cuts = [0, 6000, 12000, PNG.length];
    for (let i = 0; i < 3; i++) {
      const res = await piece(app, o, up.id, cuts[i], PNG.subarray(cuts[i], cuts[i + 1]));
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ received: cuts[i + 1] });
    }
    const resume = (await json(app, o, "GET", `uploads/${up.id}`)).json() as UploadView;
    expect(resume).toMatchObject({ received: PNG.length, state: "uploading" });
    expect(resume.expiresAt).toBe(new Date(t + 60 * 60_000).toISOString()); // no new byte for an hour
    const done = await json(app, o, "POST", `uploads/${up.id}/complete`, {});
    expect(done.statusCode, done.body).toBe(200);
    const view = done.json() as LiveFileView;
    expect(Object.keys(view).sort()).toEqual(PENDING_KEYS);
    expect(view).toMatchObject({ id: up.id, roomId, kind: "image", width: 160, height: 120, pending: true, uploader: { type: "user", id: o.id } });
    expect(view.expiresAt).toBe(new Date(t + 24 * 3600_000).toISOString());
    const stored = await storedBytes(up.id);
    expect(stored?.equals(await walked(PNG))).toBe(true);
    expect(view.size).toBe(stored!.length);
    expect(existsSync(tempOf(up.id))).toBe(false);
    expect(done.body).not.toMatch(/sha256|storage|declared|mime|f\/[0-9a-f]{2}\//);
    expect(await auditsFor(up.id)).toEqual(["file.start", "file.complete"]);
    expect((await json(app, o, "GET", `uploads/${up.id}`)).json()).toEqual({ error: S.uploadNotFound }); // finished: 404
  });

  it("a wrong offset is 409 with `received`; nothing is written", async () => {
    const { o, roomId } = await fresh();
    const up = await start(o, roomId, PNG.length);
    expect((await piece(app, o, up.id, 0, PNG.subarray(0, 1000))).statusCode).toBe(200);
    for (const off of [0, 999, 1001, 5000]) {
      const res = await piece(app, o, up.id, off, PNG.subarray(off, off + 100));
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: continueFrom(1000), received: 1000 });
    }
    expect(statSync(tempOf(up.id)).size).toBe(1000);
  });

  it("a piece sent twice is 409 and the bytes are unchanged", async () => {
    const { o, roomId } = await fresh();
    const up = await start(o, roomId, PNG.length);
    const first = PNG.subarray(0, 4000);
    expect((await piece(app, o, up.id, 0, first)).statusCode).toBe(200);
    const again = await piece(app, o, up.id, 0, Buffer.alloc(4000, 0xee)); // the same offset, other bytes
    expect(again.statusCode).toBe(409);
    expect(again.json().received).toBe(4000);
    expect(readFileSync(tempOf(up.id)).equals(first)).toBe(true);
  });

  it("two pieces at one offset fired together: one 200, one 409, and the file is right", async () => {
    const { o, roomId } = await fresh();
    const up = await start(o, roomId, PNG.length);
    const [a, b] = await Promise.all([piece(app, o, up.id, 0, PNG.subarray(0, 9000)), piece(app, o, up.id, 0, PNG.subarray(0, 9000))]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect((await piece(app, o, up.id, 9000, PNG.subarray(9000))).statusCode).toBe(200);
    expect((await json(app, o, "POST", `uploads/${up.id}/complete`, {})).statusCode).toBe(200);
    expect((await storedBytes(up.id))?.equals(await walked(PNG))).toBe(true);
  });

  it("a lying client (declares 1 KB, sends 512 KiB) is 400 and the temp file never grows past the declared size", async () => {
    const { o, roomId } = await fresh();
    const up = await start(o, roomId, 1024);
    const res = await piece(app, o, up.id, 0, Buffer.alloc(512 * KiB, 1));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: S.pastSize });
    expect(existsSync(tempOf(up.id))).toBe(false);
    expect((await piece(app, o, up.id, 0, Buffer.alloc(1000, 1))).statusCode).toBe(200);
    expect((await piece(app, o, up.id, 1000, Buffer.alloc(25, 1))).json()).toEqual({ error: S.pastSize });
    expect(statSync(tempOf(up.id)).size).toBe(1000);
  });

  it("524,289 bytes is 413 in Fastify's words, with nothing written", async () => {
    const { o, roomId } = await fresh();
    const up = await start(o, roomId, 2 * MiB);
    const res = await piece(app, o, up.id, 0, Buffer.alloc(524_289, 1));
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: "Request body is too large" });
    expect(existsSync(tempOf(up.id))).toBe(false);
    expect((await rowOf(up.id)).received).toBe(0);
  });

  it("the bytes route's sentences: 415 (JSON too), 411, 400s, 404 for anyone else's or an unknown id", async () => {
    const { o, roomId } = await fresh();
    const other = await person(app);
    const up = await start(o, roomId, 4000);
    const asJson = await app.inject({ method: "PUT", url: `/api/v1/uploads/${up.id}/bytes?offset=0`, headers: { "x-commons": "1" }, cookies: cookie(o), payload: { a: 1 } });
    expect(asJson.statusCode).toBe(415);
    expect(asJson.json()).toEqual({ error: S.octetStream });
    const text = await piece(app, o, up.id, 0, Buffer.from("hello"), { "content-type": "text/plain" });
    expect(text.json()).toEqual({ error: S.octetStream });
    const chunked = await piece(app, o, up.id, 0, Readable.from([Buffer.from("abc")]));
    expect(chunked.statusCode).toBe(411);
    expect(chunked.json()).toEqual({ error: S.lengthRequired });
    expect((await piece(app, o, up.id, null, Buffer.from("abc"))).json()).toEqual({ error: S.offsetRequired });
    for (const bad of ["abc", "-1", "1.5", "1e3"]) {
      const res = await piece(app, o, up.id, bad, Buffer.from("abc"));
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: S.offsetWhole });
    }
    expect((await piece(app, o, up.id, 0, Buffer.alloc(0))).json()).toEqual({ error: S.pieceEmpty });
    for (const [who, id] of [[other, up.id], [o, "00000000-0000-4000-8000-000000000123"], [o, "not-an-id"]] as const) {
      const res = await piece(app, who, id, 0, Buffer.from("abc"));
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: S.uploadNotFound });
    }
    expect(existsSync(tempOf(up.id))).toBe(false);
  });

  it("a restart (a new app on the same database and folder) between pieces resumes", async () => {
    const { o, roomId } = await fresh();
    const up = await start(o, roomId, PNG.length);
    expect((await piece(app, o, up.id, 0, PNG.subarray(0, 7000))).statusCode).toBe(200);
    const second = await newApp();
    try {
      const resumed = (await json(second, o, "GET", `uploads/${up.id}`)).json() as UploadView;
      expect(resumed.received).toBe(7000);
      expect((await piece(second, o, up.id, resumed.received, PNG.subarray(7000))).statusCode).toBe(200);
      const done = await json(second, o, "POST", `uploads/${up.id}/complete`, {});
      expect(done.statusCode, done.body).toBe(200);
    } finally {
      await second.close();
    }
    expect((await storedBytes(up.id))?.equals(await walked(PNG))).toBe(true);
  });

  it("a logout between the head and the body is refused (401) and nothing is counted", async () => {
    const o = await person(app);
    const roomId = await roomWith(o);
    const up = await start(o, roomId, 4000);
    const body = Readable.from((async function* () {
      await app.inject({ method: "POST", url: "/api/v1/auth/logout", headers: { "x-commons": "1" }, cookies: cookie(o) });
      yield Buffer.alloc(1000, 7);
    })());
    const res = await piece(app, o, up.id, 0, body, { "content-length": "1000" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Not signed in" });
    expect((await rowOf(up.id)).received).toBe(0);
  });

  it("complete twice gives the same view; complete before every byte is in is 409; GET then 404s", async () => {
    const { o, roomId } = await fresh();
    const up = await start(o, roomId, PNG.length);
    expect((await piece(app, o, up.id, 0, PNG.subarray(0, 100))).statusCode).toBe(200);
    const early = await json(app, o, "POST", `uploads/${up.id}/complete`, {});
    expect(early.statusCode).toBe(409);
    expect(early.json()).toEqual({ error: notFinished(100, PNG.length) });
    expect((await piece(app, o, up.id, 100, PNG.subarray(100))).statusCode).toBe(200);
    const one = await json(app, o, "POST", `uploads/${up.id}/complete`, { alt: "  a sketch  " });
    const two = await json(app, o, "POST", `uploads/${up.id}/complete`, {});
    expect(one.statusCode).toBe(200);
    expect(two.statusCode).toBe(200);
    expect(two.json()).toEqual(one.json());
    expect(one.json().alt).toBe("a sketch");
    expect((await auditsFor(up.id)).filter((a) => a === "file.complete")).toHaveLength(1);
  });

  it("complete's description: 500 characters, no agent key, a string", async () => {
    const { o, roomId } = await fresh();
    const up = await start(o, roomId, PNG.length);
    expect((await piece(app, o, up.id, 0, PNG)).statusCode).toBe(200);
    const long = await json(app, o, "POST", `uploads/${up.id}/complete`, { alt: "x".repeat(501) });
    expect(long.json()).toEqual({ error: S.altTooLong });
    const key = await json(app, o, "POST", `uploads/${up.id}/complete`, { alt: `see cmn_${"a".repeat(12)}_${"B".repeat(43)}` });
    expect(key.json()).toEqual({ error: S.altKey });
    const wrong = await json(app, o, "POST", `uploads/${up.id}/complete`, { alt: 5 });
    expect(wrong.statusCode).toBe(400);
    expect((await json(app, o, "POST", `uploads/${up.id}/complete`, { name: "x.png" })).json()).toEqual({ error: "Unknown field: name" });
    expect((await rowOf(up.id)).state).toBe("uploading"); // none of those started a walk
    expect((await json(app, o, "POST", `uploads/${up.id}/complete`, { alt: "x".repeat(500) })).statusCode).toBe(200);
  });

  it("cancel during complete is the 409, and the file ends ready", async () => {
    class PausingStore extends LocalDiskStore {
      release!: () => void;
      entered!: () => void;
      readonly hold = new Promise<void>((r) => { this.release = r; });
      readonly inPut = new Promise<void>((r) => { this.entered = r; });
      override async put(key: string, source: string | Readable, size: number) {
        this.entered();
        await this.hold;
        return super.put(key, source, size);
      }
    }
    const store = new PausingStore(tf.root);
    const paused = await newApp(store);
    try {
      const o = await person(paused);
      const roomId = await roomWith(o);
      const up = await start(o, roomId, PNG.length, paused);
      expect((await piece(paused, o, up.id, 0, PNG)).statusCode).toBe(200);
      const completing = json(paused, o, "POST", `uploads/${up.id}/complete`, {});
      await store.inPut; // the walk is done and the put is waiting: the row is `checking`
      expect((await rowOf(up.id)).state).toBe("checking");
      const cancel = await json(paused, o, "DELETE", `uploads/${up.id}`);
      expect(cancel.statusCode).toBe(409);
      expect(cancel.json()).toEqual({ error: S.stillChecking });
      expect(cancel.headers["retry-after"]).toBe("1");
      const second = await json(paused, o, "POST", `uploads/${up.id}/complete`, {});
      expect(second.statusCode).toBe(409);
      expect(second.json()).toEqual({ error: S.stillChecking });
      store.release();
      expect((await completing).statusCode).toBe(200);
      expect((await rowOf(up.id)).state).toBe("ready");
    } finally {
      await paused.close();
    }
  });

  it("a crash between put and ready leaves `checking`; 10 minutes later a second complete succeeds", async () => {
    const { o, roomId } = await fresh();
    const up = await start(o, roomId, PNG.length);
    expect((await piece(app, o, up.id, 0, PNG)).statusCode).toBe(200);
    // The crash, as it leaves things: the row `checking`, the copy put (stale bytes, overwritten by the retry), temps kept.
    await db.update(files).set({ state: "checking", touchedAt: clock() }).where(eq(files.id, up.id));
    await tf.store.put(fileKeys(up.id).original, Readable.from([Buffer.from("stale")]), 5);
    const soon = await json(app, o, "POST", `uploads/${up.id}/complete`, {});
    expect(soon.statusCode).toBe(409);
    expect(soon.json()).toEqual({ error: S.stillChecking });
    t += 10 * 60_000 + 1;
    const later = await json(app, o, "POST", `uploads/${up.id}/complete`, {});
    expect(later.statusCode, later.body).toBe(200);
    expect((await storedBytes(up.id))?.equals(await walked(PNG))).toBe(true);
    expect((await rowOf(up.id)).state).toBe("ready");
  });

  it("each refusal that ends an upload: its sentence, no object in the store, temp bytes gone, the row `gone`", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
    const cases: [string, Buffer, number, string][] = [
      ["SVG named nothing", svg, 415, S.onlyPictures],
      ["a GIF", fx("small.gif"), 415, S.gifWebpComing],
      ["a WebP", fx("small.webp"), 415, S.gifWebpComing],
      ["a truncated JPEG", fx("camera-baseline.jpg").subarray(0, 3000), 400, S.unreadable],
      ["5000 x 100", pngSaying(5000, 100), 400, pictureTooLarge(5000, 100)],
      ["orientation 6", fx("camera-orient6.jpg"), 400, S.sideways],
      ["an APNG", apng(), 400, S.animatedComing],
    ];
    const o = await person(app);
    const roomId = await roomWith(o);
    for (const [what, bytes, status, sentence] of cases) {
      t += 61_000; // a fresh minute for the start window
      const { up, done } = await upload(o, roomId, bytes);
      expect(done.statusCode, what).toBe(status);
      expect(done.json(), what).toEqual({ error: sentence });
      expect(await tf.store.exists(fileKeys(up.id).original), what).toBe(false);
      expect(existsSync(tempOf(up.id)), what).toBe(false);
      expect((await rowOf(up.id)).state, what).toBe("gone");
      expect((await json(app, o, "POST", `uploads/${up.id}/complete`, {})).json(), what).toEqual({ error: S.uploadNotFound });
    }
    // The day's count stands: those 7 rows count in usage.
    expect((await json(app, o, "GET", `rooms/${roomId}/files/usage`)).json().day.files).toBe(7);
  });

  it("the thumbnail: kept when its aspect fits, dropped when it doesn't, 400 when it isn't a small still picture", async () => {
    const { o, roomId } = await fresh();
    const good = await upload(o, roomId, PNG, { thumb: THUMB });
    expect(good.done.statusCode, good.done.body).toBe(200);
    const view = good.done.json() as LiveFileView;
    expect(view.thumb).toEqual({ width: 160, height: 120, size: (await storedBytes(good.up.id, "thumb"))!.length });
    const wide = await upload(o, roomId, PNG, { thumb: WIDE_THUMB });
    expect(wide.done.statusCode).toBe(200);
    expect((wide.done.json() as LiveFileView).thumb).toBeUndefined();
    expect(await tf.store.exists(fileKeys(wide.up.id).thumb)).toBe(false);
    const up = await start(o, roomId, PNG.length);
    const bad = await thumb(app, o, up.id, Buffer.from("<svg/>"));
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: S.thumbBad });
    expect((await thumb(app, o, up.id, PNG)).statusCode).toBe(204); // 160 x 120 is a thumbnail's size too
    const big = await thumb(app, o, up.id, Buffer.alloc(96 * KiB + 1, 1));
    expect(big.statusCode).toBe(413);
    expect((await thumb(app, o, "00000000-0000-4000-8000-000000000999", THUMB)).json()).toEqual({ error: S.uploadNotFound });
  });

  it("cancel: an unfinished upload goes (tombstones for its keys), a finished one is discarded (marker), again 204, others 404", async () => {
    const { o, roomId } = await fresh();
    const other = await person(app);
    const up = await start(o, roomId, PNG.length);
    expect((await piece(app, o, up.id, 0, PNG.subarray(0, 100))).statusCode).toBe(200);
    expect((await json(app, other, "DELETE", `uploads/${up.id}`)).json()).toEqual({ error: S.uploadNotFound });
    expect((await json(app, o, "DELETE", `uploads/${up.id}`)).statusCode).toBe(204);
    expect((await json(app, o, "DELETE", `uploads/${up.id}`)).statusCode).toBe(204);
    expect((await rowOf(up.id)).state).toBe("gone");
    expect(existsSync(tempOf(up.id))).toBe(false);
    const stones = await db.select().from(fileTombstones).where(eq(fileTombstones.cause, "upload"));
    expect(stones.map((s) => s.storageKey)).toEqual(expect.arrayContaining([fileKeys(up.id).original, fileKeys(up.id).thumb]));
    expect((await piece(app, o, up.id, 100, PNG.subarray(100, 200))).json()).toEqual({ error: S.uploadNotFound });
    const { up: done } = await upload(o, roomId, PNG);
    expect((await json(app, o, "DELETE", `uploads/${done.id}`)).statusCode).toBe(204);
    const row = await rowOf(done.id);
    expect(row).toMatchObject({ state: "removed", removedHow: "uploader", restoreUntil: null });
    expect(await tf.store.exists(fileKeys(done.id).gone)).toBe(true);
    expect(row.markerCheckedAt).not.toBeNull();
    expect((await json(app, o, "POST", `uploads/${done.id}/complete`, {})).json()).toEqual({ error: S.uploadNotFound });
    expect((await auditsFor(up.id)).filter((a) => a === "file.cancel")).toHaveLength(1);
    expect((await auditsFor(done.id)).filter((a) => a === "file.cancel")).toHaveLength(1);
  });

  it("uploads/mine: my finished unattached files and my unfinished uploads here, oldest first; no one else's", async () => {
    const other = await person(app);
    const { o, roomId } = await fresh([other]);
    const a = await upload(o, roomId, PNG);
    t += 1000;
    const b = await start(o, roomId, 5000);
    t += 1000;
    const c = await start(o, roomId, 6000);
    await start(other, roomId, 7000);
    const res = await json(app, o, "GET", `rooms/${roomId}/uploads/mine`);
    expect(res.statusCode).toBe(200);
    const mine = res.json() as { files: LiveFileView[]; uploads: UploadView[] };
    expect(mine.files.map((f) => f.id)).toEqual([a.up.id]);
    expect(mine.uploads.map((u) => u.id)).toEqual([b.id, c.id]);
    expect((await json(app, await person(app), "GET", `rooms/${roomId}/uploads/mine`)).json()).toEqual({ error: "Room not found" });
  });

  it("usage: the room's bytes, mine and my share, my day", async () => {
    const other = await person(app);
    const { o, roomId } = await fresh([other]);
    const { done } = await upload(o, roomId, PNG);
    const size = (done.json() as LiveFileView).size;
    await start(other, roomId, 3000);
    const res = await json(app, o, "GET", `rooms/${roomId}/files/usage`);
    expect(res.json()).toEqual({
      usedBytes: size + 3000, maxBytes: 1024 * MiB,
      mine: { bytes: size, maxBytes: 512 * MiB }, // two people: half each (more than a quarter)
      day: { bytes: PNG.length, maxBytes: 100 * MiB, files: 1, maxFiles: 100 },
    });
  });

  it("the start's sentences: 404, 400s, 413, 403s, the 7th open upload", async () => {
    const guest = await person(app);
    const member = await person(app);
    const { o, roomId } = await fresh([guest, member]);
    expect((await json(app, o, "PATCH", `rooms/${roomId}/members/user/${guest.id}`, { role: "guest" })).statusCode).toBe(200);
    const go = (p: Person, body: unknown, room = roomId) => json(app, p, "POST", `rooms/${room}/uploads`, body);
    expect((await go(o, { size: 10 }, "00000000-0000-4000-8000-000000000777")).json()).toEqual({ error: "Room not found" });
    expect((await go(await person(app), { size: 10 })).json()).toEqual({ error: "Room not found" });
    expect((await go(o, undefined)).json()).toEqual({ error: S.sizeRequired });
    expect((await go(o, {})).json()).toEqual({ error: S.sizeRequired });
    for (const bad of ["5", 1.5, -1, true]) expect((await go(o, { size: bad })).json()).toEqual({ error: S.sizeWhole });
    expect((await go(o, { size: 0 })).json()).toEqual({ error: S.empty });
    expect((await go(o, { size: 10, name: "a.png" })).json()).toEqual({ error: "Unknown field: name" });
    expect((await go(o, { size: 10, type: "image/png" })).json()).toEqual({ error: "Unknown field: type" });
    const big = await go(o, { size: 10 * MiB + 1 });
    expect(big.statusCode).toBe(413);
    expect(big.json()).toEqual({ error: fileTooBig(10 * MiB + 1) });
    expect(big.json().error).toBe("Files can be up to 10 MB each; this one is 10 MB. Make it smaller, or share a link to it instead.");
    const asGuest = await go(guest, { size: 10 });
    expect(asGuest.statusCode).toBe(403);
    expect(asGuest.json()).toEqual({ error: S.guests });
    // files.who (F1e sets it through the settings route; written straight to rooms.settings here).
    await db.update(rooms).set({ settings: { files: { who: "mods" } } }).where(eq(rooms.id, roomId));
    expect((await go(member, { size: 10 })).json()).toEqual({ error: S.modsOnly });
    expect((await go(o, { size: 10 })).statusCode).toBe(201);
    await db.update(rooms).set({ settings: { files: { who: "off" } } }).where(eq(rooms.id, roomId));
    expect((await go(o, { size: 10 })).json()).toEqual({ error: S.roomOff });
    await db.update(rooms).set({ settings: {} }).where(eq(rooms.id, roomId));
    for (let i = 0; i < 5; i++) expect((await go(o, { size: 10 })).statusCode).toBe(201);
    const seventh = await go(o, { size: 10 });
    expect(seventh.statusCode).toBe(409);
    expect(seventh.json()).toEqual({ error: uploadsGoing() });
    expect(await db.select().from(files).where(and(eq(files.roomId, roomId), eq(files.uploaderId, member.id)))).toEqual([]);
  });
});
