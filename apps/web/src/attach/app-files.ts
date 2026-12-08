// What: the composer's pictures for ONE signed-in person in this browser (UPLOADS-SPEC F1f part 2): the draft book
// (draft.ts, localStorage `commons.draft.<userId>.<roomId>`), the upload queue (upload-queue.ts, one per app, keyed by
// room), the files config (GET /files/config, read once; `enabled: false` hides the + button so F0's sentence shows),
// and the browser's events: `online` and the tab coming back to the front call queue.wake(); the tab going to the back
// and `pagehide` call book.flush() (the 300 ms draft write must not be lost to a reload or a closed tab). It also starts
// the DELETEs this device still owes (queue.resumeDiscards) the moment it is made.
// appFilesFor(userId) keeps exactly one: a second person signing in here ends the first one's (uploads cancelled,
// drafts forgotten). endAppFiles() is sign-out: every upload cancelled and every draft forgotten; it resolves once the
// DELETEs have answered (auth waits on it for at most SIGN_OUT_WAIT_MS before logging out, so they carry the cookie).
// Why in the app and not the room view: the spec's "the queue lives in the app": tapping another room keeps every
// upload running, and the room list reads "2 pictures uploading" from the same queue.
// How to tell it works: attach/app-files.test.ts (a fake window: online and visible wake, hidden and pagehide flush,
// one per person, sign-out cancels and forgets, a failed config is "off" and is asked again).
// What makes it stale: sign-out moving out of auth.tsx; the files config coming from anywhere but the API (since DEPLOY
// step 18 part C, client.ts's HTTP_FILES_READY is true: the real API's FILES_ENABLED decides whether the + shows).
import type { FilesConfig } from "@commons/shared";
import type { FilesApi } from "../api/files";
import { createDraftBook, deviceStore, type DraftBook, type DraftStorage } from "./draft";
import { browserPrepareEnv, prepareImage, type Prepared } from "./prepare-image";
import { createUploadQueue, type UploadQueue } from "./upload-queue";

/** How long sign-out waits for the uploads' DELETEs before it logs out anyway (the sweeper ends what is left). */
export const SIGN_OUT_WAIT_MS = 1500;

export type AppFilesApi = Pick<FilesApi,
  "filesConfig" | "startUpload" | "putUploadPiece" | "putUploadThumb" | "completeUpload" | "getUpload" | "cancelUpload" | "myUploads" | "roomFileUsage">;

/** The parts of `window` and `document` this listens to (a fake in tests). */
export interface AppFilesWindow {
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  /** document.visibilityState. */
  visible(): boolean;
  /** document's own visibilitychange target (window does not get it). */
  doc?: { addEventListener(type: string, fn: () => void): void; removeEventListener(type: string, fn: () => void): void };
}

export interface AppFilesDeps {
  api: AppFilesApi;
  userId: string;
  store?: DraftStorage;
  win?: AppFilesWindow;
  prepare?: (file: Blob, opts: { redraw?: boolean }) => Promise<Prepared>;
}

export interface AppFiles {
  readonly userId: string;
  readonly api: AppFilesApi;
  readonly book: DraftBook;
  readonly queue: UploadQueue;
  /** The config as last read; undefined until it answers (the + button waits for it: never shown early). */
  config(): FilesConfig | undefined;
  /** Files are on for this person (config read and enabled). */
  enabled(): boolean;
  /** Read the config (once; again only after a failure). */
  loadConfig(): Promise<FilesConfig>;
  /** Called when the config changes (React re-renders on it). */
  onConfig(fn: () => void): () => void;
  /** Sign-out: cancel and forget everything, stop listening. */
  end(): Promise<void>;
}

const OFF: FilesConfig = { enabled: false };

