// What: the composer's unsent draft, kept per person and room in this tab's sessionStorage (test crew run 3, UX 55,
// 2026-12-02). The text and its @ picks come back after a room switch or a reload; a send that empties the box clears
// it. Keys: "commons.draft.<personId>.<roomId>". Sign-out, and a session the server ended, remove every one of them
// from this tab (forgetDrafts, run by api/session.ts beside forgetSeen): a draft is the last person's words and holds
// their id and a room id, so the next person at a shared computer must not find it.
// Why: the draft lived only in the box's state, so clicking to another room and back, or a reload, emptied it.
// How to tell it works: composer-draft.test.ts (a fake Storage); the sign-out tests in api/live-socket.test.ts.
// What makes it stale: the picks' shape (mention-picks.ts Picked) changing; a stored draft that doesn't parse as one is
// read as empty.
// UPLOADS-SPEC F1f part 2 (2026-12-03): the ROOM composer's draft moved onto attach/draft.ts (localStorage, the same
// key shape, with the reply target and the pictures; sign-out clears it through attach/app-files.ts). What stays here
// is the card comments' draft (live/comments.ts, CardComments.tsx, CardDialog.tsx) and forgetDrafts for this tab.
import type { Picked } from "./mention-picks";
import type { Draft } from "./composer-sends";

/** What a Storage gives (window.sessionStorage, or a fake in tests). */
export interface DraftStore { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

export const DRAFT_PREFIX = "commons.draft.";
export const draftKeyOf = (personId: string, roomId: string) => `${DRAFT_PREFIX}${personId}.${roomId}`;

function tabStore(): DraftStore | undefined {
  try { return typeof sessionStorage === "undefined" ? undefined : sessionStorage; } catch { return undefined; }
}

/** What forgetting needs from a Storage (the same three things live/seen-visibility.ts forgetSeen needs). */
export type DraftForgetStore = Pick<Storage, "key" | "length" | "removeItem">;

/** This tab's sessionStorage, or undefined where there is none (tests in node, a refused storage). */
export function browserTabStore(): Storage | undefined {
  try { return typeof sessionStorage === "undefined" ? undefined : sessionStorage; } catch { return undefined; }
}

/**
 * Forget every kept draft in this tab (merge seam, 2026-12-02: run 3's drafts met the sign-out clear). Every
 * commons.draft.* key goes, whoever's it is, and nothing else. A refused storage throws nothing.
 */
export function forgetDrafts(store: DraftForgetStore | undefined): void {
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k?.startsWith(DRAFT_PREFIX)) keys.push(k);
    }
    for (const k of keys) store.removeItem(k);
  } catch { /* storage refused: nothing was readable either */ }
}

const EMPTY: Draft = { text: "", picked: [] };

/** A stored @ pick that still has the shape mention-picks.ts gives (Composer.tsx reads draft.ts's picks through it). */
export function isPicked(x: unknown): x is Picked {
  const p = x as Picked;
  return !!p && typeof p.id === "string" && (p.type === "user" || p.type === "agent") && Array.isArray(p.spans)
    && p.spans.every((s) => typeof s?.at === "number" && typeof s?.name === "string");
}

export function loadDraft(key: string | undefined, store: DraftStore | undefined = tabStore()): Draft {
  if (!key || !store) return EMPTY;
  try {
    const raw = store.getItem(key);
    if (!raw) return EMPTY;
    const d = JSON.parse(raw) as Draft;
    if (typeof d?.text !== "string") return EMPTY;
    return { text: d.text, picked: Array.isArray(d.picked) ? d.picked.filter(isPicked) : [] };
  } catch {
    return EMPTY;
  }
}

/** An empty box removes the key (a sent draft leaves nothing behind). */
export function saveDraft(key: string | undefined, d: Draft, store: DraftStore | undefined = tabStore()): void {
  if (!key || !store) return;
  try {
    if (!d.text) store.removeItem(key);
    else store.setItem(key, JSON.stringify({ text: d.text, picked: d.picked }));
  } catch { /* storage full or refused: the draft lives in the box only */ }
}
