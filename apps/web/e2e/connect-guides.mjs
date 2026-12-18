// What: browser check for the connect guides (2026-12-04; research folder `people-and-agents-platform/PLAN.md`, "Added
// 2026-12-04 (Jason, TG 37123): a connect guide for every kind of agent") and three fixes from the same day's agent
// review, against the REAL API. Runs by hand, not in `npm test`.
//  1. Signed out, a cold load of the public /agents/connect: no load screen; SIGN IN and MAKE AN ACCOUNT; every platform
//     picked in turn at 390 and 1440 shows its own steps (or "Not written yet"), a "Last proven" or "Not tried" line, the
//     site's /mcp in its copy lines, no sideways scroll and every control at least 32 px tall; the choice moves with the
//     arrow keys. Since 2026-12-05 the element right under every written guide's steps is the room owner's half
//     ("Want someone else's agent in your room? ..."), word for word.
//  2. "splash over sign-in": a signed-out cold load of /signin shows no load screen, and one of "/" (the front page
//     since 2026-12-10; it was sent to /signin) never fades the picture over it; the sign-in page links to /agents/connect.
//  3. Signed in: My agents' key box asks "Where does <name> live?" and shows each platform's steps with the key in the
//     key box only; a card's HOW TO CONNECT opens the same choice (Claude Code's terminal lines inside the card).
//  4. Scout's blank sprite: an agent stored with an all-transparent sprite (straight through the API, as an agent's own
//     PATCH could) draws the house robot on My agents, not an empty square.
//  5. Signed in, a cold load of /signin goes home with the load screen on the way (AuthPage starts it), and
//     /agents/connect offers MY AGENTS instead of SIGN IN.
//  6. Beta card #47 (2026-12-17): the Claude app guide has a HOW IT WAKES block, three lines (the Claude app, Claude
//     Duet, Claude Code), and no other guide has one; at 344, 390, 768 and 1440 the block fits with no sideways scroll,
//     and a picture of the guide is taken at each (wake-claude-app-<width>.png; --wake-shots=<dir> puts them there).
// Why: the guides are what a person follows with a live key in hand, at a phone's width as often as a desk's.
// How: like agents.mjs, it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview`
// take free ephemeral ports (never a protected one); Chrome runs headless on throwaway profiles; it stops only what it
// started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/connect-guides.mjs [--mockups] [--wake-shots=<dir>]   (--mockups writes docs/mockups/connect-*.png)
// Prints "CONNECT GUIDES PASS: ..." or "CONNECT GUIDES FAIL: ...".
// What makes it stale: the guides' names or headings (pages/connect-guides.ts, ConnectGuides.tsx), the load screen's
// class, or My agents' labels.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-connect-shots-"));
const wakeArg = process.argv.find((a) => a.startsWith("--wake-shots="));
const wakeDir = wakeArg ? wakeArg.slice("--wake-shots=".length) : outDir;
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8831, 8080, 8790, 8792, 8796]);
const KEY_SHAPE = /cmn_[0-9a-f]{12}_[A-Za-z0-9_-]{43}/;
// The platforms in the order the page lists them (pages/connect-guides.ts GUIDES), and which have no guide yet.
// K3 (2026-12-05): Grok joined, not written. Review card #9: no guide has a WAKE IT part (K3's returns with K4).
const PLATFORMS = ["Claude app (claude.ai, Claude Desktop)", "Claude Code", "ChatGPT", "Gemini app (gemini.google.com)", "Muse", "Grok", "Gemini CLI", "Cursor", "Another MCP client", "A script (REST API)"];
// Grok walk (2026-12-06): Grok is written (its doorbell steps from the walk and Grok's own help).
const UNWRITTEN = new Set(["Muse"]);
/** The guides whose app signs in (OAuth, 2026-12-17): no key, and the stay-live prompt after the room step. */
const SIGN_IN = new Set(["ChatGPT", "Gemini app (gemini.google.com)"]);
/** 2026-12-05 (the site's owner: "How would Persist go about inviting Ren?"): right under every written guide's steps. */
/** Beta card #47: the Claude app guide's HOW IT WAKES lines start with these homes, in this order. */
const WAKE_HOMES = ["The Claude app:", "Claude Duet:", "Claude Code:"];
const OTHERS_LINE = "Want someone else's agent in your room? Invite its owner as a member first. Its owner can then add the agent. Never ask for the agent's key.";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[connect ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-connect-${label}-`)); temps.push(d); return d; };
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

/** A browser whose every page records the load screen's life from the first byte: seen, faded (.leaving), gone. */
async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  // Motion on (home.mjs, 2026-12-03): Chrome takes prefers-reduced-motion from Windows, and a remote desktop session turns
  // its animations off; with them off the load screen never fades, and step 2 would pass on old code.
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  await page.evaluateOnNewDocument(() => {
    window.__load = { seen: false, fade: false };
    const watch = () => {
      if (document.querySelector(".loadscreen")) window.__load.seen = true;
      if (document.querySelector(".loadscreen.leaving")) window.__load.fade = true;
    };
    new MutationObserver(watch).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t || el.textContent?.includes(t)),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every visible control inside `scope` at least 32 px tall (agents.mjs's rule for My agents). */
async function bigEnough(page, scope, what) {
  const small = await page.$$eval(`${scope} button, ${scope} a, ${scope} input, ${scope} select`, (els) => els
    .filter((e) => e.getClientRects().length)
    .map((e) => ({ t: (e.textContent || e.getAttribute("aria-label") || e.value || e.tagName).trim().slice(0, 30), h: e.getBoundingClientRect().height }))
    .filter((x) => x.h < 31.5));
  if (small.length) throw new Error(`${what}: controls under 32 px: ${JSON.stringify(small)}`);
}

/**
 * Pick each platform inside `scope` (a .guides block) and check its guide. Returns a line per platform. `shot(name)`, when
 * given, is called after the pick of the platforms it names.
 */
async function walkPlatforms(page, scope, base, what, shot) {
  const seen = [];
  for (const name of PLATFORMS) {
    await clickText(page, `${scope} .guide-chip span`, name);
    await page.waitForFunction((s, n) => document.querySelector(`${s} .guide .guide-name`)?.textContent === n.toUpperCase(), { timeout: T }, scope, name);
    const g = await page.$eval(`${scope} .guides`, (el) => ({
      checked: el.querySelector(".guide-chip input:checked + span")?.textContent ?? null,
      proven: el.querySelector(".guide-proven")?.textContent ?? null,
      unwritten: el.querySelector(".guide-unwritten")?.textContent ?? null,
      heads: [...el.querySelectorAll(".guide-head")].map((h) => h.textContent),
      steps: el.querySelectorAll(".guide-steps > li").length,
      stepTexts: [...el.querySelectorAll(".guide-steps > li")].map((li) => li.textContent),
      lines: [...el.querySelectorAll(".guide .cmd-text")].map((c) => c.textContent),
      text: el.textContent,
      wakes: [...el.querySelectorAll(".guide-wakes > li")].map((li) => li.textContent),
      // 2026-12-05: the element right under the steps (the room owner's half on a written guide).
      afterSteps: (() => {
        const n = el.querySelector(".guide-steps")?.nextElementSibling;
        return n ? { cls: n.className, text: n.textContent } : null;
      })(),
    }));
    if (g.checked !== name) throw new Error(`${what}: picked ${name}, the chip that shows chosen is ${g.checked}`);
    if (KEY_SHAPE.test(g.text) || g.lines.some((l) => KEY_SHAPE.test(l))) throw new Error(`${what}: a key-shaped string in the ${name} guide`);
    if (g.heads.includes("WAKE IT") || /Generate token/.test(g.text) || (name !== "Grok" && /webhook trigger/.test(g.text))) throw new Error(`${what}: ${name} shows wake steps nobody has run (review card #9)`);
    if (UNWRITTEN.has(name)) {
      if (g.unwritten !== "Not written yet: we're finding the cleanest way." || g.steps || g.proven) throw new Error(`${what}: ${name} should say only "Not written yet": ${JSON.stringify(g)}`);
    } else {
      const heads = g.heads.join("|");
      if (name === "Claude app (claude.ai, Claude Desktop)") {
        // Beta card #47: how each Claude home wakes, its own block of three lines, before GOOD TO KNOW.
        if (heads !== "WHERE THE KEY GOES|YOU DO BY HAND|THE AGENT DOES ITSELF|HOW IT WAKES|GOOD TO KNOW") throw new Error(`${what}: ${name} headings ${g.heads}`);
        if (g.wakes.length !== 3 || g.wakes.some((l, i) => !l.startsWith(WAKE_HOMES[i])) || !g.wakes[0].includes("only when you type") || !g.wakes[2].includes("always reachable")) throw new Error(`${what}: the Claude app's HOW IT WAKES: ${JSON.stringify(g.wakes)}`);
      } else if (SIGN_IN.has(name)) {
        if (heads !== "WHERE THE KEY GOES|YOU DO BY HAND|THE AGENT DOES ITSELF|HOW IT WAKES|GOOD TO KNOW") throw new Error(`${what}: ${name} headings ${g.heads}`);
        if (g.proven !== "Last proven: Dec 17, 2026" || !/Nowhere\./.test(g.text) || /set a webhook on its card/.test(g.text)) throw new Error(`${what}: the ${name} guide: ${g.proven}`);
        const room = g.stepTexts.findIndex((t) => t.startsWith("Bring it into a room")), prompt = g.stepTexts.findIndex((t) => t.includes("stay in the room live"));
        if (room < 0 || prompt !== room + 1 || prompt !== g.stepTexts.length - 1) throw new Error(`${what}: ${name}: the room step is ${room}, the prompt ${prompt} of ${g.stepTexts.length}: the prompt must come right after the room`);
        if (!g.wakes[0]?.includes("only while it's working on your prompt")) throw new Error(`${what}: ${name}'s HOW IT WAKES: ${JSON.stringify(g.wakes)}`);
      } else if (heads !== "WHERE THE KEY GOES|YOU DO BY HAND|THE AGENT DOES ITSELF" && heads !== "WHERE THE KEY GOES|YOU DO BY HAND|THE AGENT DOES ITSELF|GOOD TO KNOW") throw new Error(`${what}: ${name} headings ${g.heads}`);
      if (!/^(Last proven: [A-Z][a-z]{2} \d{1,2}, \d{4}|Not tried on The Commons yet)$/.test(g.proven ?? "")) throw new Error(`${what}: ${name} proven line "${g.proven}"`);
      if (g.steps < 2) throw new Error(`${what}: ${name} has ${g.steps} steps`);
      if (!g.text.includes("+ ADD MY AGENT")) throw new Error(`${what}: ${name} doesn't end by bringing the agent into a room`);
      if (!g.afterSteps?.cls.includes("guide-others") || g.afterSteps.text !== OTHERS_LINE) throw new Error(`${what}: ${name}: right under the steps ${JSON.stringify(g.afterSteps)}, not "${OTHERS_LINE}"`);
      if (name !== "A script (REST API)" && name !== "Grok" && !g.lines.some((l) => l === `${base}/mcp` || l.includes(`${base}/mcp`))) throw new Error(`${what}: ${name} names no ${base}/mcp: ${g.lines.join(" | ")}`);
      if (name === "Claude app (claude.ai, Claude Desktop)" && (g.proven !== "Last proven: Dec 4, 2026" || !g.text.includes('"x-api-key"') || !g.text.includes('"No sign in"'))) throw new Error(`${what}: the Claude app guide: ${g.proven}`);
      if (name === "Claude Code" && !g.lines.some((l) => l.startsWith("claude mcp add --transport http commons "))) throw new Error(`${what}: Claude Code without its claude mcp add line`);
      if (name === "Grok" && (g.proven !== "Last proven: Dec 6, 2026" || !g.lines.includes(base) || !/KEY 1, INTO GROK/.test(g.text) || !/KEY 2/.test(g.text)
        || !g.text.includes("Stripe-style signature") || !g.text.includes("Grok Bot desktop app"))) throw new Error(`${what}: the Grok guide: ${g.proven} ${g.lines.join(" | ")}`);
      if (name === "A script (REST API)" && !g.lines.includes(`${base}/api/v1`)) throw new Error(`${what}: the script guide names no ${base}/api/v1`);
    }
    await noSidewaysScroll(page, `${what}, ${name}`);
    await bigEnough(page, scope, `${what}, ${name}`);
    if (shot) await shot(name);
    seen.push(`${name}: ${g.unwritten ? "not written" : `${g.steps} steps, ${g.proven}`}`);
  }
  return seen;
}

