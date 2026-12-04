// What: the 3D board's render-on-demand rule (games/frame-scheduler.ts) on a fake clock: no frame is booked when nothing
// changed; a change draws once; a hop or easing draws until it says it is done; the slow turn advances by the time that
// passed, at most TURN_FPS frames a second, never more than MAX_TURN_STEP_MS in one frame; any hold stops the turn and
// it starts again with no jump; hidden or off screen nothing draws, and what changed meanwhile is drawn on the way back.
// Why: the board drawing on every animation frame held the ☰ drawer's slide on the owner's phone (2026-12-04).
// How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import { MAX_TURN_STEP_MS, TURN_FPS, createFrameScheduler, type FrameInfo } from "./frame-scheduler";

/** A clock whose animation frames come only when the test says (`frame(ms later)`). */
function fakeClock() {
  let now = 1000;
  let next = 1;
  const queued = new Map<number, (t: number) => void>();
  return {
    clock: {
      request: (cb: (t: number) => void) => { const id = next++; queued.set(id, cb); return id; },
      cancel: (id: number) => { queued.delete(id); },
    },
    /** One animation frame, `ms` after the last: runs what was booked. */
    frame(ms = 1000 / 60) {
      now += ms;
      const cbs = [...queued.values()];
      queued.clear();
      for (const cb of cbs) cb(now);
    },
    pending: () => queued.size,
  };
}

function setup(draw: (f: FrameInfo) => boolean = () => false) {
  const c = fakeClock();
  const drawn: FrameInfo[] = [];
  const s = createFrameScheduler({ clock: c.clock, draw: (f) => { drawn.push(f); return draw(f); } });
  return { c, s, drawn };
}

describe("the 3D board's frames", () => {
  it("books no frame when nothing changed, and none after a change is drawn", () => {
    const { c, s, drawn } = setup();
    expect(s.booked()).toBe(false);
    for (let i = 0; i < 10; i++) c.frame();
    expect(drawn).toHaveLength(0);
    s.invalidate();
    s.invalidate(); // two changes before the frame: one frame
    expect(c.pending()).toBe(1);
    c.frame();
    expect(drawn).toHaveLength(1);
    expect(s.booked()).toBe(false);
    for (let i = 0; i < 10; i++) c.frame();
    expect(drawn).toHaveLength(1);
    expect(s.frames()).toBe(1);
  });

  it("keeps drawing while the draw says something is still moving (a hop, easing), then stops", () => {
    let left = 3;
    const { c, s, drawn } = setup(() => --left > 0);
    s.invalidate();
    for (let i = 0; i < 10; i++) c.frame();
    expect(drawn).toHaveLength(3);
    expect(s.booked()).toBe(false);
  });

  it("turns at most TURN_FPS frames a second, by the seconds that passed", () => {
    const { c, s, drawn } = setup();
    s.setTurn(true);
    expect(s.turning()).toBe(true);
    for (let i = 0; i < 60; i++) c.frame(1000 / 60); // one second of a 60 Hz screen
    expect(drawn.length).toBeGreaterThanOrEqual(TURN_FPS - 1);
    expect(drawn.length).toBeLessThanOrEqual(TURN_FPS + 1);
    expect(drawn[0].turn).toBe(0); // the first frame of a turn starts it; it doesn't catch up
    const turned = drawn.reduce((a, f) => a + f.turn, 0);
    expect(turned).toBeGreaterThan(0.9);
    expect(turned).toBeLessThanOrEqual(1);
    // A 120 Hz phone draws the turn no more often.
    const fast = setup();
    fast.s.setTurn(true);
    for (let i = 0; i < 120; i++) fast.c.frame(1000 / 120);
    expect(fast.drawn.length).toBeLessThanOrEqual(TURN_FPS + 1);
  });

  it("a change while turning is drawn at the next animation frame, not held to the turn's pace", () => {
    const { c, s, drawn } = setup();
    s.setTurn(true);
    c.frame();
    c.frame(); // a turn frame
    const n = drawn.length;
    s.invalidate();
    c.frame(1);
    expect(drawn.length).toBe(n + 1);
  });

  it("never turns more than MAX_TURN_STEP_MS in one frame (a late frame after a stall)", () => {
    const { c, s, drawn } = setup();
    s.setTurn(true);
    c.frame();
    c.frame(40);
    c.frame(5000);
    expect(drawn.at(-1)!.turn).toBe(MAX_TURN_STEP_MS / 1000);
  });

  it("an overlay holds the turn (no frames), and the turn starts again from where it stood", () => {
    const { c, s, drawn } = setup();
    s.setTurn(true);
    for (let i = 0; i < 10; i++) c.frame();
    s.hold("overlay", true);
    expect(s.turning()).toBe(false);
    expect(s.holds()).toEqual(["overlay"]);
    const n = drawn.length;
    for (let i = 0; i < 120; i++) c.frame();
    expect(drawn.length).toBe(n);
    expect(s.booked()).toBe(false);
    // A move arriving under the drawer is still drawn, once.
    s.invalidate();
    c.frame();
    c.frame();
    expect(drawn.length).toBe(n + 1);
    expect(drawn.at(-1)!.turn).toBe(0);
    // A press elsewhere holds it the same way, and both must let go before it turns.
    s.hold("input", true);
    s.hold("overlay", false);
    expect(s.turning()).toBe(false);
    for (let i = 0; i < 30; i++) c.frame();
    expect(drawn.length).toBe(n + 1);
    s.hold("input", false);
    expect(s.turning()).toBe(true);
    c.frame(3000);
    expect(drawn.at(-1)!.turn).toBe(0); // no jump for the seconds it was held
    c.frame(50);
    expect(drawn.at(-1)!.turn).toBeCloseTo(0.05, 5);
  });

  it("hidden or off screen nothing draws; what changed meanwhile is drawn on the way back", () => {
    const { c, s, drawn } = setup();
    s.setTurn(true);
    c.frame();
    s.hold("hidden", true);
    expect(s.booked()).toBe(false);
    s.invalidate();
    for (let i = 0; i < 30; i++) c.frame();
    expect(drawn).toHaveLength(1);
    s.hold("hidden", false);
    s.hold("offscreen", true);
    s.invalidate();
    for (let i = 0; i < 30; i++) c.frame();
    expect(drawn).toHaveLength(1);
    s.hold("offscreen", false);
    c.frame();
    expect(drawn).toHaveLength(2);
    expect(drawn[1].turn).toBe(0);
  });

  it("the turn off (reduced motion, a touch, FROM ABOVE) books nothing; on again it turns", () => {
    const { c, s, drawn } = setup();
    s.setTurn(true);
    c.frame();
    s.setTurn(false);
    for (let i = 0; i < 30; i++) c.frame();
    expect(drawn).toHaveLength(1);
    expect(s.booked()).toBe(false);
    s.setTurn(true);
    for (let i = 0; i < 30; i++) c.frame();
    expect(drawn.length).toBeGreaterThan(10);
  });

  it("disposed, it books and draws nothing", () => {
    const { c, s, drawn } = setup();
    s.setTurn(true);
    s.dispose();
    s.invalidate();
    for (let i = 0; i < 10; i++) c.frame();
    expect(drawn).toHaveLength(0);
    expect(c.pending()).toBe(0);
  });
});
