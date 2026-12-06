// What: gives the chart worker (chart-worker.ts) a `document.createElement("canvas")` that answers an OffscreenCanvas,
// imported FIRST in the worker so it runs before Vega's modules do. Vega measures label widths with a canvas it asks
// the document for; a worker has no document, and without one Vega guesses widths from the character count.
// Why: legends, axis titles and label overlap are laid out from those widths; guessed ones mis-place them.
// How to tell it works: e2e/diagrams.mjs's chart screenshots (labels sit inside their space). Stale when Vega reads
// OffscreenCanvas itself (vega-canvas), then this goes.
const g = globalThis as { document?: unknown };
if (typeof g.document === "undefined" && typeof OffscreenCanvas !== "undefined") {
  // Only a canvas: an event or a binding naming a page element finds nothing (a worker has no page).
  g.document = {
    createElement: (tag: string) => (tag === "canvas" ? new OffscreenCanvas(1, 1) : null),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}
export {};
