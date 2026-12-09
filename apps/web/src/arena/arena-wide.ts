// What: the arena's EXPAND, remembered per browser (localStorage `commons.arena.wide`, "1" when on, as the board's other
// switches in games/view-pref.ts and arena-anim.ts ARENA_MOTION_KEY): from 1280 px, while an arena plays, the table's
// 360 px STORY column is put away and the ARENA takes the table's whole width (Arena.css .table-split.arena-wide). The
// board's EXPAND button (arena/ArenaBoard.tsx) and the table's split (components/RoomView.tsx TableSplit) read one store,
// so pressing it changes both at once.
// Why: the owner, 2026-12-09: on a computer the tabletop board is small, "scaled for a phone". At 1440 the arena's pane
// was 556 px between the room list, the STORY and the member panel; EXPAND gives it the STORY's 360.
// How to tell it works: arena/arena-wide.test.ts; e2e/arena-fullscreen.mjs (EXPAND at 1280, 1440 and 1920; kept across a
// reload; pressed again, the STORY back).
// What makes it stale: a per-account preference, or the STORY column changing width or place.
import { useSyncExternalStore } from "react";
import { browserStore } from "../games/view-pref";

export const ARENA_WIDE_KEY = "commons.arena.wide";
type Store = Pick<Storage, "getItem" | "setItem">;

export function readWide(store: Store | undefined): boolean {
  try { return store?.getItem(ARENA_WIDE_KEY) === "1"; } catch { return false; }
}

export function writeWide(store: Store | undefined, on: boolean): void {
  try { store?.setItem(ARENA_WIDE_KEY, on ? "1" : "0"); } catch { /* storage blocked: the choice lasts this page only */ }
}

// The page's copy (so a browser that blocks storage still toggles for this page), and who to tell when it changes.
let current: boolean | undefined;
const listeners = new Set<() => void>();

export function getWide(store: Store | undefined = browserStore()): boolean {
  if (current === undefined) current = readWide(store);
  return current;
}

export function setWide(on: boolean, store: Store | undefined = browserStore()): void {
  current = on;
  writeWide(store, on);
  for (const fn of [...listeners]) fn();
}

export function subscribeWide(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** For tests: forget the page's copy (the next read is the store's). */
export function resetWideForTests(): void { current = undefined; }

/** EXPAND as this page has it, and its switch. */
export function useArenaWide(): [boolean, (on: boolean) => void] {
  const wide = useSyncExternalStore(subscribeWide, () => getWide(), () => false);
  return [wide, setWide];
}
