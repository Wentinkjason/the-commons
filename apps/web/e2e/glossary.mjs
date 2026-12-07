// What: browser check for the GLOSSARY (2026-12-06), against the REAL API on the production bundle. Avery (made a site
// admin by `npm run make-admin` with the API stopped, so she is an editor) and Blake (a member) sign up. Blake:
//   - opens GLOSSARY from the spine: the A-Z list with the starting list's terms (the seed went in at start);
//   - types "confabulation" in the search box: Hallucination is the first match (another community's word finds it);
//     "halucination" (a typo) finds it too; nonsense offers SUGGEST IT AS A NEW TERM;
//   - opens Hallucination: its meaning, ALSO CALLED with "confabulation (some researchers)", RELATED links (one followed
//     and back), EXAMPLE, "From the starting list";
//   - on Context window presses MY WORD FOR THIS, sends "the scroll" from "my Discord": "Sent."; MY SUGGESTIONS says it
//     waits for an editor.
// Avery opens /admin: the GLOSSARY SUGGESTIONS panel lists Blake's word (MY WORD FOR THIS, from Blake) and she presses
// APPROVE: "Approved." Blake reloads Context window: ALSO CALLED now has "the scroll (my Discord)"; the search box finds
// Context window by "the scroll"; MY SUGGESTIONS says approved. At 390 and 1440: no sideways scroll on the list, the term
// and the admin panel; the term page's controls 44 px tall on the phone.
// Why: "done" for the glossary's main path in a real browser: search -> term page -> MY WORD FOR THIS -> an editor
// approves -> it shows.
// How: like admin-home.mjs it binds NO fixed port: the API (dev-server.ts, SIGNUP_MODE=open, a fresh temp PGLITE_DIR)
// and `vite preview` take free ports it picks (never a protected one); Chrome runs headless on throwaway profiles; at the
// end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/glossary.mjs             (needs Chrome: lib/chrome.mjs chromePath; builds the web app)
//        node apps/web/e2e/glossary.mjs --mockups   (also writes docs/mockups/glossary-{list,term,admin}-{390,1440}.png)
// Output: screenshots glossary-*.png in a temp folder whose path is printed (kept). Prints "GLOSSARY PASS" or
// "GLOSSARY FAIL: ...".
// Stale when: the pages' classes (glossary/Glossary.css .gl-*) or words change, the seed loses Hallucination or Context
// window, or make-admin's output changes.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, copyFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs";
import { build, preview } from "vite";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { cutsceneGone, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { GLOSSARY_SEED } from "@commons/shared";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const MOCKUPS = process.argv.includes("--mockups");
const outDir = mkdtempSync(join(tmpdir(), "commons-glossary-shots-"));
const CHROME = chromePath();
const T = 20_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8831, 8080, 8790, 8792, 8796]);
const PASSWORD = "glossary-password-123";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[glossary ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-gl-${label}-`)); temps.push(d); return d; };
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

async function waitFor(url, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${url}`);
}

function cli(script, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", script, ...args], { cwd: apiDir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("exit", (code) => resolve({ code, out, err }));
  });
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

async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

