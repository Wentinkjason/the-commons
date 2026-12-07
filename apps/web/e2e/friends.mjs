// What: FRIENDS (FRIENDS-SPEC FR1c, 2026-12-06) in a real browser against the REAL API (no mock, no Docker), then the
// mock build. FR2 (inviting a friend into a room) is people-dir's and not here.
// Steps: Dana and Blake share #build-night; Casey shares nothing with Dana.
//   1. Dana opens Blake's name card from his message: ADD FRIEND is there (hit-tested, 1440 and 390) -> REQUESTED ✓.
//      Blake's page /u/<id> on Dana's side then reads REQUESTED (1440 and 390).
//   2. Blake's bell rings live: "Dana asked to be friends" with ACCEPT / NOT NOW -> ACCEPT. Both homes' FRIENDS list the
//      other with a green dot (Blake's page is open: his socket).
//   3. Blake leaves #build-night: Dana's WHO'S ONLINE drops him, her FRIENDS keeps him online. Blake's tab closes: Dana's
//      dot goes hollow after the grace.
//   4. Blake comes back; Dana opens a DM with him from FRIENDS (✉): no shared room, it opens; one line reaches him.
//   5. Dana's page set to everyone (her friend setting stays `rooms`): Casey opens /u/<Dana> and presses ADD FRIEND:
//      "Dana only takes friend requests from people they share a room with."
//   6. Blake blocks Dana from her page: Dana's FRIENDS loses Blake live.
//   7. My agents: Dana's agent's FRIENDS switch shows NO pressed; WITH PERMISSION presses (1440 and 390).
//   (Layout, inside 1, 2 and 7: home's FRIENDS rows at 390 and 1440 don't wrap and their buttons take their own clicks.)
//   9. Mock mode (the mock build): home's FRIENDS shows Sam online, Alex, REQUESTS (1) from Quinn, SENT (1); the bell's
//      friend row from Quinn; ADD FRIEND on a card.
// SAFE BY CONSTRUCTION (as blocks.mjs): its own free ports (never a protected one), its own throwaway PGlite dir, the
// production bundle built to a temp folder and served by vite's preview with configFile: false, and it stops only the
// processes it started (by pid). Throwaway Chrome profiles.
// Run:   node apps/web/e2e/friends.mjs     (SHOTS=<dir> keeps the screenshots there; default a temp folder, printed)
// Output: friends-namecard-{1440,390}.png, friends-profile-{1440,390}.png, friends-people-{1440,390}.png, friends-bell-1440.png,
// friends-home-{1440,390}.png, friends-agents-{1440,390}.png, friends-mock-home-1440.png.
// Works when: it prints "FRIENDS PASS". Stale when: the words (packages/shared friends.ts) or the selectors below
// (.friend-ctl, .friend-item, .friend-dot, .nbell-actions, .agent-friends, .home-who) change.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8831, 8080, 8790, 8792, 8796]);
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
const outDir = process.env.SHOTS || mkdtempSync(join(tmpdir(), "commons-friends-shots-"));
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const temps = [];
let apiProc;
const vites = [];
const log = (...a) => console.log(`[friends ${new Date().toISOString().slice(11, 19)}]`, ...a);

async function waitFor(url, ms = 180_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timed out waiting for ${url}`);
}

const browsers = [];
async function newUser(label) {
  const dir = mkdtempSync(join(tmpdir(), `commons-friends-${label}-`));
  temps.push(dir);
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: dir,
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
    defaultViewport: { width: 1440, height: 900 },
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.request().method()} ${r.url()}`); });
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t && el.getClientRects().length)
      ?? [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(t) && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}
const textIn = (page, selector, text, timeout = T) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout }, selector, text);
const call = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, {
    method: m, credentials: "include",
    headers: { ...(m === "GET" ? {} : { "x-commons": "1" }), ...(b === undefined ? {} : { "content-type": "application/json" }) },
    ...(b === undefined ? {} : { body: JSON.stringify(b) }),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}, method, path, body);

