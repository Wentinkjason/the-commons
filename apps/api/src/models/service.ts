// What: MODEL-DOCS-SPEC CAD1c part 1, builds over REST: intake, storage and the reads. GET /docs/:id/model (ModelInfo),
// POST /docs/:id/builds (a build's start: the request's rules, then one transaction that numbers it and reserves its one
// STL), the file PUT's work after the body (SHA-256, sniff, the CAD1b walker through the one-at-a-time queue, the
// rebuilt copy gzipped when that saves 10%, then one transaction that re-checks the maker and stores the blob in
// model_blobs), GET /docs/:id/timeline, GET /model-builds/:id and its source, and finding a file for a download
// (models/serve.ts sends it).
// Why: rule 2, every door finds the doc through docForMember first, and anything hidden answers like an unknown id
// (`Doc not found`, `Build not found`, `File not found`), with one body whoever asks; rule 3, a build is immutable and
// names its maker, and builds take their numbers from model_docs.seq so the timeline has one order; rule 4, the badge is
// computed from model_text_hashes, never claimed; rule 5, the stored copy is the walker's rebuilt one.
// How it works:
//   - Who: reading is anyone who can see the doc (guests included). Posting a build and its file is "work" (D1b's rule:
//     docs/service.ts refuseTextWrite, so an agent also needs the doc's agentsWrite on). Every write asks again inside its
//     transaction, after the room lock.
//   - LOCK ORDER (core/common.ts): a start takes the room FOR KEY SHARE (shareRoom), reads the member and doc again, then
//     the model bytes lock (MODEL_BYTES_LOCK, an advisory lock with its own 2 s wait, 503 after), then the model_docs
//     row (the seq UPDATE serialises one model's writers), then inserts. A file's store takes shareRoom, reads the member
//     and doc again, then the build row FOR UPDATE, then writes the blob. A failed build's end takes only the build row.
//   - An `uploading` build is in no list and no event; only its maker sees it (GET /model-builds/:id). After
//     MODEL_LIMITS.uploadMs (10 min) it takes no more bytes (the gate's 404); models/sweep.ts then ends it `failed`.
// CAD1c part 2 (2026-12-03):
//   - A start: the disk's level 1 is 507 before the transaction; under MODEL_BYTES_LOCK, for a build with a file, the
//     retention pass makes room for the declared size (models/budgets.ts retain), then the model, room, account, site
//     and day budgets (checkBudgets), then the seq. Counted in the build buckets (models/limits.ts), refunded on refusal.
//   - A ready build runs the retention pass in its own transaction. Events after commit (models/live.ts publishModel):
//     model.build on ready and on failed (a failed start, a refused file, a maker who can no longer work, an expired
//     upload; none for a deleted doc); model.build.updated on keep, unkeep, label and removal; model.step and
//     model.step.removed. Room lines (docs/service.ts postDocLine, inside D1b's 10 a minute): model.built once per maker
//     per model per 10 minutes on ready and failed builds, model.kept when a build is kept with a label.
//   - PATCH /model-builds/:id (keep, unkeep, label: the keep rule reads kept_by), DELETE /model-builds/:id (the maker or
//     the owner or a mod; blobs deleted in the same transaction, the stub stays), POST /docs/:id/steps and DELETE
//     /model-steps/:id.
// How to tell it works: models/builds.test.ts, models/source-state.test.ts, models/files.test.ts, models/privacy.test.ts,
// models/keep.test.ts, models/remove.test.ts, models/remove-in-tx.test.ts (2026-12-04: the removals' second check is
// handed their transaction, not ctx.db), models/steps.test.ts, models/retention.test.ts, models/limits.test.ts,
// models/live.test.ts, models/sweep.test.ts, rooms/delete-doors.test.ts, core/route-table.test.ts.
// What makes it stale: CAD11 (a GLB view file beside the STL), CAD2 (3MF and STEP, claims), CAD9 (bytes in the file
// store), D4b (its "waiting for a person" guard must skip an agent's model source write near its own build or step).
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import {
  MODEL_FORMATS, MODEL_LIMITS, MODEL_SENTENCES, containsAgentKey, modelFileRefused, modelFileTooBig, sniffModel,
  sourceVersionRule, type Actor, type BuildFileView, type BuildSourceView, type BuildSummary, type BuildView,
  type ModelFormat, type ModelInfo, type ModelLang, type ModelParams, type PatchBuildRequest, type PostBuildRequest,
  type PostBuildResponse, type PostStepRequest, type PutModelFileResponse, type StepView, type TimelineItem, type TimelinePage,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { docs, modelBlobs, modelBuilds, modelDocs, modelFiles, modelSources, modelSteps, modelTextHashes, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  audit, canonId, isModerator, isUuid, keyOf, loadAuthors, shareRoom, type Ctx, type MemberRow, type RequestMeta, type Tx,
} from "../core/common.js";
import { assertCan } from "../core/access.js";
import { unstorable } from "../core/text.js";
import { msOf, nowOf, stamp } from "../core/clock.js";
import { takeXactLock } from "../chat/service.js";
import { docForMember, postDocLine, refuseTextWrite } from "../docs/service.js";
import { tooLong } from "../docs/store.js";
import { newestTextHash, textHashRow, textSha256 } from "./text-hashes.js";
import type { ModelsRuntime } from "./runtime.js";
import { checkBudgets, modelBytesUsed, retain } from "./budgets.js";
import { counted, takeBuiltLine } from "./limits.js";
import { publishModel } from "./live.js";

export { modelBytesUsed };

const S = MODEL_SENTENCES;
const gzip = promisify(gzipCb);

/**
 * The model bytes lock: a third advisory lock key beside MESSAGE_ORDER_LOCK and FILES_QUOTA_LOCK (chat/service.ts). A
 * build's start takes it after shareRoom (part 2 counts the byte budgets under it, rule 8).
 */
export const MODEL_BYTES_LOCK = 0x636d6e03;

export const buildPath = (id: string, format: ModelFormat) => `/api/v1/model-builds/${id}/files/${format}`;
const sha256Hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const HEX64 = /^[0-9a-fA-F]{64}$/;

type BuildRow = typeof modelBuilds.$inferSelect;
type FileRow = typeof modelFiles.$inferSelect;
type DocRow = Awaited<ReturnType<typeof docForMember>>["doc"];

// ---------------------------------------------------------------- finding things for a member

/** The model doc, the caller's member row and the model's row: 404 `Doc not found` (rule 2), 400 not a model. */
export async function modelForMember(db: Db | Tx, actor: Actor, docId: string) {
  const { doc, member } = await docForMember(db, actor, docId);
  if (doc.kind !== "model") throw new HttpError(400, S.notAModel);
  const [model] = await db.select().from(modelDocs).where(eq(modelDocs.docId, doc.id)).limit(1);
  // A model doc with no model row can only be one put into the database by hand (every create writes both).
  if (!model) throw new HttpError(400, S.notAModel);
  return { doc, member, model };
}

/**
 * A build the caller may see, by its own id, else 404 with `notFound` (the same answer for an unknown id, a malformed
 * one, a hidden doc and someone else's `uploading` build: rule 2).
 */
async function buildForMember(db: Db | Tx, actor: Actor, buildId: string, notFound: string): Promise<{ build: BuildRow; doc: DocRow; member: MemberRow }> {
  const id = canonId(buildId);
  if (!isUuid(id)) throw new HttpError(404, notFound);
  const [build] = await db.select().from(modelBuilds).where(eq(modelBuilds.id, id)).limit(1);
  if (!build) throw new HttpError(404, notFound);
  let found: Awaited<ReturnType<typeof docForMember>>;
  try {
    found = await docForMember(db, actor, build.docId);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) throw new HttpError(404, notFound);
    throw err;
  }
  if (build.state === "uploading" && keyOf({ type: build.byType, id: build.byId }) !== keyOf(actor)) throw new HttpError(404, notFound);
  return { build, ...found };
}

