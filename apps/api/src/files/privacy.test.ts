// What: UPLOADS-SPEC F1d, files/privacy.test.ts: every door to a file's bytes and view (GET /files/:id, /content,
// /thumb, and HEAD of each) answers exactly like an unknown id to everyone who may not see the file: a stranger, a
// removed member, a member who left, a guessed id, a malformed id (signed out: 401 first; an agent key: the hook's 403);
// a member's 200 with an ETag becomes a 404 (never a 304) once removed; Range is ignored (a full 200, never 206); another
// member can't fetch my unattached file; a deleted message's file is 404 at once; a `g/` marker on a ready row, or bytes
// gone from under one, is 404 with an error line (never a 500, never the key); a member's HEAD never opens the store and
// takes no slot; a reader that stops reading is cut and its slot freed; the 7th stream for one person is 429 and past
// the site's count 503; sign-out sends Clear-Site-Data.
// Why: rule 2 (one door, one 404) and rule 3 (every byte asks for the session) are the privacy of every picture.
// How to tell it works: `npm test -w apps/api -- files/privacy`. Broken by hand when written (2026-12-03): the
// marker check removed from files/serve.ts (the marker case fails). The stall cut is measured on real sockets with a
// 1.5 s stallMs (the spec's 30 s is the default; the cut runs on the wall clock, not the app's injected clock).
// What makes it stale: F1e (removal and holds through their routes instead of the database here), a person-removal
// route on main (the "removed member" here is the member row deleted by hand: main has no route that removes a person),
// F3 (agent keys reach these doors through fileVisibleSql), F1h (what Caddy adds in front).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 }); // whole uploads through the app; past the 5 s default under a full suite's load
import type { AddressInfo } from "node:net";
import { connect, type Socket } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { FILES_SENTENCES as S, SESSION_COOKIE, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { files, roomMembers } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { fileKeys } from "./store.js";
import { Readable } from "node:stream";

const here = dirname(fileURLToPath(import.meta.url));
const PNG = readFileSync(join(here, "fixtures", "chrome-canvas.png"));
const THUMB = readFileSync(join(here, "fixtures", "chrome-canvas.jpg"));
const STALL_MS = 1500;

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
let port: number;
const lines: string[] = [];

beforeAll(async () => {
  ({ db, close } = await testDb());
  // Seven streams site-wide (so the site's 503 is reachable with two people) and a short stall, on real sockets.
  tf = testFiles({ limits: { contentStreams: 7, stallMs: STALL_MS } });
  app = buildApp({
    db, badKeyLimiter: new LoginLimiter(100_000), files: tf.files,
    logger: { level: "error", stream: { write: (s: string) => void lines.push(s) } },
  });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
});

type M = "GET" | "HEAD";
const FILE_HEADER_NAMES = ["content-security-policy", "etag", "content-disposition", "x-content-type-options", "cross-origin-resource-policy", "accept-ranges"];
const doors = (id: string): [M, string][] => [
  ["GET", `files/${id}`], ["HEAD", `files/${id}`], ["GET", `files/${id}/content`], ["HEAD", `files/${id}/content`],
  ["GET", `files/${id}/thumb`], ["HEAD", `files/${id}/thumb`],
];
const as = (who: Person | null, method: M, path: string, headers: Record<string, string> = {}) => app.inject({
  method, url: `/api/v1/${path}`, headers: { ...headers }, ...(who ? { cookies: { [SESSION_COOKIE]: who.sid } } : {}),
});
const bearer = (key: string, method: M, path: string) => app.inject({ method, url: `/api/v1/${path}`, headers: { authorization: `Bearer ${key}` } });

/** The unknown-id answer at this door (a made-up id, asked by `who`). */
async function unknownAnswer(who: Person, method: M, door: string) {
  const res = await as(who, method, door.replace(/files\/[^/]+/, `files/${randomUUID()}`));
  return { status: res.statusCode, body: res.body };
}
/** Every door for `id` answers `who` exactly as an unknown id does, with no header of the file. */
async function allUnknown(who: Person, id: string, label: string) {
  for (const [method, door] of doors(id)) {
    const res = await as(who, method, door);
    const want = await unknownAnswer(who, method, door);
    expect(res.statusCode, `${label}: ${method} ${door}`).toBe(404);
    expect({ status: res.statusCode, body: res.body }, `${label}: ${method} ${door}`).toEqual(want);
    if (method === "GET") expect(res.json()).toEqual({ error: S.fileNotFound });
    for (const h of FILE_HEADER_NAMES) expect(res.headers[h], `${label}: ${method} ${door} ${h}`).toBeUndefined();
  }
}

async function world() {
  const o = await person(app);
  const m = await person(app);
  const roomId = await roomWith(o, [m]);
  const f = await uploadPicture(app, o, roomId, PNG, { thumb: THUMB });
  const msg = await o.req("POST", `rooms/${roomId}/messages`, { body: "look", attachments: [f.id] });
  expect(msg.statusCode, msg.body).toBe(201);
  return { o, m, roomId, f, messageId: msg.json().id as string };
}

describe("every door is the unknown-id answer to anyone who may not see the file", () => {
  it("a stranger, a member who left, a removed member, a guessed and a malformed id; signed out 401; an agent key 403", async () => {
    const { o, m, roomId, f } = await world();
    const stranger = await person(app);
    await allUnknown(stranger, f.id, "a stranger");
    await allUnknown(m, randomUUID(), "a guessed id");
    for (const bad of ["nope", "1234", `${f.id}x`, f.id.replace(/-/g, "")]) {
      for (const [method, door] of doors(bad)) {
        const res = await as(m, method, door);
        expect(res.statusCode, `${method} ${door}`).toBe(404);
        if (method === "GET") expect(res.json()).toEqual({ error: S.fileNotFound });
      }
    }
    // Upper case is the same file (ids are accepted in any letter case).
    expect((await as(m, "GET", `files/${f.id.toUpperCase()}/content`)).statusCode).toBe(200);
    for (const [method, door] of [...doors(f.id), ...doors(randomUUID())]) {
      const res = await as(null, method, door);
      expect(res.statusCode, `signed out ${method} ${door}`).toBe(401);
      for (const h of FILE_HEADER_NAMES) expect(res.headers[h]).toBeUndefined();
    }
    const made = (await o.req("POST", "agents", { name: `Privacy Bot ${Date.now()}` })).json() as CreatedAgentKey;
    const key = made.key;
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id })).statusCode).toBe(201);
    for (const [method, door] of doors(f.id)) {
      const res = await bearer(key, method, door);
      expect(res.statusCode, `agent ${method} ${door}`).toBe(403);
      for (const h of FILE_HEADER_NAMES) expect(res.headers[h]).toBeUndefined();
    }
    // A member who left.
    expect((await m.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    await allUnknown(m, f.id, "a member who left");
    // A removed member (main has no route that removes a person: the member row is deleted as a removal would).
    const r = await person(app);
    const code = (await o.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
    expect((await r.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    expect((await as(r, "GET", `files/${f.id}/content`)).statusCode).toBe(200);
    await db.delete(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, r.id)));
    await allUnknown(r, f.id, "a removed member");
  });

  it("a member's ETag: 304 while a member, 404 (not 304) once removed; Range is a full 200 for a member, 404 after", async () => {
    const { o, roomId, f } = await world();
    const r = await person(app);
    const code = (await o.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
    await r.req("POST", `invites/${code}/accept`);
    for (const which of ["content", "thumb"] as const) {
      const first = await as(r, "GET", `files/${f.id}/${which}`);
      expect(first.statusCode).toBe(200);
      const etag = first.headers.etag as string;
      expect(etag).toBe(`"${f.id}-${which === "content" ? "o" : "t"}"`);
      const again = await as(r, "GET", `files/${f.id}/${which}`, { "if-none-match": etag });
      expect(again.statusCode).toBe(304);
      expect(again.body).toBe("");
      expect(again.headers.etag).toBe(etag);
      const ranged = await as(r, "GET", `files/${f.id}/${which}`, { range: "bytes=0-10" });
      expect(ranged.statusCode).toBe(200);
      expect(ranged.rawPayload.length).toBe(Number(ranged.headers["content-length"]));
      expect(ranged.rawPayload.equals(first.rawPayload)).toBe(true);
      expect(ranged.headers["content-range"]).toBeUndefined();
    }
    const etag = `"${f.id}-o"`;
    await db.delete(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, r.id)));
    const cached = await as(r, "GET", `files/${f.id}/content`, { "if-none-match": etag });
    expect(cached.statusCode).toBe(404);
    expect(cached.json()).toEqual({ error: S.fileNotFound });
    expect((await as(r, "GET", `files/${f.id}/content`, { range: "bytes=0-10" })).statusCode).toBe(404);
  });

  it("another member can't fetch my unattached file; a deleted message's file is 404 at once", async () => {
    const o = await person(app);
    const m = await person(app);
    const roomId = await roomWith(o, [m]);
    const mine = await uploadPicture(app, o, roomId, PNG, { thumb: THUMB });
    expect((await as(o, "GET", `files/${mine.id}/content`)).statusCode).toBe(200);
    expect((await as(o, "GET", `files/${mine.id}`)).json()).toMatchObject({ pending: true });
    await allUnknown(m, mine.id, "another member, unattached");
    const msg = (await o.req("POST", `rooms/${roomId}/messages`, { body: "x", attachments: [mine.id] })).json();
    expect((await as(m, "GET", `files/${mine.id}/content`)).statusCode).toBe(200);
    expect((await o.req("DELETE", `messages/${msg.id}`)).statusCode).toBe(204);
    await allUnknown(m, mine.id, "a deleted message's file (member)");
    await allUnknown(o, mine.id, "a deleted message's file (uploader)");
  });
});

