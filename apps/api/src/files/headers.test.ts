// What: UPLOADS-SPEC F1d, files/headers.test.ts: an onSend hook on the whole app fails any answer with a body whose
// Content-Type isn't application/json unless sendFile (files/serve.ts) or sendModelFile (models/serve.ts) marked it, or
// its route is on the short allow-list below with a reason. A picture's whole life (start, pieces, thumbnail, complete,
// attach, every read, HEAD, 304, ?download=1, refusals) and the allow-listed route are walked through it. Then every
// header of the spec's table, by name, on a PNG and a JPEG, the original and the thumbnail, inline and as a download.
// Why: rule 4, every file byte goes out one way. A later bytes route anywhere (F4's /docs/:id/files, an export) that
// skips sendFile fails here instead of shipping without the header set.
// How to tell it works: `npm test -w apps/api -- files/headers`. Send a picture's bytes any other way (or drop the mark
// in sendFile) and the walk names the route.
// What makes it stale: a new non-JSON route (add it to ALLOWED with its reason, or send it through sendFile), F1i (GIF
// and WebP join the types), F2 (application/octet-stream for files that aren't pictures; the download fallback of gate
// step 6), sendFile and sendModelFile becoming one function (one mark).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 }); // whole uploads through the app; past the 5 s default under a full suite's load
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyReply, FastifyRequest } from "fastify";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js";
import { person, roomWith } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { isModelFileReply } from "../models/serve.js";
import { FILE_HEADERS, isFileReply } from "./serve.js";

const here = dirname(fileURLToPath(import.meta.url));
const fx = (name: string) => readFileSync(join(here, "fixtures", name));
const PNG = fx("chrome-canvas.png"); // 160 x 120
const JPEG = fx("camera-baseline.jpg");
const THUMB = fx("chrome-canvas.jpg"); // 160 x 120

/**
 * Non-JSON answers that don't go through sendFile or sendModelFile, each with its reason (read from main when this test
 * was written, 2026-12-03: models/headers.test.ts found the same one).
 */
const ALLOWED: Record<string, string> = {
  "GET /api/v1/docs/:id/state": "D1b's Yjs state for D2's large opens: an update, never a file, read by the editor with fetch",
};

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
const seen: { route: string; type: string; marked: boolean; status: number; hasBody: boolean }[] = [];

beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
  app.addHook("onSend", async (req: FastifyRequest, reply: FastifyReply, payload) => {
    const type = String(reply.getHeader("content-type") ?? "");
    seen.push({
      route: `${req.method} ${req.routeOptions.url ?? req.url}`, type, status: reply.statusCode,
      marked: isFileReply(reply) || isModelFileReply(reply), hasBody: payload !== undefined && payload !== null && payload !== "",
    });
    return payload;
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
});

const get = (sid: string, method: "GET" | "HEAD", path: string, headers: Record<string, string> = {}) =>
  app.inject({ method, url: `/api/v1/${path}`, headers, cookies: { [SESSION_COOKIE]: sid } });

