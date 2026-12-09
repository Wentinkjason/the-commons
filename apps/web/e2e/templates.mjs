// What: browser check for TEMPLATES-SPEC T1, site templates on + NEW KANBAN BOARD, against the REAL API, plus mock mode. Two
// people share a room that already has one board, so both pages show the board picker. Avery presses + NEW KANBAN BOARD,
// picks "Plan a build" under "Start from", sees the preview say its five columns and six cards, keeps the name the pick
// filled in, presses CREATE, and sees five columns and cards #1 to #6. Blake, on the room's board page, sees the new
// board in the picker without reloading, opens it and sees the same six cards. Avery opens card #2: its text is the
// checklist as typed. The keyboard alone makes a board: Tab to + NEW KANBAN BOARD, Enter, type a name, Tab to "Start from",
// arrow to "Run a campaign", Tab to CREATE, Enter. At Jason's five widths (344, 390, 768, 1024, 1440) the form, its
// preview and the new board draw with no sideways scroll, and on a phone the five columns stack one across. Blake's
// phone (390, touch) picks "Plan a print". Mock mode: /r/r_hand/board typed, a templated board made, its cards drawn.
// Why: T1's "done" is this check (the rules themselves are tested in apps/api/src/boards/templates.test.ts and
// templates-live.test.ts, the mock in api/mock-boards.test.ts, the name rule in components/new-board-form.test.ts).
// How: as boards.mjs: NO fixed port (the API on a fresh temp PGLITE_DIR and `vite preview` on free ephemeral ports it
// picks, never a protected one); Chrome headless on throwaway profiles, launched only through lib/chrome.mjs (loaded
// by lib/load-screen.mjs); at the end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/templates.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/templates.mjs --mockups    (also copy templates-desktop.png and templates-phone.png to docs/mockups)
// Output: templates-desktop.png, templates-phone.png and templates-<width>.png in a temp folder whose path is printed
// (kept); with --mockups the first two are also written to docs/mockups. Prints "TEMPLATES PASS: ..." or
// "TEMPLATES FAIL: ...".
// Stale when: the owner changes a template's words (the names, columns and card counts below come from
// packages/shared templates.ts, read from its built copy), the form's classes or labels change (.board-new, its select,
// .board-preview), or + NEW KANBAN BOARD moves.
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
import { siteTemplate, templatePreview } from "@commons/shared";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const mockups = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : undefined;
const outDir = mkdtempSync(join(tmpdir(), "commons-templates-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const BUILD = siteTemplate("plan-a-build");
const CAMPAIGN = siteTemplate("run-a-campaign");
const PRINT = siteTemplate("plan-a-print");
const colNames = (t) => t.columns.map((c) => c.name).join(",");

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[templates ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-templates-${label}-`)); temps.push(d); return d; };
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
  // Motion on (home.mjs's reason: Chrome takes prefers-reduced-motion from Windows, which a remote desktop turns off).
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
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
  await page.type('input[type="password"]', "templates-password-123");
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
const columnNames = (page) => page.$$eval(".board-col .col-name", (els) => els.map((e) => e.textContent).join(","));
const cardNumbers = (page) => page.$$eval(".col-cards .card-num", (els) => els.map((e) => Number(e.textContent.replace("#", ""))).sort((a, b) => a - b).join(","));
const subscribed = (page, roomId) =>
  page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && Array.isArray(f.roomIds) && f.roomIds.includes(id)), { timeout: T }, roomId);
const boardShows = (page, cols, cards) => page.waitForFunction((c, k) => {
  const names = [...document.querySelectorAll(".board-col .col-name")].map((e) => e.textContent).join(",");
  return names === c && document.querySelectorAll(".col-cards .card-num").length === k;
}, { timeout: T }, cols, cards);

/** The form's preview, line by line, as the page shows it. */
const previewLines = (page) => page.$$eval(".board-new .board-preview p", (els) => els.map((e) => e.textContent));
async function expectPreview(page, t, what) {
  await page.waitForFunction((want) => [...document.querySelectorAll(".board-new .board-preview p")].map((e) => e.textContent).join("|") === want, { timeout: T }, templatePreview(t).join("|"))
    .catch(async () => { throw new Error(`${what}: preview ${JSON.stringify(await previewLines(page))}, wanted ${JSON.stringify(templatePreview(t))}`); });
}
const nameBox = (page) => page.$eval(".board-new input", (el) => el.value);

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
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const here = await page.evaluate(() => {
      const el = document.activeElement;
      return el ? (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.textContent || "").trim() : "";
    });
    if (here === want) return i + 1;
  }
  throw new Error(`keyboard: "${want}" not reached in ${max} Tabs`);
}
const focused = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return { tag: el?.tagName, text: el?.textContent?.trim(), value: el?.value, type: el?.getAttribute("type") };
});

async function realFlow({ base }) {
  const stamp = Date.now();
  const roomName = `template room ${String(stamp).slice(-4)}`;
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

  // Both on BOARD. The empty page names templates; Avery makes a Blank board first, so both pages have the picker.
  for (const P of [A, B]) {
    await P.page.waitForSelector(".roomhead .room-tabs");
    await clickText(P.page, ".roomhead .room-tab", "BOARD");
    await P.page.waitForFunction((id) => location.pathname === `/r/${id}/board`, {}, roomId);
    await textIn(P.page, ".board-empty", "start blank, or from a template like Plan a build");
  }
  await subscribed(B.page, roomId);
  await clickText(A.page, "button", "+ NEW KANBAN BOARD");
  await A.page.waitForSelector(".board-new select");
  const firstOptions = await A.page.$$eval(".board-new select option", (els) => els.map((e) => e.textContent));
  if (firstOptions.join("|") !== "Blank: To do, Doing, Done|Plan a build|Run a campaign|Plan a print") throw new Error(`Start from offers ${firstOptions}`);
  if ((await A.page.$eval(".board-new select", (el) => el.value)) !== "blank") throw new Error("Start from does not start on Blank");
  await expectPreview(A.page, siteTemplate("blank"), "Blank");
  // CREATE stays off while the name is blank.
  if (!(await A.page.$eval(".board-form button[type=submit]", (el) => el.disabled))) throw new Error("CREATE is on with no name");
  await A.page.type(".board-form input", "Notes");
  await A.page.click(".board-form button[type=submit]");
  await A.page.waitForFunction((id) => new RegExp(`^/r/${id}/board/[0-9a-f-]{36}$`).test(location.pathname), {}, roomId);
  await boardShows(A.page, "To do,Doing,Done", 0);
  await B.page.waitForFunction(() => document.querySelector(".board-pick select"), { timeout: T });
  await textIn(B.page, ".board-name", "Notes");
  await B.page.evaluate(() => { window.__noReload = true; });
  log('Blank: Avery made "Notes" (To do, Doing, Done, no cards); Blake on it, with the picker');

  // Avery: + NEW KANBAN BOARD, "Plan a build", the preview, the filled name, CREATE.
  await clickText(A.page, "button", "+ NEW KANBAN BOARD");
  await A.page.waitForSelector(".board-new select");
  await A.page.select(".board-new select", "plan-a-build");
  await expectPreview(A.page, BUILD, "Plan a build");
  const lines = await previewLines(A.page);
  if (!lines.includes("Columns: Ideas, Planned, Building, Testing, Done.") || !lines.some((l) => l.startsWith("Starts with 6 cards."))) {
    throw new Error(`the preview does not say five columns and six cards: ${lines}`);
  }
  if ((await nameBox(A.page)) !== BUILD.name) throw new Error(`the pick did not fill the name: "${await nameBox(A.page)}"`);
  await A.page.click(".board-form button[type=submit]");
  await A.page.waitForFunction((name) => document.querySelector(".board-name")?.textContent === name, { timeout: T }, BUILD.name);
  await boardShows(A.page, colNames(BUILD), 6);
  if ((await cardNumbers(A.page)) !== "1,2,3,4,5,6") throw new Error(`Avery's cards: ${await cardNumbers(A.page)}`);
  const buildId = A.page.url().split("/board/")[1];
  log(`Avery: "${BUILD.name}" from the template: ${colNames(BUILD)}, cards #1..#6`);

  // Blake: the new board in his picker with no reload; he opens it and sees the same six cards.
  await B.page.waitForFunction((id) => [...document.querySelectorAll(".board-pick select option")].some((o) => o.value === id), { timeout: T }, buildId);
  await B.page.select(".board-pick select", buildId);
  await B.page.waitForFunction((id, b) => location.pathname === `/r/${id}/board/${b}`, { timeout: T }, roomId, buildId);
  await boardShows(B.page, colNames(BUILD), 6);
  if ((await cardNumbers(B.page)) !== "1,2,3,4,5,6") throw new Error(`Blake's cards: ${await cardNumbers(B.page)}`);
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  log("Blake: the new board came into his picker live; opened, it shows the same columns and cards #1..#6");

  // Avery opens card #2: the checklist as typed.
  await A.page.click(`a[aria-label="Card 2: ${BUILD.cards[1].title}"]`);
  await A.page.waitForSelector(".card-body");
  const body = await A.page.$eval(".card-body", (el) => el.textContent);
  if (body !== BUILD.cards[1].body) throw new Error(`card #2's text: ${JSON.stringify(body)}`);
  await A.page.keyboard.press("Escape");
  await A.page.waitForFunction(() => !document.querySelector(".card-body"), { timeout: T }).catch(() => undefined);
  await gotoReady(A.page, `${base}/r/${roomId}/board/${buildId}`);
  await boardShows(A.page, colNames(BUILD), 6);
  log("card #2's text is the checklist as typed");

  // The keyboard alone: Tab to + NEW KANBAN BOARD, Enter, type a name, Tab to Start from, arrow to Run a campaign, Tab to
  // CREATE, Enter.
  const tabs = await tabTo(A.page, "+ NEW KANBAN BOARD");
  await A.page.keyboard.press("Enter");
  await A.page.waitForSelector(".board-new input");
  if ((await focused(A.page)).tag !== "INPUT") throw new Error("the name box is not focused when the form opens");
  await A.page.keyboard.type("Launch week");
  await A.page.keyboard.press("Tab");
  if ((await focused(A.page)).tag !== "SELECT") throw new Error(`Tab from the name went to ${JSON.stringify(await focused(A.page))}, not Start from`);
  for (let i = 0; i < 4 && (await focused(A.page)).value !== "run-a-campaign"; i++) await A.page.keyboard.press("ArrowDown");
  if ((await focused(A.page)).value !== "run-a-campaign") throw new Error(`arrows reached ${(await focused(A.page)).value}`);
  await expectPreview(A.page, CAMPAIGN, "keyboard");
  if ((await nameBox(A.page)) !== "Launch week") throw new Error("a pick replaced the typed name");
  await A.page.keyboard.press("Tab");
  const atCreate = await focused(A.page);
  if (atCreate.text !== "CREATE" || atCreate.type !== "submit") throw new Error(`Tab from Start from went to ${JSON.stringify(atCreate)}`);
  await A.page.keyboard.press("Enter");
  await A.page.waitForFunction(() => document.querySelector(".board-name")?.textContent === "Launch week", { timeout: T });
  await boardShows(A.page, colNames(CAMPAIGN), CAMPAIGN.cards.length);
  log(`keyboard: ${tabs} Tabs to + NEW KANBAN BOARD, Enter, typed, Tab, arrows to Run a campaign, Tab, Enter: "Launch week" with ${CAMPAIGN.cards.length} cards`);

  // The five widths: the form with Plan a build picked over the Plan a build board, then the board alone.
  mkdirSync(outDir, { recursive: true });
  const report = [];
  for (const w of WIDTHS) {
    await A.page.setViewport({ width: w, height: w <= 390 ? 800 : 900 });
    await gotoReady(A.page, `${base}/r/${roomId}/board/${buildId}`);
    await boardShows(A.page, colNames(BUILD), 6);
    await sleep(200);
    await noSidewaysScroll(A.page, `board ${w}`);
    for (const sel of [".board-name", ".board-pick select", ".board-col", ".col-cards .board-card"]) await across(A.page, sel, `board ${w}`);
    if (w <= 390) {
      // A five-column board wraps one column across on a phone: no two columns share a row.
      const tops = await A.page.$$eval(".board-col:not(.board-add)", (els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
      if (new Set(tops).size !== tops.length) throw new Error(`board ${w}: columns share a row (${tops})`);
    }
    await clickText(A.page, "button", "+ NEW KANBAN BOARD");
    await A.page.waitForSelector(".board-new select");
    await A.page.select(".board-new select", "plan-a-build");
    await expectPreview(A.page, BUILD, `form ${w}`);
    await sleep(150);
    await noSidewaysScroll(A.page, `form ${w}`);
    for (const sel of [".board-new", ".board-new input", ".board-new select", ".board-new .board-preview", ".board-new .board-form-buttons .btn"]) {
      await across(A.page, sel, `form ${w}`);
    }
    await A.page.evaluate(() => window.scrollTo(0, 0));
    await A.page.screenshot({ path: join(outDir, `templates-${w}.png`) });
    if (w === 1440) await A.page.screenshot({ path: join(outDir, "templates-desktop.png") });
    await clickText(A.page, ".board-new button", "CANCEL");
    report.push(`${w}px`);
  }
  log(`five widths (${report.join(", ")}): the form, its preview and the five-column board with no sideways scroll; one column across at 344 and 390`);

  // Blake's phone (390, touch): + NEW KANBAN BOARD, "Plan a print", CREATE with the filled name.
  await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(B.page, `${base}/r/${roomId}/board/${buildId}`);
  await boardShows(B.page, colNames(BUILD), 6);
  const plus = await B.page.waitForFunction(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "+ NEW KANBAN BOARD"), { timeout: T });
  await plus.asElement().tap();
  await B.page.waitForSelector(".board-new select");
  // A tap opens the native list; a tap on the name box closes it again (the pick itself is made with select(), as a
  // headless Chrome can't tap inside a native list), so the phone screenshot shows the form and its preview.
  await (await B.page.$(".board-new select")).tap();
  await sleep(150);
  await (await B.page.$(".board-new input")).tap();
  await B.page.select(".board-new select", "plan-a-print");
  await expectPreview(B.page, PRINT, "Blake's phone");
  if ((await nameBox(B.page)) !== PRINT.name) throw new Error(`Blake's phone: the name is "${await nameBox(B.page)}"`);
  await noSidewaysScroll(B.page, "Blake's phone, form");
  for (const sel of [".board-new input", ".board-new select", ".board-new .board-preview", ".board-new .board-form-buttons .btn"]) await across(B.page, sel, "Blake's phone, form");
  const tall = await B.page.$$eval(".board-new select, .board-new .board-form-buttons .btn", (els) => els.map((e) => e.getBoundingClientRect().height));
  if (tall.some((h) => h < 44)) throw new Error(`Blake's phone: a control under 44 px (${tall})`);
  await B.page.screenshot({ path: join(outDir, "templates-phone.png") });
  await (await B.page.$(".board-form button[type=submit]")).tap();
  await B.page.waitForFunction((name) => document.querySelector(".board-name")?.textContent === name, { timeout: T }, PRINT.name);
  await boardShows(B.page, colNames(PRINT), PRINT.cards.length);
  await noSidewaysScroll(B.page, "Blake's phone, board");
  await B.page.screenshot({ path: join(outDir, "templates-phone-board.png") });
  log(`Blake's phone: tapped + NEW KANBAN BOARD, picked Plan a print, CREATE: ${colNames(PRINT)} and ${PRINT.cards.length} cards; controls 44 px; no sideways scroll`);

  for (const who of [A, B]) {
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
  await textIn(M.page, ".board-empty", "NO KANBAN BOARDS IN");
  await clickText(M.page, "button", "+ NEW KANBAN BOARD");
  await M.page.waitForSelector(".board-new select");
  await M.page.select(".board-new select", "plan-a-build");
  await expectPreview(M.page, BUILD, "mock");
  await M.page.click(".board-form button[type=submit]");
  await M.page.waitForFunction((name) => document.querySelector(".board-name")?.textContent === name, { timeout: T }, BUILD.name);
  await boardShows(M.page, colNames(BUILD), 6);
  if ((await cardNumbers(M.page)) !== "1,2,3,4,5,6") throw new Error(`mock cards: ${await cardNumbers(M.page)}`);
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  log("mock mode: /r/r_hand/board typed, Plan a build made by the mock's rules, cards #1..#6 drawn");
}

let failed = false;
try {
  log(`screenshots go to ${outDir}${mockups ? ` (and templates-desktop.png, templates-phone.png to ${mockups})` : ""}`);
  await realFlow(await startReal());
  await mockFlow();
  if (mockups) {
    mkdirSync(mockups, { recursive: true });
    for (const f of ["templates-desktop.png", "templates-phone.png"]) copyFileSync(join(outDir, f), join(mockups, f));
  }
  console.log(`TEMPLATES PASS: Plan a build from + NEW KANBAN BOARD (preview, filled name, five columns, cards #1..#6), seen live in the other person's picker and opened to the same cards; card #2's checklist as typed; Run a campaign by keyboard alone; five widths with no sideways scroll and one column across on a phone; Plan a print on a touch phone; mock mode. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("TEMPLATES FAIL:", e instanceof Error ? e.stack : e);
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
