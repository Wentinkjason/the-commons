// S4 end-to-end: two people open a DM in a real browser against the REAL API (no mock, no Docker).
// WHY: PHASE1-SPEC "done" means used in a browser, and the DM's live path (the other person's screen learning about a
// brand-new DM without a reload) only exists end to end: API member.joined -> hub auto-subscribe -> web list reload.
// Steps: A and B share a room (signup, room, invite, join); A picks Blake in the member panel -> MESSAGE -> lands in
// the DM (header shows the person, no + INVITE); B's DIRECT list shows Avery with no reload; A writes; B's DM row
// gets an unread badge live; B at PHONE width opens the rooms drawer, opens the DM, reads it; A's MESSAGE again
// reopens the same DM.
//
// SAFE BY CONSTRUCTION (a live room runs on 3000/5180): its own ports (free ones it picks, never a protected one), its own throwaway PGlite dir (PGLITE_DIR, never apps/api/.data), vite started
// in-process with configFile: false so vite.config.ts's proxy to :3000 is never loaded, and it stops only the
// processes it started (by pid). Throwaway Chrome profiles in temp folders.
// Run:   node apps/web/e2e/dm-smoke.mjs        (needs Chrome at CHROME_PATH, default the standard Windows path)
// Output (a temp folder; with --mockups, docs/mockups): dm-a.png (A in the DM, desktop), dm-b-phone.png (B in the DM at 390x844).
// Works when: it prints "DM SMOKE PASS". Stale when: UI labels change (selectors use classes/text below) or the
// dev server's PORT/PGLITE_DIR env names change.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

