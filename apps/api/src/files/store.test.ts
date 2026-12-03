// What: the FileStore contract against LocalDiskStore (UPLOADS-SPEC F1a): put then get gives equal bytes; put is atomic
// (a failed or short put leaves the old object, or nothing, and no temp file); delete twice; move twice; the key rule
// (a key with "..", an upper-case letter or a dot is refused, and so is anything outside the folder); list; the key
// builders; and, because the dev and test machine is Windows, delete, move and re-put of a key while a read stream of
// it is open (the spec marked this UNVERIFIED; what this machine does is written in the test names and asserted).
// Why: rule 6 (removal is real) and the hold's move (F1e) rest on delete and move doing what they say while someone is
// downloading the same picture.
// How to tell it works: `npm test -w apps/api -- files/store` (a temp folder per test, removed after).
// What makes it stale: the S3 driver (F5; run the contract against it too), a Node or Windows change to rename and
// unlink of open files (the open-stream block then fails and says which way).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { testFiles, type TestFiles } from "../testing/files.js";
import { BadKeyError, MissingObjectError, fileKeys, isStoreKey, tempNames, thumbKeyOf } from "./store.js";
import type { LocalDiskStore } from "./local-store.js";

const ID = "0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e";
const HEX = "0f1e2d3c4b5a49688778695a4b3c2d1e";
const keys = fileKeys(ID);

let tf: TestFiles;
let store: LocalDiskStore;
beforeEach(() => {
  tf = testFiles();
  store = tf.store;
});
afterEach(async () => {
  await tf.close();
});

async function readAll(s: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of s) parts.push(c as Buffer);
  return Buffer.concat(parts);
}
const bytes = (n: number, seed = 7) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) % 256));
async function listAll(prefix: string) {
  const out: string[] = [];
  for await (const k of store.list(prefix)) out.push(k);
  return out.sort();
}
const tmpEntries = () => {
  try {
    return readdirSync(join(tf.root, "tmp"));
  } catch {
    return [];
  }
};

describe("keys (files/store.ts)", () => {
  it("are built from the file id only, under f/, h/ and g/", () => {
    expect(keys).toEqual({
      original: `f/0f/${HEX}/o`, thumb: `f/0f/${HEX}/t`, heldOriginal: `h/0f/${HEX}/o`, heldThumb: `h/0f/${HEX}/t`, gone: `g/0f/${HEX}`,
    });
    expect(fileKeys(ID.toUpperCase())).toEqual(keys);
    expect(thumbKeyOf(keys.original)).toBe(keys.thumb);
    expect(thumbKeyOf(keys.heldOriginal)).toBe(keys.heldThumb);
    expect(tempNames(ID)).toEqual({ original: `tmp/${HEX}`, thumb: `tmp/${HEX}.t` });
    expect(() => fileKeys("../etc/passwd")).toThrow(BadKeyError);
    expect(() => fileKeys("not-a-uuid")).toThrow(BadKeyError);
  });

  it("the rule: lower-case letters, digits and slashes; no empty segment; never under tmp/", () => {
    for (const k of Object.values(keys)) expect(isStoreKey(k), k).toBe(true);
    for (const bad of ["f/../x", "../x", "f/AB/x", "f/ab/x.t", "f/ab/x y", "/f/ab", "f//ab", "f/ab/", "", "tmp/x", "f\\ab", "f/ab/%2e", "f/ä"]) {
      expect(isStoreKey(bad), bad).toBe(false);
    }
  });
});

