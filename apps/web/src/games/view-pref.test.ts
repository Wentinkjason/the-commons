// What: SPACES-SPEC G2's 3D | FLAT choice (games/view-pref.ts): 3D by default where WebGL 2 starts, flat where it
// doesn't, FLAT remembered per device and kept, a remembered 3D ignored on a device that can't draw it, and blocked
// storage never breaking the page. How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import { ARENA_VIEW_KEY, BOARD_MODE_KEY, readBoardMode, writeBoardMode } from "./view-pref";

const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe("the board view", () => {
  it("3D by default with WebGL, flat without", () => {
    expect(readBoardMode(store(), true)).toBe("3d");
    expect(readBoardMode(store(), false)).toBe("flat");
    expect(readBoardMode(undefined, true)).toBe("3d");
  });
  it("remembers FLAT on this device, and 3D only where it can be drawn", () => {
    const s = store();
    writeBoardMode(s, "flat");
    expect(s.m.get(BOARD_MODE_KEY)).toBe("flat");
    expect(readBoardMode(s, true)).toBe("flat");
    writeBoardMode(s, "3d");
    expect(readBoardMode(s, true)).toBe("3d");
    expect(readBoardMode(s, false)).toBe("flat");
  });
  it("blocked storage reads as no choice and writes nothing", () => {
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readBoardMode(blocked, true)).toBe("3d");
    expect(() => writeBoardMode(blocked, "flat")).not.toThrow();
  });
  it("the arena's map keeps its own choice (2026-12-05): FLAT for chess leaves the arena in 3D, and the other way round", () => {
    const s = store();
    writeBoardMode(s, "flat");
    expect(readBoardMode(s, true, ARENA_VIEW_KEY)).toBe("3d");
    writeBoardMode(s, "flat", ARENA_VIEW_KEY);
    expect(s.m.get(ARENA_VIEW_KEY)).toBe("flat");
    expect(readBoardMode(s, true, ARENA_VIEW_KEY)).toBe("flat");
    writeBoardMode(s, "3d");
    expect(readBoardMode(s, true)).toBe("3d");
    expect(readBoardMode(s, true, ARENA_VIEW_KEY)).toBe("flat");
    expect(readBoardMode(s, false, ARENA_VIEW_KEY)).toBe("flat");
  });
});
