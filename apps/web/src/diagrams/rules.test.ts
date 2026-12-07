// What: DESIGN-TOOLS-SPEC D1's refusal rules and caps (diagrams/rules.ts): every way a chart could ask for a web
// address or a picture is refused with words naming where; generated data is refused; the caps say "Too big to draw
// here"; a chart that isn't JSON says the parser's complaint with its line and column (the parse-error path); a
// Mermaid diagram that loads from the web (url(), image-set(), @import, even spelled with CSS escapes, or a picture
// shape) is refused with its line; Mermaid's own errors keep their line, and its edge cap reads as "too big".
// Why: the drawing code is never loaded for text these refuse, so these are the first guard (the chart worker runs
// checkChart again; sanitize-svg.ts is the last).
// How to tell it works: `npm test -w apps/web`. Stale when rules.ts changes a rule, a cap or its words.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CHART_NESTING_MAX, CHART_ROWS_MAX, CHART_SOURCE_MAX, CHART_TIME_MS, CHART_VIEWS_MAX, DRAWINGS_PER_DOC, MERMAID_EDGES_MAX,
  MERMAID_LINES_MAX, MERMAID_SOURCE_MAX, checkChart, checkMermaid, cssUnescape, jsonErrorOffset, jsonProblem, lineCol,
  mermaidProblem,
} from "./rules";

describe("what docs/AGENTS.md tells agents about drawn diagrams and charts", () => {
  it("names every cap and rule as rules.ts has it", () => {
    const guide = readFileSync(new URL("../../../../docs/AGENTS.md", import.meta.url), "utf8").replace(/\s+/g, " ");
    const section = guide.slice(guide.indexOf("Diagrams and charts are drawn"), guide.indexOf("## Working on a model"));
    const n = (x: number) => x.toLocaleString("en-US");
    for (const words of [
      `a diagram up to ${n(MERMAID_SOURCE_MAX)} characters, ${n(MERMAID_LINES_MAX)} lines and ${MERMAID_EDGES_MAX} connections`,
      `a chart up to ${n(CHART_SOURCE_MAX)} characters, ${n(CHART_ROWS_MAX)} rows of data, ${CHART_VIEWS_MAX} views in one layer, concat or repeat list and views nested ${CHART_NESTING_MAX} deep, and ${CHART_TIME_MS / 1000} seconds of drawing`,
      `the first ${DRAWINGS_PER_DOC} in a doc`, "A chart may not contain a web address", "`data.url`", "image marks",
      "`sequence`, `graticule`, `sphere`", "CSV or TSV text", "Mermaid's strict mode", "no click callbacks", "`layout: elk` is not drawn here",
      "`url(...)`, `image-set(...)` or `@import`", "`A@{ img: ... }`", "Too big to draw here",
    ]) expect(section, words).toContain(words);
  });
});

const chart = (spec: unknown) => checkChart(JSON.stringify(spec, null, 2));
const bars = { data: { values: [{ a: "x", b: 1 }, { a: "y", b: 2 }] }, mark: "bar", encoding: { x: { field: "a", type: "nominal" }, y: { field: "b", type: "quantitative" } } };

describe("charts: what is drawn", () => {
  it("a chart with its data written in it passes, its spec handed on", () => {
    const c = chart(bars);
    expect(c.ok).toBe(true);
    if (c.ok) expect(c.spec.mark).toBe("bar");
    // The API's starter chart passes (apps/api docs/service.ts DOC_STARTERS.chart).
    expect(checkChart(`${JSON.stringify({ data: { values: [{ label: "A", value: 1 }] }, mark: "bar", encoding: { x: { field: "label", type: "nominal" }, y: { field: "value", type: "quantitative" } } }, null, 2)}\n`).ok).toBe(true);
    // A $schema address is a label, never fetched: allowed. So are layers and named datasets.
    expect(chart({ $schema: "https://vega.github.io/schema/vega-lite/v6.json", ...bars }).ok).toBe(true);
    expect(chart({ datasets: { d: [{ a: 1 }] }, data: { name: "d" }, layer: [{ mark: "bar" }, { mark: "rule" }] }).ok).toBe(true);
  });
  it("rows written as CSV or TSV text are refused in words (Vega parses them with new Function, which the CSP forbids)", () => {
    const csv = chart({ data: { values: "a,b\n1,2\n3,4", format: { type: "csv" } }, mark: "point" });
    expect(!csv.ok && csv.words).toBe('This chart\'s data is written as text (CSV or TSV) at data.values. Charts here draw data written as a JSON list of rows, like "values": [{"a": 1, "b": 2}], so it is not drawn.');
    const ds = chart({ datasets: { t: "a\tb\n1\t2" }, data: { name: "t" }, mark: "point" });
    expect(!ds.ok && ds.why).toBe("refused");
    // An axis's own `values` list is not data.
    expect(chart({ ...bars, encoding: { ...bars.encoding, y: { field: "b", type: "quantitative", axis: { values: [0, 1, 2] } } } }).ok).toBe(true);
  });
});

