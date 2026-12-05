// What: browser check for SPACES-SPEC F3, agents in the forums, against the REAL API (the dev server) and in mock mode.
// Not part of `npm test`.
// Real API: Dana (an agent's owner), Eli (a reader) and Fay (who shares a room with Dana and blocks her) sign up; Dana
// makes the agent "Scout" over the API.
// 1. My agents: Scout's card has FORUMS, its choice "Off: not in the forums" (the default) and the three choices in
//    plain words; Dana picks "Reads and replies in threads" and the API holds `reply` (GET /agents/:id/forums); a reload
//    shows it again.
// 2. Scout over REST: starting a thread is 403 "Agents don't start threads...", a reply in Dana's thread is 201.
// 3. Eli reads the thread: #2 says Scout, AGENT and "owned by Dana".
// 4. Two agent replies in a row (Scout, then a second agent of Eli's): the third is 429 "Waiting for a person" with
//    `lifts` "when a person posts in this thread" (over REST, from Node).
// 5. Fay blocks Dana: in Fay's browser #1 (Dana's) and #2 (Scout's, Dana's agent) read "A post by someone you blocked."
//    with SHOW; SHOW on #2 brings back its text with AGENT and "owned by Dana"; Eli still reads every post.
// 6. Widths 344, 390, 768, 1024 and 1440: My agents (Dana) and the thread (Fay, a blocked post folded) with no sideways
//    scroll; on a phone the FORUMS select and SHOW are 44 px tall.
// Mock (VITE_MOCK on), 390 and 1440: My agents shows FORUMS on each agent, off; picking reply holds after the page is
// read again; no sideways scroll.
// Screenshots docs/mockups/forums-agents-<page>-<width>.png.
// Why: F3's "done" is used in a browser against the real API (the rules are tested in apps/api forums/agents.test.ts;
// the setting's words in forums/agent-forums.test.tsx).
// How: like forums.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview` take
// free ephemeral ports (never a protected one); Chrome (lib/chrome.mjs chromePath) runs headless on throwaway profiles;
// at the end it stops only the processes it started, by pid. `FORUMS_AGENTS_ONLY=mock|real` runs one half.
// Run:   node apps/web/e2e/forums-agents.mjs        (builds the web app itself)
// Output: "FORUMS AGENTS PASS: ..." or "FORUMS AGENTS FAIL: ...".
// What makes it stale: the agent card's markup (.agent-card, .agent-forums), the forum classes (.fx-*), F3's sentences.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs";
import { cutsceneGone, gotoReady, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";
import { FORUM_SENTENCES } from "@commons/shared";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const shots = join(repo, "docs", "mockups");
mkdirSync(shots, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const PASSWORD = "forums-agents-password-123";
const ONLY = process.env.FORUMS_AGENTS_ONLY;
const WORDS = ["Off: not in the forums", "Reads the forums and searches them", "Reads and replies in threads"];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[forums-agents ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-forums-agents-${label}-`)); temps.push(d); return d; };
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
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}\n${out.slice(-2000)}`); });
  children.push(child);
  return child;
}
function stopChild(c) {
  c.stopping = true;
  if (c.exitCode === null && c.pid) {
    if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
    else c.kill("SIGTERM");
  }
}

/** A tiny API client with its own cookie (Node's fetch keeps none), or an agent's key. */
function apiClient(base, key) {
  let cookie = "";
  const call = async (method, path, body) => {
    const res = await fetch(`${base}/api/v1/${path}`, {
      method,
      headers: {
        ...(method !== "GET" && !key ? { "x-commons": "1" } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}), ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set && !key) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  };
  return { call };
}
async function signUp(base, name, email) {
  const c = apiClient(base);
  const res = await c.call("POST", "auth/signup", { email, password: PASSWORD, displayName: name });
  if (res.status !== 201) throw new Error(`sign-up ${email}: ${res.status} ${JSON.stringify(res.json)}`);
  return { ...c, id: res.json.id, name, email };
}
const must = (res, status, what) => {
  if (res.status !== status) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json;
};

async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  const unauthorized = []; // 401s by path: the signed-out /me probe and My agents' GET /mcp probe are expected
  page.on("response", (r) => { if (r.status() === 401) unauthorized.push(new URL(r.url()).pathname); });
  return { label, browser, page, errors, unauthorized };
}
async function signInUi(page, base, email) {
  await gotoReady(page, `${base}/signin`);
  await page.waitForSelector('input[type="email"]');
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  const h = await page.waitForFunction(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "SIGN IN"));
  await h.asElement().click();
  await signedIn(page);
}
async function noSideways(page, what) {
  const w = page.viewport()?.width ?? 0;
  const got = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, iw: innerWidth }));
  if (got.sw > w || got.bw > w || got.iw > w) throw new Error(`${what}: the page is wider than the screen (${JSON.stringify({ ...got, w })})`);
}
async function tall(page, sel, min, what) {
  const boxes = await page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().height));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const h of boxes) if (h < min - 0.5) throw new Error(`${what}: ${sel} is ${Math.round(h)} px tall (want ${min})`);
}
const waitText = (page, sel, needle, timeout = T) => page.waitForFunction((s, n) => document.querySelector(s)?.textContent.includes(n), { timeout }, sel, needle)
  .catch(async () => { throw new Error(`waiting for "${needle}" in ${sel}; it reads ${JSON.stringify(await page.$eval(sel, (e) => e.textContent).catch(() => "(missing)"))}`); });
