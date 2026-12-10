// What: the rules of dragging a card on a board (Beta card #38, 2026-12-10: "board cards can't be dragged"). Where a
// drop lands (`dropSlot`: the gap between two cards nearest the pointer, counted without the card being dragged) and
// the request it sends (`dropRequest`): the same POST /cards/:id/move intent the MOVE menu sends (a column, and the
// card to land before; none for the end of the column), or nothing when the drop would leave the card where it is.
// Why: drag is a pointer nicety on top of the MOVE menu (components/CardMoveMenu.tsx), which stays the way to move a
// card by tap and by keyboard. It must send what the menu sends (BoardView.tsx's header says so), so the API's and the
// mock's one place-for-an-intent rule decides where the card lands either way, and art/reaction-rules.ts is asked the
// same question about a move into a done column.
// How to tell it works: components/card-drag.test.ts (the rules), components/board-drag.test.tsx (the board in jsdom),
// e2e/board-drag.mjs (Chrome's real drag events). What makes it stale: the move API taking another intent shape, or
// cardsIn (live/board-state.ts) changing what counts as a column's cards.
import type { BoardView, MoveCardRequest } from "@commons/shared";
import { cardsIn } from "../live/board-state";

/** The drag's data type: only a card dragged from a board is a drop here (never a file or a link from elsewhere). */
export const CARD_DRAG_TYPE = "application/x-commons-card";

/**
 * Which gap a pointer at `y` is over, given the top and bottom of each card in the column (the dragged card left out),
 * top to bottom: before the first card whose middle is below the pointer, else after the last.
 */
export function dropSlot(cards: readonly { top: number; bottom: number }[], y: number): number {
  const i = cards.findIndex((r) => y < (r.top + r.bottom) / 2);
  return i < 0 ? cards.length : i;
}

/**
 * The move a drop sends: card `cardId` into column `columnId` at gap `slot` among that column's cards without it.
 * Undefined when the card or the column is not on this board, or when the drop leaves the order as it is.
 */
export function dropRequest(view: BoardView, cardId: string, columnId: string, slot: number): MoveCardRequest | undefined {
  const card = view.cards.find((k) => k.id === cardId && !k.archived);
  if (!card || !view.columns.some((c) => c.id === columnId)) return undefined;
  const all = cardsIn(view, columnId);
  const others = all.filter((k) => k.id !== cardId);
  const at = Math.max(0, Math.min(slot, others.length));
  if (card.columnId === columnId && all.findIndex((k) => k.id === cardId) === at) return undefined;
  return at < others.length ? { columnId, before: others[at].id } : { columnId };
}
