// What: live/board-state.ts, the board page's rules: higher rev wins for events, reads and write answers; board.reset
// asks for a re-read only when newer; the picker list follows board.created / board.updated; which board opens.
// Why: these decide whether another person's new column shows up without a reload, and whether a slow read can undo it.
// How to tell it works: `npm test -w apps/web`. What makes it stale: card events (B3b).
import { describe, expect, it } from "vitest";
import type { Author, BoardColumn, BoardSummary, BoardView, CardSummary, ServerEvent } from "@commons/shared";
import {
  applyBoardEvent, applyBoardList, applyBoardRead, applyBoardSummary, applyCardAnswer, canChangeBoard, canWork, cardsIn, pickBoard,
} from "./board-state";

const jason: Author = { type: "user", id: "u1", name: "Jason", isAgent: false };
const board = (rev: number, extra: Partial<BoardSummary> = {}): BoardSummary => ({
  id: "b1", roomId: "r1", name: `Board at ${rev}`, rev, createdBy: jason, createdAt: "2026-12-02T10:00:00.000Z", ...extra,
});
const col = (id: string, name: string, position: string): BoardColumn => ({ id, boardId: "b1", name, position, done: false });
const view = (rev: number, columns = [col("c1", "To do", "V")]): BoardView => ({ board: board(rev), columns, cards: [] });
const ev = (event: string, data: unknown): ServerEvent => ({ event: event as ServerEvent["event"], roomId: "r1", data, at: "" });

describe("board-state: higher rev wins", () => {
  it("a newer board.updated replaces the board and its columns and keeps the cards; an older or equal one is ignored", () => {
    const shown = { ...view(3), cards: [{ id: "k" } as never] };
    const newer = applyBoardEvent(shown, ev("board.updated", { board: board(4), columns: [col("c1", "Backlog", "V"), col("c2", "Later", "k")] }));
    expect(newer.view!.board.rev).toBe(4);
    expect(newer.view!.columns.map((c) => c.name)).toEqual(["Backlog", "Later"]);
    expect(newer.view!.cards).toHaveLength(1);
    expect(newer.reread).toBe(false);
    for (const rev of [2, 3]) {
      const old = applyBoardEvent(shown, ev("board.updated", { board: board(rev), columns: [] }));
      expect(old.view).toBe(shown);
    }
  });

  it("another board's event, an unrelated event, or no board open: nothing changes", () => {
    const shown = view(3);
    expect(applyBoardEvent(shown, ev("board.updated", { board: board(9, { id: "b2" }), columns: [] })).view).toBe(shown);
    expect(applyBoardEvent(shown, ev("message.created", {})).view).toBe(shown);
    expect(applyBoardEvent(undefined, ev("board.created", { board: board(1), columns: [] }))).toEqual({ view: undefined, reread: false });
  });

  it("board.reset at or above the rev shown asks for a re-read; an older one or another board's doesn't", () => {
    const shown = view(5);
    expect(applyBoardEvent(shown, ev("board.reset", { boardId: "b1", rev: 6 })).reread).toBe(true);
    // The same rev re-reads too: a reset follows its own board.updated at that rev, and only the read carries the cards.
    expect(applyBoardEvent(shown, ev("board.reset", { boardId: "b1", rev: 5 })).reread).toBe(true);
    expect(applyBoardEvent(shown, ev("board.reset", { boardId: "b1", rev: 4 })).reread).toBe(false);
    expect(applyBoardEvent(shown, ev("board.reset", { boardId: "b2", rev: 9 })).reread).toBe(false);
  });

  it("a read replaces what is shown unless an event already showed a newer rev (then it is kept and read again)", () => {
    expect(applyBoardRead(undefined, view(2))).toEqual({ view: view(2), reread: false });
    expect(applyBoardRead(view(2), view(3)).view!.board.rev).toBe(3);
    expect(applyBoardRead(view(3), view(3)).view).toEqual(view(3)); // equal: the read is whole, take it
    const kept = applyBoardRead(view(4), view(3));
    expect(kept.view!.board.rev).toBe(4);
    expect(kept.reread).toBe(true);
    expect(applyBoardRead(view(9), { ...view(1), board: board(1, { id: "b2" }) }).view!.board.id).toBe("b2"); // another board
  });

  it("my own PATCH's answer is applied when newer, like an event", () => {
    expect(applyBoardSummary(view(2), board(3, { name: "Renamed" }))!.board.name).toBe("Renamed");
    expect(applyBoardSummary(view(3), board(3, { name: "Same rev" }))!.board.name).toBe("Board at 3");
  });
});

