// What: draft.ts: the stored shape and its 7-day text rule, the 300 ms text write and the at-once id writes, `discarded`
// (on disk before the tile goes, kept through a send, gone only when the DELETE is answered), the load rule (READY tiles
// only from this draft's own ids; another device's finished file is the from-earlier line and never a tile; this
// draft's unfinished upload is "closed"), attachableIds, and sign-out.
// Why: the attack list's "a picture taken out of the tray coming back" is closed here and in upload-queue.ts.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the draft's shape changing.
import { describe, expect, it } from "vitest";
import type { LiveFileView, MyUploads, UploadView } from "@commons/shared";
import { attachableIds, createDraftBook, parseDraft, pictureDraftKey, reconcile, type DraftStorage } from "./draft";

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
}
function timers() {
  const q: { fn: () => void; at: number }[] = [];
  let t = 0;
  return {
    setTimer: (fn: () => void, ms: number) => { const h = { fn, at: t + ms }; q.push(h); return h; },
    clearTimer: (h: unknown) => { const i = q.indexOf(h as never); if (i >= 0) q.splice(i, 1); },
    advance(ms: number) { t += ms; for (const h of q.filter((x) => x.at <= t)) { q.splice(q.indexOf(h), 1); h.fn(); } },
  };
}
const NOW = Date.UTC(2026, 11, 3, 20, 0);
const file = (id: string, expiresIn = 3_600_000): LiveFileView =>
  ({ id, roomId: "r1", kind: "image", size: 10, uploader: { type: "user", id: "u1" }, createdAt: "", pending: true, expiresAt: new Date(NOW + expiresIn).toISOString() });
const upload = (id: string): UploadView => ({ id, roomId: "r1", size: 10, received: 3, maxPiece: 524288, expiresAt: "", state: "uploading" });

describe("draft: the stored shape", () => {
  it("text older than 7 days is dropped, the ids are kept; junk reads as empty", () => {
    const old = JSON.stringify({ text: "hello", picked: [1], replyTo: "m1", uploads: ["a"], discarded: ["b"], savedAt: NOW - 8 * 86_400_000 });
    expect(parseDraft(old, NOW)).toEqual({ text: "", picked: [], uploads: ["a"], discarded: ["b"], savedAt: NOW - 8 * 86_400_000 });
    const fresh = JSON.stringify({ text: "hello", picked: [1], replyTo: "m1", uploads: ["a", "a", 3], discarded: [], savedAt: NOW - 86_400_000 });
    expect(parseDraft(fresh, NOW)).toMatchObject({ text: "hello", replyTo: "m1", uploads: ["a"] });
    expect(parseDraft("{nope", NOW).text).toBe("");
    expect(parseDraft(JSON.stringify({ uploads: ["a"], discarded: ["a"] }), NOW).uploads).toEqual([]); // discarded wins
  });
  it("the key is commons.draft.<userId>.<roomId>", () => {
    expect(pictureDraftKey("u1", "r1")).toBe("commons.draft.u1.r1");
  });
});

