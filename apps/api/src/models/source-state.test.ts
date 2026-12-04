// What: MODEL-DOCS-SPEC rule 4 and CAD1c "The text-hash record", models/source-state.test.ts: every PUT on a model doc
// writes one model_text_hashes row in the store's transaction and a markdown doc writes none; a text change over D2's
// path (the store's applyUpdate) records too; the 501st write drops the oldest row; the race the badge is for (an agent
// reads v5, another writes v6, the first posts v5's exact text: `based_on` 5 with sourceInDoc true and textChangedAt set,
// never "isn't in the doc"); a text never in the doc: sourceInDoc false at the sent version; the same text with CRLF
// instead of LF hashes differently (the exact-bytes rule); a named version that disagrees with the hash's row gives the
// row's version; GET /docs/:id/model reads the hash without loading the doc into the store.
// Why: the badge is computed from rows, never claimed by the maker; D1a folds old updates away, so these rows are the
// only record of which texts a model has had.
// How to tell it works: `npm test -w apps/api -- models/source-state` (PGlite, app.inject, the app's own DocStore).
// What makes it stale: D4a's edits and D4b's tools (they write through the same store hook), a change to the hash rule.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import * as Y from "yjs";
import { MODEL_LIMITS, type BuildView, type Doc, type ModelInfo } from "@commons/shared";
import type { Db } from "../db/index.js";
import { modelTextHashes } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { call, fullBuild, makeModel, modelWorld, sha256, type ModelWorld } from "../testing/models.js";
import { DocStore } from "../docs/store.js";
import { textSha256 } from "./text-hashes.js";

let db: Db;
let close: () => Promise<void>;
let w: ModelWorld;
let store: DocStore;
beforeAll(async () => {
  ({ db, close } = await testDb());
  store = new DocStore({ db });
  w = await modelWorld(db, { app: { docStore: store } });
}, 60_000);
afterAll(async () => {
  await w?.app.close();
  await close?.();
});

const hashes = (docId: string) =>
  db.select({ seq: modelTextHashes.seq, sha256: modelTextHashes.sha256 }).from(modelTextHashes)
    .where(eq(modelTextHashes.docId, docId)).orderBy(asc(modelTextHashes.seq));
const put = async (who: Parameters<typeof call>[1], docId: string, text: string, baseVersion: number) => {
  const res = await call(w.app, who, "PUT", `docs/${docId}/text`, { text, baseVersion });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Doc;
};

describe("the record", () => {
  it("one row per stored change of a model's text (the same text writes nothing); a markdown doc writes none", async () => {
    const doc = await makeModel(w);
    await put(w.o, doc.id, "a = 1\n", 1);
    await put(w.o, doc.id, "a = 1\n", 2); // the same text: no version, no row
    await put({ key: w.key }, doc.id, "a = 2\n", 2);
    expect(await hashes(doc.id)).toEqual([
      { seq: 1, sha256: textSha256(doc.text) },
      { seq: 2, sha256: textSha256("a = 1\n") },
      { seq: 3, sha256: textSha256("a = 2\n") },
    ]);
    const md = (await call(w.app, w.o, "POST", `rooms/${w.roomId}/docs`, { kind: "markdown", title: "notes" })).json() as Doc;
    await put(w.o, md.id, "# hi\n", 1);
    expect(await hashes(md.id)).toEqual([]);
  });

  it("a live change (the store's applyUpdate, D2's path) records too", async () => {
    const doc = await makeModel(w, w.o, { text: "x = 1\n" });
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, (await store.encodeState(doc.id)).update);
    const before = Y.encodeStateVector(ydoc);
    ydoc.getText("content").insert(0, "# note\n");
    const out = await store.applyUpdate(doc.id, { type: "user", id: w.o.id }, Y.encodeStateAsUpdate(ydoc, before));
    expect(out.changed).toBe(true);
    expect((await hashes(doc.id)).at(-1)).toEqual({ seq: 2, sha256: textSha256("# note\nx = 1\n") });
  });

  it("the 501st write drops the oldest row: the newest 500 are kept", async () => {
    const doc = await makeModel(w, w.o, { text: "v1" });
    const by = { type: "user" as const, id: w.o.id };
    for (let v = 2; v <= MODEL_LIMITS.textHashesKept + 1; v++) await store.replaceText(doc.id, by, `v${v}`);
    const rows = await hashes(doc.id);
    expect(rows.length).toBe(MODEL_LIMITS.textHashesKept);
    expect(rows[0]).toEqual({ seq: 2, sha256: textSha256("v2") });
    expect(rows.at(-1)).toEqual({ seq: 501, sha256: textSha256("v501") });
  }, 120_000);
});

