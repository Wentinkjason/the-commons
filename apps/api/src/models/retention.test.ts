// What: MODEL-DOCS-SPEC CAD1c part 2, the retention pass (models/budgets.ts retain), models/retention.test.ts:
//   - 120 builds leave exactly the kept, the first, the newest 40 and the multiples of 5 with bytes while the budget
//     allows, every other file `pruned` with its blob gone, and the model's SUM equal to the rows;
//   - the jam case: with a budget of a few builds, builds go on long past it with no 409, thinned builds pruned oldest
//     first at each start, and the 409 comes only when kept, first and newest builds alone fill the budget;
//   - sources go last: only when the budget still binds with every file left protected, and never the first's, a kept
//     one's or one of the newest `sourcesKept` (lowered here to 3), oldest first; GET .../source then says pruned;
//   - the unkeep hold: an unkept build keeps its file for 24 hours (the clock moved 23 h: still there; 25 h: pruned by
//     the next build).
// The model budget and the retention numbers are lowered through the runtime's limits (the rule, not the size, is under
// test); the per-model build bucket is raised so 120 builds fit an hour.
// Why: the timeline thins out but never loses its start or its end, and a model keeps building past its budget.
// How to tell it works: `npm test -w apps/api -- models/retention` (PGlite, app.inject).
// What makes it stale: CAD11 (a GLB view beside the STL: print bytes then follow their own rule), the spec's numbers.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { MODEL_SENTENCES as S, type BuildSourceView, type PostBuildResponse } from "@commons/shared";
import type { Db } from "../db/index.js";
import { modelBlobs, modelBuilds, modelFiles } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { call, makeModel, modelWorld, putFile, sha256, stl, type ModelWorld } from "../testing/models.js";
import { modelBytesUsed } from "./budgets.js";
import { MODEL_BUILD_PERSON_HOUR } from "./limits.js";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => {
  await close?.();
});

const FILE = stl([[0, 0, 0, 10, 0, 0, 0, 10, 0], [0, 0, 1, 7, 3, 1, 2, 9, 1]]);

/** One build through ready with no source (or the given one); its number. Throws on a refusal. */
async function build(w: ModelWorld, docId: string, body: Record<string, unknown> = { source: null }): Promise<{ id: string; number: number }> {
  const res = await call(w.app, w.o, "POST", `docs/${docId}/builds`, { files: [{ format: "stl", size: FILE.length, sha256: sha256(FILE) }], ...body });
  if (res.statusCode !== 201) throw Object.assign(new Error(`start ${res.statusCode} ${res.body}`), { res });
  const started = res.json() as PostBuildResponse;
  const put = await putFile(w.app, w.o, started.build.id, FILE);
  if (put.statusCode !== 200) throw new Error(`put ${put.statusCode} ${put.body}`);
  return { id: started.build.id, number: started.build.number };
}

/** The numbers of this model's builds whose file is ready (has bytes). */
async function withBytes(docId: string): Promise<number[]> {
  const rows = await db.select({ n: modelBuilds.number }).from(modelBuilds)
    .innerJoin(modelFiles, eq(modelFiles.buildId, modelBuilds.id))
    .where(and(eq(modelBuilds.docId, docId), eq(modelFiles.state, "ready")));
  return rows.map((r) => r.n).sort((a, b) => a - b);
}

/** Every ready file has its blob and no other file has one; the model's SUM equals the rows. */
async function storeMatchesRows(docId: string): Promise<void> {
  const files = await db.select({ buildId: modelFiles.buildId, state: modelFiles.state, stored: modelFiles.storedSize })
    .from(modelFiles).innerJoin(modelBuilds, eq(modelBuilds.id, modelFiles.buildId)).where(eq(modelBuilds.docId, docId));
  const ids = files.map((f) => f.buildId);
  const blobs = ids.length ? await db.select({ buildId: modelBlobs.buildId, n: sql<number>`octet_length(${modelBlobs.bytes})`.mapWith(Number) })
    .from(modelBlobs).where(inArray(modelBlobs.buildId, ids)) : [];
  const ready = files.filter((f) => f.state === "ready");
  expect(blobs.map((b) => b.buildId).sort()).toEqual(ready.map((f) => f.buildId).sort());
  const sum = ready.reduce((n, f) => n + (f.stored ?? 0), 0);
  expect(blobs.reduce((n, b) => n + b.n, 0)).toBe(sum);
  expect(await modelBytesUsed(db, docId)).toBe(sum); // no sources in these models
}

