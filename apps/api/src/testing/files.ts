// Test helper (UPLOADS-SPEC F1a): files on, in a fresh temp folder, for buildApp({db, files: tf.files}). The disk probe
// is the dev server's half-used disk unless a test sets another reading (tf.setDisk). close() destroys every read stream
// the store handed out before the folder is removed (Windows refuses to remove a file that is open), and retries the
// removal (Windows also holds a file a moment after its last handle closes). No Docker anywhere.
// F1d (2026-12-03): uploadPicture, a person's whole upload (start, pieces, thumbnail, complete) through the app, for
// the tests that need a ready file to attach, read or describe.
// Test-only; excluded from the tsc build with the rest of src/testing.
// Stale when: the store gains an S3 twin that tests should run against too; the upload protocol changes.
import { SESSION_COOKIE, type LiveFileView } from "@commons/shared";
import type { buildApp } from "../app.js";
import type { Person } from "./people.js";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalDiskStore } from "../files/local-store.js";
import { HALF_USED_DISK, type FilesOptions } from "../files/runtime.js";
import type { DiskReading } from "../files/limits.js";
import type { Clock } from "../core/clock.js";
import type { FilesLimits } from "../files/limits.js";

export interface TestFiles {
  /** Pass as BuildAppOptions.files. */
  files: FilesOptions;
  store: LocalDiskStore;
  root: string;
  /** The reading the probe answers from now on. */
  setDisk(reading: DiskReading): void;
  /** Close open streams, then remove the folder (retried). */
  close(): Promise<void>;
}

export function testFiles(opts: { now?: Clock; limits?: Partial<FilesLimits>; root?: string } = {}): TestFiles {
  const root = opts.root ?? mkdtempSync(join(tmpdir(), "commons-files-"));
  const store = new LocalDiskStore(root);
  let reading: DiskReading = HALF_USED_DISK;
  return {
    files: {
      store,
      ...(opts.now ? { now: opts.now } : {}),
      // The sentinel and the disk are read by the test (runtime.check) rather than a 30 s timer, unless a test asks.
      // The sweeper likewise: no timer and no run at start (tests call app.fileSweeper.runOnce).
      limits: { checkEveryMs: 0, sweepEveryMs: 0, ...opts.limits },
      disk: { probe: async () => reading },
    },
    store,
    root,
    setDisk: (r) => { reading = r; },
    close: async () => {
      await store.closeStreams();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}

type App = ReturnType<typeof buildApp>;

/** A person's whole upload of `bytes` in `roomId` (pieces of 512 KiB, an optional thumbnail and description). Throws on any refusal. */
export async function uploadPicture(app: App, p: Person, roomId: string, bytes: Buffer, opts: { thumb?: Buffer; alt?: string } = {}): Promise<LiveFileView> {
  const started = await p.req("POST", `rooms/${roomId}/uploads`, { size: bytes.length });
  if (started.statusCode !== 201) throw new Error(`start: ${started.statusCode} ${started.body}`);
  const id = started.json().id as string;
  const send = (url: string, payload: Buffer) => app.inject({
    method: "PUT", url: `/api/v1/${url}`, cookies: { [SESSION_COOKIE]: p.sid },
    headers: { "x-commons": "1", "content-type": "application/octet-stream" }, payload,
  });
  const step = 512 * 1024;
  for (let off = 0; off < bytes.length; off += step) {
    const res = await send(`uploads/${id}/bytes?offset=${off}`, bytes.subarray(off, off + step));
    if (res.statusCode !== 200) throw new Error(`piece: ${res.statusCode} ${res.body}`);
  }
  if (opts.thumb) {
    const res = await send(`uploads/${id}/thumb`, opts.thumb);
    if (res.statusCode !== 204) throw new Error(`thumb: ${res.statusCode} ${res.body}`);
  }
  const done = await p.req("POST", `uploads/${id}/complete`, opts.alt !== undefined ? { alt: opts.alt } : {});
  if (done.statusCode !== 200) throw new Error(`complete: ${done.statusCode} ${done.body}`);
  return done.json() as LiveFileView;
}
