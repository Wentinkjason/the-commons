// What: browser check for SPACES-SPEC TT1, the Tabletop space (research folder `people-and-agents-platform/SPACES-SPEC.md`
// 1.1-1.3, 2.1-2.3), against the REAL API and in mock mode. Not part of `npm test`.
// 1. Avery signs up: the spine holds TABLES (a live space). TABLES opens /tabletop (no tables yet); START A TABLE there
//    makes "<name>" and opens its page /tabletop/<tid>: the header says STORY (no CHAT | BOARD | DOCS), TABLES is the
//    current space, and the rail's TABLETOP list holds the table.
// 2. Avery makes a workspace room from /workspace. WORK's list and /workspace hold the room and never the table;
//    TABLETOP's list and /tabletop's YOUR TABLES hold the table and never the room; /browse lists neither (both
//    private) and, after Avery starts a PUBLIC table, /browse still doesn't list it while /tabletop's PUBLIC TABLES
//    does (for Blake, who JOINs it from there and lands on its page; Blake's WORK never lists it).
// 3. At the table, Avery types `/roll 2d6+3`: a roll line whose two faces add up with the 3; the DICE button sits left of
//    SEND at 1440. Blake's tab at the public table sees Avery's roll there live.
// 4. In the workspace room: no DICE button, no `/roll` hint; `/roll 1d20` is sent as plain chat text; the API answers a
//    roll there 409 "Dice live at a table. Start one in TABLETOP.". /r/<the table's room id> goes to /tabletop/<tid>.
// 5. At 390 and 1440 px: /tabletop and the table page fit (no sideways scroll; every START/JOIN/list row 44 px; the
//    composer's textarea at least 180 px); at 390 typing `/` shows the hint with a 44 px DICE button, and the ☰ drawer
//    shows the spine with TABLES current beside the TABLETOP list; the workspace room has no DICE at either width.
// 6 (mock, VITE_MOCK on): /tabletop lists The Sunken Library under YOUR TABLES and Open Road under PUBLIC TABLES;
//    /tabletop/7KQ2M9AB draws the two seeded rolls and rolls again; #arcade has no DICE; /workspace never lists the table.
// Why: TT1's "done" is used in a browser (the rules are unit-tested: tabletop-rules.test.ts, HomePage.test.ts, the API's
// tabletop/tables.test.ts and tabletop/kinds.test.ts).
// How: like spaces.mjs it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview`
// take free ephemeral ports (never a protected one); Chrome runs headless on throwaway profiles in temp folders, through
// lib/chrome.mjs (loaded by lib/load-screen.mjs); at the end it stops only the processes it started, by pid.
// Run:   node apps/web/e2e/tabletop.mjs        (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: docs/mockups/tabletop-landing-{390,1440}.png, tabletop-table-{390,1440}.png, tabletop-drawer-390.png,
// tabletop-workspace-room-{390,1440}.png and tabletop-mock-390.png. Prints "TABLETOP PASS: ..." or "TABLETOP FAIL: ...".
// What makes it stale: TABLETOP-SPEC T2a/T2b (the turn strip and TABLE panel; T2's steps join this file), the classes
// read here (.tables-list, .tabletop, .table-tag, .dice-btn-row, .dice-btn-hint, .dice-hint, .dice-roll, .ws-room-name).
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = join(repo, "docs", "mockups");
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [390, 1440];
const BOX = 'textarea[aria-label^="Message #"]';
const AT_A_TABLE = "Dice live at a table. Start one in TABLETOP."; // packages/shared DICE_AT_A_TABLE

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[tabletop ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-tabletop-${label}-`)); temps.push(d); return d; };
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
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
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
  await page.type('input[type="password"]', "tabletop-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);

const noSideways = (page, what) => page.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth)
  .then((s) => { if (s) throw new Error(`${what}: the page scrolls sideways`); });

/** Every visible element matching `sel` is at least `min` px tall and 32 wide. Returns how many. */
async function tall(page, sel, min, what) {
  const boxes = await page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length)
    .map((e) => { const b = e.getBoundingClientRect(); return { t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), h: b.height, w: b.width }; }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const b of boxes) if (b.h < min - 0.5 || b.w < 32 - 0.5) throw new Error(`${what}: "${b.t}" is ${Math.round(b.w)}x${Math.round(b.h)} (want ${min} tall)`);
  return boxes.length;
}
const rect = (page, sel) => page.$eval(sel, (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; });

/** The names in a list (rail or centre), read from the page. */
const namesIn = (page, sel) => page.$$eval(sel, (els) => els.map((e) => e.textContent.trim()));
/** The WORK list in the rail: switch the rail to WORK through the spine (desktop) and read its rooms. */
async function workRailNames(page) {
  return page.$$eval(".rail-list nav[aria-label='Rooms'] .roomlink .roomname", (els) => els.map((e) => e.textContent.trim()));
}

/** The newest roll line for `dice`: its faces and total, read from the line itself. */
async function rollLineOf(page, dice, count = 1) {
  await page.waitForFunction((d, n) => document.querySelectorAll(`.dice-roll[data-dice="${d}"]`).length >= n, { timeout: T }, dice, count);
  return page.evaluate((d) => {
    const all = document.querySelectorAll(`.dice-roll[data-dice="${d}"]`);
    const el = all[all.length - 1];
    return {
      faces: [...el.querySelectorAll(".dice-face")].map((f) => Number(f.dataset.face)),
      total: Number(el.querySelector(".dice-total")?.textContent.replace(/[^-\d]/g, "")),
      what: el.querySelector(".dice-what")?.textContent,
    };
  }, dice);
}

async function typeAndSend(page, text) {
  await page.click(BOX);
  await page.type(BOX, text);
  await page.keyboard.press("Enter");
}
async function clearBox(page) {
  await page.click(BOX);
  await page.$eval(BOX, (el) => el.select());
  await page.keyboard.press("Backspace");
  await page.waitForFunction((s) => document.querySelector(s).value === "", { timeout: T }, BOX);
}

/** No dice anywhere in this room's composer: no DICE button, and `/` shows no hint. */
async function noDice(page, what) {
  await page.waitForSelector(BOX);
  if (await page.$(".dice-btn-row, .dice-btn-hint")) throw new Error(`${what}: a DICE button shows`);
  await page.click(BOX);
  await page.type(BOX, "/");
  await sleep(300);
  if (await page.$(".dice-hint")) throw new Error(`${what}: typing "/" shows the dice hint`);
  await clearBox(page);
}

/** The table page at one width: fits, the textarea, DICE where T1b puts it; the drawer's TABLES list at 390. */
async function measureTable(page, w, tableName) {
  await page.setViewport({ width: w, height: w < 700 ? 844 : 900 });
  await sleep(250);
  await page.waitForSelector(BOX);
  await noSideways(page, `${w} table page`);
  const ta = await rect(page, BOX);
  if (ta.w < 180) throw new Error(`${w}px table: the composer's textarea is ${Math.round(ta.w)} px`);
  if (!(await page.$(".roomhead .table-tag"))) throw new Error(`${w}px table: no STORY tag in the header`);
  if (await page.$(".roomhead .room-tabs, .roomhead nav[aria-label='Room views']")) throw new Error(`${w}px table: the workspace switch shows`);
  if (w >= 768) {
    await page.waitForSelector(".dice-btn-row", { visible: true });
    const dice = await rect(page, ".dice-btn-row");
    const send = await rect(page, ".composer .send, .send");
    if (dice.r > send.l + 0.5) throw new Error(`${w}px: DICE isn't left of SEND ${JSON.stringify({ dice, send })}`);
    await tall(page, ".dice-btn-row", 44, `${w}px DICE`);
  } else {
    await page.click(BOX);
    await page.type(BOX, "/");
    await page.waitForSelector(".dice-hint .dice-btn-hint", { visible: true });
    await tall(page, ".dice-btn-hint", 44, `${w}px DICE on the hint line`);
    await clearBox(page);
  }
  await page.screenshot({ path: join(outDir, `tabletop-table-${w}.png`) });
  if (w <= 760) {
    await page.click(".roomhead button.menu-btn");
    await page.waitForSelector(".drawer-rooms");
    await sleep(150);
    const cur = await page.$eval('nav[aria-label="Spaces"] a[data-space="tables"]', (a) => a.getAttribute("aria-current"));
    if (cur !== "page") throw new Error(`${w}px drawer: TABLES isn't current`);
    const listed = await namesIn(page, ".rail-list .tables-list .roomname");
    if (!listed.includes(tableName)) throw new Error(`${w}px drawer: the TABLETOP list holds ${JSON.stringify(listed)}`);
    await tall(page, ".rail-list .tables-list .roomlink, .rail-list .tables-list .browse-link", 44, `${w}px drawer list`);
    await noSideways(page, `${w} drawer open`);
    await page.screenshot({ path: join(outDir, `tabletop-drawer-${w}.png`) });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".drawer-rooms"), { timeout: T });
  }
  log(`${w}px table page: no sideways scroll, textarea ${Math.round(ta.w)} px, STORY tag, no workspace switch, DICE ${w >= 768 ? "left of SEND" : "on the / hint line"}${w <= 760 ? ", drawer with TABLES current and the table listed" : ""}`);
}

