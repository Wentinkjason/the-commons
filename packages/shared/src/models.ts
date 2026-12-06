// What: the models contract (MODEL-DOCS-SPEC CAD1a "Shared contract", additive only; the spec lives outside the repo in
// the research folder `people-and-agents-platform/MODEL-DOCS-SPEC.md`): the views of a model, a build, a step and the
// timeline, the request and answer shapes of every model route, the events' data, MODEL_LIMITS, and every sentence the
// model routes answer with, so the API, the web and its mock word each refusal alike. The STL walker's own sentences
// are CAD1b's (model/walk.ts).
// Why here, all at once: CAD1c (the API) and CAD1d (the web) are built side by side once this is in; every name they
// share is fixed before either starts, as the files contract was.
// How to tell it works: the API and the web compile against it; packages/shared/test/models-contract.test.ts checks the
// values (events, limits, sentences); apps/web api/models-stubs.test.ts proves every CommonsApi method below is a stub
// on both implementations until CAD1d.
// What makes it stale: a slice that ships a shape or a sentence that differs from this file (then this file is wrong:
// fix it here, in that slice's commit); CAD2 (claim routes, 3MF and STEP), CAD4 (`assembly` joins ModelLang), CAD5
// (pins on BuildView), CAD11 (GLB views, `parts`).
//
// Wire rules (MODEL-DOCS-SPEC rules 2, 3, 6 and "Never in any view"):
//   - Never in any view, event or log line: blob bytes, the uploaded file's own SHA-256 (only the stored copy's), a
//     maker's local path. No frame carries bytes or source text (the source is read with GET /model-builds/:id/source).
//   - A link to a model file is `/api/v1/model-builds/<id>/files/<format>` for good; every byte is fetched with the
//     session on the app's origin (no signed URLs).
//   - A removed build's view is a stub: id, docId, number, seq, by, createdAt, state and removed, and nothing else.
//   - Member text (source, notes, errors, steps, labels, params) is data: it never addresses, mentions or grants.
import type { Author } from "./index.js";
import { filesInAbout, filesMb } from "./files.js";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

/** The language a model's source is written in. CAD4 adds "assembly" (the database knows it already). */
export type ModelLang = "cadquery" | "build123d" | "openscad" | "jscad" | "other";
export const MODEL_LANGS: readonly ModelLang[] = ["cadquery", "build123d", "openscad", "jscad", "other"];
/** A build's file formats. The API refuses `glb` until CAD11 and `3mf` and `step` until CAD2. */
export type ModelFormat = "glb" | "stl" | "3mf" | "step";
export const MODEL_FORMATS: readonly ModelFormat[] = ["glb", "stl", "3mf", "step"];
/** Rule 4: the build's source is the doc's newest text, an older text the doc had, or there is no source. */
export type BuildSourceState = "current" | "based_on" | "none";
/** A build file as a reader sees it (a `waiting` file is never shown). */
export type ModelFileState = "ready" | "pruned" | "removed";
/** A build's parameters: at most MODEL_LIMITS.paramsMax names, each a finite number, a short string or a boolean. */
export type ModelParams = Record<string, number | string | boolean>;

/** DocSummary.model: filled by GET /rooms/:id/docs from rows (never by loading a doc), for `MODEL · build 14 · 2 min ago`. */
export interface ModelDocSummary { lang: ModelLang; latestNumber?: number; latestAt?: string }

/** CAD2: who is building a model, until when, and their note. */
export interface ModelClaim { by: Author; until: string; note?: string }

/** One of a build's files. `view`: drawn by the viewer (in CAD1 the one STL is both the view and the print file). */
export interface BuildFileView { format: ModelFormat; view: boolean; size: number; state: ModelFileState }

