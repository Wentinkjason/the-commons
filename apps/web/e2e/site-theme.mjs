// What: browser check for the SITE THEME (2026-12-10, the owner: "when I customize my corner ... all the pages should look
// the same to you ... whatever color you want") on the mock bundle (VITE_MOCK, signed in as Jason). Not part of `npm test`.
// At 1440 (a mouse) and 390 (touch), for Warm brown and Pink:
// 1. /u/u_jason (my profile page, where My Corner lives): SET UP / EDIT CORNER, the preset under Site colours, SAVE CORNER; <html> carries the preset's tokens and
//    the page's background is the preset's; shot site-theme-<theme>-profile-<w>.png.
// 2. In the same tab (the mock keeps the save in memory), the forums and a room: the body's background and text are the
//    preset's; shots site-theme-<theme>-{forums,room}-<w>.png.
// 3. Once per width: the editor with an unreadable text colour picked: the "Hard to read" warning, FIX CONTRAST and
//    RESET TO DEFAULT THEME in view; shot site-theme-contrast-<w>.png; FIX CONTRAST clears the warning.
// No sideways scroll, no browser errors.
// How: binds NO fixed port (a free one, never a protected one); Chrome headless through lib/chrome.mjs.
// Run:   node apps/web/e2e/site-theme.mjs        Prints "SITE THEME PASS: ..." or "SITE THEME FAIL: ...".
// Output: apps/web/e2e/out/site-theme/ (never committed), or SITE_THEME_SHOTS=<dir>.
// What makes it stale: the editor's words in corner/CornerProfile.tsx SiteColorsEditor, the shared preset names.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { cutsceneGone, gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const outDir = process.env.SITE_THEME_SHOTS || fileURLToPath(new URL("./out/site-theme/", import.meta.url));
mkdirSync(outDir, { recursive: true });
const T = 20_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796, 8831]);
const temps = [];
const log = (...a) => console.log(`[site-theme ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-theme-${label}-`)); temps.push(d); return d; };
const THEMES = { "warm-brown": { name: "Warm brown", bg: "#2a1d14", text: "#f5e6d3" }, pink: { name: "Pink", bg: "#ffe4ee", text: "#3a1426" } };
const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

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
async function clickText(page, scope, text) {
  const h = await page.waitForFunction((sc, t) => [...document.querySelectorAll(`${sc} button`)]
    .find((b) => b.textContent.includes(t) && b.getClientRects().length && !b.disabled), { timeout: T }, scope, text);
  await h.asElement().evaluate((b) => b.scrollIntoView({ block: "center" }));
  await h.asElement().click();
}
async function openEditor(p) {
  await p.waitForSelector(".corner-panel", { visible: true });
  if (!await p.$(".corner-edit")) await clickText(p, ".corner-panel", "CORNER");
  await p.waitForSelector(".corner-site", { visible: true });
}
async function go(p, path) {
  await p.evaluate((to) => { history.pushState({}, "", to); dispatchEvent(new PopStateEvent("popstate")); }, path);
  await cutsceneGone(p).catch(() => undefined);
}
async function checkPainted(p, theme, where, width) {
  const got = await p.evaluate(() => ({
    navy: document.documentElement.style.getPropertyValue("--navy"),
    bg: getComputedStyle(document.body).backgroundColor, color: getComputedStyle(document.body).color,
    spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  const want = THEMES[theme];
  if (got.navy !== want.bg || got.bg !== rgb(want.bg) || got.color !== rgb(want.text)) {
    throw new Error(`${width} ${theme} ${where}: not painted: ${JSON.stringify(got)}`);
  }
  if (got.spill > 0) throw new Error(`${width} ${theme} ${where}: scrolls sideways by ${got.spill} px`);
}

async function walk(browser, base, width, height, touch) {
  for (const theme of Object.keys(THEMES)) {
    const p = await browser.newPage();
    p.setDefaultTimeout(T);
    await p.setViewport({ width, height, isMobile: touch, hasTouch: touch });
    const errors = [];
    p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    p.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
    await gotoReady(p, `${base}/u/u_jason`);
    await openEditor(p);
    await clickText(p, ".corner-site", THEMES[theme].name);
    await clickText(p, ".corner-edit", "SAVE CORNER");
    await p.waitForFunction(() => document.querySelector(".corner-note")?.textContent.includes("Corner saved"), { timeout: T });
    await checkPainted(p, theme, "profile", width);
    await p.evaluate(() => window.scrollTo(0, 0));
    await p.screenshot({ path: join(outDir, `site-theme-${theme}-profile-${width}.png`) });

    await go(p, "/forums");
    await p.waitForFunction(() => /GENERAL|Forums|FORUMS/i.test(document.querySelector(".center, main")?.textContent ?? ""), { timeout: T });
    await checkPainted(p, theme, "forums", width);
    await p.screenshot({ path: join(outDir, `site-theme-${theme}-forums-${width}.png`) });

    await go(p, "/workspace");
    const room = await p.waitForFunction(() => document.querySelector('a[href^="/r/"]')?.getAttribute("href"), { timeout: T });
    await go(p, await room.jsonValue());
    await p.waitForSelector(".feed .msg", { visible: true });
    await checkPainted(p, theme, "room", width);
    await p.screenshot({ path: join(outDir, `site-theme-${theme}-room-${width}.png`) });
    // A light theme is the hard case for hard-coded colours: more pages, painted and shot (for a look, not a pixel test).
    if (theme === "pink") {
      for (const path of ["/library", "/games", "/people", "/glossary", "/agents", "/tabletop"]) {
        await go(p, path);
        await p.waitForFunction((to) => location.pathname === to && !document.querySelector(".splash"), { timeout: T }, path);
        await new Promise((r) => setTimeout(r, 400));
        await checkPainted(p, theme, path, width);
        await p.screenshot({ path: join(outDir, `site-theme-${theme}${path.replace(/\//g, "-")}-${width}.png`) });
      }
    }
    if (errors.length) throw new Error(`${width} ${theme}: browser errors:\n${errors.join("\n")}`);
    await p.close();
    log(`${width}: ${theme} saved and painted on the profile, the forums and a room`);
  }

  // The readability guard.
  const p = await browser.newPage();
  p.setDefaultTimeout(T);
  await p.setViewport({ width, height, isMobile: touch, hasTouch: touch });
  await gotoReady(p, `${base}/u/u_jason`);
  await openEditor(p);
  await clickText(p, ".corner-site", "Pink");
  await p.$eval('.corner-site input[aria-label="Text colour"]', (input) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    set.call(input, "#f0dde4");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await p.waitForSelector('.corner-site [role="alert"]', { visible: true });
  const words = await p.$eval('.corner-site [role="alert"]', (a) => a.textContent);
  if (!/Hard to read\..*needs at least 4\.5:1/.test(words)) throw new Error(`${width}: the warning says: ${words}`);
  await (await p.$('.corner-site [role="alert"]')).evaluate((s) => s.scrollIntoView({ block: "end" }));
  await p.evaluate(() => window.scrollBy(0, 12));
  await p.screenshot({ path: join(outDir, `site-theme-contrast-${width}.png`) });
  // The draft can't be previewed on the site while unreadable: the page keeps the saved (default) colours.
  if (await p.evaluate(() => document.documentElement.style.getPropertyValue("--cream")) === "#f0dde4") throw new Error(`${width}: an unreadable draft was painted`);
  await clickText(p, ".corner-site", "FIX CONTRAST");
  await p.waitForFunction(() => !document.querySelector('.corner-site [role="alert"]'), { timeout: T });
  await clickText(p, ".corner-site", "RESET TO DEFAULT THEME");
  await p.close();
  log(`${width}: the contrast warning, FIX CONTRAST and RESET TO DEFAULT THEME`);
}

let failed = false;
let server;
let browser;
try {
  const port = await freePort();
  const dist = process.env.SITE_THEME_DIST || tmp("dist");
  if (!process.env.SITE_THEME_DIST) await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  const base = `http://127.0.0.1:${port}`;
  browser = await puppeteer.launch({
    executablePath: chromePath(), headless: true, userDataDir: tmp("chrome"),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
  });
  await walk(browser, base, 1440, 900, false);
  await walk(browser, base, 390, 844, true);
  console.log(`SITE THEME PASS: at 1440 and 390, Warm brown and Pink saved in My Corner painted the profile, the forums and a room; the contrast warning, FIX CONTRAST and RESET TO DEFAULT THEME (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("SITE THEME FAIL:", e instanceof Error ? e.stack : e);
} finally {
  await browser?.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file */ } }
}
process.exit(failed ? 1 : 0);