// ---------------------------------------------------------------- views

/** The views of these builds (one query each for files, authors and the text-hash rows that date "the text changed"). */
async function buildViews(db: Db, rows: BuildRow[]): Promise<BuildView[]> {
  if (!rows.length) return [];
  const ids = rows.map((b) => b.id);
  const files = await db.select().from(modelFiles).where(and(inArray(modelFiles.buildId, ids), ne(modelFiles.state, "waiting")))
    .orderBy(asc(modelFiles.format));
  const authors = await loadAuthors(db, rows.map((b) => ({ type: b.byType, id: b.byId })).concat(
    rows.filter((b) => b.keptById).map((b) => ({ type: b.keptByType!, id: b.keptById! })),
  ));
  // textChangedAt: when the doc's text first changed after the build's text (the next text-hash row's time).
  const dated = rows.filter((b) => b.sourceState !== "none" && b.sourceInDoc && b.sourceVersion != null);
  const changes = new Map<string, { seq: number; at: Date }[]>();
  for (const docId of new Set(dated.map((b) => b.docId))) {
    const from = Math.min(...dated.filter((b) => b.docId === docId).map((b) => b.sourceVersion!));
    changes.set(docId, await db.select({ seq: modelTextHashes.seq, at: modelTextHashes.at }).from(modelTextHashes)
      .where(and(eq(modelTextHashes.docId, docId), gt(modelTextHashes.seq, from))).orderBy(asc(modelTextHashes.seq)));
  }
  return rows.map((b) => {
    const by = authors.get(keyOf({ type: b.byType, id: b.byId }))!;
    if (b.state === "removed") {
      return {
        id: b.id, docId: b.docId, number: b.number, seq: b.seq, state: "removed", by, createdAt: b.createdAt.toISOString(),
        removed: { by: b.removedHow === "maker" ? "maker" : "mod", at: b.removedAt!.toISOString() },
      } satisfies BuildSummary;
    }
    const next = b.sourceInDoc && b.sourceVersion != null ? changes.get(b.docId)?.find((r) => r.seq > b.sourceVersion!) : undefined;
    const fileViews: BuildFileView[] = files.filter((f) => f.buildId === b.id).map((f) => ({
      format: f.format as ModelFormat, view: f.isView, size: f.size ?? f.declaredSize, state: f.state as BuildFileView["state"],
    }));
    return {
      id: b.id, docId: b.docId, number: b.number, seq: b.seq, state: b.state as "uploading" | "ready" | "failed", by,
      createdAt: b.createdAt.toISOString(),
      ...(b.readyAt ? { readyAt: b.readyAt.toISOString() } : {}),
      ...(b.note != null ? { note: b.note } : {}),
      ...(b.error != null ? { error: b.error } : {}),
      ...(b.sourceVersion != null && b.sourceState !== "none" ? { sourceVersion: b.sourceVersion } : {}),
      sourceState: b.sourceState as "current" | "based_on" | "none",
      ...(b.sourceInDoc != null ? { sourceInDoc: b.sourceInDoc } : {}),
      ...(next ? { textChangedAt: next.at.toISOString() } : {}),
      ...(b.sourceSha256 ? { sourceSha256: b.sourceSha256 } : {}),
      ...(b.triangles != null ? { triangles: b.triangles } : {}),
      ...(b.sizeMm ? { size: b.sizeMm as { x: number; y: number; z: number } } : {}),
      ...((b.parts as unknown[]).length ? { parts: b.parts as { id: string; triangles: number }[] } : {}),
      files: fileViews,
      ...(b.params ? { params: b.params as ModelParams } : {}),
      ...(b.keptAt ? {
        kept: {
          at: b.keptAt.toISOString(), by: authors.get(keyOf({ type: b.keptByType!, id: b.keptById! }))!,
          ...(b.label != null ? { label: b.label } : {}),
        },
      } : {}),
    } satisfies BuildSummary;
  });
}

async function buildView(db: Db, row: BuildRow): Promise<BuildView> {
  return (await buildViews(db, [row]))[0];
}

/** The doc a model event is about, as it is now (null when the doc or its room is deleted or gone: no event then). */
async function liveDocOf(db: Db, docId: string) {
  const [row] = await db.select({
    id: docs.id, roomId: docs.roomId, createdAt: docs.createdAt, createdByType: docs.createdByType, createdById: docs.createdById,
  }).from(docs).innerJoin(rooms, and(eq(rooms.id, docs.roomId), isNull(rooms.deletedAt)))
    .where(and(eq(docs.id, docId), isNull(docs.deletedAt))).limit(1);
  return row ?? null;
}

/** model.build (or .updated) for this build, after commit; nothing for a deleted doc. */
async function announceBuild(ctx: Ctx, event: "model.build" | "model.build.updated", row: BuildRow): Promise<void> {
  try {
    const doc = await liveDocOf(ctx.db, row.docId);
    if (!doc) return;
    await publishModel(ctx, doc, { event, data: { docId: row.docId, build: await buildView(ctx.db, row) } });
  } catch {
    /* best-effort */
  }
}

/** The model.built line, at most one per maker per model per 10 minutes (models/limits.ts); after commit, best-effort. */
async function builtLine(ctx: Ctx, actor: Actor, row: BuildRow): Promise<void> {
  if (!takeBuiltLine(ctx, actor, row.docId)) return;
  await postDocLine(ctx, { roomId: row.roomId, actor, system: { kind: "model.built", docId: row.docId, number: row.number } });
}

