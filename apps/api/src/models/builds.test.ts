// What: MODEL-DOCS-SPEC CAD1c part 1, models/builds.test.ts: creating a model with each lang (the starters, the
// model_docs row and the first text hash in the doc's own transaction), `lang` on another kind and a bad lang; an STL
// build through ready with the bracket's facts (the fixture's own: 3,840 triangles, 60 x 40 x 34 mm, as CAD1b found); a GLB, two files or a 3MF refused
// with CAD1's sentence; the 413 over 8 MB; a sourceVersion above the current one; a failed build; each 400 sentence;
// build numbers and the seq order with step rows between; GET /docs/:id/model (latest, final, counts, bytes);
// DocSummary.model in the room's list; the timeline's pages; GET /model-builds/:id and its source; who may build.
// Why: the intake's every rule, worded as the spec words it, through the real routes.
// How to tell it works: `npm test -w apps/api -- models/builds` (PGlite, app.inject).
// What makes it stale: part 2 (steps over REST replace the inserted step rows; budgets and buckets add refusals),
// CAD11 (the GLB view beside the STL).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  MODEL_LIMITS, MODEL_SENTENCES as S, MODEL_STARTERS, modelFileTooBig, sourceVersionRule,
  type BuildSourceView, type BuildView, type DocsPage, type ModelInfo, type PostBuildResponse, type TimelinePage,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, modelDocs, modelSteps, modelTextHashes } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { BRACKET, TRI, call, fullBuild, makeModel, modelWorld, sha256, startBuild, stl, type ModelWorld } from "../testing/models.js";
import { CANT_WORK } from "../core/access.js";
import { AGENTS_WRITE_OFF } from "../docs/service.js";

let db: Db;
let close: () => Promise<void>;
let w: ModelWorld;
beforeAll(async () => {
  ({ db, close } = await testDb());
  w = await modelWorld(db);
}, 60_000);
afterAll(async () => {
  await w?.app.close();
  await close?.();
});

const refused = (res: { statusCode: number; json: () => unknown; body: string }, status: number, error: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json()).toEqual({ error });
};
const fileOf = (bytes: Uint8Array) => ({ format: "stl", size: bytes.length, sha256: sha256(bytes) });

describe("creating a model", () => {
  it("each lang gets its starter, a model_docs row and the first text-hash row, in the doc's transaction", async () => {
    for (const lang of ["cadquery", "build123d", "openscad", "jscad", "other"] as const) {
      const doc = await makeModel(w, w.o, { lang, title: `part ${lang}` });
      expect(doc.kind).toBe("model");
      expect(doc.text).toBe(MODEL_STARTERS[lang]);
      expect(doc.version).toBe(1);
      const [row] = await db.select().from(modelDocs).where(eq(modelDocs.docId, doc.id));
      expect(row).toMatchObject({ lang, roomId: w.roomId, seq: 0, latestBuildId: null });
      const hashes = await db.select().from(modelTextHashes).where(eq(modelTextHashes.docId, doc.id));
      expect(hashes.map((h) => [h.seq, h.sha256])).toEqual([[1, sha256(new TextEncoder().encode(MODEL_STARTERS[lang]))]]);
    }
    expect(MODEL_STARTERS.cadquery).toBe('import cadquery as cq\n\nresult = cq.Workplane("XY").box(20, 20, 5)\n');
    expect(MODEL_STARTERS.other).toBe("");
  });

  it("a text given is kept as sent; the agent creates one too", async () => {
    const doc = await makeModel(w, { key: w.key }, { text: "cube([1, 2, 3]);\r\n", lang: "openscad" });
    expect(doc.text).toBe("cube([1, 2, 3]);\r\n");
    expect(doc.createdBy.type).toBe("agent");
  });

  it("lang: a bad one, a missing one, `assembly` (CAD4) are 400 with the list; on another kind 400", async () => {
    for (const lang of ["python", "assembly", 7, undefined]) {
      const res = await call(w.app, w.o, "POST", `rooms/${w.roomId}/docs`, { kind: "model", title: "x", ...(lang !== undefined ? { lang } : {}) });
      refused(res, 400, S.langRule);
    }
    refused(await call(w.app, w.o, "POST", `rooms/${w.roomId}/docs`, { kind: "markdown", title: "m", lang: "cadquery" }), 400, S.langOnlyModels);
    const plain = await call(w.app, w.o, "POST", `rooms/${w.roomId}/docs`, { kind: "markdown", title: "m" });
    expect(plain.statusCode).toBe(201);
    expect(await db.select().from(modelDocs).where(eq(modelDocs.docId, plain.json().id))).toEqual([]);
    expect(await db.select().from(modelTextHashes).where(eq(modelTextHashes.docId, plain.json().id))).toEqual([]);
  });
});

