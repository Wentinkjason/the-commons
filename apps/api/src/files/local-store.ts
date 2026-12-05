// What: LocalDiskStore(root), the FileStore on a local folder (UPLOADS-SPEC F1a): key -> root/<key>, refusing any key
// that isn't lower-case letters, digits and slashes (files/store.ts isStoreKey); `put` writes root/tmp/put-<random>,
// fsyncs it and renames it over the key, then fsyncs the key's folder and each folder above it that gained a name
// (syncDir; not on Windows), so a ready row committed after a put never points at a rename a power loss undid; the
// sentinel is root/.commons-files. `move` (a hold, a release) flushes the same way after its rename, and the folder the
// name left (2026-12-04 repair: it flushed nothing, so a committed hold or release could point at an undone rename).
// Why: local disk is the whole of F1's storage (no object server on the box; MinIO dropped, see the spec). A bind mount
// keeps the objects plain files that restic and `files:check` can read.
// How to tell it works: files/store.test.ts (the contract, plus delete, move and re-put of a key while a read stream of
// it is open: Windows, the dev and test machine, behaves differently from Linux there); files/store-sync.test.ts (the
// folder fsyncs after put's and move's rename, with the platform set to Linux and the folder opens faked: never run on
// a real Linux power cut).
// What makes it stale: the S3 driver (F5) beside it; a Node or Windows change to rename or unlink of an open file
// (re-run store.test.ts on the dev box).
import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, type ReadStream } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, toNamespacedPath } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { BadKeyError, MissingObjectError, isStoreKey, type FileStore, type StoredObject } from "./store.js";

/** The sentinel's file name in the root (files/sentinel.ts). */
export const SENTINEL_NAME = ".commons-files";

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT";

/**
 * rename(temp, dest), replacing dest. Measured on the Windows dev box (Node 24, files/store.test.ts, 2026-12-03): a
 * rename over a destination that a reader holds open fails with EPERM, while unlinking that destination succeeds at once
 * (Node opens files with FILE_SHARE_DELETE, and the name is free straight after) and the reader keeps its bytes. So on
 * Windows only, an EPERM/EACCES/EBUSY rename over an existing file unlinks it and renames again: for that moment the key
 * has no object (a reader gets the store's "missing", never part of a file). On Linux (the box) rename replaces
 * atomically and this path never runs.
 */
async function renameOver(temp: string, dest: string): Promise<void> {
  try {
    await rename(temp, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(code ?? "")) throw err;
    await unlink(dest).catch((e) => { if (!isMissing(e)) throw e; });
    await rename(temp, dest);
  }
}

/**
 * fsync a folder, so a name just renamed or made in it survives a power loss (on ext4 and most Linux filesystems the
 * rename itself is only durable once its folder is flushed). Not on Windows, where a folder can't be opened for it (NTFS
 * journals the rename). A filesystem that refuses a folder fsync is passed over the way PostgreSQL's fsync_fname does:
 * EISDIR or EACCES on the open, EBADF or EINVAL on the fsync; any other error is thrown.
 */
