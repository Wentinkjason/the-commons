// What: the files methods in the in-browser mock (UPLOADS-SPEC F1f "Mock mode"): the config, start, pieces, thumbnail,
// complete, resume, cancel, my uploads, the room's usage, reading my own file and its address (a blob: URL), the
// description, and the attach check mock.ts's postMessage calls. Bytes are held in memory; every limit is
// FILE_LIMITS and every sentence FILES_SENTENCES from packages/shared, so the mock refuses as the API does; a piece
// takes 300 ms so progress and cancel can be seen. The clocks are the API's: no byte in 10 minutes or none for an
// hour ends an upload; a finished file unattached for 24 hours is gone. Completion sniffs and reads the header with
// attach/image-size.ts (the API walks the bytes; the mock only checks the type and size).
// Off unless asked: `enabled()` false (the default in mockApi: localStorage `commons.mock.files` = "1" turns it on)
// answers every call the API's files-off 404 `Not found`, and filesConfig {enabled: false}, so nothing reaches a person
// until the composer's part 2 is wired and the switch is thrown.
// Why: "the mock follows the same rules": the tray is built and clicked against this before the API's F1c lands, and
// attach/upload-queue.test.ts runs the queue against it.
// How to tell it works: api/mock-files.test.ts, attach/upload-queue.test.ts.
// What makes it stale: F1c-F1e's sentences or rules changing (change both), F1e's removal (removeFile, restoreFile and
// the admin's stay stubs here until F1g), F1i (GIF and WebP).
import {
  FILES_SENTENCES as S, FILE_ACCEPT, FILE_LIMITS as L, attachmentNotYours, containsAgentKey, continueFrom, dayBytesUsed,
  dayFilesUsed, fileTooBig, notFinished, pictureTooLarge, roomFilesFull, shareUsed, uploadsGoing,
  type FilesConfig, type LiveFileView, type MyUploads, type RoomFileUsage, type RoomRole, type UploadView,
} from "@commons/shared";
import { ApiRequestError, type ApiErrorExtra } from "./errors";
import type { FilesApi } from "./files";
import { readImageSize, sniffImageType } from "../attach/image-size";

export const MOCK_FILES_FLAG = "commons.mock.files";
export const MOCK_PIECE_MS = 300;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NO_FIRST_BYTE_MS = 10 * MINUTE;
const NO_NEW_BYTE_MS = HOUR;
const UNATTACHED_MS = DAY;
const DESCRIBE_WINDOW_MS = 15 * MINUTE;
const STARTS_A_MINUTE = 30;

export interface MockFilesRoom { dm?: boolean; myRole: RoomRole; people: number }
export interface MockFilesDeps {
  enabled(): boolean;
  meId: string;
  /** The room as I see it, or throw (not mine, unknown). */
  room(roomId: string): MockFilesRoom;
  now?(): number;
  pieceMs?: number;
  /**
   * F1f part 2: where my unattached files are kept across a reload (mockApi passes this tab's sessionStorage), as the
   * API keeps them on its disk: finished ones with their bytes, unfinished ones as a row only (the web cancels those
   * on load: "didn't finish before the page closed"). Attached files and the day's counts are not kept.
   */
  persist?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
}