describe("the bytes", () => {
  it("a g/ marker on a ready row is 404 with an error line; bytes gone from under a ready row are 404 and a line, never a 500 or a key", async () => {
    const { m, f } = await world();
    expect((await as(m, "GET", `files/${f.id}/content`)).statusCode).toBe(200);
    await tf.store.put(fileKeys(f.id).gone, Readable.from([]), 0);
    lines.length = 0;
    for (const which of ["content", "thumb"]) {
      const res = await as(m, "GET", `files/${f.id}/${which}`);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: S.fileNotFound });
    }
    expect(lines.join("")).toContain("gone marker");
    await tf.store.delete(fileKeys(f.id).gone);
    await tf.store.delete(fileKeys(f.id).original);
    lines.length = 0;
    const res = await as(m, "GET", `files/${f.id}/content`);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: S.fileNotFound });
    expect((await as(m, "GET", `files/${f.id}/content`, { "if-none-match": `"${f.id}-o"` })).statusCode).toBe(404); // never a 304 for bytes that are gone
    expect(lines.join("")).toContain("bytes are missing");
    expect(lines.join("")).not.toContain("f/"); // never a storage key in a log line
    expect((await as(m, "GET", `files/${f.id}/thumb`)).statusCode).toBe(200); // the thumbnail is still there
    expect(app.filesRuntime!.streams.inFlight).toBe(0);
  });

  it("a file with no thumbnail: /thumb is 404 (never the original), HEAD too", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, []);
    const bare = await uploadPicture(app, o, roomId, PNG);
    expect(bare.thumb).toBeUndefined();
    expect((await as(o, "GET", `files/${bare.id}/thumb`)).json()).toEqual({ error: S.fileNotFound });
    expect((await as(o, "HEAD", `files/${bare.id}/thumb`)).statusCode).toBe(404);
    expect((await as(o, "GET", `files/${bare.id}/content`)).statusCode).toBe(200);
  });

  it("a member's HEAD sends the header set and the row's length without opening the store or taking a slot", async () => {
    const { m, f } = await world();
    const store = tf.store;
    const calls: string[] = [];
    const orig = { get: store.get.bind(store), exists: store.exists.bind(store) };
    store.get = async (k: string) => { calls.push("get"); return orig.get(k); };
    store.exists = async (k: string) => { calls.push("exists"); return orig.exists(k); };
    try {
      for (const which of ["content", "thumb"] as const) {
        const head = await as(m, "HEAD", `files/${f.id}/${which}`);
        expect(head.statusCode).toBe(200);
        expect(head.body).toBe("");
        expect(head.headers["content-length"]).toBe(String(which === "content" ? f.size : f.thumb!.size));
        expect(head.headers["content-security-policy"]).toContain("sandbox");
        expect(head.headers.etag).toBe(`"${f.id}-${which === "content" ? "o" : "t"}"`);
      }
      expect(calls).toEqual([]);
      expect(app.filesRuntime!.streams.inFlight).toBe(0);
    } finally {
      store.get = orig.get;
      store.exists = orig.exists;
    }
  });
});