describe("LocalDiskStore: the contract", () => {
  it("put then get gives the same bytes and size, from a stream and from a file path", async () => {
    const a = bytes(200_000);
    await store.put(keys.original, Readable.from([a.subarray(0, 70_000), a.subarray(70_000)]), a.length);
    const got = await store.get(keys.original);
    expect(got!.size).toBe(a.length);
    expect((await readAll(got!.stream)).equals(a)).toBe(true);
    const src = join(tf.root, "source-file");
    const b = bytes(1234, 3);
    writeFileSync(src, b);
    await store.put(keys.thumb, src, b.length);
    expect((await readAll((await store.get(keys.thumb))!.stream)).equals(b)).toBe(true);
    expect(await store.exists(keys.original)).toBe(true);
    expect(await store.get(keys.heldOriginal)).toBeNull();
    expect(await store.exists(keys.heldOriginal)).toBe(false);
    expect(tmpEntries()).toEqual([]); // the temp names were renamed away
  });

  it("put is atomic: a short or long source leaves the old object whole and no temp file", async () => {
    const old = bytes(5000, 1);
    await store.put(keys.original, Readable.from([old]), old.length);
    await expect(store.put(keys.original, Readable.from([bytes(10)]), 11)).rejects.toThrow(/shorter/);
    await expect(store.put(keys.original, Readable.from([bytes(12)]), 11)).rejects.toThrow(/longer/);
    const failing = new Readable({ read() { this.push(bytes(100)); this.destroy(new Error("source broke")); } });
    await expect(store.put(keys.original, failing, 5000)).rejects.toThrow(/source broke/);
    expect((await readAll((await store.get(keys.original))!.stream)).equals(old)).toBe(true);
    expect(tmpEntries()).toEqual([]);
    // A failed first put leaves nothing at the key.
    await expect(store.put(keys.thumb, Readable.from([bytes(3)]), 4)).rejects.toThrow();
    expect(await store.exists(keys.thumb)).toBe(false);
  });

  it("delete twice is fine; move twice is fine (the source gone, the destination there); a move of nothing throws", async () => {
    await store.put(keys.original, Readable.from([bytes(10)]), 10);
    await store.delete(keys.original);
    await store.delete(keys.original);
    expect(await store.exists(keys.original)).toBe(false);
    await store.delete(keys.gone); // never there

    await store.put(keys.original, Readable.from([bytes(10)]), 10);
    await store.move(keys.original, keys.heldOriginal);
    await store.move(keys.original, keys.heldOriginal); // again: done before
    expect(await store.exists(keys.original)).toBe(false);
    expect((await readAll((await store.get(keys.heldOriginal))!.stream)).equals(bytes(10))).toBe(true);
    await expect(store.move(keys.thumb, keys.heldThumb)).rejects.toThrow(MissingObjectError);
  });

  it("refuses a key with '..', an upper-case letter or a dot, on every method, and writes nothing outside the folder", async () => {
    for (const bad of ["f/../../escape", "f/AB/x", "f/ab/x.t", "../escape", "f/ab/c/..", "tmp/x"]) {
      await expect(store.put(bad, Readable.from([bytes(1)]), 1), bad).rejects.toThrow(BadKeyError);
      await expect(store.get(bad), bad).rejects.toThrow(BadKeyError);
      await expect(store.delete(bad), bad).rejects.toThrow(BadKeyError);
      await expect(store.exists(bad), bad).rejects.toThrow(BadKeyError);
      await expect(store.move(bad, keys.original), bad).rejects.toThrow(BadKeyError);
      await expect(store.move(keys.original, bad), bad).rejects.toThrow(BadKeyError);
    }
    expect(readdirSync(tf.root).filter((n) => n !== "tmp")).toEqual([]);
  });

  it("lists keys under a prefix (never tmp/ or the sentinel)", async () => {
    const other = fileKeys("aa000000-0000-4000-8000-000000000001");
    for (const k of [keys.original, keys.thumb, other.original, keys.gone, other.heldOriginal]) {
      await store.put(k, Readable.from([bytes(1)]), 1);
    }
    writeFileSync(join(tf.root, "tmp", HEX), "upload bytes");
    await store.writeSentinel("abc");
    expect(await listAll("f/")).toEqual([keys.original, keys.thumb, other.original].sort());
    expect(await listAll("f/0f/")).toEqual([keys.original, keys.thumb]);
    expect(await listAll("h/")).toEqual([other.heldOriginal]);
    expect(await listAll("g/")).toEqual([keys.gone]);
    expect(await listAll("")).toEqual([keys.original, keys.thumb, other.original, keys.gone, other.heldOriginal].sort());
    expect(await listAll("f/zz/")).toEqual([]);
  });

  it("the sentinel is written once and never overwritten", async () => {
    expect(await store.readSentinel()).toBeNull();
    expect(await store.writeSentinel("first")).toBe(true);
    expect(await store.writeSentinel("second")).toBe(false);
    expect(await store.readSentinel()).toBe("first");
  });
});

