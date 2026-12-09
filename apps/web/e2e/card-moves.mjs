// What: browser check for PHASE3-SPEC B4b, moving cards with the MOVE TO menu, against the REAL API, plus mock mode. Two
// people share a room and its board. Avery moves a card to another column with the menu (MOVE on the card, then the
// column's name) and Blake sees it there without a reload; UP and BOTTOM reorder it inside the column and Blake's
// order follows; a choice that would change nothing is dimmed. Avery and Blake then move two different cards at the
// same moment, twice (to different columns, and inside one column), and both pages end on the same order, which is the
// order the API holds. The keyboard alone moves a card (Tab to MOVE, Enter, Tab to a column, Enter; Escape closes the
// menu and focus goes back to MOVE; Tab to DOWN, Enter). The card dialog has the same menu, says where the card is,
// and a move the API refuses shows the API's sentence (the card was archived by the other person while this page's
// socket was held back). At Jason's five widths (344, 390, 768, 1024, 1440) the board with an open menu and the dialog
// never scroll sideways and every MOVE button is at least 40 px tall and lies across the screen, with a 40-character
// column name in the menu; Blake's phone (390, touch) moves a card by tapping. Mock mode: the same menu moves a card on
// the board and in the dialog by the mock's rules.
// Why: B4b's "done" is this check (the rules themselves are unit-tested: live/board-state.test.ts,
// api/mock-boards.test.ts, and the API's in apps/api/src/boards/card-moves.test.ts). There is no drag to check.
// How: as cards.mjs: NO fixed port (the API on a fresh temp PGLITE_DIR and `vite preview` on free ephemeral ports it
// picks, never a protected one); Chrome headless on throwaway profiles, launched only through lib/chrome.mjs (loaded by
// lib/load-screen.mjs), three launches in all, never in a loop; at the end it stops only the processes it started, by
// pid, and removes its temp folders. Run it alone: never beside another browser check or the API test suite.
// Run:   node apps/web/e2e/card-moves.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/card-moves.mjs --mockups    (also copy card-moves-desktop.png and card-moves-phone.png to docs/mockups)
// Output: card-moves-desktop.png, card-moves-phone.png and card-moves-<width>.png in a temp folder whose path is
// printed (kept); with --mockups the first two are also written to docs/mockups. Prints "CARD MOVES PASS: ..." or
// "CARD MOVES FAIL: ...".
// Stale when: the labels change (selectors are aria-labels, button text and the board page's classes), drag is added
// (check it sends what the menu sends), or B5's assignees join the card's row (measure them here too).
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
const outDir = mkdtempSync(join(tmpdir(), "commons-card-moves-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const LONG_COLUMN = "W".repeat(40); // the longest column name there can be, with no place to break

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[card-moves ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-card-moves-${label}-`)); temps.push(d); return d; };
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
  // While window.__wsHold is true the frames are swallowed before the app sees them (this listener is the socket's
  // first): the check uses that once, to make a move the API refuses.
  await page.evaluateOnNewDocument(() => {
    window.__ws = [];
    const Real = window.WebSocket;
    window.WebSocket = class extends Real {
      constructor(...a) {
        super(...a);
        this.addEventListener("message", (m) => {
          if (window.__wsHold) { m.stopImmediatePropagation(); return; }
          try { window.__ws.push(JSON.parse(m.data)); } catch { /* not JSON */ }
        });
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
  await page.type('input[type="password"]', "moves-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every element matching `sel` (at least one) has a size, lies wholly across the viewport, and is at least `minH` tall. */
async function across(page, sel, what, minH = 0) {
  const boxes = await page.$$eval(sel, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, h: b.height, w: innerWidth, vis: b.width > 0 && b.height > 0 };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const r of boxes) {
    if (!r.vis) throw new Error(`${what}: ${sel} has no size`);
    if (r.l < -0.5 || r.r > r.w + 0.5) throw new Error(`${what}: ${sel} at [${r.l},${r.r}] outside 0..${r.w}`);
    if (r.h < minH - 0.5) throw new Error(`${what}: ${sel} is ${r.h}px tall, under ${minH}`);
  }
}

const textIn = (page, sel, text) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout: T }, sel, text);
const subscribed = (page, roomId) =>
  page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && Array.isArray(f.roomIds) && f.roomIds.includes(id)), { timeout: T }, roomId);

/** The board as the page draws it: each column's name and its cards' titles, top to bottom. */
const drawn = (page) => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll(".board-col:not(.board-add)")].map((c) => [
    c.querySelector(".col-name")?.textContent ?? "", [...c.querySelectorAll(".card-chip-title")].map((e) => e.textContent),
  ]),
));
/** Wait until the page draws these columns exactly so (columns not named are not looked at). */
async function shows(who, want) {
  try {
    await who.page.waitForFunction((w) => {
      const cols = [...document.querySelectorAll(".board-col:not(.board-add)")];
      return Object.entries(w).every(([name, titles]) => {
        const box = cols.find((c) => c.querySelector(".col-name")?.textContent === name);
        return box && JSON.stringify([...box.querySelectorAll(".card-chip-title")].map((e) => e.textContent)) === JSON.stringify(titles);
      });
    }, { timeout: T }, want);
  } catch {
    throw new Error(`${who.label}'s board never showed ${JSON.stringify(want)}; it shows ${JSON.stringify(await drawn(who.page))}`);
  }
}
/** The board as the API holds it, read from inside the page with its own session: column name to titles in order. */
const held = (page, boardId) => page.evaluate(async (id) => {
  const v = await (await fetch(`/api/v1/boards/${id}`, { credentials: "include" })).json();
  const by = (a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : 1);
  return Object.fromEntries(v.columns.map((c) => [c.name, v.cards.filter((k) => k.columnId === c.id).sort(by).map((k) => k.title)]));
}, boardId);

/** Tab from the top of the page until the focused element matches `want` (aria-label or text), at most `max` presses. */
async function tabTo(page, want, max = 160) {
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  const seen = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const here = await focused(page);
    seen.push(here);
    if (here === want) return seen;
  }
  throw new Error(`keyboard: "${want}" not reached in ${max} Tabs (saw: ${seen.join(" | ")})`);
}
const focused = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return el ? (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.textContent || "").trim() : "";
});
/** Tab onward from where focus is until it is on `want`. */
async function tabOn(page, want, max = 12) {
  const seen = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const here = await focused(page);
    seen.push(here);
    if (here === want) return;
  }
  throw new Error(`keyboard: "${want}" not reached in ${max} more Tabs (saw: ${seen.join(" | ")})`);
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

