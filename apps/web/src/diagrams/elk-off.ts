// What: stands in for elkjs (vite.config.ts aliases `elkjs/lib/elk.bundled.js` here), Mermaid's optional ELK layout
// engine. A diagram that asks for `layout: elk` shows this error with its source instead of drawing.
// Why: elkjs is EPL-2.0 OR GPL-3.0 (the D1 brief allows MIT and BSD licences in what the site ships), and 1.6 MB; the
// other layouts (dagre and the rest) draw every diagram type. Mermaid 12 picks ELK by default, so draw-mermaid.ts sets
// `layout: "dagre"` for the site and locks the key; only a diagram that asks for ELK itself reaches this.
// How to tell it works: the build's chunks hold no elkjs (model/chunks.test.ts looks for its marker).
// What makes it stale: the owner deciding ELK's licence is fine (then drop the alias and this file).
export default class ElkOff {
  constructor() {
    throw new Error("The ELK layout is not drawn here. Remove `layout: elk` and the diagram draws with the usual layout.");
  }
}
