// What: browser check for the terms gate (2026-12-06, owner's decisions TG 37436/37438; docs/TERMS-AND-DELETE-SPEC.md)
// against the REAL API with the gate on (dev-server.ts TERMS_GATE=on, as production always is):
//   1. SIGN-UP: /signup shows YEAR YOU WERE BORN (a plain number box) and the box "I agree to the House Rules, Terms and
//      Privacy, and I'm 16 or older; if I'm under 18, a parent or guardian knows and agrees." linking /rules, /terms and /privacy, with "for people in the United States";
//      the page's own refusal for an unticked box; a birth year 15 years back is the API's plain refusal and nothing is
//      kept (that email can't sign in, and signs up later as a grown-up); 16 years back (16 by the year: the owner's age since TG 37491) with the box signs up.
//   2. THE PAGES: /rules, /terms and /privacy each open signed out with their heading and the DRAFT line on top.
//   3. EXISTING MEMBERS: two people made before the gate (the API started without it) meet the one-time box on sign-in;
//      AGREE without the tick is refused; ticked, they go on to the room shell, and a reload doesn't ask again.
//   4. 1440 and 390: no sideways scroll, the controls within the width and 40 px or taller (the checkbox's row).
//   Shots: terms-signup-{1440,390}.png, terms-gate-{1440,390}.png, terms-page-1440.png.
//   6. THE LAST SITE ADMIN (2026-12-23, d-20261222-191902): Pat is made the site's only admin while the API is stopped;
//      her DELETE FOR GOOD at 390 and again at 1440 shows TERMS_SENTENCES.lastSiteAdmin in the dialog, she stays
//      signed in, and the dialog fits. Shots delete-last-admin-{390,1440}.png.
// How: like account-security.mjs it binds NO fixed port (the API on a fresh temp PGLITE_DIR, `vite preview`), runs Chrome
// headless on throwaway profiles, and stops only what it started. The API is restarted once: without the gate (the two
// existing members), then with it.
// Run:   node apps/web/e2e/terms-and-delete.mjs              (needs Chrome: lib/chrome.mjs chromePath)
//        node apps/web/e2e/terms-and-delete.mjs --mockups    (also write docs/mockups/terms-*.png)
// Prints "TERMS AND DELETE PASS" or "TERMS AND DELETE FAIL: ...".
// Stale when: the labels change (YEAR YOU WERE BORN, CREATE ACCOUNT, AGREE AND GO ON, .terms-box, .terms-gate,
// .legal-draft), or the sentences in packages/shared terms.ts.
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
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-terms-shots-"));
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const PASSWORD = "terms-check-password";
const YEAR = new Date().getUTCFullYear();
const S = {
  box: "I agree to the House Rules, Terms and Privacy, and I'm 16 or older; if I'm under 18, a parent or guardian knows and agrees.",
  region: "The Commons is for people in the United States.",
  notAgreed: "Tick the box to agree to the House Rules, Terms and Privacy.",
  tooYoung: "Sorry, the Commons is only for people 16 and older.",
  draft: "DRAFT. This page is a draft the site's owner and a lawyer haven't finished. It says what the site does today.",
  // packages/shared terms.ts TERMS_SENTENCES.lastSiteAdmin, word for word (step 6).
  lastSiteAdmin: "You're the only site admin, so your account can't be deleted yet: nobody could run the site after you. Make someone else a site admin first (on the server: npm run make-admin -w apps/api -- <their email>), then delete your account. Nothing was deleted.",
};

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[terms ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-terms-${label}-`)); temps.push(d); return d; };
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

const errorIs = (page, scope, text) => page.waitForFunction((s, t) => {
  const box = document.querySelector(`${s} .form-error`);
  return !!box && box.textContent.trim().startsWith(t);
}, { timeout: T }, scope, text).catch(async (e) => {
  const got = await page.evaluate((s) => document.querySelector(`${s} .form-error`)?.textContent ?? "(no error box)", scope);
  throw new Error(`${scope}: expected "${text}", got "${got}" (${e.message})`);
});

async function inShell(page) {
  await page.waitForFunction(() => location.pathname === "/", { timeout: T });
  await loadScreenGone(page);
  await page.waitForSelector(".roomlist");
}

async function signIn(page, base, email) {
  await gotoReady(page, `${base}/signin`);
  await fill(page, 'input[type="email"]', email);
  await fill(page, 'input[type="password"]', PASSWORD);
  await clickText(page, "button", "SIGN IN");
}

/** The sign-up form, filled; `year` "" leaves the year empty, `birthday` "yes" or "no" (card #25), `tick` ticks the box. */
async function fillSignup(page, base, name, email, year, tick, birthday = "yes") {
  await gotoReady(page, `${base}/signup`);
  await page.waitForSelector('input[name="birthYear"]');
  await fill(page, 'input[autocomplete="nickname"]', name);
  await fill(page, 'input[type="email"]', email);
  await fill(page, 'input[type="password"]', PASSWORD);
  await fill(page, 'input[name="birthYear"]', year);
  await page.click(`input[name="hadBirthday"][value="${birthday}"]`);
  const ticked = await page.$eval('input[name="acceptTerms"]', (el) => el.checked);
  if (ticked !== tick) await page.click('input[name="acceptTerms"]');
}

/** Nothing wider than the window; each of `controls` within the width and 40 px or taller. */
async function fits(page, what, controls) {
  const r = await page.evaluate((list) => {
    const wide = document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth;
    const bad = [];
    for (const s of list) {
      const els = [...document.querySelectorAll(s)].filter((x) => x.getClientRects().length);
      if (!els.length) { bad.push(`${s}: none on the page`); continue; }
      for (const el of els) {
        const b = el.getBoundingClientRect();
        if (b.left < -0.5 || b.right > innerWidth + 0.5) bad.push(`${s} at [${b.left.toFixed(0)},${b.right.toFixed(0)}] outside 0..${innerWidth}`);
        if (b.height < 40 - 0.5) bad.push(`${s} is ${b.height.toFixed(1)} px tall`);
      }
    }
    return { wide, sw: document.documentElement.scrollWidth, w: innerWidth, bad };
  }, controls);
  if (r.wide) throw new Error(`${what}: wider than the screen (${r.sw} > ${r.w})`);
  if (r.bad.length) throw new Error(`${what}: ${r.bad.join("; ")}`);
}

async function apiSignup(apiPort, body) {
  const r = await fetch(`http://127.0.0.1:${apiPort}/api/v1/auth/signup`, {
    method: "POST", headers: { "content-type": "application/json", "x-commons": "1" }, body: JSON.stringify({ password: PASSWORD, ...body }),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

async function apiLoginStatus(apiPort, email) {
  const r = await fetch(`http://127.0.0.1:${apiPort}/api/v1/auth/login`, {
    method: "POST", headers: { "content-type": "application/json", "x-commons": "1" }, body: JSON.stringify({ email, password: PASSWORD }),
  });
  return r.status;
}

async function realFlow() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const store = tmp("pglite");
  const env = { PGLITE_DIR: store, PORT: String(apiPort), PUBLIC_ORIGIN: base, SIGNUP_MODE: "open" };
  const init = new PGlite(store);
  await migrate(drizzle(init), { migrationsFolder: join(apiDir, "drizzle") });
  await init.close();

  // Two members made before the gate: the API without TERMS_GATE.
  let api = startApi(env);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  const stamp = Date.now();
  const olive = `olive-${stamp}@example.com`;
  const pat = `pat-${stamp}@example.com`;
  for (const [email, displayName] of [[olive, "Olive"], [pat, "Pat"]]) {
    const r = await apiSignup(apiPort, { email, displayName });
    if (r.status !== 201) throw new Error(`${displayName}'s sign-up before the gate: ${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.termsNeeded || r.body.terms) throw new Error(`${displayName} before the gate already has terms: ${JSON.stringify(r.body)}`);
  }
  stopChild(api);
  await sleep(800);
  // Step 6's site admin: Pat, the only one, written while the API is stopped (PGlite has one writer), as make-admin does.
  const adminDb = new PGlite(store);
  await adminDb.query("update users set is_site_admin = true where email = $1", [pat]);
  await adminDb.close();
  api = startApi({ ...env, TERMS_GATE: "on" });
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  const mode = await (await fetch(`${base}/api/v1/auth/signup-mode`)).json();
  if (mode.terms !== true) throw new Error(`the API with TERMS_GATE=on doesn't say terms: ${JSON.stringify(mode)}`);
  log(`Olive and Pat made before the gate; API back up with TERMS_GATE=on (pid ${api.pid}) + preview :${webPort}`);

  // ---- 1. SIGN-UP
  const W = await browserAt("wide", { width: 1440, height: 900 });
  await gotoReady(W.page, `${base}/signup`);
  await W.page.waitForSelector(".terms-box");
  const box = await W.page.evaluate(() => {
    const el = document.querySelector(".terms-box");
    return {
      text: el.querySelector(".terms-check span").textContent.replace(/\s+/g, " ").trim(),
      region: el.querySelector(".terms-region").textContent.trim(),
      links: [...el.querySelectorAll("a")].map((a) => new URL(a.href).pathname),
      year: document.querySelector('input[name="birthYear"]').closest("label").textContent.trim(),
      hint: document.querySelector('input[name="birthYear"]').closest("label").querySelector("small")?.textContent ?? "",
    };
  });
  if (box.text !== S.box) throw new Error(`the box reads "${box.text}"`);
  if (box.region !== S.region) throw new Error(`the region line reads "${box.region}"`);
  if (box.links.join(",") !== "/rules,/terms,/privacy") throw new Error(`the box links ${box.links.join(",")}`);
  const q = await W.page.$eval(".birthday-field legend", (el) => el.textContent.trim());
  if (q !== "HAVE YOU HAD YOUR BIRTHDAY YET THIS YEAR?") throw new Error(`the birthday question reads "${q}"`);
  if (!box.year.startsWith("YEAR YOU WERE BORN") || /16|18|age|old/i.test(box.hint)) throw new Error(`the year field: "${box.year}" / hint "${box.hint}"`);
  log(`sign-up shows YEAR YOU WERE BORN (no hint) and "${S.box}" linking ${box.links.join(", ")}, "${S.region}"`);

  const kid = `kid-${stamp}@example.com`;
  await fillSignup(W.page, base, "Kid Kay", kid, "1990", false);
  await clickText(W.page, "button", "CREATE ACCOUNT");
  await errorIs(W.page, ".auth-page", S.notAgreed);
  // Card #25 point 2: born 16 years back with no birthday yet this year is 15, and refused.
  await fillSignup(W.page, base, "Kid Kay", kid, String(YEAR - 16), true, "no");
  await clickText(W.page, "button", "CREATE ACCOUNT");
  await errorIs(W.page, ".auth-page", S.tooYoung);
  if (new URL(W.page.url()).pathname !== "/signup") throw new Error(`the refused sign-up left /signup: ${W.page.url()}`);
  if ((await apiLoginStatus(apiPort, kid)) !== 401) throw new Error("the under-16 sign-up left an account behind");
  await W.page.screenshot({ path: join(outDir, "terms-signup-refused-1440.png") });
  log(`an unticked box is the page's refusal; born ${YEAR - 16}, no birthday yet: "${S.tooYoung}", still on /signup, and that email has no account`);

  await fillSignup(W.page, base, "Grown Gil", `gil-${stamp}@example.com`, String(YEAR - 16), true);
  await W.page.screenshot({ path: join(outDir, "terms-signup-1440.png") });
  await fits(W.page, "sign-up at 1440", ['input[name="birthYear"]', ".birthday-choice", ".terms-check"]);
  await clickText(W.page, "button", "CREATE ACCOUNT");
  await inShell(W.page);
  const me = await W.page.evaluate(async () => (await fetch("/api/v1/me")).json());
  if (me.terms?.version == null || me.termsNeeded) throw new Error(`Gil's Me after sign-up: ${JSON.stringify(me)}`);
  log(`born ${YEAR - 16} with the box: signed up, Me.terms ${me.terms.version} at ${me.terms.acceptedAt}`);
  // The kid's email is free: nothing was kept, so a grown-up can use it.
  const later = await apiSignup(apiPort, { email: kid, displayName: "Kay Grown", birthYear: YEAR - 30, hadBirthday: true, acceptTerms: me.terms.version });
  if (later.status !== 201) throw new Error(`the refused email couldn't sign up later: ${later.status}`);

  // ---- 2. THE PAGES, signed out
  const P = await browserAt("pages", { width: 1440, height: 900 });
  for (const [path, title] of [["/rules", "House Rules"], ["/terms", "Terms"], ["/privacy", "Privacy"]]) {
    await gotoReady(P.page, `${base}${path}`);
    await P.page.waitForSelector(".legal-draft");
    const got = await P.page.evaluate(() => ({ draft: document.querySelector(".legal-draft").textContent.trim(), h1: document.querySelector(".legal-text h1")?.textContent.trim() }));
    if (got.draft !== S.draft) throw new Error(`${path}: the DRAFT line reads "${got.draft}"`);
    if (got.h1 !== title) throw new Error(`${path}: heading "${got.h1}"`);
    if (path === "/terms") await P.page.screenshot({ path: join(outDir, "terms-page-1440.png") });
  }
  log("/rules, /terms and /privacy open signed out, each with its heading and the DRAFT line");

  // ---- 3. EXISTING MEMBERS
  const O = await browserAt("olive", { width: 1440, height: 900 });
  await signIn(O.page, base, olive);
  await O.page.waitForSelector(".terms-gate");
  await loadScreenGone(O.page); // the load screen after sign-in leaves for the box (TermsGate: bootGate.dataReady)
  await O.page.screenshot({ path: join(outDir, "terms-gate-1440.png") });
  await fits(O.page, "the one-time box at 1440", [".terms-check"]);
  await clickText(O.page, ".terms-gate button", "AGREE AND GO ON");
  await errorIs(O.page, ".terms-gate", S.notAgreed);
  await O.page.click('.terms-gate input[name="acceptTerms"]');
  await clickText(O.page, ".terms-gate button", "AGREE AND GO ON");
  await inShell(O.page);
  await O.page.reload();
  await loadScreenGone(O.page);
  await O.page.waitForSelector(".roomlist");
  if (await O.page.$(".terms-gate")) throw new Error("Olive met the box again after agreeing");
  log("Olive (made before the gate) met the one-time box at sign-in; unticked was refused; ticked, she went on, and a reload didn't ask again");

  // ---- 4. 390
  const N = await browserAt("narrow", { width: 390, height: 844 });
  await fillSignup(N.page, base, "Narrow Nell", `nell-${stamp}@example.com`, String(YEAR - 40), true);
  await N.page.screenshot({ path: join(outDir, "terms-signup-390.png"), fullPage: true });
  await fits(N.page, "sign-up at 390", ['input[name="birthYear"]', ".birthday-choice", ".terms-check"]);
  const Q = await browserAt("pat-phone", { width: 390, height: 844 });
  await signIn(Q.page, base, pat);
  await Q.page.waitForSelector(".terms-gate");
  await loadScreenGone(Q.page);
  await Q.page.screenshot({ path: join(outDir, "terms-gate-390.png") });
  await fits(Q.page, "the one-time box at 390", [".terms-check"]);
  await Q.page.click('.terms-gate input[name="acceptTerms"]');
  await clickText(Q.page, ".terms-gate button", "AGREE AND GO ON");
  await inShell(Q.page);
  log("390: the sign-up box and Pat's one-time box fit, controls 40 px or taller");

  for (const b of [W, P, O, N, Q]) {
    const errs = b.errors.filter((e) => !/ 4\d\d /.test(e));
    if (errs.length) throw new Error(`${b.label} browser errors:\n${errs.join("\n")}`);
  }
  // ---- 5. DELETE MY ACCOUNT, end to end: Gil (signed in at 1440) owns a room Olive is in, wrote in it, has an agent.
  const call = (page, method, url, body) => page.evaluate(async (m, u, b) => {
    const r = await fetch(`/api/v1/${u}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, method, url, body);
  const room = await call(W.page, "POST", "rooms", { name: "gil's workshop", visibility: "private" });
  if (room.status !== 201) throw new Error(`Gil's room: ${room.status}`);
  const inv = await call(W.page, "POST", `rooms/${room.body.id}/invites`, {});
  if ((await call(O.page, "POST", `invites/${inv.body.code}/accept`)).status !== 200) throw new Error("Olive couldn't join Gil's room");
  const SECRET = `gil's secret plan ${stamp}`;
  if ((await call(W.page, "POST", `rooms/${room.body.id}/messages`, { body: SECRET })).status !== 201) throw new Error("Gil's message");
  const bot = await call(W.page, "POST", "agents", { name: `Gil Bot ${stamp % 10000}` });
  if (bot.status !== 201) throw new Error(`Gil's agent: ${bot.status}`);
  const gilEmail = `gil-${stamp}@example.com`;

  await gotoReady(W.page, `${base}/profile`);
  await W.page.waitForSelector(".acct-delete");
  await clickText(W.page, ".acct-delete button", "DELETE MY ACCOUNT");
  await W.page.waitForSelector('.delete-dialog[role="dialog"]');
  const lines = await W.page.$$eval(".delete-lines li", (els) => els.map((e) => e.textContent.trim()));
  if (!lines.includes("This can't be undone, not even by a site admin.")) throw new Error(`the dialog's lines: ${lines.join(" | ")}`);
  // Card #25 point 5: the exclusions, plainly.
  const notErased = lines.find((l) => l.startsWith("Not erased:")) ?? "";
  for (const w of ["card comments", "docs", "Library notes and reviews", "reactions", "game moves"]) {
    if (!notErased.includes(w)) throw new Error(`the dialog's exclusions don't name ${w}: "${notErased}"`);
  }
  if (!(await W.page.$eval(".delete-dialog .btn-danger", (b) => b.disabled))) throw new Error("DELETE FOR GOOD works before DELETE is typed");
  await W.page.type('input[name="deleteConfirm"]', "delete");
  await W.page.keyboard.press("Enter");
  await errorIs(W.page, ".delete-dialog", "Type DELETE in capitals to delete your account.");
  await fill(W.page, 'input[name="deleteConfirm"]', "DELETE");
  await W.page.screenshot({ path: join(outDir, "delete-dialog-1440.png") });
  await fits(W.page, "the delete dialog at 1440", ['input[name="deleteConfirm"]', ".delete-dialog .btn"]);
  await clickText(W.page, ".delete-dialog button", "DELETE FOR GOOD");
  await W.page.waitForFunction(() => location.pathname === "/signin" && location.search.includes("out=deleted"), { timeout: T });
  await W.page.waitForFunction(() => document.querySelector(".auth-page .acct-done")?.textContent?.trim() === "Your account is deleted. Thank you for being here.", { timeout: T });
  if ((await apiLoginStatus(apiPort, gilEmail)) !== 401) throw new Error("Gil can still sign in after deleting");
  const keyNow = await fetch(`http://127.0.0.1:${apiPort}/api/v1/agents/me`, { headers: { authorization: `Bearer ${bot.body.key}` } });
  if (keyNow.status !== 401) throw new Error(`Gil's agent key after the delete: ${keyNow.status}`);
  const members = await call(O.page, "GET", `rooms/${room.body.id}/members`);
  const ownerRow = (members.body?.members ?? members.body ?? []).find((m) => m.role === "owner");
  const oliveMe = await call(O.page, "GET", "me");
  if (ownerRow?.id !== oliveMe.body.id) throw new Error(`Gil's room's owner after the delete: ${JSON.stringify(ownerRow)}`);
  const feed = await call(O.page, "GET", `rooms/${room.body.id}/messages`);
  if (JSON.stringify(feed.body).includes(SECRET)) throw new Error("Gil's words are still readable in the room");
  log("Gil deleted his account from /profile: a lowercase word refused, DELETE typed, signed out to \"Your account is deleted.\"; he can't sign in, his agent's key is dead, Olive owns his room, his words are gone from it");

  // 390: the dialog fits a phone (Nell signs up, opens it, keeps her account).
  await clickText(N.page, "button", "CREATE ACCOUNT");
  await inShell(N.page);
  await gotoReady(N.page, `${base}/profile`);
  await N.page.waitForSelector(".acct-delete");
  await clickText(N.page, ".acct-delete button", "DELETE MY ACCOUNT");
  await N.page.waitForSelector('.delete-dialog[role="dialog"]');
  await N.page.type('input[name="deleteConfirm"]', "DELETE");
  await N.page.screenshot({ path: join(outDir, "delete-dialog-390.png") });
  await fits(N.page, "the delete dialog at 390", ['input[name="deleteConfirm"]', ".delete-dialog .btn"]);
  await clickText(N.page, ".delete-dialog button", "KEEP MY ACCOUNT");
  if (await N.page.$(".delete-dialog")) throw new Error("KEEP MY ACCOUNT didn't close the dialog");
  if ((await call(N.page, "GET", "me")).status !== 200) throw new Error("Nell was signed out by KEEP MY ACCOUNT");
  log("390: the delete dialog fits; KEEP MY ACCOUNT closes it and Nell is still here");

  // ---- 6. THE LAST SITE ADMIN: Pat (the only admin) is refused in words at 390 and 1440 and stays.
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    await Q.page.setViewport({ width, height });
    await gotoReady(Q.page, `${base}/profile`);
    await Q.page.waitForSelector(".acct-delete");
    await clickText(Q.page, ".acct-delete button", "DELETE MY ACCOUNT");
    await Q.page.waitForSelector('.delete-dialog[role="dialog"]');
    await Q.page.type('input[name="deleteConfirm"]', "DELETE");
    await clickText(Q.page, ".delete-dialog button", "DELETE FOR GOOD");
    await errorIs(Q.page, ".delete-dialog", S.lastSiteAdmin);
    // The sentence is where the person is looking: wholly on screen right after the tap, with no scrolling of ours.
    const seen = await Q.page.$eval(".delete-dialog .form-error", (el) => {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: innerHeight };
    });
    if (seen.top < 0 || seen.bottom > seen.height) throw new Error(`the last admin's refusal is off screen at ${width}: ${JSON.stringify(seen)}`);
    await Q.page.screenshot({ path: join(outDir, `delete-last-admin-${width}.png`) });
    await fits(Q.page, `the last admin's refusal at ${width}`, ['input[name="deleteConfirm"]', ".delete-dialog .btn"]);
    if ((await call(Q.page, "GET", "me")).status !== 200) throw new Error(`the last admin was signed out at ${width}`);
    await clickText(Q.page, ".delete-dialog button", "KEEP MY ACCOUNT");
  }
  if ((await apiLoginStatus(apiPort, pat)) !== 200) throw new Error("the last admin can't sign in after the refusal");
  log("Pat, the only site admin: DELETE FOR GOOD shows the make-admin sentence at 390 and 1440, she stays signed in");
  for (const b of [W, O, N, Q]) {
    const errs = b.errors.filter((e) => !/ 4\d\d /.test(e));
    if (errs.length) throw new Error(`${b.label} browser errors:\n${errs.join("\n")}`);
  }
  return { base, apiPort, api };
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  await realFlow();
  console.log("TERMS AND DELETE PASS: the sign-up box (year, box, links, US line), under 16 refused with nothing kept, 16 accepted with the terms on record, the three DRAFT pages, the existing member's one-time box (refused unticked, agreed once), DELETE MY ACCOUNT end to end (refused word, signed out, no sign-in, agent key dead, room handed on, words gone), 1440 and 390");
} catch (e) {
  failed = true;
  console.error("TERMS AND DELETE FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
