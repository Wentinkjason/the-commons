// @vitest-environment jsdom
// What: the drawing on the page (diagrams/Drawing.tsx and MarkdownView's `drawings`, DESIGN-TOOLS-SPEC D1), with the
// libraries' draw functions stood in (they need a real browser: e2e/diagrams.mjs draws for real). A refused chart and a
// too-big diagram say so above their line-numbered source and never load a library; a parse error shows the parser's
// words with its line marked in the source, never a blank box; a drawing goes into a shadow root through cleanSvg
// (a script and an onload in the markup don't arrive), named for people who can't see it; a fenced block's SHOW
// SOURCE switch; a Markdown doc names its drawings "<title> diagram", "<title> diagram 2", "<title> chart" and draws
// at most 12; outside a doc (no `drawings`) a fenced block is code under a line.
// Why: "never a blank box", and the text alternative, are D1's rules for people; this holds them without a browser.
// How to tell it works: `npm test -w apps/web`. Stale when Drawing.tsx's words or classes change.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const draws = vi.hoisted(() => ({ mermaid: vi.fn(), chart: vi.fn() }));
vi.mock("./draw-mermaid", async () => ({ drawMermaid: draws.mermaid, cleanSvg: (await import("./sanitize-svg")).cleanSvg }));
vi.mock("./draw-chart", async () => ({ drawChart: draws.chart, cleanSvg: (await import("./sanitize-svg")).cleanSvg }));

import { Drawing } from "./Drawing";
import { MarkdownView } from "../components/MarkdownView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let box: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  box?.remove();
  root = undefined;
  draws.mermaid.mockReset();
  draws.chart.mockReset();
});
function show(el: JSX.Element) {
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
  act(() => root!.render(<MemoryRouter>{el}</MemoryRouter>));
  return box;
}
const settled = (fn: () => void) => vi.waitFor(fn, { timeout: 3000, interval: 20 });

describe("a drawing that is not drawn says why, above its source", () => {
  it("a chart with data.url is refused in words, its source line-numbered, and no chart code loads", async () => {
    const src = '{\n  "data": {"url": "https://example.com/cars.json"},\n  "mark": "point"\n}';
    const el = show(<Drawing kind="chart" source={src} label="Cars chart" />);
    await settled(() => expect(el.querySelector(".drawing-words")?.textContent).toContain("asks for something from a web address (data.url)"));
    expect(el.querySelector(".drawing")?.getAttribute("data-drawing")).toBe("problem-refused");
    expect(el.querySelector(".drawing-words")?.getAttribute("role")).toBe("alert");
    const lines = [...el.querySelectorAll(".drawing-source .drawing-line")].map((l) => l.textContent?.trimEnd());
    expect(lines).toEqual(["1{", '2  "data": {"url": "https://example.com/cars.json"},', '3  "mark": "point"', "4}"]);
    expect(el.querySelector(".drawing-source")?.getAttribute("aria-label")).toBe("Cars chart: source");
    expect(draws.chart).not.toHaveBeenCalled();
    expect((el.querySelector(".drawing-host") as HTMLElement).hidden).toBe(true);
  });
  it("a diagram over the line cap is too big to draw here", async () => {
    const src = `flowchart TD\n${Array.from({ length: 500 }, (_, i) => `n${i}`).join("\n")}`;
    const el = show(<Drawing kind="mermaid" source={src} label="Big diagram" />);
    await settled(() => expect(el.querySelector(".drawing-words")?.textContent).toBe("Too big to draw here: 501 lines (a diagram draws up to 500). Its source is below."));
    expect(el.querySelector(".drawing-problem.why-too-big")).not.toBeNull();
    expect(el.querySelectorAll(".drawing-line")).toHaveLength(300);
    expect(el.textContent).toContain("201 more lines are not shown here.");
    expect(draws.mermaid).not.toHaveBeenCalled();
  });
  it("the parse-error path: the parser's words and its line marked in the source", async () => {
    draws.mermaid.mockResolvedValue({ ok: false, why: "error", line: 2, words: "Parse error on line 2:\n...TD  A-->\n-----------------^\nExpecting 'AMP', got 'EOF'" });
    const el = show(<Drawing kind="mermaid" source={"flowchart TD\n  A-->"} label="Flow diagram" />);
    await settled(() => expect(el.querySelector("pre.drawing-words")?.textContent).toContain("Parse error on line 2:"));
    expect(draws.mermaid).toHaveBeenCalledWith("flowchart TD\n  A-->");
    expect(el.querySelector(".drawing-line.bad")?.textContent?.trimEnd()).toBe("2  A-->");
    expect(el.querySelectorAll(".drawing-line.bad")).toHaveLength(1);
    // A bad chart's JSON: the same, found before any chart code loads.
    act(() => root!.render(<MemoryRouter><Drawing kind="chart" source={'{\n "mark": "bar",\n "data": {"values": [1,]}\n}'} label="C chart" /></MemoryRouter>));
    await settled(() => expect(el.querySelector(".drawing-line.bad")?.textContent?.trimEnd()).toBe('3 "data": {"values": [1,]}'));
    expect(el.querySelector(".drawing-words")?.textContent).toBe("This chart's text is not JSON, so it can't be drawn: Unexpected token ']' (line 3, column 24).");
    expect(draws.chart).not.toHaveBeenCalled();
  });
  it("a drawing that comes out with no svg says so, not a blank box", async () => {
    draws.chart.mockResolvedValue({ ok: true, svg: "<div>nothing</div>" });
    const el = show(<Drawing kind="chart" source={'{"data":{"values":[]},"mark":"bar"}'} label="Empty chart" />);
    await settled(() => expect(el.querySelector(".drawing-words")?.textContent).toBe("This drawing came out empty."));
  });
});

