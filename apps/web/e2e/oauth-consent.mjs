// What: browser check for MCP OAuth's consent page making a new agent (2026-12-17), against the REAL dev API with
// MCP_OAUTH=on, at 390 (touch) and 1440. For each width, three people, each signed in in their own browser context:
//   1. ZERO AGENTS: an app named "Porch App <w>" sends them to /api/v1/oauth/authorize; the consent page has "A new
//      agent" picked with its name box reading "zero <w>'s Porch App <w>" (my name first: names are site-wide);
//      APPROVE pressed twice before the page redraws makes ONE
//      agent and ONE decision: the browser goes back to the app's address with a code and the state, and GET /agents
//      lists exactly that one agent.
//   2. FIVE AGENTS AND A NEW ONE: an app named "Google" whose return address is oauth-redirect.googleusercontent.com:
//      the five are listed, none picked, "A new agent" beside them; picked, its box reads "five <w>'s Gemini"; renamed
//      "Gemini <w>" and APPROVE: back at Google's address with a code, six agents now.
//   3. A TAKEN NAME, THEN NO: no agents, the box set to the name person 1 just used: APPROVE says "That name is taken"
//      in words and stays on the page (no redirect, no agent); then DENY: back at the app with error=access_denied, and
//      still no agent.
// Throughout, no agent key ("cmn_...") ever appears in a page (a MutationObserver from the first byte reports one), nor
// in any URL the browser asked for, nor in the API's output.
// Why: the site's owner connected ChatGPT, then tried Gemini; no agent of his was Gemini, the page had no way to make
// one, and backing out told Google "access denied" (pages/OAuthConsentPage.tsx, consent-new-agent.ts).
// How: like room-head-real.mjs it binds NO fixed port (the API on a fresh temp PGLITE_DIR, SIGNUP_MODE=open, MCP_OAUTH=on,
// and `vite preview` of the real bundle on free ports, never a protected one); people sign up through the API and their
// session cookie goes into a fresh browser context (no sign-in limiter); the apps' return addresses are answered inside
// the browser (request interception), so nothing leaves the machine. Stops only what it started, by pid.
// Run:   node apps/web/e2e/oauth-consent.mjs   (needs Chrome at CHROME_PATH; builds the web app itself, about three minutes)
// Output: shots oauth-consent-{zero,five,taken}-<width>.png in OAUTH_CONSENT_OUT, or a temp folder (never committed).
// Prints "OAUTH CONSENT PASS" or "OAUTH CONSENT FAIL: ...". It fails on the page before 2026-12-17 (no "A new agent").
// What makes it stale: the consent page's words (APPROVE, DENY, "A new agent", the name box `new-agent-name`), the
// OAuth routes (apps/api/src/oauth/paths.ts), or POST /agents' "That name is taken".
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.env.OAUTH_CONSENT_OUT || mkdtempSync(join(tmpdir(), "commons-oauth-consent-shots-"));
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8794, 8795, 8831, 8080, 8790, 8792, 8796]);
const PASSWORD = "oauth-consent-check-password-123";
const WIDTHS = (process.env.OAUTH_CONSENT_WIDTHS || "390,1440").split(",").map(Number);
const GEMINI_BACK = "https://oauth-redirect.googleusercontent.com/r/commons-check";
const KEY_SHAPE = /cmn_[0-9a-f]{12}_[A-Za-z0-9_-]{43}/;

