// What: where the spine's WORK goes (spine-state.ts): the last room this tab opened, while it is still mine, else
// /workspace. Why: SPACES-SPEC S1 1.3; a dead room would be a link to an error.
// How to tell it works: `npm test -w apps/web`. What makes it stale: room addresses changing shape.
import { describe, expect, it } from "vitest";
import type { RoomSummary } from "@commons/shared";
import { forgetLastRoom, LAST_ROOM_KEY, rememberRoom, roomOfPath, spineEdges, workHref } from "./spine-state";

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}
const room = (id: string) => ({ id, name: id, unread: 0 }) as unknown as RoomSummary;

describe("the spine's WORK address", () => {
  it("is /workspace before any room was opened in this tab", () => {
    expect(workHref(memStore(), [room("a")])).toBe("/workspace");
    expect(workHref(undefined, [room("a")])).toBe("/workspace");
  });
  it("is the last room's exact view while the room is in my list", () => {
    const s = memStore();
    rememberRoom(s, "/r/a/board/b1");
    expect(workHref(s, [room("a"), room("b")])).toBe("/r/a/board/b1");
    rememberRoom(s, "/r/b");
    expect(workHref(s, [room("a"), room("b")])).toBe("/r/b");
  });
  it("falls back to /workspace once that room is gone from my list (deleted, left, removed) or the list isn't read yet", () => {
    const s = memStore();
    rememberRoom(s, "/r/a/docs");
    expect(workHref(s, [room("b")])).toBe("/workspace");
    expect(workHref(s, undefined)).toBe("/workspace");
  });
  it("remembers only room addresses", () => {
    const s = memStore();
    for (const p of ["/", "/workspace", "/browse", "/profile", "/rx/a"]) rememberRoom(s, p);
    expect(s.m.has(LAST_ROOM_KEY)).toBe(false);
  });
  it("a refusing store is no harm", () => {
    const bad = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } };
    expect(() => rememberRoom(bad, "/r/a")).not.toThrow();
    expect(workHref(bad, [room("a")])).toBe("/workspace");
  });
  it("reads the room id from every room view", () => {
    expect(roomOfPath("/r/abc")).toBe("abc");
    expect(roomOfPath("/r/abc/card/c1")).toBe("abc");
    expect(roomOfPath("/workspace")).toBeUndefined();
  });
  it("sign-out forgets the remembered room (public-rooms.mjs: nothing stays in this browser after SIGN OUT)", () => {
    const m = new Map<string, string>();
    const store = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
    rememberRoom(store, "/r/abc/board");
    expect(m.get(LAST_ROOM_KEY)).toBe("/r/abc/board");
    forgetLastRoom(store);
    expect(m.has(LAST_ROOM_KEY)).toBe(false);
    expect(() => forgetLastRoom(undefined)).not.toThrow();
  });
});

describe("the spine's edge cues (UX walk card #40)", () => {
  it("show nothing when every entry fits", () => {
    expect(spineEdges(0, 400, 400)).toEqual({ up: false, down: false });
    expect(spineEdges(0, 400, 401)).toEqual({ up: false, down: false });
  });
  it("show only below at the top, both mid-way, only above at the foot", () => {
    expect(spineEdges(0, 257, 394)).toEqual({ up: false, down: true });
    expect(spineEdges(60, 257, 394)).toEqual({ up: true, down: true });
    expect(spineEdges(137, 257, 394)).toEqual({ up: true, down: false });
    expect(spineEdges(136.5, 257, 394)).toEqual({ up: true, down: false });
  });
});
