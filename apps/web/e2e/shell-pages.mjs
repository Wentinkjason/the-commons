// What: browser check for the personal pages inside the app's shell (UX walk cards #34 and #41, 2026-12-17), mock mode.
// At 344, 390, 768, 1280 and 1440 px: ME > PROFILE (/profile), YOUR AGENTS (/agents), my own Corner (/u/<me>) and
// someone else's (/u/u_sam), each opened by its address (a deep link): the spine is there (beside the page from 768;
// behind the centre header's ☰ on a phone, which opens it), the right item is lit (ME, YOUR AGENTS, YOUR CORNER,
// PEOPLE), the bell is in the centre's header and on screen, and nothing scrolls sideways. Then card #41: at 1280 x 551
// + NEW AGENT is on screen on first load and the count is said once; the profile form has no SIGN OUT beside SAVE; the
// spine's YOUR AGENTS from PEOPLE and the browser's Back land on PEOPLE again; with the tours on, a first click on + NEW
// AGENT opens the form and no tour comes up over it.
// Why: these three opened as lone pages with no spine, no bell and no ☰ ("I clicked a menu item and fell off the site").
// How: like spaces.mjs's mock half it binds NO fixed port: `vite preview` of a mock build on a free ephemeral port
// (never a protected one), headless Chrome on throwaway profiles, and it closes only what it started. Every failure is
// collected, so a run on the old code still takes every shot.
// Run:   node apps/web/e2e/shell-pages.mjs     (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: <page>-<width>.png (and <page>-<width>-drawer.png on a phone, agents-1280x551.png) in SHELL_PAGES_OUT, or
// a temp folder (never committed). Prints "SHELL PAGES PASS: ..." or "SHELL PAGES FAIL: ...".
// What makes it stale: the spine's names (aria-label), .shell-head, .nbell-btn, .menu-btn, the 760 px drawer, the mock's
// people (u_sam), or + NEW AGENT's data-tour mark.
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const outDir = process.env.SHELL_PAGES_OUT ?? mkdtempSync(join(tmpdir(), "commons-shell-pages-"));
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8794, 8795, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1280, 1440];
const browsers = [];
const servers = [];
const temps = [];
const problems = [];
const log = (...a) => console.log(`[shell-pages ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-shellpages-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (what) => { problems.push(what); log(`PROBLEM ${what}`); };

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

async function browserAt(label, viewport, tours = false) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), commonsTours: tours,
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  return { browser, page, errors };
}

/** The page drawn (its own words are in), any cutscene gone. */
async function settled(page, ready) {
  await page.waitForFunction((sel) => !!document.querySelector(sel), { timeout: T }, ready).catch(() => undefined);
  await page.waitForFunction(() => !document.querySelector(".cutscene"), { timeout: T }).catch(() => undefined);
  await sleep(300);
}

/** What the shell shows round the page right now. */
const shellState = (page) => page.evaluate(() => {
  const vis = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const onScreen = (el) => { if (!vis(el)) return false; const r = el.getBoundingClientRect(); return r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; };
  const spine = document.querySelector('nav[aria-label="Spaces"]');
  const lit = spine ? [...spine.querySelectorAll('[aria-current="page"]')].map((el) => el.getAttribute("aria-label")) : [];
  const bell = [...document.querySelectorAll(".nbell-btn")].find(onScreen);
  const menu = [...document.querySelectorAll("main .menu-btn")].find(onScreen);
  const wide = [document.documentElement, ...document.querySelectorAll(".shell-body, main.center")]
    .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join(".")} ${el.scrollWidth}>${el.clientWidth}`);
  return { spine: !!spine, spineShown: onScreen(spine), lit, bell: !!bell, bellInHead: !!bell?.closest("main header"), menu: !!menu, wide, path: location.pathname };
});

async function checkPage(base, w, name, path, ready, wantLit) {
  const { page, errors } = await browserAt(`${name}-${w}`, { width: w, height: 900 });
  try {
    await gotoReady(page, `${base}${path}`);
    await settled(page, ready);
    await page.screenshot({ path: join(outDir, `${name}-${w}.png`) });
    const s = await shellState(page);
    const at = `${name} ${w}px`;
    if (!s.spine) fail(`${at}: no spine on the page`);
    if (!s.lit.length || !s.lit.every((l) => wantLit.test(l ?? ""))) fail(`${at}: lit ${JSON.stringify(s.lit)}, want ${wantLit}`);
    if (!s.bell || !s.bellInHead) fail(`${at}: no bell in the centre's header on screen`);
    if (s.wide.length) fail(`${at}: sideways scroll ${s.wide.join("; ")}`);
    if (w > 760) {
      if (!s.spineShown) fail(`${at}: the spine isn't on screen beside the page`);
    } else if (!s.menu) {
      fail(`${at}: no ☰ in the centre's header`);
    } else {
      await page.click("main .menu-btn");
      await sleep(250);
      const d = await shellState(page);
      await page.screenshot({ path: join(outDir, `${name}-${w}-drawer.png`) });
      if (!d.spineShown) fail(`${at}: the ☰ didn't open the spine`);
      await page.keyboard.press("Escape");
    }
    const errs = errors.filter((e) => !/401|favicon/.test(e));
    if (errs.length) fail(`${at}: browser errors ${errs.join(" | ")}`);
    return s;
  } finally {
    await page.browser().close().catch(() => undefined);
  }
}

