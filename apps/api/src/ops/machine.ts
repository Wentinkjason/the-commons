// What: OPERATIONS' server readings (ticket d-20261205-082529): this process's uptime and memory, the machine's load
// average, cores and free memory (node:os), free space on the data volume (files/runtime.ts statfsProbe, on
// OPS_DISK_PATH), the database's size (pg_database_size, Postgres only) and the nightly backup's markers (what
// infra/backup.sh leaves in its folder: LAST-OK, BACKUP-FAILED, else the newest dump's time), read through
// BACKUP_STATUS_DIR. Each reading that can't be had says so in words (OPERATIONS_SENTENCES) instead of guessing.
// Why: "everything from server load to ...": the owner reads the box's health from the page instead of a shell.
// How to tell it works: ops/machine.test.ts (the backup markers' three shapes, a missing folder, the parse, os stand-ins).
// What makes it stale: backup.sh's marker lines changing (parseLastOk), the dumps' names, a second database, the API
// moving off one box.
import os from "node:os";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { OPERATIONS_SENTENCES as S, type BackupStatus, type SiteOperations } from "@commons/shared";
import type { Db } from "../db/index.js";
import { statfsProbe, type DiskProbe } from "../files/runtime.js";

/** node:os as the page reads it; tests pass their own. */
export interface OsReadings { loadavg(): number[]; cores(): number; freemem(): number; totalmem(): number; platform: string }
export const realOs: OsReadings = {
  loadavg: () => os.loadavg(),
  cores: () => (typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length),
  freemem: () => os.freemem(),
  totalmem: () => os.totalmem(),
  platform: process.platform,
};

export interface MachineOptions {
  /** Read pg_database_size: server.ts (Postgres) says true; PGlite (dev, tests) has no size to read. */
  databaseSize?: boolean;
  /** The folder on the data volume to statfs (OPS_DISK_PATH; server.ts "/", the container's root = Docker's data disk). */
  diskPath?: string;
  /** A test's disk reading instead of statfs. */
  diskProbe?: DiskProbe;
  /** Where infra/backup.sh's markers can be read (BACKUP_STATUS_DIR, a read-only mount of /var/backups/commons). */
  backupDir?: string;
  os?: OsReadings;
  /** This process's memory (tests pass a fixed one). */
  memoryUsage?: () => { rss: number; heapUsed: number };
}

type Server = Omit<SiteOperations["server"], "responses">;

const ISO_AT_START = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\s+/;

/** LAST-OK's line ("<ISO> backup ok: ... off-box: snapshot <id> ..." or "... off-box: NOT backed up ..."). */
export function parseLastOk(text: string): Pick<BackupStatus, "lastOkAt" | "offBox"> | null {
  const line = text.trim().split("\n")[0] ?? "";
  const at = ISO_AT_START.exec(line);
  if (!at || !/backup ok:/.test(line)) return null;
  const offBox = /off-box: snapshot /.test(line) ? "copied" : /off-box: NOT backed up/.test(line) ? "not copied" : "unknown";
  return { lastOkAt: new Date(at[1]).toISOString(), offBox };
}

/** BACKUP-FAILED's line ("<ISO> backup FAILED: <why>"): the time and the reason (cut to 300 characters). */
export function parseFailed(text: string): { failedAt: string; failure: string } | null {
  const line = text.trim().split("\n")[0] ?? "";
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\s+backup FAILED:\s*(.*)$/.exec(line);
  if (!m) return null;
  return { failedAt: new Date(m[1]).toISOString(), failure: m[2].slice(0, 300) };
}

const readText = async (p: string) => {
  try { return await readFile(p, "utf8"); } catch { return undefined; }
};

/** What the backup folder says, or null when nothing in it can be read. */
export async function readBackup(dir: string | undefined): Promise<BackupStatus | null> {
  if (!dir) return null;
  const okText = await readText(join(dir, "LAST-OK"));
  const failedText = await readText(join(dir, "BACKUP-FAILED"));
  const ok = okText !== undefined ? parseLastOk(okText) : null;
  const failed = failedText !== undefined ? parseFailed(failedText) : null;
  if (ok) return { ...ok, failedAt: failed?.failedAt ?? null, failure: failed?.failure ?? null, source: "markers" };
  // No LAST-OK (a folder from before the markers, or the marker unreadable): the newest dump's file time.
  let newest: number | undefined;
  try {
    for (const name of await readdir(dir)) {
      // 2026-12-22: a sealed night is commons-<stamp>.dump.age (infra/backup.sh with DUMP_PUBLIC_KEY); a .partial never counts.
      if (!/^commons-\d{8}-\d{6}\.dump(\.age)?$/.test(name)) continue;
      const s = await stat(join(dir, name));
      if (newest === undefined || s.mtimeMs > newest) newest = s.mtimeMs;
    }
  } catch { /* the folder can't be listed */ }
  if (newest !== undefined) {
    return { lastOkAt: new Date(newest).toISOString(), offBox: "unknown", failedAt: failed?.failedAt ?? null, failure: failed?.failure ?? null, source: "newest dump" };
  }
  if (failed) return { lastOkAt: null, offBox: "unknown", ...failed, source: "markers" };
  return null;
}

/** The server section but the response times (the ring buffer's). A database read only when `databaseSize`. */
export async function readMachine(db: Db, opts: MachineOptions, processStartedAt: number, now: number): Promise<Server> {
  const o = opts.os ?? realOs;
  const load = o.loadavg();
  const mem = (opts.memoryUsage ?? (() => process.memoryUsage()))();
  const out: Server = {
    uptimeSec: Math.max(0, Math.floor((now - processStartedAt) / 1000)),
    cpu: {
      load1: round2(load[0] ?? 0), load5: round2(load[1] ?? 0), load15: round2(load[2] ?? 0), cores: o.cores(),
      // Windows has no load average (Node answers [0, 0, 0] there).
      measured: o.platform !== "win32",
    },
    memory: { rssBytes: mem.rss, heapUsedBytes: mem.heapUsed, machineFreeBytes: o.freemem(), machineTotalBytes: o.totalmem() },
    disk: null,
    database: null,
    backup: null,
  };
  const probe = opts.diskProbe ?? (opts.diskPath ? statfsProbe(opts.diskPath) : undefined);
  if (!probe) out.diskNote = S.diskNotMeasured;
  else {
    try {
      const d = await probe();
      out.disk = { freeBytes: d.freeBytes, usedPercent: round2(d.usedPercent) };
    } catch {
      out.diskNote = S.diskUnreadable;
    }
  }
  if (opts.databaseSize) {
    const rows = await db.execute(sql`select pg_database_size(current_database())::bigint as n`);
    const list = (Array.isArray(rows) ? rows : (rows as { rows: unknown[] }).rows) as { n: string | number }[];
    out.database = { bytes: Number(list[0]?.n ?? 0) };
  } else out.databaseNote = S.databaseNotMeasured;
  out.backup = await readBackup(opts.backupDir);
  if (!out.backup) out.backupNote = S.backupNotVisible;
  return out;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
