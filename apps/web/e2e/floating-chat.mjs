// What: browser check for the floating chat (2026-12-04, PLAN.md "Added 2026-12-04 (Jason, TG 36999)";
// apps/web/src/components/FloatingChat.tsx), against the REAL API, two people in one room:
//   1. Avery pops #workshop's chat out from the room's header (⧉): the panel floats over the page, holds #workshop, its
//      composer has the caret, and the room's page shows "#WORKSHOP IS IN THE FLOATING CHAT" instead of a second chat.
//   2. Avery goes to DOCS and writes a document: the panel floats over the doc page, the same room.
//   3. Avery drags the panel by its grip and resizes it from its corner, with the doc's text box keeping the focus; the
//      panel lands exactly where it was dragged. (2026-12-04) The corner's grip reads as one ("Drag to resize", 24 px or
//      more, brighter than the border); every edge and corner has its resize cursor; the LEFT edge dragged left and the
//      TOP edge dragged up resize from that side with the far side put; arrow keys on the grip resize and back;
//      `--mockups` adds floating-chat-resize-1440.png (the panel close up, the pointer on its lit left edge).
//   4. Avery sends from the panel; Blake (on #workshop's chat page) sees it live.
//   5. Avery types in the doc; Blake replies; Avery's panel shows the reply live and the doc's text box still has the
//      focus (nothing was stolen). Escape in the doc leaves the panel open.
//   6. Avery opens the LIBRARY (no room on the page at all): the panel is still there; Blake writes again and it shows
//      live, and WORK on the spine counts no unread for it (it is on screen).
//   7. Escape in the panel shrinks it to its bar ("#workshop"); a click on the bar's name opens it again.
//   8. A reload keeps it open, in the same place and size, on #workshop; its picker lists #workshop and #porch; picking
//      #porch shows that room and #workshop's page gets its chat back; picked back.
//   9. A smaller window (900 x 600) keeps the whole panel on screen; the full window again puts it back where it was.
//  10. 1440 x 900 screenshot over the doc page (floating-chat-1440.png).
//  11. A phone (390 x 844, touch): the chat is a drawer from the bottom: the full width, 72% of the height when pulled
//      up; a tap pulls it down to a 52 px bar and the page then stops above the bar; a tap pulls it up again; nothing
//      scrolls sideways; a message sent from the drawer reaches Blake (floating-chat-390.png, the drawer up).
// Why: the owner's words: "Would it be possible to take a chat and make it so it pops out into its own window that you
// can move around? If I'm on the CAD screen but I still wanted to chat with you without having to change locations."
// How: like dm-smoke.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and vite (in-process,
// configFile: false, its proxy pointed at that API) take free ports it picks (never a protected one); Chrome runs headless
// on throwaway profiles (lib/chrome.mjs through lib/load-screen.mjs); at the end it stops only what it started, by pid.
// Run one browser check at a time (apps/web/e2e/README.md).
// Run:   node apps/web/e2e/floating-chat.mjs            (needs Chrome at CHROME_PATH)
//        node apps/web/e2e/floating-chat.mjs --mockups  (writes docs/mockups/floating-chat-1440.png and -390.png)
// Works when: it prints "FLOATING CHAT PASS". Stale when: the panel's labels change ("Pop the chat out", "Chat room",
// "Move the chat", "Resize the chat", the bar's "Open the chat: …", "Pull up the chat"), or the docs page's form does.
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

const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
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
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-floatchat-shots-"));
const CHROME = chromePath();
const T = 15_000;
const temps = [];
let apiProc;
let vite;
const log = (...a) => console.log(`[floating-chat ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(url, ms = 180_000) {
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

async function newUser(label, viewport) {
  const dir = mkdtempSync(join(tmpdir(), `commons-floatchat-${label}-`));
  temps.push(dir);
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: dir,
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
    defaultViewport: viewport,
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.request().method()} ${r.url()}`); });
  page.on("dialog", (d) => { errors.push(`dialog: ${d.message()}`); void d.accept(); });
  await page.evaluateOnNewDocument(WS_TAP);
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(t) && el.getClientRects().length && !el.disabled),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}
async function clickSel(page, sel) {
  await page.waitForSelector(sel, { visible: true, timeout: T });
  await page.click(sel);
}
async function signup(page, name, email) {
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "floatchat-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}
const textIn = (page, sel, text) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout: T }, sel, text)
    .catch(async (e) => {
      const shown = await page.$$eval(sel, (els) => els.map((x) => x.textContent?.slice(-300))).catch(() => []);
      throw new Error(`${sel} never showed ${JSON.stringify(text)} (${e.message}); it shows ${JSON.stringify(shown.join(" | "))}`);
    });