async function main() {
  const port = await freePort();
  const dist = tmp("dist");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  servers.push(await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } }));
  const base = `http://127.0.0.1:${port}`;

  // My id, from the mock's own session.
  const probe = await browserAt("probe", { width: 1440, height: 900 });
  await gotoReady(probe.page, `${base}/`);
  const me = await probe.page.evaluate(async () => (await (await fetch("/api/v1/me")).json().catch(() => null))?.id ?? null)
    ?? await probe.page.$eval("a.spine-corner", (a) => a.getAttribute("href").split("/")[2]).catch(() => null);
  await probe.browser.close();
  if (!me) throw new Error("couldn't read the mock's own id");
  log(`mock base ${base}, me ${me}, shots in ${outDir}`);

  const pages = [
    ["profile", "/profile", "form.profile", /^Me menu/],
    ["agents", "/agents", '[data-tour="agents.new"]', /^Your agents$/],
    ["corner", `/u/${me}`, ".profile-name", /^Your corner$/],
    ["other", "/u/u_sam", ".profile-name", /^People/],
  ];
  for (const w of WIDTHS) for (const [name, path, ready, lit] of pages) await checkPage(base, w, name, path, ready, lit);
  log(`five widths x four pages checked (${problems.length} problems so far)`);

  // Card #41 at a short laptop screen.
  {
    const { page } = await browserAt("short", { width: 1280, height: 551 });
    await gotoReady(page, `${base}/agents`);
    await settled(page, '[data-tour="agents.new"]');
    await page.screenshot({ path: join(outDir, "agents-1280x551.png") });
    const r = await page.$eval('[data-tour="agents.new"]', (b) => { const x = b.getBoundingClientRect(); return { top: x.top, bottom: x.bottom }; }).catch(() => null);
    if (!r || r.top < 0 || r.bottom > 551) fail(`1280x551: + NEW AGENT not on screen on first load (${JSON.stringify(r)})`);
    const text = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
    if (/\d+\s*\/\s*5\b/.test(text)) fail(`1280x551: the count is said as "N/5" as well as in words`);
    if ((text.match(/of 10 agents/g) ?? []).length !== 1) fail(`1280x551: "of 10 agents" said ${(text.match(/of 10 agents/g) ?? []).length} times`);
    await gotoReady(page, `${base}/profile`);
    await settled(page, "form.profile");
    const signOut = await page.$$eval("form.profile button", (bs) => bs.filter((b) => b.textContent.trim() === "SIGN OUT").length);
    if (signOut) fail("profile: SIGN OUT still sits in the form beside SAVE");
    // Back: PEOPLE, the spine's YOUR AGENTS, then Back lands on PEOPLE again.
    await gotoReady(page, `${base}/people`);
    await settled(page, ".people-body");
    await page.click("a.spine-agents");
    await page.waitForFunction(() => location.pathname === "/agents", { timeout: T });
    await settled(page, '[data-tour="agents.new"]');
    const inShell = await shellState(page);
    if (!inShell.spineShown || !inShell.bell) fail("YOUR AGENTS from PEOPLE: the spine or the bell went away");
    await page.goBack();
    await page.waitForFunction(() => location.pathname === "/people" && !!document.querySelector(".people-body"), { timeout: T })
      .catch(() => fail("Back from YOUR AGENTS didn't land on PEOPLE"));
    await page.browser().close();
  }

  // Card #41: a tour never takes the person's first click.
  {
    const { page } = await browserAt("tour", { width: 1280, height: 551 }, true);
    await gotoReady(page, `${base}/agents`);
    await page.waitForSelector('[data-tour="agents.new"]', { visible: true });
    await page.click('[data-tour="agents.new"]');
    await sleep(2500);
    const s = await page.evaluate(() => ({ form: !!document.querySelector('form[aria-label="New agent"]'), tour: !!document.querySelector(".tour-layer") }));
    await page.screenshot({ path: join(outDir, "agents-first-click.png") });
    if (!s.form) fail("tour: the first click on + NEW AGENT didn't open the form");
    if (s.tour) fail("tour: a tour came up over the page after the person's first click");
    await page.browser().close();
  }
}

let failed = false;
try {
  await main();
  if (problems.length) throw new Error(`${problems.length} problems:\n  ${problems.join("\n  ")}`);
  console.log(`SHELL PAGES PASS: PROFILE, YOUR AGENTS, my Corner and someone else's in the shell at ${WIDTHS.join(", ")} px (spine, lit item, bell, ☰ on a phone, no sideways scroll); + NEW AGENT on screen at 1280x551, the count once, no SIGN OUT by SAVE, Back to PEOPLE, no tour over the first click (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("SHELL PAGES FAIL:", e instanceof Error ? e.message : e, `(shots in ${outDir})`);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  await sleep(300);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
