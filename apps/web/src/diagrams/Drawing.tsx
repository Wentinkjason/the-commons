// What: one drawn diagram or chart (DESIGN-TOOLS-SPEC D1): a `mermaid` or `chart` doc's DRAWING pane, or a fenced
// ```mermaid / ```vega-lite block in a Markdown doc's preview (with its own SHOW SOURCE switch). The text is checked
// first (rules.ts: refused, or too big, never loads a library); then the kind's drawing code is loaded by import()
// (draw-mermaid.ts, or draw-chart.ts and its worker), the markup it answers is rebuilt from an allowlist (cleanSvg) and
// put in this element's shadow root, so the drawing's own styles reach nothing else. One drawing at a time per kind,
// after a frame has painted "Drawing…", so the page answers meanwhile; while the text changes (typing) the last
// drawing stays and the next waits until the text has been still for `debounceMs`. A drawing that can't be drawn
// says why (the parser's error with its line, a refusal's words, "Too big to draw here") above its source, line
// numbered, the line in question marked: never a blank box. The drawing is role="img" named by `label` (the doc's
// title + "diagram" or "chart").
// Why: Jason TG 37334: agents and the boards making graphs and designs to work through a project with a person.
// How to tell it works: diagrams/drawing.test.tsx (refused, too big, parse error, drawn into a shadow root, the
// switch), e2e/diagrams.mjs (Chrome: drawings, refusals, errors, the CSP, the time cap, 390 and 1440 px).
// What makes it stale: a third kind (D3 sketches: a renderer of its own), drawings in chat or on cards (D2).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { checkChart, checkMermaid, type DrawKind, type Problem } from "./rules";
import "./Drawing.css";

type DrawAnswer = { ok: true; svg: string } | ({ ok: false } & Problem);
interface DrawModule { draw: (source: string) => Promise<DrawAnswer>; cleanSvg: (markup: string, doc?: Document) => SVGSVGElement | undefined }

const loaders: Record<DrawKind, () => Promise<DrawModule>> = {
  mermaid: () => import("./draw-mermaid").then((m) => ({ draw: m.drawMermaid, cleanSvg: m.cleanSvg })),
  chart: () => import("./draw-chart").then((m) => ({ draw: m.drawChart, cleanSvg: m.cleanSvg })),
};
const loaded: Partial<Record<DrawKind, DrawModule>> = {};
async function load(kind: DrawKind): Promise<DrawModule> {
  return (loaded[kind] ??= await loaders[kind]());
}

/** One draw at a time per kind (Mermaid lays out on the page's thread; the chart worker draws one chart at a time). */
const queues: Record<DrawKind, Promise<void>> = { mermaid: Promise.resolve(), chart: Promise.resolve() };
function enqueue(kind: DrawKind, job: () => Promise<void>) {
  queues[kind] = queues[kind].then(job).catch(() => undefined);
}
/** Let the page paint ("Drawing…") before a draw starts. */
const nextPaint = () => new Promise<void>((r) => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(r, 0));
  else setTimeout(r, 0);
});

/** Recent answers by kind and text, so a drawing shown again (the preview re-rendered) appears at once. */
const recent = new Map<string, DrawAnswer>();
const RECENT_MAX = 40;
function remember(key: string, a: DrawAnswer) {
  if (a.ok && a.svg.length > 2_000_000) return;
  recent.delete(key);
  recent.set(key, a);
  while (recent.size > RECENT_MAX) recent.delete(recent.keys().next().value as string);
}

/** Before any library: refused or too big, in words; undefined when the text may be drawn. */
export function precheck(kind: DrawKind, source: string): Problem | undefined {
  const c = kind === "mermaid" ? checkMermaid(source) : checkChart(source);
  return c.ok ? undefined : { why: c.why, words: c.words, line: c.line };
}

interface View { busy: boolean; svg?: SVGSVGElement; problem?: Problem }

const SHADOW_CSS = ":host{display:block}.frame{display:block;overflow-x:auto}.frame>svg{display:block;max-width:100%;height:auto;margin:0 auto}";
/** The smallest a drawing is shrunk to fit its box (its labels stay readable); below it, it scrolls sideways. */
const MIN_SCALE = 0.55;
const MIN_FLOOR_PX = 640;

export interface DrawingProps {
  kind: DrawKind;
  source: string;
  /** The drawing's name for people who can't see it: the doc's title + "diagram" or "chart". */
  label: string;
  /** After the first drawing, wait this long for the text to be still before drawing it again. */
  debounceMs?: number;
  /** A SHOW SOURCE / SHOW DRAWING switch on the drawing itself (a fenced block in a Markdown doc). */
  sourceSwitch?: boolean;
}

