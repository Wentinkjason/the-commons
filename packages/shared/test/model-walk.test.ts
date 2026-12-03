// MODEL-DOCS-SPEC CAD1b: the binary STL walker over the corpus in model-corpus.ts and fixtures/model/.
// The same corpus runs through the web's build in apps/web/src/model/model-walk.test.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MODEL_3MF_STEP_LATER, MODEL_ASCII_STL, MODEL_GLB_LATER, MODEL_NOT_STL, MODEL_STL_EMPTY, MODEL_STL_HEADER,
  MODEL_STL_NOT_FINITE, MODEL_STL_TOO_FAR, MODEL_STL_TOO_MANY, sniffModel, walkStl,
} from "../src/index.js";
import { buildCorpus, makeStl, torusStl, type Refusal } from "./model-corpus.js";

const SENTENCE: Record<Refusal, string> = {
  glb: MODEL_GLB_LATER, ascii: MODEL_ASCII_STL, "3mfstep": MODEL_3MF_STEP_LATER, notStl: MODEL_NOT_STL,
  empty: MODEL_STL_EMPTY, notFinite: MODEL_STL_NOT_FINITE, tooFar: MODEL_STL_TOO_FAR, tooMany: MODEL_STL_TOO_MANY,
};

const bracket = new Uint8Array(readFileSync(new URL("./fixtures/model/bracket_t0.1.stl", import.meta.url)));
const enc = (s: string) => new TextEncoder().encode(s);

function indexOf(hay: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** The unit normal of triangle t from its vertices, as float32 (what the walker writes). */
function expectedNormal(b: Uint8Array, t: number): number[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const v = Array.from({ length: 9 }, (_, k) => dv.getFloat32(84 + 50 * t + 12 + 4 * k, true));
  const a = [v[3] - v[0], v[4] - v[1], v[5] - v[2]], c = [v[6] - v[0], v[7] - v[1], v[8] - v[2]];
  const n = [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
  const len = Math.hypot(n[0], n[1], n[2]);
  return len > 0 ? n.map((x) => Math.fround(x / len)) : [0, 0, 0];
}

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("sniffModel", () => {
  it("names each kind in the spec's order", () => {
    expect(sniffModel(bracket)).toEqual({ ok: true, kind: "stl", triangles: 3840 });
    expect(sniffModel(enc("glTF...."))).toMatchObject({ ok: false, kind: "glb", error: MODEL_GLB_LATER });
    expect(sniffModel(enc("solid x\nendsolid x\n"))).toMatchObject({ kind: "stl-ascii", error: MODEL_ASCII_STL });
    expect(sniffModel(new Uint8Array([0x50, 0x4b, 3, 4, 0]))).toMatchObject({ kind: "3mf", error: MODEL_3MF_STEP_LATER });
    expect(sniffModel(enc("ISO-10303-21;\n"))).toMatchObject({ kind: "step", error: MODEL_3MF_STEP_LATER });
    expect(sniffModel(enc("hello"))).toMatchObject({ kind: "unknown", error: MODEL_NOT_STL });
  });
  it("checks the binary length rule before the solid text test", () => {
    const b = makeStl([[0, 0, 0, 1, 0, 0, 0, 1, 0]], { header: "solid looks like text" });
    expect(sniffModel(b)).toEqual({ ok: true, kind: "stl", triangles: 1 });
  });
});

describe("walkStl over the corpus", () => {
  for (const c of buildCorpus(bracket)) {
    it(c.refuse ? `refuses ${c.name}` : `accepts ${c.name}`, () => {
      const r = walkStl(c.bytes);
      if (c.refuse) {
        expect(r).toEqual({ ok: false, error: SENTENCE[c.refuse] });
      } else {
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.triangles).toBe(c.triangles);
        expect(r.bytes.length).toBe(c.bytes.length);
        expect(r.parts).toEqual([]);
      }
    });
  }
});

describe("walkStl facts", () => {
  it("the bracket's facts equal the file CadQuery wrote (3,840 triangles; 60 x 40 x 34 mm)", () => {
    // The spec says 3,841 and 60 x 40 x 32. The committed file holds 3,840 triangles (192,084 = 84 + 50 x 3,840), and
    // mk.py's bracket runs z -2 to 32 (a 4 mm plate centred on z=0 under a 30 mm upright), so the box is 34 mm tall.
    // 3,841 is likely mk.py's shape.tessellate() count, not the exporter's.
    const r = walkStl(bracket);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.triangles).toBe(3840);
    expect(r.size.x).toBeCloseTo(60, 4);
    expect(r.size.y).toBeCloseTo(40, 4);
    expect(r.size.z).toBeCloseTo(34, 4);
  });

  it("reads a view into a larger buffer at its own offset", () => {
    const big = new Uint8Array(bracket.length + 7);
    big.set(bracket, 7);
    const r = walkStl(big.subarray(7));
    expect(r.ok && r.triangles).toBe(3840);
  });

  it("refuses more than 2,000,000 triangles before reading a vertex", () => {
    const n = 2_000_001;
    const b = new Uint8Array(84 + 50 * n);
    new DataView(b.buffer).setUint32(80, n, true);
    expect(walkStl(b)).toEqual({ ok: false, error: MODEL_STL_TOO_MANY });
  });

  it("never throws on something that isn't bytes", () => {
    expect(walkStl(null as unknown as Uint8Array)).toEqual({ ok: false, error: MODEL_NOT_STL });
    expect(walkStl("solid" as unknown as Uint8Array)).toEqual({ ok: false, error: MODEL_NOT_STL });
  });
});

