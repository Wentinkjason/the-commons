// What: the rules a diagram (Mermaid) or a chart (Vega-Lite) must pass before anything is drawn (DESIGN-TOOLS-SPEC
// D1), and the caps. Pure functions, no library: they run in the page before the drawing code is even loaded, and the
// chart's run again inside the chart worker (diagrams/chart-worker.ts) before every draw.
//   Charts: the text must be JSON, an object, and draw only data written in it: any `url` key at any depth (data.url, a
//   lookup's from.data.url, an image's url channel, a Vega data source), data a chart generates itself (sequence,
//   graticule, sphere) and every image mark are refused with words that say so. Every way Vega loads something goes
//   through a `url`, so refusing them refuses every loader call too (the worker's loader also refuses everything).
//   Rows written as CSV or TSV text are refused too: Vega reads them with d3-dsv, which builds a function from text
//   (new Function), and the site's CSP has no 'unsafe-eval' (JSON rows draw).
//   Diagrams: nothing in the text may ask for something from a web address: url(...), image-set(...) or @import in a
//   style (CSS escapes undone first, so `\75rl(` is url( too), or a picture shape (`A@{ img: ... }`).
// The caps, written down (D1 brief item 5): a diagram draws up to 20,000 characters (the API's MERMAID_TEXT_MAX), 500
// lines and 200 connections (Mermaid's maxEdges, set lower than its 500); a chart up to 100,000 characters, 5,000 rows
// of data, 20 views in one layer / concat / repeat list and views nested 4 deep, and 8 seconds of drawing (then the
// worker is stopped); a Markdown doc draws its first 12 fenced diagrams and charts. Over a cap: "Too big to draw
// here", with the source. Why the diagram caps are these: Mermaid lays out on the page's thread in one long task,
// measured 2026-12-05 in headless Chrome on the build box (production build) at about 0.8 s for 200 connections and 0.9 s for 500 lone
// boxes, 1.9 s for 1,000 boxes and 4 s for 400 tangled connections; the caps keep the worst pause near a second on a
// quiet machine (2.1 s once while other browser checks ran; e2e/diagrams.mjs fails past 2.5 s).
// Why: Jason TG 37334, "agents and the boards can create graphs and designs"; the doc kinds existed and showed as text.
// Drawing what any member or agent writes must never fetch from another server or run anything.
// How to tell it works: diagrams/rules.test.ts (each refusal, each cap, the JSON error's line and column);
// e2e/diagrams.mjs (a data.url chart shows the refusal in the browser).
// What makes it stale: a server-side check on writes (PHASE3-SPEC D7's checkChart in @commons/shared: then this moves
// there and the API refuses too); Vega or Mermaid gaining another way to load (add it here and to the tests).

export const MERMAID_SOURCE_MAX = 20_000;
export const MERMAID_LINES_MAX = 500;
export const MERMAID_EDGES_MAX = 200;
export const CHART_SOURCE_MAX = 100_000;
export const CHART_ROWS_MAX = 5_000;
export const CHART_VIEWS_MAX = 20;
export const CHART_NESTING_MAX = 4;
export const CHART_TIME_MS = 8_000;
export const DRAWINGS_PER_DOC = 12;

export type DrawKind = "mermaid" | "chart";
/** Why something is not drawn: over a cap, refused by a rule, or the library could not read it. */
export type Problem = { why: "too-big" | "refused" | "error"; words: string; line?: number };
export type ChartCheck = { ok: true; spec: Record<string, unknown> } | ({ ok: false } & Problem);
export type MermaidCheck = { ok: true } | ({ ok: false } & Problem);

const n = (x: number) => x.toLocaleString("en-US");
const tooBig = (what: string): Problem => ({ why: "too-big", words: `Too big to draw here: ${what}. Its source is below.` });

/** Line and column (from 1) of a character offset. */
export function lineCol(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, Math.max(0, Math.min(offset, text.length)));
  const line = before.split("\n").length;
  return { line, column: before.length - before.lastIndexOf("\n") };
}

