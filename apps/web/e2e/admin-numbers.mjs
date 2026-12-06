// What: browser check for OPERATIONS (ticket d-20261205-082529, docs/PHASE1-SPEC.md "Operations (2026-12-05)"; the page
// grew from SITE NUMBERS, "Site numbers" 2026-12-02) against the REAL API, plus mock mode. Three people sign up (open
// mode), `npm run make-admin` makes the first a site admin (API stopped, then started again, as beta-gate.mjs does), a
// little activity is seeded through the API (two rooms, one made public, five messages, an agent whose key is used, a
// failed sign-in), the API reads a backup folder holding a LAST-OK marker (BACKUP_STATUS_DIR), and the admin signs in
// through /signin (a signed-out page load, counted) and opens OPERATIONS from the profile's SITE ADMIN links. Checked:
// the big numbers match GET /api/v1/admin/operations' numbers with the same "as of"; the five sections are there with a
// value and a sentence on every number, and real numbers (3 registered, 1 page load, 1 failed sign-in, the backup's
// time and its off-box copy, "not measured here" for PGlite's size, agents' calls an hour, messages an hour); the two
// 14-day charts; the page says days are UTC; REFRESH works. OPERATORS: the admin GRANTs the third person by email, who
// then sees SITE OPERATIONS on the profile and the page with no admin link and no OPERATORS section, and meets the API's
// 404 on every admin route but this one; REVOKE (asked first) takes it back and the page is the not-found page again.
// A person who is neither gets the not-found page and the API's 404 (signed out and an agent key too). The admin's page
// at 344, 390, 768, 1024 and 1440 px, the operator's at 390: no sideways scroll, every stat, chart row, table and
// control within the width, controls 32 px or taller (REFRESH, GRANT and REVOKE 44 on phones). Mock mode: the mock
// admin's seeded numbers and Sam, the seeded operator.
// Why: the spec's "done" for the web half; the counts themselves are unit-tested (apps/api/src/ops/*.test.ts).
// How: like beta-gate.mjs it binds NO fixed port: the API (dev-server.ts, SIGNUP_MODE=open, on a fresh temp PGLITE_DIR)
// and `vite preview` take free ports it picks (never a protected one); Chrome runs headless on throwaway profiles in
// temp folders; at the end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/admin-numbers.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/admin-numbers.mjs --mockups    (also refresh committed screenshots docs/mockups/operations-*)
// Output: screenshots operations-*.png in a temp folder whose path is printed (kept), so a rerun leaves no tracked file
// dirty. Prints "ADMIN NUMBERS PASS" or "ADMIN NUMBERS FAIL: ...".
// Stale when: the page's classes (admin/Numbers.css) or labels change, or make-admin's output changes.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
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
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-numbers-shots-"));
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const PASSWORD = "numbers-check-password-123";
const SECTIONS = ["server", "visitors", "people", "activity", "trouble"];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[admin-numbers ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-numbers-${label}-`)); temps.push(d); return d; };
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

/** What the page shows: the big numbers, "as of", the charts, the counts table, the sections' stats. */
function readPage(page) {
  return page.evaluate(() => ({
    title: document.querySelector("h1")?.textContent?.trim() ?? "",
    big: Object.fromEntries([...document.querySelectorAll(".num-tile")].map((li) => [li.dataset.key, li.querySelector(".num-value").textContent.trim()])),
    asOf: document.querySelector(".num-asof")?.textContent?.trim() ?? "",
    days: [...document.querySelectorAll(".num-chart.num-days")].map((ol) => [...ol.querySelectorAll(".num-row")].map((li) => ({
      day: li.querySelector(".num-day")?.textContent?.trim() ?? "", val: li.querySelector(".num-val")?.textContent?.trim() ?? "",
    }))),
    hours: [...document.querySelectorAll(".num-chart.ops-hours")].map((ol) => [...ol.querySelectorAll(".num-row")].map((li) => ({
      hour: li.querySelector(".num-day")?.textContent?.trim() ?? "", val: li.querySelector(".num-val")?.textContent?.trim() ?? "",
    }))),
    table: Object.fromEntries([...document.querySelectorAll(".num-more tr")].map((tr) => [tr.querySelector("th").textContent.trim(), tr.querySelector("td").textContent.trim()])),
    sections: Object.fromEntries([...document.querySelectorAll(".ops-section")].map((s) => [s.dataset.section, Object.fromEntries(
      [...s.querySelectorAll(".ops-stat")].map((li) => [li.dataset.key, {
        value: li.querySelector(".ops-value")?.textContent?.trim() ?? "",
        sub: li.querySelector(".ops-sub-line")?.textContent?.trim() ?? "",
        what: li.querySelector(".ops-what")?.textContent?.trim() ?? "",
      }]),
    )])),
    operators: !!document.querySelector(".ops-operators"),
    nav: [...document.querySelectorAll(".num-nav a")].map((a) => a.textContent.trim()),
    text: document.body.innerText,
  }));
}

/** The big numbers as the page should write them, from the API's answer. */
const expectedBig = (n) => ({
  people: String(n.people.total),
  online: String(n.onlineNow.people + n.onlineNow.agents),
  active: String(n.active.today),
  messages: String(n.messages.today.people + n.messages.today.agents),
  rooms: String(n.rooms.live),
});
const asOfText = (iso) => `as of ${iso.slice(0, 19).replace("T", " ")} UTC`;

async function openOps(page, base) {
  await page.goto(`${base}/admin/numbers`);
  await loadScreenGone(page);
  await page.waitForSelector(".num-big .num-tile");
  await page.waitForSelector(".ops-section[data-section=trouble] .ops-stat");
}

/** The page's numbers match the API's answer with the same asOf (one counted answer). Retries past a cache turn. */
async function pageMatchesApi(page, what) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const shown = await readPage(page);
    const api = await page.evaluate(async () => (await fetch("/api/v1/admin/operations", { credentials: "include" })).json());
    if (shown.asOf !== asOfText(api.asOf)) { await clickText(page, "button", "REFRESH"); await sleep(800); continue; }
    const want = expectedBig(api.numbers);
    for (const k of Object.keys(want)) if (shown.big[k] !== want[k]) throw new Error(`${what}: ${k} shows ${shown.big[k]}, the API says ${want[k]}`);
    return { shown, api };
  }
  throw new Error(`${what}: the page's "as of" never matched the API's`);
}

/** Five sections, every number with a value and its sentence. */
function fiveSections(shown, what) {
  const keys = Object.keys(shown.sections);
  if (JSON.stringify(keys) !== JSON.stringify(SECTIONS)) throw new Error(`${what}: sections ${keys.join(", ")}`);
  for (const [s, stats] of Object.entries(shown.sections)) {
    if (!Object.keys(stats).length) throw new Error(`${what}: ${s} has no numbers`);
    for (const [k, v] of Object.entries(stats)) {
      if (!v.value || !v.what || !/\.$/.test(v.what)) throw new Error(`${what}: ${s}.${k} lacks a value or its sentence: ${JSON.stringify(v)}`);
    }
  }
}

/** The page fits at this width: no sideways scroll, everything within the width, controls tall enough. */
async function fits(page, w, what, admin) {
  await noSidewaysScroll(page, `${what} ${w}`);
  await withinWidth(page, ".num-nav a", `${what} ${w}`, 32);
  await withinWidth(page, ".num-refresh", `${what} ${w}`, w <= 600 ? 44 : 32);
  for (const sel of [".num-tile", ".ops-section", ".ops-stat", ".ops-what", ".num-row", ".num-val", ".num-more", ".ops-made", ".ops-named", ".num-measures"]) {
    await withinWidth(page, sel, `${what} ${w}`);
  }
  if (admin) {
    await withinWidth(page, ".ops-grant input", `${what} ${w}`, 40);
    await withinWidth(page, ".ops-grant-btn", `${what} ${w}`, w <= 600 ? 44 : 40);
  }
  const small = await page.$$eval("main a, main button, main input", (els) => els.map((el) => [el.textContent.trim() || el.type, el.getBoundingClientRect().height]).filter(([, hh]) => hh < 31.5));
  if (small.length) throw new Error(`${what} ${w}: controls under 32 px: ${JSON.stringify(small)}`);
}

async function realFlow() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const store = tmp("pglite");
  // The backup folder the API reads (BACKUP_STATUS_DIR): a LAST-OK marker in backup.sh's own format.
  const backups = tmp("backups");
  writeFileSync(join(backups, "LAST-OK"), `${new Date(Date.now() - 3600_000).toISOString().slice(0, 19)}Z backup ok: /var/backups/commons/commons-x.dump (1M, 37 tables with data; 1 kept; files: none; off-box: snapshot 1a2b3c4d)\n`);
  const env = { PGLITE_DIR: store, PORT: String(apiPort), SIGNUP_MODE: "open", PUBLIC_ORIGIN: base, BACKUP_STATUS_DIR: backups };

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

  // 1. Three people sign up; the first becomes a site admin (the API stopped for make-admin, as the runbook says).
  const stamp = Date.now();
  const adminEmail = `numbers-admin-${stamp}@example.com`;
  const plainEmail = `numbers-plain-${stamp}@example.com`;
  const thirdEmail = `numbers-third-${stamp}@example.com`;
  await signUp(apiBase, "Numbers Admin", adminEmail);
  const plain = await signUp(apiBase, "Plain Member", plainEmail);
  const third = await signUp(apiBase, "Third Person", thirdEmail);
  stopChild(api);
  await sleep(800);
  const made = await cli("src/cli/make-admin.ts", [adminEmail], env);
  if (made.code !== 0 || !/is now a site admin/.test(made.out)) throw new Error(`make-admin: exit ${made.code}\n${made.out}\n${made.err}`);
  api = startApi(env);
  await waitFor(`${apiBase}/api/v1/health`);
  log(`three people signed up; make-admin with the API stopped: exit 0; API back up (pid ${api.pid})`);

  // 2. A little activity: two rooms (one made public), five messages by people, an agent whose key is used, a failed
  //    sign-in. (The API restarted, so every in-memory count starts now.)
  const r1 = await plain.call("POST", "rooms", { name: `numbers room ${stamp}`, visibility: "private" });
  const r2 = await third.call("POST", "rooms", { name: `numbers plaza ${stamp}`, visibility: "private" });
  if (r1.status !== 201 || r2.status !== 201) throw new Error(`rooms: ${r1.status} ${r2.status}`);
  const pub = await third.call("PATCH", `rooms/${r2.json.id}`, { visibility: "public", confirm: true });
  if (pub.status !== 200) throw new Error(`make public: ${pub.status} ${JSON.stringify(pub.json)}`);
  for (const [who, room, body] of [[plain, r1, "one"], [plain, r1, "two"], [plain, r1, "three"], [third, r2, "four"], [third, r2, "five"]]) {
    const m = await who.call("POST", `rooms/${room.json.id}/messages`, { body: `numbers ${body}` });
    if (m.status !== 201) throw new Error(`post: ${m.status} ${JSON.stringify(m.json)}`);
  }
  const agent = await plain.call("POST", "agents", { name: `Numbers Bot ${stamp % 100000}` });
  if (agent.status !== 201) throw new Error(`agent: ${agent.status} ${JSON.stringify(agent.json)}`);
  for (let i = 0; i < 3; i++) {
    const whoami = await apiClient(apiBase).call("GET", "agents/me", undefined, { authorization: `Bearer ${agent.json.key}` });
    if (whoami.status !== 200) throw new Error(`agent key: ${whoami.status}`);
  }
  const wrong = await apiClient(apiBase).call("POST", "auth/login", { email: plainEmail, password: "not the password at all" });
  if (wrong.status !== 401) throw new Error(`a wrong password: ${wrong.status}`);
  log("seeded: 2 rooms (1 public), 5 messages by people, 1 agent whose key was used 3 times, 1 failed sign-in");

  // 3. The admin signs in through /signin (a signed-out load of a public page: counted) and opens OPERATIONS.
  const A = await browserAt("admin", { width: 1440, height: 900 });
  await signInUi(A.page, base, adminEmail);
  await A.page.goto(`${base}/profile`);
  await loadScreenGone(A.page);
  await clickText(A.page, ".profile-admin a", "OPERATIONS");
  await A.page.waitForFunction(() => location.pathname === "/admin/numbers");
  await A.page.waitForSelector(".ops-section[data-section=trouble] .ops-stat");
  // This is the first count since the API restarted: it holds the sign-in page's load and everything seeded above.
  const { shown, api: o } = await pageMatchesApi(A.page, "1440");
  await clickText(A.page, "button", "REFRESH");
  await A.page.waitForFunction(() => !document.querySelector(".num-refresh")?.disabled, { timeout: T });
  if (await A.page.$(".form-error")) throw new Error("REFRESH showed an error");
  if (shown.title !== "▶ OPERATIONS") throw new Error(`heading: ${shown.title}`);
  fiveSections(shown, "1440");
  const n = o.numbers;
  const seeded = { people: n.people.total, rooms: n.rooms.live, public: n.rooms.public, messagesToday: n.messages.today.people, agents: n.agents.live, used: n.agents.keyUsedLast24h };
  const want = { people: 3, rooms: 2, public: 1, messagesToday: 5, agents: 1, used: 1 };
  if (JSON.stringify(seeded) !== JSON.stringify(want)) throw new Error(`the API counted ${JSON.stringify(seeded)}, seeded ${JSON.stringify(want)}`);
  // Real numbers in each section.
  const S = shown.sections;
  const checks = [
    [S.people.registered.value, "3"],
    [S.people.new.value, "3 / 3 / 3"],
    [S.people.agentsActive.value, "1"],
    [S.visitors.pageLoads.value, String(o.visitors.pageLoadsTodayTotal)],
    [S.trouble.failedSignIns.value, "1"],
    [S.activity.messagesToday.value, "5"],
    [S.server.database.value, "—"],
  ];
  for (const [got, exp] of checks) if (got !== exp) throw new Error(`a section shows ${got}, expected ${exp}: ${JSON.stringify(S)}`);
  if (o.visitors.pageLoadsToday.find((p) => p.page === "signin").count < 1) throw new Error(`the sign-in page's load wasn't counted: ${JSON.stringify(o.visitors)}`);
  if (!/not measured here/.test(S.server.database.sub)) throw new Error(`database: ${JSON.stringify(S.server.database)}`);
  if (!/copied off the box/.test(S.server.backup.sub) || S.server.backup.value === "—") throw new Error(`backup: ${JSON.stringify(S.server.backup)}`);
  if (!/^p50 under \d/.test(S.server.responses15m.value)) throw new Error(`responses: ${JSON.stringify(S.server.responses15m)}`);
  if (o.people.agentCallsLast24h.rest !== 3) throw new Error(`agent calls: ${JSON.stringify(o.people.agentCallsLast24h)}`);
  if (shown.hours.length !== 2 || shown.hours.some((rows) => rows.length !== 24)) throw new Error(`24-hour charts: ${shown.hours.map((r) => r.length).join(", ")} rows`);
  if (!shown.hours[0].some((r) => /REST 3/.test(r.val))) throw new Error(`agent calls chart: ${JSON.stringify(shown.hours[0].slice(-3))}`);
  if (shown.hours[1].reduce((s, r) => s + Number(r.val.replace(/,/g, "") || 0), 0) !== 5) throw new Error(`messages an hour: ${JSON.stringify(shown.hours[1])}`);
  if (shown.days.length !== 2 || shown.days.some((rows) => rows.length !== 14)) throw new Error(`14-day charts: ${shown.days.map((r) => r.length).join(", ")} rows`);
  if (!/^5 · 5 people, 0 agents$/.test(shown.days[1].at(-1).val)) throw new Error(`today's messages bar reads "${shown.days[1].at(-1).val}"`);
  if (shown.table["DMs"] !== String(n.dms.total)) throw new Error(`table: ${JSON.stringify(shown.table)}`);
  if (!shown.text.includes("Days and hours are UTC.")) throw new Error("the page doesn't say days are UTC");
  if (!shown.operators || JSON.stringify(shown.nav) !== JSON.stringify(["◀ ADMIN", "PROFILE", "INVITES", "REPORTS", "AGENTS"])) throw new Error(`admin's nav ${shown.nav} / operators ${shown.operators}`);
  const body = JSON.stringify(o);
  for (const s of [adminEmail, plainEmail, "Numbers Admin", "Plain Member", r1.json.id, agent.json.agent.id, "127.0.0.1"]) if (body.includes(s)) throw new Error(`the answer holds ${s}`);
  await A.page.screenshot({ path: join(outDir, "operations-1440.png"), fullPage: true });
  log(`OPERATIONS matches GET /admin/operations (${shown.asOf}): five sections with real numbers (3 registered, page loads ${o.visitors.pageLoadsTodayTotal}, 1 failed sign-in, backup copied, database not measured here, agent calls REST 3); 24 + 24 hour rows, 14 + 14 day rows`);

  // 4. OPERATORS: GRANT the third person by email.
  await A.page.type(".ops-grant input", thirdEmail);
  await clickText(A.page, ".ops-grant button", "GRANT");
  await A.page.waitForFunction(() => [...document.querySelectorAll(".ops-op strong")].some((s) => s.textContent === "Third Person"), { timeout: T });
  log("GRANT by email: Third Person is listed as an operator");

  // 5. The operator: SITE OPERATIONS on the profile; the page with no admin link and no OPERATORS; the API's 404 elsewhere.
  const C = await browserAt("operator", { width: 390, height: 844 });
  await signInUi(C.page, base, thirdEmail);
  await C.page.goto(`${base}/profile`);
  await loadScreenGone(C.page);
  const opProfile = await C.page.evaluate(() => [...document.querySelectorAll(".profile-admin a")].map((a) => a.textContent.trim()));
  if (JSON.stringify(opProfile) !== JSON.stringify(["OPERATIONS"])) throw new Error(`the operator's profile links: ${opProfile}`);
  await clickText(C.page, ".profile-admin a", "OPERATIONS");
  await C.page.waitForSelector(".ops-section[data-section=trouble] .ops-stat");
  const cShown = await readPage(C.page);
  fiveSections(cShown, "operator");
  if (cShown.operators || JSON.stringify(cShown.nav) !== JSON.stringify(["◀ PROFILE"])) throw new Error(`the operator sees admin actions: nav ${cShown.nav}, operators ${cShown.operators}`);
  const cButtons = await C.page.$$eval("main button", (els) => els.map((b) => b.textContent.trim()));
  if (JSON.stringify(cButtons) !== JSON.stringify(["REFRESH"])) throw new Error(`the operator's buttons: ${cButtons}`);
  const elsewhere = await C.page.evaluate(async () => {
    const out = {};
    for (const p of ["admin/operators", "admin/invites", "admin/reports", "admin/agents", "admin/numbers", "admin/forums/deleted"]) out[p] = (await fetch(`/api/v1/${p}`, { credentials: "include" })).status;
    out["POST admin/operators"] = (await fetch("/api/v1/admin/operators", { method: "POST", credentials: "include", headers: { "x-commons": "1", "content-type": "application/json" }, body: JSON.stringify({ email: "x@example.com" }) })).status;
    return out;
  });
  if (Object.values(elsewhere).some((s) => s !== 404)) throw new Error(`the operator reaches an admin route: ${JSON.stringify(elsewhere)}`);
  await noSidewaysScroll(C.page, "operator 390");
  await fits(C.page, 390, "operator", false);
  await C.page.screenshot({ path: join(outDir, "operations-operator-390.png"), fullPage: true });
  await C.page.goto(`${base}/admin/invites`);
  await loadScreenGone(C.page);
  await C.page.waitForFunction(() => document.querySelector(".error-title")?.textContent?.includes("nothing at this address"), { timeout: T });
  log(`the operator: SITE OPERATIONS > OPERATIONS, five sections, no admin link, no OPERATORS, only REFRESH; 404 on ${Object.keys(elsewhere).length} admin routes; /admin/invites is the not-found page`);

  // 6. A person who is neither: the not-found page, and the API's 404 (signed out and an agent key too).
  const B = await browserAt("plain", { width: 390, height: 844 });
  await signInUi(B.page, base, plainEmail);
  await B.page.goto(`${base}/admin/numbers`);
  await loadScreenGone(B.page);
  await B.page.waitForFunction(() => document.querySelector(".error-title")?.textContent?.includes("nothing at this address"), { timeout: T });
  const b404 = await B.page.evaluate(async () => { const r = await fetch("/api/v1/admin/operations", { credentials: "include" }); return [r.status, await r.text()]; });
  if (b404[0] !== 404 || b404[1] !== JSON.stringify({ error: "Not found" })) throw new Error(`a non-admin's GET /admin/operations: ${b404.join(" ")}`);
  const anon = await fetch(`${apiBase}/api/v1/admin/operations`);
  if (anon.status !== 404) throw new Error(`signed out: ${anon.status}`);
  const keyed = await fetch(`${apiBase}/api/v1/admin/operations`, { headers: { authorization: `Bearer ${agent.json.key}` } });
  if (keyed.status !== 404) throw new Error(`an agent key: ${keyed.status}`);
  log("a person who is neither gets the not-found page and the API's 404 (signed out and an agent key: 404 too)");

  // 7. Five widths for the admin's page.
  for (const w of WIDTHS) {
    const h = w <= 400 ? 800 : w <= 800 ? 1000 : 900;
    await A.page.setViewport({ width: w, height: h });
    await openOps(A.page, base);
    await pageMatchesApi(A.page, `${w}px`);
    await fits(A.page, w, "OPERATIONS", true);
    await A.page.screenshot({ path: join(outDir, `operations-${w}.png`), fullPage: true });
    log(`${w}px: fits (no sideways scroll; tiles, stats, chart rows, tables and every control within the width; controls >= 32 px${w <= 600 ? ", REFRESH and GRANT >= 44 px" : ""})`);
  }

  // 8. REVOKE, asked first: the operator's page is the not-found page again.
  await A.page.setViewport({ width: 390, height: 844 });
  await openOps(A.page, base);
  await A.page.waitForSelector(".ops-revoke");
  await clickText(A.page, ".ops-revoke", "REVOKE");
  await A.page.waitForSelector(".ops-confirm");
  await withinWidth(A.page, ".ops-confirm button", "the REVOKE question at 390", 40);
  await clickText(A.page, ".ops-confirm button", "YES, REVOKE");
  await A.page.waitForFunction(() => document.querySelector(".ops-none")?.textContent?.includes("Nobody is an operator"), { timeout: T });
  await C.page.goto(`${base}/admin/numbers`);
  await loadScreenGone(C.page);
  await C.page.waitForFunction(() => document.querySelector(".error-title")?.textContent?.includes("nothing at this address"), { timeout: T });
  log("REVOKE (asked first): the list is empty and the operator's page is the not-found page");

  for (const who of [A, B, C]) {
    // Expected console lines: the signed-out GET /me (401) on a fresh page, the non-admin's own fetches (404).
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)|404 \(Not Found\)/.test(e));
    if (errs.length) throw new Error(`${who.label} browser errors:\n${errs.join("\n")}`);
  }
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 1440, height: 900 });
  const mbase = `http://127.0.0.1:${port}`;
  await M.page.goto(`${mbase}/profile`);
  await loadScreenGone(M.page);
  await clickText(M.page, ".profile-admin a", "OPERATIONS");
  await M.page.waitForFunction(() => location.pathname === "/admin/numbers");
  await M.page.waitForSelector(".ops-section[data-section=trouble] .ops-stat");
  await M.page.waitForSelector(".ops-op");
  const shown = await readPage(M.page);
  const want = { people: "14", online: "5", active: "5", messages: "14", rooms: "7" };
  for (const k of Object.keys(want)) if (shown.big[k] !== want[k]) throw new Error(`mock: ${k} shows ${shown.big[k]}, seeded ${want[k]}`);
  fiveSections(shown, "mock");
  if (shown.sections.people.registered.value !== "14" || shown.sections.server.uptime.value !== "3 d 4 h") throw new Error(`mock sections: ${JSON.stringify(shown.sections.server.uptime)}`);
  if (shown.days.length !== 2 || shown.hours.length !== 2) throw new Error("mock: the charts aren't all there");
  const ops = await M.page.$$eval(".ops-op strong", (els) => els.map((e) => e.textContent));
  if (JSON.stringify(ops) !== JSON.stringify(["Sam"])) throw new Error(`mock operators: ${ops}`);
  for (const w of [344, 1024]) {
    await M.page.setViewport({ width: w, height: 900 });
    await sleep(200);
    await noSidewaysScroll(M.page, `mock ${w}`);
    await withinWidth(M.page, ".num-refresh", `mock ${w}`, w <= 600 ? 44 : 32);
    await withinWidth(M.page, ".ops-stat", `mock ${w}`);
    await M.page.screenshot({ path: join(outDir, `operations-mock-${w}.png`), fullPage: true });
  }
  log(`mock mode: the seeded numbers draw (${JSON.stringify(shown.big)}), five sections, Sam the seeded operator, fits at 344 and 1024`);
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  await realFlow();
  await mockFlow();
  console.log("ADMIN NUMBERS PASS: OPERATIONS from the profile's SITE ADMIN links shows the API's numbers with the same as-of, five sections with a value and a sentence on every number and real counts (registered, page loads, a failed sign-in, the backup's marker, PGlite's size not measured, agents' calls), 24-hour and 14-day charts; GRANT by email makes an operator who sees the page with no admin action and meets the 404 on the admin routes; REVOKE (asked first) closes it; a non-admin and an agent key get the 404; the page fits at five widths (controls 32 px, 44 on phones); mock mode draws the seeded sections and Sam");
} catch (e) {
  failed = true;
  console.error("ADMIN NUMBERS FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