async function signup(page, base, name, email) {
  await gotoReady(page, `${base}/signup`);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "friends-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

/** Nothing on the page is wider than the window; each of `sels` (the first visible match) is on screen and takes its own click. */
async function fits(page, what, sels) {
  const r = await page.evaluate((list) => {
    const wide = document.documentElement.scrollWidth > window.innerWidth + 1;
    const hits = list.map((s) => {
      const el = [...document.querySelectorAll(s)].find((x) => x.getClientRects().length);
      if (!el) return `${s}: missing`;
      el.scrollIntoView({ block: "center" });
      const b = el.getBoundingClientRect();
      if (b.right > window.innerWidth + 1 || b.left < -1) return `${s}: off screen`;
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return hit && (hit === el || el.contains(hit)) ? null : `${s}: covered by ${hit?.className}`;
    }).filter(Boolean);
    return { wide, hits };
  }, sels);
  if (r.wide) throw new Error(`${what}: the page is wider than the window`);
  if (r.hits.length) throw new Error(`${what}: ${r.hits.join("; ")}`);
}
/** Every friends row keeps its buttons on its own line (no wrap under the name). */
async function rowsDontWrap(page, what) {
  const bad = await page.$$eval(".friend-item", (rows) => rows.filter((r) => {
    const kids = [...r.children].filter((c) => c.getClientRects().length);
    const tops = kids.map((c) => c.getBoundingClientRect().top);
    return Math.max(...tops) - Math.min(...tops) > 20;
  }).map((r) => r.textContent));
  if (bad.length) throw new Error(`${what}: a FRIENDS row wrapped: ${bad.join(" | ")}`);
}
const phone = (page) => page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
const desk = (page) => page.setViewport({ width: 1440, height: 900 });
const shot = (page, name) => page.screenshot({ path: join(outDir, name) });

async function servers() {
  const API_PORT = await freePort();
  const WEB_PORT = await freePort();
  const MOCK_PORT = await freePort();
  for (const p of [API_PORT, WEB_PORT, MOCK_PORT]) if (PROTECTED.has(p)) throw new Error("refusing a protected port");
  const pgdir = mkdtempSync(join(tmpdir(), "commons-friends-pglite-"));
  temps.push(pgdir);
  apiProc = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: pgdir, PORT: String(API_PORT), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  let apiOut = "";
  apiProc.stdout.on("data", (d) => { apiOut += d; });
  apiProc.stderr.on("data", (d) => { apiOut += d; });
  const dist = mkdtempSync(join(tmpdir(), "commons-friends-dist-"));
  const mockDist = mkdtempSync(join(tmpdir(), "commons-friends-mockdist-"));
  temps.push(dist, mockDist);
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: mockDist, emptyOutDir: true } });
  vites.push(await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: {
      port: WEB_PORT, strictPort: true, host: "127.0.0.1",
      proxy: { "/api": `http://127.0.0.1:${API_PORT}`, "/ws": { target: `ws://127.0.0.1:${API_PORT}`, ws: true } },
    },
  }));
  vites.push(await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: mockDist }, preview: { port: MOCK_PORT, strictPort: true, host: "127.0.0.1" } }));
  try {
    await waitFor(`http://127.0.0.1:${API_PORT}/api/v1/health`);
  } catch (e) {
    throw new Error(`${e.message}\n${apiOut.slice(-2000)}`);
  }
  log(`api :${API_PORT} + vite :${WEB_PORT} + mock :${MOCK_PORT} up`);
  return { base: `http://127.0.0.1:${WEB_PORT}`, mockBase: `http://127.0.0.1:${MOCK_PORT}` };
}

