// What: which tables this browser has seen with an arena (localStorage `commons.table.arena`, a list of table ids, the
// newest last, at most 50). The table's page reads it while the table's view loads, to draw the layout the view will
// land on: from 1280 px a table that has had an arena puts the ARENA beside the STORY with no bar.
// Why: ticket d-20261205-164250 (2026-12-06): at 1440 the page drew the STORY full width under the ARENA | STORY bar
// while the view loaded, then the view landed with an arena, the bar went and the STORY jumped to its 360 px column.
// A table's arena never goes away once it has had one (its summary stays), so a remembered "yes" stays true.
// How to tell it works: arena/table-memory.test.ts; e2e/arena.mjs step 2d at 1440 (the STORY's box never moves).
// What makes it stale: an arena a table can lose, or the API telling the page whether a table has one before its view.
import { browserStore } from "../games/view-pref";

export const TABLE_ARENA_KEY = "commons.table.arena";
const MAX = 50;
type Store = Pick<Storage, "getItem" | "setItem">;

function read(store: Store | undefined): string[] {
  try {
    const v: unknown = JSON.parse(store?.getItem(TABLE_ARENA_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}

/** Has this browser seen this table with an arena? */
export function remembersArena(tid: string | undefined, store: Store | undefined = browserStore()): boolean {
  return !!tid && read(store).includes(tid);
}

/** This table has an arena: remember it (the newest last, the oldest dropped past 50). */
export function rememberArena(tid: string, store: Store | undefined = browserStore()): void {
  const list = read(store);
  if (list[list.length - 1] === tid) return;
  const next = [...list.filter((x) => x !== tid), tid].slice(-MAX);
  try { store?.setItem(TABLE_ARENA_KEY, JSON.stringify(next)); } catch { /* storage blocked: this page only */ }
}
