// What: arena-wide.ts, EXPAND remembered per browser: off by default, "1" is on, a blocked store still toggles for the
// page, and every listener hears a change.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ARENA_WIDE_KEY, getWide, readWide, resetWideForTests, setWide, subscribeWide, writeWide } from "./arena-wide";

function memStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m };
}
const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };

afterEach(() => resetWideForTests());

describe("EXPAND, remembered per browser", () => {
  it("is off until this browser turned it on", () => {
    expect(readWide(memStore())).toBe(false);
    expect(readWide(undefined)).toBe(false);
    expect(readWide(memStore({ [ARENA_WIDE_KEY]: "0" }))).toBe(false);
    expect(readWide(memStore({ [ARENA_WIDE_KEY]: "1" }))).toBe(true);
    expect(readWide(memStore({ [ARENA_WIDE_KEY]: "yes" }))).toBe(false);
  });

  it("writes 1 and 0", () => {
    const s = memStore();
    writeWide(s, true);
    expect(s.m.get(ARENA_WIDE_KEY)).toBe("1");
    writeWide(s, false);
    expect(s.m.get(ARENA_WIDE_KEY)).toBe("0");
  });

  it("a store that throws reads off and writes nothing, without an error", () => {
    expect(readWide(blocked)).toBe(false);
    expect(() => writeWide(blocked, true)).not.toThrow();
  });

  it("the page reads the store once, then its own copy; setWide saves and tells every listener", () => {
    const s = memStore({ [ARENA_WIDE_KEY]: "1" });
    expect(getWide(s)).toBe(true);
    const a = vi.fn();
    const b = vi.fn();
    const stopA = subscribeWide(a);
    subscribeWide(b);
    setWide(false, s);
    expect(getWide(s)).toBe(false);
    expect(s.m.get(ARENA_WIDE_KEY)).toBe("0");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    stopA();
    setWide(true, s);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it("with storage blocked the switch still works for this page", () => {
    expect(getWide(blocked)).toBe(false);
    setWide(true, blocked);
    expect(getWide(blocked)).toBe(true);
  });
});
