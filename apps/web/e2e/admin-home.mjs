// What: browser check for /admin, the Admin home (ticket d-20261205-233802; docs/ADMIN.md), against the REAL API on the
// production bundle, plus mock mode. Avery (made a site admin by `npm run make-admin` with the API stopped), Blake (no
// admin; owns an agent), Sam and Olive (an OPERATOR, card #20: granted through POST /admin/operators, not an admin) sign
// up. Avery opens ADMIN from the profile's SITE ADMIN links:
//   - ACCESS CODES: a panel per kind (SIGN-UP INVITES, PASSWORD RESET CODES) and "MORE KINDS OF CODES APPEAR HERE";
//     PEOPLE AND AGENTS (agents, operators, the HONORS spot); WATCH (reports, operations, forums, FILE STORAGE: "Storage
//     on", since dev-server stores files);
//   - she issues a sign-up invite: the code shown once, the invite listed (GET /admin/invites agrees), gone from the page
//     after DONE; she revokes it (asked first): REVOKED in view, and the API says revoked;
//   - she makes a reset code for Sam: shown once, Sam listed under STILL WORKING with REVOKE and no code;
//     GET /admin/password-resets lists Sam with no code; Sam uses the code (POST /auth/reset) and after a reload Sam is
//     no longer listed;
//   - card #20: she makes Sam another code and REVOKEs it (asked first): REVOKED in view, the API's list drops it; Sam,
//     on /reset in his own browser, types it and is refused ("That code doesn't work for that email."), and his password
//     is unchanged (he still signs in with it);
//   - she follows every link on the page (each panel's ITS PAGE, AGENTS, OPERATORS, REPORTS, OPERATIONS, FORUMS, FILES):
//     each lands on its page, and that page's ◀ ADMIN brings her back;
//   - keyboard: Tab from the top reaches MAKE INVITE, MAKE RESET CODE and every WATCH link;
// Blake (no admin, at 390) gets the not-found page on /admin and the API's 404 on every admin route the home calls (packages/shared
// adminHomeRoutes's reads); signed out and Blake's agent key: 404 too (the reset revoke: the key's 403, people only).
// Olive, the operator (card #20): the not-found page on /admin and 404 on every admin read the home makes (the code
// lists included) and on the revoke. At 390 and 1440: no sideways scroll, every
// control within the width and 44 px or taller. Mock mode: the panels draw, an invite made and revoked, a reset code made
// for Sam and revoked, FILE STORAGE says storage is off (the mock's files switch is off), REPORTS followed and back, 390
// and 1440 fit.
// Why: "done" for the Admin home in a real browser.
// How: like admin-agents.mjs it binds NO fixed port: the API (dev-server.ts, SIGNUP_MODE=open, a fresh temp PGLITE_DIR
// and FILES_DIR) and `vite preview` take free ports it picks (never a protected one); Chrome runs headless on throwaway
// profiles in temp folders; at the end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/admin-home.mjs              (needs Chrome: lib/chrome.mjs chromePath; builds the web app)
//        node apps/web/e2e/admin-home.mjs --mockups    (also writes docs/mockups/admin-home-390.png and -1440.png)
//        HOME_ONLY=real|mock runs one half.
// Output: screenshots admin-home-*.png in a temp folder whose path is printed (kept). Prints "ADMIN HOME PASS" or
// "ADMIN HOME FAIL: ...".
// Stale when: the page's classes (admin/Admin.css .ah-*) or words change, or make-admin's output changes.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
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
import { loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { ADMIN_HOME_READS, ACCESS_CODE_KINDS } from "@commons/shared";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const MOCKUPS = process.argv.includes("--mockups");
const outDir = mkdtempSync(join(tmpdir(), "commons-admin-home-shots-"));
const ONLY = process.env.HOME_ONLY ?? "";
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8831, 8080, 8790, 8792, 8796]);
const WIDTHS = [390, 1440];
const PASSWORD = "admin-home-password-123";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[admin-home ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-home-${label}-`)); temps.push(d); return d; };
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
    return { status: res.status, text, json: text ? JSON.parse(text) : undefined };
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

/** Every link, button, input and select in main: within the width and (minH) tall enough. */
async function controlsFit(page, what, minH = 44) {
  const bad = await page.$$eval("main a, main button, main input, main select", (els, min) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { t: (el.getAttribute("aria-label") || el.textContent || el.getAttribute("name") || el.tagName).trim().slice(0, 30), l: b.left, r: b.right, h: b.height, w: innerWidth, vis: b.width > 0 && b.height > 0 };
  }).filter((b) => b.vis && (b.l < -0.5 || b.r > b.w + 0.5 || b.h + 0.5 < min)), minH);
  if (bad.length) throw new Error(`${what}: controls outside the width or under ${minH} px: ${JSON.stringify(bad)}`);
}

async function openHome(page, base) {
  await page.goto(`${base}/admin`);
  await loadScreenGone(page);
  await page.waitForSelector('.ah-codes [data-kind="signup-invite"]');
}

/** The rows' lines once each has read (no "…" left, except a row with nothing to read). */
async function rowsRead(page) {
  await page.waitForFunction(() => [...document.querySelectorAll(".ah-row .ah-line")].every((l) => l.textContent !== "…"), { timeout: T });
  return page.$$eval(".ah-row", (rows) => Object.fromEntries(rows.map((r) => [r.dataset.row, {
    line: r.querySelector(".ah-line")?.textContent ?? "", href: r.querySelector("a")?.getAttribute("href") ?? null,
  }])));
}

/** Click a link on /admin, check where it lands (and a heading there; `inView`: an element scrolled to), then ◀ ADMIN back. */
async function followAndBack(page, base, selector, wantPath, wantHeading, inView) {
  await page.click(selector);
  await page.waitForFunction((p) => location.pathname === p, { timeout: T }, wantPath);
  await page.waitForFunction((h) => [...document.querySelectorAll("h1")].some((x) => x.textContent?.includes(h)), { timeout: T }, wantHeading);
  if (inView) {
    await page.waitForFunction((s) => { const b = document.querySelector(s)?.getBoundingClientRect(); return !!b && b.top >= 0 && b.top < innerHeight; }, { timeout: T }, inView);
    await page.evaluate(() => window.scrollTo(0, 0)); // ◀ ADMIN sits at the top
  }
  // 2026-12-08 (ship 43): the small ◀ ADMIN link can be replaced by a re-render between finding and clicking it
  // ("Node is either not clickable", or a click that never navigates; 2 of 3 runs alone). Find and click it in the
  // page itself, and try again until the address really changes.
  for (let tries = 0; ; tries++) {
    await page.waitForFunction(() => [...document.querySelectorAll("main a")].some((a) => a.textContent?.includes("◀ ADMIN")), { timeout: T });
    await page.evaluate(() => [...document.querySelectorAll("main a")].find((a) => a.textContent?.includes("◀ ADMIN"))?.click());
    const back = await page.waitForFunction(() => location.pathname === "/admin", { timeout: 3000 }).then(() => true, () => false);
    if (back) break;
    if (tries >= 4) throw new Error(`◀ ADMIN didn't bring her back to /admin from ${wantPath} in 5 tries`);
  }
  await page.waitForSelector('.ah-codes [data-kind="signup-invite"]');
}

