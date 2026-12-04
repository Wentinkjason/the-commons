// What: MODEL-DOCS-SPEC CAD1c part 2, DELETE /model-builds/:id and the step notes (POST /docs/:id/steps, DELETE
// /model-steps/:id), models/remove.test.ts: the role matrix (the maker, the owner, a mod remove; a member, a guest-less
// other member and another agent get 403; an agent never removes a person's or another agent's build); the stub
// (`removed: {by: maker | mod}` and nothing else) stays in the timeline; the blob rows are gone after the commit; the
// source row is dropped only when no other live build uses it; latest moves to the newest ready build left; a repeat is
// 204 with nothing new; the audit rows. Steps: posted with a seq from the model's one counter, each 400 sentence, removed
// by the author or a mod (another member 403, a repeat 204), hidden from the timeline once removed.
// Why: removal is real (rule 7) and has no undo (decision 7); another maker's builds are never an agent's to remove.
// How to tell it works: `npm test -w apps/api -- models/remove` (PGlite, app.inject).
// What makes it stale: CAD9 (removal through file tombstones), CAD3 (the MCP doors call the same services).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  MODEL_SENTENCES as S, sourceVersionRule, type BuildView, type CreatedAgentKey, type ModelInfo, type StepView, type TimelinePage,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, modelBlobs, modelFiles, modelSources } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { TRI, call, fullBuild, makeModel, modelWorld, stl, type ModelWorld, type Who } from "../testing/models.js";
import { MUTED } from "../core/access.js";

let db: Db;
let close: () => Promise<void>;
let w: ModelWorld;
let mod: Person;
let other: CreatedAgentKey; // an agent of the member's
beforeAll(async () => {
  ({ db, close } = await testDb());
  w = await modelWorld(db);
  mod = await person(w.app);
  const code = (await w.o.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
  expect((await mod.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
  expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${mod.id}`, { role: "mod" })).statusCode).toBe(200);
  expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  other = (await w.m.req("POST", "agents", { name: "Member's Maker" })).json() as CreatedAgentKey;
  expect((await w.m.req("POST", `rooms/${w.roomId}/agents`, { agentId: other.agent.id })).statusCode).toBe(201);
  expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${other.agent.id}`, { scope: "full" })).statusCode).toBe(200);
}, 60_000);
afterAll(async () => {
  await w?.app.close();
  await close?.();
});

const del = (who: Who, id: string) => call(w.app, who, "DELETE", `model-builds/${id}`);
const audits = async (target: string) =>
  (await db.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.target, target))).map((r) => r.action);
const timeline = async (docId: string) => ((await call(w.app, w.o, "GET", `docs/${docId}/timeline`)).json() as TimelinePage).items;

