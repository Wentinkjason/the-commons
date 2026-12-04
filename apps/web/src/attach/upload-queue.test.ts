// What: upload-queue.ts on fake timers against the mock files API (mock-files.ts, 300 ms a piece) behind a switch that
// can cut the network or answer a call another way: a whole run to READY; resume from `received`; a cut is any piece
// failing after 25 s whatever came back, and not one failing sooner; the halving 512 → 256 → 128 KiB and "too slow" after
// three cuts at 128; `online` (wake) instead of the 30 s wait; a 429's retryAfter; RETRY after five answered failures;
// cancel; no double send; two files at a time; the queue running on with no room view subscribed; X while offline then
// reload then SEND attaches nothing; the DELETE retried until 204 or 404; the reload rules (closed, from earlier, ADD
// IT); the attach 400 and the expiry; the GIF; the redraw-once; sign-out.
// Why: these are the F1f "Tests" line for upload-queue, and the attack list's "a picture taken out of the tray coming back".
// How to tell it works: `npm test -w apps/web`. What makes it stale: the queue's rules or the spec's numbers changing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILES_SENTENCES as S, FILE_LIMITS as L } from "@commons/shared";
import { ApiRequestError } from "../api/errors";
import { mockFiles } from "../api/mock-files";
import { TOO_SLOW } from "./attach-rules";
import { createDraftBook, type DraftStorage } from "./draft";
import type { Prepared } from "./prepare-image";
import { CUT_MS, createUploadQueue, type QueueApi, type UploadQueue } from "./upload-queue";
import { blobOf, pngBytes } from "./test-images";

const KiB = 1024;
const ROOM = "r1";

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); },
    key: (i) => [...map.keys()][i] ?? null, get length() { return map.size; },
  };
}

type Name = keyof QueueApi;
interface Harness {
  files: ReturnType<typeof mockFiles>;
  api: QueueApi;
  calls: { name: Name; args: unknown[]; at: number }[];
  /** Answer a call yourself: return a promise to use it, undefined to let the mock answer. */
  hook: Partial<Record<Name, (...a: unknown[]) => Promise<unknown> | undefined>>;
  net: { down: boolean };
  inFlight: Map<string, number>;
  maxInFlight: Map<string, number>;
}
function harness(): Harness {
  const files = mockFiles({ enabled: () => true, meId: "u_me", room: () => ({ myRole: "member", people: 3 }), pieceMs: 300 });
  const h = { files, calls: [], hook: {}, net: { down: false }, inFlight: new Map(), maxInFlight: new Map() } as unknown as Harness;
  const wrap = <N extends Name>(name: N) => (async (...args: unknown[]) => {
    h.calls.push({ name, args, at: Date.now() });
    const key = name === "putUploadPiece" ? `piece ${String(args[0])}` : "";
    if (key) { const n = (h.inFlight.get(key) ?? 0) + 1; h.inFlight.set(key, n); h.maxInFlight.set(key, Math.max(n, h.maxInFlight.get(key) ?? 0)); }
    try {
      if (h.net.down) { await new Promise((r) => setTimeout(r, 50)); throw new TypeError("Failed to fetch"); }
      const own = h.hook[name]?.(...args);
      if (own) return await own;
      return await (files.api[name] as (...a: unknown[]) => Promise<unknown>)(...args);
    } finally {
      if (key) h.inFlight.set(key, (h.inFlight.get(key) ?? 1) - 1);
    }
  }) as QueueApi[N];
  h.api = {
    startUpload: wrap("startUpload"), putUploadPiece: wrap("putUploadPiece"), putUploadThumb: wrap("putUploadThumb"),
    completeUpload: wrap("completeUpload"), getUpload: wrap("getUpload"), cancelUpload: wrap("cancelUpload"), myUploads: wrap("myUploads"),
  };
  return h;
}

const okPrepared = (file: Blob, untouched = false): Prepared =>
  ({ ok: true, blob: file, type: "png", width: 1200, height: 800, untouched, thumb: { blob: blobOf(pngBytes(480, 320)), width: 480, height: 320 } });
