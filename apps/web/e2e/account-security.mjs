// What: browser check for the owner's decision 11 of 2026-12-04 (TG 37223; outside review M2) against the REAL API, plus
// mock mode:
//   1. CHANGE PASSWORD on /profile: the page's own refusals (boxes that don't match) and the API's (a wrong current
//      password, with its next step), then the change ("Password changed..."); the browser that changed stays signed in,
//      Blake's other browser (on the room shell) is signed out by itself or on its next action; the old password is
//      refused at sign-in and the new one works.
//   2. SIGN OUT EVERYWHERE: two browsers signed in as Blake, one on the shell and one on /profile; from a third, SIGN OUT
//      EVERYWHERE (asked first) lands on /signin with "You're signed out on every device"; the shell browser is signed
//      out (its socket's session end), the /profile browser on its next action (SAVE answers 401, the page asks /me).
//   3. A RESET CODE: Avery (a site admin by `make-admin`, the API stopped for it) makes a code for Blake on
//      /admin/invites (shown once, with its expiry and "give it to them yourself"); Blake, signed out, follows "Have a
//      reset code?" from sign-in to /reset; its refusals (two boxes that differ, a wrong code with its next step, a short
//      password); the code sets the new password; Blake's session elsewhere ends; the same code again is refused; the
//      old password is refused at sign-in and the new one works.
//   4. FIVE WIDTHS (344, 390, 768, 1024, 1440): /profile's PASSWORD AND SIGN-IN with a refusal and the confirm open,
//      /reset with a refusal, /admin/invites with a reset code shown, /signin with its link: no sideways scroll, each
//      control within the width and 40 px or taller. Shots at 390 and 1440.
//   5. MOCK MODE (--mode mock): the same three things against the mock's rules.
// Why: the web half of decision 11; the rules are unit-tested (apps/api accounts/*.test.ts, apps/web api/account.test.ts).
// How: like beta-gate.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview`
// take free ports it picks (never a protected one); Chrome runs headless on throwaway profiles in temp folders; at the
// end it stops only the processes it started, by pid, and removes its temp folders. The API is stopped once on purpose
// (taskkill by pid) so make-admin can open the store.
// Run:   node apps/web/e2e/account-security.mjs              (needs Chrome: lib/chrome.mjs chromePath)
//        node apps/web/e2e/account-security.mjs --mockups    (also write docs/mockups/account-*.png)
// Prints "ACCOUNT SECURITY PASS" or "ACCOUNT SECURITY FAIL: ...".
// Stale when: the labels change (button text, input names, .acct-security, .reset-page, .adm-reset, .reset-link).
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { loadScreenGone } from "./lib/load-screen.mjs";
import { build, preview } from "vite";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-account-shots-"));
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const SHOT_WIDTHS = new Set([390, 1440]);
const FIRST = "account-first-password";
const SECOND = "account-second-password";
const THIRD = "account-third-password";
const S = {
  currentWrong: "That isn't your current password.",
  currentWrongNext: "Type the password you sign in with now. Forgotten it? Ask a site admin for a reset code.",
  resetRefused: "That code doesn't work for that email.",
  resetRefusedNext: "Check the email and the code (dashes and spaces don't matter). A code works once, for 24 hours: if yours is used or old, ask a site admin for a new one.",
  mismatch: "The two new passwords don't match.",
  changed: "Password changed. Every other device is signed out; you're still signed in here.",
  resetDone: "Your new password is set. Every device that was signed in to this account is signed out.",
  outEverywhere: "You're signed out on every device. Sign in again with your password.",
  // Refusals ticket (2026-12-05): the sentence with its period and, below it, what to try (refusal-help.ts signinHelp).
  badLogin: "Invalid email or password.",
  badLoginNext: "Check both and try again. Forgotten your password? A site admin can make you a reset code: then use Have a reset code? below.",
};
const CODE = /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/;

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[account ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-account-${label}-`)); temps.push(d); return d; };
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
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => (el.textContent?.trim() === t || el.textContent?.includes(t)) && !el.disabled && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function gotoReady(page, url) {
  await page.goto(url);
  await loadScreenGone(page);
}

async function fill(page, sel, text) {
  await page.waitForSelector(sel);
  await page.click(sel, { clickCount: 3 });
  await page.keyboard.press("Backspace");
  if (text) await page.type(sel, text);
}

/** The error box in `scope` reads `text`, with `next` (the RefusalText's second line) when given. */
const errorIs = (page, scope, text, next) => page.waitForFunction((s, t, n) => {
  const box = document.querySelector(`${s} .form-error`);
  if (!box) return false;
  const nx = box.querySelector(".refusal-next")?.textContent ?? "";
  const main = box.textContent.slice(0, box.textContent.length - nx.length).trim();
  return main === t && (n === undefined || nx.trim() === n);
}, { timeout: T }, scope, text, next).catch(async (e) => {
  const got = await page.evaluate((s) => document.querySelector(`${s} .form-error`)?.textContent ?? "(no error box)", scope);
  throw new Error(`${scope}: expected "${text}"${next ? ` / "${next}"` : ""}, got "${got}" (${e.message})`);
});

const statusIs = (page, scope, text) => page.waitForFunction((s, t) => document.querySelector(`${s} .acct-done`)?.textContent?.trim() === t, { timeout: T }, scope, text);

async function signIn(page, base, email, password) {
  await gotoReady(page, `${base}/signin`);
  await fill(page, 'input[type="email"]', email);
  await fill(page, 'input[type="password"]', password);
  await clickText(page, "button", "SIGN IN");
}
async function inShell(page) {
  await page.waitForFunction(() => location.pathname === "/", { timeout: T });
  await loadScreenGone(page);
  await page.waitForSelector(".roomlist");
}
async function signUp(page, base, name, email, password) {
  await gotoReady(page, `${base}/signup`);
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', password);
  await clickText(page, "button", "CREATE ACCOUNT");
  await inShell(page);
}
// Signed out shows one of two pages since the front page (2026-12-10): /signin, or "/" itself showing the front page
// (RequireAuth's signedOut, apps/web/src/auth.tsx). A tab sitting on "/" when its session ends lands on the front page.
const onSignIn = (page, ms = T) => page.waitForFunction(
  () => location.pathname === "/signin" || (location.pathname === "/" && !!document.querySelector(".front-bar")),
  { timeout: ms });

/** CHANGE PASSWORD's three boxes, then its button. */
async function changePassword(page, current, next, again = next) {
  await fill(page, 'input[name="currentPassword"]', current);
  await fill(page, 'input[name="newPassword"]', next);
  await fill(page, 'input[name="newPasswordAgain"]', again);
  await clickText(page, ".acct-security button", "CHANGE PASSWORD");
}

async function resetWith(page, email, code, next, again = next) {
  await fill(page, '.reset-page input[name="email"]', email);
  await fill(page, '.reset-page input[name="resetCode"]', code);
  await fill(page, '.reset-page input[name="newPassword"]', next);
  await fill(page, '.reset-page input[name="newPasswordAgain"]', again);
  await clickText(page, ".reset-page button", "SET NEW PASSWORD");
}

/**
 * Nothing wider than the window; each of `controls` (at least one match each) within the width and 40 px or taller;
 * each of `boxes` (text, not a control) within the width.
 */
async function fits(page, what, controls, boxes = []) {
  const r = await page.evaluate((list, texts) => {
    const wide = document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth;
    const bad = [];
    for (const [s, control] of [...list.map((x) => [x, true]), ...texts.map((x) => [x, false])]) {
      const els = [...document.querySelectorAll(s)].filter((x) => x.getClientRects().length);
      if (!els.length) { bad.push(`${s}: none on the page`); continue; }
      for (const el of els) {
        const b = el.getBoundingClientRect();
        const t = (el.getAttribute("name") || el.textContent || "").trim().slice(0, 24);
        if (b.left < -0.5 || b.right > innerWidth + 0.5) bad.push(`${s} "${t}" at [${b.left.toFixed(0)},${b.right.toFixed(0)}] outside 0..${innerWidth}`);
        if (control && b.height < 40 - 0.5) bad.push(`${s} "${t}" is ${b.height.toFixed(1)} px tall`);
      }
    }
    return { wide, sw: document.documentElement.scrollWidth, w: innerWidth, bad };
  }, controls, boxes);
  if (r.wide) throw new Error(`${what}: wider than the screen (${r.sw} > ${r.w})`);
  if (r.bad.length) throw new Error(`${what}: ${r.bad.join("; ")}`);
}

async function realFlow() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const store = tmp("pglite");
  const env = { PGLITE_DIR: store, PORT: String(apiPort), PUBLIC_ORIGIN: base };
  const init = new PGlite(store);
  await migrate(drizzle(init), { migrationsFolder: join(apiDir, "drizzle") });
  await init.close();

  let api = startApi(env);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  log(`api :${apiPort} (pid ${api.pid}) + preview :${webPort} up`);

  // Avery signs up through the API, then becomes a site admin (make-admin needs the store: the API is stopped for it).
  const stamp = Date.now();
  const avery = `avery-${stamp}@example.com`;
  const blake = `blake-${stamp}@example.com`;
  const up = await fetch(`http://127.0.0.1:${apiPort}/api/v1/auth/signup`, {
    method: "POST", headers: { "content-type": "application/json", "x-commons": "1" },
    body: JSON.stringify({ email: avery, password: FIRST, displayName: "Avery" }),
  });
  if (up.status !== 201) throw new Error(`Avery's sign-up: ${up.status} ${await up.text()}`);
  stopChild(api);
  await sleep(800);
  const made = await cli("src/cli/make-admin.ts", [avery], env);
  if (made.code !== 0) throw new Error(`make-admin: exit ${made.code}\n${made.out}\n${made.err}`);
  api = startApi(env);
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`Avery is a site admin (make-admin with the API stopped); API back up (pid ${api.pid})`);

  // ---- 1. CHANGE PASSWORD
  const B1 = await browserAt("blake-laptop", { width: 1440, height: 900 });
  await signUp(B1.page, base, "Blake", blake, FIRST);
  const B2 = await browserAt("blake-phone", { width: 390, height: 844 });
  await signIn(B2.page, base, blake, FIRST);
  await inShell(B2.page);
  await gotoReady(B1.page, `${base}/profile`);
  await B1.page.waitForSelector(".acct-security");
  await changePassword(B1.page, FIRST, SECOND, `${SECOND}x`);
  await errorIs(B1.page, ".acct-security", S.mismatch, "Type the new password again in both boxes.");
  await changePassword(B1.page, "not my password at all", SECOND);
  await errorIs(B1.page, ".acct-security", S.currentWrong, S.currentWrongNext);
  log(`CHANGE PASSWORD refusals: "${S.mismatch}" (the page's own), "${S.currentWrong}" with its next step (the API's)`);
  await changePassword(B1.page, FIRST, SECOND);
  await statusIs(B1.page, ".acct-security", S.changed);
  if (await B1.page.$eval('input[name="currentPassword"]', (el) => el.value)) throw new Error("the password boxes kept what was typed");
  await B1.page.reload();
  await loadScreenGone(B1.page);
  if (new URL(B1.page.url()).pathname !== "/profile") throw new Error(`the browser that changed the password left /profile: ${B1.page.url()}`);
  const phoneBy = await signedOutBy(B2.page);
  log(`password changed; this browser still signed in (reload stays on /profile); Blake's phone on the shell signed out ${phoneBy}`);
  const B3 = await browserAt("blake-other", { width: 1024, height: 800 });
  await signIn(B3.page, base, blake, FIRST);
  await errorIs(B3.page, ".auth-page", S.badLogin, S.badLoginNext);
  await signIn(B3.page, base, blake, SECOND);
  await inShell(B3.page);
  log("the old password is refused at sign-in; the new one signs in");

  // ---- 2. SIGN OUT EVERYWHERE: B3 on the shell, B2 signed in again and parked on /profile, B1 signs out everywhere.
  await signIn(B2.page, base, blake, SECOND);
  await inShell(B2.page);
  await gotoReady(B2.page, `${base}/profile`);
  await B2.page.waitForSelector(".acct-security");
  await clickText(B1.page, ".acct-security button", "SIGN OUT EVERYWHERE");
  await B1.page.waitForSelector(".acct-security .ra-confirm");
  await clickText(B1.page, ".acct-security .ra-confirm button", "SIGN OUT EVERYWHERE");
  await onSignIn(B1.page);
  await B1.page.waitForFunction((t) => document.querySelector(".auth-page .acct-done")?.textContent?.trim() === t, { timeout: T }, S.outEverywhere);
  await B1.page.screenshot({ path: join(outDir, "account-signed-out-everywhere-1440.png") });
  const shellBy = await signedOutBy(B3.page);
  const profileBy = await profileSignedOutBy(B2.page);
  log(`SIGN OUT EVERYWHERE: this browser on /signin with "${S.outEverywhere}"; the shell browser signed out ${shellBy}; the /profile browser ${profileBy}`);

  // ---- 3. A RESET CODE
  const A = await browserAt("avery", { width: 1440, height: 900 });
  await signIn(A.page, base, avery, FIRST);
  await inShell(A.page);
  const B4 = await browserAt("blake-elsewhere", { width: 768, height: 1000 });
  await signIn(B4.page, base, blake, SECOND);
  await inShell(B4.page);
  await gotoReady(A.page, `${base}/admin/invites`);
  await A.page.waitForSelector(".adm-reset");
  await fill(A.page, '.adm-reset input[name="resetEmail"]', "nobody-here@example.com");
  await clickText(A.page, ".adm-reset button", "MAKE RESET CODE");
  await errorIs(A.page, ".adm-reset", "No account has that email address.", "Check the spelling, or ask the person which email they signed up with.");
  await fill(A.page, '.adm-reset input[name="resetEmail"]', blake);
  await clickText(A.page, ".adm-reset button", "MAKE RESET CODE");
  await A.page.waitForSelector(".adm-reset-shown .reset-code");
  const shown = await A.page.$eval(".adm-reset-shown", (el) => el.innerText.replace(/\s+/g, " "));
  const code = await A.page.$eval(".reset-code", (el) => el.textContent.trim());
  if (!CODE.test(code)) throw new Error(`the reset code looks wrong: ${code}`);
  if (!/SHOWN ONCE: GIVE IT TO BLAKE YOURSELF/.test(shown) || !/Works once, until .+ (today|tomorrow)/.test(shown) || !shown.includes(blake)) {
    throw new Error(`the shown code reads: ${shown}`);
  }
  await A.page.screenshot({ path: join(outDir, "account-admin-code-1440.png"), fullPage: true });
  log(`Avery made a reset code for Blake on /admin/invites: "${shown.slice(0, 150)}…"; an unknown email: the refusal and its next step`);

  const B5 = await browserAt("blake-forgot", { width: 390, height: 844 });
  await gotoReady(B5.page, `${base}/signin`);
  await clickText(B5.page, ".auth-page a", "Have a reset code?");
  await B5.page.waitForFunction(() => location.pathname === "/reset", { timeout: T });
  await B5.page.waitForSelector(".reset-page form");
  await resetWith(B5.page, blake, code, THIRD, `${THIRD}x`);
  await errorIs(B5.page, ".reset-page", S.mismatch);
  await resetWith(B5.page, blake, "AAAAA-AAAAA-AAAAA-AAAAA", THIRD);
  await errorIs(B5.page, ".reset-page", S.resetRefused, S.resetRefusedNext);
  await resetWith(B5.page, `nobody-${stamp}@example.com`, code, THIRD);
  await errorIs(B5.page, ".reset-page", S.resetRefused, S.resetRefusedNext);
  await resetWith(B5.page, blake, code, "short");
  await errorIs(B5.page, ".reset-page", "Passwords need at least 10 characters.");
  log(`/reset refusals: "${S.mismatch}", a wrong code and an unknown email both "${S.resetRefused}" with its next step, a short password`);
  await resetWith(B5.page, blake, code.toLowerCase().replace(/-/g, " "), THIRD);
  await statusIs(B5.page, ".reset-page", S.resetDone);
  await B5.page.screenshot({ path: join(outDir, "account-reset-done-390.png") });
  const elsewhereBy = await signedOutBy(B4.page);
  log(`the code (typed in lower case with spaces) set the new password; Blake's other session ended ${elsewhereBy}`);
  await gotoReady(B5.page, `${base}/reset`);
  await resetWith(B5.page, blake, code, `${THIRD}-again`);
  await errorIs(B5.page, ".reset-page", S.resetRefused, S.resetRefusedNext);
  await signIn(B5.page, base, blake, SECOND);
  await errorIs(B5.page, ".auth-page", S.badLogin, S.badLoginNext);
  await signIn(B5.page, base, blake, THIRD);
  await inShell(B5.page);
  log("the same code again: refused; the password before the reset: refused; the new one signs in");

  // ---- 4. FIVE WIDTHS
  const W = await browserAt("widths", { width: 1440, height: 900 });
  await signIn(W.page, base, avery, FIRST);
  await inShell(W.page);
  const O = await browserAt("widths-out", { width: 1440, height: 900 });
  const lines = [];
  for (const w of WIDTHS) {
    const h = w <= 400 ? 844 : w <= 800 ? 1000 : 900;
    const shot = (name) => (SHOT_WIDTHS.has(w) ? W.page.screenshot({ path: join(outDir, `account-${name}-${w}.png`), fullPage: true }) : null);
    await W.page.setViewport({ width: w, height: h });
    await O.page.setViewport({ width: w, height: h });

    await gotoReady(W.page, `${base}/profile`);
    await W.page.waitForSelector(".acct-security");
    await changePassword(W.page, "not it, not at all", "a fresh new password");
    await errorIs(W.page, ".acct-security", S.currentWrong, S.currentWrongNext);
    await clickText(W.page, ".acct-security button", "SIGN OUT EVERYWHERE");
    await W.page.waitForSelector(".acct-security .ra-confirm");
    await W.page.$eval(".acct-security", (el) => el.scrollIntoView({ block: "start" }));
    await fits(W.page, `/profile ${w}`, [".acct-security input", ".acct-security .btn", ".acct-security .ra-btn"], [".acct-security .form-error", ".acct-security .ra-confirm"]);
    if (SHOT_WIDTHS.has(w)) await W.page.screenshot({ path: join(outDir, `account-profile-${w}.png`) });
    await clickText(W.page, ".acct-security .ra-confirm button", "CANCEL");

    await gotoReady(W.page, `${base}/admin/invites`);
    await fill(W.page, '.adm-reset input[name="resetEmail"]', blake);
    await clickText(W.page, ".adm-reset button", "MAKE RESET CODE");
    await W.page.waitForSelector(".reset-code");
    await W.page.$eval(".adm-reset", (el) => el.scrollIntoView({ block: "start" }));
    await fits(W.page, `/admin/invites ${w}`, [".adm-reset input", ".adm-reset .btn"], [".reset-code", ".adm-reset-shown"]);
    await shot("admin-code");

    await gotoReady(O.page, `${base}/reset`);
    await resetWith(O.page, blake, "AAAAA-AAAAA-AAAAA-AAAAA", "a fresh new password");
    await errorIs(O.page, ".reset-page", S.resetRefused, S.resetRefusedNext);
    await fits(O.page, `/reset ${w}`, [".reset-page input", ".reset-page .btn", ".reset-page .small-link"], [".reset-page .form-error"]);
    if (SHOT_WIDTHS.has(w)) await O.page.screenshot({ path: join(outDir, `account-reset-${w}.png`), fullPage: true });

    await gotoReady(O.page, `${base}/signin`);
    // The new link is a control of its own (40 px); the sign-in form's own button and fields are the page's as before.
    await fits(O.page, `/signin ${w}`, [".reset-link", ".auth-page input"], [".auth-page .btn"]);
    if (SHOT_WIDTHS.has(w)) await O.page.screenshot({ path: join(outDir, `account-signin-${w}.png`), fullPage: true });
    lines.push(`${w}px: /profile (a refusal, the confirm open), /admin/invites (a code shown), /reset (a refusal), /signin: no sideways scroll, every control within the width and 40 px or taller`);
  }
  for (const l of lines) log(l);

  for (const who of [A, B1, B2, B3, B4, B5, W, O]) {
    // Expected: the signed-out GET /me (401) on fresh pages and after sessions end, the refusals (400, 401 at sign-in,
    // 404 for the unknown email), the sockets' closes. Anything else fails the check.
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)|400 \(Bad Request\)|404 \(Not Found\)|WebSocket/.test(e));
    if (errs.length) throw new Error(`${who.label} browser errors:\n${errs.join("\n")}`);
  }
}

