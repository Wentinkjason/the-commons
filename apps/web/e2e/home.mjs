// What: browser check for the home page (PHASE1-SPEC "Home page", 2026-12-02) against the REAL API, plus mock mode.
// Two people sign up: the first sees the load screen, then home with the no-rooms art; makes a room (the empty room says
// "Say hi"), finds it under YOUR ROOMS, makes it public; the second finds it under WHAT'S HOT and NEW ROOMS and joins
// from home; both see each other under WHO'S ONLINE and a third person who shares no room sees neither (nor is seen);
// the card's unread rises when the other posts and clears on open; moving home -> room -> home opens no second socket;
// an unknown address is the error page with a way home; a reload on a room address comes back to that room. The load
// screen leaves when the data is in, after 4 s when the room list hangs, and gives way to the error page when it fails.
// The whole flow runs at 1440 and at 390 (the phone: the room list is a drawer); then home, the load screen and the
// error page are checked and photographed at all five widths (344, 390, 768, 1024, 1440): no sideways scroll, every
// control within the screen's width.
// Repair (2026-12-02, reviewers): YOUR ROOMS' order after time in a room (a message elsewhere, then my own post);
// WHO'S ONLINE after a socket gap (the dials blocked while the other person leaves); an 80-character DM name keeps the
// inner scrollers from scrolling sideways; on a phone JOIN / OPEN and ALL PUBLIC ROOMS are >= 40 px tall and a refused
// JOIN (an intercepted 429) shows its sentence on screen; a failed public read offers RETRY; every sign-up waits for
// the load screen to go (a click under it never submitted the form: the old intermittent timeout).
// Repair (2026-12-02, verifiers): the load screen and a click: while it covers the page a real click on a control under
// it lands on the picture and does nothing; from the moment it starts to leave (the fade) the same spot is the control's
// (step 9b, at 1440 where the rail shows). WHO'S ONLINE when a tab is sent to another address without closing it: the
// other person's list drops it within 30 s (step 6b2). The waits use the shared e2e/lib/load-screen.mjs.
// Repair (2026-12-02, testers + verifiers): step 9b also presses real keys: while the picture covers the page the app's
// root is inert and Tab reaches nothing under it (Tab then Enter used to open a rail link). And 9b no longer depends on
// the machine's speed: its probe is installed before the navigation and the room list is held until the check releases
// it (underThePicture). `--probe=N` runs step 9b alone N times in a row.
// Rotation (2026-12-03): the load screen and the no-rooms art now rotate (src/art/registry.ts); this check forces the
// pick with ?art= (artFlag: at a phone's width the robot alone at the chess board, wider the chess game; the wave for
// the empty home) and fails if the load screen shows anything else, so it proves what it proved before with a known
// picture. e2e/art.mjs covers the rotation itself. Since 2026-12-04 the load screen is the owner's Cozy Office at every
// width (LOAD_ART), forced the same way; the chess game is the GAMES cutscene (e2e/cutscene.mjs checks cutscenes).
// Why: the slice's "done" is this check; the rules are unit-tested (src/home/*.test.ts, api live/presence.test.ts).
// How: like public-rooms.mjs it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite
// preview` take free ephemeral ports it picks (never a protected one), Chrome runs headless on throwaway profiles in
// temp folders, and at the end it stops only the processes it started, by pid, and removes its temp folders. The room
// list's GET is held or failed per page through puppeteer's request interception (nothing else is touched).
// Run:   node apps/web/e2e/home.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/home.mjs --mockups    (screenshots into docs/mockups instead of a temp folder)
// Output: home-<w>.png, home-load-<w>.png, home-error-<w>.png, plus flow shots; prints "HOME PASS" or "HOME FAIL: ...".
// Stale when: the labels change (selectors are class names, headings and button text), or the routes move.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { build, preview } from "vite";
import { clickLandsOn, gotoReady, signedIn } from "./lib/load-screen.mjs";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-home-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const SIZES = [[344, 882], [390, 844], [768, 1000], [1024, 768], [1440, 900]];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[home ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-home-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Rotation (2026-12-03): the load screen and the empty home pick a picture per page load (src/art/picker.ts). This check
 * forces a known one with ?art= (kept for the tab), the one each place would suit at that width, so it can say which
 * picture it saw and the screenshots stay comparable from run to run. e2e/art.mjs checks the others.
 */
const LOAD_ART = () => "cozy-office"; // every width since 2026-12-04 (the owner, TG 37057)
const artFlag = (w) => `art=load:${LOAD_ART(w)},empty-home:robot-wave,empty-room:robot-chess-alone`;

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

async function waitFor(url, ms = 180_000) { // 180 s: a loaded machine took over 60 s to start the API (2026-12-02)
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${url}`);
}

/**
 * A throwaway browser. `hold` controls the page's GET /api/v1/rooms: {ms} delays it, {fail: true} answers 500, null
 * lets it through. window.__sockets lists the app's WebSockets; window.__load records the load screen's life.
 */
async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  // Motion on unless a step asks otherwise (2026-12-03): Chrome takes prefers-reduced-motion from Windows, and a remote
  // desktop session into RenBox turns Windows animations off, so the forced load animation read as its still frame and
  // this check failed twice with nothing wrong in the site. The reduced-motion step below still sets "reduce" itself.
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  await page.evaluateOnNewDocument(() => {
    const Real = window.WebSocket;
    window.__sockets = [];
    // window.__blockWs: new dials go to a closed port and fail (a socket gap the check controls; nothing binds it).
    window.__blockWs = false;
    window.WebSocket = class extends Real {
      constructor(url, protocols) { super(window.__blockWs ? "ws://127.0.0.1:9/blocked" : url, protocols); window.__sockets.push(this); }
    };
    // The load screen's life: when it was first seen and when it was last seen in the page.
    window.__load = { seen: 0, gone: 0, fade: false };
    const t0 = performance.now();
    const watch = () => {
      const on = !!document.querySelector(".loadscreen");
      if (on && !window.__load.seen) window.__load.seen = Math.round(performance.now() - t0) || 1;
      if (document.querySelector(".loadscreen.leaving")) window.__load.fade = true;
      if (!on && window.__load.seen && !window.__load.gone) window.__load.gone = Math.round(performance.now() - t0);
    };
    new MutationObserver(watch).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  });
  const ctl = { hold: null, refuseJoin: false, failPublic: false };
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (ctl.hold && req.method() === "GET" && u.pathname === "/api/v1/rooms") {
      const h = ctl.hold;
      if (h.fail) return void req.respond({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Internal error" }) });
      // {until: promise}: held until the check says so (step 9b), however slow the machine is.
      if (h.until) return void h.until.then(() => req.continue().catch(() => undefined));
      return void setTimeout(() => req.continue().catch(() => undefined), h.ms);
    }
    // A refused JOIN (the limiter's 429) and a failed read of the public lists, on demand.
    if (ctl.refuseJoin && req.method() === "POST" && u.pathname.startsWith("/api/v1/rooms/") && u.pathname.endsWith("/join")) {
      return void req.respond({ status: 429, contentType: "application/json", body: JSON.stringify({ error: "You're joining rooms too fast; try again in a minute" }) });
    }
    if (ctl.failPublic && req.method() === "GET" && u.pathname === "/api/v1/rooms/public") {
      return void req.respond({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Internal error" }) });
    }
    req.continue().catch(() => undefined);
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500 && !ctl.hold?.fail && !ctl.failPublic) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors, ctl };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t || el.textContent?.includes(t)),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, name, email, { waitGone = true } = {}) {
  // Repair (2026-12-02, reviewer): a cold load of /signup shows the load screen (a full-screen layer that takes the
  // clicks) until the session check answers; a click on CREATE ACCOUNT under it never submitted the form.
  await page.waitForFunction(() => !document.querySelector(".loadscreen"), { timeout: T });
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "home-page-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  // Repair (2026-12-02, under load): then off /signup and the picture gone, so the caller's next click isn't under it
  // (step 1 looks at the picture itself and passes waitGone: false).
  if (waitGone) await signedIn(page);
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** No inner scroller scrolls sideways (the document can fit while .home-body scrolls inside it). */
async function innerFits(page, sels, what) {
  for (const sel of sels) {
    const fits = await page.$$eval(sel, (els) => els.map((el) => ({ sw: el.scrollWidth, cw: el.clientWidth })));
    if (!fits.length) throw new Error(`${what}: nothing matches ${sel}`);
    for (const f of fits) if (f.sw > f.cw + 1) throw new Error(`${what}: ${sel} scrolls sideways (scrollWidth ${f.sw} > ${f.cw})`);
  }
}

/** Every element matching `sel` is at least `min` px tall (a thumb's target on a phone); the smallest height back. */
async function tallEnough(page, sel, min, what) {
  const hs = await page.$$eval(sel, (els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
  if (!hs.length) throw new Error(`${what}: nothing matches ${sel}`);
  if (hs.some((x) => x < min)) throw new Error(`${what}: ${sel} heights ${hs.join(",")} (want >= ${min})`);
  return Math.min(...hs);
}

/** Every element matching `sel` (at least one) lies within the screen's width (it may be below the fold: it scrolls). */
async function withinWidth(page, sel, what) {
  const boxes = await page.$$eval(sel, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, w: innerWidth, vis: b.width > 0 && b.height > 0 };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const r of boxes) {
    if (!r.vis) throw new Error(`${what}: ${sel} has no size`);
    if (r.l < -0.5 || r.r > r.w + 0.5) throw new Error(`${what}: ${sel} at [${r.l},${r.r}] outside 0..${r.w}`);
  }
  return boxes.length;
}

/** Every element matching `sel` wholly on screen (both axes). */
async function onScreen(page, sel, what) {
  const boxes = await page.$$eval(sel, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: innerWidth, h: innerHeight, vis: b.width > 0 && b.height > 0 };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const r of boxes) {
    if (!r.vis) throw new Error(`${what}: ${sel} has no size`);
    if (r.l < -0.5 || r.t < -0.5 || r.r > r.w + 0.5 || r.b > r.h + 0.5) throw new Error(`${what}: ${sel} at [${r.l},${r.t},${r.r},${r.b}] outside ${r.w}x${r.h}`);
  }
}

const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);
/**
 * A DM from `from` to `to` (2026-12-05, blocks' decision 8, met at the mod-controls merge): people who share only a
 * public room get a request (202), so `to` accepts it from GET /dms/requests; either way the DM is there after.
 */
async function openDm(from, to) {
  const toId = (await api(to, "GET", "me")).body.id;
  const fromId = (await api(from, "GET", "me")).body.id;
  const dm = await api(from, "POST", "dms", { userId: toId });
  if (dm.status === 201 || dm.status === 200) return dm;
  if (dm.status !== 202) return dm;
  const list = await api(to, "GET", "dms/requests");
  const req = list.body?.requests?.find((r) => r.from?.id === fromId);
  if (!req) return { status: 0, body: { error: "no request to accept", list: list.body } };
  return api(to, "POST", `dms/requests/${req.id}/accept`);
}
const sectionText = (page, id) => page.$eval(`[aria-labelledby="${id}"]`, (e) => e.textContent ?? "");
const waitSection = (page, id, text, ms = T) =>
  page.waitForFunction((i, t) => document.querySelector(`[aria-labelledby="${i}"]`)?.textContent?.includes(t), { timeout: ms }, id, text);
const atHome = (page) => page.waitForFunction(() => location.pathname === "/" && !!document.querySelector(".home .home-body"), { timeout: T });

/** The rail's ⌂ HOME (through the ☰ drawer when the rail is a drawer). */
async function goHome(page) {
  const link = await page.$(".home-link");
  const shown = link && await link.evaluate((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.left >= 0 && b.right <= innerWidth; });
  if (!shown) {
    await clickAgain(page, 'button[aria-label="Open rooms"]');
    await page.waitForSelector(".drawer-rooms .home-link");
    await sleep(300); // the drawer's slide
  }
  await clickAgain(page, ".home-link");
  await atHome(page);
}

/**
 * Click `sel`, querying again if the element was replaced between the query and the click (the page re-renders as live
 * events and loads land: a room's "loading" pane and its room view each have their own ☰).
 */
async function clickAgain(page, sel) {
  for (let i = 0; ; i++) {
    try { await page.click(sel); return; } catch (e) { if (i >= 5) throw e; await sleep(250); }
  }
}

async function startReal() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: tmp("pglite"), PORT: String(apiPort) }, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}\n${out.slice(-2000)}`); });
  children.push(child);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.real: VITE_MOCK=0
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: {
      port: webPort, strictPort: true, host: "127.0.0.1",
      proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } },
    },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${webPort}`;
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${child.pid}) + preview :${webPort} up`);
  return { base };
}

