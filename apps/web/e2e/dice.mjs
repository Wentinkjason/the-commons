// What: browser check for TABLETOP-SPEC T1b, dice in the web, against the REAL API and in mock mode (the spec's
// tabletop.mjs steps 1, 2 and the T1 half of step 6; T2 adds the table's steps to its own check). Not part of `npm test`.
// 1. Avery types `/roll 2d6+3`: Blake's tab shows "Avery rolled 2d6+3" with two faces from 1 to 6 that add up with the 3,
//    without a reload. `/roll 31d6` shows "Up to 30 dice in one roll." under the box and keeps the text. `rolled 1d20: 20`
//    typed as chat reaches Blake as a chat bubble, not a roll line.
// 2. Avery opens the dice sheet (DICE), builds 1d20+5 adv (d20, +1 five times, ADV) and rolls: Blake's line shows two
//    d20s, one struck, "with advantage". The roll line offers no edit, delete or reaction.
// 6. At 344, 390, 768, 1024 and 1440 px: no sideways page scroll; at 344 and 390 the composer's textarea is at least
//    180 px wide and ends before SEND, the send row has no DICE button and typing `/` shows the hint line with a 44 px
//    DICE button; from 768 DICE sits left of SEND; the dice sheet is wholly on screen with every button at least 44 px,
//    its seven dice in two rows below 768 and one row from 768, and Escape closes it; tapping a roll line opens the
//    provenance dialog ("Rolled by the server at ... Nobody can change this result."), wholly on screen.
// 7 (mock, VITE_MOCK on): the mock table's two seeded rolls draw as roll lines; steps 1 and 2 by the mock's rules; the sheet at 390.
// SPACES-SPEC TT1 (2026-12-04): dice live at a table, so every roll here is in a table room: Avery starts one from
// /tabletop's START A TABLE, Blake joins by its invite link (the invite opens /r/<id>, which goes to /tabletop/<tid>), and
// mock mode rolls at "The Sunken Library" (/tabletop/7KQ2M9AB), which holds the seeded rolls that were in #arcade.
// Why: T1b's "done" is used in a browser (the rules themselves are unit-tested: dice-command, dice-builder, dice-line,
// mock-dice, room-feed.roll).
// How: like boards.mjs it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview` take
// free ephemeral ports (never a protected one); Chrome runs headless on throwaway profiles in temp folders (through
// lib/load-screen.mjs, which loads lib/chrome.mjs); at the end it stops only the processes it started, by pid.
// Run:   node apps/web/e2e/dice.mjs        (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: dice-<width>.png (the sheet open), dice-feed-1440.png, dice-proof-390.png and dice-mock-390.png in a temp
// folder whose path is printed (kept). Prints "DICE PASS: ..." or "DICE FAIL: ...".
// What makes it stale: the composer's markup (textarea[aria-label^="Message #"], .send), the dice classes (.dice-btn-row,
// .dice-btn-hint, .dice-sheet, .dice-die, .dice-roll, .dice-proof), or T2b's turn strip moving the phone's DICE button.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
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
const outDir = mkdtempSync(join(tmpdir(), "commons-dice-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const TOO_MANY = "Up to 30 dice in one roll."; // packages/shared ROLL_TOO_MANY

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[dice ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-dice-${label}-`)); temps.push(d); return d; };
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
  await page.type('input[type="password"]', "dice-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

const subscribed = (page, roomId) =>
  page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && Array.isArray(f.roomIds) && f.roomIds.includes(id)), { timeout: T }, roomId);

const BOX = 'textarea[aria-label^="Message #"]';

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

/** The newest roll line for `dice` on this page: who and faces and total, read from the line itself. */
async function rollLineOf(page, dice, count = 1) {
  await page.waitForFunction((d, n) => document.querySelectorAll(`.dice-roll[data-dice="${d}"]`).length >= n, { timeout: T }, dice, count);
  return page.evaluate((d) => {
    const all = document.querySelectorAll(`.dice-roll[data-dice="${d}"]`);
    const el = all[all.length - 1];
    const faces = [...el.querySelectorAll(".dice-face")].map((f) => ({ v: Number(f.dataset.face), dropped: f.classList.contains("dropped"), tag: f.tagName }));
    const line = el.closest(".dice-line");
    return {
      who: el.querySelector(".dice-visual > b")?.textContent, what: el.querySelector(".dice-what")?.textContent,
      total: Number(el.querySelector(".dice-total")?.textContent.replace(/[^-\d]/g, "")), faces,
      mode: el.querySelector(".dice-mode")?.textContent ?? "", said: el.querySelector(".dice-sr")?.textContent,
      buttons: [...line.querySelectorAll("button")].length, actions: !!line.closest("article") || !!line.querySelector(".msg-actions, .react, .picker"),
    };
  }, dice);
}

/** Steps 1 and 2 with `A` rolling and `B` (maybe the same page) watching. `name` is A's display name. */
async function steps12(A, B, name) {
  // Step 1: /roll 2d6+3 reaches B live.
  const before = await B.page.$$eval('.dice-roll[data-dice="2d6+3"]', (els) => els.length);
  await typeAndSend(A.page, "/roll 2d6+3");
  const r = await rollLineOf(B.page, "2d6+3", before + 1);
  const sum = r.faces.reduce((n, f) => n + f.v, 0);
  if (r.who !== name || r.what !== "rolled 2d6+3") throw new Error(`step 1: line reads ${JSON.stringify(r)}`);
  if (r.faces.length !== 2 || r.faces.some((f) => f.v < 1 || f.v > 6) || r.total !== sum + 3) throw new Error(`step 1: faces don't add up ${JSON.stringify(r)}`);
  if (!r.said?.startsWith(`${name} rolled 2d6+3: `)) throw new Error(`step 1: screen reader sentence "${r.said}"`);
  await A.page.waitForFunction((s) => document.querySelector(s).value === "", { timeout: T }, BOX);
  log(`step 1: "${r.said}" on the other tab, box cleared`);

  // /roll 31d6: the sentence under the box, text kept.
  await typeAndSend(A.page, "/roll 31d6");
  await A.page.waitForFunction((t) => document.querySelector(".compose-error")?.textContent === t, { timeout: T }, TOO_MANY);
  const kept = await A.page.$eval(BOX, (el) => el.value);
  if (kept !== "/roll 31d6") throw new Error(`step 1: the box holds "${kept}" after a refused roll`);
  await clearBox(A.page);
  log(`step 1: /roll 31d6 says "${TOO_MANY}" and keeps the text`);

  // Chat that reads like a roll is chat.
  const fake = `rolled 1d20: 20 (${Date.now() % 1000})`;
  await typeAndSend(A.page, fake);
  await B.page.waitForFunction((t) => [...document.querySelectorAll("article.msg .body")].some((b) => b.textContent === t), { timeout: T }, fake);
  const fakeRoll = await B.page.evaluate((t) => [...document.querySelectorAll(".dice-line")].some((l) => l.textContent.includes(t)), fake);
  if (fakeRoll) throw new Error("step 1: chat text drew as a roll line");
  log("step 1: chat reading 'rolled 1d20: 20' is a chat bubble on the other tab");

  // Step 2: the sheet builds 1d20+5 adv.
  const beforeAdv = await B.page.$$eval('.dice-roll[data-dice="1d20+5 adv"]', (els) => els.length);
  await openSheet(A.page);
  await A.page.click('.dice-die[aria-label="Add a d20"]');
  for (let i = 0; i < 5; i++) await A.page.click('.dice-stepbtn[aria-label="Add 1"]');
  await clickText(A.page, ".dice-toggle", "ADV");
  const words = await A.page.$eval(".dice-words", (el) => el.textContent);
  if (words !== "1d20 + 5 with advantage") throw new Error(`step 2: the sheet says "${words}"`);
  await clickText(A.page, ".dice-go", "ROLL");
  await A.page.waitForFunction(() => !document.querySelector(".dice-sheet"), { timeout: T });
  const adv = await rollLineOf(B.page, "1d20+5 adv", beforeAdv + 1);
  const struck = adv.faces.filter((f) => f.dropped);
  const keptFace = adv.faces.find((f) => !f.dropped);
  if (adv.faces.length !== 2 || struck.length !== 1 || struck[0].tag !== "S" || keptFace.v < struck[0].v) throw new Error(`step 2: faces ${JSON.stringify(adv.faces)}`);
  if (adv.mode !== "with advantage" || adv.total !== keptFace.v + 5) throw new Error(`step 2: line ${JSON.stringify(adv)}`);
  if (adv.buttons !== 1 || adv.actions) throw new Error(`step 2: the roll line offers more than its own button ${JSON.stringify(adv)}`);
  log(`step 2: sheet rolled 1d20+5 adv: "${adv.said}", one die struck, no edit, delete or reaction`);
}

/** The visible DICE button: in the send row from 768, on the `/` hint line below it. */
async function openSheet(page) {
  const wide = await page.evaluate(() => innerWidth >= 768);
  if (!wide) {
    await page.click(BOX);
    await page.type(BOX, "/");
    await page.waitForSelector(".dice-hint .dice-btn-hint", { visible: true });
    await page.click(".dice-btn-hint");
  } else {
    await page.click(".dice-btn-row");
  }
  await page.waitForSelector(".dice-sheet", { visible: true });
}

async function closeSheet(page) {
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".dice-sheet"), { timeout: T });
  const v = await page.$eval(BOX, (el) => el.value);
  if (v) await clearBox(page);
}

