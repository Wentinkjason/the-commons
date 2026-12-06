// What: the doc page's Markdown preview (PHASE3-SPEC D3), as a tree of plain nodes that MarkdownView.tsx turns into
// React elements one for one: headings, paragraphs, lists (task boxes as ☐ and ☑), quotes, rules, fenced and inline
// code, strong, emphasis, strikethrough, links and bare web addresses (one longer than 2,100 characters stays text,
// whole, rather than linking its first part; nothing in a link's label is a link, so no link holds another). Nothing in
// a document is ever HTML: raw tags show as the characters typed (markdown-it's html:false), an image is never an <img>
// but a link that says "Image: <alt>", and only http, https and mailto addresses are live links (anything else,
// javascript: included, stays text). Fenced `mermaid` and `vega-lite` blocks are a <pre> marked `drawing`: a doc's
// preview draws them (DESIGN-TOOLS-SPEC D1, MarkdownView's `drawings`), anywhere else they show as code under a line.
// Why: the spec names markdown-it 15.0.3 for this; this slice may not add it (the build brief allows one new web
// package, yjs, and lists markdown-it as a decision for the owner). A tree of plain nodes, built here and drawn by
// React, can't carry an attribute or a tag that isn't in MD_TAGS, so the preview is safe by construction rather than by
// cleaning HTML afterwards.
// How to tell it works: components/markdown.test.ts (a hostile corpus: the tree holds only MD_TAGS, no on* attribute,
// no href outside http, https and mailto; pathological inputs end quickly); e2e/docs.mjs reads the real preview DOM.
// What makes it stale: markdown-it arriving (then this file goes, and the tests move to its output), tables or
// footnotes wanted (not parsed: they show as text), drawings wanted outside a doc's preview (forums, the Library).

/** Every element the preview can contain. */
export const MD_TAGS = [
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "ul", "ol", "li", "pre", "code", "blockquote", "hr", "strong", "em", "del", "a", "br", "span",
] as const;
export type MdTag = (typeof MD_TAGS)[number];
/** `drawing` marks a fenced ```mermaid or ```vega-lite block's <pre> (DESIGN-TOOLS-SPEC D1); it never reaches the DOM. */
export interface MdAttrs { href?: string; className?: string; start?: number; drawing?: "mermaid" | "chart" }
export interface MdElement { tag: MdTag; attrs?: MdAttrs; children: MdNode[] }
export type MdNode = string | MdElement;

/** Nesting deeper than this (quotes and lists in each other, emphasis in emphasis) is shown as text. */
const MAX_DEPTH = 12;
const LIVE = new Set(["http:", "https:", "mailto:"]);

/** The address as a live link, or undefined when it isn't http, https or mailto (or doesn't parse). */
export function liveHref(raw: string): string | undefined {
  const s = raw.trim();
  if (!s || /[\s\u0000-\u001f\u007f]/.test(s)) return undefined;
  let u: URL;
  try { u = new URL(s); } catch { return undefined; }
  if (!LIVE.has(u.protocol)) return undefined;
  return u.href;
}

const el = (tag: MdTag, children: MdNode[], attrs?: MdAttrs): MdElement => (attrs ? { tag, attrs, children } : { tag, children });