export async function syncDir(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  let fh: Awaited<ReturnType<typeof open>> | undefined;
  try {
    fh = await open(dir, "r");
  } catch (err) {
    if (["EISDIR", "EACCES"].includes((err as NodeJS.ErrnoException)?.code ?? "")) return;
    throw err;
  }
  try {
    await fh.sync();
  } catch (err) {
    if (!["EBADF", "EINVAL"].includes((err as NodeJS.ErrnoException)?.code ?? "")) throw err;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/**
 * After a rename to `dest`: flush the folder that gained its name, and when mkdir made folders for it (`made`, the first
 * one mkdir made), each folder that gained a name, up to and including the one that was already there. put and move.
 */
async function syncNewName(dest: string, made: string | undefined): Promise<void> {
  const destDir = dirname(dest);
  await syncDir(destDir);
  if (!made) return;
  // mkdir answers in the namespaced form on Windows (\\?\C:\...): compare both sides in it.
  const top = toNamespacedPath(dirname(made));
  for (let d = destDir; toNamespacedPath(d) !== top && dirname(d) !== d; ) {
    d = dirname(d);
    await syncDir(d);
  }
}

export class LocalDiskStore implements FileStore {
  readonly root: string;
  /** Read streams handed out and not yet closed (testing/files.ts closes them before the folder is removed). */
  private readonly open = new Set<ReadStream>();

  constructor(root: string) {
    this.root = root;
  }

  /** root/<key>, after the key rule. */
  pathOf(key: string): string {
    if (!isStoreKey(key)) throw new BadKeyError();
    return join(this.root, ...key.split("/"));
  }

  /** root/tmp (upload temp files live here too, F1c). */
  get tmpDir(): string {
    return join(this.root, "tmp");
  }

  async put(key: string, source: string | Readable, size: number): Promise<void> {
    const dest = this.pathOf(key);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("files store: put needs a whole size");
    await mkdir(this.tmpDir, { recursive: true });
    const destDir = dirname(dest);
    const made = await mkdir(destDir, { recursive: true }); // the first folder it made, if any
    const temp = join(this.tmpDir, `put-${randomBytes(8).toString("hex")}`);
    try {
      let written = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _enc, done) {
          written += chunk.length;
          if (written > size) return done(new Error("files store: the source is longer than its size"));
          done(null, chunk);
        },
      });
      const input = typeof source === "string" ? createReadStream(source) : source;
      // `flush` makes the write stream fsync before it closes (Node 21+), so the rename below publishes flushed bytes.
      await pipeline(input, counter, createWriteStream(temp, { flags: "wx", flush: true } as Parameters<typeof createWriteStream>[1]));
      if (written !== size) throw new Error("files store: the source is shorter than its size");
      await renameOver(temp, dest);
      // The rename flushed before put returns (a completion commits its ready row after).
      await syncNewName(dest, made);
    } catch (err) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  async get(key: string): Promise<StoredObject | null> {
    const path = this.pathOf(key);
    let fh;
    try {
      fh = await open(path, "r");
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
    let size: number;
    try {
      const s = await fh.stat();
      if (!s.isFile()) {
        await fh.close();
        return null;
      }
      size = s.size;
    } catch (err) {
      await fh.close().catch(() => undefined);
      throw err;
    }
    // The stream reads from the handle opened above, so the size and the bytes are the same file even if the key is
    // replaced meanwhile; the handle closes with the stream.
    const stream = fh.createReadStream({ autoClose: true }) as unknown as ReadStream;
    this.open.add(stream);
    stream.once("close", () => this.open.delete(stream));
    return { stream, size };
  }

  async delete(key: string): Promise<void> {
    try {
      await unlink(this.pathOf(key));
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }

  async move(from: string, to: string): Promise<void> {
    const src = this.pathOf(from);
    const dest = this.pathOf(to);
    const made = await mkdir(dirname(dest), { recursive: true });
    try {
      await rename(src, dest);
    } catch (err) {
      if (isMissing(err) && (await this.exists(to))) {
        // Moved before (a hold finished by the sweeper). Its folder is flushed again: that move may have failed in its
        // own flush, after the rename.
        await syncDir(dirname(dest));
        return;
      }
      if (isMissing(err)) throw new MissingObjectError();
      throw err;
    }
    // 2026-12-04 repair: flushed as put's rename is (a hold or a release commits the row's new key right after this
    // returns, so a power loss must not undo the rename under it), then the folder the name left, so it can't come back.
    await syncNewName(dest, made);
    if (dirname(src) !== dirname(dest)) await syncDir(dirname(src));
  }

  async exists(key: string): Promise<boolean> {
    try {
      return (await stat(this.pathOf(key))).isFile();
    } catch (err) {
      if (isMissing(err)) return false;
      throw err;
    }
  }

  async *list(prefix: string): AsyncIterable<string> {
    // A prefix is a key's start: "f/", "f/ab/", "h/". Walk the folder it names (or its parent, filtering by name).
    const trimmed = prefix.replace(/\/+$/, "");
    if (trimmed !== "" && !isStoreKey(trimmed)) throw new BadKeyError();
    const startDir = prefix.endsWith("/") || trimmed === "" ? trimmed : trimmed.split("/").slice(0, -1).join("/");
    const base = startDir ? join(this.root, ...startDir.split("/")) : this.root;
    const stack: [string, string][] = [[base, startDir]];
    while (stack.length) {
      const [dir, rel] = stack.pop()!;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (isMissing(err)) continue;
        throw err;
      }
      for (const e of entries) {
        const key = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (!rel && e.name === "tmp") continue; // temp bytes are not keys
          stack.push([join(dir, e.name), key]);
        } else if (e.isFile() && isStoreKey(key) && key.startsWith(prefix)) {
          yield key;
        }
      }
    }
  }

  async readSentinel(): Promise<string | null> {
    try {
      return (await readFile(join(this.root, SENTINEL_NAME), "utf8")).trim() || null;
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  async writeSentinel(id: string): Promise<boolean> {
    await mkdir(this.root, { recursive: true });
    try {
      await writeFile(join(this.root, SENTINEL_NAME), `${id}\n`, { flag: "wx" });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "EEXIST") return false;
      throw err;
    }
  }

  /** Destroy every read stream still open (tests, before the folder is removed). */
  closeStreams(): Promise<void> {
    const waits = [...this.open].map((s) => new Promise<void>((resolve) => {
      if (s.closed) return resolve();
      s.once("close", () => resolve());
      s.destroy();
    }));
    return Promise.all(waits).then(() => undefined);
  }
}
