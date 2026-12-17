// What: browser check for public rooms (PHASE1-SPEC S2 "Public rooms", 2026-12-02) against the REAL API, plus mock
// mode. The owner makes a room public from the ⚙ menu (the confirm states the warning; the API alone refuses without
// confirm: true); a second person finds it under BROWSE ROOMS, joins, reads what was said before, and both see each
// other's messages live; the owner makes it private, the second person's tag and feed change live with no reload; a
// third person no longer finds it and can't join it. Every page this slice touches is checked at Jason's five widths
// (344, 390, 768, 1024, 1440): no sideways scroll, and every control of the slice wholly on screen.
// Why: the spec's "done" for the web half is this check; the rules are unit-tested (live/public-rooms.test.ts).
// How: like room-delete.mjs, it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite
// preview` take free ephemeral ports it picks (never a protected one), Chrome runs headless on throwaway profiles in temp
// folders, and at the end it stops only the processes it started, by pid, and removes its temp folders.
// Repair (2026-12-02, verifier): a tab whose socket is down when the room goes public gets the PUBLIC tag and a notice
// after it reconnects (the page's WebSocket is held shut for a moment through a hook installed before the app loads); a
// member looking at another room gets the notice; the header is measured with 14-, 40- and 80-character room names at
// all five widths, against the header's own box as well as the viewport (at 1440 the right rail hides an overflow).
// Run:   node apps/web/e2e/public-rooms.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/public-rooms.mjs --mockups    (also refresh the committed screenshots)
// Output: screenshots public-rooms-confirm.png, -browse.png, -joined.png, -private.png, -<width>.png. By default they go
// to a temp folder whose path is printed (kept), so a rerun leaves no tracked file dirty; with --mockups they overwrite
// the committed copies in docs/mockups (commit or restore them after). Prints "PUBLIC ROOMS PASS" or "PUBLIC ROOMS FAIL: ...".
// Stale when: the labels change (selectors are button text and aria-labels), or the room routes move.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { meMenuItem } from "./lib/me-menu.mjs"; // card #41: SIGN OUT is in the ME menu only
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-public-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
/** What headerFits saw of the room's name at each width: "<width>:<characters shown>/<characters>[ icon]". */
const headerShown = [];
const WARNING = "Making a room public lets anyone here join, read everything already said in it and see every file in it"; // UPLOADS-SPEC F1d

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[public-rooms ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-public-${label}-`)); temps.push(d); return d; };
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
  // The app's WebSocket, wrapped before the app loads: window.__sockets lists them, and while window.__wsBlocked is set a
  // new socket dials a port nothing listens on (127.0.0.1:9, never bound here), so the app's reconnect keeps failing
  // until the check lets it through. Nothing else about the socket changes.
  await page.evaluateOnNewDocument(() => {
    const Real = window.WebSocket;
    window.__sockets = [];
    window.WebSocket = class extends Real {
      constructor(url, protocols) {
        super(window.__wsBlocked ? "ws://127.0.0.1:9/" : url, protocols);
        window.__sockets.push(this);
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
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t || el.textContent?.includes(t)),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, name, email) {
  await loadScreenGone(page); // a cold load of /signup shows the load screen until the session check answers
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "public-rooms-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page); // off /signup, then the load screen gone (its clicks would land on the picture)
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every element matching `sel` (at least one) lies wholly inside the viewport. */
async function onScreen(page, sel, what) {
  const boxes = await page.$$eval(sel, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: innerWidth, h: innerHeight, vis: b.width > 0 && b.height > 0 };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const r of boxes) {
    if (!r.vis) throw new Error(`${what}: ${sel} has no size`);
    if (r.l < 0 || r.t < 0 || r.r > r.w + 0.5 || r.b > r.h + 0.5) throw new Error(`${what}: ${sel} at [${r.l},${r.t},${r.r},${r.b}] outside ${r.w}x${r.h}`);
  }
}

const feedHas = (page, text) => page.waitForFunction((t) => document.querySelector(".feed")?.textContent?.includes(t), { timeout: T }, text);
// The tag's word: its text, or (shrunk to an icon, compact-tag.ts) its data-tag.
const tagIs = (page, word) => page.waitForFunction((w) => document.querySelector(".roomhead .vis-tag")?.getAttribute("data-tag") === w, { timeout: T }, word);
const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);

/** At phone width the room list is a drawer: open it (☰) if the BROWSE ROOMS entry isn't showing. */
async function openBrowse(page) {
  const link = await page.$(".browse-link");
  const shown = link && await link.evaluate((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.left >= 0 && b.right <= innerWidth; });
  if (!shown) { await page.click('button[aria-label="Open rooms"]'); await sleep(300); }
  await page.click(".browse-link");
  await page.waitForFunction(() => location.pathname === "/browse");
  await page.waitForSelector(".browse-list, .browse-empty");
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

/** A room name of exactly `n` characters, made of words (names may be ROOM_NAME_MAX = 80). */
function nameOf(n) {
  const words = "maintenance crew lounge north tower boiler room parts and tools night shift west wing elevator machine room log book";
  return words.slice(0, n - 1) + "z";
}

/**
 * The room header at width `w`: no sideways scroll, every control on screen AND inside the header's own box (at 1440
 * the right rail covers an overflow the viewport test misses: verifier finding 2), the name at least 40 px wide.
 * Returns the name's width.
 */
async function headerFits(owner, w, what) {
  await noSidewaysScroll(owner, `${what} ${w}`);
  const headerControls = [".roomhead .name", ".roomhead .vis-tag", ".roomhead .invite-btn", 'button[aria-label="Room settings"]', ".roomhead .nbell-btn"];
  if (w <= 1100) headerControls.push('button[aria-label="Show members"]'); // the members drawer's button (below 1100 px)
  if (w <= 760) headerControls.push('.roomhead button[aria-label="Open rooms"]'); // the room list's drawer (phone)
  for (const sel of headerControls) await onScreen(owner, sel, `${what} ${w}`);
  const fit = await owner.$eval(".roomhead", (h, sels) => {
    const hb = h.getBoundingClientRect();
    const cb = h.closest(".center")?.getBoundingClientRect() ?? hb;
    const out = sels.flatMap((s) => [...document.querySelectorAll(s)]).map((e) => {
      const b = e.getBoundingClientRect();
      return { what: e.getAttribute("aria-label") || e.className, l: Math.round(b.left), r: Math.round(b.right) };
    }).filter((b) => b.l < hb.left - 0.5 || b.r > hb.right + 0.5);
    return { sw: h.scrollWidth, cw: h.clientWidth, hr: Math.round(hb.right), cr: Math.round(cb.right), out };
  }, headerControls);
  if (fit.sw > fit.cw || fit.out.length || fit.hr > fit.cr + 0.5) throw new Error(`${what} ${w}: the header overflows its box ${JSON.stringify(fit)}`);
  // The tag must not squeeze the room's name out of the header (it did at 344 before the name and tag shared a box).
  const nameWidth = await owner.$eval(".roomhead .name", (e) => e.getBoundingClientRect().width);
  if (nameWidth < 40) throw new Error(`${what} ${w}: the room's name is ${nameWidth}px wide`);
  // Repair (2026-12-02, verifier): the name shows at least 12 characters (all of a shorter one); the tag, beside it, has
  // shrunk to an icon if it had to (its word kept in data-tag, the tooltip and the accessible name).
  await sleep(150); // the tag's measure runs on the header's resize
  const shown = await owner.$eval(".roomhead", (h) => {
    const n = h.querySelector(".name");
    const t = h.querySelector(".vis-tag");
    const chars = n.textContent.length;
    return { chars, visible: Math.floor(n.clientWidth / (n.scrollWidth / chars) + 0.25), tag: t?.getAttribute("data-tag"), compact: t?.classList.contains("is-compact"), label: t?.getAttribute("aria-label") ?? "", title: t?.getAttribute("title") ?? "" };
  });
  if (shown.visible < Math.min(12, shown.chars)) throw new Error(`${what} ${w}: the room's name shows ${shown.visible} of ${shown.chars} characters ${JSON.stringify(shown)}`);
  if (shown.compact && (!shown.label.startsWith(shown.tag) || !shown.title.startsWith(shown.tag))) throw new Error(`${what} ${w}: the icon tag lost its word ${JSON.stringify(shown)}`);
  headerShown.push(`${w}:${shown.visible}/${shown.chars}${shown.compact ? " icon" : ""}`);
  return nameWidth;
}