// Repair (2026-12-02, verifier): free ports picked at start, like the newer checks (it bound 3417/5417, which a second
// run or another program may hold); DM_SMOKE_API_PORT / DM_SMOKE_WEB_PORT still pin them. 3111, 5181, 5182 added to the
// protected list (other things on this machine own them).
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
let API_PORT;
let WEB_PORT;
function freePort() {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => (PROTECTED.has(port) ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-dm-smoke-shots-")); // --mockups: refresh the committed copies
const CHROME = chromePath();
const T = 15_000;
const temps = [];
let apiProc;
let vite;
const log = (...a) => console.log(`[dm-smoke ${new Date().toISOString().slice(11, 19)}]`, ...a);

async function portFree(port) {
  try { await fetch(`http://127.0.0.1:${port}/`); return false; } catch { return true; }
}
async function waitFor(url, ms = 180_000) { // 180 s: a loaded machine took over 60 s to start the API (2026-12-02)
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timed out waiting for ${url}`);
}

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
  const dir = mkdtempSync(join(tmpdir(), `commons-dmsmoke-${label}-`));
  temps.push(dir);
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: dir,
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
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(t) && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}
async function signup(page, name, email) {
  await loadScreenGone(page); // a cold load of /signup shows the load screen until the session check answers
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "smoke-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page); // off /signup, then the load screen gone (its clicks would land on the picture)
}
const textIn = (page, selector, text) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout: T }, selector, text);

async function main() {
  API_PORT = process.env.DM_SMOKE_API_PORT ? Number(process.env.DM_SMOKE_API_PORT) : await freePort();
  WEB_PORT = process.env.DM_SMOKE_WEB_PORT ? Number(process.env.DM_SMOKE_WEB_PORT) : await freePort();
  if (PROTECTED.has(API_PORT) || PROTECTED.has(WEB_PORT)) throw new Error("refusing a protected port");
  if (!(await portFree(API_PORT)) || !(await portFree(WEB_PORT))) throw new Error(`port ${API_PORT} or ${WEB_PORT} is busy`);
  const pgdir = mkdtempSync(join(tmpdir(), "commons-dmsmoke-pglite-"));
  temps.push(pgdir);
  apiProc = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: pgdir, PORT: String(API_PORT), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  let apiOut = "";
  apiProc.stdout.on("data", (d) => { apiOut += d; });
  apiProc.stderr.on("data", (d) => { apiOut += d; });
  vite = await createServer({
    configFile: false,
    root: webDir,
    mode: "real", // loads .env.real -> VITE_MOCK=0
    plugins: [react()],
    logLevel: "warn",
    server: {
      port: WEB_PORT, strictPort: true, host: "127.0.0.1",
      proxy: { "/api": `http://127.0.0.1:${API_PORT}`, "/ws": { target: `ws://127.0.0.1:${API_PORT}`, ws: true } },
    },
  });
  await vite.listen();
  const base = `http://127.0.0.1:${WEB_PORT}`;
  try {
    await waitFor(`http://127.0.0.1:${API_PORT}/api/v1/health`);
  } catch (e) {
    throw new Error(`${e.message}\n${apiOut.slice(-2000)}`);
  }
  await waitFor(`${base}/api/v1/health`);
  log(`api :${API_PORT} + vite :${WEB_PORT} up`);

  const stamp = Date.now();
  const A = await newUser("a");
  const B = await newUser("b");
  try {
    // A and B share a room.
    await gotoReady(A.page, `${base}/signup`);
    await signup(A.page, "Avery", `avery-${stamp}@example.test`);
    await clickText(A.page, "button", "+ NEW ROOM");
    await A.page.type('input[aria-label="Room name"]', "porch");
    await clickText(A.page, "button", "CREATE");
    await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
    const roomId = A.page.url().split("/r/")[1];
    if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
    await clickText(A.page, "button", "+ INVITE");
    await clickText(A.page, "button", "MAKE LINK"); // M1 (2026-12-05): the popover says the 7 day / 25 use defaults first
    await A.page.waitForSelector(".invite-link");
    const link = await A.page.$eval(".invite-link", (el) => el.value);
    await A.page.click('button[aria-label="Close"]');
    await gotoReady(B.page, link.replace(/^https?:\/\/[^/]+/, base));
    await clickText(B.page, "a", "MAKE AN ACCOUNT"); // run 3 (UX 31): the invite page itself offers it, signed out
    await signup(B.page, "Blake", `blake-${stamp}@example.test`);
    await B.page.waitForFunction(() => location.pathname.startsWith("/invite/"));
    await clickText(B.page, "button", "JOIN ROOM");
    await B.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, roomId);
    await B.page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && f.roomIds.includes(id)), { timeout: T }, roomId);
    await B.page.evaluate(() => { window.__noReload = true; });
    log("A and B share a room");

    // A: member panel -> Blake -> MESSAGE -> the DM.
    await textIn(A.page, ".memberpanel", "Blake");
    if (await A.page.$$eval(".member-menu-btn", (bs) => bs.some((b) => b.textContent === "Avery"))) throw new Error("MESSAGE offered on myself");
    await clickText(A.page, ".member-menu-btn", "Blake");
    await clickText(A.page, ".member-menu-pop button", "MESSAGE");
    await A.page.waitForFunction((id) => /\/r\/[0-9a-f-]{36}$/.test(location.pathname) && !location.pathname.endsWith(id), {}, roomId);
    const dmId = A.page.url().split("/r/")[1];
    await textIn(A.page, ".dm-title-name", "Blake");
    if (await A.page.$(".invite-btn")) throw new Error("+ INVITE shown in a DM");
    await textIn(A.page, ".dmlink", "Blake");
    log(`A opened DM ${dmId}: header shows Blake, no + INVITE, DIRECT lists Blake`);

    // B learns about the DM live (no reload): the hub subscribed B's socket on member.joined, the list reloaded.
    await textIn(B.page, ".dmlink", "Avery");
    log("B's DIRECT list shows Avery live");
    await B.page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && f.roomIds.includes(id)), { timeout: T }, dmId);

    // A writes; B's DM row gets an unread badge live.
    const msg = `just us ${stamp}`;
    await A.page.waitForSelector(".compose textarea");
    await A.page.type(".compose textarea", msg);
    await A.page.keyboard.press("Enter");
    await textIn(A.page, ".feed", msg);
    await B.page.waitForFunction(() => [...document.querySelectorAll(".dmlink")].some((l) => l.textContent.includes("Avery") && l.querySelector(".badge")?.textContent === "1"), { timeout: T });
    if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("B's page reloaded");
    log("B's DM row shows 1 unread, live, no reload");

    // B at phone width: rooms drawer -> the DM -> reads it; header shows Avery.
    await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await loadScreenGone(B.page); // isMobile reloads the page: a cold load, so the load screen shows first
    // Find and click in one page-side step: right after the cold load the shell re-renders the
    // header, and a puppeteer handle found a moment earlier can be detached by click time (ship run 21).
    await B.page.waitForSelector('button[aria-label="Open rooms"]');
    await B.page.waitForFunction(() => {
      if (document.querySelector(".app")?.classList.contains("drawer-rooms")) return true;
      const b = document.querySelector('button[aria-label="Open rooms"]');
      // The button toggles: click at most once a second so a re-click can't close a drawer still opening.
      if (b && Date.now() - (window.__roomsClickAt || 0) > 1000) { window.__roomsClickAt = Date.now(); b.click(); }
      return false;
    }, { timeout: T, polling: 100 });
    await new Promise((r) => setTimeout(r, 400)); // the drawer slides in (.18s transform) before its links are clickable
    await clickText(B.page, ".dmlink", "Avery");
    await B.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, dmId);
    await textIn(B.page, ".feed", msg);
    await textIn(B.page, ".dm-title-name", "Avery");
    const headerFits = await B.page.$eval(".roomhead", (h) => h.scrollWidth <= h.clientWidth + 1);
    if (!headerFits) throw new Error("DM header overflows at phone width");
    log("B (390px) opened the DM from the drawer and read it");

    // B replies; A sees it live.
    await B.page.type(".compose textarea", "got it");
    // Test crew run 3 (UX 10): on a touch phone return makes a new line; SEND sends.
    await B.page.tap(".compose .send");
    await textIn(A.page, ".feed", "got it");
    log("A saw B's reply live");

    mkdirSync(outDir, { recursive: true });
    await B.page.screenshot({ path: join(outDir, "dm-b-phone.png") });
    await A.page.screenshot({ path: join(outDir, "dm-a.png") });

    // MESSAGE again from the shared room reopens the same DM.
    await gotoReady(A.page, `${base}/r/${roomId}`);
    await textIn(A.page, ".memberpanel", "Blake");
    await clickText(A.page, ".member-menu-btn", "Blake");
    await clickText(A.page, ".member-menu-pop button", "MESSAGE");
    await A.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, dmId);
    log("MESSAGE again -> the same DM");

    const errs = [...A.errors.map((e) => `A ${e}`), ...B.errors.map((e) => `B ${e}`)].filter((e) => !/401 \(Unauthorized\)/.test(e));
    if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
    console.log(`DM SMOKE PASS: member MESSAGE -> DM, header + no invite, live DIRECT row + unread for the other person, phone drawer, reply, reopen same DM. Screenshots in ${outDir}`);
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
  console.error("DM SMOKE FAIL:", e instanceof Error ? e.stack : e);
} finally {
  await vite?.close().catch(() => undefined);
  if (apiProc?.pid && apiProc.exitCode === null) {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/pid", String(apiProc.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ }
    } else apiProc.kill("SIGTERM");
  }
  await new Promise((r) => setTimeout(r, 500));
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
