// What: what this browser last saw of each of my rooms' visibility (PHASE1-SPEC S2 "Public rooms", repair 2026-12-02),
// kept in localStorage per person, so the first room-list read of a page load can say which rooms went public while I
// was signed out or had no tab open: the same notice bar the live path shows (HomePage's visNotice).
// Why: a member who was away when the owner made a room public was told nothing on return (verifier, 2026-12-02): the
// live notice needs an open tab to hear room.updated, and a reconnect's re-read needs a list held from before the gap.
// No migration: the API keeps no "seen" per member, so this browser is the memory. Honest limit: a new device, another
// browser, or cleared site data has nothing to compare with and shows nothing (said in the spec).
// How to tell it works: live/seen-visibility.test.ts; e2e/public-rooms.mjs (the member's tab goes elsewhere, the room
// goes public, the member comes back to the notice).
// What makes it stale: a server-side "since you were last here" (then the API should say it, for every device), or the
// room list's shape (RoomSummary.visibility) changing.
import type { RoomSummary, RoomVisibility } from "@commons/shared";

/** The one localStorage key per person. */
export const seenKey = (userId: string) => `commons.seenVisibility.${userId}`;

/** What a Storage gives (window.localStorage, or a fake in tests). */
export type SeenStore = Pick<Storage, "getItem" | "setItem">;

/** The map this browser saved for this person, or undefined (never saved here, unreadable, or storage refused). */
export function readSeen(store: SeenStore | undefined, userId: string): Record<string, RoomVisibility> | undefined {
  try {
    const raw = store?.getItem(seenKey(userId));
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const out: Record<string, RoomVisibility> = {};
    for (const [id, v] of Object.entries(parsed)) if (v === "public" || v === "private") out[id] = v;
    return out;
  } catch {
    return undefined;
  }
}

/** Save what the list shows now (DMs left out: always private, nothing to switch). A refused write changes nothing. */
export function writeSeen(store: SeenStore | undefined, userId: string, rooms: Pick<RoomSummary, "id" | "visibility" | "dm">[]) {
  const map: Record<string, RoomVisibility> = {};
  for (const r of rooms) if (!r.dm) map[r.id] = r.visibility;
  try {
    store?.setItem(seenKey(userId), JSON.stringify(map));
  } catch { /* storage full or refused: the next load just has nothing to compare */ }
}

/**
 * Rooms the list shows as public that this browser last saw private. A room it never saw (joined elsewhere, or a first
 * visit on this device) is never reported: nothing here says it changed.
 */
export function missedPublic<T extends Pick<RoomSummary, "id" | "visibility">>(seen: Record<string, RoomVisibility> | undefined, list: T[]): T[] {
  if (!seen) return [];
  return list.filter((r) => r.visibility === "public" && seen[r.id] === "private");
}

/** What forgetting needs from a Storage. */
export type ForgetStore = Pick<Storage, "key" | "length" | "removeItem">;

/**
 * Forget every person's map in this browser (repair 2026-12-02, privacy): run at sign-out (api/session.ts signOut), so
 * the next person on a shared computer can't read which rooms the last one had and each one's public or private state.
 * Every commons.seenVisibility.* key goes, not only the signer-out's: a key left by someone who closed the browser without
 * signing out is the same leak. Honest consequence: signing back in on the same browser is like a new device; a room that
 * went public while I was signed out gets no notice. A refused storage throws nothing.
 */
export function forgetSeen(store: ForgetStore | undefined): void {
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k?.startsWith(seenKey(""))) keys.push(k);
    }
    for (const k of keys) store.removeItem(k);
  } catch { /* storage refused: nothing was readable either */ }
}

/** The browser's localStorage, or undefined where there is none (tests in node, a refused storage). */
export function browserStore(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
