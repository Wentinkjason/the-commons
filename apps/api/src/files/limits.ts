// What: every number in UPLOADS-SPEC "Limits" (one piece, one file, a picture, a thumbnail, a message, a person, a room,
// the site, at once, the disk, the clocks), in one object the files services read (FilesLimits), and diskLevel(), the
// rule that turns one disk reading into "how far uploads must stop". The numbers a client may know come from
// packages/shared FILE_LIMITS, so the web and the API can't disagree; the sentences live there too (FILES_SENTENCES).
// Why: limits are counted from rows (rule 8) and checked in several slices (F1c's start, pieces and sweeper, F1d's
// streams, F1e's removal clock); one table keeps each number written once.
// How to tell it works: files/limits.test.ts (every row of the spec's table, the override rule, the disk levels).
// What makes it stale: F1i (an animated GIF's 5 MiB, 2048 px, 1000 frames), F2 (a text file's 1 MiB), F3 (agents' own
// day allowance and starts a minute), or a number changed in the spec (change it here and in FILE_LIMITS).
import { FILE_LIMITS } from "@commons/shared";

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** One disk level: it trips only when used percent is at or past `percent` AND free space is under `freeBelow` bytes. */
export interface DiskLevel { percent: number; freeBelow: number }
/** The three levels: 1 stops new starts, 2 sweeps now and alarms, 3 stops pieces and completes too. */
export interface DiskLevels { stop: DiskLevel; low: DiskLevel; full: DiskLevel }
/** One reading of the disk the files folder is on (statfs, or an injected probe). */
export interface DiskReading { usedPercent: number; freeBytes: number }

export const DEFAULT_DISK_LEVELS: DiskLevels = {
  stop: { percent: 85, freeBelow: 8 * GiB },
  low: { percent: 90, freeBelow: 5 * GiB },
  full: { percent: 95, freeBelow: 3 * GiB },
};

export const FILES_LIMITS = {
  // One piece, one file, a picture, a thumbnail, a message (the client's numbers, from packages/shared)
  pieceBytes: FILE_LIMITS.maxPiece,
  fileBytes: FILE_LIMITS.fileBytes,
  maxSide: FILE_LIMITS.maxSide,
  thumbSide: FILE_LIMITS.thumbSide,
  thumbBytes: FILE_LIMITS.thumbBytes,
  /** A thumbnail's aspect ratio must be within 2% of its picture's, or within 2 pixels. */
  thumbAspect: 0.02,
  thumbAspectPx: 2,
  perMessage: FILE_LIMITS.perMessage,
  altMax: FILE_LIMITS.altMax,
  removeReasonMin: FILE_LIMITS.removeReasonMin,
  removeReasonMax: FILE_LIMITS.removeReasonMax,
  // A person, rolling 24 h; a person at once
  dayBytes: FILE_LIMITS.dayBytes,
  dayFiles: FILE_LIMITS.dayFiles,
  startsPerMinute: 30,
  openUploads: FILE_LIMITS.openUploads,
  piecesInFlightPerPerson: 2,
  contentStreamsPerPerson: 6,
  // A room (one person's share: the larger of a quarter and the limit divided by the people in it)
  roomBytes: FILE_LIMITS.roomBytes,
  dmBytes: FILE_LIMITS.dmBytes,
  // The site (FILES_SITE_MAX_BYTES; 10 GiB on a 40 GB disk)
  siteBytes: 10 * GiB,
  // At once, site-wide
  piecesInFlight: 8,
  completionsAtOnce: 1,
  completionsWaiting: 8,
  contentStreams: 32,
  /** A content or thumb stream that writes no byte to its socket for this long is cut. */
  stallMs: 30_000,
  /** The quota lock and the message-order lock wait at most this long (then 503). */
  lockWaitMs: 2_000,
  // Clocks
  /** No byte this long after the start ends an upload. */
  firstByteMs: 10 * MINUTE,
  /** No new byte this long ends an upload. */
  idleMs: HOUR,
  /** A `checking` row this old (a crash) goes back to `uploading`. */
  checkingStuckMs: 10 * MINUTE,
  /** A finished, unattached file is removed (expired) this long after completion. */
  unattachedMs: DAY,
  /** The undo window after a removal. */
  undoMs: HOUR,
  /** A description can be changed this long after the picture was attached. */
  altWindowMs: 15 * MINUTE,
  /** The sweeper's cadence. */
  sweepEveryMs: 5 * MINUTE,
  /** A removed, purged or held row's marker is re-checked this often. */
  markerRecheckMs: DAY,
  /** gone rows, and purged rows with no unit, are kept this long (so the daily count can't be dodged). */
  keepGoneMs: DAY,
  /** tmp/ entries with no live row are deleted after this long. */
  tmpMaxAgeMs: 48 * HOUR,
  /** The sentinel and the disk are read this often. */
  checkEveryMs: 30_000,
  /** A start needs a good disk reading no older than this (a probe failing longer than this stops new reservations). */
  diskStaleMs: 5 * MINUTE,
  /** While files are unavailable, or the disk is past level 2, an error line this often. */
  alarmEveryMs: 10 * MINUTE,
  // The disk
  disk: DEFAULT_DISK_LEVELS,
};
export type FilesLimits = typeof FILES_LIMITS;

/**
 * The limits with a test's or the environment's overrides (BuildAppOptions.files.limits): known keys only (an unknown
 * one throws, as core/limits.ts does for bucket names), numbers whole and not negative.
 */
export function filesLimits(overrides: Partial<FilesLimits> = {}): FilesLimits {
  const out: FilesLimits = { ...FILES_LIMITS, disk: { ...FILES_LIMITS.disk } };
  for (const [k, v] of Object.entries(overrides)) {
    if (!(k in FILES_LIMITS)) throw new Error(`files limits: unknown limit ${k}`);
    if (k === "disk") {
      out.disk = { ...out.disk, ...(v as Partial<DiskLevels>) };
      continue;
    }
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(`files limits: ${k} must be a number not below 0`);
    (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/**
 * FILES_SITE_MAX_BYTES as server.ts reads it: unset or empty is the default (10 GiB); anything but a whole number of
 * bytes above 0 throws (the server prints it and stops rather than guess).
 */
export function siteBytesFromEnv(raw: string | undefined): number | undefined {
  const s = raw?.trim();
  if (!s) return undefined;
  if (!/^\d+$/.test(s) || !Number.isSafeInteger(Number(s)) || Number(s) < 1) {
    throw new Error("FILES_SITE_MAX_BYTES must be a whole number of bytes above 0");
  }
  return Number(s);
}

/** How far a reading has gone: 0 (fine), 1 (new starts stop), 2 (sweep now, alarm), 3 (pieces and completes stop too). */
export function diskLevel(r: DiskReading, levels: DiskLevels = DEFAULT_DISK_LEVELS): 0 | 1 | 2 | 3 {
  const trips = (l: DiskLevel) => r.usedPercent >= l.percent && r.freeBytes < l.freeBelow;
  if (trips(levels.full)) return 3;
  if (trips(levels.low)) return 2;
  if (trips(levels.stop)) return 1;
  return 0;
}

/** One person's share of a room: the larger of a quarter of the room's limit and the limit divided by its people. */
export function personShare(roomLimit: number, people: number): number {
  return Math.max(Math.floor(roomLimit / 4), Math.floor(roomLimit / Math.max(1, people)));
}