/** A build that is not removed. */
export interface LiveBuildSummary {
  id: string;
  docId: string;
  number: number;
  seq: number;
  /**
   * `ready` and `failed` are what every reader sees. `uploading` is seen only by its maker (POST /docs/:id/builds's
   * answer and GET /model-builds/:id) and is in no list and no event.
   */
  state: "uploading" | "ready" | "failed";
  by: Author;
  createdAt: string;
  readyAt?: string;
  note?: string;
  error?: string;
  /** The doc version the source is based on; absent for a mesh made outside any text (`sourceState: "none"`). */
  sourceVersion?: number;
  sourceState: BuildSourceState;
  /** false only for a `based_on` source no model_text_hashes row holds ("Made from text that isn't in the doc"). */
  sourceInDoc?: boolean;
  /** When the doc's text first changed after this build's text. */
  textChangedAt?: string;
  sourceSha256?: string;
  triangles?: number;
  /** Millimetres, printer axes, Z up. */
  size?: { x: number; y: number; z: number };
  /** CAD11: part ids and their triangles. */
  parts?: { id: string; triangles: number }[];
  files: BuildFileView[];
  params?: ModelParams;
  kept?: { at: string; by: Author; label?: string };
}
/** A removed build: the stub the timeline keeps (`Build 12 removed by its maker` / `by a mod`), and nothing else. */
export interface RemovedBuildSummary {
  id: string;
  docId: string;
  number: number;
  seq: number;
  state: "removed";
  by: Author;
  createdAt: string;
  removed: { by: "maker" | "mod"; at: string };
}
/** MODEL-DOCS-SPEC's `BuildSummary`: a live build or a removed one's stub (tell them apart with isRemovedBuild). */
export type BuildSummary = LiveBuildSummary | RemovedBuildSummary;
export const isRemovedBuild = (b: BuildSummary): b is RemovedBuildSummary => b.state === "removed";
/** GET /model-builds/:id. Nothing more than BuildSummary in CAD1 (CAD5 adds pins). */
export type BuildView = BuildSummary;

/** GET /docs/:id/model. `final`: the newest kept build, else the newest ready one. `sourceSha256`: the newest text's. */
export interface ModelInfo {
  docId: string;
  lang: ModelLang;
  version: number;
  sourceSha256: string;
  latest?: BuildSummary;
  final?: BuildSummary;
  counts: { builds: number; ready: number; failed: number; kept: number };
  bytes: { used: number; max: number };
  /** CAD2. */
  claim?: ModelClaim;
}

/** A step note between builds. */
export interface StepView { id: string; docId: string; seq: number; by: Author; text: string; sourceVersion?: number; createdAt: string }
export type TimelineItem = { type: "build"; build: BuildSummary } | { type: "step"; step: StepView };
/** GET /docs/:id/timeline?before=<seq>&limit=1..100: newest first; `nextBefore` when there is more. */
export interface TimelinePage { items: TimelineItem[]; nextBefore?: number }

/** POST /docs/:id/builds. `source: null` for a mesh made outside any text. In CAD1 `files` is exactly one STL (the view). */
export interface PostBuildRequest {
  source: string | null;
  sourceVersion?: number;
  note?: string;
  params?: ModelParams;
  error?: string;
  files?: { format: ModelFormat; size: number; sha256: string; view?: true }[];
}
/** Where each declared file goes: `/api/v1/model-builds/<id>/files/<format>`, PUT as application/octet-stream. */
export interface PostBuildResponse { build: BuildSummary; uploads: { format: ModelFormat; path: string }[] }
/** PUT /model-builds/:id/files/:format. `build` when it was the build's last file. */
export interface PutModelFileResponse { format: ModelFormat; state: "ready"; build?: BuildView }
/** GET /model-builds/:id/source. `text: null` with `pruned: true` when retention dropped it. */
export interface BuildSourceView {
  text: string | null;
  sha256: string;
  sourceVersion: number;
  sourceState: BuildSourceState;
  sourceInDoc: boolean;
  pruned?: true;
}
/** POST /docs/:id/steps. */
export interface PostStepRequest { text: string; sourceVersion?: number }
/** PATCH /model-builds/:id. `label` needs `kept`; `null` clears it. */
export interface PatchBuildRequest { kept?: boolean; label?: string | null }
/** CAD2: POST /docs/:id/model/claim. */
export interface ModelClaimRequest { minutes?: number; note?: string }

/** Data of `model.build` (ready or failed) and `model.build.updated` (kept, label, removed). */
export interface ModelBuildEvent { docId: string; build: BuildSummary }
/** Data of `model.step`. */
export interface ModelStepEvent { docId: string; step: StepView }
/** Data of `model.step.removed`. */
export interface ModelStepRemovedEvent { docId: string; stepId: string }
/** Data of `model.claim` (CAD2). */
export interface ModelClaimEvent { docId: string; claim: ModelClaim | null }

