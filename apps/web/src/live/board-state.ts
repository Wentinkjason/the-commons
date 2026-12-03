// What: the board page's state rules (PHASE3-SPEC B2b), kept out of the component so they can be tested alone: which
// board events change the open board and the room's board list, "higher rev wins" (an event, a write's answer or a
// re-read older than what is shown never replaces it), when to re-read (board.reset newer than the board shown, or a
// read that came back older than an event already applied), and which board /r/:roomId/board opens.
// Why: events, my own writes' answers and re-reads (on every reconnect, on board.reset, when the room's subscription is
// acknowledged) arrive in any order; a rule per arrival would let a slow GET put back a column another tab just
// renamed. `rev` is the board's write number (B2a: one per change), so the higher one is always the newer board.
// B3b (2026-12-03): cards. Each card carries its own rev (the board rev of its last change, B3a), and card events
// (card.created, card.updated) carry the card but never the board, so the board's rev and each card's rev are compared
// apart: a card event or my own write's answer replaces a card only when newer; an archived card is kept in the state
// (marked archived, drawn nowhere) so a slower read can't bring it back; a read merges card by card (the higher rev
// wins, and a card the read doesn't list goes only if the read is newer than it).
// How to tell it works: live/board-state.test.ts. What makes it stale: B4a's moves (a card.updated with a new column
// and position: the same rule), B5's assignees, a board or card event the API adds.
import type { BoardEvent, BoardResetEvent, BoardSummary, BoardView, CardSummary, ServerEvent } from "@commons/shared";

/** What an event did to the open board: the board to show now, and whether it must be read again. */
export interface BoardStep { view: BoardView | undefined; reread: boolean }

const isBoardEvent = (ev: ServerEvent): ev is ServerEvent<BoardEvent> => ev.event === "board.created" || ev.event === "board.updated";
const isCardEvent = (ev: ServerEvent): ev is ServerEvent<CardSummary> => ev.event === "card.created" || ev.event === "card.updated";

/**
 * A card (an event's, or my own write's answer, a body or not) on the open board: added when new, replacing the one
 * shown only when its rev is higher. Another board's card, or an older or equal rev: the same view back.
 */
export function applyCardAnswer(view: BoardView | undefined, card: CardSummary): BoardView | undefined {
  if (!view || card.boardId !== view.board.id) return view;
  const had = view.cards.find((c) => c.id === card.id);
  if (had && had.rev >= card.rev) return view;
  const { body: _body, ...summary } = card as CardSummary & { body?: string }; // the board holds summaries only
  return { ...view, cards: [...view.cards.filter((c) => c.id !== card.id), summary] };
}

/**
 * A room event on the open board. board.created / board.updated replace the board and its columns when newer (cards are
 * kept: board events never carry them); board.reset newer than the board asks for a re-read; card.created and
 * card.updated go through applyCardAnswer. Anything else, another board's event, or an older one: nothing.
 */
export function applyBoardEvent(view: BoardView | undefined, ev: ServerEvent): BoardStep {
  if (!view) return { view, reread: false };
  if (isCardEvent(ev)) return { view: applyCardAnswer(view, ev.data), reread: false };
  if (isBoardEvent(ev)) {
    const d = ev.data;
    if (d.board.id !== view.board.id || d.board.rev <= view.board.rev) return { view, reread: false };
    return { view: { ...view, board: d.board, columns: d.columns }, reread: false };
  }
  if (ev.event === "board.reset") {
    const d = ev.data as BoardResetEvent;
    // >= on purpose: a column deleted with moveTo sends board.updated and then board.reset at the SAME rev, and board
    // events carry no cards, so only the re-read brings the moved cards along (review 2026-12-03).
    return { view, reread: d.boardId === view.board.id && d.rev >= view.board.rev };
  }
  return { view, reread: false };
}

/**
 * A GET /boards/:id answer. The board and its columns: the read's, unless what is shown is the same board at a higher
 * rev (a board event got there first): then those are kept and the board read again. The cards (B3b), one by one: the
 * higher rev wins; a card only the view has stays when its rev is above the read's (made, changed or archived after
 * the read left), else it goes (the newer read no longer lists it).
 */
export function applyBoardRead(current: BoardView | undefined, read: BoardView): BoardStep {
  if (!current || current.board.id !== read.board.id) return { view: read, reread: false };
  const shown = new Map(current.cards.map((c) => [c.id, c]));
  const cards = read.cards.map((c) => {
    const mine = shown.get(c.id);
    return mine && mine.rev > c.rev ? mine : c;
  });
  const listed = new Set(read.cards.map((c) => c.id));
  for (const c of current.cards) if (!listed.has(c.id) && c.rev > read.board.rev) cards.push(c);
  if (read.board.rev >= current.board.rev) return { view: { ...read, cards }, reread: false };
  return { view: { ...current, cards }, reread: true };
}

/** A column's live cards in board order: by position (plain `<`, as the API's COLLATE "C"), then id. */
export function cardsIn(view: BoardView, columnId: string): CardSummary[] {
  return view.cards
    .filter((c) => c.columnId === columnId && !c.archived)
    .sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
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
