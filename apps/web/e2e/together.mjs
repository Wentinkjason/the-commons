// S4 + S5 + S7 together, in a real browser against the REAL API (no mock, no Docker).
// WHY: the three slices were built on separate branches and each has its own browser check (dm-smoke.mjs,
// notifications.mjs). This one covers where they meet, on the merged build: an @mention inside a DM lights the
// other person's bell ("in a direct message"); a rename reaches the open DM's header, the message author, and the
// DIRECT row live with no reload; and at phone width the header (person + bell + members) and the rooms drawer
// (rooms + DIRECT) both fit on screen.
// SAFE BY CONSTRUCTION (a live room runs on 3000/5180): its own ports (free ones it picks, never a protected one), a throwaway PGlite dir (never apps/api/.data), vite in-process with configFile: false
// (vite.config.ts's proxy to :3000 is never loaded), and it stops only the processes it started (by pid).
// Run:   node apps/web/e2e/together.mjs        (needs Chrome at CHROME_PATH, default the standard Windows path)
// Output (a temp folder; with --mockups, docs/mockups): together-phone.png (B's DM at 390x844 after the rename), together-drawer.png (B's drawer).
// Works when: it prints "TOGETHER PASS". Stale when: UI labels/classes used below change, or the dev server's
// PORT/PGLITE_DIR env names change.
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