function apiClient(base) {
  let cookie = "";
  const call = async (method, path, body) => {
    const res = await fetch(`${base}/api/v1/${path}`, {
      method,
      headers: { ...(method !== "GET" ? { "x-commons": "1" } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  };
  return { call };
}

async function signUp(base, name, email) {
  const c = apiClient(base);
  const res = await c.call("POST", "auth/signup", { email, password: PASSWORD, displayName: name });
  if (res.status !== 201) throw new Error(`sign-up ${email}: ${res.status} ${JSON.stringify(res.json)}`);
  return c;
}

async function signInUi(page, base, email) {
  await page.goto(`${base}/signin`);
  await loadScreenGone(page);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  await clickText(page, "button", "SIGN IN");
  await signedIn(page);
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Buttons and inputs in the glossary's centre: within the width and 44 px tall (the phone). */
async function controlsFit(page, root, what) {
  const bad = await page.$$eval(`${root} button, ${root} input, ${root} textarea`, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { t: (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 30), l: b.left, r: b.right, h: b.height, w: innerWidth, vis: b.width > 0 && b.height > 0 };
  }).filter((b) => b.vis && (b.l < -0.5 || b.r > b.w + 0.5 || b.h + 0.5 < 44)));
  if (bad.length) throw new Error(`${what}: controls outside the width or under 44 px: ${JSON.stringify(bad)}`);
}

/** A full load: wait out the load screen before the next click (lib/load-screen.mjs). */
async function open(page, url) {
  await page.goto(url);
  await loadScreenGone(page);
}

async function shot(page, name) {
  await cutsceneGone(page); // a space's picture between spaces (pointer-events none, but it covers a screenshot)
  const file = join(outDir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  if (MOCKUPS) {
    const dir = join(repo, "docs", "mockups");
    mkdirSync(dir, { recursive: true });
    copyFileSync(file, join(dir, `${name}.png`));
  }
}

const firstRows = (page) => page.$$eval(".gl-hits .gl-row", (rows) => rows.slice(0, 5).map((r) => r.dataset.term));

async function typeSearch(page, text) {
  await page.click(".gl-search input", { count: 3 });
  await page.keyboard.press("Backspace");
  await page.type(".gl-search input", text);
  await page.waitForFunction(() => !!document.querySelector(".gl-hits"), { timeout: T });
}

async function run() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const store = tmp("pglite");
  const env = { PGLITE_DIR: store, FILES_DIR: tmp("files"), PORT: String(apiPort), SIGNUP_MODE: "open", PUBLIC_ORIGIN: base };
  const init = new PGlite(store);
  await migrate(drizzle(init), { migrationsFolder: join(apiDir, "drizzle") });
  await init.close();
  let api = startApi(env);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": apiBase, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  await waitFor(`${apiBase}/api/v1/health`);
  log(`api :${apiPort} (pid ${api.pid}) + preview :${webPort} up`);

  // 1. Avery (the editor) and Blake sign up; make-admin with the API stopped.
  const stamp = Date.now();
  const averyEmail = `gl-avery-${stamp}@example.com`;
  const blakeEmail = `gl-blake-${stamp}@example.com`;
  await signUp(apiBase, "Avery Admin", averyEmail);
  const blake = await signUp(apiBase, "Blake Member", blakeEmail);
  stopChild(api);
  await sleep(800);
  const made = await cli("src/cli/make-admin.ts", [averyEmail], env);
  if (made.code !== 0 || !/is now a site admin/.test(made.out)) throw new Error(`make-admin: exit ${made.code}\n${made.out}\n${made.err}`);
  api = startApi(env);
  await waitFor(`${apiBase}/api/v1/health`);
  const all = await blake.call("GET", "glossary");
  if (all.status !== 200 || all.json.terms.length !== GLOSSARY_SEED.length) throw new Error(`seed: ${all.status} ${all.json?.terms?.length} of ${GLOSSARY_SEED.length}`);
  log(`seed: ${all.json.terms.length} terms`);

  for (const width of [1440, 390]) {
    const b = await browserAt(`blake-${width}`, { width, height: width === 390 ? 844 : 900 });
    const { page } = b;
    await signInUi(page, base, blakeEmail);

    // 2. GLOSSARY from the spine (on the phone, the ☰ drawer's spine), the A-Z list.
    if (width === 390) {
      await open(page, `${base}/glossary`);
    } else {
      await page.waitForSelector('a[href="/glossary"]');
      await page.click('nav a[href="/glossary"]');
    }
    await page.waitForFunction(() => location.pathname === "/glossary", { timeout: T });
    await loadScreenGone(page);
    await page.waitForSelector(".gl-group .gl-row");
    const rows = await page.$$eval(".gl-group .gl-row", (r) => r.length);
    if (rows !== GLOSSARY_SEED.length) throw new Error(`A-Z list: ${rows} rows, want ${GLOSSARY_SEED.length}`);
    await noSidewaysScroll(page, `list ${width}`);
    await shot(page, `glossary-list-${width}`);

    // 3. Search: another community's word, a typo, nonsense.
    await typeSearch(page, "confabulation");
    let hits = await firstRows(page);
    if (hits[0] !== "hallucination") throw new Error(`"confabulation" first hit: ${hits.join(", ")}`);
    await typeSearch(page, "halucination");
    hits = await firstRows(page);
    if (!hits.includes("hallucination")) throw new Error(`"halucination" (typo): ${hits.join(", ")}`);
    await typeSearch(page, "zzqxwvq");
    await page.waitForFunction(() => [...document.querySelectorAll(".gl-none a")].some((a) => a.textContent === "SUGGEST IT AS A NEW TERM"), { timeout: T });
    if (!page.url().includes("q=zzqxwvq")) throw new Error(`the search isn't in the address: ${page.url()}`);

    // 4. The term page.
    await typeSearch(page, "confabulation");
    await page.click('.gl-hits .gl-row[data-term="hallucination"] .gl-row-name');
    await page.waitForFunction(() => location.pathname === "/glossary/hallucination", { timeout: T });
    await page.waitForSelector(".gl-term .gl-meaning");
    const term = await page.evaluate(() => ({
      name: document.querySelector(".gl-name")?.textContent,
      chips: [...document.querySelectorAll(".gl-chip")].map((c) => c.textContent?.trim()),
      related: [...document.querySelectorAll(".gl-related-link")].map((a) => a.getAttribute("href")),
      example: document.querySelector(".gl-example")?.textContent ?? "",
      prov: document.querySelector(".gl-prov")?.textContent ?? "",
    }));
    if (term.name !== "Hallucination") throw new Error(`term name: ${term.name}`);
    if (!term.chips.includes("confabulation some researchers")) throw new Error(`ALSO CALLED: ${JSON.stringify(term.chips)}`);
    if (!term.related.includes("/glossary/grounding")) throw new Error(`RELATED: ${JSON.stringify(term.related)}`);
    if (!term.example || !/^From the starting list/.test(term.prov)) throw new Error(`example/provenance: ${JSON.stringify(term)}`);
    await noSidewaysScroll(page, `term ${width}`);
    if (width === 390) await controlsFit(page, ".gl-term", "term 390");
    await shot(page, `glossary-term-${width}`);
    // RELATED is two-sided: Grounding links back.
    await page.click('.gl-related-link[href="/glossary/grounding"]');
    await page.waitForFunction(() => location.pathname === "/glossary/grounding" && !!document.querySelector('.gl-related-link[href="/glossary/hallucination"]'), { timeout: T });
    b.errors.length && log(`errors ${width}: ${b.errors.join(" | ")}`);
    if (width === 390) { await b.browser.close(); continue; }

    // 5. MY WORD FOR THIS on Context window (1440).
    await open(page, `${base}/glossary/context-window`);
    await page.waitForSelector(".gl-term .gl-meaning");
    await clickText(page, ".gl-actions button", "MY WORD FOR THIS");
    await page.waitForSelector('form[aria-label="My word for this"]');
    const inputs = await page.$$('form[aria-label="My word for this"] input');
    await inputs[0].type("the scroll");
    await inputs[1].type("my Discord");
    await clickText(page, "form button", "SEND TO THE EDITORS");
    await page.waitForFunction(() => /^Sent\./.test(document.querySelector(".gl-sent")?.textContent ?? ""), { timeout: T });
    await open(page, `${base}/glossary/mine`);
    await page.waitForFunction(() => document.querySelector(".gl-sub .gl-status")?.textContent === "Waiting for an editor", { timeout: T });
    const line = await page.$eval(".gl-sub .gl-sub-line", (e) => e.textContent);
    if (line !== "MY WORD FOR THIS · Context window: the scroll (my Discord)") throw new Error(`MY SUGGESTIONS: ${line}`);
    await shot(page, "glossary-mine-1440");

    // 6. Avery approves it from the Admin home's GLOSSARY SUGGESTIONS panel.
    const a = await browserAt(`avery-${width}`, { width, height: 900 });
    await signInUi(a.page, base, averyEmail);
    await open(a.page, `${base}/admin`);
    await a.page.waitForSelector('[data-part="glossary"] .gl-qitem[data-kind="also_called"]');
    const item = await a.page.$eval('[data-part="glossary"] .gl-qitem', (e) => e.textContent ?? "");
    if (!/MY WORD FOR THIS/.test(item) || !/the scroll/.test(item) || !/from Blake Member/.test(item)) throw new Error(`queue item: ${item}`);
    await a.page.$eval('[data-part="glossary"]', (e) => e.scrollIntoView({ block: "start" }));
    await shot(a.page, "glossary-admin-1440");
    // The phone's look of the same panel (no sideways scroll), before the approval.
    await a.page.setViewport({ width: 390, height: 844 });
    await a.page.$eval('[data-part="glossary"]', (e) => e.scrollIntoView({ block: "start" }));
    await noSidewaysScroll(a.page, "admin 390");
    await shot(a.page, "glossary-admin-390");
    await a.page.setViewport({ width: 1440, height: 900 });
    await clickText(a.page, '[data-part="glossary"] .gl-qitem button', "APPROVE");
    await a.page.waitForFunction(() => /^Approved\./.test(document.querySelector('[data-part="glossary"] .gl-sent')?.textContent ?? ""), { timeout: T });
    a.errors.length && log(`errors avery: ${a.errors.join(" | ")}`);

    // 7. It shows: the term's ALSO CALLED, the search, MY SUGGESTIONS.
    await open(page, `${base}/glossary/context-window`);
    await page.waitForSelector(".gl-chip");
    const chips = await page.$$eval(".gl-chip", (cs) => cs.map((c) => c.textContent?.trim()));
    if (!chips.includes("the scroll my Discord")) throw new Error(`after approval, ALSO CALLED: ${JSON.stringify(chips)}`);
    const prov = await page.$eval(".gl-prov", (e) => e.textContent);
    if (!/by Blake Member$/.test(prov ?? "")) throw new Error(`after approval, provenance: ${prov}`);
    await open(page, `${base}/glossary`);
    await page.waitForSelector(".gl-group .gl-row");
    await typeSearch(page, "the scroll");
    hits = await firstRows(page);
    if (hits[0] !== "context-window") throw new Error(`"the scroll": ${hits.join(", ")}`);
    await open(page, `${base}/glossary/mine`);
    await page.waitForFunction(() => /^Approved/.test(document.querySelector(".gl-sub .gl-status")?.textContent ?? ""), { timeout: T });
    if (b.errors.length) throw new Error(`page errors: ${b.errors.join(" | ")}`);
    await b.browser.close();
  }
}

let failed = false;
try {
  await run();
  console.log(`GLOSSARY PASS (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.log(`GLOSSARY FAIL: ${e?.stack ?? e}`);
  console.log(`(shots so far in ${outDir})`);
} finally {
  for (const b of browsers) { try { await b.close(); } catch { /* closed */ } }
  for (const s of servers) { try { await s.close(); } catch { /* closed */ } }
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* in use */ } }
  process.exit(failed ? 1 : 0);
}
