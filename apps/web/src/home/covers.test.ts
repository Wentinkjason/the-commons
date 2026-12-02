// What: the cover stand-in (home/covers.ts): deterministic per room id, case-blind, and every cover in use.
// Why: with no cover column, a cover that changed between reloads or devices would make a room look like another one.
// How to tell it works: `npm test -w apps/web`. Stale when: rooms get a cover field.
import { describe, expect, it } from "vitest";
import { ROOM_COVERS, coverFor } from "./covers";

const ids = Array.from({ length: 60 }, (_, i) => `0000${i.toString(16).padStart(4, "0")}-1111-4222-8333-${(i * 7919).toString(16).padStart(12, "0")}`);

describe("coverFor", () => {
  it("gives the same room the same cover every time, in any letter case", () => {
    for (const id of ids) {
      expect(coverFor(id)).toBe(coverFor(id));
      expect(coverFor(id.toUpperCase())).toBe(coverFor(id));
    }
  });

  it("is always one of the three covers, and rooms spread over all three", () => {
    const used = new Set(ids.map((id) => coverFor(id).src));
    for (const src of used) expect(ROOM_COVERS.map((c) => c.src)).toContain(src);
    expect(used.size).toBe(3);
  });

  it("every cover has its size set (so the card doesn't jump while it loads)", () => {
    for (const c of ROOM_COVERS) expect(c.width / c.height).toBeCloseTo(1280 / 548, 3);
  });
});
