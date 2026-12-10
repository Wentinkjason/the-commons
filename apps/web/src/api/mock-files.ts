// What: the files methods in the in-browser mock (UPLOADS-SPEC F1f "Mock mode", F1g's removal and admin): the config,
// start, pieces, thumbnail, complete, resume, cancel, my uploads, the room's usage, reading a file and its address (a
// blob: URL, or a seeded picture's /art/ address), the description, the attach check mock.ts's postMessage calls,
// removing and the undo (the API's role rule: the person who added it; the room's owner or a mod on someone else's, with
// a reason; in a DM only the person who added it), the room's switch (who may add files), and the site admin's view,
// removal, hold and release. Bytes are held in memory; every limit is FILE_LIMITS and every sentence FILES_SENTENCES from
// packages/shared, so the mock refuses as the API does; a piece takes 300 ms so progress and cancel can be seen. The
// clocks are the API's: no byte in 10 minutes or none for an hour ends an upload; a finished file unattached for 24 hours
// is gone; a removal can be undone for an hour (then its bytes are purged, unless an open report names it).
// Completion sniffs and reads the header with attach/image-size.ts (the API walks the bytes; the mock only checks the type
// and size). `file.removed`, `file.restored` and `file.updated` go out through deps.emit as the hub sends them.
// Off unless asked: `enabled()` false (the default in mockApi: localStorage `commons.mock.files` = "1" turns it on)
// answers every call the API's files-off 404 `Not found`, and filesConfig {enabled: false}.
// Why: "the mock follows the same rules": the tray, the feed's pictures and the viewer are built and clicked against
// this, and attach/upload-queue.test.ts runs the queue against it.
// How to tell it works: api/mock-files.test.ts, api/mock-files.remove.test.ts, attach/upload-queue.test.ts.
// What makes it stale: F1c-F1e's sentences or rules changing (change both), F1i (GIF and WebP), F2 (named files).
import {
  FILES_SENTENCES as S, FILE_ACCEPT, FILE_LIMITS as L, attachmentNotYours, containsAgentKey, continueFrom, dayBytesUsed,
  dayFilesUsed, fileTooBig, notFinished, pictureTooLarge, roomFilesFull, shareUsed, uploadsGoing,
  type AdminFileView, type AdminFilesUsage, type FileRemovedBy, type FileView, type FilesConfig, type LiveFileView, type MemberType,
  type MyUploads, type RemovedFileView, type RoomFileUsage, type RoomFilesWho, type RoomRole, type UploadView,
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
const UNDO_MS = HOUR;
const STARTS_A_MINUTE = 30;
const SITE_MAX = 10 * 1024 * 1024 * 1024;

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
  /** F1g: the hub's file events to people in the room (file.removed, file.restored, file.updated). */
  emit?(event: "file.removed" | "file.restored" | "file.updated", roomId: string, data: unknown): void;
  /** F1g: a message I can still see (not deleted): a removed file's stub is shown only then. */
  messageLive?(messageId: string): boolean;
  /** F1g: whether an open report names this file (its bytes are kept; the admin may look). */
  reported?(fileId: string): boolean;
}