describe("charts: refused before drawing, with words that say so", () => {
  const refused = (spec: unknown) => {
    const c = chart(spec);
    expect(c.ok, JSON.stringify(spec)).toBe(false);
    return c.ok ? undefined : c;
  };
  it("data.url", () => {
    const c = refused({ data: { url: "https://example.com/cars.json" }, mark: "point" })!;
    expect(c.why).toBe("refused");
    expect(c.words).toBe("This chart asks for something from a web address (data.url). Charts here draw only data written in the doc itself (data.values), never a web address, so it is not drawn.");
  });
  it("any url, at any depth: a layer's data, a lookup's from.data, an image's url channel, a Vega data list, a relative or data: address", () => {
    expect(refused({ layer: [{ data: { url: "data/x.csv" }, mark: "bar" }] })!.words).toContain("(layer[0].data.url)");
    expect(refused({ data: { values: [] }, transform: [{ lookup: "id", from: { data: { url: "https://evil.example/y.json" }, key: "id" } }], mark: "bar" })!.words)
      .toContain("(transform[0].from.data.url)");
    expect(refused({ data: { values: [{ u: "x" }] }, mark: "point", encoding: { url: { field: "u" } } })!.words).toContain("(encoding.url)");
    expect(refused({ data: [{ name: "t", url: "https://evil.example/t.csv" }] })!.words).toContain("(data[0].url)");
    expect(refused({ data: { url: "data:text/csv,a%0A1" }, mark: "bar" })!.why).toBe("refused");
    expect(refused({ hconcat: [{ vconcat: [{ data: { url: "/api/v1/me" }, mark: "bar" }] }] })!.words).toContain("(hconcat[0].vconcat[0].data.url)");
  });
  it("an image mark, as a word or an object", () => {
    expect(refused({ data: { values: [] }, mark: "image" })!.words).toBe("This chart has an image mark (mark), which shows pictures from web addresses. Image marks are not drawn here.");
    expect(refused({ layer: [{ mark: { type: "image", width: 20 } }] })!.words).toContain("(layer[0].mark)");
  });
  it("data the chart makes itself (sequence, graticule, sphere)", () => {
    expect(refused({ data: { sequence: { start: 0, stop: 1e9 } }, mark: "point" })!.words).toBe("This chart makes its own data (data.sequence). Charts here draw only data written in the doc itself (data.values), so it is not drawn.");
    expect(refused({ data: { graticule: true }, mark: "geoshape" })!.why).toBe("refused");
    expect(refused({ layer: [{ data: { sphere: true }, mark: "geoshape" }] })!.words).toContain("(layer[0].data.sphere)");
    // A field or a transform named "sequence" is not a generator.
    expect(chart({ data: { values: [{ sequence: 1 }] }, mark: "bar", encoding: { x: { field: "sequence" } } }).ok).toBe(true);
  });
});

