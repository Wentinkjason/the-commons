// What: browser check for PHASE3-SPEC B5, assignees in the browser, against the REAL API, plus mock mode. Two people
// share a room and its board; the room also holds two of Avery's agents, Scout (scope `mentions`) and Atlas (scope
// `full`). Avery opens a card and assigns Blake from the ASSIGN TO list (people and agents in two named groups); Blake's
// board, a second session, shows "Assigned to Blake" under the card with no reload, Blake's bell counts one and says who
// assigned which card, and Blake's MY CARDS lists it with its board. Avery picks Scout: the control says "Assigning
// lets this agent read this card and its comments." before anything is pressed; picking Atlas (scope `full`) takes
// the sentence away. She assigns Scout, and the sentence is checked for truth with Scout's own key: its GET of the
// card is 404 before, 200 after, and 404 again once she removes it. REMOVE takes Blake off: Blake's board line and MY
// CARDS follow live. Blake's open card dialog shows a new assignee arrive without a reload. The keyboard alone assigns
// (Tab to the list, arrow down, Tab, Enter). At Jason's five widths (344, 390, 768, 1024, 1440) and on Blake's phone
// (390, touch) the board with its assigned lines, MY CARDS and the dialog with its assignees and the sentence never
// scroll sideways, and every button and the list are at least 40 px tall. Mock mode: assign, the sentence, remove, MY
// CARDS, by the mock's rules.
// Why: B5's "done" is this check (the rules themselves are tested in apps/api/src/boards/assignees.test.ts and
// assignees-live.test.ts, the page's words in live/assignees.test.ts, the mock in api/mock-boards.test.ts).
// How: as cards.mjs: NO fixed port (the API on a fresh temp PGLITE_DIR and `vite preview` on free ephemeral ports it
// picks, never a protected one); Chrome headless on throwaway profiles, launched only through lib/chrome.mjs (loaded by
// lib/load-screen.mjs); at the end it stops only the processes it started, by pid, and removes its temp folders. The
// agents are made and brought into the room through the API from Avery's signed-in page (their own pages are checked by
// agents.mjs and agents-in-rooms.mjs).
// Run:   node apps/web/e2e/assignees.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/assignees.mjs --mockups    (also copy assignees-desktop.png and assignees-phone.png to docs/mockups)
// Output: assignees-desktop.png, assignees-phone.png and assignees-<width>.png in a temp folder whose path is printed
// (kept); with --mockups the first two are also written to docs/mockups. Prints "ASSIGNEES PASS: ..." or "ASSIGNEES FAIL: ...".
// Stale when: the labels change (selectors are aria-labels, button text and the board page's classes), the sentence
// changes (live/assignees.ts SCOPE_SENTENCE). B6's COMMENTS section of the dialog is measured by card-comments.mjs.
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
const outDir = mkdtempSync(join(tmpdir(), "commons-assignees-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const SENTENCE = "Assigning lets this agent read this card and its comments.";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[assignees ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-assignees-${label}-`)); temps.push(d); return d; };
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
  await page.type('input[type="password"]', "assignees-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every element matching `sel` (at least one) has a size and lies wholly across the viewport; `minHeight` when given. */
async function across(page, sel, what, minHeight = 0) {
  const boxes = await page.$$eval(sel, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, h: b.height, w: innerWidth, vis: b.width > 0 && b.height > 0 };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const r of boxes) {
    if (!r.vis) throw new Error(`${what}: ${sel} has no size`);
    if (r.l < -0.5 || r.r > r.w + 0.5) throw new Error(`${what}: ${sel} at [${r.l},${r.r}] outside 0..${r.w}`);
    if (r.h < minHeight - 0.5) throw new Error(`${what}: ${sel} is ${r.h}px tall, under ${minHeight}`);
  }
}

const textIn = (page, sel, text) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout: T }, sel, text);
const subscribed = (page, roomId) =>
  page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && Array.isArray(f.roomIds) && f.roomIds.includes(id)), { timeout: T }, roomId);

