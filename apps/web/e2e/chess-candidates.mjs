// What: the pictures and numbers for the chess pieces (2026-12-05). Phase 1 drew three candidates beside the old set;
// the owner picked C, Lamplight, now THE set (games/pieces.ts). This draws, through the picture page
// (e2e/chess-lab.html + src/games/chess-lab.ts, the REAL boards):
//   --shots: for each set named (C, the set; A and B, the other candidates) a lineup of the six pieces, both colours,
//     at the default camera (the board at its biggest, cut to the pieces), the opening at 1440 x 900 and at 390 (pixel
//     ratio 2), and a Closed Ruy Lopez seven moves in. C's go to chess-lamplight-*.png, A's and B's to
//     chess-candidate-{A,B}-*.png;
//   --qk: the queen and king before and after the fix (the queen's orb plain amber, the king's cross the only lit top):
//     phase 1's chess-candidate-C-{lineup,opening-390}.png beside today's, chess-lamplight-queen-king.png;
//   --flat: the flat board at 328 px (41 px squares, the phone's) and every sprite on both colours of square at 41 px
//     and at the captured strip's 16 px, chess-lamplight-flat-41px.png;
//   --perf: the 32-piece opening's cubes and triangles, and frame times on the board's slow turn at 390 with the CPU
//     throttled 6x (each drawn frame's script time, and with the GPU waited for; median and 95th percentile), the last
//     frame's draw calls and triangles (renderer.info, shadow pass included), on Chrome's own WebGL and on SwiftShader
//     (a slow GPU, as games.mjs step 12 uses for a phone's);
//   --bundle: builds the app (production) into a temp folder and says whether any chunk holds the candidates' or the
//     picture page's code (it must not: they cost the app nothing).
// Why: the owner picks and checks pieces from pictures of the boards the site really uses; the numbers say a phone
// stays smooth.
// How: `vite` (dev server, from apps/web, on a free ephemeral port, never a protected one) serves the picture page;
// Chrome runs headless on throwaway profiles in temp folders through lib/chrome.mjs; it stops only what it started.
// Run:   node apps/web/e2e/chess-candidates.mjs                 (all of the above for C)
//        node apps/web/e2e/chess-candidates.mjs --shots --sets=A,B   (the other candidates' shots)
//        node apps/web/e2e/chess-candidates.mjs --debug --out=<dir> [--knight=<degrees>]   (big lineups to iterate)
// Output: docs/mockups/chess-lamplight-*.png (and chess-candidate-{A,B}-*.png); the numbers as JSON on the last line
// ("CHESS CANDIDATES: {...}").
// What makes it stale: ship (if C stays, this and the picture page can go), the board's sizes (390: 374 px with its
// border; 1440 x 900: 680; the cap 1100), the picture page's parameters.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { build, createServer } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const outDir = opt("out") ?? join(repo, "docs", "mockups");
const mockups = join(repo, "docs", "mockups");
mkdirSync(outDir, { recursive: true });
const PARTS = ["shots", "qk", "flat", "perf", "bundle", "debug"];
const all = !PARTS.some(flag);
const SETS = (opt("sets") ?? "C").split(",");
const NAMES = { A: "A · Tournament", B: "B · Storybook", C: "Lamplight" };
const FILE = (set) => (set === "C" ? "chess-lamplight" : `chess-candidate-${set}`);
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8831, 8080, 8790, 8792, 8796]);
const temps = [];
const browsers = [];
let server;
const log = (...a) => console.log(`[chess ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = netServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => (PROTECTED.has(port) ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

async function launch(gpu = []) {
  const dir = mkdtempSync(join(tmpdir(), "commons-chess-"));
  temps.push(dir);
  const browser = await puppeteer.launch({
    executablePath: chromePath(), headless: true, userDataDir: dir, // a throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", ...gpu],
  });
  browsers.push(browser);
  return browser;
}

async function lab(browser, base, { set, pos, side = 0, width, height, dpr = 1, motion = false, caption = "", capIn = false }) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: dpr });
  const knight = opt("knight") !== undefined ? `&knight=${opt("knight")}` : "";
  const url = `${base}/e2e/chess-lab.html?set=${set}&pos=${pos}&side=${side}&motion=${motion ? 1 : 0}&caption=${encodeURIComponent(caption)}${capIn ? "&capin=1" : ""}${knight}`;
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => window.__lab?.ready === true, { timeout: 60_000 });
  const err = await page.evaluate(() => window.__lab.error);
  if (err) throw new Error(`${set} ${pos}: ${err}`);
  return page;
}

/** The lineup's board side: games/board-size.ts BOARD_CAP (1100 with its border). */
const LINEUP_SIDE = 1096;
/** The band of the lineup board that holds its two ranks of pieces (fractions of the board, read off a full shot). */
async function lineupClip(page) {
  const r = await page.$eval(".box", (el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width }; });
  return { x: Math.round(r.x + 0.12 * r.w), y: Math.round(r.y + 0.235 * r.w), width: Math.round(0.77 * r.w), height: Math.round(0.43 * r.w) };
}

async function shots(browser, base) {
  for (const set of SETS) {
    const name = NAMES[set];
    let p = await lab(browser, base, { set, pos: "lineup", side: LINEUP_SIDE, width: LINEUP_SIDE + 20, height: LINEUP_SIDE + 20, caption: `${name}: pawn, knight, bishop, rook, queen, king (White in front)`, capIn: true });
    await p.screenshot({ path: join(outDir, `${FILE(set)}-lineup.png`), clip: await lineupClip(p) });
    await p.close();
    p = await lab(browser, base, { set, pos: "opening", side: 676, width: 1440, height: 900, caption: `${name}: the opening at 1440` });
    await p.screenshot({ path: join(outDir, `${FILE(set)}-opening-1440.png`) });
    await p.close();
    p = await lab(browser, base, { set, pos: "opening", side: 370, width: 390, height: 844, dpr: 2, caption: `${name}: opening at 390` });
    await (await p.$(".lab")).screenshot({ path: join(outDir, `${FILE(set)}-opening-390.png`) });
    await p.close();
    p = await lab(browser, base, { set, pos: "ruy", side: 676, width: 760, height: 760, caption: `${name}: Ruy Lopez, 1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6 5.O-O Be7 6.Re1 b5 7.Bb3 d6` });
    await (await p.$(".lab")).screenshot({ path: join(outDir, `${FILE(set)}-ruy.png`) });
    await p.close();
    log(`${set}: 4 shots`);
  }
}

async function flat(browser, base) {
  const p = await lab(browser, base, { set: "C", pos: "flat", width: 520, height: 900, dpr: 2, caption: "Lamplight on the flat board: 328 px, 41 px squares (the 344 px phone), then all twelve on both square colours" });
  await p.waitForSelector(".flat-board .piece-sprite");
  const sq = await p.$eval(".flat-board .fb-sq", (el) => el.getBoundingClientRect().width);
  await (await p.$(".lab")).screenshot({ path: join(outDir, "chess-lamplight-flat-41px.png") });
  await p.close();
  log(`flat: squares ${sq.toFixed(1)} px`);
  return { flatSquarePx: +sq.toFixed(1) };
}

async function sheet(browser, file, title, rows) {
  const img = (f) => `data:image/png;base64,${readFileSync(join(mockups, f)).toString("base64")}`;
  const page = await browser.newPage();
  await page.setViewport({ width: 1060, height: 800, deviceScaleFactor: 2 });
  await page.setContent(`<!doctype html><html><head><style>
    body { margin: 0; padding: 20px 24px; background: #14183a; color: #f3e9d2; font: 14px/1.35 Inter, system-ui, sans-serif; width: 1012px; }
    h1 { font-size: 20px; margin: 0 0 12px; } section { border-top: 2px solid #3b4489; padding: 12px 0 10px; }
    h2 { font-size: 17px; margin: 0 0 8px; color: #f2a541; } .pics { display: flex; gap: 18px; align-items: flex-start; }
    figure { margin: 0; } figcaption { color: #a9a6c4; font-size: 12px; margin-top: 4px; max-width: 600px; }
    img.lineup { width: 600px; display: block; } img.phone { width: 390px; display: block; }
  </style></head><body><h1>${title}</h1>${rows.map((r) => `<section><h2>${r.label}</h2><div class="pics">
      <figure><img class="lineup" src="${img(r.lineup)}"><figcaption>the six pieces at the default camera</figcaption></figure>
      <figure><img class="phone" src="${img(r.phone)}"><figcaption>the opening on a 390 px phone (actual size)</figcaption></figure>
    </div></section>`).join("")}</body></html>`, { waitUntil: "load" });
  await page.screenshot({ path: join(outDir, file), fullPage: true });
  await page.close();
  log(`${file} written`);
}

const pct = (xs, q) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1);
};

async function perf(base) {
  const out = {};
  for (const [label, gpu] of [["own GPU", []], ["SwiftShader", ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]]]) {
    const browser = await launch(gpu);
    const probe = await browser.newPage();
    await probe.goto(`${base}/e2e/chess-lab.html?set=C&pos=opening&side=100`);
    const renderer = await probe.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      return gl ? (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "webgl2") : "none";
    });
    await probe.close();
    if (renderer === "none") { out[label] = { renderer, note: "no WebGL 2" }; await browser.close(); continue; }
    out[label] = { renderer, sets: {} };
    for (const set of SETS) {
      const page = await lab(browser, base, { set, pos: "opening", side: 370, width: 390, height: 844, dpr: 2, motion: true });
      const cdp = await page.createCDPSession();
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
      await sleep(1500);
      const t0 = await page.evaluate(() => window.__lab.frames().total.length);
      await sleep(5000);
      const f = await page.evaluate(() => window.__lab.frames());
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      const total = f.total.slice(t0);
      const draw = f.draw.slice(t0);
      const geometry = await page.evaluate(() => window.__lab.geometry());
      const st = await page.evaluate(() => window.__lab.board.stats());
      out[label].sets[set] = {
        frames: total.length, fps: +(total.length / 5).toFixed(1),
        drawMedianMs: pct(draw, 0.5), drawP95Ms: pct(draw, 0.95), totalMedianMs: pct(total, 0.5), totalP95Ms: pct(total, 0.95),
        cubes: geometry.cubes, cubeTriangles: geometry.triangles, mergedTriangles: geometry.mergedTriangles,
        boardTriangles: st.triangles, drawCalls: st.drawCalls, frameTriangles: st.frameTriangles,
      };
      log(`${label} ${set}: ${JSON.stringify(out[label].sets[set])}`);
      await page.close();
    }
    await browser.close();
  }
  return out;
}

/** Build the app for production into a temp folder; any chunk holding the candidates' or the picture page's code? */
async function bundle() {
  const dir = mkdtempSync(join(tmpdir(), "commons-chess-build-"));
  temps.push(dir);
  await build({ root: webDir, configFile: join(webDir, "vite.config.ts"), logLevel: "warn", build: { outDir: dir, emptyOutDir: true } });
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) f.isDirectory() ? walk(join(d, f.name)) : files.push(join(d, f.name)); };
  walk(dir);
  const js = files.filter((f) => f.endsWith(".js"));
  const marks = { candidates: ["Storybook", "Tournament", "Staunton in voxels"], lab: ["__lab", "capin"] };
  const found = {};
  for (const [what, words] of Object.entries(marks)) {
    found[what] = js.filter((f) => { const t = readFileSync(f, "utf8"); return words.some((w) => t.includes(w)); }).map((f) => f.slice(dir.length + 1));
  }
  const set = js.filter((f) => readFileSync(f, "utf8").includes("Lamplight")).map((f) => f.slice(dir.length + 1));
  log(`bundle: ${js.length} chunks; candidates in ${found.candidates.length}, picture page in ${found.lab.length}; the set (Lamplight) in ${set.join(", ")}`);
  return { chunks: js.length, candidatesIn: found.candidates, labIn: found.lab, setIn: set };
}

let result = {};
try {
  if (all || flag("bundle")) result.bundle = await bundle();
  const port = await freePort();
  // The fonts come from the node_modules vite itself resolves from (a worktree's may be a parent folder's).
  const modules = createRequire(import.meta.url).resolve("vite/package.json").replace(/[\\/]vite[\\/]package\.json$/, "");
  server = await createServer({
    root: webDir, configFile: join(webDir, "vite.config.ts"), logLevel: "warn", clearScreen: false,
    server: { host: "127.0.0.1", port, strictPort: true, hmr: false, fs: { allow: [repo, modules] } },
  });
  await server.listen();
  const base = `http://127.0.0.1:${port}`;
  log(`picture page on ${base}/e2e/chess-lab.html`);
  if (all || flag("shots") || flag("qk") || flag("flat")) {
    const b = await launch();
    if (all || flag("shots")) await shots(b, base);
    if (all || flag("qk")) {
      if (!existsSync(join(mockups, "chess-lamplight-lineup.png"))) await shots(b, base);
      await sheet(b, "chess-lamplight-queen-king.png", "Lamplight: the queen and the king, before and after", [
        { label: "Before (phase 1): the queen's orb and the king's cross both lit", lineup: "chess-candidate-C-lineup.png", phone: "chess-candidate-C-opening-390.png" },
        { label: "After: the queen's orb plain amber; the king's cross the only lit top", lineup: "chess-lamplight-lineup.png", phone: "chess-lamplight-opening-390.png" },
      ]);
    }
    if (all || flag("flat")) result.flat = await flat(b, base);
    await b.close();
  }
  if (flag("debug")) {
    const b = await launch();
    for (const set of SETS) {
      let p = await lab(b, base, { set, pos: "lineup", side: 1300, width: 1320, height: 1360 });
      await p.screenshot({ path: join(outDir, `dbg-${set}-lineup.png`), clip: { x: 160, y: 320, width: 1000, height: 560 } });
      await p.close();
      p = await lab(b, base, { set, pos: "opening", side: 370, width: 390, height: 844, dpr: 2 });
      await (await p.$(".lab")).screenshot({ path: join(outDir, `dbg-${set}-390.png`) });
      await p.close();
    }
    await b.close();
  }
  if (all || flag("perf")) result.perf = await perf(base);
  console.log(`CHESS CANDIDATES: ${JSON.stringify(result)}`);
} catch (e) {
  console.log(`CHESS CANDIDATES FAIL: ${e?.stack ?? e}`);
  process.exitCode = 1;
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  await server?.close().catch(() => {});
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* Chrome may hold a file a moment */ } }
}