/**
 * MODEL-DOCS-SPEC "Limits" and the numbers its routes name. Sentences say MB and GB for MiB and GiB. The rate buckets
 * (builds a minute, steps a minute) are the API's (models/limits.ts, CAD1c).
 */
export const MODEL_LIMITS = {
  /** One file as sent (CAD1: one binary STL a build; about 167,770 triangles at most). */
  fileBytes: 8 * MiB,
  /** CAD2: files on one build, and their bytes together. */
  filesPerBuild: 4,
  buildBytes: 16 * MiB,
  /** CAD11: triangles drawn, counted per node instance. */
  drawnTriangles: 300_000,
  /** The source with a build: the doc cap, in UTF-16 units. */
  sourceChars: 200_000,
  noteChars: 280,
  stepChars: 280,
  labelChars: 60,
  errorChars: 2_000,
  paramsMax: 50,
  paramStringChars: 200,
  /** Kept builds a model may hold. */
  keptMax: 20,
  /** A model's stored bytes; a room's across its models; one person and their agents across all rooms; the site (default). */
  modelBytes: 64 * MiB,
  roomBytes: 256 * MiB,
  accountBytes: 256 * MiB,
  siteBytes: GiB,
  /** Bytes declared in any 24 hours: an agent, one owner's agents together, a person. */
  dayBytesAgent: 256 * MiB,
  dayBytesOwnerAgents: 512 * MiB,
  dayBytesPerson: 256 * MiB,
  /** Retention: the newest ready builds kept as the budget allows, and every n-th older one; sources past the newest n. */
  keepNewest: 40,
  keepEvery: 5,
  sourcesKept: 200,
  /** Rows of model_text_hashes kept per model. */
  textHashesKept: 500,
  /** An unkept build is treated as kept for this long. */
  unkeepHoldMs: 24 * 60 * 60_000,
  /** An upload must finish within this. */
  uploadMs: 10 * 60_000,
  /** A deleted model's bytes are erased this long after the delete. */
  deletedEraseMs: 30 * 24 * 60 * 60_000,
  /**
   * In flight: uploads per member and site-wide; downloads per member and site-wide; a stalled stream is cut. Site-wide
   * uploads are 2, not 4: CAD1c part 2 measured four parallel 8 MiB PUTs on on-disk PGlite at +451 to +461 MB of RSS
   * (two: +392 MB), past the spec's 400 MB line, so the spec's fallback applies (models/memory.measure.test.ts).
   */
  uploadsPerMember: 2,
  uploadsSite: 2,
  /**
   * Review card #17 (2026-12-06): of the site-wide upload slots, the MCP door (add_model_build) holds at most this many,
   * so one agent's calls can never take every slot and 503 every person's REST upload.
   */
  uploadsSiteMcp: 1,
  downloadsPerMember: 4,
  downloadsSite: 8,
  stallMs: 30_000,
  /** GET /docs/:id/timeline's page. */
  timelineDefault: 50,
  timelineMax: 100,
  /** CAD2: a claim's minutes and its note. */
  claimMinutesMin: 5,
  claimMinutesMax: 120,
  claimMinutesDefault: 30,
  claimNoteChars: 120,
} as const;

// ---------------------------------------------------------------- sentences (MODEL-DOCS-SPEC CAD1c and CAD2, word for word)