/** The five widths: the room header (tag, ⚙, bell), the ⚙ menu, the MAKE PUBLIC confirm, BROWSE and its JOIN/OPEN. */
async function screenSizes(base, owner, browserPage, roomId) {
  const report = [];
  // Verifier finding 2: long names (40 and 80 characters) pushed ⚙, members and bell off screen at 768 and 1024.
  const long = [];
  for (const n of [40, 80]) {
    const r = await api(owner, "POST", "rooms", { name: nameOf(n) });
    if (r.status !== 201) throw new Error(`a ${n}-character room: ${JSON.stringify(r)}`);
    long.push({ n, id: r.body.id });
  }
  for (const w of WIDTHS) {
    const h = w <= 390 ? 740 : w <= 768 ? 1000 : 900;
    for (const p of [owner, browserPage]) await p.setViewport({ width: w, height: h });
    await sleep(300);
    const longWidths = [];
    for (const { n, id } of long) {
      await gotoReady(owner, `${base}/r/${id}`);
      await owner.waitForSelector(".roomhead .vis-tag");
      longWidths.push(`${n} chars ${Math.round(await headerFits(owner, w, `${n}-character room header`))}px`);
      if (n === 80) await owner.screenshot({ path: join(outDir, `public-rooms-long-${w}.png`) });
    }
    // Owner's room view: header controls on screen.
    await gotoReady(owner, `${base}/r/${roomId}`);
    await owner.waitForSelector(".roomhead .vis-tag");
    const nameWidth = await headerFits(owner, w, "room header");
    // The ⚙ menu with its switch item.
    await owner.click('button[aria-label="Room settings"]');
    await owner.waitForSelector(".roommenu-pop .roommenu-item");
    await onScreen(owner, ".roommenu-pop", `⚙ menu ${w}`);
    await onScreen(owner, ".roommenu-pop button", `⚙ menu buttons ${w}`);
    await noSidewaysScroll(owner, `⚙ menu open ${w}`);
    const item = await owner.$eval(".roommenu-pop .roommenu-item", (e) => e.textContent.trim());
    if (item === "MAKE PUBLIC…") {
      await owner.click(".roommenu-pop .roommenu-item");
      await owner.waitForSelector(".modal.make-public");
      await onScreen(owner, ".modal.make-public", `confirm ${w}`);
      await onScreen(owner, ".modal.make-public button", `confirm buttons ${w}`);
      await noSidewaysScroll(owner, `confirm open ${w}`);
      await owner.screenshot({ path: join(outDir, `public-rooms-${w}.png`) });
      await clickText(owner, ".modal.make-public button", "CANCEL");
      await owner.waitForFunction(() => !document.querySelector(".modal.make-public"));
    } else {
      await owner.screenshot({ path: join(outDir, `public-rooms-${w}.png`) });
      await owner.keyboard.press("Escape");
    }
    // BROWSE: reached from the room list (a drawer at phone width), each row's button on screen.
    await openBrowse(browserPage);
    await noSidewaysScroll(browserPage, `browse ${w}`);
    await onScreen(browserPage, ".browse-room .btn", `browse JOIN/OPEN ${w}`);
    await onScreen(browserPage, ".browse .roomhead .name", `browse title ${w}`);
    report.push(`${w}px: header name (${Math.round(nameWidth)}px wide; ${longWidths.join(", ")}, ellipsis; characters shown ${headerShown.splice(0).join(" ")}) + tag + INVITE + ⚙ + bell${w <= 1100 ? " + members" : ""}${w <= 760 ? " + ☰" : ""} on screen, ⚙ menu (${item}) and ${item === "MAKE PUBLIC…" ? "the confirm with both buttons" : "its items"} on screen, BROWSE reached ${w <= 760 ? "through the ☰ drawer" : "from the rail"} with every JOIN/OPEN on screen, no sideways scroll`);
  }
  for (const p of [owner, browserPage]) await p.setViewport({ width: 1440, height: 900 });
  return report;
}

