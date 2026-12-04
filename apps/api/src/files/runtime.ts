// What: the files feature as one app holds it (UPLOADS-SPEC F1a): BuildAppOptions.files (FilesOptions: the store, an
// optional clock, limit overrides and the disk probe), and FilesRuntime, which reads the sentinel and the disk at start
// and every 30 s, says whether files are available, and logs an error every 10 minutes while they are not.
// Why: buildApp never reads the environment (server.ts and dev-server.ts do, filesFromEnv below); files are off unless
// a caller passes `files`, and a folder that isn't this database's must stop every file route without stopping chat.
// How to tell it works: files/sentinel.test.ts (the cases through the runtime: available, unavailable, the log line,
// the 503), files/off.test.ts (absent = off), files/limits.test.ts (the disk levels).
// F1c part 1 (2026-12-03): the in-memory parts of the upload protocol live here too, one set per app: the pieces in
// flight (per person and site-wide, taken by files/piece-gate.ts before a body is read), the completion queue (one
// walking, at most 8 waiting), the 30-starts-a-minute window, readDisk() (the start's fresh reading) and the temp
// folder's paths (tempPaths).
// F1c part 2 (2026-12-03): onDiskChecked, so the sweeper (files/sweep.ts) hears each reading's level (level 2: sweep now,
// alarm every 10 minutes).
// F1d (2026-12-03): `streams`, the content and thumb streams in flight (6 a person, 32 site-wide; models/runtime.ts's
// Slots class), taken by files/routes.ts after the file is found and freed when the answer ends or its socket closes.
// Upload integrity (2026-12-04): `uploadLocks` (KeyedLock), one writer at a time per upload, so a piece is written only
// by the request that still finds `received` at its offset; and the disk reading's time (diskFresh): with no good
// reading for diskStaleMs (5 minutes), new starts are refused instead of reserving space nobody measured.
// What makes it stale: the admin page (F1e: shows the level and the sweeper's counts), a second process (each keeps its own
// reading and its own counters, as every limiter today; the rows decide everything that matters), the S3 store (no
// statfs: inject a probe; temp bytes then need a local folder of their own, see tmpRoot).
import { statfs } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/index.js";
import { msClock, realClock, type Clock } from "../core/clock.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { checkSentinel, type SentinelResult } from "./sentinel.js";
import { LocalDiskStore } from "./local-store.js";
import { diskLevel, filesLimits, siteBytesFromEnv, type DiskLevels, type DiskReading, type FilesLimits } from "./limits.js";
import { tempNames, type FileStore } from "./store.js";
import { Slots } from "../models/runtime.js";

/**
 * At most `running` at once and `maxWaiting` in line (UPLOADS-SPEC F1c: one completion walking, 8 waiting). enter()
 * is null when the line is full; otherwise it resolves, in arrival order, to a leave function (safe to call twice).
 */
export class TurnQueue {
  private active = 0;
  private readonly line: (() => void)[] = [];
  constructor(private readonly running: number, private readonly maxWaiting: number) {}
  get busy(): number { return this.active; }
  get waiting(): number { return this.line.length; }
  enter(): Promise<() => void> | null {
    if (this.active < this.running) {
      this.active += 1;
      return Promise.resolve(this.leaver());
    }
    if (this.line.length >= this.maxWaiting) return null;
    return new Promise((resolve) => this.line.push(() => resolve(this.leaver())));
  }
  private leaver(): () => void {
    let left = false;
    return () => {
      if (left) return;
      left = true;
      const next = this.line.shift();
      if (next) next(); // the turn passes straight on; `active` is unchanged
      else this.active -= 1;
    };
  }
}

