// What: MODEL-DOCS-SPEC CAD1c part 1, models/files.test.ts: a build's file. The gate refuses before the body (404 for
// anyone's build but the caller's own uploading one, 415, 411, the declared size, an undeclared format, 409 a file
// already in; nothing stored, the walker never asked, the build still `uploading`); after the body a SHA mismatch, a
// wrong format and a walker refusal each end the build `failed` with `The stl file was refused: <sentence>` and leave no
// blob; the stored copy is the walker's (a marker planted in the header, the normals and the attribute bytes is absent
// from the download; normals recomputed; vertices bit-for-bit); gzip and identity, and a download without
// Accept-Encoding is the plain rebuilt file; Range gets a full 200; every header of sendModelFile by name; HEAD reads no
// blob; walks run one at a time with 4 PUTs in flight; the upload and download caps; the maker gone (left, removed),
// muted, without work or narrowed, or the doc deleted, between the start and the PUT (bans wait for PHASE3 M3): the build ends `failed` and no blob is left; an upload
// past its 10 minutes takes no bytes.
// Why: rules 5 and 6 (walk, don't decode; bytes served one way) and the gate's order, through the real routes.
// How to tell it works: `npm test -w apps/api -- models/files` (PGlite, app.inject).
// What makes it stale: part 2 (the disk's level 3 at the gate, the model.build event on a refusal, the sweep that marks
// an expired upload failed, the memory measurement), CAD11 (a second file: a 409 on one file while the build uploads).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gunzipSync } from "node:zlib";
import { and, eq } from "drizzle-orm";
import {
  MODEL_SENTENCES as S, MODEL_STL_NOT_FINITE, modelFileRefused, notDeclaredSize, walkStl, type BuildView, type ModelWalk,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { modelBlobs, modelBuilds, modelFiles, roomMembers } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { BRACKET, TRI, call, fullBuild, makeModel, modelWorld, putFile, sha256, startBuild, stl, type ModelWorld } from "../testing/models.js";
import { keyOf } from "../core/common.js";
import { CANT_WORK, MUTED } from "../core/access.js";
import { MODEL_FILE_HEADERS, titleSlug } from "./serve.js";

let db: Db;
let close: () => Promise<void>;
let w: ModelWorld;
let t = Date.parse("2026-12-03T12:00:00Z");
const clock = () => new Date(t);
/** The walker, watched: how many calls, and the most at once. */
const spy = { calls: 0, active: 0, most: 0, broken: false };
function watched(bytes: Uint8Array): ModelWalk {
  spy.calls += 1;
  spy.active += 1;
  spy.most = Math.max(spy.most, spy.active);
  try {
    if (spy.broken) return { ok: true, bytes, triangles: 1, size: { x: 0, y: 0, z: 0 }, parts: [] }; // a walker that walks nothing
    return walkStl(bytes);
  } finally {
    spy.active -= 1;
  }
}
beforeAll(async () => {
  ({ db, close } = await testDb());
  // 4 site-wide upload slots, as the spec first said (the default is 2 since CAD1c's memory measurement): the
  // one-walk-at-a-time case below wants 4 PUTs in flight.
  w = await modelWorld(db, { runtime: { walk: watched, limits: { uploadsSite: 4 } }, app: { clock } });
}, 60_000);
afterAll(async () => {
  await w?.app.close();
  await close?.();
});

const refused = (res: { statusCode: number; json: () => unknown; body: string }, status: number, error: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json()).toEqual({ error });
};
const buildRow = async (id: string) => (await db.select().from(modelBuilds).where(eq(modelBuilds.id, id)))[0];
const blobsOf = async (id: string) => db.select({ f: modelBlobs.format }).from(modelBlobs).where(eq(modelBlobs.buildId, id));
const download = (id: string, headers: Record<string, string> = {}, method: "GET" | "HEAD" = "GET") =>
  call(w.app, w.m, method, `model-builds/${id}/files/stl`, undefined, headers);
const enc = new TextEncoder();

