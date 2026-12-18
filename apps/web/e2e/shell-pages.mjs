// What: browser check for the personal pages inside the app's shell (UX walk cards #34 and #41, 2026-12-17), mock mode.
// At 344, 390, 768, 1280 and 1440 px: ME > PROFILE (/profile), YOUR AGENTS (/agents), my own Corner (/u/<me>) and
// someone else's (/u/u_sam), each opened by its address (a deep link): the spine is there (beside the page from 768;
// behind the centre header's ☰ on a phone, which opens it), the right item is lit (ME, YOUR AGENTS, YOUR CORNER,
// PEOPLE), the bell is in the centre's header and on screen, and nothing scrolls sideways. Then card #41: at 1280 x 551
// + NEW AGENT is on screen on first load and the count is said once; the profile form has no SIGN OUT beside SAVE; the
// spine's YOUR AGENTS from PEOPLE and the browser's Back land on PEOPLE again; with the tours on, a first click on + NEW
// AGENT opens the form and no tour comes up over it. Card #40 (the spine on short screens), drawn WITH scrollbars: at
// 1280 x 551, 600, 680 and 720 the whole spine fits, no bar, every entry at least 32 px; at 1280 x 480 it scrolls with no
// bar, a cue at each edge that hides an entry, Tab brings PEOPLE into view clear of the cue, a wheel scrolls it; at
// 1440 x 900 and in the 390 x 844 drawer every row is its old 56 px and up.
// Why: these three opened as lone pages with no spine, no bell and no ☰ ("I clicked a menu item and fell off the site").
// How: like spaces.mjs's mock half it binds NO fixed port: `vite preview` of a mock build on a free ephemeral port
// (never a protected one), headless Chrome on throwaway profiles, and it closes only what it started. Every failure is
// collected, so a run on the old code still takes every shot.
// Run:   node apps/web/e2e/shell-pages.mjs     (needs Chrome at CHROME_PATH; builds the web app itself)
//        SHELL_PAGES_ONLY=spine runs card #40's step alone (well under a minute after the build).
// Output: <page>-<width>.png (and <page>-<width>-drawer.png on a phone, agents-1280x551.png,
// spine-<w>x<h>.png, spine-1280x480-people.png) in SHELL_PAGES_OUT, or
// a temp folder (never committed). Prints "SHELL PAGES PASS: ..." or "SHELL PAGES FAIL: ...".
// What makes it stale: the spine's names (aria-label), .shell-head, .nbell-btn, .menu-btn, the 760 px drawer, the mock's
// people (u_sam), + NEW AGENT's data-tour mark, or .spine-spaces / .spine-more (card #40).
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
const ONLY = process.env.SHELL_PAGES_ONLY; // "spine": only card #40's spine step (the rest takes about two minutes)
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

async function browserAt(label, viewport, tours = false, scrollbars = false) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), commonsTours: tours,
    // Card #40: headless Chrome hides every scrollbar unless asked (puppeteer's --hide-scrollbars), so the spine check
    // draws them, as a laptop does.
    ...(scrollbars ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {}),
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

/**
 * Card #40: the spine's boxes right now. Every entry (link or button) with its box; the scrolling middle's scrollbar
 * width (offsetWidth - clientWidth, 0 when no bar takes room) and what scrolls; each label whose box runs past the
 * middle's client area (a scrollbar over it); each entry not fully in view and whether the cue on that edge shows.
 */
const spineBoxes = (page) => page.evaluate(() => {
  const nav = document.querySelector('nav[aria-label="Spaces"]');
  const mid = nav.querySelector(".spine-spaces");
  const nr = nav.getBoundingClientRect();
  const mr = mid.getBoundingClientRect();
  const cue = (sel) => { const el = mid.querySelector(sel); return !!el && getComputedStyle(el).visibility === "visible"; };
  const cues = { up: cue(".spine-more-up"), down: cue(".spine-more-down") };
  const clientRight = mr.left + mid.clientLeft + mid.clientWidth;
  const entries = [...nav.querySelectorAll("a, button")].map((el) => {
    const r = el.getBoundingClientRect();
    const inMid = mid.contains(el);
    const top = inMid ? mr.top : nr.top;
    const bottom = inMid ? mr.top + mid.clientHeight : Math.min(nr.bottom, innerHeight);
    const word = el.querySelector(".spine-word")?.getBoundingClientRect();
    return {
      name: el.getAttribute("aria-label"), height: Math.round(r.height), inMid,
      hiddenAbove: r.top < top - 0.5, hiddenBelow: r.bottom > bottom + 0.5,
      // How far the label runs past the middle's client area's right edge: under a scrollbar, or past the column.
      labelPast: inMid && word ? Math.max(0, Math.round((word.right - clientRight) * 10) / 10) : 0,
    };
  });
  return { bar: mid.offsetWidth - mid.clientWidth, scrolls: mid.scrollHeight > mid.clientHeight + 1, scrollTop: mid.scrollTop, cues, entries };
});

