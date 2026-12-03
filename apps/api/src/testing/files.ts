// Test helper (UPLOADS-SPEC F1a): files on, in a fresh temp folder, for buildApp({db, files: tf.files}). The disk probe
// is the dev server's half-used disk unless a test sets another reading (tf.setDisk). close() destroys every read stream
// the store handed out before the folder is removed (Windows refuses to remove a file that is open), and retries the
// removal (Windows also holds a file a moment after its last handle closes). No Docker anywhere.
// Test-only; excluded from the tsc build with the rest of src/testing.
// Stale when: the store gains an S3 twin that tests should run against too.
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
      limits: { checkEveryMs: 0, ...opts.limits },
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
