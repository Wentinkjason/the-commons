// What: MODEL-DOCS-SPEC CAD1c part 2, the ModelSweeper (models/sweep.ts), models/sweep.test.ts on an injected clock:
// an `uploading` build is left alone at 9 min 59 s and ends `failed` (`The upload didn't finish within 10 minutes`) just
// past 10 minutes, its file `removed`, a model.build event out, its reservation given back, no room line, and its PUT
// then 404; a model doc deleted 30 days ago loses its blobs and sources (builds `removed`, how `doc_purge`) and nothing
// is published; a doc restored before then keeps everything; a run with nothing due does nothing.
// Why: an abandoned upload holds its declared bytes in every budget until it ends; a deleted model's bytes must leave
// the live database (rule 7), and D1b has no doc purge.
// How to tell it works: `npm test -w apps/api -- models/sweep` (PGlite, app.inject; app.modelSweeper.runOnce()).
// What makes it stale: D1b gaining a doc purge, CAD9 (bytes in the file store).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { MODEL_SENTENCES as S, type BuildView, type MessagePage, type PostBuildResponse } from "@commons/shared";
import type { Db } from "../db/index.js";
import { modelBlobs, modelBuilds, modelDocs, modelFiles, modelSources } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { TRI, call, fullBuild, makeModel, modelWorld, putFile, startBuild, type ModelWorld } from "../testing/models.js";
import { modelBytesUsed } from "./budgets.js";

let db: Db;
let close: () => Promise<void>;
let w: ModelWorld;
let t = Date.parse("2026-12-03T09:00:00Z");
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const bus = new InProcessBus();
const events: BusEvent[] = [];
bus.subscribe((ev) => {
  if (ev.event.startsWith("model.")) events.push(ev);
});
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
// A fresh world per test (its people's sessions start at the clock's now; the 30-day cases would outlive them).
beforeEach(async () => {
  w = await modelWorld(db, { app: { clock: () => new Date(t), bus } });
}, 60_000);
afterEach(async () => {
  await w?.app.close();
});
afterAll(async () => {
  await close?.();
});

const sweep = () => w.app.modelSweeper!.runOnce();

describe("the model sweep", () => {
  it("an upload older than 10 minutes ends failed with its event; its bytes stop counting; its PUT is then 404", async () => {
    const doc = await makeModel(w);
    const started = await startBuild(w, w.o, doc, TRI);
    const id = started.build.id;
    expect(await modelBytesUsed(db, doc.id)).toBeGreaterThanOrEqual(TRI.length);
    t += 10 * MIN - 1000;
    expect(await sweep()).toMatchObject({ expired: 0 });
    events.length = 0;
    const lines = async () => ((await w.o.req("GET", `rooms/${w.roomId}/messages`)).json() as MessagePage).messages.filter((m) => m.system).length;
    const linesBefore = await lines();
    t += 2000;
    expect(await sweep()).toMatchObject({ expired: 1 });
    const b = (await call(w.app, w.o, "GET", `model-builds/${id}`)).json() as BuildView & { error: string };
    expect(b).toMatchObject({ state: "failed", error: S.uploadExpired });
    expect((await db.select({ s: modelFiles.state }).from(modelFiles).where(eq(modelFiles.buildId, id))).map((r) => r.s)).toEqual(["removed"]);
    expect(await modelBytesUsed(db, doc.id)).toBeLessThan(TRI.length); // the source only
    expect(events.map((e) => [e.event, (e.data as { build: BuildView }).build.id, (e.data as { build: BuildView }).build.state]))
      .toEqual([["model.build", id, "failed"]]);
    expect(await lines()).toBe(linesBefore); // no room line for an expiry
    const put = await putFile(w.app, w.o, id, TRI);
    expect([put.statusCode, put.json()]).toEqual([404, { error: S.buildNotFound }]);
    expect(await sweep()).toMatchObject({ expired: 0 }); // once
  });

  it("a model deleted 30 days ago loses its bytes and sources; the builds stay as stubs; nothing is published", async () => {
    const doc = await makeModel(w);
    const id = (await fullBuild(w, w.o, doc)).started.build.id;
    expect((await w.o.req("DELETE", `docs/${doc.id}`)).statusCode).toBe(204);
    t += 30 * DAY - MIN;
    expect(await sweep()).toMatchObject({ erased: 0 });
    expect(await db.select().from(modelBlobs).where(eq(modelBlobs.buildId, id))).toHaveLength(1);
    events.length = 0;
    t += 2 * MIN;
    expect(await sweep()).toMatchObject({ erased: 1 });
    expect(await db.select().from(modelBlobs).where(eq(modelBlobs.buildId, id))).toEqual([]);
    expect(await db.select().from(modelSources).where(eq(modelSources.docId, doc.id))).toEqual([]);
    const [row] = await db.select().from(modelBuilds).where(eq(modelBuilds.id, id));
    expect(row).toMatchObject({ state: "removed", removedHow: "doc_purge", removedById: null });
    expect((await db.select({ s: modelFiles.state }).from(modelFiles).where(eq(modelFiles.buildId, id))).map((r) => r.s)).toEqual(["removed"]);
    expect((await db.select({ l: modelDocs.latestBuildId }).from(modelDocs).where(eq(modelDocs.docId, doc.id)))[0].l).toBeNull();
    expect(events).toEqual([]);
    expect(await sweep()).toMatchObject({ erased: 0 }); // once
  });

  it("a model restored before the 30 days keeps everything", async () => {
    const doc = await makeModel(w);
    const id = (await fullBuild(w, w.o, doc)).started.build.id;
    expect((await w.o.req("DELETE", `docs/${doc.id}`)).statusCode).toBe(204);
    t += DAY;
    expect((await w.o.req("POST", `docs/${doc.id}/restore`)).statusCode).toBe(200);
    expect((await call(w.app, w.m, "GET", `model-builds/${id}/files/stl`)).statusCode).toBe(200);
    t += 31 * DAY; // (the people's sessions have expired by now: the rows say it)
    await sweep();
    expect(await db.select().from(modelBlobs).where(eq(modelBlobs.buildId, id))).toHaveLength(1);
    expect((await db.select({ s: modelBuilds.state }).from(modelBuilds).where(eq(modelBuilds.id, id)))[0].s).toBe("ready");
  });

  it("an upload that finished in time is left alone", async () => {
    const doc = await makeModel(w);
    const started: PostBuildResponse = await startBuild(w, w.o, doc, TRI);
    t += 5 * MIN;
    expect((await putFile(w.app, w.o, started.build.id, TRI)).statusCode).toBe(200);
    t += 20 * MIN;
    expect(await sweep()).toMatchObject({ expired: 0 });
    expect(((await call(w.app, w.o, "GET", `model-builds/${started.build.id}`)).json() as BuildView).state).toBe("ready");
  });
});