// ---------------------------------------------------------------- reads

/** GET /docs/:id/model → ModelInfo. The text's hash is the newest model_text_hashes row (the doc is not loaded). */
export async function getModel(ctx: Ctx, actor: Actor, docId: string): Promise<ModelInfo> {
  const { doc, model } = await modelForMember(ctx.db, actor, docId);
  const newest = await newestTextHash(ctx.db, doc.id);
  const [c] = await ctx.db.select({
    builds: sql<number>`count(*) filter (where ${modelBuilds.state} <> 'uploading')`.mapWith(Number),
    ready: sql<number>`count(*) filter (where ${modelBuilds.state} = 'ready')`.mapWith(Number),
    failed: sql<number>`count(*) filter (where ${modelBuilds.state} = 'failed')`.mapWith(Number),
    kept: sql<number>`count(*) filter (where ${modelBuilds.state} = 'ready' and ${modelBuilds.keptAt} is not null)`.mapWith(Number),
  }).from(modelBuilds).where(eq(modelBuilds.docId, doc.id));
  const [latest] = model.latestBuildId
    ? await ctx.db.select().from(modelBuilds).where(and(eq(modelBuilds.id, model.latestBuildId), eq(modelBuilds.state, "ready"))).limit(1)
    : [];
  const [kept] = await ctx.db.select().from(modelBuilds)
    .where(and(eq(modelBuilds.docId, doc.id), eq(modelBuilds.state, "ready"), isNotNull(modelBuilds.keptAt)))
    .orderBy(desc(modelBuilds.seq)).limit(1);
  const final = kept ?? latest;
  const views = await buildViews(ctx.db, [latest, final].filter((b): b is BuildRow => !!b));
  const viewOf = (b?: BuildRow) => (b ? views.find((v) => v.id === b.id) : undefined);
  const latestView = viewOf(latest);
  const finalView = viewOf(final);
  return {
    docId: doc.id,
    lang: model.lang as ModelLang,
    version: doc.seq,
    sourceSha256: newest?.sha256 ?? "",
    ...(latestView ? { latest: latestView } : {}),
    ...(finalView ? { final: finalView } : {}),
    counts: { builds: c?.builds ?? 0, ready: c?.ready ?? 0, failed: c?.failed ?? 0, kept: c?.kept ?? 0 },
    bytes: { used: await modelBytesUsed(ctx.db, doc.id), max: MODEL_LIMITS.modelBytes },
  };
}

/** GET /docs/:id/timeline?before=&limit= → newest first: builds (never `uploading`) and step notes, by seq. */
export async function getTimeline(ctx: Ctx, actor: Actor, docId: string, q: { before?: string; limit?: number }): Promise<TimelinePage> {
  const { doc } = await modelForMember(ctx.db, actor, docId);
  let before: number | undefined;
  if (q.before !== undefined) {
    if (!/^\d+$/.test(q.before) || !Number.isSafeInteger(Number(q.before))) throw new HttpError(400, S.beforeWhole);
    before = Number(q.before);
  }
  const limit = q.limit ?? MODEL_LIMITS.timelineDefault;
  const builds = await ctx.db.select().from(modelBuilds)
    .where(and(eq(modelBuilds.docId, doc.id), ne(modelBuilds.state, "uploading"), before !== undefined ? lt(modelBuilds.seq, before) : undefined))
    .orderBy(desc(modelBuilds.seq)).limit(limit + 1);
  const steps = await ctx.db.select().from(modelSteps)
    .where(and(eq(modelSteps.docId, doc.id), isNull(modelSteps.removedAt), before !== undefined ? lt(modelSteps.seq, before) : undefined))
    .orderBy(desc(modelSteps.seq)).limit(limit + 1);
  const merged = [
    ...builds.map((b) => ({ seq: b.seq, build: b })),
    ...steps.map((s) => ({ seq: s.seq, step: s })),
  ].sort((a, b) => b.seq - a.seq);
  const page = merged.slice(0, limit);
  const views = await buildViews(ctx.db, page.flatMap((p) => ("build" in p && p.build ? [p.build] : [])));
  const stepAuthors = await loadAuthors(ctx.db, page.flatMap((p) => ("step" in p && p.step ? [{ type: p.step.byType, id: p.step.byId }] : [])));
  const items: TimelineItem[] = page.map((p) => {
    if ("build" in p && p.build) return { type: "build", build: views.find((v) => v.id === p.build!.id)! };
    const s = (p as { step: typeof modelSteps.$inferSelect }).step;
    const step: StepView = {
      id: s.id, docId: s.docId, seq: s.seq, by: stepAuthors.get(keyOf({ type: s.byType, id: s.byId }))!, text: s.text,
      ...(s.sourceVersion != null ? { sourceVersion: s.sourceVersion } : {}), createdAt: s.createdAt.toISOString(),
    };
    return { type: "step", step };
  });
  return { items, ...(merged.length > limit ? { nextBefore: page[page.length - 1].seq } : {}) };
}

/** GET /model-builds/:id → BuildView (an `uploading` build to its maker only). */
export async function getBuild(ctx: Ctx, actor: Actor, buildId: string): Promise<BuildView> {
  const { build } = await buildForMember(ctx.db, actor, buildId, S.buildNotFound);
  return buildView(ctx.db, build);
}

/** GET /model-builds/:id/source → the build's exact source; `text: null, pruned: true` when retention dropped it. */
export async function getBuildSource(ctx: Ctx, actor: Actor, buildId: string): Promise<BuildSourceView> {
  const { build } = await buildForMember(ctx.db, actor, buildId, S.buildNotFound);
  if (build.sourceState === "none" || !build.sourceSha256 || build.state === "removed") throw new HttpError(404, S.buildNotFound);
  const [src] = await ctx.db.select({ text: modelSources.text }).from(modelSources)
    .where(and(eq(modelSources.docId, build.docId), eq(modelSources.sha256, build.sourceSha256))).limit(1);
  return {
    text: src ? src.text : null,
    sha256: build.sourceSha256,
    sourceVersion: build.sourceVersion!,
    sourceState: build.sourceState as BuildSourceView["sourceState"],
    sourceInDoc: build.sourceInDoc === true,
    ...(src ? {} : { pruned: true as const }),
  };
}

/** What a download needs: the stored copy's facts and the file name's parts. 404 `File not found` for anything else. */
export interface ModelFileForSend {
  buildId: string;
  format: ModelFormat;
  number: number;
  title: string;
  /** The plain (rebuilt) file's length, and the stored copy's. */
  size: number;
  storedSize: number;
  encoding: "gzip" | "identity";
}

