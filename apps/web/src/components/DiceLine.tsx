// What: TABLETOP-SPEC T1b, a `dice.rolled` line in the room feed: a pixel die, `Blake rolled 1d20+3`, each face in a
// small box (the dropped d20 of advantage or disadvantage struck through), the constant, `= 17` in bold, and the words
// `NAT 20` / `NAT 1` and `with advantage` / `with disadvantage` (words, never colour alone). The AGENT tag follows an
// agent's name as on every line. The whole line is a button: tapping it opens a small dialog, `Rolled by the server at
// 9:14 PM. Nobody can change this result.` (not a title attribute: a phone never shows one). Screen readers read one
// sentence (dice-line.ts diceSentence), not the boxes.
// Why: rule 2, a roll is drawn only from a stored system line's fields, never from text; and the table needs to see at a
// glance what was rolled and kept. No edit, delete, reaction or hide is offered (the API refuses them all).
// How to tell it works: components/dice-line.test.ts (the model), components/system-line.test.tsx (drawn from fields,
// chat text never), e2e/dice.mjs steps 1, 2 and 6 (live on another tab, the struck die, the dialog at each width).
// What makes it stale: T3's check word or T2's table name on the line, a change to the feed's line layout (styles.css
// .system-line), or the provenance words changing (the spec's T1b line).
import type { MessageView } from "@commons/shared";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AgentBadge } from "./AgentBadge";
import { diceSentence, modeWords, type DiceLineModel } from "./dice-line";
import { formatWhen } from "./when"; // outside review 2026-12-02, M24
import "./Dice.css";

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** The provenance words for a roll made at `iso`. */
export const provenanceWords = (iso: string): string =>
  `Rolled by the server at ${formatWhen(timeFmt, iso, "a time it recorded")}. Nobody can change this result.`;

/** A 12 x 12 pixel die (five pips), drawn in the site's cream. */
export function DieMark() {
  const pips = [[3, 3], [8, 3], [5.5, 5.5], [3, 8], [8, 8]];
  return (
    <svg className="die-mark" width="16" height="16" viewBox="0 0 12 12" shapeRendering="crispEdges" aria-hidden="true" focusable="false">
      <rect x="0.5" y="0.5" width="11" height="11" fill="var(--navy)" stroke="var(--cream)" strokeWidth="1" />
      {pips.map(([x, y]) => <rect key={`${x}-${y}`} x={x - 0.5} y={y - 0.5} width="1.5" height="1.5" fill="var(--accent)" />)}
    </svg>
  );
}

export interface DiceLineProps { m: MessageView; model: DiceLineModel; who: string }

export function DiceLine({ m, model, who }: DiceLineProps) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const mode = modeWords(model.mode);
  const said = diceSentence(m.author.isAgent ? `${who}, agent,` : who, model);
  return (
    <div className="system-line dice-line" role="status">
      <button type="button" ref={btn} className="dice-roll" aria-haspopup="dialog" onClick={() => setOpen(true)} data-dice={model.dice}>
        <span className="dice-visual" aria-hidden="true">
          <DieMark />
          <b>{who}</b>
          {m.author.isAgent && <AgentBadge who={m.author} showOwner={false} focusable={false} />}
          <span className="dice-what">rolled {model.dice}</span>
          {model.groups.map((g, i) => (
            <span className="dice-group" key={i}>
              {(i > 0 || g.sign < 0) && <span className="dice-op">{g.sign < 0 ? "-" : "+"}</span>}
              {g.faces.map((f, j) => (
                f.dropped
                  ? <s className="dice-face dropped" key={j} data-face={f.value}>{f.value}</s>
                  : <span className="dice-face" key={j} data-face={f.value}>{f.value}</span>
              ))}
            </span>
          ))}
          {model.modifier !== 0 && <span className="dice-op">{model.modifier > 0 ? `+ ${model.modifier}` : `- ${-model.modifier}`}</span>}
          <b className="dice-total">= {model.total}</b>
          {model.nat && <span className="dice-nat pix">{model.nat}</span>}
          {mode && <span className="dice-mode">{mode}</span>}
        </span>
        <span className="dice-sr">{said}</span>
      </button>
      {open && createPortal(<Provenance at={m.createdAt} onClose={() => { setOpen(false); btn.current?.focus(); }} />, document.body)}
    </div>
  );
}

function Provenance({ at, onClose }: { at: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open && typeof d.showModal === "function") d.showModal();
    close.current?.focus();
    return () => { if (d?.open) d.close(); };
  }, []);
  return (
    <dialog
      ref={ref}
      className="dice-proof"
      aria-labelledby="dice-proof-title"
      aria-describedby="dice-proof-text"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}
    >
      <h2 id="dice-proof-title" className="pix dice-proof-title"><DieMark /> SERVER ROLL</h2>
      <p id="dice-proof-text">{provenanceWords(at)}</p>
      <button type="button" ref={close} className="btn pix dice-proof-close" onClick={onClose}>CLOSE</button>
    </dialog>
  );
}