/**
 * Where JSON text first goes wrong, as a character offset (undefined when it is valid JSON). A small scanner with its
 * own stack: V8's JSON.parse names a position for some mistakes ("at position 11") but not for others ("Unexpected
 * token ']', ..."), and a person fixing a chart needs the line either way.
 */
export function jsonErrorOffset(s: string): number | undefined {
  let i = 0;
  const stack: string[] = [];
  let want: "value" | "valueOrEnd" | "key" | "keyOrEnd" | "after" = "value";
  const space = () => { while (i < s.length && (s[i] === " " || s[i] === "\t" || s[i] === "\n" || s[i] === "\r")) i++; };
  /** A string from s[i] (a quote); undefined when it closes, else the offset of the fault. */
  const str = (): number | undefined => {
    i++;
    while (i < s.length) {
      const c = s[i];
      if (c === '"') { i++; return undefined; }
      if (c < " ") return i;
      if (c === "\\") {
        const e = s[i + 1];
        if (e === "u") { if (!/^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) return i; i += 6; continue; }
        if (e === undefined || !'"\\/bfnrt'.includes(e)) return i;
        i += 2;
        continue;
      }
      i++;
    }
    return i;
  };
  for (;;) {
    space();
    if (i >= s.length) return want === "after" && !stack.length ? undefined : i;
    const c = s[i];
    if (want === "after") {
      const top = stack[stack.length - 1];
      if (!top) return i; // something after the whole value
      if (c === ",") { i++; want = top === "{" ? "key" : "value"; continue; }
      if ((c === "}" && top === "{") || (c === "]" && top === "[")) { stack.pop(); i++; continue; }
      return i;
    }
    if (want === "keyOrEnd" && c === "}") { stack.pop(); i++; want = "after"; continue; }
    if (want === "valueOrEnd" && c === "]") { stack.pop(); i++; want = "after"; continue; }
    if (want === "key" || want === "keyOrEnd") {
      if (c !== '"') return i;
      const bad = str();
      if (bad !== undefined) return bad;
      space();
      if (s[i] !== ":") return i;
      i++;
      want = "value";
      continue;
    }
    // A value.
    if (c === "{") { stack.push("{"); i++; want = "keyOrEnd"; continue; }
    if (c === "[") { stack.push("["); i++; want = "valueOrEnd"; continue; }
    want = "after";
    if (c === '"') { const bad = str(); if (bad !== undefined) return bad; continue; }
    const num = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(s.slice(i, i + 400));
    if (num && num[0] !== "-") { i += num[0].length; continue; }
    const lit = ["true", "false", "null"].find((w) => s.startsWith(w, i));
    if (lit) { i += lit.length; continue; }
    return i;
  }
}

/** JSON.parse's complaint in plain words, with the line and column where the text first goes wrong. */
export function jsonProblem(text: string, err: unknown): Problem {
  const raw = err instanceof Error ? err.message : String(err);
  const msg = raw
    .replace(/,\s*(?:\.\.\.)?"[\s\S]*" is not valid JSON$/, "") // V8 quotes the text around the fault: not needed here
    .replace(/ in JSON at position \d+(?: \(line \d+ column \d+\))?/, "")
    .replace(/^JSON\.parse:\s*/, "");
  const at = jsonErrorOffset(text) ?? (/position (\d+)/.exec(raw) ? Number(/position (\d+)/.exec(raw)![1]) : undefined);
  if (at === undefined) return { why: "error", words: `This chart's text is not JSON, so it can't be drawn: ${msg}.` };
  const { line, column } = lineCol(text, at);
  return { why: "error", words: `This chart's text is not JSON, so it can't be drawn: ${msg} (line ${line}, column ${column}).`, line };
}

