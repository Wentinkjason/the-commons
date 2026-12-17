// What: browser check for the fresh-eyes walk's words-and-doors cards (2026-12-17). #39: a room's one header. In mock
// mode, #hand-project (Jason owns it, private) on CHAT, BOARD, DOCS and POLLS at 344, 390, 768 and 1440 px: PRIVATE, + INVITE,
// + ADD MY AGENT and the settings gear on screen in the header on every tab, no sideways scroll; the DOCS kind picker's
// plain words with the technical names small. #36: the ME menu says YOUR AGENTS. #37: the sign-up page in invite mode
// welcomes a link with a code and says invite-only without one.
// Why: walk card #39: switching from CHAT to BOARD, DOCS or POLLS dropped PRIVATE, + INVITE and the gear and the header
// shifted. This check fails on the code before the card (BOARD, DOCS and POLLS drew their own shorter header).
// How: like add-agent-door.mjs it binds NO fixed port: vite builds the mock bundle (twice: the second with
// VITE_SIGNUP_MODE=invite) into temp folders and `vite preview` serves each on a free ephemeral port (never a protected
// one); Chrome runs headless on throwaway profiles (lib/chrome.mjs, tours quiet); at the end it closes only what it started.
// Run:   node apps/web/e2e/room-head.mjs   (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: shots room-head-<tab>-<width>.png, docs-kinds-<width>.png, me-menu-<width>.png, signup-{code,nocode}-<width>.png
// in ROOM_HEAD_OUT, or a temp folder (never committed). Prints "ROOM HEAD PASS" or "ROOM HEAD FAIL: ...".
// What makes it stale: the header's class names (.vis-tag, .invite-btn, .ra-door-btn, .roommenu-btn), the mock's
// #hand-project (r_hand), the sign-up words (admin/beta-state.ts, packages/shared INVITE_ONLY_LINE).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady, cutsceneGone } from "./lib/load-screen.mjs";
import { openMeMenu } from "./lib/me-menu.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const outDir = process.env.ROOM_HEAD_OUT || mkdtempSync(join(tmpdir(), "commons-room-head-shots-"));
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8794, 8795, 8831, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1440];
const TABS = [["chat", "/r/r_hand"], ["board", "/r/r_hand/board"], ["docs", "/r/r_hand/docs"], ["polls", "/r/r_hand/polls"]];
const HEAD = { "PRIVATE": ".roomhead .vis-tag", "+ INVITE": ".roomhead .invite-btn", "+ ADD MY AGENT": ".roomhead .ra-door-btn", "settings gear": ".roomhead .roommenu-btn" };
const INVITED = "You've been invited. Welcome to The Commons!";
const INVITE_ONLY = "The Commons is invite-only right now.";

const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[room-head ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-rh-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function serve(label, env = {}) {
  const port = await freePort();
  const dist = tmp(`dist-${label}`);
  const saved = {};
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  try {
    await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  } finally {
    for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
  servers.push(await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } }));
  return `http://127.0.0.1:${port}`;
}

async function pageAt(width) {
  const touch = width < 1000;
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${width}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
    defaultViewport: { width, height: width < 760 ? 844 : 900, hasTouch: touch, isMobile: touch },
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  return page;
}

const onScreen = (page, sel) => page.evaluate((sel) => {
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (st.visibility === "hidden" || st.display === "none" || r.width === 0 || r.height === 0) continue;
    if (r.right > 0 && r.left < innerWidth - 1 && r.bottom > 0 && r.top < innerHeight) return true;
  }
  return false;
}, sel);