/** Tab from the top of the page until the focused element matches `want` (aria-label or text), at most `max` presses. */
async function tabTo(page, want, max = 160) {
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

/** One API call from a signed-in page (its cookie, the write header): {status, json}. Setup only, never the thing checked. */
const call = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, {
    method: m, credentials: "include",
    headers: { "x-commons": "1", ...(b ? { "content-type": "application/json" } : {}) }, ...(b ? { body: JSON.stringify(b) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}, method, path, body);

/** The ASSIGN TO list in the open card dialog: its groups, and each option's value and words. */
const choicesIn = (page) => page.$$eval(".modal .card-assign select optgroup", (groups) => groups.map((g) => ({
  group: g.label, options: [...g.querySelectorAll("option")].map((o) => ({ value: o.value, text: o.textContent })),
})));
/** Pick the option whose words start with `name` in the dialog's ASSIGN TO list. */
async function pick(page, name) {
  await page.waitForSelector(".modal .card-assign select");
  const all = (await choicesIn(page)).flatMap((g) => g.options);
  const hit = all.find((o) => o.text === name || o.text.startsWith(`${name} (`));
  if (!hit) throw new Error(`ASSIGN TO has no "${name}" (it has: ${all.map((o) => o.text).join(" | ")})`);
  await page.select(".modal .card-assign select", hit.value);
  return hit;
}
/** The dialog's ASSIGNED TO rows, as "name: kind". */
const assigneeRows = (page) => page.$$eval(".modal .card-assignee", (rows) => rows.map((r) =>
  `${r.querySelector(".card-assignee-name")?.textContent}: ${r.querySelector(".card-assignee-kind")?.textContent}`));
const rowsAre = (page, want) => page.waitForFunction((w) => {
  const rows = [...document.querySelectorAll(".modal .card-assignee")].map((r) =>
    `${r.querySelector(".card-assignee-name")?.textContent}: ${r.querySelector(".card-assignee-kind")?.textContent}`);
  return JSON.stringify(rows) === JSON.stringify(w);
}, { timeout: T }, want);
/** The "Assigned to ..." line under the card titled `title` on the board (null when there is none). */
const boardLineIs = (page, title, want) => page.waitForFunction((t, w) => {
  const card = [...document.querySelectorAll(".col-card")].find((c) => c.querySelector(".card-chip-title")?.textContent === t);
  return !!card && (card.querySelector(".card-chip-assigned")?.textContent ?? null) === w;
}, { timeout: T }, title, want);
const noteShown = (page) => page.evaluate(() => document.querySelector(".modal .card-assign-note")?.textContent ?? null);

async function realFlow({ base }) {
  const stamp = Date.now();
  const roomName = `hand room ${String(stamp).slice(-4)}`;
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

  // Avery's two agents, brought into the room through the API: Scout reads only what is addressed to it, Atlas everything.
  const agents = {};
  for (const [name, scope] of [["Scout", "mentions"], ["Atlas", "full"]]) {
    const made = await call(A.page, "POST", "agents", { name: `${name} ${String(stamp).slice(-5)}` });
    if (made.status !== 201) throw new Error(`make agent ${name}: ${made.status} ${JSON.stringify(made.json)}`);
    const id = made.json.agent.id;
    const added = await call(A.page, "POST", `rooms/${roomId}/agents`, { agentId: id });
    if (added.status !== 201) throw new Error(`add agent ${name}: ${added.status} ${JSON.stringify(added.json)}`);
    const scoped = await call(A.page, "PATCH", `rooms/${roomId}/agents/${id}`, { scope });
    if (scoped.status !== 200) throw new Error(`scope agent ${name}: ${scoped.status} ${JSON.stringify(scoped.json)}`);
    agents[name] = { id, key: made.json.key, name: made.json.agent.name };
  }
  /** The card as Scout's own key reads it: the HTTP status (the sentence's promise, checked from the agent's side). */
  const scoutReads = async (cardId) => (await fetch(`${base}/api/v1/cards/${cardId}`, { headers: { authorization: `Bearer ${agents.Scout.key}` } })).status;

  // Avery makes a board and a card; both people on the board (Blake's page must not reload from here on).
  await gotoReady(A.page, `${base}/r/${roomId}/board`);
  await clickText(A.page, "button", "+ NEW KANBAN BOARD");
  await A.page.waitForSelector(".board-form input");
  await A.page.type(".board-form input", "Hands");
  await A.page.click(".board-form button[type=submit]");
  await A.page.waitForFunction((id) => new RegExp(`^/r/${id}/board/[0-9a-f-]{36}$`).test(location.pathname), {}, roomId);
  const boardId = A.page.url().split("/board/")[1];
  await addCard(A.page, "To do", "Fix the hinge");
  await addCard(A.page, "To do", "Order the screws");
  const hrefs = await A.page.$$eval(".board-card", (els) => els.map((el) => [el.querySelector(".card-chip-title").textContent, el.getAttribute("href")]));
  const cardHref = hrefs.find(([t]) => t === "Fix the hinge")[1];
  const cardId = cardHref.split("/card/")[1];
  await gotoReady(B.page, `${base}/r/${roomId}/board/${boardId}`);
  await textIn(B.page, ".board-name", "Hands");
  await subscribed(B.page, roomId);
  await B.page.evaluate(() => { window.__noReload = true; });
  await boardLineIs(B.page, "Fix the hinge", null);
  log(`Avery and Blake on board ${boardId} in #${roomName}; agents ${agents.Scout.name} (mentions) and ${agents.Atlas.name} (full) in the room`);

  // Avery opens the card: nobody assigned; the list offers people and agents in two named groups, told apart in words.
  await A.page.click(`a.board-card[href="${cardHref}"]`);
  await A.page.waitForSelector('.modal[role="dialog"] .card-assignees');
  await textIn(A.page, ".modal .card-assignees", "Nobody yet.");
  const groups = await choicesIn(A.page);
  if (JSON.stringify(groups.map((g) => g.group)) !== JSON.stringify(["People", "Agents"])) throw new Error(`ASSIGN TO groups: ${JSON.stringify(groups)}`);
  const words = groups.map((g) => g.options.map((o) => o.text));
  if (JSON.stringify(words[0]) !== JSON.stringify(["Avery", "Blake"])) throw new Error(`People: ${words[0]}`);
  if (JSON.stringify(words[1]) !== JSON.stringify([`${agents.Atlas.name} (agent of Avery)`, `${agents.Scout.name} (agent of Avery)`])) throw new Error(`Agents: ${words[1]}`);
  if (await A.page.$eval(".modal .card-assign-go", (b) => !b.disabled)) throw new Error("ASSIGN is pressable with nobody picked");

  // Assign a person: no sentence for a person; Blake's board shows it live, Blake's bell counts it, MY CARDS lists it.
  await pick(A.page, "Blake");
  if (await noteShown(A.page)) throw new Error("the scope sentence showed for a person");
  await A.page.click(".modal .card-assign-go");
  await rowsAre(A.page, ["Blake: person"]);
  await boardLineIs(B.page, "Fix the hinge", "Assigned to Blake");
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  await B.page.waitForFunction(() => document.querySelector(".nbell-badge")?.textContent === "1", { timeout: T });
  await B.page.click(".nbell-btn");
  await B.page.waitForSelector(".nbell-item.unread");
  const bellLine = await B.page.$eval(".nbell-item", (el) => el.textContent);
  if (!bellLine.includes("Avery") || !bellLine.includes("assigned you card #1 in") || !bellLine.includes("Fix the hinge")) throw new Error(`Blake's bell: ${bellLine}`);
  await B.page.click('button[aria-label="Close notifications"]');
  await clickText(B.page, "button", "MY CARDS");
  await B.page.waitForSelector(".my-cards .my-card");
  const mine = await B.page.$$eval(".my-cards .my-card", (els) => els.map((e) => e.textContent.replace(/\s+/g, " ").trim()));
  if (JSON.stringify(mine) !== JSON.stringify(["#1 Fix the hinge on Hands"])) throw new Error(`Blake's MY CARDS: ${JSON.stringify(mine)}`);
  log(`Avery assigned Blake; Blake's board said "Assigned to Blake" with no reload, the bell said "${bellLine.replace(/\s+/g, " ").trim().slice(0, 70)}", MY CARDS listed the card`);

  // Assign an agent: the sentence shows for Scout (scope mentions) before anything is pressed, and not for Atlas (full).
  if ((await scoutReads(cardId)) !== 404) throw new Error("Scout could read the card before it was assigned");
  await pick(A.page, agents.Scout.name);
  await A.page.waitForSelector(".modal .card-assign-note");
  if ((await noteShown(A.page)) !== SENTENCE) throw new Error(`the scope sentence reads: ${await noteShown(A.page)}`);
  await A.page.screenshot({ path: join(outDir, "assignees-desktop.png") });
  await pick(A.page, agents.Atlas.name);
  await A.page.waitForFunction(() => !document.querySelector(".modal .card-assign-note"), { timeout: T });
  await pick(A.page, agents.Scout.name);
  await A.page.waitForSelector(".modal .card-assign-note");
  await A.page.click(".modal .card-assign-go");
  await rowsAre(A.page, ["Blake: person", `${agents.Scout.name}: agent of Avery`]);
  if (await noteShown(A.page)) throw new Error("the sentence stayed after the assignment");
  if ((await scoutReads(cardId)) !== 200) throw new Error("Scout can't read the card it was assigned");
  await boardLineIs(B.page, "Fix the hinge", `Assigned to Blake and ${agents.Scout.name}`);
  log(`the sentence showed for ${agents.Scout.name} (mentions) and not for ${agents.Atlas.name} (full); assigned, ${agents.Scout.name}'s own key read the card (404 before, 200 after)`);

  // Unassign: REMOVE beside each assignee. Blake's board line and MY CARDS follow live; Scout loses the card.
  await A.page.click(`.modal button[aria-label="Remove Blake from this card"]`);
  await rowsAre(A.page, [`${agents.Scout.name}: agent of Avery`]);
  await boardLineIs(B.page, "Fix the hinge", `Assigned to ${agents.Scout.name}`);
  await textIn(B.page, ".my-cards", "No cards in this room are assigned to you.");
  await A.page.click(`.modal button[aria-label="Remove ${agents.Scout.name} from this card"]`);
  await rowsAre(A.page, []);
  await textIn(A.page, ".modal .card-assignees", "Nobody yet.");
  await boardLineIs(B.page, "Fix the hinge", null);
  if ((await scoutReads(cardId)) !== 404) throw new Error("Scout can still read the card after it was removed");
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  log(`REMOVE took Blake and ${agents.Scout.name} off: Blake's board and MY CARDS followed with no reload; ${agents.Scout.name}'s key reads 404 again`);

  // Blake's open card dialog (opened through the app, so still no reload) shows an assignee arrive live.
  await clickText(B.page, "button", "MY CARDS"); // close the panel
  await B.page.click(`a.board-card[href="${cardHref}"]`);
  await B.page.waitForSelector('.modal[role="dialog"] .card-assignees');
  await textIn(B.page, ".modal .card-assignees", "Nobody yet.");
  await pick(A.page, "Blake");
  await A.page.click(".modal .card-assign-go");
  await rowsAre(B.page, ["Blake: person"]);
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  log("Blake's open card dialog showed the new assignee with no reload");

  // The keyboard alone: Tab to the list, arrow down to the first member, Tab to ASSIGN, Enter.
  await tabTo(A.page, "Assign to");
  await A.page.keyboard.press("ArrowDown");
  const picked = await A.page.$eval(".modal .card-assign select", (s) => s.selectedOptions[0]?.textContent ?? "");
  if (picked !== "Avery") throw new Error(`keyboard: arrow down picked "${picked}", not the first member`);
  await A.page.keyboard.press("Tab");
  const onButton = await A.page.evaluate(() => document.activeElement?.textContent ?? "");
  if (onButton !== "ASSIGN") throw new Error(`keyboard: Tab from the list landed on "${onButton}"`);
  await A.page.keyboard.press("Enter");
  await rowsAre(A.page, ["Blake: person", "Avery: person"]);
  await boardLineIs(B.page, "Fix the hinge", "Assigned to Blake and Avery");
  log("keyboard: Tab to ASSIGN TO, arrow down, Tab, Enter assigned Avery");

  // The five widths: the board (assigned lines, MY CARDS open) and the card dialog with its assignees and the sentence.
  await pick(A.page, agents.Scout.name);
  await A.page.click(".modal .card-assign-go");
  await rowsAre(A.page, ["Blake: person", "Avery: person", `${agents.Scout.name}: agent of Avery`]);
  mkdirSync(outDir, { recursive: true });
  const report = [];
  for (const w of WIDTHS) {
    await A.page.setViewport({ width: w, height: w <= 390 ? 800 : 900 });
    await gotoReady(A.page, `${base}/r/${roomId}/board/${boardId}`);
    await A.page.waitForFunction(() => document.querySelectorAll(".board-card").length === 2, { timeout: T });
    await boardLineIs(A.page, "Fix the hinge", "Assigned to Blake, Avery and 1 more");
    await clickText(A.page, "button", "MY CARDS");
    await A.page.waitForSelector(".my-cards .my-card");
    await sleep(200);
    await noSidewaysScroll(A.page, `board ${w}`);
    for (const sel of [".board-col", ".board-card", ".card-chip-assigned", ".my-cards", ".my-cards .my-card"]) await across(A.page, sel, `board ${w}`);
    await across(A.page, ".my-cards-toggle", `board ${w}`, 40);
    await A.page.screenshot({ path: join(outDir, `assignees-board-${w}.png`) });
    // The dialog, opened through MY CARDS (the list's link is the card's address).
    await A.page.click(".my-cards .my-card");
    await A.page.waitForFunction((h) => location.pathname === h, { timeout: T }, cardHref);
    await A.page.waitForSelector('.modal[role="dialog"] .card-assignee');
    await pick(A.page, agents.Atlas.name);
    if (await noteShown(A.page)) throw new Error(`the sentence showed for ${agents.Atlas.name} (full) at ${w}`);
    // Scout comes off and is picked again, so the sentence is on the page when it is measured.
    await A.page.click(`.modal button[aria-label="Remove ${agents.Scout.name} from this card"]`);
    await rowsAre(A.page, ["Blake: person", "Avery: person"]);
    await pick(A.page, agents.Scout.name);
    await A.page.waitForSelector(".modal .card-assign-note");
    await sleep(150);
    await noSidewaysScroll(A.page, `card dialog ${w}`);
    for (const sel of ['.modal[role="dialog"]', ".modal .card-assignees", ".modal .card-assignee", ".modal .card-assign-note"]) await across(A.page, sel, `card dialog ${w}`);
    for (const sel of [".modal .card-assignee-remove", ".modal .card-assign select", ".modal .card-assign-go"]) await across(A.page, sel, `card dialog ${w}`, 40);
    await A.page.evaluate(() => document.querySelector(".modal .card-assignees")?.scrollIntoView({ block: "center" }));
    await A.page.screenshot({ path: join(outDir, `assignees-${w}.png`) });
    await A.page.click(".modal .card-assign-go");
    await rowsAre(A.page, ["Blake: person", "Avery: person", `${agents.Scout.name}: agent of Avery`]);
    report.push(`${w}px`);
  }

  // Blake's phone (390, touch): the board with its assigned line and MY CARDS, then the dialog; taps, not clicks.
  await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(B.page, `${base}/r/${roomId}/board/${boardId}`);
  await B.page.waitForFunction(() => document.querySelectorAll(".board-card").length === 2, { timeout: T });
  await boardLineIs(B.page, "Fix the hinge", "Assigned to Blake, Avery and 1 more");
  await B.page.tap(".my-cards-toggle");
  await B.page.waitForSelector(".my-cards .my-card");
  await noSidewaysScroll(B.page, "Blake's phone board");
  for (const sel of [".card-chip-assigned", ".my-cards .my-card"]) await across(B.page, sel, "Blake's phone board");
  await across(B.page, ".my-cards-toggle", "Blake's phone board", 44);
  await across(B.page, ".my-cards .my-card", "Blake's phone board", 44);
  await B.page.tap(".my-cards .my-card");
  await B.page.waitForSelector('.modal[role="dialog"] .card-assignee');
  await B.page.tap(`.modal button[aria-label="Remove ${agents.Scout.name} from this card"]`);
  await rowsAre(B.page, ["Blake: person", "Avery: person"]);
  await pick(B.page, agents.Scout.name);
  await B.page.waitForSelector(".modal .card-assign-note");
  if ((await noteShown(B.page)) !== SENTENCE) throw new Error(`Blake's phone: the sentence reads ${await noteShown(B.page)}`);
  await noSidewaysScroll(B.page, "Blake's phone dialog");
  for (const sel of ['.modal[role="dialog"]', ".modal .card-assignee", ".modal .card-assign-note"]) await across(B.page, sel, "Blake's phone dialog");
  for (const sel of [".modal .card-assignee-remove", ".modal .card-assign select", ".modal .card-assign-go"]) await across(B.page, sel, "Blake's phone dialog", 44);
  await B.page.evaluate(() => document.querySelector(".modal .card-assignees")?.scrollIntoView({ block: "center" }));
  await B.page.screenshot({ path: join(outDir, "assignees-phone.png") });
  await B.page.tap(".modal .card-assign-go");
  await rowsAre(B.page, ["Blake: person", "Avery: person", `${agents.Scout.name}: agent of Avery`]);
  log(`five widths (${report.join(", ")}) and Blake's phone (390, touch): the board's assigned lines, MY CARDS and the dialog's assignees, list, buttons and sentence with no sideways scroll`);

  for (const who of [A, B]) {
    // Expected console line: the signed-out GET /me before sign-up (401). Anything else fails.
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
  await gotoReady(M.page, `${mbase}/r/r_hand/board`);
  await M.page.waitForSelector(".mock-tag");
  await clickText(M.page, "button", "+ NEW KANBAN BOARD");
  await M.page.type(".board-form input", "Mock board");
  await M.page.click(".board-form button[type=submit]");
  await textIn(M.page, ".board-name", "Mock board");
  await addCard(M.page, "To do", "Mock card");
  // The mock lives in the page: open the card through the app (a link click), not a fresh load.
  await M.page.click(".board-card");
  await M.page.waitForSelector('.modal[role="dialog"] .card-assignees');
  await textIn(M.page, ".modal .card-assignees", "Nobody yet.");
  const groups = await choicesIn(M.page);
  if (JSON.stringify(groups.map((g) => g.group)) !== JSON.stringify(["People", "Agents"])) throw new Error(`mock ASSIGN TO groups: ${JSON.stringify(groups)}`);
  // The mock's #hand-project: Sam is a person; Bolt is an agent on since_join; Ren is an agent on full.
  const person = groups[0].options.find((o) => o.text === "Sam");
  const agent = groups[1].options.find((o) => o.text.startsWith("Bolt ("));
  const fullAgent = groups[1].options.find((o) => o.text.startsWith("Ren ("));
  if (!person || !agent || !fullAgent) throw new Error(`mock ASSIGN TO: ${JSON.stringify(groups)}`);
  await M.page.select(".modal .card-assign select", person.value);
  if (await noteShown(M.page)) throw new Error("mock: the sentence showed for a person");
  await M.page.click(".modal .card-assign-go");
  await rowsAre(M.page, ["Sam: person"]);
  await M.page.select(".modal .card-assign select", fullAgent.value);
  if (await noteShown(M.page)) throw new Error("mock: the sentence showed for an agent on full scope");
  await M.page.select(".modal .card-assign select", agent.value);
  await M.page.waitForSelector(".modal .card-assign-note");
  if ((await noteShown(M.page)) !== SENTENCE) throw new Error(`mock: the sentence reads ${await noteShown(M.page)}`);
  await M.page.click(".modal .card-assign-go");
  await M.page.waitForFunction(() => document.querySelectorAll(".modal .card-assignee").length === 2, { timeout: T });
  await M.page.click('.modal button[aria-label="Remove Sam from this card"]');
  await M.page.waitForFunction(() => document.querySelectorAll(".modal .card-assignee").length === 1, { timeout: T });
  // Myself, then MY CARDS on the board behind the dialog.
  const me = (await choicesIn(M.page))[0].options.find((o) => o.text === "Jason");
  if (!me) throw new Error("mock ASSIGN TO: I am not in the list");
  await M.page.select(".modal .card-assign select", me.value);
  await M.page.click(".modal .card-assign-go");
  await M.page.waitForFunction(() => document.querySelectorAll(".modal .card-assignee").length === 2, { timeout: T });
  await M.page.keyboard.press("Escape");
  await M.page.waitForFunction(() => !document.querySelector('.modal[role="dialog"]'), { timeout: T });
  await M.page.waitForFunction(() => document.querySelector(".card-chip-assigned")?.textContent?.startsWith("Assigned to "), { timeout: T });
  await clickText(M.page, "button", "MY CARDS");
  await textIn(M.page, ".my-cards .my-card", "Mock card");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  log("mock mode: a person and an agent assigned (the sentence for the agent), one removed, MY CARDS listed my card");
}

let failed = false;
try {
  log(`screenshots go to ${outDir}${mockups ? ` (and assignees-desktop.png, assignees-phone.png to ${mockups})` : ""}`);
  await realFlow(await startReal());
  await mockFlow();
  if (mockups) {
    mkdirSync(mockups, { recursive: true });
    for (const f of ["assignees-desktop.png", "assignees-phone.png"]) copyFileSync(join(outDir, f), join(mockups, f));
  }
  console.log(`ASSIGNEES PASS: one person assigned another and the second session saw it with no reload (board, bell, MY CARDS); assigning an agent with a narrow scope showed "${SENTENCE}" and the agent's own key read the card only while assigned; REMOVE took people and agents off live; an open dialog followed; keyboard alone assigns; five widths and a phone with no sideways scroll; mock mode follows. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("ASSIGNEES FAIL:", e instanceof Error ? e.stack : e);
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