describe("the gate before the body", () => {
  it("each refusal comes before a byte is used: nothing stored, the walker never asked, the build still uploading", async () => {
    const doc = await makeModel(w);
    const { build } = await startBuild(w, w.o, doc, TRI);
    const before = spy.calls;
    // Someone else's build, an unknown id and a malformed one: 404, before anything about the build is said.
    refused(await putFile(w.app, w.m, build.id, TRI), 404, S.buildNotFound);
    refused(await putFile(w.app, w.o, "00000000-0000-4000-8000-000000000000", TRI), 404, S.buildNotFound);
    refused(await putFile(w.app, w.o, "not-an-id", TRI), 404, S.buildNotFound);
    // The maker's own: the type, the length, the size, a format not declared.
    refused(await putFile(w.app, w.o, build.id, TRI, { "content-type": "text/plain" }), 415, S.octetStream);
    refused(await putFile(w.app, w.o, build.id, TRI, { "transfer-encoding": "chunked" }), 411, S.lengthRequired);
    refused(await putFile(w.app, w.o, build.id, new Uint8Array([...TRI, 0])), 400, notDeclaredSize(TRI.length));
    refused(await putFile(w.app, w.o, build.id, TRI, {}, "glb"), 404, S.fileNotFound);
    refused(await putFile(w.app, w.o, build.id, TRI, {}, "obj"), 404, S.fileNotFound);
    expect(spy.calls).toBe(before);
    expect(await blobsOf(build.id)).toEqual([]);
    expect((await buildRow(build.id)).state).toBe("uploading");
    // Then the right PUT goes in; a second is 404 (the build is ready now, so the gate finds no upload).
    expect((await putFile(w.app, w.o, build.id, TRI)).statusCode).toBe(200);
    refused(await putFile(w.app, w.o, build.id, TRI), 404, S.buildNotFound);
  });

  it("two PUTs of one file at once: one is in, the other is 409 `That file is already in` (or the gate's 404 if it came after)", async () => {
    const doc = await makeModel(w);
    const { build } = await startBuild(w, w.o, doc, TRI);
    const [a, b] = await Promise.all([putFile(w.app, w.o, build.id, TRI), putFile(w.app, w.o, build.id, TRI)]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes[0]).toBe(200);
    expect([404, 409]).toContain(codes[1]);
    const other = a.statusCode === 200 ? b : a;
    expect(other.json()).toEqual({ error: other.statusCode === 409 ? S.fileAlreadyIn : S.buildNotFound });
    expect((await blobsOf(build.id)).length).toBe(1);
  });

  it("an upload past its 10 minutes takes no bytes (404); the build is left for part 2's sweep", async () => {
    const doc = await makeModel(w);
    const { build } = await startBuild(w, w.o, doc, TRI);
    t += 10 * 60_000;
    try {
      refused(await putFile(w.app, w.o, build.id, TRI), 404, S.buildNotFound);
    } finally {
      t -= 10 * 60_000;
    }
  });
});

describe("after the body: each refusal ends the build failed", () => {
  it("a SHA mismatch, a wrong format and a walker refusal: 400 with the sentence, `failed` with it, no blob", async () => {
    const doc = await makeModel(w);
    const nan = stl([[0, 0, 0, Number.NaN, 0, 0, 0, 1, 0]]);
    const glb = new Uint8Array(TRI.length);
    glb.set(enc.encode("glTF"), 0);
    for (const [bytes, declared, sentence] of [
      [TRI, stl([[0, 0, 0, 2, 0, 0, 0, 2, 0]]), S.shaMismatch], // declared another file's SHA-256 (same length)
      [glb, glb, S.notStl],
      [nan, nan, MODEL_STL_NOT_FINITE],
    ] as const) {
      const started = await call(w.app, w.o, "POST", `docs/${doc.id}/builds`, {
        source: null, files: [{ format: "stl", size: bytes.length, sha256: sha256(declared) }],
      });
      expect(started.statusCode, started.body).toBe(201);
      const id = started.json().build.id as string;
      refused(await putFile(w.app, w.o, id, bytes), 400, sentence);
      const row = await buildRow(id);
      expect(row.state).toBe("failed");
      expect(row.error).toBe(modelFileRefused("stl", sentence));
      expect(await blobsOf(id)).toEqual([]);
      // Watchers see a failed build, with the sentence.
      const seen = (await call(w.app, w.m, "GET", `model-builds/${id}`)).json() as BuildView;
      expect(seen).toMatchObject({ state: "failed", error: `The stl file was refused: ${sentence}` });
    }
  });
});

