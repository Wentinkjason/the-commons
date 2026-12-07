// What: the one door a drawing's SVG goes through before the page shows it (DESIGN-TOOLS-SPEC D1). Mermaid and Vega
// write SVG markup; cleanSvg parses it in an inert document (DOMParser: no script runs, nothing loads) and builds a NEW
// tree from an allowlist: SVG shapes, text, gradients, markers, clip paths, filters (no feImage) and <style>; inside a
// <foreignObject> only plain text elements (div, span, p, br, b, i, strong, em, code and a few more). Everything else
// is dropped with what it holds (script, image, iframe, img, animate, set, object, embed...). Links (<a>) are unwrapped:
// their text stays, the link goes, so a drawing holds no link at all. Attributes: no on*, no src/action/xml:base, an
// href only to a fragment (`#id`, on use, textPath, gradients and patterns), no value with javascript: or a url(...)
// that is not `url(#id)`, and style text (attribute or element) loses every escape, @import, url() to anything but
// `#id`, image-set(), expression(), and (review card #7, 2026-12-05) every placing declaration (position, inset, top,
// right, bottom, left, z-index) and `:host`. Filter cost capped: stdDeviation <= 20, a morphology radius <= 10, CSS
// blur()/drop-shadow() lengths <= 20px. The caller puts the result in a shadow root, so a drawing's <style> styles
// only it, and its box contains its paint (Drawing.css): a shadow root scopes selectors, not pixels.
// Why: a doc's text is member text (people and agents); Mermaid's strict mode and Vega's interpreter are the libraries'
// own guards, and this is ours, the same for both, tested on its own.
// How to tell it works: diagrams/sanitize-svg.test.ts (a hostile corpus: nothing of it survives but the safe parts);
// e2e/diagrams.mjs reads the drawn shadow DOM in Chrome.
// What makes it stale: a library drawing something this drops (an empty box: allow it here, with a test), D3 sketches
// (their own renderer, never this one).

import { cssUnescape } from "./rules";

const SVG_NS = "http://www.w3.org/2000/svg";
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const XML_NS = "http://www.w3.org/XML/1998/namespace";

/** SVG elements a drawing may hold (names as the DOM spells them). */
export const SVG_ELEMENTS: ReadonlySet<string> = new Set([
  "svg", "g", "defs", "symbol", "use", "title", "desc", "style", "switch",
  "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "textPath",
  "marker", "clipPath", "mask", "pattern", "linearGradient", "radialGradient", "stop",
  "filter", "feBlend", "feColorMatrix", "feComponentTransfer", "feComposite", "feDropShadow", "feFlood", "feFuncA",
  "feFuncB", "feFuncG", "feFuncR", "feGaussianBlur", "feMerge", "feMergeNode", "feMorphology", "feOffset",
  "foreignObject",
]);
const SVG_BY_LOWER: ReadonlyMap<string, string> = new Map([...SVG_ELEMENTS].map((n) => [n.toLowerCase(), n]));
/** HTML elements allowed inside a <foreignObject> (a label's text and its line breaks). */
export const HTML_ELEMENTS: ReadonlySet<string> = new Set([
  "div", "span", "p", "br", "b", "i", "u", "s", "strong", "em", "code", "del", "sub", "sup", "small",
]);
/** Elements whose href may point inside the drawing (`#id`). */
const FRAGMENT_REF = new Set(["use", "textPath", "linearGradient", "radialGradient", "pattern"]);
/** Attributes never copied, whatever their value. */
const DROP_ATTRS = new Set([
  "src", "srcset", "action", "formaction", "ping", "background", "poster", "lowsrc", "dynsrc", "target", "attributename",
  "begin", "end", "to", "from", "values", "by", "xml:base",
]);

const isFragment = (v: string) => /^#[A-Za-z_][\w.:-]*$/.test(v.trim());