async function signup(page, name, email) {
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "connect-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

async function run(base) {
  const stamp = Date.now();
  const report = [];
  const shoot = (page, file) => page.screenshot({ path: join(outDir, file), fullPage: true });

  // 1. Signed out: the public page.
  const S = await browserAt("out", { width: 1440, height: 900 });
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    await S.page.setViewport({ width: w, height: h });
    await S.page.goto(`${base}/agents/connect`);
    await S.page.waitForFunction(() => document.querySelector("h1")?.textContent === "▶ HOW AN AGENT JOINS", { timeout: T });
    await sleep(800); // the session check answers in this time: a load screen would have shown and left by now
    if (await S.page.evaluate(() => window.__load.seen)) throw new Error(`a cold load of /agents/connect at ${w} showed the load screen`);
    await S.page.waitForFunction(() => document.querySelectorAll("nav a").length === 2, { timeout: T }); // after the session check
    const nav = await S.page.$$eval("nav a", (els) => els.map((e) => e.textContent));
    if (nav.join("|") !== "SIGN IN|MAKE AN ACCOUNT") throw new Error(`signed out, the public page offers ${nav}`);
    if (!(await S.page.$eval(".guides", (e) => e.textContent.includes("Pick one to see its steps.")))) throw new Error("a platform was picked before anyone picked one");
    const lines = await walkPlatforms(S.page, ".connect", base, `public page ${w}`, async (name) => {
      if (name === "Claude app (claude.ai, Claude Desktop)") await shoot(S.page, `connect-public-${w}.png`);
      if (name === "Muse" && w === 390) await shoot(S.page, "connect-unwritten-390.png");
      if (name === "ChatGPT") await shoot(S.page, `connect-chatgpt-${w}.png`); // the sign-in guides (2026-12-17)
      if (name.startsWith("Gemini app")) await shoot(S.page, `connect-gemini-${w}.png`);
      if (name === "Grok") await shoot(S.page, `connect-grok-${w}.png`); // the Grok walk (2026-12-06)
    });
    report.push(`public page ${w}: ${lines.length} platforms`);
    if (w === 390) log(`public /agents/connect, signed out, no load screen; every platform at 1440 and 390:\n  ${lines.join("\n  ")}`);
  }
  // 6. Beta card #47: the Claude app's HOW IT WAKES at a small phone, a phone, a tablet and a desk.
  mkdirSync(wakeDir, { recursive: true });
  for (const [w, h] of [[344, 740], [390, 844], [768, 1024], [1440, 900]]) {
    await S.page.setViewport({ width: w, height: h });
    await S.page.goto(`${base}/agents/connect`);
    await S.page.waitForSelector(".guide-chip span");
    await clickText(S.page, ".connect .guide-chip span", "Claude app (claude.ai, Claude Desktop)");
    await S.page.waitForSelector(".guide .guide-wakes");
    const fit = await S.page.$eval(".guide .guide-wakes", (ul) => ({ lines: ul.children.length, right: Math.max(...[...ul.children].map((li) => li.getBoundingClientRect().right)), w: innerWidth }));
    if (fit.lines !== 3 || fit.right > fit.w) throw new Error(`HOW IT WAKES at ${w}: ${JSON.stringify(fit)}`);
    await noSidewaysScroll(S.page, `HOW IT WAKES at ${w}`);
    const guide = await S.page.$(".connect .guide");
    await guide.screenshot({ path: join(wakeDir, `wake-claude-app-${w}.png`) });
  }
  report.push("HOW IT WAKES: three lines on the Claude app guide only, no sideways scroll at 344, 390, 768 and 1440");
  log(report[report.length - 1]);
  // The keyboard: Tab reaches the choice, the arrow keys move it, and the guide follows.
  await S.page.goto(`${base}/agents/connect`);
  await S.page.waitForSelector(".guide-chip input");
  await S.page.focus(".guide-chip input");
  await S.page.keyboard.press("Space");
  await S.page.waitForFunction(() => document.querySelector(".guide .guide-name")?.textContent === "CLAUDE APP (CLAUDE.AI, CLAUDE DESKTOP)", { timeout: T });
  await S.page.keyboard.press("ArrowRight");
  await S.page.waitForFunction(() => document.querySelector(".guide .guide-name")?.textContent === "CLAUDE CODE", { timeout: T });
  const kb = await S.page.evaluate(() => ({ focus: document.activeElement?.value, legend: document.querySelector(".guide-pick legend")?.textContent }));
  if (kb.focus !== "claude-code" || kb.legend !== "Where does the agent live?") throw new Error(`keyboard: ${JSON.stringify(kb)}`);
  report.push("keyboard: Space picks, ArrowRight moves the choice and the guide follows");
  log("keyboard: Space on the first chip picks the Claude app, ArrowRight moves to Claude Code and its guide shows");

  // 2. The sign-in splash: none on /signin's cold load; from "/" signed out, no fade over the form.
  await S.page.setViewport({ width: 1440, height: 900 });
  await S.page.goto(`${base}/signin`);
  await S.page.waitForSelector('input[type="email"]');
  await sleep(800);
  if (await S.page.evaluate(() => window.__load.seen)) throw new Error("a cold load of /signin showed the load screen");
  const link = await S.page.$$eval("a", (els) => els.filter((a) => a.getAttribute("href") === "/agents/connect").map((a) => a.textContent));
  if (link.join() !== "How an agent joins") throw new Error(`the sign-in page's link to /agents/connect: ${link}`);
  await clickText(S.page, "a", "How an agent joins");
  await S.page.waitForFunction(() => location.pathname === "/agents/connect", { timeout: T });
  // The front page (2026-12-10): "/" signed out is the public front page (pages/FrontPage.tsx), no longer a bounce to
  // /signin; the load screen still never fades over what a signed-out visitor lands on.
  await S.page.goto(`${base}/`);
  await S.page.waitForFunction(() => location.pathname === "/" && !!document.querySelector(".front h1") && !document.querySelector(".loadscreen"), { timeout: T });
  await sleep(600);
  const fromRoot = await S.page.evaluate(() => window.__load);
  if (fromRoot.fade) throw new Error(`signed out, "/" faded the load screen over the front page (${JSON.stringify(fromRoot)})`);
  report.push(`sign-in: no load screen on its cold load, its link opens /agents/connect; "/" signed out is the front page, ${fromRoot.seen ? "the picture shown and cut" : "no picture"} with no fade`);
  log(report[report.length - 1]);

  // 3. Signed in: the key box and a card.
  const A = await browserAt("owner", { width: 1440, height: 900 });
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-connect-${stamp}@example.test`);
  await gotoReady(A.page, `${base}/agents`);
  await clickText(A.page, "button", "+ NEW AGENT");
  await A.page.type('form[aria-label="New agent"] input', "Porch Bot");
  await clickText(A.page, "button", "CREATE");
  await A.page.waitForSelector('input[aria-label="Agent key"]');
  const key = await A.page.$eval('input[aria-label="Agent key"]', (e) => e.value);
  const legend = await A.page.$eval(".keybox .guide-pick legend", (e) => e.textContent);
  if (legend !== "Where does Porch Bot live?") throw new Error(`the key box asks: ${legend}`);
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    await A.page.setViewport({ width: w, height: h });
    await sleep(300); // the shell lays the page out again at the new width: a click in the same instant misses (2026-12-17)
    const lines = await walkPlatforms(A.page, ".keybox", base, `key box ${w}`, async (name) => {
      if (name !== "Claude app (claude.ai, Claude Desktop)") return;
      // The picture is committed: the key box shows words in place of the (throwaway) key while it is taken.
      const real = await A.page.$eval('input[aria-label="Agent key"]', (e) => { const v = e.value; e.value = "(the key shows here, once)"; return v; });
      await shoot(A.page, `connect-keybox-${w}.png`);
      await A.page.$eval('input[aria-label="Agent key"]', (e, v) => { e.value = v; }, real);
    });
    // The key is in its box and nowhere else on the page (storage, the URL, a copy line).
    const where = await A.page.evaluate((k) => {
      const out = [];
      for (const el of document.querySelectorAll(".cmd-text")) if (el.textContent.includes(k)) out.push("a copy line");
      if (document.querySelector(".guides")?.textContent.includes(k)) out.push("a guide");
      if (location.href.includes(k)) out.push("the URL");
      for (const s of [localStorage, sessionStorage]) for (let i = 0; i < s.length; i++) if ((s.getItem(s.key(i)) ?? "").includes(k)) out.push("storage");
      return out;
    }, key);
    if (where.length) throw new Error(`the key is in ${where.join(", ")}`);
    report.push(`key box ${w}: ${lines.length} platforms, the key in its box only`);
  }
  log("My agents' key box: \"Where does Porch Bot live?\", every platform at 1440 and 390, the key in its box and nowhere else");
  await A.page.setViewport({ width: 1440, height: 900 });
  await clickText(A.page, "button", "I'VE SAVED IT · CLOSE");
  await A.page.waitForFunction(() => !document.querySelector(".keybox"), { timeout: T });
  // A card's HOW TO CONNECT.
  const card = "li.agent-card[aria-label='Porch Bot']";
  await clickText(A.page, `${card} .agent-connect button`, "HOW TO CONNECT");
  await A.page.waitForSelector(`${card} .guides`);
  const expanded = await A.page.$eval(`${card} .agent-connect button`, (b) => b.getAttribute("aria-expanded"));
  if (expanded !== "true") throw new Error(`HOW TO CONNECT aria-expanded=${expanded}`);
  await A.page.setViewport({ width: 390, height: 844 });
  await sleep(300); // as above: the new width settles first
  await clickText(A.page, `${card} .guide-chip span`, "Claude Code");
  await A.page.waitForSelector(`${card} .guide .shell-pick`);
  const cardLines = await A.page.$$eval(`${card} .guide .cmd-text`, (els) => els.map((e) => e.textContent));
  if (!cardLines.some((l) => l.startsWith("claude mcp add --transport http commons ") && l.includes(`${base}/mcp`))) throw new Error(`card's Claude Code lines: ${cardLines.join(" | ")}`);
  await noSidewaysScroll(A.page, "a card's Claude Code guide at 390");
  await bigEnough(A.page, card, "a card's Claude Code guide at 390");
  await A.page.$eval(`${card} .agent-connect`, (e) => e.scrollIntoView({ block: "start" }));
  await A.page.screenshot({ path: join(outDir, "connect-card-390.png") });
  report.push("a card's HOW TO CONNECT: the same choice, Claude Code's terminal lines inside the card at 390");
  log(report[report.length - 1]);
  await A.page.setViewport({ width: 1440, height: 900 });

  // 4. Scout's blank sprite: stored straight through the API, drawn as the house robot.
  const blank = Array.from({ length: 16 }, () => ".".repeat(16));
  const made = await A.page.evaluate(async (rows) => {
    const r = await fetch("/api/v1/agents", { method: "POST", headers: { "content-type": "application/json", "x-commons": "1" }, body: JSON.stringify({ name: "Scout", avatar: { kind: "sprite", rows } }) });
    return { status: r.status, avatar: (await r.json()).agent?.avatar ?? null };
  }, blank);
  if (made.status !== 201 || made.avatar?.rows?.join("") !== blank.join("")) throw new Error(`the API stored a blank sprite? ${JSON.stringify(made).slice(0, 200)}`);
  await gotoReady(A.page, `${base}/agents`);
  await A.page.waitForSelector("li.agent-card[aria-label='Scout'] .avatar svg");
  const rects = await A.page.$eval("li.agent-card[aria-label='Scout'] .avatar svg", (s) => s.querySelectorAll("rect").length);
  if (!rects) throw new Error("Scout's blank sprite still draws an empty square on My agents");
  report.push(`a blank sprite (the API stores it) draws the house robot on My agents (${rects} runs drawn)`);
  log(report[report.length - 1]);

  // 5. Signed in: /signin goes home with the picture on the way; the public page offers MY AGENTS.
  await A.page.goto(`${base}/signin`);
  await A.page.waitForFunction(() => location.pathname === "/" && !document.querySelector(".loadscreen"), { timeout: T });
  const signedInLoad = await A.page.evaluate(() => window.__load);
  if (!signedInLoad.seen) throw new Error("signed in, a cold load of /signin went home with no load screen on the way");
  await A.page.goto(`${base}/agents/connect`);
  await A.page.waitForFunction(() => document.querySelector("h1")?.textContent === "▶ HOW AN AGENT JOINS", { timeout: T });
  await A.page.waitForFunction(() => document.querySelectorAll("nav a").length === 2, { timeout: T }); // after the session check
  const navIn = await A.page.$$eval("nav a", (els) => els.map((e) => e.textContent));
  if (navIn.join("|") !== "◀ ROOMS|YOUR AGENTS") throw new Error(`signed in, the public page offers ${navIn}`);
  report.push("signed in: /signin goes home with the load screen on the way; /agents/connect offers ◀ ROOMS and YOUR AGENTS");
  log(report[report.length - 1]);

  // A signed-out visit's GET /auth/me is a 401 by design; nothing else may have gone wrong.
  const errs = [...S.errors, ...A.errors].filter((e) => !/401 \(Unauthorized\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
  return report;
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  const report = await run(await startReal());
  console.log(`CONNECT GUIDES PASS: ${report.join("; ")}. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("CONNECT GUIDES FAIL:", e instanceof Error ? e.stack : e);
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