describe("a build through ready", () => {
  it("the bracket: 201 uploading (its maker sees it, nobody else), then the PUT makes it ready with the file's own facts", async () => {
    const doc = await makeModel(w);
    const started = await startBuild(w, w.o, doc, BRACKET, { note: "first cut", params: { width: 60, hole: "M3", chamfer: true } });
    expect(started.uploads).toEqual([{ format: "stl", path: `/api/v1/model-builds/${started.build.id}/files/stl` }]);
    expect(started.build).toMatchObject({ number: 1, seq: 1, state: "uploading", files: [], sourceState: "current", sourceVersion: 1, sourceInDoc: true });
    // Only the maker sees an uploading build; it is in no list.
    expect((await call(w.app, w.o, "GET", `model-builds/${started.build.id}`)).statusCode).toBe(200);
    refused(await call(w.app, w.m, "GET", `model-builds/${started.build.id}`), 404, S.buildNotFound);
    expect(((await call(w.app, w.m, "GET", `docs/${doc.id}/timeline`)).json() as TimelinePage).items).toEqual([]);

    const put = await call(w.app, w.o, "GET", `docs/${doc.id}/model`);
    expect((put.json() as ModelInfo).latest).toBeUndefined();
    const res = await w.app.inject({
      method: "PUT", url: started.uploads[0].path, cookies: { commons_session: w.o.sid },
      headers: { "x-commons": "1", "content-type": "application/octet-stream" }, payload: Buffer.from(BRACKET),
    });
    expect(res.statusCode, res.body).toBe(200);
    const out = res.json() as { format: string; state: string; build: BuildView };
    expect(out.format).toBe("stl");
    expect(out.state).toBe("ready");
    const b = out.build as BuildView & { triangles: number; size: { x: number; y: number; z: number } };
    expect(b.state).toBe("ready");
    // CAD1b found the committed fixture holds 3,840 triangles and is 34 mm tall (the spec says 3,841 and 32): its file wins.
    expect(b.triangles).toBe(3840);
    expect(b.size.x).toBeCloseTo(60, 3);
    expect(b.size.y).toBeCloseTo(40, 3);
    expect(b.size.z).toBeCloseTo(34, 3);
    expect(b).toMatchObject({ note: "first cut", params: { width: 60, hole: "M3", chamfer: true }, files: [{ format: "stl", view: true, size: BRACKET.length, state: "ready" }] });
    expect(b.readyAt).toBeTruthy();

    // ModelInfo: latest and final are this build; counts and bytes from rows.
    const info = (await call(w.app, w.m, "GET", `docs/${doc.id}/model`)).json() as ModelInfo;
    expect(info).toMatchObject({ docId: doc.id, lang: "cadquery", version: 1, counts: { builds: 1, ready: 1, failed: 0, kept: 0 } });
    expect(info.sourceSha256).toBe(sha256(new TextEncoder().encode(MODEL_STARTERS.cadquery)));
    expect(info.latest?.id).toBe(b.id);
    expect(info.final?.id).toBe(b.id);
    expect(info.bytes.max).toBe(MODEL_LIMITS.modelBytes);
    expect(info.bytes.used).toBeGreaterThan(MODEL_STARTERS.cadquery.length);
    expect(info.bytes.used).toBeLessThan(BRACKET.length); // stored gzipped

    // The room's list: `MODEL · build 1 · …` from rows.
    const list = (await w.o.req("GET", `rooms/${w.roomId}/docs?kind=model`)).json() as DocsPage;
    expect(list.docs.find((d) => d.id === doc.id)?.model).toEqual({ lang: "cadquery", latestNumber: 1, latestAt: b.readyAt });
    // The audit has ids only.
    const rows = await db.select().from(auditLog).where(eq(auditLog.target, `model_build:${b.id}`));
    expect(rows.map((r) => r.action).sort()).toEqual(["model.build.ready", "model.build.start"]);
  });

  it("the agent builds; with the doc's agentsWrite off it is D1b's 403; a guest is CANT_WORK; source null is `none`", async () => {
    const doc = await makeModel(w);
    const { put } = await fullBuild(w, { key: w.key }, doc, TRI, { source: null });
    expect(put.build).toMatchObject({ state: "ready", sourceState: "none", by: { type: "agent" } });
    expect(put.build).not.toHaveProperty("sourceVersion");
    expect(put.build).not.toHaveProperty("sourceInDoc");
    refused(await call(w.app, { key: w.key }, "GET", `model-builds/${put.build!.id}/source`), 404, S.buildNotFound);
    expect((await w.o.req("PATCH", `docs/${doc.id}`, { agentsWrite: false })).statusCode).toBe(200);
    refused(await call(w.app, { key: w.key }, "POST", `docs/${doc.id}/builds`, { source: null, files: [fileOf(TRI)] }), 403, AGENTS_WRITE_OFF);
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.m.id}`, { role: "guest" })).statusCode).toBe(200);
    try {
      refused(await call(w.app, w.m, "POST", `docs/${doc.id}/builds`, { source: null, files: [fileOf(TRI)] }), 403, CANT_WORK);
      // The guest still reads.
      expect((await call(w.app, w.m, "GET", `docs/${doc.id}/model`)).statusCode).toBe(200);
    } finally {
      await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.m.id}`, { role: "member" });
    }
  });

  it("not a model: 400 on every model door; an unknown doc 404", async () => {
    const md = await call(w.app, w.o, "POST", `rooms/${w.roomId}/docs`, { kind: "markdown", title: "notes" });
    const id = md.json().id as string;
    refused(await call(w.app, w.o, "GET", `docs/${id}/model`), 400, S.notAModel);
    refused(await call(w.app, w.o, "GET", `docs/${id}/timeline`), 400, S.notAModel);
    refused(await call(w.app, w.o, "POST", `docs/${id}/builds`, { source: null, files: [fileOf(TRI)] }), 400, S.notAModel);
    refused(await call(w.app, w.o, "GET", "docs/00000000-0000-4000-8000-000000000000/model"), 404, S.docNotFound);
  });
});