export const MOCK_FILES_STORE = "commons.mock.files.store";
const toB64 = (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

interface Removal { how: FileRemovedBy; at: number; restoreUntil?: number; reason?: string; removerId: string }
interface MFile {
  id: string;
  roomId: string;
  size: number;
  received: number;
  bytes: Uint8Array;
  state: "uploading" | "ready" | "removed" | "purged";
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
  /** F1g: who added it (me, unless seeded). */
  uploader?: { type: MemberType; id: string };
  removal?: Removal;
  /** F1g: held by the site's admin (unfetchable by everyone; the room reads it as removed by the admin). */
  held?: { at: number; reason: string };
  /** F1g: a seeded picture's address (`/art/...`), used for both the content and the thumbnail. */
  url?: string;
  /** F1g: the thumbnail of a seeded picture, as stored sizes only. */
  seedThumb?: { width: number; height: number; size: number };
}

/** A picture seeded into the mock's feed (mock.ts, only with the mock's files on). */
export interface SeedPicture {
  id: string;
  roomId: string;
  messageId: string;
  uploader: { type: MemberType; id: string };
  url: string;
  width: number;
  height: number;
  size: number;
  alt?: string;
  /** No thumbnail (a client other than ours): the feed shows the original if it is small enough. */
  noThumb?: boolean;
  /** Seeded as already removed (by a mod, an hour and more ago: no undo). */
  removedBy?: FileRemovedBy;
  reason?: string;
}

export type MockFilesApi = FilesApi;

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
  const who = new Map<string, RoomFilesWho>(); // the room's switch (default members)
  const me = (): { type: MemberType; id: string } => ({ type: "user", id: deps.meId });
  const isMine = (f: MFile) => !f.uploader || (f.uploader.type === "user" && f.uploader.id === deps.meId);
  const emit = (event: "file.removed" | "file.restored" | "file.updated", roomId: string, data: unknown) => deps.emit?.(event, roomId, data);

  // ---- kept across a reload (deps.persist)
  type Kept = Omit<MFile, "bytes" | "thumb"> & { b64?: string; thumb?: { b64: string; width: number; height: number } };
  function save() {
    if (!deps.persist) return;
    const kept: Kept[] = [];
    for (const f of files.values()) {
      if (f.attachedTo || f.url || !isMine(f) || (f.state !== "ready" && f.state !== "uploading")) continue;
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
  const inRoom = (roomId: string): MockFilesRoom | undefined => { try { return deps.room(roomId); } catch { return undefined; } };
  const reported = (id: string) => !!deps.reported?.(id);
  /** The API's clocks, applied when anything is asked. */
  function sweep() {
    const t = now();
    for (const f of [...files.values()]) {
      if (f.state === "removed" && !f.held && !reported(f.id) && (f.removal?.restoreUntil ?? 0) <= t) {
        f.state = "purged"; // the hour is over (or there was no undo): the bytes are erased, the stub stays
        dropUrls(f.id);
        continue;
      }
      if (f.state !== "uploading" && f.state !== "ready") continue;
      const ended = f.state === "uploading"
        ? (f.received === 0 && t - f.startedAt >= NO_FIRST_BYTE_MS) || t - f.touchedAt >= NO_NEW_BYTE_MS
        : !f.attachedTo && f.expiresAt !== undefined && t >= f.expiresAt;
      if (ended) end(f.id);
    }
  }
  function dropUrls(id: string) {
    for (const w of ["thumb", "content"]) { const u = urls.get(`${id} ${w}`); if (u) { try { URL.revokeObjectURL(u); } catch { /* */ } urls.delete(`${id} ${w}`); } }
  }
  function end(id: string) {
    files.delete(id);
    finished.add(id);
    dropUrls(id);
    save();
  }
  function uploadOf(id: string): MFile {
    sweep();
    const f = files.get(id);
    if (!f || f.state !== "uploading" || !isMine(f)) return refuse(404, S.uploadNotFound);
    try { deps.room(f.roomId); } catch { return refuse(404, S.uploadNotFound); }
    return f;
  }
  const uploadView = (f: MFile): UploadView => ({
    id: f.id, roomId: f.roomId, size: f.size, received: f.received, maxPiece: L.maxPiece,
    expiresAt: new Date(f.received === 0 ? f.startedAt + NO_FIRST_BYTE_MS : f.touchedAt + NO_NEW_BYTE_MS).toISOString(), state: "uploading",
  });
  const liveView = (f: MFile): LiveFileView => ({
    id: f.id, roomId: f.roomId, kind: "image", size: f.size, width: f.width, height: f.height,
    ...(f.alt ? { alt: f.alt } : {}),
    ...(f.thumb ? { thumb: { width: f.thumb.width, height: f.thumb.height, size: f.thumb.bytes.length } } : f.seedThumb ? { thumb: { ...f.seedThumb } } : {}),
    uploader: f.uploader ?? me(), createdAt: new Date(f.createdAt).toISOString(),
    ...(f.attachedTo ? {} : { pending: true as const, expiresAt: new Date(f.expiresAt!).toISOString() }),
  });
  /** The stub as I (the reader) see it: who removed it, when; the undo only if I may; the reason for the uploader, owner and mods. */
  function stubView(f: MFile): RemovedFileView {
    const r = f.removal;
    const by: FileRemovedBy = f.held ? "admin" : r?.how ?? "admin";
    const room = inRoom(f.roomId);
    const t = now();
    const undo = !f.held && f.state === "removed" && r?.restoreUntil !== undefined && r.restoreUntil > t && mayRestore(f, room);
    const showReason = !f.held && by !== "admin" && !!r?.reason && (isMine(f) || room?.myRole === "owner" || room?.myRole === "mod");
    return {
      id: f.id, roomId: f.roomId,
      removed: {
        by, at: new Date(f.held ? f.held.at : r?.at ?? t).toISOString(), canRestore: undo,
        ...(undo ? { restoreUntil: new Date(r!.restoreUntil!).toISOString() } : {}),
        ...(showReason ? { reason: r!.reason } : {}),
      },
    };
  }
  /** The undo: whoever removed it; for a mod's removal also the owner and the other mods, never the uploader. */
  function mayRestore(f: MFile, room: MockFilesRoom | undefined): boolean {
    const r = f.removal;
    if (!r || r.how === "admin") return false;
    if (r.removerId === deps.meId) return true;
    return r.how === "mod" && !isMine(f) && (room?.myRole === "owner" || room?.myRole === "mod");
  }
  const viewOf = (f: MFile): FileView => (f.state === "ready" && !f.held ? liveView(f) : stubView(f));
  const unitLive = (f: MFile) => !f.attachedTo || deps.messageLive?.(f.attachedTo) !== false;
  /** A file I can see: mine unattached (ready), or on a message I can still see in a room I'm in (a stub once removed). */
  function visible(id: string): MFile | undefined {
    sweep();
    const f = files.get(id);
    if (!f || f.state === "uploading") return undefined;
    if (!inRoom(f.roomId)) return undefined;
    if (!f.attachedTo) return f.state === "ready" && isMine(f) && !f.held ? f : undefined;
    return unitLive(f) ? f : undefined;
  }
  /** A file whose bytes I may fetch: visible, ready, not held. */
  const fetchable = (id: string): MFile | undefined => { const f = visible(id); return f && f.state === "ready" && !f.held ? f : undefined; };
  const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
  const unit = (f: MFile) => ({ type: "message" as const, id: f.attachedTo! });

  const api: MockFilesApi = {
    // Card #20: the mock has one switch, so whether it stores files and whether the + button shows are the same answer.
    async filesStorage(): Promise<FilesConfig> {
      return api.filesConfig();
    },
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
      const switchIs = r.dm ? "members" : who.get(roomId) ?? "members";
      if (switchIs === "off") refuse(403, S.roomOff);
      if (switchIs === "mods" && r.myRole !== "owner" && r.myRole !== "mod") refuse(403, S.modsOnly);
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
      const mine = [...files.values()].filter(isMine);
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
      const counted = (f: MFile) => f.state !== "purged";
      const roomUsed = [...files.values()].filter((f) => f.roomId === roomId && counted(f)).reduce((a, f) => a + f.size, 0);
      if (roomUsed + n > limit) refuse(409, roomFilesFull(limit));
      const used = mine.filter((f) => f.roomId === roomId && counted(f)).reduce((a, f) => a + f.size, 0);
      const share = Math.max(Math.floor(limit / 4), Math.floor(limit / Math.max(1, r.people)));
      if (used + n > share) refuse(409, shareUsed(share));
      if (starts.filter((s) => t - s.at < MINUTE).length >= STARTS_A_MINUTE) refuse(429, S.slowDown, { retryAfter: 60 });
      starts.push({ at: t, size: n });
      const f: MFile = { id: hex(), roomId, size: n, received: 0, bytes: new Uint8Array(n), state: "uploading", startedAt: t, touchedAt: t, createdAt: t, uploader: me() };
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
      if (done && done.state === "ready" && !done.attachedTo && isMine(done)) return liveView(done); // a lost answer, asked again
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
      return liveView(f);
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
      if (f && isMine(f) && (f.state === "uploading" || (f.state === "ready" && !f.attachedTo))) { end(uploadId); return; }
      if (!f && finished.has(uploadId)) return;
      refuse(404, S.uploadNotFound);
    },

    async myUploads(roomId): Promise<MyUploads> {
      await wait(Math.min(pieceMs, 40));
      on();
      roomOf(roomId);
      sweep();
      const here = [...files.values()].filter((f) => f.roomId === roomId && isMine(f)).sort((a, b) => a.createdAt - b.createdAt);
      return {
        files: here.filter((f) => f.state === "ready" && !f.attachedTo).map(liveView),
        uploads: here.filter((f) => f.state === "uploading").map(uploadView),
      };
    },

    async roomFileUsage(roomId): Promise<RoomFileUsage> {
      await wait(Math.min(pieceMs, 40));
      on();
      const r = roomOf(roomId);
      sweep();
      const limit = r.dm ? L.dmBytes : L.roomBytes;
      const here = [...files.values()].filter((f) => f.roomId === roomId && f.state !== "purged");
      const t = now();
      const day = starts.filter((s) => t - s.at < DAY);
      return {
        usedBytes: here.reduce((a, f) => a + f.size, 0), maxBytes: limit,
        mine: { bytes: here.filter(isMine).reduce((a, f) => a + f.size, 0), maxBytes: Math.max(Math.floor(limit / 4), Math.floor(limit / Math.max(1, r.people))) },
        day: { bytes: day.reduce((a, s) => a + s.size, 0), maxBytes: L.dayBytes, files: day.length, maxFiles: L.dayFiles },
      };
    },

    async getFile(fileId) {
      await wait(Math.min(pieceMs, 40));
      on();
      const f = visible(fileId);
      if (!f) return refuse(404, S.fileNotFound);
      return viewOf(f);
    },

    fileUrl(fileId, which) {
      const f = deps.enabled() ? fetchable(fileId) : undefined;
      const fallback = `/api/v1/files/${encodeURIComponent(fileId)}/${which}`; // what the API would answer: 404 here
      if (!f) return fallback;
      if (f.url) return which === "thumb" && !f.seedThumb ? fallback : f.url; // a seeded picture (no thumbnail: never the original)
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
      if (!f || f.state !== "ready" || f.held) return refuse(404, S.fileNotFound);
      if (!isMine(f)) refuse(403, S.onlyUploaderDescribes);
      if (alt.length > L.altMax) refuse(400, S.altTooLong);
      if (containsAgentKey(alt)) refuse(400, S.altKey);
      if (f.attachedAt !== undefined && now() - f.attachedAt > DESCRIBE_WINDOW_MS) refuse(409, S.describeWindow);
      const was = f.alt ?? "";
      if (alt) f.alt = alt; else delete f.alt;
      save();
      if (f.attachedTo && was !== alt) emit("file.updated", f.roomId, { roomId: f.roomId, fileId: f.id, unit: unit(f), ...(alt ? { alt } : {}) });
      return liveView(f);
    },

    // ---- F1g: removing and the undo (the API's rules, files/remove.ts)
    async removeFile(fileId, req = {}) {
      await wait(Math.min(pieceMs, 60));
      on();
      const f = visible(fileId);
      if (!f || f.held || !f.attachedTo) return refuse(404, S.fileNotFound);
      const room = inRoom(f.roomId)!;
      const mine = isMine(f);
      const mod = !room.dm && (room.myRole === "owner" || room.myRole === "mod");
      if (!mine && !mod) refuse(403, S.onlyUploaderOrMod);
      if (req.report && mine) refuse(400, S.onlyModsReport);
      let reason: string | undefined;
      if (!mine) {
        reason = typeof req.reason === "string" ? req.reason.trim() : "";
        if (reason.length < L.removeReasonMin || reason.length > L.removeReasonMax || containsAgentKey(reason)) refuse(400, S.removeReason);
      }
      const t = now();
      if (f.state !== "ready") {
        // Again: nothing new, except `now` moves its purge to now (a report still keeps the bytes).
        if (req.now && f.removal && f.state === "removed") { f.removal.restoreUntil = undefined; sweep(); }
        return;
      }
      const noUndo = !!req.now || !!req.report;
      f.state = "removed";
      f.removal = { how: mine ? "uploader" : "mod", at: t, ...(noUndo ? {} : { restoreUntil: t + UNDO_MS }), ...(reason ? { reason } : {}), removerId: deps.meId };
      if (req.report) reportHook?.(f.id, f.roomId, reason!);
      dropUrls(f.id);
      emit("file.removed", f.roomId, { roomId: f.roomId, fileId: f.id, unit: unit(f), by: f.removal.how });
      sweep(); // `now`: the bytes go at once unless a report names it
    },

    async restoreFile(fileId) {
      await wait(Math.min(pieceMs, 60));
      on();
      sweep();
      const f = files.get(fileId);
      const room = f ? inRoom(f.roomId) : undefined;
      if (!f || !room || f.state !== "removed" || f.held || !f.removal?.restoreUntil || f.removal.restoreUntil <= now() || !mayRestore(f, room)) {
        return refuse(404, S.fileNotFound);
      }
      if (f.attachedTo && deps.messageLive?.(f.attachedTo) === false) refuse(409, S.messageDeleted);
      f.state = "ready";
      f.removal = undefined;
      const v = liveView(f);
      emit("file.restored", f.roomId, { roomId: f.roomId, unit: unit(f), file: v });
      return v;
    },

    async setRoomFiles(roomId, value) {
      await wait(Math.min(pieceMs, 60));
      on();
      const r = roomOf(roomId);
      if (r.dm) refuse(403, "A direct message has no room settings");
      if (r.myRole !== "owner") refuse(403, "Only the room's owner can change its settings");
      if (value !== "members" && value !== "mods" && value !== "off") refuse(400, S.whoBad);
      who.set(roomId, value);
      return { agents: { policy: "members", max: 10, maxPerOwner: 2, postsInARow: 15, cardCommentsInARow: 4 }, files: { who: value } };
    },

    // ---- F1g: the site admin's (files/admin.ts): a file an open report names, or a held one
    async adminFilesUsage(): Promise<AdminFilesUsage> {
      await wait(Math.min(pieceMs, 60));
      on();
      sweep();
      const all = [...files.values()].filter((f) => f.state !== "purged");
      const byRoom = new Map<string, { bytes: number; files: number }>();
      for (const f of all) { const r = byRoom.get(f.roomId) ?? { bytes: 0, files: 0 }; r.bytes += f.size; r.files++; byRoom.set(f.roomId, r); }
      return {
        bytes: all.reduce((a, f) => a + f.size, 0), maxBytes: SITE_MAX, files: all.length, diskUsedPercent: 50, diskFreeBytes: 100 * 1024 ** 3,
        state: "ok", rooms: [...byRoom].map(([roomId, r]) => ({ roomId, ...r })).sort((a, b) => b.bytes - a.bytes).slice(0, 20),
        pending: all.filter((f) => f.state === "ready" && !f.attachedTo).length,
        awaitingPurge: all.filter((f) => f.state === "removed").length,
        held: all.filter((f) => f.held).length, orphans: 0, missing: 0, markedReady: 0,
      };
    },
    async adminGetFile(fileId) {
      await wait(Math.min(pieceMs, 60));
      on();
      return adminView(adminOf(fileId));
    },
    adminFileUrl(fileId, which) {
      const f = deps.enabled() ? files.get(fileId) : undefined;
      if (!f || !(f.held || reported(f.id)) || f.state === "purged") return `/api/v1/admin/files/${encodeURIComponent(fileId)}/${which}`;
      if (f.url) return f.url;
      const bytes = which === "thumb" ? f.thumb?.bytes ?? f.bytes : f.bytes;
      return URL.createObjectURL(new Blob([bytes as BlobPart], { type: f.type === "png" ? "image/png" : "image/jpeg" }));
    },
    async adminRemoveFile(fileId, reason) {
      await wait(Math.min(pieceMs, 60));
      on();
      const f = adminOf(fileId);
      if (typeof reason !== "string" || reason.trim().length < L.removeReasonMin || reason.trim().length > L.removeReasonMax) refuse(400, S.removeReason);
      if (f.state === "ready") {
        f.state = "removed";
        f.removal = { how: "admin", at: now(), reason: reason.trim(), removerId: deps.meId };
        dropUrls(f.id);
        if (f.attachedTo && !f.held) emit("file.removed", f.roomId, { roomId: f.roomId, fileId: f.id, unit: unit(f), by: "admin" });
      }
    },
    async adminHoldFile(fileId, reason) {
      await wait(Math.min(pieceMs, 60));
      on();
      const f = adminOf(fileId);
      if (typeof reason !== "string" || reason.trim().length < L.removeReasonMin || reason.trim().length > L.removeReasonMax) refuse(400, S.holdReason);
      if (!f.held) {
        f.held = { at: now(), reason: reason.trim() };
        if (f.attachedTo && f.state === "ready") emit("file.removed", f.roomId, { roomId: f.roomId, fileId: f.id, unit: unit(f), by: "admin" });
      }
      return adminView(f);
    },
    async adminReleaseFile(fileId) {
      await wait(Math.min(pieceMs, 60));
      on();
      const f = adminOf(fileId);
      if (f.held) {
        f.held = undefined;
        if (f.attachedTo && f.state === "ready") emit("file.restored", f.roomId, { roomId: f.roomId, unit: unit(f), file: liveView(f) });
      }
      return adminView(f);
    },
  };

  function adminOf(id: string): MFile {
    sweep();
    const f = files.get(id);
    if (!f || !(f.held || reported(f.id))) return refuse(404, S.fileNotFound);
    return f;
  }
  const adminView = (f: MFile): AdminFileView => ({
    id: f.id, roomId: f.roomId, kind: "image", size: f.size, ...(f.width ? { width: f.width, height: f.height } : {}),
    sha256: "0".repeat(64), state: f.state, uploader: f.uploader ?? me(), createdAt: new Date(f.createdAt).toISOString(),
    ...(f.held ? { held: { at: new Date(f.held.at).toISOString(), reason: f.held.reason } } : {}),
  });

  /** Told when a mod's REMOVE AND REPORT writes a report (mock.ts files it with the beta's reports). */
  let reportHook: ((fileId: string, roomId: string, reason: string) => void) | undefined;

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
      if (!f || f.roomId !== roomId || f.state !== "ready" || f.attachedTo || !isMine(f) || f.held || picked.includes(f)) refuse(400, attachmentNotYours(i));
      picked.push(f!);
    });
    return {
      stamp(messageId) {
        const t = now();
        for (const f of picked) { f.attachedTo = messageId; f.attachedAt = t; delete f.expiresAt; }
        save();
        return picked.map(liveView);
      },
    };
  }

  /** F1g: pictures seeded into the feed (mock.ts, with the mock's files on): attached, someone's, from /art/. */
  function seed(list: SeedPicture[]) {
    const t = now();
    for (const p of list) {
      const long = Math.max(p.width, p.height);
      const k = Math.min(1, L.thumbSide / long);
      files.set(p.id, {
        id: p.id, roomId: p.roomId, size: p.size, received: p.size, bytes: new Uint8Array(0), state: p.removedBy ? "purged" : "ready",
        startedAt: t - 2 * HOUR, touchedAt: t - 2 * HOUR, createdAt: t - 2 * HOUR, type: "jpeg", width: p.width, height: p.height,
        ...(p.alt ? { alt: p.alt } : {}), attachedTo: p.messageId, attachedAt: t - 2 * HOUR, uploader: p.uploader, url: p.url,
        ...(p.noThumb ? {} : { seedThumb: { width: Math.round(p.width * k), height: Math.round(p.height * k), size: 30_000 } }),
        ...(p.removedBy ? { removal: { how: p.removedBy, at: t - 90 * MINUTE, ...(p.reason ? { reason: p.reason } : {}), removerId: "u_seed" } } : {}),
      });
    }
  }

  /** A message's attachments as I see them now (stubs for removed ones); mock.ts maps every page and answer through it. */
  function refresh(views: FileView[] | undefined): FileView[] | undefined {
    if (!views?.length) return views;
    sweep();
    return views.map((v) => { const f = files.get(v.id); return f && f.attachedTo ? viewOf(f) : v; });
  }

  /** DELETE /messages/:id: its ready files are removed with it, no undo; purged at once (unless a report names one). */
  function messageDeleted(messageId: string) {
    for (const f of files.values()) {
      if (f.attachedTo !== messageId || f.state !== "ready") continue;
      f.state = "removed";
      f.removal = { how: "uploader", at: now(), removerId: deps.meId };
      dropUrls(f.id);
    }
    sweep();
  }

  /** Whether I may report this file (its unit visible to me; ready, or removed with its bytes not yet purged). */
  const reportable = (id: string) => { const f = visible(id); return !!f && (f.state === "ready" || f.state === "removed") && !f.held; };

  return {
    api, checkAttach, seed, refresh, messageDeleted, reportable,
    /** 2026-12-10, forum posts: the views of these files attached to `unitId`, in the order asked (the API's attachmentsFor). */
    viewsOn: (unitId: string, ids: string[]): FileView[] => ids.flatMap((id) => {
      const f = files.get(id);
      return f && f.attachedTo === unitId && f.state !== "uploading" ? [viewOf(f)] : [];
    }),
    /** The room's switch as stored (a DM is always members). */
    whoOf: (roomId: string): RoomFilesWho => who.get(roomId) ?? "members",
    /** Making a room public sets its switch to mods, in the same step (a room whose files are off stays off). */
    madePublic: (roomId: string) => { if ((who.get(roomId) ?? "members") === "members") who.set(roomId, "mods"); },
    onReport: (fn: (fileId: string, roomId: string, reason: string) => void) => { reportHook = fn; },
  };
}

/** mockApi's switch: off unless this browser's localStorage says `commons.mock.files` = "1". */
export function mockFilesOn(): boolean {
  try { return typeof localStorage !== "undefined" && localStorage.getItem(MOCK_FILES_FLAG) === "1"; } catch { return false; }
}