const toggleOf = (title) => `.col-card button.card-move-toggle[aria-label$=": ${title}"]`;
/** Open the MOVE menu of the card titled `title` on the board (if it is not open) and wait for its buttons. */
async function openMenu(page, title) {
  const sel = toggleOf(title);
  await page.waitForSelector(sel);
  if ((await page.$eval(sel, (el) => el.getAttribute("aria-expanded"))) !== "true") await page.click(sel);
  await page.waitForFunction((s) => document.querySelector(s)?.closest(".col-card")?.querySelector(".card-move-menu button"), { timeout: T }, sel);
}
/** The button with this aria-label in that card's open menu. */
async function menuButton(page, title, choice) {
  await openMenu(page, title);
  const h = await page.evaluateHandle(
    (s, c) => [...document.querySelector(s).closest(".col-card").querySelectorAll(".card-move-menu button")].find((b) => b.getAttribute("aria-label") === c),
    toggleOf(title), choice,
  );
  const el = h.asElement();
  if (!el) throw new Error(`the menu of "${title}" has no "${choice}"`);
  return el;
}
const choose = async (page, title, choice) => (await menuButton(page, title, choice)).click();

async function realFlow({ base }) {
  const stamp = Date.now();
  const roomName = `move room ${String(stamp).slice(-4)}`;
  const A = await browserAt("Avery", { width: 1440, height: 900 });
  const B = await browserAt("Blake", { width: 1440, height: 900 });
  const both = async (want) => { await shows(A, want); await shows(B, want); };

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

  // Avery makes a board with four cards and a fourth column with the longest name there can be; both on it.
  await gotoReady(A.page, `${base}/r/${roomId}/board`);
  await clickText(A.page, "button", "+ NEW KANBAN BOARD");
  await A.page.waitForSelector(".board-form input");
  await A.page.type(".board-form input", "Moves");
  await A.page.click(".board-form button[type=submit]");
  await A.page.waitForFunction((id) => new RegExp(`^/r/${id}/board/[0-9a-f-]{36}$`).test(location.pathname), {}, roomId);
  const boardId = A.page.url().split("/board/")[1];
  for (const t of ["Alpha", "Beta", "Gamma"]) await addCard(A.page, "To do", t);
  await addCard(A.page, "Doing", "Delta");
  await A.page.type(".board-add input", LONG_COLUMN);
  await A.page.click(".board-add button[type=submit]");
  await textIn(A.page, ".col-name", LONG_COLUMN);
  await gotoReady(B.page, `${base}/r/${roomId}/board/${boardId}`);
  await textIn(B.page, ".board-name", "Moves");
  await subscribed(B.page, roomId);
  await B.page.evaluate(() => { window.__noReload = true; });
  await both({ "To do": ["Alpha", "Beta", "Gamma"], Doing: ["Delta"], Done: [] });
  log(`Avery and Blake on board ${boardId} in #${roomName}: To do [Alpha, Beta, Gamma], Doing [Delta]`);

  // 1. Avery moves Alpha to Doing with the menu; Blake sees it there with no reload.
  await choose(A.page, "Alpha", "Move to Doing");
  await both({ "To do": ["Beta", "Gamma"], Doing: ["Delta", "Alpha"] });
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  log("Avery: MOVE on Alpha, then Doing; Blake's board showed Alpha at the end of Doing with no reload");

  // 2. Inside the column: UP, then BOTTOM; a choice that would change nothing is dimmed and does nothing.
  await choose(A.page, "Alpha", "Move up one");
  await both({ Doing: ["Alpha", "Delta"] });
  const dimmed = await (await menuButton(A.page, "Alpha", "Move up one")).evaluate((b) => b.getAttribute("aria-disabled"));
  if (dimmed !== "true") throw new Error(`UP on the top card should be aria-disabled, got ${dimmed}`);
  await choose(A.page, "Alpha", "Move up one"); // the top card: nothing to send
  await choose(A.page, "Alpha", "Move to the bottom of this column");
  await both({ Doing: ["Delta", "Alpha"] });
  const where = await A.page.$eval(`${toggleOf("Alpha")} ~ .card-move-menu .card-move-where`, (el) => el.textContent);
  if (where !== "In Doing, 2 of 2") throw new Error(`the menu says "${where}", not "In Doing, 2 of 2"`);
  log("Avery: UP put Alpha above Delta, BOTTOM put it back under; Blake's order followed each time; UP on the top card is dimmed");

  // 3. Two people, two different cards, the same moment: to different columns.
  const [aBtn, bBtn] = [await menuButton(A.page, "Beta", "Move to Done"), await menuButton(B.page, "Gamma", "Move to Doing")];
  await Promise.all([aBtn.click(), bBtn.click()]);
  await both({ "To do": [], Doing: ["Delta", "Alpha", "Gamma"], Done: ["Beta"] });
  // 4. And inside one column: Avery sends Gamma up one (before Alpha) while Blake sends Delta to the bottom. Whichever
  // lands first, the two intents give one order.
  const [aUp, bDown] = [await menuButton(A.page, "Gamma", "Move up one"), await menuButton(B.page, "Delta", "Move to the bottom of this column")];
  await Promise.all([aUp.click(), bDown.click()]);
  await both({ Doing: ["Gamma", "Alpha", "Delta"], Done: ["Beta"] });
  await sleep(400); // let any last event or re-read land before the three are compared
  const [pageA, pageB, server] = [await drawn(A.page), await drawn(B.page), await held(A.page, boardId)];
  if (JSON.stringify(pageA) !== JSON.stringify(pageB)) throw new Error(`the two pages disagree: ${JSON.stringify(pageA)} vs ${JSON.stringify(pageB)}`);
  if (JSON.stringify(pageA) !== JSON.stringify(server)) throw new Error(`the pages disagree with the API: ${JSON.stringify(pageA)} vs ${JSON.stringify(server)}`);
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  log(`two people moved different cards at the same moment, twice; both pages and the API agree: ${JSON.stringify(server)}`);

  // 5. The keyboard alone. Close the open menus first (a reload), then: Tab to MOVE on Beta, Enter, Tab to "To do",
  // Enter; focus is back on Beta's MOVE. Enter opens it again, Escape closes it with focus on MOVE. Then Gamma: MOVE,
  // Tab to DOWN, Enter.
  await gotoReady(A.page, `${base}/r/${roomId}/board/${boardId}`);
  await shows(A, { Doing: ["Gamma", "Alpha", "Delta"], Done: ["Beta"] });
  await subscribed(A.page, roomId);
  const betaMove = await A.page.$eval(toggleOf("Beta"), (el) => el.getAttribute("aria-label"));
  await tabTo(A.page, betaMove);
  await A.page.keyboard.press("Enter");
  await tabOn(A.page, "Move to To do");
  await A.page.keyboard.press("Enter");
  await both({ "To do": ["Beta"], Done: [] });
  await A.page.waitForFunction((l) => document.activeElement?.getAttribute("aria-label") === l, { timeout: T }, betaMove);
  await A.page.keyboard.press("Enter");
  await A.page.waitForFunction((s) => document.querySelector(s)?.getAttribute("aria-expanded") === "true", { timeout: T }, toggleOf("Beta"));
  await A.page.keyboard.press("Tab");
  await A.page.keyboard.press("Escape");
  await A.page.waitForFunction((s) => document.querySelector(s)?.getAttribute("aria-expanded") === "false", { timeout: T }, toggleOf("Beta"));
  await A.page.waitForFunction((l) => document.activeElement?.getAttribute("aria-label") === l, { timeout: T }, betaMove);
  const gammaMove = await A.page.$eval(toggleOf("Gamma"), (el) => el.getAttribute("aria-label"));
  await tabTo(A.page, gammaMove);
  await A.page.keyboard.press("Enter");
  await tabOn(A.page, "Move down one");
  await A.page.keyboard.press("Enter");
  await both({ Doing: ["Alpha", "Gamma", "Delta"] });
  await A.page.keyboard.press("Enter"); // focus stayed on DOWN: Enter again is one more step down
  await both({ Doing: ["Alpha", "Delta", "Gamma"] });
  if ((await focused(A.page)) !== "Move down one") throw new Error(`keyboard: after DOWN focus is on "${await focused(A.page)}"`);
  await A.page.keyboard.down("Shift");
  await A.page.keyboard.press("Tab"); // back to UP
  await A.page.keyboard.up("Shift");
  await A.page.keyboard.press("Enter");
  await both({ Doing: ["Alpha", "Gamma", "Delta"] });
  log("keyboard alone: Tab, Enter, Tab, Enter moved Beta to To do (focus back on its MOVE); Escape closed the menu; DOWN twice and UP once moved Gamma; Blake saw each");

  // 6. The card dialog: the same menu, always open; it says where the card is; a move from it shows on both boards.
  const alphaHref = await A.page.$$eval(".board-card", (els) => els.find((e) => e.textContent.includes("Alpha")).getAttribute("href"));
  await A.page.click(`a.board-card[href="${alphaHref}"]`);
  await A.page.waitForSelector('.modal[role="dialog"] .card-move-menu');
  await textIn(A.page, ".modal .card-move-where", "In Doing, 1 of 3");
  await clickText(A.page, ".modal .card-move-menu button", "Done");
  await textIn(A.page, ".modal .card-move-where", "In Done, 1 of 1");
  await textIn(A.page, ".modal .card-meta", "In Done");
  await shows(B, { Doing: ["Gamma", "Delta"], Done: ["Alpha"] });
  log("the card dialog: MOVE TO sent Alpha to Done, the dialog said \"In Done, 1 of 1\", Blake's board followed");

  // 7. A move the API refuses shows the API's sentence. Avery's socket is held back, Blake archives the card (the
  // API, with Blake's session), Avery, who can't know, moves it: 409 "This card is archived".
  const alphaId = alphaHref.split("/card/")[1];
  await A.page.evaluate(() => { window.__wsHold = true; });
  const archived = await B.page.evaluate(async (id) => (await fetch(`/api/v1/cards/${id}/archive`, { method: "POST", headers: { "X-Commons": "1" }, credentials: "include" })).status, alphaId);
  if (archived !== 200) throw new Error(`Blake's archive answered ${archived}`);
  await shows(B, { Done: [] });
  await clickText(A.page, ".modal .card-move-menu button", "To do");
  await textIn(A.page, '.modal [role="alert"]', "This card is archived");
  await A.page.evaluate(() => { window.__wsHold = false; });
  log("a refused move: Blake archived the card while Avery's socket was held; Avery's move showed \"This card is archived\"");
  const restored = await B.page.evaluate(async (id) => (await fetch(`/api/v1/cards/${id}/restore`, { method: "POST", headers: { "X-Commons": "1" }, credentials: "include" })).status, alphaId);
  if (restored !== 200) throw new Error(`Blake's restore answered ${restored}`);
  await shows(B, { Done: ["Alpha"] });

  // 8. The five widths: the board with a menu open (the long column name in it), and the dialog with its menu.
  mkdirSync(outDir, { recursive: true });
  const report = [];
  for (const w of WIDTHS) {
    await A.page.setViewport({ width: w, height: w <= 390 ? 800 : 900 });
    await gotoReady(A.page, `${base}/r/${roomId}/board/${boardId}`);
    await shows(A, { "To do": ["Beta"], Doing: ["Gamma", "Delta"], Done: ["Alpha"] });
    await openMenu(A.page, "Gamma");
    await sleep(200);
    await noSidewaysScroll(A.page, `board ${w}`);
    for (const sel of [".board-col", ".board-card", ".col-card", ".card-move-menu"]) await across(A.page, sel, `board ${w}`);
    await across(A.page, ".card-move-toggle", `board ${w}`, 40);
    await across(A.page, ".card-move-menu .btn", `board ${w}`, 40);
    const longBtn = await A.page.$$eval(".card-move-menu .btn", (els, n) => els.some((e) => e.textContent === n), LONG_COLUMN);
    if (!longBtn) throw new Error(`board ${w}: the 40-character column is not in the menu`);
    await A.page.screenshot({ path: join(outDir, `card-moves-${w}.png`) });
    if (w === 1440) await A.page.screenshot({ path: join(outDir, "card-moves-desktop.png") });
    await gotoReady(A.page, `${base}${alphaHref}`);
    await A.page.waitForSelector('.modal[role="dialog"] .card-move-menu');
    await sleep(150);
    await noSidewaysScroll(A.page, `card dialog ${w}`);
    for (const sel of ['.modal[role="dialog"]', ".modal .card-move-menu", ".modal .card-move-where"]) await across(A.page, sel, `card dialog ${w}`);
    await across(A.page, ".modal .card-move-menu .btn", `card dialog ${w}`, 40);
    await A.page.screenshot({ path: join(outDir, `card-moves-dialog-${w}.png`) });
    report.push(`${w}px`);
  }
  log(`five widths (${report.join(", ")}): the board with an open menu and the card dialog, no sideways scroll, every MOVE button at least 40 px tall`);

  // 9. Blake's phone (390, touch): tap MOVE on Beta, tap Doing; Avery's board follows.
  await A.page.setViewport({ width: 1440, height: 900 });
  await gotoReady(A.page, `${base}/r/${roomId}/board/${boardId}`);
  await shows(A, { "To do": ["Beta"], Doing: ["Gamma", "Delta"], Done: ["Alpha"] });
  await subscribed(A.page, roomId);
  await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(B.page, `${base}/r/${roomId}/board/${boardId}`);
  await shows(B, { "To do": ["Beta"], Doing: ["Gamma", "Delta"], Done: ["Alpha"] });
  await B.page.waitForSelector(toggleOf("Beta"));
  await (await B.page.$(toggleOf("Beta"))).tap();
  await B.page.waitForFunction((s) => document.querySelector(s)?.closest(".col-card")?.querySelector(".card-move-menu button"), { timeout: T }, toggleOf("Beta"));
  await noSidewaysScroll(B.page, "Blake's phone, menu open");
  await across(B.page, ".card-move-toggle", "Blake's phone", 40);
  await across(B.page, ".card-move-menu .btn", "Blake's phone", 40);
  await B.page.screenshot({ path: join(outDir, "card-moves-phone.png") });
  await (await menuButton(B.page, "Beta", "Move to Doing")).tap();
  await both({ "To do": [], Doing: ["Gamma", "Delta", "Beta"], Done: ["Alpha"] });
  await noSidewaysScroll(B.page, "Blake's phone, after the move");
  log("Blake's phone (390, touch): tapped MOVE on Beta, then Doing; no sideways scroll; Avery's board followed");

  for (const who of [A, B]) {
    // Expected console lines: the signed-out GET /me before sign-up (401) and Avery's refused move (409). Anything else fails.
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
  for (const t of ["One", "Two", "Three"]) await addCard(M.page, "To do", t);
  await choose(M.page, "One", "Move to Doing");
  await shows(M, { "To do": ["Two", "Three"], Doing: ["One"] });
  await choose(M.page, "Three", "Move up one");
  await shows(M, { "To do": ["Three", "Two"] });
  // The mock lives in the page: open the card through the app (a link click), not a fresh load.
  await M.page.$$eval(".board-card", (els) => els.find((e) => e.textContent.includes("Two")).click());
  await M.page.waitForSelector('.modal[role="dialog"] .card-move-menu');
  await textIn(M.page, ".modal .card-move-where", "In To do, 2 of 2");
  await clickText(M.page, ".modal .card-move-menu button", "TOP");
  await textIn(M.page, ".modal .card-move-where", "In To do, 1 of 2");
  await clickText(M.page, ".modal .card-move-menu button", "Done");
  await textIn(M.page, ".modal .card-move-where", "In Done, 1 of 1");
  await M.page.keyboard.press("Escape");
  await M.page.waitForFunction(() => !document.querySelector('.modal[role="dialog"]'), { timeout: T });
  await shows(M, { "To do": ["Three"], Doing: ["One"], Done: ["Two"] });
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  log("mock mode: the menu moved a card to another column and up one on the board, and to the top and to Done from the dialog");
}

let failed = false;
try {
  log(`screenshots go to ${outDir}${mockups ? ` (and card-moves-desktop.png, card-moves-phone.png to ${mockups})` : ""}`);
  await realFlow(await startReal());
  await mockFlow();
  if (mockups) {
    mkdirSync(mockups, { recursive: true });
    for (const f of ["card-moves-desktop.png", "card-moves-phone.png"]) copyFileSync(join(outDir, f), join(mockups, f));
  }
  console.log(`CARD MOVES PASS: one person moved a card to another column with the menu and the other saw it with no reload; up and bottom reordered it for both; two people moved different cards at the same moment (twice) and both pages and the API agree; keyboard alone moved a card and Escape closed the menu; the card dialog moved a card and a refused move showed "This card is archived"; five widths with every MOVE button at least 40 px tall and no sideways scroll; a phone at 390 with touch; mock mode. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("CARD MOVES FAIL:", e instanceof Error ? e.stack : e);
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
