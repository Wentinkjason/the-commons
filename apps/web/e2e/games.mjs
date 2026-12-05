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
// 6b. (TG 37158, 2026-12-04) Who can watch: Wren watches; Avery's MAKE PRIVATE puts "Avery made this match private."
//    on both players' pages and drops it from Wren's WATCH live; Blake's MAKE PUBLIC at 390 (44 px) brings it back
//    live; Wren's page shows both lines and no switch; private again, Wren's page says "THIS MATCH IS PRIVATE NOW" live
//    while the players keep the moves and the PGN; public again for the rest.
//    Shots games-private-1440.png (Wren), games-visibility-1440.png (Avery's lines).
//    Changed 2026-12-04 (TG 37198 round): the switch is at the end of the board's tool row (it was beside COPY LINK,
//    below the board): at 1440 x 900 it is on screen with nothing scrolled, outside the "Board view" group; at 390 it
//    sits above the board.
// 6c. (Jason, TG 37198, 2026-12-04: "no way to know who's winning at a glance") Captured pieces: Blake types Qh4 on his
//    phone, Avery takes it, Nxh4. Avery's line shows Black's queen in the captured strip and "+9", live on Blake's
//    phone and on Wren's page (a watcher sees it too); Blake's line shows nothing; the API's board.text says "Captured
//    by White: Q. Captured by Black: none. Material: White +9". Shots games-captured-1440.png (Avery),
//    games-captured-390.png (Blake).
// 7. Blake resigns (asked first): "You resigned. Avery won." on his page, "Blake resigned. You won." live on hers.
// 8. Blake's PLAY tab on Avery's profile lists the match (public, finished).
// 8b. (2026-12-05, the owner in the site's room: the leaderboard) Avery's agent Juno plays her in public and mates her
//    (Fool's mate, Juno's moves by its key); Avery and Blake agree a draw in a match kept to the players. GET
//    /games/leaderboard (Avery's and Wren's, all time and the week): Juno 1-0-0, Avery 1-1-0, Blake 0-1-0 with his
//    resignation, no draws (the private one never counts). Avery's lobby at 1440: LEADERBOARD after WATCH, three rows,
//    Juno crowned with AGENT · Avery, names to profiles, "public games only"; Tab from ALL TIME reaches THIS WEEK, Enter
//    presses it (titled "This week counts from Monday 00:00 UTC."), Tab again reaches Juno's name. Blake's phone (390):
//    the same rows, the period buttons and names 44 px tall, nothing sideways. Since the art merge (2026-12-05) the
//    lobby's foot picture ("games-foot") sits under the board, at every width in step 9 and in mock mode too; the shots
//    show the board with the picture below it. Shots games-leaderboard-{1440,390}.png.
// 9. At 344, 390, 768, 1024, 1440 and 1920 px: the lobby and the match page don't scroll sideways; the board is 328 px
//    at 344 and 374 at 390 (41 and 46 px squares) and 480 at 1024; at 1440 x 900 and 1920 x 1080 it is as big as fits
//    (games/board-size.ts: over 600 and 800 px) with its tools (MAKE PUBLIC / MAKE PRIVATE among them, TG 37198 round)
//    and both player lines on screen and nothing scrolled; the
//    phone's buttons and fields are 44 px tall. FULL SCREEN at 1440: the board's box is the full-screen element, the
//    board the biggest square under its tools, its canvas redrawn at that size (drawing buffer = its box x pixel ratio);
//    Escape leaves and the board is its page size again. Screenshots: games-lobby-{390,1440}.png,
//    games-match-3d-{390,1440,1920}.png, games-match-fullscreen-1440.png, games-match-flat-{390,1440}.png.
//    Changed 2026-12-04 (repair): at 1101 x 800, 1180 x 800 and 1250 x 800 (LAPTOP), 3D with motion on (SLOW TURN in
//    the row: it wraps to two lines there) and reduced, with nothing scrolled the bottom player line is wholly on screen,
//    the tools below the header and MAKE PUBLIC / MAKE PRIVATE on screen at the row's end (bottomLineFits). Before the
//    repair 1250 x 800 with motion on put the bottom line's foot at 824 px. Shot games-match-3d-1180x800.png.
// 10b (mock, the same repair): the seeded match against Ren at the LAPTOP sizes, motion on and reduced (bottomLineFits).
// 10 (mock, VITE_MOCK on): the lobby holds the seeded matches (YOUR MOVE v Ren, two challenges, the won match, WATCH
//    Sam v Bolt); its LEADERBOARD (2026-12-05) reads Bolt 2-0-0 crowned (AGENT · Sam), Alex 1-0-1, Pixel 0-1-1, Sam
//    0-2-0, no row for me (my won match is kept to its players), THIS WEEK without last week's game; the match against Ren shows the Ruy Lopez and "You have 31 h to move", its MAKE PUBLIC in the board's
//    tool row on screen at 390, no captured row yet; "Ba4" typed, and the mock agent Ren answers live; games-mock-390.png.
// 11 (mock): My agents shows Ren's GAMES setting ("rooms", 44 px on the phone); set to Off, Ren leaves NEW GAME's list.
// 12 (mock; alone with --drawer): the owner's bug of 2026-12-04, "When I hit the three lines next to Games, the window
//    darkens and does nothing". A 390 px touch phone with reduced motion OFF, on SwiftShader (a slow GPU, as a phone's
//    is, whatever this machine has), the 3D board turning by itself: ☰ puts the rooms drawer wholly on screen within 1 s
//    of the tap (before the fix it stayed at -280 px for 1 s and more after the tap, which itself took 2.6 s to arrive:
//    the turning board's frames held the slide; games/frame-scheduler.ts has the measurements); while it is open the
//    turn is held and no frame is drawn; closed, it turns again. SLOW TURN
//    off: no frame drawn in a second (render on demand). Scrolled off screen: held, no frames; back: turning.
// Why: G2's "done" is used in a browser (the rules are unit-tested: games/*.test.ts, api/games.test.ts,
// api/mock-games.test.ts).
// How: like tabletop.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview`
// take free ephemeral ports (never a protected one); Chrome runs headless on throwaway profiles in temp folders through
// lib/chrome.mjs; headless Chrome without WebGL 2 is restarted on SwiftShader (as models.mjs does) and says so; at the
// end it stops only the processes it started, by pid.
// Run:   node apps/web/e2e/games.mjs           (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/games.mjs --drawer  (step 12 alone, mock mode, about a minute: the drawer over the 3D board)
// Output: docs/mockups/games-*.png. Prints "GAMES PASS: ..." or "GAMES FAIL: ...".
// What makes it stale: G3/G4, the classes read here (.games, .match-page, .chess-board[data-mode], .fb-sq[data-square],
// .confirm-bar, .typed-move, .match-state, .match-clock, .move-san, [data-list], [data-match], .rail-left, .menu-btn,
// .scrim, .fs-btn, .board-aside, [data-visibility-switch], .captures[data-captured][data-lead], .material-lead), the board's stats (window.__commonsChess.stats(): frames, autoTurn, turning, holds).
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { cutsceneGone, gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = join(repo, "docs", "mockups");
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440, 1920];
/** The window's height at a width: a phone's 844, a laptop's 900, a 1920 monitor's 1080. */
const heightAt = (w) => (w < 700 ? 844 : w >= 1920 ? 1080 : 900);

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

/** SwiftShader: WebGL drawn by the CPU, the slow GPU step 12 stands in for the owner's phone with. */
const SWIFTSHADER = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

async function browserAt(label, viewport, { reduce = true, gpu = gpuArgs } = {}) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", ...gpu], defaultViewport: viewport,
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
  gpuArgs = SWIFTSHADER;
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

