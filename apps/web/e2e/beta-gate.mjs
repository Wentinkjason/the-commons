// What: browser check for the closed beta gate (docs/PHASE1-SPEC.md "Closed beta gate", 2026-12-02) against the REAL API
// in invite mode, plus mock mode. The runbook's first steps as an operator would take them: the store is made, the
// first code is minted at the shell (`npm run invite`, which then refuses while the API holds the store), the first
// person signs up with it, `npm run make-admin` makes them a site admin (API stopped, then started again). Then the
// admin mints a code on /admin/invites (shown once, with its link), a new person signs up through the link, a second
// person using the same link is refused with the API's sentence, a person with no code sees "The Commons is invite-only
// right now." and is refused, a revoked code is refused, a report sent from the rail's "Something wrong?" (page and
// version shown before sending) reaches /admin/reports and is closed there. Repair (2026-12-02, review): a good link
// keeps its code when every GET /auth/signup-mode fails and across Sign in and back, and signs up. The sign-up page and both admin pages are
// checked at 344, 390, 768, 1024 and 1440 px: no sideways scroll, every control within the width.
// Why: the spec's "done" for the web half; the rules are unit-tested (apps/api/src/beta/*.test.ts, web admin/ and api/).
// How: like public-rooms.mjs it binds NO fixed port: the API (dev-server.ts, SIGNUP_MODE=invite, on a fresh temp
// PGLITE_DIR) and `vite preview` take free ports it picks (never a protected one); Chrome runs headless on throwaway
// profiles in temp folders; at the end it stops only the processes it started, by pid, and removes its temp folders.
// The API is stopped once on purpose (taskkill by pid) so make-admin can open the store, as the runbook says.
// Run:   node apps/web/e2e/beta-gate.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/beta-gate.mjs --mockups    (also refresh the committed screenshots in docs/mockups)
// Output: screenshots beta-*.png in a temp folder whose path is printed (kept), so a rerun leaves no tracked file dirty.
// Prints "BETA GATE PASS" or "BETA GATE FAIL: ...".
// Stale when: the labels change (selectors are button text, aria-labels and the classes in admin/Admin.css), or the
// CLIs' output changes (the code is read from `npm run invite`'s second line).
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs"; // puppeteer-core, launching without a failed Windows logon
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { build, preview } from "vite";
import { meMenuItem } from "./lib/me-menu.mjs"; // card #41: SIGN OUT is in the ME menu only
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-beta-shots-"));
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const INVALID = "That invite code isn't valid";
const INVITE_ONLY = "The Commons is invite-only right now.";
const CODE = /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/;
const PASSWORD = "beta-gate-password-123";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[beta-gate ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-beta-${label}-`)); temps.push(d); return d; };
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

async function waitFor(url, ms = 180_000) { // 180 s: a loaded machine took over 60 s to start the API (2026-12-02)
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${url}`);
}

/** Run one of the API's CLIs to the end (tsx, like `npm run <name> -w apps/api`); its exit code and output. */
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

const noLoadScreen = (page) => page.waitForFunction(() => !document.querySelector(".loadscreen"), { timeout: T });

/**
 * The invite-mode sign-up page: the plain line and the code field (filled from ?code= when the link carried one).
 * Walk card #37 (2026-12-17): a link with a code is welcomed ("You've been invited"), never told invite-only.
 */
async function signupPage(page, url) {
  await page.goto(url);
  await noLoadScreen(page);
  const [cls, line, next] = new URL(url).searchParams.get("code")
    ? [".invite-welcome", INVITED, INVITED_NEXT] : [".invite-only", INVITE_ONLY, INVITE_ONLY_NEXT];
  await page.waitForFunction((s, t) => document.querySelector(s)?.textContent?.trim() === t, { timeout: T }, cls, line);
  await page.waitForFunction((s, t) => document.querySelector(s)?.textContent?.trim() === t, { timeout: T }, `${cls}-next`, next);
  const other = cls === ".invite-only" ? ".invite-welcome" : ".invite-only";
  if (await page.$(other)) throw new Error(`sign-up at ${url} shows ${other} too`);
  await page.waitForSelector('input[name="inviteCode"]');
}