const subscribed = (page, roomId) =>
  page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && Array.isArray(f.roomIds) && f.roomIds.includes(id)), { timeout: T }, roomId);
/** One API call from a signed-in page (its cookie, the write header). Setup only, never the thing checked. */
const call = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, {
    method: m, credentials: "include",
    headers: { "x-commons": "1", ...(b ? { "content-type": "application/json" } : {}) }, ...(b ? { body: JSON.stringify(b) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}, method, path, body);

const PANEL = "section.floatchat";
/** The panel's drawn box (its inline place and size, and the box Chrome laid out). */
const panelBox = (page) => page.$eval(PANEL, (el) => {
  const b = el.getBoundingClientRect();
  return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), cls: el.className, vw: innerWidth, vh: innerHeight };
});
const near = (a, b) => Math.abs(a - b) <= 1;
const sameBox = (a, b) => near(a.x, b.x) && near(a.y, b.y) && near(a.w, b.w) && near(a.h, b.h);
const onScreen = (b) => b.x >= 0 && b.y >= 0 && b.x + b.w <= b.vw + 0.5 && b.y + b.h <= b.vh + 0.5;
const active = (page) => page.evaluate(() => {
  const a = document.activeElement;
  return a ? `${a.tagName.toLowerCase()}${a.className ? `.${String(a.className).split(" ").join(".")}` : ""}` : "none";
});
async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}
/** A mouse drag from the middle of `sel` by dx, dy, in steps (pointer events, as a person's mouse makes them). */
async function drag(page, sel, dx, dy) {
  const h = await page.waitForSelector(sel, { visible: true });
  const b = await h.boundingBox();
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 6 });
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
  await page.mouse.up();
}

