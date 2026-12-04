// What: the upload queue (UPLOADS-SPEC F1f "The queue lives in the app" and "Sending"): ONE object per signed-in app,
// keyed by room, that takes a picked picture through RESIZING (prepare-image.ts, one at a time), the start, its pieces
// (one at a time per file, two files at a time), the thumbnail and the completion to READY; resumes from the API's
// `received`; waits out a 429 "Slow down" or a 503 for `retryAfter`; retries a failed piece after 1, 2, 4, 8 s and then
// every 30 s, and at once on the browser's `online` event and when the app returns to the front; treats any piece that
// failed after running 25 s or longer as a CUT whatever came back (Node writes the 408 raw and closes; behind Caddy the
// browser may see a 502 or a failed fetch), halving the piece after two cuts (512, 256, 128 KiB) and giving up after
// three at 128 ("too slow", with RETRY); shows RETRY after five answered failures. An X writes the id to the draft's
// `discarded` FIRST (draft.ts), removes the tile, then DELETE /uploads/:id is retried the same way until it answers 204
// or 404; only then does the id leave `discarded`. SEND attaches only attachableIds (never a discarded id). At a READY
// picture's expiresAt its tile becomes the expiry sentence. Sign-out cancels everything.
// Why in the app and not the room view: tapping another room (the commonest thing on a phone) must not stop an upload,
// and the room list says "2 pictures uploading" from uploadingCount.
// How it works: every outside call is injected (the API's file methods, the draft book, prepare, timers via the global
// clock), so attach/upload-queue.test.ts runs it in node on fake timers against the mock files API.
// How to tell it works: attach/upload-queue.test.ts. What makes it stale: part 2's tray (AttachTray.tsx) reading tiles
// differently; the spec's numbers (25 s, the halving, the backoff); F1i/F2 (non-picture files skip prepare).
// Part 2 (2026-12-03): made and wired by attach/app-files.ts (wake on `online` and the tab coming back); sent(room, ids)
// takes only the message's pictures (one picked while it was on its way stays); cancelAll resolves once its DELETEs
// answered, so sign-out can wait for them briefly (tested in attach/app-files.test.ts).
import { FILES_SENTENCES, FILE_LIMITS, type LiveFileView, type FileView } from "@commons/shared";
import { isRemovedFile } from "@commons/shared";
import { ApiRequestError } from "../api/errors";
import type { FilesApi } from "../api/files";
import { TOO_SLOW, pickProblem, type TileState } from "./attach-rules";
import { attachableIds, reconcile, type DraftBook } from "./draft";
import { shouldRedraw, type Prepared } from "./prepare-image";

/** A piece that failed after running this long is a cut, whatever came back. */
export const CUT_MS = 25_000;
/** Retry delays after a failure, then RETRY_EVERY_MS for good. */
export const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000] as const;
export const RETRY_EVERY_MS = 30_000;
export const MIN_PIECE = 128 * 1024;
/** Cuts at one piece size before it is halved; cuts at MIN_PIECE before "too slow". */
export const CUTS_TO_HALVE = 2;
export const CUTS_TO_GIVE_UP = 3;
/** Answered failures in a row before the tile shows RETRY and stops trying by itself. */
export const ANSWERED_TO_STOP = 5;
/** Files sending at once (pieces are one at a time per file). */
export const FILES_AT_ONCE = 2;

export type QueueApi = Pick<FilesApi, "startUpload" | "putUploadPiece" | "putUploadThumb" | "completeUpload" | "getUpload" | "cancelUpload" | "myUploads">;

export interface Tile {
  localId: string;
  roomId: string;
  /** The API's upload id (= the file's id) once started. */
  uploadId?: string;
  state: TileState;
  /** The local preview's address (an object URL of the picked file); absent on a tile rebuilt after a reload. */
  preview?: string;
}

export interface QueueDeps {
  api: QueueApi;
  book: DraftBook;
  prepare(file: Blob, opts: { redraw?: boolean }): Promise<Prepared>;
  /** An address for the local preview (URL.createObjectURL by default where there is one). */
  previewUrl?(file: Blob): string | undefined;
  revokeUrl?(url: string): void;
}

