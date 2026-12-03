// What: draws a refusal (components/refusal-help.ts): its sentence, then on its own line, in the page's plain text
// colour, who can change it and where. Inside whatever error box the caller already has (role="alert" stays there).
// Why: "refusals that say what to do next" (2026-12-02): the next step reads as help, not as a second error.
// How to tell it works: e2e/agents-in-rooms.mjs and public-rooms.mjs read both lines on screen.
// What makes it stale: the Refusal shape.
import type { Refusal } from "./refusal-help";

export function RefusalText({ r }: { r: Refusal }) {
  return (
    <>
      {r.text}
      {r.next && <span className="refusal-next">{r.next}</span>}
    </>
  );
}