describe("what is stored and served", () => {
  it("the stored copy is the walker's: a planted marker is gone, normals recomputed, vertices bit-for-bit", async () => {
    const tris = [[0, 0, 0, 10, 0, 0, 0, 10, 0], [0, 0, 5, 0, 10, 5, 10, 0, 5]];
    const planted = stl(tris, { header: "ZQXJ<script>alert(1)</script>" });
    for (let i = 0; i < tris.length; i++) {
      const rec = 84 + 50 * i;
      planted.set(enc.encode("ZQXJZQXJZQXJ"), rec); // the normal's 12 bytes
      planted.set(enc.encode("ZQ"), rec + 48); // the attribute word
    }
    const doc = await makeModel(w);
    const { put } = await fullBuild(w, w.o, doc, planted, { source: null });
    const res = await download(put.build!.id);
    expect(res.statusCode).toBe(200);
    const got = new Uint8Array(res.rawPayload);
    expect(Buffer.from(got).includes(Buffer.from("ZQXJ"))).toBe(false);
    expect(Buffer.from(got).includes(Buffer.from("script"))).toBe(false);
    const walked = walkStl(planted);
    expect(walked.ok && Buffer.from(walked.bytes).equals(Buffer.from(got))).toBe(true);
    const dv = new DataView(got.buffer, got.byteOffset, got.byteLength);
    expect([dv.getFloat32(84, true), dv.getFloat32(88, true), dv.getFloat32(92, true)]).toEqual([0, 0, 1]);
    expect([dv.getFloat32(134, true), dv.getFloat32(138, true), dv.getFloat32(142, true)]).toEqual([0, 0, -1]);
    for (let i = 0; i < tris.length; i++) {
      const rec = 84 + 50 * i;
      expect(Buffer.from(got.subarray(rec + 12, rec + 48)).equals(Buffer.from(planted.subarray(rec + 12, rec + 48)))).toBe(true);
      expect(dv.getUint16(rec + 48, true)).toBe(0);
    }
    // The file's sha256 is the stored (rebuilt) copy's, never the upload's.
    const [file] = await db.select().from(modelFiles).where(eq(modelFiles.buildId, put.build!.id));
    expect(file.sha256).toBe(sha256(got));
    expect(file.declaredSha256).toBe(sha256(planted));
  });

  it("gzip when it saves 10%: sent gzipped to a client that takes it, plain (through gunzip) to one that doesn't", async () => {
    const doc = await makeModel(w, w.o, { title: "Bracket, v2 (final)!" });
    const { put } = await fullBuild(w, w.o, doc, BRACKET, { source: null });
    const id = put.build!.id;
    const [file] = await db.select().from(modelFiles).where(eq(modelFiles.buildId, id));
    expect(file.encoding).toBe("gzip");
    expect(file.storedSize!).toBeLessThan(BRACKET.length * 0.9);
    const walked = walkStl(BRACKET);
    if (!walked.ok) throw new Error("bracket refused");
    const plain = await download(id);
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(Number(plain.headers["content-length"])).toBe(BRACKET.length);
    expect(Buffer.from(plain.rawPayload).equals(Buffer.from(walked.bytes))).toBe(true);
    const zipped = await download(id, { "accept-encoding": "gzip, deflate, br" });
    expect(zipped.headers["content-encoding"]).toBe("gzip");
    expect(Number(zipped.headers["content-length"])).toBe(file.storedSize);
    expect(gunzipSync(zipped.rawPayload).equals(Buffer.from(walked.bytes))).toBe(true);
    // q=0 refuses gzip.
    expect((await download(id, { "accept-encoding": "gzip;q=0" })).headers["content-encoding"]).toBeUndefined();
    expect(plain.headers["content-disposition"]).toBe('attachment; filename="bracket-v2-final-build1.stl"');
  });

  it("identity when gzip saves less than 10%: the stored bytes as they are, whatever the client takes", async () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * 200 - 100;
    const noisy = stl(Array.from({ length: 300 }, () => Array.from({ length: 9 }, rand)));
    const doc = await makeModel(w);
    const { put } = await fullBuild(w, w.o, doc, noisy, { source: null });
    const [file] = await db.select().from(modelFiles).where(eq(modelFiles.buildId, put.build!.id));
    expect(file.encoding).toBe("identity");
    expect(file.storedSize).toBe(noisy.length);
    const res = await download(put.build!.id, { "accept-encoding": "gzip" });
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.rawPayload.length).toBe(noisy.length);
  });

  it("every header of the table, by name; no ETag; Range ignored (a full 200); HEAD sends them with no body and reads no blob", async () => {
    const doc = await makeModel(w);
    const { put } = await fullBuild(w, w.o, doc, TRI, { source: null });
    const id = put.build!.id;
    const res = await download(id, { range: "bytes=0-9", "if-none-match": "*" });
    expect(res.statusCode).toBe(200);
    for (const [name, value] of Object.entries(MODEL_FILE_HEADERS)) expect(res.headers[name], name).toBe(value);
    expect(res.headers["content-type"]).toBe("application/octet-stream");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBe("default-src 'none'; sandbox; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.headers["accept-ranges"]).toBe("none");
    expect(res.headers.vary).toBe("Cookie, Authorization, Accept-Encoding");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="bracket-build1.stl"');
    expect(res.headers.etag).toBeUndefined();
    expect(res.headers["content-range"]).toBeUndefined();
    expect(res.rawPayload.length).toBe(TRI.length);

    // HEAD: the same headers and the length from the row; with the blob row gone it still answers, so it never read it.
    await db.delete(modelBlobs).where(and(eq(modelBlobs.buildId, id)));
    const head = await download(id, {}, "HEAD");
    expect(head.statusCode).toBe(200);
    for (const [name, value] of Object.entries(MODEL_FILE_HEADERS)) expect(head.headers[name], name).toBe(value);
    expect(head.headers["content-length"]).toBe(String(TRI.length));
    expect(head.rawPayload.length).toBe(0);
  });

  it("a refusal carries none of the file headers", async () => {
    const res = await download("00000000-0000-4000-8000-000000000000");
    refused(res, 404, S.fileNotFound);
    for (const name of [...Object.keys(MODEL_FILE_HEADERS).filter((n) => n !== "content-type" && n !== "vary"), "content-disposition"]) {
      expect(res.headers[name], name).toBeUndefined();
    }
  });

  it("titleSlug: NFKD, ASCII lower-case words joined by -, at most 40, `model` when empty", () => {
    expect(titleSlug("Bracket")).toBe("bracket");
    expect(titleSlug("  Ünïcode   Párt #2 ")).toBe("unicode-part-2");
    expect(titleSlug("日本の部品")).toBe("model");
    expect(titleSlug("")).toBe("model");
    expect(titleSlug(`${"a".repeat(39)} bb`)).toBe("a".repeat(39));
    expect(titleSlug("x".repeat(60)).length).toBe(40);
    expect(titleSlug('evil"; filename=x.html')).toBe("evil-filename-x-html");
  });
});

