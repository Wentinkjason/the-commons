// What: live/board-state.ts, the board page's rules: higher rev wins for events, reads and write answers; board.reset
// asks for a re-read only when newer; the picker list follows board.created / board.updated; which board opens.
// Why: these decide whether another person's new column shows up without a reload, and whether a slow read can undo it.
// How to tell it works: `npm test -w apps/web`. What makes it stale: card events (B3b).
import { describe, expect, it } from "vitest";
import type { Author, BoardColumn, BoardSummary, BoardView, ServerEvent } from "@commons/shared";
import { applyBoardEvent, applyBoardList, applyBoardRead, applyBoardSummary, canChangeBoard, canWork, pickBoard } from "./board-state";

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

  it("board.reset newer than the board shown asks for a re-read; an older one or another board's doesn't", () => {
    const shown = view(5);
    expect(applyBoardEvent(shown, ev("board.reset", { boardId: "b1", rev: 6 })).reread).toBe(true);
    expect(applyBoardEvent(shown, ev("board.reset", { boardId: "b1", rev: 5 })).reread).toBe(false);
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
