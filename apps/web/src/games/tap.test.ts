// What: a tap on a 3D board (games/tap.ts, the chess board's and the arena's): a lift near where it went down and soon
// is a tap; a drag, a hold, another pointer's lift, or any lift after a pointercancel is not (review card #14).
// How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import { TAP_MS, TAP_PX, createTapTracker } from "./tap";

const at = (x: number, y: number, id = 1) => ({ clientX: x, clientY: y, pointerId: id });

describe("a tap on a 3D board", () => {
  it("a lift near where it went down, soon, is a tap; a drag or a hold is not", () => {
    let t = 0;
    const tap = createTapTracker(() => t);
    tap.down(at(100, 100));
    t = 100;
    expect(tap.up(at(100 + TAP_PX, 100))).toBe(true);
    tap.down(at(100, 100));
    expect(tap.up(at(100 + TAP_PX + 1, 100))).toBe(false);
    tap.down(at(100, 100));
    t += TAP_MS + 1;
    expect(tap.up(at(100, 100))).toBe(false);
  });
  it("a cancelled press is no press: its lift (or a later lift of the same pointer) is never a tap", () => {
    const tap = createTapTracker(() => 0);
    tap.down(at(50, 50));
    tap.cancel();
    expect(tap.up(at(50, 50))).toBe(false);
    // Without the cancel, the same lift would have been a tap.
    tap.down(at(50, 50));
    expect(tap.up(at(50, 50))).toBe(true);
  });
  it("another pointer's lift isn't this press's tap, and a lift with no press is nothing", () => {
    const tap = createTapTracker(() => 0);
    expect(tap.up(at(10, 10))).toBe(false);
    tap.down(at(10, 10, 1));
    expect(tap.up(at(10, 10, 2))).toBe(false);
  });
});