function setup(opts: { store?: ReturnType<typeof memoryStorage>; h?: Harness; prepare?: (f: Blob, o: { redraw?: boolean }) => Promise<Prepared> } = {}) {
  const store = opts.store ?? memoryStorage();
  const h = opts.h ?? harness();
  const book = createDraftBook({ store, userId: "u_me" });
  const prepare = vi.fn(opts.prepare ?? (async (f: Blob) => okPrepared(f)));
  const q = createUploadQueue({ api: h.api, book, prepare, previewUrl: () => "blob:preview", revokeUrl: () => {} });
  return { q, h, book, store, prepare };
}
const picture = (bytes: number) => blobOf(pngBytes(1200, 800, bytes));
const pieces = (h: Harness) => h.calls.filter((c) => c.name === "putUploadPiece").map((c) => ({ offset: c.args[1] as number, size: (c.args[2] as Blob).size }));
const kind = (q: UploadQueue, i = 0) => q.tiles(ROOM)[i]?.state.kind;
async function run(ms: number) { await vi.advanceTimersByTimeAsync(ms); }
/** A direct call to the mock, with the fake clock run until it answers. */
async function settle<T>(p: Promise<T>): Promise<T> {
  let done = false;
  p.then(() => { done = true; }, () => { done = true; });
  while (!done) await run(10);
  return p;
}
async function until(cond: () => boolean, maxMs = 600_000) {
  for (let t = 0; t < maxMs && !cond(); t += 100) await run(100);
  expect(cond()).toBe(true);
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 11, 3, 18)); });
afterEach(() => { vi.useRealTimers(); });

describe("upload-queue: a run", () => {
  it("RESIZING, SENDING by 512 KiB pieces, CHECKING, READY; the draft names it; SEND attaches it", async () => {
    const { q, h, book } = setup();
    const r = q.add(ROOM, picture(1_200_000));
    expect(r.ok).toBe(true);
    expect(kind(q)).toBe("resizing");
    const seen = new Set<string>();
    q.subscribe(() => seen.add(kind(q) ?? ""));
    await until(() => kind(q) === "ready");
    expect([...seen]).toEqual(expect.arrayContaining(["sending", "checking", "ready"]));
    expect(pieces(h)).toEqual([{ offset: 0, size: 524288 }, { offset: 524288, size: 524288 }, { offset: 1048576, size: 151424 }]);
    expect(h.calls.map((c) => c.name).filter((n, i, a) => n !== a[i - 1])).toEqual(["startUpload", "putUploadPiece", "putUploadThumb", "completeUpload"]);
    const id = q.tiles(ROOM)[0].uploadId!;
    expect(book.get(ROOM).uploads).toEqual([id]);
    expect(q.sendIds(ROOM)).toEqual([id]);
    expect(q.uploadingCount(ROOM)).toBe(0);
    q.sent(ROOM);
    expect(q.tiles(ROOM)).toEqual([]);
    expect(book.get(ROOM).uploads).toEqual([]);
  });

  it("the queue runs on with no room view subscribed (leaving the room view)", async () => {
    const { q } = setup();
    const unsubscribe = q.subscribe(() => {});
    q.add(ROOM, picture(1_200_000));
    await run(400);
    unsubscribe(); // the room view unmounts
    expect(q.uploadingCount(ROOM)).toBe(1); // the room list's "1 picture uploading"
    await until(() => kind(q) === "ready");
  });

  it("two files at a time; the rest wait their turn", async () => {
    const { q, h } = setup();
    for (let i = 0; i < 4; i++) q.add(ROOM, picture(1_200_000));
    await run(1000);
    expect(h.calls.filter((c) => c.name === "startUpload").length).toBe(2);
    await until(() => q.tiles(ROOM).every((t) => t.state.kind === "ready"));
    expect(h.calls.filter((c) => c.name === "startUpload").length).toBe(4);
  });

  it("the eleventh pick gets the API's sentence and no tile; a GIF is said once and stays out", async () => {
    const { q } = setup({ prepare: async (f) => (f.size === 13 ? { ok: false, sentence: S.animatedComing } : okPrepared(f)) });
    q.add(ROOM, blobOf(new Uint8Array(13)));
    await run(10);
    expect(q.tiles(ROOM)).toEqual([]);
    expect(q.takeNotice(ROOM)).toBe(S.animatedComing);
    expect(q.takeNotice(ROOM)).toBeUndefined();
    for (let i = 0; i < 10; i++) expect(q.add(ROOM, picture(100)).ok).toBe(true);
    expect(q.add(ROOM, picture(100))).toEqual({ ok: false, sentence: S.attachmentsMax });
    expect(q.tiles(ROOM).length).toBe(10);
  });
});

