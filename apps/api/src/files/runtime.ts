// What: the files feature as one app holds it (UPLOADS-SPEC F1a): BuildAppOptions.files (FilesOptions: the store, an
// optional clock, limit overrides and the disk probe), and FilesRuntime, which reads the sentinel and the disk at start
// and every 30 s, says whether files are available, and logs an error every 10 minutes while they are not.
// Why: buildApp never reads the environment (server.ts and dev-server.ts do, filesFromEnv below); files are off unless
// a caller passes `files`, and a folder that isn't this database's must stop every file route without stopping chat.
// How to tell it works: files/sentinel.test.ts (the cases through the runtime: available, unavailable, the log line,
// the 503), files/off.test.ts (absent = off), files/limits.test.ts (the disk levels).
// What makes it stale: F1c (the sweeper and the disk levels' refusals read `disk` and `available()`), a second process
// (each keeps its own reading; the rows decide everything that matters), the S3 store (no statfs: inject a probe).
import { statfs } from "node:fs/promises";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/index.js";
import { realClock, type Clock } from "../core/clock.js";
import { checkSentinel, type SentinelResult } from "./sentinel.js";
import { LocalDiskStore } from "./local-store.js";
import { diskLevel, filesLimits, siteBytesFromEnv, type DiskLevels, type DiskReading, type FilesLimits } from "./limits.js";
import type { FileStore } from "./store.js";

/** One reading of the disk under the files folder. */
export type DiskProbe = () => Promise<DiskReading>;

/** BuildAppOptions.files. Absent = files off (every file route the edge's 404; GET /files/config {enabled: false}). */
export interface FilesOptions {
  store: FileStore;
  /** The files clock (default the app's clock). */
  now?: Clock;
  /** Overrides of files/limits.ts FILES_LIMITS (tests, FILES_SITE_MAX_BYTES). */
  limits?: Partial<FilesLimits>;
  /** The disk: a probe (default statfs on a LocalDiskStore's root) and the three levels (default the spec's). */
  disk?: { probe?: DiskProbe; levels?: Partial<DiskLevels> };
}

/** statfs on a folder as a reading: used percent of the blocks, free bytes available to us. */
export function statfsProbe(dir: string): DiskProbe {
  return async () => {
    const s = await statfs(dir);
    const used = s.blocks > 0 ? ((s.blocks - s.bfree) / s.blocks) * 100 : 0;
    return { usedPercent: used, freeBytes: s.bavail * s.bsize };
  };
}

/** The probe dev-server.ts and testing/files.ts inject: a disk half used with plenty free (no level trips). */
export const HALF_USED_DISK: DiskReading = { usedPercent: 50, freeBytes: 100 * 1024 ** 3 };

export type FilesState = "unavailable" | "ok";

export class FilesRuntime {
  readonly store: FileStore;
  readonly now: Clock;
  readonly limits: FilesLimits;
  private readonly probe?: DiskProbe;
  private state: FilesState = "unavailable"; // until the first check says otherwise
  private lastResult?: SentinelResult;
  private lastDisk?: DiskReading;
  private lastAlarmMs = -Infinity;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(opts: FilesOptions, appClock: Clock = realClock) {
    this.store = opts.store;
    this.now = opts.now ?? appClock;
    const disk = { ...(opts.limits?.disk ?? {}), ...(opts.disk?.levels ?? {}) };
    this.limits = filesLimits({ ...opts.limits, ...(Object.keys(disk).length ? { disk: disk as DiskLevels } : {}) });
    this.probe = opts.disk?.probe ?? (opts.store instanceof LocalDiskStore ? statfsProbe(opts.store.root) : undefined);
  }

  /** True when the sentinel matched (or was created or adopted) at the last check. */
  available(): boolean {
    return this.state === "ok";
  }

  /** The last sentinel result (tests, the admin page in F1e). */
  get sentinel(): SentinelResult | undefined {
    return this.lastResult;
  }

  /** The last disk reading, or undefined before the first (or when the probe failed). */
  get disk(): DiskReading | undefined {
    return this.lastDisk;
  }

  /** 0-3: how far the disk is (files/limits.ts diskLevel); 0 before any reading. */
  diskLevel(): 0 | 1 | 2 | 3 {
    return this.lastDisk ? diskLevel(this.lastDisk, this.limits.disk) : 0;
  }

  /**
   * Read the sentinel and the disk now. Never throws: a failed read makes files unavailable (sentinel) or leaves the
   * last reading (disk), and is logged. While unavailable, an error line at most every alarmEveryMs.
   */
  async check(db: Db, log?: FastifyBaseLogger): Promise<void> {
    if (this.running) return this.running; // one at a time
    this.running = (async () => {
      try {
        let result: SentinelResult;
        try {
          result = await checkSentinel(db, this.store, { now: this.now });
        } catch (err) {
          log?.error({ err }, "files sentinel check failed; files are unavailable");
          result = { ok: false, case: "missing", message: "files sentinel check failed" };
        }
        const was = this.state;
        this.state = result.ok ? "ok" : "unavailable";
        this.lastResult = result;
        if (result.ok && (result.case === "created" || result.case === "adopted")) log?.info(result.message);
        if (!result.ok) {
          const ms = this.now().getTime();
          if (was === "ok" || ms - this.lastAlarmMs >= this.limits.alarmEveryMs) {
            this.lastAlarmMs = ms;
            log?.error(result.message);
          }
        } else {
          this.lastAlarmMs = -Infinity;
        }
        if (this.probe) {
          try {
            this.lastDisk = await this.probe();
          } catch (err) {
            log?.error({ err }, "files disk check failed");
          }
        }
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  /** At start, then every checkEveryMs; the timer doesn't keep the process alive. Startup never fails on it. */
  async start(db: Db, log?: FastifyBaseLogger): Promise<void> {
    await this.check(db, log);
    if (this.limits.checkEveryMs > 0) {
      this.timer = setInterval(() => void this.check(db, log), this.limits.checkEveryMs);
      this.timer.unref?.();
    }
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}

/**
 * What server.ts passes as `files`, from the environment: FILES_ENABLED (default off; "1" or "true" turns it on, "0",
 * "false" or empty leave it off, anything else throws) and FILES_DIR (required when on), FILES_SITE_MAX_BYTES (optional).
 */
export function filesFromEnv(env: { FILES_ENABLED?: string; FILES_DIR?: string; FILES_SITE_MAX_BYTES?: string }): FilesOptions | undefined {
  const raw = env.FILES_ENABLED?.trim().toLowerCase() ?? "";
  if (raw === "" || raw === "0" || raw === "false") return undefined;
  if (raw !== "1" && raw !== "true") throw new Error("FILES_ENABLED must be 1 or 0 (true or false)");
  const dir = env.FILES_DIR?.trim();
  if (!dir) throw new Error("FILES_DIR must name the files folder when FILES_ENABLED is on");
  const siteBytes = siteBytesFromEnv(env.FILES_SITE_MAX_BYTES);
  return { store: new LocalDiskStore(dir), ...(siteBytes !== undefined ? { limits: { siteBytes } } : {}) };
}
