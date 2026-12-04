// What: two small rules of the model page (MODEL-DOCS-SPEC CAD1d). prepareForDraw runs CAD1b's walker (walkStl from
// @commons/shared, the same code the API ran before storing) over a file's bytes before anything reaches three's loader,
// and words a refusal `This build couldn't be drawn: <sentence>`. layoutFor is the width rule: from 1024 px the view and
// timeline on the left with facts, STEPS, SOURCE and FILES on the right; from 600 px (768 among the checked widths) all
// of it stacked; under that (390 and 344) the tabs VIEW | STEPS | SOURCE | FILES.
// Why: rule 5 (the browser walks again before it draws, so a file the server should never have stored still draws
// nothing), and one place that names the widths the browser check walks.
// How to tell it works: model/rules.test.ts. What makes it stale: CAD11 (a GLB view: walkGlb joins prepareForDraw),
// a fifth pane.
import { sniffModel, walkStl } from "@commons/shared";

export type Prepared =
  | { ok: true; bytes: Uint8Array; triangles: number; size: { x: number; y: number; z: number } }
  | { ok: false; sentence: string };

export const cantDraw = (why: string) => `This build couldn't be drawn: ${why}`;

/** Walk the bytes as the server did; only the walker's rebuilt copy ever reaches a loader. */
export function prepareForDraw(buf: ArrayBuffer | Uint8Array): Prepared {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const sniff = sniffModel(bytes);
  if (!sniff.ok) return { ok: false, sentence: cantDraw(sniff.error) };
  const w = walkStl(bytes);
  if (!w.ok) return { ok: false, sentence: cantDraw(w.error) };
  return { ok: true, bytes: w.bytes, triangles: w.triangles, size: w.size };
}

/**
 * Can this browser start WebGL 2 (three 0.187 draws with nothing else)? Asked before the viewer's chunk is fetched, so a
 * device that can't draw 3D never downloads three; it gets `This device can't draw 3D here.` with the facts and FILES.
 */
export function webgl2Available(doc: Document = document): boolean {
  try {
    const c = doc.createElement("canvas");
    const gl = c.getContext("webgl2");
    if (!gl) return false;
    (gl as WebGL2RenderingContext).getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export type ModelLayout = "side" | "stacked" | "tabs";
export const MODEL_TABS = ["view", "steps", "source", "files"] as const;
export type ModelTab = (typeof MODEL_TABS)[number];
export const TAB_WORDS: Record<ModelTab, string> = { view: "VIEW", steps: "STEPS", source: "SOURCE", files: "FILES" };

export function layoutFor(width: number): ModelLayout {
  if (width >= 1024) return "side";
  if (width >= 600) return "stacked";
  return "tabs";
}