describe("charts: the caps say too big to draw here", () => {
  it(`more than ${CHART_ROWS_MAX} rows, counted across every values list and dataset`, () => {
    const rows = (k: number) => Array.from({ length: k }, (_, i) => ({ i }));
    // Compact JSON, so the character cap is not what stops them.
    const tight = (spec: unknown) => checkChart(JSON.stringify(spec));
    expect(tight({ data: { values: rows(CHART_ROWS_MAX) }, mark: "point" }).ok).toBe(true);
    const c = tight({ data: { values: rows(3000) }, layer: [{ data: { values: rows(2001) }, mark: "point" }] });
    expect(c.ok).toBe(false);
    if (!c.ok) {
      expect(c.why).toBe("too-big");
      expect(c.words).toBe("Too big to draw here: 5,001 rows of data (a chart draws up to 5,000). Its source is below.");
    }
    const ds = tight({ datasets: { a: rows(5001) }, mark: "point" });
    expect(!ds.ok && ds.why).toBe("too-big");
  });
  it(`more than ${CHART_SOURCE_MAX.toLocaleString("en-US")} characters`, () => {
    const c = checkChart(" ".repeat(CHART_SOURCE_MAX + 1));
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.words).toBe("Too big to draw here: 100,001 characters (a chart draws up to 100,000). Its source is below.");
  });
  it(`more than ${CHART_VIEWS_MAX} views in one list, a repeat of more, or views nested deeper than 4`, () => {
    const many = Array.from({ length: CHART_VIEWS_MAX + 1 }, () => ({ mark: "bar" }));
    expect(chart({ layer: many }).ok).toBe(false);
    expect(chart({ hconcat: many.slice(1) }).ok).toBe(true);
    const rep = chart({ repeat: { row: Array.from({ length: 21 }, (_, i) => `f${i}`) }, spec: { mark: "bar" } });
    expect(!rep.ok && rep.why).toBe("too-big");
    const nest = (d: number): unknown => (d === 0 ? { mark: "bar" } : { vconcat: [nest(d - 1)] });
    expect(chart(nest(4)).ok).toBe(true);
    const deep = chart(nest(5));
    expect(!deep.ok && deep.words).toContain("views nested 5 deep");
  });
  it("a deeply nested array ends quickly with no stack overflow", () => {
    const text = `{"data":{"values":${"[".repeat(20_000)}${"]".repeat(20_000)}}}`;
    const t = Date.now();
    expect(() => checkChart(text)).not.toThrow();
    expect(Date.now() - t).toBeLessThan(1500);
  });
});

describe("charts: the parse-error path (the parser's words, the line and column)", () => {
  it("bad JSON says where", () => {
    const text = '{\n  "mark": "bar",\n  "data": {"values": [1, 2,]}\n}';
    const c = checkChart(text);
    expect(c.ok).toBe(false);
    if (c.ok) return;
    expect(c.why).toBe("error");
    expect(c.line).toBe(3);
    expect(c.words).toMatch(/^This chart's text is not JSON, so it can't be drawn: .+ \(line 3, column \d+\)\.$/);
  });
  it("not an object, or empty", () => {
    const arr = checkChart("[1, 2]");
    expect(!arr.ok && arr.words).toBe("A chart is a JSON object (a Vega-Lite spec), so this can't be drawn.");
    const empty = checkChart("  \n");
    expect(!empty.ok && empty.words).toBe("This chart is empty: write a Vega-Lite spec (JSON) in its source.");
  });
  it("the line is found where V8 names no position (a trailing comma, a bad word, a missing bracket), and its quoted text is left out", () => {
    const comma = '{\n  "mark": "bar",\n  "data": {"values": [1, 2,]}\n}';
    expect(jsonErrorOffset(comma)).toBe(comma.indexOf(",]") + 1);
    const c = checkChart(comma);
    expect(!c.ok && c.words).toBe("This chart's text is not JSON, so it can't be drawn: Unexpected token ']' (line 3, column 28).");
    expect(lineCol('{"a": tru}', jsonErrorOffset('{"a": tru}')!)).toEqual({ line: 1, column: 7 });
    const open = '{\n  "a": [1,\n   2';
    expect(jsonErrorOffset(open)).toBe(open.length);
    const o = checkChart(open);
    expect(!o.ok && o.line).toBe(3);
    // Valid JSON of every shape scans clean; trailing text, a single quote and a bad escape don't.
    for (const ok of ['{"a":[1,-2.5e3,true,false,null,"x\\n\\u00e9",{}],"b":{"c":[]}}', " [ ] ", '"s"', "0"]) expect(jsonErrorOffset(ok), ok).toBeUndefined();
    expect(jsonErrorOffset('{"a":1} x')).toBe(8);
    expect(jsonErrorOffset("{'a':1}")).toBe(1);
    expect(jsonErrorOffset('{"a":"\\q"}')).toBe(6);
    for (const t of ['{"a" 1}', "[1 2]", "{,}", "[01]", '{"a":1,}']) expect(jsonErrorOffset(t), t).toBeDefined();
  });
  it("jsonProblem and lineCol count from 1", () => {
    expect(lineCol("ab\ncd\nef", 4)).toEqual({ line: 2, column: 2 });
    expect(jsonProblem("{}", new SyntaxError("Unexpected token at position 1")).words).toContain("(line 1, column 2)");
    expect(jsonProblem("{}", new SyntaxError("odd")).line).toBeUndefined();
  });
});

