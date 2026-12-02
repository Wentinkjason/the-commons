// What: an exclusive lock file inside a PGlite data directory (`commons.lock`: the holder's pid, who it is, a token).
// dev-server.ts takes it before it opens the directory and gives it back when it stops; the operator CLIs
// (cli/store.ts: make-admin now, A8's convert later) take it before they open the store and refuse while it is held.
// Why: PGlite 0.6.1 has no lock of its own: a second process opens a directory another holds with no error, and the
// two never see each other's writes (verified by the repair finding: a row the second process inserted was invisible to
// the first, which kept writing its own state). The CLIs' health check on PORT/HOST only finds an API on the port the
// CLI's shell names, so it can't be the only guard.
// How to tell it works: cli/make-admin.test.ts "a store another process holds ..." (a held lock refuses, a release
// frees it, a lock left by a process that has exited is taken over). PGlite ignores the extra file, initdb included (checked on
// 0.6.1 by hand when written: a directory holding only the lock initialises and reopens with its data).
// What makes it stale: PGlite gaining its own directory lock (then this is a second, harmless one), an API that opens
// the directory without calling lockPgliteDir, or pid reuse (a dead holder's pid taken by an unrelated process makes the
// lock look held: the message says which file to delete once nothing is running).
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

export const PGLITE_LOCK_FILE = "commons.lock";

interface Holder { pid: number; who: string; token: string }

function readHolder(path: string): Holder | null {
  try {
    const h = JSON.parse(readFileSync(path, "utf8")) as Partial<Holder>;
    return typeof h.pid === "number" && typeof h.who === "string" ? { pid: h.pid, who: h.who, token: String(h.token ?? "") } : null;
  } catch {
    return null;
  }
}

/** True when a process with this pid exists (EPERM: it exists but isn't ours). */
function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Take the directory's lock for `who` ("dev-server", "cli"), or throw naming the holder. A lock whose holder process
 * has exited (a crash) is taken over; an unreadable one is treated as held. Returns the release function (idempotent;
 * removes the file only while it is still this holder's).
 */
export function lockPgliteDir(dir: string, who: string): () => void {
  const path = join(dir, PGLITE_LOCK_FILE);
  const me: Holder = { pid: process.pid, who, token: randomUUID() };
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd: number;
    try {
      fd = openSync(path, "wx");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const holder = readHolder(path);
      if (!holder || processAlive(holder.pid)) {
        const by = holder ? `${holder.who} (pid ${holder.pid})` : "another process";
        throw new Error(`The store at ${dir} is in use by ${by}. Stop it first; if nothing is running, delete ${path}.`);
      }
      try {
        unlinkSync(path); // its holder is gone: take it over
      } catch {
        // someone else took it over first; the next attempt sees theirs
      }
      continue;
    }
    try {
      writeSync(fd, JSON.stringify(me));
    } finally {
      closeSync(fd);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (readHolder(path)?.token !== me.token) return;
      try {
        unlinkSync(path);
      } catch {
        // already gone
      }
    };
  }
  throw new Error(`The store at ${dir} is in use by another process. Stop it first; if nothing is running, delete ${path}.`);
}