describe("draft: the book", () => {
  it("text is written 300 ms after the last change, or at once on flush", () => {
    const store = memoryStorage(); const t = timers();
    const book = createDraftBook({ store, userId: "u1", now: () => NOW, ...t });
    book.setText("r1", { text: "h", picked: [] });
    t.advance(200);
    book.setText("r1", { text: "hi", picked: [] });
    t.advance(299);
    expect(store.map.size).toBe(0);
    t.advance(1);
    expect(JSON.parse(store.map.get("commons.draft.u1.r1")!).text).toBe("hi");
    book.setText("r1", { text: "hi there", picked: [], replyTo: "m9" });
    book.flush();
    expect(JSON.parse(store.map.get("commons.draft.u1.r1")!)).toMatchObject({ text: "hi there", replyTo: "m9" });
  });
  it("an X puts the id in `discarded` on disk at once, before anything else happens", () => {
    const store = memoryStorage();
    const book = createDraftBook({ store, userId: "u1", now: () => NOW, ...timers() });
    book.addUpload("r1", "f1");
    book.addUpload("r1", "f2");
    expect(JSON.parse(store.map.get("commons.draft.u1.r1")!).uploads).toEqual(["f1", "f2"]);
    book.discard("r1", "f1");
    const onDisk = JSON.parse(store.map.get("commons.draft.u1.r1")!);
    expect(onDisk.uploads).toEqual(["f2"]);
    expect(onDisk.discarded).toEqual(["f1"]);
    // A second book (a reload) sees it.
    const again = createDraftBook({ store, userId: "u1", now: () => NOW });
    expect(again.allDiscarded()).toEqual([{ roomId: "r1", id: "f1" }]);
    again.forgetDiscarded("r1", "f1");
    expect(JSON.parse(store.map.get("commons.draft.u1.r1")!).discarded).toEqual([]);
  });
  it("send clears the text and uploads but keeps the discarded ids until their DELETE is answered", () => {
    const store = memoryStorage();
    const book = createDraftBook({ store, userId: "u1", now: () => NOW, ...timers() });
    book.setText("r1", { text: "look", picked: [] });
    book.addUpload("r1", "f1"); book.addUpload("r1", "f2"); book.discard("r1", "f2");
    book.sent("r1");
    expect(book.get("r1")).toMatchObject({ text: "", uploads: [], discarded: ["f2"] });
    book.forgetDiscarded("r1", "f2");
    expect(store.map.has("commons.draft.u1.r1")).toBe(false); // an empty draft leaves no key
  });
  it("sign-out forgets every draft on the device, and a pending text write never lands", () => {
    const store = memoryStorage(); const t = timers();
    store.setItem("commons.draft.u2.r9", "{}");
    store.setItem("other", "x");
    const book = createDraftBook({ store, userId: "u1", now: () => NOW, ...t });
    book.addUpload("r1", "f1");
    book.setText("r1", { text: "secret", picked: [] });
    book.forgetAll();
    t.advance(1000);
    expect([...store.map.keys()]).toEqual(["other"]);
  });
});

describe("draft: the load rule", () => {
  const mine = (files: LiveFileView[], uploads: UploadView[] = []): MyUploads => ({ files, uploads });
  it("READY tiles come only from this draft's ids, in its order; a discarded id never shows", () => {
    const d = { ...parseDraft(null, NOW), uploads: ["f2", "f1"], discarded: ["f3"] };
    const r = reconcile(d, mine([file("f1"), file("f2"), file("f3")]), NOW);
    expect(r.ready.map((f) => f.id)).toEqual(["f2", "f1"]);
    expect(r.fromEarlier).toEqual([]);
  });
  it("a second device's pending file never enters the tray: it is the from-earlier line", () => {
    const d = { ...parseDraft(null, NOW), uploads: ["f1"] };
    const r = reconcile(d, mine([file("f1"), file("other-device")], [upload("other-in-flight")]), NOW);
    expect(r.ready.map((f) => f.id)).toEqual(["f1"]);
    expect(r.fromEarlier.map((f) => f.id)).toEqual(["other-device"]);
    expect(r.closed).toEqual([]); // another device's unfinished upload is left alone
  });
  it("this draft's unfinished upload was in flight when the page closed; vanished and expired ids are gone", () => {
    const d = { ...parseDraft(null, NOW), uploads: ["f1", "f2", "f3"] };
    const r = reconcile(d, mine([file("f3", -1)], [upload("f1")]), NOW);
    expect(r).toEqual({ ready: [], closed: ["f1"], fromEarlier: [], gone: ["f2", "f3"] });
  });
  it("attachableIds: READY, named, not discarded, in tray order", () => {
    const d = { ...parseDraft(null, NOW), uploads: ["a", "b", "c"], discarded: ["d"] };
    expect(attachableIds(d, ["c", "a", "d"])).toEqual(["a", "c"]);
  });
});
