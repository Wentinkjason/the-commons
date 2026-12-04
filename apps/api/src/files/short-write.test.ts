// What: short writes on the upload path, through the app (PGlite, files on in a temp folder). node:fs/promises is wrapped
// for this file only (vi.mock): while `fault.mode` is "half", a file handle's write() writes half of what it is given
// and says so in bytesWritten, the way write(2) may on a filling disk or an interrupted call; while it is "none", a
// write writes nothing. A piece and a thumbnail written in many short writes arrive whole; a write that makes no progress
// fails the piece without counting it.
// Why: `received` is what the server acknowledges; it must never count bytes the temp file does not hold.
// How to tell it works: `npm test -w apps/api -- files/short-write`. On the code before writeFully (files/uploads.ts),
// "a piece written in short writes" answered 200 {received: 4000} with 2000 bytes in the file.
// What makes it stale: writePiece or putThumb moving off FileHandle.write, the walker's writer (files/byte-io.ts).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE, type LiveFileView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { files } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

const fault = vi.hoisted(() => ({ mode: "off" as "off" | "half" | "none", writes: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const open: typeof real.open = async (...args) => {
    const fh = await real.open(...args);
    if (fault.mode === "off") return fh;
    return new Proxy(fh, {
      get(target, prop) {
        if (prop === "write") {
          return async (buf: Buffer, offset = 0, length = buf.length - offset, position?: number | null) => {
            fault.writes += 1;
            if (fault.mode === "none") return { bytesWritten: 0, buffer: buf };
            return target.write(buf, offset, Math.max(1, Math.floor(length / 2)), position);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  };
  return { ...real, open, default: { ...real, open } };
});

const here = dirname(fileURLToPath(import.meta.url));
const PNG = readFileSync(join(here, "fixtures", "chrome-canvas.png"));
const THUMB = readFileSync(join(here, "fixtures", "chrome-canvas.jpg"));

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
  await app.ready();
}, 60_000);
afterAll(async () => {
  fault.mode = "off";
  await app?.close();
  await tf?.close();
  await close?.();
});

const send = (p: Person, url: string, bytes: Buffer) => app.inject({
  method: "PUT", url: `/api/v1/${url}`, payload: bytes,
  headers: { "x-commons": "1", "content-type": "application/octet-stream" }, cookies: { [SESSION_COOKIE]: p.sid },
});
/** `fn` with the write fault on, off again however it ends. */
async function withFault<T>(mode: "half" | "none", fn: () => Promise<T>): Promise<T> {
  fault.mode = mode;
  fault.writes = 0;
  try {
    return await fn();
  } finally {
    fault.mode = "off";
  }
}
async function started(p: Person, roomId: string, size: number): Promise<string> {
  const res = await p.req("POST", `rooms/${roomId}/uploads`, { size });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}
const received = async (id: string) => (await db.select({ r: files.received }).from(files).where(eq(files.id, id)))[0].r;

describe("short writes on the upload path", () => {
  it("a piece written in short writes arrives whole before `received` counts it", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const id = await started(p, roomId, 4000);
    const bytes = Buffer.alloc(4000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    const res = await withFault("half", () => send(p, `uploads/${id}/bytes?offset=0`, bytes));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ received: 4000 });
    expect(fault.writes).toBeGreaterThan(1); // it really took several writes
    expect(readFileSync(app.filesRuntime!.tempPaths(id).original).equals(bytes)).toBe(true);
    expect(await received(id)).toBe(4000);
  });

  it("a write that writes nothing fails the piece: `received` stays, and the piece sent again goes in", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const id = await started(p, roomId, 3000);
    const first = Buffer.alloc(1000, 5);
    expect((await send(p, `uploads/${id}/bytes?offset=0`, first)).statusCode).toBe(200);
    const next = Buffer.alloc(2000, 6);
    const res = await withFault("none", () => send(p, `uploads/${id}/bytes?offset=1000`, next));
    expect(res.statusCode).toBe(500);
    expect(await received(id)).toBe(1000);
    expect((await p.req("GET", `uploads/${id}`)).json()).toMatchObject({ received: 1000 });
    const again = await send(p, `uploads/${id}/bytes?offset=1000`, next);
    expect(again.statusCode, again.body).toBe(200);
    expect(readFileSync(app.filesRuntime!.tempPaths(id).original).equals(Buffer.concat([first, next]))).toBe(true);
  });

  it("a whole picture and its thumbnail sent in short writes complete as if written at once", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const id = await started(p, roomId, PNG.length);
    await withFault("half", async () => {
      expect((await send(p, `uploads/${id}/bytes?offset=0`, PNG)).statusCode).toBe(200);
      expect((await send(p, `uploads/${id}/thumb`, THUMB)).statusCode).toBe(204);
    });
    const done = await p.req("POST", `uploads/${id}/complete`, {});
    expect(done.statusCode, done.body).toBe(200);
    const view = done.json() as LiveFileView;
    expect(view).toMatchObject({ width: 160, height: 120 });
    expect(view.thumb).toMatchObject({ width: 160, height: 120 });
  });
});
