// What: TABLETOP-SPEC T1b, everything dice the composer draws, as one hook: tryRoll() takes a `/roll` (or `/r`) message
// out of the normal send (checked with the shared parser first, so `/roll 31d6` shows `Up to 30 dice in one roll.` and
// keeps the text; on the API's 201 the box clears, on its 400 the sentence shows and the text stays), and the three
// pieces to draw: the DICE button for the send row (from 768 px), the `/` hint line (with its own DICE button below
// 768 px) and the dice sheet.
// Why: another crew is changing Composer.tsx (pictures); with this hook the composer's dice edit is six lines that merge
// cleanly, and a room without rolls (no onRoll) draws nothing new.
// How to tell it works: components/dice-command.test.ts (the split), e2e/dice.mjs steps 1, 2 and 6.
// What makes it stale: T2b's turn strip (a second home for the phone's DICE button), or the composer's send path
// changing (composer-sends.ts: a roll is not queued behind messages; it goes at once).
import { useState, type ReactNode } from "react";
import { rollCommand, rollProblem, showsDiceHint } from "./dice-command";
import { DiceButton, DiceHint, DiceSheet } from "./DiceSheet";

export interface ComposerDice {
  /** True when the box held a roll (the composer then sends nothing itself). */
  tryRoll(): boolean;
  rowButton: ReactNode;
  hint: ReactNode;
  sheet: ReactNode;
}

export function useComposerDice(opts: {
  onRoll?: (dice: string) => Promise<void>;
  text: string;
  /** The roll landed: clear the box if it still holds `rolled`. */
  onRolled: (rolled: string) => void;
  onError: (sentence: string | undefined) => void;
}): ComposerDice {
  const { onRoll, text, onRolled, onError } = opts;
  const [open, setOpen] = useState(false);
  const [rolling, setRolling] = useState(false);
  if (!onRoll) return { tryRoll: () => false, rowButton: null, hint: null, sheet: null };

  function tryRoll(): boolean {
    const dice = rollCommand(text);
    if (dice === null) return false;
    const problem = rollProblem(dice);
    if (problem) { onError(problem); return true; }
    if (rolling) return true;
    onError(undefined);
    setRolling(true);
    const rolled = text;
    onRoll!(dice).then(
      () => { setRolling(false); onRolled(rolled); },
      (e: unknown) => { setRolling(false); onError(e instanceof Error ? e.message : "Couldn't roll."); },
    );
    return true;
  }

  const toggle = () => setOpen((o) => !o);
  return {
    tryRoll,
    rowButton: <DiceButton where="row" open={open} onClick={toggle} />,
    hint: (showsDiceHint(text) || rolling) && (
      <DiceHint>
        <DiceButton where="hint" open={open} onClick={toggle} />
        {rolling && <span className="muted" role="status">Rolling…</span>}
      </DiceHint>
    ),
    // A roll from the sheet also clears a bare `/roll` start left in the box (the phone's way in is typing `/`).
    sheet: open && (
      <DiceSheet
        onRoll={async (d) => { const was = text; await onRoll(d); if (rollCommand(was) === "" || /^\s*\/(r|ro|rol)?\s*$/i.test(was)) onRolled(was); }}
        onClose={() => setOpen(false)}
      />
    ),
  };
}
