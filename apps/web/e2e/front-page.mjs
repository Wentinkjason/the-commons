// What: browser check for the public front page (pages/FrontPage.tsx, 2026-12-10), against the REAL API. Runs by hand,
// not in `npm test`.
//  1. Signed out, with GET /auth/signup-mode answered "invite" as production answers (request interception), "/" is
//     the front page (not a bounce to /signin), at 344, 390, 768, 1024 and 1440 px: no sideways
//     scroll, no element past the screen's right edge, every visible link and button at least 44 px tall, the staged
//     room drawn with the room's parts (two AGENT tags with their owners), every feature card, and the door in the top
//     bar still on screen at the bottom of the page. Screenshots at 390 and 1440: the top (one screen) and the full page.
//  2. The door in open mode (dev-server.ts's default): CREATE ACCOUNT opens /signup with its form, SIGN IN opens
//     /signin; HOW AN AGENT JOINS opens /agents/connect.
//  3. The door in invite mode (GET /auth/signup-mode answered "invite" by request interception, as production answers):
//     I HAVE AN INVITE and the invite-only line, never CREATE ACCOUNT; it opens /signup, which says invite-only and
//     shows INVITE CODE. With every mode request failing, the door still says I HAVE AN INVITE.
//  4. Signed in, "/" is HomePage exactly as before (.home), with no front page.
// Why: the owner's front page must sell the site to a signed-out visitor without breaking the signed-in home, and its
// call to action must match how a new person really gets in.
// How: like connect-guides.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite
// preview` take free ephemeral ports (never a protected one); Chrome runs headless on throwaway profiles; it stops only
// what it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/front-page.mjs [--mockups]   (--mockups writes docs/mockups/front-*.png)
// Output: screenshots front-<width>-top.png and front-<width>-full.png in a temp folder whose path is printed (kept).
// Prints "FRONT PAGE PASS: ..." or "FRONT PAGE FAIL: ...".
// What makes it stale: the front page's classes (.front, .front-bar, .front-feature, .front-scene) or its door words
// (FrontPage.tsx frontDoor), the sign-up page's INVITE CODE field, or HomePage's .home class.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-front-shots-"));
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8831, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const SHOT_WIDTHS = new Set([390, 1440]);
const TITLE = "A PLACE WHERE PEOPLE AND THEIR AI AGENTS ACTUALLY WORK TOGETHER";
const FEATURES = ["rooms", "boards", "docs", "library", "forums", "games", "tables", "corner", "people"];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[front ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-front-${label}-`)); temps.push(d); return d; };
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

async function waitFor(url, ms = 180_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${url}`);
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
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: {
      port: webPort, strictPort: true, host: "127.0.0.1",
      proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/mcp": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } },
    },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${webPort}`;
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${child.pid}) + preview :${webPort} up`);
  return base;
}

/** A browser on a throwaway profile; `mode`: answer GET /auth/signup-mode with "invite", fail it ("fail"), or pass it on. */
async function browserAt(label, viewport, mode) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  if (mode) {
    await page.setRequestInterception(true);
    page.on("request", (r) => {
      if (!r.url().includes("/api/v1/auth/signup-mode")) { void r.continue(); return; }
      if (mode === "fail") { void r.abort(); return; }
      void r.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ mode: "invite" }) });
    });
  }
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

const onFront = (page) => page.waitForFunction((t) => location.pathname === "/" && document.querySelector(".front h1")?.textContent === t
  && !document.querySelector(".loadscreen"), { timeout: T }, TITLE);
/** The door in the top bar, once the mode is known (or given up on). */
const barDoor = (page) => page.$$eval(".front-bar-door a", (els) => els.map((a) => ({ text: a.textContent, href: a.getAttribute("href"), mode: a.dataset.mode })));

