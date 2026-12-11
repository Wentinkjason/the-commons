// What: browser check for the arena board's size on a computer, EXPAND and FULL SCREEN (arena/ArenaBoard.tsx,
// arena/arena-wide.ts, Arena.css), on the MOCK bundle. Not part of `npm test`.
// 1. 1280 x 800, 1440 x 900 and 1920 x 1080 (a mouse): the Sunken Library seated as the knight and STARTed; the 3D board
//    measured (its box, the canvas's drawing buffer, the arena pane, the STORY column) and shot
//    (`arena-fs-<label>-<w>.png`). FLAT measured too (the hex size the flat map drew at), then back to 3D.
// 2. EXPAND (from 1280): pressed, the STORY column is gone and the board is the table's whole width less the pane's padding,
//    drawn again at its new size (shot `arena-fs-<label>-<w>-expanded.png`); the choice survives a reload; pressed
//    again, the STORY is back at 360 px and the board its first size.
// 3. FULL SCREEN at 1440 x 900 (games.mjs step 9's way): the playing arena's pane is the full-screen element, its 3D
//    box fills the screen's height and its width less the 340 px column on the right, where the turn strip and the
//    action buttons are on screen; the canvas redrawn sharp at that size, the button pressed, EXPAND not drawn; FLAT
//    there fits its box with bigger hexes; Escape leaves (or the button, when headless Chrome keeps Escape to itself);
//    the board is its page size again. Shots `arena-fs-<label>-1440-full.png`, `-1440-full-flat.png`.
// 4. 390 x 844 touch: neither EXPAND nor FULL SCREEN is drawn; the board's box measured and shot (unchanged from before).
// With ARENA_FS_LABEL=before (a build without the two buttons) steps 2 and 3 are skipped: only the numbers and the shots.
// How: `vite build --mode mock` to a temp folder (ARENA_FS_DIST=<dir> builds there once and reuses it), `vite preview` on a free port
// (never a protected one); ONE headless Chrome at a time on a throwaway profile; it stops only what it started.
// Run:   node apps/web/e2e/arena-fullscreen.mjs           (ARENA_FS_LABEL=before|after names the shots; after by default)
// Output: apps/web/e2e/out/arena-fullscreen/*.png and numbers-<label>.json (out/ is never committed). Prints
// "ARENA FS PASS: ..." or "ARENA FS FAIL: ...".
// Why: the owner, 2026-12-09: on a computer the tabletop board looks "scaled for a phone"; he wanted it to pop out or
// expand, as the chess board's FULL SCREEN does.
// What makes it stale: the classes it reads (.arena-board, .arena3d, .arena3d-canvas, .arena-pane, .story-pane,
// .arena-tools .fs-btn, .arena-tools .wide-btn, .hexmap-box[data-hex-size]), the mock table 7KQ2M9AB, the board's hook.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(webDir, "e2e", "out", "arena-fullscreen");
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796, 8831]);
const LABEL = process.env.ARENA_FS_LABEL || "after";
const BEFORE = LABEL === "before";
const DESKTOP = [[1280, 800], [1440, 900], [1920, 1080]];
const SWIFTSHADER = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

