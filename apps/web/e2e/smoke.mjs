// End-to-end smoke: two people chat live in a real browser against the REAL API (no mock, no Docker).
// WHY: PHASE1-SPEC "done" means used in a browser, not just API tests green; this is the scripted version of
// "two people sign up and chat in a room": A signs up, creates a room, makes an invite; B signs up through the
// invite link and joins; A sees B join live; B sees A typing and A's message live (no reload); B reacts; A sees it.
//
// Run:   npm run smoke -w apps/web          (spawns its own API + vite, fresh PGlite in a temp dir, stops both)
//        SMOKE_BASE=http://127.0.0.1:5180 npm run smoke -w apps/web   (use servers you already started)
// Needs: Chrome at CHROME_PATH (or where lib/chrome.mjs chromePath finds it on this OS), puppeteer-core.
// Each user gets a THROWAWAY Chrome profile (--user-data-dir in a temp folder): never point this at a real profile.
// Output (a temp folder; with --mockups, docs/mockups): live-a.png, live-b.png (A's and B's views at the end).
// Works when: it prints "SMOKE PASS". Stale when: the UI's labels change (selectors below are by visible text/aria).
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, reloadReady, signedIn } from "./lib/load-screen.mjs";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-smoke-shots-")); // --mockups: refresh the committed copies
const CHROME = chromePath();
const API_PORT = 3000;
const WEB_PORT = 5180;
const T = 15_000;

const started = []; // child processes this script owns, stopped in finally
const temps = [];
const log = (...a) => console.log(`[smoke ${new Date().toISOString().slice(11, 19)}]`, ...a);

function stop(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    try { execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* already gone */ }
  } else child.kill("SIGTERM");
}

function startProc(name, args, cwd, env = {}) {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`${name} exited ${code}\n${out.slice(-2000)}`); });
  started.push(child);
  log(`started ${name} pid ${child.pid}`);
  return child;
}

async function waitFor(url, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function portFree(port) {
  try { await fetch(`http://127.0.0.1:${port}/`); return false; } catch { return true; }
}

// Records every websocket frame the page receives, so the script can wait for the server's
// {op:"subscribed"} ack instead of sleeping.
const WS_TAP = () => {
  window.__ws = [];
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (m) => { try { window.__ws.push(JSON.parse(m.data)); } catch { /* ignore */ } });
    }
  };
};

