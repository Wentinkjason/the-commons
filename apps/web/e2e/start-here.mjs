// What: browser check for the start-here (2026-12-04, PLAN.md "Decided 2026-12-04 (Jason, TG 37126 ...)" #9; web
// components/RoomAbout.tsx, API apps/api/src/rooms/about.ts), against the REAL API:
//   1. The owner opens ⚙ > ABOUT & WELCOME…, types a description and a welcome with real keys and saves: the description
//      shows under the header at once; the owner (in the room when it was set) gets no welcome note.
//   2. A second person joins through an invite on a 390 px touch phone and opens the room: the description and the welcome
//      note are both there, nothing scrolls sideways, the note's ✕ is a 44 px target. A reload: the note is gone (shown
//      once), the description stays.
//   3. A third person joins at 1440 and puts the note away with ✕; a reload doesn't bring it back.
//   4. A mod's ⋯ menu has ABOUT & WELCOME… too, with the room's text in the boxes; a plain member's has not.
// Why: a newcomer, person or agent, met an empty room with nothing saying what it was for (Juno's card #9).
// How: like room-page.mjs it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview`
// take free ephemeral ports it picks (never a protected one), Chrome runs headless on throwaway profiles in temp
// folders, and at the end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/start-here.mjs          (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: screenshots in a temp folder (printed); with --mockups, docs/mockups. Prints "START HERE PASS" or "START HERE FAIL: ...".
// Stale when: the labels change (selectors are aria-labels and button text), or the /about route moves.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs"; // Chrome on any OS (CHROME_PATH first), as every check since M29
import { gotoReady, loadScreenGone, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-starthere-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const DESCRIPTION = "Planning the spring build: the deck, the shed and the garden beds.";
const WELCOME = "Welcome in! Start with the board's To do column, and say hi here.\nAsk Ren if you get stuck.";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[start-here ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-starthere-${label}-`)); temps.push(d); return d; };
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

async function waitFor(url, ms = 60_000) {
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
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  // Every 401, by method and path: the only one expected is the signed-out GET /me at boot, before sign-up.
  const unauthorized = [];
  page.on("response", (r) => { if (r.status() === 401) unauthorized.push(`${r.request().method()} ${new URL(r.url()).pathname}`); });
  return { label, browser, page, errors, unauthorized };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => (el.textContent?.trim() === t || el.textContent?.includes(t)) && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, base, name, email) {
  await gotoReady(page, `${base}/signup`);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "start-here-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

const textOf = (page, sel) => page.$eval(sel, (el) => el.textContent ?? "").catch(() => null);
const hasEl = (page, sel) => page.$(sel).then((h) => !!h);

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

/** The room page is drawn: its header, its feed and its composer. */
async function roomReady(page, roomId) {
  await page.waitForFunction((id) => location.pathname === `/r/${id}` && !!document.querySelector(".roomview .roomhead") && !!document.querySelector(".compose textarea"), { timeout: T }, roomId);
}

async function joinRoom(P, base, ownerPage, roomId) {
  const inv = await api(ownerPage, "POST", `rooms/${roomId}/invites`, {});
  if (inv.status !== 201) throw new Error(`invite: ${inv.status} ${JSON.stringify(inv.body)}`);
  const acc = await api(P.page, "POST", `invites/${inv.body.code}/accept`);
  if (acc.status !== 200) throw new Error(`accept: ${acc.status} ${JSON.stringify(acc.body)}`);
  await gotoReady(P.page, `${base}/r/${roomId}`);
  await roomReady(P.page, roomId);
}

async function realFlow({ base }) {
  const stamp = Date.now();
  // 1. The owner sets the description and the welcome.
  const A = await browserAt("owner", { width: 1440, height: 900 });
  await signup(A.page, base, "Avery Owner", `avery-${stamp}@example.com`);
  const made = await api(A.page, "POST", "rooms", { name: "spring-build" });
  if (made.status !== 201) throw new Error(`create room: ${made.status}`);
  const roomId = made.body.id;
  await gotoReady(A.page, `${base}/r/${roomId}`);
  await roomReady(A.page, roomId);
  if (await hasEl(A.page, ".room-about")) throw new Error("owner: an about strip before any description was set");
  await A.page.click('button[aria-label="Room settings"]');
  await clickText(A.page, ".roommenu-pop button", "ABOUT & WELCOME");
  await A.page.waitForSelector('textarea[aria-label="Room description"]');
  // The description box has the focus (real keys go there); the welcome is typed with a real Shift+Enter line break.
  await A.page.keyboard.type(DESCRIPTION);
  await A.page.click('textarea[aria-label="Welcome message"]');
  const [w1, w2] = WELCOME.split("\n");
  await A.page.keyboard.type(w1);
  await A.page.keyboard.down("Shift"); await A.page.keyboard.press("Enter"); await A.page.keyboard.up("Shift");
  await A.page.keyboard.type(w2);
  await A.page.screenshot({ path: join(outDir, "start-here-dialog-1440.png") });
  await clickText(A.page, ".room-about-dialog button", "SAVE");
  await A.page.waitForFunction(() => !document.querySelector(".room-about-dialog"), { timeout: T });
  await A.page.waitForFunction((d) => document.querySelector(".room-about-text")?.textContent === d, { timeout: T }, DESCRIPTION);
  if (await hasEl(A.page, ".room-welcome")) throw new Error("owner: the welcome note showed for the owner, who was in the room when it was set");
  const stored = await api(A.page, "GET", `rooms/${roomId}`);
  if (stored.body.description !== DESCRIPTION || stored.body.welcomeText !== WELCOME) throw new Error(`owner: the API holds ${JSON.stringify(stored.body)}`);
  log("owner: ABOUT & WELCOME saved; the description shows under the header; no note for the owner");

  // 2. A second person joins on a 390 px touch phone.
  const B = await browserAt("phone", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await signup(B.page, base, "Blake Newcomer", `blake-${stamp}@example.com`);
  await joinRoom(B, base, A.page, roomId);
  await B.page.waitForSelector(".room-welcome");
  const desc = await textOf(B.page, ".room-about-text");
  if (desc !== DESCRIPTION) throw new Error(`phone: the about strip reads ${JSON.stringify(desc)}`);
  const note = await textOf(B.page, ".room-welcome-text");
  if (note !== WELCOME) throw new Error(`phone: the welcome reads ${JSON.stringify(note)}`);
  const title = await textOf(B.page, ".room-welcome-title");
  if (!title?.includes("SPRING-BUILD")) throw new Error(`phone: the note's title reads ${JSON.stringify(title)}`);
  await noSidewaysScroll(B.page, "phone with the welcome");
  const x = await B.page.$eval(".room-welcome-close", (el) => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height }; });
  if (x.w < 44 || x.h < 44) throw new Error(`phone: the welcome's ✕ is ${x.w}x${x.h}, under 44 px`);
  // The note sits above the chat and the composer is still on screen.
  const fits = await B.page.evaluate(() => {
    const c = document.querySelector(".compose textarea")?.getBoundingClientRect();
    return !!c && c.bottom <= innerHeight + 1 && c.height > 0;
  });
  if (!fits) throw new Error("phone: the composer was pushed off the screen by the welcome");
  await B.page.screenshot({ path: join(outDir, "start-here-welcome-390.png") });
  // It was marked seen when drawn: the API no longer carries it, and a reload shows the description only.
  await B.page.waitForFunction(async (id) => {
    const r = await fetch(`/api/v1/rooms/${id}`); const j = await r.json(); return !("welcome" in j);
  }, { timeout: T, polling: 250 }, roomId);
  await reloadReady(B.page);
  await roomReady(B.page, roomId);
  await B.page.waitForSelector(".room-about-text");
  await sleep(800); // a note would have been drawn by now (the room read is in)
  if (await hasEl(B.page, ".room-welcome")) throw new Error("phone: the welcome showed again after a reload (it is shown once)");
  log("phone 390: the description and the welcome on the first open; ✕ 44 px; nothing sideways; gone after a reload, the description kept");

  // 3. A third person at 1440 puts it away with ✕.
  const C = await browserAt("desk", { width: 1440, height: 900 });
  await signup(C.page, base, "Casey Desk", `casey-${stamp}@example.com`);
  await joinRoom(C, base, A.page, roomId);
  await C.page.waitForSelector(".room-welcome");
  await C.page.screenshot({ path: join(outDir, "start-here-welcome-1440.png") });
  await C.page.click(".room-welcome-close");
  await C.page.waitForFunction(() => !document.querySelector(".room-welcome"), { timeout: T });
  await reloadReady(C.page);
  await roomReady(C.page, roomId);
  await sleep(800);
  if (await hasEl(C.page, ".room-welcome")) throw new Error("desk: the welcome came back after ✕ and a reload");
  if ((await textOf(C.page, ".room-about-text")) !== DESCRIPTION) throw new Error("desk: the description is gone");
  log("desk 1440: ✕ puts the welcome away and it stays away");

  // 4. A mod's ⋯ menu has ABOUT & WELCOME…, with the room's text; a member's has not.
  const promote = await api(A.page, "PATCH", `rooms/${roomId}/members/user/${(await api(C.page, "GET", "me")).body.id}`, { role: "mod" });
  if (promote.status !== 200) throw new Error(`make mod: ${promote.status}`);
  await reloadReady(C.page);
  await roomReady(C.page, roomId);
  await C.page.click('button[aria-label="Room options"]');
  await clickText(C.page, ".roommenu-pop button", "ABOUT & WELCOME");
  await C.page.waitForFunction((d, w) => document.querySelector('textarea[aria-label="Room description"]')?.value === d
    && document.querySelector('textarea[aria-label="Welcome message"]')?.value === w, { timeout: T }, DESCRIPTION, WELCOME);
  await clickText(C.page, ".room-about-dialog button", "CANCEL");
  await B.page.click('button[aria-label="Room options"]');
  await B.page.waitForSelector(".roommenu-pop");
  const memberItems = await B.page.$$eval(".roommenu-pop button", (els) => els.map((e) => e.textContent?.trim()));
  if (memberItems.some((t) => t?.includes("ABOUT"))) throw new Error(`member: the ⋯ menu offers ${JSON.stringify(memberItems)}`);
  log("a mod's ⋯ menu edits the room's text; a member's has no such line");

  // Expected console lines: the signed-out GET /me before sign-up, which the browser logs as a failed load (401), as
  // room-page.mjs and webhook.mjs allow. Any other 401 fails the check.
  for (const P of [A, B, C]) {
    const stray401 = P.unauthorized.filter((r) => r !== "GET /api/v1/me");
    if (stray401.length) throw new Error(`${P.label}: unexpected 401s: ${stray401.join(", ")}`);
    const errs = P.errors.filter((e) => !/status of 401 \(Unauthorized\)/.test(e));
    if (errs.length) throw new Error(`${P.label} browser errors:\n${errs.join("\n")}`);
  }
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  await realFlow(await startReal());
  console.log("START HERE PASS: the owner set the description and welcome from ⚙ with real keys and saw the description at once and no note; a newcomer at 390 touch saw both on the first open (✕ 44 px, nothing sideways, the composer on screen), not the note after a reload; a newcomer at 1440 put it away with ✕ for good; a mod edits from ⋯, a member can't");
} catch (e) {
  failed = true;
  console.error("START HERE FAIL:", e instanceof Error ? e.stack : e);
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