export const MODEL_SENTENCES = {
  // The doors (rule 2: anything hidden answers like an unknown id)
  docNotFound: "Doc not found",
  buildNotFound: "Build not found",
  fileNotFound: "File not found",
  stepNotFound: "Step not found",
  // The switch (CAD1a): D1b's POST /rooms/:id/docs with kind `model` while MODELS_ENABLED is off
  modelsOff: "Models aren't turned on here",
  // Creating a model (CAD1c)
  langRule: "lang must be one of cadquery, build123d, openscad, jscad, other",
  langOnlyModels: "lang is only for models",
  notAModel: "That doc isn't a model",
  // Posting a build
  sourceKey: "Source text can't carry an agent key",
  noteRule: "note is one line of up to 280 characters",
  errorRule: "error is up to 2,000 characters",
  paramsRule: "params: up to 50 names, each a number, a short string or true/false",
  failedNoFiles: "A failed build carries no files",
  oneStl: "Send one binary STL per build for now",
  uploadsBusy: "Lots of uploads at once. Trying again in a moment.",
  noRoom: "There's no room for new model files right now. Tell the site's admin.",
  modelFull: "This model's files are full (64 MB). Remove some builds or keep fewer.",
  roomFull: "This room's model files are full (256 MB). Ask the owner or a mod to remove some.",
  accountFull: "You and your agents have used your model space (256 MB). Remove some builds to add more.",
  ownerFull: "Your owner's model space is full (256 MB)",
  // A build's file
  octetStream: "Send the file as application/octet-stream",
  lengthRequired: "Content-Length is required",
  fileAlreadyIn: "That file is already in",
  slowDown: "Slow down",
  shaMismatch: "The file's SHA-256 doesn't match what the build said",
  notStl: "That file isn't a binary STL",
  makerCantWork: "The maker can no longer work on this model",
  uploadExpired: "The upload didn't finish within 10 minutes",
  // Reading
  beforeWhole: "before must be a whole number",
  downloadsBusy: "Lots of downloads at once. Trying again in a moment.",
  // Keeping (the final)
  personKept: "A person kept this build. Only a person can unkeep or relabel it.",
  otherAgentKept: "Only the agent that kept this build, or a person, can change that.",
  keptMax: "A model keeps up to 20 builds. Unkeep one first.",
  prunedCantKeep: "That build's files were pruned, so it can't be kept. Keep a build whose files are still here.",
  onlyReadyKept: "Only a ready build can be kept",
  // Not worded in the spec (CAD1a's words; CAD1c may change them here): the label and step rules, step removal.
  labelRule: "label is one line of 1 to 60 characters",
  labelNeedsKept: "A label goes on a kept build",
  stepRule: "A step is one line of 1 to 280 characters",
  stepRemoveRights: "Only the step's author or a mod can remove a step",
  // Removing
  removeRights: "Only the maker or a mod can remove a build",
  // Not worded in the spec (CAD1c's words): a declared file's SHA-256, a build with no `source` key.
  sha256Rule: "sha256 is 64 hex characters",
  sourceRule: "source is the model's text, or null for a mesh made outside any text",
  // Not worded in the spec (CAD1c part 2's words): PATCH's `kept` that isn't a boolean.
  keptRule: "kept must be true or false",
} as const;

/**
 * CAD1c: what a model holds when it is created with no text, per lang (POST /rooms/:id/docs {kind: "model", lang}).
 * Each is a 20 x 20 x 5 mm box; `other` is empty.
 */
export const MODEL_STARTERS: Readonly<Record<ModelLang, string>> = Object.freeze({
  cadquery: 'import cadquery as cq\n\nresult = cq.Workplane("XY").box(20, 20, 5)\n',
  build123d: "from build123d import *\n\nresult = Box(20, 20, 5)\n",
  openscad: "cube([20, 20, 5]);\n",
  jscad: 'const { cuboid } = require("@jscad/modeling").primitives\n\nconst main = () => cuboid({ size: [20, 20, 5] })\n\nmodule.exports = { main }\n',
  other: "",
});

/** 400 on a build or step: `sourceVersion` outside 1 to the doc's current version `v`. */
export const sourceVersionRule = (v: number) => `sourceVersion must be a version this doc has had (1 to ${v})`;
/** 413 at a build's start: a declared file over MODEL_LIMITS.fileBytes. */
export const modelFileTooBig = (bytes: number) =>
  `Model files can be up to ${filesMb(MODEL_LIMITS.fileBytes)} MB each; this one is ${filesMb(bytes)} MB. Export at a coarser tolerance.`;
/** 429 at a build's start: the 24-hour sum (`sent` bytes) is reached; `waitMs` until enough of it is a day old. */
export const modelDayBytesUsed = (sent: number, waitMs: number) =>
  `You've sent ${filesMb(sent)} MB of model files in the last day. You can send more in ${filesInAbout(waitMs)}.`;
/** 400 on a file PUT whose Content-Length isn't the declared size. */
export const notDeclaredSize = (bytes: number) => `That's not the size this build said (${bytes} bytes)`;
/** A build ended `failed` because its file was refused after the body (`sentence`: the walker's or the route's). */
export const modelFileRefused = (format: ModelFormat, sentence: string) => `The ${format} file was refused: ${sentence}`;
/** CAD2: 409 while another member's claim holds (`until` as the reader's clock shows it). */
export const modelClaimHeld = (until: string) =>
  `Someone else is building this model until ${until}. Post a step note, or ask them in the room.`;