/** A big "picture" (random bytes: serving never re-reads them) owned, unattached, by `p` in `roomId`. */
async function bigFile(p: Person, roomId: string, size = 24 * 1024 * 1024): Promise<string> {
  const id = randomUUID();
  const key = fileKeys(id).original;
  await tf.store.put(key, Readable.from([randomBytes(size)]), size);
  const now = new Date();
  await db.insert(files).values({
    id, roomId, uploaderType: "user", uploaderId: p.id, ownerUserId: p.id, state: "ready", kind: "image", mime: "image/png",
    declaredSize: size, received: size, size, width: 10, height: 10, storageKey: key, createdAt: now, touchedAt: now, completedAt: now,
  });
  return id;
}

interface Held { sock: Socket; bytes: () => number; status: Promise<string>; closed: Promise<void> }
/** A GET on a raw socket that reads the status line, then stops reading. */
function holdOpen(p: Person, path: string): Held {
  const sock = connect(port, "127.0.0.1");
  let n = 0;
  let resolveStatus: (s: string) => void;
  const status = new Promise<string>((r) => { resolveStatus = r; });
  const closed = new Promise<void>((r) => sock.once("close", () => r()));
  let first = true;
  sock.on("data", (d: Buffer) => {
    n += d.length;
    if (!first) return;
    first = false;
    resolveStatus(d.subarray(0, 12).toString("latin1"));
    sock.pause(); // a reader that stops reading (until the test resumes it)
  });
  sock.on("error", () => {});
  sock.write(`GET /api/v1/${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nCookie: ${SESSION_COOKIE}=${p.sid}\r\n\r\n`);
  return { sock, bytes: () => n, status, closed };
}

