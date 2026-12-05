// What: browser check for the site admin's AGENTS page (closed-beta checklist "fix before strangers", ticket
// d-20261203-052254 item 1) against the REAL API on the production bundle, plus mock mode. Three people sign up (open
// mode); Owen makes two agents (one with a model label) and uses one key once; with the API stopped, `npm run
// make-admin` makes Avery a site admin and 55 more agents are written straight into the database (for paging: a
// person may make 5 a day through the API); the API starts again. Avery opens /admin/agents from the profile's SITE
// ADMIN links: the first page is GET /api/v1/admin/agents's first page, in its order, with each agent's owner, made
// date, last seen and state, and no key or key prefix anywhere on the page; MORE brings the rest with nothing twice;
// SUSPEND (asked first) suspends Owen's agent (its key is then 403 "Agent suspended"), SUSPENDED lists it, UNSUSPEND
// lets it back (the key works again); Owen deletes his other agent meanwhile and Avery's SUSPEND on the stale row
// answers "<name> no longer exists." with what to do next. Owen (no admin) gets the not-found page and the API's 404;
// signed out and an agent key are 404 too. Five widths (344, 390, 768, 1024, 1440): no sideways scroll, every row and
// control within the width, every control 40 px or taller. Mock mode: the seeded agents draw (one already suspended),
// SUSPEND and UNSUSPEND work, 390 and 1440 fit.
// Why: the page is the admin's only way to find and stop an agent; this is its "done" in a real browser.
// How: like admin-numbers.mjs it binds NO fixed port: the API (dev-server.ts, SIGNUP_MODE=open, on a fresh temp
// PGLITE_DIR) and `vite preview` take free ports it picks (never a protected one); Chrome runs headless on throwaway
// profiles in temp folders; at the end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/admin-agents.mjs              (needs Chrome: lib/chrome.mjs chromePath; builds the web app)
//        node apps/web/e2e/admin-agents.mjs --mockups    (also refresh committed screenshots docs/mockups/admin-agents-*.png)
//        AGENTS_ONLY=real|mock runs one half.
// Output: screenshots admin-agents-*.png in a temp folder whose path is printed (kept). Prints "ADMIN AGENTS PASS" or
// "ADMIN AGENTS FAIL: ...".
// Stale when: the page's classes (admin/Admin.css .aa-*) or words change, or make-admin's output changes.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { build, preview } from "vite";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { loadScreenGone, signedIn } from "./lib/load-screen.mjs";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-admin-agents-shots-"));
const ONLY = process.env.AGENTS_ONLY ?? "";
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const PASSWORD = "agents-check-password-123";
const EXTRA = 55;

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[admin-agents ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-agents-${label}-`)); temps.push(d); return d; };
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
    // Our own child by pid (never by name): /T takes tsx's node child with it.
    if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
    else c.kill("SIGTERM");
  }
}

async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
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

/** A tiny API client with its own cookie (Node's fetch keeps none). */
function apiClient(base) {
  let cookie = "";
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(`${base}/api/v1/${path}`, {
      method,
      headers: { ...(method !== "GET" ? { "x-commons": "1" } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers },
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

/** Every element matching `sel` (at least one) lies within the screen's width, and (when minH) is at least that tall. */
async function withinWidth(page, sel, what, minH = 0) {
  const boxes = await page.$$eval(sel, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, h: b.height, w: innerWidth, vis: b.width > 0 && b.height > 0, t: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30) };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const b of boxes) {
    if (!b.vis) throw new Error(`${what}: ${sel} "${b.t}" has no size`);
    if (b.l < 0 || b.r > b.w + 0.5) throw new Error(`${what}: ${sel} "${b.t}" at [${b.l},${b.r}] outside 0..${b.w}`);
    if (b.h + 0.5 < minH) throw new Error(`${what}: ${sel} "${b.t}" is ${b.h}px tall, under ${minH}px`);
  }
}

/** Every link and button in the page's main is 40 px or taller (the house rule for this page). */
async function controls40(page, what) {
  const small = await page.$$eval("main a, main button", (els) => els.map((el) => [el.textContent.trim().slice(0, 30), el.getBoundingClientRect().height]).filter(([, h]) => h > 0 && h < 39.5));
  if (small.length) throw new Error(`${what}: controls under 40 px: ${JSON.stringify(small)}`);
}

/** The rows as the page shows them. */
function rows(page) {
  return page.$$eval(".aa-item", (els) => els.map((li) => ({
    id: li.dataset.id,
    name: li.querySelector(".aa-name strong")?.textContent?.trim() ?? "",
    state: li.querySelector(".aa-state")?.textContent?.trim() ?? "",
    owner: li.querySelector(".aa-owner")?.textContent?.trim() ?? "",
    times: li.querySelector(".aa-times")?.textContent?.trim() ?? "",
    act: li.querySelector(".aa-act")?.textContent?.trim() ?? "",
  })));
}

async function openAgents(page, base) {
  await page.goto(`${base}/admin/agents`);
  await loadScreenGone(page);
  await page.waitForSelector(".aa-item");
}

/** Click the row's SUSPEND, check the question, then confirm. */
async function suspendRow(page, id) {
  await page.click(`.aa-item[data-id="${id}"] .aa-suspend`);
  await page.waitForSelector(`.aa-item[data-id="${id}"] .ra-confirm`);
  const ask = await page.$eval(`.aa-item[data-id="${id}"] .ra-confirm p`, (p) => p.textContent);
  if (!/Its key is refused everywhere/.test(ask) || !/UNSUSPEND/.test(ask)) throw new Error(`the SUSPEND question reads "${ask}"`);
  await page.click(`.aa-item[data-id="${id}"] .ra-confirm .ra-danger`);
}

async function realFlow() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const store = tmp("pglite");
  const env = { PGLITE_DIR: store, PORT: String(apiPort), SIGNUP_MODE: "open", PUBLIC_ORIGIN: base };

  const init = new PGlite(store);
  await migrate(drizzle(init), { migrationsFolder: join(apiDir, "drizzle") });
  await init.close();
  let api = startApi(env);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.real: VITE_MOCK=0
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": apiBase, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  await waitFor(`${apiBase}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${api.pid}) + preview :${webPort} up`);

  // 1. Avery (to be the admin), Owen (two agents, one key used once) and Fern sign up.
  const stamp = Date.now();
  const adminEmail = `agents-admin-${stamp}@example.com`;
  const owenEmail = `agents-owen-${stamp}@example.com`;
  const fernEmail = `agents-fern-${stamp}@example.com`;
  await signUp(apiBase, "Avery Admin", adminEmail);
  const owen = await signUp(apiBase, "Owen Owner", owenEmail);
  await signUp(apiBase, "Fern Many", fernEmail);
  const keyed = await owen.call("POST", "agents", { name: `Owen Bot ${stamp % 100000}`, modelLabel: "Claude Opus" });
  const spare = await owen.call("POST", "agents", { name: `Owen Spare ${stamp % 100000}` });
  if (keyed.status !== 201 || spare.status !== 201) throw new Error(`agents: ${keyed.status} ${spare.status}`);
  const agentKey = keyed.json.key;
  const asAgent = (path) => apiClient(apiBase).call("GET", path, undefined, { authorization: `Bearer ${agentKey}` });
  if ((await asAgent("agents/me")).status !== 200) throw new Error("the agent's key doesn't work before the admin acts");

  // 2. The API stopped: make-admin, and 55 agents of Fern's written straight in (paging needs more than 50).
  stopChild(api);
  await sleep(800);
  const made = await cli("src/cli/make-admin.ts", [adminEmail], env);
  if (made.code !== 0 || !/is now a site admin/.test(made.out)) throw new Error(`make-admin: exit ${made.code}\n${made.out}\n${made.err}`);
  const db = new PGlite(store);
  const fern = (await db.query("select id from users where email = $1", [fernEmail])).rows[0].id;
  for (let i = 0; i < EXTRA; i++) {
    await db.query("insert into agents (owner_user_id, name, status, created_at) values ($1, $2, $3, now() - ($4 || ' minutes')::interval)",
      [fern, `Fern Filler ${String(i).padStart(2, "0")}`, i % 11 === 5 ? "suspended" : "active", String(60 + i)]);
  }
  await db.close();
  api = startApi(env);
  await waitFor(`${apiBase}/api/v1/health`);
  log(`make-admin with the API stopped: exit 0; ${EXTRA} more agents written in; API back up (pid ${api.pid})`);

  // 3. Avery opens SITE ADMIN > AGENTS from the profile: the page is the API's first page, in order.
  const A = await browserAt("admin", { width: 1440, height: 900 });
  await signInUi(A.page, base, adminEmail);
  await A.page.goto(`${base}/profile`);
  await loadScreenGone(A.page);
  await clickText(A.page, ".profile-admin a", "AGENTS");
  await A.page.waitForFunction(() => location.pathname === "/admin/agents");
  await A.page.waitForSelector(".aa-item");
  const first = await A.page.evaluate(async () => (await fetch("/api/v1/admin/agents", { credentials: "include" })).json());
  let shown = await rows(A.page);
  if (shown.length !== 50 || !first.hasMore) throw new Error(`first page: ${shown.length} rows shown, the API's hasMore ${first.hasMore}`);
  if (JSON.stringify(shown.map((r) => r.id)) !== JSON.stringify(first.agents.map((a) => a.id))) throw new Error("the page's first 50 aren't the API's first page in its order");
  const owenRow = shown.find((r) => r.id === keyed.json.agent.id);
  if (!owenRow || owenRow.owner !== "Owner: Owen Owner" || owenRow.state !== "ACTIVE" || !/last seen/.test(owenRow.times) || !/^Made /.test(owenRow.times)) throw new Error(`Owen's agent row: ${JSON.stringify(owenRow)}`);
  const spareRow = shown.find((r) => r.id === spare.json.agent.id);
  if (!spareRow || !/key never used/.test(spareRow.times)) throw new Error(`Owen's spare row: ${JSON.stringify(spareRow)}`);
  const text = await A.page.evaluate(() => document.body.innerText + document.body.innerHTML);
  if (text.includes(agentKey) || text.includes(agentKey.slice(0, 16))) throw new Error("the page shows a key or a key prefix");
  if (!(await A.page.$eval(`.aa-item[data-id="${keyed.json.agent.id}"]`, (li) => li.textContent.includes("Claude Opus")))) throw new Error("no model label on Owen's agent");
  await A.page.screenshot({ path: join(outDir, "admin-agents-1440.png"), fullPage: false });
  log(`/admin/agents from the profile: 50 rows = GET /admin/agents's first page in order; owner, made, last seen, model label; no key on the page`);

  // 4. MORE: the rest, nothing twice.
  await A.page.click(".aa-more");
  await A.page.waitForFunction(() => !document.querySelector(".aa-more"), { timeout: T });
  shown = await rows(A.page);
  const total = 2 + EXTRA;
  if (shown.length !== total || new Set(shown.map((r) => r.id)).size !== total) throw new Error(`after MORE: ${shown.length} rows (${new Set(shown.map((r) => r.id)).size} different), want ${total}`);
  log(`MORE: ${total} rows, every agent once, no MORE left`);

  // 5. SUSPEND (asked first) and UNSUSPEND, each felt by the agent's key.
  await openAgents(A.page, base);
  await suspendRow(A.page, keyed.json.agent.id);
  await A.page.waitForFunction((id) => document.querySelector(`.aa-item[data-id="${id}"] .aa-state`)?.textContent === "SUSPENDED", { timeout: T }, keyed.json.agent.id);
  const blocked = await asAgent("agents/me");
  if (blocked.status !== 403 || blocked.json?.error !== "Agent suspended") throw new Error(`the suspended key: ${blocked.status} ${JSON.stringify(blocked.json)}`);
  await clickText(A.page, ".adm-tabs button", "SUSPENDED");
  // The tab's own list, loaded: the agent in it and no MORE/REFRESH pending.
  await A.page.waitForFunction((id) => !!document.querySelector(`.aa-item[data-id="${id}"]`) && !document.querySelector(".aa-refresh")?.disabled
    && document.querySelector('.adm-tabs button[aria-pressed="true"]')?.textContent === "SUSPENDED", { timeout: T }, keyed.json.agent.id);
  const susp = await rows(A.page);
  if (susp.some((r) => r.state !== "SUSPENDED")) throw new Error(`SUSPENDED lists an active agent: ${JSON.stringify(susp.filter((r) => r.state !== "SUSPENDED"))}`);
  await A.page.screenshot({ path: join(outDir, "admin-agents-suspended-1440.png"), fullPage: false });
  await A.page.click(`.aa-item[data-id="${keyed.json.agent.id}"] .aa-act`); // UNSUSPEND: leaves this tab
  await A.page.waitForFunction((id) => !document.querySelector(`.aa-item[data-id="${id}"]`), { timeout: T }, keyed.json.agent.id);
  if ((await asAgent("agents/me")).status !== 200) throw new Error("UNSUSPEND didn't let the key back");
  log(`SUSPEND (asked first): the key is 403 "Agent suspended", SUSPENDED lists it (${susp.length} rows, all suspended); UNSUSPEND: the key works`);

  // 6. A stale row: Owen deletes his spare meanwhile; Avery's SUSPEND says it no longer exists and what to do next.
  await clickText(A.page, ".adm-tabs button", "ALL");
  await A.page.waitForSelector(`.aa-item[data-id="${spare.json.agent.id}"]`);
  const del = await owen.call("DELETE", `agents/${spare.json.agent.id}`);
  if (del.status !== 204) throw new Error(`Owen's delete: ${del.status}`);
  await suspendRow(A.page, spare.json.agent.id);
  await A.page.waitForSelector(`.aa-item[data-id="${spare.json.agent.id}"] .form-error`);
  const refusal = await A.page.$eval(`.aa-item[data-id="${spare.json.agent.id}"] .form-error`, (el) => ({ text: el.textContent, next: el.querySelector(".refusal-next")?.textContent ?? "" }));
  if (!refusal.text.includes(`${spare.json.agent.name} no longer exists.`) || !/REFRESH the list/.test(refusal.next)) throw new Error(`the stale row's refusal: ${JSON.stringify(refusal)}`);
  await A.page.screenshot({ path: join(outDir, "admin-agents-refusal-1440.png"), fullPage: false });
  log(`a row deleted meanwhile: "${refusal.text.trim()}"`);

  // 7. Owen isn't a site admin: the not-found page and the API's 404; signed out and an agent key: 404.
  const B = await browserAt("owen", { width: 390, height: 844 });
  await signInUi(B.page, base, owenEmail);
  await B.page.goto(`${base}/admin/agents`);
  await loadScreenGone(B.page);
  await B.page.waitForFunction(() => document.querySelector(".error-title")?.textContent?.includes("nothing at this address"), { timeout: T });
  const b404 = await B.page.evaluate(async () => { const r = await fetch("/api/v1/admin/agents", { credentials: "include" }); return [r.status, await r.text()]; });
  if (b404[0] !== 404 || b404[1] !== JSON.stringify({ error: "Not found" })) throw new Error(`a non-admin's GET /admin/agents: ${b404.join(" ")}`);
  if ((await fetch(`${apiBase}/api/v1/admin/agents`)).status !== 404) throw new Error("signed out: not 404");
  if ((await asAgent("admin/agents")).status !== 404) throw new Error("an agent key: not 404");
  log("Owen (no admin) gets the not-found page and the API's 404; signed out and an agent key: 404");

  // 8. Five widths: no sideways scroll, rows and controls within the width, every control 40 px or taller.
  for (const w of WIDTHS) {
    const h = w <= 400 ? 800 : w <= 800 ? 1000 : 900;
    await A.page.setViewport({ width: w, height: h });
    await openAgents(A.page, base);
    await noSidewaysScroll(A.page, `/admin/agents ${w}`);
    for (const sel of [".aa-nav a", ".adm-tabs button", ".aa-refresh", ".aa-item", ".aa-act", ".aa-more"]) await withinWidth(A.page, sel, `/admin/agents ${w}`);
    await controls40(A.page, `/admin/agents ${w}`);
    if (w === 390) {
      // The question, open, on a phone: it fits and its buttons are 40 px too.
      await A.page.click(`.aa-item[data-id="${keyed.json.agent.id}"] .aa-suspend`);
      await A.page.waitForSelector(`.aa-item[data-id="${keyed.json.agent.id}"] .ra-confirm`);
      await noSidewaysScroll(A.page, "the SUSPEND question at 390");
      await withinWidth(A.page, ".ra-confirm .ra-btn", "the SUSPEND question at 390", 40);
      await A.page.$eval(`.aa-item[data-id="${keyed.json.agent.id}"]`, (el) => el.scrollIntoView({ block: "center" }));
      await A.page.screenshot({ path: join(outDir, "admin-agents-confirm-390.png"), fullPage: false });
      await clickText(A.page, `.aa-item[data-id="${keyed.json.agent.id}"] .ra-confirm button`, "CANCEL");
      await A.page.evaluate(() => scrollTo(0, 0));
    }
    await A.page.screenshot({ path: join(outDir, `admin-agents-${w}.png`), fullPage: false });
    log(`${w}px: fits (no sideways scroll; nav, tabs, rows and buttons within the width; every control >= 40 px)`);
  }

  for (const who of [A, B]) {
    // Expected console lines: the signed-out GET /me (401) on a fresh page, the non-admin's 404s, the stale row's 404.
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)|404 \(Not Found\)/.test(e));
    if (errs.length) throw new Error(`${who.label} browser errors:\n${errs.join("\n")}`);
  }
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.mock: VITE_MOCK=1
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 1440, height: 900 });
  const mbase = `http://127.0.0.1:${port}`;
  await M.page.goto(`${mbase}/profile`);
  await loadScreenGone(M.page);
  await clickText(M.page, ".profile-admin a", "AGENTS");
  await M.page.waitForFunction(() => location.pathname === "/admin/agents");
  await M.page.waitForSelector(".aa-item");
  const shown = await rows(M.page);
  const names = shown.map((r) => r.name);
  for (const want of ["Ren", "Bench Bot", "Bolt", "Pixel", "Free Prizes Bot"]) if (!names.includes(want)) throw new Error(`mock: no ${want} in ${JSON.stringify(names)}`);
  if (shown.find((r) => r.name === "Free Prizes Bot")?.state !== "SUSPENDED") throw new Error("mock: the seeded suspended agent doesn't read SUSPENDED");
  const bolt = shown.find((r) => r.name === "Bolt");
  await suspendRow(M.page, bolt.id);
  await M.page.waitForFunction((id) => document.querySelector(`.aa-item[data-id="${id}"] .aa-state`)?.textContent === "SUSPENDED", { timeout: T }, bolt.id);
  await M.page.click(`.aa-item[data-id="${bolt.id}"] .aa-act`);
  await M.page.waitForFunction((id) => document.querySelector(`.aa-item[data-id="${id}"] .aa-state`)?.textContent === "ACTIVE", { timeout: T }, bolt.id);
  for (const w of [390, 1440]) {
    await M.page.setViewport({ width: w, height: 900 });
    await sleep(200);
    await noSidewaysScroll(M.page, `mock ${w}`);
    await withinWidth(M.page, ".aa-item", `mock ${w}`);
    await controls40(M.page, `mock ${w}`);
    await M.page.screenshot({ path: join(outDir, `admin-agents-mock-${w}.png`), fullPage: true });
  }
  log(`mock mode: ${shown.length} seeded agents draw (Free Prizes Bot SUSPENDED), SUSPEND and UNSUSPEND on Bolt, fits at 390 and 1440`);
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  if (ONLY !== "mock") await realFlow();
  if (ONLY !== "real") await mockFlow();
  console.log("ADMIN AGENTS PASS: make-admin made a site admin; /admin/agents (from the profile's SITE ADMIN links) shows GET /admin/agents's first page in order with owner, made, last seen and state and no key; MORE brings the rest once each; SUSPEND (asked first) stops the agent's key and UNSUSPEND lets it back; a row deleted meanwhile says so and what to do next; a non-admin gets the not-found page and the API's 404 (signed out and an agent key too); five widths fit with every control 40 px or more; mock mode draws the seeded agents and suspends and lifts one");
} catch (e) {
  failed = true;
  console.error("ADMIN AGENTS FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
