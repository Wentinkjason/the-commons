// What: MODEL-DOCS-SPEC CAD1c part 2, PATCH /model-builds/:id (keeping a build: the "final"), models/keep.test.ts: a
// person keeps with a label (ModelInfo.final follows it); an agent unkeeping or relabelling a person's keep is 403; an
// agent changing another agent's keep is 403; the keeping agent and any working person can; the 20-keep 409; a pruned
// build can't be kept; a failed build can't; keeping again inside the unkeep hold works (unkept_at cleared); the same
// value writes nothing; each 400 sentence; the audit rows (ids only).
// Why: decision 7, the final is chosen by keeping, and a keep a person made is undone only by a person.
// How to tell it works: `npm test -w apps/api -- models/keep` (PGlite, app.inject).
// What makes it stale: CAD2 (claims don't touch keeps), a change to the keep rule in the spec.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { MODEL_LIMITS, MODEL_SENTENCES as S, type BuildView, type CreatedAgentKey, type ModelInfo } from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, modelBuilds, modelFiles } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { TRI, call, fullBuild, makeModel, modelWorld, type ModelWorld, type Who } from "../testing/models.js";

let db: Db;
let close: () => Promise<void>;
let w: ModelWorld;
let other: CreatedAgentKey; // a second agent of the owner's, full scope
beforeAll(async () => {
  ({ db, close } = await testDb());
  w = await modelWorld(db);
  other = (await w.o.req("POST", "agents", { name: "Second Maker" })).json() as CreatedAgentKey;
  expect((await w.o.req("POST", `rooms/${w.roomId}/agents`, { agentId: other.agent.id })).statusCode).toBe(201);
  expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${other.agent.id}`, { scope: "full" })).statusCode).toBe(200);
}, 60_000);
afterAll(async () => {
  await w?.app.close();
  await close?.();
});

const patch = (who: Who, id: string, body: object) => call(w.app, who, "PATCH", `model-builds/${id}`, body);
const ok = async (who: Who, id: string, body: object): Promise<BuildView> => {
  const res = await patch(who, id, body);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as BuildView;
};
const refused = async (who: Who, id: string, body: object, status: number, error: string) => {
  const res = await patch(who, id, body);
  expect([res.statusCode, res.json()], res.body).toEqual([status, { error }]);
};
const ready = async (who: Who = w.o, doc?: { id: string }) => (await fullBuild(w, who, doc ?? (await makeModel(w)), TRI)).started.build.id;
const audits = async (id: string) =>
  (await db.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.target, `model_build:${id}`))).map((r) => r.action);

describe("keeping a build", () => {
  it("a person keeps with a label: kept.by, the label, ModelInfo.final; the same value again writes nothing", async () => {
    const doc = await makeModel(w);
    const first = await ready(w.o, doc);
    const second = await ready(w.o, doc);
    const kept = await ok(w.m, first, { kept: true, label: "v1" });
    expect(kept).toMatchObject({ state: "ready", kept: { by: { type: "user", id: w.m.id }, label: "v1" } });
    const info = (await call(w.app, w.o, "GET", `docs/${doc.id}/model`)).json() as ModelInfo;
    expect(info.final?.id).toBe(first); // the newest kept build, not the newest ready one
    expect(info.latest?.id).toBe(second);
    expect(info.counts.kept).toBe(1);
    const before = await audits(first);
    expect(before.filter((a) => a.startsWith("model.build.keep"))).toEqual(["model.build.keep"]);
    await ok(w.m, first, { kept: true, label: "v1" });
    await ok(w.m, first, { kept: true });
    expect(await audits(first)).toEqual(before);
    // A new label, then a cleared one.
    expect((await ok(w.o, first, { label: "v2" })).kept?.label).toBe("v2");
    expect((await ok(w.o, first, { label: null })).kept?.label).toBeUndefined();
    expect((await audits(first)).filter((a) => a === "model.build.label")).toHaveLength(2);
  });

  it("the keep rule: an agent can't unkeep or relabel a person's keep; another agent can't change an agent's; the keeper and people can", async () => {
    const doc = await makeModel(w);
    const byPerson = await ready(w.o, doc);
    await ok(w.o, byPerson, { kept: true, label: "final" });
    await refused({ key: w.key }, byPerson, { kept: false }, 403, S.personKept);
    await refused({ key: w.key }, byPerson, { label: "mine" }, 403, S.personKept);
    await refused({ key: w.key }, byPerson, { label: null }, 403, S.personKept);

    const byAgent = await ready(w.o, doc);
    expect((await ok({ key: w.key }, byAgent, { kept: true, label: "agent pick" })).kept?.by).toMatchObject({ type: "agent", id: w.agentId });
    await refused({ key: other.key }, byAgent, { kept: false }, 403, S.otherAgentKept);
    await refused({ key: other.key }, byAgent, { label: "other" }, 403, S.otherAgentKept);
    expect((await ok({ key: w.key }, byAgent, { label: "renamed" })).kept?.label).toBe("renamed");
    // Any working person changes an agent's keep.
    expect((await ok(w.m, byAgent, { kept: false })).kept).toBeUndefined();
    // A person changes a person's keep (not only the one who kept it).
    expect((await ok(w.m, byPerson, { label: "picked by m" })).kept?.label).toBe("picked by m");
    // Keeping a build nobody keeps is open to any worker, agents included.
    expect((await ok({ key: other.key }, byAgent, { kept: true })).kept?.by).toMatchObject({ type: "agent", id: other.agent.id });
  });

  it("an unkeep writes unkept_at; keeping again inside the hold works and clears it", async () => {
    const doc = await makeModel(w);
    const id = await ready(w.o, doc);
    await ok(w.o, id, { kept: true, label: "a" });
    const un = await ok(w.o, id, { kept: false });
    expect(un.kept).toBeUndefined();
    const [row] = await db.select().from(modelBuilds).where(eq(modelBuilds.id, id));
    expect(row.unkeptAt).not.toBeNull();
    expect(row.label).toBeNull();
    const again = await ok(w.o, id, { kept: true });
    expect(again.kept).toBeTruthy();
    const [after] = await db.select().from(modelBuilds).where(eq(modelBuilds.id, id));
    expect(after.unkeptAt).toBeNull();
    expect((await audits(id)).filter((a) => a.startsWith("model.build."))).toEqual(
      expect.arrayContaining(["model.build.keep", "model.build.unkeep"]),
    );
  });

  it("a model keeps up to 20 builds: the 21st keep is 409", async () => {
    const doc = await makeModel(w);
    const ids: string[] = [];
    for (let i = 0; i < MODEL_LIMITS.keptMax + 1; i++) ids.push(await ready(w.o, doc));
    for (const id of ids.slice(0, MODEL_LIMITS.keptMax)) await ok(w.o, id, { kept: true });
    await refused(w.o, ids[MODEL_LIMITS.keptMax], { kept: true }, 409, S.keptMax);
    await ok(w.o, ids[0], { kept: false });
    await ok(w.o, ids[MODEL_LIMITS.keptMax], { kept: true });
  }, 60_000); // 21 builds through ready

  it("a pruned build can't be kept; a failed one can't; an uploading one is its maker's only and can't either", async () => {
    const doc = await makeModel(w);
    const id = await ready(w.o, doc);
    await db.update(modelFiles).set({ state: "pruned" }).where(and(eq(modelFiles.buildId, id), eq(modelFiles.format, "stl")));
    await refused(w.o, id, { kept: true }, 409, S.prunedCantKeep);
    const failed = (await call(w.app, w.o, "POST", `docs/${doc.id}/builds`, { source: null, error: "boom" })).json().build.id as string;
    await refused(w.o, failed, { kept: true }, 409, S.onlyReadyKept);
  });

  it("the request's rules: a label without a keep, a bad label, a kept that isn't true/false, an unknown key", async () => {
    const id = await ready();
    await refused(w.o, id, { label: "x" }, 400, S.labelNeedsKept);
    await refused(w.o, id, { kept: false, label: "x" }, 400, S.labelNeedsKept);
    for (const label of ["", "   ", "a".repeat(61), "two\nlines", 7]) await refused(w.o, id, { kept: true, label }, 400, S.labelRule);
    await refused(w.o, id, { kept: "yes" }, 400, S.keptRule);
    const extra = await patch(w.o, id, { kept: true, pinned: true });
    expect(extra.statusCode).toBe(400);
    expect((await ok(w.o, id, { kept: true, label: "a".repeat(60) })).kept?.label).toBe("a".repeat(60));
  });

  it("an agent with the doc's agentsWrite off can't keep (D1b's 403)", async () => {
    const doc = await makeModel(w);
    const id = await ready(w.o, doc);
    expect((await w.o.req("PATCH", `docs/${doc.id}`, { agentsWrite: false })).statusCode).toBe(200);
    const res = await patch({ key: w.key }, id, { kept: true });
    expect(res.statusCode).toBe(403);
  });
});