describe("retention while the budget allows", () => {
  let w: ModelWorld;
  beforeAll(async () => {
    w = await modelWorld(db, { app: { limits: { [MODEL_BUILD_PERSON_HOUR]: 10_000 } } });
  }, 60_000);
  afterAll(async () => {
    await w?.app.close();
  });

  it("120 builds: the kept one, the first, the newest 40 and every fifth keep their bytes; the rest are pruned", async () => {
    const doc = await makeModel(w);
    let kept = "";
    for (let i = 1; i <= 120; i++) {
      const b = await build(w, doc.id);
      if (i === 7) {
        kept = b.id;
        expect((await call(w.app, w.o, "PATCH", `model-builds/${b.id}`, { kept: true, label: "the one" })).statusCode).toBe(200);
      }
    }
    const want = [1, 7, ...Array.from({ length: 16 }, (_, k) => 5 * (k + 1)), ...Array.from({ length: 40 }, (_, k) => 81 + k)];
    expect(await withBytes(doc.id)).toEqual([...new Set(want)].sort((a, b) => a - b));
    const pruned = await db.select({ n: modelBuilds.number }).from(modelBuilds).innerJoin(modelFiles, eq(modelFiles.buildId, modelBuilds.id))
      .where(and(eq(modelBuilds.docId, doc.id), eq(modelFiles.state, "pruned")));
    expect(pruned.length).toBe(120 - new Set(want).size);
    expect(pruned.every((p) => p.n % 5 !== 0 && p.n !== 1 && p.n !== 7 && p.n < 81)).toBe(true);
    await storeMatchesRows(doc.id);
    expect(kept).toBeTruthy();
    // A pruned build's file is 404; it can't be kept; its view says `pruned`.
    const p2 = (await db.select({ id: modelBuilds.id }).from(modelBuilds).where(and(eq(modelBuilds.docId, doc.id), eq(modelBuilds.number, 2))))[0].id;
    expect((await call(w.app, w.m, "GET", `model-builds/${p2}/files/stl`)).statusCode).toBe(404);
    expect((await call(w.app, w.o, "PATCH", `model-builds/${p2}`, { kept: true })).json()).toEqual({ error: S.prunedCantKeep });
    expect((await call(w.app, w.m, "GET", `model-builds/${p2}`)).json().files).toEqual([{ format: "stl", view: true, size: FILE.length, state: "pruned" }]);
  }, 120_000);
});

describe("the jam case: a model keeps building past its budget", () => {
  let w: ModelWorld;
  beforeAll(async () => {
    w = await modelWorld(db, { app: { limits: { [MODEL_BUILD_PERSON_HOUR]: 10_000 } } });
  }, 60_000);
  afterAll(async () => {
    await w?.app.close();
  });

  it("builds go on with no 409, thinned ones pruned oldest first; 409 only when kept, first and newest alone fill it", async () => {
    const doc = await makeModel(w);
    await build(w, doc.id);
    const [f] = await db.select({ stored: modelFiles.storedSize }).from(modelFiles).innerJoin(modelBuilds, eq(modelBuilds.id, modelFiles.buildId))
      .where(eq(modelBuilds.docId, doc.id));
    const s = f.stored!;
    const d = FILE.length;
    w.rt.limits.modelBytes = 9 * s + d; // room for 9 stored builds while a 10th is reserved
    for (let i = 2; i <= 40; i++) await build(w, doc.id);
    // Far past 9 builds' worth: the first and a contiguous run of the newest keep their bytes (thinned oldest first).
    const have = await withBytes(doc.id);
    expect(have[0]).toBe(1);
    const rest = have.slice(1);
    expect(rest[rest.length - 1]).toBe(40);
    expect(rest).toEqual(Array.from({ length: rest.length }, (_, k) => 40 - rest.length + 1 + k));
    expect(await modelBytesUsed(db, doc.id)).toBeLessThanOrEqual(w.rt.limits.modelBytes);
    await storeMatchesRows(doc.id);

    // Keep 7 of the newest that have bytes (not the newest itself): first + newest + 7 = 9 still fits with a 10th reserved.
    const ids = await db.select({ id: modelBuilds.id, n: modelBuilds.number }).from(modelBuilds).where(eq(modelBuilds.docId, doc.id));
    const idOf = (n: number) => ids.find((r) => r.n === n)!.id;
    for (const n of rest.slice(-8, -1)) expect((await call(w.app, w.o, "PATCH", `model-builds/${idOf(n)}`, { kept: true })).statusCode).toBe(200);
    const next = await build(w, doc.id); // 41: fits exactly
    expect(next.number).toBe(41);
    // One more keep (the old newest, 40, still has bytes): first + newest + 8 kept leave no room for a 10th.
    expect((await call(w.app, w.o, "PATCH", `model-builds/${idOf(40)}`, { kept: true })).statusCode).toBe(200);
    const before = await withBytes(doc.id);
    const res = await call(w.app, w.o, "POST", `docs/${doc.id}/builds`, { source: null, files: [{ format: "stl", size: d, sha256: sha256(FILE) }] });
    expect([res.statusCode, res.json()]).toEqual([409, { error: S.modelFull }]);
    expect(await withBytes(doc.id)).toEqual(before); // the refused start pruned nothing (rolled back)
    // Unkeeping one is not enough at once (the 24-hour hold); removing one is.
    expect((await call(w.app, w.o, "PATCH", `model-builds/${idOf(40)}`, { kept: false })).statusCode).toBe(200);
    const held = await call(w.app, w.o, "POST", `docs/${doc.id}/builds`, { source: null, files: [{ format: "stl", size: d, sha256: sha256(FILE) }] });
    expect([held.statusCode, held.json()]).toEqual([409, { error: S.modelFull }]);
    expect((await call(w.app, w.o, "DELETE", `model-builds/${idOf(40)}`)).statusCode).toBe(204);
    expect((await build(w, doc.id)).number).toBe(42); // the 409 rolled its number back with everything else
  }, 120_000);
});