async function measureLanding(page, base, w) {
  await page.setViewport({ width: w, height: w < 700 ? 844 : 900 });
  await gotoReady(page, `${base}/tabletop`);
  await page.waitForSelector(".tabletop .ws-room, .tabletop .ws-empty");
  await page.waitForSelector(".tabletop .browse-room, .tabletop [id='public-tables'] ~ .ws-empty");
  await noSideways(page, `${w} /tabletop`);
  // The PUBLIC checkbox's tap target is its whole label (.tt-public, 44 px), not the 20 px box drawn in it.
  const n = await tall(page, ".tabletop .ws-room, .tabletop .start-table input[aria-label='Table name'], .tabletop .tt-public, .tabletop .start-table .send, .tabletop .browse-room .btn", 44, `${w}px /tabletop`);
  await page.screenshot({ path: join(outDir, `tabletop-landing-${w}.png`) });
  return n;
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
  return base;
}

async function realFlow(base) {
  const stamp = Date.now();
  const tableName = `Sunken ${String(stamp).slice(-4)}`;
  const openName = `Open Road ${String(stamp).slice(-4)}`;
  const roomName = `camp ${String(stamp).slice(-4)}`;
  const A = await browserAt("avery", { width: 1440, height: 900 });
  const B = await browserAt("blake", { width: 1440, height: 900 });

  // 1. TABLES on the spine; /tabletop; START A TABLE.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await A.page.waitForSelector('nav[aria-label="Spaces"] a[data-space="tables"]');
  await A.page.click('nav[aria-label="Spaces"] a[data-space="tables"]');
  await A.page.waitForFunction(() => location.pathname === "/tabletop");
  await A.page.waitForFunction(() => document.querySelector(".tabletop .ws-empty")?.textContent.includes("You're not at any tables yet"), { timeout: T });
  await A.page.type('.tabletop input[aria-label="Table name"]', tableName);
  await clickText(A.page, ".tabletop button", "START");
  await A.page.waitForFunction(() => /^\/tabletop\/[0-9A-HJKMNP-TV-Z]{8}$/.test(location.pathname));
  const tablePath = new URL(A.page.url()).pathname;
  const tid = tablePath.split("/")[2];
  const table = await api(A.page, "GET", `tables/${tid}`);
  if (table.status !== 200 || table.body.name !== tableName) throw new Error(`GET /tables/${tid}: ${JSON.stringify(table)}`);
  const tableRoomId = table.body.roomId;
  await A.page.waitForSelector(".roomhead .table-tag");
  const cur = await A.page.$eval('nav[aria-label="Spaces"] a[data-space="tables"]', (a) => a.getAttribute("aria-current"));
  if (cur !== "page") throw new Error("at the table, TABLES isn't the current space");
  await A.page.waitForFunction((n) => [...document.querySelectorAll(".tables-list .roomname")].some((e) => e.textContent.trim() === n), { timeout: T }, tableName);
  log(`1: TABLES on the spine opened /tabletop ("You're not at any tables yet"); START A TABLE made "${tableName}" and opened ${tablePath}: STORY, TABLES current, the rail's TABLETOP list holds it`);

  // 2. A workspace room; each list holds its own kind only.
  await A.page.click('nav[aria-label="Spaces"] a[data-space="work"]');
  await A.page.waitForFunction(() => location.pathname === "/workspace");
  await clickText(A.page, ".workspace button", "+ NEW ROOM");
  await A.page.type('.workspace input[aria-label="Room name"]', roomName);
  await clickText(A.page, ".workspace button", "CREATE");
  await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  const roomId = A.page.url().split("/r/")[1];
  let work = await workRailNames(A.page);
  if (!work.includes(roomName) || work.includes(tableName)) throw new Error(`WORK's rail list: ${JSON.stringify(work)}`);
  await gotoReady(A.page, `${base}/workspace`);
  await A.page.waitForSelector(".workspace .ws-room-name");
  const wsNames = await namesIn(A.page, ".workspace .ws-room-name");
  if (!wsNames.includes(`#${roomName}`) || wsNames.some((n) => n.includes(tableName))) throw new Error(`/workspace lists ${JSON.stringify(wsNames)}`);
  await gotoReady(A.page, `${base}/tabletop`);
  await A.page.waitForSelector(".tabletop .ws-room-name");
  const yours = await namesIn(A.page, ".tabletop [data-list='your-tables'] .ws-room-name");
  const rail = await namesIn(A.page, ".tables-list .roomname");
  if (yours.join("|") !== tableName || rail.join("|") !== tableName) throw new Error(`TABLETOP lists: centre ${JSON.stringify(yours)}, rail ${JSON.stringify(rail)}`);
  // A public table: TABLETOP's PUBLIC TABLES lists it; BROWSE never does.
  await A.page.type('.tabletop input[aria-label="Table name"]', openName);
  await A.page.click(".tabletop .tt-public input");
  await clickText(A.page, ".tabletop button", "START");
  await A.page.waitForFunction((p) => /^\/tabletop\/[0-9A-HJKMNP-TV-Z]{8}$/.test(location.pathname) && location.pathname !== p, {}, tablePath);
  const openPath = new URL(A.page.url()).pathname;
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  await gotoReady(B.page, `${base}/browse`);
  await B.page.waitForSelector(".browse .browse-empty, .browse .browse-room");
  const browse = await B.page.$eval(".browse", (e) => e.textContent);
  if (browse.includes(openName) || browse.includes(tableName)) throw new Error(`BROWSE lists a table: ${browse.slice(0, 300)}`);
  await gotoReady(B.page, `${base}/tabletop`);
  await B.page.waitForFunction((n) => [...document.querySelectorAll(".tabletop [data-list='public-tables'] .browse-room-name")].some((e) => e.textContent.trim() === n), { timeout: T }, openName);
  const pub = await namesIn(B.page, ".tabletop [data-list='public-tables'] .browse-room-name");
  if (pub.includes(tableName)) throw new Error(`PUBLIC TABLES lists the private table: ${JSON.stringify(pub)}`);
  await B.page.click(`.tabletop button[aria-label="Join ${openName}"]`);
  await B.page.waitForFunction((p) => location.pathname === p, { timeout: T }, openPath);
  await B.page.waitForSelector(BOX);
  await B.page.evaluate(() => { window.__noReload = true; });
  const bWork = await B.page.evaluate(async () => (await (await fetch("/api/v1/rooms?kind=workspace")).json()).map((r) => r.name));
  if (bWork.includes(openName)) throw new Error(`Blake's WORK list holds the table: ${JSON.stringify(bWork)}`);
  log(`2: WORK (rail and /workspace) holds #${roomName} and not the table; TABLETOP (rail and YOUR TABLES) holds "${tableName}" and not the room; the public table "${openName}" is in PUBLIC TABLES and never in BROWSE; Blake JOINed it from there and landed on ${openPath}`);

  // 3. Rolling at a table; the other player sees it live.
  await gotoReady(A.page, `${base}${openPath}`);
  await A.page.waitForSelector(BOX);
  await A.page.waitForSelector(".dice-btn-row", { visible: true });
  await typeAndSend(A.page, "/roll 2d6+3");
  const mine = await rollLineOf(A.page, "2d6+3");
  const sum = mine.faces.reduce((n, f) => n + f, 0);
  if (mine.faces.length !== 2 || mine.faces.some((f) => f < 1 || f > 6) || mine.total !== sum + 3) throw new Error(`the roll doesn't add up: ${JSON.stringify(mine)}`);
  const theirs = await rollLineOf(B.page, "2d6+3");
  if (theirs.total !== mine.total) throw new Error(`Blake's tab shows ${JSON.stringify(theirs)}, Avery's ${JSON.stringify(mine)}`);
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's tab reloaded");
  // And at Avery's own private table (the one the width shots show), with the dice sheet's notation.
  await gotoReady(A.page, `${base}${tablePath}`);
  await A.page.waitForSelector(BOX);
  await typeAndSend(A.page, "/roll 1d20+5 adv");
  const adv = await rollLineOf(A.page, "1d20+5 adv");
  if (adv.faces.length !== 2 || adv.total !== Math.max(...adv.faces) + 5) throw new Error(`1d20+5 adv: ${JSON.stringify(adv)}`);
  log(`3: /roll 2d6+3 at the table: ${mine.faces.join(" + ")} + 3 = ${mine.total}, and Blake's tab shows the same line live; at "${tableName}" /roll 1d20+5 adv kept ${Math.max(...adv.faces)} of ${adv.faces.join(", ")} (= ${adv.total})`);

  // 4. The workspace room: no dice; /roll is chat; the API refuses; /r/<table room> goes to the table page.
  await gotoReady(A.page, `${base}/r/${roomId}`);
  await noDice(A.page, "workspace room at 1440");
  const said = `/roll 1d20 (${stamp % 1000})`;
  await typeAndSend(A.page, said);
  await A.page.waitForFunction((t) => [...document.querySelectorAll("article.msg .body")].some((b) => b.textContent === t), { timeout: T }, said);
  if (await A.page.$(".dice-roll")) throw new Error("a roll line drew in the workspace room");
  const refused = await api(A.page, "POST", `rooms/${roomId}/rolls`, { dice: "1d20" });
  if (refused.status !== 409 || refused.body?.error !== AT_A_TABLE) throw new Error(`a roll in the workspace room: ${JSON.stringify(refused)}`);
  await gotoReady(A.page, `${base}/r/${tableRoomId}`);
  await A.page.waitForFunction((p) => location.pathname === p, { timeout: T }, tablePath);
  log(`4: the workspace room has no DICE and no / hint; "${said}" went as chat; the API answers a roll there 409 "${AT_A_TABLE}"; /r/<the table's room> went to ${tablePath}`);

  // 5. Widths.
  let rows = 0;
  for (const w of WIDTHS) {
    rows += await measureLanding(A.page, base, w);
    await gotoReady(A.page, `${base}${tablePath}`);
    await measureTable(A.page, w, tableName);
    await A.page.setViewport({ width: w, height: w < 700 ? 844 : 900 });
    await gotoReady(A.page, `${base}/r/${roomId}`);
    await noDice(A.page, `workspace room at ${w}`);
    await noSideways(A.page, `${w} workspace room`);
    await A.page.screenshot({ path: join(outDir, `tabletop-workspace-room-${w}.png`) });
  }
  log(`5: /tabletop fits at ${WIDTHS.join(" and ")} px (${rows} rows, fields and buttons, each 44 px tall); the workspace room has no DICE at either width`);

  const errs = [...A.errors, ...B.errors].filter((e) => !/401 \(Unauthorized\)/.test(e) && !/409 \(Conflict\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.mock: VITE_MOCK=1 (the mock is opt-in since M23; the default build is real)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  const M = await browserAt("mock", { width: 390, height: 844 });
  await gotoReady(M.page, `${mbase}/tabletop`);
  await M.page.waitForSelector(".mock-tag");
  await M.page.waitForSelector(".tabletop [data-list='your-tables'] .ws-room-name");
  await M.page.waitForSelector(".tabletop [data-list='public-tables'] .browse-room-name");
  const yours = await namesIn(M.page, ".tabletop [data-list='your-tables'] .ws-room-name");
  const pub = await namesIn(M.page, ".tabletop [data-list='public-tables'] .browse-room-name");
  if (yours.join("|") !== "The Sunken Library" || pub.join("|") !== "Open Road") throw new Error(`mock /tabletop: ${JSON.stringify({ yours, pub })}`);
  await noSideways(M.page, "mock /tabletop");
  await gotoReady(M.page, `${mbase}/tabletop/7KQ2M9AB`);
  await M.page.waitForSelector(BOX);
  await M.page.waitForFunction(() => document.querySelectorAll(".dice-roll").length >= 2, { timeout: T }).catch(() => undefined);
  const seeded = await M.page.$$eval(".dice-roll", (els) => els.map((e) => e.dataset.dice));
  if (seeded.join(",") !== "1d20+5 adv,2d6+3") throw new Error(`mock table's seeded rolls ${JSON.stringify(seeded)}`);
  await typeAndSend(M.page, "/roll 1d8");
  await rollLineOf(M.page, "1d8");
  await M.page.screenshot({ path: join(outDir, "tabletop-mock-390.png") });
  await gotoReady(M.page, `${mbase}/r/r_arcade`);
  await noDice(M.page, "mock #arcade");
  await gotoReady(M.page, `${mbase}/workspace`);
  await M.page.waitForSelector(".workspace .ws-room-name");
  const ws = await namesIn(M.page, ".workspace .ws-room-name");
  if (ws.some((n) => n.includes("Sunken") || n.includes("Open Road"))) throw new Error(`mock /workspace lists a table: ${JSON.stringify(ws)}`);
  log(`6 (mock): /tabletop lists ${yours.join(", ")} (yours) and ${pub.join(", ")} (public); the table draws its two seeded rolls and rolls 1d8; #arcade has no DICE; /workspace (${ws.length} rooms) lists no table`);
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  await realFlow(await startReal());
  await mockFlow();
  console.log(`TABLETOP PASS: TABLES on the spine; /tabletop and START A TABLE; WORK and TABLETOP each list their own kind only, BROWSE never a table, a public table joined from PUBLIC TABLES; a roll at the table lands live on the other tab; no dice in a workspace room (and the API's 409); /r/<table> goes to its page; ${WIDTHS.join(" and ")} px; mock mode (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("TABLETOP FAIL:", e instanceof Error ? e.stack : e, `(shots in ${outDir})`);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) {
    c.stopping = true;
    if (c.exitCode === null && c.pid) {
      if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
      else c.kill("SIGTERM");
    }
  }
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
