// What: the MOVE TO menu on a card (PHASE3-SPEC B4b). On a card in its column it is a MOVE button that opens the menu
// under the card; in the card dialog (`inline`) the menu is always open. The menu lists the board's other columns (the
// card goes to the end of the one picked) and UP, DOWN, TOP and BOTTOM inside the card's own column, and says where the
// card is now ("In Doing, 2 of 5"). Every choice sends the same intent POST /cards/:id/move takes: a column and, for a
// place inside it, the card to land before or after. The server makes the key.
// Why: the menu is the way to move a card that works with a keyboard alone, with a screen reader and on a phone, so
// it is plain buttons in the page's tab order, each at least 40 px tall, wrapping instead of scrolling sideways. Drag
// came on top of it (Beta card #38, 2026-12-10: BoardView.tsx, components/card-drag.ts) and sends the same intents;
// this menu stays the way to move a card by tap and by keyboard.
// How it behaves: Enter or Space on MOVE opens the menu and Tab walks its buttons; Escape closes it and puts focus
// back on MOVE (and stops there, so the card dialog behind it stays open). A choice that would change nothing (UP on
// the top card) is shown dimmed with aria-disabled, not `disabled`, so focus never sits on a dead control. After a
// move to another column the button pressed is gone, so focus goes to the card's MOVE button in its new place (the
// menu itself, in the dialog), found by the card's id because another list draws the card now; after UP or DOWN focus
// stays on the button, so it can be pressed again. A refusal is shown by the caller in the API's words.
// How to tell it works: e2e/card-moves.mjs (two people, keyboard alone, five widths, a phone, mock mode);
// live/board-state.test.ts (moveChoices: which request each button sends).
// What makes it stale: the move intent changing (card-drag.ts sends the same ones), the
// column names' length limit (COLUMN_NAME_MAX: a name wraps inside its button).
import { useId, useState } from "react";
import type { BoardView, CardSummary, MoveCardRequest } from "@commons/shared";
import { moveChoices } from "../live/board-state";

export interface CardMoveMenuProps {
  card: Pick<CardSummary, "id" | "columnId" | "number" | "title">;
  /** The board as the page shows it: its columns, and the cards that say what is above and below this one. */
  view: BoardView;
  /** A write is in flight: a click is ignored until it is back. */
  busy: boolean;
  /** Send the move; true when it landed. The caller shows a refusal. */
  onMove: (req: MoveCardRequest) => Promise<boolean>;
  /** In the card dialog: no MOVE button, the menu is always open. */
  inline?: boolean;
}

/** The element focus returns to after a move: the card's MOVE button on the board, the menu itself in the dialog. */
const focusKey = (cardId: string, inline?: boolean) => (inline ? `dialog:${cardId}` : cardId);

export function CardMoveMenu({ card, view, busy, onMove, inline }: CardMoveMenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const choices = moveChoices(view, card);
  const shown = inline || open;
  /**
   * Focus back on the card's MOVE button (the menu itself in the dialog). After a move only when focus was lost: the
   * button that was pressed is gone when the card changed column, but UP and DOWN stay under the finger, so pressing
   * DOWN three times is three presses. `always`: Escape, which closes the menu.
   */
  const refocus = (always = false) => {
    // After the board has drawn the answer: the card may be in another column's list by then.
    setTimeout(() => {
      const at = document.activeElement;
      if (!always && at && at !== document.body && at.isConnected) return;
      const el = [...document.querySelectorAll<HTMLElement>("[data-card-move]")].find((e) => e.dataset.cardMove === focusKey(card.id, inline));
      el?.focus();
    }, 0);
  };
  const go = async (req: MoveCardRequest | undefined) => {
    if (!req || busy) return;
    if (await onMove(req)) refocus();
  };
  const within: [string, string, MoveCardRequest | undefined][] = [
    ["UP", "Move up one", choices.up],
    ["DOWN", "Move down one", choices.down],
    ["TOP", "Move to the top of this column", choices.top],
    ["BOTTOM", "Move to the bottom of this column", choices.bottom],
  ];
  const where = choices.column
    ? `In ${choices.column.name}${choices.place ? `, ${choices.place} of ${choices.of}` : ""}`
    : "Not on this board";

  return (
    <div
      className={`card-move${inline ? " inline" : ""}`}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || inline || !open) return;
        e.stopPropagation(); // the menu's own Escape: whatever is behind it stays as it is
        setOpen(false);
        refocus(true);
      }}
    >
      {!inline && (
        <button
          type="button" className="btn btn-ghost pix card-move-toggle" data-card-move={focusKey(card.id)}
          aria-expanded={open} aria-controls={open ? menuId : undefined} aria-label={`Move card ${card.number}: ${card.title}`}
          onClick={() => setOpen((v) => !v)}
        >
          MOVE
        </button>
      )}
      {shown && (
        <div
          id={menuId} className="card-move-menu" role="group" aria-label={`Move card ${card.number} to`} aria-busy={busy}
          tabIndex={inline ? -1 : undefined} data-card-move={inline ? focusKey(card.id, true) : undefined}
        >
          <p className="card-move-where muted small" role="status">{where}</p>
          {choices.columns.length > 0 && (
            <div className="card-move-row">
              <span className="pix card-move-label">MOVE TO</span>
              {choices.columns.map(({ column, request }) => (
                <button
                  key={column.id} type="button" className="btn card-move-col" aria-label={`Move to ${column.name}`}
                  onClick={() => void go(request)}
                >
                  {column.name}
                </button>
              ))}
            </div>
          )}
          {choices.place !== undefined && (
            <div className="card-move-row">
              <span className="pix card-move-label">IN THIS COLUMN</span>
              {within.map(([word, label, request]) => (
                <button
                  key={word} type="button" className="btn btn-ghost pix card-move-step" aria-label={label} aria-disabled={!request}
                  onClick={() => void go(request)}
                >
                  {word}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
