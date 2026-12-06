// What: SPACES-SPEC G2, which board a person sees: the 3D voxel board or the flat pixel board ("3D | FLAT", one tap),
// remembered per device (localStorage `commons.chess.view`, not per account: it is about the screen in hand). The 3D
// board is the default when this browser can start WebGL 2; with no WebGL the flat board is the only one (the switch
// says why). Under prefers-reduced-motion the 3D board stays the default but never turns by itself and moves land
// without a hop (Board3D reads reducedMotion): the person still turns it by hand, and FLAT is one tap.
// Why: the owner approved the 3D look as the board (TG 37052) with the flat board one tap away; a phone that can't draw
// 3D, or a person who prefers flat, keeps it without asking again.
// How to tell it works: games/view-pref.test.ts; e2e/games.mjs (FLAT sticks across a reload).
// What makes it stale: a per-account preference (the profile), a third view.
// 2026-12-05 (the hex arena in 3D, arena/ArenaBoard.tsx): the arena's map has the same switch with its own key
// (`commons.arena.view`, ARENA_VIEW_KEY): a person may want chess in 3D and the arena flat, or the other way round.

export type BoardMode = "3d" | "flat";
export const BOARD_MODE_KEY = "commons.chess.view";
export const ARENA_VIEW_KEY = "commons.arena.view";

type Store = Pick<Storage, "getItem" | "setItem">;

export function browserStore(): Store | undefined {
  try { return typeof localStorage === "undefined" ? undefined : localStorage; } catch { return undefined; }
}

/** The board to show: the remembered one if this device can draw it, else 3D when WebGL 2 starts, else flat. */
export function readBoardMode(store: Store | undefined, webgl: boolean, key = BOARD_MODE_KEY): BoardMode {
  let saved: string | null = null;
  try { saved = store?.getItem(key) ?? null; } catch { /* storage blocked */ }
  if (saved === "flat") return "flat";
  return webgl ? "3d" : "flat";
}

export function writeBoardMode(store: Store | undefined, mode: BoardMode, key = BOARD_MODE_KEY): void {
  try { store?.setItem(key, mode); } catch { /* storage blocked: the choice lasts this page only */ }
}
