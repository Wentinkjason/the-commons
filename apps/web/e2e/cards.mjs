// What: browser check for PHASE3-SPEC B3b, cards in the browser, against the REAL API, plus mock mode. Two people share
// a room and its board. Avery adds a card (+ CARD in To do); Blake sees it in the column without a reload. Blake opens
// the card by its address (/r/:roomId/card/:cardId: a dialog over its board) and edits it; Avery, who opened EDIT on the
// same card before Blake saved, saves with the version she read and is shown the API's "This card changed, reload it"
// with a RELOAD button, which reads Blake's version into her form; her save then lands. A title that looks like HTML
// shows as the characters typed (no element made of it), and a 200-character title with no spaces wraps. The keyboard
// alone adds a card (Tab to + CARD, Enter, type, Enter) and opens and closes it (Enter on the card, Escape). At
// Jason's five widths (344, 390, 768, 1024, 1440) the board with its cards and the card dialog never scroll sideways and
// every card, + CARD and the dialog lie across the screen; Blake's phone (390, touch) the same. Mock mode: a card is
// made, opened by its address and edited by the mock's rules.
// Why: B3b's "done" is this check (the rules themselves are unit-tested: live/board-state.test.ts,
// api/mock-boards.test.ts).
// How: as boards.mjs: NO fixed port (the API on a fresh temp PGLITE_DIR and `vite preview` on free ephemeral ports it
// picks, never a protected one); Chrome headless on throwaway profiles, launched only through lib/chrome.mjs (loaded by
// lib/load-screen.mjs); at the end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/cards.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/cards.mjs --mockups    (also copy cards-desktop.png and cards-phone.png to docs/mockups)
// Output: cards-desktop.png, cards-phone.png and cards-<width>.png in a temp folder whose path is printed (kept); with
// --mockups the first two are also written to docs/mockups. Prints "CARDS PASS: ..." or "CARDS FAIL: ...".
// Stale when: the labels change (selectors are aria-labels, button text and the board page's classes), the card
// address moves. B4b's "Move to" menu is measured by card-moves.mjs and B5's assignees by assignees.mjs.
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
const outDir = mkdtempSync(join(tmpdir(), "commons-cards-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[cards ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-cards-${label}-`)); temps.push(d); return d; };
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

async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  // Every frame the app's socket receives, kept in window.__ws, so the check can wait for the room's subscription.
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
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "cards-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every element matching `sel` (at least one) has a size and lies wholly across the viewport (left and right). */
async function across(page, sel, what) {
  const boxes = await page.$$eval(sel, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, w: innerWidth, vis: b.width > 0 && b.height > 0 };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const r of boxes) {
    if (!r.vis) throw new Error(`${what}: ${sel} has no size`);
    if (r.l < -0.5 || r.r > r.w + 0.5) throw new Error(`${what}: ${sel} at [${r.l},${r.r}] outside 0..${r.w}`);
  }
}

const textIn = (page, sel, text) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout: T }, sel, text);
const subscribed = (page, roomId) =>
  page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && Array.isArray(f.roomIds) && f.roomIds.includes(id)), { timeout: T }, roomId);
const cardTitles = (page) => page.$$eval(".board-card .card-chip-title", (els) => els.map((e) => e.textContent));