// Repair (2026-12-02, verifier): free ports picked at start, like the newer checks (it bound 3419/5419, which a second
// run or another program may hold); TOGETHER_API_PORT / TOGETHER_WEB_PORT still pin them. 3111, 5181, 5182 added to the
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
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-together-shots-")); // --mockups: refresh the committed copies
const CHROME = chromePath();
const T = 15_000;
const temps = [];
let apiProc;
let vite;
const log = (...a) => console.log(`[together ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function portFree(port) {
  try { await fetch(`http://127.0.0.1:${port}/`); return false; } catch { return true; }
}
async function waitFor(url, ms = 180_000) { // 180 s: a loaded machine took over 60 s to start the API (2026-12-02)
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await sleep(300);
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
  const dir = mkdtempSync(join(tmpdir(), `commons-together-${label}-`));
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

// Open the phone's rooms drawer by finding and clicking the ☰ in one page-side step, at most once a second (it toggles).
// Right after a cold load the shell re-renders the header, and a puppeteer handle found a moment earlier can be
// detached by click time (ship run 21, 2026-12-04: dm-smoke and this check, "Node is detached from document").
async function openRoomsDrawer(page) {
  await page.waitForSelector('button[aria-label="Open rooms"]');
  await page.waitForFunction(() => {
    if (document.querySelector(".app")?.classList.contains("drawer-rooms")) return true;
    const b = document.querySelector('button[aria-label="Open rooms"]');
    if (b && Date.now() - (window.__roomsClickAt || 0) > 1000) { window.__roomsClickAt = Date.now(); b.click(); }
    return false;
  }, { timeout: 30_000, polling: 100 });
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

/** Every element matching selector is fully inside the viewport horizontally, and the box doesn't scroll sideways. */
const fitsAcross = (page, selector) =>
  page.$$eval(selector, (els) => els.length > 0 && els.every((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.left >= -1 && r.right <= window.innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
  }));

async function main() {
  API_PORT = process.env.TOGETHER_API_PORT ? Number(process.env.TOGETHER_API_PORT) : await freePort();
  WEB_PORT = process.env.TOGETHER_WEB_PORT ? Number(process.env.TOGETHER_WEB_PORT) : await freePort();
  if (PROTECTED.has(API_PORT) || PROTECTED.has(WEB_PORT)) throw new Error("refusing a protected port");
  if (!(await portFree(API_PORT)) || !(await portFree(WEB_PORT))) throw new Error(`port ${API_PORT} or ${WEB_PORT} is busy`);
  const pgdir = mkdtempSync(join(tmpdir(), "commons-together-pglite-"));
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
    log("A and B share a room");

    // A opens the DM from the member panel; B's DIRECT row appears live.
    await textIn(A.page, ".memberpanel", "Blake");
    await clickText(A.page, ".member-menu-btn", "Blake");
    await clickText(A.page, ".member-menu-pop button", "MESSAGE");
    await A.page.waitForFunction((id) => /\/r\/[0-9a-f-]{36}$/.test(location.pathname) && !location.pathname.endsWith(id), {}, roomId);
    const dmId = A.page.url().split("/r/")[1];
    await textIn(B.page, ".dmlink", "Avery");
    await B.page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && f.roomIds.includes(id)), { timeout: T }, dmId);

    // B goes to phone width (fresh load: setViewport with isMobile reloads anyway) and opens the DM from the drawer.
    await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await gotoReady(B.page, `${base}/r/${roomId}`);
    await B.page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && f.roomIds.includes(id)), { timeout: T }, dmId);
    await openRoomsDrawer(B.page);
    await sleep(400); // the drawer slides in (.18s) before its links are clickable
    if (!(await fitsAcross(B.page, ".rail-left .dmlink"))) throw new Error("DIRECT rows don't fit the drawer at phone width");
    await clickText(B.page, ".dmlink", "Avery");
    await B.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, dmId);
    await textIn(B.page, ".dm-title-name", "Avery");
    await B.page.evaluate(() => { window.__noReload = true; });
    if (!(await fitsAcross(B.page, ".roomhead"))) throw new Error("DM header overflows at phone width");
    if (!(await fitsAcross(B.page, ".roomhead .nbell-btn"))) throw new Error("bell not on screen in the DM header at phone width");
    log("B at 390px: DIRECT rows fit the drawer; DM header (person + bell + members) fits");

    // A @mentions B inside the DM: B's bell lights live and says "in a direct message".
    const ping = `@Blake pins are done ${stamp}`;
    await A.page.waitForSelector(".compose textarea");
    await A.page.type(".compose textarea", ping);
    await A.page.keyboard.press("Escape"); // close @autocomplete if it opened
    await A.page.keyboard.press("Enter");
    await textIn(A.page, ".feed", `pins are done ${stamp}`);
    await B.page.waitForFunction(() => document.querySelector(".nbell-badge")?.textContent === "1", { timeout: T });
    await B.page.click(".nbell-btn");
    await textIn(B.page, ".nbell-item", "a direct message");
    await textIn(B.page, ".nbell-item", "Avery");
    await B.page.click('button[aria-label="Close notifications"]');
    log("mention in the DM -> B's bell 1, live, 'Avery mentioned you in a direct message'");

    // A renames (PATCH /me from A's own session); B's open DM follows with no reload.
    const ok = await A.page.evaluate(async () => {
      const r = await fetch("/api/v1/me", { method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json", "X-Commons": "1" }, body: JSON.stringify({ displayName: "Avery Two" }) });
      return r.ok;
    });
    if (!ok) throw new Error("PATCH /me failed");
    await textIn(B.page, ".dm-title-name", "Avery Two");
    await B.page.waitForFunction(() => [...document.querySelectorAll(".feed .msg .who")].some((w) => w.textContent === "Avery Two"), { timeout: T });
    await B.page.waitForFunction(() => [...document.querySelectorAll(".compose textarea")].some((t) => t.placeholder.includes("Avery Two")), { timeout: T })
      .catch(() => { throw new Error("composer label didn't follow the rename"); });
    if (await B.page.evaluate(() => [...document.querySelectorAll(".feed .msg .who")].some((w) => w.textContent === "Avery"))) {
      throw new Error("an old author name is still shown");
    }
    mkdirSync(outDir, { recursive: true });
    await B.page.screenshot({ path: join(outDir, "together-phone.png") });
    await openRoomsDrawer(B.page);
    await sleep(400);
    await textIn(B.page, ".dmlink", "Avery Two");
    if (!(await fitsAcross(B.page, ".rail-left .dmlink"))) throw new Error("DIRECT rows don't fit the drawer after the rename");
    await B.page.screenshot({ path: join(outDir, "together-drawer.png") });
    if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("B's page reloaded");
    log("rename -> B's DM header, message author, composer label and DIRECT row say 'Avery Two', no reload");

    const errs = [...A.errors.map((e) => `A ${e}`), ...B.errors.map((e) => `B ${e}`)].filter((e) => !/401 \(Unauthorized\)/.test(e));
    if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
    console.log(`TOGETHER PASS: DM mention lights the bell, rename follows into the DM header/author/composer/DIRECT row live, phone width fits. Screenshots in ${outDir}`);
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
  console.error("TOGETHER FAIL:", e instanceof Error ? e.stack : e);
} finally {
  await vite?.close().catch(() => undefined);
  if (apiProc?.pid && apiProc.exitCode === null) {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/pid", String(apiProc.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ }
    } else apiProc.kill("SIGTERM");
  }
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
