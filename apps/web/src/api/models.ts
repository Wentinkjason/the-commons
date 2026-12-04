// What: MODEL-DOCS-SPEC CAD1a's web contract: every model method CommonsApi gains (a model's facts, its timeline, posting
// a build and its file, reading a build, its source and its bytes, keeping, removing, step notes, and CAD2's claim),
// each a stub on BOTH implementations (client.ts httpApi and mock.ts mockApi spread modelsNotBuilt()) that rejects with
// ModelsNotBuiltError, or throws it for the one that returns an address (modelFileUrl). CAD1d makes both real (the mock
// with its seeded model).
// Why: the web slice (CAD1d) starts once the shared contract is in, against an API built in parallel (CAD1c); a stub that
// rejects (never one that quietly resolves) can't make a page look finished. Components never build a model file's
// address themselves: they call api.modelFileUrl(buildId, format), or read the bytes with api.modelFileBytes.
// How to tell it works: api/models-stubs.test.ts; `npm run typecheck -w apps/web` (MODELS_NAMES must name every method).
// What makes it stale: CAD1d building the calls (each leaves the stub list), CAD2 building the claim, a method CAD1d
// needs that isn't here (add it here first, with its shared types).
import type {
  BuildSourceView, BuildView, ModelClaimRequest, ModelFormat, ModelInfo, PatchBuildRequest, PostBuildRequest,
  PostBuildResponse, PostStepRequest, PutModelFileResponse, StepView, TimelinePage,
} from "@commons/shared";

export interface ModelsApi {
  // ---- A model (CAD1c)
  /** GET /docs/:id/model. */
  getModel(docId: string): Promise<ModelInfo>;
  /** GET /docs/:id/timeline?before=<seq>&limit=1..100: newest first. */
  modelTimeline(docId: string, opts?: { before?: number; limit?: number }): Promise<TimelinePage>;
  // ---- Builds
  /** POST /docs/:id/builds: the build (uploading, or failed with `error`) and where its file goes. */
  postBuild(docId: string, req: PostBuildRequest): Promise<PostBuildResponse>;
  /** PUT /model-builds/:id/files/:format, application/octet-stream of exactly the declared size. */
  putModelFile(buildId: string, format: ModelFormat, bytes: Blob | ArrayBuffer): Promise<PutModelFileResponse>;
  getBuild(buildId: string): Promise<BuildView>;
  /** GET /model-builds/:id/source: the build's own text (null when pruned). */
  getBuildSource(buildId: string): Promise<BuildSourceView>;
  /** The address of a build file on the app's origin (`/api/v1/model-builds/<id>/files/<format>`), for a download link. */
  modelFileUrl(buildId: string, format: ModelFormat): string;
  /** The file's bytes for the viewer (fetch with the session; `signal` aborts a superseded fetch). */
  modelFileBytes(buildId: string, format: ModelFormat, opts?: { signal?: AbortSignal }): Promise<ArrayBuffer>;
  /** PATCH /model-builds/:id {kept?, label?}: keeping is how the final is chosen. */
  patchBuild(buildId: string, req: PatchBuildRequest): Promise<BuildView>;
  /** DELETE /model-builds/:id (204, again 204): its maker, the owner or a mod; no undo. */
  removeBuild(buildId: string): Promise<void>;
  // ---- Steps
  postStep(docId: string, req: PostStepRequest): Promise<StepView>;
  removeStep(stepId: string): Promise<void>;
  // ---- The claim (CAD2)
  claimModel(docId: string, req?: ModelClaimRequest): Promise<ModelInfo>;
  /** DELETE /docs/:id/model/claim: the holder releases, or a person takes over. */
  releaseModelClaim(docId: string): Promise<void>;
}

/** Every ModelsApi method, once (the type makes the list complete: a missing or extra name doesn't compile). */
const MODELS_NAMES: Record<keyof ModelsApi, true> = {
  getModel: true, modelTimeline: true, postBuild: true, putModelFile: true, getBuild: true, getBuildSource: true,
  modelFileUrl: true, modelFileBytes: true, patchBuild: true, removeBuild: true, postStep: true, removeStep: true,
  claimModel: true, releaseModelClaim: true,
};
export const MODELS_METHODS = Object.keys(MODELS_NAMES) as (keyof ModelsApi)[];
/** The one that returns an address rather than a promise: its stub throws. */
export const MODELS_SYNC_METHODS: readonly (keyof ModelsApi)[] = ["modelFileUrl"];

/** What a models stub rejects (or throws) with: the method has nothing behind it yet. */
export class ModelsNotBuiltError extends Error {
  constructor(readonly method: string) {
    super(`${method} isn't built yet (models)`);
    this.name = "ModelsNotBuiltError";
  }
}

/** A stub for every models method: each call rejects (modelFileUrl throws) and sends nothing. */
export function modelsNotBuilt(): ModelsApi {
  const stubs: Record<string, (...args: unknown[]) => unknown> = {};
  for (const name of MODELS_METHODS) {
    stubs[name] = MODELS_SYNC_METHODS.includes(name)
      ? () => { throw new ModelsNotBuiltError(name); }
      : () => Promise.reject(new ModelsNotBuiltError(name));
  }
  return stubs as unknown as ModelsApi;
}
