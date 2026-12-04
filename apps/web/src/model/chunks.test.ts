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
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { build } from "vite";

const webDir = fileURLToPath(new URL("../..", import.meta.url));
const out = mkdtempSync(join(tmpdir(), "commons-chunks-"));
afterAll(() => { try { rmSync(out, { recursive: true, force: true }); } catch { /* a reader may hold a file briefly */ } });

const THREE_MARKS = ["isWebGLRenderer", "isMeshStandardMaterial", "isBufferGeometry"];
const FORBIDDEN = ["eval(", "new Function", "WebAssembly"];

interface ManifestEntry { file: string; imports?: string[]; dynamicImports?: string[]; isEntry?: boolean; src?: string }

describe("the model viewer's chunks (MODEL-DOCS-SPEC CAD1d scan test)", () => {
  it("no three in the main chunk or its static imports, none in the model page's chunk, and no eval, new Function or WebAssembly in three's", async () => {
    // vitest runs with NODE_ENV=test, which would bundle React's development build; build as `npm run build` does.
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await build({ root: webDir, mode: "production", logLevel: "silent", build: { outDir: out, emptyOutDir: true, manifest: true } });
    } finally {
      process.env.NODE_ENV = env;
    }
    const manifest = JSON.parse(readFileSync(join(out, ".vite", "manifest.json"), "utf8")) as Record<string, ManifestEntry>;
    const read = (file: string) => readFileSync(join(out, file), "utf8");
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

    const size = (f: string) => { const b = readFileSync(join(out, f)); return `${b.length} bytes, ${gzipSync(b, { level: 9 }).length} gzip -9`; };
    console.log(`chunks: main ${entry.file} ${size(entry.file)}; model page ${page![1].file} ${size(page![1].file)}; games ${games![1].file} ${size(games![1].file)}; board3d ${board![1].file} ${size(board![1].file)}; three ${threeChunks.map((f) => `${f} ${size(f)}`).join("; ")}`);
  }, 180_000);
});