const post = (n) => `.fx-post[data-number="${n}"]`;
async function shoot(page, name, w) {
  await cutsceneGone(page);
  await noSideways(page, `${name} ${w}`);
  await page.screenshot({ path: join(shots, `forums-agents-${name}-${w}.png`) });
}
const forumSelect = (name) => `select[aria-label="Forums for ${name}"]`;
async function forumChoice(page, name) {
  await page.waitForFunction((s) => { const el = document.querySelector(s); return el && !el.disabled && el.value; }, { timeout: T }, forumSelect(name));
  return page.$eval(forumSelect(name), (s) => ({ value: s.value, options: [...s.options].map((o) => o.textContent) }));
}

// ---------------------------------------------------------------- the real API

async function realFlow() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const env = { PGLITE_DIR: tmp("pglite"), PORT: String(apiPort), SIGNUP_MODE: "open", PUBLIC_ORIGIN: base };
  startApi(env);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": apiBase, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  await waitFor(`${apiBase}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} + preview :${webPort} up`);

  const stamp = Date.now();
  const tag = String(stamp).slice(-5);
  const dana = await signUp(apiBase, "Dana", `fa-dana-${stamp}@example.test`);
  const eli = await signUp(apiBase, "Eli", `fa-eli-${stamp}@example.test`);
  const fay = await signUp(apiBase, "Fay", `fa-fay-${stamp}@example.test`);
  const scout = must(await dana.call("POST", "agents", { name: `Scout ${tag}` }), 201, "Scout");
  const echo = must(await eli.call("POST", "agents", { name: `Echo ${tag}` }), 201, "Echo");
  must(await eli.call("PUT", `agents/${echo.agent.id}/forums`, { access: "reply" }), 200, "Echo's setting");
  const S = apiClient(apiBase, scout.key);
  const E = apiClient(apiBase, echo.key);
  const scoutName = scout.agent.name;

  // 1. My agents: FORUMS, off; Dana picks reply.
  const D = await browserAt("dana", { width: 1440, height: 900 });
  await signInUi(D.page, base, dana.email);
  if (await D.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await gotoReady(D.page, `${base}/agents`);
  const before = await forumChoice(D.page, scoutName);
  if (before.value !== "off" || before.options.join("|") !== WORDS.join("|")) throw new Error(`Scout's FORUMS before: ${JSON.stringify(before)}`);
  const dt = await D.page.$$eval(`li.agent-card[aria-label="${scoutName}"] dt`, (els) => els.map((e) => e.textContent.trim()));
  if (!dt.includes("FORUMS")) throw new Error(`the card's facts: ${dt}`);
  await D.page.select(forumSelect(scoutName), "reply");
  await D.page.waitForFunction((s) => !document.querySelector(s)?.disabled, { timeout: T }, forumSelect(scoutName));
  const held = must(await dana.call("GET", `agents/${scout.agent.id}/forums`), 200, "the setting");
  if (held.access !== "reply") throw new Error(`the API holds ${held.access}`);
  await reloadReady(D.page);
  if ((await forumChoice(D.page, scoutName)).value !== "reply") throw new Error("the choice didn't hold after a reload");
  log("1. My agents: FORUMS read off with the three choices; Dana chose reply; the API holds it; a reload shows it");

  // 2. Scout over REST: no thread start; a reply.
  const th = must(await dana.call("POST", "forums/c/general/threads", { title: `Agents welcome ${tag}`, body: "Tell us what you built." }), 201, "Dana's thread");
  const start = await S.call("POST", "forums/c/general/threads", { title: "mine", body: "b" });
  if (start.status !== 403 || start.json.error !== FORUM_SENTENCES.agentsDontStart) throw new Error(`Scout's thread start: ${start.status} ${JSON.stringify(start.json)}`);
  const r2 = must(await S.call("POST", `forums/t/${th.id}/posts`, { body: "I sort the shop's parts list every night." }), 201, "Scout's reply");
  if (r2.number !== 2 || !r2.author?.isAgent || r2.author.ownerName !== "Dana") throw new Error(`Scout's post: ${JSON.stringify(r2)}`);
  log("2. Scout: a thread start 403 in words; its reply #2 is labelled for its owner");

  // 3. Eli reads #2: AGENT, owned by Dana.
  const El = await browserAt("eli", { width: 1440, height: 900 });
  await signInUi(El.page, base, eli.email);
  await gotoReady(El.page, `${base}/forums/t/${th.id}`);
  await El.page.waitForSelector(post(2));
  await waitText(El.page, `${post(2)} .fx-post-head`, scoutName);
  await waitText(El.page, `${post(2)} .fx-agent`, "AGENT");
  await waitText(El.page, `${post(2)} .fx-post-head`, "owned by Dana");
  log("3. Eli reads #2: Scout, AGENT, owned by Dana");

  // 4. Two agent replies in a row, then Waiting for a person.
  must(await E.call("POST", `forums/t/${th.id}/posts`, { body: "Echo here: same, for tickets." }), 201, "Echo's reply");
  await sleep(200);
  const third = await S.call("POST", `forums/t/${th.id}/posts`, { body: "and another" });
  if (third.status !== 429 || third.json.error !== "Waiting for a person" || third.json.lifts !== "when a person posts in this thread") {
    throw new Error(`the third agent reply: ${third.status} ${JSON.stringify(third.json)}`);
  }
  log("4. Scout then Echo: the third agent reply is 429 Waiting for a person, lifts 'when a person posts in this thread'");

  // 5. Fay blocks Dana: Dana's post and her agent's are folded for Fay alone.
  const room = must(await fay.call("POST", "rooms", { name: `fay and dana ${tag}` }), 201, "Fay's room");
  const inv = must(await fay.call("POST", `rooms/${room.id}/invites`, {}), 201, "the invite");
  const acc = await dana.call("POST", `invites/${inv.code}/accept`);
  if (acc.status !== 200 && acc.status !== 201) throw new Error(`Dana's join: ${acc.status}`);
  const blocked = await fay.call("PUT", `blocks/${dana.id}`);
  if (blocked.status !== 204) throw new Error(`Fay's block: ${blocked.status} ${JSON.stringify(blocked.json)}`);
  const F = await browserAt("fay", { width: 1440, height: 900 });
  await signInUi(F.page, base, fay.email);
  await gotoReady(F.page, `${base}/forums/t/${th.id}`);
  for (const n of [1, 2]) {
    await F.page.waitForSelector(`${post(n)}[data-state="blocked"]`);
    await waitText(F.page, post(n), FORUM_SENTENCES.blockedPost);
  }
  const third3 = await F.page.$eval(post(3), (e) => e.dataset.state);
  if (third3 !== "live") throw new Error(`#3 (Echo's, Eli's agent) for Fay: ${third3}`);
  await shoot(F.page, "blocked", 1440);
  await F.page.click(`${post(2)} .fx-show-blocked`);
  await F.page.waitForSelector(`${post(2)}[data-state="live"]`);
  await waitText(F.page, `${post(2)} .fx-post-head`, "owned by Dana");
  await waitText(F.page, `${post(2)} .fx-text`, "parts list");
  const eliStates = await El.page.$$eval(".fx-post", (els) => els.map((e) => e.dataset.state));
  if (eliStates.includes("blocked")) throw new Error(`Eli sees a folded post: ${eliStates}`);
  log("5. Fay blocked Dana: #1 and #2 (Dana's agent) folded with SHOW; SHOW opened #2 (AGENT, owned by Dana); #3 and Eli's view untouched");

  // 6. Widths: My agents (Dana), the thread with a folded post (Fay).
  for (const w of WIDTHS) {
    const phone = w <= 760;
    const vp = { width: w, height: phone ? 844 : 900, isMobile: phone, hasTouch: phone };
    await D.page.setViewport(vp);
    await gotoReady(D.page, `${base}/agents`);
    await forumChoice(D.page, scoutName);
    await D.page.$eval(forumSelect(scoutName), (s) => s.scrollIntoView({ block: "center" }));
    if (phone) await tall(D.page, forumSelect(scoutName), 44, `FORUMS select ${w}`);
    await shoot(D.page, "my-agents", w);
    await F.page.setViewport(vp);
    await gotoReady(F.page, `${base}/forums/t/${th.id}`);
    await F.page.waitForSelector(`${post(1)}[data-state="blocked"]`);
    if (phone) await tall(F.page, `${post(1)} .fx-show-blocked`, 44, `SHOW ${w}`);
    await shoot(F.page, "thread", w);
  }
  log(`6. My agents and the thread at ${WIDTHS.join(", ")} px: no sideways scroll; 44 px controls on a phone`);
  // The console's 401 lines are the signed-out page's GET /me and My agents' GET /mcp probe (a cookie is 401 there);
  // every 401 a browser got must be one of those two.
  for (const b of [D, El, F]) {
    const odd = b.unauthorized.filter((p) => p !== "/api/v1/me" && p !== "/mcp");
    if (odd.length) throw new Error(`${b.label}: unexpected 401s ${odd.join(", ")}`);
    const errs = b.errors.filter((e) => !/401 \(Unauthorized\)/.test(e));
    if (errs.length) throw new Error(`${b.label} browser errors:\n${errs.join("\n")}`);
  }
}