// ---------------------------------------------------------------- blocks

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t#]*$/;
const RULE = /^ {0,3}((?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( {0,12})([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const BLANK = /^[ \t]*$/;

/** Markdown text to the preview's nodes. */
export function parseMarkdown(text: string): MdNode[] {
  return blocks(text.replace(/\r\n?/g, "\n").split("\n"), 0);
}

function blocks(lines: string[], depth: number): MdNode[] {
  const out: MdNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (BLANK.test(line)) { i++; continue; }
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1];
      const lang = fence[2].toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 30);
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^ {0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`).test(lines[i])) body.push(lines[i++]);
      i++; // the closing fence (or the end)
      // A diagram or chart is still a code block here, marked: MarkdownView draws it (a doc's preview) or shows the
      // code under a line naming what it is (everywhere else).
      const drawing = lang === "mermaid" ? "mermaid" : lang === "vega-lite" ? "chart" : undefined;
      out.push(el("pre", [el("code", [body.join("\n")], lang ? { className: `lang-${lang}` } : undefined)], drawing ? { drawing } : undefined));
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      out.push(el(`h${h[1].length}` as MdTag, inline(h[2] ?? "", depth)));
      i++;
      continue;
    }
    if (RULE.test(line)) { out.push(el("hr", [])); i++; continue; }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && !BLANK.test(lines[i])) {
        const q = QUOTE.exec(lines[i]);
        inner.push(q ? q[1] : lines[i]);
        i++;
      }
      out.push(depth >= MAX_DEPTH ? el("p", [inner.join("\n")]) : el("blockquote", blocks(inner, depth + 1)));
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const ordered = /\d/.test(item[2]);
      const indent = item[1].length;
      const items: MdNode[] = [];
      let start: number | undefined;
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]);
        if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) break;
        if (ordered && start === undefined) start = Math.min(Number.parseInt(m[2], 10), 1e9);
        const body = [m[3]];
        i++;
        // The item's own lines: indented past its marker, or lazy continuation text; a blank line then an indented line too.
        while (i < lines.length) {
          const next = lines[i];
          const nextItem = ITEM.exec(next);
          if (nextItem && nextItem[1].length <= indent) break;
          if (BLANK.test(next)) {
            if (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]) && !(ITEM.exec(lines[i + 1])?.[1].length === indent)) { body.push(""); i++; continue; }
            break;
          }
          if (!nextItem && !/^\s/.test(next) && (FENCE.test(next) || HEADING.test(next) || RULE.test(next) || QUOTE.test(next))) break;
          body.push(next.replace(/^\s{1,12}/, ""));
          i++;
        }
        items.push(listItem(body, depth));
      }
      out.push(ordered ? el("ol", items, start !== undefined && start !== 1 ? { start } : undefined) : el("ul", items));
      continue;
    }
    // A paragraph: lines until a blank line or another block starts.
    const para: string[] = [];
    while (i < lines.length && !BLANK.test(lines[i])) {
      const l = lines[i];
      if (para.length && (FENCE.test(l) || HEADING.test(l) || RULE.test(l) || QUOTE.test(l) || ITEM.test(l))) break;
      para.push(l.trim());
      i++;
    }
    out.push(el("p", inline(para.join("\n"), depth)));
  }
  return out;
}

function listItem(body: string[], depth: number): MdElement {
  let first = body[0];
  let box: string | undefined;
  const task = /^\[([ xX])\][ \t]+/.exec(first);
  if (task) {
    box = task[1] === " " ? "☐ " : "☑ ";
    first = first.slice(task[0].length);
  }
  const lines = [first, ...body.slice(1)];
  if (depth >= MAX_DEPTH) return el("li", [lines.join("\n")]);
  const inner = lines.length === 1 ? inline(first, depth) : unwrapSingleParagraph(blocks(lines, depth + 1));
  return el("li", box ? [box, ...inner] : inner);
}

/** A list item holding one paragraph shows its text directly (a tight list). */
function unwrapSingleParagraph(nodes: MdNode[]): MdNode[] {
  const first = nodes[0];
  if (typeof first !== "string" && first?.tag === "p") return [...first.children, ...nodes.slice(1)];
  return nodes;
}

// ---------------------------------------------------------------- inline

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!~|<>"']/;
const BARE_URL = /^(?:https?:\/\/|mailto:)[^\s<>"]+/i;
/** A character BARE_URL takes into an address. */
const URL_CHAR = /[^\s<>"]/;
/** The most characters an address (bare or in <>) is looked for in; a longer one is never a link (see inline). */
const URL_WINDOW = 2100;

/**
 * Inline Markdown in one run of text. `none` remembers delimiters with no closer left, so hostile runs stay linear.
 * `links` false (a link's label, and everything nested in it) makes no link of any kind: a bare address, an <address>
 * or a [label](target) inside a label is text, so a link never holds another link (an <a> inside an <a>).
 */
function inline(src: string, depth: number, links = true): MdNode[] {
  const out: MdNode[] = [];
  let buf = "";
  const none = new Set<string>();
  const push = (n: MdNode) => { if (buf) { out.push(buf); buf = ""; } out.push(n); };
  const closer = (delim: string, from: number): number => {
    if (none.has(delim)) return -1;
    const j = src.indexOf(delim, from);
    if (j < 0) none.add(delim);
    return j;
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\" && i + 1 < src.length && ESCAPABLE.test(src[i + 1])) { buf += src[i + 1]; i += 2; continue; }
    if (c === "\\" && src[i + 1] === "\n") { push(el("br", [])); i += 2; continue; }
    if (c === "\n") {
      if (buf.endsWith("  ")) { buf = buf.replace(/ +$/, ""); push(el("br", [])); } else buf += "\n";
      i++;
      continue;
    }
    if (c === "`") {
      let n = 1;
      while (src[i + n] === "`") n++;
      const tick = "`".repeat(n);
      const j = closer(tick, i + n);
      if (j >= 0) {
        let code = src.slice(i + n, j).replace(/\n/g, " ");
        if (/^ .* $/.test(code) && code.trim()) code = code.slice(1, -1);
        push(el("code", [code]));
        i = j + n;
        continue;
      }
      buf += tick;
      i += n;
      continue;
    }
    if (links && ((c === "!" && src[i + 1] === "[") || c === "[")) {
      const img = c === "!";
      const open = i + (img ? 2 : 1);
      const close = closer("]", open);
      if (close >= 0 && src[close + 1] === "(") {
        const end = closer(")", close + 2);
        if (end >= 0) {
          const label = src.slice(open, close);
          const target = src.slice(close + 2, end).trim().split(/\s+/)[0] ?? "";
          const href = liveHref(target.replace(/^<|>$/g, ""));
          if (img) {
            const words = `Image: ${label.trim() || "no description"}`;
            push(href ? el("a", [words], { href, className: "md-image-link" }) : el("span", [words], { className: "md-image-link" }));
          } else {
            const kids = depth >= MAX_DEPTH ? [label] : inline(label, depth + 1, false);
            push(href ? el("a", kids, { href }) : el("span", kids));
          }
          i = end + 1;
          continue;
        }
      }
      buf += src.slice(i, open);
      i = open;
      continue;
    }
    if (links && c === "<") {
      const m = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(src.slice(i, i + URL_WINDOW));
      const href = m && liveHref(m[1]);
      if (m && href) { push(el("a", [m[1]], { href })); i += m[0].length; continue; }
      buf += c;
      i++;
      continue;
    }
    if (links && (c === "h" || c === "H" || c === "m" || c === "M") && (i === 0 || /[\s(*_~]/.test(src[i - 1]))) {
      const m = BARE_URL.exec(src.slice(i, i + URL_WINDOW));
      if (m && URL_CHAR.test(src[i + m[0].length] ?? "")) {
        // The match stopped only because the window ended: the address goes on past it. Linking the window's part would
        // send a click somewhere else than the text says, so the whole run stays text, as typed.
        let end = i + m[0].length;
        while (end < src.length && URL_CHAR.test(src[end])) end++;
        buf += src.slice(i, end);
        i = end;
        continue;
      }
      if (m) {
        let url = m[0];
        while (/[.,;:!?)'*_~]$/.test(url)) url = url.slice(0, -1);
        const href = url.length > 8 ? liveHref(url) : undefined;
        if (href) { push(el("a", [url], { href })); i += url.length; continue; }
      }
    }
    if (c === "*" || c === "_" || c === "~") {
      const dbl = src[i + 1] === c;
      if (c === "~" && !dbl) { buf += c; i++; continue; }
      const delim = dbl ? c + c : c;
      const from = i + delim.length;
      // An opener is followed by a non-space; an underscore inside a word is just a character.
      const leftOk = from < src.length && !/\s/.test(src[from]) && !(c === "_" && i > 0 && /\w/.test(src[i - 1]));
      if (leftOk) {
        let j = closer(delim, from + 1);
        // A single * must not close on the first half of a ** (look on for a lone one).
        while (j >= 0 && !dbl && src[j + 1] === c) j = src.indexOf(delim, j + 2);
        if (j >= 0 && !/\s/.test(src[j - 1])) {
          const tag: MdTag = c === "~" ? "del" : dbl ? "strong" : "em";
          const inner = src.slice(from, j);
          push(el(tag, depth >= MAX_DEPTH ? [inner] : inline(inner, depth + 1, links)));
          i = j + delim.length;
          continue;
        }
      }
      buf += delim;
      i += delim.length;
      continue;
    }
    buf += c;
    i++;
  }
  if (buf) out.push(buf);
  return out;
}
