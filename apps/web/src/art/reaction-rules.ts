// What: when a reaction plays, as plain rules with no browser in them: the card-done rule, the person's "Little
// celebrations" switch (kept in this browser's localStorage, per person), and the device's ask for less motion.
// Why: the owner (2026-12-03): "Finish a task or something in the board, and you get a little robot that pops out of
// the corner of the screen with a thumbs-up". It is a thank-you for what I did, so it plays only for my own move into
// the done column, never for what someone else did, never for a live event, never when nothing moved.
// How to tell it works: src/art/reaction-rules.test.ts; e2e/art.mjs (plays once on my move; not with the switch off;
// not under reduced motion; not for a card someone else moved into Done while my edit of it was open).
// What makes it stale: drag on the board (it must call the same rule with the same "my answer" source), a server-side
// preference (then the switch moves to the API), or more than one done column per board meaning something new.
import type { BoardColumn, CardSummary } from "@commons/shared";
import type { ReactionName } from "./registry";

/** A card change the page knows about. */
export interface CardChange {
  /** "move": POST /cards/:id/move; "create": a new card; anything else (edit, assign, archive) never celebrates. */
  kind: "move" | "create" | "edit" | "assign" | "archive";
  /** "my-answer": the answer to my own request; "live-event": card.updated / card.created from the room's socket. */
  via: "my-answer" | "live-event";
  /** Who made the change, as far as the page knows, and who I am. */
  actorId: string;
  meId: string;
  /** The card's column before (undefined for a create) and after. */
  fromColumnId?: string;
  toColumnId: string;
  /** The board's columns: which one counts as done. */
  columns: Pick<BoardColumn, "id" | "done">[];
}

/**
 * "card-done" when I moved a card into a done column myself, from a column that is not done; otherwise nothing. A move
 * inside one column (UP, DOWN), a move that changed nothing, a move between two done columns, someone else's move, a
 * live event (even of my own move, which already played from its answer) and a card made in the done column: nothing.
 */
export function reactionForCardChange(ch: CardChange): ReactionName | undefined {
  if (ch.kind !== "move" || ch.via !== "my-answer" || ch.actorId !== ch.meId) return undefined;
  if (!ch.fromColumnId || ch.fromColumnId === ch.toColumnId) return undefined;
  const from = ch.columns.find((c) => c.id === ch.fromColumnId);
  const to = ch.columns.find((c) => c.id === ch.toColumnId);
  if (!to?.done || from?.done) return undefined;
  return "card-done";
}

/**
 * Where a card was before my move, for the rule above: the board's own record when it holds the card, else the
 * caller's copy. Review (2026-12-03): the card dialog's copy skips live news while an edit is open, so after CANCEL it
 * could still say "Doing" for a card someone else had moved to Done, and my move "into Done" celebrated their work.
 * The board takes every card.updated, edit or not.
 */
export function columnBefore(cardId: string, board: readonly Pick<CardSummary, "id" | "columnId">[] | undefined, own: string | undefined): string | undefined {
  return board?.find((c) => c.id === cardId)?.columnId ?? own;
}

/** The switch's key, one per person in this browser. Absent means on (the default); "off" means off. */
export const celebrationsKey = (userId: string) => `commons.celebrations.${userId}`;

export type PrefStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Is "Little celebrations" on for this person here? On unless they turned it off; a refused storage reads as on. */
export function celebrationsOn(store: PrefStore | undefined, userId: string): boolean {
  try {
    return store?.getItem(celebrationsKey(userId)) !== "off";
  } catch {
    return true;
  }
}

/** Turn the switch on or off for this person here. A refused write changes nothing (the page shows what it reads). */
export function setCelebrations(store: PrefStore | undefined, userId: string, on: boolean): void {
  try {
    if (on) store?.removeItem(celebrationsKey(userId));
    else store?.setItem(celebrationsKey(userId), "off");
  } catch { /* storage refused */ }
}

/** This browser's localStorage, or undefined (tests in node, a refused storage). */
export function prefStore(): PrefStore | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** The device asks for less motion: no reaction at all, and scenes show their still frame. */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}