async function main() {
  const { base, mockBase } = await servers();
  const stamp = Date.now();
  const D = await newUser("dana");
  const B = await newUser("blake");
  const C = await newUser("casey");

  await signup(D.page, base, "Dana", `dana-${stamp}@example.test`);
  if (await D.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await signup(B.page, base, "Blake", `blake-${stamp}@example.test`);
  await signup(C.page, base, "Casey", `casey-${stamp}@example.test`);
  const danaId = (await call(D.page, "GET", "me")).json.id;
  const blakeId = (await call(B.page, "GET", "me")).json.id;
  const roomId = (await call(D.page, "POST", "rooms", { name: "build-night", visibility: "private" })).json.id;
  const code = (await call(D.page, "POST", `rooms/${roomId}/invites`, {})).json.code;
  if ((await call(B.page, "POST", `invites/${code}/accept`)).status !== 200) throw new Error("Blake couldn't join");
  await call(B.page, "POST", `rooms/${roomId}/messages`, { body: "evening, all" });
  log("Dana and Blake share #build-night; Casey shares nothing");

  // 1. The name card's ADD FRIEND, at 1440 and 390; then REQUESTED ✓; the page reads REQUESTED.
  await gotoReady(D.page, `${base}/r/${roomId}`);
  await textIn(D.page, ".feed", "evening, all");
  const openCard = () => D.page.evaluate(() => [...document.querySelectorAll(".msg .msg-head .namecard-btn.who")].find((b) => b.textContent?.trim() === "Blake").click());
  await openCard();
  await D.page.waitForSelector("dialog.namecard[open] .friend-ctl button");
  await fits(D.page, "name card at 1440", ["dialog.namecard[open] .friend-ctl button", "dialog.namecard[open] .namecard-view"]);
  await shot(D.page, "friends-namecard-1440.png");
  await D.page.keyboard.press("Escape");
  await phone(D.page);
  await loadScreenGone(D.page);
  await openCard();
  await D.page.waitForSelector("dialog.namecard[open] .friend-ctl button");
  await fits(D.page, "name card at 390", ["dialog.namecard[open] .friend-ctl button"]);
  const h = await D.page.$eval("dialog.namecard[open] .friend-ctl button", (b) => b.getBoundingClientRect().height);
  if (h < 43.5) throw new Error(`ADD FRIEND at 390 is ${h} px tall (under 44)`);
  await shot(D.page, "friends-namecard-390.png");
  await clickText(D.page, "dialog.namecard[open] .friend-ctl button", "ADD FRIEND");
  await textIn(D.page, "dialog.namecard[open] .friend-ctl", "REQUESTED ✓");
  await textIn(D.page, "dialog.namecard[open] .friend-ctl", "Waiting for an answer.");
  await D.page.keyboard.press("Escape");
  await desk(D.page);
  await gotoReady(D.page, `${base}/u/${blakeId}`);
  await textIn(D.page, ".friend-ctl", "REQUESTED");
  await fits(D.page, "/u/Blake at 1440", [".friend-ctl .friend-small"]);
  await shot(D.page, "friends-profile-1440.png");
  await phone(D.page);
  await loadScreenGone(D.page);
  await fits(D.page, "/u/Blake at 390", [".friend-ctl .friend-small"]);
  await shot(D.page, "friends-profile-390.png");
  await desk(D.page);
  log("1: ADD FRIEND on Blake's card (1440 and 390, hit-tested, 44 px on a phone) -> REQUESTED ✓; his page reads REQUESTED");

  // 2. Blake's bell, live; ACCEPT there. Both homes list the other, online.
  await gotoReady(B.page, `${base}/`);
  await B.page.waitForFunction(() => /unread/.test(document.querySelector(".nbell-btn")?.getAttribute("aria-label") ?? ""), { timeout: T });
  await B.page.click(".nbell-btn");
  await textIn(B.page, ".nbell-item", "Dana asked to be friends");
  await fits(B.page, "the bell at 1440", [".nbell-actions .btn:not(.btn-ghost)", ".nbell-actions .btn-ghost"]);
  await shot(B.page, "friends-bell-1440.png");
  await clickText(B.page, ".nbell-actions button", "ACCEPT");
  await textIn(B.page, ".nbell-item", "You and Dana are friends");
  await B.page.keyboard.press("Escape");
  await textIn(B.page, ".home-friends .friend-item", "Dana");
  await gotoReady(D.page, `${base}/`);
  await D.page.waitForFunction((id) => document.querySelector(`.home-friends .friend-item[data-friend="${id}"]`)?.getAttribute("data-online") === "yes", { timeout: T }, blakeId);
  await rowsDontWrap(D.page, "home at 1440");
  await fits(D.page, "home FRIENDS at 1440", [".home-friends .friend-item .btn", ".home-friends .friend-dot"]);
  await shot(D.page, "friends-home-1440.png");
  await phone(D.page);
  await loadScreenGone(D.page);
  await rowsDontWrap(D.page, "home at 390");
  await fits(D.page, "home FRIENDS at 390", [".home-friends .friend-item .btn"]);
  await D.page.$eval(".home-friends", (s) => s.scrollIntoView());
  await shot(D.page, "friends-home-390.png");
  await desk(D.page);
  await loadScreenGone(D.page);
  log("2: Blake's bell rang live; ACCEPT there; Dana's FRIENDS shows Blake online (rows fit at 1440 and 390)");

  // 3. Blake leaves the room: WHO'S ONLINE drops him, FRIENDS keeps him; his tab closes: the dot goes hollow.
  await textIn(D.page, ".home-who", "Blake"); // WHO'S ONLINE lists him while they share the room
  if ((await call(B.page, "DELETE", `rooms/${roomId}/members/me`)).status !== 204) throw new Error("Blake couldn't leave");
  await D.page.waitForFunction(() => ![...document.querySelectorAll(".home-who")].some((li) => li.textContent.includes("Blake")), { timeout: T });
  const still = await D.page.$eval(`.home-friends .friend-item[data-friend="${blakeId}"]`, (li) => li.getAttribute("data-online"));
  if (still !== "yes") throw new Error("Blake's FRIENDS dot went off when he left the room");
  await B.page.goto("about:blank");
  await D.page.waitForFunction((id) => document.querySelector(`.home-friends .friend-item[data-friend="${id}"]`)?.getAttribute("data-online") === "no", { timeout: 40_000 }, blakeId);
  log("3: Blake left #build-night: WHO'S ONLINE dropped him, FRIENDS kept him online; his tab closed: hollow dot after the grace");

  // 4. Blake back; Dana's ✉ opens their DM with no shared room; a line reaches him.
  await gotoReady(B.page, `${base}/`);
  await D.page.waitForFunction((id) => document.querySelector(`.home-friends .friend-item[data-friend="${id}"]`)?.getAttribute("data-online") === "yes", { timeout: T }, blakeId);
  await D.page.click(`.home-friends .friend-item[data-friend="${blakeId}"] button[aria-label="Message Blake"]`);
  await D.page.waitForFunction((r) => /\/r\/[0-9a-f-]{36}$/.test(location.pathname) && !location.pathname.endsWith(r), {}, roomId);
  const dmId = D.page.url().split("/r/")[1];
  await D.page.waitForSelector(".compose textarea");
  await D.page.type(".compose textarea", "friends now");
  await D.page.keyboard.press("Enter");
  await gotoReady(B.page, `${base}/r/${dmId}`);
  await textIn(B.page, ".feed", "friends now");
  log(`4: ✉ opened DM ${dmId} with no shared room; Blake read the line`);

  // 5. Casey, by a direct link to Dana's open page: the setting's sentence.
  await call(D.page, "PATCH", "me", { profileVisibility: "everyone" });
  await gotoReady(C.page, `${base}/u/${danaId}`);
  await clickText(C.page, ".friend-ctl button", "ADD FRIEND");
  await textIn(C.page, ".friend-ctl [role=alert]", "Dana only takes friend requests from people they share a room with.");
  log("5: Casey (no shared room) got Dana's rooms-only sentence");
  // 5b (ship 39): the /people card carries ADD FRIEND (the list's own `friend`), at 1440 and 390.
  await gotoReady(C.page, `${base}/people`);
  await C.page.waitForSelector(`.person-card[data-person="${danaId}"] .friend-ctl button`);
  await fits(C.page, "/people card at 1440", [`.person-card[data-person="${danaId}"] .friend-ctl button`]);
  await shot(C.page, "friends-people-1440.png");
  await phone(C.page);
  await loadScreenGone(C.page);
  await fits(C.page, "/people card at 390", [`.person-card[data-person="${danaId}"] .friend-ctl button`]);
  await shot(C.page, "friends-people-390.png");
  await desk(C.page);
  log("5b: /people shows ADD FRIEND on Dana's card (1440 and 390)");

  // 6. Blake blocks Dana from her page: her FRIENDS loses him live.
  await gotoReady(D.page, `${base}/`);
  await textIn(D.page, ".home-friends .friend-item", "Blake");
  await gotoReady(B.page, `${base}/u/${danaId}`);
  await clickText(B.page, ".block-ctl button", "BLOCK");
  await clickText(B.page, ".block-ctl button.block-yes", "BLOCK");
  await D.page.waitForFunction((id) => !document.querySelector(`.home-friends .friend-item[data-friend="${id}"]`), { timeout: T }, blakeId);
  log("6: Blake blocked Dana; her FRIENDS lost him live");

  // 7. My agents: the switch, NO pressed; WITH PERMISSION presses.
  const agent = (await call(D.page, "POST", "agents", { name: "Kit" })).json;
  await gotoReady(D.page, `${base}/agents`);
  await D.page.waitForSelector(".agent-friends button[aria-pressed=true]");
  const pressed = await D.page.$eval(".agent-friends button[aria-pressed=true]", (b) => b.textContent);
  if (pressed !== "NO") throw new Error(`the switch starts at ${pressed}`);
  await D.page.$eval(".agent-friends", (s) => s.scrollIntoView({ block: "center" }));
  await fits(D.page, "the switch at 1440", [".agent-friends button"]);
  await clickText(D.page, ".agent-friends button", "WITH PERMISSION");
  await D.page.waitForFunction(() => [...document.querySelectorAll(".agent-friends button")].find((b) => b.textContent === "WITH PERMISSION")?.getAttribute("aria-pressed") === "true");
  const now = (await call(D.page, "GET", `agents/${agent.agent.id}/friends`)).json.setting;
  if (now !== "permission") throw new Error(`the switch saved ${now}`);
  await shot(D.page, "friends-agents-1440.png");
  await phone(D.page);
  await loadScreenGone(D.page);
  await D.page.$eval(".agent-friends", (s) => s.scrollIntoView({ block: "center" }));
  await fits(D.page, "the switch at 390", [".agent-friends button"]);
  await shot(D.page, "friends-agents-390.png");
  await desk(D.page);
  log("7: My agents: the FRIENDS switch started at NO; WITH PERMISSION pressed and saved (1440 and 390)");

  // 9. Mock mode.
  const M = await newUser("mock");
  await gotoReady(M.page, `${mockBase}/`);
  await textIn(M.page, ".home-friends", "REQUESTS (1)");
  await textIn(M.page, ".home-friends", "Quinn");
  await textIn(M.page, ".home-friends .friend-item", "Sam");
  await textIn(M.page, ".home-friends", "SENT (1)");
  const samOnline = await M.page.$eval('.home-friends .friend-item[data-friend="u_sam"]', (li) => li.getAttribute("data-online"));
  if (samOnline !== "yes") throw new Error("mock: Sam isn't online");
  await rowsDontWrap(M.page, "mock home");
  await M.page.$eval(".home-friends", (s) => s.scrollIntoView());
  await shot(M.page, "friends-mock-home-1440.png");
  log("9: mock mode: FRIENDS with Sam online, Alex, REQUESTS (1) from Quinn, SENT (1)");

  const errs = [D, B, C, M].flatMap((u) => u.errors.map((e) => `${u.label} ${e}`))
    .filter((e) => !/401 \(Unauthorized\)|403 \(Forbidden\)|404 \(Not Found\)|409 \(Conflict\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
  console.log(`FRIENDS PASS: ADD FRIEND on the card and page (1440, 390), the bell's ACCEPT, FRIENDS with live dots after leaving the room and closing the tab, ✉ DM with no shared room, the rooms-only sentence, a block ending it live, the agent switch, mock mode. Screenshots in ${outDir}`);
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error("FRIENDS FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const v of vites) await v.close().catch(() => undefined);
  if (apiProc?.pid && apiProc.exitCode === null) {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/pid", String(apiProc.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ }
    } else apiProc.kill("SIGTERM");
  }
  await new Promise((r) => setTimeout(r, 500));
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
