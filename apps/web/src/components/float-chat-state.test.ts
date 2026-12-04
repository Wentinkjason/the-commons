// What: the floating chat's pure rules (float-chat-state.ts): the panel always wholly inside the window and never under
// its minimum size where the window allows it, a drag and a resize clamped the same way, the shrunk bar's own place,
// arrow-key steps, the phone drawer's height, what is saved on this device (and that a bad or foreign value reads as
// closed rather than a broken window), and the room picker's lists (rooms, DMs, tables, in the list's order, with
// unread counts) and the room it opens on.
// Why: a floating window that can be dragged off screen, or comes back on a smaller window where it can't be reached,
// covers the page's own controls with no way back; these rules are what prevents it (the owner's TG 36999 request).
// How to tell it works: `npm test -w apps/web`. What makes it stale: the rules' numbers (MIN_W, MIN_H, BAR_H, the 760 px
// phone width) or RoomSummary's room kinds changing.
import { describe, expect, it } from "vitest";
import type { RoomSummary } from "@commons/shared";
import {
  BAR_H, BIG_STEP, CLOSED, EDGE, EDGES, MIN_H, MIN_W, START_H, START_W, STEP, arrowStep, barRect, clampRect, drawerHeight, floatChatKey,
  isPhoneWidth, moveRect, optionText, parseFloatChat, pickerGroups, readFloatChat, resizeEdge, resizeRect, roomLabel, startRect, startRoom,
  writeFloatChat, type Rect, type Viewport,
} from "./float-chat-state";

const DESK: Viewport = { w: 1440, h: 900 };
const inside = (r: Rect, vp: Viewport) => r.x >= 0 && r.y >= 0 && r.x + r.w <= vp.w && r.y + r.h <= vp.h;

