// What: browser check for Beta card #38 ("board cards can't be dragged; column tools crowd the cards"), in MOCK mode (no
// API, no database): a board with three columns and five cards. A card is dragged with the mouse (real HTML5 drag
// events from Chrome) to another column and lands where it was dropped; dragged inside its column it reorders; the
// MOVE menu stays on every card for touch and the keyboard. Each column's tools (rename, move left and right, the done
// switch, delete) sit behind one ⋮ button: the menu opens, Escape closes it and focus goes back to ⋮, and RENAME from it
// opens the column's name field. At 1440 and 390 (touch) nothing scrolls sideways, and the board is screenshot.
// Why: the drag is a pointer nicety on top of the MOVE menu (it sends the same POST /cards/:id/move intents); the menu
// is what a phone and a keyboard use. The rules are unit-tested (components/card-drag.test.ts,
// components/column-menu.test.tsx); this is the check that a real browser's drag events reach them.
// How: builds the web app in mock mode, serves it with `vite preview` on a free ephemeral port (never a protected one),
// Chrome headless on a throwaway profile through lib/chrome.mjs. At the end it closes only what it started.
// Run:   node apps/web/e2e/board-drag.mjs            (needs Chrome at CHROME_PATH)
//        node apps/web/e2e/board-drag.mjs --before   (screenshots only, as board-before-*.png: for a before/after pair)
// Output: board-after-1440.png, board-after-390.png and the same with a column menu open (-menu), or board-before-1440
// and -390 with --before, in a temp folder whose path is printed (kept). Each width gets its own page and board (the
// mock lives in the page).
// Prints "BOARD DRAG PASS: ..." or "BOARD DRAG FAIL: ...".
// Stale when: the column menu's or MOVE's labels change, or the mock's room r_hand goes.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const before = process.argv.includes("--before");
const tag = before ? "before" : "after";
const outDir = mkdtempSync(join(tmpdir(), "commons-board-drag-shots-"));
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const temps = [];
let server;
let browser;
const log = (...a) => console.log(`[board-drag ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-board-drag-${label}-`)); temps.push(d); return d; };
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

async function addCard(page, column, title) {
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

const drawn = (page) => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll(".board-col:not(.board-add)")].map((c) => [c.querySelector(".col-name")?.textContent, [...c.querySelectorAll(".card-chip-title")].map((e) => e.textContent)]),
));
async function shows(page, want) {
  try {
    await page.waitForFunction((w) => {
      const cols = [...document.querySelectorAll(".board-col:not(.board-add)")];
      return Object.entries(w).every(([name, titles]) => {
        const box = cols.find((c) => c.querySelector(".col-name")?.textContent === name);
        return box && JSON.stringify([...box.querySelectorAll(".card-chip-title")].map((e) => e.textContent)) === JSON.stringify(titles);
      });
    }, { timeout: T }, want);
  } catch {
    throw new Error(`the board never showed ${JSON.stringify(want)}; it shows ${JSON.stringify(await drawn(page))}`);
  }
}

/** The card's row (li.col-card) by its title. */
const cardRow = async (page, title) => (await page.waitForFunction(
  (t) => [...document.querySelectorAll(".col-card")].find((li) => li.querySelector(".card-chip-title")?.textContent === t),
  { timeout: T }, title,
)).asElement();
const columnBox = async (page, name) => (await page.waitForFunction(
  (n) => [...document.querySelectorAll(".board-col")].find((c) => c.querySelector(".col-name")?.textContent === n),
  { timeout: T }, name,
)).asElement();

/**
 * A mouse drag from the card's title to a point. Headless Chrome starts no native drag from synthetic mouse moves, so
 * this uses DevTools' drag interception (Input.dispatchDragEvent): Chrome still fires the page's own dragstart, dragenter,
 * dragover, drop and dragend, with a real DataTransfer, at the points given.
 */
async function dragTo(page, title, x, y) {
  const row = await cardRow(page, title);
  const box = await (await row.$(".board-card")).boundingBox();
  await page.mouse.dragAndDrop({ x: box.x + 12, y: box.y + box.height / 2 }, { x, y }, { delay: 80 });
}

async function noSidewaysScroll(page, what) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (over > 0) throw new Error(`${what}: the page scrolls sideways by ${over}px`);
}