describe("the request's own rules", () => {
  let docId: string;
  beforeAll(async () => {
    docId = (await makeModel(w)).id;
  });
  const post = (body: Record<string, unknown>) => call(w.app, w.o, "POST", `docs/${docId}/builds`, { source: null, files: [fileOf(TRI)], ...body });

  it("a GLB, two files, a 3MF, a STEP, no files, a junk entry: `Send one binary STL per build for now`", async () => {
    for (const files of [
      [{ format: "glb", size: 10, sha256: sha256(TRI) }],
      [fileOf(TRI), fileOf(TRI)],
      [{ ...fileOf(TRI), format: "3mf" }],
      [{ ...fileOf(TRI), format: "step" }],
      [],
      [{ ...fileOf(TRI), view: false }],
      [{ ...fileOf(TRI), path: "C:/Users/me/part.stl" }],
      [{ ...fileOf(TRI), size: 0 }],
      [{ ...fileOf(TRI), size: 1.5 }],
      "stl",
    ]) refused(await post({ files }), 400, S.oneStl);
    refused(await call(w.app, w.o, "POST", `docs/${docId}/builds`, { source: null }), 400, S.oneStl);
    // No `source` key at all (or not a string): its own sentence, after the doc was found.
    refused(await call(w.app, w.o, "POST", `docs/${docId}/builds`, { files: [fileOf(TRI)] }), 400, S.sourceRule);
    refused(await post({ source: 5 }), 400, S.sourceRule);
    refused(await call(w.app, w.o, "POST", `docs/${docId}/builds`, { source: null, files: [fileOf(TRI)], extra: 1 }), 400, "Unknown field: extra");
  });

  it("over 8 MB: 413 with the size; a sha256 that isn't 64 hex: 400", async () => {
    const size = MODEL_LIMITS.fileBytes + 1;
    refused(await post({ files: [{ format: "stl", size, sha256: sha256(TRI) }] }), 413, modelFileTooBig(size));
    expect(modelFileTooBig(9 * 1024 * 1024)).toBe("Model files can be up to 8 MB each; this one is 9 MB. Export at a coarser tolerance.");
    refused(await post({ files: [{ format: "stl", size: 134, sha256: "abc" }] }), 400, S.sha256Rule);
  });

  it("sourceVersion: required with a source, 1 to the doc's version (a stale one above it is 400)", async () => {
    refused(await post({ source: "x" }), 400, sourceVersionRule(1));
    refused(await post({ source: "x", sourceVersion: 2 }), 400, sourceVersionRule(1));
    refused(await post({ source: "x", sourceVersion: 0 }), 400, sourceVersionRule(1));
    refused(await post({ source: "x", sourceVersion: "1" }), 400, sourceVersionRule(1));
  });

  it("source: an agent key is refused with its own sentence; over 200,000 characters is the doc cap", async () => {
    refused(await post({ source: `key = "cmn_0123456789ab_${"A".repeat(43)}"`, sourceVersion: 1 }), 400, S.sourceKey);
    const long = await post({ source: "x".repeat(MODEL_LIMITS.sourceChars + 1), sourceVersion: 1 });
    expect(long.statusCode).toBe(400);
    expect(long.json().error).toBe("A doc holds at most 200,000 characters");
  });

  it("note, error and params: each 400 sentence", async () => {
    for (const note of ["two\nlines", "x".repeat(281), 5]) refused(await post({ note }), 400, S.noteRule);
    for (const error of ["x".repeat(2001), "", 3]) refused(await post({ error, files: undefined }), 400, S.errorRule);
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`p${i}`, i]));
    for (const params of [many, { "1x": 1 }, { a: null }, { a: [1] }, { a: "x".repeat(201) }, { a: { b: 1 } }, [1], "p"]) {
      refused(await post({ params }), 400, S.paramsRule);
    }
    expect((await post({ params: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`p${i}`, i % 2 ? "s" : i])) })).statusCode).toBe(201);
  });

  it("a failed build: `failed` at once with its error, no uploads; with files it is 400", async () => {
    refused(await post({ error: "cadquery: fillet failed" }), 400, S.failedNoFiles);
    const res = await call(w.app, w.o, "POST", `docs/${docId}/builds`, { source: null, error: "cadquery: fillet failed", note: "tried 2 mm" });
    expect(res.statusCode).toBe(201);
    const out = res.json() as PostBuildResponse;
    expect(out.uploads).toEqual([]);
    expect(out.build).toMatchObject({ state: "failed", error: "cadquery: fillet failed", note: "tried 2 mm", files: [] });
    // Everyone sees a failed build.
    expect((await call(w.app, w.m, "GET", `model-builds/${out.build.id}`)).statusCode).toBe(200);
    const info = (await call(w.app, w.m, "GET", `docs/${docId}/model`)).json() as ModelInfo;
    expect(info.counts.failed).toBeGreaterThanOrEqual(1);
  });
});