async function newUser(label) {
  const dir = mkdtempSync(join(tmpdir(), `commons-smoke-${label}-`));
  temps.push(dir);
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: dir, // throwaway profile; never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
    defaultViewport: { width: 1280, height: 800 },
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.request().method()} ${r.url()}`); });
  await page.evaluateOnNewDocument(WS_TAP);
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(t)),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, base, name, email) {
  await loadScreenGone(page); // a cold load of /signup shows the load screen until the session check answers
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "smoke-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page); // off /signup, then the load screen gone (its clicks would land on the picture)
}

const feedHas = (page, text) =>
  page.waitForFunction((t) => document.querySelector(".feed")?.textContent?.includes(t), { timeout: T }, text);

async function main() {
  let base = process.env.SMOKE_BASE;
  if (!base) {
    if (!(await portFree(API_PORT)) || !(await portFree(WEB_PORT))) {
      throw new Error(`port ${API_PORT} or ${WEB_PORT} is busy; stop that server or set SMOKE_BASE to use it`);
    }
    const pgdir = mkdtempSync(join(tmpdir(), "commons-smoke-pglite-"));
    temps.push(pgdir);
    startProc("api", ["--import", "tsx", "src/dev-server.ts"], apiDir, { PGLITE_DIR: pgdir, PORT: String(API_PORT) });
    startProc("vite", [join(repo, "node_modules", "vite", "bin", "vite.js"), "--mode", "real", "--port", String(WEB_PORT), "--strictPort", "--host", "127.0.0.1"], webDir);
    base = `http://127.0.0.1:${WEB_PORT}`;
    await waitFor(`http://127.0.0.1:${API_PORT}/api/v1/health`);
    await waitFor(`${base}/api/v1/health`); // through the vite proxy
    log("api + vite up");
  }

  const stamp = Date.now();
  const A = await newUser("a");
  const B = await newUser("b");
  try {
    // A: sign up, create a room, make an invite.
    await gotoReady(A.page, `${base}/signup`);
    await signup(A.page, base, "Avery", `avery-${stamp}@example.test`);
    await clickText(A.page, "button", "+ NEW ROOM");
    await A.page.type('input[aria-label="Room name"]', "porch");
    await clickText(A.page, "button", "CREATE");
    await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
    const roomId = A.page.url().split("/r/")[1];
    log(`A created room ${roomId}`);
    if (A.page.url().includes("MOCK") || (await A.page.$(".mock-tag"))) throw new Error("web app is on the MOCK api");
    await clickText(A.page, "button", "+ INVITE");
    await clickText(A.page, "button", "MAKE LINK"); // M1 (2026-12-05): the popover says the 7 day / 25 use defaults first
    await A.page.waitForSelector(".invite-link");
    const link = await A.page.$eval(".invite-link", (el) => el.value);
    if (!/\/invite\/[\w-]{12}$/.test(link)) throw new Error(`bad invite link ${link}`);
    log(`A made invite ${link}`);
    await A.page.click('button[aria-label="Close"]');

    // B: open the invite link signed out -> the invite page itself -> make an account (keeps ?next) -> join.
    await gotoReady(B.page, link.replace(/^https?:\/\/[^/]+/, base));
    await clickText(B.page, "a", "MAKE AN ACCOUNT"); // run 3 (UX 31): the invite page itself offers it, signed out
    await signup(B.page, base, "Blake", `blake-${stamp}@example.test`);
    await B.page.waitForFunction(() => location.pathname.startsWith("/invite/"));
    await clickText(B.page, "button", "JOIN ROOM");
    await B.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, roomId);
    log("B joined via invite");

    // A sees B join live: member panel + the joined dialog in the feed.
    await A.page.waitForFunction(() => document.querySelector(".memberpanel")?.textContent?.includes("Blake"), { timeout: T });
    await feedHas(A.page, "BLAKE JOINED THE ROOM");
    log("A saw Blake join live (member panel + feed)");

    // B must be subscribed before A talks (wait for the server's ack, not a sleep).
    await B.page.waitForFunction(
      (id) => window.__ws.some((f) => f.op === "subscribed" && f.roomIds.includes(id)), { timeout: T }, roomId,
    );
    await B.page.evaluate(() => { window.__noReload = true; });

    // A types (B sees the typing line), then sends.
    const msg = `hello from avery ${stamp}`;
    const box = `textarea[aria-label="Message #porch"]`;
    await A.page.waitForSelector(box);
    await A.page.type(box, msg);
    await B.page.waitForFunction(() => document.querySelector(".typing")?.textContent?.includes("Avery is typing"), { timeout: T });
    log("B saw 'Avery is typing…'");
    await A.page.keyboard.press("Enter");
    await feedHas(B.page, msg);
    if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("B's page reloaded");
    log("B saw A's message live, no reload");

    // B replies and reacts 👍 to A's message.
    await B.page.type(`textarea[aria-label="Message #porch"]`, "hi avery, got it");
    await B.page.keyboard.press("Enter");
    await feedHas(A.page, "hi avery, got it");
    log("A saw B's reply live");
    const target = await B.page.waitForFunction(
      (t) => [...document.querySelectorAll("article.msg")].find((a) => a.textContent.includes(t)), { timeout: T }, msg,
    );
    await target.asElement().hover();
    const reactBtn = await target.asElement().$('button[aria-label="React"]');
    await reactBtn.click();
    await clickText(B.page, ".picker button", "👍");
    await B.page.waitForFunction(() => [...document.querySelectorAll(".react.mine")].some((b) => b.textContent.includes("👍 1")), { timeout: T });
    await A.page.waitForFunction(
      () => [...document.querySelectorAll(".react")].some((b) => b.textContent.includes("👍 1") && !b.classList.contains("mine")),
      { timeout: T },
    );
    log("A saw B's 👍 live");

    // Screenshots of both views.
    mkdirSync(outDir, { recursive: true });
    await A.page.mouse.move(5, 5);
    await B.page.mouse.move(5, 5);
    await new Promise((r) => setTimeout(r, 300));
    await A.page.screenshot({ path: join(outDir, "live-a.png") });
    await B.page.screenshot({ path: join(outDir, "live-b.png") });
    log(`screenshots: ${join(outDir, "live-a.png")} , ${join(outDir, "live-b.png")}`);

    const errs = [...A.errors.map((e) => `A ${e}`), ...B.errors.map((e) => `B ${e}`)]
      // A signed-out first load probes GET /me and gets 401 by design.
      .filter((e) => !/401 \(Unauthorized\)/.test(e));
    if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
    console.log("SMOKE PASS: signup x2, room, invite, join, live join, typing, live message, live reply, live reaction");
  } finally {
    await A.browser.close().catch(() => undefined);
    await B.browser.close().catch(() => undefined);
  }
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error("SMOKE FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const c of started) { c.stopping = true; stop(c); log(`stopped pid ${c.pid}`); }
  await new Promise((r) => setTimeout(r, 500));
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
