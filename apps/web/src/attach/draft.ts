// What: the composer's draft WITH pictures (UPLOADS-SPEC F1f "Draft"): localStorage `commons.draft.<userId>.<roomId>`
// holds the text, the reply target, the mention picks, `uploads: [ids]` (this device's pictures for this message) and
// `discarded: [ids]` (pictures X'd whose DELETE hasn't been answered 204 or 404 yet). The text is written 300 ms after a
// change and at once on flush (visibilitychange to hidden, pagehide); an id is written AT ONCE (an X must be on disk
// before the tile goes). Cleared on send (the discarded ids stay until their DELETE is answered) and on sign-out. The
// text is dropped after 7 days; each picture lives by its own expiresAt (the API's view).
// reconcile() is the load rule: the tray is rebuilt ONLY from ids this draft names, checked against GET
// /rooms/:id/uploads/mine; a finished file the draft doesn't name (another device's, an earlier private window's) is
// never put in the tray, only counted for the "from earlier" line; a discarded id is never shown and never attached;
// an upload this draft names that is still unfinished was in flight when the page closed, so it is cancelled.
// Why: a picture taken out of the tray must never come back on SEND (the spec's attack list: "a picture taken out of the
// tray coming back"), offline, after a reload, or from another device.
// How to tell it works: attach/draft.test.ts. What makes it stale: part 2 moving components/composer-draft.ts (today
// sessionStorage, text and picks only, the same key shape) onto this; the spec's 7 days or 300 ms changing.
import type { LiveFileView, MyUploads } from "@commons/shared";
import { isRemovedFile } from "@commons/shared";

export const PICTURE_DRAFT_PREFIX = "commons.draft.";
export const pictureDraftKey = (userId: string, roomId: string) => `${PICTURE_DRAFT_PREFIX}${userId}.${roomId}`;
export const DRAFT_WRITE_MS = 300;
export const DRAFT_TEXT_DAYS = 7;
const DAY_MS = 86_400_000;

export interface PictureDraft {
  text: string;
  replyTo?: string;
  /** The mention picks (components/mention-picks.ts Picked), kept as they come. */
  picked: unknown[];
  /** This device's pictures for this message, in tray order (upload ids = file ids). */
  uploads: string[];
  /** X'd here; DELETE /uploads/:id not yet answered 204 or 404. Never shown, never attached. */
  discarded: string[];
  /** When the text last changed (ms). */
  savedAt: number;
}

export const emptyDraft = (): PictureDraft => ({ text: "", picked: [], uploads: [], discarded: [], savedAt: 0 });
const ids = (x: unknown): string[] => (Array.isArray(x) ? [...new Set(x.filter((v): v is string => typeof v === "string" && v.length > 0))] : []);

/** A stored draft, or an empty one when it doesn't parse. Text older than 7 days is dropped; the ids are kept. */
export function parseDraft(raw: string | null, now: number): PictureDraft {
  if (!raw) return emptyDraft();
  let d: Partial<PictureDraft>;
  try { d = JSON.parse(raw) as Partial<PictureDraft>; } catch { return emptyDraft(); }
  if (!d || typeof d !== "object") return emptyDraft();
  const savedAt = typeof d.savedAt === "number" ? d.savedAt : 0;
  const fresh = now - savedAt <= DRAFT_TEXT_DAYS * DAY_MS;
  const discarded = ids(d.discarded);
  return {
    text: fresh && typeof d.text === "string" ? d.text : "",
    ...(fresh && typeof d.replyTo === "string" ? { replyTo: d.replyTo } : {}),
    picked: fresh && Array.isArray(d.picked) ? d.picked : [],
    uploads: ids(d.uploads).filter((id) => !discarded.includes(id)),
    discarded,
    savedAt,
  };
}

const isEmpty = (d: PictureDraft) => !d.text && !d.replyTo && !d.picked.length && !d.uploads.length && !d.discarded.length;

export interface Reconciled {
  /** READY tiles, in the draft's order: named here, not discarded, finished, not past expiresAt. */
  ready: LiveFileView[];
  /** This draft's uploads still unfinished: in flight when the page closed. Cancel each; the tray says so. */
  closed: string[];
  /** Finished files here that this draft does not name (and did not discard): the "from earlier" line only. */
  fromEarlier: LiveFileView[];
  /** Ids the draft names that the API no longer lists (expired, cancelled, sent elsewhere): dropped from the draft. */
  gone: string[];
}

/** The load rule: what the tray shows after a reload (see the header). */
export function reconcile(d: PictureDraft, mine: MyUploads, now: number): Reconciled {
  const live = mine.files.filter((f): f is LiveFileView => !isRemovedFile(f) && !(f.expiresAt && Date.parse(f.expiresAt) <= now));
  const byId = new Map(live.map((f) => [f.id, f]));
  const unfinished = new Set(mine.uploads.map((u) => u.id));
  const ready: LiveFileView[] = [];
  const closed: string[] = [];
  const gone: string[] = [];
  for (const id of d.uploads) {
    if (d.discarded.includes(id)) continue;
    const f = byId.get(id);
    if (f) ready.push(f);
    else if (unfinished.has(id)) closed.push(id);
    else gone.push(id);
  }
  const fromEarlier = live.filter((f) => !d.uploads.includes(f.id) && !d.discarded.includes(f.id));
  return { ready, closed, fromEarlier, gone };
}

/** The ids SEND may attach: READY ones this draft names and has not discarded, in tray order. */
export const attachableIds = (d: PictureDraft, readyIds: readonly string[]): string[] =>
  d.uploads.filter((id) => readyIds.includes(id) && !d.discarded.includes(id));

