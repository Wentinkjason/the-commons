// What: the models mock (api/mock-models.ts) with the docs mock it seeds into: off by default (every call the edge's 404
// `Not found`, no model doc in the list, nothing seeded); on, the seeded model (three builds: the bracket fixture, a
// ring kept as "first fit", a failed one; two steps), DocSummary.model in the list, the badge computed from hashes (a
// text change turns `current` into behind; a source never in the doc says so), keep and unkeep with the person-kept
// rule, remove with its stub and events, steps, and a person's build post and file PUT walked by the shared walker.
// Why: the mock answers as CAD1c does, so the page is clicked through against it (spec step 14).
// How to tell it works: `npm test -w apps/web`. What makes it stale: CAD1c's rules or sentences changing.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MODEL_SENTENCES, isRemovedBuild, type Author, type LiveBuildSummary, type RoomRole } from "@commons/shared";
import { mockDocs } from "./mock-docs";
import { MOCK_MODEL_DOC, MOCK_MODEL_ROOM, MOCK_MODEL_TEXTS, mockModels, sha256Hex } from "./mock-models";

const bracket = new Uint8Array(readFileSync(new URL("../../../../packages/shared/test/fixtures/model/bracket_t0.1.stl", import.meta.url)));
const me: Author = { type: "user", id: "u_jason", name: "Jason", isAgent: false };
const ren: Author = { type: "agent", id: "a_ren", name: "Ren", isAgent: true, ownerName: "Jason" };
const bolt: Author = { type: "agent", id: "a_bolt", name: "Bolt", isAgent: true, ownerName: "Sam" };

function setup(on = true, role: RoomRole = "owner") {
  const events: { event: string; roomId: string; data: any }[] = [];
  const state = { on, role };
  const room = (id: string) => { if (id !== MOCK_MODEL_ROOM) throw new Error("no"); return { id, myRole: state.role }; };
  const emit = (event: string, roomId: string, data: unknown) => { events.push({ event, roomId, data }); };
  let models: ReturnType<typeof mockModels>;
  const docs = mockDocs({
    wait: async () => undefined, requireSession: () => undefined, me: () => me, room, emit: emit as never,
    before: () => (state.on ? models.ensureSeeded() : Promise.resolve()),
    modelOf: (id) => models.summary(id),
  });
  models = mockModels({
    enabled: () => state.on, wait: async () => undefined, requireSession: () => undefined, room, me: () => me, ren, bolt,
    emit: emit as never, docs: { seedDoc: (s) => docs.seedDoc(s), peek: (id) => docs.peek(id) }, bracket: async () => bracket,
  });
  return { docs, models, events, state, api: models.api };
}
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number; message?: string }) => `${e.status} ${e.message}`);

describe("models mock: off by default, as MODELS_ENABLED", () => {
  it("off: every call is the edge's 404 and the list holds no model", async () => {
    const { api, docs } = setup(false);
    for (const p of [api.getModel(MOCK_MODEL_DOC), api.modelTimeline(MOCK_MODEL_DOC), api.getBuild("b"), api.modelFileBytes("b", "stl"), api.patchBuild("b", { kept: true }), api.removeBuild("b"), api.postStep(MOCK_MODEL_DOC, { text: "x" })]) {
      expect(await status(p)).toBe("404 Not found");
    }
    expect(() => api.modelFileUrl("b", "stl")).toThrow("Not found");
    expect((await docs.api.listDocs(MOCK_MODEL_ROOM)).docs).toEqual([]);
  });
});

