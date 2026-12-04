// What: the model page's walk-before-draw and width rules (model/rules.ts): CAD1b's bracket fixture prepares to the
// walker's rebuilt copy, and each refusal reads `This build couldn't be drawn: <the walker's sentence>`; the phone tab
// rule at the five checked widths; the WebGL 2 probe says no where a canvas has no context.
// Why: MODEL-DOCS-SPEC CAD1d's unit list ("a walker refusal shows the sentence", "the phone tab rule"); rule 5.
// How to tell it works: `npm test -w apps/web`. What makes it stale: CAD11 (GLB views), a new width rule.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MODEL_ASCII_STL, MODEL_GLB_LATER, MODEL_NOT_STL, MODEL_STL_HEADER, MODEL_STL_NOT_FINITE } from "@commons/shared";
import { MODEL_TABS, TAB_WORDS, cantDraw, layoutFor, prepareForDraw, webgl2Available } from "./rules";

const bracket = new Uint8Array(readFileSync(new URL("../../../../packages/shared/test/fixtures/model/bracket_t0.1.stl", import.meta.url)));

describe("prepareForDraw: the walker runs before any loader", () => {
  it("the bracket prepares to the rebuilt copy (fixed header) with its facts", () => {
    const p = prepareForDraw(bracket.buffer.slice(bracket.byteOffset, bracket.byteOffset + bracket.byteLength));
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.triangles).toBe(3840);
    expect(new TextDecoder().decode(p.bytes.slice(0, MODEL_STL_HEADER.length))).toBe(MODEL_STL_HEADER);
    expect(p.bytes.length).toBe(bracket.length);
  });

  it("a refusal is the walker's sentence after `This build couldn't be drawn:`", () => {
    const ascii = new TextEncoder().encode("solid x\nfacet normal 0 0 0\nendsolid x\n");
    const glb = new Uint8Array(84); glb.set(new TextEncoder().encode("glTF"), 0);
    const nan = bracket.slice(); new DataView(nan.buffer).setFloat32(84 + 12, NaN, true);
    expect(prepareForDraw(ascii)).toEqual({ ok: false, sentence: cantDraw(MODEL_ASCII_STL) });
    expect(prepareForDraw(glb)).toEqual({ ok: false, sentence: cantDraw(MODEL_GLB_LATER) });
    expect(prepareForDraw(nan)).toEqual({ ok: false, sentence: `This build couldn't be drawn: ${MODEL_STL_NOT_FINITE}` });
    expect(prepareForDraw(new Uint8Array([1, 2, 3]))).toEqual({ ok: false, sentence: cantDraw(MODEL_NOT_STL) });
  });
});

describe("layoutFor: the width rule", () => {
  it("tabs at 344 and 390, stacked at 768, side by side at 1024 and 1440", () => {
    expect([344, 390, 768, 1024, 1440].map(layoutFor)).toEqual(["tabs", "tabs", "stacked", "side", "side"]);
    expect(layoutFor(599)).toBe("tabs");
    expect(layoutFor(600)).toBe("stacked");
    expect(layoutFor(1023)).toBe("stacked");
    expect(MODEL_TABS.map((t) => TAB_WORDS[t])).toEqual(["VIEW", "STEPS", "SOURCE", "FILES"]);
  });
});

describe("webgl2Available", () => {
  it("is false when the canvas gives no WebGL 2 context, or throws", () => {
    const fake = (ctx: unknown) => ({ createElement: () => ({ getContext: () => ctx }) }) as unknown as Document;
    expect(webgl2Available(fake(null))).toBe(false);
    expect(webgl2Available({ createElement: () => { throw new Error("no"); } } as unknown as Document)).toBe(false);
    expect(webgl2Available(fake({ getExtension: () => ({ loseContext() {} }) }))).toBe(true);
  });
});
