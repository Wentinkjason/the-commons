// What: draws a Mermaid diagram's text to SVG markup (DESIGN-TOOLS-SPEC D1). Loaded only by import() from
// Drawing.tsx when a page has a diagram, so mermaid is in no chunk the rest of the site loads. Mermaid in strict mode
// with no HTML labels (`htmlLabels: false`, and DOMPurify told to keep only <br> in a label), no click callbacks
// (strict binds none) and its own error drawing off; the site's dark palette and font (theme.ts) on its `base` theme.
// `secure` locks every one of those against a diagram's own `%%{init: ...}%%` or front-matter config (and the edge and
// text caps, and the layout: dagre, since ELK, Mermaid 12's default, is not in the bundle, vite.config.ts). Mermaid lays
// out in a hidden box in the page
// (it measures text there), so a diagram draws one at a time. The markup it returns still goes through cleanSvg
// (sanitize-svg.ts, re-exported here) before Drawing.tsx shows it.
// Why: Mermaid needs the page's DOM to measure text, so it can't run in a worker like the charts; strict mode is its
// guard, cleanSvg ours, and diagrams/rules.ts's checkMermaid runs before this is even loaded.
// How to tell it works: e2e/diagrams.mjs (a flowchart draws with its labels; a broken one shows its parser error and
// line; a hostile one's shadow DOM has no link, script, on* or outside address).
// What makes it stale: mermaid's major version (its config keys and error words), a diagram type that needs HTML
// labels to read well.
import mermaid from "mermaid";
import { MERMAID_EDGES_MAX, MERMAID_SOURCE_MAX, mermaidProblem, type Problem } from "./rules";
import { mermaidThemeVariables, sitePalette } from "./theme";

export { cleanSvg } from "./sanitize-svg";

export type DrawAnswer = { ok: true; svg: string } | ({ ok: false } & Problem);

/** Config keys a diagram's own init directive or front matter may not change. */
const SECURE = [
  "secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering", "htmlLabels",
  "dompurifyConfig", "arrowMarkerAbsolute", "theme", "themeVariables", "themeCSS", "darkMode", "fontFamily",
  "altFontFamily", "layout",
];

let ready = false;
let count = 0;
let box: HTMLDivElement | undefined;

function init() {
  if (ready) return;
  const p = sitePalette();
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    maxTextSize: MERMAID_SOURCE_MAX,
    maxEdges: MERMAID_EDGES_MAX,
    htmlLabels: false,
    suppressErrorRendering: true,
    arrowMarkerAbsolute: false,
    dompurifyConfig: { ALLOWED_TAGS: ["br"], ALLOWED_ATTR: [] },
    theme: "base",
    // Mermaid 12 lays out with ELK by default, which is not in the bundle (vite.config.ts): dagre, Mermaid's long-time
    // layout, for every diagram (this site layer wins over the diagram types' own defaults; `layout` is locked below).
    layout: "dagre",
    darkMode: true,
    fontFamily: p.font,
    themeVariables: mermaidThemeVariables(p),
    secure: SECURE,
  });
  ready = true;
}

/** The hidden box Mermaid lays out in: in the page (it measures text), off screen, never seen. */
function layoutBox(): HTMLDivElement {
  if (box?.isConnected) return box;
  box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  box.style.cssText = "position:fixed;left:-20000px;top:0;width:1200px;visibility:hidden;pointer-events:none;contain:layout style";
  document.body.appendChild(box);
  return box;
}

/** A diagram's text to SVG markup (not yet cleaned), or its problem in words. */
export async function drawMermaid(source: string): Promise<DrawAnswer> {
  init();
  const id = `commons-mmd-${++count}`;
  const where = layoutBox();
  try {
    const { svg } = await mermaid.render(id, source, where);
    return { ok: true, svg };
  } catch (e) {
    return { ok: false, ...mermaidProblem(e) };
  } finally {
    where.replaceChildren();
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
  }
}