describe("numbers, seq and the timeline", () => {
  it("builds number 1, 2, 3 by model; steps take seqs from the same counter; the timeline is newest first and pages", async () => {
    const doc = await makeModel(w);
    const a = await fullBuild(w, w.o, doc);
    // A step between (part 2 posts steps over REST; here the row is put in as POST /docs/:id/steps will write it).
    const [{ seq }] = await db.update(modelDocs).set({ seq: 2 }).where(eq(modelDocs.docId, doc.id)).returning({ seq: modelDocs.seq });
    await db.insert(modelSteps).values({ docId: doc.id, roomId: w.roomId, seq, byType: "user", byId: w.o.id, text: "added the holes", createdAt: new Date() });
    const b = await fullBuild(w, { key: w.key }, doc);
    const failed = (await call(w.app, w.m, "POST", `docs/${doc.id}/builds`, { source: null, error: "boom" })).json() as PostBuildResponse;
    const uploading = await startBuild(w, w.o, doc, TRI); // never in the timeline
    expect([a.started.build.number, b.started.build.number, failed.build.number, uploading.build.number]).toEqual([1, 2, 3, 4]);
    expect([a.started.build.seq, b.started.build.seq, failed.build.seq, uploading.build.seq]).toEqual([1, 3, 4, 5]);

    const all = (await call(w.app, w.m, "GET", `docs/${doc.id}/timeline`)).json() as TimelinePage;
    expect(all.items.map((i) => (i.type === "build" ? `b${i.build.number}` : `s:${i.step.text}`))).toEqual(["b3", "b2", "s:added the holes", "b1"]);
    expect(all.nextBefore).toBeUndefined();
    const step = all.items[2];
    expect(step.type === "step" && step.step).toMatchObject({ seq: 2, by: { type: "user", id: w.o.id } });

    const p1 = (await call(w.app, w.m, "GET", `docs/${doc.id}/timeline?limit=2`)).json() as TimelinePage;
    expect(p1.items.map((i) => i.type === "build" ? i.build.seq : i.step.seq)).toEqual([4, 3]);
    expect(p1.nextBefore).toBe(3);
    const p2 = (await call(w.app, w.m, "GET", `docs/${doc.id}/timeline?limit=2&before=3`)).json() as TimelinePage;
    expect(p2.items.map((i) => i.type === "build" ? i.build.seq : i.step.seq)).toEqual([2, 1]);
    expect(p2.nextBefore).toBeUndefined();
    for (const before of ["x", "-1", "1.5", ""]) {
      const res = await call(w.app, w.m, "GET", `docs/${doc.id}/timeline?before=${before}`);
      if (before === "") continue; // an empty value is "no before" to the query parser
      refused(res, 400, S.beforeWhole);
    }
    expect((await call(w.app, w.m, "GET", `docs/${doc.id}/timeline?limit=101`)).statusCode).toBe(400);

    // latest stays the newest ready build when an older upload finishes after it.
    const older = await startBuild(w, w.o, doc, TRI);
    await fullBuild(w, w.o, doc);
    expect((await call(w.app, w.o, "PUT", `model-builds/${older.build.id}/files/stl`, undefined)).statusCode).toBe(415);
    const latestBefore = ((await call(w.app, w.o, "GET", `docs/${doc.id}/model`)).json() as ModelInfo).latest!.number;
    const { putFile } = await import("../testing/models.js");
    expect((await putFile(w.app, w.o, older.build.id, TRI)).statusCode).toBe(200);
    expect(((await call(w.app, w.o, "GET", `docs/${doc.id}/model`)).json() as ModelInfo).latest!.number).toBe(latestBefore);
  });

  it("GET /model-builds/:id/source: the exact text, its hash, version and state", async () => {
    const doc = await makeModel(w, w.o, { text: "result = 1\r\n" });
    const { put } = await fullBuild(w, w.o, doc);
    const src = (await call(w.app, w.m, "GET", `model-builds/${put.build!.id}/source`)).json() as BuildSourceView;
    expect(src).toEqual({ text: "result = 1\r\n", sha256: sha256(new TextEncoder().encode("result = 1\r\n")), sourceVersion: 1, sourceState: "current", sourceInDoc: true });
  });

  it("a mesh hand-made outside any text: the stl helper's file walks too", async () => {
    const doc = await makeModel(w);
    const cube = stl([[0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 0, 5, 1, 0, 5, 0, 1, 5]]);
    const { put } = await fullBuild(w, w.o, doc, cube, { source: null });
    expect(put.build).toMatchObject({ triangles: 2, size: { x: 1, y: 1, z: 5 } });
  });
});