describe("board-state: the room's board list and which board opens", () => {
  const a = board(1, { id: "a", createdAt: "2026-12-02T10:00:00.000Z" });
  const b = board(1, { id: "b", createdAt: "2026-12-02T11:00:00.000Z" });
  it("board.created adds in age order; board.updated replaces when newer; an archived board leaves; a restore returns", () => {
    let list: BoardSummary[] | undefined = [b];
    list = applyBoardList(list, ev("board.created", { board: a, columns: [] }));
    expect(list!.map((x) => x.id)).toEqual(["a", "b"]);
    list = applyBoardList(list, ev("board.updated", { board: { ...a, rev: 2, name: "A2" }, columns: [] }));
    expect(list![0].name).toBe("A2");
    expect(applyBoardList(list, ev("board.updated", { board: { ...a, rev: 1, name: "old" }, columns: [] }))).toBe(list);
    list = applyBoardList(list, ev("board.updated", { board: { ...a, rev: 3, archived: true }, columns: [] }));
    expect(list!.map((x) => x.id)).toEqual(["b"]);
    list = applyBoardList(list, ev("board.updated", { board: { ...a, rev: 4 }, columns: [] }));
    expect(list!.map((x) => x.id)).toEqual(["a", "b"]);
    expect(applyBoardList(undefined, ev("board.created", { board: a, columns: [] }))).toBeUndefined(); // not loaded yet
  });

  it("pickBoard: the one asked for, else the oldest live board, else none", () => {
    expect(pickBoard([a, b], "b")).toBe("b");
    expect(pickBoard([a, b])).toBe("a");
    expect(pickBoard([])).toBeUndefined();
    expect(pickBoard(undefined)).toBeUndefined();
  });

  it("who may change a board and who may work: the API's rules", () => {
    expect(canChangeBoard("member", "u1", a)).toBe(true); // the creator
    expect(canChangeBoard("member", "u2", a)).toBe(false);
    expect(canChangeBoard("mod", "u2", a)).toBe(true);
    expect(canWork({ myRole: "member" })).toBe(true);
    expect(canWork({ myRole: "guest" })).toBe(false);
    expect(canWork({ myRole: "owner", dm: true })).toBe(false);
  });
});

// PHASE3-SPEC B3b: cards on the open board. Each card carries its own rev (the board rev of its last change); card
// events never carry the board, so the board's rev and each card's rev are compared separately.
describe("board-state: cards, higher rev wins", () => {
  const card = (id: string, rev: number, extra: Partial<CardSummary> = {}): CardSummary => ({
    id, boardId: "b1", roomId: "r1", columnId: "c1", number: 1, title: `${id} at ${rev}`,
    position: "V", version: 1, rev, assignees: [], createdBy: jason, createdAt: "2026-12-02T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z", ...extra,
  });
  const withCards = (rev: number, cards: CardSummary[]): BoardView => ({ ...view(rev), cards });

  it("card.created adds a card; card.updated replaces it when newer; an older or equal one, or another board's, is ignored", () => {
    let shown = withCards(3, []);
    shown = applyBoardEvent(shown, ev("card.created", card("k1", 4))).view!;
    expect(shown.cards.map((c) => c.title)).toEqual(["k1 at 4"]);
    shown = applyBoardEvent(shown, ev("card.updated", card("k1", 6, { title: "renamed" }))).view!;
    expect(shown.cards[0].title).toBe("renamed");
    for (const rev of [5, 6]) expect(applyBoardEvent(shown, ev("card.updated", card("k1", rev, { title: "old" }))).view).toBe(shown);
    expect(applyBoardEvent(shown, ev("card.created", card("k9", 9, { boardId: "b2" }))).view).toBe(shown);
    expect(shown.board.rev).toBe(3); // a card event never moves the board's own rev
  });

  it("an older REST answer never undoes a newer event: edits, new cards and archives the read hadn't seen are kept", () => {
    let shown = withCards(3, [card("k1", 2), card("k2", 2), card("k3", 3)]);
    shown = applyBoardEvent(shown, ev("card.updated", card("k1", 7, { title: "edited at 7" }))).view!;
    shown = applyBoardEvent(shown, ev("card.created", card("k4", 8, { position: "k" }))).view!;
    shown = applyBoardEvent(shown, ev("card.updated", card("k2", 9, { archived: true }))).view!;
    // A read that left the server at rev 6: k1 and k2 as they were, k3 as it was, no k4.
    const stale: BoardView = { ...withCards(6, [card("k1", 2), card("k2", 2), card("k3", 3)]), board: board(6) };
    const step = applyBoardRead(shown, stale);
    expect(cardsIn(step.view!, "c1").map((c) => c.title)).toEqual(["edited at 7", "k3 at 3", "k4 at 8"]);
    expect(step.view!.cards.find((c) => c.id === "k2")?.archived).toBe(true); // still archived, so still off the board
    expect(step.view!.board.rev).toBe(6); // the board itself takes the read: it is newer than any board event shown
  });

  it("a newer read wins over what it covers: a card it doesn't list (archived or moved off meanwhile) goes", () => {
    const shown = withCards(3, [card("k1", 2), card("k2", 3, { archived: true })]);
    expect(applyBoardRead(shown, { ...withCards(10, []), board: board(10) }).view!.cards).toEqual([]);
    const back = applyBoardRead(shown, { ...withCards(10, [card("k2", 10, { title: "restored" })]), board: board(10) });
    expect(cardsIn(back.view!, "c1").map((c) => c.title)).toEqual(["restored"]);
  });

  it("my own write's answer is applied like an event (and never over a newer one)", () => {
    const shown = withCards(3, [card("k1", 5, { title: "newer" })]);
    expect(applyCardAnswer(shown, card("k1", 4, { title: "my older answer" }))!.cards[0].title).toBe("newer");
    expect(applyCardAnswer(shown, card("k1", 6, { title: "mine" }))!.cards[0].title).toBe("mine");
    expect(applyCardAnswer(shown, card("k7", 6, { boardId: "b2" }))).toBe(shown);
    expect(applyCardAnswer(undefined, card("k1", 6))).toBeUndefined();
  });

  it("cardsIn: a column's live cards by position then id; archived ones and other columns' left out", () => {
    const shown = withCards(3, [
      card("k1", 1, { position: "k" }), card("k2", 1, { position: "V" }), card("k3", 1, { position: "V", columnId: "c2" }),
      card("k4", 1, { position: "a", archived: true }), card("k5", 1, { position: "V" }),
    ]);
    expect(cardsIn(shown, "c1").map((c) => c.id)).toEqual(["k2", "k5", "k1"]);
    expect(cardsIn(shown, "c2").map((c) => c.id)).toEqual(["k3"]);
  });
});