describe("a drawn drawing", () => {
  it("goes into a shadow root through cleanSvg, named by its label; 'Drawing the chart…' until then", async () => {
    let answer!: (a: unknown) => void;
    draws.chart.mockReturnValue(new Promise((r) => { answer = r; }));
    const el = show(<Drawing kind="chart" source={'{"data":{"values":[{"a":1}]},"mark":"bar"}'} label="Sales chart" />);
    expect(el.querySelector(".drawing-wait")?.textContent).toBe("Drawing the chart…");
    expect(el.querySelector(".drawing-wait")?.getAttribute("role")).toBe("status");
    await settled(() => expect(draws.chart).toHaveBeenCalledTimes(1));
    await act(async () => answer({ ok: true, svg: '<svg viewBox="0 0 10 10" onload="alert(1)"><script>alert(1)</script><rect width="5" height="5" fill="#f2a541"/><a href="https://x.example"><text>Bar</text></a></svg>' }));
    const host = el.querySelector(".drawing-host") as HTMLElement;
    await settled(() => expect(host.shadowRoot?.querySelector("svg rect")).toBeTruthy());
    expect(host.hidden).toBe(false);
    expect(host.getAttribute("role")).toBe("img");
    expect(host.getAttribute("aria-label")).toBe("Sales chart");
    const svg = host.shadowRoot!.querySelector("svg")!;
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    // Shrunk to fit, never below 0.55 of its own width (its viewBox is 10 wide: 5.5, rounded): past that it scrolls
    // inside its frame.
    expect(svg.style.minWidth).toBe("6px");
    expect(svg.hasAttribute("onload")).toBe(false);
    expect(host.shadowRoot!.querySelector("script, a")).toBeNull();
    expect(svg.textContent).toBe("Bar");
    expect(el.querySelector(".drawing-wait")).toBeNull();
    expect(el.querySelector(".drawing")?.getAttribute("data-drawing")).toBe("drawn");
  });
  it("a fenced block's switch shows the source and back, by keyboard-reachable button", async () => {
    draws.mermaid.mockResolvedValue({ ok: true, svg: "<svg><text>A</text></svg>" });
    const el = show(<Drawing kind="mermaid" source={"flowchart TD\n  A-->B"} label="Plan diagram" sourceSwitch />);
    await settled(() => expect(el.querySelector(".drawing-host")?.shadowRoot?.querySelector("text")).toBeTruthy());
    const btn = el.querySelector("button.drawing-switch") as HTMLButtonElement;
    expect(btn.textContent).toBe("SHOW SOURCE");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    act(() => btn.click());
    expect(btn.textContent).toBe("SHOW DRAWING");
    expect(el.querySelector(".drawing-source")?.textContent).toContain("A-->B");
    expect((el.querySelector(".drawing-host") as HTMLElement).hidden).toBe(true);
    act(() => btn.click());
    expect((el.querySelector(".drawing-host") as HTMLElement).hidden).toBe(false);
  });
});

describe("fenced diagrams in a Markdown doc's preview", () => {
  const fence = (lang: string, body: string) => `\`\`\`${lang}\n${body}\n\`\`\``;
  it("are drawn and named for the doc; at most 12; without `drawings` they are code under a line", async () => {
    draws.mermaid.mockResolvedValue({ ok: true, svg: "<svg><text>M</text></svg>" });
    draws.chart.mockResolvedValue({ ok: true, svg: "<svg><text>C</text></svg>" });
    // Texts no other test draws (Drawing.tsx keeps recent answers by kind and text).
    const text = [
      "# Plan", fence("mermaid", "flowchart LR\n  Plan-->Ship"), "Some words.", fence("vega-lite", '{"data":{"values":[{"x":1}]},"mark":"point"}'),
      fence("mermaid", "sequenceDiagram\n  A->>B: hi"),
    ].join("\n\n");
    const el = show(<MarkdownView className="md" text={text} drawings={{ title: "Launch plan" }} />);
    await settled(() => expect(el.querySelectorAll(".drawing[data-drawing='drawn']")).toHaveLength(3));
    expect([...el.querySelectorAll(".drawing-host")].map((h) => h.getAttribute("aria-label"))).toEqual(["Launch plan diagram", "Launch plan chart", "Launch plan diagram 2"]);
    expect(el.querySelector("h1")?.textContent).toBe("Plan");
    expect(el.querySelector(".md-note")).toBeNull();

    const many = Array.from({ length: 13 }, (_, i) => fence("mermaid", `flowchart TD\n  A${i}-->B`)).join("\n\n");
    act(() => root!.render(<MemoryRouter><MarkdownView className="md" text={many} drawings={{ title: "Many" }} /></MemoryRouter>));
    expect(el.querySelectorAll(".drawing")).toHaveLength(12);
    expect(el.querySelector(".md-note")?.textContent).toBe("Only the first 12 diagrams and charts in a document are drawn; this one shows as its source.");
    expect(el.querySelector("pre code.lang-mermaid")?.textContent).toBe("flowchart TD\n  A12-->B");

    act(() => root!.render(<MemoryRouter><MarkdownView className="md" text={fence("vega-lite", "{}")} /></MemoryRouter>));
    expect(el.querySelector(".drawing")).toBeNull();
    expect(el.querySelector(".md-note")?.textContent).toBe("A chart's source (Vega-Lite; charts draw in a room's documents).");
    expect(el.querySelector("pre code.lang-vega-lite")?.textContent).toBe("{}");
  });
});