describe("sources go last", () => {
  let w: ModelWorld;
  beforeAll(async () => {
    w = await modelWorld(db, { app: { limits: { [MODEL_BUILD_PERSON_HOUR]: 10_000 } }, runtime: { limits: { sourcesKept: 3 } } });
  }, 60_000);
  afterAll(async () => {
    await w?.app.close();
  });

  it("only when every file left is protected; never the first's or the newest 3's; oldest first", async () => {
    const doc = await makeModel(w);
    const src = (i: number) => `${"x".repeat(999)}${i}`; // 1,000 bytes each
    const made: string[] = [];
    for (let i = 1; i <= 6; i++) made.push((await build(w, doc.id, { source: src(i), sourceVersion: 1 })).id);
    const [f] = await db.select({ stored: modelFiles.storedSize }).from(modelFiles).where(eq(modelFiles.buildId, made[5]));
    // The first and the newest files (2 x stored), 5 sources, a 7th file reserved. At the 7th's start the thinned files
    // go first, then build 2's source (oldest unprotected); at its ready its own source is in, so build 3's goes too.
    w.rt.limits.modelBytes = 2 * f.stored! + 5000 + FILE.length;
    const seventh = await build(w, doc.id, { source: src(7), sourceVersion: 1 });
    const source = async (id: string) => (await call(w.app, w.o, "GET", `model-builds/${id}/source`)).json() as BuildSourceView;
    expect((await source(made[1])).pruned).toBe(true); // build 2: oldest unprotected
    expect((await source(made[2])).pruned).toBe(true); // build 3
    for (const k of [0, 3, 4, 5]) expect((await source(made[k])).text, `build ${k + 1}`).toBe(src(k + 1));
    expect((await source(seventh.id)).text).toBe(src(7));
    expect((await source(made[1])).text).toBeNull();
    expect(await withBytes(doc.id)).toEqual([1, 7]); // every thinned file went before any source
  });
});

describe("the unkeep hold", () => {
  let w: ModelWorld;
  let t = Date.parse("2026-12-03T12:00:00Z");
  beforeAll(async () => {
    w = await modelWorld(db, {
      app: { clock: () => new Date(t), limits: { [MODEL_BUILD_PERSON_HOUR]: 10_000 } },
      runtime: { limits: { keepNewest: 1, keepEvery: 1000 } }, // only kept, first, newest (and held) keep bytes
    });
  }, 60_000);
  afterAll(async () => {
    await w?.app.close();
  });

  it("an unkept final keeps its STL for 24 hours: 23 h later still there, 25 h later pruned by the next build", async () => {
    const doc = await makeModel(w);
    await build(w, doc.id); // 1, the first
    const fin = await build(w, doc.id); // 2
    expect((await call(w.app, w.o, "PATCH", `model-builds/${fin.id}`, { kept: true, label: "final" })).statusCode).toBe(200);
    await build(w, doc.id); // 3
    expect((await call(w.app, w.o, "PATCH", `model-builds/${fin.id}`, { kept: false })).statusCode).toBe(200);
    t += 23 * 3600_000;
    await build(w, doc.id); // 4: build 3 is pruned, build 2 is held
    expect(await withBytes(doc.id)).toEqual([1, 2, 4]);
    t += 2 * 3600_000; // 25 h after the unkeep
    await build(w, doc.id); // 5
    expect(await withBytes(doc.id)).toEqual([1, 5]);
    // Keeping again inside the hold (a fresh model) keeps the file.
    const doc2 = await makeModel(w);
    await build(w, doc2.id);
    const b = await build(w, doc2.id);
    await call(w.app, w.o, "PATCH", `model-builds/${b.id}`, { kept: true });
    await call(w.app, w.o, "PATCH", `model-builds/${b.id}`, { kept: false });
    t += 3600_000;
    expect((await call(w.app, w.o, "PATCH", `model-builds/${b.id}`, { kept: true })).statusCode).toBe(200);
    t += 48 * 3600_000;
    await build(w, doc2.id);
    expect(await withBytes(doc2.id)).toContain(2);
  });
});
