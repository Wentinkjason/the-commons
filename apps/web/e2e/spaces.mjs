// What: browser check for SPACES-SPEC S1, the spine (research folder `people-and-agents-platform/SPACES-SPEC.md` 1.2,
// 1.3), against the REAL API and in mock mode. Not part of `npm test`.
// 1. Avery signs up: the spine (nav "Spaces") holds the mark (Home, current on "/") and the registry's live spaces
//    (a space shows only when built; since F2, 2026-12-04, all five are). WORK opens /workspace (no room yet), which says so; + NEW ROOM
//    there makes a room and opens it; WORK is then the current page (aria-current, the bar).
// 2. Blake joins by invite and posts three messages while Avery is on Home: Avery's WORK reads "Work, 3 unread" with a
//    3 badge, without a reload. WORK takes her back to the room she last had open (not /workspace), and the mark goes.
// 3. The me menu: PROFILE, MY AGENTS, SIGN OUT in that order and nothing else (no IDEA INBOX, no PIXEL PAD); Escape
//    closes it and focus returns to the avatar; PROFILE opens /profile and MY AGENTS /agents.
// 4. At 344, 390, 768, 1024 and 1440 px, in the room: no sideways scroll; the composer's textarea at least 180 px; from
//    761 px the spine is 64 px beside a 220 px list and every spine target 44 px or more; at 344 and 390 the spine is off
//    screen until ☰, then the drawer is 280 px with a 56 px spine of 56 x 56 entries beside a 224 px list, the me menu
//    opens wholly on screen, Escape closes the menu and then the drawer, and a tap on the scrim closes it. /workspace
//    fits at every width with 44 px rows.
// 5. SIGN OUT from the me menu lands on /signin.
// 6 (mock, VITE_MOCK on): the spine shows WORK alone with the mock's unread count; the me menu's MY AGENTS opens /agents;
//    /workspace lists the mock's rooms; no sideways scroll and a 180 px textarea in #hand-project at the five widths.
// Why: S1's "done" is used in a browser (the rules are unit-tested: packages/shared/test/spaces.test.ts,
// apps/web/src/components/spine.test.tsx, spine-state.test.ts).
// How: like dice.mjs it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview` take
// free ephemeral ports (never a protected one); Chrome runs headless on throwaway profiles in temp folders; at the end
// it stops only the processes it started, by pid.
// Run:   node apps/web/e2e/spaces.mjs        (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: spaces-room-<width>.png (the me menu open; on a phone inside the open drawer), spaces-workspace-390.png,
// spaces-workspace-1440.png and spaces-mock-390.png in a temp folder whose path is printed (kept). Prints
// "SPACES PASS: ..." or "SPACES FAIL: ...".
// L1b (2026-12-04) made LIBRARY live too; both are read from liveSpaces().
// SPACES-SPEC TT1 (2026-12-04): TABLES went live, so "WORK alone" is now "the live spaces, in the registry's order"
// (packages/shared liveSpaces(): WORK and TABLES today), and the unbuilt words are the registry's not-live ones.
// What makes it stale: the spine's classes
// (.spine, .spine-link, .spine-me, .me-menu [data-item], .menu-btn, .rail-list), or the drawer's 760 px breakpoint.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { meMenuItem, openMeMenu } from "./lib/me-menu.mjs";
import { build, preview } from "vite";
import { SPACES, liveSpaces } from "@commons/shared"; // TT1: the spine shows exactly the registry's live spaces

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = mkdtempSync(join(tmpdir(), "commons-spaces-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const BOX = 'textarea[aria-label^="Message #"]';
const LIVE = liveSpaces().map((s) => s.id);
const UNBUILT = SPACES.filter((s) => !s.live).map((s) => s.label);

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[spaces ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-spaces-${label}-`)); temps.push(d); return d; };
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
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]); // the drawer lands at once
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
  await page.type('input[type="password"]', "spaces-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);

/** The spine as the page shows it: its links (outside the me menu), their names, words, current flag and href. */
const spineLinks = (page) => page.$$eval('nav[aria-label="Spaces"] a', (as) => as.filter((a) => !a.closest(".me-menu")).map((a) => ({
  name: a.getAttribute("aria-label"), text: a.textContent.trim(), current: a.getAttribute("aria-current"), href: a.getAttribute("href"),
  space: a.dataset.space ?? null, corner: a.classList.contains("spine-corner"), agents: a.classList.contains("spine-agents"), badge: a.querySelector(".spine-badge")?.textContent ?? null,
})));

async function spineIsWorkAlone(page, what) {
  const links = await spineLinks(page);
  // YOUR CORNER (2026-12-08) right after HOME; YOUR AGENTS (2026-12-08, Beta card #31) right after it.
  const names = links.map((l) => l.space ?? (l.corner ? "corner" : l.agents ? "agents" : "mark"));
  if (names.join(",") !== ["mark", "corner", "agents", ...LIVE].join(",")) throw new Error(`${what}: the spine holds ${JSON.stringify(links)} (want mark,corner,agents,${LIVE.join(",")})`);
  const words = await page.$eval('nav[aria-label="Spaces"]', (n) => n.textContent);
  for (const w of UNBUILT) if (words.includes(w)) throw new Error(`${what}: the spine shows ${w}, which isn't built`);
  return links;
}

/** The me menu: exactly PROFILE, MY AGENTS, SIGN OUT. */
async function meMenuItems(page) {
  await openMeMenu(page);
  const items = await page.$$eval(".me-menu .me-menu-item", (els) => els.map((e) => e.textContent.trim()));
  if (items.join("|") !== "PROFILE|YOUR AGENTS|SIGN OUT") throw new Error(`me menu holds ${JSON.stringify(items)}`);
  const all = await page.$eval(".me-menu", (m) => m.textContent);
  if (/IDEA INBOX|PIXEL PAD/.test(all)) throw new Error("the me menu offers a page that isn't built");
  return items;
}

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

/** Step 4 at one width, on a room page. `shot`: take spaces-room-<w>.png with the me menu open. */
async function measureRoom(page, w, shot) {
  await page.setViewport({ width: w, height: w < 700 ? 844 : 900 });
  await sleep(250);
  await page.waitForSelector(BOX);
  await noSideways(page, `${w} room`);
  const ta = await rect(page, BOX);
  if (ta.w < 180) throw new Error(`${w}px: the composer's textarea is ${Math.round(ta.w)} px (under 180)`);
  const parts = [`textarea ${Math.round(ta.w)} px`];
  if (w > 760) {
    const spine = await rect(page, ".spine");
    const list = await rect(page, ".rail-list");
    if (Math.round(spine.w) !== 64 || spine.l !== 0) throw new Error(`${w}px: the spine is ${JSON.stringify(spine)} (want 64 px at the left edge)`);
    if (Math.round(list.w) !== 220 || Math.abs(list.l - 64) > 0.5) throw new Error(`${w}px: the list is ${JSON.stringify(list)} (want 220 px beside the spine)`);
    const n = await tall(page, ".spine-mark, .spine-link, .spine-me", 44, `${w}px spine`);
    parts.push(`spine 64 + list 220, ${n} spine targets >= 44 px`);
    if (shot) {
      await openMeMenu(page);
      const menu = await rect(page, ".me-menu");
      if (menu.l < 0 || menu.r > w || menu.t < 0 || menu.b > (w < 700 ? 844 : 900)) throw new Error(`${w}px: the me menu is off screen ${JSON.stringify(menu)}`);
      await tall(page, ".me-menu .me-menu-item", 44, `${w}px me menu`);
      await noSideways(page, `${w} me menu open`);
      await page.screenshot({ path: join(outDir, `spaces-room-${w}.png`) });
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".me-menu"), { timeout: T });
    }
  } else {
    // The spine is in the drawer, off screen until ☰.
    const off = await rect(page, ".spine");
    if (off.r > 0.5) throw new Error(`${w}px: the spine shows with the drawer shut ${JSON.stringify(off)}`);
    await page.click(".roomhead button.menu-btn");
    await page.waitForSelector(".drawer-rooms");
    await sleep(100);
    const drawer = await rect(page, ".rail-left");
    const spine = await rect(page, ".spine");
    const list = await rect(page, ".rail-list");
    if (Math.round(drawer.w) !== 280 || drawer.l !== 0) throw new Error(`${w}px: the drawer is ${JSON.stringify(drawer)} (want 280 px)`);
    if (Math.round(spine.w) !== 56 || Math.round(list.w) !== 224) throw new Error(`${w}px: spine ${Math.round(spine.w)} + list ${Math.round(list.w)} (want 56 + 224)`);
    const sizes = await page.$$eval(".spine-mark, .spine-link, .spine-me", (els) => els.map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; }));
    if (sizes.some(([sw, sh]) => sw < 56 || sh < 56)) throw new Error(`${w}px: spine entries ${JSON.stringify(sizes)} (want 56 x 56)`);
    await tall(page, ".rail-list .roomlink, .rail-list .browse-link", 44, `${w}px drawer list`);
    await noSideways(page, `${w} drawer open`);
    await openMeMenu(page);
    const menu = await rect(page, ".me-menu");
    if (menu.l < 0 || menu.r > w || menu.t < 0 || menu.b > 844) throw new Error(`${w}px: the me menu is off screen ${JSON.stringify(menu)}`);
    await tall(page, ".me-menu .me-menu-item", 44, `${w}px me menu`);
    if (shot) await page.screenshot({ path: join(outDir, `spaces-room-${w}.png`) });
    // Escape: the menu first, the drawer second.
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".me-menu"), { timeout: T });
    if (!(await page.$(".drawer-rooms"))) throw new Error(`${w}px: the first Escape closed the drawer with the menu`);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".drawer-rooms"), { timeout: T });
    // The scrim closes it too.
    await page.click(".roomhead button.menu-btn");
    await page.waitForSelector(".drawer-rooms");
    await page.mouse.click(w - 12, 420);
    await page.waitForFunction(() => !document.querySelector(".drawer-rooms"), { timeout: T });
    parts.push(`drawer 280 = spine 56 + list 224, entries ${sizes.map((s) => s.join("x")).join(" ")}, me menu on screen, Escape (menu, then drawer) and the scrim close it`);
  }
  log(`${w}px room: no sideways scroll; ${parts.join("; ")}`);
}