describe("stream slots and the stall cut (real sockets)", () => {
  it("6 streams a person (the 7th is 429), the site's count (503 Retry-After 1); a reader that stops reading is cut and its slot freed", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const aFile = await bigFile(a, roomId);
    const bFile = await bigFile(b, roomId);
    const rt = app.filesRuntime!;
    const held: Held[] = [];
    for (let i = 0; i < 6; i++) held.push(holdOpen(a, `files/${aFile}/content`));
    for (const h of held) expect(await h.status).toBe("HTTP/1.1 200");
    expect(rt.streams.inFlight).toBe(6);
    const seventh = await as(a, "GET", `files/${aFile}/content`);
    expect(seventh.statusCode).toBe(429);
    expect(seventh.json()).toEqual({ error: "Slow down", retryAfter: 1 });
    expect(seventh.headers["content-security-policy"]).toBeUndefined();
    // HEAD still answers (no slot), and b's first stream takes the site's 7th slot; b's second is the site's 503.
    expect((await as(a, "HEAD", `files/${aFile}/content`)).statusCode).toBe(200);
    const bHeld = holdOpen(b, `files/${bFile}/content`);
    expect(await bHeld.status).toBe("HTTP/1.1 200");
    held.push(bHeld);
    const busy = await as(b, "GET", `files/${bFile}/content`);
    expect(busy.statusCode).toBe(503);
    expect(busy.json()).toEqual({ error: S.downloadsBusy });
    expect(busy.headers["retry-after"]).toBe("1");
    // Nobody reads: each stream is cut after STALL_MS without progress, and every slot comes back.
    const t0 = Date.now();
    while (rt.streams.inFlight > 0 && Date.now() - t0 < STALL_MS * 4) await new Promise((r) => setTimeout(r, 20));
    expect(rt.streams.inFlight).toBe(0);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(STALL_MS * 0.9);
    // Reading again, each client finds its answer cut short: the socket ends before the file's bytes.
    for (const h of held) h.sock.resume();
    await Promise.all(held.map((h) => h.closed));
    for (const h of held) expect(h.bytes()).toBeLessThan(24 * 1024 * 1024);
    const after = await as(a, "GET", `files/${aFile}/content`);
    expect(after.statusCode).toBe(200);
    expect(after.rawPayload.length).toBe(24 * 1024 * 1024);
  }, 60_000);
});

describe("sign-out", () => {
  it("asks the browser to drop its cache (Clear-Site-Data)", async () => {
    const p = await person(app);
    const res = await p.req("POST", "auth/logout");
    expect(res.statusCode).toBe(204);
    expect(res.headers["clear-site-data"]).toBe('"cache"');
  });
});