export const MOCK_FILES_STORE = "commons.mock.files.store";
const toB64 = (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

interface MFile {
  id: string;
  roomId: string;
  size: number;
  received: number;
  bytes: Uint8Array;
  state: "uploading" | "ready";
  startedAt: number;
  touchedAt: number;
  createdAt: number;
  expiresAt?: number;
  type?: "jpeg" | "png";
  width?: number;
  height?: number;
  thumb?: { bytes: Uint8Array; width: number; height: number };
  alt?: string;
  attachedTo?: string;
  attachedAt?: number;
}

export type MockFilesApi = Pick<FilesApi,
  "filesConfig" | "startUpload" | "putUploadPiece" | "putUploadThumb" | "completeUpload" | "getUpload" | "cancelUpload" | "myUploads"
  | "roomFileUsage" | "getFile" | "fileUrl" | "describeFile">;

const refuse = (status: number, sentence: string, extra: ApiErrorExtra = {}): never => { throw new ApiRequestError(status, sentence, undefined, extra); };
const hex = () => Array.from({ length: 32 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");

export function mockFiles(deps: MockFilesDeps) {
  const now = () => deps.now?.() ?? Date.now();
  const pieceMs = deps.pieceMs ?? MOCK_PIECE_MS;
  const wait = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());
  const files = new Map<string, MFile>();
  const finished = new Set<string>(); // cancelled or ended: a second DELETE is 204 again
  const starts: { at: number; size: number }[] = [];
  const urls = new Map<string, string>();

  // ---- kept across a reload (deps.persist)
  type Kept = Omit<MFile, "bytes" | "thumb"> & { b64?: string; thumb?: { b64: string; width: number; height: number } };
  function save() {
    if (!deps.persist) return;
    const kept: Kept[] = [];
    for (const f of files.values()) {
      if (f.attachedTo) continue;
      const { bytes, thumb, ...row } = f;
      kept.push(f.state === "ready"
        ? { ...row, b64: toB64(bytes), ...(thumb ? { thumb: { b64: toB64(thumb.bytes), width: thumb.width, height: thumb.height } } : {}) }
        : row);
    }
    try {
      if (kept.length) deps.persist.setItem(MOCK_FILES_STORE, JSON.stringify(kept));
      else deps.persist.removeItem(MOCK_FILES_STORE);
    } catch {
      // Full (a tab's storage holds about 5 MB): nothing is kept rather than an old copy that would bring back finished
      // pictures as unfinished ones after a reload. The pictures live in memory until the tab closes.
      try { deps.persist.removeItem(MOCK_FILES_STORE); } catch { /* refused */ }
    }
  }
  try {
    const raw = deps.persist?.getItem(MOCK_FILES_STORE);
    for (const k of raw ? (JSON.parse(raw) as Kept[]) : []) {
      const { b64, thumb, ...row } = k;
      files.set(k.id, {
        ...row, bytes: b64 ? fromB64(b64) : new Uint8Array(k.size),
        ...(thumb ? { thumb: { bytes: fromB64(thumb.b64), width: thumb.width, height: thumb.height } } : {}),
      });
    }
  } catch { /* unreadable: start empty */ }

  function on() { if (!deps.enabled()) refuse(404, "Not found"); }
  function roomOf(roomId: string): MockFilesRoom {
    try { return deps.room(roomId); } catch { return refuse(404, "Room not found"); }
  }
  /** The API's clocks, applied when anything is asked. */
  function sweep() {
    const t = now();
    for (const f of [...files.values()]) {
      const ended = f.state === "uploading"
        ? (f.received === 0 && t - f.startedAt >= NO_FIRST_BYTE_MS) || t - f.touchedAt >= NO_NEW_BYTE_MS
        : !f.attachedTo && f.expiresAt !== undefined && t >= f.expiresAt;
      if (ended) end(f.id);
    }
  }
  function end(id: string) {
    files.delete(id);
    finished.add(id);
    for (const w of ["thumb", "content"]) { const u = urls.get(`${id} ${w}`); if (u) { try { URL.revokeObjectURL(u); } catch { /* */ } urls.delete(`${id} ${w}`); } }
    save();
  }
  function uploadOf(id: string): MFile {
    sweep();
    const f = files.get(id);
    if (!f || f.state !== "uploading") return refuse(404, S.uploadNotFound);
    try { deps.room(f.roomId); } catch { return refuse(404, S.uploadNotFound); }
    return f;
  }
  const uploadView = (f: MFile): UploadView => ({
    id: f.id, roomId: f.roomId, size: f.size, received: f.received, maxPiece: L.maxPiece,
    expiresAt: new Date(f.received === 0 ? f.startedAt + NO_FIRST_BYTE_MS : f.touchedAt + NO_NEW_BYTE_MS).toISOString(), state: "uploading",
  });
  const fileView = (f: MFile): LiveFileView => ({
    id: f.id, roomId: f.roomId, kind: "image", size: f.size, width: f.width, height: f.height,
    ...(f.alt ? { alt: f.alt } : {}),
    ...(f.thumb ? { thumb: { width: f.thumb.width, height: f.thumb.height, size: f.thumb.bytes.length } } : {}),
    uploader: { type: "user", id: deps.meId }, createdAt: new Date(f.createdAt).toISOString(),
    ...(f.attachedTo ? {} : { pending: true as const, expiresAt: new Date(f.expiresAt!).toISOString() }),
  });
  /** A file I can read: mine unattached, or attached in a room I'm in. */
  function visible(id: string): MFile | undefined {
    sweep();
    const f = files.get(id);
    if (!f || f.state !== "ready") return undefined;
    try { deps.room(f.roomId); } catch { return undefined; }
    return f;
  }
  const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

  const api: MockFilesApi = {
    async filesConfig(): Promise<FilesConfig> {
      if (!deps.enabled()) return { enabled: false };
      return {
        enabled: true,
        limits: {
          fileBytes: L.fileBytes, perMessage: L.perMessage, dayBytes: L.dayBytes, dayFiles: L.dayFiles, maxPiece: L.maxPiece,
          maxSide: L.maxSide, thumbSide: L.thumbSide, thumbBytes: L.thumbBytes, accept: [...FILE_ACCEPT],
        },
      };
    },

    async startUpload(roomId, req) {
      await wait(Math.min(pieceMs, 90));
      on();
      const r = roomOf(roomId);
      if (r.myRole === "guest") refuse(403, S.guests);
      const extra = Object.keys(req ?? {}).find((k) => k !== "size");
      if (extra) refuse(400, `Unknown field: ${extra}`);
      const size = (req as { size?: unknown })?.size;
      if (size === undefined || size === null) refuse(400, S.sizeRequired);
      if (typeof size !== "number" || !Number.isInteger(size) || size < 0) refuse(400, S.sizeWhole);
      const n = size as number;
      if (n === 0) refuse(400, S.empty);
      if (n > L.fileBytes) refuse(413, fileTooBig(n));
      sweep();
      const t = now();
      const mine = [...files.values()];
      if (mine.filter((f) => f.state === "uploading").length >= L.openUploads) refuse(409, uploadsGoing());
      const day = starts.filter((s) => t - s.at < DAY);
      if (day.length >= L.dayFiles) {
        const wait = day[day.length - L.dayFiles].at + DAY - t;
        refuse(429, dayFilesUsed(wait), { retryAfter: Math.ceil(wait / 1000) });
      }
      const dayBytes = day.reduce((a, s) => a + s.size, 0);
      if (dayBytes + n > L.dayBytes) {
        // Wait until enough of the day's starts are older than a day.
        let freed = 0; let at = t;
        for (const s of day) { freed += s.size; at = s.at + DAY; if (dayBytes - freed + n <= L.dayBytes) break; }
        refuse(429, dayBytesUsed(at - t), { retryAfter: Math.ceil((at - t) / 1000) });
      }
      const limit = r.dm ? L.dmBytes : L.roomBytes;
      const inRoom = mine.filter((f) => f.roomId === roomId);
      const used = inRoom.reduce((a, f) => a + f.size, 0);
      if (used + n > limit) refuse(409, roomFilesFull(limit));
      const share = Math.max(Math.floor(limit / 4), Math.floor(limit / Math.max(1, r.people)));
      if (used + n > share) refuse(409, shareUsed(share)); // every mock file in a room is mine
      if (starts.filter((s) => t - s.at < MINUTE).length >= STARTS_A_MINUTE) refuse(429, S.slowDown, { retryAfter: 60 });
      starts.push({ at: t, size: n });
      const f: MFile = { id: hex(), roomId, size: n, received: 0, bytes: new Uint8Array(n), state: "uploading", startedAt: t, touchedAt: t, createdAt: t };
      files.set(f.id, f);
      save();
      return uploadView(f);
    },

    async putUploadPiece(uploadId, offset, bytes) {
      await wait(pieceMs);
      on();
      if (bytes.size > L.maxPiece) refuse(413, "Request body is too large");
      const f = uploadOf(uploadId);
      if (!Number.isInteger(offset) || offset < 0) refuse(400, S.offsetWhole);
      if (bytes.size === 0) refuse(400, S.pieceEmpty);
      if (offset !== f.received) refuse(409, continueFrom(f.received), { received: f.received });
      if (offset + bytes.size > f.size) refuse(400, S.pastSize);
      const b = await bytesOf(bytes);
      if (files.get(uploadId) !== f || f.received !== offset) refuse(409, continueFrom(f.received), { received: f.received }); // raced
      f.bytes.set(b, offset);
      f.received = offset + b.length;
      f.touchedAt = now();
      return { received: f.received };
    },

    async putUploadThumb(uploadId, bytes) {
      await wait(Math.min(pieceMs, 90));
      on();
      if (bytes.size > L.thumbBytes) refuse(413, "Request body is too large");
      const f = uploadOf(uploadId);
      const b = await bytesOf(bytes);
      const h = readImageSize(b);
      if (!h || (h.type !== "jpeg" && h.type !== "png") || Math.max(h.width, h.height) > L.thumbSide) refuse(400, S.thumbBad);
      f.thumb = { bytes: b, width: h!.width, height: h!.height };
    },

    async completeUpload(uploadId, req) {
      await wait(Math.min(pieceMs, 90));
      on();
      sweep();
      const done = files.get(uploadId);
      if (done && done.state === "ready" && !done.attachedTo) return fileView(done); // a lost answer, asked again
      const f = uploadOf(uploadId);
      const alt = req?.alt;
      if (alt !== undefined) {
        if (alt.length > L.altMax) refuse(400, S.altTooLong);
        if (containsAgentKey(alt)) refuse(400, S.altKey);
      }
      if (f.received < f.size) refuse(409, notFinished(f.received, f.size));
      const kind = sniffImageType(f.bytes);
      const endWith = (status: number, sentence: string): never => { end(f.id); return refuse(status, sentence); };
      if (kind === "gif" || kind === "webp") endWith(415, S.gifWebpComing);
      if (kind !== "jpeg" && kind !== "png") endWith(415, S.onlyPictures);
      const h = readImageSize(f.bytes);
      if (!h) endWith(400, S.unreadable);
      if (Math.max(h!.width, h!.height) > L.maxSide) endWith(400, pictureTooLarge(h!.width, h!.height));
      if (h!.orientation >= 2) endWith(400, S.sideways);
      if (f.thumb) {
        // The API drops a thumbnail whose aspect is not within 2% (or 2 pixels) of its picture's.
        const want = (f.thumb.width * h!.height) / h!.width;
        if (Math.abs(want - f.thumb.height) > Math.max(2, f.thumb.height * 0.02)) f.thumb = undefined;
      }
      f.state = "ready";
      f.type = kind as "jpeg" | "png";
      f.width = h!.width;
      f.height = h!.height;
      if (alt) f.alt = alt;
      f.expiresAt = now() + UNATTACHED_MS;
      save();
      return fileView(f);
    },

    async getUpload(uploadId) {
      await wait(Math.min(pieceMs, 40));
      on();
      return uploadView(uploadOf(uploadId));
    },

    async cancelUpload(uploadId) {
      await wait(Math.min(pieceMs, 40));
      on();
      sweep();
      const f = files.get(uploadId);
      if (f && (f.state === "uploading" || !f.attachedTo)) { end(uploadId); return; }
      if (!f && finished.has(uploadId)) return;
      refuse(404, S.uploadNotFound);
    },

    async myUploads(roomId): Promise<MyUploads> {
      await wait(Math.min(pieceMs, 40));
      on();
      roomOf(roomId);
      sweep();
      const here = [...files.values()].filter((f) => f.roomId === roomId).sort((a, b) => a.createdAt - b.createdAt);
      return {
        files: here.filter((f) => f.state === "ready" && !f.attachedTo).map(fileView),
        uploads: here.filter((f) => f.state === "uploading").map(uploadView),
      };
    },

    async roomFileUsage(roomId): Promise<RoomFileUsage> {
      await wait(Math.min(pieceMs, 40));
      on();
      const r = roomOf(roomId);
      sweep();
      const limit = r.dm ? L.dmBytes : L.roomBytes;
      const used = [...files.values()].filter((f) => f.roomId === roomId).reduce((a, f) => a + f.size, 0);
      const t = now();
      const day = starts.filter((s) => t - s.at < DAY);
      return {
        usedBytes: used, maxBytes: limit,
        mine: { bytes: used, maxBytes: Math.max(Math.floor(limit / 4), Math.floor(limit / Math.max(1, r.people))) },
        day: { bytes: day.reduce((a, s) => a + s.size, 0), maxBytes: L.dayBytes, files: day.length, maxFiles: L.dayFiles },
      };
    },

    async getFile(fileId) {
      await wait(Math.min(pieceMs, 40));
      on();
      const f = visible(fileId);
      if (!f) return refuse(404, S.fileNotFound);
      return fileView(f);
    },

    fileUrl(fileId, which) {
      const f = deps.enabled() ? visible(fileId) : undefined;
      const fallback = `/api/v1/files/${encodeURIComponent(fileId)}/${which}`; // what the API would answer: 404 here
      if (!f) return fallback;
      const bytes = which === "thumb" ? f.thumb?.bytes : f.bytes;
      if (!bytes) return fallback; // no thumbnail: never the original instead
      const key = `${fileId} ${which}`;
      let u = urls.get(key);
      if (!u) {
        const type = which === "thumb" ? (sniffImageType(bytes) === "png" ? "image/png" : "image/jpeg") : f.type === "png" ? "image/png" : "image/jpeg";
        u = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
        urls.set(key, u);
      }
      return u;
    },

    async describeFile(fileId, alt) {
      await wait(Math.min(pieceMs, 60));
      on();
      const f = visible(fileId);
      if (!f) return refuse(404, S.fileNotFound);
      if (alt.length > L.altMax) refuse(400, S.altTooLong);
      if (containsAgentKey(alt)) refuse(400, S.altKey);
      if (f.attachedAt !== undefined && now() - f.attachedAt > DESCRIBE_WINDOW_MS) refuse(409, S.describeWindow);
      if (alt) f.alt = alt; else delete f.alt;
      save();
      return fileView(f);
    },
  };

  /**
   * POST /rooms/:id/messages `attachments` (mock.ts postMessage): every id must be a finished, unattached file of mine in
   * this room, listed once; one sentence for every reason. All are checked (checkAttach) before any is stamped (stamp
   * with the new message's id).
   */
  function checkAttach(roomId: string, ids: unknown): { stamp(messageId: string): LiveFileView[] } {
    on();
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string")) refuse(400, S.attachmentsShape);
    const list = ids as string[];
    if (list.length > L.perMessage) refuse(400, S.attachmentsMax);
    sweep();
    const picked: MFile[] = [];
    list.forEach((id, i) => {
      const f = files.get(id);
      if (!f || f.roomId !== roomId || f.state !== "ready" || f.attachedTo || picked.includes(f)) refuse(400, attachmentNotYours(i));
      picked.push(f!);
    });
    return {
      stamp(messageId) {
        const t = now();
        for (const f of picked) { f.attachedTo = messageId; f.attachedAt = t; delete f.expiresAt; }
        save();
        return picked.map(fileView);
      },
    };
  }

  return { api, checkAttach };
}

/** mockApi's switch: off unless this browser's localStorage says `commons.mock.files` = "1". */
export function mockFilesOn(): boolean {
  try { return typeof localStorage !== "undefined" && localStorage.getItem(MOCK_FILES_FLAG) === "1"; } catch { return false; }
}
