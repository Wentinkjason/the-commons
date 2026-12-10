// What: browser check for PHASE3-SPEC B2b, boards in the browser, against the REAL API, plus mock mode. Two people share
// a room; both switch to BOARD (the CHAT | BOARD switch in the room header); the first makes a board (+ NEW KANBAN BOARD), adds
// a column and renames it; the second sees the board, the new column and the new name without a reload. The first then
// renames another column with the keyboard alone (Tab to its ⋮ column menu, Enter, Enter on Rename, type, Enter; the
// column's tools are one menu since Beta card #38, 2026-12-10). The board page is
// measured at Jason's five widths (344, 390, 768, 1024, 1440): no sideways scroll, and the switch, the board's name,
// every column's controls and ADD COLUMN lie across the screen. Mock mode: the switch is hidden (as the spec says) and
// /r/:roomId/board still makes a board and adds a column by the mock's rules.
// Why: B2b's "done" is this check (the rules themselves are unit-tested: live/board-state.test.ts, api/mock-boards.test.ts).
// How: like public-rooms.mjs it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite
// preview` take free ephemeral ports it picks (never a protected one); Chrome runs headless on throwaway profiles in temp
// folders, launched only through lib/chrome.mjs (lib/load-screen.mjs loads it); at the end it stops only the processes
// it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/boards.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/boards.mjs --mockups    (also copy boards-desktop.png and boards-phone.png to docs/mockups)
// Output: boards-desktop.png, boards-phone.png and boards-<width>.png in a temp folder whose path is printed (kept); with
// --mockups the first two are also written to docs/mockups. Prints "BOARDS PASS: ..." or "BOARDS FAIL: ...".
// Stale when: the labels change (selectors are aria-labels, button text and the board page's classes), the room routes
// move, or cards (B3b) add controls to the columns (measure them here too).
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const mockups = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : undefined;
const outDir = mkdtempSync(join(tmpdir(), "commons-boards-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[boards ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-boards-${label}-`)); temps.push(d); return d; };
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

async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  // Every frame the app's socket receives, kept in window.__ws (installed before the app loads), so the check can wait
  // for the room's subscription to be acknowledged before it expects a live event.
  await page.evaluateOnNewDocument(() => {
    window.__ws = [];
    const Real = window.WebSocket;
    window.WebSocket = class extends Real {
      constructor(...a) {
        super(...a);
        this.addEventListener("message", (m) => { try { window.__ws.push(JSON.parse(m.data)); } catch { /* not JSON */ } });
      }
    };
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => (el.textContent?.trim() === t || el.textContent?.includes(t)) && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, name, email) {
  await loadScreenGone(page); // a cold load of /signup shows the load screen until the session check answers
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "boards-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page); // off /signup, then the load screen gone (its clicks would land on the picture)
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every element matching `sel` (at least one) has a size and lies wholly across the viewport (left and right). */
async function across(page, sel, what) {
  const boxes = await page.$$eval(sel, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, w: innerWidth, vis: b.width > 0 && b.height > 0, sw: el.scrollWidth, cw: el.clientWidth };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const r of boxes) {
    if (!r.vis) throw new Error(`${what}: ${sel} has no size`);
    if (r.l < -0.5 || r.r > r.w + 0.5) throw new Error(`${what}: ${sel} at [${r.l},${r.r}] outside 0..${r.w}`);
  }
}

const textIn = (page, sel, text) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout: T }, sel, text);
const columnNames = (page) => page.$$eval(".board-col .col-name", (els) => els.map((e) => e.textContent));
const subscribed = (page, roomId) =>
  page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && Array.isArray(f.roomIds) && f.roomIds.includes(id)), { timeout: T }, roomId);