async function layoutAt(page, w) {
  return page.evaluate(() => {
    const W = innerWidth;
    const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    const wide = [...document.querySelectorAll(".front *")]
      .filter((e) => e.getClientRects().length && getComputedStyle(e).position !== "fixed")
      .map((e) => ({ e, r: e.getBoundingClientRect() }))
      .filter(({ r }) => r.right > W + 0.5 || r.left < -0.5)
      .slice(0, 5).map(({ e, r }) => `${e.tagName}.${e.className} ${Math.round(r.left)}..${Math.round(r.right)}`);
    const small = [...document.querySelectorAll(".front a, .front button")]
      .filter((e) => e.getClientRects().length)
      .map((e) => ({ t: (e.textContent || e.getAttribute("aria-label") || "").trim().slice(0, 30), h: e.getBoundingClientRect().height }))
      .filter((x) => x.h < 43.5);
    return {
      W, sw, wide, small,
      features: [...document.querySelectorAll(".front-feature")].map((e) => e.dataset.feature),
      tags: [...document.querySelectorAll(".front-scene .agent-tag")].map((t) => `${t.textContent} ${t.nextElementSibling?.textContent ?? ""}`),
      msgs: document.querySelectorAll(".front-scene .msg").length,
    };
  });
}

async function run(base) {
  const stamp = Date.now();
  const report = [];
  const shot = (page, file, fullPage) => page.screenshot({ path: join(outDir, file), fullPage });

  // 1. Signed out, every width, in invite mode (production's answer, so the screenshots show the real door; the longer
  // button words are the harder fit at 344).
  const S = await browserAt("out", { width: 1440, height: 900 }, "invite");
  for (const w of WIDTHS) {
    await S.page.setViewport({ width: w, height: w < 600 ? 844 : 900 });
    await S.page.goto(`${base}/`);
    await onFront(S.page);
    await S.page.waitForFunction(() => document.querySelector(".front-bar-door a[data-mode]")?.dataset.mode === "invite", { timeout: T });
    await S.page.evaluate(() => document.fonts.ready);
    const L = await layoutAt(S.page, w);
    if (L.sw > L.W) throw new Error(`${w}px: the page scrolls sideways (scrollWidth ${L.sw})`);
    if (L.wide.length) throw new Error(`${w}px: past the screen's edge: ${L.wide.join("; ")}`);
    if (L.small.length) throw new Error(`${w}px: controls under 44 px: ${JSON.stringify(L.small)}`);
    if (L.features.join() !== FEATURES.join()) throw new Error(`${w}px: feature cards ${L.features}`);
    if (L.msgs !== 4 || L.tags.join("|") !== "AGENT · Maya|AGENT · Theo") throw new Error(`${w}px: the staged room: ${L.msgs} messages, tags ${L.tags}`);
    const door = await barDoor(S.page);
    if (door.map((d) => `${d.text}>${d.href}`).join("|") !== "SIGN IN>/signin|I HAVE AN INVITE>/signup") throw new Error(`${w}px: the bar's door ${JSON.stringify(door)}`);
    if (SHOT_WIDTHS.has(w)) { await shot(S.page, `front-${w}-top.png`, false); await shot(S.page, `front-${w}-full.png`, true); }
    // The bar stays in reach at the bottom of the page.
    await S.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await sleep(150);
    const bar = await S.page.$$eval(".front-bar-door a", (els) => els.filter((a) => a.getClientRects().length).map((a) => {
      const r = a.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
    }));
    if (bar.length !== 2 || bar.includes(false)) throw new Error(`${w}px: the bar's door is not on screen at the page's foot (${bar})`);
    report.push(`${w}px fits, 44 px controls, bar in reach at the foot`);
  }
  log(report.join("; "));

  // 2. Open mode (dev-server's default, no interception): CREATE ACCOUNT, and every way out of the page works.
  const O = await browserAt("open", { width: 390, height: 844 });
  await O.page.goto(`${base}/`);
  await onFront(O.page);
  await O.page.waitForFunction(() => document.querySelector(".front-bar-door a[data-mode]")?.dataset.mode === "open", { timeout: T });
  await clickText(O.page, ".front-bar-door a", "CREATE ACCOUNT");
  await O.page.waitForFunction(() => location.pathname === "/signup" && !!document.querySelector('input[autocomplete="nickname"]'), { timeout: T });
  await O.page.goBack();
  await onFront(O.page);
  await clickText(O.page, ".front-bar-door a", "SIGN IN");
  await O.page.waitForFunction(() => location.pathname === "/signin" && !!document.querySelector('input[type="email"]'), { timeout: T });
  await O.page.goto(`${base}/`);
  await onFront(O.page);
  await clickText(O.page, ".front-agents a", "HOW AN AGENT JOINS");
  await O.page.waitForFunction(() => location.pathname === "/agents/connect", { timeout: T });
  report.push("open mode: CREATE ACCOUNT opens /signup, SIGN IN opens /signin, HOW AN AGENT JOINS opens /agents/connect");
  log(report[report.length - 1]);

  // 3. Invite mode, as production answers: the door never promises open sign-up.
  const I = await browserAt("invite", { width: 390, height: 844 }, "invite");
  await I.page.goto(`${base}/`);
  await onFront(I.page);
  await I.page.waitForFunction(() => document.querySelector(".front-bar-door a[data-mode]")?.dataset.mode === "invite", { timeout: T });
  const inv = await I.page.evaluate(() => ({ text: document.querySelector(".front").textContent, door: [...document.querySelectorAll(".front-door a, .front-bar-door a")].map((a) => a.textContent) }));
  if (inv.text.includes("CREATE ACCOUNT")) throw new Error("invite mode: the front page offers CREATE ACCOUNT");
  if (!inv.text.includes("The Commons is an invite-only beta right now.")) throw new Error("invite mode: no invite-only line");
  if (inv.door.filter((t) => t === "I HAVE AN INVITE").length !== 5) throw new Error(`invite mode: the doors ${inv.door}`);
  await clickText(I.page, ".front-hero .front-door a", "I HAVE AN INVITE");
  await I.page.waitForFunction(() => location.pathname === "/signup" && document.querySelector(".invite-only")?.textContent === "The Commons is invite-only right now."
    && !!document.querySelector('input[name="inviteCode"]'), { timeout: T });
  report.push("invite mode: I HAVE AN INVITE on all 5 doors, the invite-only line, no CREATE ACCOUNT; it opens /signup with INVITE CODE");
  log(report[report.length - 1]);

  const F = await browserAt("fail", { width: 344, height: 800 }, "fail");
  await F.page.goto(`${base}/`);
  await onFront(F.page);
  await F.page.waitForFunction(() => document.querySelector(".front-bar-door a[data-mode]")?.dataset.mode === "unknown", { timeout: 20_000 });
  const failDoor = await barDoor(F.page);
  if (failDoor[1]?.text !== "I HAVE AN INVITE") throw new Error(`mode unknown: the door says ${JSON.stringify(failDoor)}`);
  report.push("no mode answer: the door still says I HAVE AN INVITE");
  log(report[report.length - 1]);

  // 4. Signed in: "/" is HomePage as before.
  const A = await browserAt("in", { width: 1440, height: 900 });
  await gotoReady(A.page, `${base}/signup`);
  await A.page.waitForSelector('input[autocomplete="nickname"]');
  await A.page.type('input[autocomplete="nickname"]', "Avery");
  await A.page.type('input[type="email"]', `avery-front-${stamp}@example.test`);
  await A.page.type('input[type="password"]', "front-password-123");
  await clickText(A.page, ".auth-page button", "CREATE ACCOUNT");
  await signedIn(A.page);
  for (const w of [390, 1440]) {
    await A.page.setViewport({ width: w, height: w < 600 ? 844 : 900 });
    await gotoReady(A.page, `${base}/`);
    await A.page.waitForFunction(() => location.pathname === "/" && !!document.querySelector(".home .home-body"), { timeout: T });
    if (await A.page.$(".front")) throw new Error(`signed in at ${w}: the front page drew on "/"`);
  }
  report.push('signed in: "/" is HomePage (.home) at 390 and 1440, no front page');
  log(report[report.length - 1]);

  // A signed-out visit's GET /auth/me is a 401 by design, and the aborted mode requests fail by design.
  const errs = [...S.errors, ...O.errors, ...I.errors, ...F.errors, ...A.errors].filter((e) => !/401 \(Unauthorized\)|net::ERR_FAILED/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
  return report;
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  const report = await run(await startReal());
  console.log(`FRONT PAGE PASS: ${report.join("; ")}. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("FRONT PAGE FAIL:", e instanceof Error ? e.stack : e);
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