describe("walkStl empties the hiding places", () => {
  const marker = enc("MARKER-cad1b");
  const planted = bracket.slice();
  const dv = new DataView(planted.buffer);
  const n = dv.getUint32(80, true);
  planted.fill(0, 0, 80);
  planted.set(marker, 10);
  for (let t = 0; t < n; t++) {
    const rec = 84 + 50 * t;
    planted.set(marker, rec); // the 12 normal bytes
    planted[rec + 48] = marker[t % marker.length]; // every attribute word
    planted[rec + 49] = 0xff;
  }
  const r = walkStl(planted);

  it("accepts the planted file and the marker is nowhere in the copy", () => {
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(indexOf(planted, marker)).toBeGreaterThanOrEqual(0);
    expect(indexOf(r.bytes, marker)).toBe(-1);
  });

  it("writes the fixed header, zero-padded, never starting solid", () => {
    if (!r.ok) throw new Error("walk failed");
    const want = new Uint8Array(80);
    want.set(enc(MODEL_STL_HEADER));
    expect(Array.from(r.bytes.subarray(0, 80))).toEqual(Array.from(want));
    expect(new TextDecoder().decode(r.bytes.subarray(0, 5))).not.toBe("solid");
    expect(new DataView(r.bytes.buffer).getUint32(80, true)).toBe(n);
  });

  it("zeroes every attribute word, recomputes every normal and keeps every vertex bit for bit", () => {
    if (!r.ok) throw new Error("walk failed");
    const out = new DataView(r.bytes.buffer);
    let zeroArea = 0;
    for (let t = 0; t < n; t++) {
      const rec = 84 + 50 * t;
      expect(out.getUint16(rec + 48, true)).toBe(0);
      const want = expectedNormal(planted, t);
      if (want.every((x) => x === 0)) zeroArea++;
      expect([0, 1, 2].map((k) => out.getFloat32(rec + 4 * k, true))).toEqual(want);
      for (let k = rec + 12; k < rec + 48; k++) if (r.bytes[k] !== planted[k]) throw new Error(`vertex byte ${k} changed`);
    }
    expect(zeroArea).toBe(0); // the bracket has no degenerate triangles; the corpus covers one on its own
  });

  it("gives a zero-area triangle the normal 0, 0, 0", () => {
    const w = walkStl(makeStl([[5, 5, 5, 5, 5, 5, 9, 9, 9]], { normal: [1, 0, 0], attr: 0xbeef }));
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(Array.from(w.bytes.subarray(84, 96))).toEqual(new Array(12).fill(0));
    expect(w.bytes[132]).toBe(0);
    expect(w.bytes[133]).toBe(0);
  });

  it("is a fixed point: walking the copy gives the copy back", () => {
    if (!r.ok) throw new Error("walk failed");
    const again = walkStl(r.bytes);
    expect(again.ok && Array.from(again.bytes).every((x, i) => x === r.bytes[i])).toBe(true);
  });
});

describe("walkStl under fuzz", () => {
  it("2,000 byte flips and truncations never throw, and each walk takes under 50 ms", () => {
    const rand = mulberry32(0xcad1b);
    let maxMs = 0, accepted = 0;
    for (let i = 0; i < 2000; i++) {
      let b: Uint8Array;
      const mode = i % 4;
      if (mode === 0) {
        b = bracket.slice(0, Math.floor(rand() * bracket.length)); // truncation
      } else if (mode === 1) {
        b = bracket.slice();
        for (let k = 0, m = 1 + Math.floor(rand() * 16); k < m; k++) b[Math.floor(rand() * b.length)] ^= 1 << Math.floor(rand() * 8);
      } else if (mode === 2) {
        b = bracket.slice(); // flips aimed at the count field and the first records
        for (let k = 0, m = 1 + Math.floor(rand() * 4); k < m; k++) b[76 + Math.floor(rand() * 200)] = Math.floor(rand() * 256);
      } else {
        b = bracket.slice(0, 84 + 50 * Math.floor(rand() * 3840)); // whole-record truncation with the count left as is
        for (let k = 0, m = Math.floor(rand() * 4); k < m; k++) b[Math.floor(rand() * b.length)] ^= 0xff;
      }
      const t0 = performance.now();
      let r: ReturnType<typeof walkStl>;
      try {
        r = walkStl(b);
      } catch (e) {
        throw new Error(`walk ${i} threw: ${String(e)}`);
      }
      const ms = performance.now() - t0;
      if (ms > maxMs) maxMs = ms;
      expect(ms).toBeLessThan(50);
      if (r.ok) {
        accepted++;
        expect(r.bytes.length).toBe(b.length);
        expect(Number.isFinite(r.size.x + r.size.y + r.size.z)).toBe(true);
      } else {
        expect(Object.values(SENTENCE)).toContain(r.error);
      }
    }
    console.log(`model-walk fuzz: 2000 walks, ${accepted} accepted, slowest ${maxMs.toFixed(2)} ms`);
  });
});

describe("walkStl timing", () => {
  it("a knob-sized mesh (97,682 triangles, 4.88 MB) walks in under 150 ms", () => {
    // The research's 4.88 MB knob is not committed (bigger than anything in the repo); this torus is the same size
    // class. The real knob_t0.1.stl (97,638 triangles) measured 20.7 ms cold and 12.9 to 14.1 ms warm in Node 24
    // on 2026-12-03 (see the CAD1b commit).
    const b = torusStl(221);
    expect(b.length).toBe(84 + 50 * 97_682);
    const t0 = performance.now();
    const r = walkStl(b);
    const ms = performance.now() - t0;
    console.log(`model-walk timing: torus 97,682 triangles walked in ${ms.toFixed(2)} ms`);
    expect(r.ok && r.triangles).toBe(97_682);
    if (r.ok) {
      expect(r.size.x).toBeCloseTo(80, 1);
      expect(r.size.z).toBeCloseTo(20, 1);
    }
    expect(ms).toBeLessThan(150);
  });
});
