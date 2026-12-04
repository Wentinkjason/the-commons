// What: the HTTP calls behind the model page (MODEL-DOCS-SPEC CAD1d), each a plain wrapper of a CAD1c route: GET
// /docs/:id/model, GET /docs/:id/timeline, POST /docs/:id/builds, PUT /model-builds/:id/files/:format (the bytes as
// application/octet-stream, never JSON), GET /model-builds/:id and /source, the file's address and its bytes (fetched
// with the session, `signal` aborting a superseded fetch), PATCH and DELETE /model-builds/:id, POST /docs/:id/steps and
// DELETE /model-steps/:id. A refusal is an ApiRequestError with the API's sentence (and `retryAfter` when it says one).
// CAD2's claim calls stay stubs (api/models.ts).
// Why apart from client.ts: the binary PUT and the byte read are the models' own; the rest of the client is unchanged.
// How to tell it works: api/models-http.test.ts against a fake fetch (method, path, headers, body, a refusal, an abort).
// What makes it stale: CAD1c part 2 changing a route or a body as built (PATCH, DELETE and the step routes answer 501
// until it merges), CAD2 (the claim joins here), CAD11 (a second file format).
import { API_VERSION, type BuildSourceView, type BuildView, type ModelInfo, type PostBuildResponse, type PutModelFileResponse, type StepView, type TimelinePage } from "@commons/shared";
import { ApiRequestError, type ApiErrorExtra } from "./errors";
import type { ModelsApi } from "./models";

const BASE = `/api/${API_VERSION}`;
const enc = encodeURIComponent;

export type HttpModelsApi = Omit<ModelsApi, "claimModel" | "releaseModelClaim">;

async function refusal(res: Response): Promise<ApiRequestError> {
  let code = res.statusText || "error";
  let message: string | undefined;
  const extra: ApiErrorExtra = {};
  try {
    const j = (await res.json()) as { error?: string; message?: string; retryAfter?: unknown };
    code = j.error ?? code;
    message = j.message;
    if (typeof j.retryAfter === "number") extra.retryAfter = j.retryAfter;
  } catch { /* a non-JSON body (a proxy's 502) */ }
  if (extra.retryAfter === undefined) {
    const h = Number(res.headers.get("Retry-After"));
    if (Number.isFinite(h) && h > 0) extra.retryAfter = h;
  }
  return new ApiRequestError(res.status, code, message, extra);
}

async function call<T>(method: string, path: string, body?: { json: unknown } | { bytes: Blob | ArrayBuffer }): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET") headers["X-Commons"] = "1";
  let payload: BodyInit | undefined;
  if (body && "json" in body) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body.json); }
  if (body && "bytes" in body) { headers["Content-Type"] = "application/octet-stream"; payload = body.bytes; }
  const res = await fetch(BASE + path, { method, headers, credentials: "include", body: payload });
  if (!res.ok) throw await refusal(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** The one address of a build file (rule 6): on the app's origin, read with the session, for good. */
export const modelFilePath = (buildId: string, format: string) => `${BASE}/model-builds/${enc(buildId)}/files/${enc(format)}`;

export const httpModels: HttpModelsApi = {
  getModel: (docId) => call<ModelInfo>("GET", `/docs/${enc(docId)}/model`),
  modelTimeline: (docId, opts = {}) => {
    const q = new URLSearchParams();
    if (opts.before !== undefined) q.set("before", String(opts.before));
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return call<TimelinePage>("GET", `/docs/${enc(docId)}/timeline${qs ? `?${qs}` : ""}`);
  },
  postBuild: (docId, req) => call<PostBuildResponse>("POST", `/docs/${enc(docId)}/builds`, { json: req }),
  putModelFile: (buildId, format, bytes) =>
    call<PutModelFileResponse>("PUT", `/model-builds/${enc(buildId)}/files/${enc(format)}`, { bytes }),
  getBuild: (buildId) => call<BuildView>("GET", `/model-builds/${enc(buildId)}`),
  getBuildSource: (buildId) => call<BuildSourceView>("GET", `/model-builds/${enc(buildId)}/source`),
  modelFileUrl: (buildId, format) => modelFilePath(buildId, format),
  async modelFileBytes(buildId, format, opts = {}) {
    // The browser decodes a gzip answer itself (Content-Encoding); the bytes are the rebuilt STL either way.
    const res = await fetch(modelFilePath(buildId, format), { credentials: "include", signal: opts.signal });
    if (!res.ok) throw await refusal(res);
    return res.arrayBuffer();
  },
  patchBuild: (buildId, req) => call<BuildView>("PATCH", `/model-builds/${enc(buildId)}`, { json: req }),
  removeBuild: async (buildId) => { await call<void>("DELETE", `/model-builds/${enc(buildId)}`); },
  postStep: (docId, req) => call<StepView>("POST", `/docs/${enc(docId)}/steps`, { json: req }),
  removeStep: async (stepId) => { await call<void>("DELETE", `/model-steps/${enc(stepId)}`); },
};