async function measureWorkspace(page, base, w, shot) {
  await page.setViewport({ width: w, height: w < 700 ? 844 : 900 });
  await gotoReady(page, `${base}/workspace`);
  await page.waitForSelector(".workspace .ws-room");
  await noSideways(page, `${w} /workspace`);
  const n = await tall(page, ".workspace .ws-room, .workspace .newroom-btn, .workspace .browse-link", 44, `${w}px /workspace`);
  const inner = await page.$$eval(".workspace .ws-room, .workspace .ws-actions > *", (els) => els.map((e) => e.getBoundingClientRect().right).filter((r) => r > innerWidth + 0.5));
  if (inner.length) throw new Error(`${w}px /workspace: ${inner.length} item(s) past the right edge`);
  if (shot) await page.screenshot({ path: join(outDir, `spaces-workspace-${w}.png`) });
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
  const roomName = `spaces ${String(stamp).slice(-4)}`;
  const A = await browserAt("avery", { width: 1440, height: 900 });
  const B = await browserAt("blake", { width: 1440, height: 900 });

  // 1. The spine on a fresh account: the mark and WORK alone; WORK opens /workspace; a room made there.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await A.page.waitForFunction(() => location.pathname === "/");
  let links = await spineIsWorkAlone(A.page, "fresh account");
  if (links[0].name !== "Home" || links[0].current !== "page") throw new Error(`the mark on "/": ${JSON.stringify(links[0])}`);
  if (links[1].name !== "Your corner" || !links[1].href?.startsWith("/u/") || links[1].current) throw new Error(`YOUR CORNER on "/": ${JSON.stringify(links[1])}`);
  if (links[2].name !== "Your agents" || links[2].href !== "/agents" || links[2].current) throw new Error(`YOUR AGENTS on "/": ${JSON.stringify(links[2])}`);
  if (links[3].name !== "Work" || links[3].href !== "/workspace" || links[3].current) throw new Error(`WORK with no room: ${JSON.stringify(links[3])}`);
  await A.page.click('a[data-space="work"]');
  await A.page.waitForFunction(() => location.pathname === "/workspace");
  await A.page.waitForFunction(() => document.querySelector(".workspace .ws-empty")?.textContent.includes("You're not in any rooms yet"), { timeout: T });
  // Beta card #42 (UX walk 9/9): the empty WORKSPACE has a picture like Home's, not one bare line.
  const wsArt = await A.page.waitForFunction(() => {
    const img = document.querySelector('.workspace .empty-state[data-place="empty-home"] img.empty-art');
    return img && img.complete && img.naturalWidth > 0 && img.getBoundingClientRect().width >= 100 ? img.getBoundingClientRect().width : false;
  }, { timeout: T }).then((h) => h.jsonValue()).catch(() => { throw new Error("the empty /workspace shows no picture (Beta card #42)"); });
  await clickText(A.page, ".workspace button", "+ NEW ROOM");
  await A.page.type('.workspace input[aria-label="Room name"]', roomName);
  await clickText(A.page, ".workspace button", "CREATE");
  await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  const roomId = A.page.url().split("/r/")[1];
  links = await spineLinks(A.page);
  if (links[3].current !== "page" || links[0].current || links[1].current || links[2].current) throw new Error(`in a room, WORK isn't the current one: ${JSON.stringify(links)}`);
  log(`1: the spine holds the mark and the live spaces ${LIVE.join(", ")} (${UNBUILT.length ? `no ${UNBUILT.join(", ")}` : "every space is built"}); the mark is current on "/"; WORK opened /workspace ("You're not in any rooms yet", with Home's empty-home picture ${Math.round(wsArt)} px wide), + NEW ROOM there made #${roomName}; WORK is current in the room`);

  // 2. Blake joins and posts three while Avery is on Home: WORK reads "Work, 3 unread"; WORK goes back to the room.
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
  await A.page.click('a[aria-label="Home"]');
  await A.page.waitForFunction(() => location.pathname === "/");
  await A.page.evaluate(() => { window.__noReload = true; });
  await sleep(500); // the home shell's room subscription
  for (let i = 1; i <= 3; i++) {
    const r = await api(B.page, "POST", `rooms/${roomId}/messages`, { body: `hello ${i} from Blake` });
    if (r.status !== 201) throw new Error(`Blake's message ${i}: ${JSON.stringify(r)}`);
  }
  await A.page.waitForFunction(() => document.querySelector('a[data-space="work"]')?.getAttribute("aria-label") === "Work, 3 unread", { timeout: T })
    .catch(async () => { throw new Error(`WORK's mark: ${JSON.stringify(await spineLinks(A.page))}`); });
  const badge = await A.page.$eval('a[data-space="work"] .spine-badge', (b) => b.textContent);
  if (badge !== "3") throw new Error(`WORK's badge reads ${badge}`);
  if (!(await A.page.evaluate(() => window.__noReload === true))) throw new Error("Avery's tab reloaded");
  links = await spineLinks(A.page);
  if (links[3].href !== `/r/${roomId}`) throw new Error(`WORK's address after a room: ${links[3].href} (want the last room)`);
  await A.page.click('a[data-space="work"]');
  await A.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, roomId);
  await A.page.waitForFunction(() => !document.querySelector('a[data-space="work"] .spine-badge') && document.querySelector('a[data-space="work"]')?.getAttribute("aria-label") === "Work", { timeout: T });
  log(`2: three messages from Blake while Avery was on Home: WORK read "Work, 3 unread" with a 3 badge (no reload); WORK went back to /r/${roomId.slice(0, 8)}…, and the mark cleared once read`);

  // 3. The me menu.
  const items = await meMenuItems(A.page);
  await A.page.keyboard.press("Escape");
  await A.page.waitForFunction(() => !document.querySelector(".me-menu"), { timeout: T });
  const focused = await A.page.evaluate(() => document.activeElement?.classList.contains("spine-me"));
  if (!focused) throw new Error("Escape closed the me menu but focus didn't return to the avatar");
  await meMenuItem(A.page, "profile");
  await A.page.waitForFunction(() => location.pathname === "/profile");
  await gotoReady(A.page, `${base}/r/${roomId}`);
  await meMenuItem(A.page, "agents");
  await A.page.waitForFunction(() => location.pathname === "/agents");
  await A.page.waitForFunction(() => document.body.textContent.includes("No agents yet."), { timeout: T });
  log(`3: the me menu holds ${items.join(", ")} and nothing else; Escape closed it with focus back on the avatar; PROFILE opened /profile and YOUR AGENTS /agents`);

  // 4. Five widths.
  await gotoReady(A.page, `${base}/r/${roomId}`);
  for (const w of WIDTHS) await measureRoom(A.page, w, true);
  let rows = 0;
  for (const w of WIDTHS) rows += await measureWorkspace(A.page, base, w, w === 390 || w === 1440);
  log(`4: /workspace fits at ${WIDTHS.join(", ")} px (${rows} rows and buttons, each 44 px tall)`);

  // 5. SIGN OUT.
  await A.page.setViewport({ width: 390, height: 844 });
  await gotoReady(A.page, `${base}/`);
  await meMenuItem(A.page, "signout");
  await A.page.waitForFunction(() => location.pathname === "/signin", { timeout: T });
  log("5: SIGN OUT from the me menu (through the drawer at 390) landed on /signin");

  const errs = [...A.errors, ...B.errors].filter((e) => !/401 \(Unauthorized\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  const M = await browserAt("mock", { width: 1440, height: 900 });
  await gotoReady(M.page, `${mbase}/`);
  await M.page.waitForSelector(".mock-tag");
  const links = await spineIsWorkAlone(M.page, "mock");
  const work = links[3]; // after HOME, YOUR CORNER and YOUR AGENTS (2026-12-08)
  if (!/^Work(, \d+ unread)?$/.test(work.name)) throw new Error(`mock WORK: ${JSON.stringify(work)}`);
  await meMenuItems(M.page);
  await M.page.click('.me-menu [data-item="agents"]');
  await M.page.waitForFunction(() => location.pathname === "/agents");
  await gotoReady(M.page, `${mbase}/workspace`);
  await M.page.waitForSelector(".workspace .ws-room-name"); // the mock answers GET /rooms after a short delay
  const listed = await M.page.$$eval(".workspace .ws-room-name", (els) => els.map((e) => e.textContent));
  if (!listed.includes("#hand-project")) throw new Error(`mock /workspace lists ${JSON.stringify(listed)}`);
  for (const w of WIDTHS) {
    await M.page.setViewport({ width: w, height: w < 700 ? 844 : 900 });
    await gotoReady(M.page, `${mbase}/r/r_hand`);
    await M.page.waitForSelector(BOX);
    await noSideways(M.page, `mock ${w} room`);
    const ta = await rect(M.page, BOX);
    if (ta.w < 180) throw new Error(`mock ${w}px: textarea ${Math.round(ta.w)} px`);
    await measureWorkspace(M.page, mbase, w, false);
  }
  await M.page.setViewport({ width: 390, height: 844 });
  await gotoReady(M.page, `${mbase}/`);
  await openMeMenu(M.page);
  await M.page.screenshot({ path: join(outDir, "spaces-mock-390.png") });
  log(`6 (mock): the spine holds the live spaces ${LIVE.join(", ")} (${work.name}); the me menu's YOUR AGENTS opened /agents; /workspace lists ${listed.length} rooms; room and /workspace fit at ${WIDTHS.join(", ")} px`);
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  await realFlow(await startReal());
  await mockFlow();
  console.log(`SPACES PASS: the spine shows the mark and the live spaces (${LIVE.join(", ")}); /workspace and + NEW ROOM; WORK's unread count live and its way back to the last room; the me menu's three items, Escape and focus; the drawer's 56 + 224 at 344 and 390, 64 + 220 from 768, 180 px textarea and no sideways scroll at ${WIDTHS.join(", ")} px; SIGN OUT; mock mode (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("SPACES FAIL:", e instanceof Error ? e.stack : e, `(shots in ${outDir})`);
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