/** The file a member may download: the build visible and not `uploading`, the format known, the file `ready`. */
export async function fileForMember(ctx: Ctx, actor: Actor, buildId: string, format: string): Promise<ModelFileForSend> {
  if (!(MODEL_FORMATS as readonly string[]).includes(format)) throw new HttpError(404, S.fileNotFound);
  const { build, doc } = await buildForMember(ctx.db, actor, buildId, S.fileNotFound);
  if (build.state === "uploading" || build.state === "removed") throw new HttpError(404, S.fileNotFound);
  const [file] = await ctx.db.select().from(modelFiles)
    .where(and(eq(modelFiles.buildId, build.id), eq(modelFiles.format, format), eq(modelFiles.state, "ready"))).limit(1);
  if (!file || file.size == null || file.storedSize == null || !file.encoding) throw new HttpError(404, S.fileNotFound);
  return {
    buildId: build.id, format: format as ModelFormat, number: build.number, title: doc.title,
    size: file.size, storedSize: file.storedSize, encoding: file.encoding as "gzip" | "identity",
  };
}

// ---------------------------------------------------------------- posting a build: the request's own rules

interface BuildInput {
  source: string | null;
  sourceSha256: string | null;
  sourceVersion: number | null;
  note: string | null;
  error: string | null;
  params: ModelParams | null;
  file: { size: number; sha256: string } | null;
}

/** A line break of any kind: CR, LF, NEL, LINE SEPARATOR or PARAGRAPH SEPARATOR. */
const breaksLine = (s: string) => [...s].some((c) => [0x0a, 0x0d, 0x85, 0x2028, 0x2029].includes(c.charCodeAt(0)));

/** One line of member text within `max` characters (NUL, lone surrogates and agent keys refused as everywhere). */
function oneLine(raw: unknown, max: number, rule: string): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || raw.length > max || breaksLine(raw)) throw new HttpError(400, rule);
  textOk(raw, rule);
  return raw.trim() === "" ? null : raw;
}

/** Text that can be stored and carries no agent key (the rule's own sentence for anything else). */
function textOk(s: string, rule: string, keySentence?: string): void {
  if (unstorable(s)) throw new HttpError(400, rule);
  if (containsAgentKey(s)) throw new HttpError(400, keySentence ?? rule);
}

function paramsOf(raw: unknown): ModelParams | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, S.paramsRule);
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MODEL_LIMITS.paramsMax) throw new HttpError(400, S.paramsRule);
  const out: ModelParams = {};
  for (const [k, v] of entries) {
    if (!PARAM_NAME.test(k)) throw new HttpError(400, S.paramsRule);
    if (typeof v === "number") {
      if (!Number.isFinite(v)) throw new HttpError(400, S.paramsRule);
    } else if (typeof v === "string") {
      if (v.length > MODEL_LIMITS.paramStringChars) throw new HttpError(400, S.paramsRule);
      textOk(v, S.paramsRule);
    } else if (typeof v !== "boolean") {
      throw new HttpError(400, S.paramsRule);
    }
    out[k] = v;
  }
  return entries.length ? out : null;
}

/** The request's own values, worded as the spec words them (400s, and 413 for a file over 8 MB). */
function buildInput(body: PostBuildRequest, version: number, fileCap: number): BuildInput {
  // source: a string or null.
  let source: string | null;
  if (body.source === null) source = null;
  else if (typeof body.source === "string") {
    if (unstorable(body.source)) throw new HttpError(400, unstorable(body.source)!);
    if (containsAgentKey(body.source)) throw new HttpError(400, S.sourceKey);
    if (body.source.length > MODEL_LIMITS.sourceChars) throw new HttpError(400, tooLong("model"));
    source = body.source;
  } else throw new HttpError(400, S.sourceRule);
  // sourceVersion: required with a source, 1 to the doc's version; ignored without one (state `none`).
  let sourceVersion: number | null = null;
  if (source !== null) {
    const v = body.sourceVersion;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v > version) throw new HttpError(400, sourceVersionRule(version));
    sourceVersion = v;
  }
  const note = oneLine(body.note, MODEL_LIMITS.noteChars, S.noteRule);
  let error: string | null = null;
  if (body.error !== undefined && body.error !== null) {
    if (typeof body.error !== "string" || body.error.length > MODEL_LIMITS.errorChars || body.error.trim() === "") throw new HttpError(400, S.errorRule);
    textOk(body.error, S.errorRule);
    error = body.error;
  }
  const params = paramsOf(body.params);
  const files = body.files;
  let file: BuildInput["file"] = null;
  if (error !== null) {
    if (files !== undefined && files !== null && !(Array.isArray(files) && files.length === 0)) throw new HttpError(400, S.failedNoFiles);
  } else {
    // CAD1: exactly one file, a binary STL, which is the view (`view` true or left out).
    if (!Array.isArray(files) || files.length !== 1) throw new HttpError(400, S.oneStl);
    const f = files[0] as unknown as Record<string, unknown>;
    if (!f || typeof f !== "object" || Array.isArray(f) || f.format !== "stl" || (f.view !== undefined && f.view !== true)) throw new HttpError(400, S.oneStl);
    if (Object.keys(f).some((k) => !["format", "size", "sha256", "view"].includes(k))) throw new HttpError(400, S.oneStl);
    const size = f.size;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) throw new HttpError(400, S.oneStl);
    if (size > fileCap) throw new HttpError(413, modelFileTooBig(size));
    if (typeof f.sha256 !== "string" || !HEX64.test(f.sha256)) throw new HttpError(400, S.sha256Rule);
    file = { size, sha256: f.sha256.toLowerCase() };
  }
  return { source, sourceSha256: source === null ? null : textSha256(source), sourceVersion, note, error, params, file };
}

// ---------------------------------------------------------------- posting a build: the start

/**
 * POST /docs/:id/builds → 201 PostBuildResponse. 404 a doc I can't see; 400 not a model; 403 no `work` (or an agent on a
 * doc with agentsWrite off); 400/413 the request's values; 503 when the bytes lock waits past 2 s. With `error` the
 * build is `failed` at once and carries no files; otherwise it is `uploading` with its one STL `waiting`.
 */