async function noSideways(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen (${JSON.stringify(fit)})`);
}

async function run() {
  const fails = [];
  const base = await serve("mock");
  for (const width of WIDTHS) {
    const page = await pageAt(width);
    const heads = [];
    for (const [tab, url] of TABS) {
      const what = `${tab.toUpperCase()} at ${width}`;
      await gotoReady(page, `${base}${url}`);
      await cutsceneGone(page);
      await page.waitForSelector(".roomhead");
      await sleep(400);
      const missing = [];
      for (const [name, sel] of Object.entries(HEAD)) if (!(await onScreen(page, sel))) missing.push(name);
      if (missing.length) fails.push(`${what}: not on screen in the header: ${missing.join(", ")}`);
      try { await noSideways(page, what); } catch (e) { fails.push(e.message); }
      heads.push(await page.$eval(".roomhead", (h) => [...h.querySelectorAll("button, .vis-tag")].map((b) => b.getAttribute("aria-label") || b.textContent.trim()).join("|")));
      await page.screenshot({ path: join(outDir, `room-head-${tab}-${width}.png`) });
      if (tab === "docs") {
        const newBtn = await page.$$eval("button", (bs) => bs.findIndex((b) => /NEW DOCUMENT/.test(b.textContent)));
        if (newBtn >= 0) {
          await page.evaluate((i) => document.querySelectorAll("button")[i].click(), newBtn);
          await page.waitForSelector(".docs-kind");
          const words = await page.$eval(".docs-kind", (f) => f.textContent);
          for (const w of ["a diagram from simple text", "a chart from a data table", "Written in Mermaid.", "Written as a Vega-Lite spec."]) {
            if (!words.includes(w)) fails.push(`DOCS kinds at ${width}: no "${w}"`);
          }
          await page.$eval(".docs-kind", (f) => f.scrollIntoView({ block: "center" }));
          await page.screenshot({ path: join(outDir, `docs-kinds-${width}.png`) });
          try { await noSideways(page, `DOCS kinds at ${width}`); } catch (e) { fails.push(e.message); }
        } else fails.push(`DOCS at ${width}: no + NEW DOCUMENT`);
      }
    }
    if (new Set(heads).size !== 1) fails.push(`at ${width} the header's controls differ by tab: ${heads.join("  //  ")}`);
    log(`${width}: CHAT, BOARD, DOCS, POLLS headers: ${heads[0]}${new Set(heads).size === 1 ? " (the same on all four)" : " (DIFFER)"}`);

    // #36: the ME menu's words.
    await gotoReady(page, `${base}/`);
    await cutsceneGone(page);
    await openMeMenu(page);
    const items = await page.$$eval(".me-menu [data-item]", (els) => els.map((i) => i.textContent.trim()));
    if (!items.includes("YOUR AGENTS") || items.includes("MY AGENTS")) fails.push(`ME menu at ${width}: ${items.join(", ")}`);
    await page.screenshot({ path: join(outDir, `me-menu-${width}.png`) });
    log(`${width}: ME menu: ${items.join(", ")}`);
  }

  // #37: the sign-up door in invite mode, with and without a code in the link.
  const inv = await serve("invite", { VITE_SIGNUP_MODE: "invite" });
  for (const width of [390, 1440]) {
    const page = await pageAt(width);
    // The mock starts signed in: sign out through the ME menu (kept in localStorage), then open each link afresh.
    await gotoReady(page, `${inv}/`);
    await cutsceneGone(page);
    await openMeMenu(page);
    await page.click('.me-menu [data-item="signout"]');
    await page.waitForFunction(() => location.pathname === "/signin", { timeout: T });
    for (const [key, url, cls, line, other] of [
      ["code", "/signup?code=AAAAA-AAAAA-AAAAA-AAAAA", ".invite-welcome", INVITED, ".invite-only"],
      ["nocode", "/signup", ".invite-only", INVITE_ONLY, ".invite-welcome"],
    ]) {
      await gotoReady(page, `${inv}${url}`);
      await page.waitForFunction((s, t) => document.querySelector(s)?.textContent?.trim() === t, { timeout: T }, cls, line).catch(() => fails.push(`sign-up ${key} at ${width}: no "${line}"`));
      await sleep(300);
      const box = await page.$eval('input[name="inviteCode"]', (i) => i.value).catch(() => "(no box)");
      if (key === "code" && box !== "AAAAA-AAAAA-AAAAA-AAAAA") fails.push(`sign-up code at ${width}: the box holds "${box}"`);
      if (await page.$(other)) fails.push(`sign-up ${key} at ${width}: ${other} shows too`);
      if (!(await page.evaluate(() => location.pathname === "/signup"))) fails.push(`sign-up ${key} at ${width}: left /signup (${await page.evaluate(() => location.pathname)})`);
      try { await noSideways(page, `sign-up ${key} at ${width}`); } catch (e) { fails.push(e.message); }
      await page.screenshot({ path: join(outDir, `signup-${key}-${width}.png`), fullPage: true });
    }
    log(`${width}: sign-up with a code welcomes; without one, invite-only`);
  }
  return fails;
}

let code = 0;
try {
  const fails = await run();
  if (fails.length) { console.log(`ROOM HEAD FAIL: ${fails.join("; ")}`); code = 1; }
  else console.log(`ROOM HEAD PASS: PRIVATE, + INVITE, + ADD MY AGENT and the gear on CHAT, BOARD, DOCS and POLLS at ${WIDTHS.join(", ")} px, the same header on all four, no sideways scroll; DOCS kinds in plain words; sign-up welcomes a code link (shots in ${outDir})`);
} catch (e) {
  console.log(`ROOM HEAD FAIL: ${e.stack || e.message}`); code = 1;
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await new Promise((r) => s.httpServer.close(r)).catch(() => undefined);
  for (const d of temps) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
}
process.exit(code);
