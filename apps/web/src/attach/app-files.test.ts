// What: attach/app-files.ts, the composer's pictures for one signed-in person: the browser's events reach the queue and
// the draft (online and back-to-front wake, hidden and pagehide flush), one per person (a second person ends the
// first's), sign-out cancels the uploads and forgets the drafts (and waits no longer than it said), a config that fails
// reads as off and is asked again; plus the upload queue's part-2 calls (sent with the message's ids, cancelAll's
// promise) and the mock keeping my unattached files across a reload.
// Why: UPLOADS-SPEC F1f part 1 left "hooking wake() to the browser's online and visibility events, and flush() to
// pagehide" for part 2; these are those hooks.
// How to tell it works: `npm test -w apps/web`. What makes it stale: app-files.ts's events or sign-out changing.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FilesConfig } from "@commons/shared";
import { mockFiles, MOCK_FILES_STORE } from "../api/mock-files";
import { createAppFiles, appFilesFor, currentAppFiles, endAppFiles, onAppFilesChange, type AppFilesApi, type AppFilesWindow } from "./app-files";
import { pictureDraftKey, type DraftStorage } from "./draft";
import { createUploadQueue } from "./upload-queue";
import { createDraftBook } from "./draft";
import { blobOf, pngBytes } from "./test-images";
import type { Prepared } from "./prepare-image";

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); },
    key: (i) => [...map.keys()][i] ?? null, get length() { return map.size; },
  };
}

function fakeWindow() {
  const handlers = new Map<string, Set<() => void>>();
  let visible = true;
  const target = {
    addEventListener: (t: string, fn: () => void) => { if (!handlers.has(t)) handlers.set(t, new Set()); handlers.get(t)!.add(fn); },
    removeEventListener: (t: string, fn: () => void) => { handlers.get(t)?.delete(fn); },
  };
  const win: AppFilesWindow = { ...target, visible: () => visible, doc: target };
  return {
    win,
    fire(t: string) { for (const fn of [...(handlers.get(t) ?? [])]) fn(); },
    setVisible(v: boolean) { visible = v; },
    count: () => [...handlers.values()].reduce((a, s) => a + s.size, 0),
  };
}

function fakeApi(config: () => Promise<FilesConfig> = async () => ({ enabled: true })) {
  const calls: string[] = [];
  const rec = (name: string) => (...a: unknown[]) => { calls.push(`${name} ${String(a[0] ?? "")}`); return Promise.resolve(undefined as never); };
  const api = {
    filesConfig: vi.fn(config), startUpload: rec("start"), putUploadPiece: rec("piece"), putUploadThumb: rec("thumb"), completeUpload: rec("complete"),
    getUpload: rec("get"), cancelUpload: rec("cancel"), myUploads: async () => ({ files: [], uploads: [] }), roomFileUsage: rec("usage"),
  } as unknown as AppFilesApi;
  return { api, calls };
}

afterEach(async () => { vi.useRealTimers(); await endAppFiles(0); });

describe("app-files: the browser's events", () => {
  it("online and the tab coming back wake the queue; hidden and pagehide write the draft at once", () => {
    const w = fakeWindow();
    const store = memoryStorage();
    const { api } = fakeApi();
    const f = createAppFiles({ api, userId: "u1", store, win: w.win, prepare: async () => ({ ok: false, sentence: "x" }) });
    const wake = vi.spyOn(f.queue, "wake");
    w.fire("online");
    expect(wake).toHaveBeenCalledTimes(1);
    w.setVisible(true); w.fire("visibilitychange");
    expect(wake).toHaveBeenCalledTimes(2);

    // A change is written 300 ms later; hidden writes it now, and so does pagehide.
    f.book.setText("r1", { text: "half a thought", picked: [] });
    expect(store.map.get(pictureDraftKey("u1", "r1"))).toBeUndefined();
    w.setVisible(false); w.fire("visibilitychange");
    expect(JSON.parse(store.map.get(pictureDraftKey("u1", "r1"))!).text).toBe("half a thought");
    expect(wake).toHaveBeenCalledTimes(2); // hidden does not wake

    f.book.setText("r1", { text: "the whole thought", picked: [] });
    w.fire("pagehide");
    expect(JSON.parse(store.map.get(pictureDraftKey("u1", "r1"))!).text).toBe("the whole thought");
  });

  it("end() stops listening, cancels every upload and forgets every draft on this device", async () => {
    const w = fakeWindow();
    const store = memoryStorage();
    store.setItem(pictureDraftKey("someone-else", "r9"), JSON.stringify({ text: "left behind", savedAt: Date.now() }));
    const { api } = fakeApi();
    const f = createAppFiles({ api, userId: "u1", store, win: w.win });
    expect(w.count()).toBe(3);
    f.book.addUpload("r1", "f1");
    const cancelAll = vi.spyOn(f.queue, "cancelAll");
    await f.end();
    expect(cancelAll).toHaveBeenCalledTimes(1);
    expect(w.count()).toBe(0);
    expect(store.map.size).toBe(0);
    await f.end(); // twice is fine
    expect(cancelAll).toHaveBeenCalledTimes(1);
  });

  it("the DELETEs this device still owes go out when it is made (an X offline, then a reload)", () => {
    const store = memoryStorage();
    store.setItem(pictureDraftKey("u1", "r1"), JSON.stringify({ text: "", uploads: [], discarded: ["f-gone"], savedAt: Date.now() }));
    const { api, calls } = fakeApi();
    createAppFiles({ api, userId: "u1", store });
    expect(calls).toContain("cancel f-gone");
  });
});