const temps = [];
let browser;
let server;
const log = (...a) => console.log(`[arena-fs ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-arena-fs-${label}-`)); temps.push(d); return d; };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => (PROTECTED.has(port) ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

let gpu = [];
async function launch(label, viewport) {
  browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", ...gpu], defaultViewport: viewport,
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  return { page, errors };
}
async function close() { await browser?.close().catch(() => undefined); browser = undefined; }

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim().includes(t) && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

/** Seat the knight at the mock's Sunken Library and START (arena.mjs mockStart's way); 3D drawn. */
async function start(page, base) {
  await gotoReady(page, `${base}/tabletop/7KQ2M9AB`);
  await page.waitForSelector(".mock-tag");
  await showArena(page);
  await page.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Wren")), { timeout: T });
  await page.click('.hero-card[data-hero="knight"]');
  await page.type("#arena-name", "Mara");
  await clickText(page, ".arena-seat button", "TAKE A SEAT");
  await page.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Mara")), { timeout: T });
  await page.click(".arena-start button[data-start]");
  await page.waitForSelector(".hexmap .token");
  await ready3d(page);
}

/** The ARENA on screen (arena.mjs showArena's way: wait for the table's view, then press ARENA if it shows one view). */
async function showArena(page) {
  await page.waitForFunction(() => {
    const sw = document.querySelector('.table-switch button[data-view="arena"]');
    const body = document.querySelector(".arena-pane .arena-pane-body");
    return (sw && sw.getClientRects().length) || (body && body.getClientRects().length && !document.querySelector(".table-bar.is-loading"));
  }, { timeout: T });
  const sw = await page.$('.table-switch button[data-view="arena"]');
  if (sw && (await sw.boundingBox()) && (await sw.evaluate((b) => b.getAttribute("aria-pressed"))) !== "true") await sw.click();
  await page.waitForSelector(".arena-pane .arena-pane-body", { visible: true });
}

async function ready3d(page) {
  await page.waitForFunction(() => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready" && (window.__commonsArena.stats()?.frames ?? 0) > 0, { timeout: 30_000 });
}

/** Wait until the board stops drawing (no new frame for 400 ms). */
async function settled(page) {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    const f = (await page.evaluate(() => window.__commonsArena?.stats?.()?.frames)) ?? 0;
    if (f === last) return f;
    last = f;
    await sleep(400);
  }
  return last;
}

/** The board and the panes, as the page draws them now. */
const measure = (page) => page.evaluate(() => {
  const r = (sel) => { const e = document.querySelector(sel); if (!e || !e.getClientRects().length) return undefined; const b = e.getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) }; };
  const c = document.querySelector(".arena3d-canvas");
  return {
    vw: innerWidth, vh: innerHeight,
    pane: r(".arena-pane"), story: r(".story-pane"), board: r(".arena3d"), flat: r(".arena-board > .hexmap-box"),
    hex: Number(document.querySelector(".arena-board > .hexmap-box")?.dataset.hexSize) || undefined,
    canvas: c ? { w: c.width, h: c.height, cw: c.clientWidth } : undefined,
    frames: window.__commonsArena?.stats?.()?.frames,
    sideways: document.documentElement.scrollWidth > innerWidth,
  };
});

async function setView(page, mode) {
  const b = await page.waitForSelector(`.arena-tools button[data-view3d="${mode}"]`, { visible: true });
  if ((await b.evaluate((x) => x.getAttribute("aria-pressed"))) !== "true") await b.click();
  await page.waitForFunction((m) => document.querySelector(".arena-board")?.dataset.mode === m, { timeout: T }, mode);
  if (mode === "3d") await ready3d(page);
}

const shot = (page, name) => page.screenshot({ path: join(outDir, `arena-fs-${LABEL}-${name}.png`) });
const visible = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden"; }, sel);

/** EXPAND at this width: the STORY goes, the board takes the width, a reload keeps it; again, all back. */
async function expand(page, base, w, before) {
  if (!(await visible(page, ".arena-tools .wide-btn"))) throw new Error(`${w}: no EXPAND in the board's tools`);
  const f0 = await settled(page); // (the 3D board is a new one after FLAT and back: count from now)
  await page.click(".arena-tools .wide-btn");
  await page.waitForFunction(() => !document.querySelector(".story-pane")?.getClientRects().length, { timeout: T })
    .catch(() => { throw new Error(`${w}: EXPAND left the STORY column on screen`); });
  await sleep(400);
  await settled(page);
  const wide = await measure(page);
  if (wide.sideways) throw new Error(`${w} expanded: the page scrolls sideways`);
  if (!(wide.board.w > before.board.w + 300)) throw new Error(`${w} expanded: the board is ${wide.board.w} px (was ${before.board.w}; the STORY's 360 px should go to it)`);
  if (wide.pane.w < before.pane.w + before.story.w - 4) throw new Error(`${w} expanded: the arena pane is ${wide.pane.w} px (want ${before.pane.w + before.story.w})`);
  if (Math.abs(wide.canvas.w - Math.round(wide.canvas.cw * Math.min(2, await page.evaluate(() => devicePixelRatio)))) > 2) throw new Error(`${w} expanded: the canvas draws ${wide.canvas.w} px for ${wide.canvas.cw} on screen`);
  if (!(wide.frames > f0)) throw new Error(`${w} expanded: the board didn't draw again at its new size`);
  if ((await page.$eval(".arena-tools .wide-btn", (b) => b.getAttribute("aria-pressed"))) !== "true") throw new Error(`${w}: EXPAND isn't pressed while expanded`);
  await shot(page, `${w}-expanded`);
  return wide;
}