describe("upload-queue: trouble on the way", () => {
  it("offline mid-upload: Waiting for connection; back online it asks GET /uploads/:id and resumes from received", async () => {
    const { q, h } = setup();
    q.add(ROOM, picture(1_200_000));
    await until(() => pieces(h).length === 2);
    h.net.down = true;
    await until(() => kind(q) === "waiting");
    h.net.down = false;
    q.wake(); // the browser's online event
    await until(() => kind(q) === "ready", 5000);
    const after = h.calls.findIndex((c, i) => i > 0 && c.name === "getUpload");
    expect(after).toBeGreaterThan(0);
    const offsets = pieces(h).map((p) => p.offset);
    expect(offsets[offsets.length - 1]).toBe(1048576);
    expect(new Set(offsets).size).toBeLessThanOrEqual(3);
  });

  it("without wake it tries again by itself on 1, 2, 4, 8 s then every 30 s", async () => {
    const { q, h } = setup();
    q.add(ROOM, picture(600_000));
    await until(() => pieces(h).length === 1);
    h.net.down = true;
    const before = h.calls.length;
    await run(80_000);
    const tries = h.calls.slice(before).filter((c) => c.name === "putUploadPiece" || c.name === "getUpload").map((c) => c.at);
    const gaps = tries.slice(1).map((t, i) => Math.round((t - tries[i]) / 1000));
    expect(gaps).toEqual([1, 2, 4, 8, 30, 30]);
  });

  it("a cut is a piece that failed after 25 s whatever came back; sooner it is not", async () => {
    // The 1st and 3rd pieces sent run 25 s and come back 400 (a refusal had it come sooner); the others go through.
    const { q, h } = setup();
    let n = 0;
    h.hook.putUploadPiece = () => {
      n++;
      if (n === 1 || n === 3) return new Promise((_, rej) => setTimeout(() => rej(new ApiRequestError(400, "Bad Request")), CUT_MS));
      return undefined;
    };
    q.add(ROOM, picture(1_200_000));
    await until(() => kind(q) === "ready", 300_000);
    // Two cuts at 512 KiB: the piece is halved, so both 400s were cuts, and neither ended the upload.
    expect(pieces(h)).toEqual([
      { offset: 0, size: 524288 }, { offset: 0, size: 524288 }, { offset: 524288, size: 524288 },
      { offset: 524288, size: 262144 }, { offset: 786432, size: 262144 }, { offset: 1048576, size: 151424 },
    ]);
  });

  it("a piece failing sooner than 25 s is not a cut: never halved; five such answered failures show RETRY", async () => {
    const { q, h } = setup();
    h.hook.putUploadPiece = () => new Promise((_, rej) => setTimeout(() => rej(new ApiRequestError(502, "Bad Gateway")), CUT_MS - 100));
    q.add(ROOM, picture(1_200_000));
    await until(() => kind(q) === "failed", 600_000);
    expect(pieces(h).map((p) => p.size)).toEqual(Array(5).fill(524288));
    expect(q.tiles(ROOM)[0].state).toEqual({ kind: "failed", sentence: "Bad Gateway", retry: true });
    h.hook.putUploadPiece = undefined;
    q.retry(q.tiles(ROOM)[0].localId);
    await until(() => kind(q) === "ready", 60_000);
  });

  it("two cuts halve the piece, 512 → 256 → 128 KiB; three cuts at 128 KiB: too slow, with RETRY", async () => {
    const { q, h } = setup();
    h.hook.putUploadPiece = () => new Promise((_, rej) => setTimeout(() => rej(new TypeError("Failed to fetch")), 30_000));
    q.add(ROOM, picture(1_200_000));
    await until(() => kind(q) === "failed", 900_000);
    expect(pieces(h).map((p) => p.size / KiB)).toEqual([512, 512, 256, 256, 128, 128, 128]);
    expect(q.tiles(ROOM)[0].state).toEqual({ kind: "failed", sentence: TOO_SLOW, retry: true });
    h.hook.putUploadPiece = undefined;
    q.retry(q.tiles(ROOM)[0].localId);
    await until(() => kind(q) === "ready", 60_000);
    expect(pieces(h).slice(7).every((p) => p.size <= 128 * KiB)).toBe(true); // RETRY keeps the small piece
  });

  it("a 429 Slow down waits its retryAfter; five answered failures show RETRY and stop", async () => {
    const { q, h } = setup();
    let n = 0;
    h.hook.putUploadPiece = () => (n++ === 0 ? Promise.reject(new ApiRequestError(429, S.slowDown, undefined, { retryAfter: 3 })) : Promise.reject(new ApiRequestError(500, "Internal Server Error")));
    q.add(ROOM, picture(600_000));
    await until(() => pieces(h).length === 2);
    const [a, b] = h.calls.filter((c) => c.name === "putUploadPiece").map((c) => c.at);
    expect(b - a).toBe(3000);
    await until(() => kind(q) === "failed", 120_000);
    expect(q.tiles(ROOM)[0].state).toEqual({ kind: "failed", sentence: "Internal Server Error", retry: true });
    expect(pieces(h).length).toBe(6); // the 429, then five answered failures
    await run(300_000);
    expect(pieces(h).length).toBe(6);
  });

  it("a 409 with received carries on from there; no piece is ever in flight twice, however often wake is called", async () => {
    const { q, h } = setup();
    let n = 0;
    // The 2nd piece lands, but its answer is the 409 a piece sent twice gets (with the API's received).
    h.hook.putUploadPiece = (id, offset, bytes) => {
      if (++n !== 2) return undefined;
      return h.files.api.putUploadPiece(id as string, offset as number, bytes as Blob)
        .then((r) => Promise.reject(new ApiRequestError(409, `This upload is at byte ${r.received}. Continue from there.`, undefined, { received: r.received })));
    };
    q.add(ROOM, picture(1_600_000));
    for (let i = 0; i < 60 && kind(q) !== "ready"; i++) { q.wake(); q.wake(); await run(100); }
    await until(() => kind(q) === "ready");
    expect([...h.maxInFlight.values()].every((x) => x === 1)).toBe(true);
    expect(pieces(h).map((p) => p.offset)).toEqual([0, 524288, 1048576, 1572864]);
    expect(h.calls.some((c) => c.name === "getUpload")).toBe(false); // the 409 said where to go on from
  });

  it("a refusal at completion is the API's sentence; an untouched picture refused as turned on its side is redrawn once", async () => {
    const { q, h, prepare } = setup({ prepare: async (f, o) => okPrepared(f, !o.redraw) });
    let refusals = 0;
    h.hook.completeUpload = () => (refusals++ < 2 ? Promise.reject(new ApiRequestError(400, S.sideways)) : undefined);
    q.add(ROOM, picture(1000));
    await until(() => kind(q) === "failed" || kind(q) === "ready");
    expect(prepare.mock.calls.map((c) => c[1])).toEqual([{ redraw: false }, { redraw: true }]);
    expect(q.tiles(ROOM)[0].state).toEqual({ kind: "failed", sentence: S.sideways, retry: false });
  });
});

