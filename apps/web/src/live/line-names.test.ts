// What: live/line-names.ts (beta card #8, 2026-12-10): a room's card lines named from what this reader may load.
// Why: a stored line carries ids only; the page names the card and the column, and a card the API refuses this reader
// stays "card #12" (the read is the permission check).
// How to tell it works: `npm test -w apps/web`.
// Stale when: line-names.ts reads something else (a doc's title), or the cache learns to forget.
import { describe, expect, it, vi } from "vitest";
import type { BoardView, CardView, MessageView, StoredSystemLine } from "@commons/shared";
import { LineNameCache, type LineNameReads } from "./line-names";
import { storedLineWords } from "./system-lines";

const O = { type: "user" as const, id: "u-o", name: "Jason", isAgent: false };
const line = (system: StoredSystemLine, extra: Partial<MessageView> = {}): MessageView => ({
  id: `s-${Math.random()}`, roomId: "r1", author: O, body: "fixed body", createdAt: "2026-12-10T10:00:00.000Z", system, ...extra,
});
const board = {
  board: { id: "b-1", name: "Roadmap" },
  columns: [{ id: "col-todo", name: "To do" }, { id: "col-done", name: "Done" }],
  cards: [{ id: "c-live", title: "Fix login" }],
} as unknown as BoardView;

function reads(): LineNameReads & { getBoard: ReturnType<typeof vi.fn>; getCard: ReturnType<typeof vi.fn> } {
  return {
    getBoard: vi.fn(async (id: string) => {
      if (id === "b-1") return board;
      throw Object.assign(new Error("Board not found"), { status: 404 });
    }),
    getCard: vi.fn(async (id: string) => {
      if (id === "c-archived") return { id, title: "Old idea" } as CardView;
      throw Object.assign(new Error("Card not found"), { status: 404 });
    }),
  };
}

describe("card lines named by what the reader may load (beta card #8)", () => {
  it("a move names the card and its column; an archived card is read alone; each read happens once", async () => {
    const r = reads();
    const changed = vi.fn();
    const cache = new LineNameCache(r, changed);
    const moved = line({ kind: "card.moved", boardId: "b-1", cardId: "c-live", cardNumber: 12, fromColumnId: "col-todo", toColumnId: "col-done" });
    const edited = line({ kind: "card.edited", boardId: "b-1", cardId: "c-live", cardNumber: 12 });
    const archived = line({ kind: "card.archived", boardId: "b-1", cardId: "c-archived", cardNumber: 3 });
    const commented = line({ kind: "card.commented", boardId: "b-1", cardId: "c-live", cardNumber: 12 });
    await cache.want([moved, edited, archived]);
    await cache.want([moved, edited, archived, commented]); // a later render: nothing read again
    expect(storedLineWords(moved, cache.names)).toBe('moved card #12 "Fix login" to Done');
    expect(storedLineWords(edited, cache.names)).toBe('edited card #12 "Fix login"');
    expect(storedLineWords(commented, cache.names)).toBe('commented on card #12 "Fix login"');
    expect(storedLineWords(archived, cache.names)).toBe('archived card #3 "Old idea"');
    expect(r.getBoard).toHaveBeenCalledTimes(1);
    expect(r.getCard).toHaveBeenCalledTimes(1); // only the card the board didn't hold
    expect(r.getCard).toHaveBeenCalledWith("c-archived");
    expect(changed).toHaveBeenCalled();
  });

  it("a board or card this reader can't load leaves the line unnamed, never an error", async () => {
    const r = reads();
    const cache = new LineNameCache(r, () => undefined);
    const hidden = line({ kind: "card.edited", boardId: "b-1", cardId: "c-hidden", cardNumber: 7 });
    const otherBoard = line({ kind: "card.moved", boardId: "b-2", cardId: "c-x", cardNumber: 2, fromColumnId: "a", toColumnId: "b" });
    await cache.want([hidden, otherBoard]);
    expect(storedLineWords(hidden, cache.names)).toBe("edited card #7");
    expect(storedLineWords(otherBoard, cache.names)).toBe("moved card #2");
  });

  it("a hidden line and a chat message read nothing", async () => {
    const r = reads();
    const cache = new LineNameCache(r, () => undefined);
    await cache.want([
      line({ kind: "card.edited", boardId: "b-1", cardId: "c-live", cardNumber: 12 }, { hidden: true }),
      { id: "m1", roomId: "r1", author: O, body: "hi", createdAt: "2026-12-10T10:00:01.000Z" },
    ]);
    expect(r.getBoard).not.toHaveBeenCalled();
    expect(r.getCard).not.toHaveBeenCalled();
  });
});
