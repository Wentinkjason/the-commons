// What: browser check for SPACES-SPEC G2, the chess web (research folder `people-and-agents-platform/SPACES-SPEC.md`
// 4b.5, 4b.7), against the REAL API and in mock mode. Not part of `npm test`.
// 1. Avery and Blake sign up and share a room. GAMES is on the spine; Avery's lobby is empty; + NEW GAME lists Blake as
//    an opponent; Avery challenges him as White, 24 h a move, watchable by everyone signed in, and lands on the match
//    page, "Waiting for Blake to answer", with the terms.
// 2. Blake, sitting on /games, sees the challenge come into CHALLENGES live and his spine's GAMES read "Games, your
//    move" (MOVE); he opens it (the terms say Avery plays white, 24 h), ACCEPTs, and the mark goes once he has looked.
// 3. Avery's page turns to YOUR MOVE with no reload, the clock reading "You have 23 h to move". Her board is the 3D
//    board (canvas drawn, 32 pieces, no slow turn under reduced motion); she taps e2 then e4 THROUGH the 3D board (the
//    tap is raycast to a square), and the move is made.
// 4. Blake is on a 390 px touch phone. FLAT is one tap (and still flat after a reload); Avery's e4 arrived live, last
//    move outlined; he taps e7, then e5, and the move waits for the CONFIRM bar ("Move pawn to e5?") until he confirms.
// 5. Avery's page has e5 live; she types "Nf3" in the typed box (and "Nf6" first, refused with the API's sentence).
// 6. PGN saves <id>.pgn with the moves; COPY LINK says the link was copied.
// 7. Blake resigns (asked first): "You resigned. Avery won." on his page, "Blake resigned. You won." live on hers.
// 8. Blake's PLAY tab on Avery's profile lists the match (public, finished).
// 9. At 344, 390, 768, 1024 and 1440 px: the lobby and the match page don't scroll sideways; the board is 328 px at
//    344 and 374 at 390 (41 and 46 px squares) and 480 at 1440; the phone's buttons and fields are 44 px tall.
//    Screenshots: games-lobby-{390,1440}.png, games-match-3d-{390,1440}.png, games-match-flat-{390,1440}.png.
// 10 (mock, VITE_MOCK on): the lobby holds the seeded matches (YOUR MOVE v Ren, two challenges, the won match, WATCH
//    Sam v Bolt); the match against Ren shows the Ruy Lopez and "You have 31 h to move"; "Ba4" typed, and the mock agent
//    Ren answers live; games-mock-390.png.
// 11 (mock): My agents shows Ren's GAMES setting ("rooms", 44 px on the phone); set to Off, Ren leaves NEW GAME's list.
// Why: G2's "done" is used in a browser (the rules are unit-tested: games/*.test.ts, api/games.test.ts,
// api/mock-games.test.ts).
// How: like tabletop.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview`
// take free ephemeral ports (never a protected one); Chrome runs headless on throwaway profiles in temp folders through
// lib/chrome.mjs; headless Chrome without WebGL 2 is restarted on SwiftShader (as models.mjs does) and says so; at the
// end it stops only the processes it started, by pid.
// Run:   node apps/web/e2e/games.mjs        (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: docs/mockups/games-*.png. Prints "GAMES PASS: ..." or "GAMES FAIL: ...".
// What makes it stale: G3/G4, the classes read here (.games, .match-page, .chess-board[data-mode], .fb-sq[data-square],
// .confirm-bar, .typed-move, .match-state, .match-clock, .move-san, [data-list], [data-match]).
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = join(repo, "docs", "mockups");
mkdirSync(outDir, { recursive: true });
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
let gpuArgs = [];
let gpuNote = "headless Chrome drew WebGL 2 by itself";
const log = (...a) => console.log(`[games ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-games-${label}-`)); temps.push(d); return d; };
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

async function browserAt(label, viewport, { reduce = true } = {}) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", ...gpuArgs], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" }]);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors };
}

