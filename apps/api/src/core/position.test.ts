// What: core/position.ts, the base-62 position keys board columns (B2a) and cards (B3a) are ordered by.
// Why: every move and insert writes one key between two others; a key that isn't strictly between, or one the database
// sorts differently from JavaScript, would put a column in the wrong place on one side only.
// How to tell it works: `npm test -w apps/api`. What makes it stale: a new key scheme (keep these cases).
import { describe, expect, it } from "vitest";
import { DIGITS, isPositionKey, keyBetween, keysAfter } from "./position.js";

describe("position keys (core/position.ts)", () => {
  it("the digits are in JavaScript `<` order (the order COLLATE \"C\" uses)", () => {
    expect([...DIGITS].sort().join("")).toBe(DIGITS);
  });

  it("open ends, and strictly between", () => {
    const first = keyBetween(null, null);
    expect(isPositionKey(first)).toBe(true);
    const before = keyBetween(null, first);
    const after = keyBetween(first, null);
    expect(before < first && first < after).toBe(true);
    const mid = keyBetween(before, first);
    expect(before < mid && mid < first).toBe(true);
  });

  it("500 inserts at one spot, 500 at the front and 500 appends all stay valid and strictly ordered", () => {
    for (const mode of ["between", "front", "append"] as const) {
      let lo: string | null = keyBetween(null, null);
      let hi: string | null = keyBetween(lo, null);
      const keys = [lo, hi];
      for (let i = 0; i < 500; i++) {
        const k: string = mode === "between" ? keyBetween(lo, hi) : mode === "front" ? keyBetween(null, keys[0]) : keyBetween(keys[keys.length - 1], null);
        expect(isPositionKey(k), k).toBe(true);
        if (mode === "between") { keys.splice(keys.indexOf(hi!), 0, k); hi = k; }
        else if (mode === "front") keys.unshift(k);
        else keys.push(k);
      }
      for (let i = 1; i < keys.length; i++) expect(keys[i - 1] < keys[i], `${mode}: ${keys[i - 1]} < ${keys[i]}`).toBe(true);
    }
  });

  it("keysAfter gives n increasing keys after the one given", () => {
    const ks = keysAfter("V", 5);
    expect(ks).toHaveLength(5);
    expect(["V", ...ks].every((k, i, a) => i === 0 || a[i - 1] < k)).toBe(true);
  });

  it("refuses keys it could not have made, and a range that is not in order", () => {
    expect(() => keyBetween("a0", null)).toThrow();
    expect(() => keyBetween("", null)).toThrow();
    expect(() => keyBetween("a-", null)).toThrow();
    expect(() => keyBetween("b", "a")).toThrow();
    expect(() => keyBetween("a", "a")).toThrow();
  });
});
