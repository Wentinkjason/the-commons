// Browser check for S5 notifications against the REAL API, plus a look at mock mode. Not part of `npm test`.
// WHY: PHASE1-SPEC "done" means used in a browser. This drives the bell the way a person would: A @mentions B,
// B's badge lights with no reload, B opens the panel (desktop + phone width), clicks the notification (lands in
// the room, badge drops), then MARK ALL READ clears two more. User text must render as text, never HTML.
// Unlike smoke.mjs it binds NO fixed ports: the API (dev-server.ts on a temp PGlite dir) and `vite preview`
// (inline config, its own proxy) take free ephemeral ports, so it can run while 3000/5180 serve a live room.
// Run:   node apps/web/e2e/notifications.mjs      (needs Chrome at CHROME_PATH; builds the web app itself)
// Every message rings (2026-12-05): B's plain message lights A's bell live as the room's one line (renewed, "· 2 new"); A
// turns #porch to MENTIONS ONLY in the ⚙ menu and B's next plain message rings nothing; B's ⋯ menu carries the same choice.
// Output (a temp folder; with --mockups, docs/mockups): bell-desktop.png, bell-phone.png, bell-mock.png, and since
// 2026-12-05 bell-message-desktop.png, bell-message-phone.png, room-menu-notify-desktop.png, room-menu-notify-phone.png,
// room-options-notify-phone.png. Prints "BELL PASS" or "BELL FAIL".
// Works when: it prints BELL PASS. Stale when: the bell's labels/classes change (selectors are .nbell-*).
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-notifications-shots-")); // --mockups: refresh the committed copies
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]); // 3111, 5181, 5182 added 2026-12-02

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[bell ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-bell-${label}-`)); temps.push(d); return d; };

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
    await new Promise((r) => setTimeout(r, 300));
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
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  await page.evaluateOnNewDocument(() => {
    window.__ws = [];
    const Orig = window.WebSocket;
    window.WebSocket = class extends Orig {
      constructor(...a) { super(...a); this.addEventListener("message", (m) => { try { window.__ws.push(JSON.parse(m.data)); } catch { /* ignore */ } }); }
    };
  });
  return { label, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(t)), { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, name, email) {
  await loadScreenGone(page); // a cold load of /signup shows the load screen until the session check answers
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "bell-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page); // off /signup, then the load screen gone (its clicks would land on the picture)
}

const badge = (page) => page.evaluate(() => document.querySelector(".nbell-badge")?.textContent ?? null);
async function waitBadge(page, want) {
  try {
    await page.waitForFunction((w) => (document.querySelector(".nbell-badge")?.textContent ?? null) === w, { timeout: T }, want);
  } catch {
    const seen = await page.evaluate(() => ({
      badge: document.querySelector(".nbell-badge")?.textContent ?? null,
      frames: window.__ws.filter((f) => f.event === "notification.created").length,
      sockets: window.__ws.filter((f) => f.op === "subscribed").length,
      path: location.pathname,
    }));
    throw new Error(`badge never showed ${want}: ${JSON.stringify(seen)}`);
  }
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
  log(`api :${apiPort} + preview :${webPort} up`);
  return base;
}

async function realFlow(base) {
  const stamp = Date.now();
  const A = await browserAt("a", { width: 1280, height: 800 });
  const B = await browserAt("b", { width: 1280, height: 800 });

  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  await clickText(A.page, "button", "+ NEW ROOM");
  await A.page.type('input[aria-label="Room name"]', "porch");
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
  await clickText(B.page, "a", "MAKE AN ACCOUNT"); // run 3 (UX 31): the invite page itself offers it, signed out
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  await B.page.waitForFunction(() => location.pathname.startsWith("/invite/"));
  await clickText(B.page, "button", "JOIN ROOM");
  await B.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, roomId);
  await B.page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && f.roomIds.includes(id)), { timeout: T }, roomId);
  await B.page.waitForSelector(".nbell-btn");
  if ((await badge(B.page)) !== null) throw new Error("B's badge should be hidden at 0");
  await B.page.evaluate(() => { window.__noReload = true; });
  log("A made #porch, B joined; B's bell shows no badge");

  // A mentions B, with HTML-looking text that must come out as text.
  const box = 'textarea[aria-label="Message #porch"]';
  await A.page.waitForSelector(box);
  await A.page.type(box, "@Blake can you check the <b>hinge</b> & <img src=x onerror=alert(1)> tonight?");
  await A.page.keyboard.press("Escape"); // close the @autocomplete if it is open
  await A.page.keyboard.press("Enter");
  await waitBadge(B.page, "1");
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("B's page reloaded");
  if (!(await B.page.evaluate(() => window.__ws.some((f) => f.event === "notification.created")))) throw new Error("no notification.created frame");
  log("B's badge went to 1 live (notification.created over the socket, no reload)");

  await B.page.click(".nbell-btn");
  await B.page.waitForSelector(".nbell-item.unread");
  const line = await B.page.$eval(".nbell-item", (el) => el.textContent);
  if (!line.includes("Avery mentioned you in #porch:")) throw new Error(`panel line: ${line}`);
  if (!line.includes("<b>hinge</b>") || !line.includes("<img src=x onerror=alert(1)>")) throw new Error(`excerpt not literal text: ${line}`);
  if (await B.page.$(".nbell-panel b img, .nbell-panel img")) throw new Error("excerpt was rendered as HTML");
  mkdirSync(outDir, { recursive: true });
  await B.page.screenshot({ path: join(outDir, "bell-desktop.png") });
  log("panel shows 'Avery mentioned you in #porch: …' as text; bell-desktop.png");

  // Phone width: the bell is in the header and the panel fits the screen.
  await B.page.setViewport({ width: 390, height: 844 }); // isMobile/hasTouch would reload the page
  await new Promise((r) => setTimeout(r, 300));
  const fit = await B.page.evaluate(() => {
    const btn = document.querySelector(".nbell-btn").getBoundingClientRect();
    const p = document.querySelector(".nbell-panel")?.getBoundingClientRect();
    return { btnVisible: btn.width > 0 && btn.right <= innerWidth && btn.top >= 0, panel: p && { left: p.left, right: p.right, w: innerWidth } };
  });
  if (!fit.btnVisible) throw new Error(`bell not visible at phone width: ${JSON.stringify(fit)}`);
  if (!fit.panel || fit.panel.left < 0 || fit.panel.right > fit.panel.w) throw new Error(`panel off-screen at phone width: ${JSON.stringify(fit)}`);
  await B.page.screenshot({ path: join(outDir, "bell-phone.png") });
  log("phone width: bell visible in the header, panel on screen; bell-phone.png");

  // Click the notification: stays in/opens the room, marks it read, badge hides.
  await B.page.click(".nbell-item");
  await B.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, roomId);
  await B.page.waitForFunction(() => !document.querySelector(".nbell-badge"), { timeout: T });
  const after = await B.page.evaluate(async () => (await fetch("/api/v1/notifications")).json());
  if (after.unread !== 0 || !after.notifications[0].readAt) throw new Error(`after click: ${JSON.stringify(after)}`);
  log("click -> room, marked read, badge hidden (server unread 0)");

  // Two more, then MARK ALL READ.
  await B.page.setViewport({ width: 1280, height: 800 });
  for (const t of ["@Blake one", "@Blake two"]) {
    await A.page.type(box, t);
    await A.page.keyboard.press("Escape");
    await A.page.keyboard.press("Enter");
    // Wait until it's in A's feed and the box is empty before typing the next one (the composer is busy while sending).
    await A.page.waitForFunction(
      (sel, text) => document.querySelector(".feed")?.textContent?.includes(text) && document.querySelector(sel)?.value === "",
      { timeout: T }, box, t,
    );
  }
  await waitBadge(B.page, "2");
  await B.page.click(".nbell-btn");
  await B.page.waitForFunction(() => document.querySelectorAll(".nbell-item.unread").length === 2, { timeout: T });
  await clickText(B.page, "button", "MARK ALL READ");
  await B.page.waitForFunction(() => !document.querySelector(".nbell-badge") && !document.querySelector(".nbell-item.unread"), { timeout: T });
  const all = await B.page.evaluate(async () => (await fetch("/api/v1/notifications")).json());
  if (all.unread !== 0 || all.notifications.length !== 3) throw new Error(`after mark all: ${JSON.stringify(all)}`);
  // A was never notified.
  const aList = await A.page.evaluate(async () => (await fetch("/api/v1/notifications")).json());
  if (aList.notifications.length !== 0) throw new Error(`A got notifications: ${JSON.stringify(aList)}`);
  log("two more live, MARK ALL READ -> 0; A has none");

  // Every message rings (2026-12-05, the owner: "these chats should ping every member everytime some one talks"): B says
  // something plain (no mention) and A's bell lights live with the room's line; then A turns #porch down to MENTIONS ONLY
  // in the room's ⚙ menu, B says something plain again, and A's bell stays quiet.
  await A.page.setViewport({ width: 1440, height: 900 });
  await B.page.setViewport({ width: 1440, height: 900 });
  const bBox = 'textarea[aria-label="Message #porch"]';
  const bSays = async (t) => {
    await B.page.waitForSelector(bBox);
    await B.page.type(bBox, t);
    await B.page.keyboard.press("Enter");
    await B.page.waitForFunction((sel, text) => document.querySelector(".feed")?.textContent?.includes(text) && document.querySelector(sel)?.value === "",
      { timeout: T }, bBox, t);
  };
  const framesA = () => A.page.evaluate(() => window.__ws.filter((f) => f.event === "notification.created").length);
  await bSays("plain words for the porch, nobody named");
  await waitBadge(A.page, "1");
  await A.page.click(".nbell-btn");
  await A.page.waitForSelector(".nbell-item.unread");
  const aLine = await A.page.$eval(".nbell-item", (el) => el.textContent);
  if (!aLine.includes("Blake wrote in #porch:") || !aLine.includes("plain words for the porch, nobody named")) throw new Error(`A's line: ${aLine}`);
  await A.page.screenshot({ path: join(outDir, "bell-message-desktop.png") });
  // A second plain message renews the same line (one row, "· 2 new"), never a second row.
  await bSays("and a second one");
  await A.page.waitForFunction(() => document.querySelector(".nbell-item")?.textContent?.includes("· 2 new"), { timeout: T });
  if ((await A.page.$$(".nbell-item")).length !== 1) throw new Error("a renewed room line became two rows");
  await waitBadge(A.page, "1");
  await A.page.setViewport({ width: 390, height: 844 });
  await new Promise((r) => setTimeout(r, 300));
  const aFit = await A.page.evaluate(() => {
    const p = document.querySelector(".nbell-panel")?.getBoundingClientRect();
    return p && { left: p.left, right: p.right, w: innerWidth };
  });
  if (!aFit || aFit.left < 0 || aFit.right > aFit.w) throw new Error(`A's panel off-screen at 390: ${JSON.stringify(aFit)}`);
  await A.page.screenshot({ path: join(outDir, "bell-message-phone.png") });
  log("B's plain message lit A's bell live: 'Blake wrote in #porch: …', renewed to '· 2 new' as one row; bell-message-desktop.png, bell-message-phone.png");
  // The line opens the room and is read.
  await A.page.click(".nbell-item");
  await A.page.waitForFunction(() => !document.querySelector(".nbell-badge"), { timeout: T });
  // A's ⚙ menu: NOTIFY ME, EVERY MESSAGE checked; MENTIONS ONLY. Looked at at 390 and 1440.
  await A.page.click('button[aria-label="Room settings"]');
  await A.page.waitForSelector('[role=menuitemradio][data-notify="all"][aria-checked="true"]');
  const menuFit = await A.page.evaluate(() => {
    const p = document.querySelector(".roommenu-pop")?.getBoundingClientRect();
    return p && { left: p.left, right: p.right, bottom: p.bottom, w: innerWidth, h: innerHeight };
  });
  if (!menuFit || menuFit.left < 0 || menuFit.right > menuFit.w) throw new Error(`room menu off-screen at 390: ${JSON.stringify(menuFit)}`);
  await A.page.screenshot({ path: join(outDir, "room-menu-notify-phone.png") });
  await A.page.click('[role=menuitemradio][data-notify="mentions"]');
  await A.page.waitForSelector('[role=menuitemradio][data-notify="mentions"][aria-checked="true"]');
  await A.page.setViewport({ width: 1440, height: 900 });
  await new Promise((r) => setTimeout(r, 300));
  await A.page.screenshot({ path: join(outDir, "room-menu-notify-desktop.png") });
  const setting = await A.page.evaluate(async (id) => (await fetch(`/api/v1/rooms/${id}`)).json(), roomId);
  if (setting.myNotify !== "mentions") throw new Error(`A's room after MENTIONS ONLY: ${JSON.stringify(setting)}`);
  await A.page.keyboard.press("Escape");
  log("A's ⚙ menu: NOTIFY ME, EVERY MESSAGE -> MENTIONS ONLY (saved: myNotify mentions); room-menu-notify-phone.png, room-menu-notify-desktop.png");
  // B's own menu (⋯) carries the same group, at every message.
  await B.page.click('button[aria-label="Room options"]');
  await B.page.waitForSelector('[role=menuitemradio][data-notify="all"][aria-checked="true"]');
  await B.page.setViewport({ width: 390, height: 844 });
  await new Promise((r) => setTimeout(r, 300));
  await B.page.screenshot({ path: join(outDir, "room-options-notify-phone.png") });
  await B.page.keyboard.press("Escape");
  await B.page.setViewport({ width: 1440, height: 900 });
  // B speaks again: A's bell stays quiet (no frame, no badge, the server's row still read).
  const before = await framesA();
  await bSays("plain again, after A chose mentions only");
  await new Promise((r) => setTimeout(r, 1500));
  if ((await framesA()) !== before) throw new Error("A got a notification.created after MENTIONS ONLY");
  if ((await badge(A.page)) !== null) throw new Error("A's badge lit after MENTIONS ONLY");
  const quiet = await A.page.evaluate(async () => (await fetch("/api/v1/notifications")).json());
  if (quiet.unread !== 0 || quiet.notifications.filter((n) => n.kind === "message").length !== 1) throw new Error(`A's bell after MENTIONS ONLY: ${JSON.stringify(quiet)}`);
  log("A at MENTIONS ONLY: B's next plain message rang nothing (no frame, no badge, unread 0)");

  const errs = [...A.errors.map((e) => `A ${e}`), ...B.errors.map((e) => `B ${e}`)].filter((e) => !/401 \(Unauthorized\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 1280, height: 800 });
  await gotoReady(M.page, `http://127.0.0.1:${port}/`);
  await M.page.waitForSelector(".mock-tag");
  await waitBadge(M.page, "1");
  await M.page.click(".nbell-btn");
  // The seeded mention by its words, not as the first item (2026-12-04, ship 24): G2 seeded the mock with match
  // notifications (read, so the badge stays 1) that list above it, and this check read only the first item.
  const sam = (await M.page.waitForFunction(
    () => [...document.querySelectorAll(".nbell-item")].find((el) => el.textContent?.includes("Sam mentioned you in #workroom")),
    { timeout: T },
  )).asElement();
  await M.page.screenshot({ path: join(outDir, "bell-mock.png") });
  await sam.click();
  await M.page.waitForFunction(() => location.pathname === "/r/r_work" && !document.querySelector(".nbell-badge"), { timeout: T });
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  log("mock mode: seeded mention shows, click opens #workroom and clears the badge; bell-mock.png");
}

let failed = false;
try {
  await realFlow(await startReal());
  await mockFlow();
  console.log("BELL PASS: live badge, panel text-not-HTML, phone width, click->room+read, mark all read, every message rings + MENTIONS ONLY, mock mode");
} catch (e) {
  failed = true;
  console.error("BELL FAIL:", e instanceof Error ? e.stack : e);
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
  await new Promise((r) => setTimeout(r, 500));
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
