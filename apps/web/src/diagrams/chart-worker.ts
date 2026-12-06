// What: the chart worker (DESIGN-TOOLS-SPEC D1). It takes a Vega-Lite chart's text and the site's chart config, checks
// the text again (rules.ts checkChart: inline data only, no url, no image mark, the caps), compiles it with Vega-Lite,
// parses it for Vega's expression INTERPRETER (`ast: true`, `expr: expressionInterpreter`: no eval and no new Function
// ever runs, so the site's CSP without 'unsafe-eval' holds) and runs a headless view (`renderer: "none"`) whose loader
// refuses every load. It answers SVG markup, which the page cleans (sanitize-svg.ts) before showing.
// Why: a chart is drawn off the page's thread, so a slow one never stops the page: the page stops this worker after
// CHART_TIME_MS (draw-chart.ts) and says the chart was too slow to draw here.
// How to tell it works: e2e/diagrams.mjs runs the production bundle with the site's CSP (no 'unsafe-eval') and checks
// the chart draws with no CSP report, a data.url chart is refused, and a chart that takes too long is stopped while
// the page keeps answering. Loaded by draw-chart.ts as `new Worker(new URL(...), { type: "module" })`: Vite gives it
// a chunk of its own (vite.config.ts `worker.format: "es"`).
// What makes it stale: Vega 7 or Vega-Lite 7 (their option names), a vega-embed-style tooltip or action menu wanted
// (they live in the page: not here). Typed against the DOM's lib like the rest of src (a webworker lib reference here
// would clash with it), so `self` is cast where a worker differs.
import "./worker-canvas"; // first: Vega measures text with the canvas this gives it
import interUrl from "@fontsource/inter/files/inter-latin-400-normal.woff2?url";
import { compile, type TopLevelSpec } from "vega-lite";
import { parse, View, type Loader } from "vega";
import { expressionInterpreter } from "vega-interpreter";
import { checkChart, type Problem } from "./rules";

export type ChartAsk = { id: number; source: string; config: Record<string, unknown> };
export type ChartAnswer = { id: number } & ({ ok: true; svg: string } | ({ ok: false } & Problem));

const NO_LOADS = "Charts here never load anything from a web address.";
const refuse = () => Promise.reject(new Error(NO_LOADS));
const loader = { load: refuse, sanitize: refuse, http: refuse, file: refuse, options: {}, fileAccess: false } as unknown as Loader;
const quiet = { level: () => quiet, error: () => quiet, warn: () => quiet, info: () => quiet, debug: () => quiet };

// The site's body font, for measuring labels (the page draws them in it). Best effort: without it the worker measures
// in the system's sans-serif, a little narrower.
const fonts = (self as unknown as { fonts?: FontFaceSet }).fonts;
const fontReady = typeof FontFace !== "undefined" && fonts
  ? new FontFace("Inter", `url(${interUrl})`).load().then((f) => { fonts.add(f); }, () => undefined)
  : Promise.resolve();

const say = (a: ChartAnswer) => (self as unknown as Worker).postMessage(a);
const words = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 400);

self.onmessage = async (e: MessageEvent<ChartAsk>) => {
  const { id, source, config } = e.data;
  const check = checkChart(source);
  if (!check.ok) { say({ id, ...check }); return; }
  let view: View | undefined;
  try {
    await fontReady;
    const vg = compile(check.spec as unknown as TopLevelSpec, { config, logger: quiet as never }).spec;
    view = new View(parse(vg, undefined, { ast: true }), { expr: expressionInterpreter, loader, renderer: "none", logLevel: 0 });
    await view.runAsync();
    const svg = await view.toSVG();
    say({ id, ok: true, svg });
  } catch (err) {
    const w = words(err);
    say({ id, ok: false, why: w.includes(NO_LOADS) ? "refused" : "error", words: w.includes(NO_LOADS) ? NO_LOADS : `This chart could not be drawn: ${w}` });
  } finally {
    view?.finalize();
  }
};