async function realFlow({ base }) {
  const stamp = Date.now();
  const roomName = `open room ${String(stamp).slice(-4)}`;
  const A = await browserAt("owner", { width: 1440, height: 900 });
  const B = await browserAt("joiner", { width: 1440, height: 900 });
  const C = await browserAt("third", { width: 1440, height: 900 });

  // The owner makes a room (private by default: the tag says so) and says something before it goes public.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  await clickText(A.page, "button", "+ NEW ROOM");
  await A.page.type('input[aria-label="Room name"]', roomName);
  await clickText(A.page, "button", "CREATE");
  await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  const roomId = A.page.url().split("/r/")[1];
  await tagIs(A.page, "PRIVATE");
  const box = `textarea[aria-label="Message #${roomName}"]`;
  await A.page.waitForSelector(box);
  await A.page.type(box, "said while it was private");
  await A.page.keyboard.press("Enter");
  await feedHas(A.page, "said while it was private");
  log(`Avery made #${roomName} (${roomId}); the header tag reads PRIVATE`);

  // The API alone: no confirm, no change.
  const noConfirm = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "public" });
  if (noConfirm.status !== 400 || noConfirm.body?.error !== WARNING) throw new Error(`PATCH without confirm: ${JSON.stringify(noConfirm)}`);
  log(`PATCH {visibility:"public"} without confirm: 400 "${noConfirm.body.error}"`);

  // The second and third people exist before the switch; the third can't find the private room.
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  await B.page.waitForSelector(".roomlist");
  await gotoReady(C.page, `${base}/signup`);
  await signup(C.page, "Casey", `casey-${stamp}@example.test`);
  await C.page.waitForSelector(".roomlist");
  await openBrowse(B.page);
  if ((await B.page.$eval(".browse", (e) => e.textContent)).includes(roomName)) throw new Error("a private room is listed under BROWSE");

  // Owner: ⚙ -> MAKE PUBLIC… -> the confirm says it plainly -> MAKE PUBLIC.
  await A.page.click('button[aria-label="Room settings"]');
  await clickText(A.page, ".roommenu-pop button", "MAKE PUBLIC");
  await A.page.waitForSelector(".modal.make-public");
  const says = await A.page.$eval(".modal.make-public", (e) => e.textContent);
  if (!says.includes(WARNING) || !says.includes("every message already in it") || !says.includes(`#${roomName}`)) throw new Error(`the confirm says: ${says}`);
  const focused = await A.page.evaluate(() => document.activeElement?.textContent?.trim());
  if (focused !== "CANCEL") throw new Error(`the confirm's focus starts on ${focused}, not CANCEL`);
  await A.page.screenshot({ path: join(outDir, "public-rooms-confirm.png") });
  await clickText(A.page, ".modal.make-public button", "MAKE PUBLIC");
  await A.page.waitForFunction(() => !document.querySelector(".modal.make-public"));
  await tagIs(A.page, "PUBLIC");
  await feedHas(A.page, "THIS ROOM IS NOW PUBLIC");
  log(`the confirm says "${says.replace(/\s+/g, " ").trim().slice(0, 160)}…" (focus on CANCEL); after MAKE PUBLIC the tag reads PUBLIC and the feed says THIS ROOM IS NOW PUBLIC`);

  // Blake finds it under BROWSE and joins; the earlier message is there; both see each other live.
  await openBrowse(B.page);
  await B.page.waitForFunction((n) => document.querySelector(".browse")?.textContent?.includes(n), { timeout: T }, `#${roomName}`);
  await B.page.screenshot({ path: join(outDir, "public-rooms-browse.png") });
  const row = await B.page.$$eval(".browse-room", (els, n) => els.find((e) => e.textContent.includes(n))?.textContent, `#${roomName}`);
  await clickText(B.page, "button", `JOIN`);
  await B.page.waitForFunction((r) => location.pathname === `/r/${r}`, { timeout: T }, roomId);
  await feedHas(B.page, "said while it was private");
  await tagIs(B.page, "PUBLIC");
  await B.page.evaluate(() => { window.__noReload = "still the same page"; });
  await B.page.type(box, "blake found it in browse");
  await B.page.keyboard.press("Enter");
  await feedHas(A.page, "blake found it in browse");
  await feedHas(A.page, "BLAKE JOINED THE ROOM");
  await A.page.type(box, "welcome blake");
  await A.page.keyboard.press("Enter");
  await feedHas(B.page, "welcome blake");
  await B.page.screenshot({ path: join(outDir, "public-rooms-joined.png") });
  log(`Blake's BROWSE row "${row?.replace(/\s+/g, " ").trim()}"; JOIN opened the room with the message said before; each saw the other's message live`);

  // The owner makes it private; Blake's tab (no reload) shows PRIVATE and the line; Blake stays in.
  await A.page.click('button[aria-label="Room settings"]');
  await clickText(A.page, ".roommenu-pop button", "MAKE PRIVATE");
  await A.page.waitForFunction(() => document.querySelector(".roommenu-note")?.textContent?.includes("is private now"), { timeout: T });
  await tagIs(A.page, "PRIVATE");
  await A.page.keyboard.press("Escape");
  await tagIs(B.page, "PRIVATE");
  await feedHas(B.page, "THIS ROOM IS NOW PRIVATE");
  if ((await B.page.evaluate(() => window.__noReload)) !== "still the same page") throw new Error("Blake's tab reloaded");
  await B.page.type(box, "still here after private");
  await B.page.keyboard.press("Enter");
  await feedHas(A.page, "still here after private");
  await B.page.screenshot({ path: join(outDir, "public-rooms-private.png") });
  log("MAKE PRIVATE: Avery's tag PRIVATE at once; Blake's tag and feed changed live with no reload; Blake still posts");

  // Casey no longer finds it, and the join door is the unknown-room 404.
  await openBrowse(C.page);
  if ((await C.page.$eval(".browse", (e) => e.textContent)).includes(roomName)) throw new Error("Casey still sees the private room under BROWSE");
  const cJoin = await api(C.page, "POST", `rooms/${roomId}/join`);
  if (cJoin.status !== 404) throw new Error(`Casey's join of the private room: ${JSON.stringify(cJoin)}`);
  log(`Casey: BROWSE doesn't list it; POST /rooms/:id/join -> ${cJoin.status} ${JSON.stringify(cJoin.body)}`);

  // Repair (verifier finding 1): Blake's socket is down while the room goes public. After the reconnect the tag must
  // say PUBLIC and a notice must say so (the feed's line was never drawn), with no reload.
  await B.page.evaluate(() => { window.__wsBlocked = true; for (const s of window.__sockets) s.close(); });
  await sleep(300);
  const pub = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true });
  if (pub.status !== 200 || pub.body?.visibility !== "public") throw new Error(`PATCH public with confirm: ${JSON.stringify(pub)}`);
  await sleep(1500);
  const missed = await B.page.$eval(".roomhead .vis-tag", (e) => e.getAttribute("data-tag"));
  if (missed !== "PRIVATE") throw new Error(`Blake's socket wasn't down during the switch (tag ${missed}): the check proves nothing`);
  const offlineFor = Date.now();
  await B.page.evaluate(() => { window.__wsBlocked = false; });
  await tagIs(B.page, "PUBLIC");
  const noticeHas = (page, text) => page.waitForFunction((t) => document.querySelector(".vis-notice")?.textContent?.includes(t), { timeout: T }, text);
  await noticeHas(B.page, `#${roomName} is now public`);
  if ((await B.page.evaluate(() => window.__noReload)) !== "still the same page") throw new Error("Blake's tab reloaded");
  await B.page.screenshot({ path: join(outDir, "public-rooms-missed.png") });
  log(`Blake's socket held shut across MAKE PUBLIC (tag still PRIVATE 1.5 s after the 200); ${Date.now() - offlineFor} ms after it was let through the tag read PUBLIC and the notice said "#${roomName} is now public", no reload`);
  await B.page.click('.vis-notice button[aria-label="Dismiss"]');

  // Repair (verifier finding 3): Blake is looking at another room when the room goes public: a notice says so.
  const other = await api(B.page, "POST", "rooms", { name: `blake public ${String(stamp).slice(-4)}`, visibility: "public" });
  if (other.status !== 201) throw new Error(`a second public room: ${JSON.stringify(other)}`);
  const priv = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "private" });
  if (priv.status !== 200) throw new Error(`PATCH private: ${JSON.stringify(priv)}`);
  await gotoReady(B.page, `${base}/r/${other.body.id}`);
  await tagIs(B.page, "PUBLIC");
  await B.page.waitForFunction((n) => document.querySelector(".roomlist")?.textContent?.includes(n), { timeout: T }, roomName);
  await sleep(500); // the list's subscription is in place
  const pub2 = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true });
  if (pub2.status !== 200) throw new Error(`PATCH public again: ${JSON.stringify(pub2)}`);
  await noticeHas(B.page, `#${roomName} is now public`);
  await B.page.screenshot({ path: join(outDir, "public-rooms-notice.png") });
  const afterPrivate = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "private" });
  if (afterPrivate.status !== 200) throw new Error(`PATCH private again: ${JSON.stringify(afterPrivate)}`);
  log(`Blake in #${other.body.name} when #${roomName} went public: the notice said so; the room is private again`);

  // Repair (2026-12-02, verifier): Blake has no tab open (it went to another address) when the room goes public. On his
  // return the first room-list read compares with what this browser last saw (localStorage) and the notice says so.
  await B.page.waitForFunction((n) => document.querySelector(".roomlist")?.textContent?.includes(n), { timeout: T }, roomName);
  await sleep(500); // the room.updated "private" above has reached Blake's list (and so what this browser saw)
  await B.page.goto("about:blank");
  const pub3 = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true });
  if (pub3.status !== 200) throw new Error(`PATCH public while Blake is away: ${JSON.stringify(pub3)}`);
  await gotoReady(B.page, `${base}/`);
  await noticeHas(B.page, `#${roomName} is now public`);
  await B.page.screenshot({ path: join(outDir, "public-rooms-returned.png") });
  // Said once: the next load has seen it public and says nothing.
  await B.page.click('.vis-notice button[aria-label="Dismiss"]');
  await reloadReady(B.page);
  await sleep(800);
  if (await B.page.$(".vis-notice")) throw new Error("the notice came back on the next load: it should be said once");
  const back = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "private" });
  if (back.status !== 200) throw new Error(`PATCH private after the return: ${JSON.stringify(back)}`);
  log(`Blake away (tab elsewhere) while #${roomName} went public: on his return the notice said so, once; the room is private again`);

  // Repair (2026-12-02, verifier): public -> private -> public with no navigation. Blake's page was loaded while the room
  // was public (the reload above), then it went private (live); going public again must bring the notice again.
  await B.page.waitForFunction((n) => {
    const card = [...document.querySelectorAll(".home-card")].find((c) => c.textContent.includes(`#${n}`));
    return !document.querySelector(".vis-notice") && !!card?.textContent.includes("PRIVATE");
  }, { timeout: T }, roomName); // the "private" above has reached Blake's page, live
  await sleep(300);
  const pub4 = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true });
  if (pub4.status !== 200) throw new Error(`PATCH public a third time: ${JSON.stringify(pub4)}`);
  await noticeHas(B.page, `#${roomName} is now public`);
  log(`public -> private -> public with no navigation in Blake's tab: the notice came again`);

  // Repair (2026-12-02, verifier): Casey has BROWSE open with the room listed; it goes private; her JOIN is the 404, and
  // the sentence stays on screen after the list is read again (the re-read used to clear it at once).
  await openBrowse(C.page);
  await C.page.waitForFunction((n) => document.querySelector(".browse")?.textContent?.includes(n), { timeout: T }, roomName);
  const priv4 = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "private" });
  if (priv4.status !== 200) throw new Error(`PATCH private again: ${JSON.stringify(priv4)}`);
  await C.page.click(`.browse button[aria-label="Join #${roomName}"]`);
  const gone = `#${roomName} isn't open to join any more.`;
  await C.page.waitForFunction((n) => !document.querySelector(".browse-list")?.textContent?.includes(n), { timeout: T }, `#${roomName}`); // re-read
  await sleep(800);
  // Repair (2026-12-02, testers): the sentence is followed by what to do next (someone in the room can send an invite).
  const said = await C.page.$eval(".browse", (e) => {
    const box = e.querySelector(".form-error");
    return { all: box?.textContent ?? "", next: box?.querySelector(".refusal-next")?.textContent ?? "" };
  });
  const goneNext = "Someone in the room can send you an invite link (+ INVITE in the room's header).";
  if (said.all !== `${gone}${goneNext}` || said.next !== goneNext) throw new Error(`after the refused JOIN and the re-read, BROWSE says "${said.all}" (want "${gone}" then "${goneNext}")`);
  log(`Casey's JOIN after it went private: 404, and "${gone}" with "${goneNext}" stayed on screen after the list was read again`);

  // Repair (2026-12-02, privacy): SIGN OUT leaves nothing of Blake's in this browser's storage (the next person on a
  // shared computer could read his room ids and each one's public/private state from commons.seenVisibility.<id>).
  // Signing back in on the same browser is then like a new device: a room that went public while he was signed out
  // gets no notice (PHASE1-SPEC S2, "Public rooms").
  await B.page.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith("commons.seenVisibility.")), { timeout: T });
  await gotoReady(B.page, `${base}/profile`);
  await meMenuItem(B.page, "signout"); // card #41: no longer beside SAVE on /profile
  await B.page.waitForFunction(() => location.pathname === "/signin", { timeout: T });
  const kept = await B.page.evaluate(() => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage) }));
  if (kept.local.length || kept.session.length) throw new Error(`after SIGN OUT this browser still holds ${JSON.stringify(kept)}`);
  const pubOut = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true });
  if (pubOut.status !== 200) throw new Error(`PATCH public while Blake is signed out: ${JSON.stringify(pubOut)}`);
  await loadScreenGone(B.page);
  await B.page.type('input[type="email"]', `blake-${stamp}@example.test`);
  await B.page.type('input[type="password"]', "public-rooms-password-123");
  await clickText(B.page, "button", "SIGN IN");
  await signedIn(B.page);
  await B.page.waitForFunction((n) => document.querySelector(".home, .roomlist")?.textContent?.includes(n), { timeout: T }, roomName);
  await sleep(800);
  if (await B.page.$(".vis-notice")) throw new Error("after signing out and back in, the went-public notice showed: sign-out should have cleared what this browser saw");
  const privOut = await api(A.page, "PATCH", `rooms/${roomId}`, { visibility: "private" });
  if (privOut.status !== 200) throw new Error(`PATCH private after the sign-in: ${JSON.stringify(privOut)}`);
  log(`SIGN OUT left localStorage and sessionStorage empty (no commons.seenVisibility key); signed back in after the room went public, no notice (like a new device)`);

  // The five widths (Avery's owner view, Casey's BROWSE with Blake's own public room in it so a JOIN shows).
  for (const line of await screenSizes(base, A.page, C.page, roomId)) log(line);

  for (const who of [A, B, C]) {
    // Expected console lines: the signed-out GET /me before sign-up (401) and the deliberate PATCH without confirm (400)
    // and Casey's deliberate join of the private room (404), and Blake's held-shut socket's dials to 127.0.0.1:9 (and
    // the close of the socket the check shut). Anything else fails the check.
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)|404 \(Not Found\)|400 \(Bad Request\)|ws:\/\/127\.0\.0\.1:9\//.test(e));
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
  await gotoReady(M.page, `${mbase}/r/r_sage`);
  await M.page.waitForSelector(".mock-tag");
  await tagIs(M.page, "PRIVATE");
  await M.page.click('button[aria-label="Room settings"]');
  await clickText(M.page, ".roommenu-pop button", "MAKE PUBLIC");
  await clickText(M.page, ".modal.make-public button", "MAKE PUBLIC");
  await tagIs(M.page, "PUBLIC");
  await feedHas(M.page, "THIS ROOM IS NOW PUBLIC");
  await openBrowse(M.page);
  await M.page.waitForFunction(() => document.querySelector(".browse")?.textContent?.includes("#lobby"), { timeout: T });
  const opens = await M.page.$$eval(".browse-room", (els) => els.map((e) => e.textContent.replace(/\s+/g, " ").trim()));
  await clickText(M.page, "button", "JOIN");
  await M.page.waitForFunction(() => /\/r\/r_/.test(location.pathname), { timeout: T });
  await M.page.waitForSelector(".feed");
  const joinedName = await M.page.$eval(".roomview", (e) => e.getAttribute("aria-label"));
  log(`mock mode: #planter-sage made public from the ⚙ menu (tag + line); BROWSE listed ${opens.length} rooms; JOIN opened ${joinedName}`);
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  await realFlow(await startReal());
  await mockFlow();
  console.log("PUBLIC ROOMS PASS: the owner made a room public through the confirm, a second person found it in BROWSE, joined, read its history and both saw each other's messages live; MAKE PRIVATE changed the other tab live and hid the room from a third person (join 404); a tab offline during MAKE PUBLIC caught up (tag + notice), a member in another room got the notice; five widths fit with 14-, 40- and 80-character names; mock mode");
} catch (e) {
  failed = true;
  console.error("PUBLIC ROOMS FAIL:", e instanceof Error ? e.stack : e);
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
