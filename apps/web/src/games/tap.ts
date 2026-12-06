// What: when a press on a 3D board (games/board3d.ts, the chess board; arena/arena3d.ts, the hex arena) is a tap: the
// same pointer lifted within TAP_PX of where it went down and within TAP_MS. A press the browser cancels (pointercancel:
// the page scrolled, a second finger, the system took the gesture) is no press at all: its lift is never a tap.
// Why: review card #14 (Juno, 2026-12-05): with `down` left set after a pointercancel, a later lift of the same pointer
// id near the same spot could read as a tap the person never made, a move or an attack sent from a gesture. One place,
// pure, so both boards keep the same rule and it is tested without WebGL (tap.test.ts).
// What makes it stale: a board that wants long presses or double taps (they'd add their own state here).

/** Farther than this from where it went down, the press was a drag (the camera turned), not a tap. */
export const TAP_PX = 6;
/** Longer than this, the press was a hold, not a tap. */
export const TAP_MS = 650;

export interface PointerLike { clientX: number; clientY: number; pointerId: number }

export interface TapTracker {
  down(e: PointerLike): void;
  /** The browser cancelled the press: forget it. */
  cancel(): void;
  /** True when this lift ends a tap. */
  up(e: PointerLike): boolean;
}

export function createTapTracker(now: () => number = () => performance.now()): TapTracker {
  let pressed: { x: number; y: number; t: number; id: number } | undefined;
  return {
    down(e) { pressed = { x: e.clientX, y: e.clientY, t: now(), id: e.pointerId }; },
    cancel() { pressed = undefined; },
    up(e) {
      const p = pressed;
      pressed = undefined;
      if (!p || p.id !== e.pointerId) return false;
      return Math.hypot(e.clientX - p.x, e.clientY - p.y) <= TAP_PX && now() - p.t <= TAP_MS;
    },
  };
}