/**
 * One holder at a time per key, in arrival order (an upload's id: files/uploads.ts writePiece, putThumb, the completion's
 * claim and cancel's temp cleanup). run() waits for the key's earlier holders, runs `fn`, and frees the key however
 * `fn` ends; a key with no holder keeps no entry.
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();
  /** Keys held or waited for now (tests). */
  get size(): number { return this.tails.size; }
  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve();
    let free!: () => void;
    const mine = new Promise<void>((resolve) => { free = resolve; });
    const tail = before.then(() => mine);
    this.tails.set(key, tail);
    await before;
    try {
      return await fn();
    } finally {
      free();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

/** Temp paths of one upload (not store keys: UPLOADS-SPEC F1a, under root/tmp). */
export interface TempPaths {
  /** The pieces, written at their offsets: tmp/<32 hex>. */
  original: string;
  /** The walked copy of the original, put into the store: tmp/<32 hex>.w. */
  walked: string;
  /** The thumbnail as sent, while it is walked: tmp/<32 hex>.t.in. */
  thumbIn: string;
  /** The thumbnail after a walk at PUT time (walked again at complete): tmp/<32 hex>.t. */
  thumb: string;
  /** A thumbnail's walked copy (PUT's, then complete's): tmp/<32 hex>.tw. */
  thumbWalked: string;
}

declare module "fastify" {
  interface FastifyInstance {
    /** The app's files runtime, or null with files off (app.ts; tests read its counters). */
    filesRuntime: FilesRuntime | null;
  }
}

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
  /** Called after every check's disk reading with the level (F1c part 2: the sweeper sweeps now at level 2). */
  private readonly diskWatchers: ((level: 0 | 1 | 2 | 3) => void)[] = [];
  private state: FilesState = "unavailable"; // until the first check says otherwise
  private lastResult?: SentinelResult;
  private lastDisk?: DiskReading;
  /** When lastDisk was read (the files clock); -Infinity before the first good reading. */
  private lastDiskAtMs = -Infinity;
  private lastAlarmMs = -Infinity;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  /** Pieces in flight (PUT bytes and thumb), by person, and in all. Taken before the body is read. */
  private readonly piecesByPerson = new Map<string, number>();
  private piecesAll = 0;
  /** One completion walks at a time, at most completionsWaiting in line. */
  readonly completions: TurnQueue;
  /** 30 starts a minute per person (in memory, like every limiter today). */
  readonly starts: LoginLimiter;
  /** F1d: content and thumb streams in flight, 6 a person and 32 site-wide (a HEAD takes none). */
  readonly streams: Slots;
  /**
   * One writer at a time per upload (its id): a piece's write, a thumbnail's, the completion's claim and a cancel's temp
   * cleanup, each checking the row again once it holds the lock. In memory, so it serializes one process: a second API
   * process would need the row held FOR UPDATE across the write instead.
   */
  readonly uploadLocks = new KeyedLock();

  constructor(opts: FilesOptions, appClock: Clock = realClock) {
    this.store = opts.store;
    this.now = opts.now ?? appClock;
    const disk = { ...(opts.limits?.disk ?? {}), ...(opts.disk?.levels ?? {}) };
    this.limits = filesLimits({ ...opts.limits, ...(Object.keys(disk).length ? { disk: disk as DiskLevels } : {}) });
    this.probe = opts.disk?.probe ?? (opts.store instanceof LocalDiskStore ? statfsProbe(opts.store.root) : undefined);
    this.completions = new TurnQueue(this.limits.completionsAtOnce, this.limits.completionsWaiting);
    this.starts = new LoginLimiter(this.limits.startsPerMinute, 60_000, msClock(this.now));
    this.streams = new Slots(() => this.limits.contentStreamsPerPerson, () => this.limits.contentStreams);
  }

  /** Pieces in flight now (tests: files/gates.test.ts). */
  get piecesInFlight(): { all: number; byPerson: ReadonlyMap<string, number> } {
    return { all: this.piecesAll, byPerson: this.piecesByPerson };
  }

  /**
   * Take a piece slot for `who`: "person" past piecesInFlightPerPerson for them, "site" past piecesInFlight in all
   * (checked in that order, UPLOADS-SPEC F1c), else a release function that frees the slot once however often called.
   */
  takePiece(who: string): "person" | "site" | (() => void) {
    const mine = this.piecesByPerson.get(who) ?? 0;
    if (mine >= this.limits.piecesInFlightPerPerson) return "person";
    if (this.piecesAll >= this.limits.piecesInFlight) return "site";
    this.piecesByPerson.set(who, mine + 1);
    this.piecesAll += 1;
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      this.piecesAll -= 1;
      const n = (this.piecesByPerson.get(who) ?? 1) - 1;
      if (n > 0) this.piecesByPerson.set(who, n);
      else this.piecesByPerson.delete(who);
    };
  }

  /** The folder temp bytes live in: the local store's root (F1 has no other store; S3 will need a folder of its own). */
  get tmpRoot(): string {
    if (!(this.store instanceof LocalDiskStore)) throw new Error("files: temp bytes need a LocalDiskStore (F1)");
    return this.store.root;
  }

  /** An upload's temp paths (TempPaths). */
  tempPaths(fileId: string): TempPaths {
    const t = tempNames(fileId);
    const at = (name: string) => join(this.tmpRoot, ...name.split("/"));
    const original = at(t.original);
    return { original, walked: `${original}.w`, thumbIn: `${at(t.thumb)}.in`, thumb: at(t.thumb), thumbWalked: `${original}.tw` };
  }

  /** One probe; a good reading is kept with its time, a failed one is logged and leaves the last. */
  private async probeDisk(log?: FastifyBaseLogger): Promise<void> {
    if (!this.probe) return;
    try {
      this.lastDisk = await this.probe();
      this.lastDiskAtMs = this.now().getTime();
    } catch (err) {
      log?.error({ err }, "files disk check failed");
    }
  }

  /** Read the disk now (a start reads it before its transaction, UPLOADS-SPEC F1c "Disk"); a failed read keeps the last. */
  async readDisk(log?: FastifyBaseLogger): Promise<DiskReading | undefined> {
    await this.probeDisk(log);
    return this.lastDisk;
  }

  /**
   * Whether the disk reading is recent enough to reserve space on: a good reading no older than diskStaleMs. A probe that
   * fails from the start, or keeps failing past that grace, leaves none, and a start then refuses (files/uploads.ts
   * startUpload). True when there is no probe at all (a store with no disk to read: nothing to go stale).
   */
  diskFresh(): boolean {
    if (!this.probe) return true;
    return this.lastDisk !== undefined && this.now().getTime() - this.lastDiskAtMs <= this.limits.diskStaleMs;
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
        await this.probeDisk(log);
        const level = this.diskLevel();
        for (const w of this.diskWatchers) {
          try {
            w(level);
          } catch (err) {
            log?.error({ err }, "files disk watcher failed");
          }
        }
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  /** Hear every check's disk level (files/sweep.ts FileSweeper.watchDisk). A watcher that throws is logged, not fatal. */
  onDiskChecked(fn: (level: 0 | 1 | 2 | 3) => void): void {
    this.diskWatchers.push(fn);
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