// ---------------------------------------------------------------- the book: one per signed-in app

export interface DraftStorage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
  key(i: number): string | null;
  readonly length: number;
}
export interface DraftBookDeps {
  store: DraftStorage | undefined;
  userId: string;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}
export type TextPart = Pick<PictureDraft, "text" | "picked"> & { replyTo?: string };

export interface DraftBook {
  get(roomId: string): PictureDraft;
  /** The text, reply target and picks: written 300 ms after the last change. */
  setText(roomId: string, part: TextPart): void;
  /** A new picture's id: written at once. */
  addUpload(roomId: string, id: string): void;
  /** Took a picture out without asking the API (it expired, it failed): written at once. */
  dropUpload(roomId: string, id: string): void;
  /** An X: the id goes to `discarded` and is on disk BEFORE the caller removes the tile. */
  discard(roomId: string, id: string): void;
  /** DELETE answered 204 or 404: the id leaves `discarded`. */
  forgetDiscarded(roomId: string, id: string): void;
  /** Sent: the text, reply, picks and uploads go; discarded ids stay until their DELETE is answered. */
  sent(roomId: string): void;
  /** Write anything waiting (visibilitychange to hidden, pagehide). */
  flush(): void;
  /** Every discarded id in this person's drafts on this device (to carry on deleting after a reload). */
  allDiscarded(): { roomId: string; id: string }[];
  /** Sign-out: every commons.draft.* key on this device goes, whoever's. */
  forgetAll(): void;
}

export function createDraftBook(deps: DraftBookDeps): DraftBook {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const cache = new Map<string, PictureDraft>();
  const dirty = new Set<string>();
  let timer: unknown;
  const key = (roomId: string) => pictureDraftKey(deps.userId, roomId);

  function get(roomId: string): PictureDraft {
    let d = cache.get(roomId);
    if (!d) {
      let raw: string | null = null;
      try { raw = deps.store?.getItem(key(roomId)) ?? null; } catch { raw = null; }
      d = parseDraft(raw, now());
      cache.set(roomId, d);
    }
    return d;
  }
  function write(roomId: string) {
    dirty.delete(roomId);
    const d = cache.get(roomId);
    if (!d || !deps.store) return;
    try {
      if (isEmpty(d)) deps.store.removeItem(key(roomId));
      else deps.store.setItem(key(roomId), JSON.stringify(d));
    } catch { /* storage full or refused: the draft lives in memory only */ }
  }
  function flush() {
    if (timer !== undefined) { clearTimer(timer); timer = undefined; }
    for (const r of [...dirty]) write(r);
  }
  function change(roomId: string, next: PictureDraft, at: "now" | "later") {
    cache.set(roomId, next);
    if (at === "now") write(roomId);
    else {
      dirty.add(roomId);
      if (timer !== undefined) clearTimer(timer);
      timer = setTimer(() => { timer = undefined; for (const r of [...dirty]) write(r); }, DRAFT_WRITE_MS);
    }
  }
  const without = (list: string[], id: string) => list.filter((x) => x !== id);

  return {
    get: (roomId) => ({ ...get(roomId) }),
    setText(roomId, part) {
      const d = get(roomId);
      const { replyTo: _old, ...rest } = d;
      change(roomId, { ...rest, text: part.text, picked: part.picked, ...(part.replyTo ? { replyTo: part.replyTo } : {}), savedAt: now() }, "later");
    },
    addUpload(roomId, id) {
      const d = get(roomId);
      if (!d.uploads.includes(id)) change(roomId, { ...d, uploads: [...d.uploads, id] }, "now");
    },
    dropUpload(roomId, id) {
      const d = get(roomId);
      change(roomId, { ...d, uploads: without(d.uploads, id) }, "now");
    },
    discard(roomId, id) {
      const d = get(roomId);
      change(roomId, { ...d, uploads: without(d.uploads, id), discarded: d.discarded.includes(id) ? d.discarded : [...d.discarded, id] }, "now");
    },
    forgetDiscarded(roomId, id) {
      const d = get(roomId);
      change(roomId, { ...d, discarded: without(d.discarded, id) }, "now");
    },
    sent(roomId) {
      const d = get(roomId);
      dirty.delete(roomId);
      change(roomId, { ...emptyDraft(), discarded: d.discarded }, "now");
    },
    flush,
    allDiscarded() {
      const out: { roomId: string; id: string }[] = [];
      const prefix = `${PICTURE_DRAFT_PREFIX}${deps.userId}.`;
      const rooms = new Set<string>(cache.keys());
      try {
        const s = deps.store;
        if (s) for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k?.startsWith(prefix)) rooms.add(k.slice(prefix.length)); }
      } catch { /* refused: what's in memory */ }
      for (const roomId of rooms) for (const id of get(roomId).discarded) out.push({ roomId, id });
      return out;
    },
    forgetAll() {
      if (timer !== undefined) { clearTimer(timer); timer = undefined; }
      dirty.clear();
      cache.clear();
      const s = deps.store;
      if (!s) return;
      try {
        const keys: string[] = [];
        for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k?.startsWith(PICTURE_DRAFT_PREFIX)) keys.push(k); }
        for (const k of keys) s.removeItem(k);
      } catch { /* refused */ }
    },
  };
}

/** This device's localStorage, or undefined (node, a refused storage). */
export function deviceStore(): DraftStorage | undefined {
  try { return typeof localStorage === "undefined" ? undefined : localStorage; } catch { return undefined; }
}
