// What: the model-walk corpus (MODEL-DOCS-SPEC CAD1b), built from the bracket fixture plus generated files, with the
// answer each must get. Shared by packages/shared/test/model-walk.test.ts and apps/web/src/model/model-walk.test.ts so
// the server's build and the browser's build of @commons/shared are run over the same bytes.
// Why no imports: the web test resolves @commons/shared through its dist and this file is reached by a relative path
// from both packages, so it holds bytes and expectations only; each test maps `refuse` to its own imported sentence.
// Fixture: fixtures/model/bracket_t0.1.stl, made once outside the repo by the research's mk.py (CadQuery,
// exportStl tolerance 0.1, angularTolerance 0.1). The 4.88 MB knob is not committed (the repo's largest file is a
// 760 KB gif); `torusStl` makes a mesh of the same size class in memory instead.
// What makes it stale: a new refusal sentence or CAD11's GLB cases (add them here so both runs get them).

export type Refusal = "glb" | "ascii" | "3mfstep" | "notStl" | "empty" | "notFinite" | "tooFar" | "tooMany";
export interface CorpusCase { name: string; bytes: Uint8Array; refuse?: Refusal; triangles?: number }

const enc = (s: string) => new TextEncoder().encode(s);

/** A binary STL from triangles given as 9 numbers each; normals and attributes as given (default zero). */
export function makeStl(tris: number[][], opts: { header?: string; normal?: number[]; attr?: number } = {}): Uint8Array {
  const out = new Uint8Array(84 + 50 * tris.length);
  const dv = new DataView(out.buffer);
  if (opts.header) out.set(enc(opts.header).subarray(0, 80), 0);
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => {
    const rec = 84 + 50 * i;
    (opts.normal ?? [0, 0, 0]).forEach((f, k) => dv.setFloat32(rec + 4 * k, f, true));
    t.forEach((f, k) => dv.setFloat32(rec + 12 + 4 * k, f, true));
    dv.setUint16(rec + 48, opts.attr ?? 0, true);
  });
  return out;
}

/** A closed torus of 2 × seg × seg triangles (seg = 221 gives 97,682, about the knob's 97,638 and 4.88 MB). */
export function torusStl(seg: number, R = 30, r = 10): Uint8Array {
  const n = 2 * seg * seg;
  const out = new Uint8Array(84 + 50 * n);
  const dv = new DataView(out.buffer);
  dv.setUint32(80, n, true);
  const p = (i: number, j: number): number[] => {
    const u = (2 * Math.PI * (i % seg)) / seg, w = (2 * Math.PI * (j % seg)) / seg;
    return [(R + r * Math.cos(w)) * Math.cos(u), (R + r * Math.cos(w)) * Math.sin(u), r * Math.sin(w)];
  };
  let rec = 84;
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < seg; j++) {
      for (const tri of [[p(i, j), p(i + 1, j), p(i + 1, j + 1)], [p(i, j), p(i + 1, j + 1), p(i, j + 1)]]) {
        tri.flat().forEach((f, k) => dv.setFloat32(rec + 12 + 4 * k, f, true));
        rec += 50;
      }
    }
  }
  return out;
}

function withFloat(src: Uint8Array, offset: number, f: number): Uint8Array {
  const b = src.slice();
  new DataView(b.buffer).setFloat32(offset, f, true);
  return b;
}

export function buildCorpus(bracket: Uint8Array): CorpusCase[] {
  const n = new DataView(bracket.buffer, bracket.byteOffset, bracket.byteLength).getUint32(80, true);
  const solidHeader = bracket.slice();
  solidHeader.fill(0, 0, 80);
  solidHeader.set(enc("solid bracket exported by a tool that writes solid into binary headers"), 0);
  const countLie = bracket.slice();
  new DataView(countLie.buffer).setUint32(80, n + 1, true);
  const trailing = new Uint8Array(bracket.length + 3);
  trailing.set(bracket, 0);
  const zero = new Uint8Array(84);
  const glb = new Uint8Array(84);
  glb.set(enc("glTF"), 0);
  new DataView(glb.buffer).setUint32(4, 2, true);
  new DataView(glb.buffer).setUint32(8, 84, true);
  const ascii = enc(
    "solid part\n facet normal 0 0 1\n  outer loop\n   vertex 0 0 0\n   vertex 1 0 0\n   vertex 0 1 0\n  endloop\n endfacet\nendsolid part\n",
  );
  const zip = new Uint8Array(200);
  zip.set([0x50, 0x4b, 0x03, 0x04], 0);
  const step = enc("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('part'),'2;1');\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n");
  const one = [0, 0, 0, 10, 0, 0, 0, 10, 0];
  return [
    { name: "the CadQuery bracket (tolerance 0.1)", bytes: bracket, triangles: n },
    { name: "a binary STL whose header starts solid", bytes: solidHeader, triangles: n },
    { name: "a one-triangle binary STL", bytes: makeStl([one]), triangles: 1 },
    { name: "a zero-area triangle", bytes: makeStl([[1, 1, 1, 1, 1, 1, 1, 1, 1]]), triangles: 1 },
    { name: "a NaN in a sent normal (normals are dropped)", bytes: withFloat(bracket, 84 + 50 * 3 + 4, NaN), triangles: n },
    { name: "an ASCII STL", bytes: ascii, refuse: "ascii" },
    { name: "a GLB", bytes: glb, refuse: "glb" },
    { name: "a 3MF (zip)", bytes: zip, refuse: "3mfstep" },
    { name: "a STEP file", bytes: step, refuse: "3mfstep" },
    { name: "a NaN vertex", bytes: withFloat(bracket, 84 + 50 * 7 + 12 + 4 * 4, NaN), refuse: "notFinite" },
    { name: "an infinite vertex", bytes: withFloat(bracket, 84 + 50 * 9 + 12, -Infinity), refuse: "notFinite" },
    { name: "a 1e9 coordinate", bytes: withFloat(bracket, 84 + 50 * (n - 1) + 12 + 4 * 8, 1e9), refuse: "tooFar" },
    { name: "a count field that lies about the length", bytes: countLie, refuse: "notStl" },
    { name: "zero triangles", bytes: zero, refuse: "empty" },
    { name: "trailing bytes", bytes: trailing, refuse: "notStl" },
    { name: "an empty file", bytes: new Uint8Array(0), refuse: "notStl" },
    { name: "a short file", bytes: new Uint8Array(83), refuse: "notStl" },
  ];
}
