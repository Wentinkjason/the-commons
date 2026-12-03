// What: core/position.ts, the base-62 position keys board columns (B2a) and cards (B3a) are ordered by.
// Why: every move and insert writes one key between two others; a key that isn't strictly between, or one the database
// sorts differently from JavaScript, would put a column in the wrong place on one side only.
// How to tell it works: `npm test -w apps/api`. What makes it stale: a new key scheme (keep these cases).
import { describe, expect, it } from "vitest";
import { DIGITS, POSITION_KEY_MAX, isPositionKey, keyBetween, keysAfter, keysSpread, keysWithin } from "./position.js";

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

  it("keysSpread (B4a): n valid keys in order, short, with a free key between every two neighbours and at both ends", () => {
    expect(keysSpread(0)).toEqual([]);
    for (const n of [1, 2, 3, 12, 30, 31, 61, 62, 500, 1921, 1922, 5000]) {
      const ks = keysSpread(n);
      expect(ks, `n=${n}`).toHaveLength(n);
      expect(ks.every(isPositionKey), `n=${n}`).toBe(true);
      expect(Math.max(...ks.map((k) => k.length)), `n=${n}`).toBeLessThanOrEqual(n <= 30 ? 1 : n <= 1921 ? 2 : 3);
      for (let i = 1; i < n; i++) {
        expect(ks[i - 1] < ks[i], `n=${n}: ${ks[i - 1]} < ${ks[i]}`).toBe(true);
        const mid = keyBetween(ks[i - 1], ks[i]);
        expect(ks[i - 1] < mid && mid < ks[i], `n=${n}`).toBe(true);
      }
      expect(keyBetween(null, ks[0]) < ks[0] && ks[n - 1] < keyBetween(ks[n - 1], null), `n=${n}`).toBe(true);
    }
    expect(POSITION_KEY_MAX).toBe(40);
  });

  it("keysWithin (review 2026-12-03): n keys in a row in a place, or undefined when the column must be rewritten", () => {
    // What keyBetween and keysAfter give, when the place can take them.
    expect(keysWithin(null, null, 1)).toEqual([keyBetween(null, null)]);
    expect(keysWithin("V", null, 5)).toEqual(keysAfter("V", 5));
    expect(keysWithin("V", "k", 1)).toEqual([keyBetween("V", "k")]);
    expect(keysWithin("V", "k", 0)).toEqual([]);
    const three = keysWithin("V", "W", 3)!;
    expect(["V", ...three, "W"].every((k, i, a) => i === 0 || a[i - 1] < k)).toBe(true);
    expect(three.every(isPositionKey)).toBe(true);
    // Not when a neighbour is no key of ours, when the two are equal or out of order, or when a neighbour is itself
    // over the limit (an old long key is healed by the next write beside it).
    expect(keysWithin("a0", null, 1)).toBeUndefined();
    expect(keysWithin(null, "a-", 1)).toBeUndefined();
    expect(keysWithin("V", "V", 1)).toBeUndefined();
    expect(keysWithin("k", "V", 1)).toBeUndefined();
    const atLimit = `${"z".repeat(POSITION_KEY_MAX - 1)}V`;
    const over = `${"z".repeat(POSITION_KEY_MAX)}V`;
    expect(keysWithin(over, null, 1)).toBeUndefined();
    expect(keysWithin(null, over, 1)).toBeUndefined();
    expect(keysWithin(null, atLimit, 1)).toEqual([keyBetween(null, atLimit)]);
    // Not when a new key would be over the limit: the first, or any of the run.
    expect(keyBetween(atLimit, null).length).toBeLessThanOrEqual(POSITION_KEY_MAX);
    let last: string | null = null;
    let fit = 0;
    for (;;) {
      const next: string[] | undefined = keysWithin(last, null, 1);
      if (!next) break;
      expect(next[0].length).toBeLessThanOrEqual(POSITION_KEY_MAX);
      last = next[0];
      fit++;
    }
    expect(fit).toBeGreaterThan(100); // appends alone do reach the limit, after a couple of hundred
    expect(keyBetween(last, null).length).toBe(POSITION_KEY_MAX + 1);
    expect(keysWithin(null, null, fit)).toHaveLength(fit);
    expect(keysWithin(null, null, fit + 1)).toBeUndefined(); // all of the run or none of it
  });

  it("refuses keys it could not have made, and a range that is not in order", () => {
    expect(() => keyBetween("a0", null)).toThrow();
    expect(() => keyBetween("", null)).toThrow();
    expect(() => keyBetween("a-", null)).toThrow();
    expect(() => keyBetween("b", "a")).toThrow();
    expect(() => keyBetween("a", "a")).toThrow();
  });
});
