// What: the page's side of the chart worker (DESIGN-TOOLS-SPEC D1): starts chart-worker.ts the first time a chart is
// drawn, sends one chart at a time with the site's chart config (theme.ts vegaConfig), and stops the worker when a draw
// runs past CHART_TIME_MS, answering "too slow to draw here" (the next chart starts a fresh worker). A worker that dies
// (out of memory, say) answers an error the same way. Loaded only by import() from Drawing.tsx, and the worker itself
// only when a chart is drawn, so Vega is in no chunk the rest of the site loads.
// Why: drawing never blocks the page: everything heavy is in the worker, and a stuck one is stopped, not waited on.
// How to tell it works: e2e/diagrams.mjs (charts draw; the too-slow chart is stopped at the cap and the page answered
// all along).
// What makes it stale: drawing two charts at once wanted (a pool of workers), the cap moving (rules.ts).
import { CHART_TIME_MS, type Problem } from "./rules";
import { sitePalette, vegaConfig } from "./theme";
import type { ChartAnswer, ChartAsk } from "./chart-worker";

export { cleanSvg } from "./sanitize-svg";

export type DrawAnswer = { ok: true; svg: string } | ({ ok: false } & Problem);

let worker: Worker | undefined;
let seq = 0;
let config: Record<string, unknown> | undefined;
const waiting = new Map<number, (a: DrawAnswer) => void>();

function stop(w: Worker, answer: DrawAnswer) {
  w.terminate();
  if (worker === w) worker = undefined;
  for (const [, done] of waiting) done(answer);
  waiting.clear();
}

function start(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./chart-worker.ts", import.meta.url), { type: "module", name: "commons-chart" });
  w.onmessage = (e: MessageEvent<ChartAnswer>) => {
    const { id, ...answer } = e.data;
    const done = waiting.get(id);
    waiting.delete(id);
    done?.(answer as DrawAnswer);
  };
  w.onerror = (e) => {
    e.preventDefault();
    stop(w, { ok: false, why: "error", words: "This chart's drawing stopped (it may have asked for too much memory). Its source is below." });
  };
  worker = w;
  return w;
}

/** A chart's text to SVG markup (not yet cleaned) in the worker, or its problem in words. */
export function drawChart(source: string): Promise<DrawAnswer> {
  const cfg = (config ??= vegaConfig(sitePalette()));
  const w = start();
  const id = ++seq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!waiting.has(id)) return;
      stop(w, { ok: false, why: "too-big", words: `Too slow to draw here: it took more than ${CHART_TIME_MS / 1000} seconds, so its drawing was stopped. Its source is below.` });
    }, CHART_TIME_MS);
    waiting.set(id, (a) => { clearTimeout(timer); resolve(a); });
    w.postMessage({ id, source, config: cfg } satisfies ChartAsk);
  });
}
