// What: the in-memory parts of models one app holds (MODEL-DOCS-SPEC CAD1c, "Limits" In flight): file uploads in
// flight (2 per member, 2 site-wide since the memory measurement), downloads in flight (4 per member, 8 site-wide), the walk queue (walks run one at
// a time; at most the in-flight uploads wait in it), and the walker itself (injectable, so a test can watch or break it).
// Why: the counters bound the memory an upload or a download can hold (a refused PUT never has its body read, see
// models/gate.ts), and one walk at a time means a burst of uploads never stalls chat and sockets for more than one walk.
// Counts of things in flight live in memory as every limiter does today; everything that must survive a restart is
// counted from rows (rule 8).
// How to tell it works: models/files.test.ts (the 3rd upload from one member is 429, the 5th site-wide 503, a refused
// upload frees its slot; a walker spy never sees two walks at once with 4 PUTs in flight; the 5th download 429).
// CAD1c part 2 (2026-12-03): the budget numbers (the sums themselves are counted from rows, models/budgets.ts), the
// retention numbers and the sweep's cadence, all overridable by tests; the disk probe (statfs on MODELS_DISK_PATH, or an
// injected one) read fresh at a build's start (level 1: 507) and at a file's gate (level 3: 507).
// What makes it stale: a second API process (each keeps its own counters), UPLOADS F1 on the same box (then both read
// one disk monitor, as the spec says), the memory measurement changing MODEL_LIMITS.uploadsSite (which this reads).
// The slot and queue ideas are copied from files/piece-gate.ts and files/runtime.ts (not imported: models keep their own).
import { MODEL_LIMITS, walkStl, type ModelWalk } from "@commons/shared";
import { DEFAULT_DISK_LEVELS, diskLevel, type DiskLevels, type DiskReading } from "../files/limits.js";
import { statfsProbe } from "../files/runtime.js";

/** The numbers this runtime enforces; tests lower some through ModelsRuntimeOptions. */
export interface ModelsRuntimeLimits {
  uploadsPerMember: number;
  uploadsSite: number;
  /** Review card #17: of uploadsSite, the most the MCP door's add_model_build holds at once (mcp/models.ts takeUploadSlot). */
  uploadsSiteMcp: number;
  downloadsPerMember: number;
  downloadsSite: number;
  /** One file's body as sent (the route's bodyLimit and the 413 at a build's start). */
  fileBytes: number;
  /** A download that writes nothing for this long is cut; so is an MCP upload whose body sends nothing for this long. */
  stallMs: number;
  /** An `uploading` build older than this takes no more bytes. */
  uploadMs: number;
  /** CAD1c part 2, the byte budgets (rule 8: counted from rows under MODEL_BYTES_LOCK). */
  modelBytes: number;
  roomBytes: number;
  accountBytes: number;
  siteBytes: number;
  dayBytesAgent: number;
  dayBytesOwnerAgents: number;
  dayBytesPerson: number;
  /** Retention: the newest ready builds kept as the budget allows, every n-th older one, sources past the newest n. */
  keepNewest: number;
  keepEvery: number;
  sourcesKept: number;
  /** The unkeep hold; a deleted model's bytes erased this long after the delete. */
  unkeepHoldMs: number;
  deletedEraseMs: number;
  /** The sweep's cadence (models/sweep.ts); 0: no timer (tests call runOnce). */
  sweepEveryMs: number;
}

/** One reading of the disk the database is on: used percent and free bytes (files/limits.ts DiskReading). */
export type ModelsDiskProbe = () => Promise<DiskReading>;

export interface ModelsRuntimeOptions {
  limits?: Partial<ModelsRuntimeLimits>;
  /** The STL walker (default: @commons/shared walkStl). Tests pass a spy or a broken one. */
  walk?: (bytes: Uint8Array) => ModelWalk;
  /**
   * The disk (UPLOADS-SPEC's levels, files/limits.ts): a probe (default statfs on `path`, MODELS_DISK_PATH; neither
   * given: no reading, level 0) and the levels (default the spec's).
   */
  disk?: { probe?: ModelsDiskProbe; path?: string; levels?: Partial<DiskLevels> };
}

/** Slots of one kind: per member and site-wide. take() is "member" or "site" when full, else a release (safe twice). */
export class Slots {
  private readonly byMember = new Map<string, number>();
  private all = 0;
  constructor(private readonly perMember: () => number, private readonly site: () => number) {}
  get inFlight(): number { return this.all; }
  take(who: string): "member" | "site" | (() => void) {
    const mine = this.byMember.get(who) ?? 0;
    if (mine >= this.perMember()) return "member";
    if (this.all >= this.site()) return "site";
    this.byMember.set(who, mine + 1);
    this.all += 1;
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      this.all -= 1;
      const n = (this.byMember.get(who) ?? 1) - 1;
      if (n > 0) this.byMember.set(who, n);
      else this.byMember.delete(who);
    };
  }
}