// The spec's UNVERIFIED line: "LocalDiskStore delete, move and rename on Windows while a read stream holds the file
// open". Node opens files on Windows with FILE_SHARE_DELETE, so these are expected to succeed; the assertions say what
// this machine did, and the reader keeps reading the bytes it opened.
describe(`LocalDiskStore with a read stream open (${process.platform})`, () => {
  const big = bytes(300_000, 9);
  async function openReader() {
    await store.put(keys.original, Readable.from([big]), big.length);
    const got = (await store.get(keys.original))!;
    // Read one chunk so the handle is really in use, then keep the rest for after the operation.
    const it = got.stream[Symbol.asyncIterator]();
    const first = (await it.next()).value as Buffer;
    const rest = async () => {
      const parts = [first];
      for (let r = await it.next(); !r.done; r = await it.next()) parts.push(r.value as Buffer);
      return Buffer.concat(parts);
    };
    return { got, rest };
  }

  it("delete succeeds while the file is open; the key is gone at once; the open reader still gets every byte", async () => {
    const { rest } = await openReader();
    await store.delete(keys.original);
    expect(await store.exists(keys.original)).toBe(false);
    expect(await store.get(keys.original)).toBeNull();
    expect((await rest()).equals(big)).toBe(true);
    await store.put(keys.original, Readable.from([bytes(5)]), 5); // and the key can be written again
    expect((await readAll((await store.get(keys.original))!.stream)).equals(bytes(5))).toBe(true);
  });

  it("move succeeds while the file is open; the reader still gets every byte", async () => {
    const { rest } = await openReader();
    await store.move(keys.original, keys.heldOriginal);
    expect(await store.exists(keys.original)).toBe(false);
    expect(await store.exists(keys.heldOriginal)).toBe(true);
    expect((await rest()).equals(big)).toBe(true);
  });

  it(`a raw rename over the open file ${process.platform === "win32" ? "FAILS with EPERM (measured here)" : "succeeds"}`, async () => {
    const { rest } = await openReader();
    const other = join(tf.root, "other-file");
    writeFileSync(other, "x");
    const attempt = rename(other, store.pathOf(keys.original));
    if (process.platform === "win32") await expect(attempt).rejects.toMatchObject({ code: "EPERM" });
    else await expect(attempt).resolves.toBeUndefined();
    expect((await rest()).equals(big)).toBe(true);
  });

  it("re-put (put over the key) succeeds while the old file is open (on Windows through the unlink fallback); new readers get the new bytes, the old reader the old", async () => {
    const { rest } = await openReader();
    const fresh = bytes(777, 4);
    await store.put(keys.original, Readable.from([fresh]), fresh.length);
    const now = (await store.get(keys.original))!;
    expect(now.size).toBe(fresh.length);
    expect((await readAll(now.stream)).equals(fresh)).toBe(true);
    expect((await rest()).equals(big)).toBe(true);
    expect(tmpEntries()).toEqual([]);
  });

  it("closeStreams() ends a stream nobody finished, so the folder can be removed", async () => {
    await openReader();
    await store.closeStreams();
    // afterEach's close() removes the folder; on Windows it would fail with the handle still open.
  });
});