/** Tab from the top of the page until the focused element matches `want` (aria-label or text), at most `max` presses. */
async function tabTo(page, want, max = 120) {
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

/** + CARD in the named column, type the title, ADD; resolves when the card shows in that column. */
async function addCard(page, column, title) {
  // Wait for the button before clicking it: on a busy machine the board can still be drawing its columns when
  // this runs (2026-12-03 10:24, assignees.mjs failed here with "No element found" while a builder ran npm ci;
  // the same first-run failure was seen once on 12/3 06:38 with its message lost).
  await page.waitForSelector(`button[aria-label="Add a card to ${column}"]`, { timeout: T });
  await page.click(`button[aria-label="Add a card to ${column}"]`);
  await page.waitForSelector(".card-add input");
  await page.type(".card-add input", title);
  await page.click(".card-add button[type=submit]");
  await page.waitForFunction((col, t) => {
    const box = [...document.querySelectorAll(".board-col")].find((c) => c.querySelector(".col-name")?.textContent === col);
    return box && [...box.querySelectorAll(".card-chip-title")].some((e) => e.textContent === t);
  }, { timeout: T }, column, title);
}

async function realFlow({ base }) {
  const stamp = Date.now();
  const roomName = `card room ${String(stamp).slice(-4)}`;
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

  // Avery makes a board; both on it.
  await gotoReady(A.page, `${base}/r/${roomId}/board`);
  await clickText(A.page, "button", "+ NEW KANBAN BOARD");
  await A.page.waitForSelector(".board-form input");
  await A.page.type(".board-form input", "Cards");
  await A.page.click(".board-form button[type=submit]");
  await A.page.waitForFunction((id) => new RegExp(`^/r/${id}/board/[0-9a-f-]{36}$`).test(location.pathname), {}, roomId);
  const boardId = A.page.url().split("/board/")[1];
  await gotoReady(B.page, `${base}/r/${roomId}/board/${boardId}`);
  await textIn(B.page, ".board-name", "Cards");
  await subscribed(B.page, roomId);
  await B.page.evaluate(() => { window.__noReload = true; });
  log(`Avery and Blake on board ${boardId} in #${roomName}`);

  // Avery adds a card; Blake sees it in To do without a reload.
  await addCard(A.page, "To do", "Write the plan");
  await B.page.waitForFunction(() => [...document.querySelectorAll(".board-card .card-chip-title")].some((e) => e.textContent === "Write the plan"), { timeout: T });
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  const cardHref = await A.page.$eval(".board-card", (el) => el.getAttribute("href"));
  log(`Avery added card #1 "Write the plan"; Blake's To do showed it live (${cardHref})`);

  // A title that looks like HTML is text; a 200-character title with no spaces wraps.
  const htmlTitle = "<b>not bold</b> <img src=x onerror=alert(1)>";
  await addCard(A.page, "Doing", htmlTitle);
  const made = await A.page.evaluate(() => ({ b: document.querySelectorAll(".board-card b, .board-card img").length }));
  if (made.b) throw new Error("a card's title was rendered as HTML");
  const long = "L".repeat(200);
  await addCard(A.page, "Doing", long);
  await B.page.waitForFunction((t) => [...document.querySelectorAll(".card-chip-title")].some((e) => e.textContent === t), { timeout: T }, long);
  log("an HTML-looking title shows as typed (no element made of it); a 200-character title arrived for Blake too");

  // Avery opens the card from the board and starts an edit (the version she read: 1).
  await A.page.click(`a.board-card[href="${cardHref}"]`);
  await A.page.waitForFunction((h) => location.pathname === h, { timeout: T }, cardHref);
  await A.page.waitForSelector('.modal[role="dialog"] .cardview-title');
  await clickText(A.page, ".modal button", "EDIT");
  await A.page.waitForSelector(".card-edit textarea");

  // Blake opens the same card by its address (a fresh load of /r/:roomId/card/:cardId) and saves an edit first.
  await gotoReady(B.page, `${base}${cardHref}`);
  await B.page.waitForSelector('.modal[role="dialog"] .cardview-title');
  await textIn(B.page, ".modal .cardview-title", "Write the plan");
  await textIn(B.page, ".board-name", "Cards"); // the board behind it, found from the card
  await clickText(B.page, ".modal button", "EDIT");
  await B.page.waitForSelector(".card-edit input");
  await B.page.$eval(".card-edit input", (el) => el.select());
  await B.page.keyboard.type("Write the plan (Blake)");
  await B.page.type(".card-edit textarea", "Blake's notes");
  await clickText(B.page, ".modal button", "SAVE");
  await textIn(B.page, ".modal .cardview-title", "Write the plan (Blake)");
  log("Blake opened the card by its address and saved an edit (version 2)");

  // Avery's save carries version 1: the API refuses it, the dialog says so and offers RELOAD.
  await A.page.type(".card-edit textarea", "Avery's notes");
  await clickText(A.page, ".modal button", "SAVE");
  await textIn(A.page, '.modal [role="alert"]', "This card changed, reload it");
  await clickText(A.page, ".modal button", "RELOAD");
  await A.page.waitForFunction(() => document.querySelector(".card-edit input")?.value === "Write the plan (Blake)", { timeout: T });
  await A.page.waitForFunction(() => !document.querySelector('.modal [role="alert"]'), { timeout: T });
  await A.page.type(".card-edit textarea", " + Avery's line");
  await clickText(A.page, ".modal button", "SAVE");
  await textIn(A.page, ".modal .card-body", "Avery's line");
  await textIn(B.page, ".modal .card-body", "Avery's line"); // Blake's open dialog reads it again on card.updated
  log("Avery's stale save showed \"This card changed, reload it\"; RELOAD read Blake's version; her save landed and Blake's dialog followed");

  // The board's chip follows the title; the dialog closes back to the board.
  await A.page.keyboard.press("Escape");
  await A.page.waitForFunction((id, b) => location.pathname === `/r/${id}/board/${b}`, { timeout: T }, roomId, boardId);
  const titles = await cardTitles(A.page);
  if (!titles.includes("Write the plan (Blake)")) throw new Error(`Avery's board: ${titles}`);

  // The keyboard alone: Tab to + CARD in Done, Enter, type, Enter; Tab to the card, Enter opens it, Escape closes it.
  await tabTo(A.page, "Add a card to Done");
  await A.page.keyboard.press("Enter");
  await A.page.waitForSelector(".card-add input");
  await A.page.keyboard.type("Typed by keyboard");
  await A.page.keyboard.press("Enter");
  await A.page.waitForFunction(() => [...document.querySelectorAll(".card-chip-title")].some((e) => e.textContent === "Typed by keyboard"), { timeout: T });
  const label = await A.page.$$eval(".board-card", (els) => els.find((e) => e.textContent.includes("Typed by keyboard")).getAttribute("aria-label"));
  await tabTo(A.page, label);
  await A.page.keyboard.press("Enter");
  await A.page.waitForSelector('.modal[role="dialog"] .cardview-title');
  await textIn(A.page, ".modal .cardview-title", "Typed by keyboard");
  await A.page.keyboard.press("Escape");
  await A.page.waitForFunction(() => !document.querySelector('.modal[role="dialog"]'), { timeout: T });
  log("keyboard: Tab, Enter, type, Enter added a card in Done; Tab and Enter opened it; Escape closed it");

  // The five widths: the board with its cards, and the card dialog by its address.
  mkdirSync(outDir, { recursive: true });
  await gotoReady(A.page, `${base}${cardHref}`);
  await A.page.waitForSelector('.modal[role="dialog"] .cardview-title');
  await A.page.screenshot({ path: join(outDir, "cards-desktop.png") });
  const report = [];
  for (const w of WIDTHS) {
    await A.page.setViewport({ width: w, height: w <= 390 ? 800 : 900 });
    await gotoReady(A.page, `${base}/r/${roomId}/board/${boardId}`);
    await A.page.waitForFunction(() => document.querySelectorAll(".board-card").length === 4, { timeout: T });
    await sleep(200);
    await noSidewaysScroll(A.page, `board ${w}`);
    for (const sel of [".roomhead .room-tab", ".board-name", ".board-col", ".board-card", ".card-add-btn", ".board-add input"]) await across(A.page, sel, `board ${w}`);
    await A.page.screenshot({ path: join(outDir, `cards-${w}.png`) });
    await gotoReady(A.page, `${base}${cardHref}`);
    await A.page.waitForSelector('.modal[role="dialog"] .cardview-title');
    await sleep(150);
    await noSidewaysScroll(A.page, `card dialog ${w}`);
    for (const sel of ['.modal[role="dialog"]', ".modal .cardview-title", ".modal .card-body", '.modal button[aria-label="Close"]', ".modal .board-form-buttons .btn"]) {
      await across(A.page, sel, `card dialog ${w}`);
    }
    report.push(`${w}px`);
  }
  // Blake's phone: the board, then the 200-character card's dialog.
  await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(B.page, `${base}/r/${roomId}/board/${boardId}`);
  await B.page.waitForFunction(() => document.querySelectorAll(".board-card").length === 4, { timeout: T });
  await noSidewaysScroll(B.page, "Blake's phone board");
  await across(B.page, ".board-card", "Blake's phone board");
  await across(B.page, ".card-add-btn", "Blake's phone board");
  const longHref = await B.page.$$eval(".board-card", (els, t) => els.find((e) => e.textContent.includes(t)).getAttribute("href"), long);
  await gotoReady(B.page, `${base}${longHref}`);
  await B.page.waitForSelector('.modal[role="dialog"] .cardview-title');
  await noSidewaysScroll(B.page, "Blake's phone dialog");
  await across(B.page, '.modal[role="dialog"]', "Blake's phone dialog");
  await across(B.page, ".modal .cardview-title", "Blake's phone dialog");
  await gotoReady(B.page, `${base}${cardHref}`);
  await B.page.waitForSelector('.modal[role="dialog"] .cardview-title');
  await B.page.screenshot({ path: join(outDir, "cards-phone.png") });
  log(`five widths (${report.join(", ")}) and Blake's phone (390, touch): board, cards, + CARD and the card dialog with no sideways scroll`);

  for (const who of [A, B]) {
    // Expected console lines: the signed-out GET /me before sign-up (401) and Avery's stale save (409). Anything else fails.
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)|409 \(Conflict\)/.test(e));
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
  await gotoReady(M.page, `${mbase}/r/r_hand/board`);
  await M.page.waitForSelector(".mock-tag");
  await textIn(M.page, ".board-empty", "NO KANBAN BOARDS IN");
  await clickText(M.page, "button", "+ NEW KANBAN BOARD");
  await M.page.type(".board-form input", "Mock board");
  await M.page.click(".board-form button[type=submit]");
  await textIn(M.page, ".board-name", "Mock board");
  await addCard(M.page, "To do", "Mock card");
  const href = await M.page.$eval(".board-card", (el) => el.getAttribute("href"));
  // The mock lives in the page: open the card through the app (a link click), not a fresh load.
  await M.page.click(".board-card");
  await M.page.waitForFunction((h) => location.pathname === h, { timeout: T }, href);
  await M.page.waitForSelector('.modal[role="dialog"] .cardview-title');
  await clickText(M.page, ".modal button", "EDIT");
  await M.page.waitForSelector(".card-edit textarea");
  await M.page.type(".card-edit textarea", "mock notes");
  await clickText(M.page, ".modal button", "SAVE");
  await textIn(M.page, ".modal .card-body", "mock notes");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  log("mock mode: a card made, opened at its address and edited by the mock's rules");
}

let failed = false;
try {
  log(`screenshots go to ${outDir}${mockups ? ` (and cards-desktop.png, cards-phone.png to ${mockups})` : ""}`);
  await realFlow(await startReal());
  await mockFlow();
  if (mockups) {
    mkdirSync(mockups, { recursive: true });
    for (const f of ["cards-desktop.png", "cards-phone.png"]) copyFileSync(join(outDir, f), join(mockups, f));
  }
  console.log(`CARDS PASS: one person added a card and the other saw it with no reload; the card opened by its address; a stale edit showed "This card changed, reload it" and RELOAD recovered it; titles are text; keyboard alone adds, opens and closes a card; five widths and a phone with no sideways scroll; mock mode makes, opens and edits a card. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("CARDS FAIL:", e instanceof Error ? e.stack : e);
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
