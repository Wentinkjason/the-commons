// What: MODEL-DOCS-SPEC CAD1d's mock: CAD1c's model routes in the in-browser mock, behind the same switch the API has
// (off unless localStorage `commons.mock.models` = "1": then every model call is the edge's 404 `Not found` and no model
// doc exists, as with MODELS_ENABLED off). On: one seeded model in #hand-project, "Wall bracket" (CadQuery, three text
// versions), with three builds (1: CAD1b's bracket fixture by Ren from version 1; 2: a ring made here by Ren from the
// current text, kept by Jason as "first fit", the final; 3: a failed build by Bolt from text that was never in the
// doc), and two step notes. Reads (model, timeline, build, source, bytes), keep and unkeep with the spec's who-may rule,
// remove (maker, owner, mods) with its stub, steps and their removal, and a person's build post and file PUT (walked by
// the shared walker), each sending the model.* events the API sends. `agentBuild(docId)` is the check's hand: it posts
// a new build as Ren (the ring again, or a failed one), as an agent would over REST.
// Why: "the mock follows the same rules": the page is clicked through against this as against the API (spec step 14:
// steps 1, 5, 6 and 10 with no API). The badge is computed here as the API does it (rule 4: SHA-256 of the exact text
// against each version's), never a count.
// How it works: loaded with import() only when a model call or a docs read runs with the switch on, so it adds nothing
// to the app's first chunk; bytes live in memory as the walker rebuilt them; addresses are blob: URLs made from them.
// How to tell it works: api/mock-models.test.ts. What makes it stale: CAD1c's rules or sentences changing (change both),
// CAD2 (claims), CAD11 (GLB).
import {
  MODEL_LIMITS, MODEL_SENTENCES, isRemovedBuild, sourceVersionRule, walkStl,
  type Author, type BuildSourceView, type BuildSummary, type BuildView, type LiveBuildSummary, type ModelDocSummary,
  type ModelInfo, type PatchBuildRequest, type PostBuildRequest, type PostBuildResponse, type PostStepRequest, type PutModelFileResponse,
  type RoomRole, type ServerEvent, type StepView, type TimelineItem, type TimelinePage,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { ModelsApi } from "./models";
import type { SeedDoc } from "./mock-docs";

export { MOCK_MODELS_FLAG, mockModelsOn } from "./mock-models-on";

export const MOCK_MODEL_DOC = "doc_model_bracket";
export const MOCK_MODEL_ROOM = "r_hand";

export const MOCK_MODEL_TEXTS: readonly string[] = [
  'import cadquery as cq\n\nresult = cq.Workplane("XY").box(60, 40, 6)\n',
  'import cadquery as cq\n\nbase = cq.Workplane("XY").box(60, 40, 6)\nresult = base.faces(">Z").workplane().rect(40, 20, forConstruction=True).vertices().hole(5)\n',
  'import cadquery as cq\n\nwall = 4\nbase = cq.Workplane("XY").box(60, 40, wall)\nresult = base.faces(">Z").workplane().rect(40, 20, forConstruction=True).vertices().hole(5)\n',
];
const NEVER_IN_DOC = 'import cadquery as cq\n\nwall = 0\nresult = cq.Workplane("XY").box(60, 40, wall)\n';

export type MockModelsApi = Omit<ModelsApi, "claimModel" | "releaseModelClaim">;

export interface MockModelsDeps {
  enabled: () => boolean;
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  room: (roomId: string) => { id: string; dm?: boolean; myRole: RoomRole };
  me: () => Author;
  ren: Author;
  bolt: Author;
  emit: (event: ServerEvent["event"], roomId: string, data: unknown) => void;
  docs: {
    seedDoc: (s: SeedDoc) => Promise<void>;
    peek: (docId: string) => { roomId: string; kind: string; title: string; version: number; text: string; deleted: boolean } | undefined;
  };
  /** CAD1b's bracket STL (the page fetches the fixture's address; tests read the file). */
  bracket: () => Promise<Uint8Array>;
  now?: () => number;
}

interface MockBuild {
  view: BuildSummary;
  source?: string;
  bytes?: Uint8Array;
  declared?: { size: number; sha256: string };
}
interface MockModel {
  docId: string;
  roomId: string;
  lang: "cadquery";
  seq: number;
  builds: MockBuild[];
  steps: (StepView & { removed?: boolean })[];
  /** Version → SHA-256 of that version's exact text (the API's model_text_hashes). */
  hashes: Map<number, string>;
}

const refuse = (status: number, sentence: string): never => { throw new ApiRequestError(status, sentence); };
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return hex(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
}

/** A ring (a torus: 30 mm out, 10 mm tube), as CAD1b's corpus makes one; ~seg² × 2 triangles. */
export function ringStl(seg = 48, R = 24, r = 6): Uint8Array {
  const n = 2 * seg * seg;
  const out = new Uint8Array(84 + 50 * n);
  const dv = new DataView(out.buffer);
  dv.setUint32(80, n, true);
  const p = (i: number, j: number): number[] => {
    const u = (2 * Math.PI * (i % seg)) / seg, w = (2 * Math.PI * (j % seg)) / seg;
    return [(R + r * Math.cos(w)) * Math.cos(u), (R + r * Math.cos(w)) * Math.sin(u), r + r * Math.sin(w)];
  };
  let rec = 84;
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < seg; j++) {
      for (const tri of [[p(i, j), p(i + 1, j), p(i + 1, j + 1)], [p(i, j), p(i + 1, j + 1), p(i, j + 1)]]) {
        tri.flat().forEach((f, k) => dv.setFloat32(rec + 12 + 4 * k, f, true));
        rec += 50;
      }
    }
  }
  return out;
}