describe("the panel's place and size", () => {
  it("starts at the bottom right, EDGE from both edges, at its start size", () => {
    expect(startRect(DESK)).toEqual({ x: 1440 - START_W - EDGE, y: 900 - START_H - EDGE, w: START_W, h: START_H });
  });

  it("is pulled wholly back inside the window from any side", () => {
    for (const r of [
      { x: -500, y: 40, w: 380, h: 500 }, { x: 2000, y: 40, w: 380, h: 500 },
      { x: 100, y: -300, w: 380, h: 500 }, { x: 100, y: 5000, w: 380, h: 500 }, { x: 1300, y: 800, w: 380, h: 500 },
    ]) {
      const c = clampRect(r, DESK);
      expect(inside(c, DESK)).toBe(true);
      expect(c.w).toBe(380);
      expect(c.h).toBe(500);
    }
    expect(clampRect({ x: 1300, y: 800, w: 380, h: 500 }, DESK)).toEqual({ x: 1060, y: 400, w: 380, h: 500 });
  });

  it("keeps a place that already fits exactly as it is", () => {
    expect(clampRect({ x: 200, y: 120, w: 420, h: 520 }, DESK)).toEqual({ x: 200, y: 120, w: 420, h: 520 });
  });

  it("never goes under its minimum size, and never over the window", () => {
    expect(clampRect({ x: 10, y: 10, w: 50, h: 40 }, DESK)).toEqual({ x: 10, y: 10, w: MIN_W, h: MIN_H });
    const big = clampRect({ x: 0, y: 0, w: 4000, h: 3000 }, DESK);
    expect(big).toEqual({ x: 0, y: 0, w: 1440, h: 900 });
  });

  it("on a window smaller than its minimum, takes the window rather than hanging out of it", () => {
    const tiny = { w: 240, h: 200 };
    const c = clampRect({ x: 50, y: 50, w: 380, h: 500 }, tiny);
    expect(c).toEqual({ x: 0, y: 0, w: 240, h: 200 });
    expect(inside(c, tiny)).toBe(true);
  });

  it("follows the window when it shrinks: the stored place, clamped again, is still wholly on screen", () => {
    const stored = { x: 1000, y: 380, w: 400, h: 500 };
    for (const vp of [{ w: 1024, h: 768 }, { w: 800, h: 600 }, { w: 761, h: 500 }]) {
      const c = clampRect(stored, vp);
      expect(inside(c, vp)).toBe(true);
      expect(c.w).toBe(400);
    }
    // And back on the big window it is where the person left it.
    expect(clampRect(stored, DESK)).toEqual(stored);
  });

  it("reads a missing or broken rect as the start place", () => {
    expect(clampRect(undefined, DESK)).toEqual(startRect(DESK));
    expect(clampRect({ x: Number.NaN, y: 0, w: 300, h: 300 }, DESK)).toEqual(startRect(DESK));
    expect(clampRect({ x: 0, y: Infinity, w: 300, h: 300 }, DESK)).toEqual(startRect(DESK));
    expect(clampRect({ x: 0, y: 0, w: 300 } as Partial<Rect>, DESK)).toEqual(startRect(DESK));
  });

  it("moves by a drag and stops at the window's edges", () => {
    const start = { x: 600, y: 200, w: 380, h: 500 };
    expect(moveRect(start, -250, 100, DESK)).toEqual({ x: 350, y: 300, w: 380, h: 500 });
    expect(moveRect(start, -5000, -5000, DESK)).toEqual({ x: 0, y: 0, w: 380, h: 500 });
    expect(moveRect(start, 5000, 5000, DESK)).toEqual({ x: 1440 - 380, y: 900 - 500, w: 380, h: 500 });
  });

  it("moves the shrunk bar down to the bottom edge, keeping the panel's size for when it opens", () => {
    const start = { x: 600, y: 200, w: 380, h: 500 };
    const moved = moveRect(start, 0, 5000, DESK, true);
    expect(moved).toEqual({ x: 600, y: 900 - BAR_H, w: 380, h: 500 });
    expect(barRect(moved, DESK)).toEqual({ x: 600, y: 900 - BAR_H, w: 380, h: BAR_H });
    // Opened there, the panel is lifted just enough to fit.
    expect(clampRect(moved, DESK)).toEqual({ x: 600, y: 400, w: 380, h: 500 });
  });

  it("draws the bar inside the window wherever it was stored", () => {
    for (const r of [{ x: -40, y: -40, w: 380, h: 500 }, { x: 5000, y: 5000, w: 380, h: 500 }]) {
      const b = barRect(r, DESK);
      expect(inside(b, DESK)).toBe(true);
      expect(b.h).toBe(BAR_H);
    }
    expect(barRect(undefined, DESK)).toEqual({ ...startRect(DESK), h: BAR_H });
  });

  it("resizes from the corner, its top left fixed, between the minimum and the window's edge", () => {
    const start = { x: 600, y: 200, w: 380, h: 500 };
    expect(resizeRect(start, 120, 80, DESK)).toEqual({ x: 600, y: 200, w: 500, h: 580 });
    expect(resizeRect(start, -1000, -1000, DESK)).toEqual({ x: 600, y: 200, w: MIN_W, h: MIN_H });
    expect(resizeRect(start, 5000, 5000, DESK)).toEqual({ x: 600, y: 200, w: 1440 - 600, h: 900 - 200 });
  });

  // 2026-12-04: any edge or corner (the owner: the pop-out chat "needs to have the ability to be resized").
  it("resizes from the left and top edges: that edge follows the pointer, the opposite one stays put", () => {
    const start = { x: 600, y: 200, w: 380, h: 500 };
    expect(resizeEdge(start, "w", -100, 999, DESK)).toEqual({ x: 500, y: 200, w: 480, h: 500 }); // dy ignored
    expect(resizeEdge(start, "w", 50, 0, DESK)).toEqual({ x: 650, y: 200, w: 330, h: 500 });
    expect(resizeEdge(start, "n", 999, -150, DESK)).toEqual({ x: 600, y: 50, w: 380, h: 650 }); // dx ignored
    expect(resizeEdge(start, "n", 0, 120, DESK)).toEqual({ x: 600, y: 320, w: 380, h: 380 });
    // The right edge (x + w) and the bottom (y + h) never moved.
    for (const [e, dx, dy] of [["w", -100, 0], ["w", 50, 0], ["n", 0, -150], ["n", 0, 120], ["nw", -40, -30]] as const) {
      const r = resizeEdge(start, e, dx, dy, DESK);
      expect(r.x + r.w).toBe(980);
      expect(r.y + r.h).toBe(700);
    }
  });

  it("the left and top edges stop at the window's edge and at the minimum size, without moving the far edge", () => {
    const start = { x: 600, y: 200, w: 380, h: 500 };
    expect(resizeEdge(start, "w", -5000, 0, DESK)).toEqual({ x: 0, y: 200, w: 980, h: 500 });
    expect(resizeEdge(start, "w", 5000, 0, DESK)).toEqual({ x: 980 - MIN_W, y: 200, w: MIN_W, h: 500 });
    expect(resizeEdge(start, "n", 0, -5000, DESK)).toEqual({ x: 600, y: 0, w: 380, h: 700 });
    expect(resizeEdge(start, "n", 0, 5000, DESK)).toEqual({ x: 600, y: 700 - MIN_H, w: 380, h: MIN_H });
  });

  it("the right and bottom edges alone change one side; corners change two", () => {
    const start = { x: 600, y: 200, w: 380, h: 500 };
    expect(resizeEdge(start, "e", 70, 999, DESK)).toEqual({ x: 600, y: 200, w: 450, h: 500 });
    expect(resizeEdge(start, "s", 999, 40, DESK)).toEqual({ x: 600, y: 200, w: 380, h: 540 });
    expect(resizeEdge(start, "e", 5000, 0, DESK)).toEqual({ x: 600, y: 200, w: 840, h: 500 });
    expect(resizeEdge(start, "se", 70, 40, DESK)).toEqual(resizeRect(start, 70, 40, DESK));
    expect(resizeEdge(start, "nw", -40, -30, DESK)).toEqual({ x: 560, y: 170, w: 420, h: 530 });
    expect(resizeEdge(start, "ne", 40, -30, DESK)).toEqual({ x: 600, y: 170, w: 420, h: 530 });
    expect(resizeEdge(start, "sw", -40, 30, DESK)).toEqual({ x: 560, y: 200, w: 420, h: 530 });
  });

  it("every edge's answer is wholly inside the window and at least the minimum, whatever the drag", () => {
    const start = { x: 30, y: 20, w: 380, h: 500 };
    for (const e of EDGES) {
      for (const [dx, dy] of [[-9999, -9999], [9999, 9999], [-9999, 9999], [9999, -9999], [3, -7]]) {
        const r = resizeEdge(start, e, dx, dy, DESK);
        expect(inside(r, DESK), `${e} ${dx},${dy}`).toBe(true);
        expect(r.w).toBeGreaterThanOrEqual(MIN_W);
        expect(r.h).toBeGreaterThanOrEqual(MIN_H);
      }
    }
  });

  it("steps by arrow keys, further with Shift, and ignores other keys", () => {
    expect(arrowStep("ArrowLeft", false)).toEqual([-STEP, 0]);
    expect(arrowStep("ArrowDown", true)).toEqual([0, BIG_STEP]);
    expect(arrowStep("ArrowUp", false)).toEqual([0, -STEP]);
    expect(arrowStep("ArrowRight", true)).toEqual([BIG_STEP, 0]);
    expect(arrowStep("Enter", false)).toBeUndefined();
  });
});