/**
 * A browser whose session another one ended: signed out by itself (its socket's 4001, then /me 401) within 10 s, or else
 * on its next action (a click on its PROFILE link). Says which.
 */
async function signedOutBy(page) {
  try {
    await onSignIn(page, 10_000);
    return "by itself within 10 s (its socket was told)";
  } catch {
    await page.reload();
    await onSignIn(page);
    return "on its next action (a reload), not by itself";
  }
}

/** A browser parked on /profile (no live socket there): signed out already, or on its next action, SAVE (401, then /me). */
async function profileSignedOutBy(page) {
  try {
    await onSignIn(page, 1500);
    return "by itself";
  } catch {
    await fill(page, "textarea", "after everywhere");
    await clickText(page, "button", "SAVE");
    await onSignIn(page);
    return "on its next action (SAVE answered 401; the page asked /me and signed out)";
  }
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  const M = await browserAt("mock", { width: 390, height: 844 });
  await gotoReady(M.page, `${mbase}/profile`);
  await M.page.waitForSelector(".acct-security");
  await changePassword(M.page, "mock first password", "mock first password");
  await errorIs(M.page, ".acct-security", "Your new password is the same as your current one.", "Pick a password you haven't used here.");
  await changePassword(M.page, "mock first password", "mock second password");
  await statusIs(M.page, ".acct-security", S.changed);
  await changePassword(M.page, "mock first password", "mock third password");
  await errorIs(M.page, ".acct-security", S.currentWrong, S.currentWrongNext);
  // Made in this page load (the mock keeps codes in memory): the admin's code for Sam, then sign out everywhere.
  await clickText(M.page, ".profile-admin a", "INVITES");
  await M.page.waitForFunction(() => location.pathname === "/admin/invites");
  await fill(M.page, '.adm-reset input[name="resetEmail"]', "sam@example.com");
  await clickText(M.page, ".adm-reset button", "MAKE RESET CODE");
  await M.page.waitForSelector(".reset-code");
  const code = await M.page.$eval(".reset-code", (el) => el.textContent.trim());
  await clickText(M.page, "a", "PROFILE");
  await M.page.waitForSelector(".acct-security");
  await clickText(M.page, ".acct-security button", "SIGN OUT EVERYWHERE");
  await clickText(M.page, ".acct-security .ra-confirm button", "SIGN OUT EVERYWHERE");
  await onSignIn(M.page);
  await M.page.waitForFunction((t) => document.querySelector(".auth-page .acct-done")?.textContent?.trim() === t, { timeout: T }, S.outEverywhere);
  await clickText(M.page, ".auth-page a", "Have a reset code?");
  await M.page.waitForSelector(".reset-page form");
  await resetWith(M.page, "sam@example.com", "AAAAA-AAAAA-AAAAA-AAAAA", "sam new password");
  await errorIs(M.page, ".reset-page", S.resetRefused, S.resetRefusedNext);
  await resetWith(M.page, "sam@example.com", code, "sam new password");
  await statusIs(M.page, ".reset-page", S.resetDone);
  await clickText(M.page, ".reset-page a", "SIGN IN");
  await M.page.waitForFunction(() => location.pathname === "/signin");
  await fill(M.page, 'input[type="email"]', "jason@example.com");
  await fill(M.page, 'input[type="password"]', "mock first password");
  await clickText(M.page, "button", "SIGN IN");
  await errorIs(M.page, ".auth-page", S.badLogin, S.badLoginNext); // mock mode: the API's words since 2026-12-05
  await fill(M.page, 'input[type="password"]', "mock second password");
  await clickText(M.page, "button", "SIGN IN");
  await inShell(M.page);
  log("mock mode: the same password refused, the change, a wrong current password, a code for Sam, SIGN OUT EVERYWHERE, /reset's refusal and the code, the changed password needed at sign-in");
  const errs = M.errors.filter((e) => !/401|400|404|429/.test(e));
  if (errs.length) throw new Error(`mock browser errors:\n${errs.join("\n")}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  if (process.env.ACCOUNT_ONLY !== "mock") await realFlow();
  if (process.env.ACCOUNT_ONLY !== "real") await mockFlow();
  console.log("ACCOUNT SECURITY PASS: CHANGE PASSWORD (refusals in words, the other browser signed out, the old password refused, the new one works), SIGN OUT EVERYWHERE (the shell browser and the /profile browser both ended), a site admin's reset code used once (its refusals, every session ended, a second use refused), five widths with 40 px controls, and mock mode");
} catch (e) {
  failed = true;
  console.error("ACCOUNT SECURITY FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