/**
 * Hold the load screen up until the check says so (repair 2026-12-02, under load: the photographs of the picture held
 * the room list on a 1.2 / 1.5 s timer, and on a loaded machine the picture had started to leave, or was gone, before
 * the check measured it: ".loadscreen-card has no size" at 1024). The room list is held until release(), and in pages
 * loaded meanwhile the load gate's 4 s cap timer is stretched (its setTimeout(…, 4000): the cap is step 9's check), so
 * the picture stays until release however slow the machine is. Call before the navigation the picture belongs to.
 */
async function holdPicture(who) {
  let release;
  who.ctl.hold = { until: new Promise((r) => { release = r; }) };
  const script = await who.page.evaluateOnNewDocument(() => {
    const realSetTimeout = window.setTimeout;
    window.__stretchCap = true;
    window.setTimeout = function (fn, ms, ...rest) { return realSetTimeout.call(window, fn, window.__stretchCap && ms === 4000 ? 600_000 : ms, ...rest); };
  });
  return async () => {
    release();
    who.ctl.hold = null;
    // The page lives on (a sign-in is no reload): stop stretching in it too, or its socket's 4 s reconnect backoff
    // would wait 10 minutes (step 6c timed out on exactly that before this line).
    await who.page.evaluate(() => { window.__stretchCap = false; }).catch(() => undefined);
    await who.page.removeScriptToEvaluateOnNewDocument(script.identifier).catch(() => undefined);
  };
}

