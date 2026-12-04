// What: mock-files.ts refuses and answers as F1c-F1e say, with the shared limits and sentences: off by default (404 Not
// found, {enabled: false}); a start's checks (size, the 413, six open, the day's files and bytes, a room's total and a
// share, a guest); pieces (offset, a piece twice, past the size, over 512 KiB, empty) and 300 ms each; the thumbnail;
// completion (each refusal ends the upload; a second complete is the same view); the clocks; cancel twice; my uploads;
// the attach check; reading and describing my own file.
// Why: the tray is built against the mock first; a mock that is kinder than the API would hide refusals.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the API's rules changing (change both).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILES_SENTENCES as S, FILE_LIMITS as L, attachmentNotYours, type LiveFileView } from "@commons/shared";
import { mockApi } from "./mock";
import { mockFiles, type MockFilesRoom } from "./mock-files";
import { blobOf, gifBytes, jpegBytes, pngBytes } from "../attach/test-images";

const MiB = 1024 * 1024;
let t = Date.UTC(2026, 11, 3, 12);
let on = true;
const rooms: Record<string, MockFilesRoom> = { r1: { myRole: "member", people: 3 }, dm: { dm: true, myRole: "member", people: 2 }, g: { myRole: "guest", people: 4 } };
function make(pieceMs = 0) {
  return mockFiles({
    enabled: () => on, meId: "u_me", now: () => t, pieceMs,
    room: (id) => { const r = rooms[id]; if (!r) throw new Error("no"); return r; },
  });
}
async function refusal(p: Promise<unknown>) {
  const e = await p.then(() => undefined, (x) => x as { status: number; message: string; extra: unknown });
  if (!e) throw new Error("expected a refusal");
  return e;
}
async function upload(api: ReturnType<typeof make>["api"], bytes: Uint8Array, roomId = "r1") {
  const u = await api.startUpload(roomId, { size: bytes.length });
  for (let at = 0; at < bytes.length; at += L.maxPiece) await api.putUploadPiece(u.id, at, blobOf(bytes.subarray(at, at + L.maxPiece)));
  return u.id;
}

beforeEach(() => { t = Date.UTC(2026, 11, 3, 12); on = true; });
afterEach(() => { vi.useRealTimers(); });

describe("mock files: off", () => {
  it("mockApi's files are off by default: {enabled: false}, and every call the files-off 404", async () => {
    expect(await mockApi.filesConfig()).toEqual({ enabled: false });
    expect(await refusal(mockApi.startUpload("r_hand", { size: 10 }))).toMatchObject({ status: 404, message: "Not found" });
    on = false;
    const { api } = make();
    expect(await refusal(api.myUploads("r1"))).toMatchObject({ status: 404, message: "Not found" });
  });
  it("on: the config carries the shared limits", async () => {
    const c = await make().api.filesConfig();
    expect(c).toEqual({ enabled: true, limits: { fileBytes: 10 * MiB, perMessage: 10, dayBytes: 100 * MiB, dayFiles: 100, maxPiece: 524288, maxSide: 4096, thumbSide: 480, thumbBytes: 96 * 1024, accept: ["image/jpeg", "image/png"] } });
  });
});

