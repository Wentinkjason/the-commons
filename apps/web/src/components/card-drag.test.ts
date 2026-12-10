// What: card-drag.ts's rules (Beta card #38): which gap a pointer is over, and the move a drop sends (the MOVE menu's
// intents: a column and the card to land before, none for the end), nothing for a drop that changes nothing.
// How to tell it works: `npm test -w apps/web`. Stale when card-drag.ts changes.
import { describe, expect, it } from "vitest";
import type { BoardColumn, BoardView, CardSummary } from "@commons/shared";
import { dropRequest, dropSlot } from "./card-drag";

const col = (id: string, name: string, position: string): BoardColumn => ({ id, boardId: "b1", name, position, done: false });
const card = (id: string, columnId: string, position: string, extra: Partial<CardSummary> = {}): CardSummary =>
  ({ id, boardId: "b1", columnId, position, number: 1, title: id, archived: false, assignees: [], commentCount: 0, ...extra }) as unknown as CardSummary;
const view: BoardView = {
  board: { id: "b1", roomId: "r1", name: "B", rev: 3 } as BoardView["board"],
  columns: [col("c1", "To do", "V"), col("c2", "Doing", "k"), col("c3", "Done", "z")],
  // To do: k1, k2, k3 (out of order on purpose: the column is told by position); Doing: k4; Done: empty.
  cards: [card("k2", "c1", "O"), card("k1", "c1", "C"), card("k3", "c1", "b"), card("k4", "c2", "V"), card("kx", "c1", "D", { archived: true })],
};

describe("dropSlot", () => {
  const rects = [{ top: 0, bottom: 40 }, { top: 50, bottom: 90 }, { top: 100, bottom: 140 }];
  it("is the gap before the first card whose middle is below the pointer", () => {
    expect(dropSlot(rects, -5)).toBe(0);
    expect(dropSlot(rects, 19)).toBe(0);
    expect(dropSlot(rects, 21)).toBe(1);
    expect(dropSlot(rects, 69)).toBe(1);
    expect(dropSlot(rects, 71)).toBe(2);
    expect(dropSlot(rects, 121)).toBe(3);
  });
  it("is 0 in an empty column", () => {
    expect(dropSlot([], 500)).toBe(0);
  });
});

describe("dropRequest", () => {
  it("into another column: before the card at the gap, or the end", () => {
    expect(dropRequest(view, "k1", "c2", 0)).toEqual({ columnId: "c2", before: "k4" });
    expect(dropRequest(view, "k1", "c2", 1)).toEqual({ columnId: "c2" });
    expect(dropRequest(view, "k1", "c3", 0)).toEqual({ columnId: "c3" });
  });
  it("inside its own column the gap is counted without the card, and an archived card holds no place", () => {
    // k3 (third) to the top: before k1.
    expect(dropRequest(view, "k3", "c1", 0)).toEqual({ columnId: "c1", before: "k1" });
    // k1 (first) to between k2 and k3: others are k2, k3, so gap 1 is before k3.
    expect(dropRequest(view, "k1", "c1", 1)).toEqual({ columnId: "c1", before: "k3" });
    // k1 to the end.
    expect(dropRequest(view, "k1", "c1", 2)).toEqual({ columnId: "c1" });
  });
  it("nothing when the drop leaves the card where it is", () => {
    expect(dropRequest(view, "k1", "c1", 0)).toBeUndefined();
    expect(dropRequest(view, "k2", "c1", 1)).toBeUndefined();
    expect(dropRequest(view, "k3", "c1", 2)).toBeUndefined();
    expect(dropRequest(view, "k4", "c2", 0)).toBeUndefined();
  });
  it("a gap past the end is the end; an unknown card or column, or an archived card, sends nothing", () => {
    expect(dropRequest(view, "k4", "c1", 99)).toEqual({ columnId: "c1" });
    expect(dropRequest(view, "k4", "c1", -3)).toEqual({ columnId: "c1", before: "k1" });
    expect(dropRequest(view, "nope", "c1", 0)).toBeUndefined();
    expect(dropRequest(view, "k1", "c9", 0)).toBeUndefined();
    expect(dropRequest(view, "kx", "c2", 0)).toBeUndefined();
  });
});