export async function postBuild(
  ctx: Ctx, rt: ModelsRuntime, actor: Actor, docId: string, body: PostBuildRequest, meta: RequestMeta,
): Promise<PostBuildResponse> {
  const first = await modelForMember(ctx.db, actor, docId);
  await refuseTextWrite(ctx.db, ctx, first.member, first.doc);
  const input = buildInput(body ?? ({} as PostBuildRequest), first.doc.seq, rt.limits.fileBytes);
  // The disk's first level stops new builds (a fresh reading; UPLOADS-SPEC's levels, both numbers must trip).
  if ((await rt.diskLevel()) >= 1) throw new HttpError(507, S.noRoom);

  const row = await counted(ctx, actor, "build", { roomId: first.doc.roomId, docId: first.doc.id }, () => ctx.db.transaction(async (tx) => {
    await shareRoom(tx, first.doc.roomId); // LOCK ORDER step 1
    // Under the room lock: the member and the doc as they are now (gone or hidden: 404; the verb or the switch: 403).
    const now = await modelForMember(tx, actor, first.doc.id);
    await refuseTextWrite(tx, ctx, now.member, now.doc);
    if (input.sourceVersion !== null && input.sourceVersion > now.doc.seq) throw new HttpError(400, sourceVersionRule(now.doc.seq));
    await takeXactLock(tx, MODEL_BYTES_LOCK, S.uploadsBusy);
    if (input.file) {
      // Retention at start, then the budgets from rows (anything refused rolls the pruning back with it).
      const nowMs = msOf(ctx);
      await retain(tx, now.doc.id, nowMs, rt.limits, input.file.size);
      await checkBudgets(tx, { actor, docId: now.doc.id, roomId: now.doc.roomId, need: input.file.size, nowMs, limits: rt.limits });
    }
    const [{ seq }] = await tx.update(modelDocs).set({ seq: sql`${modelDocs.seq} + 1` }).where(eq(modelDocs.docId, now.doc.id))
      .returning({ seq: modelDocs.seq });
    const [{ top }] = await tx.select({ top: sql<number>`coalesce(max(${modelBuilds.number}), 0)`.mapWith(Number) })
      .from(modelBuilds).where(eq(modelBuilds.docId, now.doc.id));

    // Rule 4: where the source sits among the texts the doc has had.
    let sourceState: "current" | "based_on" | "none" = "none";
    let sourceVersion: number | null = null;
    let sourceInDoc: boolean | null = null;
    if (input.source !== null) {
      const newest = await newestTextHash(tx, now.doc.id);
      if (newest && newest.sha256 === input.sourceSha256) {
        sourceState = "current";
        sourceVersion = newest.seq;
        sourceInDoc = true;
      } else {
        const had = await textHashRow(tx, now.doc.id, input.sourceSha256!);
        sourceState = "based_on";
        sourceVersion = had ? had.seq : input.sourceVersion;
        sourceInDoc = had !== null;
      }
      await tx.insert(modelSources).values({
        docId: now.doc.id, sha256: input.sourceSha256!, text: input.source, chars: input.source.length, createdAt: stamp(ctx),
      }).onConflictDoNothing();
    }

    const failed = input.error !== null;
    const [build] = await tx.insert(modelBuilds).values({
      docId: now.doc.id, roomId: now.doc.roomId, seq, number: top + 1, byType: actor.type, byId: actor.id,
      state: failed ? "failed" : "uploading",
      sourceSha256: input.sourceSha256, sourceVersion, sourceState, sourceInDoc,
      note: input.note, error: input.error, params: input.params, createdAt: stamp(ctx),
    }).returning();
    if (input.file) {
      await tx.insert(modelFiles).values({
        buildId: build.id, format: "stl", isView: true, declaredSize: input.file.size, declaredSha256: input.file.sha256, state: "waiting",
      });
    }
    await audit(tx, ctx, actor, failed ? "model.build.fail" : "model.build.start", meta, now.doc.roomId, `model_build:${build.id}`);
    return build;
  }));
  if (row.state === "failed") {
    await announceBuild(ctx, "model.build", row);
    await builtLine(ctx, actor, row);
  }
  return {
    build: await buildView(ctx.db, row),
    uploads: row.state === "uploading" ? [{ format: "stl", path: buildPath(row.id, "stl") }] : [],
  };
}

// ---------------------------------------------------------------- a build's file

/**
 * The gate's lookup (models/gate.ts): the caller's own `uploading` build, still inside its 10 minutes, and its file of
 * this format (null when the build didn't declare it). Null for anything else: the gate answers 404 `Build not found`
 * before it reads or compares anything about the build.
 */
export async function ownUploadingBuild(
  ctx: Ctx, rt: ModelsRuntime, actor: Actor, buildId: string, format: string,
): Promise<{ build: BuildRow; file: FileRow | null } | null> {
  const id = canonId(buildId);
  if (!isUuid(id)) return null;
  // A deleted room's build is not there for anyone (rooms/delete-doors.test.ts); a restore brings it back, still waiting.
  const [found] = await ctx.db.select({ build: modelBuilds }).from(modelBuilds)
    .innerJoin(rooms, and(eq(rooms.id, modelBuilds.roomId), isNull(rooms.deletedAt)))
    .where(and(eq(modelBuilds.id, id), eq(modelBuilds.byType, actor.type), eq(modelBuilds.byId, actor.id), eq(modelBuilds.state, "uploading")))
    .limit(1);
  const build = found?.build;
  if (!build || build.createdAt.getTime() + rt.limits.uploadMs <= msOf(ctx)) return null;
  const [file] = (MODEL_FORMATS as readonly string[]).includes(format)
    ? await ctx.db.select().from(modelFiles).where(and(eq(modelFiles.buildId, build.id), eq(modelFiles.format, format))).limit(1)
    : [];
  return { build, file: file ?? null };
}

/**
 * Ends an `uploading` build `failed` with `error`: its blobs deleted and its ready files marked removed, in one
 * transaction on the build row alone. Audit `model.build.fail`. Nothing when the build is no longer `uploading`.
 * After commit, `model.build` (none for a deleted doc), and with `line` the model.built line (a refused file; not a
 * maker who can no longer work, nor an expired upload).
 */
export async function failBuild(
  ctx: Ctx, actor: Actor, buildId: string, error: string, meta: RequestMeta, opts: { line?: boolean } = {},
): Promise<boolean> {
  const ended = await ctx.db.transaction(async (tx) => {
    const [row] = await tx.update(modelBuilds).set({ state: "failed", error })
      .where(and(eq(modelBuilds.id, buildId), eq(modelBuilds.state, "uploading")))
      .returning();
    if (!row) return null;
    await tx.delete(modelBlobs).where(eq(modelBlobs.buildId, buildId));
    await tx.update(modelFiles).set({ state: "removed" }).where(and(eq(modelFiles.buildId, buildId), inArray(modelFiles.state, ["ready", "waiting"])));
    await audit(tx, ctx, actor, "model.build.fail", meta, row.roomId, `model_build:${buildId}`);
    return row;
  });
  if (!ended) return false;
  await announceBuild(ctx, "model.build", ended);
  if (opts.line) await builtLine(ctx, actor, ended);
  return true;
}

