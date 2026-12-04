// What: models-http.ts against a fake fetch: each CAD1c call's method, path, headers and body (the file as
// application/octet-stream, never JSON; X-Commons on every write and never on a read), 204s, a refusal carrying the
// API's sentence and `retryAfter`, and a byte read that passes its AbortSignal on.
// Why: the API's part 2 (keep, remove, steps) is built in parallel; this pins the web's side to the spec's routes.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a CAD1c route changing as built.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "./errors";
import { httpModels, modelFilePath } from "./models-http";
import { httpApi } from "./client";

interface Seen { url: string; method: string; headers: Record<string, string>; body: unknown; signal?: AbortSignal | null }
function fakeFetch(answer: (s: Seen) => Response) {
  const seen: Seen[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const s = { url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body, signal: init.signal };
    seen.push(s);
    return answer(s);
  }));
  return seen;
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

afterEach(() => { vi.unstubAllGlobals(); });

describe("models-http: the CAD1c routes", () => {
  it("are what the client answers (CAD2's claim stays a stub)", () => {
    expect(httpApi.getModel).toBe(httpModels.getModel);
    expect(httpApi.modelFileBytes).toBe(httpModels.modelFileBytes);
    expect(httpApi.removeStep).toBe(httpModels.removeStep);
    expect(httpApi.modelFileUrl("b 1", "stl")).toBe("/api/v1/model-builds/b%201/files/stl");
  });

  it("send the method, path, headers and body the spec names", async () => {
    const seen = fakeFetch((s) => (s.method === "DELETE" ? new Response(null, { status: 204 }) : json(200, { ok: s.url })));
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    await httpModels.getModel("d1");
    await httpModels.modelTimeline("d1");
    await httpModels.modelTimeline("d1", { before: 40, limit: 100 });
    await httpModels.postBuild("d1", { source: "x", sourceVersion: 2, files: [{ format: "stl", size: 3, sha256: "a".repeat(64) }] });
    await httpModels.putModelFile("b1", "stl", bytes);
    await httpModels.getBuild("b1");
    await httpModels.getBuildSource("b1");
    await httpModels.patchBuild("b1", { kept: true, label: "v1" });
    expect(await httpModels.removeBuild("b1")).toBeUndefined();
    await httpModels.postStep("d1", { text: "added the holes" });
    expect(await httpModels.removeStep("s1")).toBeUndefined();
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      "GET /api/v1/docs/d1/model",
      "GET /api/v1/docs/d1/timeline",
      "GET /api/v1/docs/d1/timeline?before=40&limit=100",
      "POST /api/v1/docs/d1/builds",
      "PUT /api/v1/model-builds/b1/files/stl",
      "GET /api/v1/model-builds/b1",
      "GET /api/v1/model-builds/b1/source",
      "PATCH /api/v1/model-builds/b1",
      "DELETE /api/v1/model-builds/b1",
      "POST /api/v1/docs/d1/steps",
      "DELETE /api/v1/model-steps/s1",
    ]);
    for (const s of seen) expect(s.headers["X-Commons"], s.url).toBe(s.method === "GET" ? undefined : "1");
    expect(seen[4].headers["Content-Type"]).toBe("application/octet-stream");
    expect(seen[4].body).toBe(bytes);
    expect(seen[3].headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(seen[7].body as string)).toEqual({ kept: true, label: "v1" });
  });

  it("read a file's bytes with the session, passing the abort signal on", async () => {
    const seen = fakeFetch(() => new Response(new Uint8Array([9, 8, 7]), { status: 200 }));
    const ctl = new AbortController();
    const buf = await httpModels.modelFileBytes("b1", "stl", { signal: ctl.signal });
    expect([...new Uint8Array(buf)]).toEqual([9, 8, 7]);
    expect(seen[0].url).toBe(modelFilePath("b1", "stl"));
    expect(seen[0].signal).toBe(ctl.signal);
  });

  it("refuse with the API's sentence and its retryAfter (body, else header)", async () => {
    fakeFetch((s) => (s.url.endsWith("/files/stl")
      ? json(404, { error: "File not found" })
      : json(503, { error: "Lots of downloads at once. Trying again in a moment." }, { "Retry-After": "1" })));
    await expect(httpModels.modelFileBytes("b1", "stl")).rejects.toMatchObject({ status: 404, message: "File not found" });
    const e = await httpModels.getModel("d1").catch((x) => x);
    expect(e).toBeInstanceOf(ApiRequestError);
    expect(e.status).toBe(503);
    expect(e.extra.retryAfter).toBe(1);
  });
});