/**
 * Step 9b: what the picture lets through, by mouse and by keyboard. With the room list held, the picture covers the page:
 * the app's root is inert; Tab presses reach no control under it (it used to reach the rail's links, and Enter opened
 * one: tester report 2026-12-02); a real click at the middle of the spine's ME button lands on the picture and does
 * nothing. The moment the picture starts to leave (its class "leaving") the root is no longer inert and that spot is the
 * button's; a real click there opens the me menu.
 * Sturdy on a loaded machine (repair 2026-12-02: the old step's wait on window.__fadeHit timed out 3 of 3 runs under
 * load): (1) the probe that records the first frame of the fade is installed with evaluateOnNewDocument BEFORE the
 * navigation, so no class change can happen before it exists (the old one was installed by page.evaluate after the
 * picture was up and could miss it); (2) the room list is held until this function releases it (the old 2.5 s timer
 * ran while a slow machine was still on the covering checks, so the picture could start to leave before the probe was
 * in); (3) in the probe's page the load gate's 4 s cap is stretched (only its 4000 ms timers), so the picture stays up
 * until the release, not until the clock runs out. The cap itself is step 9's check. Returns one line for the log.
 */
// SPACES-SPEC S1 (2026-12-03): the control under the picture is the spine's ME button (it was the rail's AGENTS link, which
// moved into the me menu). Like AGENTS it sits at a foot, so it doesn't move when the held room list arrives and pushes
// the rail's links down (BROWSE ROOMS did: the click at the old spot opened a room). "Opened" is now the me menu.
const UNDER = ".rail-left .spine-me";
const menuOpen = () => !!document.querySelector(".me-menu");
async function underThePicture(A, base) {
  const { page } = A;
  // The fade this step checks exists only without prefers-reduced-motion. Headless Chrome takes that setting from
  // Windows ("Animation effects" off reads as reduce), and with it the picture goes at once with no "leaving" frame:
  // 2026-12-03 every run failed here with phases ["covering","none"] on a machine set that way. So this step asks for
  // no preference itself; the reduced-motion path keeps its own check (the emulated pair near the end of the flow).
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  let release;
  A.ctl.hold = { until: new Promise((r) => { release = r; }) };
  const probe = await page.evaluateOnNewDocument((sel) => {
    const realSetTimeout = window.setTimeout;
    window.__stretchCap = true;
    window.setTimeout = function (fn, ms, ...rest) { return realSetTimeout.call(window, fn, window.__stretchCap && ms === 4000 ? 600_000 : ms, ...rest); };
    const p = (window.__probe = { fadeHit: "not seen", inertAtFade: null, phases: [] });
    const t0 = performance.now();
    let last = "";
    new MutationObserver(() => {
      const ls = document.querySelector(".loadscreen");
      const phase = !ls ? "none" : ls.classList.contains("leaving") ? "leaving" : "covering";
      if (phase !== last && (last || phase !== "none")) { p.phases.push(`${phase}@${Math.round(performance.now() - t0)}ms`); last = phase; }
      if (phase !== "leaving" || p.fadeHit !== "not seen") return;
      const el = document.querySelector(sel);
      if (!el) { p.fadeHit = `no ${sel}`; return; }
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      p.fadeHit = hit?.closest(".loadscreen") ? "picture" : hit && el.contains(hit) ? "control" : `other: ${hit?.className}`;
      p.inertAtFade = !!document.getElementById("root")?.inert;
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  }, UNDER);
  try {
    await page.goto(`${base}/`);
    await page.waitForSelector(".loadscreen:not(.leaving)");
    await page.waitForSelector(UNDER);
    // The keyboard: real Tab presses from the top of the page; any focus inside the app's root is a control under the
    // picture. If one is the ME button, Enter is pressed on it as a person would (AGENTS opened /agents before the fix).
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    const reached = [];
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      const f = await page.evaluate((sel) => {
        const a = document.activeElement;
        if (!a || a === document.body || !document.getElementById("root")?.contains(a)) return null;
        return { what: a.getAttribute("aria-label") || a.textContent?.trim().slice(0, 30) || a.tagName, agents: a.matches(sel) };
      }, UNDER);
      if (!f) continue;
      reached.push(f.what);
      if (f.agents) { await page.keyboard.press("Enter"); break; }
    }
    if (!reached.length) await page.keyboard.press("Enter");
    await sleep(300);
    const afterKeys = await page.evaluate(() => ({ path: location.pathname, menu: !!document.querySelector(".me-menu"), covering: !!document.querySelector(".loadscreen:not(.leaving)") }));
    if (reached.length || afterKeys.path !== "/" || afterKeys.menu) {
      throw new Error(`while the load screen covers the page, Tab reached ${reached.length} control(s) under it (${reached.join(" | ")}) and Enter left the page at ${afterKeys.path}${afterKeys.menu ? " with the me menu open" : ""}`);
    }
    if (!afterKeys.covering) throw new Error(`the load screen left before the keyboard check ended (phases ${JSON.stringify(await page.evaluate(() => window.__probe?.phases))})`);
    const inert = await page.evaluate(() => !!document.getElementById("root")?.inert);
    if (!inert) throw new Error("while the load screen covers the page, the app's root is not inert");
    // The mouse.
    const covering = await clickLandsOn(page, UNDER);
    if (covering !== "picture") throw new Error(`while the load screen covers the page, a click on ME lands on: ${covering}`);
    const spot = await page.$eval(UNDER, (el) => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
    await page.mouse.click(spot.x, spot.y);
    await sleep(300);
    const stillThere = await page.evaluate(() => ({ path: location.pathname, menu: !!document.querySelector(".me-menu"), covering: !!document.querySelector(".loadscreen:not(.leaving)") }));
    if (stillThere.path !== "/" || stillThere.menu) throw new Error(`a click under the covering load screen reached the control (now at ${stillThere.path}, me menu ${stillThere.menu ? "open" : "shut"})`);
    if (!stillThere.covering) throw new Error(`the load screen left before the blocked click could be checked (phases ${JSON.stringify(await page.evaluate(() => window.__probe?.phases))})`);
    // Release the room list: the picture starts to leave; the probe saw that first frame.
    release();
    await page.waitForFunction(() => window.__probe.fadeHit !== "not seen" || window.__probe.phases.at(-1)?.startsWith("none"), { timeout: T })
      .catch(async () => { throw new Error(`the fade never began after the release (phases ${JSON.stringify(await page.evaluate(() => window.__probe?.phases))})`); });
    const p = await page.evaluate(() => window.__probe);
    if (p.fadeHit !== "control") throw new Error(`once the load screen starts to leave, a click on ME lands on: ${p.fadeHit} (phases ${JSON.stringify(p.phases)})`);
    if (p.inertAtFade) throw new Error("the app's root was still inert at the first frame of the fade");
    await page.mouse.click(spot.x, spot.y);
    await page.waitForFunction(menuOpen, { timeout: T });
    await page.keyboard.press("Escape");
    return `the load screen, a click and the keyboard: covering, the root was inert, 25 Tab presses reached no control under it and Enter did nothing, a real click on ME landed on the picture; at the first frame of the fade (phases ${p.phases.join(" ")}) the root was not inert and the spot was the button's, and the click opened the me menu`;
  } finally {
    release();
    A.ctl.hold = null;
    await page.evaluate(() => { window.__stretchCap = false; }).catch(() => undefined);
    await page.removeScriptToEvaluateOnNewDocument(probe.identifier).catch(() => undefined);
    // Back to the page-wide pin set at launch (no-preference), not the machine's own: on a remote-desktop session the
    // machine's own reads as reduce and every later step would see the still frame (merge of D3 into main, 2026-12-03).
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]).catch(() => undefined);
    await gotoReady(page, `${base}/`).catch(() => undefined);
  }
}

