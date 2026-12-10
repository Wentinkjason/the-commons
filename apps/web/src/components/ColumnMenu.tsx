// What: a board column's tools behind one ⋮ button in the column's head (Beta card #38, 2026-12-10: "column tools
// crowd the cards"): RENAME, MOVE LEFT, MOVE RIGHT, the done switch (column-done.ts's words) and DELETE COLUMN, which
// asks first inside the menu (YES, DELETE / KEEP). Before this the five tools sat in two rows over every column's cards.
// Why: the cards are what people come to a board for; the tools are used now and then. The menu keeps each tool one
// tap away on a phone and the keyboard path whole: Enter or Space on ⋮ opens it with focus on its first item, Up and
// Down (Home and End) walk the items, Escape closes it and puts focus back on ⋮, Tab leaves it closed, and a click or
// tap outside closes it. A tool that can't be used (MOVE LEFT on the first column, DELETE on a board's last column) is
// dimmed with aria-disabled, not `disabled`, so the arrow keys never skip over a line without saying why (its title
// says). A refusal (a column that still holds cards) is shown by the board above itself, in the API's words.
// How to tell it works: components/column-menu.test.tsx; e2e/board-drag.mjs (real Chrome, 1440 and 390); e2e/boards.mjs.
// What makes it stale: a column tool added or taken away (add it here, not back in the head), or the room menus'
// look (RoomDelete.css .roommenu-pop) changing, which this one follows.
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { BoardColumn } from "@commons/shared";
import { doneSwitchText } from "./column-done";

export interface ColumnMenuProps {
  column: Pick<BoardColumn, "id" | "name" | "done">;
  /** There is a column to the left / right to move past. */
  canLeft: boolean;
  canRight: boolean;
  /** The board's only column: a board keeps at least one, so DELETE is dimmed. */
  last: boolean;
  /** A write is in flight: a choice is ignored until it is back. */
  busy: boolean;
  onRename: () => void;
  onMoveLeft: () => void;
  onMoveRight: () => void;
  onToggleDone: () => void;
  onDelete: () => void;
}

interface Item { key: string; text: string; title?: string; off?: boolean; checked?: boolean; danger?: boolean; run: () => void }

export function ColumnMenu({ column: c, canLeft, canRight, last, busy, onRename, onMoveLeft, onMoveRight, onToggleDone, onDelete }: ColumnMenuProps) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const menuId = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const close = (focusButton: boolean) => {
    setOpen(false);
    setAsking(false);
    if (focusButton) btn.current?.focus();
  };

  // A click or tap outside closes it (focus stays where the click put it).
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) { setOpen(false); setAsking(false); } };
    document.addEventListener("mousedown", away);
    document.addEventListener("touchstart", away);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("touchstart", away); };
  }, [open]);

  // On opening, and when DELETE turns into its question, focus goes to the first item.
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
  }, [open, asking]);

  const pick = (run: () => void, off?: boolean, focusButton = true) => {
    if (off || busy) return;
    close(focusButton);
    run();
  };

  const items: Item[] = asking
    ? [
      { key: "yes", text: "Yes, delete", danger: true, run: () => pick(onDelete) },
      { key: "keep", text: "Keep", run: () => setAsking(false) },
    ]
    : [
      { key: "rename", text: "Rename", run: () => pick(onRename, false, false) }, // the name field takes the focus
      { key: "left", text: "Move left", off: !canLeft, title: canLeft ? undefined : "This is the first column", run: () => pick(onMoveLeft, !canLeft) },
      { key: "right", text: "Move right", off: !canRight, title: canRight ? undefined : "This is the last column", run: () => pick(onMoveRight, !canRight) },
      {
        key: "done", text: doneSwitchText(c.done), checked: c.done,
        title: c.done ? "Cards here count as done. Choose this to turn that off." : "Make this the column where cards count as done",
        run: () => pick(onToggleDone),
      },
      {
        key: "delete", text: "Delete column", danger: true, off: last,
        title: last ? "A board keeps at least one column" : undefined,
        run: () => { if (!last && !busy) setAsking(true); },
      },
    ];

  function onMenuKey(e: ReactKeyboardEvent<HTMLDivElement>) {
    const all = [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => { e.preventDefault(); all[(i + all.length) % all.length]?.focus(); };
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // the menu's own Escape: nothing behind it closes too
      close(true);
    } else if (e.key === "Tab") { setOpen(false); setAsking(false); }
  }

  return (
    <span className="col-tools" ref={wrap}>
      <button
        type="button" ref={btn} className="iconbtn col-menu-btn" aria-label={`Column tools: ${c.name}`} title="Column tools"
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => { if (open) close(false); else setOpen(true); }}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); setOpen(true); } }}
      >
        ⋮
      </button>
      {open && (
        <div id={menuId} ref={menu} className="col-menu" role="menu" aria-label={`Column ${c.name}`} onKeyDown={onMenuKey}>
          {asking && <p className="col-menu-ask" id={`${menuId}-ask`}>Delete column {c.name}?</p>}
          {items.map((it) => (
            <button
              key={it.key} type="button" role={it.checked !== undefined ? "menuitemcheckbox" : "menuitem"}
              aria-checked={it.checked} aria-disabled={it.off || undefined} title={it.title}
              aria-describedby={asking ? `${menuId}-ask` : undefined}
              className={`col-menu-item${it.danger ? " danger" : ""}`} tabIndex={-1}
              onClick={it.run}
            >
              {it.text}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
