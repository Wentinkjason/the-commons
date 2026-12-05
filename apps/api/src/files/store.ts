// What: the files store contract (UPLOADS-SPEC F1a): FileStore, what every byte store does (local disk now,
// files/local-store.ts; any S3-compatible store later, with the same keys), and the key rules: keys are built from the
// file id only (fileKeys), and a key is lower-case letters, digits and slashes (isStoreKey).
// Why: rule 3 (no URL is a capability; keys appear in no response, event, audit row or log line) and rule 6 (a stored
// object is deleted only through file_tombstones and the sweeper) rest on keys nobody can steer: a key made from a
// uuid can't climb out of the folder, and a store that refuses anything else can't be talked into it.
// How to tell it works: files/store.test.ts (the contract against LocalDiskStore, Windows open-stream cases included).
// What makes it stale: the S3 driver (F5) must pass the same test; a new object beside the original and the thumbnail.
import type { Readable } from "node:stream";

/** A key: lower-case letters, digits and slashes only, no empty segment, never under tmp/ (temp bytes are not keys). */
export const KEY_PATTERN = /^[a-z0-9/]+$/;
export function isStoreKey(key: unknown): key is string {
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) return false;
  const parts = key.split("/");
  return parts.every((p) => p !== "") && parts[0] !== "tmp";
}

/** A key the store refuses (anything isStoreKey says no to). Its message never quotes the key. */
export class BadKeyError extends Error {
  constructor() {
    super("files store: refused a key that isn't lower-case letters, digits and slashes");
    this.name = "BadKeyError";
  }
}
/** A move whose source is gone and whose destination isn't there either. */
export class MissingObjectError extends Error {
  constructor() {
    super("files store: no object at that key");
    this.name = "MissingObjectError";
  }
}

export interface StoredObject { stream: Readable; size: number }

export interface FileStore {
  /**
   * Store `size` bytes at `key`, atomically: written under a temp name, flushed (fsync) and renamed over the key, so a
   * reader sees the old object or the whole new one, never part; durable when it returns (the local store also flushes
   * the key's folder after the rename). `source` is a file path (copied, never moved) or a stream. A source that is not
   * exactly `size` bytes is refused and nothing is left behind.
   */
  put(key: string, source: string | Readable, size: number): Promise<void>;
  /** The object's bytes and size, or null when there is none. The caller must consume or destroy the stream. */
  get(key: string): Promise<StoredObject | null>;
  /** Delete the object. A missing key is fine (a second delete is a no-op). */
  delete(key: string): Promise<void>;
  /**
   * Move an object to another key (a hold, a release). A missing source whose destination exists is fine (done before).
   * Durable when it returns (the local store flushes both folders after the rename, since 2026-12-04).
   */
  move(from: string, to: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Every key under `prefix` (a key prefix such as "f/" or "f/ab/"), in no promised order. */
  list(prefix: string): AsyncIterable<string>;
  /** The store's sentinel (files/sentinel.ts): the id written beside the objects, or null when there is none. */
  readSentinel(): Promise<string | null>;
  /** Write the sentinel once; false when one is already there (it is never overwritten). */
  writeSentinel(id: string): Promise<boolean>;
}

/** The 32 lower-case hex digits of a file id (a uuid without its dashes). Throws on anything that isn't a uuid. */
export function idHex(fileId: string): string {
  const hex = fileId.toLowerCase().replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new BadKeyError();
  return hex;
}

/**
 * Every key a file can have, from its id only. `f/<2 hex>/<32 hex>/o` the stored original and `/t` its thumbnail;
 * `h/...` the same two while the file is held (h/ is left out of the off-box backup); `g/<2 hex>/<32 hex>` a zero-byte
 * "gone" marker, written when the file is removed or held, so a database put back from before then can't serve it.
 */
export function fileKeys(fileId: string) {
  const hex = idHex(fileId);
  const dir = `${hex.slice(0, 2)}/${hex}`;
  return {
    original: `f/${dir}/o`,
    thumb: `f/${dir}/t`,
    heldOriginal: `h/${dir}/o`,
    heldThumb: `h/${dir}/t`,
    gone: `g/${dir}`,
  };
}

/** The thumbnail's key beside an original's key (f/.../o -> f/.../t, h/.../o -> h/.../t). */
export function thumbKeyOf(originalKey: string): string {
  if (!isStoreKey(originalKey) || !originalKey.endsWith("/o")) throw new BadKeyError();
  return `${originalKey.slice(0, -2)}/t`;
}

/** Temp names (not keys): an upload's bytes `tmp/<32 hex>` and its thumbnail `tmp/<32 hex>.t`, relative to the root. */
export function tempNames(fileId: string) {
  const hex = idHex(fileId);
  return { original: `tmp/${hex}`, thumb: `tmp/${hex}.t` };
}