describe("upload-queue: X, reload and SEND", () => {
  it("X on an upload in flight: DELETE, the tile goes, the API forgets it", async () => {
    const { q, h, book } = setup();
    q.add(ROOM, picture(1_600_000));
    await until(() => pieces(h).length === 1);
    const t = q.tiles(ROOM)[0];
    q.remove(ROOM, t.localId);
    expect(q.tiles(ROOM)).toEqual([]);
    await until(() => h.calls.some((c) => c.name === "cancelUpload"));
    await run(1000);
    expect((await settle(h.files.api.myUploads(ROOM))).uploads).toEqual([]);
    expect(book.get(ROOM).discarded).toEqual([]);
    expect(pieces(h).length).toBeLessThanOrEqual(2);
  });

  it("X while offline then reload then SEND attaches nothing", async () => {
    const store = memoryStorage();
    const h = harness();
    const one = setup({ store, h });
    one.q.add(ROOM, picture(1000));
    await until(() => kind(one.q) === "ready");
    const id = one.q.tiles(ROOM)[0].uploadId!;
    h.net.down = true;
    one.q.remove(ROOM, one.q.tiles(ROOM)[0].localId);
    await run(2000); // the DELETE fails: no connection
    expect(JSON.parse(store.map.get(`commons.draft.u_me.${ROOM}`)!).discarded).toEqual([id]);

    // Reload: a new app on the same device; the network comes back; the room is opened before the DELETE gets through.
    const two = setup({ store, h });
    h.net.down = false;
    const back = await settle(two.q.restore(ROOM));
    expect(two.q.tiles(ROOM)).toEqual([]);
    expect(back.fromEarlier).toEqual([]); // discarded here: not even the from-earlier line
    expect(two.q.sendIds(ROOM)).toEqual([]);
    expect(() => h.files.checkAttach(ROOM, two.q.sendIds(ROOM)).stamp("m1")).not.toThrow(); // SEND carries nothing
    two.q.resumeDiscards();
    await run(1000);
    expect((await settle(h.files.api.myUploads(ROOM))).files).toEqual([]);
    expect(two.book.get(ROOM).discarded).toEqual([]);
  });

  it("the DELETE is retried until it answers 204 or 404, and only then leaves discarded", async () => {
    const { q, h, book } = setup();
    q.add(ROOM, picture(1000));
    await until(() => kind(q) === "ready");
    const id = q.tiles(ROOM)[0].uploadId!;
    let n = 0;
    h.hook.cancelUpload = () => {
      n++;
      if (n <= 2) return Promise.reject(new TypeError("Failed to fetch"));
      if (n <= 3) return Promise.reject(new ApiRequestError(503, S.uploadsBusy, undefined, { retryAfter: 1 }));
      if (n <= 4) return Promise.reject(new ApiRequestError(500, "Internal Server Error"));
      return Promise.reject(new ApiRequestError(404, S.uploadNotFound));
    };
    q.remove(ROOM, q.tiles(ROOM)[0].localId);
    await run(1);
    expect(book.get(ROOM).discarded).toEqual([id]);
    await run(20_000);
    expect(n).toBe(5);
    expect(book.get(ROOM).discarded).toEqual([]);
    await run(120_000);
    expect(n).toBe(5); // nothing after the 404
  });

  it("reload: READY tiles from this draft only; this draft's unfinished upload is cancelled and counted; ADD IT and DISCARD", async () => {
    const store = memoryStorage();
    const h = harness();
    const one = setup({ store, h });
    one.q.add(ROOM, picture(1000));
    one.q.add(ROOM, picture(1_600_000));
    await until(() => kind(one.q, 0) === "ready" && pieces(h).length >= 3);
    const readyId = one.q.tiles(ROOM)[0].uploadId!;
    // Another device's finished picture in the same room.
    const other = await settle(h.files.api.startUpload(ROOM, { size: 64 }));
    await settle(h.files.api.putUploadPiece(other.id, 0, blobOf(pngBytes(10, 10))));
    await settle(h.files.api.completeUpload(other.id));

    const two = setup({ store, h }); // the page closed mid-upload and was opened again
    const back = await settle(two.q.restore(ROOM));
    expect(two.q.tiles(ROOM).map((t) => [t.uploadId, t.state.kind])).toEqual([[readyId, "ready"]]);
    expect(back.closed).toBe(1);
    expect(back.fromEarlier.map((f) => f.id)).toEqual([other.id]);
    await run(1000);
    expect((await settle(h.files.api.myUploads(ROOM))).uploads).toEqual([]);
    expect(two.q.sendIds(ROOM)).toEqual([readyId]);
    two.q.addEarlier(ROOM, back.fromEarlier);
    expect(two.q.sendIds(ROOM)).toEqual([readyId, other.id]);
    expect(await settle(two.q.restore(ROOM))).toEqual({ fromEarlier: [], closed: 0 }); // once per room per load
  });

  it("from earlier, DISCARD: deleted, never in the tray", async () => {
    const h = harness();
    const other = await settle(h.files.api.startUpload(ROOM, { size: 64 }));
    await settle(h.files.api.putUploadPiece(other.id, 0, blobOf(pngBytes(10, 10))));
    await settle(h.files.api.completeUpload(other.id));
    const { q } = setup({ h });
    const back = await settle(q.restore(ROOM));
    q.discardEarlier(ROOM, back.fromEarlier);
    await run(1000);
    expect(q.tiles(ROOM)).toEqual([]);
    expect((await settle(h.files.api.myUploads(ROOM))).files).toEqual([]);
  });

  it("the attach 400 on SEND: that tile becomes the expiry sentence and leaves the draft; at expiresAt a tile expires by itself", async () => {
    const { q, book } = setup();
    q.add(ROOM, picture(1000));
    q.add(ROOM, picture(1000));
    await until(() => q.tiles(ROOM).every((t) => t.state.kind === "ready"));
    const [a, b] = q.tiles(ROOM).map((t) => t.uploadId!);
    q.attachRefused(ROOM, a);
    expect(q.tiles(ROOM).map((t) => t.state.kind)).toEqual(["expired", "ready"]);
    expect(q.sendIds(ROOM)).toEqual([b]);
    expect(book.get(ROOM).uploads).toEqual([b]);
    await run(24 * 3_600_000);
    expect(q.tiles(ROOM).map((t) => t.state.kind)).toEqual(["expired", "expired"]);
    expect(q.sendIds(ROOM)).toEqual([]);
  });

  it("sign-out cancels every upload and forgets every draft", async () => {
    const { q, h, store } = setup();
    q.add(ROOM, picture(1_600_000));
    q.add("r2", picture(1000));
    await until(() => pieces(h).length >= 2);
    q.cancelAll();
    await run(2000);
    expect(q.tiles(ROOM)).toEqual([]);
    expect(store.map.size).toBe(0);
    expect((await settle(h.files.api.myUploads(ROOM))).uploads).toEqual([]);
    expect(L.maxPiece).toBe(524288);
  });
});
