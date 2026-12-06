// What: browser check for PHASE3-SPEC D3, documents in the browser, against the REAL API, plus mock mode. Avery makes a
// room and invites Blake. Avery opens DOCS from the room header (a link with a word) and sees the empty state's one line
// on what a document is for; she makes a document (+ NEW DOCUMENT offers Markdown, Diagram and Chart, Markdown picked;
// since DESIGN-TOOLS-SPEC D1 the drawn kinds are offered, and e2e/diagrams.mjs checks them) and Blake's list shows it
// with no reload. Both open it at its own address: each sees the other's name in the
// document, each types and the other sees the text with no reload. A hostile Markdown line draws no img, no on*
// attribute and no link that isn't http, https or mailto (read in the preview's real DOM). Blake's socket is closed
// under him while he types: his text reaches Avery after the reconnect. With his line kept down he types and clicks
// ← DOCUMENTS: the page asks first; STAY stays, LEAVE ANYWAY leaves, and his unsent words are in the copy box when he
// opens the document again (and were not sent). Blake pastes and leaves at once while his doc.update frame is lost and
// every POST /updates fails: on his next open the paste is sent, the page says "Restored 1 unsaved change", the server
// holds it exactly once and the draft on his device is gone. An agent of Avery's writes the document over
// REST and both pages show the change live, with "(agent) changed the text just now". RENAME shows for both; a reload
// keeps the text. Avery makes Blake a guest mid-edit: his next keystroke is refused, the page tells him why, shows his
// unsent text in a copy box and makes the text read-only; after a reload it says he is a guest. ARCHIVE asks first in
// words, then the document leaves Blake's open list with no reload; RESTORE brings it back for both. At 1440 and at a
// 390 px phone (touch): the list and the document fit with no sideways scroll, every button and the text box lie across
// the screen, and on the phone WRITE and PREVIEW are two tabs. Mock mode: a document is made, typed, previewed,
// renamed and archived by the mock's rules.
// Why: D3's "done" is this check (the rules are unit-tested: live/doc-session.test.ts, live/doc-list.test.ts,
// live/doc-peers.test.ts, components/markdown.test.ts, api/mock-docs.test.ts).
// How: as cards.mjs: NO fixed port (the API on a fresh temp PGLITE_DIR and `vite preview` on free ephemeral ports it
// picks, never a protected one); Chrome headless on throwaway profiles, launched only through lib/chrome.mjs (loaded by
// lib/load-screen.mjs); every click waits for its element first; at the end it stops only the processes it started, by
// pid, and removes its temp folders. Run one browser check at a time.
// Run:   node apps/web/e2e/docs.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/docs.mjs --mockups    (also copy docs-list-desktop.png, docs-list-phone.png, docs-edit-desktop.png
//                                                 and docs-edit-phone.png to docs/mockups)
// Output: those four screenshots in a temp folder whose path is printed (kept). Prints "DOCS PASS: ..." or "DOCS FAIL: ...".
// Stale when: the labels change (selectors are aria-labels, button words and the docs page's classes), the doc address
// moves, CodeMirror replaces the textarea (typing then goes through its content element), M2b's person mute lands (add
// a muted member beside the guest).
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
const outDir = mkdtempSync(join(tmpdir(), "commons-docs-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const SHOTS = ["docs-list-desktop.png", "docs-list-phone.png", "docs-edit-desktop.png", "docs-edit-phone.png"];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[docs ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-docs-${label}-`)); temps.push(d); return d; };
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
  // Every frame the app's socket receives, kept in window.__ws; every socket in window.__sockets (to close one).
  await page.evaluateOnNewDocument(() => {
    window.__ws = [];
    window.__sockets = [];
    const Real = window.WebSocket;
    window.WebSocket = class extends Real {
      constructor(...a) {
        // window.__wsDown keeps the page offline: its dials go to a port nothing listens on (nothing is bound there).
        if (window.__wsDown) a[0] = "ws://127.0.0.1:9/";
        super(...a);
        window.__sockets.push(this);
        this.addEventListener("message", (m) => { try { window.__ws.push(JSON.parse(m.data)); } catch { /* not JSON */ } });
      }
      // window.__dropDocUpdates: this page's doc.update frames are lost on the way (the server never gets them).
      send(data) {
        if (window.__dropDocUpdates && typeof data === "string" && data.includes('"op":"doc.update"')) return;
        super.send(data);
      }
    };
    // window.__failDocUpdates: POST /docs/:id/updates fails as a dropped network would (counted in __failedDocUpdates).
    const realFetch = window.fetch.bind(window);
    window.__failedDocUpdates = 0;
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input?.url ?? "";
      if (window.__failDocUpdates && (init?.method ?? "GET") === "POST" && /\/docs\/[^/]+\/updates$/.test(url)) {
        window.__failedDocUpdates++;
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return realFetch(input, init);
    };
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => { errors.push(`dialog: ${d.message()}`); void d.accept(); });
  return { label, browser, page, errors };
}

/** Wait for a visible element whose text is (or holds) `text`, then click it. */
async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => (el.textContent?.trim() === t || el.textContent?.includes(t)) && el.getClientRects().length && !el.disabled),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}
/** Wait for a visible element matching `sel`, then click it. */
async function clickSel(page, sel) {
  await page.waitForSelector(sel, { visible: true, timeout: T });
  await page.click(sel);
}