/** The whole flow at one width (1440: the rail shows; 390: the rail is a drawer). Fresh people each time. */
async function realFlow(base, [w, h]) {
  const stamp = `${Date.now()}`.slice(-6);
  const roomName = `home room ${w} ${stamp.slice(-4)}`;
  const A = await browserAt(`a-${w}`, { width: w, height: h });
  const B = await browserAt(`b-${w}`, { width: w, height: h });
  const C = await browserAt(`c-${w}`, { width: w, height: h });
  const names = { A: `Avery${w}`, B: `Blake${w}`, C: `Casey${w}` };

  // 1. Sign-up: the load screen (its room list held until it is photographed), then home with the no-rooms art.
  const releaseA = await holdPicture(A);
  await A.page.goto(`${base}/signup?${artFlag(w)}`);
  await A.page.waitForFunction(() => !document.querySelector(".loadscreen"), { timeout: T }); // a cold load of /signup leaves at once
  await signup(A.page, names.A, `avery-${w}-${stamp}@example.test`, { waitGone: false });
  await A.page.waitForSelector(".loadscreen");
  // The sign-up moves the page inside the app (no new load), so the load screen's pick is the one made on /signup.
  await A.page.waitForFunction(() => document.querySelector(".loadscreen img")?.currentSrc, { timeout: T });
  const shot = await A.page.$eval(".loadscreen img", (i) => ({ src: i.currentSrc, alt: i.getAttribute("alt") }));
  if (!shot.src.endsWith(`/art/${LOAD_ART(w)}.webp`)) throw new Error(`the load screen at ${w} showed ${shot.src}, not the forced ${LOAD_ART(w)}`);
  await A.page.screenshot({ path: join(outDir, `home-flow-load-${w}.png`) });
  await releaseA();
  await atHome(A.page);
  await A.page.waitForFunction(() => !document.querySelector(".loadscreen"), { timeout: T });
  await A.page.waitForSelector('.home .empty-state img[src="/art/robot-wave.webp"]'); // the wave, forced (artFlag)
  const emptyButtons = await A.page.$$eval(".home .empty-actions .btn", (els) => els.map((e) => e.textContent.trim()));
  if (!emptyButtons.includes("BROWSE ROOMS") || !emptyButtons.includes("+ NEW ROOM")) throw new Error(`no-rooms buttons: ${emptyButtons}`);
  log(`${w}: ${names.A} signed up: the load screen showed (${shot.src.split("/").pop()}, alt "${shot.alt}") until the room list came, then home with the no-rooms art and ${emptyButtons.join(" + ")}`);

  // 2. + NEW ROOM from the empty state: the room opens and says "Say hi"; HOME shows it under YOUR ROOMS.
  await clickText(A.page, ".home .empty-actions button", "+ NEW ROOM");
  await A.page.type('input[aria-label="New room name"]', roomName);
  await clickText(A.page, ".home-newroom button", "CREATE");
  await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  const roomId = A.page.url().split("/r/")[1];
  await A.page.waitForFunction(() => document.querySelector(".feed .empty-state")?.textContent?.includes("Say hi"), { timeout: T });
  await A.page.screenshot({ path: join(outDir, `home-flow-empty-room-${w}.png`) });
  await goHome(A.page);
  await waitSection(A.page, "home-yours", `#${roomName}`);
  const card = await A.page.$eval(".home-card", (c) => ({ text: c.textContent, cover: c.querySelector("img")?.getAttribute("src") }));
  if (!card.text.includes("PRIVATE")) throw new Error(`the card: ${card.text}`);
  log(`${w}: + NEW ROOM made #${roomName}; the empty room said "Say hi"; HOME shows its card (cover ${card.cover}, PRIVATE)`);

  // 3. Public, through the API's switch (the ⚙ menu's confirm is public-rooms.mjs's); the card's tag follows live.
  const pub = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true });
  if (pub.status !== 200) throw new Error(`make public: ${JSON.stringify(pub)}`);
  await A.page.waitForFunction(() => document.querySelector(".home-card .vis-tag")?.textContent === "PUBLIC", { timeout: T });
  // Repair (2026-12-02, verifier): WHAT'S HOT and NEW ROOMS read again when one of my rooms changes visibility, so the
  // room appears in them on this page with no reload.
  await waitSection(A.page, "home-hot", `#${roomName}`);
  await waitSection(A.page, "home-new", `#${roomName}`);

  // 4. Blake signs up, finds it under WHAT'S HOT and NEW ROOMS, joins from home.
  await B.page.goto(`${base}/signup`);
  await signup(B.page, names.B, `blake-${w}-${stamp}@example.test`);
  await atHome(B.page);
  await waitSection(B.page, "home-hot", `#${roomName}`);
  await waitSection(B.page, "home-new", `#${roomName}`);
  const joinLabel = `Join #${roomName}`;
  const joins = await B.page.$$eval(`button[aria-label="${joinLabel}"]`, (els) => els.length);
  if (joins !== 2) throw new Error(`JOIN buttons for the room on Blake's home: ${joins}`);
  // Repair (2026-12-02, verifier): a NEW ROOMS row says when the room was made; WHAT'S HOT's says when it was active.
  const rowText = (id) => B.page.$$eval(`[aria-labelledby="${id}"] .browse-room`, (els, n) => els.find((e) => e.textContent.includes(n))?.textContent ?? "", `#${roomName}`);
  const newRow = await rowText("home-new");
  const hotRow = await rowText("home-hot");
  if (!newRow.includes("NEW TODAY") || newRow.includes("ACTIVE")) throw new Error(`the NEW ROOMS row: ${newRow}`);
  if (!hotRow.includes("ACTIVE")) throw new Error(`the WHAT'S HOT row: ${hotRow}`);
  await B.page.screenshot({ path: join(outDir, `home-flow-hot-${w}.png`) });
  await B.page.click(`[aria-labelledby="home-hot"] button[aria-label="${joinLabel}"]`);
  await B.page.waitForFunction((r) => location.pathname === `/r/${r}`, { timeout: T }, roomId);
  await goHome(B.page);
  await waitSection(B.page, "home-yours", `#${roomName}`);
  await B.page.waitForFunction((l) => document.querySelectorAll(`button[aria-label="${l}"]`).length === 2, { timeout: T }, `Open #${roomName}`)
    .catch(async () => { throw new Error(`after joining, OPEN buttons on Blake's home: ${await B.page.$$eval(`button[aria-label="Open #${roomName}"]`, (els) => els.length)}`); });
  log(`${w}: ${names.B} saw #${roomName} under WHAT'S HOT and NEW ROOMS (JOIN in both), joined from HOT, and home now says OPEN in both`);

  // 5. WHO'S ONLINE: each sees the other; Casey (no shared room) sees neither and neither sees Casey.
  await C.page.goto(`${base}/signup`);
  await signup(C.page, names.C, `casey-${w}-${stamp}@example.test`);
  await atHome(C.page);
  await waitSection(A.page, "home-online", names.B);
  await waitSection(B.page, "home-online", names.A);
  await waitSection(C.page, "home-online", "Nobody else is here right now");
  await sleep(1500); // presence events have had time to arrive (they never should, for Casey)
  const cOnline = await sectionText(C.page, "home-online");
  const cBody = await C.page.evaluate(() => document.body.textContent);
  for (const n of [names.A, names.B]) if (cOnline.includes(n) || cBody.includes(n)) throw new Error(`Casey's page names ${n}`);
  for (const p of [A.page, B.page]) if ((await sectionText(p, "home-online")).includes(names.C)) throw new Error(`Casey is listed online to someone who shares no room with her`);
  const cList = await api(C.page, "GET", "presence");
  if (cList.status !== 200 || cList.body.people.length || cList.body.agents.length) throw new Error(`Casey's GET /presence: ${JSON.stringify(cList)}`);
  await A.page.screenshot({ path: join(outDir, `home-flow-online-${w}.png`) });
  log(`${w}: WHO'S ONLINE: ${names.A} sees ${names.B}, ${names.B} sees ${names.A}; ${names.C} sees "${cOnline.replace(/\s+/g, " ").trim().slice(0, 60)}" and neither name anywhere, nor is she listed; her GET /presence is empty`);

  // 6. Unread on the card: Blake posts while Avery is home; the card's badge rises; opening the room clears it.
  const sockets0 = await A.page.evaluate(() => window.__sockets.length);
  await B.page.click(`.home-card[aria-label^="#${roomName}"]`);
  await B.page.waitForFunction((r) => location.pathname === `/r/${r}`, { timeout: T }, roomId);
  const box = `textarea[aria-label="Message #${roomName}"]`;
  await B.page.waitForSelector(box);
  await B.page.type(box, "hello from the hot list");
  await B.page.keyboard.press("Enter");
  await A.page.waitForFunction(() => document.querySelector(".home-card .home-unread")?.textContent === "1", { timeout: T });
  await A.page.screenshot({ path: join(outDir, `home-flow-unread-${w}.png`) });
  await A.page.click(".home-card");
  await A.page.waitForFunction((r) => location.pathname === `/r/${r}`, { timeout: T }, roomId);
  await A.page.waitForFunction(() => document.querySelector(".feed")?.textContent?.includes("hello from the hot list"), { timeout: T });
  await goHome(A.page);
  await waitSection(A.page, "home-yours", `#${roomName}`);
  await sleep(500);
  if (await A.page.$(".home-card .home-unread")) throw new Error("the card's unread didn't clear after opening the room");
  const sockets1 = await A.page.evaluate(() => window.__sockets.length);
  const openNow = await A.page.evaluate(() => window.__sockets.filter((s) => s.readyState === 1).length);
  if (sockets1 !== sockets0 || openNow !== 1) throw new Error(`home -> room -> home opened ${sockets1 - sockets0} new socket(s); open now ${openNow}`);
  log(`${w}: ${names.B} posted; ${names.A}'s card read 1 unread, opening the room cleared it; home -> room -> home kept the one socket (${sockets1} made in all, ${openNow} open)`);

  // 6b. Repair (2026-12-02): YOUR ROOMS is most recent activity first after time spent in a room. Avery makes a second
  // room (it lists first: it just appeared), opens it; Blake posts in the first room meanwhile; HOME puts the first room
  // first. Then Avery posts in the second room herself; HOME puts it first again.
  const otherName = `${roomName} two`;
  const made = await api(A.page, "POST", "rooms", { name: otherName, visibility: "private" });
  if (made.status !== 201) throw new Error(`a second room: ${JSON.stringify(made)}`);
  const otherId = made.body.id;
  const firstCard = () => A.page.$eval(".home-card .home-card-name", (e) => e.textContent);
  /** Open a room from its card; on a phone the drawer HOME came through may still be sliding shut, so click again. */
  const openCard = async (name, id) => {
    for (let i = 0; ; i++) {
      await A.page.click(`.home-card[aria-label^="#${name}"]`);
      const there = await A.page.waitForFunction((r) => location.pathname === `/r/${r}`, { timeout: 2000 }, id).then(() => true, () => false);
      if (there) return;
      if (i >= 4) throw new Error(`clicking the #${name} card never opened it (at ${new URL(A.page.url()).pathname})`);
    }
  };
  await waitSection(A.page, "home-yours", `#${otherName}`);
  await openCard(otherName, otherId);
  const posted = await api(B.page, "POST", `rooms/${roomId}/messages`, { body: "while you were in the other room" });
  if (posted.status !== 201) throw new Error(`Blake's post: ${JSON.stringify(posted)}`);
  await sleep(1000); // the event reaches Avery's open room page
  await goHome(A.page);
  await waitSection(A.page, "home-yours", `#${otherName}`);
  const afterOther = await firstCard();
  if (afterOther !== `#${roomName}`) throw new Error(`after a message in #${roomName} while #${otherName} was open, home's first card is ${afterOther}`);
  await openCard(otherName, otherId);
  const otherBox = `textarea[aria-label="Message #${otherName}"]`;
  await A.page.waitForSelector(otherBox);
  await A.page.type(otherBox, "my own post");
  await A.page.keyboard.press("Enter");
  await A.page.waitForFunction(() => document.querySelector(".feed")?.textContent?.includes("my own post"), { timeout: T });
  await goHome(A.page);
  await waitSection(A.page, "home-yours", `#${otherName}`);
  const afterMine = await firstCard();
  if (afterMine !== `#${otherName}`) throw new Error(`after my own post in #${otherName}, home's first card is ${afterMine}`);
  log(`${w}: YOUR ROOMS order: a message in #${roomName} while #${otherName} was open put it first on HOME (${afterOther}); my own post in #${otherName} put that first (${afterMine})`);

  // 6b2. Repair (2026-12-02, verifier): WHO'S ONLINE when a tab is sent to another address without being closed. Blake's
  // tab goes elsewhere; Avery's list drops him within 30 s (the page closes its socket on pagehide, and the hub's
  // heartbeat cuts a socket whose close never arrives, apps/api live/heartbeat.test.ts). Then he comes back.
  await waitSection(A.page, "home-online", names.B);
  const awayAt = Date.now();
  await B.page.goto("about:blank");
  await A.page.waitForFunction((n) => !document.querySelector('[aria-labelledby="home-online"]')?.textContent?.includes(n), { timeout: 30_000 }, names.B)
    .catch(async () => { throw new Error(`30 s after ${names.B}'s tab went to another address ${names.A}'s WHO'S ONLINE still reads "${(await sectionText(A.page, "home-online")).replace(/\s+/g, " ").trim()}"`); });
  const awayMs = Date.now() - awayAt;
  if ((await api(A.page, "GET", "presence")).body.people.some((p) => p.name === names.B)) throw new Error(`GET /presence still lists ${names.B} after his tab left`);
  await gotoReady(B.page, `${base}/`);
  await waitSection(A.page, "home-online", names.B);
  log(`${w}: ${names.B}'s tab went to another address (not closed): ${names.A}'s WHO'S ONLINE dropped him after ${awayMs} ms; he came back and is listed again`);

  // 6c. Repair (2026-12-02): WHO'S ONLINE after a socket gap. Avery's socket drops and can't re-dial (window.__blockWs);
  // Blake closes his browser meanwhile and goes offline after the 5 s grace (an event Avery's socket never gets); the
  // socket comes back: Avery's list must drop Blake (it is read again on the reconnect) and match her GET /presence.
  await waitSection(A.page, "home-online", names.B);
  await A.page.evaluate(() => {
    window.__blockWs = true;
    for (const s of window.__sockets) if (s.readyState <= 1) s.close();
  });
  await B.browser.close().catch(() => undefined);
  await sleep(7500); // Blake's grace ends while Avery's socket is down
  await A.page.evaluate(() => { window.__blockWs = false; });
  await A.page.waitForFunction(() => window.__sockets.some((s) => s.readyState === 1), { timeout: 30_000 });
  await A.page.waitForFunction((n) => !document.querySelector('[aria-labelledby="home-online"]')?.textContent?.includes(n), { timeout: 8000 }, names.B)
    .catch(async () => { throw new Error(`after the reconnect ${names.A}'s WHO'S ONLINE still reads "${(await sectionText(A.page, "home-online")).replace(/\s+/g, " ").trim()}"; GET /presence: ${JSON.stringify((await api(A.page, "GET", "presence")).body)}`); });
  const aList = await api(A.page, "GET", "presence");
  if (aList.body.people.some((p) => p.name === names.B)) throw new Error(`GET /presence still lists ${names.B}`);
  log(`${w}: WHO'S ONLINE after a socket gap: ${names.B} left while ${names.A}'s socket was down; after the reconnect her list dropped him ("${(await sectionText(A.page, "home-online")).replace(/\s+/g, " ").trim().slice(0, 60)}")`);

  // 7. An unknown address: the error page with a way home.
  await A.page.goto(`${base}/no-such-place`);
  await A.page.waitForSelector(".error-page");
  await A.page.waitForFunction(() => !document.querySelector(".loadscreen"), { timeout: T });
  const err = await A.page.$eval(".error-page", (e) => e.textContent);
  if (!err.includes("There's nothing at this address.")) throw new Error(`error page says: ${err}`);
  await clickText(A.page, ".error-page a", "GO HOME");
  await atHome(A.page);
  log(`${w}: /no-such-place showed "${err.replace(/\s+/g, " ").trim()}"; GO HOME went home`);

  // 8. A reload on a room address comes back to that room, not home.
  await A.page.goto(`${base}/r/${roomId}`);
  await A.page.waitForSelector(box);
  await A.page.reload();
  await A.page.waitForSelector(box);
  if (new URL(A.page.url()).pathname !== `/r/${roomId}`) throw new Error(`after the reload: ${A.page.url()}`);
  log(`${w}: a reload on /r/<id> came back to #${roomName}`);

  // 9. The load screen's limits: a room list that hangs (8 s) and one that fails.
  A.ctl.hold = { ms: 8000 };
  await A.page.goto(`${base}/`);
  await A.page.waitForFunction(() => window.__load.gone > 0, { timeout: 8000 });
  const capped = await A.page.evaluate(() => window.__load);
  if (capped.gone - capped.seen > 4000 + 450 + 600) throw new Error(`the load screen stayed ${capped.gone - capped.seen} ms over a hung request`);
  A.ctl.hold = { fail: true };
  await A.page.goto(`${base}/`);
  await A.page.waitForSelector(".error-page");
  const failed = await A.page.evaluate(() => ({ load: !!document.querySelector(".loadscreen"), text: document.querySelector(".error-page")?.textContent }));
  if (failed.load) throw new Error("the load screen is still up over a failed load");
  await A.page.screenshot({ path: join(outDir, `home-flow-failed-${w}.png`) });
  A.ctl.hold = null;
  await clickText(A.page, ".error-page button", "TRY AGAIN");
  await atHome(A.page);
  log(`${w}: a hung room list: the load screen left after ${capped.gone - capped.seen} ms; a failed one: the error page ("${failed.text.replace(/\s+/g, " ").trim().slice(0, 50)}…"), TRY AGAIN went home`);

  // 9b. The picture, a click and the keyboard (repairs 2026-12-02). Only where the rail shows (at 390 it is a drawer).
  if (w >= 1024) log(`${w}: ${await underThePicture(A, base)}`);

  for (const who of [A, B, C]) {
    // Expected: the signed-out GET /me before sign-up (401) and the unknown address's... nothing else.
    // And the blocked re-dials of step 6c (ws://127.0.0.1:9/blocked).
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)|500 \(Internal Server Error\)|127\.0\.0\.1:9\/blocked/.test(e));
    if (errs.length) throw new Error(`${who.label} browser errors:\n${errs.join("\n")}`);
  }
  for (const who of [A, B, C]) await who.browser.close().catch(() => undefined);
  return { roomId, roomName };
}