async function fillSignup(page, name, email, code) {
  if (code !== undefined) {
    await page.click('input[name="inviteCode"]', { clickCount: 3 });
    await page.keyboard.press("Backspace");
    if (code) await page.type('input[name="inviteCode"]', code);
  }
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  // The terms gate (0038, card #25) adds the birth year, the birthday question and the I-agree box when it's on
  // (always in mock mode and production; on the dev API only with TERMS_GATE=on). Fill them when the form has them,
  // so this check still tests the invite code and not the age box (ship 39's run caught the gap, 12/06).
  if (await page.$('input[name="birthYear"]')) {
    await page.click('input[name="birthYear"]', { clickCount: 3 });
    await page.keyboard.press("Backspace");
    await page.type('input[name="birthYear"]', "1990");
    await page.click('input[name="hadBirthday"][value="yes"]');
    if (!(await page.$eval('input[name="acceptTerms"]', (el) => el.checked))) await page.click('input[name="acceptTerms"]');
  }
  await clickText(page, "button", "CREATE ACCOUNT");
}

/** Signed in: the shell is up and the load screen gone. */
async function inShell(page) {
  await page.waitForFunction(() => !location.pathname.startsWith("/signup"), { timeout: T });
  await noLoadScreen(page);
  await page.waitForSelector(".roomlist");
}

/**
 * The error box's sentence is `text` (its next-step line, components/RefusalText.tsx, aside). Repair (2026-12-02,
 * testers): the code sentence must also say where codes come from (INVALID_NEXT).
 */
const errorIs = (page, text) => page.waitForFunction((t, invalid, invalidNext) => {
  const box = document.querySelector(".form-error");
  if (!box) return false;
  const next = box.querySelector(".refusal-next")?.textContent ?? "";
  const main = box.textContent.slice(0, box.textContent.length - next.length).trim();
  return main === t && (t !== invalid || next === invalidNext);
}, { timeout: T }, text, INVALID, INVALID_NEXT);
// Refusals ticket (2026-12-05): + "Already have an account? Sign in instead." (invite mode answers a taken email with
// the code's sentence, so the line is there for that person; it is said to everyone alike).
const INVALID_NEXT = "Codes come from the site's admins; each works a set number of times and some expire. Ask the person who invited you for a fresh link. Already have an account? Sign in instead.";
const INVITE_ONLY_NEXT = "You need an invite code from someone already here: the link they send fills it in.";
const INVITED = "You've been invited. Welcome to The Commons!"; // walk card #37: a link with a code
const INVITED_NEXT = "Your invite code is already in the box below. Fill in the rest to make your account.";

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every element matching `sel` (at least one) lies within the screen's width (pages scroll down, never sideways). */
async function withinWidth(page, sel, what) {
  const boxes = await page.$$eval(sel, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, w: innerWidth, vis: b.width > 0 && b.height > 0, t: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30) };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const b of boxes) {
    if (!b.vis) throw new Error(`${what}: ${sel} "${b.t}" has no size`);
    if (b.l < 0 || b.r > b.w + 0.5) throw new Error(`${what}: ${sel} "${b.t}" at [${b.l},${b.r}] outside 0..${b.w}`);
  }
}

/** At phone width the room list is a drawer: open it (☰) if the rail's foot isn't showing. */
async function openRail(page) {
  const link = await page.$(".report-link");
  const shown = link && await link.evaluate((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.left >= 0 && b.right <= innerWidth; });
  if (!shown) { await page.click('button[aria-label="Open rooms"]'); await sleep(350); }
}