async function startReal() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: tmp("pglite"), PORT: String(apiPort) }, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}\n${out.slice(-2000)}`); });
  children.push(child);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.real: VITE_MOCK=0
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: {
      port: webPort, strictPort: true, host: "127.0.0.1",
      proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } },
    },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${webPort}`;
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${child.pid}) + preview :${webPort} up`);
  return { base };
}

/** Tab from the top of the page until the focused element matches `want` (aria-label or text), at most `max` presses. */
async function tabTo(page, want, max = 80) {
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  const seen = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const here = await page.evaluate(() => {
      const el = document.activeElement;
      return el ? (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.textContent || "").trim() : "";
    });
    seen.push(here);
    if (here === want) return seen;
  }
  throw new Error(`keyboard: "${want}" not reached in ${max} Tabs (saw: ${seen.join(" | ")})`);
}

async function realFlow({ base }) {
  const stamp = Date.now();
  const roomName = `board room ${String(stamp).slice(-4)}`;
  const A = await browserAt("avery", { width: 1440, height: 900 });
  const B = await browserAt("blake", { width: 1440, height: 900 });

  // Avery makes a room and invites Blake.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  await clickText(A.page, "button", "+ NEW ROOM");
  await A.page.type('input[aria-label="Room name"]', roomName);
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
  await clickText(B.page, "a", "MAKE AN ACCOUNT");
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  await B.page.waitForFunction(() => location.pathname.startsWith("/invite/"));
  await clickText(B.page, "button", "JOIN ROOM");
  await B.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, roomId);
  log(`Avery and Blake share #${roomName} (${roomId})`);

  // Both switch to BOARD from the room header: no board yet.
  for (const P of [A, B]) {
    await P.page.waitForSelector(".roomhead .room-tabs");
    await clickText(P.page, ".roomhead .room-tab", "BOARD");
    await P.page.waitForFunction((id) => location.pathname === `/r/${id}/board`, {}, roomId);
    await textIn(P.page, ".board-empty", "NO KANBAN BOARDS IN");
  }
  await subscribed(B.page, roomId);
  await B.page.evaluate(() => { window.__noReload = true; }); // a reload would clear it
  log("both on BOARD: NO KANBAN BOARDS YET, + NEW KANBAN BOARD offered");

  // Avery makes a board.
  const boardName = `Sprint ${String(stamp).slice(-3)}`;
  await clickText(A.page, "button", "+ NEW KANBAN BOARD");
  await A.page.waitForSelector(".board-form input");
  await A.page.type(".board-form input", boardName);
  await A.page.click(".board-form button[type=submit]");
  await A.page.waitForFunction((id) => new RegExp(`^/r/${id}/board/[0-9a-f-]{36}$`).test(location.pathname), {}, roomId);
  const boardId = A.page.url().split("/board/")[1];
  await textIn(A.page, ".board-name", boardName);
  const made = await columnNames(A.page);
  if (made.join(",") !== "To do,Doing,Done") throw new Error(`new board's columns: ${made}`);

  // Blake sees it without a reload: the address follows to the board, its name and three columns.
  await B.page.waitForFunction((id, b) => location.pathname === `/r/${id}/board/${b}`, { timeout: T }, roomId, boardId);
  await textIn(B.page, ".board-name", boardName);
  await B.page.waitForFunction(() => document.querySelectorAll(".board-col .col-name").length === 3, { timeout: T });
  log(`Avery made "${boardName}"; Blake's page showed it live (To do, Doing, Done)`);

  // Avery adds a column and renames it; Blake sees both, no reload.
  await A.page.type(".board-add input", "Review");
  await A.page.click(".board-add button[type=submit]");
  await A.page.waitForFunction(() => [...document.querySelectorAll(".board-col .col-name")].some((e) => e.textContent === "Review"), { timeout: T });
  await B.page.waitForFunction(() => [...document.querySelectorAll(".board-col .col-name")].some((e) => e.textContent === "Review"), { timeout: T });
  log("Avery added Review; Blake saw it live");
  await A.page.click('button[aria-label="Column tools: Review"]');
  await A.page.waitForSelector('.col-menu [role="menuitem"]');
  await A.page.$$eval('.col-menu [role="menuitem"]', (els) => els.find((e) => e.textContent === "Rename").click());
  await A.page.waitForSelector(".col-rename input");
  await A.page.$eval(".col-rename input", (el) => el.select());
  await A.page.keyboard.type("Ready for QA");
  await A.page.click(".col-rename button[type=submit]");
  await B.page.waitForFunction(() => {
    const names = [...document.querySelectorAll(".board-col .col-name")].map((e) => e.textContent);
    return names.includes("Ready for QA") && !names.includes("Review");
  }, { timeout: T });
  const blakeSees = await columnNames(B.page);
  if (blakeSees.join(",") !== "To do,Doing,Done,Ready for QA") throw new Error(`Blake's columns: ${blakeSees}`);
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  log(`Avery renamed it "Ready for QA"; Blake saw ${blakeSees.join(", ")} with no reload`);

  // The keyboard alone: Tab to Doing's ⋮, Enter (focus lands on Rename), Enter, type, Enter.
  const path = await tabTo(A.page, "Column tools: Doing");
  for (const want of ["BOARD", "+ NEW KANBAN BOARD", "Column tools: To do"]) {
    if (!path.includes(want)) throw new Error(`keyboard: "${want}" was not on the way (saw: ${path.join(" | ")})`);
  }
  await A.page.keyboard.press("Enter");
  await A.page.waitForFunction(() => document.activeElement?.textContent === "Rename", { timeout: T });
  await A.page.keyboard.press("Enter");
  await A.page.waitForSelector(".col-rename input");
  await A.page.keyboard.down("Control"); await A.page.keyboard.press("KeyA"); await A.page.keyboard.up("Control");
  await A.page.keyboard.type("In progress");
  await A.page.keyboard.press("Enter");
  await B.page.waitForFunction(() => [...document.querySelectorAll(".board-col .col-name")].some((e) => e.textContent === "In progress"), { timeout: T });
  await tabTo(A.page, "Column name"); // ADD COLUMN's field is reachable too
  log(`keyboard: Tab reached the switch, + NEW KANBAN BOARD and every column's controls (${path.length} Tabs to Doing's rename); Enter, type, Enter renamed it; Blake saw it`);

  // Desktop screenshot (Avery), then the five widths (Avery's board), then the phone (Blake).
  mkdirSync(outDir, { recursive: true });
  await A.page.screenshot({ path: join(outDir, "boards-desktop.png") });
  const report = [];
  for (const w of WIDTHS) {
    await A.page.setViewport({ width: w, height: w <= 390 ? 800 : 900 });
    await gotoReady(A.page, `${base}/r/${roomId}/board/${boardId}`);
    await textIn(A.page, ".board-name", boardName);
    await A.page.waitForFunction(() => document.querySelectorAll(".board-col .col-name").length === 4, { timeout: T });
    await sleep(200);
    await noSidewaysScroll(A.page, `board ${w}`);
    for (const sel of [".roomhead .room-tab", ".roomhead .nbell-btn", ".board-name", ".board-pick select", ".board-col", ".board-col .col-menu-btn", ".board-add input", ".board-add button"]) {
      await across(A.page, sel, `board ${w}`);
    }
    if (w <= 1100) await across(A.page, 'button[aria-label="Show members"]', `board ${w}`);
    if (w <= 760) await across(A.page, '.roomhead button[aria-label="Open rooms"]', `board ${w}`);
    // The chat side of the switch fits too.
    await A.page.screenshot({ path: join(outDir, `boards-${w}.png`) });
    await gotoReady(A.page, `${base}/r/${roomId}`);
    await A.page.waitForSelector(".roomhead .room-tabs");
    await noSidewaysScroll(A.page, `chat ${w}`);
    await across(A.page, ".roomhead .room-tab", `chat ${w}`);
    report.push(`${w}px`);
  }
  await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(B.page, `${base}/r/${roomId}/board/${boardId}`);
  await textIn(B.page, ".board-name", boardName);
  await B.page.waitForFunction(() => document.querySelectorAll(".board-col .col-name").length === 4, { timeout: T });
  await noSidewaysScroll(B.page, "Blake's phone");
  await across(B.page, ".roomhead .room-tab", "Blake's phone");
  await across(B.page, ".board-col .col-menu-btn", "Blake's phone");
  await B.page.screenshot({ path: join(outDir, "boards-phone.png") });
  log(`five widths (${report.join(", ")}): no sideways scroll; switch, bell, board name, picker, columns, their controls and ADD COLUMN across the screen; Blake's phone (390, touch) the same`);

  for (const who of [A, B]) {
    // Expected console lines: the signed-out GET /me before sign-up (401). Anything else fails the check.
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)/.test(e));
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
  await gotoReady(M.page, `${mbase}/r/r_hand`);
  await M.page.waitForSelector(".mock-tag");
  await M.page.waitForSelector(".roomhead .name");
  if (await M.page.$(".roomhead .room-tabs")) throw new Error("mock mode shows the CHAT | BOARD switch (the spec hides it)");
  await gotoReady(M.page, `${mbase}/r/r_hand/board`);
  await textIn(M.page, ".board-empty", "NO KANBAN BOARDS IN");
  await clickText(M.page, "button", "+ NEW KANBAN BOARD");
  await M.page.type(".board-form input", "Mock board");
  await M.page.click(".board-form button[type=submit]");
  await textIn(M.page, ".board-name", "Mock board");
  await M.page.type(".board-add input", "Later");
  await M.page.click(".board-add button[type=submit]");
  await M.page.waitForFunction(() => [...document.querySelectorAll(".board-col .col-name")].map((e) => e.textContent).join(",") === "To do,Doing,Done,Later", { timeout: T });
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  log("mock mode: no switch in the header; /r/r_hand/board made a board and added a column by the mock's rules");
}

let failed = false;
try {
  log(`screenshots go to ${outDir}${mockups ? ` (and boards-desktop.png, boards-phone.png to ${mockups})` : ""}`);
  await realFlow(await startReal());
  await mockFlow();
  if (mockups) {
    mkdirSync(mockups, { recursive: true });
    for (const f of ["boards-desktop.png", "boards-phone.png"]) copyFileSync(join(outDir, f), join(mockups, f));
  }
  console.log(`BOARDS PASS: two people on one room's BOARD; one made a board, added a column and renamed it, the other saw the board, the column and the new name with no reload; a column renamed by keyboard alone; five widths and a phone with no sideways scroll; mock mode hides the switch and still makes a board. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("BOARDS FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) {
    c.stopping = true;
    if (c.exitCode === null && c.pid) {
      // Our own child by pid (never by name): /T takes tsx's node child with it.
      if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
      else c.kill("SIGTERM");
    }
  }
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