export function mockModels(deps: MockModelsDeps) {
  const now = () => deps.now?.() ?? Date.now();
  const iso = (ms = now()) => new Date(ms).toISOString();
  const models = new Map<string, MockModel>();
  const urls = new Map<string, string>();
  let seeded: Promise<void> | undefined;
  let ids = 0;
  const nextId = (p: string) => `${p}_${now().toString(36)}_${++ids}`;

  function on() { if (!deps.enabled()) refuse(404, "Not found"); }

  async function addBuild(m: MockModel, b: { by: Author; source: string | null; sourceVersion?: number; note?: string; error?: string; bytes?: Uint8Array; params?: LiveBuildSummary["params"]; at: number }): Promise<MockBuild> {
    m.seq++;
    const number = Math.max(0, ...m.builds.map((x) => x.view.number)) + 1;
    const src = b.source === null ? undefined : await sourceFacts(m, b.source, b.sourceVersion ?? 1);
    let walked: { bytes: Uint8Array; triangles: number; size: { x: number; y: number; z: number } } | undefined;
    if (b.bytes) {
      const w = walkStl(b.bytes);
      if (!w.ok) return refuse(400, w.error);
      walked = w;
    }
    const view: LiveBuildSummary = {
      id: nextId("build"), docId: m.docId, number, seq: m.seq, state: b.error ? "failed" : "ready", by: b.by,
      createdAt: iso(b.at), ...(b.error ? {} : { readyAt: iso(b.at) }),
      ...(b.note ? { note: b.note } : {}), ...(b.error ? { error: b.error } : {}),
      sourceState: src ? src.state : "none", ...(src ? { sourceVersion: src.version, sourceSha256: src.sha, sourceInDoc: src.inDoc } : {}),
      ...(walked ? { triangles: walked.triangles, size: walked.size } : {}),
      files: walked ? [{ format: "stl", view: true, size: walked.bytes.length, state: "ready" }] : [],
      ...(b.params ? { params: b.params } : {}),
    };
    const mb: MockBuild = { view, ...(b.source !== null ? { source: b.source } : {}), ...(walked ? { bytes: walked.bytes } : {}) };
    m.builds.push(mb);
    return mb;
  }

  /** Rule 4 as the API computes it: the newest version's hash is `current`; an older one's is `based_on` it; none: not in the doc. */
  async function sourceFacts(m: MockModel, source: string, named: number) {
    await recordText(m);
    const sha = await sha256Hex(source);
    const versions = [...m.hashes.entries()].sort((a, b) => b[0] - a[0]);
    const [newestV, newestSha] = versions[0];
    if (sha === newestSha) return { state: "current" as const, version: newestV, sha, inDoc: true };
    const older = versions.find(([, h]) => h === sha);
    if (older) return { state: "based_on" as const, version: older[0], sha, inDoc: true };
    return { state: "based_on" as const, version: named, sha, inDoc: false };
  }

  /** The doc's current text gets its hash row (the mock's stand-in for the store's hook). */
  async function recordText(m: MockModel) {
    const d = deps.docs.peek(m.docId);
    if (!d) return;
    if (!m.hashes.has(d.version)) m.hashes.set(d.version, await sha256Hex(d.text));
  }

  function textChangedAt(m: MockModel, b: BuildSummary): string | undefined {
    if (isRemovedBuild(b) || b.sourceState === "none" || b.sourceVersion === undefined) return undefined;
    const d = deps.docs.peek(m.docId);
    if (!d || d.version <= b.sourceVersion) return undefined;
    return b.createdAt; // the mock has no per-version clock: the next version came after the build at the latest
  }

  async function seed(): Promise<void> {
    if (models.has(MOCK_MODEL_DOC)) return;
    const jason = deps.me();
    const t0 = now() - 40 * 60_000;
    await deps.docs.seedDoc({
      id: MOCK_MODEL_DOC, roomId: MOCK_MODEL_ROOM, kind: "model", title: "Wall bracket", texts: [...MOCK_MODEL_TEXTS],
      createdBy: deps.ren, updatedBy: deps.ren, updatedAt: iso(t0 + 20 * 60_000),
    });
    const m: MockModel = { docId: MOCK_MODEL_DOC, roomId: MOCK_MODEL_ROOM, lang: "cadquery", seq: 0, builds: [], steps: [], hashes: new Map() };
    for (let v = 0; v < MOCK_MODEL_TEXTS.length; v++) m.hashes.set(v + 1, await sha256Hex(MOCK_MODEL_TEXTS[v]));
    models.set(m.docId, m);
    await addBuild(m, { by: deps.ren, source: MOCK_MODEL_TEXTS[0], sourceVersion: 1, note: "first pass at the plate", bytes: await deps.bracket(), at: t0 });
    m.seq++;
    m.steps.push({ id: "step_seed_1", docId: m.docId, seq: m.seq, by: deps.ren, text: "added the mounting holes", sourceVersion: 2, createdAt: iso(t0 + 10 * 60_000) });
    const two = await addBuild(m, {
      by: deps.ren, source: MOCK_MODEL_TEXTS[2], sourceVersion: 3, note: "4 mm wall", bytes: ringStl(), params: { wall: 4, holes: 4 }, at: t0 + 20 * 60_000,
    });
    if (!isRemovedBuild(two.view)) two.view.kept = { at: iso(t0 + 25 * 60_000), by: jason, label: "first fit" };
    m.seq++;
    m.steps.push({ id: "step_seed_2", docId: m.docId, seq: m.seq, by: deps.bolt, text: "trying a thinner wall", createdAt: iso(t0 + 30 * 60_000) });
    await addBuild(m, { by: deps.bolt, source: NEVER_IN_DOC, sourceVersion: 3, error: "ValueError: wall thickness must be positive", at: t0 + 35 * 60_000 });
  }

  /** Seeded once, the first time anything reads docs or models with the switch on. */
  function ensureSeeded(): Promise<void> {
    if (!deps.enabled()) return Promise.resolve();
    return (seeded ??= seed());
  }

  function modelFor(docId: string): { m: MockModel; role: RoomRole } {
    const d = deps.docs.peek(docId);
    if (!d || d.deleted) return refuse(404, MODEL_SENTENCES.docNotFound);
    let role: RoomRole;
    try { role = deps.room(d.roomId).myRole; } catch { return refuse(404, MODEL_SENTENCES.docNotFound); }
    const m = models.get(docId);
    if (!m) return refuse(400, MODEL_SENTENCES.notAModel);
    return { m, role };
  }
  function buildFor(buildId: string): { m: MockModel; b: MockBuild; role: RoomRole } {
    for (const m of models.values()) {
      const b = m.builds.find((x) => x.view.id === buildId);
      if (!b) continue;
      const d = deps.docs.peek(m.docId);
      if (!d || d.deleted) break;
      try { return { m, b, role: deps.room(m.roomId).myRole }; } catch { break; }
    }
    return refuse(404, MODEL_SENTENCES.buildNotFound);
  }
  const mayWork = (role: RoomRole) => { if (role === "guest") refuse(403, "You can't change boards or docs in this room"); };
  const isMe = (a: Author) => a.type === "user" && a.id === deps.me().id;
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const viewOf = (m: MockModel, b: MockBuild): BuildView => {
    const v = copy(b.view);
    if (!isRemovedBuild(v)) { const at = textChangedAt(m, v); if (at) v.textChangedAt = at; }
    return v;
  };
  const shown = (b: MockBuild) => b.view.state !== "uploading";

  function info(m: MockModel, version: number, sha: string): ModelInfo {
    const live = m.builds.filter(shown).map((b) => viewOf(m, b));
    const ready = live.filter((b): b is LiveBuildSummary => b.state === "ready");
    const kept = ready.filter((b) => b.kept);
    const latest = [...live].reverse().find((b) => b.state === "ready" || b.state === "failed");
    const final = kept[kept.length - 1] ?? ready[ready.length - 1];
    const used = m.builds.reduce((n, b) => n + (b.bytes?.length ?? 0), 0);
    return {
      docId: m.docId, lang: m.lang, version, sourceSha256: sha, ...(latest ? { latest } : {}), ...(final ? { final } : {}),
      counts: { builds: live.length, ready: ready.length, failed: live.filter((b) => b.state === "failed").length, kept: kept.length },
      bytes: { used, max: MODEL_LIMITS.modelBytes },
    };
  }

  function emitBuild(m: MockModel, event: "model.build" | "model.build.updated", b: MockBuild) {
    deps.emit(event, m.roomId, { docId: m.docId, build: viewOf(m, b) });
  }

  const api: MockModelsApi = {
    async getModel(docId) {
      await deps.wait(); deps.requireSession(); on(); await ensureSeeded();
      const { m } = modelFor(docId);
      await recordText(m);
      const d = deps.docs.peek(docId)!;
      return info(m, d.version, m.hashes.get(d.version)!);
    },
    async modelTimeline(docId, opts = {}) {
      await deps.wait(); deps.requireSession(); on(); await ensureSeeded();
      const { m } = modelFor(docId);
      const limit = Math.min(MODEL_LIMITS.timelineMax, Math.max(1, opts.limit ?? MODEL_LIMITS.timelineDefault));
      const items: TimelineItem[] = [
        ...m.builds.filter(shown).map((b) => ({ type: "build" as const, build: viewOf(m, b) })),
        ...m.steps.filter((s) => !s.removed).map(({ removed: _r, ...step }) => ({ type: "step" as const, step })),
      ].filter((it) => (opts.before === undefined ? true : (it.type === "build" ? it.build.seq : it.step.seq) < opts.before))
        .sort((a, b) => (b.type === "build" ? b.build.seq : b.step.seq) - (a.type === "build" ? a.build.seq : a.step.seq));
      const page = items.slice(0, limit);
      const last = page[page.length - 1];
      const page2: TimelinePage = { items: page };
      if (items.length > limit && last) page2.nextBefore = last.type === "build" ? last.build.seq : last.step.seq;
      return page2;
    },
    async postBuild(docId, req: PostBuildRequest): Promise<PostBuildResponse> {
      await deps.wait(); deps.requireSession(); on(); await ensureSeeded();
      const { m, role } = modelFor(docId);
      mayWork(role);
      const d = deps.docs.peek(docId)!;
      if (req.source !== null && (typeof req.sourceVersion !== "number" || req.sourceVersion < 1 || req.sourceVersion > d.version)) {
        refuse(400, sourceVersionRule(d.version));
      }
      if (req.note !== undefined && (req.note.length > MODEL_LIMITS.noteChars || req.note.includes("\n"))) refuse(400, MODEL_SENTENCES.noteRule);
      if (req.error !== undefined) {
        if (req.files?.length) refuse(400, MODEL_SENTENCES.failedNoFiles);
        const b = await addBuild(m, { by: deps.me(), source: req.source, sourceVersion: req.sourceVersion, note: req.note, error: req.error, at: now() });
        emitBuild(m, "model.build", b);
        return { build: viewOf(m, b), uploads: [] };
      }
      const f = req.files;
      if (!f || f.length !== 1 || f[0].format !== "stl") return refuse(400, MODEL_SENTENCES.oneStl);
      if (!/^[0-9a-f]{64}$/.test(f[0].sha256)) refuse(400, MODEL_SENTENCES.sha256Rule);
      // An uploading build: only its maker sees it, through getBuild.
      m.seq++;
      const number = Math.max(0, ...m.builds.map((x) => x.view.number)) + 1;
      const src = req.source === null ? undefined : await sourceFacts(m, req.source, req.sourceVersion ?? 1);
      const view: LiveBuildSummary = {
        id: nextId("build"), docId, number, seq: m.seq, state: "uploading", by: deps.me(), createdAt: iso(),
        ...(req.note ? { note: req.note } : {}), sourceState: src ? src.state : "none",
        ...(src ? { sourceVersion: src.version, sourceSha256: src.sha, sourceInDoc: src.inDoc } : {}), files: [],
        ...(req.params ? { params: req.params } : {}),
      };
      const b: MockBuild = { view, ...(req.source !== null ? { source: req.source } : {}), declared: { size: f[0].size, sha256: f[0].sha256 } };
      m.builds.push(b);
      return { build: copy(view), uploads: [{ format: "stl", path: `/api/v1/model-builds/${view.id}/files/stl` }] };
    },
    async putModelFile(buildId, format, body): Promise<PutModelFileResponse> {
      await deps.wait(); deps.requireSession(); on();
      const { m, b } = buildFor(buildId);
      if (b.view.state !== "uploading" || !isMe(b.view.by) || !b.declared) return refuse(404, MODEL_SENTENCES.buildNotFound);
      if (format !== "stl") return refuse(409, MODEL_SENTENCES.fileAlreadyIn);
      const bytes = new Uint8Array(body instanceof Blob ? await body.arrayBuffer() : body);
      const fail = (sentence: string) => {
        b.view = { ...(b.view as LiveBuildSummary), state: "failed", error: `The stl file was refused: ${sentence}` };
        emitBuild(m, "model.build", b);
        return refuse(400, sentence);
      };
      if (bytes.length !== b.declared.size) return fail(`That's not the size this build said (${b.declared.size} bytes)`);
      if ((await sha256Hex(bytes)) !== b.declared.sha256) return fail(MODEL_SENTENCES.shaMismatch);
      const w = walkStl(bytes);
      if (!w.ok) return fail(w.error);
      b.bytes = w.bytes;
      b.view = {
        ...(b.view as LiveBuildSummary), state: "ready", readyAt: iso(), triangles: w.triangles, size: w.size,
        files: [{ format: "stl", view: true, size: w.bytes.length, state: "ready" }],
      };
      emitBuild(m, "model.build", b);
      return { format: "stl", state: "ready", build: viewOf(m, b) };
    },
    async getBuild(buildId) {
      await deps.wait(); deps.requireSession(); on();
      const { m, b } = buildFor(buildId);
      if (b.view.state === "uploading" && !isMe(b.view.by)) refuse(404, MODEL_SENTENCES.buildNotFound);
      return viewOf(m, b);
    },
    async getBuildSource(buildId): Promise<BuildSourceView> {
      await deps.wait(); deps.requireSession(); on();
      const { b } = buildFor(buildId);
      const v = b.view;
      if (isRemovedBuild(v) || v.sourceState === "none" || b.source === undefined || !v.sourceSha256) return refuse(404, MODEL_SENTENCES.buildNotFound);
      return { text: b.source, sha256: v.sourceSha256, sourceVersion: v.sourceVersion ?? 1, sourceState: v.sourceState, sourceInDoc: v.sourceInDoc !== false };
    },
    modelFileUrl(buildId, format) {
      on();
      const { b } = buildFor(buildId);
      if (!b.bytes || format !== "stl") return refuse(404, MODEL_SENTENCES.fileNotFound);
      let u = urls.get(buildId);
      if (!u) { u = URL.createObjectURL(new Blob([b.bytes as BlobPart], { type: "application/octet-stream" })); urls.set(buildId, u); }
      return u;
    },
    async modelFileBytes(buildId, format, opts = {}) {
      await deps.wait(); deps.requireSession(); on();
      if (opts.signal?.aborted) throw new DOMException("aborted", "AbortError");
      const { b } = buildFor(buildId);
      if (!b.bytes || format !== "stl") return refuse(404, MODEL_SENTENCES.fileNotFound);
      return b.bytes.slice().buffer;
    },
    async patchBuild(buildId, req: PatchBuildRequest) {
      await deps.wait(); deps.requireSession(); on();
      const { m, b, role } = buildFor(buildId);
      mayWork(role);
      const v = b.view;
      if (v.state !== "ready") return refuse(409, MODEL_SENTENCES.onlyReadyKept);
      if (req.label !== undefined && req.label !== null && (req.label.trim().length < 1 || req.label.length > MODEL_LIMITS.labelChars || req.label.includes("\n"))) {
        refuse(400, MODEL_SENTENCES.labelRule);
      }
      const keepIt = req.kept ?? !!v.kept;
      if (!keepIt && req.label) refuse(400, MODEL_SENTENCES.labelNeedsKept);
      if (keepIt && !v.kept) {
        if (m.builds.filter((x) => x.view.state === "ready" && x.view.kept).length >= MODEL_LIMITS.keptMax) refuse(409, MODEL_SENTENCES.keptMax);
        if (!v.files.some((f) => f.state === "ready")) refuse(409, MODEL_SENTENCES.prunedCantKeep);
        b.view = { ...v, kept: { at: iso(), by: deps.me(), ...(req.label ? { label: req.label.trim() } : {}) } };
      } else if (!keepIt && v.kept) {
        const { kept: _k, ...rest } = v;
        b.view = rest;
      } else if (keepIt && v.kept && req.label !== undefined) {
        const label = req.label === null ? undefined : req.label.trim();
        if (label === v.kept.label) return viewOf(m, b);
        b.view = { ...v, kept: { at: v.kept.at, by: v.kept.by, ...(label ? { label } : {}) } };
      } else {
        return viewOf(m, b); // the same value: no change, no event
      }
      emitBuild(m, "model.build.updated", b);
      return viewOf(m, b);
    },
    async removeBuild(buildId) {
      await deps.wait(); deps.requireSession(); on();
      const { m, b, role } = buildFor(buildId);
      if (isRemovedBuild(b.view)) return;
      mayWork(role);
      const mod = role === "owner" || role === "mod";
      if (!isMe(b.view.by) && !mod) refuse(403, MODEL_SENTENCES.removeRights);
      const v = b.view;
      b.view = { id: v.id, docId: v.docId, number: v.number, seq: v.seq, by: v.by, createdAt: v.createdAt, state: "removed", removed: { by: isMe(v.by) ? "maker" : "mod", at: iso() } };
      b.bytes = undefined;
      b.source = undefined;
      const u = urls.get(buildId);
      if (u) { URL.revokeObjectURL(u); urls.delete(buildId); }
      emitBuild(m, "model.build.updated", b);
    },
    async postStep(docId, req: PostStepRequest) {
      await deps.wait(); deps.requireSession(); on(); await ensureSeeded();
      const { m, role } = modelFor(docId);
      mayWork(role);
      const text = typeof req?.text === "string" ? req.text.trim() : "";
      if (!text || text.length > MODEL_LIMITS.stepChars || text.includes("\n")) refuse(400, MODEL_SENTENCES.stepRule);
      m.seq++;
      const step: StepView = { id: nextId("step"), docId, seq: m.seq, by: deps.me(), text, ...(req.sourceVersion ? { sourceVersion: req.sourceVersion } : {}), createdAt: iso() };
      m.steps.push(step);
      deps.emit("model.step", m.roomId, { docId, step });
      return copy(step);
    },
    async removeStep(stepId) {
      await deps.wait(); deps.requireSession(); on();
      for (const m of models.values()) {
        const s = m.steps.find((x) => x.id === stepId && !x.removed);
        if (!s) continue;
        const role = deps.room(m.roomId).myRole;
        mayWork(role);
        if (!isMe(s.by) && role !== "owner" && role !== "mod") refuse(403, MODEL_SENTENCES.stepRemoveRights);
        s.removed = true;
        deps.emit("model.step.removed", m.roomId, { docId: m.docId, stepId });
        return;
      }
      refuse(404, MODEL_SENTENCES.stepNotFound);
    },
  };

  /** The check's hand: an agent (Ren) posts a build over "REST": the ring, from the current text, or a failed one. */
  async function agentBuild(docId: string = MOCK_MODEL_DOC, opts: { fail?: string; note?: string } = {}): Promise<BuildView> {
    await ensureSeeded();
    const m = models.get(docId);
    if (!m) return refuse(404, MODEL_SENTENCES.docNotFound);
    const d = deps.docs.peek(docId)!;
    const b = await addBuild(m, {
      by: deps.ren, source: d.text, sourceVersion: d.version, note: opts.note ?? "rebuilt", at: now(),
      ...(opts.fail ? { error: opts.fail } : { bytes: ringStl(40 + (m.builds.length % 4) * 4) }),
    });
    emitBuild(m, "model.build", b);
    return viewOf(m, b);
  }
  /** The check's hand: an agent's PATCH (it may not change a person's keep). */
  async function agentUnkeep(buildId: string): Promise<void> {
    const { b } = buildFor(buildId);
    const v = b.view;
    if (!isRemovedBuild(v) && v.kept && v.kept.by.type === "user") refuse(403, MODEL_SENTENCES.personKept);
  }

  /** DocSummary.model for the docs list (only while the switch is on). */
  function summary(docId: string): ModelDocSummary | undefined {
    if (!deps.enabled()) return undefined;
    const m = models.get(docId);
    if (!m) return undefined;
    const ready = m.builds.filter((b) => b.view.state === "ready");
    const latest = ready[ready.length - 1]?.view as LiveBuildSummary | undefined;
    return { lang: m.lang, ...(latest ? { latestNumber: latest.number, ...(latest.readyAt ? { latestAt: latest.readyAt } : {}) } : {}) };
  }

  return { api, ensureSeeded, summary, agentBuild, agentUnkeep };
}

export type MockModels = ReturnType<typeof mockModels>;