let failed = false;
try {
  const port = await freePort();
  const dist = tmp("dist");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  browser = await puppeteer.launch({
    executablePath: chromePath(), headless: true, userDataDir: tmp("chrome"),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: { width: 1440, height: 900 },
  });
  const errors = [];
  const base = `http://127.0.0.1:${port}`;
  // The mock lives in the page (a reload empties it), so each page makes its own board; a phone's viewport is set
  // before the first load (changing isMobile later reloads the page).
  async function seededPage(viewport) {
    const page = await browser.newPage();
    page.setDefaultTimeout(T);
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
    await page.setViewport(viewport);
    await gotoReady(page, `${base}/r/r_hand/board`);
    await page.waitForSelector(".mock-tag");
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent?.includes("+ NEW KANBAN BOARD")), { timeout: T });
    await page.$$eval("button", (els) => els.find((b) => b.textContent?.includes("+ NEW KANBAN BOARD")).click());
    await page.type(".board-form input", "Launch week");
    await page.click(".board-form button[type=submit]");
    await page.waitForFunction(() => document.querySelector(".board-name")?.textContent === "Launch week", { timeout: T });
    for (const t of ["Write the release notes", "Fix the login bug", "Order the stickers"]) await addCard(page, "To do", t);
    await addCard(page, "Doing", "Shoot the trailer");
    await addCard(page, "Done", "Pick a date");
    await shows(page, { "To do": ["Write the release notes", "Fix the login bug", "Order the stickers"], Doing: ["Shoot the trailer"], Done: ["Pick a date"] });
    await page.evaluate(() => { document.activeElement instanceof HTMLElement && document.activeElement.blur(); window.scrollTo(0, 0); });
    return page;
  }
  const page = await seededPage({ width: 1440, height: 900 });
  await page.setDragInterception(true); // see dragTo

  if (!before) {
    // 1. Drag "Fix the login bug" to Doing, below "Shoot the trailer" (the column's empty space under its cards).
    const doing = await columnBox(page, "Doing");
    const addBtn = await (await doing.$(".card-add-btn")).boundingBox();
    await dragTo(page, "Fix the login bug", addBtn.x + 40, addBtn.y - 4);
    await shows(page, { "To do": ["Write the release notes", "Order the stickers"], Doing: ["Shoot the trailer", "Fix the login bug"] });
    log("dragged a card to another column; it landed at the end of the column");
    // 2. Drag it above "Shoot the trailer" (the top half of that card).
    const top = await (await (await cardRow(page, "Shoot the trailer")).$(".board-card")).boundingBox();
    await dragTo(page, "Fix the login bug", top.x + 40, top.y + 3);
    await shows(page, { Doing: ["Fix the login bug", "Shoot the trailer"] });
    log("dragged a card above another in its column; it reordered");
    // 3. Inside To do: "Order the stickers" above "Write the release notes".
    const first = await (await (await cardRow(page, "Write the release notes")).$(".board-card")).boundingBox();
    await dragTo(page, "Order the stickers", first.x + 40, first.y + 3);
    await shows(page, { "To do": ["Order the stickers", "Write the release notes"] });
    log("reordered inside To do by drag");
    if (await page.$(".col-card.dragging, .board-col.drop-target, .drop-before, .drop-after")) throw new Error("a drag's marks stayed on the board after the drop");

    // The column menu: one ⋮ per column; Escape closes it and puts focus back; RENAME opens the name field.
    const tools = await page.$$(".col-menu-btn");
    if (tools.length !== 3) throw new Error(`expected 3 column menu buttons, saw ${tools.length}`);
    if (await page.$(".col-actions")) throw new Error("the old row of column tools is still drawn");
    await page.click('button[aria-label="Column tools: Doing"]');
    await page.waitForSelector('.col-menu[role="menu"]');
    const items = await page.$$eval('.col-menu [role^="menuitem"]', (els) => els.map((e) => e.textContent?.trim()));
    for (const want of ["Rename", "Move left", "Move right", "Make done column", "Delete column"]) {
      if (!items.includes(want)) throw new Error(`column menu lacks "${want}" (has ${items.join(", ")})`);
    }
    const focused = await page.evaluate(() => document.activeElement?.textContent?.trim());
    if (focused !== "Rename") throw new Error(`focus on opening the menu: ${focused}`);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".col-menu"), { timeout: T });
    const back = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    if (back !== "Column tools: Doing") throw new Error(`focus after Escape: ${back}`);
    await page.keyboard.press("Enter");
    await page.waitForSelector('.col-menu[role="menu"]');
    await page.keyboard.press("Enter"); // Rename has the focus
    await page.waitForSelector(".col-rename input");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".col-rename"), { timeout: T });
    log("column menu: opens on ⋮ with focus on Rename, Escape closes it to ⋮, Enter-Enter opens rename");
  }

  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await noSidewaysScroll(page, "1440");
  await page.screenshot({ path: join(outDir, `board-${tag}-1440.png`), fullPage: true });
  if (!before) {
    await page.click('button[aria-label="Column tools: Doing"]');
    await page.waitForSelector('.col-menu[role="menu"]');
    await noSidewaysScroll(page, "1440, menu open");
    await page.screenshot({ path: join(outDir, "board-after-1440-menu.png") });
    await page.keyboard.press("Escape");
  }

  const phone = await seededPage({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await noSidewaysScroll(phone, "390");
  await phone.screenshot({ path: join(outDir, `board-${tag}-390.png`), fullPage: true });
  if (!before) {
    // On a phone the column menu opens by tap and stays inside the screen; MOVE moves a card by tap.
    await phone.tap('button[aria-label="Column tools: Done"]');
    await phone.waitForSelector('.col-menu[role="menu"]');
    await noSidewaysScroll(phone, "390, menu open");
    const m = await (await phone.$(".col-menu")).boundingBox();
    if (m.x < 0 || m.x + m.width > 390) throw new Error(`390: the column menu reaches past the screen (${m.x}..${m.x + m.width})`);
    await phone.screenshot({ path: join(outDir, "board-after-390-menu.png") });
    await phone.tap(".board-name"); // a tap outside closes it
    await phone.waitForFunction(() => !document.querySelector(".col-menu"), { timeout: T });
    await phone.tap('button[aria-label="Move card 5: Pick a date"]');
    await phone.waitForSelector('.card-move-menu button[aria-label="Move to Doing"]');
    await phone.tap('.card-move-menu button[aria-label="Move to Doing"]');
    await shows(phone, { Doing: ["Shoot the trailer", "Pick a date"], Done: [] });
    log("390 touch: the column menu opens by tap inside the screen and closes on a tap outside; MOVE moved a card by tap");
  }
  if (errors.length) throw new Error(`browser errors:\n${errors.join("\n")}`);
  console.log(`BOARD DRAG PASS (${tag}): ${before ? "screenshots only" : "drag to another column, drag to reorder in a column and in another, the column menu by mouse and keyboard, MOVE by tap at 390"}. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("BOARD DRAG FAIL:", e instanceof Error ? e.stack : e);
} finally {
  await browser?.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  await sleep(300);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
