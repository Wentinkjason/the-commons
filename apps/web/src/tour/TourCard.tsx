// What: one step of a first-time tour as a card (FIRST-TIME-TOUR-SPEC T2): the step line, a title in the pixel font, one
// sentence, and SKIP, BACK and NEXT (SHOW ME on a first step that lights nothing, DONE on the last). A labelled modal
// dialog: its title names it; its sentence, the step line and the lit control's own name ("Pointing at: ...") describe
// it, so a screen reader reads where the light is. Placed by the host (TourHost.tsx, tour-state.ts cardPlace).
// Why: the owner's NEXT, BACK, SKIP (PLAN.md "Added 2026-12-02, TG 36551"); SKIP is always one tap.
// How to tell it works: tour/tour-card.test.tsx (the roles, names and words, rendered to markup); e2e/tour.mjs.
// What makes it stale: the card's words (tours.ts TOUR_WORDS) or a fourth button.
import type { CSSProperties, Ref } from "react";
import { TOUR_WORDS } from "./tours";

export interface TourCardProps {
  ids: { title: string; text: string; step: string; lit: string };
  title: string;
  text: string;
  /** The lit control's accessible name; none on a centred step. */
  litName?: string;
  index: number;
  count: number;
  primary: string;
  place?: { kind: string; style: CSSProperties };
  cardRef?: Ref<HTMLDivElement>;
  primaryRef?: Ref<HTMLButtonElement>;
  onNext: () => void;
  onBack: () => void;
  onSkip: () => void;
}

export function TourCard({ ids, title, text, litName, index, count, primary, place, cardRef, primaryRef, onNext, onBack, onSkip }: TourCardProps) {
  const described = [ids.text, ids.step, ...(litName ? [ids.lit] : [])].join(" ");
  return (
    <div ref={cardRef} className="tour-card" role="dialog" aria-modal="true" aria-labelledby={ids.title} aria-describedby={described}
      data-place={place?.kind} style={place?.style}>
      <p id={ids.step} className="tour-stepline pix">{TOUR_WORDS.step(index + 1, count)}</p>
      <h2 id={ids.title} className="tour-title pix">{title}</h2>
      <p id={ids.text} className="tour-text">{text}</p>
      {litName && <p id={ids.lit} className="sr-only">{TOUR_WORDS.pointing(litName)}</p>}
      <div className="tour-actions">
        <button type="button" className="btn btn-ghost pix tour-skip" aria-label={TOUR_WORDS.skipName} onClick={onSkip}>{TOUR_WORDS.skip}</button>
        <span className="tour-spacer" />
        <button type="button" className="btn btn-ghost pix tour-back" disabled={index === 0} onClick={onBack}>{TOUR_WORDS.back}</button>
        <button ref={primaryRef} type="button" className="btn pix tour-next" onClick={onNext}>{primary}</button>
      </div>
    </div>
  );
}