describe("the phone", () => {
  it("is 760 px and down (the shell's drawer breakpoint)", () => {
    expect(isPhoneWidth(390)).toBe(true);
    expect(isPhoneWidth(760)).toBe(true);
    expect(isPhoneWidth(761)).toBe(false);
  });

  it("pulls the drawer up to 72% of the screen, at least 320 px, never more than the screen", () => {
    expect(drawerHeight(844)).toBe(Math.round(844 * 0.72));
    expect(drawerHeight(400)).toBe(320);
    expect(drawerHeight(280)).toBe(280);
  });
});

describe("what this device remembers", () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
  };

  it("writes and reads back open, shrunk, room, place and size, per person", () => {
    const s = memory();
    writeFloatChat(s, "u1", { open: true, shrunk: false, roomId: "r1", rect: { x: 10.4, y: 20.6, w: 400, h: 520 } });
    expect(readFloatChat(s, "u1")).toEqual({ open: true, shrunk: false, roomId: "r1", rect: { x: 10, y: 21, w: 400, h: 520 } });
    expect(readFloatChat(s, "u2")).toEqual(CLOSED);
    expect([...s.m.keys()]).toEqual([floatChatKey("u1")]);
  });

  it("reads nothing, broken JSON or the wrong shapes as closed, keeping only fields of the right type", () => {
    expect(parseFloatChat(null)).toEqual(CLOSED);
    expect(parseFloatChat("{nope")).toEqual(CLOSED);
    expect(parseFloatChat("42")).toEqual(CLOSED);
    expect(parseFloatChat(JSON.stringify({ open: "yes", shrunk: 1, roomId: 7, rect: { x: "1", y: 2, w: 3, h: 4 } }))).toEqual(CLOSED);
    expect(parseFloatChat(JSON.stringify({ open: true, rect: { x: 1, y: 2, w: 0, h: 4 } }))).toEqual({ open: true, shrunk: false });
    expect(parseFloatChat(JSON.stringify({ open: true, shrunk: true, roomId: "r9", extra: "<script>" }))).toEqual({ open: true, shrunk: true, roomId: "r9" });
  });

  it("survives a store that throws (private mode, full)", () => {
    const bad = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } };
    expect(readFloatChat(bad, "u1")).toEqual(CLOSED);
    expect(() => writeFloatChat(bad, "u1", { open: true, shrunk: false })).not.toThrow();
    expect(readFloatChat(undefined, "u1")).toEqual(CLOSED);
  });
});