/** Step 6 at one width; returns nothing, throws on the first fault. `shot` names the screenshot (or null). */
async function measure(page, width, shot) {
  await page.setViewport({ width, height: width < 700 ? 844 : 900 });
  await sleep(300);
  const base = await page.evaluate((box) => {
    const ta = document.querySelector(box).getBoundingClientRect();
    const send = document.querySelector(".compose-row .send").getBoundingClientRect();
    const row = document.querySelector(".dice-btn-row");
    const rowBox = row?.getBoundingClientRect();
    return {
      sideways: document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth,
      ta: { w: ta.width, r: ta.right }, send: { l: send.left, h: send.height },
      row: row ? { shown: getComputedStyle(row).display !== "none", r: rowBox.right, w: rowBox.width, h: rowBox.height } : null,
    };
  }, BOX);
  if (base.sideways) throw new Error(`${width}px: the page scrolls sideways`);
  if (base.ta.r > base.send.l + 0.5) throw new Error(`${width}px: the textarea runs under SEND ${JSON.stringify(base)}`);
  if (width < 768) {
    if (base.ta.w < 180) throw new Error(`${width}px: the textarea is ${base.ta.w}px wide (under 180)`);
    if (base.row?.shown) throw new Error(`${width}px: DICE is in the send row`);
  } else {
    if (!base.row?.shown || base.row.w < 44 || base.row.h < 44 || base.row.r > base.send.l + 0.5) throw new Error(`${width}px: DICE left of SEND ${JSON.stringify(base)}`);
  }

  await openSheet(page);
  const sheet = await page.evaluate(() => {
    const s = document.querySelector(".dice-sheet").getBoundingClientRect();
    const dice = [...document.querySelectorAll(".dice-die")].map((b) => b.getBoundingClientRect());
    const small = [...document.querySelectorAll(".dice-sheet button, .dice-btn-hint, .dice-btn-row")]
      .filter((b) => b.getClientRects().length && getComputedStyle(b).display !== "none")
      .map((b) => ({ t: b.textContent.trim(), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height }))
      .filter((b) => b.w < 44 - 0.5 || b.h < 44 - 0.5);
    return {
      box: { l: s.left, r: s.right, t: s.top, b: s.bottom }, w: innerWidth, h: innerHeight, rows: new Set(dice.map((d) => Math.round(d.top))).size,
      dice: dice.length, small, sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
  if (sheet.box.l < -0.5 || sheet.box.r > sheet.w + 0.5 || sheet.box.t < -0.5 || sheet.box.b > sheet.h + 0.5) throw new Error(`${width}px: the sheet is off screen ${JSON.stringify(sheet)}`);
  if (sheet.dice !== 7) throw new Error(`${width}px: ${sheet.dice} die buttons`);
  if (sheet.rows !== (width < 768 ? 2 : 1)) throw new Error(`${width}px: the dice sit in ${sheet.rows} rows`);
  if (sheet.small.length) throw new Error(`${width}px: buttons under 44 px ${JSON.stringify(sheet.small)}`);
  if (sheet.sideways) throw new Error(`${width}px: the page scrolls sideways with the sheet open`);
  if (shot) await page.screenshot({ path: join(outDir, `${shot}-${width}.png`) });
  await closeSheet(page);

  // The provenance dialog from the newest roll line.
  await page.evaluate(() => { const all = document.querySelectorAll(".dice-roll"); all[all.length - 1].scrollIntoView({ block: "center" }); });
  const lines = await page.$$(".dice-roll");
  await lines[lines.length - 1].click();
  await page.waitForSelector("dialog.dice-proof[open]");
  const proof = await page.evaluate(() => {
    const d = document.querySelector("dialog.dice-proof");
    const b = d.getBoundingClientRect();
    const close = d.querySelector("button").getBoundingClientRect();
    return { text: d.querySelector("p").textContent, l: b.left, r: b.right, t: b.top, b: b.bottom, w: innerWidth, h: innerHeight, cw: close.width, ch: close.height };
  });
  if (!/^Rolled by the server at .+\. Nobody can change this result\.$/.test(proof.text)) throw new Error(`${width}px: dialog says "${proof.text}"`);
  if (proof.l < 0 || proof.r > proof.w || proof.t < 0 || proof.b > proof.h || proof.cw < 44 || proof.ch < 44) throw new Error(`${width}px: dialog ${JSON.stringify(proof)}`);
  if (shot && width === 390) await page.screenshot({ path: join(outDir, "dice-proof-390.png") });
  await clickText(page, "dialog.dice-proof button", "CLOSE");
  await page.waitForFunction(() => !document.querySelector("dialog.dice-proof"), { timeout: T });
  log(`${width}px: no sideways scroll; textarea ${Math.round(base.ta.w)}px; DICE ${width < 768 ? "on the hint line" : "left of SEND"}; sheet on screen, dice in ${sheet.rows} row(s), every button 44 px; provenance dialog on screen`);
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
  const roomName = `dice ${String(stamp).slice(-4)}`; // a table's name (TT1)
  const A = await browserAt("avery", { width: 1440, height: 900 });
  const B = await browserAt("blake", { width: 1440, height: 900 });
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  await gotoReady(A.page, `${base}/tabletop`);
  await A.page.waitForSelector('.tabletop input[aria-label="Table name"]');
  await A.page.type('.tabletop input[aria-label="Table name"]', roomName);
  await clickText(A.page, ".tabletop button", "START");
  await A.page.waitForFunction(() => /^\/tabletop\/[0-9A-HJKMNP-TV-Z]{8}$/.test(location.pathname));
  const tablePath = new URL(A.page.url()).pathname;
  const roomId = (await A.page.evaluate(async (tid) => (await (await fetch(`/api/v1/tables/${tid}`)).json()).roomId, tablePath.split("/")[2]));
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
  await B.page.waitForFunction((p) => location.pathname === p, {}, tablePath); // /r/<table room> goes to its table page
  await subscribed(B.page, roomId);
  await subscribed(A.page, roomId);
  await B.page.evaluate(() => { window.__noReload = true; });
  await A.page.waitForSelector(BOX);
  log(`Avery and Blake share the table ${roomName} (${tablePath})`);

  // The hint line from the first "/".
  await A.page.click(BOX);
  await A.page.type(BOX, "/");
  await A.page.waitForFunction(() => document.querySelector(".dice-hint")?.textContent.includes("The server rolls; everyone sees the same result."), { timeout: T });
  await clearBox(A.page);

  await steps12(A, B, "Avery");
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's tab reloaded");
  await B.page.screenshot({ path: join(outDir, "dice-feed-1440.png") });

  for (const w of WIDTHS) await measure(A.page, w, "dice");
  const errs = [...A.errors, ...B.errors].filter((e) => !/401 \(Unauthorized\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 390, height: 844 });
  await gotoReady(M.page, `http://127.0.0.1:${port}/tabletop/7KQ2M9AB`); // TT1: the mock table
  await M.page.waitForSelector(".mock-tag");
  await M.page.waitForSelector(BOX);
  // TT1: the table's room opens once the shell's lists have found it by its short id; its feed follows.
  await M.page.waitForFunction(() => document.querySelectorAll(".dice-roll").length >= 2, { timeout: T }).catch(() => undefined);
  const seeded = await M.page.$$eval(".dice-roll", (els) => els.map((e) => e.dataset.dice));
  if (seeded.join(",") !== "1d20+5 adv,2d6+3") throw new Error(`mock: the table's seeded rolls ${JSON.stringify(seeded)}`);
  log("mock: the mock table's two seeded rolls draw as roll lines");
  await steps12(M, M, "Jason");
  for (const w of [344, 390, 1440]) await measure(M.page, w, null);
  await M.page.setViewport({ width: 390, height: 844 });
  await sleep(200);
  await openSheet(M.page);
  await M.page.click('.dice-die[aria-label="Add a d6"]');
  await M.page.click('.dice-die[aria-label="Add a d6"]');
  await M.page.click('.dice-die[aria-label="Add a d4"]');
  await M.page.screenshot({ path: join(outDir, "dice-mock-390.png") });
  await closeSheet(M.page);
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  await realFlow(await startReal());
  await mockFlow();
  console.log(`DICE PASS: /roll and the sheet roll on the server and land live on the other tab; refusals keep the text; chat stays chat; the line, the sheet and the dialog fit at ${WIDTHS.join(", ")} px; mock mode (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("DICE FAIL:", e instanceof Error ? e.stack : e, `(shots in ${outDir})`);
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
