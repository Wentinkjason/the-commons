// What: files-http.ts against a fake fetch: each F1c call's method, path, headers and body (the pieces as
// application/octet-stream, never JSON; X-Commons on every write), 204s, and a refusal carrying the API's sentence,
// `received` and `retryAfter` (from the body, else the Retry-After header; a non-JSON 502 still refuses).
// Why: the API's routes are built in parallel; this pins the web's side to the spec's words.
// F1g: F1d's and F1e's routes (read, describe, remove, restore, the room's switch, the admin's) and the byte addresses.
// How to tell it works: `npm test -w apps/web`. What makes it stale: F1c's routes changing as built.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "./errors";
import { httpFiles } from "./files-http";
import { httpApi } from "./client";

interface Seen { url: string; method: string; headers: Record<string, string>; body: unknown }
function fakeFetch(answer: (s: Seen) => Response) {
  const seen: Seen[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const s = { url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body };
    seen.push(s);
    return answer(s);
  }));
  return seen;
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

afterEach(() => { vi.unstubAllGlobals(); });

describe("files-http: the F1c routes", () => {
  it("are what the client answers (no stub left for them)", () => {
    expect(httpApi.startUpload).toBe(httpFiles.startUpload);
    expect(httpApi.putUploadPiece).toBe(httpFiles.putUploadPiece);
  });
  it("send the method, path, headers and body the spec names", async () => {
    const seen = fakeFetch((s) => (s.method === "DELETE" || s.url.endsWith("/thumb") ? new Response(null, { status: 204 }) : json(200, { ok: s.url })));
    const piece = new Blob([new Uint8Array([1, 2, 3])]);
    await httpFiles.filesConfig();
    await httpFiles.startUpload("r 1", { size: 1234 });
    await httpFiles.putUploadPiece("u1", 524288, piece);
    await httpFiles.putUploadThumb("u1", piece);
    await httpFiles.completeUpload("u1");
    await httpFiles.completeUpload("u1", { alt: "a sketch" });
    await httpFiles.getUpload("u1");
    expect(await httpFiles.cancelUpload("u1")).toBeUndefined();
    await httpFiles.myUploads("r1");
    await httpFiles.roomFileUsage("r1");
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      "GET /api/v1/files/config",
      "POST /api/v1/rooms/r%201/uploads",
      "PUT /api/v1/uploads/u1/bytes?offset=524288",
      "PUT /api/v1/uploads/u1/thumb",
      "POST /api/v1/uploads/u1/complete",
      "POST /api/v1/uploads/u1/complete",
      "GET /api/v1/uploads/u1",
      "DELETE /api/v1/uploads/u1",
      "GET /api/v1/rooms/r1/uploads/mine",
      "GET /api/v1/rooms/r1/files/usage",
    ]);
    expect(seen[0].headers["X-Commons"]).toBeUndefined();
    expect(seen[1]).toMatchObject({ headers: { "X-Commons": "1", "Content-Type": "application/json" }, body: '{"size":1234}' });
    expect(seen[2].headers).toEqual({ "X-Commons": "1", "Content-Type": "application/octet-stream" });
    expect(seen[2].body).toBe(piece);
    expect(seen[3].headers["Content-Type"]).toBe("application/octet-stream");
    expect(seen[4].body).toBe("{}");
    expect(seen[5].body).toBe('{"alt":"a sketch"}');
    expect(seen[7].headers).toEqual({ "X-Commons": "1" });
  });
  it("F1g: F1d's and F1e's routes, each method, path and body (X-Commons on every write)", async () => {
    const seen = fakeFetch((s) => (s.method === "DELETE" || s.url.endsWith("/remove") ? new Response(null, { status: 204 }) : json(200, { ok: s.url })));
    await httpFiles.getFile("f 1");
    await httpFiles.describeFile("f1", "the wrist mount");
    await httpFiles.removeFile("f1");
    await httpFiles.removeFile("f1", { reason: "Wrong part", report: true });
    await httpFiles.restoreFile("f1");
    await httpFiles.setRoomFiles("r1", "mods");
    await httpFiles.adminFilesUsage();
    await httpFiles.adminGetFile("f1");
    await httpFiles.adminRemoveFile("f1", "not allowed here");
    await httpFiles.adminHoldFile("f1", "looking");
    await httpFiles.adminReleaseFile("f1");
    expect(seen.map((s) => `${s.method} ${s.url} ${typeof s.body === "string" ? s.body : ""}`.trim())).toEqual([
      "GET /api/v1/files/f%201",
      'PATCH /api/v1/files/f1 {"alt":"the wrist mount"}',
      "DELETE /api/v1/files/f1 {}",
      'DELETE /api/v1/files/f1 {"reason":"Wrong part","report":true}',
      "POST /api/v1/files/f1/restore",
      'PATCH /api/v1/rooms/r1/settings {"files":{"who":"mods"}}',
      "GET /api/v1/admin/files/usage",
      "GET /api/v1/admin/files/f1",
      'POST /api/v1/admin/files/f1/remove {"reason":"not allowed here"}',
      'POST /api/v1/admin/files/f1/hold {"reason":"looking"}',
      "POST /api/v1/admin/files/f1/release",
    ]);
    expect(seen.filter((s) => s.method !== "GET").every((s) => s.headers["X-Commons"] === "1")).toBe(true);
  });
  it("F1g: the byte addresses are on the app's origin, /api/v1/files/<id>/..., download only on content", () => {
    expect(httpFiles.fileUrl("f1", "thumb")).toBe("/api/v1/files/f1/thumb");
    expect(httpFiles.fileUrl("f1", "content")).toBe("/api/v1/files/f1/content");
    expect(httpFiles.fileUrl("f1", "content", { download: true })).toBe("/api/v1/files/f1/content?download=1");
    expect(httpFiles.fileUrl("f1", "thumb", { download: true })).toBe("/api/v1/files/f1/thumb");
    expect(httpFiles.adminFileUrl("f1", "content")).toBe("/api/v1/admin/files/f1/content");
    expect(httpApi.fileUrl).toBe(httpFiles.fileUrl);
  });
  it("a refusal carries the sentence, received and retryAfter", async () => {
    fakeFetch(() => json(409, { error: "This upload is at byte 1024. Continue from there.", received: 1024 }));
    const e = await httpFiles.putUploadPiece("u1", 0, new Blob(["x"])).catch((x) => x as ApiRequestError);
    expect(e).toBeInstanceOf(ApiRequestError);
    expect(e).toMatchObject({ status: 409, message: "This upload is at byte 1024. Continue from there.", extra: { received: 1024 } });
    fakeFetch(() => json(429, { error: "Slow down", retryAfter: 1 }));
    expect(await httpFiles.putUploadPiece("u1", 0, new Blob(["x"])).catch((x) => x)).toMatchObject({ status: 429, message: "Slow down", extra: { retryAfter: 1 } });
    fakeFetch(() => json(503, { error: "Lots of uploads at once. Trying again in a moment." }, { "Retry-After": "1" }));
    expect(await httpFiles.startUpload("r1", { size: 1 }).catch((x) => x)).toMatchObject({ status: 503, extra: { retryAfter: 1 } });
    fakeFetch(() => new Response("<html>Bad Gateway</html>", { status: 502, statusText: "Bad Gateway" }));
    expect(await httpFiles.putUploadPiece("u1", 0, new Blob(["x"])).catch((x) => x)).toMatchObject({ status: 502, message: "Bad Gateway", extra: {} });
  });
});
