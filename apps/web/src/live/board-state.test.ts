// What: live/board-state.ts, the board page's rules: higher rev wins for events, reads and write answers; board.reset
// asks for a re-read unless a read at a higher rev is already in (judged against the last read, so a later board event
// arriving first can't swallow it); the picker list follows board.created / board.updated; which board opens.
// Why: these decide whether another person's new column shows up without a reload, and whether a slow read can undo it.
// B4b (2026-12-03): moves (the last describe): which request each MOVE TO choice sends, a moved card landing in the
// right column and order from my own answer, another person's event, a late or reordered event and a re-read after
// board.reset, and a seeded walk against the mock (the API's rules) with late, reordered and lost events and stale
// reads, which ends equal to the server after a re-read.
// How to tell it works: `npm test -w apps/web`. What makes it stale: card events (B3b), B5's assignees.
import { describe, expect, it } from "vitest";
import type { Author, BoardColumn, BoardSummary, BoardView, CardSummary, ServerEvent } from "@commons/shared";
import { mockBoards } from "../api/mock-boards";
import {
  applyBoardEvent, applyBoardList, applyBoardRead, applyBoardSummary, applyCardAnswer, canChangeBoard, canWork, cardsIn, moveChoices,
  newerCard, pickBoard,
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
    // readRev: the rev of the newest read applied, kept on the view for board.reset (review fix 2026-12-03).
    expect(applyBoardRead(undefined, view(2))).toEqual({ view: { ...view(2), readRev: 2 }, reread: false });
    expect(applyBoardRead(view(2), view(3)).view!.board.rev).toBe(3);
    expect(applyBoardRead(view(3), view(3)).view).toEqual({ ...view(3), readRev: 3 }); // equal: the read is whole, take it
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

  it("a newer read wins over what it covers: a card it doesn't list is off the board, and nothing older brings it back", () => {
    const shown = withCards(3, [card("k1", 2), card("k2", 3, { archived: true })]);
    const gone = applyBoardRead(shown, { ...withCards(10, []), board: board(10) }).view!;
    expect(cardsIn(gone, "c1")).toEqual([]);
    // B4b: kept, marked archived at the read's rev, so a slower read or a late event from before it changes nothing.
    expect(gone.cards.map((c) => [c.id, c.archived, c.rev])).toEqual([["k1", true, 10], ["k2", true, 10]]);
    expect(cardsIn(applyBoardEvent(gone, ev("card.updated", card("k1", 8, { title: "late edit" }))).view!, "c1")).toEqual([]);
    const slow = applyBoardRead(gone, { ...withCards(6, [card("k1", 2)]), board: board(6) });
    expect([cardsIn(slow.view!, "c1"), slow.reread]).toEqual([[], true]);
    expect(cardsIn(applyBoardEvent(gone, ev("card.updated", card("k1", 11, { title: "restored" }))).view!, "c1").map((c) => c.title)).toEqual(["restored"]);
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

// PHASE3-SPEC B4b: moving cards. A move changes a card's column and position and gives it a higher rev; nothing else
// about the rules changes, which is what these pin.
describe("board-state: moving cards (B4b)", () => {
  const card = (id: string, rev: number, columnId: string, position: string, extra: Partial<CardSummary> = {}): CardSummary => ({
    id, boardId: "b1", roomId: "r1", columnId, number: 1, title: id, position, version: 1, rev, assignees: [], createdBy: jason,
    createdAt: "2026-12-03T10:00:00.000Z", updatedAt: "2026-12-03T10:00:00.000Z", ...extra,
  });
  const cols = [col("c1", "To do", "V"), col("c2", "Doing", "k"), col("c3", "Done", "z")];
  const shownWith = (rev: number, cards: CardSummary[]): BoardView => ({ board: board(rev), columns: cols, cards });
  const orderOf = (v: BoardView) => cols.map((c) => cardsIn(v, c.id).map((k) => k.id));

  it("moveChoices: another column is its end; up, down, top and bottom name the card to land before or after", () => {
    const shown = shownWith(5, [card("k1", 1, "c1", "C"), card("k2", 1, "c1", "O"), card("k3", 1, "c1", "b"), card("k4", 1, "c2", "V")]);
    const mid = moveChoices(shown, shown.cards[1]);
    expect([mid.column?.id, mid.place, mid.of]).toEqual(["c1", 2, 3]);
    expect(mid.columns.map((c) => [c.column.name, c.request])).toEqual([["Doing", { columnId: "c2" }], ["Done", { columnId: "c3" }]]);
    expect([mid.up, mid.top, mid.down, mid.bottom]).toEqual([
      { columnId: "c1", before: "k1" }, { columnId: "c1", before: "k1" }, { columnId: "c1", after: "k3" }, { columnId: "c1" },
    ]);
    const first = moveChoices(shown, shown.cards[0]);
    expect([first.up, first.top, first.down, first.bottom]).toEqual([undefined, undefined, { columnId: "c1", after: "k2" }, { columnId: "c1" }]);
    const last = moveChoices(shown, shown.cards[2]);
    expect([last.up, last.top, last.down, last.bottom]).toEqual([{ columnId: "c1", before: "k2" }, { columnId: "c1", before: "k1" }, undefined, undefined]);
    const alone = moveChoices(shown, shown.cards[3]);
    expect([alone.place, alone.of, alone.up, alone.down, alone.top, alone.bottom]).toEqual([1, 1, undefined, undefined, undefined, undefined]);
    expect(alone.columns.map((c) => c.column.id)).toEqual(["c1", "c3"]);
    // A card the board doesn't show live: the other columns only.
    const archived = moveChoices({ ...shown, cards: [card("k9", 2, "c1", "C", { archived: true })] }, { id: "k9", columnId: "c1" });
    expect([archived.place, archived.up, archived.bottom, archived.columns.length]).toEqual([undefined, undefined, undefined, 2]);
    // No request ever carries a position key: the server makes it.
    expect(JSON.stringify([mid, first, last, alone])).not.toContain("position\":\"X");
  });

  it("my own move's answer and another person's event put the card in its new column, in order", () => {
    let shown = shownWith(5, [card("k1", 1, "c1", "C"), card("k2", 2, "c1", "O"), card("k3", 3, "c2", "V")]);
    // Mine: k1 to Doing, after k3 (the answer is a CardView: the body never reaches the board).
    shown = applyCardAnswer(shown, { ...card("k1", 6, "c2", "l"), body: "text" } as CardSummary)!;
    expect(orderOf(shown)).toEqual([["k2"], ["k3", "k1"], []]);
    expect(shown.cards.find((c) => c.id === "k1")).not.toHaveProperty("body");
    // Another person's: k2 to Doing, between the two.
    shown = applyBoardEvent(shown, ev("card.updated", card("k2", 7, "c2", "b"))).view!;
    expect(orderOf(shown)).toEqual([[], ["k3", "k2", "k1"], []]);
    // A reorder inside the column.
    shown = applyBoardEvent(shown, ev("card.updated", card("k1", 8, "c2", "K"))).view!;
    expect(orderOf(shown)).toEqual([[], ["k1", "k3", "k2"], []]);
    expect(shown.board.rev).toBe(5); // card events never move the board's rev
  });

  it("a late or reordered event never undoes a newer move, and the echo of my own move changes nothing", () => {
    let shown = shownWith(5, [card("k1", 1, "c1", "C"), card("k2", 2, "c1", "O")]);
    // Two moves of k1 by other people (rev 6: to Doing; rev 9: to Done) arrive in the wrong order.
    shown = applyBoardEvent(shown, ev("card.updated", card("k1", 9, "c3", "V"))).view!;
    const late = applyBoardEvent(shown, ev("card.updated", card("k1", 6, "c2", "V")));
    expect(late.view).toBe(shown);
    expect(orderOf(shown)).toEqual([["k2"], [], ["k1"]]);
    // My move's answer (rev 10), then its own event at the same rev: the same view back.
    shown = applyCardAnswer(shown, card("k2", 10, "c3", "C"))!;
    expect(applyBoardEvent(shown, ev("card.updated", card("k2", 10, "c3", "C"))).view).toBe(shown);
    // My answer arriving after someone's newer move of the same card: theirs stays.
    shown = applyBoardEvent(shown, ev("card.updated", card("k2", 12, "c1", "V"))).view!;
    expect(applyCardAnswer(shown, card("k2", 11, "c2", "V"))).toBe(shown);
    expect(orderOf(shown)).toEqual([["k2"], [], ["k1"]]);
  });

  it("a read older than a move never takes it back; the re-read after board.reset brings the rewritten keys", () => {
    let shown = shownWith(5, [card("k1", 1, "c1", "C"), card("k2", 2, "c1", "O"), card("k3", 3, "c1", "b")]);
    shown = applyBoardEvent(shown, ev("card.updated", card("k3", 8, "c2", "V"))).view!;
    // A GET that left the server at rev 6 still lists k3 in To do.
    const stale = applyBoardRead(shown, shownWith(6, [card("k1", 1, "c1", "C"), card("k2", 2, "c1", "O"), card("k3", 3, "c1", "b")]));
    expect(orderOf(stale.view!)).toEqual([["k1", "k2"], ["k3"], []]);
    shown = stale.view!;
    // A move at rev 9 made the API rewrite To do's keys: card.updated for the mover, then board.reset at that rev.
    shown = applyBoardEvent(shown, ev("card.updated", card("k3", 9, "c1", "O"))).view!;
    expect(orderOf(shown)).toEqual([["k1", "k2", "k3"], [], []]); // the neighbours' old keys: k2 ("O") ties with k3 and wins by id
    const reset = applyBoardEvent(shown, ev("board.reset", { boardId: "b1", rev: 9 }));
    expect(reset.reread).toBe(true);
    const fresh = applyBoardRead(shown, shownWith(9, [card("k1", 9, "c1", "F"), card("k3", 9, "c1", "V"), card("k2", 9, "c1", "k")]));
    expect(fresh.reread).toBe(false);
    expect(orderOf(fresh.view!)).toEqual([["k1", "k3", "k2"], [], []]);
    // A reset older than the board shown asks for nothing.
    expect(applyBoardEvent(fresh.view!, ev("board.reset", { boardId: "b1", rev: 8 })).reread).toBe(false);
  });

  // Review fix (2026-12-03): a create or a restore can rewrite a column too, and its board.reset is published a few
  // reads after its commit, so another person's column or board change at the next rev can reach a page first.
  it("board.reset is judged against the last read, not the board's rev: a newer board.updated or my own PATCH's answer arriving first doesn't swallow it", () => {
    const read = (rev: number, cards: CardSummary[]) => applyBoardRead(undefined, shownWith(rev, cards)).view!;
    const start = read(5, [card("k1", 1, "c1", "C"), card("k2", 2, "c1", "O")]);
    // A create at rev 6 rewrote To do: card.created, then (late) board.reset at 6. A column rename at rev 7 gets in between.
    let shown = applyBoardEvent(start, ev("card.created", card("k3", 6, "c1", "k"))).view!;
    shown = applyBoardEvent(shown, ev("board.updated", { board: board(7), columns: cols })).view!;
    expect(shown.board.rev).toBe(7);
    expect(applyBoardEvent(shown, ev("board.reset", { boardId: "b1", rev: 6 })).reread).toBe(true);
    // The same when the newer rev came from my own board PATCH's answer.
    const mine = applyBoardSummary(applyBoardEvent(start, ev("card.created", card("k3", 6, "c1", "k"))).view, board(7, { name: "Renamed" }))!;
    expect(applyBoardEvent(mine, ev("board.reset", { boardId: "b1", rev: 6 })).reread).toBe(true);
    // Once a read at rev 7 is in, that reset (a copy arriving late) asks for nothing; one at the read's rev or above does.
    const fresh = applyBoardRead(shown, shownWith(7, [card("k1", 6, "c1", "F"), card("k2", 6, "c1", "V"), card("k3", 6, "c1", "k")]));
    expect(fresh.reread).toBe(false);
    expect(applyBoardEvent(fresh.view!, ev("board.reset", { boardId: "b1", rev: 6 })).reread).toBe(false);
    expect(applyBoardEvent(fresh.view!, ev("board.reset", { boardId: "b1", rev: 7 })).reread).toBe(true);
    expect(applyBoardEvent(fresh.view!, ev("board.reset", { boardId: "b1", rev: 8 })).reread).toBe(true);
    // A slower, older read landing afterwards doesn't lower what has been read: the old reset still asks for nothing.
    const slow = applyBoardRead(fresh.view!, shownWith(4, [card("k1", 1, "c1", "C")]));
    expect(slow.reread).toBe(true);
    expect(applyBoardEvent(slow.view!, ev("board.reset", { boardId: "b1", rev: 6 })).reread).toBe(false);
    // A card event leaves the last read's rev alone; another board's read starts over at its own rev.
    const later = applyBoardEvent(fresh.view!, ev("card.updated", card("k1", 9, "c2", "V"))).view!;
    expect(applyBoardEvent(later, ev("board.reset", { boardId: "b1", rev: 6 })).reread).toBe(false);
    const other = applyBoardRead(fresh.view!, { ...shownWith(2, []), board: board(2, { id: "b2" }) }).view!;
    expect(applyBoardEvent(other, ev("board.reset", { boardId: "b2", rev: 2 })).reread).toBe(true);
    expect(applyBoardEvent(other, ev("board.reset", { boardId: "b2", rev: 1 })).reread).toBe(false);
  });

  it("against the mock: a create rewrites its column and a column rename's event lands before its board.reset; the page still reads again and ends in the server's order", async () => {
    const wire: ServerEvent[] = [];
    const api = mockBoards({
      wait: async () => undefined, requireSession: () => undefined, me: () => jason,
      room: (id) => ({ id, myRole: "owner" }),
      emit: (event, roomId, data) => wire.push({ event, roomId, data, at: "" }),
    });
    const made = await api.createBoard("r1", { name: "Appends" });
    const boardId = made.board.id;
    const columnId = made.columns[0].id;
    wire.length = 0;
    let page = applyBoardRead(undefined, await api.getBoard(boardId)).view!;
    const take = (e: ServerEvent) => { const step = applyBoardEvent(page, e); page = step.view!; return step.reread; };
    let reset: ServerEvent | undefined;
    for (let i = 0; i < 400 && !reset; i++) {
      await api.createCard(boardId, { title: `card ${i}`, columnId });
      const sent = wire.splice(0);
      reset = sent.find((e) => e.event === "board.reset");
      for (const e of sent) if (e !== reset) expect(take(e)).toBe(false); // card.created: the page shows the new card
    }
    expect(reset, "400 appends to one column rewrite it at least once").toBeDefined();
    // Someone renames a column at the next rev, and that event reaches the page before the create's board.reset.
    await api.updateColumn(columnId, { name: "Renamed" });
    const renamed = wire.splice(0);
    expect(renamed.map((e) => e.event)).toEqual(["board.updated"]);
    expect(take(renamed[0])).toBe(false);
    const server = await api.getBoard(boardId);
    expect(page.board.rev).toBe(server.board.rev);
    expect(page.board.rev).toBeGreaterThan((reset!.data as { rev: number }).rev);
    // Until it reads again the page holds the other cards' old keys, so the new card is out of place.
    expect(cardsIn(page, columnId).map((c) => c.id)).not.toEqual(cardsIn(server, columnId).map((c) => c.id));
    expect(take(reset!)).toBe(true);
    const step = applyBoardRead(page, server);
    expect(step.reread).toBe(false);
    expect(cardsIn(step.view!, columnId)).toEqual(cardsIn(server, columnId));
  });

  /** A small seeded generator (mulberry32): the walk is the same walk on every run. */
  function seeded(seed: number) {
    let x = seed >>> 0;
    return () => {
      x = (x + 0x6d2b79f5) >>> 0;
      let r = Math.imul(x ^ (x >>> 15), 1 | x);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  it("a seeded walk against the mock: late, reordered and lost events and stale reads; equal to the server after a re-read", async () => {
    for (const seed of [0xb4b, 7, 20261203]) {
      const wire: ServerEvent[] = []; // events the server sent that the page has not been given yet
      const api = mockBoards({
        wait: async () => undefined, requireSession: () => undefined, me: () => jason,
        room: (id) => ({ id, myRole: "owner" }),
        emit: (event, roomId, data) => wire.push({ event, roomId, data, at: "" }),
      });
      const made = await api.createBoard("r1", { name: "Walk" });
      const boardId = made.board.id;
      const columns = made.columns.map((c) => c.id);
      const ids: string[] = [];
      for (let i = 0; i < 12; i++) ids.push((await api.createCard(boardId, { title: `card ${i}`, columnId: columns[i % 3] })).id);
      wire.length = 0;
      let page: BoardView = await api.getBoard(boardId);
      const rand = seeded(seed);
      const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
      const reads: BoardView[] = []; // GET answers on their way, each as the server was when it left
      // What the server held for a card at a rev: the page may only ever show one of these.
      const history = new Map<string, string>();
      const record = async () => {
        for (const c of (await api.getBoard(boardId)).cards) history.set(`${c.id}@${c.rev}`, `${c.columnId} ${c.position}`);
      };
      await record();
      const held = new Map<string, number>(); // the highest rev the page has shown for each card
      // After every single thing the page is given: no card goes back to an older rev (or leaves the state), and a
      // card on the board is where the server had it at that rev.
      const check = (when: string) => {
        const now = new Map(page.cards.map((c) => [c.id, c]));
        for (const [id, was] of held) expect(now.get(id)?.rev ?? -1, `${when}: card ${id} went back from rev ${was}`).toBeGreaterThanOrEqual(was);
        for (const c of page.cards) {
          held.set(c.id, c.rev);
          if (!c.archived) expect(`${c.columnId} ${c.position}`, `${when}: a place the server never gave ${c.title} at rev ${c.rev}`).toBe(history.get(`${c.id}@${c.rev}`));
        }
      };
      let when = "";
      const give = (step: { view: BoardView | undefined; reread: boolean }) => { page = step.view!; check(when); return step.reread; };
      let moves = 0;
      let lost = 0;
      let late = 0;
      for (let round = 0; round < 500; round++) {
        when = `seed ${seed} round ${round}`;
        // One write on the server: mostly moves, some edits, archives and restores, a new card, a column rename.
        const r = rand();
        const id = pick(ids);
        let answer: CardSummary | undefined;
        try {
          if (r < 0.8) {
            const h = rand();
            const hint = h < 0.35 ? { before: pick(ids) } : h < 0.7 ? { after: pick(ids) } : h < 0.8 ? { before: pick(ids), after: pick(ids) } : {};
            answer = await api.moveCard(id, { columnId: pick(columns), ...hint });
            moves++;
          } else if (r < 0.87) answer = await api.updateCard(id, { version: (await api.getCard(id)).version, title: `card ${round}` });
          else if (r < 0.89) answer = await api.archiveCard(id);
          else if (r < 0.96) answer = await api.restoreCard(id);
          else if (r < 0.98 && ids.length < 20) ids.push((answer = await api.createCard(boardId, { title: `new ${round}`, columnId: pick(columns) })).id);
          else await api.updateColumn(pick(columns), { name: `Column ${round}` });
        } catch (e) {
          expect((e as { status?: number }).status, String(e)).toBe(409); // a move or edit of an archived card: refused, nothing sent
        }
        await record();
        // Sometimes the write was mine: its answer goes on the board before any event.
        if (answer && rand() < 0.3) give({ view: applyCardAnswer(page, answer), reread: false });
        // Events arrive: usually the oldest first, sometimes one from further back in the queue first, sometimes never.
        while (wire.length && rand() < 0.65) {
          const reordered = rand() < 0.2;
          const [ev1] = wire.splice(reordered ? Math.floor(rand() * wire.length) : 0, 1);
          if (reordered) late++;
          if (rand() < 0.1) { lost++; continue; }
          if (give(applyBoardEvent(page, ev1))) reads.push(await api.getBoard(boardId)); // board.reset: read again
        }
        if (rand() < 0.1) reads.push(await api.getBoard(boardId)); // a reconnect's re-read leaves now
        while (reads.length && rand() < 0.4) {
          const [read] = reads.splice(Math.floor(rand() * reads.length), 1); // not always the newest: a slow GET lands late
          if (give(applyBoardRead(page, read))) reads.push(await api.getBoard(boardId));
        }
      }
      expect(moves).toBeGreaterThan(250);
      expect(lost).toBeGreaterThan(10);
      expect(late).toBeGreaterThan(10);
      // Everything still on its way is lost; one re-read (as on a reconnect) and the page is the server's board.
      for (let i = 0; i < 3 && give(applyBoardRead(page, await api.getBoard(boardId))); i++) { /* read again */ }
      const server = await api.getBoard(boardId);
      expect(page.board).toEqual(server.board);
      expect(page.columns).toEqual(server.columns);
      for (const c of server.columns) expect(cardsIn(page, c.id), `seed ${seed}: ${c.name}`).toEqual(cardsIn(server, c.id));
    }
  });
});

describe("board-state: the card dialog keeps the higher rev (review 2026-12-03)", () => {
  it("a write's answer older than the card shown does not replace it; an equal or higher one, or another card, does", () => {
    const at = (rev: number, assignees: string[]) => ({ id: "k1", rev, assignees });
    const shown = at(11, ["B"]); // someone else's later change, read after my assign committed at rev 10
    expect(newerCard(shown, at(10, ["A", "B"]))).toBe(shown);
    const same = at(11, ["B"]);
    expect(newerCard(shown, same)).toBe(same);
    const later = at(12, []);
    expect(newerCard(shown, later)).toBe(later);
    const other = { id: "k2", rev: 1, assignees: [] };
    expect(newerCard(shown, other)).toBe(other);
    const first = at(3, []);
    expect(newerCard(undefined, first)).toBe(first);
  });
});