async function realFlow() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const store = tmp("pglite");
  const env = { PGLITE_DIR: store, PORT: String(apiPort), SIGNUP_MODE: "invite", PUBLIC_ORIGIN: base };

  // 1. A fresh store, migrated (what the first start of the API does), then the first code from the shell.
  const init = new PGlite(store);
  await migrate(drizzle(init), { migrationsFolder: join(apiDir, "drizzle") });
  await init.close();
  const first = await cli("src/cli/invite.ts", ["--uses", "1", "--note", "first admin"], env);
  const firstLines = first.out.trim().split(/\r?\n/);
  if (first.code !== 0 || !CODE.test(firstLines[1] ?? "")) throw new Error(`npm run invite: exit ${first.code}\n${first.out}\n${first.err}`);
  const firstCode = firstLines[1];
  if (!first.out.includes(`${base}/signup?code=${firstCode}`)) throw new Error(`npm run invite printed no link:\n${first.out}`);
  log(`npm run invite (store free): exit 0, "${firstLines[0]}", a code, and its link`);

  // 2. The API in invite mode, and the web app built for the real API.
  let api = startApi(env);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.real: VITE_MOCK=0
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${api.pid}, SIGNUP_MODE=invite) + preview :${webPort} up`);

  const held = await cli("src/cli/invite.ts", ["--uses", "1"], env);
  if (held.code !== 1 || !/in use by dev-server/.test(held.err) || !/\/admin\/invites/.test(held.err)) throw new Error(`npm run invite while the API runs: exit ${held.code}\n${held.err}`);
  log("npm run invite while the API holds the store: refused (exit 1), pointing at /admin/invites");

  // 3. The first person signs up with the shell's code.
  const A = await browserAt("admin", { width: 1440, height: 900 });
  const stamp = Date.now();
  const adminEmail = `admin-${stamp}@example.com`;
  await signupPage(A.page, `${base}/signup?code=${encodeURIComponent(firstCode)}`);
  const prefilled = await A.page.$eval('input[name="inviteCode"]', (el) => el.value);
  if (prefilled !== firstCode) throw new Error(`the code field holds "${prefilled}", not the link's code`);
  await A.page.screenshot({ path: join(outDir, "beta-signup-invite.png") });
  await fillSignup(A.page, "Gate Keeper", adminEmail);
  await inShell(A.page);
  log("the first person signed up with the shell's code (field filled from ?code=)");

  // 4. make-admin needs the store: stop the API (by pid), make them an admin, start it again on the same port. The
  // admin's tab waits on a blank page meanwhile (its socket's redials and the proxy's 500s are the planned outage).
  await A.page.goto("about:blank");
  stopChild(api);
  await sleep(800);
  const made = await cli("src/cli/make-admin.ts", [adminEmail], env);
  if (made.code !== 0 || !/is now a site admin/.test(made.out)) throw new Error(`make-admin: exit ${made.code}\n${made.out}\n${made.err}`);
  api = startApi(env);
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  log(`make-admin with the API stopped: exit 0; API back up (pid ${api.pid})`);

  // 5. The admin finds SITE ADMIN on the profile, mints a code with a note, and gets it once with its link.
  await A.page.goto(`${base}/profile`);
  await noLoadScreen(A.page);
  await clickText(A.page, ".profile-admin a", "INVITES");
  await A.page.waitForFunction(() => location.pathname === "/admin/invites");
  await A.page.waitForSelector(".adm-list, .adm-section p.muted");
  await A.page.select('select[aria-label="Expires after"]', "7");
  await A.page.type('input[placeholder="who it\'s for"]', "for a friend");
  await clickText(A.page, "button", "MAKE INVITE");
  await A.page.waitForSelector(".adm-code");
  const code = await A.page.$eval(".adm-code", (el) => el.textContent.trim());
  const link = await A.page.$eval(".adm-link", (el) => el.value);
  if (!CODE.test(code)) throw new Error(`minted code looks wrong: ${code}`);
  if (link !== `${base}/signup?code=${code}`) throw new Error(`the ready link is ${link}`);
  await A.page.waitForFunction(() => document.querySelector(".adm-list")?.textContent?.includes("for a friend"), { timeout: T });
  const row = await A.page.$eval(".adm-list .adm-item", (el) => el.textContent.replace(/\s+/g, " "));
  if (!/ACTIVE · 1 USE/.test(row) || !/expires in 6 days|expires in 7 days/.test(row)) throw new Error(`the new invite's row reads: ${row}`);
  await A.page.screenshot({ path: join(outDir, "beta-admin-minted.png") });
  await clickText(A.page, "button", "DONE");
  await A.page.waitForFunction(() => !document.querySelector(".adm-code"), { timeout: T });
  if ((await A.page.content()).includes(code) || (await A.page.content()).includes(code.replace(/-/g, ""))) throw new Error("the code is still on the page after DONE");
  log(`admin minted a code on /admin/invites (shown once with COPY and its link; gone after DONE): row "${row.slice(0, 80)}"`);

  // 6. A new person signs up through the link.
  const B = await browserAt("friend", { width: 390, height: 844 });
  await signupPage(B.page, link);
  await fillSignup(B.page, "Beta Friend", `friend-${stamp}@example.com`);
  await inShell(B.page);
  log("a new person signed up through the link (390 px)");

  // 7. A second use of the same link is refused with the API's sentence.
  const C = await browserAt("second", { width: 1024, height: 768 });
  await signupPage(C.page, link);
  await fillSignup(C.page, "Second Try", `second-${stamp}@example.com`);
  await errorIs(C.page, INVALID);
  if (!C.page.url().includes("/signup")) throw new Error("the refused sign-up left the page");
  log(`a second use of the link: "${INVALID}"`);

  // 8. Someone with no code: the plain line, and the same refusal.
  const D = await browserAt("nocode", { width: 768, height: 1000 });
  await signupPage(D.page, `${base}/signup`);
  if (await D.page.$eval('input[name="inviteCode"]', (el) => el.value)) throw new Error("the code field isn't empty without ?code=");
  await fillSignup(D.page, "No Code", `nocode-${stamp}@example.com`);
  await errorIs(D.page, INVALID);
  log(`no code: "${INVITE_ONLY}" on the page, and "${INVALID}" from the API`);

  // 9. A revoked code is refused too.
  await A.page.waitForSelector('input[placeholder="who it\'s for"]');
  await A.page.type('input[placeholder="who it\'s for"]', "to revoke");
  await clickText(A.page, "button", "MAKE INVITE");
  await A.page.waitForSelector(".adm-code");
  const revoked = await A.page.$eval(".adm-code", (el) => el.textContent.trim());
  await clickText(A.page, "button", "DONE");
  await A.page.waitForFunction(() => [...document.querySelectorAll(".adm-item")].some((li) => li.textContent.includes("to revoke")), { timeout: T });
  await A.page.evaluate(() => [...document.querySelectorAll(".adm-item")].find((li) => li.textContent.includes("to revoke")).querySelector("button").click());
  await clickText(A.page, ".ra-confirm button", "REVOKE");
  await A.page.waitForFunction(() => [...document.querySelectorAll(".adm-item")].find((li) => li.textContent.includes("to revoke"))?.textContent.includes("REVOKED"), { timeout: T });
  await signupPage(D.page, `${base}/signup?code=${revoked}`);
  await fillSignup(D.page, "Late Friend", `late-${stamp}@example.com`);
  await errorIs(D.page, INVALID);
  log("a revoked code: REVOKED in the list, and the same refusal at sign-up");

  // 9b. Repair (review finding): a good link survives a failed GET /auth/signup-mode (as during an API restart: here the
  // browser aborts every try) and a trip to Sign in and back. The field shows, filled from ?code=, and the sign-up works.
  await A.page.type('input[placeholder="who it\'s for"]', "for the outage");
  await clickText(A.page, "button", "MAKE INVITE");
  await A.page.waitForSelector(".adm-code");
  const outage = await A.page.$eval(".adm-code", (el) => el.textContent.trim());
  await clickText(A.page, "button", "DONE");
  await A.page.waitForFunction(() => !document.querySelector(".adm-code"), { timeout: T });
  const E = await browserAt("outage", { width: 390, height: 844 });
  let modeAsked = 0;
  await E.page.setRequestInterception(true);
  E.page.on("request", (r) => {
    if (r.url().includes("/api/v1/auth/signup-mode")) { modeAsked++; void r.abort(); } else void r.continue();
  });
  await E.page.goto(`${base}/signup?code=${encodeURIComponent(outage)}`);
  await noLoadScreen(E.page);
  await E.page.waitForSelector('input[name="inviteCode"]');
  const codeValue = () => E.page.$eval('input[name="inviteCode"]', (el) => el.value);
  if ((await codeValue()) !== outage) throw new Error(`mode request failing: the code field holds "${await codeValue()}"`);
  if (await E.page.$(".invite-only, .invite-welcome")) throw new Error("mode request failing: the page claims invite-only (or welcomes) without knowing");
  await clickText(E.page, ".auth-page a", "Sign in");
  await E.page.waitForFunction((c) => location.pathname === "/signin" && new URLSearchParams(location.search).get("code") === c, { timeout: T }, outage);
  await clickText(E.page, ".auth-page a", "Make an account");
  await E.page.waitForFunction(() => location.pathname === "/signup", { timeout: T });
  await E.page.waitForSelector('input[name="inviteCode"]');
  if ((await codeValue()) !== outage) throw new Error(`after Sign in and back: the code field holds "${await codeValue()}"`);
  await sleep(7500); // past the page's retries (1 s, 2 s, 4 s): the mode is now "unknown", the field must stay
  if ((await codeValue()) !== outage) throw new Error(`after the mode retries gave up: the code field holds "${await codeValue()}"`);
  if (modeAsked < 4) throw new Error(`the page asked for the mode ${modeAsked} times; expected the first try and 3 retries`);
  await fillSignup(E.page, "Outage Friend", `outage-${stamp}@example.com`);
  await inShell(E.page);
  const eErrs = E.errors.filter((e) => !/401 \(Unauthorized\)|ERR_FAILED/.test(e));
  if (eErrs.length) throw new Error(`outage browser errors:\n${eErrs.join("\n")}`);
  log(`mode request failing (${modeAsked} tries aborted): the link's code stayed in the field, through Sign in and back, and the sign-up worked`);

  // 10. The friend reports a problem from the rail (the drawer at 390 px); the page and version show before sending.
  await openRail(B.page);
  await B.page.click(".report-link");
  await B.page.waitForSelector(".report-box textarea");
  const attached = await B.page.$eval(".report-attached", (el) => el.innerText.replace(/\s+/g, " ").trim());
  if (!/^Page \/\S* App version \S+/.test(attached)) throw new Error(`the box shows "${attached}" as what is sent`);
  const reportText = `The bell stayed lit after I read everything (${stamp})`;
  await B.page.type(".report-box textarea", reportText);
  await B.page.screenshot({ path: join(outDir, "beta-report-box.png") });
  await clickText(B.page, ".report-box button", "SEND");
  await B.page.waitForFunction(() => document.querySelector(".modal [role='status']")?.textContent?.includes("it's sent"), { timeout: T });
  await clickText(B.page, ".modal button", "CLOSE");
  log(`a report from the rail: the box showed "${attached}" before SEND`);

  // 11. The admin reads it on /admin/reports and closes it.
  await A.page.goto(`${base}/admin/reports`);
  await noLoadScreen(A.page);
  await A.page.waitForFunction((t) => document.querySelector(".adm-list")?.textContent?.includes(t), { timeout: T }, reportText);
  const item = await A.page.$eval(".adm-list .adm-item", (el) => el.textContent.replace(/\s+/g, " "));
  if (!item.includes("Beta Friend") || !/page \//.test(item) || !/version \S+/.test(item)) throw new Error(`the report reads: ${item}`);
  await A.page.screenshot({ path: join(outDir, "beta-admin-reports.png") });
  await clickText(A.page, ".adm-item button", "CLOSE");
  await A.page.waitForFunction((t) => !document.body.textContent.includes(t), { timeout: T }, reportText);
  await clickText(A.page, ".adm-tabs button", "CLOSED");
  await A.page.waitForFunction((t) => document.querySelector(".adm-list")?.textContent?.includes(t), { timeout: T }, reportText);
  log(`the admin read it on /admin/reports ("${item.slice(0, 90)}…") and closed it (now under CLOSED)`);

  // 12. A non-admin's /admin/invites is the not-found page.
  await B.page.goto(`${base}/admin/invites`);
  await noLoadScreen(B.page);
  await B.page.waitForFunction(() => document.querySelector(".error-title")?.textContent?.includes("nothing at this address"), { timeout: T });
  log("a non-admin opening /admin/invites gets the not-found page");

  // 13. Five widths: the sign-up page (invite mode, a refusal showing), /admin/invites (a code shown) and /admin/reports.
  const P = await browserAt("widths", { width: 1440, height: 900 }); // the admin again, signed in on a fresh profile
  await P.page.goto(`${base}/signin`);
  await noLoadScreen(P.page);
  await P.page.type('input[type="email"]', adminEmail);
  await P.page.type('input[type="password"]', PASSWORD);
  await clickText(P.page, "button", "SIGN IN");
  await inShell(P.page);
  const S = await browserAt("widths-out", { width: 1440, height: 900 });
  const lines = [];
  for (const w of WIDTHS) {
    const h = w <= 400 ? 800 : w <= 800 ? 1000 : 900;
    await S.page.setViewport({ width: w, height: h });
    await signupPage(S.page, `${base}/signup?code=AAAAA-AAAAA-AAAAA-AAAAA`);
    await fillSignup(S.page, `Width ${w}`, `w${w}-${stamp}@example.com`);
    await errorIs(S.page, INVALID);
    await noSidewaysScroll(S.page, `sign-up ${w}`);
    for (const sel of [".invite-welcome", 'input[name="inviteCode"]', 'input[autocomplete="nickname"]', 'input[type="email"]', 'input[type="password"]', ".form-error", "button[type=submit]"]) await withinWidth(S.page, sel, `sign-up ${w}`);
    await S.page.screenshot({ path: join(outDir, `beta-signup-${w}.png`) });

    await P.page.setViewport({ width: w, height: h });
    await P.page.goto(`${base}/admin/invites`);
    await noLoadScreen(P.page);
    await P.page.waitForSelector(".adm-list");
    await P.page.type('input[placeholder="who it\'s for"]', `width check ${w} with a fairly long note to see it wrap`);
    await clickText(P.page, "button", "MAKE INVITE");
    await P.page.waitForSelector(".adm-code");
    await noSidewaysScroll(P.page, `/admin/invites ${w}`);
    for (const sel of [".adm-form input", ".adm-form select", ".adm-actions button", ".adm-code", ".adm-link", ".adm-item", ".adm-item button", ".pix.small-link"]) await withinWidth(P.page, sel, `/admin/invites ${w}`);
    await P.page.screenshot({ path: join(outDir, `beta-invites-${w}.png`), fullPage: true });

    await P.page.goto(`${base}/admin/reports?`);
    await noLoadScreen(P.page);
    await clickText(P.page, ".adm-tabs button", "ALL");
    await P.page.waitForFunction((t) => document.querySelector(".adm-list")?.textContent?.includes(t), { timeout: T }, reportText);
    await noSidewaysScroll(P.page, `/admin/reports ${w}`);
    for (const sel of [".adm-tabs button", ".adm-item", ".adm-body", ".pix.small-link"]) await withinWidth(P.page, sel, `/admin/reports ${w}`);
    await P.page.screenshot({ path: join(outDir, `beta-reports-${w}.png`), fullPage: true });
    lines.push(`${w}px: sign-up, /admin/invites and /admin/reports fit (no sideways scroll; every field, button, the code and the link within the width)`);
  }
  for (const l of lines) log(l);

  for (const who of [A, B, C, D, P, S]) {
    // Expected console lines: the signed-out GET /me (401) on each fresh page, the refused sign-ups (400), and a non-admin's
    // /admin route (404 is the page, but no request is made for it). Anything else fails the check.
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)|400 \(Bad Request\)|404 \(Not Found\)/.test(e));
    if (errs.length) throw new Error(`${who.label} browser errors:\n${errs.join("\n")}`);
  }
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  process.env.VITE_SIGNUP_MODE = "invite"; // the mock follows the gate when built so (vite reads VITE_* from the environment)
  try {
    await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  } finally {
    delete process.env.VITE_SIGNUP_MODE;
  }
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 1440, height: 900 });
  const mbase = `http://127.0.0.1:${port}`;
  await M.page.goto(`${mbase}/profile`);
  await noLoadScreen(M.page);
  await clickText(M.page, ".profile-admin a", "INVITES");
  await M.page.waitForFunction(() => location.pathname === "/admin/invites");
  await M.page.type('input[placeholder="who it\'s for"]', "mock friend");
  await clickText(M.page, "button", "MAKE INVITE");
  await M.page.waitForSelector(".adm-code");
  const code = await M.page.$eval(".adm-code", (el) => el.textContent.trim());
  await clickText(M.page, "button", "DONE");
  // Sign out and back up through the in-page links (the mock keeps its invites in memory, so no reloads from here).
  await clickText(M.page, "a", "PROFILE");
  await meMenuItem(M.page, "signout"); // card #41: SIGN OUT is in the ME menu only (PROFILE is in the shell), not beside SAVE
  await M.page.waitForFunction(() => location.pathname === "/signin");
  await clickText(M.page, "a", "Make an account");
  await M.page.waitForFunction((t) => document.querySelector(".invite-only")?.textContent?.trim() === t, { timeout: T }, INVITE_ONLY);
  await fillSignup(M.page, "Mock Friend", "wrong-code@example.com", "ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ");
  await errorIs(M.page, INVALID);
  for (const sel of ['input[autocomplete="nickname"]', 'input[type="email"]', 'input[type="password"]']) {
    await M.page.click(sel, { clickCount: 3 }); // real keys, so React's state empties with the box
    await M.page.keyboard.press("Backspace");
  }
  await fillSignup(M.page, "Mock Friend", "mock-friend@example.com", code);
  await M.page.waitForFunction(() => location.pathname === "/", { timeout: T }).catch(async (e) => {
    const why = await M.page.evaluate(() => ({ path: location.pathname, error: document.querySelector(".form-error")?.textContent, email: document.querySelector('input[type="email"]')?.value }));
    throw new Error(`mock sign-up with the minted code didn't land: ${JSON.stringify(why)} (${e.message})`);
  });
  await noLoadScreen(M.page);
  await openRail(M.page);
  await M.page.click(".report-link");
  await M.page.type(".report-box textarea", "mock report");
  await clickText(M.page, ".report-box button", "SEND");
  await M.page.waitForFunction(() => document.querySelector(".modal [role='status']")?.textContent?.includes("it's sent"), { timeout: T });
  await clickText(M.page, ".modal button", "CLOSE");
  log("mock mode (VITE_SIGNUP_MODE=invite): minted on /admin/invites, a wrong code refused, the minted one signed up, a report sent");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  await realFlow();
  await mockFlow();
  console.log("BETA GATE PASS: the shell minted the first code (and refused while the API held the store), make-admin made its user a site admin, the admin minted a code on /admin/invites (shown once with its link), a new person signed up through the link, a second use, no code and a revoked code were refused with the API's sentence, a good link kept its code through a failing mode request and Sign in and back, a report from the rail reached /admin/reports and was closed; sign-up and both admin pages fit at five widths; mock mode follows the gate");
} catch (e) {
  failed = true;
  console.error("BETA GATE FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
