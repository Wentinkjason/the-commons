// What: LocalDiskStore.put flushes the key's folder after the rename (files/local-store.ts syncDir), and every folder
// it made for the key, on platforms that can (Linux, the box); not on Windows. Since 2026-12-04, move does the same
// (a hold, a release) and flushes the folder the name left. node:fs/promises is wrapped for this
// file only (vi.mock): while `fake.on`, opening a folder returns a handle whose fsync is recorded (with whether the new
// object was already in the folder at that moment) or fails as a test says; process.platform is set per test.
// Why: on ext4 a rename is durable only once its folder is flushed, and a completion commits its ready row right after
// put returns: without the flush a power loss can undo the rename under a committed row.
// How to tell it works: `npm test -w apps/api -- files/store-sync`. What it can't show: a real power cut on Linux (no
// crash injection here; the box's gate would need LazyFS or a VM power-off for that).
// What makes it stale: put's steps (a new folder level in the keys), the S3 store (F5: no folders to flush).
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { LocalDiskStore, syncDir } from "./local-store.js";
import { fileKeys } from "./store.js";

const fake = vi.hoisted(() => ({
  on: false,
  /** Each folder flushed, and whether the object being put was in it at that moment. */
  synced: [] as { dir: string; objectThere: boolean }[],
  /** The object put() is writing (checked at each flush). */
  watch: "",
  syncError: null as NodeJS.ErrnoException | null,
  openError: null as NodeJS.ErrnoException | null,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const fs = await import("node:fs");
  const open = (async (path: string, ...rest: unknown[]) => {
    if (fake.on && fs.statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
      if (fake.openError) throw fake.openError;
      return {
        sync: async () => {
          if (fake.syncError) throw fake.syncError;
          fake.synced.push({ dir: path, objectThere: !!fake.watch && fs.existsSync(fake.watch) });
        },
        close: async () => undefined,
      };
    }
    return (real.open as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof real.open;
  return { ...real, open, default: { ...real, open } };
});

const realPlatform = process.platform;
const setPlatform = (p: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: p, configurable: true });
const errno = (code: string) => Object.assign(new Error(code), { code }) as NodeJS.ErrnoException;

let root = "";
let store: LocalDiskStore;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "commons-store-sync-"));
  store = new LocalDiskStore(root);
});
afterEach(() => {
  setPlatform(realPlatform);
  Object.assign(fake, { on: false, synced: [], watch: "", syncError: null, openError: null });
});
afterAll(() => {
  setPlatform(realPlatform);
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const put = (key: string, text: string) => store.put(key, Readable.from([Buffer.from(text)]), Buffer.byteLength(text));

describe("put flushes the folders a rename and its new folders live in", () => {
  it("on Linux: the key's folder after the rename, then each folder that gained a new name, up to the one that was there", async () => {
    setPlatform("linux");
    fake.on = true;
    const key = fileKeys("0a000000-0000-4000-8000-000000000001").original; // f/0a/<hex>/o: f/, 0a/ and <hex>/ are new
    const dest = store.pathOf(key);
    fake.watch = dest;
    await put(key, "picture bytes");
    const keyDir = dirname(dest);
    const f0a = dirname(keyDir);
    const f = dirname(f0a);
    expect(f).toBe(join(root, "f"));
    // <hex>/ gained `o`, 0a/ gained <hex>/, f/ gained 0a/, and the root (there before) gained f/; nothing above it.
    expect(fake.synced.map((s) => s.dir)).toEqual([keyDir, f0a, f, root]);
    expect(fake.synced.every((s) => s.objectThere)).toBe(true); // every flush came after the rename
  });

  it("on Linux: a second object in a folder that exists flushes only that folder", async () => {
    setPlatform("linux");
    fake.on = true;
    const keys = fileKeys("0a000000-0000-4000-8000-000000000001");
    fake.watch = store.pathOf(keys.thumb);
    await put(keys.thumb, "thumb bytes");
    expect(fake.synced).toEqual([{ dir: dirname(store.pathOf(keys.thumb)), objectThere: true }]);
  });

  it("on Windows: no folder is opened (it can't be fsynced there)", async () => {
    setPlatform("win32");
    fake.on = true;
    await put(fileKeys("0b000000-0000-4000-8000-000000000002").original, "bytes");
    expect(fake.synced).toEqual([]);
  });

  it("a filesystem that refuses a folder fsync (EINVAL, EBADF) or its open (EISDIR, EACCES) is passed over; EIO fails the put", async () => {
    setPlatform("linux");
    fake.on = true;
    for (const code of ["EINVAL", "EBADF"]) {
      fake.syncError = errno(code);
      await expect(syncDir(root)).resolves.toBeUndefined();
    }
    fake.syncError = null;
    for (const code of ["EISDIR", "EACCES"]) {
      fake.openError = errno(code);
      await expect(syncDir(root)).resolves.toBeUndefined();
    }
    fake.openError = null;
    fake.syncError = errno("EIO");
    await expect(syncDir(root)).rejects.toThrow("EIO");
    const key = fileKeys("0c000000-0000-4000-8000-000000000003").original;
    await expect(put(key, "bytes")).rejects.toThrow("EIO"); // not durable: the caller treats the put as failed
  });
});

// 2026-12-04 repair: move() (a hold, a release: files/admin.ts moveHeld, files/sweep.ts) renamed and flushed nothing,
// and the row's new key commits right after it returns. Each of these failed on the code before (no folder flushed).
describe("move flushes the folder that gained the name, the folders made for it, and the folder it left", () => {
  /** A held picture's original and thumbnail under h/, with the flushes of its own puts forgotten. */
  async function held(id: string) {
    mkdirSync(join(root, "f"), { recursive: true }); // f/ is there already, as on the box
    const k = fileKeys(id);
    await put(k.heldOriginal, "held bytes");
    await put(k.heldThumb, "held thumb");
    fake.synced = [];
    return k;
  }

  it("on Linux, a release (h/ to f/, its folders new): the new folder, each made folder up to f/, then the folder it left", async () => {
    setPlatform("linux");
    fake.on = true;
    const k = await held("0d000000-0000-4000-8000-000000000004");
    const dest = store.pathOf(k.original);
    fake.watch = dest;
    await store.move(k.heldOriginal, k.original);
    const keyDir = dirname(dest);
    expect(fake.synced.map((s) => s.dir)).toEqual([keyDir, dirname(keyDir), join(root, "f"), dirname(store.pathOf(k.heldOriginal))]);
    expect(fake.synced.every((s) => s.objectThere)).toBe(true); // every flush came after the rename
  });

  it("on Linux, a hold into folders that exist (the thumbnail after its original): the folder it entered, then the one it left", async () => {
    setPlatform("linux");
    fake.on = true;
    const k = await held("0e000000-0000-4000-8000-000000000005");
    await store.move(k.heldOriginal, k.original);
    fake.synced = [];
    fake.watch = store.pathOf(k.thumb);
    await store.move(k.heldThumb, k.thumb);
    expect(fake.synced).toEqual([
      { dir: dirname(store.pathOf(k.thumb)), objectThere: true },
      { dir: dirname(store.pathOf(k.heldThumb)), objectThere: true },
    ]);
  });

  it("on Linux, a move done before (source gone, destination there) flushes the destination's folder again", async () => {
    setPlatform("linux");
    fake.on = true;
    const k = await held("0f000000-0000-4000-8000-000000000006");
    await store.move(k.heldOriginal, k.original);
    fake.synced = [];
    await store.move(k.heldOriginal, k.original);
    expect(fake.synced.map((s) => s.dir)).toEqual([dirname(store.pathOf(k.original))]);
  });

  it("on Windows: no folder is opened", async () => {
    setPlatform("win32");
    fake.on = true;
    const k = await held("10000000-0000-4000-8000-000000000007");
    await store.move(k.heldOriginal, k.original);
    expect(fake.synced).toEqual([]);
    expect(await store.exists(k.original)).toBe(true);
  });

  it("an EIO flush fails the move (the caller's row keeps its old key); the next try finds it moved and flushes", async () => {
    setPlatform("linux");
    fake.on = true;
    const k = await held("11000000-0000-4000-8000-000000000008");
    fake.syncError = errno("EIO");
    await expect(store.move(k.heldOriginal, k.original)).rejects.toThrow("EIO");
    expect(await store.exists(k.original)).toBe(true); // renamed, not yet known durable
    fake.syncError = null;
    await store.move(k.heldOriginal, k.original);
    expect(fake.synced.map((s) => s.dir)).toEqual([dirname(store.pathOf(k.original))]);
  });
});