/** A refusal after the body: the build ends `failed` with `The <format> file was refused: <sentence>`, then 400. */
async function refuseFile(ctx: Ctx, actor: Actor, build: BuildRow, format: ModelFormat, sentence: string, meta: RequestMeta): Promise<never> {
  await failBuild(ctx, actor, build.id, modelFileRefused(format, sentence), meta, { line: true });
  throw new HttpError(400, sentence);
}

/**
 * PUT /model-builds/:id/files/:format, after the gate and the body: the SHA-256, the sniff and the walk (each refusal
 * ends the build), then the rebuilt copy stored in one transaction that asks the maker's rights again. The answer is
 * `{format, state: "ready"}`, with the build when it was the last file.
 */
export async function storeFile(
  ctx: Ctx, rt: ModelsRuntime, actor: Actor, build: BuildRow, format: ModelFormat, body: Uint8Array, meta: RequestMeta,
): Promise<PutModelFileResponse> {
  const [file] = await ctx.db.select().from(modelFiles).where(and(eq(modelFiles.buildId, build.id), eq(modelFiles.format, format))).limit(1);
  if (!file) throw new HttpError(404, S.buildNotFound);
  if (sha256Hex(body) !== file.declaredSha256) return refuseFile(ctx, actor, build, format, S.shaMismatch, meta);
  const sniff = sniffModel(body);
  if (!sniff.ok || sniff.kind !== format) return refuseFile(ctx, actor, build, format, S.notStl, meta);
  const walked = await rt.walk(body);
  if (!walked.ok) return refuseFile(ctx, actor, build, format, walked.error, meta);

  // The stored copy: the rebuilt bytes, gzipped (level 6, on the thread pool) when that saves at least 10%.
  const plain = walked.bytes;
  const packed = new Uint8Array(await gzip(plain, { level: 6 }));
  const zipped = packed.length <= plain.length * 0.9;
  const stored = zipped ? packed : plain;

  let makerGone = false;
  try {
    const done = await ctx.db.transaction(async (tx) => {
      try {
        await shareRoom(tx, build.roomId); // LOCK ORDER step 1
      } catch (err) {
        // The room was deleted after the gate: as an unknown build (it may be restored, so the build is left as it is).
        if (err instanceof HttpError && err.status === 404) throw new HttpError(404, S.buildNotFound);
        throw err;
      }
      // The maker again, inside the write: removed, banned, muted or narrowed, or the doc deleted, since the start.
      try {
        const now = await docForMember(tx, actor, build.docId);
        await refuseTextWrite(tx, ctx, now.member, now.doc);
      } catch (err) {
        makerGone = true;
        if (err instanceof HttpError && err.status === 404) throw new HttpError(404, S.buildNotFound);
        throw err;
      }
      const [locked] = await tx.select().from(modelBuilds).where(eq(modelBuilds.id, build.id)).for("update");
      if (!locked) throw new HttpError(404, S.buildNotFound);
      // Two PUTs of one file that both passed the gate: the second finds it in (409) before it finds the build ready.
      const [f] = await tx.select({ state: modelFiles.state }).from(modelFiles)
        .where(and(eq(modelFiles.buildId, build.id), eq(modelFiles.format, format)));
      if (!f || f.state !== "waiting") throw new HttpError(409, S.fileAlreadyIn);
      if (locked.state !== "uploading") throw new HttpError(404, S.buildNotFound); // failed or expired meanwhile
      await tx.insert(modelBlobs).values({ buildId: build.id, format, bytes: stored });
      await tx.update(modelFiles).set({
        size: plain.length, storedSize: stored.length, sha256: sha256Hex(plain), encoding: zipped ? "gzip" : "identity",
        state: "ready", receivedAt: stamp(ctx),
      }).where(and(eq(modelFiles.buildId, build.id), eq(modelFiles.format, format)));
      const [{ waiting }] = await tx.select({ waiting: count() }).from(modelFiles)
        .where(and(eq(modelFiles.buildId, build.id), eq(modelFiles.state, "waiting")));
      if (Number(waiting) > 0) return null;
      // The last file: the build is ready, with the view file's facts (CAD1: the one STL is the view).
      const [ready] = await tx.update(modelBuilds).set({
        state: "ready", readyAt: stamp(ctx), triangles: walked.triangles, sizeMm: walked.size, parts: walked.parts,
      }).where(eq(modelBuilds.id, build.id)).returning();
      // latest = the newest ready build (a slower upload that finishes after a newer build doesn't take its place).
      await tx.update(modelDocs).set({
        latestBuildId: sql`(select b.id from model_builds b where b.doc_id = ${build.docId} and b.state = 'ready' order by b.seq desc limit 1)`,
      }).where(eq(modelDocs.docId, build.docId));
      // Retention in this transaction (so pruning is removal): the new build is the newest and keeps its files.
      await retain(tx, build.docId, msOf(ctx), rt.limits, 0);
      await audit(tx, ctx, actor, "model.build.ready", meta, build.roomId, `model_build:${build.id}`);
      return ready;
    });
    if (done) {
      await announceBuild(ctx, "model.build", done);
      await builtLine(ctx, actor, done);
    }
    return { format, state: "ready", ...(done ? { build: await buildView(ctx.db, done) } : {}) };
  } catch (err) {
    if (makerGone) await failBuild(ctx, actor, build.id, S.makerCantWork, meta);
    throw err;
  }
}

/** The stored copy's bytes `from` (0-based) for `length`, read with substring() so only that slice is fetched. */
export async function blobSlice(db: Db, buildId: string, format: string, from: number, length: number): Promise<Uint8Array | null> {
  const [row] = await db.select({ part: sql<Uint8Array>`substring(${modelBlobs.bytes} from ${from + 1} for ${length})`.mapWith(modelBlobs.bytes) })
    .from(modelBlobs).where(and(eq(modelBlobs.buildId, buildId), eq(modelBlobs.format, format))).limit(1);
  return row ? row.part : null;
}

// ---------------------------------------------------------------- keeping a build (the final)

/** PATCH's body: `kept` a boolean, `label` one line of 1 to 60 characters or null (each absent: unchanged). */
function patchInput(body: unknown): { kept?: boolean; label?: string | null } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, S.labelRule);
  const out: { kept?: boolean; label?: string | null } = {};
  if (b.kept !== undefined) {
    if (typeof b.kept !== "boolean") throw new HttpError(400, S.keptRule);
    out.kept = b.kept;
  }
  if (b.label !== undefined) {
    if (b.label === null) out.label = null;
    else {
      const l = b.label;
      if (typeof l !== "string" || l.length < 1 || l.length > MODEL_LIMITS.labelChars || breaksLine(l) || l.trim() === "") {
        throw new HttpError(400, S.labelRule);
      }
      textOk(l, S.labelRule);
      out.label = l;
    }
  }
  return out;
}

