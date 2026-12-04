// What: when the 3D chess board (board3d.ts) draws a frame. It draws only when something changed (invalidate: the
// pieces, a resize, the camera moved by a drag or a wheel), while something is still moving by itself (a hop, the
// camera easing after a drag: the draw says so), and for the idle slow turn, which advances at most TURN_FPS times a
// second. It draws nothing while the page is hidden or the board is off screen (what changed meanwhile is drawn when it
// comes back), and the slow turn waits while a drawer, scrim or dialog is open over the page, or a press is under way
// elsewhere on it (holds, set by board-holds.ts). No three here: pure, so frame-scheduler.test.ts drives it with a fake
// clock.
// Why: the owner's phone, 2026-12-04: "When I hit the three lines next to Games, the window darkens and does nothing."
// The board drew a WebGL frame on every animation frame for its slow turn, for ever. Measured in headless Chrome on
// SwiftShader (a trace around the ☰ tap): every display frame that showed a new canvas image cost the GPU thread about
// 360 ms (the compositor reading the canvas back), so the GPU thread was 78% busy turning the board before the tap and
// 87 to 99% after it, the page drew under 3 frames a second, the tap itself took 2.6 to 4.6 s to arrive, and the
// drawer's slide (a CSS transition, which starts only when the compositor draws its first frame) stayed pending for 3 s
// and more with the document's clock stopped: the scrim showed, the drawer stayed off screen. With the board still (its
// turn and easing run out) the same tap opened the drawer in under a second with the GPU 22% busy. An idle board must
// leave the GPU to the page, and must stop asking for it the moment the page is touched or something opens over it.
// A canvas image already on its way when the finger lands is still shown (one long frame each), so the press, not the
// click a frame or two later, is where the turn stops (board-holds.ts): 380 to 766 ms from the tap to the drawer open.
// How to tell it works: frame-scheduler.test.ts (no frame booked when nothing changed; the turn capped, held and
// resumed without a jump); e2e/games.mjs step 12 (the ☰ drawer opens over a turning 3D board within a second).
// What makes it stale: a second continuous animation on the board (give it a reason to keep `moving`), or WebGL
// frames moving off the main thread (OffscreenCanvas in a worker).

/**
 * Why the board may not draw (hidden, offscreen) or may not turn by itself (any of them): the page hidden, the board off
 * screen, something open over the page, or a press under way somewhere else on the page (board-holds.ts).
 */
export type Hold = "hidden" | "offscreen" | "overlay" | "input";

export interface FrameClock {
  request(cb: (now: number) => void): number;
  cancel(id: number): void;
}

export interface FrameInfo {
  now: number;
  /** Seconds the slow turn advances in this frame: 0 when it isn't turning (or this is its first frame). */
  turn: number;
}

export interface FrameSchedulerOptions {
  clock: FrameClock;
  /** Draw one frame. True when something is still moving by itself (a hop, easing) and wants the next frame. */
  draw: (f: FrameInfo) => boolean;
  /** The idle slow turn's most frames a second (a drag, a hop and easing draw on every animation frame). */
  turnFps?: number;
}

export interface FrameScheduler {
  /** Something on the board changed: draw it (once). */
  invalidate(): void;
  /** The person wants the slow turn (SLOW TURN, or the board's first look before any touch). */
  setTurn(on: boolean): void;
  hold(reason: Hold, on: boolean): void;
  /** The slow turn is wanted and nothing holds it. */
  turning(): boolean;
  holds(): Hold[];
  /** A frame is booked with the clock. */
  booked(): boolean;
  /** Frames drawn so far. */
  frames(): number;
  dispose(): void;
}

/** A slow turn of a few degrees a second looks the same at 30 frames as at 120, at a quarter of the GPU's time. */
export const TURN_FPS = 30;
/** The most one turn frame advances (a late frame after a stall doesn't jump the board round). */
export const MAX_TURN_STEP_MS = 100;

export function createFrameScheduler({ clock, draw, turnFps = TURN_FPS }: FrameSchedulerOptions): FrameScheduler {
  const turnGap = 1000 / turnFps;
  const held = new Set<Hold>();
  let dirty = false;
  let moving = false;
  let turnWanted = false;
  let lastTurn: number | undefined;
  let booking = 0;
  let drawn = 0;
  let disposed = false;

  const blind = () => held.has("hidden") || held.has("offscreen");
  const turning = () => turnWanted && held.size === 0;
  const book = () => { booking = clock.request(tick); };
  const unbook = () => { if (booking) clock.cancel(booking); booking = 0; };

  function kick() {
    if (booking || disposed || blind()) return;
    if (dirty || moving || turning()) book();
  }

  function tick(now: number) {
    booking = 0;
    if (disposed || blind()) return;
    const turnNow = turning();
    if (!dirty && !moving && !turnNow) return;
    // Only the idle turn wants this frame, and its last one was under turnGap ago: wait for a later animation frame.
    // (The -1 keeps a 60 Hz screen's every other frame, 33.3 ms apart, from being skipped by a rounding hair.)
    if (!dirty && !moving && lastTurn !== undefined && now - lastTurn < turnGap - 1) { book(); return; }
    const turn = turnNow && lastTurn !== undefined ? Math.min(Math.max(0, now - lastTurn), MAX_TURN_STEP_MS) / 1000 : 0;
    lastTurn = turnNow ? now : undefined;
    dirty = false;
    moving = draw({ now, turn });
    drawn++;
    kick();
  }

  return {
    invalidate() { dirty = true; kick(); },
    setTurn(on) {
      turnWanted = on;
      if (!turning()) lastTurn = undefined; // starting again starts from where it stands, no catch-up
      kick();
    },
    hold(reason, on) {
      if (on === held.has(reason)) return;
      if (on) held.add(reason); else held.delete(reason);
      if (!turning()) lastTurn = undefined;
      if (blind()) unbook(); else kick();
    },
    turning,
    holds: () => [...held],
    booked: () => booking !== 0,
    frames: () => drawn,
    dispose() { disposed = true; unbook(); },
  };
}