describe("app-files: the config", () => {
  it("is asked once; until it answers files are off (no + yet); enabled: false stays off", async () => {
    const { api } = fakeApi(async () => ({ enabled: false }));
    const f = createAppFiles({ api, userId: "u1" });
    expect(f.enabled()).toBe(false);
    expect(f.config()).toBeUndefined();
    const told = vi.fn();
    f.onConfig(told);
    await f.loadConfig();
    await f.loadConfig();
    expect(api.filesConfig).toHaveBeenCalledTimes(1);
    expect(f.enabled()).toBe(false);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("a config that fails reads as off and is asked again next time", async () => {
    let fail = true;
    const { api } = fakeApi(async () => { if (fail) throw new TypeError("Failed to fetch"); return { enabled: true }; });
    const f = createAppFiles({ api, userId: "u1" });
    expect(await f.loadConfig()).toEqual({ enabled: false });
    expect(f.enabled()).toBe(false);
    fail = false;
    await f.loadConfig();
    expect(f.enabled()).toBe(true);
    expect(api.filesConfig).toHaveBeenCalledTimes(2);
  });
});

describe("app-files: one per person in this browser", () => {
  it("the same person gets the same one; another person ends the first's; sign-out ends it", async () => {
    const { api } = fakeApi();
    const made: string[] = [];
    const make = (d: Parameters<typeof createAppFiles>[0]) => { made.push(d.userId); return createAppFiles({ ...d, store: memoryStorage(), win: undefined }); };
    const a = appFilesFor("u1", api, make);
    expect(appFilesFor("u1", api, make)).toBe(a);
    const endA = vi.spyOn(a, "end");
    const told = vi.fn();
    const off = onAppFilesChange(told);
    const b = appFilesFor("u2", api, make);
    expect(b).not.toBe(a);
    // Never inside the caller's render (useAppFiles): the old one ends and the listeners hear of it a microtask later.
    expect(endA).not.toHaveBeenCalled();
    expect(told).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(endA).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledTimes(1);
    off();
    expect(made).toEqual(["u1", "u2"]);
    expect(currentAppFiles()).toBe(b);
    await endAppFiles(0);
    expect(currentAppFiles()).toBeUndefined();
  });

  it("sign-out waits for the DELETEs, but never longer than it said", async () => {
    vi.useFakeTimers();
    const never = { ...fakeApi().api, cancelUpload: () => new Promise<void>(() => undefined) } as AppFilesApi;
    const f = appFilesFor("u1", never, (d) => createAppFiles({ ...d, store: memoryStorage(), win: undefined }));
    f.book.discard("r1", "f1");
    f.queue.resumeDiscards(); // a DELETE in flight that never answers
    let done = false;
    const p = endAppFiles(1500).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(1400);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await p;
    expect(done).toBe(true);
  });
});

describe("upload queue, part 2's calls", () => {
  const ok = (b: Blob): Prepared => ({ ok: true, blob: b, type: "png", width: 10, height: 10, untouched: true });

  it("sent(room, ids) takes only the message's pictures: one added while it was on its way stays", async () => {
    const files = mockFiles({ enabled: () => true, meId: "u1", room: () => ({ myRole: "member", people: 2 }), pieceMs: 0 });
    const store = memoryStorage();
    const book = createDraftBook({ store, userId: "u1" });
    const q = createUploadQueue({ api: files.api, book, prepare: async (b) => ok(b), previewUrl: () => undefined });
    q.add("r1", blobOf(pngBytes(10, 10)));
    await vi.waitFor(() => expect(q.tiles("r1").map((t) => t.state.kind)).toEqual(["ready"]));
    const sentIds = q.sendIds("r1");
    q.add("r1", blobOf(pngBytes(10, 10))); // picked while the message is on its way
    await vi.waitFor(() => expect(q.tiles("r1").map((t) => t.state.kind)).toEqual(["ready", "ready"]));
    book.setText("r1", { text: "typed since", picked: [] });
    q.sent("r1", sentIds);
    expect(q.tiles("r1")).toHaveLength(1);
    expect(q.tiles("r1")[0].uploadId).not.toBe(sentIds[0]);
    expect(book.get("r1").uploads).toEqual([q.tiles("r1")[0].uploadId]);
    expect(book.get("r1").text).toBe("typed since"); // the composer's text is its own
  });

  it("cancelAll resolves once every DELETE answered, the owed ones included", async () => {
    const files = mockFiles({ enabled: () => true, meId: "u1", room: () => ({ myRole: "member", people: 2 }), pieceMs: 0 });
    const asked: string[] = [];
    const api = { ...files.api, cancelUpload: async (id: string) => { asked.push(id); } };
    const book = createDraftBook({ store: memoryStorage(), userId: "u1" });
    const q = createUploadQueue({ api, book, prepare: async (b) => ok(b), previewUrl: () => undefined });
    q.add("r1", blobOf(pngBytes(10, 10)));
    await vi.waitFor(() => expect(q.tiles("r1")[0]?.state.kind).toBe("ready"));
    const id = q.tiles("r1")[0].uploadId!;
    await q.cancelAll();
    expect(asked).toContain(id);
    expect(q.tiles("r1")).toEqual([]);
  });
});

describe("the mock keeps my unattached files across a reload", () => {
  it("a finished file comes back with its bytes; an unfinished one comes back as a row (the web cancels it); an attached one doesn't", async () => {
    const persist = memoryStorage();
    const room = () => ({ myRole: "member" as const, people: 2 });
    const one = mockFiles({ enabled: () => true, meId: "u1", room, pieceMs: 0, persist });
    const bytes = pngBytes(20, 10);
    const start = async () => { const u = await one.api.startUpload("r1", { size: bytes.length }); await one.api.putUploadPiece(u.id, 0, blobOf(bytes)); return u.id; };
    const ready = await start();
    await one.api.completeUpload(ready);
    const attached = await start();
    await one.api.completeUpload(attached);
    one.checkAttach("r1", [attached]).stamp("m1");
    const half = (await one.api.startUpload("r1", { size: 10 })).id;
    expect(persist.map.has(MOCK_FILES_STORE)).toBe(true);

    const two = mockFiles({ enabled: () => true, meId: "u1", room, pieceMs: 0, persist }); // the reload
    const mine = await two.api.myUploads("r1");
    expect(mine.files.map((f) => f.id)).toEqual([ready]);
    expect(mine.uploads.map((u) => u.id)).toEqual([half]);
    await two.api.cancelUpload(half);
    await two.api.cancelUpload(ready);
    expect(persist.map.has(MOCK_FILES_STORE)).toBe(false);
  });

  it("a store too full to write keeps nothing rather than an old copy", async () => {
    const persist = memoryStorage();
    const files = mockFiles({ enabled: () => true, meId: "u1", room: () => ({ myRole: "member", people: 2 }), pieceMs: 0, persist });
    const bytes = pngBytes(20, 10);
    const u = await files.api.startUpload("r1", { size: bytes.length });
    expect(persist.map.has(MOCK_FILES_STORE)).toBe(true); // the unfinished row
    persist.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
    await files.api.putUploadPiece(u.id, 0, blobOf(bytes));
    await files.api.completeUpload(u.id);
    expect(persist.map.has(MOCK_FILES_STORE)).toBe(false); // not the stale "unfinished" copy
  });
});