async function realFlow() {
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
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.real: VITE_MOCK=0
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": apiBase, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  await waitFor(`${apiBase}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${api.pid}) + preview :${webPort} up`);

  // 1. Avery (to be the admin), Blake (an agent of his own) and Sam sign up; make-admin with the API stopped.
  const stamp = Date.now();
  const adminEmail = `home-admin-${stamp}@example.com`;
  const blakeEmail = `home-blake-${stamp}@example.com`;
  const samEmail = `home-sam-${stamp}@example.com`;
  const oliveEmail = `home-olive-${stamp}@example.com`;
  const avery = await signUp(apiBase, "Avery Admin", adminEmail);
  const blake = await signUp(apiBase, "Blake Member", blakeEmail);
  await signUp(apiBase, "Sam Locked", samEmail);
  await signUp(apiBase, "Olive Operator", oliveEmail);
  const bot = await blake.call("POST", "agents", { name: `Blake Bot ${stamp % 100000}` });
  if (bot.status !== 201) throw new Error(`Blake's agent: ${bot.status}`);
  const agentKey = bot.json.key;
  stopChild(api);
  await sleep(800);
  const made = await cli("src/cli/make-admin.ts", [adminEmail], env);
  if (made.code !== 0 || !/is now a site admin/.test(made.out)) throw new Error(`make-admin: exit ${made.code}\n${made.out}\n${made.err}`);
  api = startApi(env);
  await waitFor(`${apiBase}/api/v1/health`);
  log(`make-admin with the API stopped: exit 0; API back up (pid ${api.pid})`);
  const granted = await avery.call("POST", "admin/operators", { email: oliveEmail }); // card #20: an operator, not an admin
  if (granted.status !== 201 && granted.status !== 200) throw new Error(`Olive's operator grant: ${granted.status} ${granted.text}`);

  // 2. Avery opens ADMIN from the profile: the three parts, a panel per kind, the placeholder, every row read.
  const A = await browserAt("admin", { width: 1440, height: 900 });
  await signInUi(A.page, base, adminEmail);
  await A.page.goto(`${base}/profile`);
  await loadScreenGone(A.page);
  await clickText(A.page, ".profile-admin a", "ADMIN");
  await A.page.waitForFunction(() => location.pathname === "/admin");
  await A.page.waitForSelector('.ah-codes [data-kind="signup-invite"]');
  const parts = await A.page.$$eval(".ah-part > h2", (hs) => hs.map((h) => h.textContent));
  if (JSON.stringify(parts) !== JSON.stringify(["▶ ACCESS CODES", "▶ PEOPLE AND AGENTS", "▶ WATCH", "▶ GLOSSARY SUGGESTIONS"])) throw new Error(`parts: ${JSON.stringify(parts)}`);
  const panels = await A.page.$$eval(".ah-codes > [data-kind]", (ps) => ps.map((p) => [p.dataset.kind, p.querySelector("h3")?.textContent]));
  const want = [...ACCESS_CODE_KINDS.map((k) => [k.key, k.title]), ["more", "MORE KINDS OF CODES APPEAR HERE"]];
  if (JSON.stringify(panels) !== JSON.stringify(want)) throw new Error(`panels: ${JSON.stringify(panels)}`);
  const sideBySide = await A.page.$$eval('.ah-codes > [data-kind="signup-invite"], .ah-codes > [data-kind="password-reset"]', (ps) => ps.map((p) => Math.round(p.getBoundingClientRect().top)));
  if (sideBySide[0] !== sideBySide[1]) throw new Error(`at 1440 the two code panels aren't side by side (tops ${sideBySide})`);
  let rows = await rowsRead(A.page);
  for (const [key, line] of [["agents", /^1 agent · none suspended$/], ["operators", /^1 operator: Olive Operator$/], ["reports", /^Nothing open\. All quiet\.$/],
    ["operations", /^4 people · \d+ online now · 0 messages today$/], ["forums", /categor/], ["files", /^Storage on · .* MB of .* · 0 files · OK$/]]) {
    if (!line.test(rows[key]?.line ?? "")) throw new Error(`row ${key}: "${rows[key]?.line}"`);
  }
  const filesTitle = await A.page.$eval('[data-row="files"] .ah-title', (t) => t.textContent);
  if (filesTitle !== "FILE STORAGE") throw new Error(`the files row's title is "${filesTitle}"`);
  if (rows.honors?.href !== null || !/Founding badge/.test(rows.honors?.line ?? "")) throw new Error(`HONORS: ${JSON.stringify(rows.honors)}`);
  await A.page.screenshot({ path: join(outDir, "admin-home-1440-first.png"), fullPage: true });
  log(`/admin from the profile: ACCESS CODES (${panels.map((p) => p[1]).join(", ")}), side by side at 1440; rows: ${JSON.stringify(Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.line])))}`);

  // 3. A sign-up invite issued here: shown once; listed (the API agrees); gone after DONE; REVOKE (asked first).
  const inv = '[data-kind="signup-invite"]';
  await A.page.type(`${inv} input[placeholder="who it's for"]`, "for Wren");
  await A.page.click(`${inv} input[type="number"]`, { clickCount: 3 });
  await A.page.type(`${inv} input[type="number"]`, "3");
  await A.page.select(`${inv} select`, "7");
  await clickText(A.page, `${inv} button`, "MAKE INVITE");
  await A.page.waitForSelector(`${inv} .adm-code`);
  const code = await A.page.$eval(`${inv} .adm-code`, (el) => el.textContent.trim());
  const listedInvites = (await A.page.evaluate(async () => (await fetch("/api/v1/admin/invites", { credentials: "include" })).json()));
  const mine = listedInvites.find((i) => i.note === "for Wren");
  if (!mine || mine.state !== "active" || mine.maxUses !== 3 || !mine.expiresAt) throw new Error(`the API's invite: ${JSON.stringify(mine)}`);
  if (JSON.stringify(listedInvites).includes(code) || JSON.stringify(listedInvites).includes(code.replace(/-/g, ""))) throw new Error("GET /admin/invites carries the code");
  const item = `${inv} li[data-id="${mine.id}"]`;
  const itemText = await A.page.$eval(item, (li) => li.textContent.replace(/\s+/g, " "));
  if (!/ACTIVE · 3 OF 3 LEFT/.test(itemText) || !/expires in [67] days/.test(itemText)) throw new Error(`the listed invite reads "${itemText}"`);
  await A.page.screenshot({ path: join(outDir, "admin-home-1440-invite-shown.png"), fullPage: false });
  await clickText(A.page, `${inv} .adm-shown button`, "DONE");
  await A.page.waitForFunction((s) => !document.querySelector(`${s} .adm-code`), { timeout: T }, inv);
  if ((await A.page.content()).includes(code)) throw new Error("the invite's code is still on the page after DONE");
  await clickText(A.page, `${item} button`, "REVOKE");
  await A.page.waitForSelector(`${item} .ra-confirm`);
  await A.page.click(`${item} .ra-confirm .ra-danger`);
  await A.page.waitForFunction((s) => document.querySelector(`${s} .adm-state`)?.textContent === "REVOKED", { timeout: T }, item);
  const after = (await A.page.evaluate(async () => (await fetch("/api/v1/admin/invites", { credentials: "include" })).json())).find((i) => i.id === mine.id);
  if (after?.state !== "revoked") throw new Error(`after REVOKE the API says ${after?.state}`);
  log(`issued a sign-up invite on /admin (3 uses, 7 days, "for Wren"): code shown once, listed "${itemText.trim().slice(0, 70)}…", gone after DONE; REVOKE (asked first): REVOKED, the API says revoked`);

  // 4. A reset code for Sam: shown once; STILL WORKING lists Sam (no code; REVOKE); used, then no longer listed.
  const rs = '[data-kind="password-reset"]';
  await A.page.type(`${rs} input[name="resetEmail"]`, samEmail);
  await clickText(A.page, `${rs} button`, "MAKE RESET CODE");
  await A.page.waitForSelector(`${rs} .reset-code`);
  const reset = await A.page.$eval(`${rs} .reset-code`, (el) => el.textContent.trim());
  await A.page.waitForFunction((s) => document.querySelector(`${s} .adm-rlist`)?.textContent?.includes("Sam Locked"), { timeout: T }, rs);
  const live = await A.page.$eval(`${rs} .adm-rlist`, (ul) => ul.textContent.replace(/\s+/g, " "));
  if (!/REVOKE/.test(live) || live.includes(reset)) throw new Error(`STILL WORKING reads "${live}"`);
  const apiList = await A.page.evaluate(async () => { const r = await fetch("/api/v1/admin/password-resets", { credentials: "include" }); return [r.status, await r.text()]; });
  if (apiList[0] !== 200 || !apiList[1].includes(samEmail) || apiList[1].includes(reset) || apiList[1].includes(reset.replace(/-/g, ""))) throw new Error(`GET /admin/password-resets: ${apiList.join(" ")}`);
  await A.page.screenshot({ path: join(outDir, "admin-home-1440-reset-shown.png"), fullPage: false });
  await clickText(A.page, `${rs} .adm-reset-shown button`, "DONE");
  await A.page.waitForFunction((s) => !document.querySelector(`${s} .reset-code`), { timeout: T }, rs);
  if ((await A.page.content()).includes(reset)) throw new Error("the reset code is still on the page after DONE");
  const used = await apiClient(apiBase).call("POST", "auth/reset", { email: samEmail, code: reset, newPassword: "sam's brand new password" });
  if (used.status !== 204) throw new Error(`Sam's reset: ${used.status} ${used.text}`);
  await openHome(A.page, base);
  await A.page.waitForFunction((s) => !!document.querySelector(`${s} .adm-rnone, ${s} .adm-rlist`), { timeout: T }, rs);
  if (await A.page.$eval(rs, (p) => p.textContent.includes("Sam Locked"))) throw new Error("a used reset code is still listed");
  log(`made a reset code for Sam on /admin: shown once, STILL WORKING lists Sam with REVOKE (no code; the API's list the same); gone after DONE; used by Sam, then no longer listed`);

  // 4b. Card #20: REVOKE a reset code, then the code fails to reset Sam's password on /reset.
  await A.page.type(`${rs} input[name="resetEmail"]`, samEmail);
  await clickText(A.page, `${rs} button`, "MAKE RESET CODE");
  await A.page.waitForSelector(`${rs} .reset-code`);
  const doomed = await A.page.$eval(`${rs} .reset-code`, (el) => el.textContent.trim());
  await clickText(A.page, `${rs} .adm-reset-shown button`, "DONE");
  await A.page.waitForFunction((s) => document.querySelector(`${s} .adm-rlist`)?.textContent?.includes("Sam Locked"), { timeout: T }, rs);
  const samItem = await A.page.$$eval(`${rs} li[data-id]`, (lis) => lis.find((li) => li.textContent.includes("Sam Locked"))?.dataset.id);
  if (!samItem) throw new Error("Sam's new reset code isn't listed");
  const ritem = `${rs} li[data-id="${samItem}"]`;
  await clickText(A.page, `${ritem} button`, "REVOKE");
  await A.page.waitForSelector(`${ritem} .ra-confirm`);
  const ask = await A.page.$eval(`${ritem} .ra-confirm`, (c) => c.textContent);
  if (!/Revoke Sam Locked's reset code\?/.test(ask)) throw new Error(`the revoke asks "${ask}"`);
  await A.page.click(`${ritem} .ra-confirm .ra-danger`);
  await A.page.waitForFunction((s) => document.querySelector(`${s} .adm-state`)?.textContent === "REVOKED", { timeout: T }, ritem);
  if (await A.page.$eval(ritem, (li) => [...li.querySelectorAll("button")].some((b) => b.textContent === "REVOKE"))) throw new Error("a revoked code still offers REVOKE");
  const revokedLine = await A.page.$eval(ritem, (li) => li.textContent.replace(/\s+/g, " "));
  if (!/revoked, it no longer works/.test(revokedLine) || /works until/.test(revokedLine)) throw new Error(`the revoked row reads "${revokedLine}"`);
  await A.page.screenshot({ path: join(outDir, "admin-home-1440-reset-revoked.png"), fullPage: false });
  const afterRevoke = await A.page.evaluate(async () => (await (await fetch("/api/v1/admin/password-resets", { credentials: "include" })).text()));
  if (afterRevoke.includes(samItem) || afterRevoke.includes(samEmail)) throw new Error(`the API still lists the revoked code: ${afterRevoke}`);
  const S = await browserAt("sam", { width: 1440, height: 900 });
  await S.page.goto(`${base}/reset`);
  await loadScreenGone(S.page);
  await S.page.waitForSelector(".reset-page form");
  await S.page.type('.reset-page input[name="email"]', samEmail);
  await S.page.type('.reset-page input[name="resetCode"]', doomed);
  await S.page.type('.reset-page input[name="newPassword"]', "a password after the revoke");
  await S.page.type('.reset-page input[name="newPasswordAgain"]', "a password after the revoke");
  await clickText(S.page, ".reset-page button", "SET NEW PASSWORD");
  await S.page.waitForFunction(() => document.querySelector(".reset-page .form-error")?.textContent?.includes("That code doesn't work for that email."), { timeout: T });
  await S.page.screenshot({ path: join(outDir, "admin-home-1440-revoked-code-refused.png"), fullPage: false });
  const stillOld = await apiClient(apiBase).call("POST", "auth/login", { email: samEmail, password: "sam's brand new password" });
  const notNew = await apiClient(apiBase).call("POST", "auth/login", { email: samEmail, password: "a password after the revoke" });
  if (stillOld.status !== 200 || notNew.status !== 401) throw new Error(`after the refused reset: old password ${stillOld.status}, new ${notNew.status}`);
  log(`card #20: made Sam a second reset code and REVOKED it on /admin (asked first; REVOKED in view; the API's list drops it); on /reset Sam's browser was refused "That code doesn't work for that email." and his password is unchanged (old 200, new 401)`);

  // 5. Every link: each panel's ITS PAGE, PEOPLE AND AGENTS and WATCH; each page's ◀ ADMIN brings her back.
  const links = [
    [`${inv} a.ah-open`, "/admin/invites", "SIGN-UP INVITES"],
    [`${rs} a.ah-open`, "/admin/invites", "SIGN-UP INVITES"],
    ['[data-row="agents"] a', "/admin/agents", "AGENTS"],
    ['[data-row="operators"] a', "/admin/numbers", "OPERATIONS", "#ops-operators"],
    ['[data-row="reports"] a', "/admin/reports", "REPORTS"],
    ['[data-row="operations"] a', "/admin/numbers", "OPERATIONS"],
    ['[data-row="forums"] a', "/admin/forums", "FORUMS"],
    ['[data-row="files"] a', "/admin/files", "FILES"],
  ];
  for (const [sel, path, heading, inView] of links) await followAndBack(A.page, base, sel, path, heading, inView);
  log(`followed ${links.length} links (${links.map((l) => l[1]).join(", ")}): each landed on its page (MANAGE OPERATORS with OPERATORS scrolled into view), and ◀ ADMIN came back`);

  // 6. The keyboard: Tab from the top reaches MAKE INVITE, MAKE RESET CODE and every WATCH link.
  await openHome(A.page, base);
  await rowsRead(A.page);
  await A.page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  const reached = new Set();
  for (let i = 0; i < 90; i++) {
    await A.page.keyboard.press("Tab");
    reached.add(await A.page.evaluate(() => (document.activeElement?.textContent || document.activeElement?.getAttribute("name") || "").trim()));
  }
  for (const want of ["MAKE INVITE", "MAKE RESET CODE", "OPEN REPORTS ▶", "OPEN OPERATIONS ▶", "OPEN FORUMS ADMIN ▶", "OPEN FILES ▶", "OPEN AGENTS (SUSPEND THERE) ▶", "MANAGE OPERATORS ▶"]) {
    if (!reached.has(want)) throw new Error(`Tab never reached ${want} (reached: ${JSON.stringify([...reached])})`);
  }
  log("keyboard: Tab reaches MAKE INVITE, MAKE RESET CODE and every row's link");

  // 7. Blake (no admin, a phone): the not-found page; the API's 404 on every admin read the home makes; signed out and
  //    his agent's key 404 too.
  const B = await browserAt("blake", { width: 390, height: 844 });
  await signInUi(B.page, base, blakeEmail);
  await B.page.goto(`${base}/admin`);
  await loadScreenGone(B.page);
  await B.page.waitForFunction(() => document.querySelector(".error-title")?.textContent?.includes("nothing at this address"), { timeout: T });
  if (await B.page.$(".ah-codes")) throw new Error("Blake sees the Admin home");
  const reads = [...ACCESS_CODE_KINDS.map((k) => k.list), ...ADMIN_HOME_READS].map((r) => r.replace(/^GET \/api\/v1\//, ""));
  for (const path of reads) {
    const asBlake = await B.page.evaluate(async (p) => { const r = await fetch(`/api/v1/${p}`, { credentials: "include" }); return [r.status, await r.text()]; }, path);
    if (asBlake[0] !== 404 || asBlake[1] !== JSON.stringify({ error: "Not found" })) throw new Error(`Blake's GET /${path}: ${asBlake.join(" ")}`);
    const out = await fetch(`${apiBase}/api/v1/${path}`);
    if (out.status !== 404) throw new Error(`signed out GET /${path}: ${out.status}`);
    const asKey = await apiClient(apiBase).call("GET", path, undefined, { authorization: `Bearer ${agentKey}` });
    if (asKey.status !== 404) throw new Error(`the agent key's GET /${path}: ${asKey.status}`);
  }
  for (const [method, path, body] of [["POST", "admin/invites", { uses: 1 }], ["POST", "admin/password-resets", { email: samEmail }], ["POST", `admin/invites/${mine.id}/revoke`, {}]]) {
    const asKey = await apiClient(apiBase).call(method, path, body, { authorization: `Bearer ${agentKey}` });
    if (asKey.status !== 404) throw new Error(`the agent key's ${method} /${path}: ${asKey.status}`);
  }
  // Card #20: the reset code's revoke is people only: Blake gets the gate's 404, his agent's key the hook's 403.
  const revokePath = `admin/password-resets/${samItem}/revoke`;
  const blakeRevoke = await blake.call("POST", revokePath, {});
  const keyRevoke = await apiClient(apiBase).call("POST", revokePath, {}, { authorization: `Bearer ${agentKey}` });
  if (blakeRevoke.status !== 404 || keyRevoke.status !== 403) throw new Error(`the reset revoke: Blake ${blakeRevoke.status}, the key ${keyRevoke.status}`);
  await B.page.screenshot({ path: join(outDir, "admin-home-390-not-admin.png"), fullPage: false });
  log(`Blake (no admin, 390): the not-found page on /admin; 404 Not found on ${reads.length} admin reads (and signed out, and his agent's key, which gets 404 on the issues and the invite's revoke, 403 on the reset code's)`);

  // 7b. Card #20: Olive, an OPERATOR (OPERATIONS is hers to read), is no site admin: the not-found page on /admin, and
  //     404 Not found on every admin read the home makes (the code lists, GET /admin/numbers too) and on the reset code's
  //     revoke; her own OPERATIONS read (GET /admin/operations) still answers.
  const O = await browserAt("olive", { width: 390, height: 844 });
  await signInUi(O.page, base, oliveEmail);
  await O.page.goto(`${base}/admin`);
  await loadScreenGone(O.page);
  await O.page.waitForFunction(() => document.querySelector(".error-title")?.textContent?.includes("nothing at this address"), { timeout: T });
  if (await O.page.$(".ah-codes")) throw new Error("Olive (an operator) sees the Admin home");
  const oliveAsks = [...reads.map((p) => ["GET", p]), ["POST", revokePath]]; // every code list and summary read the home makes
  for (const [method, path] of oliveAsks) {
    const res = await O.page.evaluate(async (m, p) => {
      const r = await fetch(`/api/v1/${p}`, { method: m, credentials: "include", headers: m === "GET" ? {} : { "x-commons": "1" } });
      return [r.status, await r.text()];
    }, method, path);
    if (res[0] !== 404 || res[1] !== JSON.stringify({ error: "Not found" })) throw new Error(`Olive's ${method} /${path}: ${res.join(" ")}`);
  }
  const numbers = await O.page.evaluate(async () => (await fetch("/api/v1/admin/operations", { credentials: "include" })).status);
  if (numbers !== 200) throw new Error(`Olive's OPERATIONS read: ${numbers} (she is an operator)`);
  await O.page.screenshot({ path: join(outDir, "admin-home-390-operator.png"), fullPage: false });
  log(`Olive (an operator, 390): the not-found page on /admin; 404 Not found on ${oliveAsks.length - 1} admin reads (the code lists among them) and the reset revoke; OPERATIONS (GET /admin/operations) still 200 for her`);

  // 8. 390 and 1440: no sideways scroll, every control within the width and 44 px or taller. First an invite still
  //    usable and a reset code waiting (made through the same admin routes), so the lists have rows in the shots; their
  //    codes, answered only to these calls, never reach the page.
  const extra = await A.page.evaluate(async (sam) => {
    const h = { "content-type": "application/json", "x-commons": "1" };
    const post = async (path, body) => { const r = await fetch(`/api/v1/${path}`, { method: "POST", credentials: "include", headers: h, body: JSON.stringify(body) }); return [r.status, await r.json()]; };
    return [await post("admin/invites", { uses: 5, expiresInDays: 30, note: "for the book club" }), await post("admin/password-resets", { email: sam })];
  }, samEmail);
  if (extra[0][0] !== 201 || extra[1][0] !== 201) throw new Error(`the shots' invite and reset code: ${extra.map((e) => e[0]).join(", ")}`);
  const unseen = [extra[0][1].code, extra[1][1].code];
  for (const w of WIDTHS) {
    await A.page.setViewport({ width: w, height: w <= 400 ? 844 : 900 });
    await openHome(A.page, base);
    await rowsRead(A.page);
    await A.page.waitForFunction(() => document.querySelector('[data-kind="signup-invite"] .adm-list')?.textContent?.includes("for the book club")
      && document.querySelector('[data-kind="password-reset"] .adm-rlist')?.textContent?.includes("Sam Locked"), { timeout: T });
    const html = await A.page.content();
    for (const c of unseen) if (html.includes(c) || html.includes(c.replace(/-/g, ""))) throw new Error(`a code the page never asked for is on it at ${w}`);
    await noSidewaysScroll(A.page, `/admin ${w}`);
    await controlsFit(A.page, `/admin ${w}`);
    if (w === 390) {
      const tops = await A.page.$$eval('.ah-codes > [data-kind="signup-invite"], .ah-codes > [data-kind="password-reset"]', (ps) => ps.map((p) => Math.round(p.getBoundingClientRect().top)));
      if (!(tops[1] > tops[0])) throw new Error(`at 390 the code panels aren't stacked (tops ${tops})`);
    }
    await A.page.screenshot({ path: join(outDir, `admin-home-${w}.png`), fullPage: true });
    if (MOCKUPS) await A.page.screenshot({ path: join(repo, "docs", "mockups", `admin-home-${w}.png`), fullPage: true });
    log(`${w}px: fits (no sideways scroll; every control within the width and >= 44 px)`);
  }

  for (const who of [A, B, O, S]) {
    // Expected console lines: the signed-out GET /me (401) on a fresh page, Blake's and Olive's 404s, Sam's refused 400.
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)|404 \(Not Found\)|400 \(Bad Request\)/.test(e));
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
  await clickText(M.page, ".profile-admin a", "ADMIN");
  await M.page.waitForFunction(() => location.pathname === "/admin");
  await M.page.waitForSelector('.ah-codes [data-kind="signup-invite"]');
  const rows = await rowsRead(M.page);
  if (rows.files?.line !== "File storage is off on this server." || rows.files?.href !== null) throw new Error(`mock FILE STORAGE: ${JSON.stringify(rows.files)}`);
  const inv = '[data-kind="signup-invite"]';
  await M.page.type(`${inv} input[placeholder="who it's for"]`, "mock friend");
  await clickText(M.page, `${inv} button`, "MAKE INVITE");
  await M.page.waitForSelector(`${inv} .adm-code`);
  await clickText(M.page, `${inv} .adm-shown button`, "DONE");
  const id = await M.page.$$eval(`${inv} li[data-id]`, (lis) => lis.find((li) => li.textContent.includes("mock friend"))?.dataset.id);
  if (!id) throw new Error("mock: the new invite isn't listed");
  await clickText(M.page, `${inv} li[data-id="${id}"] button`, "REVOKE");
  await M.page.click(`${inv} li[data-id="${id}"] .ra-confirm .ra-danger`);
  await M.page.waitForFunction((s) => document.querySelector(`${s} .adm-state`)?.textContent === "REVOKED", { timeout: T }, `${inv} li[data-id="${id}"]`);
  const rs = '[data-kind="password-reset"]';
  await M.page.type(`${rs} input[name="resetEmail"]`, "sam@example.com");
  await clickText(M.page, `${rs} button`, "MAKE RESET CODE");
  await M.page.waitForSelector(`${rs} .reset-code`);
  await M.page.waitForFunction((s) => document.querySelector(`${s} .adm-rlist`)?.textContent?.includes("sam@example.com"), { timeout: T }, rs);
  await clickText(M.page, `${rs} .adm-reset-shown button`, "DONE");
  const mItem = await M.page.$$eval(`${rs} li[data-id]`, (lis) => lis.find((li) => li.textContent.includes("sam@example.com"))?.dataset.id);
  await clickText(M.page, `${rs} li[data-id="${mItem}"] button`, "REVOKE");
  await M.page.click(`${rs} li[data-id="${mItem}"] .ra-confirm .ra-danger`);
  await M.page.waitForFunction((s) => document.querySelector(`${s} .adm-state`)?.textContent === "REVOKED", { timeout: T }, `${rs} li[data-id="${mItem}"]`);
  await followAndBack(M.page, mbase, '[data-row="reports"] a', "/admin/reports", "REPORTS");
  for (const w of WIDTHS) {
    await M.page.setViewport({ width: w, height: 900 });
    await sleep(200);
    await noSidewaysScroll(M.page, `mock ${w}`);
    await controlsFit(M.page, `mock ${w}`);
    await M.page.screenshot({ path: join(outDir, `admin-home-mock-${w}.png`), fullPage: true });
  }
  log("mock mode: the panels draw, an invite made and revoked (REVOKED in view), a reset code for Sam listed and revoked (REVOKED in view), FILE STORAGE off with no link, REPORTS followed and back, fits at 390 and 1440");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  if (ONLY !== "mock") await realFlow();
  if (ONLY !== "real") await mockFlow();
  console.log("ADMIN HOME PASS: make-admin made a site admin; /admin (from the profile's ADMIN) shows ACCESS CODES with a panel per kind side by side at 1440 and stacked at 390, the placeholder, PEOPLE AND AGENTS with the HONORS spot, and WATCH, every line read; a sign-up invite issued (shown once, listed, gone after DONE) and revoked; a reset code made for Sam (shown once, listed with no code, with REVOKE) and no longer listed once used; a second one revoked (asked first, REVOKED) and refused on /reset with Sam's password unchanged; FILE STORAGE says storage on; every link lands on its page and ◀ ADMIN comes back; Tab reaches every action and link; a non-admin and an operator get the not-found page and 404 on every admin read they were asked (signed out and an agent key too; the key 403 on the reset revoke); 390 and 1440 fit with 44 px controls; mock mode the same in brief");
} catch (e) {
  failed = true;
  console.error("ADMIN HOME FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