describe("removing a build", () => {
  it("the role matrix: the maker, the owner and a mod remove; another member and another agent get 403", async () => {
    const doc = await makeModel(w);
    const byO = (await fullBuild(w, w.o, doc)).started.build.id;
    const byAgent = (await fullBuild(w, { key: w.key }, doc)).started.build.id;
    const byM = (await fullBuild(w, w.m, doc)).started.build.id;
    const byOther = (await fullBuild(w, { key: other.key }, doc)).started.build.id;
    // Not the maker, not a mod: 403 with the sentence.
    for (const [who, id] of [
      [w.m, byO], [{ key: w.key }, byO], [{ key: w.key }, byM], [{ key: other.key }, byAgent], [{ key: w.key }, byOther],
    ] as [Who, string][]) {
      const res = await del(who, id);
      expect([res.statusCode, res.json()]).toEqual([403, { error: S.removeRights }]);
    }
    // The maker (a person, an agent), the owner and a mod.
    expect((await del(w.m, byM)).statusCode).toBe(204);
    expect((await del({ key: w.key }, byAgent)).statusCode).toBe(204);
    expect((await del(mod, byOther)).statusCode).toBe(204);
    expect((await del(w.o, byO)).statusCode).toBe(204);
    expect(await audits(`model_build:${byM}`)).toContain("model.build.remove");
    expect(await audits(`model_build:${byOther}`)).toContain("model.build.remove.mod");
    expect(await audits(`model_build:${byO}`)).toContain("model.build.remove"); // the owner removing its own build is its maker
    // The stubs, by maker and by a mod.
    const stubs = (await timeline(doc.id)).filter((i) => i.type === "build").map((i) => (i.type === "build" ? i.build : null)) as BuildView[];
    const byMStub = stubs.find((b) => b.id === byM)!;
    expect(Object.keys(byMStub).sort()).toEqual(["by", "createdAt", "docId", "id", "number", "removed", "seq", "state"]);
    expect(byMStub).toMatchObject({ state: "removed", removed: { by: "maker" } });
    expect(stubs.find((b) => b.id === byOther)).toMatchObject({ state: "removed", removed: { by: "mod" } });
  });

  it("the blobs are gone after the commit, the files `removed`; a repeat is 204 with nothing new; latest moves back", async () => {
    const doc = await makeModel(w);
    const a = (await fullBuild(w, w.o, doc)).started.build.id;
    const b = (await fullBuild(w, w.o, doc, stl([[0, 0, 0, 5, 0, 0, 0, 5, 0]]))).started.build.id;
    expect(((await call(w.app, w.o, "GET", `docs/${doc.id}/model`)).json() as ModelInfo).latest?.id).toBe(b);
    expect(await db.select().from(modelBlobs).where(eq(modelBlobs.buildId, b))).toHaveLength(1);
    expect((await del(w.o, b)).statusCode).toBe(204);
    expect(await db.select().from(modelBlobs).where(eq(modelBlobs.buildId, b))).toEqual([]);
    expect((await db.select({ s: modelFiles.state }).from(modelFiles).where(eq(modelFiles.buildId, b))).map((r) => r.s)).toEqual(["removed"]);
    const info = (await call(w.app, w.o, "GET", `docs/${doc.id}/model`)).json() as ModelInfo;
    expect(info.latest?.id).toBe(a);
    expect(info.counts).toMatchObject({ builds: 2, ready: 1 });
    const n = (await audits(`model_build:${b}`)).length;
    expect((await del(w.o, b)).statusCode).toBe(204);
    expect((await audits(`model_build:${b}`)).length).toBe(n);
    // Its file is now 404; GET of the build is the stub.
    expect((await call(w.app, w.o, "GET", `model-builds/${b}/files/stl`)).statusCode).toBe(404);
    expect(((await call(w.app, w.o, "GET", `model-builds/${b}`)).json() as BuildView).state).toBe("removed");
    expect((await call(w.app, w.o, "GET", `model-builds/${b}/source`)).statusCode).toBe(404);
  });

  it("the source row is dropped only when no other live build uses it", async () => {
    const doc = await makeModel(w);
    const a = (await fullBuild(w, w.o, doc)).started.build.id; // the starter text
    const b = (await fullBuild(w, w.o, doc)).started.build.id; // the same text
    const sha = ((await call(w.app, w.o, "GET", `model-builds/${a}`)).json() as BuildView & { sourceSha256: string }).sourceSha256;
    const rows = () => db.select().from(modelSources).where(and(eq(modelSources.docId, doc.id), eq(modelSources.sha256, sha)));
    expect((await del(w.o, a)).statusCode).toBe(204);
    expect(await rows()).toHaveLength(1); // b still uses it
    expect((await call(w.app, w.o, "GET", `model-builds/${b}/source`)).statusCode).toBe(200);
    expect((await del(w.o, b)).statusCode).toBe(204);
    expect(await rows()).toEqual([]);
  });

  it("an uploading build: its maker may remove it (it takes no more bytes); nobody else sees it to remove", async () => {
    const doc = await makeModel(w);
    const res = await call(w.app, w.o, "POST", `docs/${doc.id}/builds`, {
      source: null, files: [{ format: "stl", size: TRI.length, sha256: "0".repeat(64) }],
    });
    const id = res.json().build.id as string;
    expect((await del(w.m, id)).statusCode).toBe(404);
    expect((await del(w.o, id)).statusCode).toBe(204);
    const put = await w.app.inject({
      method: "PUT", url: `/api/v1/model-builds/${id}/files/stl`, cookies: { commons_session: w.o.sid },
      headers: { "x-commons": "1", "content-type": "application/octet-stream" }, payload: Buffer.from(TRI),
    });
    expect(put.statusCode).toBe(404);
  });
});