/** Does this Chrome start WebGL 2? If not, use SwiftShader for every browser after this (models.mjs's way). */
async function settleGpu(base) {
  const probe = await browserAt("gpu-probe", { width: 800, height: 600 });
  await probe.page.goto(`${base}/api/v1/health`);
  const ok = await probe.page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  await probe.browser.close();
  if (ok) return;
  gpuArgs = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
  const again = await browserAt("gpu-probe2", { width: 800, height: 600 });
  await again.page.goto(`${base}/api/v1/health`);
  const ok2 = await again.page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  await again.browser.close();
  if (!ok2) throw new Error("headless Chrome has no WebGL 2 even on SwiftShader: the 3D board can't be checked here");
  gpuNote = "headless Chrome had no WebGL 2 by itself; the check ran it on SwiftShader (--use-angle=swiftshader --enable-unsafe-swiftshader)";
  log(gpuNote);
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => (el.textContent?.trim() === t || el.textContent?.includes(t)) && el.getClientRects().length && !el.disabled),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, name, email) {
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "games-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);

const noSideways = (page, what) => page.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth)
  .then((s) => { if (s) throw new Error(`${what}: the page scrolls sideways`); });

/** Every visible element matching `sel` is at least `min` px tall (and 32 wide). Returns how many. */
async function tall(page, sel, min, what) {
  const boxes = await page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length)
    .map((e) => { const b = e.getBoundingClientRect(); return { t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), h: b.height, w: b.width }; }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const b of boxes) if (b.h < min - 0.5 || b.w < 32 - 0.5) throw new Error(`${what}: "${b.t}" is ${Math.round(b.w)}x${Math.round(b.h)} (want ${min} tall)`);
  return boxes.length;
}
const rect = (page, sel) => page.$eval(sel, (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; });

/** The match page's state words, clock and moves, read from the page. */
const pageMatch = (page) => page.evaluate(() => ({
  status: document.querySelector(".match-page")?.getAttribute("data-status"),
  state: document.querySelector(".match-state")?.textContent?.trim(),
  clock: document.querySelector(".match-clock")?.textContent?.trim(),
  moves: [...document.querySelectorAll(".move-list .move-san")].map((a) => a.textContent.trim()),
  mode: document.querySelector(".chess-board")?.getAttribute("data-mode"),
}));
const waitState = (page, text, ms = T) => page.waitForFunction((t) => document.querySelector(".match-state")?.textContent?.includes(t), { timeout: ms }, text)
  .catch(async (e) => { throw new Error(`${e.message}: waiting for "${text}", the page says ${JSON.stringify(await pageMatch(page))}`); });
const waitMoves = (page, n, ms = T) => page.waitForFunction((k) => document.querySelectorAll(".move-list .move-san").length >= k, { timeout: ms }, n)
  .catch(async (e) => { throw new Error(`${e.message}: waiting for ${n} moves, the page says ${JSON.stringify(await pageMatch(page))}`); });

/** The 3D board is drawn: ready, 32 pieces placed, frames rendered, and its pixels are a picture, not one colour. */
async function board3dDrawn(page, what) {
  await page.waitForFunction(() => window.__commonsChess?.view3d === "ready" && (window.__commonsChess.stats()?.pieces ?? 0) >= 2, { timeout: 30_000 })
    .catch(async (e) => { throw new Error(`${what}: the 3D board never got ready (${e.message}); hook: ${JSON.stringify(await page.evaluate(() => window.__commonsChess && { mode: window.__commonsChess.mode, view3d: window.__commonsChess.view3d }))}`); });
  await sleep(400);
  const stats = await page.evaluate(() => window.__commonsChess.stats());
  const el = await page.$(".board3d");
  await el.evaluate((e) => e.scrollIntoView({ block: "center" }));
  await sleep(200);
  const png = await el.screenshot({ encoding: "binary" });
  // A one-colour 480 x 480 PNG is a few hundred bytes; the lamp-lit board is tens of kilobytes.
  if (png.length < 20_000) throw new Error(`${what}: the 3D board's pixels look blank (${png.length} bytes of PNG)`);
  return { ...stats, png: png.length };
}

/** Tap a square through the 3D board: the page says where the square is on screen; a real mouse click goes there. */
async function tap3d(page, square) {
  const p = await page.evaluate((sq) => window.__commonsChess.screenPoint(sq), square);
  if (!p) throw new Error(`no screen point for ${square}`);
  await page.mouse.click(p.x, p.y);
  await sleep(150);
}