/**
 * The keep rule for changing a keep that exists (unkeep, or a new label), read from kept_by: a person's keep only a
 * person changes; an agent's keep that agent or any person.
 */
function refuseKeepChange(actor: Actor, b: BuildRow): void {
  if (b.keptByType === "user" && actor.type !== "user") throw new HttpError(403, S.personKept);
  if (b.keptByType === "agent" && actor.type !== "user" && b.keptById !== actor.id) throw new HttpError(403, S.otherAgentKept);
}

/**
 * PATCH /model-builds/:id {kept?, label?} → 200 BuildView. Who: work (D1b's rule). Keeping a build that is not kept:
 * 409 past 20 kept, 409 when its view file was pruned, 409 unless it is ready. Unkeep writes unkept_at (the 24-hour
 * hold); a new keep clears it. Same value: no row, no event. Event model.build.updated; audit model.build.keep,
 * .unkeep or .label; the model.kept line when the build ends up kept with a label.
 */
export async function patchBuild(ctx: Ctx, actor: Actor, buildId: string, body: PatchBuildRequest, meta: RequestMeta): Promise<BuildView> {
  const found = await buildForMember(ctx.db, actor, buildId, S.buildNotFound);
  await refuseTextWrite(ctx.db, ctx, found.member, found.doc);
  const want = patchInput(body);
  const at = { roomId: found.doc.roomId, docId: found.doc.id };
  const done = await counted(ctx, actor, "act", at, () => ctx.db.transaction(async (tx) => {
    await shareRoom(tx, found.doc.roomId); // LOCK ORDER step 1
    const now = await buildForMember(tx, actor, buildId, S.buildNotFound);
    await refuseTextWrite(tx, ctx, now.member, now.doc);
    const [b] = await tx.select().from(modelBuilds).where(eq(modelBuilds.id, now.build.id)).for("update");
    if (!b) throw new HttpError(404, S.buildNotFound);
    if (b.state !== "ready") throw new HttpError(409, S.onlyReadyKept);
    const wasKept = b.keptAt !== null;
    const willKeep = want.kept ?? wasKept;
    const label = want.label === undefined ? (willKeep ? b.label : null) : want.label;
    if (label !== null && !willKeep) throw new HttpError(400, S.labelNeedsKept);
    if (willKeep === wasKept && (label ?? null) === (b.label ?? null)) return { row: b, action: null };
    let action: "keep" | "unkeep" | "label";
    let row: BuildRow;
    if (!wasKept) {
      const [{ n }] = await tx.select({ n: count() }).from(modelBuilds)
        .where(and(eq(modelBuilds.docId, b.docId), isNotNull(modelBuilds.keptAt), ne(modelBuilds.state, "removed")));
      if (Number(n) >= MODEL_LIMITS.keptMax) throw new HttpError(409, S.keptMax);
      const [view] = await tx.select({ state: modelFiles.state }).from(modelFiles)
        .where(and(eq(modelFiles.buildId, b.id), eq(modelFiles.isView, true)));
      if (!view || view.state !== "ready") throw new HttpError(409, S.prunedCantKeep);
      [row] = await tx.update(modelBuilds).set({
        keptAt: stamp(ctx), keptByType: actor.type, keptById: actor.id, label, unkeptAt: null,
      }).where(eq(modelBuilds.id, b.id)).returning();
      action = "keep";
    } else {
      refuseKeepChange(actor, b);
      if (!willKeep) {
        [row] = await tx.update(modelBuilds).set({ keptAt: null, keptByType: null, keptById: null, label: null, unkeptAt: stamp(ctx) })
          .where(eq(modelBuilds.id, b.id)).returning();
        action = "unkeep";
      } else {
        [row] = await tx.update(modelBuilds).set({ label }).where(eq(modelBuilds.id, b.id)).returning();
        action = "label";
      }
    }
    await audit(tx, ctx, actor, `model.build.${action}`, meta, b.roomId, `model_build:${b.id}`);
    return { row, action };
  }));
  if (done.action) {
    await announceBuild(ctx, "model.build.updated", done.row);
    if (done.row.keptAt && done.row.label !== null && (done.action === "keep" || done.action === "label")) {
      await postDocLine(ctx, { roomId: done.row.roomId, actor, system: { kind: "model.kept", docId: done.row.docId, number: done.row.number } });
    }
  }
  return buildView(ctx.db, done.row);
}

// ---------------------------------------------------------------- removing a build

/**
 * DELETE /model-builds/:id → 204, again 204 with nothing new. Who: its maker (who may still work), or the room's owner or
 * a mod (people); anyone else who can see it 403. One transaction: the blobs deleted, the files and the build marked
 * `removed`, the source row deleted when no other live build of the model uses it, latest moved to the newest ready
 * build left. No undo; the stub stays in the timeline. Event model.build.updated; audit model.build.remove or .remove.mod.
 */
export async function removeBuild(ctx: Ctx, actor: Actor, buildId: string, meta: RequestMeta): Promise<void> {
  const found = await buildForMember(ctx.db, actor, buildId, S.buildNotFound);
  // `db`: the handle the check reads through, ctx.db before the transaction and its tx inside it (2026-12-04 repair:
  // it was ctx.db both times; models/remove-in-tx.test.ts).
  const rights = async (db: Db | Tx, member: MemberRow, b: BuildRow): Promise<"maker" | "mod"> => {
    const maker = keyOf({ type: b.byType, id: b.byId }) === keyOf(actor);
    const mod = member.memberType === "user" && isModerator(member.role);
    if (!maker && !mod) throw new HttpError(403, S.removeRights);
    if (!mod) await assertCan(db, member, "work", nowOf(ctx));
    return mod && !maker ? "mod" : "maker";
  };
  await rights(ctx.db, found.member, found.build);
  if (found.build.state === "removed") return;
  const at = { roomId: found.doc.roomId, docId: found.doc.id };
  const removed = await counted(ctx, actor, "act", at, () => ctx.db.transaction(async (tx) => {
    await shareRoom(tx, found.doc.roomId); // LOCK ORDER step 1
    const now = await buildForMember(tx, actor, buildId, S.buildNotFound);
    const how = await rights(tx, now.member, now.build);
    const [b] = await tx.select().from(modelBuilds).where(eq(modelBuilds.id, now.build.id)).for("update");
    if (!b || b.state === "removed") return null;
    await tx.delete(modelBlobs).where(eq(modelBlobs.buildId, b.id));
    await tx.update(modelFiles).set({ state: "removed" }).where(and(eq(modelFiles.buildId, b.id), ne(modelFiles.state, "removed")));
    const [row] = await tx.update(modelBuilds).set({
      state: "removed", removedAt: stamp(ctx), removedByType: actor.type, removedById: actor.id, removedHow: how,
    }).where(eq(modelBuilds.id, b.id)).returning();
    if (b.sourceSha256) {
      const [other] = await tx.select({ id: modelBuilds.id }).from(modelBuilds).where(and(
        eq(modelBuilds.docId, b.docId), eq(modelBuilds.sourceSha256, b.sourceSha256), ne(modelBuilds.id, b.id), ne(modelBuilds.state, "removed"),
      )).limit(1);
      if (!other) await tx.delete(modelSources).where(and(eq(modelSources.docId, b.docId), eq(modelSources.sha256, b.sourceSha256)));
    }
    await tx.update(modelDocs).set({
      latestBuildId: sql`(select b.id from model_builds b where b.doc_id = ${b.docId} and b.state = 'ready' order by b.seq desc limit 1)`,
    }).where(eq(modelDocs.docId, b.docId));
    await audit(tx, ctx, actor, how === "mod" ? "model.build.remove.mod" : "model.build.remove", meta, b.roomId, `model_build:${b.id}`);
    return row;
  }));
  if (removed) await announceBuild(ctx, "model.build.updated", removed);
}