describe("every non-JSON answer goes through sendFile (or the model files' sendModelFile)", () => {
  it("a picture's whole life, its refusals and the allow-listed doc state: nothing else sends bytes", async () => {
    const o = await person(app);
    const m = await person(app);
    const roomId = await roomWith(o, [m]);
    const f = await uploadPicture(app, o, roomId, PNG, { thumb: THUMB });
    expect((await o.req("POST", `rooms/${roomId}/messages`, { body: "see", attachments: [f.id] })).statusCode).toBe(201);
    for (const which of ["content", "thumb"]) {
      expect((await get(m.sid, "GET", `files/${f.id}/${which}`)).statusCode).toBe(200);
      expect((await get(m.sid, "GET", `files/${f.id}/${which}?download=1`)).statusCode).toBe(200);
      expect((await get(m.sid, "GET", `files/${f.id}/${which}`, { range: "bytes=0-3" })).statusCode).toBe(200);
      expect((await get(m.sid, "HEAD", `files/${f.id}/${which}`)).statusCode).toBe(200);
      expect((await get(m.sid, "GET", `files/${f.id}/${which}`, { "if-none-match": `"${f.id}-${which === "content" ? "o" : "t"}"` })).statusCode).toBe(304);
    }
    expect((await get(m.sid, "GET", `files/${f.id}`)).statusCode).toBe(200);
    const stranger = await person(app);
    expect((await get(stranger.sid, "GET", `files/${f.id}/content`)).statusCode).toBe(404);
    expect((await o.req("PATCH", `files/${f.id}`, { alt: "a plan" })).statusCode).toBe(200);
    const doc = await o.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "notes", text: "hello" });
    expect(doc.statusCode, doc.body).toBe(201);
    expect((await get(o.sid, "GET", `docs/${doc.json().id}/state`)).statusCode).toBe(200);

    const bad = seen.filter((s) => s.hasBody && s.type && !s.type.startsWith("application/json") && !s.marked && !ALLOWED[s.route]);
    expect(bad).toEqual([]);
    for (const s of seen.filter((x) => x.marked)) {
      expect(s.route).toMatch(/^(GET|HEAD) \/api\/v1\/files\/:id\/(content|thumb)$/);
      if (s.status === 200) expect(["image/png", "image/jpeg"]).toContain(s.type);
    }
    for (const s of seen.filter((x) => x.status >= 400)) {
      expect(s.marked, s.route).toBe(false);
      expect(s.type, s.route).toMatch(/^application\/json/);
    }
    expect(seen.filter((s) => s.marked && s.status === 200 && s.route.startsWith("GET")).length).toBe(6);
    expect(seen.some((s) => s.route === "GET /api/v1/docs/:id/state" && !s.type.startsWith("application/json"))).toBe(true);
  });
});

describe("the header set, header by header", () => {
  it("each header on a PNG and a JPEG, original and thumbnail, inline and with ?download=1; a refusal carries none", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, []);
    const png = await uploadPicture(app, o, roomId, PNG, { thumb: THUMB });
    const jpg = await uploadPicture(app, o, roomId, JPEG);
    const cases: [string, "content" | "thumb", string, string][] = [
      [png.id, "content", "image/png", "png"], [png.id, "thumb", "image/jpeg", "jpg"], [jpg.id, "content", "image/jpeg", "jpg"],
    ];
    for (const [id, which, type, ext] of cases) {
      for (const download of [false, true]) {
        const res = await get(o.sid, "GET", `files/${id}/${which}${download ? "?download=1" : ""}`);
        expect(res.statusCode).toBe(200);
        for (const [name, value] of Object.entries(FILE_HEADERS)) expect(res.headers[name], `${which} ${name}`).toBe(value);
        expect(res.headers["content-type"]).toBe(type);
        expect(res.headers.etag).toBe(`"${id}-${which === "content" ? "o" : "t"}"`);
        expect(res.headers["content-length"]).toBe(String(res.rawPayload.length));
        // ?download=1 names the original only; a thumbnail is always inline.
        const named = download && which === "content";
        expect(res.headers["content-disposition"]).toBe(named ? `attachment; filename="picture-${id.replace(/-/g, "").slice(0, 8)}.${ext}"` : "inline");
      }
    }
    // The spec's table, word for word.
    expect(FILE_HEADERS).toEqual({
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "cross-origin-resource-policy": "same-origin",
      "cross-origin-opener-policy": "same-origin",
      "referrer-policy": "no-referrer",
      "cache-control": "private, no-cache",
      "accept-ranges": "none",
      vary: "Cookie, Authorization",
    });
    const refused = await get(o.sid, "GET", `files/${jpg.id}/thumb`); // no thumbnail
    expect(refused.statusCode).toBe(404);
    for (const name of [...Object.keys(FILE_HEADERS).filter((h) => h !== "vary"), "etag", "content-disposition"]) {
      expect(refused.headers[name], name).toBeUndefined();
    }
  });
});