/** A CSS function that can load something (or run, in old browsers), with its argument (one level of brackets). */
const LOADING_CALL = /(-webkit-image-set|image-set|url|image|cross-fade|element|src|expression)\s*\(((?:[^()]|\([^()]*\))*)\)?/gi;
/**
 * A declaration that places a box against the page rather than inside the drawing (review card #7: a shadow root
 * scopes selectors, not pixels): position, inset and its longhands, top, right, bottom, left, z-index. Dropped whole.
 */
const PLACING = /(?<=^|[;{\s])(?:position|inset(?:-[a-z-]+)?|top|left|right|bottom|z-index)\s*:[^;{}]*;?/gi;
/** CSS blur() and drop-shadow(), with their arguments: their lengths are capped (a huge blur can stall the tab). */
const FILTER_CALL = /\b(blur|drop-shadow)\s*\(((?:[^()]|\([^()]*\))*)\)/gi;
const FILTER_PX_MAX = 20;

/**
 * Style text with nothing in it that can load or run or leave the drawing's box: escapes undone first (`\75 rl(` is
 * url( to a browser) and any backslash left removed, @import gone, every url() but `url(#id)`, image-set(), image(),
 * cross-fade(), element(), src() and expression() replaced, argument and all, by `none`; every placing declaration
 * (PLACING) dropped and `:host` made a selector that matches nothing (a drawing's styles never reach its box, whose
 * containment is Drawing.css's); blur() and drop-shadow() lengths at most 20px (other units 0px).
 */
export function cleanCss(css: string): string {
  // Review B-05 (2026-12-06): one pass let a token taken out late rejoin what an earlier step had checked
  // ("urjavascript:l(" became "url("). Every removal now leaves a space, and the pass runs until nothing changes
  // (at most CSS_PASSES; text that never settles is dropped whole: fail closed).
  let out = css;
  for (let i = 0; i < CSS_PASSES; i++) {
    const next = cleanCssOnce(out);
    if (next === out) return out;
    out = next;
  }
  return "";
}
const CSS_PASSES = 8;

function cleanCssOnce(css: string): string {
  return cssUnescape(css.replace(/\/\*[\s\S]*?\*\//g, " "))
    .replace(/\\/g, " ")
    .replace(/@import[^;{}]*;?/gi, " ")
    .replace(LOADING_CALL, (call: string, fn: string, arg: string) => (fn.toLowerCase() === "url" && /^\s*['"]?\s*#/.test(arg) ? call : "none"))
    .replace(/javascript\s*:|vbscript\s*:|-moz-binding|behavior\s*:/gi, " ")
    .replace(PLACING, " ")
    .replace(/:host(?:-context)?/gi, ":not(*)")
    .replace(FILTER_CALL, (_: string, fn: string, args: string) => `${fn}(${args.replace(
      /(-?\d*\.?\d+(?:e[+-]?\d+)?)(px|em|rem|vw|vh|vmin|vmax|%|cm|mm|in|pt|pc|ex|ch|q)(?![a-z])/gi,
      (_m: string, n: string, unit: string) => (unit.toLowerCase() === "px" ? `${Math.max(-FILTER_PX_MAX, Math.min(FILTER_PX_MAX, Number(n)))}px` : "0px"),
    )})`);
}

/** Filter primitives' costly numbers, capped (review card #7): a blur's stdDeviation, a morphology's radius. */
const FILTER_ATTR_MAX: Readonly<Record<string, number>> = { stddeviation: 20, radius: 10 };
/** Each number in an attribute like "3 1e9", kept between 0 and `max`. */
const clampNumbers = (v: string, max: number) =>
  v.trim().split(/[\s,]+/).map((x) => { const n = Number(x); return String(Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0); }).join(" ");

/** An attribute value that can't load or run anything. */
function valueOk(v: string): boolean {
  const flat = v.replace(/[\s\u0000-\u001f]+/g, "").toLowerCase();
  if (flat.includes("javascript:") || flat.includes("vbscript:")) return false;
  if (/url\s*\((?!\s*['"]?\s*#)/i.test(v)) return false;
  // A presentation attribute is read as CSS, where an escape could spell url( : no backslash beside a bracket.
  if (v.includes("\\") && v.includes("(")) return false;
  return true;
}

function copyAttrs(src: Element, out: Element, tag: string) {
  for (const a of Array.from(src.attributes)) {
    const lower = a.name.toLowerCase();
    if (a.namespaceURI === XLINK_NS) {
      if (a.localName === "href" && FRAGMENT_REF.has(tag) && isFragment(a.value)) out.setAttribute("href", a.value.trim());
      continue;
    }
    if (a.namespaceURI === XML_NS) {
      if (a.localName === "space" || a.localName === "lang") out.setAttributeNS(XML_NS, `xml:${a.localName}`, a.value);
      continue;
    }
    if (a.namespaceURI) continue; // xmlns and anything else namespaced
    if (!/^[A-Za-z][\w.:-]*$/.test(a.name) || lower.startsWith("on") || lower === "xmlns" || lower.startsWith("xmlns:") || lower.startsWith("xlink:")) continue;
    if (lower === "href") {
      if (FRAGMENT_REF.has(tag) && isFragment(a.value)) out.setAttribute("href", a.value.trim());
      continue;
    }
    if (DROP_ATTRS.has(lower)) continue;
    if (lower === "style") {
      const css = cleanCss(a.value);
      if (css.trim()) out.setAttribute("style", css);
      continue;
    }
    if (!valueOk(a.value)) continue;
    const value = Object.hasOwn(FILTER_ATTR_MAX, lower) ? clampNumbers(a.value, FILTER_ATTR_MAX[lower]) : a.value;
    try { out.setAttribute(a.name, value); } catch { /* a name the DOM refuses: dropped */ }
  }
}

function copyChildren(src: Node, out: Element, doc: Document, inHtml: boolean, depth: number) {
  if (depth > 200) return; // nothing a drawing needs is this deep
  for (const child of Array.from(src.childNodes)) {
    if (child.nodeType === 3 /* text */ || child.nodeType === 4 /* CDATA */) {
      out.appendChild(doc.createTextNode((child as CharacterData).data));
      continue;
    }
    if (child.nodeType !== 1) continue; // comments, processing instructions
    const el = child as Element;
    const ns = el.namespaceURI;
    const name = el.localName;
    if (name === "a" && (ns === SVG_NS || ns === XHTML_NS)) {
      copyChildren(el, out, doc, inHtml, depth + 1); // the link's text stays; the link goes
      continue;
    }
    // (By its spelling in the allowlist: a parser that doesn't know a newer name's camel case, feDropShadow, lowers it.)
    const svgName = ns === SVG_NS ? SVG_BY_LOWER.get(name.toLowerCase()) : undefined;
    if (svgName) {
      const name = svgName;
      const made = doc.createElementNS(SVG_NS, name);
      copyAttrs(el, made, name);
      if (name === "style") made.textContent = cleanCss(el.textContent ?? "");
      else copyChildren(el, made, doc, name === "foreignObject", depth + 1);
      out.appendChild(made);
      continue;
    }
    if (ns === XHTML_NS && inHtml && HTML_ELEMENTS.has(name)) {
      const made = doc.createElementNS(XHTML_NS, name);
      copyAttrs(el, made, name);
      copyChildren(el, made, doc, true, depth + 1);
      out.appendChild(made);
    }
    // Anything else is dropped with everything inside it.
  }
}

/**
 * A drawing's SVG markup, rebuilt from the allowlist into `doc` (not yet in the page). Undefined when the markup holds
 * no <svg>.
 */
export function cleanSvg(markup: string, doc: Document = document): SVGSVGElement | undefined {
  const parsed = new DOMParser().parseFromString(`<!DOCTYPE html><html><head></head><body>${markup}</body></html>`, "text/html");
  const src = Array.from(parsed.body.children).find((e) => e.namespaceURI === SVG_NS && e.localName === "svg");
  if (!src) return undefined;
  const out = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
  copyAttrs(src, out, "svg");
  copyChildren(src, out, doc, false, 0);
  return out;
}