/** Home, the load screen and the error page at the five widths: fit, controls in reach, photographed. */
async function screenSizes(base) {
  const stamp = `${Date.now()}`.slice(-6);
  const P = await browserAt("sizes", { width: 1440, height: 900 });
  const Q = await browserAt("sizes-friend", { width: 1440, height: 900 });
  await P.page.goto(`${base}/signup`);
  await signup(P.page, `Pat${stamp.slice(-3)}`, `pat-${stamp}@example.test`);
  await atHome(P.page);
  await Q.page.goto(`${base}/signup`);
  await signup(Q.page, `Quinn${stamp.slice(-3)}`, `quinn-${stamp}@example.test`);
  await atHome(Q.page);
  // Something in every section: two rooms (one public, one long-named), a DM, a public room Pat isn't in, Quinn online.
  const mk = async (page, name, visibility) => (await api(page, "POST", "rooms", { name, visibility })).body.id;
  const r1 = await mk(P.page, `porch ${stamp.slice(-3)}`, "public");
  await mk(P.page, "maintenance crew lounge north tower boiler room parts and tools night shift west", "private");
  await mk(Q.page, `garden ${stamp.slice(-3)}`, "public");
  const joined = await api(Q.page, "POST", `rooms/${r1}/join`);
  if (joined.status !== 200) throw new Error(`Quinn's join: ${JSON.stringify(joined)}`);
  const dm = await openDm(P.page, Q.page); // a request (they share only the public porch), accepted
  if (dm.status !== 201 && dm.status !== 200) throw new Error(`a DM: ${JSON.stringify(dm)}`);
  // Repair (2026-12-02, reviewer): a DM with a person whose name is the longest allowed (80, one unbroken word) made
  // .home-body scroll sideways at every width while the document itself fit.
  const R = await browserAt("sizes-long", { width: 1440, height: 900 });
  const longName = `${"Featherstonehaugh".repeat(4)}Cholmondeley`; // 80 characters, DISPLAY_NAME_MAX
  await R.page.goto(`${base}/signup`);
  await signup(R.page, longName, `long-${stamp}@example.test`);
  await atHome(R.page);
  const rJoined = await api(R.page, "POST", `rooms/${r1}/join`); // a DM needs a shared room when it is opened
  if (rJoined.status !== 200) throw new Error(`the long name's join: ${JSON.stringify(rJoined)}`);
  const dmLong = await openDm(P.page, R.page);
  if (dmLong.status !== 201 && dmLong.status !== 200) throw new Error(`the long-name DM: ${JSON.stringify(dmLong)}`);
  await R.browser.close().catch(() => undefined);
  // Repair (2026-12-02, verifier): someone with no rooms, for the home empty state's buttons on a phone.
  const E = await browserAt("sizes-empty", { width: 390, height: 844 });
  await E.page.goto(`${base}/signup?${artFlag(390)}`);
  await signup(E.page, `Emmy${stamp.slice(-3)}`, `emmy-${stamp}@example.test`);
  await atHome(E.page);
  const report = [];
  for (const [w, h] of SIZES) {
    await P.page.setViewport({ width: w, height: h });
    // The load screen (a cold load, the room list held so it can be photographed).
    const releaseP = await holdPicture(P);
    await P.page.goto(`${base}/?${artFlag(w)}`);
    await P.page.waitForSelector(".loadscreen:not(.leaving)");
    await noSidewaysScroll(P.page, `load screen ${w}`);
    await onScreen(P.page, ".loadscreen-card", `load screen card ${w}`);
    await P.page.waitForFunction(() => document.querySelector(".loadscreen img")?.currentSrc, { timeout: T });
    const art = await P.page.$eval(".loadscreen img", (i) => i.currentSrc.split("/").pop());
    if (art !== `${LOAD_ART(w)}.webp`) throw new Error(`the load screen at ${w} showed ${art}, not the forced ${LOAD_ART(w)}`);
    await P.page.screenshot({ path: join(outDir, `home-load-${w}.png`) });
    await releaseP();
    await atHome(P.page);
    await P.page.waitForFunction(() => !document.querySelector(".loadscreen"), { timeout: T });
    await waitSection(P.page, "home-online", `Quinn`);
    await P.page.waitForFunction(() => document.querySelectorAll(".home .browse-room").length > 0, { timeout: T });
    await noSidewaysScroll(P.page, `home ${w}`);
    await P.page.waitForFunction((n) => document.querySelector(".home-dms")?.textContent?.includes(n), { timeout: T }, longName);
    await innerFits(P.page, [".home-body", ".home-dms", ".home-pair", ".home-cards"], `home ${w} (an 80-character DM name)`);
    const counts = [];
    for (const sel of [".home-card", ".home-dm", ".home .browse-room .btn", ".home-who", ".home-more", ".home-head .nbell-btn"]) {
      counts.push(`${await withinWidth(P.page, sel, `home ${w}`)} ${sel.replace(/^\.home(-head)? /, "")}`);
    }
    await onScreen(P.page, ".home-head .nbell-btn", `bell ${w}`);
    if (w <= 760) {
      await onScreen(P.page, '.home-head button[aria-label="Open rooms"]', `☰ ${w}`);
      await P.page.click('.home-head button[aria-label="Open rooms"]');
      await sleep(300);
      await onScreen(P.page, ".home-link", `HOME in the drawer ${w}`);
      await onScreen(P.page, ".browse-link:not(.home-link)", `BROWSE in the drawer ${w}`);
      if (w <= 390) {
        // Repair (2026-12-02, verifier): every link in the drawer is thumb-sized.
        // SPACES-SPEC S1: the drawer holds the spine too (its entries and the me menu's avatar, 56 px).
        for (const sel of [".rail-left .roomlink", ".rail-left .browse-link", ".rail-left .spine-link", ".rail-left .spine-me"]) {
          await tallEnough(P.page, sel, 44, `${sel} at ${w}`);
        }
      }
      await P.page.mouse.click(w - 12, Math.round(h / 2)); // the scrim beside the drawer (its centre is under the drawer)
      await P.page.waitForFunction(() => !document.querySelector(".drawer-rooms"), { timeout: T });
      await sleep(300);
    } else {
      await onScreen(P.page, ".home-link", `HOME in the rail ${w}`);
    }
    // The bell's empty panel (the no-notifications art) opens on screen.
    await P.page.click(".home-head .nbell-btn");
    await P.page.waitForSelector(".nbell-panel", { timeout: 5000 }).catch(async () => {
      const at = await P.page.$eval(".home-head .nbell-btn", (b) => {
        const r = b.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { r: [r.left, r.top, r.right, r.bottom], expanded: b.getAttribute("aria-expanded"), top: top?.className, drawer: document.querySelector(".app")?.className };
      });
      await P.page.screenshot({ path: join(outDir, `home-bell-fail-${w}.png`) });
      throw new Error(`the bell didn't open at ${w}: ${JSON.stringify(at)}`);
    });
    await P.page.waitForSelector('.nbell-panel img[src="/art/empty-no-notifications.jpg"]', { timeout: 5000 })
      .catch(async () => { throw new Error(`the bell's panel at ${w}: ${await P.page.$eval(".nbell-panel", (e) => e.outerHTML.slice(0, 600))}`); });
    await onScreen(P.page, ".nbell-panel", `bell panel ${w}`);
    await noSidewaysScroll(P.page, `bell open ${w}`);
    await P.page.screenshot({ path: join(outDir, `home-bell-${w}.png`) });
    await P.page.click('.nbell-panel button[aria-label="Close notifications"]');
    await P.page.evaluate(() => document.querySelector(".home-body")?.scrollTo(0, 0));
    await P.page.screenshot({ path: join(outDir, `home-${w}.png`) });
    // Repair (2026-12-02, reviewers): on a phone, JOIN / OPEN and ALL PUBLIC ROOMS are thumb-sized, and a refused JOIN
    // pressed low in NEW ROOMS says why where the person is looking (the sentence used to sit above both lists).
    let phone = "";
    if (w <= 390) {
      const btnH = await tallEnough(P.page, ".home .browse-room .btn", 40, `JOIN / OPEN at ${w}`);
      const moreH = await tallEnough(P.page, ".home-more", 40, `ALL PUBLIC ROOMS at ${w}`);
      const joins = await P.page.$$('[aria-labelledby="home-new"] button[aria-label^="Join #"]');
      if (!joins.length) throw new Error(`no JOIN in NEW ROOMS at ${w}`);
      P.ctl.refuseJoin = true;
      await joins.at(-1).click(); // puppeteer scrolls it into view first, as a thumb would
      await P.page.waitForSelector('[aria-labelledby="home-new"] .home-join-error');
      await sleep(400);
      await onScreen(P.page, ".home-join-error", `a refused JOIN's sentence at ${w}`);
      P.ctl.refuseJoin = false;
      await P.page.screenshot({ path: join(outDir, `home-join-refused-${w}.png`) });
      phone = `; JOIN / OPEN >= ${btnH} px and ALL PUBLIC ROOMS ${moreH} px tall; a refused JOIN (429) on the last NEW ROOMS row showed its sentence on screen under that row`;
      // Repair (2026-12-02, verifier): YOUR ROOMS on a phone are compact rows (a small square cover at the left), so
      // both of Pat's rooms are on the first screen; the empty state's buttons are thumb-sized.
      await P.page.evaluate(() => document.querySelector(".home-body")?.scrollTo(0, 0));
      const cards = await P.page.$$eval(".home-card", (els) => els.map((e) => {
        const b = e.getBoundingClientRect();
        const c = e.querySelector(".home-cover")?.getBoundingClientRect();
        return { h: Math.round(b.height), bottom: Math.round(b.bottom), coverW: Math.round(c?.width ?? 0), coverH: Math.round(c?.height ?? 0), coverLeft: Math.round((c?.left ?? 0) - b.left) };
      }));
      if (cards.length < 2) throw new Error(`Pat's cards at ${w}: ${cards.length}`);
      for (const c of cards) {
        if (c.h > 80 || c.coverW > 70 || Math.abs(c.coverW - c.coverH) > 1 || c.coverLeft > 4) throw new Error(`a YOUR ROOMS card at ${w} is no compact row: ${JSON.stringify(c)}`);
      }
      if (cards[1].bottom > h) throw new Error(`the second room's card ends at ${cards[1].bottom} px, below the first screen (${h})`);
      await E.page.setViewport({ width: w, height: h });
      await gotoReady(E.page, `${base}/`);
      await E.page.waitForSelector(".home .empty-state .empty-actions .btn");
      const emptyH = await tallEnough(E.page, ".home .empty-actions .btn", 44, `the empty state's buttons at ${w}`);
      await E.page.screenshot({ path: join(outDir, `home-empty-${w}.png`) });
      phone += `; YOUR ROOMS are compact rows (${cards.map((c) => `${c.h} px`).join(", ")}, a ${cards[0].coverW} px square cover at the left), both on the first screen; the empty state's buttons >= ${emptyH} px`;
    }
    // The error page.
    await P.page.goto(`${base}/nowhere-${w}`);
    await P.page.waitForSelector(".error-page");
    // A cold load of a page with no first data: the load screen leaves once the session is known (then its fade).
    await P.page.waitForFunction(() => !document.querySelector(".loadscreen"), { timeout: T });
    await noSidewaysScroll(P.page, `error page ${w}`);
    await withinWidth(P.page, ".error-page .btn", `error page ${w}`);
    await withinWidth(P.page, ".error-art", `error art ${w}`);
    if (w <= 390) await tallEnough(P.page, ".error-page .btn", 44, `the error page's button at ${w}`);
    await P.page.screenshot({ path: join(outDir, `home-error-${w}.png`) });
    report.push(`${w}x${h}: load screen (${art}) fits, card on screen; home: no sideways scroll (the document and .home-body, .home-dms, .home-pair, .home-cards, with an 80-character DM name), within the width: ${counts.join(", ")}${phone}; bell on screen, its empty panel (art) on screen; ${w <= 760 ? "☰ on screen, HOME and BROWSE reachable in the drawer" : "HOME in the rail"}; error page fits with GO HOME`);
  }
  // Repair (2026-12-02, reviewer): a failed read of the public lists says so with RETRY (it left LOADING… for good).
  await P.page.setViewport({ width: 1440, height: 900 });
  P.ctl.failPublic = true;
  // Repair (2026-12-02, under load): wait for the load screen to go before RETRY is pressed. The public lists fail at
  // once (intercepted) while the room list may still be on its way, so on a loaded machine RETRY was pressed under the
  // picture, did nothing, and the wait below timed out (home run 2 of 10 under load, 2026-12-02).
  await gotoReady(P.page, `${base}/`);
  await atHome(P.page);
  await P.page.waitForFunction(() => document.querySelectorAll(".home .home-load-failed").length === 2, { timeout: T });
  if (await P.page.$(".home-pair .home-loading")) throw new Error("a failed public read still shows LOADING…");
  P.ctl.failPublic = false;
  await clickText(P.page, '[aria-labelledby="home-hot"] button', "RETRY");
  await P.page.waitForFunction(() => !document.querySelector(".home-load-failed") && document.querySelectorAll(".home .browse-room").length > 0, { timeout: T });
  report.push("a failed read of the public lists: both sections said so with RETRY, and RETRY filled them");
  // prefers-reduced-motion: the load screen goes with no fade; without it, it fades.
  const fades = {};
  for (const value of ["no-preference", "reduce"]) {
    await P.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value }]);
    P.ctl.hold = { ms: 800 };
    await P.page.goto(`${base}/`);
    await P.page.waitForFunction(() => window.__load.gone > 0, { timeout: T });
    fades[value] = await P.page.evaluate(() => window.__load.fade);
    P.ctl.hold = null;
  }
  if (fades["no-preference"] !== true || fades.reduce !== false) throw new Error(`load screen fades: ${JSON.stringify(fades)}`);
  report.push(`prefers-reduced-motion: the load screen faded without it and went at once with it (${JSON.stringify(fades)})`);
  // Expected: the signed-out GET /me (401), the refused JOINs (429) and the failed public read (500) this check made.
  const errs = [...P.errors, ...Q.errors, ...R.errors].filter((e) => !/401 \(Unauthorized\)|429 \(Too Many Requests\)|500 \(Internal Server Error\)/.test(e));
  if (errs.length) throw new Error(`browser errors at the five widths:\n${errs.join("\n")}`);
  return report;
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 1440, height: 900 });
  // gotoReady, not a bare goto: since the one-loop hold (LOAD_MIN_MS, 2026-12-02) the load screen covers the page for
  // about 2 s even when mock data is in at once, and a click made under it lands on nothing (the page is inert).
  await gotoReady(M.page, `http://127.0.0.1:${port}/`);
  await atHome(M.page);
  await waitSection(M.page, "home-yours", "#hand-project");
  await waitSection(M.page, "home-hot", "#lobby");
  await waitSection(M.page, "home-online", "Sam");
  const cards = await M.page.$$eval(".home-card", (els) => els.length);
  const dms = await M.page.$$eval(".home-dm", (els) => els.length);
  const online = (await sectionText(M.page, "home-online")).replace(/\s+/g, " ").trim();
  await M.page.screenshot({ path: join(outDir, "home-mock.png") });
  await M.page.click('[aria-labelledby="home-hot"] button[aria-label="Join #lobby"]');
  await M.page.waitForFunction(() => location.pathname === "/r/r_lobby", { timeout: T });
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  log(`mock mode: home with ${cards} room cards and ${dms} DMs, WHAT'S HOT lists #lobby, WHO'S ONLINE "${online.slice(0, 90)}"; JOIN #lobby opened it`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  const { base } = await startReal();
  const probeArg = process.argv.find((a) => a.startsWith("--probe="));
  if (probeArg) {
    // node apps/web/e2e/home.mjs --probe=10: step 9b alone, N times in a row on one signed-up person, each result printed.
    const n = Number(probeArg.slice("--probe=".length)) || 1;
    const A = await browserAt("probe", { width: 1440, height: 900 });
    await A.page.goto(`${base}/signup`);
    await signup(A.page, `Probe${`${Date.now()}`.slice(-4)}`, `probe-${Date.now()}@example.test`);
    await atHome(A.page);
    let ok = 0;
    for (let i = 1; i <= n; i++) {
      const t = Date.now();
      try { const line = await underThePicture(A, base); log(`probe ${i}/${n} PASS (${Date.now() - t} ms): ${line}`); ok++; }
      catch (e) { log(`probe ${i}/${n} FAIL (${Date.now() - t} ms): ${e instanceof Error ? e.message : e}`); }
    }
    if (ok !== n) throw new Error(`step 9b passed ${ok} of ${n}`);
    console.log(`HOME PROBE PASS: step 9b passed ${ok} of ${n} in a row`);
  } else {
    for (const size of [[1440, 900], [390, 844]]) await realFlow(base, size);
    for (const line of await screenSizes(base)) log(line);
    await mockFlow();
    console.log("HOME PASS: at 1440 and 390: sign-up showed the load screen then home with the no-rooms art; a room made from home showed \"Say hi\" and its card; made public, a second person found it under WHAT'S HOT and NEW ROOMS and joined from home; each saw the other under WHO'S ONLINE and a third person who shares no room saw neither and wasn't seen; the card's unread rose and cleared; home <-> room kept one socket; an unknown address showed the error page; a reload on a room stayed there; the load screen left at the 4 s cap and gave way to the error page on a failure. Five widths: home, load screen, error page fit. Mock mode.");
  }
} catch (e) {
  failed = true;
  console.error("HOME FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) {
    c.stopping = true;
    if (c.exitCode === null && c.pid) {
      // Our own child by pid (never by name): /T takes tsx's node child with it.
      if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
      else c.kill("SIGTERM");
    }
  }
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