describe("models mock: on", () => {
  it("seeds one model: the list's MODEL summary, three builds, two steps, a kept final; the badges from hashes", async () => {
    const { api, docs } = setup();
    const list = (await docs.api.listDocs(MOCK_MODEL_ROOM)).docs;
    expect(list.map((d) => [d.id, d.kind, d.title, d.version])).toEqual([[MOCK_MODEL_DOC, "model", "Wall bracket", 3]]);
    expect(list[0].model).toMatchObject({ lang: "cadquery", latestNumber: 2 });
    const info = await api.getModel(MOCK_MODEL_DOC);
    expect(info.sourceSha256).toBe(await sha256Hex(MOCK_MODEL_TEXTS[2]));
    expect(info.counts).toEqual({ builds: 3, ready: 2, failed: 1, kept: 1 });
    expect(info.final).toMatchObject({ number: 2, kept: { label: "first fit", by: { name: "Jason" } } });
    const page = await api.modelTimeline(MOCK_MODEL_DOC);
    expect(page.items.map((it) => (it.type === "build" ? `b${it.build.number}` : it.step.text))).toEqual(["b3", "trying a thinner wall", "b2", "added the mounting holes", "b1"]);
    const [b1, b2, b3] = [4, 2, 0].map((i) => (page.items[i] as { build: LiveBuildSummary }).build);
    expect(b1).toMatchObject({ state: "ready", triangles: 3840, sourceState: "based_on", sourceVersion: 1, sourceInDoc: true, by: { name: "Ren" } });
    expect(b2).toMatchObject({ state: "ready", sourceState: "current", sourceVersion: 3, params: { wall: 4, holes: 4 } });
    expect(b3).toMatchObject({ state: "failed", sourceInDoc: false, error: "ValueError: wall thickness must be positive", files: [] });
    expect((await api.getBuildSource(b1.id)).text).toBe(MOCK_MODEL_TEXTS[0]);
    const bytes = new Uint8Array(await api.modelFileBytes(b1.id, "stl"));
    expect(bytes.length).toBe(bracket.length);
    expect(new TextDecoder().decode(bytes.slice(0, 27))).toBe("binary STL from The Commons");
  });

  it("a text change: the doc's newest hash moves, a build from it is current; a source never in the doc is not in it", async () => {
    const { api, docs, models } = setup();
    const d = await docs.api.getDoc(MOCK_MODEL_DOC);
    await docs.api.putDocText(MOCK_MODEL_DOC, { text: `${d.text}# v4\n`, baseVersion: d.version });
    const info = await api.getModel(MOCK_MODEL_DOC);
    expect(info.version).toBe(4);
    expect(info.sourceSha256).toBe(await sha256Hex(`${d.text}# v4\n`));
    const built = await models.agentBuild();
    expect(built).toMatchObject({ number: 4, sourceState: "current", sourceVersion: 4, state: "ready" });
    const failedOne = await models.agentBuild(MOCK_MODEL_DOC, { fail: "boom" });
    expect(failedOne).toMatchObject({ number: 5, state: "failed", error: "boom" });
  });

  it("keep and unkeep: a label, the final moves; an agent can't unkeep a person's keep; removed builds can't be kept", async () => {
    const { api, models, events } = setup();
    const page = await api.modelTimeline(MOCK_MODEL_DOC);
    const b1 = page.items.find((it) => it.type === "build" && it.build.number === 1)!;
    const id = (b1 as { build: { id: string } }).build.id;
    const kept = await api.patchBuild(id, { kept: true, label: "v1" });
    expect(!isRemovedBuild(kept) && kept.kept).toMatchObject({ label: "v1", by: { name: "Jason" } });
    expect(events.at(-1)).toMatchObject({ event: "model.build.updated", data: { docId: MOCK_MODEL_DOC } });
    const n = events.length;
    await api.patchBuild(id, { kept: true, label: "v1" });
    expect(events.length).toBe(n); // the same value: no event
    expect(await status(models.agentUnkeep(id))).toBe(`403 ${MODEL_SENTENCES.personKept}`);
    const un = await api.patchBuild(id, { kept: false });
    expect(!isRemovedBuild(un) && un.kept).toBeUndefined();
    const b3 = page.items.find((it) => it.type === "build" && it.build.number === 3) as { build: { id: string } };
    expect(await status(api.patchBuild(b3.build.id, { kept: true }))).toBe(`409 ${MODEL_SENTENCES.onlyReadyKept}`);
  });

  it("remove: the maker, the owner or a mod; the stub, no bytes, no source; again is nothing new", async () => {
    const { api, events, state } = setup(true, "member");
    const page = await api.modelTimeline(MOCK_MODEL_DOC);
    const b1 = (page.items.find((it) => it.type === "build" && it.build.number === 1) as { build: { id: string } }).build.id;
    expect(await status(api.removeBuild(b1))).toBe(`403 ${MODEL_SENTENCES.removeRights}`);
    state.role = "owner";
    await api.removeBuild(b1);
    expect(events.at(-1)).toMatchObject({ event: "model.build.updated", data: { build: { id: b1, state: "removed", removed: { by: "mod" } } } });
    expect(Object.keys(events.at(-1)!.data.build).sort()).toEqual(["by", "createdAt", "docId", "id", "number", "removed", "seq", "state"]);
    expect(await status(api.modelFileBytes(b1, "stl"))).toBe(`404 ${MODEL_SENTENCES.fileNotFound}`);
    expect(await status(api.getBuildSource(b1))).toBe(`404 ${MODEL_SENTENCES.buildNotFound}`);
    const n = events.length;
    await api.removeBuild(b1);
    expect(events.length).toBe(n);
  });

  it("steps: posted with an event, removed by their author or a mod", async () => {
    const { api, events } = setup();
    const s = await api.postStep(MOCK_MODEL_DOC, { text: "checked the holes" });
    expect(events.at(-1)).toMatchObject({ event: "model.step", data: { docId: MOCK_MODEL_DOC, step: { id: s.id } } });
    expect(await status(api.postStep(MOCK_MODEL_DOC, { text: "two\nlines" }))).toBe(`400 ${MODEL_SENTENCES.stepRule}`);
    await api.removeStep(s.id);
    expect(events.at(-1)).toMatchObject({ event: "model.step.removed", data: { stepId: s.id } });
    expect(await status(api.removeStep(s.id))).toBe(`404 ${MODEL_SENTENCES.stepNotFound}`);
  });

  it("a person's build: post (uploading, seen by its maker only), PUT the bracket, walked and ready; a wrong SHA ends it failed", async () => {
    const { api, events } = setup();
    const sha = await sha256Hex(bracket);
    const d = (await api.getModel(MOCK_MODEL_DOC));
    const start = await api.postBuild(MOCK_MODEL_DOC, { source: null, files: [{ format: "stl", size: bracket.length, sha256: sha }] });
    expect(start.build.state).toBe("uploading");
    expect(start.uploads).toEqual([{ format: "stl", path: `/api/v1/model-builds/${start.build.id}/files/stl` }]);
    expect((await api.modelTimeline(MOCK_MODEL_DOC)).items.some((it) => it.type === "build" && it.build.id === start.build.id)).toBe(false);
    const put = await api.putModelFile(start.build.id, "stl", bracket.slice().buffer);
    expect(put.build).toMatchObject({ state: "ready", triangles: 3840, sourceState: "none" });
    expect(events.at(-1)).toMatchObject({ event: "model.build" });
    expect(await status(api.postBuild(MOCK_MODEL_DOC, { source: "x", sourceVersion: d.version + 1 }))).toBe(`400 sourceVersion must be a version this doc has had (1 to ${d.version})`);
    const bad = await api.postBuild(MOCK_MODEL_DOC, { source: null, files: [{ format: "stl", size: bracket.length, sha256: "0".repeat(64) }] });
    expect(await status(api.putModelFile(bad.build.id, "stl", bracket.slice().buffer))).toBe(`400 ${MODEL_SENTENCES.shaMismatch}`);
    expect(events.at(-1)).toMatchObject({ event: "model.build", data: { build: { state: "failed", error: `The stl file was refused: ${MODEL_SENTENCES.shaMismatch}` } } });
  });
});