describe("mock files: start", () => {
  it("the size checks, the 413, a guest, an unknown room, an unknown field", async () => {
    const { api } = make();
    expect((await refusal(api.startUpload("r1", {} as never))).message).toBe(S.sizeRequired);
    expect((await refusal(api.startUpload("r1", { size: 1.5 }))).message).toBe(S.sizeWhole);
    expect((await refusal(api.startUpload("r1", { size: 0 }))).message).toBe(S.empty);
    expect(await refusal(api.startUpload("r1", { size: 12 * MiB }))).toMatchObject({ status: 413, message: "Files can be up to 10 MB each; this one is 12 MB. Make it smaller, or share a link to it instead." });
    expect(await refusal(api.startUpload("g", { size: 10 }))).toMatchObject({ status: 403, message: S.guests });
    expect(await refusal(api.startUpload("nope", { size: 10 }))).toMatchObject({ status: 404, message: "Room not found" });
    expect((await refusal(api.startUpload("r1", { size: 10, name: "x.png" } as never))).message).toBe("Unknown field: name");
    const u = await api.startUpload("r1", { size: 10 });
    expect(u).toMatchObject({ roomId: "r1", size: 10, received: 0, maxPiece: 524288, state: "uploading" });
    expect(u.id).toMatch(/^[0-9a-f]{32}$/);
  });
  it("the 7th open upload is 409", async () => {
    const { api } = make();
    for (let i = 0; i < 6; i++) await api.startUpload("r1", { size: 10 });
    expect(await refusal(api.startUpload("r1", { size: 10 }))).toMatchObject({ status: 409, message: "You have 6 uploads going. Let one finish or cancel it first." });
  });
  it("the day's 100 files and 100 MB are 429 with retryAfter, counted after cancel", async () => {
    const { api } = make();
    for (let i = 0; i < 100; i++) { const u = await api.startUpload("r1", { size: 10 }); await api.cancelUpload(u.id); t += 3000; }
    const e = await refusal(api.startUpload("r1", { size: 10 }));
    expect(e).toMatchObject({ status: 429, message: "You've added 100 files in the last day. You can add more in about 24 hours, or share a link for now." });
    expect((e.extra as { retryAfter: number }).retryAfter).toBeGreaterThan(0);
    const two = make().api;
    for (let i = 0; i < 10; i++) { const u = await two.startUpload("r1", { size: 10 * MiB }); await two.cancelUpload(u.id); }
    expect(await refusal(two.startUpload("r1", { size: 1 }))).toMatchObject({ status: 429, message: expect.stringMatching(/^You've added 100 MB of files in the last day\./) });
  });
  it("a DM's 250 MB: half each, so my share stops at 125 MB", async () => {
    const files = make();
    const { api } = files;
    for (let i = 0; i < 12; i++) {
      if (i === 9) t += 86_400_000; // past the day's 100 MB, so the share is what stops it
      const id = await upload(api, pngBytes(10, 10, 10 * MiB), "dm");
      await api.completeUpload(id);
      files.checkAttach("dm", [id]).stamp(`m${i}`);
    }
    expect(await api.roomFileUsage("dm")).toMatchObject({ usedBytes: 120 * MiB, maxBytes: 250 * MiB, mine: { bytes: 120 * MiB, maxBytes: 125 * MiB } });
    expect(await refusal(api.startUpload("dm", { size: 6 * MiB }))).toMatchObject({ status: 409, message: "You've used your share of this room's file space (125 MB). Remove some of yours to add more, or share a link." });
  });
});

describe("mock files: pieces, thumbnail and completion", () => {
  it("a wrong offset and a piece sent twice are 409 with received; past the size 400; over 512 KiB 413; empty 400", async () => {
    const { api } = make();
    const u = await api.startUpload("r1", { size: 600_000 });
    expect(await api.putUploadPiece(u.id, 0, blobOf(new Uint8Array(500_000)))).toEqual({ received: 500_000 });
    expect(await refusal(api.putUploadPiece(u.id, 0, blobOf(new Uint8Array(10))))).toMatchObject({ status: 409, message: "This upload is at byte 500000. Continue from there.", extra: { received: 500_000 } });
    expect((await refusal(api.putUploadPiece(u.id, 500_000, blobOf(new Uint8Array(200_000))))).message).toBe(S.pastSize);
    expect(await refusal(api.putUploadPiece(u.id, 500_000, blobOf(new Uint8Array(524_289))))).toMatchObject({ status: 413, message: "Request body is too large" });
    expect((await refusal(api.putUploadPiece(u.id, 500_000, blobOf(new Uint8Array(0))))).message).toBe(S.pieceEmpty);
    expect(await refusal(api.putUploadPiece("unknown", 0, blobOf(new Uint8Array(1))))).toMatchObject({ status: 404, message: S.uploadNotFound });
    expect(await api.getUpload(u.id)).toMatchObject({ received: 500_000 });
  });
  it("a piece takes 300 ms", async () => {
    vi.useFakeTimers();
    t = Date.now();
    const { api } = make(300);
    const start = api.startUpload("r1", { size: 10 });
    await vi.advanceTimersByTimeAsync(300);
    const u = await start;
    let done = false;
    void api.putUploadPiece(u.id, 0, blobOf(new Uint8Array(10))).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(299);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });
  it("complete: unfinished 409; a JPEG or PNG is ready, pending, kept 24 hours; again the same view", async () => {
    const { api } = make();
    const u = await api.startUpload("r1", { size: 100 });
    expect(await refusal(api.completeUpload(u.id))).toMatchObject({ status: 409, message: "The upload isn't finished: 0 of 100 bytes received" });
    const id = await upload(api, pngBytes(1200, 800, 5000));
    await api.putUploadThumb(id, blobOf(pngBytes(480, 320)));
    const v = await api.completeUpload(id, { alt: "a sketch" }) as LiveFileView;
    expect(v).toEqual({
      id, roomId: "r1", kind: "image", size: 5000, width: 1200, height: 800, alt: "a sketch", thumb: { width: 480, height: 320, size: 64 },
      uploader: { type: "user", id: "u_me" }, createdAt: new Date(t).toISOString(), pending: true, expiresAt: new Date(t + 86_400_000).toISOString(),
    });
    expect(await api.completeUpload(id)).toEqual(v);
    expect(await refusal(api.getUpload(id))).toMatchObject({ status: 404 });
  });
  it("each completion refusal says the API's sentence and ends the upload", async () => {
    const { api } = make();
    const cases: [Uint8Array, number, string][] = [
      [gifBytes(), 415, S.gifWebpComing],
      [new TextEncoder().encode("<svg onload=alert(1)>"), 415, S.onlyPictures],
      [pngBytes(5000, 100), 400, "That picture is 5000 x 100 pixels. Pictures can be up to 4096 on a side; make it smaller and try again."],
      [jpegBytes(100, 100, 64, 6), 400, S.sideways],
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), 400, S.unreadable],
    ];
    for (const [bytes, status, sentence] of cases) {
      const id = await upload(api, bytes);
      expect(await refusal(api.completeUpload(id))).toMatchObject({ status, message: sentence });
      expect(await refusal(api.getUpload(id))).toMatchObject({ status: 404 });
      expect((await api.myUploads("r1")).uploads.find((x) => x.id === id)).toBeUndefined();
    }
  });
  it("a thumbnail over 96 KiB is 413; one that isn't a small picture is 400; a wrong aspect is dropped", async () => {
    const { api } = make();
    const id = await upload(api, pngBytes(1000, 500, 100));
    expect((await refusal(api.putUploadThumb(id, blobOf(new Uint8Array(97 * 1024)))))).toMatchObject({ status: 413 });
    expect((await refusal(api.putUploadThumb(id, blobOf(pngBytes(600, 300))))).message).toBe(S.thumbBad);
    await api.putUploadThumb(id, blobOf(pngBytes(480, 480)));
    expect((await api.completeUpload(id) as LiveFileView).thumb).toBeUndefined();
  });
});

describe("mock files: the clocks, cancel, mine, attach, read, describe", () => {
  it("no byte in 10 minutes ends an upload; an unattached file is gone after 24 hours", async () => {
    const { api } = make();
    const u = await api.startUpload("r1", { size: 10 });
    t += 10 * 60_000;
    expect(await refusal(api.getUpload(u.id))).toMatchObject({ status: 404 });
    const id = await upload(api, pngBytes(10, 10));
    await api.completeUpload(id);
    t += 86_400_000;
    expect((await api.myUploads("r1")).files).toEqual([]);
    expect(await refusal(api.getFile(id))).toMatchObject({ status: 404, message: S.fileNotFound });
  });
  it("cancel: an upload, a finished unattached file, again 204; unknown 404", async () => {
    const { api } = make();
    const u = await api.startUpload("r1", { size: 10 });
    await api.cancelUpload(u.id);
    await api.cancelUpload(u.id);
    const id = await upload(api, pngBytes(10, 10));
    await api.completeUpload(id);
    await api.cancelUpload(id);
    expect((await api.myUploads("r1")).files).toEqual([]);
    expect(await refusal(api.cancelUpload("nope"))).toMatchObject({ status: 404, message: S.uploadNotFound });
  });
  it("attach: every reason is the one sentence with its index; 11 ids; attached files leave my uploads and can't be attached twice", async () => {
    const files = make();
    const { api } = files;
    const a = await upload(api, pngBytes(10, 10)); await api.completeUpload(a);
    const b = await upload(api, pngBytes(10, 10)); await api.completeUpload(b);
    const unfinished = (await api.startUpload("r1", { size: 10 })).id;
    expect(() => files.checkAttach("r1", [a, unfinished])).toThrow(attachmentNotYours(1));
    expect(() => files.checkAttach("r1", [a, a])).toThrow(attachmentNotYours(1));
    expect(() => files.checkAttach("dm", [a])).toThrow(attachmentNotYours(0));
    expect(() => files.checkAttach("r1", "x")).toThrow(S.attachmentsShape);
    expect(() => files.checkAttach("r1", Array(11).fill(a))).toThrow(S.attachmentsMax);
    const views = files.checkAttach("r1", [b, a]).stamp("m1");
    expect(views.map((v) => v.id)).toEqual([b, a]);
    expect(views[0]).not.toHaveProperty("pending");
    expect(views[0]).not.toHaveProperty("expiresAt");
    expect((await api.myUploads("r1")).files).toEqual([]);
    expect(() => files.checkAttach("r1", [a])).toThrow(attachmentNotYours(0));
    expect(await refusal(api.cancelUpload(a))).toMatchObject({ status: 404 });
  });
  it("read and describe my file; its address is a blob: URL; no thumbnail never falls back to the original", async () => {
    const { api } = make();
    const id = await upload(api, pngBytes(10, 10));
    await api.completeUpload(id);
    expect(api.fileUrl(id, "content")).toMatch(/^blob:/);
    expect(api.fileUrl(id, "thumb")).toBe(`/api/v1/files/${id}/thumb`);
    expect(api.fileUrl("nope", "content")).toBe("/api/v1/files/nope/content");
    expect(await api.describeFile(id, "the wrist mount")).toMatchObject({ alt: "the wrist mount" });
    expect(await api.describeFile(id, "")).not.toHaveProperty("alt");
    expect((await refusal(api.describeFile(id, "x".repeat(501)))).message).toBe(S.altTooLong);
  });
});

describe("mockApi: SEND with attachments", () => {
  it("is refused with files off, as an unknown file; a message with no text and no picture is still empty", async () => {
    await expect(mockApi.postMessage("r_hand", { body: "", attachments: ["x"] })).rejects.toThrow("Not found");
    await expect(mockApi.postMessage("r_hand", { body: "" })).rejects.toThrow("Message is empty.");
  });
});