describe("step notes", () => {
  it("a step takes its seq from the model's counter, between builds; the timeline shows it; its author or a mod removes it", async () => {
    const doc = await makeModel(w);
    const b1 = await fullBuild(w, w.o, doc);
    const res = await call(w.app, { key: w.key }, "POST", `docs/${doc.id}/steps`, { text: "added the mounting holes", sourceVersion: 1 });
    expect(res.statusCode, res.body).toBe(201);
    const step = res.json() as StepView;
    expect(step).toMatchObject({ docId: doc.id, seq: 2, text: "added the mounting holes", sourceVersion: 1, by: { type: "agent", id: w.agentId } });
    const b2 = await fullBuild(w, w.o, doc);
    expect(b2.started.build.seq).toBe(3);
    expect((await timeline(doc.id)).map((i) => i.type)).toEqual(["build", "step", "build"]);
    expect(b1.started.build.seq).toBe(1);
    expect(await audits(`model_step:${step.id}`)).toEqual(["model.step"]);

    // Another member and another agent can't remove it; a mod can; again is 204.
    for (const who of [w.m, { key: other.key }] as Who[]) {
      const r = await call(w.app, who, "DELETE", `model-steps/${step.id}`);
      expect([r.statusCode, r.json()]).toEqual([403, { error: S.stepRemoveRights }]);
    }
    expect((await call(w.app, mod, "DELETE", `model-steps/${step.id}`)).statusCode).toBe(204);
    expect((await call(w.app, w.o, "DELETE", `model-steps/${step.id}`)).statusCode).toBe(204);
    expect((await timeline(doc.id)).map((i) => i.type)).toEqual(["build", "build"]);
    expect(await audits(`model_step:${step.id}`)).toEqual(["model.step", "model.step.remove"]);
    // Its author removes its own.
    const mine = (await call(w.app, w.m, "POST", `docs/${doc.id}/steps`, { text: "mine" })).json() as StepView;
    expect((await call(w.app, w.m, "DELETE", `model-steps/${mine.id}`)).statusCode).toBe(204);
  });

  it("each 400: empty, blank, two lines, 281 characters, a key-shaped text, a stale sourceVersion; a guest-less unknown step 404", async () => {
    const doc = await makeModel(w);
    for (const text of ["", "   ", "a\nb", "a".repeat(281), 7]) {
      const r = await call(w.app, w.o, "POST", `docs/${doc.id}/steps`, { text });
      expect([r.statusCode, r.json()], String(text)).toEqual([400, { error: S.stepRule }]);
    }
    const key = await call(w.app, w.o, "POST", `docs/${doc.id}/steps`, { text: `here is ${w.key}` });
    expect(key.statusCode).toBe(400);
    for (const sourceVersion of [0, 2, 1.5, "1"]) {
      const r = await call(w.app, w.o, "POST", `docs/${doc.id}/steps`, { text: "ok", sourceVersion });
      expect([r.statusCode, r.json()]).toEqual([400, { error: sourceVersionRule(1) }]);
    }
    expect((await call(w.app, w.o, "POST", `docs/${doc.id}/steps`, { text: "a".repeat(280) })).statusCode).toBe(201);
    const unknown = await call(w.app, w.o, "DELETE", "model-steps/00000000-0000-4000-8000-000000000001");
    expect([unknown.statusCode, unknown.json()]).toEqual([404, { error: S.stepNotFound }]);
    // An agent with the doc's agentsWrite off: D1b's 403.
    expect((await w.o.req("PATCH", `docs/${doc.id}`, { agentsWrite: false })).statusCode).toBe(200);
    expect((await call(w.app, { key: w.key }, "POST", `docs/${doc.id}/steps`, { text: "x" })).statusCode).toBe(403);
  });

  it("a muted agent can't post a step or remove its own build (assertCan)", async () => {
    const doc = await makeModel(w);
    const id = (await fullBuild(w, { key: other.key }, doc)).started.build.id;
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${other.agent.id}`, { muted: true })).statusCode).toBe(200);
    try {
      const step = await call(w.app, { key: other.key }, "POST", `docs/${doc.id}/steps`, { text: "x" });
      expect([step.statusCode, step.json()]).toEqual([403, { error: MUTED }]);
      const rm = await del({ key: other.key }, id);
      expect([rm.statusCode, rm.json()]).toEqual([403, { error: MUTED }]);
    } finally {
      expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${other.agent.id}`, { muted: false })).statusCode).toBe(200);
    }
  });
});
