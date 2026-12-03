// What: the board page's state rules (PHASE3-SPEC B2b), kept out of the component so they can be tested alone: which
// board events change the open board and the room's board list, "higher rev wins" (an event, a write's answer or a
// re-read older than what is shown never replaces it), when to re-read (board.reset at or above the last read's rev,
// or a read that came back older than an event already applied), and which board /r/:roomId/board opens.
// Why: events, my own writes' answers and re-reads (on every reconnect, on board.reset, when the room's subscription is
// acknowledged) arrive in any order; a rule per arrival would let a slow GET put back a column another tab just
// renamed. `rev` is the board's write number (B2a: one per change), so the higher one is always the newer board.
// B3b (2026-12-03): cards. Each card carries its own rev (the board rev of its last change, B3a), and card events
// (card.created, card.updated) carry the card but never the board, so the board's rev and each card's rev are compared
// apart: a card event or my own write's answer replaces a card only when newer; an archived card is kept in the state
// (marked archived, drawn nowhere) so a slower read can't bring it back; a read merges card by card (the higher rev
// wins, and a card the read doesn't list goes only if the read is newer than it).
// B4b (2026-12-03): moves. A moved card arrives as card.updated (or as my own move's answer) with a new column and
// position at a higher rev, so the rules above already put it in the right column and order, and an older event can't
// take a newer move back. When a move made the API rewrite a column's keys, the other cards' new keys come with no
// card event: board.reset follows and the board is read again. moveChoices says where the MOVE TO menu can send a card
// from where the board shows it: each is the intent POST /cards/:id/move takes (a column, and a card to land before or
// after), never a key.
// B4b also closed a hole the walk found in B3b's read rule: a card a read no longer lists used to be dropped from the
// state, so a slower read or a late event from before that read could put it back on the board as it had been. It is
// now kept the way an archived card from an event is kept: marked archived, at the read's rev, drawn nowhere. Only
// something newer than that read (a restore) brings it back.
// Review fix (2026-12-03): board.reset is judged against the rev of the last READ applied (readRev, kept on the view),
// not the board's rev. The board's rev is also moved by board.updated and by my own PATCH's answer, neither of which
// brings cards, and the API publishes a rewrite's board.reset a few reads after its commit. So a column or board change
// at rev R+1 could reach a page before the reset at rev R, the reset was then judged old, and the page kept the
// rewritten column's old keys (its new card out of place) until something else read the board. A move's rewrite always
// had this hole; a create and a restore can rewrite a column now too (boards/card-keys.ts), so it was closed here.
// Review fix (2026-12-03): the card dialog keeps the higher rev of one card the same way (newerCard), for a read and for
// a write's answer alike.
// How to tell it works: live/board-state.test.ts (the rules, and a seeded walk with late, reordered and lost events
// that ends equal to the server after a re-read). What makes it stale: a board or card event the API
// adds, a write's answer that carries the whole board (it should go through applyBoardRead, as a new board's does).
import type {
  BoardColumn, BoardEvent, BoardResetEvent, BoardSummary, BoardView, CardSummary, MoveCardRequest, ServerEvent,
} from "@commons/shared";

/**
 * The open board as the page holds it: the API's BoardView, and readRev, the highest board rev of any GET /boards/:id
 * answer applied to it (applyBoardRead sets it; nothing else moves it). Every card shown is at least as new as that
 * read, which is what board.reset needs to know. Absent on a view that came from no read (only tests build one): then
 * the board's own rev stands in.
 */
export interface ShownBoard extends BoardView { readRev?: number }

/** What an event did to the open board: the board to show now, and whether it must be read again. */
export interface BoardStep { view: ShownBoard | undefined; reread: boolean }

const isBoardEvent = (ev: ServerEvent): ev is ServerEvent<BoardEvent> => ev.event === "board.created" || ev.event === "board.updated";
const isCardEvent = (ev: ServerEvent): ev is ServerEvent<CardSummary> => ev.event === "card.created" || ev.event === "card.updated";

/**
 * A card (an event's, or my own write's answer, a body or not) on the open board: added when new, replacing the one
 * shown only when its rev is higher. Another board's card, or an older or equal rev: the same view back.
 */
export function applyCardAnswer(view: ShownBoard | undefined, card: CardSummary): ShownBoard | undefined {
  if (!view || card.boardId !== view.board.id) return view;
  const had = view.cards.find((c) => c.id === card.id);
  if (had && had.rev >= card.rev) return view;
  const { body: _body, ...summary } = card as CardSummary & { body?: string }; // the board holds summaries only
  return { ...view, cards: [...view.cards.filter((c) => c.id !== card.id), summary] };
}

/**
 * The card dialog's rule for one card: a read or a write's answer replaces the card shown unless the one shown is the
 * same card at a higher rev (review 2026-12-03: an assign's answer that landed after a newer read put the older
 * assignee list back). An equal rev takes the new copy (a read brings the body an event does not).
 */
export function newerCard<T extends { id: string; rev: number }>(shown: T | undefined, next: T): T {
  return shown && shown.id === next.id && shown.rev > next.rev ? shown : next;
}

