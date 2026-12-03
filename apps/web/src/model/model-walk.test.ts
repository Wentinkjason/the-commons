// MODEL-DOCS-SPEC CAD1b: the walker's corpus run through the web's own import of @commons/shared, so the browser build
// is shown to see what the server sees (rule 5: the browser runs the same walk before it draws). The corpus and the
// bracket fixture live with the shared package's test (packages/shared/test/model-corpus.ts, fixtures/model/).
// The spec asks for jsdom; jsdom is not installed in this repo (no new packages), so this runs in vitest's default
// environment, which is the same V8 and the same bundled module the page imports.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MODEL_3MF_STEP_LATER, MODEL_ASCII_STL, MODEL_GLB_LATER, MODEL_NOT_STL, MODEL_STL_EMPTY, MODEL_STL_NOT_FINITE,
  MODEL_STL_TOO_FAR, MODEL_STL_TOO_MANY, walkStl,
} from "@commons/shared";
import { buildCorpus, torusStl, type Refusal } from "../../../../packages/shared/test/model-corpus";

const SENTENCE: Record<Refusal, string> = {
  glb: MODEL_GLB_LATER, ascii: MODEL_ASCII_STL, "3mfstep": MODEL_3MF_STEP_LATER, notStl: MODEL_NOT_STL,
  empty: MODEL_STL_EMPTY, notFinite: MODEL_STL_NOT_FINITE, tooFar: MODEL_STL_TOO_FAR, tooMany: MODEL_STL_TOO_MANY,
};

const bracket = new Uint8Array(
  readFileSync(new URL("../../../../packages/shared/test/fixtures/model/bracket_t0.1.stl", import.meta.url)),
);

describe("the web's walkStl over the shared corpus", () => {
  for (const c of buildCorpus(bracket)) {
    it(c.refuse ? `refuses ${c.name}` : `accepts ${c.name}`, () => {
      const r = walkStl(c.bytes);
      if (c.refuse) {
        expect(r).toEqual({ ok: false, error: SENTENCE[c.refuse] });
      } else {
        expect(r.ok && r.triangles).toBe(c.triangles);
      }
    });
  }

  it("the bracket's facts match the server's run (3,840 triangles; 60 x 40 x 34 mm)", () => {
    const r = walkStl(bracket);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.triangles).toBe(3840);
    expect([r.size.x, r.size.y, r.size.z].map((v) => Math.round(v * 1000) / 1000)).toEqual([60, 40, 34]);
  });

  it("walks a knob-sized mesh in under 150 ms", () => {
    const b = torusStl(221);
    const t0 = performance.now();
    const r = walkStl(b);
    const ms = performance.now() - t0;
    console.log(`model-walk (web) timing: torus 97,682 triangles walked in ${ms.toFixed(2)} ms`);
    expect(r.ok && r.triangles).toBe(97_682);
    expect(ms).toBeLessThan(150);
  });
});