/** One at a time, in arrival order. The line is bounded by the upload slots (a walk is only asked for by a held slot). */
export class OneAtATime {
  private busy = false;
  private readonly line: (() => void)[] = [];
  async run<T>(fn: () => Promise<T> | T): Promise<T> {
    if (this.busy) await new Promise<void>((resolve) => this.line.push(resolve));
    else this.busy = true;
    try {
      // A turn of the event loop before the walk: requests that arrived while the last one walked are served first.
      await new Promise<void>((resolve) => setImmediate(resolve));
      return await fn();
    } finally {
      const next = this.line.shift();
      if (next) next(); // the turn passes straight on
      else this.busy = false;
    }
  }
}

export class ModelsRuntime {
  readonly limits: ModelsRuntimeLimits;
  readonly uploads: Slots;
  /** Review card #17: how many of `uploads` the MCP door holds (at most limits.uploadsSiteMcp). */
  readonly mcpUploads: Slots;
  readonly downloads: Slots;
  readonly walks = new OneAtATime();
  private readonly walker: (bytes: Uint8Array) => ModelWalk;
  private readonly probe?: ModelsDiskProbe;
  readonly diskLevels: DiskLevels;
  private lastDisk?: DiskReading;

  constructor(opts: ModelsRuntimeOptions = {}) {
    this.limits = {
      uploadsPerMember: MODEL_LIMITS.uploadsPerMember,
      uploadsSite: MODEL_LIMITS.uploadsSite,
      uploadsSiteMcp: MODEL_LIMITS.uploadsSiteMcp,
      downloadsPerMember: MODEL_LIMITS.downloadsPerMember,
      downloadsSite: MODEL_LIMITS.downloadsSite,
      fileBytes: MODEL_LIMITS.fileBytes,
      stallMs: MODEL_LIMITS.stallMs,
      uploadMs: MODEL_LIMITS.uploadMs,
      modelBytes: MODEL_LIMITS.modelBytes,
      roomBytes: MODEL_LIMITS.roomBytes,
      accountBytes: MODEL_LIMITS.accountBytes,
      siteBytes: MODEL_LIMITS.siteBytes,
      dayBytesAgent: MODEL_LIMITS.dayBytesAgent,
      dayBytesOwnerAgents: MODEL_LIMITS.dayBytesOwnerAgents,
      dayBytesPerson: MODEL_LIMITS.dayBytesPerson,
      keepNewest: MODEL_LIMITS.keepNewest,
      keepEvery: MODEL_LIMITS.keepEvery,
      sourcesKept: MODEL_LIMITS.sourcesKept,
      unkeepHoldMs: MODEL_LIMITS.unkeepHoldMs,
      deletedEraseMs: MODEL_LIMITS.deletedEraseMs,
      sweepEveryMs: 60_000,
      ...opts.limits,
    };
    this.uploads = new Slots(() => this.limits.uploadsPerMember, () => this.limits.uploadsSite);
    // Review card #17: the MCP door's share, counted on its own and taken beside a slot of `uploads` (never instead).
    this.mcpUploads = new Slots(() => Number.POSITIVE_INFINITY, () => this.limits.uploadsSiteMcp);
    this.downloads = new Slots(() => this.limits.downloadsPerMember, () => this.limits.downloadsSite);
    this.walker = opts.walk ?? walkStl;
    this.diskLevels = { ...DEFAULT_DISK_LEVELS, ...opts.disk?.levels };
    const path = opts.disk?.path;
    this.probe = opts.disk?.probe ?? (path ? statfsProbe(path) : undefined);
  }

  /**
   * The disk's level now (0-3, files/limits.ts diskLevel): a fresh reading each time it is asked (a build's start and a
   * file's gate; statfs is one syscall), the last good reading when the probe fails, 0 with no probe at all.
   */
  async diskLevel(): Promise<0 | 1 | 2 | 3> {
    if (!this.probe) return 0;
    try {
      this.lastDisk = await this.probe();
    } catch {
      /* keep the last reading */
    }
    return this.lastDisk ? diskLevel(this.lastDisk, this.diskLevels) : 0;
  }

  /** The walker, through the queue: never two at once. */
  walk(bytes: Uint8Array): Promise<ModelWalk> {
    return this.walks.run(() => this.walker(bytes));
  }
}
