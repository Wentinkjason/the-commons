// What: the Fullscreen API for the chess board's FULL SCREEN (ChessBoard.tsx): whether this browser can put an element
// full screen (iPhone Safari can't, so the button isn't drawn there), entering and leaving, which element is full
// screen, and its change event. Older Safari's webkit-prefixed names are used where the standard ones are missing.
// Why: the owner, 2026-12-04, on the 3D board at a computer: "We really need to have the 3D chessboard have the ability
// to pop out or be resized". Escape (the browser's own) or the button again leaves.
// How to tell it works: fullscreen.test.ts (the standard API, the prefixed one, none); e2e/games.mjs step 9 (FULL
// SCREEN at 1440: the board fills the screen and draws at its new size; Escape leaves).
// 2026-12-09: the arena's board uses it too (arena/ArenaBoard.tsx FULL SCREEN, the playing arena's pane full screen;
// e2e/arena-fullscreen.mjs). Left here, not moved, so the chess board's imports stay as they are.
// What makes it stale: a third element on the site going full screen (move this to components/ then).

type FsDoc = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type FsEl = Element & { webkitRequestFullscreen?: () => Promise<void> | void };

/** This browser can put an element (not only a video) full screen. */
export function fullscreenAvailable(doc: Document | undefined = typeof document === "undefined" ? undefined : document): boolean {
  if (!doc) return false;
  const d = doc as FsDoc;
  const el = doc.documentElement as FsEl | null;
  if (d.fullscreenEnabled && typeof el?.requestFullscreen === "function") return true;
  return !!d.webkitFullscreenEnabled && typeof el?.webkitRequestFullscreen === "function";
}

export function fullscreenElement(doc: Document = document): Element | null {
  const d = doc as FsDoc;
  return d.fullscreenElement ?? d.webkitFullscreenElement ?? null;
}

/** Put `el` full screen. False when the browser refused (no user gesture, a permissions policy). */
export async function enterFullscreen(el: Element): Promise<boolean> {
  const e = el as FsEl;
  try {
    if (typeof e.requestFullscreen === "function") await e.requestFullscreen({ navigationUI: "hide" });
    else if (typeof e.webkitRequestFullscreen === "function") await e.webkitRequestFullscreen();
    else return false;
    return true;
  } catch {
    return false;
  }
}

export async function exitFullscreen(doc: Document = document): Promise<void> {
  const d = doc as FsDoc;
  if (!fullscreenElement(doc)) return;
  try {
    if (typeof d.exitFullscreen === "function") await d.exitFullscreen();
    else await d.webkitExitFullscreen?.();
  } catch { /* already left (Escape won the race) */ }
}

/** Call `fn` whenever an element enters or leaves full screen. Returns the stop. */
export function onFullscreenChange(doc: Document, fn: () => void): () => void {
  doc.addEventListener("fullscreenchange", fn);
  doc.addEventListener("webkitfullscreenchange", fn);
  return () => {
    doc.removeEventListener("fullscreenchange", fn);
    doc.removeEventListener("webkitfullscreenchange", fn);
  };
}