const GENERATORS = new Set(["sequence", "graticule", "sphere"]);
const VIEW_LISTS = new Set(["layer", "concat", "hconcat", "vconcat"]);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Count the rows an inline `values` holds: an array's length, or a CSV/TSV string's lines. */
function rowsOf(v: unknown): number {
  if (Array.isArray(v)) return v.length;
  if (typeof v === "string") return v.split("\n").filter((l) => l.trim()).length;
  return 0;
}

/** A Vega-Lite chart's text: drawable (its spec), or the reason it is not drawn. */
export function checkChart(text: string): ChartCheck {
  if (text.length > CHART_SOURCE_MAX) return { ok: false, ...tooBig(`${n(text.length)} characters (a chart draws up to ${n(CHART_SOURCE_MAX)})`) };
  if (!text.trim()) return { ok: false, why: "error", words: "This chart is empty: write a Vega-Lite spec (JSON) in its source." };
  let spec: unknown;
  try { spec = JSON.parse(text); } catch (e) { return { ok: false, ...jsonProblem(text, e) }; }
  if (!isObj(spec)) return { ok: false, why: "error", words: "A chart is a JSON object (a Vega-Lite spec), so this can't be drawn." };
  let rows = 0;
  // An explicit stack, not recursion: a deeply nested array must not overflow the page's stack.
  const stack: { v: unknown; path: string; depth: number; parentKey: string }[] = [{ v: spec, path: "", depth: 0, parentKey: "" }];
  while (stack.length) {
    const { v, path, depth, parentKey } = stack.pop()!;
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) if (v[i] && typeof v[i] === "object") stack.push({ v: v[i], path: `${path}[${i}]`, depth, parentKey });
      continue;
    }
    if (!isObj(v)) continue;
    for (const [k, x] of Object.entries(v)) {
      const at = path ? `${path}.${k}` : k;
      if (k === "url") {
        return { ok: false, why: "refused", words: `This chart asks for something from a web address (${at}). Charts here draw only data written in the doc itself (data.values), never a web address, so it is not drawn.` };
      }
      if (k === "mark" && (x === "image" || (isObj(x) && x.type === "image"))) {
        return { ok: false, why: "refused", words: `This chart has an image mark (${at}), which shows pictures from web addresses. Image marks are not drawn here.` };
      }
      if (GENERATORS.has(k) && parentKey === "data") {
        return { ok: false, why: "refused", words: `This chart makes its own data (${at}). Charts here draw only data written in the doc itself (data.values), so it is not drawn.` };
      }
      // Rows written as CSV or TSV text: Vega reads those with a parser that builds code (new Function), which the
      // site's CSP forbids, so they are refused in words rather than failing as a blank error.
      if ((k === "values" && parentKey === "data" && typeof x === "string") || (parentKey === "datasets" && typeof x === "string")) {
        return { ok: false, why: "refused", words: `This chart's data is written as text (CSV or TSV) at ${at}. Charts here draw data written as a JSON list of rows, like "values": [{"a": 1, "b": 2}], so it is not drawn.` };
      }
      if (k === "values") rows += rowsOf(x);
      if (k === "datasets" && isObj(x)) for (const d of Object.values(x)) rows += rowsOf(d);
      if (VIEW_LISTS.has(k) && Array.isArray(x) && x.length > CHART_VIEWS_MAX) {
        return { ok: false, ...tooBig(`${n(x.length)} views in ${at} (a chart draws up to ${CHART_VIEWS_MAX} in one list)`) };
      }
      if (k === "repeat") {
        const lists = Array.isArray(x) ? [x] : isObj(x) ? Object.values(x).filter(Array.isArray) : [];
        for (const l of lists) if (l.length > CHART_VIEWS_MAX) return { ok: false, ...tooBig(`${n(l.length)} repeated views in ${at} (a chart draws up to ${CHART_VIEWS_MAX})`) };
      }
      const nested = VIEW_LISTS.has(k) || k === "spec" ? depth + 1 : depth;
      if (nested > CHART_NESTING_MAX) return { ok: false, ...tooBig(`views nested ${nested} deep at ${at} (a chart draws up to ${CHART_NESTING_MAX})`) };
      if (x && typeof x === "object") stack.push({ v: x, path: at, depth: nested, parentKey: k });
    }
  }
  if (rows > CHART_ROWS_MAX) return { ok: false, ...tooBig(`${n(rows)} rows of data (a chart draws up to ${n(CHART_ROWS_MAX)})`) };
  return { ok: true, spec };
}