async function main() {
  const API_PORT = await freePort();
  const WEB_PORT = await freePort();
  if (PROTECTED.has(API_PORT) || PROTECTED.has(WEB_PORT)) throw new Error("refusing a protected port");
  const pgdir = mkdtempSync(join(tmpdir(), "commons-floatchat-pglite-"));
  temps.push(pgdir);
  apiProc = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: pgdir, PORT: String(API_PORT), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  let apiOut = "";
  apiProc.stdout.on("data", (d) => { apiOut += d; });
  apiProc.stderr.on("data", (d) => { apiOut += d; });
  vite = await createServer({
    configFile: false, root: webDir, mode: "real", plugins: [react()], logLevel: "warn",
    server: {
      port: WEB_PORT, strictPort: true, host: "127.0.0.1",
      proxy: { "/api": `http://127.0.0.1:${API_PORT}`, "/ws": { target: `ws://127.0.0.1:${API_PORT}`, ws: true } },
    },
  });
  await vite.listen();
  const base = `http://127.0.0.1:${WEB_PORT}`;
  try { await waitFor(`http://127.0.0.1:${API_PORT}/api/v1/health`); } catch (e) { throw new Error(`${e.message}\n${apiOut.slice(-2000)}`); }
  await waitFor(`${base}/api/v1/health`);
  log(`api :${API_PORT} + vite :${WEB_PORT} up`);

  const stamp = Date.now();
  const A = await newUser("a", { width: 1440, height: 900 });
  const B = await newUser("b", { width: 1280, height: 800 });
  try {
    // Avery and Blake share #workshop; Avery also has #porch.
    await gotoReady(A.page, `${base}/signup`);
    await signup(A.page, "Avery", `avery-${stamp}@example.test`);
    if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
    const porch = await call(A.page, "POST", "rooms", { name: "porch" });
    if (porch.status !== 201) throw new Error(`#porch: ${JSON.stringify(porch)}`);
    // Wait for #porch in the room list first (2026-12-04, ship 24): it arrives live and adds a row ABOVE + NEW ROOM,
    // so a click aimed before it lands hit the old spot, the form never opened, and typing the room name found no
    // input (1 run in 3 alone on a quiet box).
    await textIn(A.page, 'nav.roomlist[aria-label="Rooms"]', "porch");
    await clickText(A.page, "button", "+ NEW ROOM");
    await A.page.type('input[aria-label="Room name"]', "workshop");
    await clickText(A.page, "button", "CREATE");
    await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
    const roomId = A.page.url().split("/r/")[1];
    await clickText(A.page, "button", "INVITE");
    await clickText(A.page, "button", "MAKE LINK"); // M1 (2026-12-05): the popover says the 7 day / 25 use defaults first
    await A.page.waitForSelector(".invite-link");
    const link = await A.page.$eval(".invite-link", (el) => el.value);
    await A.page.click('.invite-pop button[aria-label="Close"]');
    await gotoReady(B.page, link.replace(/^https?:\/\/[^/]+/, base));
    await clickText(B.page, "a", "MAKE AN ACCOUNT");
    await signup(B.page, "Blake", `blake-${stamp}@example.test`);
    await B.page.waitForFunction(() => location.pathname.startsWith("/invite/"));
    await clickText(B.page, "button", "JOIN ROOM");
    await B.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, roomId);
    await subscribed(B.page, roomId);
    await B.page.waitForSelector(".roomview .compose textarea");
    await B.page.evaluate(() => { window.__noReload = true; });
    log("Avery and Blake share #workshop");

    // 1. Pop out from the room's header.
    await textIn(A.page, ".memberpanel", "Blake");
    await clickSel(A.page, '.roomhead button[aria-label="Pop the chat out"]');
    await A.page.waitForSelector(`${PANEL} .floatchat-pick`, { visible: true });
    const picked = await A.page.$eval(`${PANEL} .floatchat-pick`, (s) => s.value);
    if (picked !== roomId) throw new Error(`the panel holds ${picked}, not #workshop`);
    await textIn(A.page, ".popped-out", "#WORKSHOP IS IN THE FLOATING CHAT");
    if (await A.page.$(".roomview .feed")) throw new Error("the room page still shows its own chat beside the panel");
    await A.page.waitForSelector(`${PANEL} .compose textarea`, { visible: true });
    await A.page.waitForFunction(() => document.activeElement?.matches("section.floatchat .compose textarea"), { timeout: T });
    const popped = await A.page.$eval('.roomhead button.float-pop', (b) => b.getAttribute("aria-pressed"));
    if (popped !== "true") throw new Error("⧉ isn't pressed while the chat is out");
    log("1: ⧉ popped #workshop out: the panel floats with its composer ready; the room's page shows the note, not a second chat");

    // 2. The doc page under it.
    await clickText(A.page, ".roomhead a.room-tab", "DOCS");
    await A.page.waitForFunction((id) => location.pathname === `/r/${id}/docs`, { timeout: T }, roomId);
    await clickText(A.page, "button", "+ NEW DOCUMENT");
    await A.page.waitForSelector(".docs-new input");
    await A.page.type(".docs-new input", "Bracket v2");
    await clickSel(A.page, ".docs-new button[type=submit]");
    await A.page.waitForFunction((id) => new RegExp(`^/r/${id}/docs/[0-9a-f-]{36}$`).test(location.pathname), { timeout: T }, roomId);
    await A.page.waitForFunction(() => { const el = document.querySelector("textarea.doc-text"); return el && !el.readOnly; }, { timeout: T });
    await A.page.evaluate(() => { const el = document.querySelector("textarea.doc-text"); el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
    await A.page.keyboard.type("# Bracket v2\n\nWall thickness 3 mm. Fillet the inside corner.\n", { delay: 3 });
    if (!(await A.page.$(PANEL))) throw new Error("the panel went away on the doc page");
    if ((await A.page.$eval(`${PANEL} .floatchat-pick`, (s) => s.value)) !== roomId) throw new Error("the panel changed room on the doc page");
    log("2: on #workshop's doc page the panel floats over the document, still on #workshop");

    // 3. Drag by the grip, resize from the corner; the doc keeps the focus throughout.
    await A.page.evaluate(() => document.querySelector("textarea.doc-text").focus());
    const before = await panelBox(A.page);
    const want = { x: 1440 - 380 - 16, y: 900 - 500 - 16, w: 380, h: 500 };
    if (!sameBox(before, want)) throw new Error(`the panel opened at ${JSON.stringify(before)} (want the start place ${JSON.stringify(want)})`);
    await drag(A.page, `${PANEL} .floatchat-grip`, -520, -260);
    let box = await panelBox(A.page);
    if (!sameBox(box, { ...before, x: before.x - 520, y: before.y - 260 })) throw new Error(`dragged by -520,-260 from ${JSON.stringify(before)} it is at ${JSON.stringify(box)}`);
    if ((await active(A.page)) !== "textarea.doc-text") throw new Error(`the drag took the focus from the doc: ${await active(A.page)}`);
    await drag(A.page, `${PANEL} .floatchat-resize`, 70, 40);
    let moved = await panelBox(A.page);
    if (!sameBox(moved, { ...box, w: box.w + 70, h: box.h + 40 })) throw new Error(`resized by 70,40 from ${JSON.stringify(box)} it is ${JSON.stringify(moved)}`);
    if ((await active(A.page)) !== "textarea.doc-text") throw new Error(`the resize took the focus from the doc: ${await active(A.page)}`);
    // The grip reads as one: "Drag to resize", in a colour brighter than the border, a bigger target than the old 16 px.
    const grip0 = await A.page.$eval(`${PANEL} .floatchat-resize`, (b) => {
      const r = b.getBoundingClientRect();
      return { title: b.title, w: r.width, h: r.height, color: getComputedStyle(b).color, line: getComputedStyle(b.closest(".floatchat")).borderTopColor };
    });
    if (grip0.title !== "Drag to resize" || grip0.w < 24 || grip0.h < 24 || grip0.color === grip0.line) throw new Error(`the resize grip: ${JSON.stringify(grip0)}`);
    // 2026-12-04: every edge resizes. The left edge, dragged left: the left side follows, the right side stays put; the
    // top edge, dragged up: the top follows, the bottom stays. Each with its cursor; the doc keeps the focus.
    const cursors = await A.page.$$eval(`${PANEL} .floatchat-edge`, (es) => Object.fromEntries(es.map((e) => [e.className.split(" e-")[1], getComputedStyle(e).cursor])));
    const wantCursors = { n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", ne: "nesw-resize", nw: "nwse-resize", sw: "nesw-resize" };
    if (JSON.stringify(cursors) !== JSON.stringify(Object.fromEntries(Object.keys(cursors).map((k) => [k, wantCursors[k]]))) || Object.keys(cursors).length !== 7) {
      throw new Error(`the edges' cursors: ${JSON.stringify(cursors)}`);
    }
    await drag(A.page, `${PANEL} .floatchat-edge.e-w`, -60, 15);
    let edged = await panelBox(A.page);
    if (!sameBox(edged, { ...moved, x: moved.x - 60, w: moved.w + 60 })) throw new Error(`the left edge dragged by -60 from ${JSON.stringify(moved)}: ${JSON.stringify(edged)}`);
    await drag(A.page, `${PANEL} .floatchat-edge.e-n`, 10, -50);
    const topped = await panelBox(A.page);
    if (!sameBox(topped, { ...edged, y: edged.y - 50, h: edged.h + 50 })) throw new Error(`the top edge dragged by -50 from ${JSON.stringify(edged)}: ${JSON.stringify(topped)}`);
    if ((await active(A.page)) !== "textarea.doc-text") throw new Error(`an edge resize took the focus from the doc: ${await active(A.page)}`);
    // Keyboard: arrow keys on the grip still resize from the corner (then put back).
    await A.page.focus(`${PANEL} .floatchat-resize`);
    await A.page.keyboard.press("ArrowRight");
    await A.page.keyboard.press("ArrowDown");
    edged = await panelBox(A.page);
    if (!sameBox(edged, { ...topped, w: topped.w + 16, h: topped.h + 16 })) throw new Error(`arrow keys on the grip: ${JSON.stringify(edged)} from ${JSON.stringify(topped)}`);
    await A.page.keyboard.press("ArrowLeft");
    await A.page.keyboard.press("ArrowUp");
    if (!sameBox(await panelBox(A.page), topped)) throw new Error(`arrow keys back: ${JSON.stringify(await panelBox(A.page))}`);
    if (process.argv.includes("--mockups")) {
      // The grip and a lit edge, close up: the pointer resting on the left edge (the chat drawn, not LOADING).
      await textIn(A.page, `${PANEL} .feed`, "made a doc").catch(() => undefined);
      const lb = await (await A.page.$(`${PANEL} .floatchat-edge.e-w`)).boundingBox();
      await A.page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height * 0.7);
      await sleep(250);
      await A.page.screenshot({ path: join(outDir, "floating-chat-resize-1440.png"), clip: { x: Math.max(0, topped.x - 24), y: Math.max(0, topped.y - 24), width: Math.min(1440 - Math.max(0, topped.x - 24), topped.w + 48), height: Math.min(900 - Math.max(0, topped.y - 24), topped.h + 48) } });
    }
    await A.page.evaluate(() => document.querySelector("textarea.doc-text").focus());
    moved = topped;
    // Dragged past an edge, it stops at the edge (the mouse stays inside the window: headless Chrome drops a button
    // release outside it). The grip is near the panel's top left, so the mouse at the window's corner pulls the panel
    // past the top left; at the bottom right corner, past the bottom and right edges.
    const grip = await (await A.page.$(`${PANEL} .floatchat-grip`)).boundingBox();
    const gx = grip.x + grip.width / 2;
    const gy = grip.y + grip.height / 2;
    await drag(A.page, `${PANEL} .floatchat-grip`, 2 - gx, 2 - gy);
    box = await panelBox(A.page);
    if (box.x !== 0 || box.y !== 0) throw new Error(`dragged past the top left it is at ${JSON.stringify(box)} (want 0,0)`);
    const grip2 = await (await A.page.$(`${PANEL} .floatchat-grip`)).boundingBox();
    await drag(A.page, `${PANEL} .floatchat-grip`, 1438 - (grip2.x + grip2.width / 2), 898 - (grip2.y + grip2.height / 2));
    box = await panelBox(A.page);
    if (box.x !== 1440 - moved.w || box.y !== 900 - moved.h) throw new Error(`dragged past the bottom right it is at ${JSON.stringify(box)}`);
    await drag(A.page, `${PANEL} .floatchat-grip`, moved.x - box.x, moved.y - box.y);
    box = await panelBox(A.page);
    if (!sameBox(box, moved)) throw new Error(`dragged back it is at ${JSON.stringify(box)} (want ${JSON.stringify(moved)})`);
    log(`3: dragged from ${before.x},${before.y}, resized from the corner grip ("${grip0.title}", ${Math.round(grip0.w)} px), then the left edge by -60 and the top edge by -50 (the far sides stayed put; seven edges and corners with their cursors) to ${moved.x},${moved.y} ${moved.w} x ${moved.h}; arrow keys on the grip resized and back; stopped at the window's edges (top left and bottom right) and dragged back; the doc kept the focus`);

    // 4. Avery sends from the panel; Blake sees it live.
    const hello = `From the floating chat ${stamp}`;
    await A.page.click(`${PANEL} .compose textarea`);
    await A.page.keyboard.type(hello);
    await A.page.keyboard.press("Enter");
    await textIn(A.page, `${PANEL} .feed`, hello);
    await textIn(B.page, ".roomview .feed", hello);
    log("4: Avery sent from the panel; Blake's room page showed it live");

    // 5. Avery types in the doc; Blake replies; the panel shows it, the doc keeps the focus.
    await A.page.evaluate(() => { const el = document.querySelector("textarea.doc-text"); el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
    await A.page.keyboard.type("Holes: M4 clearance.", { delay: 3 });
    const reply = `Blake here, 3 mm is fine ${stamp}`;
    await B.page.type(".roomview .compose textarea", reply);
    await B.page.keyboard.press("Enter");
    await textIn(A.page, `${PANEL} .feed`, reply);
    if ((await active(A.page)) !== "textarea.doc-text") throw new Error(`Blake's reply took the focus from the doc: ${await active(A.page)}`);
    const docText = await A.page.$eval("textarea.doc-text", (el) => el.value);
    if (!docText.includes("Holes: M4 clearance.")) throw new Error(`the doc lost typing: ${JSON.stringify(docText)}`);
    await A.page.keyboard.press("Escape");
    await sleep(200);
    if ((await panelBox(A.page)).cls.includes("is-bar")) throw new Error("Escape in the doc shrank the panel");
    log("5: Blake's reply showed live in Avery's panel while Avery typed in the doc; the doc kept the focus and its Escape");

    // 6. The Library: no room on the page. Blake writes again: live there too, and not counted unread.
    await clickSel(A.page, 'nav[aria-label="Spaces"] a[data-space="library"]');
    await A.page.waitForFunction(() => location.pathname === "/library", { timeout: T });
    await A.page.waitForSelector(`${PANEL} .compose textarea`, { visible: true });
    await textIn(A.page, `${PANEL} .feed`, reply);
    const again = `Printing it now ${stamp}`;
    await B.page.type(".roomview .compose textarea", again);
    await B.page.keyboard.press("Enter");
    await textIn(A.page, `${PANEL} .feed`, again);
    await sleep(500);
    const workBadge = await A.page.$eval('nav[aria-label="Spaces"] a[data-space="work"]', (a) => a.querySelector(".spine-badge")?.textContent ?? null);
    if (workBadge) throw new Error(`WORK counts ${workBadge} unread for a message on screen in the panel`);
    log("6: on the Library the panel kept #workshop; Blake's next message arrived live and WORK counted no unread for it");

    // 7. Escape in the panel shrinks it; a click on its name opens it again.
    await A.page.click(`${PANEL} .compose textarea`);
    await A.page.keyboard.press("Escape");
    await A.page.waitForSelector(`${PANEL}.is-bar`, { visible: true });
    const barName = await A.page.$eval(`${PANEL} .floatchat-barname`, (b) => b.getAttribute("aria-label"));
    if (!barName?.includes("#workshop")) throw new Error(`the bar says ${barName}`);
    const bar = await panelBox(A.page);
    if (!near(bar.x, moved.x) || !near(bar.y, moved.y) || bar.h > 60) throw new Error(`the bar is ${JSON.stringify(bar)} (want ${moved.x},${moved.y}, one row)`);
    if ((await active(A.page)) !== "button.floatchat-barname") throw new Error(`after Escape the focus is on ${await active(A.page)}`);
    await A.page.click(`${PANEL} .floatchat-barname`);
    await A.page.waitForSelector(`${PANEL} .compose textarea`, { visible: true });
    if (!sameBox(await panelBox(A.page), moved)) throw new Error(`opened again it is at ${JSON.stringify(await panelBox(A.page))}`);
    log("7: Escape in the panel shrank it to a bar named #workshop where it stood (focus on the bar); a click opened it again");

    // 8. Reload: same place, size and room; the picker lists both rooms; pick #porch and back.
    await A.page.goBack();
    await A.page.waitForFunction(() => /\/docs\/[0-9a-f-]{36}$/.test(location.pathname), { timeout: T });
    await reloadReady(A.page);
    await A.page.waitForSelector(`${PANEL} .compose textarea`, { visible: true });
    const reloaded = await panelBox(A.page);
    if (!sameBox(reloaded, moved)) throw new Error(`after a reload the panel is at ${JSON.stringify(reloaded)} (want ${JSON.stringify(moved)})`);
    if ((await A.page.$eval(`${PANEL} .floatchat-pick`, (s) => s.value)) !== roomId) throw new Error("after a reload the panel lost its room");
    await textIn(A.page, `${PANEL} .feed`, again);
    if ((await active(A.page)).includes("floatchat")) throw new Error("a reload put the focus in the panel");
    const options = await A.page.$$eval(`${PANEL} .floatchat-pick option`, (os) => os.map((o) => o.textContent));
    if (!options.includes("#workshop") || !options.includes("#porch")) throw new Error(`the picker lists ${JSON.stringify(options)}`);
    await A.page.select(`${PANEL} .floatchat-pick`, porch.json.id);
    await textIn(A.page, `${PANEL} .feed`, "THE BEGINNING OF #PORCH");
    await A.page.select(`${PANEL} .floatchat-pick`, roomId);
    await textIn(A.page, `${PANEL} .feed`, again);
    log(`8: a reload kept it open at ${reloaded.x},${reloaded.y} ${reloaded.w} x ${reloaded.h} on #workshop; the picker lists ${options.join(", ")}; #porch and back`);

    // 9. A smaller window keeps it on screen; the full window puts it back.
    await A.page.setViewport({ width: 900, height: 600 });
    await sleep(300);
    const small = await panelBox(A.page);
    if (!onScreen(small)) throw new Error(`at 900 x 600 the panel is off screen: ${JSON.stringify(small)}`);
    await A.page.setViewport({ width: 1440, height: 900 });
    await sleep(300);
    if (!sameBox(await panelBox(A.page), moved)) throw new Error(`back at 1440 x 900 it is at ${JSON.stringify(await panelBox(A.page))}`);
    log(`9: at 900 x 600 the panel was wholly on screen (${small.x},${small.y} ${small.w} x ${small.h}); at 1440 x 900 back where it was`);

    // 10. The desktop screenshot over the doc page.
    mkdirSync(outDir, { recursive: true });
    await A.page.evaluate(() => document.activeElement?.blur?.());
    await A.page.screenshot({ path: join(outDir, "floating-chat-1440.png") });

    // 11. A phone: the drawer.
    await A.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await loadScreenGone(A.page); // isMobile reloads the page
    await A.page.waitForSelector(`${PANEL}.is-drawer.is-up .compose textarea`, { visible: true });
    let d = await panelBox(A.page);
    const upH = Math.round(Math.min(844, Math.max(320, 844 * 0.72)));
    if (d.x !== 0 || d.w !== 390 || !near(d.y + d.h, 844) || !near(d.h, upH)) throw new Error(`the drawer is ${JSON.stringify(d)} (want 0..390 wide, ${upH} tall, at the bottom)`);
    await textIn(A.page, `${PANEL} .feed`, again);
    await noSidewaysScroll(A.page, "390 drawer up");
    await A.page.tap(`${PANEL} .floatchat-pull`);
    await A.page.waitForSelector(`${PANEL}.is-drawer:not(.is-up)`);
    await sleep(300);
    d = await panelBox(A.page);
    if (d.h > 56 || !near(d.y + d.h, 844) || d.w !== 390) throw new Error(`pulled down the bar is ${JSON.stringify(d)}`);
    const appBottom = await A.page.$eval(".app", (el) => el.getBoundingClientRect().bottom);
    if (appBottom > d.y + 0.5) throw new Error(`the page runs under the bar (page bottom ${appBottom}, bar top ${d.y})`);
    const pullName = await A.page.$eval(`${PANEL} .floatchat-pull`, (b) => b.getAttribute("aria-label"));
    if (!pullName?.startsWith("Pull up the chat: #workshop")) throw new Error(`the bar says ${pullName}`);
    await noSidewaysScroll(A.page, "390 bar");
    await A.page.tap(`${PANEL} .floatchat-pull`);
    await A.page.waitForSelector(`${PANEL}.is-drawer.is-up .compose textarea`, { visible: true });
    await sleep(300);
    const fromPhone = `From the phone drawer ${stamp}`;
    await A.page.type(`${PANEL} .compose textarea`, fromPhone);
    await A.page.tap(`${PANEL} .compose .send`); // a touch phone's return makes a new line; SEND sends
    await textIn(A.page, `${PANEL} .feed`, fromPhone);
    await textIn(B.page, ".roomview .feed", fromPhone);
    await A.page.evaluate(() => document.activeElement?.blur?.());
    await A.page.screenshot({ path: join(outDir, "floating-chat-390.png") });
    log(`11: at 390 x 844 the chat is a drawer: ${upH} px up, a ${d.h} px bar down with the page above it, the full width, nothing sideways; sent from it and Blake saw it`);

    if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
    const errs = [...A.errors.map((e) => `A ${e}`), ...B.errors.map((e) => `B ${e}`)].filter((e) => !/401 \(Unauthorized\)/.test(e));
    if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
    console.log(`FLOATING CHAT PASS: popped out from the room header (the room page shows a note, not a second chat), floats over a doc page and the Library, dragged, resized and stopped at the edge with the doc keeping the focus, sent from it and seen live by the other person, the reply live in it with no focus taken and no unread counted, Escape to a bar and back, a reload in the same place and room, the picker's rooms, a smaller window keeps it on screen, the phone drawer up and down with the page above its bar. Screenshots in ${outDir}`);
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
  console.error("FLOATING CHAT FAIL:", e instanceof Error ? e.stack : e);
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