/** Card #40's rules on one reading: no bar, no label under one, every entry in view or its edge's cue showing. */
function spineRules(at, s, { mustFit, labelsInside = true }) {
  if (s.bar > 0) fail(`${at}: the spine's middle draws a ${s.bar} px scrollbar`);
  for (const e of s.entries) {
    if (e.labelPast > 0.5) {
      if (labelsInside) fail(`${at}: ${e.name}'s label runs ${e.labelPast} px past the middle's edge (${s.bar ? "under the scrollbar" : "past the column"})`);
      else log(`${at}: note, ${e.name}'s label runs ${e.labelPast} px past the column (as before card #40)`);
    }
    if (e.height < 32) fail(`${at}: ${e.name} is ${e.height} px tall (want at least 32)`);
    if (e.hiddenAbove && !s.cues.up) fail(`${at}: ${e.name} is cut at the top with no cue`);
    if (e.hiddenBelow && !s.cues.down) fail(`${at}: ${e.name} is cut at the foot with no cue`);
  }
  if (!s.scrolls && (s.cues.up || s.cues.down)) fail(`${at}: a "more" cue shows though nothing scrolls`);
  if (mustFit && (s.scrolls || s.entries.some((e) => e.hiddenAbove || e.hiddenBelow))) {
    fail(`${at}: the spine doesn't fit (cut: ${s.entries.filter((e) => e.hiddenAbove || e.hiddenBelow).map((e) => e.name).join(", ") || "none, but it scrolls"})`);
  }
}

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
  if (ONLY !== "spine") {
    for (const w of WIDTHS) for (const [name, path, ready, lit] of pages) await checkPage(base, w, name, path, ready, lit);
    log(`five widths x four pages checked (${problems.length} problems so far)`);
  }

  // Card #40 (UX walk 7/9, 2026-12-17): the spine on short screens, scrollbars drawn as on a laptop. From 551 (a 1280 x
  // 720 laptop) to 720 px of height the whole spine fits, no bar, every entry at least 32 px; at 480 it scrolls, with no
  // bar, a cue at each edge that hides an entry, keyboard focus bringing PEOPLE into view clear of the cue, and a wheel
  // over it scrolling. At 1440 x 900 and in a phone's drawer (390 x 844) nothing changed: the rows' old heights.
  {
    const { page, errors } = await browserAt("spine", { width: 1280, height: 551 }, false, true);
    for (const h of [551, 600, 680, 720]) {
      await page.setViewport({ width: 1280, height: h });
      await gotoReady(page, `${base}/`);
      await settled(page, 'nav[aria-label="Spaces"]');
      await page.screenshot({ path: join(outDir, `spine-1280x${h}.png`) });
      const s = await spineBoxes(page);
      log(`spine 1280x${h}: bar ${s.bar}, scrolls ${s.scrolls}, heights ${s.entries.map((e) => e.height).join("/")}`);
      spineRules(`spine 1280x${h}`, s, { mustFit: true });
    }
    // Shorter than the tightened spine: the fallback.
    await page.setViewport({ width: 1280, height: 480 });
    await gotoReady(page, `${base}/`);
    await settled(page, 'nav[aria-label="Spaces"]');
    await page.screenshot({ path: join(outDir, "spine-1280x480.png") });
    const top = await spineBoxes(page);
    log(`spine 1280x480: bar ${top.bar}, scrolls ${top.scrolls}, cues ${JSON.stringify(top.cues)}`);
    spineRules("spine 1280x480 (top)", top, { mustFit: false });
    if (!top.scrolls) log("spine 1280x480: fits, so the fallback isn't exercised here");
    else {
      if (top.cues.up || !top.cues.down) fail(`spine 1280x480: at the top, want only the foot's cue (${JSON.stringify(top.cues)})`);
      // Keyboard: Tab from HOME to PEOPLE (the middle's last entry); focus must bring it into view, clear of the cue.
      await page.focus("a.spine-mark");
      let onPeople = false;
      for (let i = 0; i < 12 && !onPeople; i++) {
        await page.keyboard.press("Tab");
        onPeople = await page.evaluate(() => document.activeElement?.getAttribute("data-space") === "people");
      }
      await sleep(400);
      const kb = await page.evaluate(() => {
        const mid = document.querySelector(".spine-spaces");
        const a = document.activeElement.getBoundingClientRect();
        const m = mid.getBoundingClientRect();
        const cue = mid.querySelector(".spine-more-down");
        const c = cue && getComputedStyle(cue).visibility === "visible" ? cue.getBoundingClientRect() : null;
        return { inView: a.top >= m.top - 0.5 && a.bottom <= m.top + mid.clientHeight + 0.5, underCue: !!c && a.bottom > c.top + 0.5 };
      });
      await page.screenshot({ path: join(outDir, "spine-1280x480-people.png") });
      if (!onPeople) fail("spine 1280x480: Tab never reached PEOPLE");
      else if (!kb.inView || kb.underCue) fail(`spine 1280x480: focused PEOPLE isn't fully in view and clear of the cue (${JSON.stringify(kb)})`);
      const end = await spineBoxes(page);
      spineRules("spine 1280x480 (focused PEOPLE)", end, { mustFit: false });
      if (!end.cues.up) fail("spine 1280x480: scrolled to the foot with no cue at the top");
      // A wheel over the middle scrolls it back.
      const box = await page.$eval(".spine-spaces", (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await page.mouse.move(box.x, box.y);
      await page.mouse.wheel({ deltaY: -400 });
      await sleep(400);
      const wheeled = await spineBoxes(page);
      if (wheeled.scrollTop >= end.scrollTop) fail(`spine 1280x480: a wheel over the spine didn't scroll it (${end.scrollTop} -> ${wheeled.scrollTop})`);
    }
    // Tall and phone: the old rows.
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await page.setViewport({ width: w, height: h });
      await gotoReady(page, `${base}/`);
      await settled(page, "main");
      if (w <= 760) { await page.click("main .menu-btn"); await sleep(300); }
      await page.screenshot({ path: join(outDir, `spine-${w}x${h}.png`) });
      const s = await spineBoxes(page);
      log(`spine ${w}x${h}: heights ${s.entries.map((e) => e.height).join("/")}`);
      const short = s.entries.filter((e) => e.height < 56);
      if (short.length) fail(`spine ${w}x${h}: rows changed (${short.map((e) => `${e.name} ${e.height}`).join(", ")}; want 56 and up)`);
      // The phone's 56 px drawer column is card #40's "nothing changes" side: its label widths are logged, not judged.
      spineRules(`spine ${w}x${h}`, s, { mustFit: false, labelsInside: w > 760 });
    }
    const errs = errors.filter((e) => !/401|favicon/.test(e));
    if (errs.length) fail(`spine: browser errors ${errs.join(" | ")}`);
    await page.browser().close();
  }
  if (ONLY === "spine") return;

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
  if (ONLY === "spine") console.log(`SHELL PAGES PASS (spine step only): the spine fits at 1280 x 551 to 720 with no scrollbar, rows at least 32 px; at 480 no bar, the edge cues, focus and the wheel; 1440 x 900 and 390 x 844 unchanged (shots in ${outDir})`);
  else console.log(`SHELL PAGES PASS: the spine on short screens (card #40); PROFILE, YOUR AGENTS, my Corner and someone else's in the shell at ${WIDTHS.join(", ")} px (spine, lit item, bell, ☰ on a phone, no sideways scroll); + NEW AGENT on screen at 1280x551, the count once, no SIGN OUT by SAVE, Back to PEOPLE, no tour over the first click (shots in ${outDir})`);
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