describe("the badge, computed", () => {
  it("the race: an agent reads v5, someone writes v6, the agent posts v5's exact text: based_on 5, in the doc, never 'isn't'", async () => {
    const doc = await makeModel(w, w.o, { text: "v1\n" });
    for (let v = 2; v <= 5; v++) await put(w.o, doc.id, `v${v}\n`, v - 1);
    const read = (await call(w.app, { key: w.key }, "GET", `docs/${doc.id}`)).json() as Doc;
    expect(read.version).toBe(5);
    const v6 = await put(w.m, doc.id, "v6\n", 5);
    const { put: out } = await fullBuild(w, { key: w.key }, doc, undefined, { source: read.text, sourceVersion: read.version });
    const b = out.build as BuildView & { sourceState: string; sourceVersion: number; sourceInDoc: boolean; textChangedAt?: string };
    expect(b).toMatchObject({ sourceState: "based_on", sourceVersion: 5, sourceInDoc: true });
    expect(b.textChangedAt).toBe(v6.updatedAt);
    // A build of v6's text is `current`; once the text moves on, its textChangedAt appears (the badge's "behind").
    const { put: cur } = await fullBuild(w, w.o, doc, undefined, { source: "v6\n", sourceVersion: 6 });
    expect(cur.build).toMatchObject({ sourceState: "current", sourceVersion: 6, sourceInDoc: true });
    expect(cur.build).not.toHaveProperty("textChangedAt");
    const v7 = await put(w.o, doc.id, "v7\n", 6);
    const later = (await call(w.app, w.m, "GET", `model-builds/${cur.build!.id}`)).json() as BuildView & { textChangedAt?: string };
    expect(later.textChangedAt).toBe(v7.updatedAt);
    // ModelInfo's hash is the newest text's.
    expect(((await call(w.app, w.m, "GET", `docs/${doc.id}/model`)).json() as ModelInfo).sourceSha256).toBe(textSha256("v7\n"));
  });

  it("a text never in the doc: based_on the sent version, sourceInDoc false (`Made from text that isn't in the doc`)", async () => {
    const doc = await makeModel(w, w.o, { text: "a\n" });
    await put(w.o, doc.id, "b\n", 1);
    const { put: out } = await fullBuild(w, w.o, doc, undefined, { source: "never typed\n", sourceVersion: 1 });
    expect(out.build).toMatchObject({ sourceState: "based_on", sourceVersion: 1, sourceInDoc: false });
    expect(out.build).not.toHaveProperty("textChangedAt");
  });

  it("CRLF instead of LF is another text (no folding on the server)", async () => {
    const doc = await makeModel(w, w.o, { text: "a = 1\nb = 2\n" });
    expect(textSha256("a = 1\r\nb = 2\r\n")).not.toBe(textSha256("a = 1\nb = 2\n"));
    const { put: out } = await fullBuild(w, w.o, doc, undefined, { source: "a = 1\r\nb = 2\r\n", sourceVersion: 1 });
    expect(out.build).toMatchObject({ sourceState: "based_on", sourceInDoc: false });
    expect((out.build as { sourceSha256: string }).sourceSha256).toBe(sha256(new TextEncoder().encode("a = 1\r\nb = 2\r\n")));
  });

  it("a named version that disagrees with the hash's row: the row's version wins (the named one is a hint)", async () => {
    const doc = await makeModel(w, w.o, { text: "one\n" });
    await put(w.o, doc.id, "two\n", 1);
    await put(w.o, doc.id, "three\n", 2);
    const { put: older } = await fullBuild(w, w.o, doc, undefined, { source: "one\n", sourceVersion: 3 });
    expect(older.build).toMatchObject({ sourceState: "based_on", sourceVersion: 1, sourceInDoc: true });
    const { put: newest } = await fullBuild(w, w.o, doc, undefined, { source: "three\n", sourceVersion: 1 });
    expect(newest.build).toMatchObject({ sourceState: "current", sourceVersion: 3 });
  });

  it("GET /docs/:id/model reads the newest hash from the table: the doc is never loaded into the store", async () => {
    const doc = await makeModel(w, w.o, { text: "fresh\n" });
    await store.forget(doc.id);
    expect(store.isLoaded(doc.id)).toBe(false);
    const info = (await call(w.app, w.m, "GET", `docs/${doc.id}/model`)).json() as ModelInfo;
    expect(info.sourceSha256).toBe(textSha256("fresh\n"));
    expect(info.version).toBe(1);
    expect(store.isLoaded(doc.id)).toBe(false);
    // The timeline and a build's views don't load it either.
    await call(w.app, w.m, "GET", `docs/${doc.id}/timeline`);
    expect(store.isLoaded(doc.id)).toBe(false);
  });
});