async function unexpand(page, w, before) {
  await page.click(".arena-tools .wide-btn");
  await page.waitForFunction(() => !!document.querySelector(".story-pane")?.getClientRects().length, { timeout: T });
  await sleep(400);
  await settled(page);
  const back = await measure(page);
  if (Math.abs(back.story.w - before.story.w) > 1 || Math.abs(back.board.w - before.board.w) > 2) throw new Error(`${w}: EXPAND off: STORY ${back.story.w} px, board ${back.board.w} (were ${before.story.w}, ${before.board.w})`);
  return back;
}

/** FULL SCREEN at 1440 x 900, games.mjs step 9's way. */
async function fullScreen(page) {
  const before = await measure(page);
  if (!(await visible(page, ".arena-tools .fs-btn"))) throw new Error("1440: no FULL SCREEN in the board's tools");
  const f0 = before.frames;
  await page.click(".arena-tools .fs-btn");
  // The playing pane goes full screen (the strip and the action buttons with the board), the board on its left.
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains("arena-pane-body") && !!document.fullscreenElement.querySelector(".arena-board"), { timeout: T })
    .catch((e) => { throw new Error(`FULL SCREEN: the arena's pane never went full screen (${e.message})`); });
  await sleep(700);
  await settled(page);
  const inFull = await page.evaluate(() => {
    const c = document.querySelector(".arena3d-canvas");
    const b = document.querySelector(".arena-board .arena3d").getBoundingClientRect();
    const tools = document.querySelector(".arena-board .arena-tools").getBoundingClientRect();
    const onScreen = (sel) => { const e = document.querySelector(sel); if (!e || !e.getClientRects().length) return false; const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; };
    const strip = document.querySelector(".arena-strip").getBoundingClientRect();
    return { w: b.width, h: b.height, top: b.top, bottom: b.bottom, left: b.left, right: b.right, toolsBottom: tools.bottom, vw: innerWidth, vh: innerHeight,
      cw: c.width, ccw: c.clientWidth, dpr: Math.min(devicePixelRatio, 2), wideShown: !!document.querySelector(".arena-tools .wide-btn")?.getClientRects().length,
      stripLeft: strip.left, strip: onScreen(".arena-strip"), act: onScreen(".arena-actions"),
      pressed: document.querySelector(".arena-tools .fs-btn").getAttribute("aria-pressed"), frames: window.__commonsArena.stats().frames };
  });
  const colW = 340 + 16; // the column on the right and its gap (Arena.css .arena-pane-body:fullscreen)
  if (inFull.left < 0 || inFull.right > inFull.vw - colW - 16 + 2 || inFull.w < inFull.vw - colW - 32 - 6 || inFull.top < inFull.toolsBottom - 0.5) throw new Error(`FULL SCREEN: the 3D box is ${JSON.stringify(inFull)} (want the screen's width less the ${colW} px column, under the tools)`);
  if (inFull.bottom > inFull.vh + 0.5 || inFull.vh - inFull.bottom > 24) throw new Error(`FULL SCREEN: the board's bottom is at ${Math.round(inFull.bottom)} of ${inFull.vh}`);
  if (!inFull.strip || !(inFull.stripLeft > inFull.right)) throw new Error("FULL SCREEN: the turn strip isn't on screen in the column right of the board");
  if (!inFull.act) throw new Error("FULL SCREEN: the action buttons aren't on screen");
  if (Math.abs(inFull.cw - Math.round(inFull.ccw * inFull.dpr)) > 2) throw new Error(`FULL SCREEN: the canvas draws ${inFull.cw} px for ${inFull.ccw} px on screen (not sharp)`);
  if (!(inFull.frames > f0)) throw new Error("FULL SCREEN: the board didn't draw again at its new size");
  if (inFull.pressed !== "true") throw new Error("FULL SCREEN isn't pressed while full screen");
  if (inFull.wideShown) throw new Error("FULL SCREEN: EXPAND is still drawn (it means nothing there)");
  await shot(page, "1440-full");
  // FLAT full screen: the map as big as fits the board's column, on screen.
  await setView(page, "flat");
  await sleep(400);
  const flatFull = await page.evaluate(() => {
    const box = document.querySelector(".arena-board > .hexmap-box");
    const svg = box.querySelector("svg.hexmap").getBoundingClientRect();
    return { hex: Number(box.dataset.hexSize), w: Math.round(svg.width), h: Math.round(svg.height), bottom: svg.bottom, right: svg.right, vh: innerHeight, scrolls: box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1 };
  });
  if (flatFull.bottom > flatFull.vh + 0.5 || flatFull.scrolls) throw new Error(`FULL SCREEN FLAT: the map runs past its box ${JSON.stringify(flatFull)}`);
  if (!(flatFull.hex > 26)) throw new Error(`FULL SCREEN FLAT: hexes of ${flatFull.hex} (no bigger than on the page)`);
  await shot(page, "1440-full-flat");
  await setView(page, "3d");
  await settled(page);
  await page.keyboard.press("Escape");
  let left = await page.waitForFunction(() => !document.fullscreenElement, { timeout: 3000 }).then(() => "Escape", () => undefined);
  if (!left) {
    await page.click(".arena-tools .fs-btn");
    await page.waitForFunction(() => !document.fullscreenElement, { timeout: T });
    left = "the button (Escape didn't reach headless Chrome's full-screen manager)";
  }
  await sleep(500);
  await settled(page);
  const after = await measure(page);
  if (Math.abs(after.board.w - before.board.w) > 2 || Math.abs(after.board.h - before.board.h) > 2) throw new Error(`FULL SCREEN left: the board is ${after.board.w}x${after.board.h} (was ${before.board.w}x${before.board.h})`);
  if ((await page.$eval(".arena-tools .fs-btn", (b) => b.getAttribute("aria-pressed"))) !== "false") throw new Error("FULL SCREEN still pressed after leaving");
  return `FULL SCREEN at 1440 x 900: the playing pane, a ${Math.round(inFull.w)}x${Math.round(inFull.h)} 3D board (was ${before.board.w}x${before.board.h}), canvas ${inFull.cw} px, the strip and the action buttons on screen beside it; FLAT ${flatFull.w}x${flatFull.h} at hex ${flatFull.hex}; left by ${left}, back to ${after.board.w}x${after.board.h}`;
}

