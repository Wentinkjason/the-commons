// What: arena/table-memory.ts: a table seen with an arena is remembered by this browser; others aren't; planted or broken
// storage reads as nothing; the list keeps the newest 50; blocked storage never throws.
// Why: ticket d-20261205-164250, the table page's layout while its view loads at 1440 (e2e/arena.mjs step 2d).
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the key (`commons.table.arena`) or its shape (a list of table ids).
import { describe, expect, it } from "vitest";
import { TABLE_ARENA_KEY, rememberArena, remembersArena } from "./table-memory";

function mem(init?: string) {
  const m = new Map<string, string>(init === undefined ? [] : [[TABLE_ARENA_KEY, init]]);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe("the tables this browser has seen with an arena", () => {
  it("remembers a table once it has had an arena, and no other", () => {
    const s = mem();
    expect(remembersArena("T1", s)).toBe(false);
    rememberArena("T1", s);
    expect(remembersArena("T1", s)).toBe(true);
    expect(remembersArena("T2", s)).toBe(false);
    expect(remembersArena(undefined, s)).toBe(false);
  });
  it("planted or broken values read as nothing", () => {
    expect(remembersArena("T1", mem("not json"))).toBe(false);
    expect(remembersArena("T1", mem('{"T1":true}'))).toBe(false);
    expect(remembersArena("T1", mem('[1, "T1"]'))).toBe(true);
    expect(remembersArena("T1", undefined)).toBe(false);
  });
  it("keeps the newest 50, a table seen again moved to the end", () => {
    const s = mem();
    for (let i = 0; i < 55; i++) rememberArena(`T${i}`, s);
    expect(remembersArena("T4", s)).toBe(false);
    expect(remembersArena("T5", s)).toBe(true);
    rememberArena("T5", s);
    rememberArena("T55", s);
    expect(remembersArena("T5", s)).toBe(true);
    expect(remembersArena("T6", s)).toBe(false);
    expect(JSON.parse(s.m.get(TABLE_ARENA_KEY)!)).toHaveLength(50);
  });
  it("blocked storage never throws", () => {
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(remembersArena("T1", blocked)).toBe(false);
    expect(() => rememberArena("T1", blocked)).not.toThrow();
  });
});
