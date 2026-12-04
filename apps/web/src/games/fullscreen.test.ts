// What: the chess board's FULL SCREEN plumbing (games/fullscreen.ts) against stand-in documents: the standard API, Safari's
// prefixed one, none at all (iPhone Safari: no button), a refused request, and leaving when nothing is full screen.
// How to tell it works: `npm test -w apps/web`.
import { describe, expect, it, vi } from "vitest";
import { enterFullscreen, exitFullscreen, fullscreenAvailable, fullscreenElement, onFullscreenChange } from "./fullscreen";

const docWith = (d: Record<string, unknown>, el: Record<string, unknown> = {}) => ({ documentElement: el, ...d }) as unknown as Document;

describe("the board's full screen", () => {
  it("is available with the standard API or Safari's prefixed one, not without", () => {
    expect(fullscreenAvailable(docWith({ fullscreenEnabled: true }, { requestFullscreen: () => undefined }))).toBe(true);
    expect(fullscreenAvailable(docWith({ webkitFullscreenEnabled: true }, { webkitRequestFullscreen: () => undefined }))).toBe(true);
    expect(fullscreenAvailable(docWith({ fullscreenEnabled: false }, { requestFullscreen: () => undefined }))).toBe(false); // a policy said no
    expect(fullscreenAvailable(docWith({}))).toBe(false); // iPhone Safari: video only
    expect(fullscreenAvailable(undefined)).toBe(false);
  });

  it("enters through whichever the element has, and says false when refused", async () => {
    const std = vi.fn(async () => undefined);
    expect(await enterFullscreen({ requestFullscreen: std } as unknown as Element)).toBe(true);
    expect(std).toHaveBeenCalledWith({ navigationUI: "hide" });
    const wk = vi.fn();
    expect(await enterFullscreen({ webkitRequestFullscreen: wk } as unknown as Element)).toBe(true);
    expect(wk).toHaveBeenCalled();
    expect(await enterFullscreen({ requestFullscreen: async () => { throw new TypeError("no gesture"); } } as unknown as Element)).toBe(false);
    expect(await enterFullscreen({} as Element)).toBe(false);
  });

  it("leaves only when something is full screen, and reads the element either way", async () => {
    const exit = vi.fn(async () => undefined);
    await exitFullscreen(docWith({ fullscreenElement: null, exitFullscreen: exit }));
    expect(exit).not.toHaveBeenCalled();
    const box = {} as Element;
    await exitFullscreen(docWith({ fullscreenElement: box, exitFullscreen: exit }));
    expect(exit).toHaveBeenCalledTimes(1);
    const wkExit = vi.fn();
    await exitFullscreen(docWith({ webkitFullscreenElement: box, webkitExitFullscreen: wkExit }));
    expect(wkExit).toHaveBeenCalled();
    expect(fullscreenElement(docWith({ webkitFullscreenElement: box }))).toBe(box);
    expect(fullscreenElement(docWith({}))).toBe(null);
    await exitFullscreen(docWith({ fullscreenElement: box, exitFullscreen: async () => { throw new Error("gone"); } })); // no throw
  });

  it("hears both change events, and stops", () => {
    const target = new EventTarget();
    const fn = vi.fn();
    const stop = onFullscreenChange(target as unknown as Document, fn);
    target.dispatchEvent(new Event("fullscreenchange"));
    target.dispatchEvent(new Event("webkitfullscreenchange"));
    expect(fn).toHaveBeenCalledTimes(2);
    stop();
    target.dispatchEvent(new Event("fullscreenchange"));
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