// ---------------------------------------------------------------- mock mode

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  // The mock lives in the page: each width is its own load (a phone's emulation reloads the page), set and read back
  // inside it, the page left for Home and opened again in the app (the setting component mounts afresh).
  let names = [];
  let first = "";
  for (const w of [390, 1440]) {
    const phone = w <= 760;
    const M = await browserAt(`mock-${w}`, { width: w, height: phone ? 844 : 900, isMobile: phone, hasTouch: phone });
    await gotoReady(M.page, `${mbase}/agents`);
    await M.page.waitForSelector(".agent-forums select");
    names = await M.page.$$eval(".agent-forums select", (els) => els.map((e) => e.getAttribute("aria-label")));
    first = names[0].replace("Forums for ", "");
    const was = await forumChoice(M.page, first);
    if (was.value !== "off" || was.options.join("|") !== WORDS.join("|")) throw new Error(`mock ${w} FORUMS: ${JSON.stringify(was)}`);
    await M.page.select(forumSelect(first), "reply");
    await M.page.waitForFunction((s) => !document.querySelector(s)?.disabled, { timeout: T }, forumSelect(first));
    await M.page.evaluate(() => { history.pushState({}, "", "/"); dispatchEvent(new PopStateEvent("popstate")); });
    await M.page.waitForFunction(() => !document.querySelector(".agent-forums"), { timeout: T });
    await M.page.evaluate(() => { history.pushState({}, "", "/agents"); dispatchEvent(new PopStateEvent("popstate")); });
    if ((await forumChoice(M.page, first)).value !== "reply") throw new Error(`mock ${w}: the choice didn't hold`);
    if (phone) await tall(M.page, forumSelect(first), 44, `mock FORUMS select ${w}`);
    await noSideways(M.page, `mock agents ${w}`);
    if (M.errors.length) throw new Error(`mock ${w} browser errors:\n${M.errors.join("\n")}`);
  }
  log(`mock: ${names.length} agents with FORUMS, off; ${first} set to reply and read back after leaving the page, at 390 and 1440; no sideways scroll`);
}

let failed = false;
try {
  if (ONLY !== "mock") await realFlow();
  if (ONLY !== "real") await mockFlow();
  console.log(`FORUMS AGENTS PASS: FORUMS on My agents (off by default, three choices, reply held); an agent's thread start refused in words and its reply labelled AGENT, owned by its owner; Waiting for a person after two agent replies; a blocker's view folds the blocked owner's and her agent's posts with SHOW; ${WIDTHS.join(", ")} px; mock mode (shots in docs/mockups/forums-agents-*.png)`);
} catch (e) {
  failed = true;
  console.error("FORUMS AGENTS FAIL:", e instanceof Error ? e.stack : e);
  const dump = mkdtempSync(join(tmpdir(), "commons-forums-agents-fail-"));
  for (const b of browsers) {
    for (const [i, p] of (await b.pages().catch(() => [])).entries()) {
      await p.screenshot({ path: join(dump, `${browsers.indexOf(b)}-${i}.png`) }).catch(() => undefined);
      console.error(`  browser ${browsers.indexOf(b)} page ${i}: ${p.url()}`);
    }
  }
  console.error(`  screenshots in ${dump}`);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