async function signup(page, name, email) {
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "docs-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every visible element matching `sel` (at least one) lies wholly across the viewport (left and right). */
async function across(page, sel, what) {
  const boxes = await page.$$eval(sel, (els) => els.filter((el) => el.getClientRects().length).map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, w: innerWidth, vis: b.width > 0 && b.height > 0 };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing visible matches ${sel}`);
  for (const r of boxes) {
    if (!r.vis) throw new Error(`${what}: ${sel} has no size`);
    if (r.l < -0.5 || r.r > r.w + 0.5) throw new Error(`${what}: ${sel} at [${r.l},${r.r}] outside 0..${r.w}`);
  }
}

const textIn = (page, sel, text) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout: T }, sel, text);
const subscribed = (page, roomId) =>
  page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && Array.isArray(f.roomIds) && f.roomIds.includes(id)), { timeout: T }, roomId);
/** The document's text box holds `text` (its value, read in the page). */
const textHas = (page, text, ms = T) =>
  page.waitForFunction((t) => document.querySelector("textarea.doc-text")?.value.includes(t), { timeout: ms }, text)
    .catch(async (e) => { throw new Error(`text box never held ${JSON.stringify(text)}: it holds ${JSON.stringify(await page.$eval("textarea.doc-text", (el) => el.value).catch(() => "(none)"))} (${e.message})`); });
/** The text box can be typed in (the doc is open and this person may edit). */
const editable = (page) => page.waitForFunction(() => { const el = document.querySelector("textarea.doc-text"); return el && !el.readOnly; }, { timeout: T });
const saved = (page) => textIn(page, ".doc-status", "All changes saved");

/** Click at the end of the text box and type (each keystroke goes through the page's input handler). */
async function typeAtEnd(page, text) {
  await page.waitForSelector("textarea.doc-text", { visible: true });
  await page.evaluate(() => { const el = document.querySelector("textarea.doc-text"); el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
  await page.keyboard.type(text, { delay: 5 });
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

/** The preview's real DOM holds only allowed tags, no on* attribute, no img, and only http(s)/mailto links. */
async function previewIsSafe(page, what) {
  const bad = await page.evaluate(() => {
    const allowed = new Set(["DIV", "H1", "H2", "H3", "H4", "H5", "H6", "P", "UL", "OL", "LI", "PRE", "CODE", "BLOCKQUOTE", "HR", "STRONG", "EM", "DEL", "A", "BR", "SPAN"]);
    const out = [];
    const root = document.querySelector(".doc-preview .md");
    if (!root) return ["no preview"];
    for (const el of [root, ...root.querySelectorAll("*")]) {
      if (!allowed.has(el.tagName)) out.push(`tag ${el.tagName}`);
      for (const a of el.attributes) if (/^on/i.test(a.name) || a.name === "style" || a.name === "src") out.push(`attr ${a.name} on ${el.tagName}`);
      if (el.tagName === "A") {
        const href = el.getAttribute("href") ?? "";
        if (!/^(https?:|mailto:)/i.test(href)) out.push(`href ${href}`);
        if (el.getAttribute("rel") !== "noopener noreferrer nofollow" || el.getAttribute("target") !== "_blank") out.push(`link attrs on ${href}`);
      }
    }
    return out;
  });
  if (bad.length) throw new Error(`${what}: the preview's DOM: ${bad.join("; ")}`);
}

async function realFlow({ base }) {
  const stamp = Date.now();
  const roomName = `doc room ${String(stamp).slice(-4)}`;
  const A = await browserAt("avery", { width: 1440, height: 900 });
  const B = await browserAt("blake", { width: 1440, height: 900 });

  // Avery makes a room and invites Blake.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  await clickText(A.page, "button", "+ NEW ROOM");
  await A.page.waitForSelector('input[aria-label="Room name"]');
  await A.page.type('input[aria-label="Room name"]', roomName);
  await clickText(A.page, "button", "CREATE");
  await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  const roomId = A.page.url().split("/r/")[1];
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await clickText(A.page, "button", "+ INVITE");
  await clickText(A.page, "button", "MAKE LINK"); // M1 (2026-12-05): the popover says the 7 day / 25 use defaults first
  await A.page.waitForSelector(".invite-link");
  const link = await A.page.$eval(".invite-link", (el) => el.value);
  await clickSel(A.page, 'button[aria-label="Close"]');
  await gotoReady(B.page, link.replace(/^https?:\/\/[^/]+/, base));
  await clickText(B.page, "a", "MAKE AN ACCOUNT");
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  await B.page.waitForFunction(() => location.pathname.startsWith("/invite/"));
  await clickText(B.page, "button", "JOIN ROOM");
  await B.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, roomId);
  const blakeId = (await call(B.page, "GET", "me")).json.id;

  // DOCS from the room header: a link with a word; the empty state says what a document is for.
  await clickText(A.page, ".roomhead a.room-tab", "DOCS");
  await A.page.waitForFunction((id) => location.pathname === `/r/${id}/docs`, { timeout: T }, roomId);
  await textIn(A.page, ".board-empty", "NO DOCUMENTS IN");
  await textIn(A.page, ".board-empty", "A document is where the work itself gets written");
  await gotoReady(B.page, `${base}/r/${roomId}/docs`);
  await textIn(B.page, ".board-empty", "NO DOCUMENTS IN");
  await subscribed(B.page, roomId);
  await B.page.evaluate(() => { window.__noReload = true; });
  log("DOCS reached from the room header by its word; the empty state says what a document is for");

  // Avery makes a document: the form offers three kinds, Markdown picked (DESIGN-TOOLS-SPEC D1: diagrams and charts
  // draw, so they are offered; e2e/diagrams.mjs makes and draws them).
  await clickText(A.page, "button", "+ NEW DOCUMENT");
  await A.page.waitForSelector(".docs-new input");
  const kinds = await A.page.$$eval(".docs-kind-choice", (ls) => ls.map((l) => `${l.textContent.trim().split(" ")[0]}${l.querySelector("input").checked ? "*" : ""}`));
  if (kinds.join(",") !== "Markdown*,Diagram,Chart") throw new Error(`the kinds offered: ${kinds}`);
  await A.page.type(".docs-new input", "Launch plan");
  await clickSel(A.page, ".docs-new button[type=submit]");
  await A.page.waitForFunction((id) => new RegExp(`^/r/${id}/docs/[0-9a-f-]{36}$`).test(location.pathname), { timeout: T }, roomId);
  const docId = A.page.url().split("/docs/")[1];
  await editable(A.page);
  // Blake's list shows it with no reload.
  await B.page.waitForFunction(() => [...document.querySelectorAll(".docs-title")].some((e) => e.textContent === "Launch plan"), { timeout: T });
  await textIn(B.page, ".docs-meta", "Made by Avery");
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  log(`Avery made "Launch plan" (${docId}); Blake's list showed it live, "Made by Avery"`);

  // Both in the document: each sees the other's name; each types and the other sees it.
  await clickSel(B.page, 'a[aria-label="Open document Launch plan"]');
  await B.page.waitForFunction((id, d) => location.pathname === `/r/${id}/docs/${d}`, { timeout: T }, roomId, docId);
  await editable(B.page);
  await textIn(A.page, ".docs-peer", "Blake");
  await textIn(B.page, ".docs-peer", "Avery");
  // Each waits for the other's line to land whole before typing at the end (else two people typing at one spot
  // interleave, which is right for a shared text but not what this step checks).
  await typeAtEnd(A.page, "# Launch plan\n\nAvery: ship on Friday.\n");
  await saved(A.page);
  await textHas(B.page, "Avery: ship on Friday.\n");
  await typeAtEnd(B.page, "Blake: I will write the notes.\n");
  await saved(B.page);
  await textHas(A.page, "Blake: I will write the notes.\n");
  await saved(A.page); await saved(B.page);
  const [ta, tb] = await Promise.all([A.page, B.page].map((p) => p.$eval("textarea.doc-text", (el) => el.value)));
  if (ta !== tb) throw new Error(`the two texts differ:\nA: ${JSON.stringify(ta)}\nB: ${JSON.stringify(tb)}`);
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  log("both in the document: names shown to each other; each typed and the other saw it with no reload; texts equal");

  // A hostile Markdown line: the preview's real DOM stays clean.
  await typeAtEnd(A.page, "[bad](javascript:alert(1)) <img src=x onerror=alert(1)> ![pic](https://example.com/p.png) [ok](https://example.com)\n");
  await saved(A.page);
  await textHas(B.page, "[ok](https://example.com)\n");
  await B.page.waitForFunction(() => document.querySelector(".doc-preview .md h1")?.textContent === "Launch plan", { timeout: T });
  await B.page.waitForFunction(() => [...document.querySelectorAll(".doc-preview a")].some((a) => a.textContent === "ok"), { timeout: T });
  await previewIsSafe(B.page, "Blake's preview");
  if (!(await B.page.$eval(".doc-preview", (el) => el.textContent.includes("Image: pic")))) throw new Error("the image is not shown as a labelled link");
  log("a hostile Markdown line drew no img, no on*, no javascript: link; the image is a labelled link");

  // Blake's socket is closed under him; what he types meanwhile reaches Avery after the reconnect.
  await B.page.evaluate(() => { for (const s of window.__sockets) if (s.readyState === 1) s.close(1000, "check"); });
  await typeAtEnd(B.page, "Typed while the line was down.\n");
  await textHas(A.page, "Typed while the line was down.", 20_000);
  await saved(B.page);
  log("Blake's socket was closed while he typed; his text reached Avery after the reconnect");

  // Blake's line stays down while he types, then he clicks ← DOCUMENTS: the page asks first. STAY keeps him in the
  // document; LEAVE ANYWAY goes to the list, and when he opens the document again his unsent words are in the copy box.
  const leftWords = "Typed with the line down, then left.";
  await B.page.evaluate(() => { window.__wsDown = true; for (const s of window.__sockets) if (s.readyState === 1) s.close(1000, "check"); });
  await textIn(B.page, ".doc-status", "Connection lost");
  await typeAtEnd(B.page, leftWords);
  await clickText(B.page, "a.doc-back", "DOCUMENTS");
  await textIn(B.page, ".doc-leave", "not saved yet");
  if (!B.page.url().endsWith(`/docs/${docId}`)) throw new Error(`the page left with unsent typing: ${B.page.url()}`);
  await clickText(B.page, ".doc-leave button", "STAY");
  await B.page.waitForFunction(() => !document.querySelector(".doc-leave"), { timeout: T });
  if (!B.page.url().endsWith(`/docs/${docId}`)) throw new Error(`STAY left the document: ${B.page.url()}`);
  await clickText(B.page, "a.doc-back", "DOCUMENTS");
  await clickText(B.page, ".doc-leave button", "LEAVE ANYWAY");
  await B.page.waitForFunction(() => location.pathname.endsWith("/docs"), { timeout: T });
  await B.page.evaluate(() => { window.__wsDown = false; });
  await clickSel(B.page, `a.docs-link[href$="${docId}"]`);
  await B.page.waitForFunction((t) => document.querySelector(".doc-unsent")?.value.includes(t), { timeout: T }, leftWords);
  await textIn(B.page, ".doc-notice", "You left this document before your last typing was saved");
  await B.page.waitForFunction(() => document.querySelector(".doc-status")?.textContent.includes("All changes saved"), { timeout: 40_000 });
  const afterLeave = await call(A.page, "GET", `docs/${docId}`);
  if (afterLeave.json.text.includes(leftWords)) throw new Error("typing left behind was sent by itself");
  await clickText(B.page, ".doc-notice button", "DISMISS");
  await B.page.waitForFunction(() => !document.querySelector(".doc-notice"), { timeout: T });
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  log("with the line down, ← DOCUMENTS asked first; STAY stayed; LEAVE ANYWAY left, and the unsent words were in the copy box on the way back, not sent");

  // Blake pastes and leaves at once (the line is up, so the page does not ask), while every way his paste could reach
  // the server fails: its doc.update frame is lost on the way and each POST /updates fails. The paste is not lost: when
  // he opens the document again it is sent, the page says "Restored 1 unsaved change", and it is stored exactly once.
  const pasted = "Pasted, then left at once.";
  await B.page.evaluate((t) => {
    window.__dropDocUpdates = true;
    window.__failDocUpdates = true;
    const el = document.querySelector("textarea.doc-text");
    el.focus();
    el.value = `${el.value}${t}`;
    el.setSelectionRange(el.value.length, el.value.length);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("a.doc-back").click();
  }, pasted);
  await B.page.waitForFunction(() => location.pathname.endsWith("/docs"), { timeout: T });
  // The page is gone; its hand-over keeps trying the POST in the background (3 tries over about 10 s).
  await B.page.waitForFunction(() => window.__failedDocUpdates >= 3, { timeout: 30_000 });
  const whileFailing = await call(A.page, "GET", `docs/${docId}`);
  if (whileFailing.json.text.includes(pasted)) throw new Error("the paste reached the server although every send failed");
  if (!(await B.page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith("commons.docDraft."))))) throw new Error("no draft was kept on the device");
  await B.page.evaluate(() => { window.__dropDocUpdates = false; window.__failDocUpdates = false; });
  await clickSel(B.page, `a.docs-link[href$="${docId}"]`);
  await textIn(B.page, ".doc-restored", "Restored 1 unsaved change");
  await textHas(B.page, pasted);
  await saved(B.page);
  await textHas(A.page, pasted);
  const restored = await call(A.page, "GET", `docs/${docId}`);
  if (restored.json.text.split(pasted).length - 1 !== 1) throw new Error(`the paste is stored ${restored.json.text.split(pasted).length - 1} times`);
  await B.page.waitForFunction(() => !Object.keys(localStorage).some((k) => k.startsWith("commons.docDraft.")), { timeout: T });
  if (await B.page.$(".doc-notice")) throw new Error("the restored paste was also put in a copy box");
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  log("a paste left at once with every send failing came back on the next open (\"Restored 1 unsaved change\"), stored once, the draft gone");

  // An agent of Avery's writes the document over REST: both pages show it live, and say an agent changed it.
  const made = await call(A.page, "POST", "agents", { name: `Scribe ${String(stamp).slice(-5)}` });
  if (made.status !== 201) throw new Error(`make agent: ${made.status} ${JSON.stringify(made.json)}`);
  const agent = { id: made.json.agent.id, key: made.json.key };
  const added = await call(A.page, "POST", `rooms/${roomId}/agents`, { agentId: agent.id });
  if (added.status !== 201) throw new Error(`add agent: ${added.status} ${JSON.stringify(added.json)}`);
  const scoped = await call(A.page, "PATCH", `rooms/${roomId}/agents/${agent.id}`, { scope: "full" });
  if (scoped.status !== 200) throw new Error(`scope agent: ${scoped.status} ${JSON.stringify(scoped.json)}`);
  const asAgent = (method, path, body) => fetch(`${base}/api/v1/${path}`, {
    method, headers: { authorization: `Bearer ${agent.key}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => undefined) }));
  const read = await asAgent("GET", `docs/${docId}`);
  if (read.status !== 200) throw new Error(`agent read: ${read.status} ${JSON.stringify(read.json)}`);
  const put = await asAgent("PUT", `docs/${docId}/text`, { text: `${read.json.text}Scribe: checklist added by the agent.\n`, baseVersion: read.json.version });
  if (put.status !== 200) throw new Error(`agent PUT: ${put.status} ${JSON.stringify(put.json)}`);
  await textHas(A.page, "Scribe: checklist added by the agent.");
  await textHas(B.page, "Scribe: checklist added by the agent.");
  await textIn(B.page, ".doc-agent-edit", "(agent) changed the text just now");
  log("the agent's REST write arrived live on both pages, with \"(agent) changed the text just now\"");

  // RENAME shows for both; a reload keeps the text.
  await clickText(A.page, ".doc-top button", "RENAME");
  await A.page.waitForSelector(".doc-rename input");
  await A.page.$eval(".doc-rename input", (el) => el.select());
  await A.page.keyboard.type("Launch plan v2");
  await clickSel(A.page, ".doc-rename button[type=submit]");
  await textIn(A.page, ".doc-title", "Launch plan v2");
  await textIn(B.page, ".doc-title", "Launch plan v2");
  const before = await B.page.$eval("textarea.doc-text", (el) => el.value);
  await gotoReady(B.page, `${base}/r/${roomId}/docs/${docId}`);
  await textHas(B.page, "Scribe: checklist added by the agent.");
  const after = await B.page.$eval("textarea.doc-text", (el) => el.value);
  if (after !== before) throw new Error(`a reload changed the text:\n${JSON.stringify(before)}\n${JSON.stringify(after)}`);
  log("RENAME showed for both; Blake's reload kept the text");

  // Screenshot: the document at 1440 with both in it.
  await editable(B.page);
  await textIn(A.page, ".docs-peer", "Blake");
  await A.page.screenshot({ path: join(outDir, "docs-edit-desktop.png") });
  await noSidewaysScroll(A.page, "document 1440");
  for (const sel of ["textarea.doc-text", ".doc-preview", ".doc-title", ".doc-top .btn", ".roomhead .room-tab"]) await across(A.page, sel, "document 1440");

  // Avery makes Blake a guest mid-edit: his next change is refused, he is told why, his text is kept in a copy box.
  const demote = await call(A.page, "PATCH", `rooms/${roomId}/members/user/${blakeId}`, { role: "guest" });
  if (demote.status !== 200) throw new Error(`make Blake a guest: ${demote.status} ${JSON.stringify(demote.json)}`);
  await typeAtEnd(B.page, "Written after the demotion");
  await B.page.waitForFunction(() => document.querySelector(".doc-notice")?.textContent.includes("not saved"), { timeout: T });
  // The copy box holds what he typed that the server refused (from the first keystroke; once the text box turns read
  // only, the browser takes no more keystrokes, so it may hold the start of the line only).
  await B.page.waitForFunction(() => { const v = document.querySelector("textarea.doc-unsent")?.value; return !!v && "Written after the demotion".startsWith(v); }, { timeout: T })
    .catch(async () => { throw new Error(`the copy box holds ${JSON.stringify(await B.page.$eval("textarea.doc-unsent", (e) => e.value).catch(() => "(none)"))}`); });
  await B.page.waitForFunction(() => document.querySelector("textarea.doc-text")?.readOnly === true, { timeout: T });
  await textIn(B.page, ".doc-readonly", "can read this document but not change it");
  const stored = await call(A.page, "GET", `docs/${docId}`);
  if (stored.json.text.includes("Written after the demotion")) throw new Error("a guest's change was stored");
  // After a reload the page knows he is a guest.
  await gotoReady(B.page, `${base}/r/${roomId}/docs/${docId}`);
  await textIn(B.page, ".doc-readonly", "You are a guest in this room");
  await B.page.waitForFunction(() => document.querySelector("textarea.doc-text")?.readOnly === true, { timeout: T });
  if (await B.page.$$eval(".doc-top button", (bs) => bs.some((b) => /RENAME|ARCHIVE/.test(b.textContent)))) throw new Error("a guest sees RENAME or ARCHIVE");
  log("made a guest mid-edit: Blake's change was refused and not stored, he was told why with his text in a copy box; after a reload: \"You are a guest in this room\", read only");

  // ARCHIVE asks in words; the document leaves Blake's open list live; RESTORE brings it back for both.
  await gotoReady(B.page, `${base}/r/${roomId}/docs`);
  await B.page.waitForFunction(() => [...document.querySelectorAll(".docs-title")].some((e) => e.textContent === "Launch plan v2"), { timeout: T });
  await subscribed(B.page, roomId);
  await B.page.evaluate(() => { window.__noReload = true; });
  await clickText(A.page, ".doc-top button", "ARCHIVE");
  await textIn(A.page, ".doc-confirm", "It leaves the list for everyone");
  await textIn(A.page, ".doc-confirm", "restore it for 30 days");
  await clickText(A.page, ".doc-confirm button", "YES, ARCHIVE");
  await A.page.waitForFunction((id) => location.pathname === `/r/${id}/docs`, { timeout: T }, roomId);
  await textIn(A.page, ".docs-archived", "You archived “Launch plan v2”");
  await B.page.waitForFunction(() => ![...document.querySelectorAll(".docs-title")].some((e) => e.textContent === "Launch plan v2"), { timeout: T });
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  await clickText(A.page, ".docs-archived button", "RESTORE");
  await B.page.waitForFunction(() => [...document.querySelectorAll(".docs-title")].some((e) => e.textContent === "Launch plan v2"), { timeout: T });
  await A.page.waitForFunction(() => [...document.querySelectorAll(".docs-title")].some((e) => e.textContent === "Launch plan v2"), { timeout: T });
  log("ARCHIVE asked in words; the document left Blake's list live; RESTORE brought it back for both");

  // A second document so the list shows more than one row, then the list at 1440.
  await clickText(A.page, "button", "+ NEW DOCUMENT");
  await A.page.waitForSelector(".docs-new input");
  await A.page.type(".docs-new input", "Meeting notes");
  await clickSel(A.page, ".docs-new button[type=submit]");
  await A.page.waitForFunction(() => /\/docs\/[0-9a-f-]{36}$/.test(location.pathname), { timeout: T });
  await editable(A.page);
  await typeAtEnd(A.page, "Notes from Thursday.");
  await saved(A.page);
  await gotoReady(A.page, `${base}/r/${roomId}/docs`);
  await A.page.waitForFunction(() => document.querySelectorAll(".docs-row").length === 2, { timeout: T });
  await A.page.screenshot({ path: join(outDir, "docs-list-desktop.png") });
  await noSidewaysScroll(A.page, "list 1440");
  for (const sel of [".docs-row", ".docs-link", ".roomhead .room-tab", ".board-bar .btn"]) await across(A.page, sel, "list 1440");

  // The phone: 390 px, touch. The list, then the document with WRITE and PREVIEW as two tabs.
  await A.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(A.page, `${base}/r/${roomId}/docs`);
  await A.page.waitForFunction(() => document.querySelectorAll(".docs-row").length === 2, { timeout: T });
  await sleep(200);
  await noSidewaysScroll(A.page, "list 390");
  for (const sel of [".docs-row", ".docs-link", ".roomhead .room-tab", ".board-bar .btn"]) await across(A.page, sel, "list 390");
  await A.page.screenshot({ path: join(outDir, "docs-list-phone.png") });
  await gotoReady(A.page, `${base}/r/${roomId}/docs/${docId}`);
  await editable(A.page);
  await sleep(200);
  await noSidewaysScroll(A.page, "document 390");
  for (const sel of ["textarea.doc-text", ".doc-title", ".doc-top .btn", ".doc-pane-tabs .room-tab", ".doc-count"]) await across(A.page, sel, "document 390");
  if (await A.page.$eval(".doc-preview", (el) => el.getClientRects().length > 0)) throw new Error("390: the preview shows beside the text (it should be a tab)");
  const tall = await A.page.$$eval(".doc-top .btn, .doc-pane-tabs .room-tab", (els) => els.map((e) => e.getBoundingClientRect().height));
  if (tall.some((h) => h < 39.5)) throw new Error(`390: a button under 40 px tall (${tall.join(", ")})`);
  await A.page.screenshot({ path: join(outDir, "docs-edit-phone.png") });
  await clickText(A.page, ".doc-pane-tabs button", "PREVIEW");
  await A.page.waitForFunction(() => document.querySelector(".doc-preview")?.getClientRects().length && !document.querySelector("textarea.doc-text")?.getClientRects().length, { timeout: T });
  await textIn(A.page, ".doc-preview h1", "Launch plan");
  await clickText(A.page, ".doc-pane-tabs button", "WRITE");
  await A.page.waitForSelector("textarea.doc-text", { visible: true });
  log("390 px (touch): the list and the document fit with no sideways scroll; WRITE and PREVIEW are two tabs; buttons 40 px or taller");

  for (const who of [A, B]) {
    // Expected console lines: the signed-out GET /me before sign-up (401), and Blake's dials while this check kept his
    // line down (to 127.0.0.1:9, where nothing listens). Anything else fails.
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)/.test(e) && !/ws:\/\/127\.0\.0\.1:9\//.test(e));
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
  await gotoReady(M.page, `${mbase}/r/r_hand/docs`);
  await M.page.waitForSelector(".mock-tag");
  await textIn(M.page, ".board-empty", "NO DOCUMENTS IN");
  await clickText(M.page, "button", "+ NEW DOCUMENT");
  await M.page.waitForSelector(".docs-new input");
  await M.page.type(".docs-new input", "Mock document");
  await clickSel(M.page, ".docs-new button[type=submit]");
  await M.page.waitForFunction(() => /\/r\/r_hand\/docs\/doc_/.test(location.pathname), { timeout: T });
  await editable(M.page);
  await typeAtEnd(M.page, "# Mock heading\n\n- one\n- two\n");
  await saved(M.page);
  await M.page.waitForFunction(() => document.querySelector(".doc-preview .md h1")?.textContent === "Mock heading", { timeout: T });
  await clickText(M.page, ".doc-top button", "RENAME");
  await M.page.waitForSelector(".doc-rename input");
  await M.page.$eval(".doc-rename input", (el) => el.select());
  await M.page.keyboard.type("Mock document v2");
  await clickSel(M.page, ".doc-rename button[type=submit]");
  await textIn(M.page, ".doc-title", "Mock document v2");
  await clickText(M.page, ".doc-top button", "ARCHIVE");
  await clickText(M.page, ".doc-confirm button", "YES, ARCHIVE");
  await textIn(M.page, ".docs-archived", "You archived “Mock document v2”");
  await M.page.waitForFunction(() => document.querySelectorAll(".docs-row").length === 0, { timeout: T });
  await clickText(M.page, ".docs-archived button", "RESTORE");
  await M.page.waitForFunction(() => document.querySelectorAll(".docs-row").length === 1, { timeout: T });
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  log("mock mode: a document made, typed, previewed, renamed, archived and restored by the mock's rules");
}

let failed = false;
try {
  log(`screenshots go to ${outDir}${mockups ? ` (and ${SHOTS.join(", ")} to ${mockups})` : ""}`);
  await realFlow(await startReal());
  await mockFlow();
  if (mockups) {
    mkdirSync(mockups, { recursive: true });
    for (const f of SHOTS) copyFileSync(join(outDir, f), join(mockups, f));
  }
  console.log(`DOCS PASS: DOCS reached by its word; the empty state says what a document is for; a new document showed in the other person's list live; both in it saw each other's names and each other's typing with no reload; a hostile Markdown line stayed inert in the preview's DOM; text typed while the socket was down arrived after the reconnect; leaving with the line down asked first and kept the unsent words for the copy box; a paste left at once with every send failing came back once on the next open; an agent's REST write arrived live on both pages; rename showed for both and a reload kept the text; a member made a guest mid-edit was refused, told why and shown his unsent text, and read only after a reload; archive asked in words, left the other list live and restore brought it back; 1440 and 390 px fit with WRITE and PREVIEW as tabs on the phone; mock mode follows the same rules. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("DOCS FAIL:", e instanceof Error ? e.stack : e);
  // What each page last heard about its document (refusals, closes, resets) and said on screen, to find the cause.
  for (const b of browsers) {
    for (const p of await b.pages().catch(() => [])) {
      const seen = await p.evaluate(() => ({
        at: location.pathname,
        frames: (window.__ws ?? []).filter((f) => typeof f.op === "string" && /^doc\.(rejected|refused|closed|reset)$|^error$/.test(f.op)).slice(-6),
        said: [...document.querySelectorAll(".doc-status, .doc-notice, .doc-stop, .doc-readonly, .board-error")].map((el) => el.textContent.trim()),
      })).catch(() => undefined);
      if (seen) console.error("  page:", JSON.stringify(seen));
    }
  }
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
