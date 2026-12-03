// What: the board page's state rules (PHASE3-SPEC B2b), kept out of the component so they can be tested alone: which
// board events change the open board and the room's board list, "higher rev wins" (an event, a write's answer or a
// re-read older than what is shown never replaces it), when to re-read (board.reset newer than the board shown, or a
// read that came back older than an event already applied), and which board /r/:roomId/board opens.
// Why: events, my own writes' answers and re-reads (on every reconnect, on board.reset, when the room's subscription is
// acknowledged) arrive in any order; a rule per arrival would let a slow GET put back a column another tab just
// renamed. `rev` is the board's write number (B2a: one per change), so the higher one is always the newer board.
// How to tell it works: live/board-state.test.ts. What makes it stale: cards (B3b: card.* events carry their own rev
// and change `cards`, not `columns`), a board event the API adds.
import type { BoardEvent, BoardResetEvent, BoardSummary, BoardView, ServerEvent } from "@commons/shared";

/** What an event did to the open board: the board to show now, and whether it must be read again. */
export interface BoardStep { view: BoardView | undefined; reread: boolean }

const isBoardEvent = (ev: ServerEvent): ev is ServerEvent<BoardEvent> => ev.event === "board.created" || ev.event === "board.updated";

/**
 * A room event on the open board. board.created / board.updated replace the board and its columns when newer (cards are
 * kept: board events never carry them); board.reset newer than the board asks for a re-read. Anything else, another
 * board's event, or an older one: nothing.
 */
export function applyBoardEvent(view: BoardView | undefined, ev: ServerEvent): BoardStep {
  if (!view) return { view, reread: false };
  if (isBoardEvent(ev)) {
    const d = ev.data;
    if (d.board.id !== view.board.id || d.board.rev <= view.board.rev) return { view, reread: false };
    return { view: { ...view, board: d.board, columns: d.columns }, reread: false };
  }
  if (ev.event === "board.reset") {
    const d = ev.data as BoardResetEvent;
    return { view, reread: d.boardId === view.board.id && d.rev > view.board.rev };
  }
  return { view, reread: false };
}

/**
 * A GET /boards/:id answer. It replaces what is shown unless what is shown is the same board at a higher rev (an event
 * got there first): then it is kept and read again, since the read's cards may still be newer than nothing.
 */
export function applyBoardRead(current: BoardView | undefined, read: BoardView): BoardStep {
  if (!current || current.board.id !== read.board.id || read.board.rev >= current.board.rev) return { view: read, reread: false };
  return { view: current, reread: true };
}

/** A write's answer about the board itself (PATCH /boards/:id): applied when newer, like an event. */
export function applyBoardSummary(view: BoardView | undefined, b: BoardSummary): BoardView | undefined {
  if (!view || view.board.id !== b.id || b.rev <= view.board.rev) return view;
  return { ...view, board: b };
}

const byAge = (a: BoardSummary, b: BoardSummary) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * The room's live boards (the picker), oldest first as GET /rooms/:id/boards answers: board.created adds one,
 * board.updated replaces one when newer, and an archived board leaves the list (a restored one comes back).
 */
export function applyBoardList(list: BoardSummary[] | undefined, ev: ServerEvent): BoardSummary[] | undefined {
  if (!list || !isBoardEvent(ev)) return list;
  const b = ev.data.board;
  const had = list.find((x) => x.id === b.id);
  if (had && had.rev >= b.rev) return list;
  const rest = list.filter((x) => x.id !== b.id);
  return b.archived ? rest : [...rest, b].sort(byAge);
}

/**
 * The board /r/:roomId/board shows: the one asked for (an archived or unknown one too: the read answers it, 404
 * included), else the oldest live one, else none.
 */
export function pickBoard(list: readonly BoardSummary[] | undefined, wanted?: string): string | undefined {
  if (wanted) return wanted;
  return list?.[0]?.id;
}

/** Who may rename, describe or archive a board: the room owner, a mod, or the board's creator (B2a). */
export const canChangeBoard = (role: string | undefined, meId: string, b: BoardSummary): boolean =>
  role === "owner" || role === "mod" || (b.createdBy.type === "user" && b.createdBy.id === meId);

/** Who may add boards and change columns: anyone in the room but a guest; never in a DM (B2a: DMs have no boards). */
export const canWork = (room: { dm?: boolean; myRole?: string }): boolean => !room.dm && room.myRole !== undefined && room.myRole !== "guest";
