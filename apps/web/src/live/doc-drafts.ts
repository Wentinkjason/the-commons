// What: where a document's changes wait on this device until the server has them: per person and document, in this
// browser's localStorage (`commons.docDraft.<userId>.<docId>.<id>`, one key per set of changes), each holding the Yjs
// bytes and the epoch they were made in. live/doc-session.ts keeps a draft when the page is left (or hidden) before the
// server acknowledged a change, removes it once the server has it, and the next page of the document replays what is
// left: Yjs applies a change once, so a replay of something the server already has adds nothing (no doubled text).
// Why: a paste followed by leaving the page at once must not vanish when the last send fails (the socket drops before
// its ack, the POST of a large change fails), nor when the tab closes while that send is still being tried.
// How it works: a write the storage refuses (full, private mode, no storage) is kept in memory for this tab instead, so
// the draft still comes back on the next open in the tab. Every key is forgotten at sign-out (forgetDocDrafts, run by
// api/session.ts beside the other per-person keys), so the next person on a shared computer can't read them.
// How to tell it works: live/doc-drafts.test.ts (per person and document, the memory fallback, forgetting), the leave
// tests in live/doc-session-leave.test.ts.
// What makes it stale: the frames carrying bytes another way, an IndexedDB move (for drafts past localStorage's size).
import { fromB64, toB64 } from "./b64";

export const DOC_DRAFT_PREFIX = "commons.docDraft.";
/** The keys of one person's drafts of one document start with this. */
export const docDraftPrefix = (userId: string, docId: string) => `${DOC_DRAFT_PREFIX}${userId}.${docId}.`;

/** One set of changes kept until the server has it. */
export interface DocDraft {
  key: string;
  /** The doc's epoch the changes were made in (a compacted doc can't take them as changes). */
  epoch: number;
  update: Uint8Array;
}

/** One person's drafts of one document. */
export interface DocDraftStore {
  /** Every draft kept, oldest first. */
  list(): DocDraft[];
  /** Keep a set of changes; returns its key. */
  save(epoch: number, update: Uint8Array): string;
  remove(key: string): void;
}

/** What a draft store needs from a Storage (window.localStorage, or a fake in tests). */
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

/** Drafts the storage refused (or with no storage), for this tab only. */
const inMemory = new Map<string, string>();
let made = 0;

function parse(key: string, raw: string | null): (DocDraft & { at: number }) | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as { epoch?: unknown; update?: unknown; at?: unknown };
    if (typeof v.epoch !== "number" || typeof v.update !== "string") return undefined;
    const update = fromB64(v.update);
    if (!update?.length) return undefined;
    return { key, epoch: v.epoch, update, at: typeof v.at === "number" ? v.at : 0 };
  } catch {
    return undefined;
  }
}

/**
 * One person's drafts of one document, in `storage` (the page passes browserDraftStorage()), with this tab's memory for
 * what it refuses; no storage: this tab's memory only.
 */
export function docDrafts(userId: string, docId: string, storage: DraftStorage | undefined): DocDraftStore {
  const prefix = docDraftPrefix(userId, docId);
  return {
    list() {
      const found = new Map<string, DocDraft & { at: number }>();
      try {
        if (storage) {
          for (let i = 0; i < storage.length; i++) {
            const k = storage.key(i);
            if (!k?.startsWith(prefix)) continue;
            const d = parse(k, storage.getItem(k));
            if (d) found.set(k, d);
          }
        }
      } catch { /* storage refused: what this tab holds */ }
      for (const [k, raw] of inMemory) {
        if (!k.startsWith(prefix) || found.has(k)) continue;
        const d = parse(k, raw);
        if (d) found.set(k, d);
      }
      return [...found.values()]
        .sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1))
        .map(({ key, epoch, update }) => ({ key, epoch, update }));
    },
    save(epoch, update) {
      const at = Date.now();
      const key = `${prefix}${at.toString(36)}-${(made++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const raw = JSON.stringify({ epoch, update: toB64(update), at });
      try {
        if (!storage) throw new Error("no storage");
        storage.setItem(key, raw);
      } catch {
        inMemory.set(key, raw); // full or refused: kept for this tab
      }
      return key;
    },
    remove(key) {
      inMemory.delete(key);
      try { storage?.removeItem(key); } catch { /* refused: nothing was written there either */ }
    },
  };
}

/** What forgetting needs from a Storage. */
export type DraftForgetStorage = Pick<Storage, "key" | "length" | "removeItem">;

/**
 * Forget every person's document drafts in this browser and tab (sign-out, as api/session.ts forgets the other
 * per-person keys): a draft is someone's words. A refused storage throws nothing.
 */
export function forgetDocDrafts(storage: DraftForgetStorage | undefined): void {
  for (const k of [...inMemory.keys()]) if (k.startsWith(DOC_DRAFT_PREFIX)) inMemory.delete(k);
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith(DOC_DRAFT_PREFIX)) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
  } catch { /* storage refused */ }
}

/** This browser's localStorage, or undefined where there is none (tests in node, a refused storage). */
export function browserDraftStorage(): DraftStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
