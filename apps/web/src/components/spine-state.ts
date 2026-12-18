// What: SPACES-SPEC S1 (1.3), where the spine's WORK goes: the last room this tab had open (its exact view: chat,
// board, a card, docs), kept in sessionStorage so it is per tab, else /workspace. A room no longer in my list (deleted,
// left, removed) is never the answer.
// Why: "the spine's WORK opens the last room I had open in this tab, else /workspace" (spec 1.3); a dead room would be a
// link to an error.
// How to tell it works: spine-state.test.ts; e2e/spaces.mjs (WORK from Home returns to the room it came from).
// What makes it stale: room addresses changing shape (they are promised unchanged forever, spec 1.3).
import type { RoomSummary } from "@commons/shared";

export const LAST_ROOM_KEY = "commons.work.lastRoom";
export const WORK_LANDING = "/workspace";

type Store = Pick<Storage, "getItem" | "setItem">;

/** sessionStorage, or nothing (private mode, tests): the spine still works, WORK opens /workspace. */
export function tabStore(): Store | undefined {
  try {
    return typeof sessionStorage === "undefined" ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}

/** The room id in a room address (/r/:id and every view under it), or undefined. */
export function roomOfPath(pathname: string): string | undefined {
  const m = /^\/r\/([^/]+)/.exec(pathname);
  return m ? m[1] : undefined;
}

/**
 * Forget the remembered room at sign-out (api/session.ts, beside forgetDrafts): the next person on a shared computer
 * must not find the last one's room address in this tab. Caught 2026-12-04 by e2e/public-rooms.mjs ("after SIGN OUT
 * this browser still holds ... commons.work.lastRoom") on the first ship run with S1 merged.
 */
export function forgetLastRoom(store: Pick<Storage, "removeItem"> | undefined): void {
  try { store?.removeItem(LAST_ROOM_KEY); } catch { /* storage refused: nothing was readable either */ }
}

export function rememberRoom(store: Store | undefined, pathname: string): void {
  if (!store || !roomOfPath(pathname)) return;
  try { store.setItem(LAST_ROOM_KEY, pathname); } catch { /* full or refused: WORK falls back to /workspace */ }
}

/** WORK's address: the remembered room's view while that room is still in my list, else /workspace. */
export function workHref(store: Store | undefined, rooms: readonly RoomSummary[] | undefined): string {
  let last: string | null = null;
  try { last = store?.getItem(LAST_ROOM_KEY) ?? null; } catch { last = null; }
  const id = last ? roomOfPath(last) : undefined;
  if (!last || !id || !rooms?.some((r) => r.id === id)) return WORK_LANDING;
  return last;
}

/**
 * UX walk card #40 (2026-12-17, "spine on short screens"): which edges of the spine's scrolling middle hide an entry, so
 * the cue (a fade and a small arrow) shows only there. A pixel of slack keeps a fractional scroll from lighting a cue.
 */
export function spineEdges(scrollTop: number, clientHeight: number, scrollHeight: number): { up: boolean; down: boolean } {
  if (scrollHeight <= clientHeight + 1) return { up: false, down: false };
  return { up: scrollTop > 1, down: scrollTop + clientHeight < scrollHeight - 1 };
}