/**
 * 2026-12-11 (the owner's photo of his laptop: "When the arena ended it defaulted to the phone-size summary screen
 * instead of full screen"): FULL SCREEN during a fight, then the fight ends (END THE ARENA, YES, END IT). The page must
 * leave full screen by itself, and the summary is drawn in the page, not in the full-screen grid's side column.
 * Ends the mock's arena, so it runs last in the desktop browser.
 */
async function endInFullScreen(page) {
  await page.click(".arena-tools .fs-btn");
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains("arena-pane-body"), { timeout: T })
    .catch((e) => { throw new Error(`END IN FULL SCREEN: the pane never went full screen (${e.message})`); });
  const press = async (word) => {
    const ok = await page.evaluate((w) => {
      const b = [...document.querySelectorAll(".arena-pane-body button")].find((x) => x.textContent.trim() === w);
      if (b) b.click();
      return !!b;
    }, word);
    if (!ok) throw new Error(`END IN FULL SCREEN: no ${word} button`);
  };
  await press("END THE ARENA");
  await sleep(200);
  await press("YES, END IT");
  const left = await page.waitForFunction(() => !document.fullscreenElement, { timeout: 5000 }).then(() => true, () => false);
  if (!left) throw new Error("END IN FULL SCREEN: the arena ended and the page stayed full screen (the summary squeezed into the side column)");
  await page.waitForFunction(() => document.querySelector(".arena-pane-body")?.getAttribute("data-arena") !== "playing", { timeout: T });
  await sleep(400);
  await shot(page, "1440-ended-after-full");
  return "END IN FULL SCREEN at 1440: ending the fight left full screen by itself; the summary is in the page";
}