/** CSS escapes undone (`\75rl(` is `url(` to a browser), so the checks below see what CSS would. */
export function cssUnescape(s: string): string {
  return s.replace(/\\([0-9a-fA-F]{1,6})[ \t\n]?/g, (_, h: string) => {
    const c = Number.parseInt(h, 16);
    return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : "";
  }).replace(/\\(.)/g, "$1");
}

const WEB_STYLE = /url\s*\(|image-set\s*\(|@import/i;

/** YAML's double-quoted escapes undone (\x69, i, \U00000069), so a key spelled with them reads as itself. */
function yamlUnescape(s: string): string {
  return s.replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8}))/g, (_, a?: string, b?: string, c?: string) => {
    const code = Number.parseInt((a ?? b ?? c)!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/** A Mermaid diagram's text: drawable, or the reason it is not drawn (the parser's own errors come when drawing). */
export function checkMermaid(text: string): MermaidCheck {
  if (text.length > MERMAID_SOURCE_MAX) return { ok: false, ...tooBig(`${n(text.length)} characters (a diagram draws up to ${n(MERMAID_SOURCE_MAX)})`) };
  const lines = text.split("\n");
  if (lines.length > MERMAID_LINES_MAX) return { ok: false, ...tooBig(`${n(lines.length)} lines (a diagram draws up to ${n(MERMAID_LINES_MAX)})`) };
  if (!text.trim()) return { ok: false, why: "error", words: "This diagram is empty: write a Mermaid diagram in its source (for example: flowchart TD, then A --> B)." };
  const web = lines.findIndex((l) => WEB_STYLE.test(cssUnescape(l)));
  if (web >= 0) {
    return { ok: false, why: "refused", line: web + 1, words: `This diagram asks for something from a web address (url(...), image-set(...) or @import on line ${web + 1}). Diagrams here never load anything from the web, so it is not drawn.` };
  }
  // A shape's data block (`A@{ shape: ..., img: "https://..." }`, possibly over several lines) showing a picture.
  for (const m of text.matchAll(/@\{[^}]*\}/g)) {
    // Review M-12 (2026-12-06): the block is YAML, so `"img":`, `'img':` and an escaped `"\x69mg":` are the same key.
    const block = cssUnescape(yamlUnescape(m[0]));
    if (/\bimg\s*:/i.test(block) || /[{,]\s*["']?img["']?\s*:/i.test(block)) {
      const line = lineCol(text, m.index ?? 0).line;
      return { ok: false, why: "refused", line, words: `This diagram shows a picture from a web address (img: on line ${line}). Pictures from the web are not drawn here, so it is not drawn.` };
    }
  }
  return { ok: true };
}

/** Mermaid's error, said plainly: the edge cap as "too big", the parser's message with its line kept. */
export function mermaidProblem(err: unknown): Problem {
  const raw = (err instanceof Error ? err.message : typeof err === "string" ? err : (err as { str?: string })?.str ?? String(err)).trim();
  const edges = /Edge limit exceeded\. (\d+) edges/.exec(raw);
  if (edges) return tooBig(`more than ${n(MERMAID_EDGES_MAX)} connections (a diagram draws up to ${n(MERMAID_EDGES_MAX)})`);
  const lineM = /\bline (\d+)/i.exec(raw);
  const shown = raw.split("\n").slice(0, 8).join("\n").slice(0, 600);
  return { why: "error", words: shown || "This diagram could not be read.", line: lineM ? Number(lineM[1]) : undefined };
}
