// What: MODEL-DOCS-SPEC CAD1d's scan test. Builds the web app (vite build into a temp folder, with a manifest) and
// reads the chunks: the main entry chunk and everything it imports statically hold no three code; three's code is only
// in chunks reached by a dynamic import, and not in the model page's own chunk; and no chunk with three in it holds
// `eval(`, `new Function` or `WebAssembly`. It also prints the main chunk's size and the viewer chunk's (raw and gzip)
// so the slice's report can quote them.
// Why: the viewer must cost nothing on any page but a model page, and it must need no eval and no wasm (the site CSP
// and decision 5 say no 'wasm-unsafe-eval').
// How to tell it works: `npm test -w apps/web` (about 10 s for the build). Markers are three's own property names
// (isWebGLRenderer, isMeshStandardMaterial, isBufferGeometry), which survive minifying.
// What makes it stale: three renaming those flags; CAD11 adding GLTFLoader (still lazy, still checked here).
// SPACES-SPEC G2 (2026-12-04): also no chess.js in the main chunk (its DEFAULT_POSITION string is the marker), the GAMES
// pages in a chunk of their own with no three, and the 3D chess board (games/board3d.ts) in a chunk of its own.
// DESIGN-TOOLS-SPEC D1 (2026-12-05), its chunk proof, on the same build: no Mermaid and no Vega in the main chunk or
// anything it imports statically; Mermaid only in diagrams/draw-mermaid.ts's chunk (and the diagram chunks it loads),
// reached by import(); Vega and Vega-Lite only in the chart worker's own file; no elkjs anywhere (vite.config.ts
// aliases it away). Markers are the libraries' own error words, which survive minifying. It prints the sizes.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "vite";

const webDir = fileURLToPath(new URL("../..", import.meta.url));
const out = mkdtempSync(join(tmpdir(), "commons-chunks-"));
afterAll(() => { try { rmSync(out, { recursive: true, force: true }); } catch { /* a reader may hold a file briefly */ } });

const THREE_MARKS = ["isWebGLRenderer", "isMeshStandardMaterial", "isBufferGeometry"];
const FORBIDDEN = ["eval(", "new Function", "WebAssembly"];
const MERMAID_MARKS = ["No diagram type detected", "Maximum text size in diagram exceeded"];
const VEGA_MARKS = ["Unrecognized signal name", "Undefined data set name"];
const ELK_MARK = "org.eclipse.elk";

interface ManifestEntry { file: string; imports?: string[]; dynamicImports?: string[]; isEntry?: boolean; src?: string }

let manifest: Record<string, ManifestEntry>;
const read = (file: string) => readFileSync(join(out, file), "utf8");
const size = (f: string) => { const b = readFileSync(join(out, f)); return `${b.length} bytes, ${gzipSync(b, { level: 9 }).length} gzip -9`; };
/** The main chunk and every chunk it imports statically, transitively (manifest keys). */
function mainStatic(): Set<string> {
  const seen = new Set<string>();
  const walk = (key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    for (const k of manifest[key]?.imports ?? []) walk(k);
  };
  walk("index.html");
  return seen;
}

beforeAll(async () => {
  // vitest runs with NODE_ENV=test, which would bundle React's development build; build as `npm run build` does.
  const env = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await build({ root: webDir, mode: "production", logLevel: "silent", build: { outDir: out, emptyOutDir: true, manifest: true } });
  } finally {
    process.env.NODE_ENV = env;
  }
  manifest = JSON.parse(readFileSync(join(out, ".vite", "manifest.json"), "utf8")) as Record<string, ManifestEntry>;
}, 240_000);

