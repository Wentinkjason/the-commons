// What: OPERATIONS' server readings (ops/machine.ts): the backup markers infra/backup.sh leaves (LAST-OK with and
// without the off-box copy, BACKUP-FAILED, a folder with only dumps, an empty or missing folder), the lines' parse, and
// readMachine on stand-in os readings, a stand-in disk and PGlite (the database size "not measured here").
// Why: the page must say what it can't see instead of guessing: "not visible from the API" when nothing is readable.
// How to tell it works: `npm test -w apps/api -- ops/machine`.
// What makes it stale: backup.sh's marker lines changing (the samples below are its own format).
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OPERATIONS_SENTENCES as S } from "@commons/shared";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { parseFailed, parseLastOk, readBackup, readMachine, type OsReadings } from "./machine.js";

let db: Db;
let close: () => Promise<void>;
const dirs: string[] = [];
const folder = () => { const d = mkdtempSync(join(tmpdir(), "commons-ops-backup-")); dirs.push(d); return d; };
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => {
  await close?.();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// backup.sh's own lines (infra/backup.sh: `echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $line" > "$OK_MARK"`).
const OK_COPIED = "2026-12-05T03:17:42Z backup ok: /var/backups/commons/commons-20261205-031700.dump (12M, 37 tables with data; 14 kept; files: none (no /srv/commons/files on this box); off-box: snapshot 1a2b3c4d)\n";
const OK_LOCAL = "2026-12-04T03:17:40Z backup ok: /var/backups/commons/commons-20261204-031700.dump (12M, 37 tables with data; 3 kept; files: none (no /srv/commons/files on this box); off-box: NOT backed up off this box (no RESTIC_REPOSITORY in infra/.env); files are NOT backed up off this box)\n";
const FAILED = "2026-12-06T03:17:05Z backup FAILED: only 1500 MB free on /var/backups/commons's disk (needs 2048 MB): nothing was dumped. Make room first\n";

describe("the backup markers", () => {
  it("parses LAST-OK and BACKUP-FAILED as backup.sh writes them", () => {
    expect(parseLastOk(OK_COPIED)).toEqual({ lastOkAt: "2026-12-05T03:17:42.000Z", offBox: "copied" });
    expect(parseLastOk(OK_LOCAL)).toEqual({ lastOkAt: "2026-12-04T03:17:40.000Z", offBox: "not copied" });
    expect(parseLastOk("2026-12-04T03:17:40Z backup ok: something new\n")).toEqual({ lastOkAt: "2026-12-04T03:17:40.000Z", offBox: "unknown" });
    expect(parseLastOk("garbage")).toBeNull();
    expect(parseFailed(FAILED)).toEqual({ failedAt: "2026-12-06T03:17:05.000Z", failure: expect.stringContaining("only 1500 MB free") });
    expect(parseFailed("nope")).toBeNull();
  });

  it("reads the folder: both markers; dumps only; nothing; no folder", async () => {
    const both = folder();
    writeFileSync(join(both, "LAST-OK"), OK_COPIED);
    writeFileSync(join(both, "BACKUP-FAILED"), FAILED);
    expect(await readBackup(both)).toEqual({
      lastOkAt: "2026-12-05T03:17:42.000Z", offBox: "copied", failedAt: "2026-12-06T03:17:05.000Z",
      failure: expect.stringContaining("nothing was dumped"), source: "markers",
    });
    const dumps = folder();
    for (const [name, when] of [["commons-20261201-031700.dump", "2026-12-01T03:17:00Z"], ["commons-20261203-031700.dump", "2026-12-03T03:17:00Z"]] as const) {
      writeFileSync(join(dumps, name), "x");
      utimesSync(join(dumps, name), new Date(when), new Date(when));
    }
    writeFileSync(join(dumps, "notes.txt"), "not a dump");
    expect(await readBackup(dumps)).toEqual({ lastOkAt: "2026-12-03T03:17:00.000Z", offBox: "unknown", failedAt: null, failure: null, source: "newest dump" });
    // 2026-12-22: with a key set, backup.sh keeps the nights sealed (commons-<stamp>.dump.age); a .partial never counts.
    const sealed = folder();
    for (const [name, when] of [["commons-20261201-031700.dump", "2026-12-01T03:17:00Z"], ["commons-20261204-031700.dump.age", "2026-12-04T03:17:00Z"], ["commons-20261205-031700.dump.age.partial", "2026-12-05T03:17:00Z"]] as const) {
      writeFileSync(join(sealed, name), "x");
      utimesSync(join(sealed, name), new Date(when), new Date(when));
    }
    expect(await readBackup(sealed)).toEqual({ lastOkAt: "2026-12-04T03:17:00.000Z", offBox: "unknown", failedAt: null, failure: null, source: "newest dump" });
    expect(await readBackup(folder())).toBeNull();
    expect(await readBackup(join(tmpdir(), "commons-no-such-folder-ops"))).toBeNull();
    expect(await readBackup(undefined)).toBeNull();
  });
});

describe("readMachine", () => {
  const fakeOs: OsReadings = { loadavg: () => [0.5, 0.25, 0.125], cores: () => 2, freemem: () => 1_000, totalmem: () => 4_000, platform: "linux" };
  it("uptime, load, memory, disk, no database size on PGlite, the backup's note", async () => {
    const started = Date.parse("2026-12-10T00:00:00Z");
    const m = await readMachine(db, {
      os: fakeOs, memoryUsage: () => ({ rss: 300, heapUsed: 100 }), diskProbe: async () => ({ usedPercent: 42.123, freeBytes: 9_000 }),
    }, started, started + 90_500);
    expect(m.uptimeSec).toBe(90);
    expect(m.cpu).toEqual({ load1: 0.5, load5: 0.25, load15: 0.13, cores: 2, measured: true });
    expect(m.memory).toEqual({ rssBytes: 300, heapUsedBytes: 100, machineFreeBytes: 1_000, machineTotalBytes: 4_000 });
    expect(m.disk).toEqual({ freeBytes: 9_000, usedPercent: 42.12 });
    expect(m.database).toBeNull();
    expect(m.databaseNote).toBe(S.databaseNotMeasured);
    expect(m.backup).toBeNull();
    expect(m.backupNote).toBe(S.backupNotVisible);
  });

  it("Windows has no load average; no disk path says so; a failing disk says so; asked for, the size is read", async () => {
    const win = await readMachine(db, { os: { ...fakeOs, platform: "win32", loadavg: () => [0, 0, 0] } }, 0, 1_000);
    expect(win.cpu.measured).toBe(false);
    expect(win.disk).toBeNull();
    expect(win.diskNote).toBe(S.diskNotMeasured);
    const bad = await readMachine(db, { os: fakeOs, diskProbe: async () => { throw new Error("EACCES"); } }, 0, 1_000);
    expect(bad.diskNote).toBe(S.diskUnreadable);
    // PGlite answers pg_database_size too; production sets databaseSize (server.ts), so the read is checked here.
    const sized = await readMachine(db, { os: fakeOs, databaseSize: true }, 0, 1_000);
    expect(sized.database?.bytes).toBeGreaterThan(0);
    expect(sized.databaseNote).toBeUndefined();
  });
});
