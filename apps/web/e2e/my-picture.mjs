// What: browser check for MY PICTURE on /profile (Beta card #35, 2026-12-10, a fresh-user UX walk: "no way to set your
// own picture") on the mock bundle (VITE_MOCK, signed in as Jason with no picture). Not part of `npm test`.
// At 1440 (a mouse) and 390 (touch):
// 1. /profile shows MY PICTURE under the head with its sentence and DRAW MY PICTURE (at least 32 px tall; 44 on a phone).
// 2. DRAW MY PICTURE opens the pixel editor; a stroke dragged across the board paints squares (the board's own pixels
//    change), then a face is loaded through the editor's Sprite text box; shot my-picture-editor-<w>.png.
// 3. SAVE PICTURE: "Picture saved", the editor closes, the head's avatar is the sprite (an svg, not the initial), CHANGE
//    PICTURE and REMOVE PICTURE are there; shot my-picture-saved-<w>.png. No sideways scroll, no browser errors.
// How: binds NO fixed port (a free one, never a protected one); Chrome headless through lib/chrome.mjs.
// Run:   node apps/web/e2e/my-picture.mjs        Prints "MY PICTURE PASS: ..." or "MY PICTURE FAIL: ...".
// Output: apps/web/e2e/out/my-picture/ (never committed).
// What makes it stale: the words in components/MyPicture.tsx MY_PICTURE, the editor's .ave-board and "Sprite text" box.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const outDir = fileURLToPath(new URL("./out/my-picture/", import.meta.url));
mkdirSync(outDir, { recursive: true });
const T = 20_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796, 8831]);
const temps = [];
const log = (...a) => console.log(`[my-picture ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-mypic-${label}-`)); temps.push(d); return d; };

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

// A face: skin, two eyes, a mouth, hair (palette letters from packages/shared sprite.ts).
const FACE = [
  "................", "....hhhhhhhh....", "...hhhhhhhhhh...", "..hhssssssssh...", "..hssssssssssh..",
  "..ssskkssskksss.", "..ssskkssskksss.", "..ssssssssssss..", "..ssssssssssss..", "..sssrrrrrrsss..",
  "...ssssssssss...", "....ssssssss....", ".....bbbbbb.....", "....bbbbbbbb....", "...bbbbbbbbbb...", "...bbbbbbbbbb...",
];

async function button(page, label) {
  const h = await page.waitForFunction((t) => [...document.querySelectorAll("[data-my-picture] button")].find((b) => b.textContent === t && b.getClientRects().length), { timeout: T }, label);
  return h.asElement();
}

async function walk(browser, base, width, height, touch) {
  const p = await browser.newPage();
  p.setDefaultTimeout(T);
  await p.setViewport({ width, height, isMobile: touch, hasTouch: touch });
  const errors = [];
  p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  p.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  await gotoReady(p, `${base}/profile`);
  await p.waitForSelector("[data-my-picture]", { visible: true });
  const intro = await p.$eval("[data-my-picture]", (s) => s.textContent);
  if (!intro.includes("You don't have a picture yet")) throw new Error(`${width}: no "no picture" sentence: ${intro}`);
  const draw = await button(p, "DRAW MY PICTURE");
  const tall = (await draw.boundingBox()).height;
  if (tall < (touch ? 44 : 32)) throw new Error(`${width}: DRAW MY PICTURE is ${tall} px tall`);
  await draw.click();
  await p.waitForSelector("[data-my-picture] .ave-board", { visible: true });

  // A real stroke on the board: the board's text form changes.
  const board = await p.$("[data-my-picture] .ave-board");
  await board.evaluate((b) => b.scrollIntoView({ block: "center" }));
  const box = await board.boundingBox();
  const cell = box.width / 16;
  const before = await board.evaluate((b) => b.innerHTML);
  if (touch) {
    await p.touchscreen.tap(box.x + cell * 2.5, box.y + cell * 2.5);
  } else {
    await p.mouse.move(box.x + cell * 1.5, box.y + cell * 1.5);
    await p.mouse.down();
    for (let i = 2; i < 8; i++) await p.mouse.move(box.x + cell * (i + 0.5), box.y + cell * 1.5);
    await p.mouse.up();
  }
  await p.waitForFunction((b) => document.querySelector("[data-my-picture] .ave-board").innerHTML !== b, { timeout: T }, before);

  // Then a face through the editor's own text box (what an agent would paste).
  await p.$eval('[data-my-picture] [aria-label="Sprite text"]', (area, rows) => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    set.call(area, JSON.stringify({ rows }));
    area.dispatchEvent(new Event("input", { bubbles: true }));
  }, FACE);
  await (await p.waitForFunction(() => [...document.querySelectorAll("[data-my-picture] button")].find((b) => b.textContent === "Load text"))).asElement().click();
  await (await p.$("[data-my-picture]")).evaluate((s) => s.scrollIntoView({ block: "start" }));
  await p.screenshot({ path: join(outDir, `my-picture-editor-${width}.png`) });

  await (await button(p, "SAVE PICTURE")).click();
  await p.waitForFunction(() => document.querySelector("[data-my-picture]")?.textContent.includes("Picture saved"), { timeout: T });
  if (await p.$("[data-my-picture] .ave-board")) throw new Error(`${width}: the editor stayed open after SAVE PICTURE`);
  await button(p, "CHANGE PICTURE");
  await button(p, "REMOVE PICTURE");
  const headSvg = await p.$eval(".profile-head", (h) => !!h.querySelector("svg"));
  if (!headSvg) throw new Error(`${width}: the head's avatar is not the sprite`);
  const spill = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (spill > 0) throw new Error(`${width}: the page scrolls sideways by ${spill} px`);
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.screenshot({ path: join(outDir, `my-picture-saved-${width}.png`) });
  if (errors.length) throw new Error(`${width}: browser errors:\n${errors.join("\n")}`);
  await p.close();
  log(`${width}: drew, saved, the head shows the sprite`);
}

let failed = false;
let server;
let browser;
try {
  const port = await freePort();
  const dist = tmp("dist");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  const base = `http://127.0.0.1:${port}`;
  browser = await puppeteer.launch({
    executablePath: chromePath(), headless: true, userDataDir: tmp("chrome"),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
  });
  await walk(browser, base, 1440, 900, false);
  await walk(browser, base, 390, 844, true);
  console.log(`MY PICTURE PASS: at 1440 and 390, DRAW MY PICTURE opened the editor, a stroke painted, SAVE PICTURE saved it and the head drew the sprite, no sideways scroll, no browser errors (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("MY PICTURE FAIL:", e instanceof Error ? e.stack : e);
} finally {
  await browser?.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file */ } }
}
process.exit(failed ? 1 : 0);
