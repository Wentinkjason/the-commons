// What: TEMPLATES-SPEC T1, the name-fill rule of + NEW BOARD's "Start from" picker (components/BoardView.tsx
// NewBoardForm): picking a template while the name box is empty, or still holds the name the previous pick put there,
// fills the box with the template's name; picking Blank clears a name the picker filled (a board is never named "Blank"
// by the picker) and leaves an empty box empty; a name the person typed is never replaced.
// Why: the person who just wants "Plan a build" presses CREATE without typing, and the person who typed a name first
// never loses it to a pick.
// How to tell it works: components/new-board-form.test.ts.
// What makes it stale: a template whose name should not become the board's (then this rule takes an exception).
import { BLANK_TEMPLATE, type BoardTemplate } from "@commons/shared";

export interface NameState {
  /** What the name box holds. */
  name: string;
  /** The name the picker last put in the box, while it is still there untouched; undefined once the person types. */
  filled?: string;
}

/** The name box after a pick of `picked`. */
export function nameAfterPick(s: NameState, picked: BoardTemplate): NameState {
  const pickerOwns = s.name === "" || (s.filled !== undefined && s.name === s.filled);
  if (!pickerOwns) return { name: s.name };
  if (picked.key === BLANK_TEMPLATE) return { name: "" };
  return { name: picked.name, filled: picked.name };
}

/** The name box after the person types: the box is theirs from then on. */
export const nameAfterTyping = (name: string): NameState => ({ name });