describe("in flight", () => {
  it("walks run one at a time with 4 PUTs in flight", async () => {
    const doc = await makeModel(w);
    const started = [];
    for (const who of [w.o, w.o, w.m, w.m]) started.push({ who, s: await startBuild(w, who, doc, BRACKET, { source: null }) });
    spy.most = 0;
    const before = spy.calls;
    const res = await Promise.all(started.map(({ who, s }) => putFile(w.app, who, s.build.id, BRACKET)));
    expect(res.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    expect(spy.calls - before).toBe(4);
    expect(spy.most).toBe(1);
  });

  it("uploads: the 3rd from one member is 429 `Slow down` (retryAfter 1), the 5th site-wide 503; a refusal frees nothing it didn't take", async () => {
    const doc = await makeModel(w);
    const { build } = await startBuild(w, w.o, doc, TRI);
    const mine = [w.rt.uploads.take(keyOf({ type: "user", id: w.o.id })), w.rt.uploads.take(keyOf({ type: "user", id: w.o.id }))];
    const slow = await putFile(w.app, w.o, build.id, TRI);
    expect(slow.statusCode).toBe(429);
    expect(slow.json()).toEqual({ error: S.slowDown, retryAfter: 1 });
    for (const f of mine) if (typeof f === "function") f();
    const others = ["a", "b", "c", "d"].map((k) => w.rt.uploads.take(`user:${k}`));
    const busy = await putFile(w.app, w.o, build.id, TRI);
    expect(busy.statusCode).toBe(503);
    expect(busy.headers["retry-after"]).toBe("1");
    expect(busy.json()).toEqual({ error: S.uploadsBusy });
    for (const f of others) if (typeof f === "function") f();
    expect(w.rt.uploads.inFlight).toBe(0);
    expect((await buildRow(build.id)).state).toBe("uploading");
    expect((await putFile(w.app, w.o, build.id, TRI)).statusCode).toBe(200);
    expect(w.rt.uploads.inFlight).toBe(0); // released on response
  });

  it("downloads: the 5th from one member is 429, the 9th site-wide 503; HEAD takes no slot", async () => {
    const doc = await makeModel(w);
    const { put } = await fullBuild(w, w.o, doc, TRI, { source: null });
    const me = keyOf({ type: "user", id: w.m.id });
    const mine = Array.from({ length: 4 }, () => w.rt.downloads.take(me));
    const slow = await download(put.build!.id);
    expect(slow.statusCode).toBe(429);
    expect(slow.json()).toEqual({ error: S.slowDown, retryAfter: 1 });
    expect((await download(put.build!.id, {}, "HEAD")).statusCode).toBe(200);
    for (const f of mine) if (typeof f === "function") f();
    const others = Array.from({ length: 8 }, (_, i) => w.rt.downloads.take(`user:x${i}`));
    const busy = await download(put.build!.id);
    expect(busy.statusCode).toBe(503);
    expect(busy.json()).toEqual({ error: S.downloadsBusy });
    expect(busy.headers["retry-after"]).toBe("1");
    for (const f of others) if (typeof f === "function") f();
    expect((await download(put.build!.id)).statusCode).toBe(200);
    expect(w.rt.downloads.inFlight).toBe(0);
  });
});

describe("the maker again, inside the store", () => {
  it("a maker who left the room, an agent without work, muted, narrowed or removed, a deleted doc: the build ends failed, no blob", async () => {
    const check = async (id: string, status: number, error: string) => {
      const row = await buildRow(id);
      expect(row.state, error).toBe("failed");
      expect(row.error).toBe(S.makerCantWork);
      expect(await blobsOf(id)).toEqual([]);
      void status;
    };
    // An agent's work taken away after its start: assertCan's refusal.
    const doc = await makeModel(w);
    const agent = { key: w.key };
    const muted = await startBuild(w, agent, doc, TRI, { source: null });
    const me = and(eq(roomMembers.roomId, w.roomId), eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, w.agentId));
    await db.update(roomMembers).set({ permissions: { post: true, react: true, work: false, scope: "full", muted: false } }).where(me);
    refused(await putFile(w.app, agent, muted.build.id, TRI), 403, CANT_WORK);
    await check(muted.build.id, 403, "work off");
    // Narrowed: its scope no longer shows the doc (made before it joined... here: `mentions`, which shows no doc).
    await db.update(roomMembers).set({ permissions: { post: true, react: true, work: true, scope: "full", muted: false } }).where(me);
    const narrowed = await startBuild(w, agent, doc, TRI, { source: null });
    await db.update(roomMembers).set({ permissions: { post: true, react: true, work: true, scope: "mentions", muted: false } }).where(me);
    refused(await putFile(w.app, agent, narrowed.build.id, TRI), 404, S.buildNotFound);
    await check(narrowed.build.id, 404, "narrowed");
    await db.update(roomMembers).set({ permissions: { post: true, react: true, work: true, scope: "full", muted: false } }).where(me);
    // Muted through the room's own door after its start: assertCan's MUTED.
    const silenced = await startBuild(w, agent, doc, TRI, { source: null });
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${w.agentId}`, { muted: true })).statusCode).toBe(200);
    refused(await putFile(w.app, agent, silenced.build.id, TRI), 403, MUTED);
    await check(silenced.build.id, 403, "muted");
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${w.agentId}`, { muted: false })).statusCode).toBe(200);
    // The doc deleted between the start and the PUT.
    const gone = await makeModel(w);
    const del = await startBuild(w, w.o, gone, TRI, { source: null });
    expect((await w.o.req("DELETE", `docs/${gone.id}`)).statusCode).toBe(204);
    refused(await putFile(w.app, w.o, del.build.id, TRI), 404, S.buildNotFound);
    await check(del.build.id, 404, "doc deleted");
    // An agent removed from the room by its owner (near the end: the world's agent is gone afterwards).
    const removed = await startBuild(w, agent, doc, TRI, { source: null });
    expect((await w.o.req("DELETE", `rooms/${w.roomId}/agents/${w.agentId}`)).statusCode).toBe(204);
    refused(await putFile(w.app, agent, removed.build.id, TRI), 404, S.buildNotFound);
    await check(removed.build.id, 404, "removed");
    // A member who left the room (last: they're gone from this world's room afterwards).
    const left = await startBuild(w, w.m, doc, TRI, { source: null });
    expect((await w.m.req("DELETE", `rooms/${w.roomId}/members/me`)).statusCode).toBe(204);
    refused(await putFile(w.app, w.m, left.build.id, TRI), 404, S.buildNotFound);
    await check(left.build.id, 404, "left");
  });
});