let failed = false;
const said = [];
const numbers = {};
try {
  // ARENA_FS_DIST=<dir>: build there once and reuse it while it has an index.html (ARENA_FS_REBUILD=1 builds again).
  const dist = process.env.ARENA_FS_DIST || tmp("dist");
  if (!process.env.ARENA_FS_DIST || process.env.ARENA_FS_REBUILD || !existsSync(join(dist, "index.html"))) {
    await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  }
  const port = await freePort();
  server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  const base = `http://127.0.0.1:${port}`;

  // WebGL 2 from this Chrome by itself, else SwiftShader (games.mjs's way).
  {
    const { page } = await launch("probe", { width: 800, height: 600 });
    await page.goto(`${base}/`);
    if (!(await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2")))) gpu = SWIFTSHADER;
    await close();
  }

  // ---- 1-3: the desktop widths, one browser
  {
    const [w0, h0] = DESKTOP[1];
    const { page, errors } = await launch("desktop", { width: w0, height: h0 });
    await start(page, base);
    for (const [w, h] of DESKTOP) {
      await page.setViewport({ width: w, height: h });
      await sleep(500);
      await page.$eval(".arena-pane", (e) => { e.scrollTop = 0; });
      await settled(page);
      const m = await measure(page);
      if (m.sideways) throw new Error(`${w}: the page scrolls sideways`);
      if (!m.story) throw new Error(`${w}: the STORY column isn't beside the arena`);
      await shot(page, String(w));
      await setView(page, "flat");
      await sleep(300);
      const flat = await measure(page);
      await shot(page, `${w}-flat`);
      await setView(page, "3d");
      await settled(page);
      numbers[w] = { board: m.board, canvas: m.canvas, pane: m.pane, story: m.story, flat: flat.flat, hex: flat.hex };
      let line = `${w} x ${h}: pane ${m.pane.w} px, STORY ${m.story.w}, 3D box ${m.board.w}x${m.board.h} (canvas ${m.canvas.w}x${m.canvas.h}), FLAT map ${flat.flat?.w}x${flat.flat?.h} at hex ${flat.hex}`;
      if (!BEFORE) {
        const wide = await expand(page, base, w, m);
        numbers[w].expanded = { board: wide.board, canvas: wide.canvas, pane: wide.pane };
        await setView(page, "flat");
        await sleep(300);
        const wflat = await measure(page);
        numbers[w].expanded.flat = wflat.flat;
        numbers[w].expanded.hex = wflat.hex;
        await shot(page, `${w}-expanded-flat`);
        await setView(page, "3d");
        await settled(page);
        if (w === 1440) {
          // Remembered per browser: the page loaded again (the mock's game lives in the page, so seated and started
          // again), the arena comes up expanded with no press.
          await start(page, base);
          const stillWide = await page.waitForFunction(() => document.querySelector(".table-split")?.classList.contains("arena-wide") && !document.querySelector(".story-pane")?.getClientRects().length
            && document.querySelector(".arena-tools .wide-btn")?.getAttribute("aria-pressed") === "true", { timeout: T }).then(() => true, () => false);
          if (!stillWide) throw new Error("1440: EXPAND wasn't remembered across a reload");
          await settled(page);
        }
        await unexpand(page, w, m);
        line += `; EXPAND: pane ${wide.pane.w}, 3D box ${wide.board.w}x${wide.board.h} (canvas ${wide.canvas.w}x${wide.canvas.h}), FLAT ${wflat.flat?.w}x${wflat.flat?.h} at hex ${wflat.hex}${w === 1440 ? ", kept after a reload" : ""}; off: all back`;
      }
      log(line);
      said.push(line);
    }
    if (!BEFORE) {
      await page.setViewport({ width: 1440, height: 900 });
      await sleep(500);
      await settled(page);
      const fs = await fullScreen(page);
      log(fs);
      said.push(fs);
      await settled(page);
      const ended = await endInFullScreen(page);
      log(ended);
      said.push(ended);
    }
    if (errors.length) throw new Error(`browser errors:\n${errors.join("\n")}`);
    await close();
  }

  // ---- 4: 390 touch
  {
    const { page, errors } = await launch("phone", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await start(page, base);
    await page.$eval(".arena-pane", (e) => { e.scrollTop = 0; });
    await settled(page);
    const m = await measure(page);
    if (m.sideways) throw new Error("390: the page scrolls sideways");
    if (await visible(page, ".arena-tools .fs-btn")) throw new Error("390: FULL SCREEN is drawn on a phone");
    if (await visible(page, ".arena-tools .wide-btn")) throw new Error("390: EXPAND is drawn on a phone");
    const tools = await page.$eval(".arena-tools", (e) => Math.round(e.getBoundingClientRect().height));
    await shot(page, "390");
    numbers[390] = { board: m.board, canvas: m.canvas, pane: m.pane, tools };
    const line = `390 x 844 touch: 3D box ${m.board.w}x${m.board.h} (canvas ${m.canvas.w}x${m.canvas.h}), tool row ${tools} px tall, no EXPAND, no FULL SCREEN`;
    log(line);
    said.push(line);
    if (errors.length) throw new Error(`390 browser errors:\n${errors.join("\n")}`);
    await close();
  }
  writeFileSync(join(outDir, `numbers-${LABEL}.json`), JSON.stringify(numbers, null, 2));
  console.log(`ARENA FS PASS (${LABEL}${gpu.length ? ", SwiftShader" : ""}): ${said.join(" | ")} (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("ARENA FS FAIL:", e instanceof Error ? e.stack : e, `(shots in ${outDir})`);
} finally {
  await close();
  await server?.close().catch(() => undefined);
  await sleep(300);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