/** Avery's match page at one width: fits, the board's size, the phone's 44 px controls; a screenshot. */
async function measureMatch(page, w, shot) {
  await page.setViewport({ width: w, height: w < 700 ? 844 : 900 });
  await sleep(350);
  await page.waitForSelector(".chess-board");
  await noSideways(page, `${w} match page`);
  const board = await rect(page, ".chess-board .flat-board, .chess-board .board3d");
  const want = w === 344 ? 328 : w === 390 ? 374 : w >= 1024 ? 480 : undefined;
  if (want && Math.abs(board.w - want) > 2.5) throw new Error(`${w}px: the board is ${Math.round(board.w)} px wide (want ${want})`);
  if (board.r > w + 0.5) throw new Error(`${w}px: the board runs off screen ${JSON.stringify(board)}`);
  if (Math.abs(board.w - board.h) > 2) throw new Error(`${w}px: the board isn't square ${JSON.stringify(board)}`);
  let n = 0;
  if (w <= 760) n = await tall(page, ".match-actions .btn, .typed-move input, .typed-move .send, .board-tools button", 44, `${w}px match page`);
  if (shot) await page.screenshot({ path: join(outDir, shot) });
  return `${w}: board ${Math.round(board.w)} px${n ? `, ${n} controls 44 px` : ""}`;
}