type Phase = "prepare" | "queued" | "start" | "bytes" | "thumb" | "complete" | "done" | "failed";
interface Item extends Tile {
  file?: Blob;
  prepared?: Extract<Prepared, { ok: true }>;
  phase: Phase;
  received: number;
  piece: number;
  cuts: number;
  answered: number;
  backoff: number;
  needsResume: boolean;
  redrawn: boolean;
  running: boolean;
  dead: boolean;
  timer?: ReturnType<typeof setTimeout>;
}
interface Deletion { roomId: string; id: string; backoff: number; timer?: ReturnType<typeof setTimeout>; running: boolean }

class Cut extends Error {}
const SENDING_PHASES: Phase[] = ["start", "bytes", "thumb", "complete"];
const delayFor = (step: number) => BACKOFF_MS[step] ?? RETRY_EVERY_MS;

export interface RoomRestore { fromEarlier: LiveFileView[]; closed: number }

export interface UploadQueue {
  /** Pick one file into a room's tray. Refused at once (the eleventh): the sentence, and no tile. */
  add(roomId: string, file: Blob): { ok: true; localId: string } | { ok: false; sentence: string };
  tiles(roomId: string): Tile[];
  /** The room list's count: pictures still resizing, sending, waiting or checking. */
  uploadingCount(roomId: string): number;
  /** A refusal said once for the room (a GIF, a file the browser can't open, one too big): read and cleared. */
  takeNotice(roomId: string): string | undefined;
  /** The X. */
  remove(roomId: string, localId: string): void;
  retry(localId: string): void;
  /** The browser's `online` event, and the app returning to the front: anything waiting tries now. */
  wake(): void;
  /** On opening a room after a load: rebuild READY tiles from the draft's own ids; cancel this draft's closed uploads. */
  restore(roomId: string): Promise<RoomRestore>;
  /** The from-earlier line's ADD IT and DISCARD. */
  addEarlier(roomId: string, files: LiveFileView[]): void;
  discardEarlier(roomId: string, files: LiveFileView[]): void;
  /** Carry on deleting what this device discarded before a reload. */
  resumeDiscards(): void;
  /** What SEND attaches: READY ids named by the draft and not discarded, in tray order. */
  sendIds(roomId: string): string[];
  /**
   * SEND answered 201: the tray and the draft's pictures go. With `ids` (F1f part 2: the ids that message carried), only
   * those tiles and ids go, so a picture added while the message was on its way stays in the tray, and the draft's
   * text (the composer's own, typed since) is left alone.
   */
  sent(roomId: string, ids?: readonly string[]): void;
  /** SEND answered the attach 400 for ids[index]: that tile becomes the expiry sentence and leaves the draft. */
  attachRefused(roomId: string, uploadId: string): void;
  /**
   * Sign-out: every upload cancelled (best effort), every draft forgotten, every timer stopped. The promise settles when
   * every DELETE has answered or failed (part 2: sign-out waits on it, briefly, so they go out with the cookie).
   */
  cancelAll(): Promise<void>;
  subscribe(fn: () => void): () => void;
}