const children = [];
const servers = [];
const browsers = [];
const temps = [];
let apiOut = "";
const log = (...a) => console.log(`[oauth-consent ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-oc-${label}-`)); temps.push(d); return d; };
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
function startApi(env) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], { cwd: apiDir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => { apiOut += d; });
  child.stderr.on("data", (d) => { apiOut += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}\n${apiOut.slice(-2000)}`); });
  children.push(child);
}
function stopChild(c) {
  c.stopping = true;
  if (c.exitCode === null && c.pid) {
    if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
    else c.kill("SIGTERM");
  }
}
/** A tiny API client with its own cookie (Node's fetch keeps none). */
function apiClient(base) {
  let cookie = "";
  const call = async (method, path, body) => {
    const res = await fetch(`${base}${path.startsWith("/") ? path : `/api/v1/${path}`}`, {
      method,
      headers: { ...(method !== "GET" ? { "x-commons": "1" } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  };
  return { call, cookie: () => cookie };
}
const must = (res, status, what) => {
  if (res.status !== status) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json;
};

async function run() {
  const fails = [];
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  startApi({ PGLITE_DIR: tmp("pglite"), PORT: String(apiPort), SIGNUP_MODE: "open", PUBLIC_ORIGIN: base, MCP_OAUTH: "on" });
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  servers.push(await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": apiBase, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  }));
  await waitFor(`${apiBase}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} + preview :${webPort} up (MCP_OAUTH=on)`);

  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp("chrome"),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
  });
  browsers.push(browser);
  const stamp = Date.now();
  const anon = apiClient(base);

  /** A person, signed up through the API, with their own browser context carrying their session. */
  async function person(label, width) {
    const who = apiClient(base);
    const email = `oauth-${label}-${width}-${stamp}@example.test`;
    must(await who.call("POST", "auth/signup", { email, password: PASSWORD, displayName: `${label} ${width}` }), 201, `sign-up ${label}`);
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    page.setDefaultTimeout(T);
    const touch = width < 1000;
    await page.setViewport({ width, height: touch ? 844 : 900, hasTouch: touch, isMobile: touch });
    const [name, value] = who.cookie().split(/=(.*)/s);
    await page.setCookie({ name, value, url: base });
    const seen = { keyInPage: false, keyInUrl: [], back: [], errors: [] };
    await page.exposeFunction("__keySeen", () => { seen.keyInPage = true; });
    await page.evaluateOnNewDocument((src) => {
      const re = new RegExp(src);
      // Each change as it happened (a key shown and removed before the observer runs is still caught), and the page now.
      const seen = (t) => typeof t === "string" && re.test(t);
      new MutationObserver((records) => {
        for (const r of records) {
          const hit = [...r.addedNodes].some((n) => seen(n.outerHTML) || seen(n.textContent))
            || (r.type === "characterData" && seen(r.target.data))
            || (r.type === "attributes" && seen(r.target.getAttribute?.(r.attributeName)))
            || (r.target.value !== undefined && seen(r.target.value));
          if (hit) return void window.__keySeen();
        }
        if (seen(document.documentElement?.outerHTML)) window.__keySeen();
      }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    }, KEY_SHAPE.source);
    page.on("pageerror", (e) => seen.errors.push(e.message));
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (KEY_SHAPE.test(url)) seen.keyInUrl.push(url);
      if (url.startsWith(base) || url.startsWith("data:") || url.startsWith("blob:")) return void req.continue();
      // An app's return address: answered here, never sent anywhere (its favicon and the like: a 404, not counted).
      if (!req.isNavigationRequest()) return void req.respond({ status: 404, body: "" });
      seen.back.push(url);
      return void req.respond({ status: 200, contentType: "text/html", body: "<!doctype html><title>back at the app</title><p>back at the app</p>" });
    });
    return { who, page, ctx, seen };
  }

  /** Register an app (RFC 7591) and open its authorize address in the person's page; back at the consent page. */
  async function openConsent(p, clientName, redirect) {
    const client = must(await anon.call("POST", "/api/v1/oauth/register", { client_name: clientName, redirect_uris: [redirect], token_endpoint_auth_method: "none" }), 201, `register ${clientName}`);
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(8).toString("hex");
    const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state });
    await gotoReady(p.page, `${base}/api/v1/oauth/authorize?${q}`);
    await p.page.waitForSelector(".oauth-consent");
    return { state };
  }
  const myAgents = async (p) => must(await p.who.call("GET", "agents"), 200, "my agents");
  const agentList = (j) => (Array.isArray(j) ? j : j.agents);
  const pressTwice = (page, label) => page.evaluate((l) => {
    const b = [...document.querySelectorAll(".oauth-consent button")].find((x) => x.textContent?.trim() === l);
    if (!b) throw new Error(`no ${l} button`);
    b.click(); b.click();
  }, label);
  const press = (page, label) => page.evaluate((l) => {
    const b = [...document.querySelectorAll(".oauth-consent button")].find((x) => x.textContent?.trim() === l);
    if (!b) throw new Error(`no ${l} button`);
    b.click();
  }, label);
  const backAt = async (p, prefix) => {
    const end = Date.now() + T;
    while (Date.now() < end) { const u = p.seen.back.find((x) => x.startsWith(prefix)); if (u) return new URL(u); await sleep(100); }
    throw new Error(`never went back to ${prefix}`);
  };
  const setName = async (page, name) => {
    await page.$eval('input[name="new-agent-name"]', (el) => { el.focus(); el.select(); });
    await page.keyboard.press("Backspace");
    await page.type('input[name="new-agent-name"]', name);
  };
  const state = (page) => page.evaluate(() => ({
    picked: document.querySelector('.oauth-consent input[type="radio"]:checked')?.parentElement?.textContent?.trim() ?? null,
    radios: [...document.querySelectorAll('.oauth-consent input[type="radio"]')].map((r) => r.parentElement?.textContent?.trim()),
    box: document.querySelector('input[name="new-agent-name"]')?.value ?? null,
    alert: document.querySelector('.oauth-consent [role="alert"]')?.textContent ?? null,
    sideways: document.documentElement.scrollWidth > innerWidth,
  }));
  const noSideways = (s, what) => { if (s.sideways) fails.push(`${what}: the page scrolls sideways`); };

  for (const width of WIDTHS) {
    // 1. Zero agents: the new one is the choice, named from the app; a double press makes one.
    {
      const what = `zero agents at ${width}`;
      const appName = `Porch App ${width}`;
      const suggested = `zero ${width}'s ${appName}`; // "<my name>'s <app>": agent names are site-wide
      const back = `https://porch-app.example/cb/${width}`;
      const p = await person("zero", width);
      const { state: st } = await openConsent(p, appName, back);
      // The watch itself: a key-shaped text put in the page for a moment is reported (then forgotten).
      await p.page.evaluate(() => { const i = document.createElement("i"); i.textContent = `cmn_${"0".repeat(12)}_${"A".repeat(43)}`; document.body.append(i); i.remove(); });
      await sleep(200);
      if (!p.seen.keyInPage) fails.push(`${what}: the key watch missed a key put in the page`);
      p.seen.keyInPage = false;
      const s = await state(p.page);
      noSideways(s, what);
      if (s.picked !== "A new agent") fails.push(`${what}: picked ${JSON.stringify(s.picked)}, want "A new agent" (radios ${JSON.stringify(s.radios)})`);
      if (s.box !== suggested) fails.push(`${what}: the name box reads ${JSON.stringify(s.box)}, want ${JSON.stringify(suggested)}`);
      await p.page.screenshot({ path: join(outDir, `oauth-consent-zero-${width}.png`), fullPage: true });
      await pressTwice(p.page, "APPROVE");
      const u = await backAt(p, back);
      if (!u.searchParams.get("code") || u.searchParams.get("state") !== st) fails.push(`${what}: back at ${u} (want a code and the state)`);
      await sleep(500);
      const list = agentList(await myAgents(p));
      if (list.length !== 1 || list[0].name !== suggested) fails.push(`${what}: GET /agents lists ${JSON.stringify(list.map((a) => a.name))}, want just ${suggested}`);
      if (p.seen.back.length !== 1) fails.push(`${what}: went back ${p.seen.back.length} times`);
      log(`${what}: "A new agent" picked, the box "${s.box}"; APPROVE pressed twice made ${list.length} agent and one return with a code`);
      if (p.seen.keyInPage || p.seen.keyInUrl.length) fails.push(`${what}: an agent key was in the page or a URL`);
      if (p.seen.errors.length) fails.push(`${what}: browser errors ${p.seen.errors.join(" | ")}`);
      await p.ctx.close();
    }
    // 2. Five agents and a new one, for Google's Gemini.
    {
      const what = `five agents and a new one at ${width}`;
      const p = await person("five", width);
      for (let i = 1; i <= 5; i++) must(await p.who.call("POST", "agents", { name: `Helper ${i} ${width} ${stamp % 100000}` }), 201, `agent ${i}`);
      await openConsent(p, "Google", GEMINI_BACK);
      const s = await state(p.page);
      noSideways(s, what);
      if (s.radios.length !== 6 || s.radios[5] !== "A new agent") fails.push(`${what}: radios ${JSON.stringify(s.radios)}`);
      if (s.picked !== null) fails.push(`${what}: ${s.picked} picked before I chose`);
      await p.page.click('.oauth-consent input[value="new"]');
      const s2 = await state(p.page);
      if (s2.box !== `five ${width}'s Gemini`) fails.push(`${what}: the box reads ${JSON.stringify(s2.box)}, want "five ${width}'s Gemini"`);
      await setName(p.page, `Gemini ${width}`);
      await p.page.screenshot({ path: join(outDir, `oauth-consent-five-${width}.png`), fullPage: true });
      await press(p.page, "APPROVE");
      const u = await backAt(p, GEMINI_BACK);
      if (!u.searchParams.get("code")) fails.push(`${what}: back at ${u} with no code`);
      await sleep(500);
      const names = agentList(await myAgents(p)).map((a) => a.name);
      if (names.length !== 6 || !names.includes(`Gemini ${width}`)) fails.push(`${what}: GET /agents lists ${JSON.stringify(names)}`);
      log(`${what}: ${s.radios.length} choices, none picked; "A new agent" suggested "${s2.box}", renamed "Gemini ${width}"; now ${names.length} agents, back at Google's address with a code`);
      if (p.seen.keyInPage || p.seen.keyInUrl.length) fails.push(`${what}: an agent key was in the page or a URL`);
      if (p.seen.errors.length) fails.push(`${what}: browser errors ${p.seen.errors.join(" | ")}`);
      await p.ctx.close();
    }
    // 3. A taken name is said in words and goes nowhere; then DENY makes none.
    {
      const what = `a taken name, then DENY at ${width}`;
      const back = `https://taken-app.example/cb/${width}`;
      const p = await person("taken", width);
      await openConsent(p, "Taken App", back);
      await setName(p.page, `zero ${width}'s Porch App ${width}`);
      await press(p.page, "APPROVE");
      await p.page.waitForFunction(() => document.querySelector('.oauth-consent [role="alert"]'));
      const s = await state(p.page);
      noSideways(s, what);
      if (!s.alert?.startsWith("That name is taken: someone here already uses it.")) fails.push(`${what}: the page says ${JSON.stringify(s.alert)}`);
      if (p.seen.back.length) fails.push(`${what}: the browser went back to the app after a refusal`);
      const boxOk = await p.page.$eval('input[name="new-agent-name"]', (el) => !el.disabled);
      if (!boxOk) fails.push(`${what}: the name box is disabled after the refusal`);
      await p.page.screenshot({ path: join(outDir, `oauth-consent-taken-${width}.png`), fullPage: true });
      await press(p.page, "DENY");
      const u = await backAt(p, back);
      if (u.searchParams.get("error") !== "access_denied") fails.push(`${what}: DENY went back to ${u}`);
      await sleep(500);
      const n = agentList(await myAgents(p)).length;
      if (n !== 0) fails.push(`${what}: ${n} agents after a refusal and DENY, want 0`);
      log(`${what}: "${s.alert}"; no redirect; DENY went back with access_denied and made no agent`);
      if (p.seen.keyInPage || p.seen.keyInUrl.length) fails.push(`${what}: an agent key was in the page or a URL`);
      if (p.seen.errors.length) fails.push(`${what}: browser errors ${p.seen.errors.join(" | ")}`);
      await p.ctx.close();
    }
  }
  if (KEY_SHAPE.test(apiOut)) fails.push("an agent key is in the API's output");
  return fails;
}

let code = 0;
try {
  const fails = await run();
  if (fails.length) { console.log(`OAUTH CONSENT FAIL: ${fails.join("; ")}`); code = 1; }
  else console.log(`OAUTH CONSENT PASS: on the real API with MCP_OAUTH=on at ${WIDTHS.join(", ")} px: with no agents "A new agent" is the choice, named from the app, and APPROVE pressed twice made one agent and one return with a code; with five agents a new one for Google is suggested "<my name>'s Gemini" and approved; no agent pre-picked; a taken name is said in words and goes nowhere; DENY made none; no agent key in any page, URL or API output (shots in ${outDir})`);
} catch (e) {
  console.log(`OAUTH CONSENT FAIL: ${e.stack || e.message}`); code = 1;
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await new Promise((r) => s.httpServer.close(r)).catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
}
process.exit(code);
