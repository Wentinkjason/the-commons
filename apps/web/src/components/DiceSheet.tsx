// What: TABLETOP-SPEC T1b, the composer's dice controls. DiceButton opens DiceSheet: `ROLL DICE`, seven dice (d4 d6 d8
// d10 d12 d20 d100, 44 px, four and three to a row below 768 px), a `- / +` modifier stepper (-50 to +50), ADV and DIS
// (only while the line is exactly one d20), the roll in words (`2d6 + 1d4 + 2`), CLEAR, CANCEL and ROLL. A bottom sheet
// below 768 px, a popover above the composer from 768 (Dice.css). Esc and CANCEL close it. DiceHint is the one line under
// the box while it starts with `/` (with its own DICE button below 768, where the send row has no room for one).
// Why: a phone player should roll without knowing the notation, and the sheet must refuse what the API refuses, in the
// same words, before sending (dice-builder.ts). Kept out of Composer.tsx so the composer's edit stays a few lines (another
// crew is changing it for pictures).
// How to tell it works: components/dice-builder.test.ts (the rules); e2e/dice.mjs step 2 (builds 1d20+5 adv and rolls)
// and step 6 (on screen at 344, 390 and 1440, every button 44 px, the die buttons in two rows on a phone).
// What makes it stale: T2b's turn strip (it carries the phone's DICE button too), T3's check rolls from a sheet, or the
// composer's layout changing (styles.css .compose-row, .composer-wrap).
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { DICE_HINT } from "./dice-command";
import { DIE_SIDES, EMPTY_BUILD, addDie, advOffered, buildDice, buildWords, stepModifier, toggleMode, type Build } from "./dice-builder";
import "./Dice.css";

export interface DiceButtonProps { onClick: () => void; open: boolean; where: "row" | "hint" }

/** The 44 px DICE button: left of SEND from 768 px ("row"), on the hint line below it ("hint"). */
export function DiceButton({ onClick, open, where }: DiceButtonProps) {
  return (
    <button type="button" className={`dice-btn pix dice-btn-${where}`} onClick={onClick} aria-haspopup="dialog" aria-expanded={open} aria-label="Roll dice">
      DICE
    </button>
  );
}

/** The hint under the box while it starts with `/`; below 768 px it carries the DICE button. */
export function DiceHint({ children }: { children?: ReactNode }) {
  const [cmd, ...rest] = DICE_HINT.split("  ");
  return (
    <div className="compose-note dice-hint">
      {children}
      <span><code className="dice-hint-cmd">{cmd}</code> <span className="muted">{rest.join("  ")}</span></span>
    </div>
  );
}

export interface DiceSheetProps {
  /** Rolls the dice (the composer's onRoll); rejects with the API's sentence. */
  onRoll: (dice: string) => Promise<void>;
  onClose: () => void;
}

export function DiceSheet({ onRoll, onClose }: DiceSheetProps) {
  const [build, setBuild] = useState<Build>(EMPTY_BUILD);
  const [error, setError] = useState<string>();
  const [rolling, setRolling] = useState(false);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => { first.current?.focus(); }, []);

  const words = buildWords(build);
  const dice = buildDice(build);
  const adv = advOffered(build);

  function add(sides: number) {
    const r = addDie(build, sides);
    if ("error" in r) { setError(r.error); return; }
    setError(undefined);
    setBuild(r.build);
  }

  async function roll() {
    if (!dice || rolling) return;
    setRolling(true);
    setError(undefined);
    try {
      await onRoll(dice);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't roll.");
      setRolling(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
  }

  return (
    <div className="dice-sheet" role="dialog" aria-labelledby="dice-sheet-title" onKeyDown={onKeyDown}>
      <h2 id="dice-sheet-title" className="pix dice-sheet-title">ROLL DICE</h2>
      <div className="dice-dice" role="group" aria-label="Add a die">
        {DIE_SIDES.map((s, i) => (
          <button type="button" key={s} ref={i === 0 ? first : undefined} className="dice-die pix" onClick={() => add(s)} aria-label={`Add a d${s}`}>
            d{s}
          </button>
        ))}
      </div>
      <div className="dice-mods">
        <div className="dice-step" role="group" aria-label="Modifier">
          <button type="button" className="dice-stepbtn pix" onClick={() => setBuild(stepModifier(build, -1))} disabled={build.modifier <= -50} aria-label="Take away 1">-</button>
          <span className="dice-modval pix" aria-live="polite">{build.modifier > 0 ? `+${build.modifier}` : build.modifier}</span>
          <button type="button" className="dice-stepbtn pix" onClick={() => setBuild(stepModifier(build, 1))} disabled={build.modifier >= 50} aria-label="Add 1">+</button>
        </div>
        {adv && (
          <div className="dice-advdis" role="group" aria-label="Advantage">
            <button type="button" className="dice-toggle pix" aria-pressed={build.mode === "adv"} onClick={() => setBuild(toggleMode(build, "adv"))}>ADV</button>
            <button type="button" className="dice-toggle pix" aria-pressed={build.mode === "dis"} onClick={() => setBuild(toggleMode(build, "dis"))}>DIS</button>
          </div>
        )}
      </div>
      <p className="dice-words" aria-live="polite">{words || <span className="muted">Pick dice to roll.</span>}</p>
      {error && <p className="dice-error" role="alert">{error}</p>}
      <div className="dice-actions">
        <button type="button" className="dice-act pix" onClick={() => { setBuild(EMPTY_BUILD); setError(undefined); }} disabled={!dice && build.modifier === 0}>CLEAR</button>
        <button type="button" className="dice-act pix" onClick={onClose}>CANCEL</button>
        <button type="button" className="dice-act dice-go pix" onClick={() => void roll()} disabled={!dice || rolling}>{rolling ? "ROLLING…" : "ROLL"}</button>
      </div>
    </div>
  );
}