export function createUploadQueue(deps: QueueDeps): UploadQueue {
  const { api, book } = deps;
  const items: Item[] = [];
  const deletions = new Map<string, Deletion>();
  const notices = new Map<string, string>();
  const restored = new Set<string>();
  const listeners = new Set<() => void>();
  let seq = 0;
  let preparing = false;
  const previewUrl = deps.previewUrl ?? ((f: Blob) => (typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL(f) : undefined));
  const revokeUrl = deps.revokeUrl ?? ((u: string) => { try { URL.revokeObjectURL(u); } catch { /* not ours */ } });

  const notify = () => listeners.forEach((fn) => { try { fn(); } catch { /* a listener must not stop the queue */ } });
  const set = (it: Item, state: TileState) => { it.state = state; notify(); };
  const live = () => items.filter((i) => !i.dead);
  const clearTimer = (x: { timer?: ReturnType<typeof setTimeout> }) => { if (x.timer !== undefined) { clearTimeout(x.timer); x.timer = undefined; } };
  const progress = (it: Item) => ({ sent: it.received, total: it.prepared?.blob.size ?? 0 });

  function drop(it: Item) {
    it.dead = true;
    clearTimer(it);
    if (it.preview) revokeUrl(it.preview);
    const i = items.indexOf(it);
    if (i >= 0) items.splice(i, 1);
  }

  // ---------------------------------------------------------------- the pump

  function pump() {
    if (!preparing) {
      const next = live().find((i) => i.phase === "prepare" && !i.running);
      if (next) void runPrepare(next);
    }
    let sending = live().filter((i) => SENDING_PHASES.includes(i.phase)).length;
    for (const it of live()) {
      if (sending >= FILES_AT_ONCE) break;
      if (it.phase === "queued") { it.phase = "start"; sending++; void drive(it); }
    }
  }

  async function runPrepare(it: Item) {
    preparing = true;
    it.running = true;
    try {
      const p = await deps.prepare(it.file!, { redraw: it.redrawn });
      if (it.dead) return;
      if (!p.ok) {
        // A GIF, a picture this browser can't open, one too big after shrinking: said once, and it stays out of the tray.
        notices.set(it.roomId, p.sentence);
        drop(it);
        notify();
        return;
      }
      it.prepared = p;
      it.phase = "queued";
      set(it, { kind: "sending", sent: 0, total: p.blob.size });
    } catch {
      if (!it.dead) { notices.set(it.roomId, "This browser can't open that picture. Save it as a JPEG or PNG and add it again."); drop(it); notify(); }
    } finally {
      it.running = false;
      preparing = false;
      pump();
    }
  }

  // ---------------------------------------------------------------- one file's run

  async function drive(it: Item) {
    if (it.running || it.dead) return;
    it.running = true;
    clearTimer(it);
    try {
      while (!it.dead && SENDING_PHASES.includes(it.phase)) await step(it);
    } catch (e) {
      if (!it.dead) onError(it, e);
    } finally {
      it.running = false;
      pump();
    }
  }

  async function step(it: Item) {
    const p = it.prepared!;
    if (it.phase === "start") {
      const v = await api.startUpload(it.roomId, { size: p.blob.size });
      it.uploadId = v.id;
      if (it.dead) { discardId(it.roomId, v.id); return; } // X'd while the start was on its way
      book.addUpload(it.roomId, v.id);
      it.received = v.received;
      it.piece = Math.min(it.piece, v.maxPiece);
      it.phase = "bytes";
      set(it, { kind: "sending", ...progress(it) });
      return;
    }
    if (it.phase === "bytes") {
      if (it.needsResume) {
        const u = await api.getUpload(it.uploadId!);
        it.received = u.received;
        it.needsResume = false;
      }
      if (it.received >= p.blob.size) { it.phase = "thumb"; return; }
      const piece = p.blob.slice(it.received, it.received + it.piece);
      const t0 = Date.now();
      let r: { received: number };
      try {
        r = await api.putUploadPiece(it.uploadId!, it.received, piece);
      } catch (e) {
        if (Date.now() - t0 >= CUT_MS) throw new Cut();
        throw e;
      }
      it.received = r.received;
      it.backoff = 0;
      it.answered = 0;
      if (!it.dead) set(it, { kind: "sending", ...progress(it) });
      return;
    }
    if (it.phase === "thumb") {
      if (p.thumb) {
        try { await api.putUploadThumb(it.uploadId!, p.thumb.blob); } catch (e) {
          if (!(e instanceof ApiRequestError)) throw e; // no connection: try again
          // Refused: the picture goes without a thumbnail (the API allows it).
        }
      }
      it.phase = "complete";
      set(it, { kind: "checking" });
      return;
    }
    if (it.phase === "complete") {
      const f = await api.completeUpload(it.uploadId!);
      if (it.dead) return;
      it.phase = "done";
      onReady(it, f);
    }
  }

  function onReady(it: Item, f: FileView) {
    if (isRemovedFile(f)) { fail(it, FILES_SENTENCES.fileNotFound, false); return; }
    set(it, { kind: "ready", file: f });
    if (f.expiresAt) {
      const ms = Math.max(0, Date.parse(f.expiresAt) - Date.now());
      it.timer = setTimeout(() => { it.timer = undefined; expire(it); }, ms);
    }
  }
  function expire(it: Item) {
    if (it.dead) return;
    if (it.uploadId) book.dropUpload(it.roomId, it.uploadId);
    it.phase = "failed";
    set(it, { kind: "expired" });
  }
  function fail(it: Item, sentence: string, retry: boolean) {
    it.phase = "failed";
    clearTimer(it);
    set(it, { kind: "failed", sentence, retry });
  }
  function later(it: Item, ms: number) {
    clearTimer(it);
    it.timer = setTimeout(() => { it.timer = undefined; void drive(it); }, ms);
  }
  function backoff(it: Item) {
    later(it, delayFor(it.backoff));
    it.backoff++;
  }

  function onError(it: Item, e: unknown) {
    if (e instanceof Cut) {
      it.cuts++;
      it.needsResume = true;
      if (it.piece <= MIN_PIECE && it.cuts >= CUTS_TO_GIVE_UP) { fail(it, TOO_SLOW, true); return; }
      if (it.piece > MIN_PIECE && it.cuts >= CUTS_TO_HALVE) { it.piece = Math.max(MIN_PIECE, it.piece / 2); it.cuts = 0; }
      set(it, { kind: "sending", ...progress(it) });
      backoff(it);
      return;
    }
    if (!(e instanceof ApiRequestError)) {
      // No answer at all (offline, a dropped connection): wait, then ask the API where it got to.
      if (it.phase === "bytes") it.needsResume = true;
      set(it, { kind: "waiting", ...progress(it) });
      backoff(it);
      return;
    }
    const s = e.status;
    const sentence = e.message;
    if (s === 409 && it.phase === "bytes" && typeof e.extra.received === "number") {
      it.received = e.extra.received; // a piece sent twice, or a lost answer: carry on from where the API is
      void Promise.resolve().then(() => drive(it));
      return;
    }
    if (s === 409 && it.phase === "complete" && sentence === FILES_SENTENCES.stillChecking) { later(it, (e.extra.retryAfter ?? 1) * 1000); return; }
    if ((s === 429 && sentence === FILES_SENTENCES.slowDown) || s === 503) { later(it, (e.extra.retryAfter ?? 1) * 1000); return; }
    if (s === 404 && it.phase !== "start") {
      // The upload ended on the API (an hour without a byte, a room gone): RETRY starts it again from the first byte.
      if (it.uploadId) book.dropUpload(it.roomId, it.uploadId);
      it.uploadId = undefined; it.received = 0; it.needsResume = false;
      fail(it, sentence, true);
      it.phase = "failed";
      return;
    }
    if (s >= 500 || s === 408) {
      it.answered++;
      if (it.phase === "bytes") it.needsResume = true;
      if (it.answered >= ANSWERED_TO_STOP) { fail(it, sentence, true); return; }
      backoff(it);
      return;
    }
    // A refusal (400, 413, 415, the start's 409s and day 429s): the API's sentence. A completion refusal ended the upload.
    if (it.phase === "complete" && it.uploadId) book.dropUpload(it.roomId, it.uploadId);
    if (it.phase === "complete" && it.prepared && shouldRedraw(it.prepared, sentence, it.redrawn)) {
      it.redrawn = true;
      it.uploadId = undefined; it.received = 0; it.prepared = undefined;
      it.phase = "prepare";
      set(it, { kind: "resizing" });
      return;
    }
    fail(it, sentence, false);
  }

  // ---------------------------------------------------------------- discarding: X, closed, from earlier

  function discardId(roomId: string, id: string) {
    book.discard(roomId, id); // on disk before anything else
    const key = `${roomId} ${id}`;
    if (!deletions.has(key)) deletions.set(key, { roomId, id, backoff: 0, running: false });
    void runDeletion(deletions.get(key)!);
  }
  async function runDeletion(d: Deletion) {
    if (d.running) return;
    d.running = true;
    clearTimer(d);
    try {
      await api.cancelUpload(d.id);
      done(d);
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 404) done(d);
      else {
        const ms = e instanceof ApiRequestError && (e.status === 429 || e.status === 503 || e.status === 409) ? (e.extra.retryAfter ?? 1) * 1000 : delayFor(d.backoff++);
        d.timer = setTimeout(() => { d.timer = undefined; void runDeletion(d); }, ms);
      }
    } finally {
      d.running = false;
    }
  }
  function done(d: Deletion) {
    deletions.delete(`${d.roomId} ${d.id}`);
    book.forgetDiscarded(d.roomId, d.id);
  }

  // ---------------------------------------------------------------- the queue

  const tileOf = (i: Item): Tile => ({ localId: i.localId, roomId: i.roomId, ...(i.uploadId ? { uploadId: i.uploadId } : {}), state: i.state, ...(i.preview ? { preview: i.preview } : {}) });
  const newItem = (roomId: string, fields: Partial<Item>): Item => ({
    localId: `t${++seq}`, roomId, state: { kind: "resizing" }, phase: "prepare", received: 0, piece: FILE_LIMITS.maxPiece, cuts: 0, answered: 0,
    backoff: 0, needsResume: false, redrawn: false, running: false, dead: false, ...fields,
  });

  return {
    add(roomId, file) {
      const problem = pickProblem(live().filter((i) => i.roomId === roomId).length, "other");
      if (problem) return { ok: false, sentence: problem };
      const it = newItem(roomId, { file, preview: previewUrl(file) });
      items.push(it);
      notify();
      pump();
      return { ok: true, localId: it.localId };
    },
    tiles: (roomId) => live().filter((i) => i.roomId === roomId).map(tileOf),
    uploadingCount: (roomId) => live().filter((i) => i.roomId === roomId && ["resizing", "sending", "waiting", "checking"].includes(i.state.kind)).length,
    takeNotice(roomId) { const n = notices.get(roomId); notices.delete(roomId); return n; },
    remove(roomId, localId) {
      const it = items.find((i) => i.localId === localId && i.roomId === roomId);
      if (!it) return;
      if (it.uploadId) discardId(roomId, it.uploadId);
      drop(it);
      notify();
      pump();
    },
    retry(localId) {
      const it = live().find((i) => i.localId === localId);
      if (!it || it.phase !== "failed" || it.state.kind !== "failed" || !it.state.retry) return;
      it.cuts = 0; it.answered = 0; it.backoff = 0;
      it.phase = it.uploadId ? "bytes" : "queued";
      it.needsResume = !!it.uploadId;
      set(it, { kind: "sending", ...progress(it) });
      if (it.phase === "bytes") void drive(it); else pump();
    },
    wake() {
      for (const it of live()) if (it.timer !== undefined && SENDING_PHASES.includes(it.phase)) { clearTimer(it); void drive(it); }
      for (const d of deletions.values()) if (!d.running) void runDeletion(d);
    },
    async restore(roomId) {
      if (restored.has(roomId)) return { fromEarlier: [], closed: 0 };
      restored.add(roomId);
      const mine = await api.myUploads(roomId);
      const r = reconcile(book.get(roomId), mine, Date.now());
      const have = new Set(live().map((i) => i.uploadId));
      for (const f of r.ready) {
        if (have.has(f.id)) continue;
        const it = newItem(roomId, { uploadId: f.id, phase: "done" });
        items.push(it);
        onReady(it, f);
      }
      for (const id of r.closed) discardId(roomId, id);
      for (const id of r.gone) book.dropUpload(roomId, id);
      notify();
      return { fromEarlier: r.fromEarlier, closed: r.closed.length };
    },
    addEarlier(roomId, files) {
      for (const f of files) {
        if (live().some((i) => i.uploadId === f.id)) continue;
        book.addUpload(roomId, f.id);
        const it = newItem(roomId, { uploadId: f.id, phase: "done" });
        items.push(it);
        onReady(it, f);
      }
    },
    discardEarlier(roomId, files) { for (const f of files) discardId(roomId, f.id); },
    resumeDiscards() { for (const { roomId, id } of book.allDiscarded()) discardId(roomId, id); },
    sendIds(roomId) {
      const ready = live().filter((i) => i.roomId === roomId && i.state.kind === "ready" && i.uploadId).map((i) => i.uploadId!);
      return attachableIds(book.get(roomId), ready);
    },
    sent(roomId, ids) {
      if (ids) {
        for (const id of ids) book.dropUpload(roomId, id);
        for (const it of live().filter((i) => i.roomId === roomId && i.uploadId !== undefined && ids.includes(i.uploadId))) drop(it);
        notify();
        return;
      }
      book.sent(roomId);
      for (const it of live().filter((i) => i.roomId === roomId && (i.phase === "done" || i.phase === "failed"))) drop(it);
      notify();
    },
    attachRefused(roomId, uploadId) {
      const it = live().find((i) => i.roomId === roomId && i.uploadId === uploadId);
      book.dropUpload(roomId, uploadId);
      if (it) { clearTimer(it); it.phase = "failed"; set(it, { kind: "expired" }); }
    },
    cancelAll() {
      const asked: Promise<unknown>[] = [];
      for (const it of [...items]) {
        const id = it.uploadId;
        drop(it);
        if (id) asked.push(api.cancelUpload(id).catch(() => { /* best effort: the sweeper ends it within the hour */ }));
      }
      for (const d of deletions.values()) asked.push(api.cancelUpload(d.id).catch(() => undefined));
      for (const d of deletions.values()) clearTimer(d);
      deletions.clear();
      notices.clear();
      restored.clear();
      book.forgetAll();
      notify();
      return Promise.all(asked).then(() => undefined);
    },
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
}