/**
 * A room event on the open board. board.created / board.updated replace the board and its columns when newer (cards are
 * kept: board events never carry them); board.reset at or above the last read's rev asks for a re-read; card.created
 * and card.updated go through applyCardAnswer. Anything else, another board's event, or an older one: nothing.
 */
export function applyBoardEvent(view: ShownBoard | undefined, ev: ServerEvent): BoardStep {
  if (!view) return { view, reread: false };
  if (isCardEvent(ev)) return { view: applyCardAnswer(view, ev.data), reread: false };
  if (isBoardEvent(ev)) {
    const d = ev.data;
    if (d.board.id !== view.board.id || d.board.rev <= view.board.rev) return { view, reread: false };
    return { view: { ...view, board: d.board, columns: d.columns }, reread: false };
  }
  if (ev.event === "board.reset") {
    const d = ev.data as BoardResetEvent;
    // Against the last read, not view.board.rev: a board.updated or my own PATCH's answer from a LATER write can get
    // here before this reset and move the board's rev past it, and neither brought the cards this reset is about.
    // >= is kept as margin: the API reads the board row before the cards, so a read at this very rev should already
    // hold the rewritten keys, but one more GET costs little and the rule then doesn't lean on that read order. (A
    // column deleted with moveTo sends board.updated and then board.reset at the same rev; that used to need the >=,
    // and is now covered either way since board events don't move readRev.)
    return { view, reread: d.boardId === view.board.id && d.rev >= (view.readRev ?? view.board.rev) };
  }
  return { view, reread: false };
}

/**
 * A GET /boards/:id answer. The board and its columns: the read's, unless what is shown is the same board at a higher
 * rev (a board event got there first): then those are kept and the board read again. The cards (B3b), one by one: the
 * higher rev wins; a card only the view has stays as it is when its rev is above the read's (made, changed or archived
 * after the read left); else the read is the newer word and no longer lists it, so it is kept marked archived at the
 * read's rev (drawn nowhere), which stops an older read or a late event from putting it back (B4b).
 * readRev becomes the highest rev read so far: the cards are merged from every read, so a slower, older read landing
 * late never lowers it. A write's answer that is the whole board (a board just made) comes through here as a read.
 */
export function applyBoardRead(current: ShownBoard | undefined, read: BoardView): BoardStep {
  if (!current || current.board.id !== read.board.id) return { view: { ...read, readRev: read.board.rev }, reread: false };
  const readRev = Math.max(current.readRev ?? read.board.rev, read.board.rev);
  const shown = new Map(current.cards.map((c) => [c.id, c]));
  const cards = read.cards.map((c) => {
    const mine = shown.get(c.id);
    return mine && mine.rev > c.rev ? mine : c;
  });
  const listed = new Set(read.cards.map((c) => c.id));
  for (const c of current.cards) {
    if (!listed.has(c.id)) cards.push(c.rev > read.board.rev ? c : { ...c, archived: true, rev: read.board.rev });
  }
  if (read.board.rev >= current.board.rev) return { view: { ...read, cards, readRev }, reread: false };
  return { view: { ...current, cards, readRev }, reread: true };
}

/** A column's live cards in board order: by position (plain `<`, as the API's COLLATE "C"), then id. */
export function cardsIn(view: BoardView, columnId: string): CardSummary[] {
  return view.cards
    .filter((c) => c.columnId === columnId && !c.archived)
    .sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Where the MOVE TO menu can send a card (B4b): each choice is the request to send, absent when it would change nothing. */
export interface MoveChoices {
  /** The column the card is in, and its place there (1 is the top), when the board shows the card. */
  column?: BoardColumn;
  place?: number;
  of?: number;
  /** Every other column of the board, in board order: the card goes to the end of the one picked. */
  columns: { column: BoardColumn; request: MoveCardRequest }[];
  up?: MoveCardRequest;
  down?: MoveCardRequest;
  top?: MoveCardRequest;
  bottom?: MoveCardRequest;
}

/**
 * The moves open to a card from where the board shows it. Another column: to its end ({columnId}). Inside its column:
 * up (before the card above), down (after the card below), top (before the first), bottom (the end). A card the board
 * doesn't show live (archived, or not read yet) gets the other columns, and no up, down, top or bottom.
 */
export function moveChoices(view: BoardView, card: Pick<CardSummary, "id" | "columnId">): MoveChoices {
  const columns = view.columns.filter((c) => c.id !== card.columnId).map((column) => ({ column, request: { columnId: column.id } }));
  const column = view.columns.find((c) => c.id === card.columnId);
  const list = column ? cardsIn(view, column.id) : [];
  const i = list.findIndex((c) => c.id === card.id);
  if (!column || i < 0) return { column, columns };
  const columnId = column.id;
  return {
    column, place: i + 1, of: list.length, columns,
    ...(i > 0 ? { up: { columnId, before: list[i - 1].id }, top: { columnId, before: list[0].id } } : {}),
    ...(i < list.length - 1 ? { down: { columnId, after: list[i + 1].id }, bottom: { columnId } } : {}),
  };
}

/** A write's answer about the board itself (PATCH /boards/:id): applied when newer, like an event. */
export function applyBoardSummary(view: ShownBoard | undefined, b: BoardSummary): ShownBoard | undefined {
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