export function createAppFiles(deps: AppFilesDeps): AppFiles {
  const book = createDraftBook({ store: deps.store, userId: deps.userId });
  const env = deps.prepare ? undefined : browserPrepareEnv();
  const queue = createUploadQueue({
    api: deps.api,
    book,
    prepare: deps.prepare ?? ((file, opts) => prepareImage(file, env!, opts)),
  });
  let config: FilesConfig | undefined;
  let asking: Promise<FilesConfig> | undefined;
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((fn) => { try { fn(); } catch { /* a listener must not stop the rest */ } });

  const win = deps.win;
  const onOnline = () => queue.wake();
  const onVisibility = () => { if (win?.visible()) queue.wake(); else book.flush(); };
  const onPageHide = () => book.flush();
  win?.addEventListener("online", onOnline);
  win?.addEventListener("pagehide", onPageHide);
  (win?.doc ?? win)?.addEventListener("visibilitychange", onVisibility);
  let ended = false;

  // DELETEs this device still owes from before a reload (an X while offline, then the page closed).
  queue.resumeDiscards();

  const self: AppFiles = {
    userId: deps.userId,
    api: deps.api,
    book,
    queue,
    config: () => config,
    enabled: () => !!config?.enabled,
    loadConfig() {
      if (config) return Promise.resolve(config);
      if (!asking) {
        // Through a promise, so even an API without the call (a test's fake) answers "off" instead of throwing in a render.
        asking = Promise.resolve().then(() => deps.api.filesConfig()).then(
          (c) => { if (!ended) { config = c; tell(); } return c; },
          // No answer: off for now (the + button stays away), and asked again next time a composer opens.
          () => { asking = undefined; return OFF; },
        );
      }
      return asking;
    },
    onConfig(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    end() {
      if (ended) return Promise.resolve();
      ended = true;
      win?.removeEventListener("online", onOnline);
      win?.removeEventListener("pagehide", onPageHide);
      (win?.doc ?? win)?.removeEventListener("visibilitychange", onVisibility);
      listeners.clear();
      return queue.cancelAll();
    },
  };
  return self;
}

// ---------------------------------------------------------------- the one for this browser

let current: AppFiles | undefined;
const changed = new Set<() => void>();

function browserWindow(): AppFilesWindow | undefined {
  if (typeof window === "undefined" || typeof document === "undefined") return undefined;
  return {
    addEventListener: (t, fn) => window.addEventListener(t, fn),
    removeEventListener: (t, fn) => window.removeEventListener(t, fn),
    visible: () => document.visibilityState === "visible",
    doc: { addEventListener: (t, fn) => document.addEventListener(t, fn), removeEventListener: (t, fn) => document.removeEventListener(t, fn) },
  };
}

/**
 * This browser's AppFiles for `userId`, made on first use. A different person ends the last one's first. `make` is for
 * tests; the app passes the API and lets the rest default to this browser's.
 * Called while a component renders (AttachTray.tsx useAppFiles), so nothing that sets another component's state runs
 * here: the onAppFilesChange listeners (the room list's UploadingLine) and the old one's end() (its queue tells its
 * subscribers) wait for a microtask, after the render. Doing them at once was React's "Cannot update a component
 * (UploadingLine) while rendering a different component (RoomView)" (e2e/dm-smoke.mjs, 2026-12-03).
 */
export function appFilesFor(userId: string, api: AppFilesApi, make: (d: AppFilesDeps) => AppFiles = createAppFiles): AppFiles {
  if (current?.userId === userId) return current;
  const was = current;
  const made = make({ api, userId, store: deviceStore(), win: browserWindow() });
  current = made;
  queueMicrotask(() => {
    if (was) void was.end();
    if (current === made) changed.forEach((fn) => fn());
  });
  return made;
}

/** The current one, if someone is signed in and a page asked for it. */
export const currentAppFiles = (): AppFiles | undefined => current;

/** Told when the current AppFiles is made or ended (the room list's line follows it). */
export function onAppFilesChange(fn: () => void): () => void { changed.add(fn); return () => { changed.delete(fn); }; }

/**
 * Sign-out: cancel every upload and forget every draft. Resolves when the DELETEs answered, or after `waitMs`, whichever
 * is first, so a slow network never holds the sign-out up for long.
 */
export async function endAppFiles(waitMs = SIGN_OUT_WAIT_MS): Promise<void> {
  const was = current;
  current = undefined;
  changed.forEach((fn) => fn());
  if (!was) {
    // Nobody opened a room this load, but a draft from before a reload may still be on the device: it goes too.
    createDraftBook({ store: deviceStore(), userId: "" }).forgetAll();
    return;
  }
  await Promise.race([was.end(), new Promise<void>((r) => setTimeout(r, waitMs))]);
}