describe("diagrams (Mermaid)", () => {
  it("a flowchart passes", () => {
    expect(checkMermaid("flowchart TD\n  A[Start] --> B[Done]\n").ok).toBe(true);
    // A style with a colour, and a picture-free shape, pass.
    expect(checkMermaid("flowchart LR\n  A@{ shape: rounded, label: \"Go\" }\n  style A fill:#f9f,stroke:#333\n").ok).toBe(true);
  });
  it("anything that loads from the web is refused, with its line: url(), image-set(), @import, CSS escapes, a picture shape", () => {
    const cases: [string, number][] = [
      ["flowchart TD\n  A-->B\n  style A fill:url(https://evil.example/p.png)", 3],
      ["flowchart TD\n  classDef x background-image: URL( 'https://evil.example' )\n  A-->B", 2],
      ["flowchart TD\n  A-->B\n  style B fill:\\75 rl(https://evil.example/x)", 3],
      ["flowchart TD\n  A-->B\n  style B background:\\000075rl(//evil.example)", 3],
      ["%%{init: {\"themeCSS\": \"@import 'https://evil.example/x.css';\"}}%%\nflowchart TD\n  A-->B", 1],
      ["flowchart TD\n  A-->B\n  style A background:image-set('https://evil.example/a.png' 1x)", 3],
    ];
    for (const [text, line] of cases) {
      const c = checkMermaid(text);
      expect(c.ok, text).toBe(false);
      if (!c.ok) {
        expect(c.why).toBe("refused");
        expect(c.line, text).toBe(line);
        expect(c.words).toBe(`This diagram asks for something from a web address (url(...), image-set(...) or @import on line ${line}). Diagrams here never load anything from the web, so it is not drawn.`);
      }
    }
    const img = checkMermaid("flowchart TD\n  A-->B\n  B@{ shape: rect,\n    img: \"https://evil.example/cat.png\" }\n");
    expect(img.ok).toBe(false);
    if (!img.ok) expect(img.words).toBe("This diagram shows a picture from a web address (img: on line 3). Pictures from the web are not drawn here, so it is not drawn.");
    // Review M-12 (2026-12-06): the data block is YAML, so a quoted or escaped key is the same key.
    for (const block of [
      `A@{ "img": "https://evil.example/p.png" }`, `A@{ 'img': "https://evil.example/p.png" }`, `A@{ "i\\x6dg": "https://e.example/p.png" }`,
      `A@{ "\\u0069mg": "https://e.example/p.png" }`, `A@{ shape: rect, "IMG" : x }`,
    ]) {
      expect(checkMermaid(`flowchart TD\n  ${block}\n`).ok, block).toBe(false);
    }
  });
  it("cssUnescape undoes hex and character escapes", () => {
    expect(cssUnescape("\\75 rl(")).toBe("url(");
    expect(cssUnescape("\\000055RL(")).toBe("URL(");
    expect(cssUnescape("u\\rl(")).toBe("url(");
  });
  it(`the caps: ${MERMAID_SOURCE_MAX.toLocaleString("en-US")} characters, ${MERMAID_LINES_MAX.toLocaleString("en-US")} lines; an empty one says what to write`, () => {
    const long = checkMermaid(`flowchart TD\n%% ${"x".repeat(MERMAID_SOURCE_MAX)}`);
    expect(!long.ok && long.why).toBe("too-big");
    expect(!long.ok && long.words).toMatch(/^Too big to draw here: 20,016 characters \(a diagram draws up to 20,000\)\. Its source is below\.$/);
    const lines = checkMermaid(`flowchart TD\n${Array.from({ length: MERMAID_LINES_MAX }, (_, i) => `n${i}`).join("\n")}`);
    expect(!lines.ok && lines.words).toBe("Too big to draw here: 501 lines (a diagram draws up to 500). Its source is below.");
    const empty = checkMermaid("\n  \n");
    expect(!empty.ok && empty.why).toBe("error");
  });
  it("Mermaid's own errors: the parser's words and line kept; the edge cap is too big", () => {
    const p = mermaidProblem(new Error("Parse error on line 2:\n...TD  A-->\n-----------------^\nExpecting 'AMP', 'COLON', got 'EOF'"));
    expect(p).toEqual({ why: "error", line: 2, words: "Parse error on line 2:\n...TD  A-->\n-----------------^\nExpecting 'AMP', 'COLON', got 'EOF'" });
    const e = mermaidProblem(new Error("Edge limit exceeded. 201 edges found, but the limit is 200.\n\nInitialize mermaid with maxEdges set to a higher number to allow more edges."));
    expect(e).toEqual({ why: "too-big", words: "Too big to draw here: more than 200 connections (a diagram draws up to 200). Its source is below." });
    expect(mermaidProblem({ str: "Lexical error on line 4. Unrecognized text." }).line).toBe(4);
    expect(mermaidProblem("No diagram type detected matching given configuration for text: hello").words).toContain("No diagram type detected");
  });
});