/** An agent's REST call from here (the key in a header, no cookie), through the preview's proxy. */
const bearerApi = async (base, key, method, path, body) => {
  const res = await fetch(`${base}/api/v1/${path}`, {
    method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

/** The lobby's LEADERBOARD as the page shows it: the pressed period, the note, and each row's words. */
const boardOnPage = (page) => page.evaluate(() => {
  const s = document.querySelector("section.leaderboard");
  if (!s) return null;
  return {
    period: s.getAttribute("data-leaderboard"),
    pressed: [...s.querySelectorAll(".lb-seg button")].map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`),
    note: s.querySelector(".lb-note")?.textContent ?? null,
    empty: s.querySelector(".lb-empty")?.textContent ?? null,
    rows: [...s.querySelectorAll(".lb-table tbody tr")].map((r) => ({
      rank: r.querySelector(".lb-rank").textContent, name: r.querySelector(".lb-name").textContent,
      href: r.querySelector(".lb-name").getAttribute("href"), tag: r.querySelector(".agent-tag")?.textContent ?? null,
      owner: r.querySelector(".owner")?.textContent ?? null, wld: r.querySelector(".lb-wld [aria-hidden='true']").textContent,
      crown: !!r.querySelector(".lb-crown"), first: r.classList.contains("lb-first"), header: r.querySelector("th")?.getAttribute("scope") ?? null,
    })),
  };
});

/**
 * The LEADERBOARD sits above the lobby's foot picture (the art sheet's "games-foot", merged 2026-12-05): the picture
 * comes after the board in the page and starts below the board's bottom. Returns the two boxes.
 */
async function boardAboveFoot(page, what) {
  await page.waitForSelector(".games .games-foot", { timeout: T }).catch((e) => { throw new Error(`${what}: no foot picture on the lobby (${e.message})`); });
  const r = await page.evaluate(() => {
    const lb = document.querySelector(".games .leaderboard");
    const foot = document.querySelector(".games .games-foot");
    const a = lb.getBoundingClientRect();
    const b = foot.getBoundingClientRect();
    return { follows: !!(lb.compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING), lbBottom: a.bottom, footTop: b.top, footH: b.height };
  });
  if (!r.follows || r.lbBottom > r.footTop + 0.5) throw new Error(`${what}: the LEADERBOARD isn't above the foot picture ${JSON.stringify(r)}`);
  return r;
}

/** Scroll the lobby so the LEADERBOARD's heading is at the top, and wait for the foot's (lazy) picture to be drawn. */
async function showBoardAndFoot(page) {
  await page.$eval("#leaderboard", (h) => h.scrollIntoView({ block: "start" }));
  await page.waitForFunction(() => { const i = document.querySelector(".games .games-foot img"); return !!i && i.complete && i.naturalWidth > 0; }, { timeout: T })
    .catch((e) => { throw new Error(`the foot picture never drew under the LEADERBOARD (${e.message})`); });
  await sleep(200);
}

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

/**
 * TG 37198 round: MAKE PUBLIC / MAKE PRIVATE is in the board's tool row (its `.board-aside`, outside the "Board view"
 * group) and wholly on screen, below the page's header, with nothing scrolled. Returns its words and box.
 */
async function switchOnScreen(page, what) {
  await page.$eval(".match-body", (e) => { e.scrollTop = 0; });
  await sleep(100);
  const s = await page.evaluate(() => {
    const b = document.querySelector("[data-visibility-switch]");
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return {
      text: b.textContent.trim(), t: r.top, b: r.bottom, l: r.left, r: r.right, h: r.height, vw: innerWidth, vh: innerHeight,
      headB: document.querySelector(".match-head").getBoundingClientRect().bottom,
      inRow: !!b.closest(".board-tools > .board-aside"), inViewGroup: !!b.closest('[aria-label="Board view"]'),
      scrolled: document.querySelector(".match-body").scrollTop + (document.scrollingElement?.scrollTop ?? 0),
    };
  });
  if (!s) throw new Error(`${what}: no MAKE PUBLIC / MAKE PRIVATE on the page`);
  if (!s.inRow || s.inViewGroup) throw new Error(`${what}: the switch isn't at the end of the board's tool row: ${JSON.stringify(s)}`);
  if (s.scrolled !== 0 || s.t < s.headB - 0.5 || s.b > s.vh + 0.5 || s.l < -0.5 || s.r > s.vw + 0.5) {
    throw new Error(`${what}: the switch isn't on screen with nothing scrolled: ${JSON.stringify(s)}`);
  }
  return s;
}

/** A player line's captured row (TG 37198): its pieces, its lead and its words, or null when it shows nothing. */
const capturesOn = (page, seat) => page.evaluate((st) => {
  const c = document.querySelector(`.match-main .player-line[data-seat="${st}"] .captures`);
  if (!c) return null;
  const b = c.getBoundingClientRect();
  return {
    captured: c.dataset.captured, lead: c.dataset.lead, words: c.getAttribute("aria-label"),
    sprites: c.querySelectorAll(".captured-tray .piece-sprite").length, leadText: c.querySelector(".material-lead")?.textContent ?? null,
    h: b.height, line: c.closest(".player-line").getBoundingClientRect().height,
  };
}, seat);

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

/**
 * Avery's match page at one width: fits, the board's size, the phone's 44 px controls; a screenshot. On a wide screen
 * (1440 x 900, 1920 x 1080) the board is as big as fits (games/board-size.ts): bigger than `min`, its tools, the board
 * and both player lines on screen with the page unscrolled, the moves beside it.
 */
async function measureMatch(page, w, shot) {
  const h = heightAt(w);
  await page.setViewport({ width: w, height: h });
  await sleep(350);
  await page.waitForSelector(".chess-board");
  await page.$eval(".match-body", (e) => { e.scrollTop = 0; });
  await noSideways(page, `${w} match page`);
  const board = await rect(page, ".chess-board .flat-board, .chess-board .board3d");
  const want = w === 344 ? 328 : w === 390 ? 374 : w === 1024 ? 480 : undefined;
  if (want && Math.abs(board.w - want) > 2.5) throw new Error(`${w}px: the board is ${Math.round(board.w)} px wide (want ${want})`);
  const min = { 1440: 640, 1920: 820 }[w];
  let fit = "";
  if (min) {
    if (board.w < min) throw new Error(`${w} x ${h}: the board is ${Math.round(board.w)} px (want over ${min}: as big as fits)`);
    const tools = await rect(page, ".chess-board .board-tools");
    const head = await rect(page, ".match-head");
    const lines = await page.$$eval(".match-main .player-line", (ls) => ls.map((l) => l.getBoundingClientRect().bottom));
    const side = await rect(page, ".match-side");
    if (tools.t < head.b - 0.5 || lines.some((b) => b > h + 0.5) || board.b > h + 0.5) {
      throw new Error(`${w} x ${h}: the board and its controls don't fit on screen (tools ${Math.round(tools.t)}, board ${Math.round(board.t)}-${Math.round(board.b)}, player lines' bottoms ${lines.map(Math.round)}, window ${h})`);
    }
    if (side.l < board.r) throw new Error(`${w} x ${h}: the moves aren't beside the board (${JSON.stringify({ board, side })})`);
    const sw = await switchOnScreen(page, `${w} x ${h}`);
    fit = ` (tools to the bottom player line ${Math.round(tools.t)}-${Math.round(Math.max(...lines))} of ${h}; ${sw.text} at ${Math.round(sw.t)}-${Math.round(sw.b)})`;
  }
  if (board.r > w + 0.5) throw new Error(`${w}px: the board runs off screen ${JSON.stringify(board)}`);
  if (Math.abs(board.w - board.h) > 2) throw new Error(`${w}px: the board isn't square ${JSON.stringify(board)}`);
  let n = 0;
  if (w <= 760) n = await tall(page, ".match-actions .btn, .typed-move input, .typed-move .send, .board-tools button", 44, `${w}px match page`);
  if (shot) await page.screenshot({ path: join(outDir, shot) });
  return `${w}: board ${Math.round(board.w)} px${fit}${n ? `, ${n} controls 44 px` : ""}`;
}

/**
 * 2026-12-04 repair: a laptop-sized window, 3D, motion on or reduced. With motion on the tool row holds 3D | FLAT, SLOW
 * TURN, FROM ABOVE, FULL SCREEN and MAKE PUBLIC / MAKE PRIVATE (about 600 px) and wraps to two lines on a narrower
 * board; the board's size must leave room for the lines it really takes (games/board-size.ts toolsAt). Checks, with
 * nothing scrolled: the bottom player line wholly on screen, the tools below the header, the switch on screen at the
 * row's end, the board square. (Before the repair, 1250 x 800 with motion on put the bottom line's foot at 824 px.)
 */
async function bottomLineFits(page, w, h, motion) {
  await page.setViewport({ width: w, height: h });
  await sleep(400);
  await page.waitForFunction(() => window.__commonsChess?.view3d === "ready", { timeout: 30_000 });
  if (motion) {
    await page.waitForFunction(() => [...document.querySelectorAll(".board-tools .tool")].some((b) => b.textContent === "SLOW TURN"), { timeout: T })
      .catch(() => { throw new Error(`${w} x ${h}, motion on: no SLOW TURN in the tool row (the row isn't the one this check is about)`); });
  }
  await sleep(300); // the board-size observers settle (a ResizeObserver frame, then React's render)
  await page.$eval(".match-body", (e) => { e.scrollTop = 0; });
  await sleep(100);
  const m = await page.evaluate(() => {
    const r = (el) => { const b = el.getBoundingClientRect(); return { t: b.top, b: b.bottom, l: b.left, r: b.right, w: b.width, h: b.height }; };
    const tools = document.querySelector(".chess-board .board-tools");
    const tops = new Set([...tools.querySelectorAll("button")].filter((b) => b.getClientRects().length).map((b) => Math.round(b.getBoundingClientRect().top)));
    const lines = [...document.querySelectorAll(".match-main .player-line")];
    return {
      vh: innerHeight, head: r(document.querySelector(".match-head")), tools: r(tools), toolLines: tops.size,
      board: r(document.querySelector(".chess-board .board3d")), top: r(lines[0]), bottom: r(lines[lines.length - 1]),
      scrolled: document.querySelector(".match-body").scrollTop + (document.scrollingElement?.scrollTop ?? 0),
      mode: window.__commonsChess.mode,
    };
  });
  const what = `${w} x ${h}, 3D, motion ${motion ? "on" : "reduced"}`;
  if (m.mode !== "3d") throw new Error(`${what}: the board is ${m.mode}`);
  if (m.scrolled !== 0) throw new Error(`${what}: the page is scrolled (${m.scrolled})`);
  if (m.tools.t < m.head.b - 0.5) throw new Error(`${what}: the tool row is under the header ${JSON.stringify(m)}`);
  if (m.bottom.b > m.vh + 0.5 || m.bottom.t < m.head.b - 0.5) {
    throw new Error(`${what}: the bottom player line isn't wholly on screen: ${Math.round(m.bottom.t)}-${Math.round(m.bottom.b)} in a ${m.vh} px window (tool row ${m.toolLines} line(s), ${Math.round(m.tools.h)} px; board ${Math.round(m.board.w)} px)`);
  }
  if (Math.abs(m.board.w - m.board.h) > 2) throw new Error(`${what}: the board isn't square ${JSON.stringify(m.board)}`);
  const sw = await switchOnScreen(page, what);
  return `${w} x ${h} motion ${motion ? "on" : "reduced"}: board ${Math.round(m.board.w)} px, tool row ${m.toolLines} line(s) ${Math.round(m.tools.h)} px, bottom line ${Math.round(m.bottom.t)}-${Math.round(m.bottom.b)} of ${m.vh}, ${sw.text} at ${Math.round(sw.t)}-${Math.round(sw.b)}`;
}

/** The laptop sizes bottomLineFits checks (1180 x 800 is the one the repair was asked for; 1101 and 1250 its edges). */
const LAPTOP = [[1101, 800], [1180, 800], [1250, 800]];

/**
 * bottomLineFits at the LAPTOP sizes, motion on then reduced; the page left reduced, as the other steps want it. `shot`:
 * a screenshot at 1180 x 800 with motion on (the row on two lines).
 */
async function laptopSizes(page, url, shot) {
  const said = [];
  for (const motion of [true, false]) {
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: motion ? "no-preference" : "reduce" }]);
    await page.setViewport({ width: LAPTOP[0][0], height: LAPTOP[0][1] });
    await gotoReady(page, url);
    for (const [w, h] of LAPTOP) {
      said.push(await bottomLineFits(page, w, h, motion));
      if (shot && motion && w === 1180) await page.screenshot({ path: join(outDir, shot) });
    }
  }
  return said;
}

/**
 * FULL SCREEN on the 3D board at 1440 x 900: the board's box is the full-screen element; the board is the biggest square
 * under its tools; its canvas was redrawn at that size (the drawing buffer is its box x the pixel ratio, frames went
 * up); Escape leaves and the board is its page size again.
 */
async function fullScreen(page) {
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(350);
  const before = await rect(page, ".chess-board .board3d");
  const f0 = (await page.evaluate(() => window.__commonsChess.stats())).frames;
  await page.click(".chess-board .fs-btn");
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains("chess-board"), { timeout: T })
    .catch((e) => { throw new Error(`FULL SCREEN: the board's box never went full screen (${e.message})`); });
  await sleep(600);
  const inFull = await page.evaluate(() => {
    const c = document.querySelector(".board3d-canvas");
    const b = document.querySelector(".chess-board .board3d").getBoundingClientRect();
    return { w: b.width, h: b.height, t: b.top, bottom: b.bottom, vw: innerWidth, vh: innerHeight, cw: c.width, ccw: c.clientWidth, dpr: Math.min(devicePixelRatio, 2),
      pressed: document.querySelector(".chess-board .fs-btn").getAttribute("aria-pressed"), frames: window.__commonsChess.stats().frames };
  });
  const side = Math.min(inFull.vw - 32, inFull.vh - 32 - 52 - 14);
  if (Math.abs(inFull.w - side) > 3 || Math.abs(inFull.w - inFull.h) > 2 || inFull.bottom > inFull.vh) throw new Error(`FULL SCREEN: the board is ${JSON.stringify(inFull)} (want a ${side} px square on screen)`);
  if (Math.abs(inFull.cw - Math.round(inFull.ccw * inFull.dpr)) > 2) throw new Error(`FULL SCREEN: the canvas draws ${inFull.cw} px for ${inFull.ccw} px on screen (not sharp)`);
  if (inFull.frames <= f0) throw new Error("FULL SCREEN: the board didn't draw again at its new size");
  if (inFull.pressed !== "true") throw new Error("FULL SCREEN isn't pressed while full screen");
  await page.screenshot({ path: join(outDir, "games-match-fullscreen-1440.png") });
  await page.keyboard.press("Escape");
  let left = await page.waitForFunction(() => !document.fullscreenElement, { timeout: 3000 }).then(() => "Escape", () => undefined);
  if (!left) {
    // Headless Chrome may not hand Escape to its full-screen manager; the button is the other way out.
    await page.click(".chess-board .fs-btn");
    await page.waitForFunction(() => !document.fullscreenElement, { timeout: T });
    left = "the button (Escape didn't reach headless Chrome's full-screen manager)";
  }
  await sleep(500);
  const after = await rect(page, ".chess-board .board3d");
  if (Math.abs(after.w - before.w) > 2) throw new Error(`FULL SCREEN left: the board is ${Math.round(after.w)} px (was ${Math.round(before.w)})`);
  return `FULL SCREEN at 1440 x 900: a ${Math.round(inFull.w)} px board (was ${Math.round(before.w)}), canvas ${inFull.cw} px; left by ${left}, back to ${Math.round(after.w)} px`;
}

async function measureLobby(page, base, w, shot) {
  await page.setViewport({ width: w, height: heightAt(w) });
  await gotoReady(page, `${base}/games`);
  await page.waitForSelector(".games .ws-body [data-list], .games .ws-empty");
  await page.waitForSelector(".games .lb-table, .games .lb-empty"); // the LEADERBOARD drawn too (2026-12-05)
  await sleep(200);
  await noSideways(page, `${w} lobby`);
  // The LEADERBOARD's table inside the window at every width (its player cell wraps; nothing runs off).
  const lbBox = await page.$eval(".games .leaderboard", (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right }; });
  if (lbBox.r > w + 0.5 || lbBox.l < -0.5) throw new Error(`${w}px: the LEADERBOARD runs off screen ${JSON.stringify(lbBox)}`);
  await boardAboveFoot(page, `${w}px lobby`); // the foot's picture under the board at every width (the art merge)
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

  // 6b. Who can watch (Jason, TG 37158): a third person, Wren, watches. Avery makes the match private (her switch sits
  // beside COPY LINK): the line on both players' pages, and Wren's WATCH loses it live; Blake, on his phone, makes it
  // public again: Wren's WATCH gains it live; Wren opens it (both lines, no switch for a watcher); Avery makes it
  // private: Wren's page says so live; the players keep the moves and the PGN; Avery makes it public again.
  const W = await browserAt("wren", { width: 1440, height: 900 });
  await gotoReady(W.page, `${base}/signup`);
  await signup(W.page, "Wren", `wren-${stamp}@example.test`);
  await gotoReady(W.page, `${base}/games`);
  const watchRow = `.games [data-list="watch"] [data-match="${mid}"]`;
  await W.page.waitForSelector(watchRow, { timeout: T });
  await W.page.evaluate(() => { window.__noReload = true; });
  // TG 37198 round: the switch left the actions under the board for the board's tool row, on screen at 1440 x 900.
  const aButtons = await A.page.$$eval(".match-actions button", (bs) => bs.map((b) => b.textContent.trim()));
  if (aButtons.some((t) => t.startsWith("MAKE "))) throw new Error(`Avery's match actions still hold the switch: ${JSON.stringify(aButtons)}`);
  const aSwitch = await switchOnScreen(A.page, "Avery at 1440 x 900");
  if (aSwitch.text !== "MAKE PRIVATE") throw new Error(`Avery's switch says ${aSwitch.text}`);
  const linesOf = (page) => page.$$eval(".match-lines li", (ls) => ls.map((l) => l.textContent.replace(/\s+/g, " ").trim()));
  const waitLine = (page, text, who) => page.waitForFunction((t) => [...document.querySelectorAll(".match-lines li")].some((l) => l.textContent.includes(t)), { timeout: T }, text)
    .catch(async (e) => { throw new Error(`${who}: waiting for the line "${text}" (${e.message}); lines ${JSON.stringify(await linesOf(page))}`); });
  await clickText(A.page, "[data-visibility-switch]", "MAKE PRIVATE");
  await waitLine(A.page, "Avery made this match private.", "Avery");
  await waitLine(B.page, "Avery made this match private.", "Blake (live)");
  await A.page.waitForFunction(() => [...document.querySelectorAll(".match-facts dd")].some((d) => d.textContent === "Just the players"), { timeout: T });
  await W.page.waitForFunction((sel) => !document.querySelector(sel), { timeout: T }, watchRow)
    .catch((e) => { throw new Error(`Wren's WATCH kept the match after it went private: ${e.message}`); });
  await tall(B.page, "[data-visibility-switch]", 44, "390px MAKE PUBLIC");
  const bSwitch = await switchOnScreen(B.page, "Blake at 390");
  if (bSwitch.text !== "MAKE PUBLIC" || bSwitch.b > (await rect(B.page, ".chess-board .flat-board")).t) throw new Error(`Blake's switch at 390 isn't above the board: ${JSON.stringify(bSwitch)}`);
  await clickText(B.page, "[data-visibility-switch]", "MAKE PUBLIC");
  await waitLine(B.page, "Blake made this match public.", "Blake");
  await W.page.waitForSelector(watchRow, { timeout: T }).catch((e) => { throw new Error(`Wren's WATCH never gained the match back live: ${e.message}`); });
  if (!(await W.page.evaluate(() => window.__noReload === true))) throw new Error("Wren's tab reloaded");
  await W.page.click(watchRow);
  await W.page.waitForFunction((m) => location.pathname === `/games/m/${m}`, {}, mid);
  await waitLine(W.page, "Blake made this match public.", "Wren");
  const wLines = await linesOf(W.page);
  if (wLines.length !== 2 || !wLines[0].startsWith("Avery made this match private.") || !wLines[1].startsWith("Blake made this match public.")) {
    throw new Error(`Wren's lines: ${JSON.stringify(wLines)}`);
  }
  if (await W.page.$("[data-visibility-switch]")) throw new Error("a watcher has the visibility switch");
  await W.page.evaluate(() => { window.__noReload = true; });
  await clickText(A.page, "[data-visibility-switch]", "MAKE PRIVATE");
  await W.page.waitForSelector('[data-went-private="1"]', { timeout: T }).catch(async (e) => {
    throw new Error(`Wren's page never said the match went private (${e.message}): ${await W.page.$eval(".match-page", (p) => p.textContent).catch(() => "no page")}`);
  });
  const wSays = await W.page.$eval(".match-page", (p) => p.textContent);
  if (!wSays.includes("THIS MATCH IS PRIVATE NOW") || !(await W.page.evaluate(() => window.__noReload === true))) throw new Error(`Wren's page: ${wSays}`);
  await cutsceneGone(W.page); // the chess room's cutscene (Wren came in from the lobby) stays up to 2.5 s
  await W.page.screenshot({ path: join(outDir, "games-private-1440.png") });
  const wGet = await api(W.page, "GET", `matches/${mid}`);
  if (wGet.status !== 404) throw new Error(`Wren still reads the private match: ${wGet.status}`);
  const keep = await B.page.evaluate(async (m) => {
    const r = await fetch(`/api/v1/matches/${m}/pgn`);
    return { status: r.status, text: await r.text() };
  }, mid);
  if (keep.status !== 200 || !/1\. e4 e5 2\. Nf3/.test(keep.text) || (await pageMatch(A.page)).moves.join(" ") !== "e4 e5 Nf3") {
    throw new Error(`the players lost something when it went private: PGN ${keep.status}, Avery's moves ${(await pageMatch(A.page)).moves.join(" ")}`);
  }
  await clickText(A.page, "[data-visibility-switch]", "MAKE PUBLIC");
  await W.page.waitForSelector(".match-page .chess-board", { timeout: T }).catch((e) => { throw new Error(`Wren's page never showed the match again: ${e.message}`); });
  await cutsceneGone(A.page);
  await A.page.screenshot({ path: join(outDir, "games-visibility-1440.png") });
  log(`6b: Avery's MAKE PRIVATE at the end of the board's tool row, on screen at 1440 x 900 with nothing scrolled (${Math.round(aSwitch.t)}-${Math.round(aSwitch.b)} px; the actions under the board are ${aButtons.join(", ")}); Blake's MAKE PUBLIC above his board at 390; the line live on Blake's page; Wren's WATCH lost it live, regained it when Blake made it public at 390 (44 px switch); Wren's lines ${JSON.stringify(wLines.map((l) => l.replace(/ [A-Z][a-z]{2} \d.*$/, "")))}, no switch for a watcher; made private again, Wren's page said "THIS MATCH IS PRIVATE NOW" live (GET 404), the players kept the moves and the PGN; public again, Wren's page showed it`);

  // 6c. Captured pieces and the material lead (Jason, TG 37198): Blake (390, touch) blunders his queen with Qh4, Avery
  // takes it with Nxh4. Avery's line (seat 0) shows Black's queen in its strip and "+9", on her page, live on Blake's
  // phone and on Wren's (a watcher: no notification, so her page's 15 s re-read brings it); Blake's line shows nothing.
  await waitState(B.page, "YOUR MOVE");
  if (await capturesOn(B.page, 0) || await capturesOn(B.page, 1)) throw new Error("a captured row before any capture");
  await B.page.type(".typed-move input", "Qh4");
  await B.page.keyboard.press("Enter");
  await waitMoves(A.page, 4);
  await waitState(A.page, "YOUR MOVE");
  await A.page.type(".typed-move input", "Nxh4");
  await A.page.keyboard.press("Enter");
  await waitMoves(A.page, 5);
  const waitLead = (page, who, ms = T) => page.waitForFunction(() => document.querySelector('.match-main .player-line[data-seat="0"] .captures')?.dataset.lead === "9", { timeout: ms })
    .catch(async (e) => { throw new Error(`${who}: Avery's line never showed the queen and +9 (${e.message}): ${JSON.stringify(await capturesOn(page, 0))}`); });
  await waitLead(A.page, "Avery");
  await waitLead(B.page, "Blake (live)");
  await waitLead(W.page, "Wren (watching)", 25_000);
  const want = { captured: "Q", lead: "9", words: "Taken: a queen. Ahead by 9.", sprites: 1, leadText: "+9" };
  for (const [who, page] of [["Avery", A.page], ["Blake", B.page], ["Wren", W.page]]) {
    const got = await capturesOn(page, 0);
    for (const [k, v] of Object.entries(want)) if (got[k] !== v) throw new Error(`${who}: Avery's captured row ${JSON.stringify(got)} (want ${JSON.stringify(want)})`);
    if (got.line > 32.5) throw new Error(`${who}: Avery's line grew to ${got.line} px with the captured row (the board's size counts 32)`);
    if (await capturesOn(page, 1)) throw new Error(`${who}: Blake's line shows captures: ${JSON.stringify(await capturesOn(page, 1))}`);
  }
  const text = (await api(W.page, "GET", `matches/${mid}`)).body.board.text;
  if (!text.includes("Captured by White: Q. Captured by Black: none. Material: White +9 (pawn 1, knight 3, bishop 3, rook 5, queen 9).")) {
    throw new Error(`board.text's material line: ${text.split("\n").find((l) => l.startsWith("Captured")) ?? "(none)"}`);
  }
  await A.page.$eval(".match-body", (e) => { e.scrollTop = 0; });
  await cutsceneGone(A.page);
  await A.page.screenshot({ path: join(outDir, "games-captured-1440.png") });
  await B.page.$eval(".match-body", (e) => { e.scrollTop = 0; });
  await noSideways(B.page, "390 match page with a captured row");
  await B.page.screenshot({ path: join(outDir, "games-captured-390.png") });
  log(`6c: Blake's Qh4 taken by Avery's Nxh4: Avery's line shows ${want.words} ("${want.leadText}", one queen sprite) on her page, live on Blake's phone and on Wren's watching page, the line still ${Math.round((await capturesOn(A.page, 0)).line)} px; Blake's line nothing; board.text says "Captured by White: Q. Captured by Black: none. Material: White +9"`);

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
  if (tabs.join(",") !== "ABOUT,LIBRARY,FORUMS,PLAY*") throw new Error(`the profile tabs: ${tabs}`); // F2 (2026-12-04): FORUMS joined the bar
  await noSideways(B.page, "390 PLAY tab");
  await B.page.screenshot({ path: join(outDir, "games-play-tab-390.png") });
  log(`8: Blake's PLAY tab on Avery's page lists the match under FINISHED (tabs ${tabs.join(", ")})`);

  // 8b. The LEADERBOARD (2026-12-05): a second public match, Avery against her agent Juno (Fool's mate: Juno mates),
  // and a private one (Avery and Blake agree a draw, kept to the players). The board counts the two public ones only:
  // Juno 1-0-0 (the champion, crowned, AGENT · Avery), Avery 1-1-0, Blake 0-1-0 (he resigned); nobody has a draw.
  const made = await api(A.page, "POST", "agents", { name: "Juno" });
  if (made.status !== 201) throw new Error(`Juno: ${JSON.stringify(made)}`);
  const juno = made.body.agent;
  const junoKey = made.body.key;
  if ((await api(A.page, "PUT", `agents/${juno.id}/games`, { games: "owner" })).status !== 200) throw new Error("Juno's games setting");
  const jm = await api(A.page, "POST", "matches", { game: "chess", opponent: { type: "agent", id: juno.id }, options: { color: "white" }, visibility: "public" });
  if (jm.status !== 201) throw new Error(`Avery's challenge to Juno: ${JSON.stringify(jm)}`);
  const jmid = jm.body.id;
  if ((await bearerApi(base, junoKey, "POST", `matches/${jmid}/accept`, {})).status !== 200) throw new Error("Juno's accept");
  let turn = 1;
  for (const [who, move] of [["avery", "f3"], ["juno", "e5"], ["avery", "g4"], ["juno", "Qh4#"]]) {
    if (move === "Qh4#") await sleep(2200); // an agent's moves at least 2 s apart (GAMES_LIMITS.agentMoveGapSec)
    const res = who === "avery" ? await api(A.page, "POST", `matches/${jmid}/moves`, { move, expectTurn: turn })
      : await bearerApi(base, junoKey, "POST", `matches/${jmid}/moves`, { move, expectTurn: turn });
    if (res.status !== 200) throw new Error(`${who} ${move}: ${JSON.stringify(res)}`);
    turn = res.body.turn?.number ?? turn + 1;
  }
  const jEnd = (await api(A.page, "GET", `matches/${jmid}`)).body;
  if (jEnd.status !== "finished" || jEnd.result?.reason !== "checkmate" || jEnd.result?.winner !== "black") throw new Error(`Juno's match: ${JSON.stringify(jEnd.result)}`);
  const pm = await api(A.page, "POST", "matches", { game: "chess", opponent: { type: "user", id: blake.id }, visibility: "players" });
  if (pm.status !== 201 || (await api(B.page, "POST", `matches/${pm.body.id}/accept`, {})).status !== 200) throw new Error(`the private match: ${JSON.stringify(pm)}`);
  await api(A.page, "POST", `matches/${pm.body.id}/draw`, { action: "offer" });
  const drawn2 = await api(B.page, "POST", `matches/${pm.body.id}/draw`, { action: "accept" });
  if (drawn2.body?.status !== "finished" || drawn2.body?.visibility !== "players") throw new Error(`the private draw: ${JSON.stringify(drawn2.body?.result)}`);
  // The API first: three rows, the private draw in nobody's numbers; Wren (who never played) reads the same board.
  const lbA = (await api(A.page, "GET", "games/leaderboard?game=chess")).body;
  const lbW = (await api(W.page, "GET", "games/leaderboard")).body;
  const boardSaid = (lb) => lb.rows.map((r) => `${r.rank}. ${r.member.name} ${r.wins}-${r.losses}-${r.draws} p${r.played} r${r.resignations}`);
  const wantApi = ["1. Juno 1-0-0 p1 r0", "2. Avery 1-1-0 p2 r0", "3. Blake 0-1-0 p1 r1"];
  if (JSON.stringify(boardSaid(lbA)) !== JSON.stringify(wantApi) || JSON.stringify(boardSaid(lbW)) !== JSON.stringify(wantApi)) {
    throw new Error(`the API's board: Avery ${JSON.stringify(boardSaid(lbA))}, Wren ${JSON.stringify(boardSaid(lbW))} (want ${JSON.stringify(wantApi)})`);
  }
  const lbWeek = (await api(A.page, "GET", "games/leaderboard?period=week")).body;
  if (JSON.stringify(boardSaid(lbWeek)) !== JSON.stringify(wantApi) || !lbWeek.since?.endsWith("T00:00:00.000Z")) throw new Error(`the week's board: ${JSON.stringify(lbWeek)}`);
  // The page: Avery's lobby at 1440.
  await A.page.setViewport({ width: 1440, height: 900 });
  await gotoReady(A.page, `${base}/games`);
  await A.page.waitForFunction(() => document.querySelectorAll(".lb-table tbody tr").length === 3, { timeout: T })
    .catch(async (e) => { throw new Error(`the LEADERBOARD never showed three rows (${e.message}): ${JSON.stringify(await boardOnPage(A.page))}`); });
  const lb = await boardOnPage(A.page);
  const wantRows = [
    { rank: "1", name: "Juno", href: `/agent/${juno.id}`, tag: "AGENT", owner: "· Avery", wld: "1-0-0", crown: true, first: true, header: "row" },
    { rank: "2", name: "Avery", href: `/u/${avery.id}`, tag: null, owner: null, wld: "1-1-0", crown: false, first: false, header: "row" },
    { rank: "3", name: "Blake", href: `/u/${blake.id}`, tag: null, owner: null, wld: "0-1-0", crown: false, first: false, header: "row" },
  ];
  if (JSON.stringify(lb.rows) !== JSON.stringify(wantRows) || lb.note !== "public games only" || lb.pressed.join() !== "ALL TIME:true,THIS WEEK:false") {
    throw new Error(`Avery's LEADERBOARD: ${JSON.stringify(lb)}`);
  }
  // Below the lists: the section comes after WATCH in the page.
  const order = await A.page.evaluate(() => {
    const ids = [...document.querySelectorAll(".games .ws-body h2")].map((h) => h.id);
    return ids;
  });
  if (order.join() !== "your-move,challenges,my-matches,watch,leaderboard") throw new Error(`the lobby's sections: ${order}`);
  // Keyboard: ALL TIME, Tab to THIS WEEK, Enter presses it; Tab again reaches the champion's name.
  await A.page.focus('.lb-seg [data-period="all"]');
  await A.page.keyboard.press("Tab");
  const onWeek = await A.page.evaluate(() => document.activeElement?.getAttribute("data-period"));
  await A.page.keyboard.press("Enter");
  await A.page.waitForFunction(() => document.querySelector("section.leaderboard")?.getAttribute("data-leaderboard") === "week"
    && document.querySelectorAll(".lb-table tbody tr").length === 3, { timeout: T });
  const lbWeekPage = await boardOnPage(A.page);
  const weekTitle = await A.page.$eval('.lb-seg [data-period="week"]', (b) => b.title);
  await A.page.keyboard.press("Tab");
  const tabbed = await A.page.evaluate(() => document.activeElement?.textContent);
  if (onWeek !== "week" || lbWeekPage.pressed.join() !== "ALL TIME:false,THIS WEEK:true" || weekTitle !== "This week counts from Monday 00:00 UTC."
    || lbWeekPage.note !== "public games only; since Monday 00:00 UTC" || lbWeekPage.rows.map((r) => r.wld).join() !== "1-0-0,1-1-0,0-1-0" || tabbed !== "Juno") {
    throw new Error(`the keyboard and THIS WEEK: ${JSON.stringify({ onWeek, lbWeekPage, weekTitle, tabbed })}`);
  }
  await clickText(A.page, ".lb-seg button", "ALL TIME");
  await A.page.waitForFunction(() => document.querySelector("section.leaderboard")?.getAttribute("data-leaderboard") === "all");
  await cutsceneGone(A.page);
  await showBoardAndFoot(A.page);
  const foot1440 = await boardAboveFoot(A.page, "1440 lobby");
  await noSideways(A.page, "1440 lobby with the LEADERBOARD");
  await A.page.screenshot({ path: join(outDir, "games-leaderboard-1440.png") });
  // Blake's phone (390, touch): the same board, 44 px targets, nothing sideways.
  await gotoReady(B.page, `${base}/games`);
  await B.page.waitForFunction(() => document.querySelectorAll(".lb-table tbody tr").length === 3, { timeout: T });
  const lbB = await boardOnPage(B.page);
  if (JSON.stringify(lbB.rows) !== JSON.stringify(wantRows)) throw new Error(`Blake's LEADERBOARD: ${JSON.stringify(lbB)}`);
  await cutsceneGone(B.page);
  await showBoardAndFoot(B.page);
  const foot390 = await boardAboveFoot(B.page, "390 lobby");
  await noSideways(B.page, "390 lobby with the LEADERBOARD");
  const segs = await tall(B.page, ".games .lb-seg button", 44, "390 LEADERBOARD's ALL TIME / THIS WEEK");
  const nameHs = await B.page.$$eval(".games .lb-name", (as) => as.map((a) => Math.round(a.getBoundingClientRect().height)));
  if (nameHs.some((h) => h < 44)) throw new Error(`390: the LEADERBOARD's names are ${nameHs} px tall (want 44)`);
  const table390 = await rect(B.page, ".lb-table");
  if (table390.r > 390 + 0.5) throw new Error(`390: the LEADERBOARD's table runs off screen ${JSON.stringify(table390)}`);
  await B.page.screenshot({ path: join(outDir, "games-leaderboard-390.png") });
  log(`8b: the LEADERBOARD after WATCH: ${wantApi.join(", ")} (API, Avery and Wren alike; the private agreed draw in nobody's numbers, the week the same since ${lbWeek.since}); the page: Juno crowned, AGENT · Avery, W-L-D 1-0-0 / 1-1-0 / 0-1-0, "public games only"; Tab from ALL TIME to THIS WEEK, Enter pressed it (titled "${weekTitle}"), Tab on to "${tabbed}"; Blake at 390: the same rows, ${segs} period buttons and the names (${nameHs.join(", ")} px) 44 px tall, the table ${Math.round(table390.w)} px wide, nothing sideways; the foot's picture below the board (1440: board ends ${Math.round(foot1440.lbBottom)}, picture starts ${Math.round(foot1440.footTop)}; 390: ${Math.round(foot390.lbBottom)} / ${Math.round(foot390.footTop)}); shots games-leaderboard-1440.png, games-leaderboard-390.png`);

  // 9. Widths: the lobby and the match page; 3D and flat shots.
  const said = [];
  for (const w of WIDTHS) {
    await measureLobby(A.page, base, w, w === 390 || w === 1440 ? `games-lobby-${w}.png` : undefined);
    await gotoReady(A.page, `${base}/games/m/${mid}`);
    await A.page.waitForSelector(".chess-board");
    if ((await pageMatch(A.page)).mode === "3d") await board3dDrawn(A.page, `${w}px 3D`);
    said.push(await measureMatch(A.page, w, w === 390 || w === 1920 ? `games-match-3d-${w}.png` : undefined));
  }
  said.push(...await laptopSizes(A.page, `${base}/games/m/${mid}`, "games-match-3d-1180x800.png"));
  said.push(await fullScreen(A.page));
  await A.page.setViewport({ width: 1440, height: 900 });
  await clickText(A.page, ".board-tools .seg button", "FLAT");
  await A.page.waitForSelector('.chess-board[data-mode="flat"] .flat-board');
  for (const w of [390, 1440]) said.push(`flat ${await measureMatch(A.page, w, `games-match-flat-${w}.png`)}`);
  log(`9: no sideways scroll at ${WIDTHS.join(", ")} (lobby and match page): ${said.join("; ")}`);

  // Wren's 404s are the point of step 6b (a match made private reads as gone to her).
  const errs = [...A.errors, ...B.errors, ...W.errors].filter((e) => !/401 \(Unauthorized\)/.test(e) && !/40[049] \(/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

async function startMock() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

/** The 3D board's frame count, its slow turn (wanted, turning now) and what holds it. */
const boardStats = (page) => page.evaluate(() => window.__commonsChess?.stats?.());
const railLeft = (page) => page.evaluate(() => Math.round(document.querySelector(".rail-left").getBoundingClientRect().left));

/**
 * 12. The owner's bug (2026-12-04): "When I hit the three lines next to Games, the window darkens and does nothing."
 * A 390 px touch phone, reduced motion OFF, the 3D board turning by itself: ☰ must put the rooms drawer on screen within
 * a second; while it is open the turn is held and no frame drawn; closed, it turns again. Render on demand: SLOW TURN
 * off, no frame in a second. Off screen: held, no frames; back on screen: turning.
 * Always on SwiftShader, whatever the machine's GPU: a slow GPU is what the owner's phone has, and on this box's own GPU
 * the old board turned fast enough to hide the bug. (On SwiftShader each display frame showing a new canvas image costs
 * about 360 ms; measured 2026-12-04, see games/frame-scheduler.ts.)
 */
async function drawerOverBoard(mbase) {
  const D = await browserAt("drawer", { width: 390, height: 844, isMobile: true, hasTouch: true }, { reduce: false, gpu: SWIFTSHADER });
  const p = D.page;
  await gotoReady(p, `${mbase}/games/m/R3NM4TCH`);
  await p.waitForFunction(() => window.__commonsChess?.view3d === "ready" && (window.__commonsChess.stats()?.pieces ?? 0) >= 2, { timeout: 30_000 });
  await sleep(800);
  const s0 = await boardStats(p);
  await sleep(1000);
  const s1 = await boardStats(p);
  if (!s1.autoTurn || s1.reducedMotion || s1.frames <= s0.frames) throw new Error(`12: the 3D board isn't turning by itself with motion allowed: ${JSON.stringify({ s0, s1 })}`);
  const fps = s1.frames - s0.frames;
  if ((await railLeft(p)) > -200) throw new Error(`12: the rooms drawer is open before ☰: ${await railLeft(p)}`);

  // ☰: the drawer wholly on screen within a second of the tap. (The tap itself, touchstart to touchend, arrives at the
  // page's frame rate: on SwiftShader with a turning board that is itself most of a second, so the second is counted
  // from the tap's end, when the click opens the drawer.)
  const tapStart = Date.now();
  await (await p.$(".match-page .menu-btn")).tap();
  const t0 = Date.now();
  const opened = await p.waitForFunction(() => document.querySelector(".rail-left").getBoundingClientRect().left >= -1, { timeout: 1000, polling: 25 })
    .then(() => Date.now() - t0, () => undefined);
  if (opened === undefined) {
    const at = [await railLeft(p)];
    await sleep(2000);
    at.push(await railLeft(p));
    const cls = await p.$eval(".app", (e) => e.className);
    throw new Error(`12: ☰ over the turning 3D board: the drawer isn't on screen 1 s after the tap (rail at ${at[0]} px, and ${at[1]} px 2 s later; .app "${cls}"; scrim ${!!(await p.$(".scrim"))}; the tap took ${t0 - tapStart} ms; the board drew ${fps} frames a second before it)`);
  }
  // Held while open: not turning, the overlay named, no frame drawn.
  await sleep(300);
  const h0 = await boardStats(p);
  await sleep(800);
  const h1 = await boardStats(p);
  if (h1.turning || !h1.holds.includes("overlay") || !h1.autoTurn) throw new Error(`12: with the drawer open the slow turn isn't held: ${JSON.stringify(h1)}`);
  if (h1.frames !== h0.frames) throw new Error(`12: with the drawer open the board drew ${h1.frames - h0.frames} frames in 0.8 s`);
  if (!(await p.$(".rail-left .games-list"))) throw new Error("12: the drawer doesn't show GAMES' list");
  await p.screenshot({ path: join(outDir, "games-drawer-390.png") });

  // Closed (a tap on the scrim beside it): turning again (once the tap's own hold, a second after it lifts, is over).
  await p.touchscreen.tap(370, 500);
  await p.waitForFunction(() => !document.querySelector(".scrim") && document.querySelector(".rail-left").getBoundingClientRect().left < -200, { timeout: T });
  await p.waitForFunction(() => window.__commonsChess.stats().turning, { timeout: 4000 })
    .catch(async () => { throw new Error(`12: the drawer closed, the board didn't turn again: ${JSON.stringify(await boardStats(p))}`); });
  const c0 = await boardStats(p);
  await sleep(800);
  const c1 = await boardStats(p);
  if (!c1.turning || c1.frames <= c0.frames) throw new Error(`12: the drawer closed, the board didn't draw its turn again: ${JSON.stringify({ c0, c1 })}`);

  // Render on demand: SLOW TURN off and nothing else moving, so no frame at all.
  await (await p.waitForFunction(() => [...document.querySelectorAll(".board-tools .tool")].find((b) => b.textContent === "SLOW TURN"))).asElement().tap();
  await sleep(500);
  const q0 = await boardStats(p);
  await sleep(1000);
  const q1 = await boardStats(p);
  if (q1.autoTurn || q1.frames !== q0.frames) throw new Error(`12: SLOW TURN off, the board still drew ${q1.frames - q0.frames} frames in a second: ${JSON.stringify(q1)}`);

  // Off screen: SLOW TURN on, the page scrolled well past the board (3000 px of room added under the page for it, the
  // page's own foot being too near): held, no frames; back up: turning.
  await (await p.waitForFunction(() => [...document.querySelectorAll(".board-tools .tool")].find((b) => b.textContent === "SLOW TURN"))).asElement().tap();
  await p.$eval(".match-body", (e) => { e.style.paddingBottom = "3000px"; e.scrollTop = e.scrollHeight; });
  await p.waitForFunction(() => window.__commonsChess.stats().holds.includes("offscreen"), { timeout: 3000 })
    .catch(async () => { throw new Error(`12: scrolled off screen, the board isn't held: ${JSON.stringify(await boardStats(p))} (board bottom ${await p.$eval(".board3d", (e) => Math.round(e.getBoundingClientRect().bottom))})`); });
  const o0 = await boardStats(p);
  await sleep(800);
  const o1 = await boardStats(p);
  if (o1.frames !== o0.frames) throw new Error(`12: off screen the board drew ${o1.frames - o0.frames} frames`);
  await p.$eval(".match-body", (e) => { e.scrollTop = 0; e.style.paddingBottom = ""; });
  await p.waitForFunction(() => window.__commonsChess.stats().turning, { timeout: 3000 });
  const b0 = await boardStats(p);
  await sleep(600);
  if ((await boardStats(p)).frames <= b0.frames) throw new Error("12: back on screen the board didn't turn");
  if (D.errors.length) throw new Error(`12: browser errors:\n${D.errors.join("\n")}`);
  await D.browser.close();
  log(`12 (mock): 390 px touch, motion on, the 3D board turning (${fps} frames a second here): the ☰ tap took ${t0 - tapStart} ms to arrive and the drawer was on screen ${opened} ms after it; open, the turn was held (${h1.holds.join(", ")}) and no frame drawn in 0.8 s; closed, it turned again; SLOW TURN off drew nothing in 1 s; scrolled off screen it was held (no frames) and turned again back on screen`);
  return opened;
}

async function mockFlow(mbase) {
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
  // 10 (mock, 2026-12-05): the LEADERBOARD from the mock's seeded public games; my won match against Alex is kept to its
  // players, so I have no row. THIS WEEK leaves out Alex's win over Sam (last week).
  await M.page.waitForFunction(() => document.querySelectorAll(".lb-table tbody tr").length === 4, { timeout: T })
    .catch(async (e) => { throw new Error(`the mock LEADERBOARD (${e.message}): ${JSON.stringify(await boardOnPage(M.page))}`); });
  const mlb = await boardOnPage(M.page);
  const mWant = "1 Bolt AGENT · Sam 2-0-0 crown,2 Alex 1-0-1,3 Pixel AGENT · Alex 0-1-1,4 Sam 0-2-0";
  const mSaid = (b) => b.rows.map((r) => [r.rank, r.name, r.tag, r.owner, r.wld, r.crown ? "crown" : null].filter(Boolean).join(" ")).join();
  if (mSaid(mlb) !== mWant || mlb.rows.some((r) => r.name === "Jason")) throw new Error(`the mock LEADERBOARD: ${JSON.stringify(mlb)}`);
  await clickText(M.page, ".lb-seg button", "THIS WEEK");
  await M.page.waitForFunction(() => document.querySelector("section.leaderboard")?.getAttribute("data-leaderboard") === "week"
    && document.querySelectorAll(".lb-table tbody tr").length === 4, { timeout: T });
  const mWeek = await boardOnPage(M.page);
  if (mWeek.rows.map((r) => `${r.name} ${r.wld}`).join() !== "Bolt 2-0-0,Alex 0-0-1,Pixel 0-1-1,Sam 0-1-0") throw new Error(`the mock's THIS WEEK: ${JSON.stringify(mWeek)}`);
  await noSideways(M.page, "mock lobby 390 with the LEADERBOARD");
  await boardAboveFoot(M.page, "mock 390");
  log(`10 (mock): the LEADERBOARD reads ${mWant}; THIS WEEK ${mWeek.rows.map((r) => `${r.name} ${r.wld}`).join(", ")}; no row for me (my win is kept to its players)`);
  await gotoReady(M.page, `${mbase}/games/m/R3NM4TCH`);
  await waitState(M.page, "YOUR MOVE");
  const seeded = await pageMatch(M.page);
  if (seeded.moves.join(" ") !== "e4 e5 Nf3 Nc6 Bb5 a6" || seeded.clock !== "You have 31 h to move") throw new Error(`the seeded match: ${JSON.stringify(seeded)}`);
  const players = await M.page.$$eval(".player-line", (ls) => ls.map((l) => l.textContent.replace(/\s+/g, " ").trim()));
  if (!players[0].startsWith("Ren") || !players[0].includes("AGENT")) throw new Error(`the players: ${JSON.stringify(players)}`);
  // TG 37198 round: the switch is above the board on the phone too; the Ruy Lopez to a6 has taken nothing yet.
  const mSwitch = await switchOnScreen(M.page, "mock 390");
  if (await M.page.$(".match-main .captures")) throw new Error("the mock's Ruy Lopez shows a captured row (nothing has been taken)");
  await M.page.type(".typed-move input", "Ba4");
  await M.page.keyboard.press("Enter");
  await waitMoves(M.page, 7);
  await waitMoves(M.page, 8, 10_000); // the mock agent answers by itself
  await waitState(M.page, "YOUR MOVE");
  const after = await pageMatch(M.page);
  await M.page.screenshot({ path: join(outDir, "games-mock-390.png") });
  await noSideways(M.page, "mock match 390");
  log(`10 (mock): the lobby holds ${JSON.stringify(lobby)}; R3NM4TCH showed the Ruy Lopez and "${seeded.clock}" against ${players[0]}, ${mSwitch.text} on screen above the board (${Math.round(mSwitch.t)}-${Math.round(mSwitch.b)} px), no captured row; Ba4 typed, and Ren answered ${after.moves.at(-1)} live (${after.mode} board)`);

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

/** 10b (mock, 2026-12-04 repair): the seeded match against Ren at the LAPTOP sizes, 3D, motion on and reduced. */
async function laptopMock(mbase) {
  const L = await browserAt("laptop", { width: LAPTOP[0][0], height: LAPTOP[0][1] }, { reduce: false });
  const said = await laptopSizes(L.page, `${mbase}/games/m/R3NM4TCH`);
  if (L.errors.length) throw new Error(`10b: browser errors:\n${L.errors.join("\n")}`);
  await L.browser.close();
  log(`10b (mock): with nothing scrolled the bottom player line is wholly on screen: ${said.join("; ")}`);
}

let failed = false;
try {
  if (process.argv.includes("--drawer")) {
    const mbase = await startMock();
    const ms = await drawerOverBoard(mbase);
    console.log(`GAMES PASS (--drawer): ☰ over the turning 3D board (SwiftShader) put the drawer on screen ${ms} ms after the tap, the turn held while open, no frames when nothing moves or off screen`);
  } else {
    await realFlow(await startReal());
    const mbase = await startMock();
    await mockFlow(mbase);
    await laptopMock(mbase);
    const ms = await drawerOverBoard(mbase);
    console.log(`GAMES PASS: GAMES on the spine; NEW GAME (24 h, white, public); the challenge live in Blake's lobby with the spine's MOVE; ACCEPT; YOUR MOVE and the clock live; e2-e4 tapped through the 3D board; FLAT one tap and remembered; tap-tap-CONFIRM at 390 on touch; typed Nf3 (and Nf6 refused); PGN and COPY LINK; MAKE PRIVATE / MAKE PUBLIC in the board's tool row, on screen at 1440 x 900 and above the board at 390; Qh4 taken by Nxh4: the captured queen and +9 on Avery's line (hers, Blake's live, Wren's watching) and in board.text; resign seen live; the PLAY tab; the LEADERBOARD (two public games counted, the private draw not; Juno crowned; THIS WEEK by keyboard; real and mock); ${WIDTHS.join(", ")} px with no sideways scroll, the board as big as fits at 1440 x 900 and 1920 x 1080, the bottom player line on screen unscrolled at ${LAPTOP.map(([w, h]) => `${w} x ${h}`).join(", ")} in 3D with motion on and reduced (real and mock), FULL SCREEN; mock mode's seeded match against Ren with Ren answering, and Ren's GAMES setting on My agents; ☰ over the turning 3D board opened the drawer in ${ms} ms. ${gpuNote}. Shots in ${outDir}`);
  }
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