describe("the model viewer's chunks (MODEL-DOCS-SPEC CAD1d scan test)", () => {
  it("no three in the main chunk or its static imports, none in the model page's chunk, and no eval, new Function or WebAssembly in three's", async () => {
    const hasThree = (file: string) => THREE_MARKS.some((m) => read(file).includes(m));

    const entry = manifest["index.html"];
    expect(entry?.isEntry).toBe(true);
    // The main chunk and every chunk it imports statically, transitively.
    const seen = new Set<string>();
    const walk = (key: string) => {
      if (seen.has(key)) return;
      seen.add(key);
      for (const k of manifest[key]?.imports ?? []) walk(k);
    };
    walk("index.html");
    for (const key of seen) expect(hasThree(manifest[key].file), `${key} (${manifest[key].file}) holds three`).toBe(false);

    const page = Object.entries(manifest).find(([k]) => k.endsWith("src/model/ModelPage.tsx"));
    expect(page, "the model page is its own chunk").toBeTruthy();
    expect(hasThree(page![1].file)).toBe(false);
    const pageStatic = new Set<string>();
    const walkFrom = (key: string) => { for (const k of manifest[key]?.imports ?? []) if (!pageStatic.has(k)) { pageStatic.add(k); walkFrom(k); } };
    walkFrom(page![0]);
    for (const key of pageStatic) expect(hasThree(manifest[key].file), `the model page imports ${key} statically, which holds three`).toBe(false);

    const threeChunks = [...new Set(Object.values(manifest).map((e) => e.file))].filter((f) => f.endsWith(".js") && hasThree(f));
    expect(threeChunks.length).toBeGreaterThan(0);
    for (const f of threeChunks) for (const bad of FORBIDDEN) expect(read(f).includes(bad), `${f} holds ${bad}`).toBe(false);

    // SPACES-SPEC G2: the GAMES pages are their own chunk (chess.js with them, never in the shell's first load), and the
    // 3D board is another, reached by import() from the board: three is in neither the main chunk nor the games page's.
    const CHESS_MARK = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"; // chess.js's DEFAULT_POSITION
    for (const key of seen) expect(read(manifest[key].file).includes(CHESS_MARK), `${key} (${manifest[key].file}) holds chess.js`).toBe(false);
    // (Rollup may key it by its chunk name: the 3D board's chunk imports the pieces from it.)
    const games = Object.entries(manifest).find(([k, v]) => k.endsWith("src/games/GamesCenter.tsx") || /(^|\/)GamesCenter-[\w-]+\.js$/.test(v.file));
    expect(games, "the games pages are their own chunk").toBeTruthy();
    expect(hasThree(games![1].file)).toBe(false);
    const gamesStatic = new Set<string>();
    const walkGames = (key: string) => { for (const k of manifest[key]?.imports ?? []) if (!gamesStatic.has(k)) { gamesStatic.add(k); walkGames(k); } };
    walkGames(games![0]);
    for (const key of gamesStatic) expect(hasThree(manifest[key].file), `the games pages import ${key} statically, which holds three`).toBe(false);
    const board = Object.entries(manifest).find(([k]) => k.endsWith("src/games/board3d.ts"));
    expect(board, "the 3D board is its own chunk").toBeTruthy();

    console.log(`chunks: main ${entry.file} ${size(entry.file)}; model page ${page![1].file} ${size(page![1].file)}; games ${games![1].file} ${size(games![1].file)}; board3d ${board![1].file} ${size(board![1].file)}; three ${threeChunks.map((f) => `${f} ${size(f)}`).join("; ")}`);
  }, 180_000);
});

describe("the diagrams' chunks (DESIGN-TOOLS-SPEC D1 chunk proof)", () => {
  it("no Mermaid or Vega in the main chunk or its static imports; Mermaid only behind import(), Vega only in the chart worker; no elkjs", () => {
    const has = (file: string, marks: string[]) => marks.some((m) => read(file).includes(m));
    const seen = mainStatic();
    for (const key of seen) {
      const f = manifest[key].file;
      expect(has(f, MERMAID_MARKS), `${key} (${f}) holds Mermaid`).toBe(false);
      expect(has(f, VEGA_MARKS), `${key} (${f}) holds Vega`).toBe(false);
    }
    // Mermaid: its own chunk, reached by import() (from Drawing.tsx), never statically from the main chunk. (Rollup
    // keys it by its chunk name: Mermaid's diagram chunks import Mermaid's core from it.)
    const mermaid = Object.entries(manifest).find(([k, v]) => k.endsWith("src/diagrams/draw-mermaid.ts") || /(^|\/)draw-mermaid-[\w-]+\.js$/.test(v.file));
    expect(mermaid, "draw-mermaid is its own chunk").toBeTruthy();
    expect(seen.has(mermaid![0])).toBe(false);
    expect(has(mermaid![1].file, MERMAID_MARKS)).toBe(true);
    expect(Object.values(manifest).some((e) => e.dynamicImports?.includes(mermaid![0]))).toBe(true);
    // Charts: draw-chart is its own small chunk with no Vega in it; Vega and Vega-Lite are in the worker's file alone.
    const chart = Object.entries(manifest).find(([k]) => k.endsWith("src/diagrams/draw-chart.ts"));
    expect(chart, "draw-chart is its own chunk").toBeTruthy();
    expect(seen.has(chart![0])).toBe(false);
    expect(has(chart![1].file, VEGA_MARKS)).toBe(false);
    const files = readdirSync(join(out, "assets")).filter((f) => f.endsWith(".js")).map((f) => `assets/${f}`);
    const vegaFiles = files.filter((f) => has(f, VEGA_MARKS));
    expect(vegaFiles).toHaveLength(1);
    expect(vegaFiles[0]).toMatch(/^assets\/chart-worker-[\w-]+\.js$/);
    expect(read(chart![1].file)).toContain(vegaFiles[0].replace("assets/", "")); // draw-chart starts that worker
    // Mermaid's markers only in chunks the main chunk doesn't load statically.
    for (const f of files.filter((x) => has(x, MERMAID_MARKS))) expect([...seen].some((k) => manifest[k].file === f), f).toBe(false);
    // elkjs (EPL-2.0 OR GPL-3.0) is not in the bundle at all.
    for (const f of files) expect(read(f).includes(ELK_MARK), `${f} holds elkjs`).toBe(false);
    const main = manifest["index.html"].file;
    const flow = files.find((f) => /\/flowDiagram-[\w-]+\.js$/.test(f));
    console.log(`D1 chunks: main ${main} ${size(main)}; draw-mermaid ${mermaid![1].file} ${size(mermaid![1].file)}; flowchart ${flow} ${flow ? size(flow) : "-"}; draw-chart ${chart![1].file} ${size(chart![1].file)}; chart worker ${vegaFiles[0]} ${size(vegaFiles[0])}`);
  });
});