export function Drawing({ kind, source, label, debounceMs = 400, sourceSwitch }: DrawingProps) {
  const [view, setView] = useState<View>({ busy: true });
  const [showSource, setShowSource] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(source);
  latest.current = source;
  const drawnOnce = useRef(false);

  useEffect(() => {
    let live = true;
    const key = `${kind}\u0000${source}`;
    const settle = (mod: DrawModule, a: DrawAnswer) => {
      if (!a.ok) { setView({ busy: false, problem: { why: a.why, words: a.words, line: a.line } }); return; }
      const svg = mod.cleanSvg(a.svg);
      setView(svg ? { busy: false, svg } : { busy: false, problem: { why: "error", words: "This drawing came out empty." } });
    };
    const run = () => {
      drawnOnce.current = true;
      const pre = precheck(kind, source);
      if (pre) { setView({ busy: false, problem: pre }); return; }
      const hit = recent.get(key);
      const mod = loaded[kind];
      if (hit && mod) { settle(mod, hit); return; }
      setView((v) => ({ busy: true, svg: v.svg }));
      enqueue(kind, async () => {
        if (!live || latest.current !== source) return; // the text moved on while this waited
        await nextPaint();
        if (!live || latest.current !== source) return;
        let m: DrawModule;
        try { m = await load(kind); } catch {
          if (live) setView({ busy: false, problem: { why: "error", words: "The drawing code didn't load (check the connection), so this shows as its source." } });
          return;
        }
        const a = await m.draw(source);
        remember(key, a);
        if (live && latest.current === source) settle(m, a);
      });
    };
    // The first drawing at once; after that, once the text has been still for debounceMs (typing doesn't flicker
    // between half-typed errors), with the last drawing shown meanwhile.
    if (!drawnOnce.current) { run(); return () => { live = false; }; }
    setView((v) => (v.busy ? v : { ...v, busy: true }));
    const t = setTimeout(run, debounceMs);
    return () => { live = false; clearTimeout(t); };
  }, [kind, source, debounceMs]);

  // The cleaned drawing into this element's shadow root (its <style> stays inside).
  useLayoutEffect(() => {
    const el = host.current;
    if (!el || !view.svg) return;
    const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = SHADOW_CSS;
    const frame = document.createElement("div");
    frame.className = "frame";
    view.svg.setAttribute("aria-hidden", "true");
    // Shrunk to fit, but on a narrow screen never below MIN_SCALE of its own width (a wide flowchart on a phone would be
    // unreadable): past that the drawing scrolls sideways inside its frame, never the page. At most MIN_FLOOR_PX, so a
    // desktop's box (wider than that) always fits the whole drawing.
    const natural = Number(view.svg.getAttribute("viewBox")?.trim().split(/[\s,]+/)[2]) || Number(view.svg.getAttribute("width")) || 0;
    if (natural > 0) view.svg.style.minWidth = `${Math.round(Math.min(natural * MIN_SCALE, MIN_FLOOR_PX))}px`;
    frame.appendChild(view.svg);
    root.replaceChildren(style, frame);
  }, [view.svg]);

  const what = kind === "mermaid" ? "diagram" : "chart";
  const problem = view.problem;
  const sourceShown = !problem && sourceSwitch && showSource;
  return (
    <div className={`drawing drawing-${kind}`} data-drawing={problem ? `problem-${problem.why}` : view.svg ? (view.busy ? "redrawing" : "drawn") : "drawing"}>
      {sourceSwitch && !problem && (
        <div className="drawing-bar">
          <button type="button" className="btn btn-ghost pix drawing-switch" aria-pressed={showSource} onClick={() => setShowSource((s) => !s)}>
            {showSource ? "SHOW DRAWING" : "SHOW SOURCE"}
          </button>
        </div>
      )}
      {problem ? (
        <div className={`drawing-problem why-${problem.why}`}>
          {problem.why === "error"
            ? <pre className="drawing-words" role="alert">{problem.words}</pre>
            : <p className="drawing-words" role="alert">{problem.words}</p>}
          <SourceLines source={source} line={problem.line} label={`${label}: source`} />
        </div>
      ) : sourceShown ? (
        <SourceLines source={source} label={`${label}: source`} />
      ) : !view.svg ? (
        <p className="drawing-wait muted small" role="status">Drawing the {what}…</p>
      ) : view.busy ? (
        <p className="drawing-redraw muted small" role="status">Drawing the changes…</p>
      ) : null}
      <div ref={host} className="drawing-host" role="img" aria-label={label} hidden={!view.svg || !!problem || sourceShown} />
    </div>
  );
}

const SHOWN_LINES = 300;

/** The source, line numbered, the line a problem names marked (at most SHOWN_LINES lines). */
function SourceLines({ source, line: said, label }: { source: string; line?: number; label: string }) {
  const lines = source.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  // Mermaid parses its text with a line break added, so a fault at the very end is "on line N+1": the last line.
  const line = said && said > lines.length ? lines.length : said;
  const shown = line && line > SHOWN_LINES ? lines.slice(Math.max(0, line - SHOWN_LINES / 2), line + SHOWN_LINES / 2) : lines.slice(0, SHOWN_LINES);
  const first = line && line > SHOWN_LINES ? Math.max(0, line - SHOWN_LINES / 2) : 0;
  return (
    <>
      <pre className="drawing-source" aria-label={label} tabIndex={0}>
        <code>
          {shown.map((l, i) => {
            const at = first + i + 1;
            return (
              <span key={at} className={`drawing-line${at === line ? " bad" : ""}`}>
                <span className="drawing-lno" aria-hidden="true">{at}</span>{l}{"\n"}
              </span>
            );
          })}
        </code>
      </pre>
      {lines.length > shown.length && <p className="muted small">{(lines.length - shown.length).toLocaleString("en-US")} more lines are not shown here.</p>}
    </>
  );
}