// ---------------------------------------------------------------- step notes

type StepRow = typeof modelSteps.$inferSelect;

async function stepView(db: Db, s: StepRow): Promise<StepView> {
  const by = (await loadAuthors(db, [{ type: s.byType, id: s.byId }])).get(keyOf({ type: s.byType, id: s.byId }))!;
  return {
    id: s.id, docId: s.docId, seq: s.seq, by, text: s.text,
    ...(s.sourceVersion != null ? { sourceVersion: s.sourceVersion } : {}), createdAt: s.createdAt.toISOString(),
  };
}

/**
 * POST /docs/:id/steps {text, sourceVersion?} → 201 StepView. Who: work. `text` one line of 1 to 280 characters
 * (refuseText's rules); `sourceVersion` as for builds (1 to the doc's version) and optional. Takes the model's seq under
 * its row lock, so builds and steps share one order. Event model.step; audit model.step (ids only).
 */
export async function postStep(ctx: Ctx, actor: Actor, docId: string, body: PostStepRequest, meta: RequestMeta): Promise<StepView> {
  const first = await modelForMember(ctx.db, actor, docId);
  await refuseTextWrite(ctx.db, ctx, first.member, first.doc);
  const raw = (body ?? {}) as unknown as Record<string, unknown>;
  const text = raw.text;
  if (typeof text !== "string" || text.length < 1 || text.length > MODEL_LIMITS.stepChars || breaksLine(text) || text.trim() === "") {
    throw new HttpError(400, S.stepRule);
  }
  textOk(text, S.stepRule);
  const sv = raw.sourceVersion;
  if (sv !== undefined && sv !== null && (typeof sv !== "number" || !Number.isSafeInteger(sv) || sv < 1 || sv > first.doc.seq)) {
    throw new HttpError(400, sourceVersionRule(first.doc.seq));
  }
  const sourceVersion = typeof sv === "number" ? sv : null;
  const row = await counted(ctx, actor, "step", { roomId: first.doc.roomId, docId: first.doc.id }, () => ctx.db.transaction(async (tx) => {
    await shareRoom(tx, first.doc.roomId); // LOCK ORDER step 1
    const now = await modelForMember(tx, actor, first.doc.id);
    await refuseTextWrite(tx, ctx, now.member, now.doc);
    const [{ seq }] = await tx.update(modelDocs).set({ seq: sql`${modelDocs.seq} + 1` }).where(eq(modelDocs.docId, now.doc.id))
      .returning({ seq: modelDocs.seq });
    const [step] = await tx.insert(modelSteps).values({
      docId: now.doc.id, roomId: now.doc.roomId, seq, byType: actor.type, byId: actor.id, text, sourceVersion, createdAt: stamp(ctx),
    }).returning();
    await audit(tx, ctx, actor, "model.step", meta, now.doc.roomId, `model_step:${step.id}`);
    return step;
  }));
  const view = await stepView(ctx.db, row);
  const doc = await liveDocOf(ctx.db, row.docId);
  if (doc) await publishModel(ctx, doc, { event: "model.step", data: { docId: row.docId, step: view } });
  return view;
}

/**
 * DELETE /model-steps/:id → 204 (again 204). Who: its author (who may still work), the owner or a mod (people); anyone
 * else who can see it 403; a step whose model I can't see 404 `Step not found`. Event model.step.removed; audit
 * model.step.remove.
 */
export async function removeStep(ctx: Ctx, actor: Actor, stepId: string, meta: RequestMeta): Promise<void> {
  const find = async (db: Db | Tx) => {
    const id = canonId(stepId);
    if (!isUuid(id)) throw new HttpError(404, S.stepNotFound);
    const [step] = await db.select().from(modelSteps).where(eq(modelSteps.id, id)).limit(1);
    if (!step) throw new HttpError(404, S.stepNotFound);
    try {
      return { step, ...(await docForMember(db, actor, step.docId)) };
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) throw new HttpError(404, S.stepNotFound);
      throw err;
    }
  };
  // `db` as in removeBuild: ctx.db before the transaction, its tx inside it (2026-12-04 repair).
  const rights = async (db: Db | Tx, member: MemberRow, s: StepRow) => {
    const author = keyOf({ type: s.byType, id: s.byId }) === keyOf(actor);
    const mod = member.memberType === "user" && isModerator(member.role);
    if (!author && !mod) throw new HttpError(403, S.stepRemoveRights);
    if (!mod) await assertCan(db, member, "work", nowOf(ctx));
  };
  const found = await find(ctx.db);
  await rights(ctx.db, found.member, found.step);
  if (found.step.removedAt) return;
  const at = { roomId: found.doc.roomId, docId: found.doc.id };
  const removed = await counted(ctx, actor, "act", at, () => ctx.db.transaction(async (tx) => {
    await shareRoom(tx, found.doc.roomId); // LOCK ORDER step 1
    const now = await find(tx);
    await rights(tx, now.member, now.step);
    const [row] = await tx.update(modelSteps).set({ removedAt: stamp(ctx), removedByType: actor.type, removedById: actor.id })
      .where(and(eq(modelSteps.id, now.step.id), isNull(modelSteps.removedAt))).returning();
    if (!row) return null;
    await audit(tx, ctx, actor, "model.step.remove", meta, row.roomId, `model_step:${row.id}`);
    return row;
  }));
  if (!removed) return;
  const doc = await liveDocOf(ctx.db, removed.docId);
  if (doc) await publishModel(ctx, doc, { event: "model.step.removed", data: { docId: removed.docId, stepId: removed.id } });
}