async function measureLobby(page, base, w, shot) {
  await page.setViewport({ width: w, height: w < 700 ? 844 : 900 });
  await gotoReady(page, `${base}/games`);
  await page.waitForSelector(".games .ws-body [data-list], .games .ws-empty");
  await sleep(200);
  await noSideways(page, `${w} lobby`);
  if (w <= 760) await tall(page, ".games .games-new, .games .game-row", 44, `${w}px lobby`);
  if (shot) await page.screenshot({ path: join(outDir, shot) });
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
  await settleGpu(base);
  const A = await browserAt("avery", { width: 1440, height: 900 });
  const B = await browserAt("blake", { width: 1440, height: 900 });

  // 1. Two people who share a room; GAMES on the spine; a challenge.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  const room = await api(A.page, "POST", "rooms", { name: `chess club ${stamp % 1000}` });
  const invite = await api(A.page, "POST", `rooms/${room.body.id}/invites`, {});
  const joined = await api(B.page, "POST", `invites/${invite.body.code}/accept`);
  if (room.status !== 201 || joined.status >= 300) throw new Error(`sharing a room: ${JSON.stringify({ room, invite, joined })}`);
  const avery = (await api(A.page, "GET", "me")).body;
  const blake = (await api(B.page, "GET", "me")).body;
  await gotoReady(B.page, `${base}/games`); // Blake waits in the lobby
  await B.page.waitForSelector(".games [data-list], .games .ws-empty");
  await B.page.evaluate(() => { window.__noReload = true; });

  await gotoReady(A.page, `${base}/`);
  await A.page.waitForSelector('nav[aria-label="Spaces"] a[data-space="games"]');
  await A.page.click('nav[aria-label="Spaces"] a[data-space="games"]');
  await A.page.waitForFunction(() => location.pathname === "/games");
  await A.page.waitForFunction(() => document.querySelector(".games #your-move + .ws-empty")?.textContent.includes("Nothing waits on you"), { timeout: T });
  await clickText(A.page, ".games a", "+ NEW GAME");
  await A.page.waitForFunction(() => location.pathname === "/games/new");
  await A.page.waitForSelector("#ng-opponent");
  const options = await A.page.$$eval("#ng-opponent option", (os) => os.map((o) => o.textContent));
  if (!options.includes("Blake")) throw new Error(`NEW GAME's opponents: ${JSON.stringify(options)}`);
  await A.page.select("#ng-opponent", `user:${blake.id}`);
  await A.page.click('input[name="color"][value="white"]');
  await A.page.click('input[name="hours"][value="24"]');
  await A.page.click('input[name="visibility"][value="public"]');
  await clickText(A.page, ".new-game button", "SEND CHALLENGE");
  await A.page.waitForFunction(() => /^\/games\/m\/[0-9A-HJKMNP-TV-Z]{8}$/.test(location.pathname));
  const mid = new URL(A.page.url()).pathname.split("/")[3];
  await waitState(A.page, "Waiting for Blake to answer");
  const terms = await A.page.$eval(".challenge-terms", (e) => e.textContent);
  if (!terms.includes("You play white") || !terms.includes("24 h") || !terms.includes("everyone signed in")) throw new Error(`the challenge's terms: ${terms}`);
  log(`1: GAMES on the spine opened /games (empty); + NEW GAME listed ${JSON.stringify(options.slice(1))}; Avery challenged Blake as White, 24 h, public: /games/m/${mid}, "Waiting for Blake to answer"`);

  // 2. Blake: live in the lobby, the spine's MOVE, the terms, ACCEPT.
  await B.page.waitForSelector(`.games [data-list="challenges"] [data-match="${mid}"]`, { timeout: T });
  await B.page.waitForFunction(() => document.querySelector('a[data-space="games"]')?.getAttribute("aria-label") === "Games, your move", { timeout: T });
  const flag = await B.page.$eval('a[data-space="games"] .spine-flag', (e) => e.textContent);
  if (flag !== "MOVE") throw new Error(`Blake's spine flag: ${flag}`);
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's tab reloaded");
  await B.page.click(`.games [data-list="challenges"] [data-match="${mid}"]`);
  await B.page.waitForFunction((m) => location.pathname === `/games/m/${m}`, {}, mid);
  await waitState(B.page, "CHALLENGE: YOUR ANSWER");
  const bTerms = await B.page.$eval(".challenge-box", (e) => e.textContent);
  if (!bTerms.includes("Avery challenged you to chess") || !bTerms.includes("Avery plays white") || !bTerms.includes("24 h")) throw new Error(`Blake's view of the challenge: ${bTerms}`);
  await clickText(B.page, ".challenge-box button", "ACCEPT");
  await waitState(B.page, "Waiting for Avery");
  await B.page.waitForFunction(() => document.querySelector('a[data-space="games"]')?.getAttribute("aria-label") === "Games", { timeout: T });
  log("2: the challenge came into Blake's CHALLENGES live with GAMES reading \"Games, your move\" (MOVE); its page said Avery plays white, 24 h; ACCEPT; the mark went once he'd looked");

  // 3. Avery: YOUR MOVE live; the 3D board; e2-e4 by tapping through it.
  await waitState(A.page, "YOUR MOVE");
  const clock = (await pageMatch(A.page)).clock;
  if (clock !== "You have 23 h to move") throw new Error(`Avery's clock: ${clock}`);
  const drawn = await board3dDrawn(A.page, "Avery's 3D board");
  if (drawn.pieces !== 32 || drawn.autoTurn || !drawn.reducedMotion) throw new Error(`Avery's 3D board: ${JSON.stringify(drawn)}`);
  const tools = await A.page.$$eval(".board-tools .tool", (bs) => bs.map((b) => b.textContent));
  if (tools.includes("SLOW TURN") || !tools.includes("FROM ABOVE")) throw new Error(`the 3D board's tools under reduced motion: ${JSON.stringify(tools)}`);
  await A.page.screenshot({ path: join(outDir, "games-match-3d-1440.png") });
  await tap3d(A.page, "e2");
  await A.page.waitForFunction(() => document.querySelector('.board-sr [data-square="e2"]')?.getAttribute("aria-label")?.includes("selected"), { timeout: T });
  const targets = await A.page.$$eval(".board-sr .fb-sq.target", (bs) => bs.map((b) => b.dataset.square).sort());
  if (targets.join(",") !== "e3,e4") throw new Error(`e2's targets: ${targets}`);
  await tap3d(A.page, "e4");
  await waitMoves(A.page, 1);
  await waitState(A.page, "Waiting for Blake");
  const afterE4 = await api(A.page, "GET", `matches/${mid}`);
  if (afterE4.body.board.moves.join(" ") !== "e4") throw new Error(`after the 3D taps the match has ${JSON.stringify(afterE4.body.board.moves)}`);
  log(`3: Avery's page turned to YOUR MOVE live ("${clock}"); the 3D board drew (${drawn.pieces} pieces, ${drawn.cubes} cubes, ${drawn.png} bytes of PNG, no slow turn under reduced motion); e2 then e4 tapped through it made 1. e4`);

  // 4. Blake on a touch phone: FLAT, then tap-tap-CONFIRM.
  await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(B.page, `${base}/games/m/${mid}`);
  await B.page.waitForSelector(".chess-board");
  if (!(await B.page.evaluate(() => matchMedia("(pointer: coarse)").matches))) throw new Error("Blake's emulated phone isn't a coarse pointer");
  await B.page.evaluate(() => { window.__noReload = true; });
  await clickText(B.page, ".board-tools .seg button", "FLAT");
  await B.page.waitForSelector('.chess-board[data-mode="flat"] .flat-board');
  await gotoReady(B.page, `${base}/games/m/${mid}`);
  await B.page.waitForSelector('.chess-board[data-mode="flat"] .flat-board');
  await B.page.evaluate(() => { window.__noReload = true; });
  await waitState(B.page, "YOUR MOVE");
  const lastOutlined = await B.page.$$eval(".flat-board .fb-sq.last", (bs) => bs.map((b) => b.dataset.square).sort());
  if (lastOutlined.join(",") !== "e2,e4") throw new Error(`Blake's last move outline: ${lastOutlined}`);
  const e4Words = await B.page.$eval('.flat-board [data-square="e4"]', (b) => b.getAttribute("aria-label"));
  if (!e4Words.startsWith("e4, white pawn")) throw new Error(`e4's words: ${e4Words}`);
  const sq41 = await rect(B.page, '.flat-board [data-square="a8"]');
  await (await B.page.$('.flat-board [data-square="e7"]')).tap();
  await B.page.waitForSelector('.flat-board [data-square="e5"].target');
  await (await B.page.$('.flat-board [data-square="e5"]')).tap();
  await B.page.waitForSelector(".confirm-bar");
  const ask = await B.page.$eval(".confirm-bar .confirm-q", (e) => e.textContent);
  if (ask !== "Move pawn to e5?") throw new Error(`the CONFIRM bar asks ${ask}`);
  await sleep(400);
  if ((await pageMatch(B.page)).moves.length !== 1) throw new Error("the move went before CONFIRM");
  await tall(B.page, ".confirm-bar .btn", 44, "390px CONFIRM bar");
  await B.page.screenshot({ path: join(outDir, "games-confirm-390.png") });
  await (await B.page.waitForFunction(() => [...document.querySelectorAll(".confirm-bar .btn")].find((b) => b.textContent === "CONFIRM"))).asElement().tap();
  await waitMoves(B.page, 2);
  await waitState(B.page, "Waiting for Avery");
  log(`4: Blake at 390 on a touch phone: FLAT is one tap and still flat after a reload; e4 arrived outlined (e2, e4; "${e4Words}"); e7 then e5 (${Math.round(sq41.w)} px squares) waited for "${ask}" until CONFIRM`);

  // 5. Avery: e5 live; a refused typed move, then Nf3 typed.
  await waitMoves(A.page, 2);
  await waitState(A.page, "YOUR MOVE");
  await A.page.type(".typed-move input", "Nf6");
  await A.page.click(".typed-move .send");
  await A.page.waitForFunction(() => [...document.querySelectorAll(".form-error")].some((e) => e.textContent === "That move isn't legal here: Nf6."), { timeout: T });
  await A.page.click(".typed-move input", { clickCount: 3 });
  await A.page.keyboard.press("Backspace");
  await A.page.type(".typed-move input", "Nf3");
  await A.page.keyboard.press("Enter");
  await waitMoves(A.page, 3);
  await waitMoves(B.page, 3);
  const moved = (await pageMatch(B.page)).moves.join(" ");
  if (moved !== "e4 e5 Nf3") throw new Error(`Blake's move list: ${moved}`);
  log(`5: Avery's page had e5 live; typed "Nf6" was refused ("That move isn't legal here: Nf6."), "Nf3" went; Blake's list reads ${moved}`);

  // 6. PGN and COPY LINK.
  const dl = tmp("download");
  const cdp = await A.page.createCDPSession();
  await cdp.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: dl });
  await clickText(A.page, ".match-actions button", "PGN");
  let pgnFile;
  for (let i = 0; i < 50 && !pgnFile; i++) { await sleep(200); pgnFile = readdirSync(dl).find((f) => f.endsWith(".pgn")); }
  if (pgnFile !== `${mid}.pgn`) throw new Error(`the PGN saved as ${pgnFile}`);
  const pgn = readFileSync(join(dl, pgnFile), "utf8");
  if (!pgn.includes('[White "Avery"]') || !pgn.includes('[Black "Blake"]') || !/1\. e4 e5 2\. Nf3/.test(pgn)) throw new Error(`the PGN: ${pgn}`);
  await A.browser.defaultBrowserContext().overridePermissions(base, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
  await clickText(A.page, ".match-actions button", "COPY LINK");
  await A.page.waitForFunction(() => [...document.querySelectorAll(".match-main [role='status']")].some((e) => e.textContent.includes("Link copied")), { timeout: T });
  const copied = await A.page.evaluate(() => navigator.clipboard.readText());
  if (copied !== `${base}/games/m/${mid}`) throw new Error(`COPY LINK copied ${copied}`);
  log(`6: PGN saved ${pgnFile} (White Avery, Black Blake, 1. e4 e5 2. Nf3); COPY LINK copied ${copied}`);

  // 7. Blake resigns.
  await clickText(B.page, ".match-actions button", "RESIGN");
  await B.page.waitForSelector(".resign-ask");
  await (await B.page.waitForFunction(() => [...document.querySelectorAll(".resign-ask .btn")].find((b) => b.textContent === "RESIGN"))).asElement().tap();
  await waitState(B.page, "You resigned. Avery won.");
  await waitState(A.page, "Blake resigned. You won.");
  log("7: Blake resigned (asked first): \"You resigned. Avery won.\" on his page and \"Blake resigned. You won.\" live on hers");

  // 8. The PLAY tab.
  await gotoReady(B.page, `${base}/u/${avery.id}/play`);
  await B.page.waitForSelector(`[data-list="play-finished"] [data-match="${mid}"]`);
  const tabs = await B.page.$$eval(".profile-tabs a", (as) => as.map((a) => `${a.textContent}${a.getAttribute("aria-current") ? "*" : ""}`));
  if (tabs.join(",") !== "ABOUT,LIBRARY,PLAY*") throw new Error(`the profile tabs: ${tabs}`);
  await noSideways(B.page, "390 PLAY tab");
  await B.page.screenshot({ path: join(outDir, "games-play-tab-390.png") });
  log(`8: Blake's PLAY tab on Avery's page lists the match under FINISHED (tabs ${tabs.join(", ")})`);

  // 9. Widths: the lobby and the match page; 3D and flat shots.
  const said = [];
  for (const w of WIDTHS) {
    await measureLobby(A.page, base, w, w === 390 || w === 1440 ? `games-lobby-${w}.png` : undefined);
    await gotoReady(A.page, `${base}/games/m/${mid}`);
    await A.page.waitForSelector(".chess-board");
    if ((await pageMatch(A.page)).mode === "3d") await board3dDrawn(A.page, `${w}px 3D`);
    said.push(await measureMatch(A.page, w, w === 390 ? "games-match-3d-390.png" : undefined));
  }
  await A.page.setViewport({ width: 1440, height: 900 });
  await clickText(A.page, ".board-tools .seg button", "FLAT");
  await A.page.waitForSelector('.chess-board[data-mode="flat"] .flat-board');
  for (const w of [390, 1440]) said.push(`flat ${await measureMatch(A.page, w, `games-match-flat-${w}.png`)}`);
  log(`9: no sideways scroll at ${WIDTHS.join(", ")} (lobby and match page): ${said.join("; ")}`);

  const errs = [...A.errors, ...B.errors].filter((e) => !/401 \(Unauthorized\)/.test(e) && !/40[09] \(/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  const M = await browserAt("mock", { width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(M.page, `${mbase}/games`);
  await M.page.waitForSelector(".games .ws-body [data-list='your-move']");
  if (!(await M.page.$(".mock-tag"))) {
    // The tag is in the rail; on a phone the rail is the drawer.
    const tagged = await M.page.evaluate(() => !!document.querySelector(".games-list .mock-tag"));
    if (!tagged) throw new Error("the mock build shows no MOCK API tag");
  }
  const ids = (key) => M.page.$$eval(`.games [data-list='${key}'] [data-match]`, (as) => as.map((a) => a.dataset.match));
  const lobby = { yourMove: await ids("your-move"), challenges: await ids("challenges"), mine: await ids("my-matches"), watch: await ids("watch") };
  if (lobby.yourMove.join() !== "R3NM4TCH" || lobby.challenges.sort().join() !== "2CHXQ7PA,5AMCH4GE" || !lobby.mine.includes("9XNDGM3W") || lobby.watch.join() !== "W4TCH8B7") {
    throw new Error(`the mock lobby: ${JSON.stringify(lobby)}`);
  }
  await noSideways(M.page, "mock lobby 390");
  await gotoReady(M.page, `${mbase}/games/m/R3NM4TCH`);
  await waitState(M.page, "YOUR MOVE");
  const seeded = await pageMatch(M.page);
  if (seeded.moves.join(" ") !== "e4 e5 Nf3 Nc6 Bb5 a6" || seeded.clock !== "You have 31 h to move") throw new Error(`the seeded match: ${JSON.stringify(seeded)}`);
  const players = await M.page.$$eval(".player-line", (ls) => ls.map((l) => l.textContent.replace(/\s+/g, " ").trim()));
  if (!players[0].startsWith("Ren") || !players[0].includes("AGENT")) throw new Error(`the players: ${JSON.stringify(players)}`);
  await M.page.type(".typed-move input", "Ba4");
  await M.page.keyboard.press("Enter");
  await waitMoves(M.page, 7);
  await waitMoves(M.page, 8, 10_000); // the mock agent answers by itself
  await waitState(M.page, "YOUR MOVE");
  const after = await pageMatch(M.page);
  await M.page.screenshot({ path: join(outDir, "games-mock-390.png") });
  await noSideways(M.page, "mock match 390");
  log(`10 (mock): the lobby holds ${JSON.stringify(lobby)}; R3NM4TCH showed the Ruy Lopez and "${seeded.clock}" against ${players[0]}; Ba4 typed, and Ren answered ${after.moves.at(-1)} live (${after.mode} board)`);

  // 11 (mock): My agents' GAMES setting decides who NEW GAME lists.
  // The mock's state lives in the page: after the first load, move inside the app (a reload would start it afresh).
  const opponents = async () => {
    await M.page.evaluate(() => { history.pushState({}, "", "/games/new"); dispatchEvent(new PopStateEvent("popstate")); });
    await M.page.waitForFunction(() => location.pathname === "/games/new" && document.querySelectorAll("#ng-opponent option").length > 1, { timeout: T });
    return M.page.$$eval("#ng-opponent option", (os) => os.map((o) => o.textContent).slice(1));
  };
  const before = await opponents();
  await M.page.evaluate(() => { history.pushState({}, "", "/agents"); dispatchEvent(new PopStateEvent("popstate")); });
  const sel = 'select[aria-label="Games for Ren"]';
  await M.page.waitForFunction((s) => document.querySelector(s)?.value === "rooms", { timeout: T }, sel);
  await tall(M.page, sel, 44, "390px GAMES setting");
  await M.page.select(sel, "off");
  await M.page.waitForFunction((s) => document.querySelector(s)?.value === "off" && !document.querySelector(s)?.disabled, { timeout: T }, sel);
  await noSideways(M.page, "mock /agents 390");
  const afterOff = await opponents();
  if (!before.some((o) => o.startsWith("Ren")) || afterOff.some((o) => o.startsWith("Ren"))) throw new Error(`NEW GAME's opponents: before ${JSON.stringify(before)}, after Ren's games off ${JSON.stringify(afterOff)}`);
  log(`11 (mock): My agents' GAMES for Ren read "rooms"; set Off, NEW GAME's list went from ${JSON.stringify(before)} to ${JSON.stringify(afterOff)}`);
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  await realFlow(await startReal());
  await mockFlow();
  console.log(`GAMES PASS: GAMES on the spine; NEW GAME (24 h, white, public); the challenge live in Blake's lobby with the spine's MOVE; ACCEPT; YOUR MOVE and the clock live; e2-e4 tapped through the 3D board; FLAT one tap and remembered; tap-tap-CONFIRM at 390 on touch; typed Nf3 (and Nf6 refused); PGN and COPY LINK; resign seen live; the PLAY tab; ${WIDTHS.join(", ")} px with no sideways scroll; mock mode's seeded match against Ren with Ren answering, and Ren's GAMES setting on My agents. ${gpuNote}. Shots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("GAMES FAIL:", e instanceof Error ? e.stack : e, `(shots in ${outDir})`);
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
  for (const d of temps) { try { if (existsSync(d)) rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