describe("the room picker", () => {
  const room = (id: string, name: string, extra: Partial<RoomSummary> = {}): RoomSummary =>
    ({ id, name, visibility: "private", unread: 0, kind: "workspace", ...extra }) as RoomSummary;
  const list: RoomSummary[] = [
    room("dm1", "dm", { dm: true, dmWith: { type: "user", id: "u2", name: "Blake", role: "member", isAgent: false } }),
    room("r1", "workshop", { unread: 3 }),
    room("t1", "The Sunken Library", { kind: "table", tableId: "7KQ2M9AB" }),
    room("r2", "porch", { unread: 150 }),
  ];

  it("lists ROOMS, then DIRECT, then TABLES, each in the room list's order, empty groups left out", () => {
    expect(pickerGroups(list)).toEqual([
      { label: "ROOMS", options: [{ id: "r1", label: "#workshop", unread: 3 }, { id: "r2", label: "#porch", unread: 150 }] },
      { label: "DIRECT", options: [{ id: "dm1", label: "@Blake", unread: 0 }] },
      { label: "TABLES", options: [{ id: "t1", label: "The Sunken Library", unread: 0 }] },
    ]);
    expect(pickerGroups([list[1]])).toEqual([{ label: "ROOMS", options: [{ id: "r1", label: "#workshop", unread: 3 }] }]);
    expect(pickerGroups(undefined)).toEqual([]);
    expect(pickerGroups([])).toEqual([]);
  });

  it("names a room #name, a DM @person (its name when the person is missing), a table by its name", () => {
    expect(roomLabel(list[1])).toBe("#workshop");
    expect(roomLabel(list[0])).toBe("@Blake");
    expect(roomLabel(room("dm2", "Casey", { dm: true }))).toBe("@Casey");
    expect(roomLabel(list[2])).toBe("The Sunken Library");
  });

  it("shows an unread count on the rooms not shown (99+ past 99)", () => {
    expect(optionText({ id: "r1", label: "#workshop", unread: 3 }, "r2")).toBe("#workshop (3)");
    expect(optionText({ id: "r1", label: "#workshop", unread: 3 }, "r1")).toBe("#workshop");
    expect(optionText({ id: "r2", label: "#porch", unread: 150 }, "r1")).toBe("#porch (99+)");
    expect(optionText({ id: "r3", label: "#quiet", unread: 0 }, "r1")).toBe("#quiet");
  });

  it("opens on the remembered room, else the page's room, else the first listed, else none", () => {
    expect(startRoom("r2", list, "r1")).toBe("r2");
    expect(startRoom("gone", list, "dm1")).toBe("dm1");
    expect(startRoom(undefined, list, "not-mine")).toBe("r1");
    expect(startRoom(undefined, [], undefined)).toBeUndefined();
    // The list not loaded yet: keep what it remembers.
    expect(startRoom("r2", undefined, "r1")).toBe("r2");
  });
});

describe("forgetFloatChat (sign-out)", () => {
  it("removes every person's floating chat key and keeps everything else", async () => {
    const { forgetFloatChat } = await import("./float-chat-state");
    const data = new Map<string, string>([
      ["commons.floatchat.u1", "{}"],
      ["commons.floatchat.u2", "{}"],
      ["commons.other", "keep"],
    ]);
    const store = {
      get length() { return data.size; },
      key: (i: number) => [...data.keys()][i] ?? null,
      removeItem: (k: string) => { data.delete(k); },
    };
    forgetFloatChat(store);
    expect([...data.keys()]).toEqual(["commons.other"]);
  });

  it("throws nothing when there is no storage or it refuses", async () => {
    const { forgetFloatChat } = await import("./float-chat-state");
    expect(() => forgetFloatChat(undefined)).not.toThrow();
    const refusing = { get length(): number { throw new Error("denied"); }, key: () => null, removeItem: () => {} };
    expect(() => forgetFloatChat(refusing)).not.toThrow();
  });
});
