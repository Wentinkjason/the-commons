// What: browser check for HEX-ARENA-SPEC (docs/HEX-ARENA-SPEC.md), the hex arena at a table, against the REAL API on the
// production bundle, then in mock mode. Not part of `npm test`.
// Real API (dev-server.ts on a fresh temp PGLITE_DIR, `vite build` + `vite preview`):
// 1. Avery (1440 x 900, a mouse) makes a table and invites Blake (390 x 844, a touch phone); Avery's agents Bolt and
//    Juno join the room and, each by its own key over MCP, take a seat and pick the rogue and the cleric (take_seat,
//    choose_hero), so all four heroes play.
// 2. On the table's page each person opens ARENA, types a character's name, picks a hero card (arena v2, 2026-12-06:
//    Avery the Alchemist, Blake the Ranger, the two new classes) and TAKES A SEAT; each sees the other's seat appear live. The MAP picker (2026-12-05, the arena
//    contest): five cards, the Flooded Hall picked first, the Last Stop's (first since card #24) alone tagged THE MAP TO LEARN ON,
//    each 44 px or more on the phone; Avery picks the Cairn Field
//    by keyboard, Blake by tap (shots arena-maps-1440.png, arena-maps-390.png). Avery presses START THE ARENA: both pages
//    draw the Cairn Field's hex map, its name over the board ("THE CAIRN FIELD by Ren", at 1440 and 390) and the turn
//    strip live (no reload), Blake's on its own (ARENA first); the API's arena and text board name it too. The game
//    below is played on the Cairn Field; the mock's (below) on the Flooded Hall, the default.
// 2c. 3D (2026-12-05, the owner: "three-dimensional like the chessboard... keep flat as an option"): both pages open
//    the board in 3D (arena/ArenaBoard.tsx), every unit standing; Blake taps FLAT and his phone plays the flat map, which
//    stays FLAT after a reload. Nothing moves, so Avery's board draws no frame in a second (render on demand).
//    2d. The table's view held back 5 s, past the load screen (rule 5, the polish ticket): the ARENA | STORY bar is
//    there in every frame with the header, its place held while the view loads, the STORY showing meanwhile; at 390 its
//    box never moves (RoomView.tsx TableSplit); at 1440 (ticket d-20261205-164250) the page draws the playing arena's
//    layout from the first frame (no bar, the ARENA's pane loading beside the STORY), so the STORY's box never moves.
// 3. At 344, 390, 768, 1024 and 1440 px (Avery's page, the arena playing), FLAT and 3D: no sideways page scroll, the map
//    inside its box (FLAT: hexes at least 45 px across at the phone widths; 3D: the canvas inside the window, drawn),
//    every arena control 44 px tall (3D | FLAT included); shots docs/mockups/arena-<width>.png (FLAT).
// 4. The game, played out: on a person's turn their page shows YOUR TURN and lit hexes; Blake moves by tapping the flat
//    map, Avery by clicking through the 3D canvas (each lit hex's own point first read back as that move), once by the
//    keyboard on the 3D board's hidden twin (focus a lit hex, Enter; the 3D board rings it), then ATTACK a ringed target
//    (Avery through the canvas) or WAIT. On Avery's turns the 3D board lights exactly the engine's legal moves, as the
//    flat twin does, and each lit hex and target is the same hex and the same unit in 3D and FLAT (Scout's acceptance
//    test). Once: a lit hex with a figure drawn in front of it is clicked AT a pixel of that figure and the move lands
//    (rule 2, review card #4's lesson); once: the camera turned by a drag, then FLAT and back to 3D, keeps every unit on
//    its hex and every lit hex lit. Arena v2 (2026-12-06): once Blake (the Ranger, 390) uses a BONUS action from its
//    row (MARK TARGET on a monster: the mark is on that unit, the turn stays his, the menu says the bonus is used; shot
//    docs/mockups/arena-v2-390.png) and then acts as before; once Avery (the Alchemist, 1440) uses a special ability,
//    ELIXIR on a hero (shot arena-v2-1440.png first, the menu with her abilities), which ends her turn and is in the log.
//    Card #24: before it, she AIMS a Fire Flask: one FIRE FLASK… button, then a centre picked, the preview naming who it
//    would catch (her own side marked apart), shot arena-v2-aim-1440.png, then CANCEL back to the menu. After the game the
//    story holds the arena.ability line of Blake's MARK TARGET (an ability that rolls nothing says so in the room). The other person's page shows the move live. Bolt and Juno play by text: get_arena's
//    `text` and `legal`, then arena_move to one of `legal.moves` and arena_act. The monsters move by themselves between
//    heroes, the rolls land as arena.roll lines in the STORY, and the game ends won or lost: the summary on both pages
//    and an arena.ended line, then (2026-12-05, Juno in Ren's Place) the arena.tally line naming every hero with its
//    numbers, which Bolt reads over MCP in the site's voice. Shots arena-summary-1440.png, arena-summary-390.png.
// 5. PLAY AGAIN (review card #8, Scout's ask): the lobby keeps the Cairn Field picked ("on The Cairn Field, its boss after", since the bosses, 2026-12-17); the new
//    arena is the Cairn Field by name on both pages and in the API's read, with its roster for the party size.
// 6. Pictures and numbers: Blake back to 3D; Avery starts each of the five maps in turn (all four heroes and the map's
//    whole roster), both pages draw it in 3D with every unit standing and then no frame for a second; shots
//    docs/mockups/arena-3d-<map>-1440.png and -390.png; each map's draw calls and triangles at 1440 and 390 (the last
//    frame's, shadow pass included); END THE ARENA after each (and after the replay of step 5).
// Mock (VITE_MOCK on): the 3D chess board's draw calls and triangles at 390 and 1440 (the opening), beside the arena's.
// Rule 1 (2026-12-04 the chess board's turning frames held the ☰ drawer; 2026-12-05 the owner's Fold 8 froze the same
// way): a 390 px touch phone, motion on, SwiftShader (a slow GPU, as games.mjs step 12) and the CPU throttled 6x: the
// 3D arena draws no frame while nothing moves, ☰ puts the rooms drawer on screen within a second, no frame while it is
// open, a move hops and then the board is idle again; the same ☰ on FLAT for comparison; the machine's CPU load logged.
// Then The Sunken Library's ARENA at 390 touch in 3D: TAKE A SEAT as the knight, START; Ren's cleric (Wren) plays its
// own turns; each of my moves and attacks is a tap through the canvas that waits for CONFIRM (a coarse pointer), UNDO
// once; the dice are queued (window.__commonsMockArena) so the game is short; it ends with the summary.
// Shot arena-mock-390.png.
// How: like tabletop.mjs it binds NO fixed port (free ephemeral ports, never a protected one); Chrome headless on
// throwaway profiles through lib/chrome.mjs; it stops only the processes it started, by pid. WebGL 2 from Chrome's own
// GPU when it starts, else SwiftShader (games.mjs's way).
// Run:   node apps/web/e2e/arena.mjs        (ARENA_ONLY=real|mock runs one half)
// Prints "ARENA PASS: ..." or "ARENA FAIL: ...".
// What makes it stale: the arena page's classes (.arena-pane, .hexmap, .lit, .token, .arena-act, .hero-card, .map-card,
// .arena-map-name, .arena-strip, .bar-strip, .table-switch, [data-summary], .arena-line, .arena-board, .arena-tools,
// .arena3d, .arena-sr, .arena-confirm), the board's hook (window.__commonsArena), the API's arena routes, the maps
// (packages/shared ARENA_MAP_KEYS).
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = join(repo, "docs", "mockups");
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796, 8831]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const MAPS = ["flooded-hall", "cairn-field", "last-stop", "bellfounders-floor", "ashen-stacks"];
const ONLY = process.env.ARENA_ONLY;
/** SwiftShader: WebGL drawn by the CPU (games.mjs): the slow GPU rule 1 stands in for the owner's phone with. */
const SWIFTSHADER = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
let gpuArgs = [];
let gpuNote = "headless Chrome drew WebGL 2 by itself";
const log = (...a) => console.log(`[arena ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-arena-${label}-`)); temps.push(d); return d; };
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

async function browserAt(label, viewport, { reduce = true, gpu = gpuArgs } = {}) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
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

/** Does this Chrome start WebGL 2? If not, SwiftShader for every browser after this (games.mjs's way). */
async function settleGpu(base) {
  const probe = await browserAt("gpu-probe", { width: 800, height: 600 });
  await probe.page.goto(`${base}/`);
  const ok = await probe.page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  await probe.browser.close();
  if (ok) return;
  gpuArgs = SWIFTSHADER;
  const again = await browserAt("gpu-probe2", { width: 800, height: 600 });
  await again.page.goto(`${base}/`);
  const ok2 = await again.page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  await again.browser.close();
  if (!ok2) throw new Error("headless Chrome has no WebGL 2 even on SwiftShader: the 3D arena can't be checked here");
  gpuNote = "headless Chrome had no WebGL 2 by itself; the check ran it on SwiftShader";
  log(gpuNote);
}

/** The machine's CPU load now (Windows: the processors' LoadPercentage average), for the report. */
function cpuLoad() {
  if (process.platform !== "win32") return "n/a";
  try {
    return `${execFileSync("powershell", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average"], { encoding: "utf8" }).trim()}%`;
  } catch { return "unknown"; }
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
  await page.type('input[type="password"]', "arena-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);

const noSideways = (page, what) => page.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth)
  .then((s) => { if (s) throw new Error(`${what}: the page scrolls sideways`); });

/** Every visible element matching `sel` is at least `min` px tall and 32 wide. Returns how many. */
async function tall(page, sel, min, what) {
  const boxes = await page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden")
    .map((e) => { const b = e.getBoundingClientRect(); return { t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 30), h: b.height, w: b.width }; }));
  for (const b of boxes) if (b.h < min - 0.5 || b.w < 32 - 0.5) throw new Error(`${what}: "${b.t}" is ${Math.round(b.w)}x${Math.round(b.h)} (want ${min} tall)`);
  return boxes.length;
}

const hexDist = (a, b) => (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
/** The move a simple player makes: one that puts a monster in reach, else the one nearest a monster (only if nearer). */
function pickMove(arena, legal) {
  if (!legal?.moves?.length || legal.attack.length) return undefined;
  const reach = legal.moves.find((m) => m.targets.length);
  if (reach) return reach;
  const monsters = arena.units.filter((u) => u.side === "monster" && !u.down);
  const near = (h) => Math.min(...monsters.map((m) => hexDist(h, m)));
  const me = arena.units[legal.unit];
  const best = legal.moves.slice().sort((a, b) => near(a) - near(b) || a.cost - b.cost)[0];
  return near(best) < near(me) ? best : undefined;
}

/**
 * Make sure the ARENA shows on this page (a narrow page shows one view at a time). The switch comes with the table's
 * view (until then the bar holds an unseen one, 2026-12-05): wait for the page to decide, then press ARENA if needed.
 */
async function showArena(page) {
  await page.waitForFunction(() => {
    const sw = document.querySelector('.table-switch button[data-view="arena"]');
    const body = document.querySelector(".arena-pane .arena-pane-body");
    return (sw && sw.getClientRects().length) || (body && body.getClientRects().length && !document.querySelector(".table-bar.is-loading"));
  }, { timeout: T });
  const sw = await page.$('.table-switch button[data-view="arena"]');
  if (sw && (await sw.boundingBox())) {
    const pressed = await page.$eval('.table-switch button[data-view="arena"]', (b) => b.getAttribute("aria-pressed"));
    if (pressed !== "true") await sw.click();
  }
  await page.waitForSelector(".arena-pane .arena-pane-body", { visible: true });
}

// ---------------------------------------------------------------- the 3D board (arena/ArenaBoard.tsx's hook)

const stats3d = (page) => page.evaluate(() => window.__commonsArena?.stats?.());
const marks3d = (page) => page.evaluate(() => window.__commonsArena?.marks?.());
const placed3d = (page) => page.evaluate(() => window.__commonsArena?.placed?.() ?? []);
const screenPoint = (page, q, r) => page.evaluate((a, b) => window.__commonsArena.screenPoint(a, b), q, r);
const pickAt = (page, p) => page.evaluate((x, y) => window.__commonsArena.pickAt(x, y), p.x, p.y);
const hexOf = (u) => `${u.q},${u.r}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The 3D board is drawn with at least `figures` figures standing. */
async function ready3d(page, figures = 1) {
  await page.waitForFunction((n) => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready" && (window.__commonsArena.stats()?.figures ?? 0) >= n && (window.__commonsArena.stats()?.frames ?? 0) > 0,
    { timeout: 30_000 }, figures);
}

/** 3D or FLAT from the board's own switch (a tap on a touch page). */
async function setView(P, mode) {
  const b = await P.page.waitForSelector(`.arena-tools button[data-view3d="${mode}"]`, { visible: true });
  if ((await b.evaluate((x) => x.getAttribute("aria-pressed"))) !== "true") {
    if (P.touch) await b.tap(); else await b.click();
  }
  await P.page.waitForFunction((m) => document.querySelector(".arena-board")?.dataset.mode === m, { timeout: T }, mode);
  if (mode === "3d") await ready3d(P.page);
}

async function boardInView(page) {
  await page.$eval(".arena3d", (e) => e.scrollIntoView({ block: "center" }));
  await sleep(250);
}

/** Wait until the board stops drawing (no new frame for 400 ms); the frame count then. */
async function settled(page, what = "the 3D board") {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    const f = (await stats3d(page))?.frames ?? 0;
    if (f === last) return f;
    last = f;
    await sleep(400);
  }
  throw new Error(`${what} kept drawing for 16 s with nothing to move`);
}

/** No frame in `ms` while nothing moves (render on demand). */
async function idle(page, what, ms = 1000) {
  const f0 = await settled(page, what);
  await sleep(ms);
  const f1 = (await stats3d(page)).frames;
  if (f1 !== f0) throw new Error(`${what}: the 3D board drew ${f1 - f0} frames in ${ms} ms with nothing moving`);
  return f0;
}

/**
 * The point to press on a hex for `want` (a move or a target): its middle, else points across its top (a target's
 * figure, or a column nearer the camera, can stand in front of a hex's middle), each read back through the board's own
 * pick first.
 */
async function pointFor(page, hex, want) {
  const pts = await page.evaluate((q, r) => window.__commonsArena.hexPoints(q, r), hex.q, hex.r);
  for (const pt of pts) if (same(await pickAt(page, pt), want)) return pt;
  return undefined;
}

async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12);
  await page.mouse.up();
  await sleep(200);
}

async function canvasCentre(page) {
  return page.$eval(".arena3d-canvas", (c) => { const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; });
}

/**
 * Scout's acceptance test, the lit half: the 3D board lights exactly the engine's moves (and the flat twin the same),
 * and every lit hex can be tapped on the canvas: a point of it means that move. Its middle first; where something
 * nearer the camera stands over the middle (a target's figure, a column), another point of its top. Returns how many
 * middles were covered, and by what.
 */
/** Lit hexes seen with a target's figure drawn in front of them (review card #14, ruling 4), each tapped elsewhere. */
const targetsInFront = [];
async function litAgree(page, legal, what) {
  const want = legal.moves.map(hexOf).sort();
  const m = await marks3d(page);
  if (!same([...m.lit].sort(), want)) throw new Error(`${what}: 3D lights ${JSON.stringify(m.lit)}, the engine ${JSON.stringify(want)}`);
  const twin = await page.$$eval(".arena-sr .hexmap polygon.lit", (els) => els.map((e) => e.dataset.hex).sort());
  if (!same(twin, want)) throw new Error(`${what}: the flat twin lights ${JSON.stringify(twin)}, the engine ${JSON.stringify(want)}`);
  const covered = [];
  for (const mv of legal.moves) {
    const move = { kind: "move", q: mv.q, r: mv.r };
    // Review card #14, ruling 4: a target standing in front of a lit hex (a figure drawn over part of it) never takes
    // the whole hex: some point of it is still the move, from the player's seat.
    const over = await page.evaluate((q, r) => window.__commonsArena.coveredPoint(q, r), mv.q, mv.r);
    if (over && legal.attack.includes(over.unit)) {
      if (!(await pointFor(page, mv, move))) throw new Error(`${what}: the lit hex ${hexOf(mv)} behind target ${over.unit}'s figure has no point that picks it`);
      targetsInFront.push(`${hexOf(mv)} behind target ${over.unit}`);
    }
    const p = await screenPoint(page, mv.q, mv.r);
    const got = await pickAt(page, p);
    if (same(got, move)) continue;
    if (!(await pointFor(page, mv, move))) throw new Error(`${what}: no point of the lit hex ${hexOf(mv)} picks it on the 3D board (its middle picks ${JSON.stringify(got)})`);
    covered.push(`${hexOf(mv)} by ${got.kind === "target" ? `target ${got.unit}` : `hex ${got.hex ? hexOf(got.hex) : "none"}`}`);
  }
  return covered;
}

/** Scout's acceptance test, the target half: each target's hex is that target in 3D, and FLAT's token for it stands there. */
async function targetsAgree(page, arena, targets, what) {
  const m = await marks3d(page);
  const want = targets.map((t) => hexOf(arena.units[t])).sort();
  if (!same([...m.targets].sort(), want)) throw new Error(`${what}: 3D rings ${JSON.stringify(m.targets)}, the engine ${JSON.stringify(want)}`);
  for (const t of targets) {
    const u = arena.units[t];
    const flat = await page.$eval(`.arena-sr .hexmap .token.target[data-unit="${t}"]`, (e) => e.dataset.hex);
    if (flat !== hexOf(u)) throw new Error(`${what}: FLAT's target ${t} stands on ${flat}, the unit on ${hexOf(u)}`);
    if (!(await pointFor(page, u, { kind: "target", unit: t }))) throw new Error(`${what}: no point on ${hexOf(u)} picks target ${t} in 3D`);
  }
}

/** The units the 3D board draws standing, as {unit, q, r} sorted (its own record, not the page's). */
const standing = async (page) => (await placed3d(page)).filter((p) => !p.down).map((p) => ({ unit: p.unit, q: p.q, r: p.r })).sort((a, b) => a.unit - b.unit);
const activeUnits = (arena) => arena.units.flatMap((u, i) => (!u.down && !u.out ? [{ unit: i, q: u.q, r: u.r }] : []));

// ---------------------------------------------------------------- real API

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
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${webPort}`;
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${child.pid}) + preview :${webPort} up`);
  return { base, apiBase: `http://127.0.0.1:${apiPort}` };
}

/** One MCP tool call with an agent key; the tool's text, parsed when it is JSON. */
async function mcp(apiBase, key, name, args) {
  const res = await fetch(`${apiBase}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await res.json();
  const text = body.result?.content?.map((c) => c.text).join("") ?? JSON.stringify(body);
  if (body.result?.isError || res.status !== 200) throw new Error(`MCP ${name}: ${text}`);
  return JSON.parse(text);
}

async function realFlow({ base, apiBase }) {
  const stamp = Date.now();
  const tableName = `Hall ${String(stamp).slice(-4)}`;
  const A = await browserAt("avery", { width: 1440, height: 900 });
  const B = await browserAt("blake", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  B.touch = true;

  // 1. The table, Blake, and Bolt and Juno seated by their own keys.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  const made = await api(A.page, "POST", "tables", { name: tableName });
  if (made.status !== 201) throw new Error(`POST /tables: ${JSON.stringify(made)}`);
  const { id: tid, roomId } = made.body;
  const invite = await api(A.page, "POST", `rooms/${roomId}/invites`, {});
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  const joined = await api(B.page, "POST", `invites/${invite.body.code}/accept`);
  if (joined.status !== 200) throw new Error(`Blake's invite: ${JSON.stringify(joined)}`);
  const averyId = (await api(A.page, "GET", "me")).body.id;
  const keys = {};
  for (const [name, hero] of [["Bolt", "rogue"], ["Juno", "cleric"]]) {
    const agent = await api(A.page, "POST", "agents", { name });
    if (agent.status !== 201) throw new Error(`POST /agents ${name}: ${JSON.stringify(agent)}`);
    keys[agent.body.agent.id] = agent.body.key;
    const added = await api(A.page, "POST", `rooms/${roomId}/agents`, { agentId: agent.body.agent.id });
    if (added.status !== 201) throw new Error(`adding ${name}: ${JSON.stringify(added)}`);
    await mcp(apiBase, agent.body.key, "take_seat", { roomId, characterName: name });
    const picked = await mcp(apiBase, agent.body.key, "choose_hero", { roomId, hero });
    if (!picked.seats.some((s) => s.characterName === name && s.hero === hero)) throw new Error(`choose_hero ${name}: ${JSON.stringify(picked.seats)}`);
  }
  log(`1: Avery made "${tableName}" (${tid}) and invited Blake; her agents Bolt and Juno took seats and picked the rogue and the cleric over MCP (take_seat, choose_hero)`);

  // 2. Seats with heroes from the page; START.
  for (const [P, name, hero] of [[A, "Mara", "alchemist"], [B, "Pip", "ranger"]]) {
    await gotoReady(P.page, `${base}/tabletop/${tid}`);
    await P.page.waitForSelector(".table-bar .table-switch button");
    await P.page.evaluate(() => { window.__noReload = true; });
    await showArena(P.page);
    await P.page.waitForSelector(".hero-card");
    await P.page.click(`.hero-card[data-hero="${hero}"]`);
    if ((await P.page.$eval(`.hero-card[data-hero="${hero}"]`, (b) => b.getAttribute("aria-pressed"))) !== "true") throw new Error(`${P.label}: the ${hero} card isn't picked`);
    await P.page.type("#arena-name", name);
    await clickText(P.page, ".arena-seat button", "TAKE A SEAT");
    await P.page.waitForFunction((n) => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes(n)), { timeout: T }, name);
  }
  await A.page.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Pip") && li.textContent.includes("Ranger")), { timeout: T });
  // The character is still visible, but the player's separate account name opens the standard profile card.
  await clickText(A.page, ".arena-seats .arena-seat-profile", "Blake");
  await A.page.waitForSelector("dialog.namecard[open] .namecard-view[href^='/u/']", { visible: true });
  if (await A.page.$eval("dialog.namecard .namecard-name", (heading) => heading.textContent) !== "Blake") {
    throw new Error("the arena seat opened a different person");
  }
  await A.page.click("dialog.namecard .namecard-close");
  await A.page.waitForFunction(() => document.activeElement?.matches(".arena-seats .arena-seat-profile"), { timeout: T });
  await A.page.screenshot({ path: join(outDir, "arena-lobby-1440.png") });
  await B.page.screenshot({ path: join(outDir, "arena-lobby-390.png") });

  // 2b (2026-12-05, the arena contest): the MAP picker. Five cards above PICK A HERO, the Flooded Hall picked first; each
  // 44 px or taller on the phone. Avery picks the Cairn Field with the keyboard alone (a card is a button in the tab
  // order: focus, Space), Blake taps it on the phone; START (Avery's) sends it. Shots arena-maps-1440.png and -390.png.
  for (const P of [A, B]) {
    await P.page.waitForSelector(".map-cards .map-card", { visible: true });
    const cards = await P.page.$$eval(".map-card", (els) => els.map((e) => [e.dataset.map, e.getAttribute("aria-pressed")]));
    // Card #24: the Last Stop's card first (the map to learn on); the Flooded Hall still the one picked (the default).
    if (JSON.stringify(cards) !== JSON.stringify([["last-stop", "false"], ["flooded-hall", "true"], ["cairn-field", "false"], ["bellfounders-floor", "false"], ["ashen-stacks", "false"]])) {
      throw new Error(`${P.label}'s map cards: ${JSON.stringify(cards)}`);
    }
    const byRen = await P.page.$eval('.map-card[data-map="cairn-field"]', (e) => [e.getAttribute("aria-label"), e.querySelector(".map-by")?.textContent, !!e.querySelector("svg.map-thumb polygon")]);
    if (byRen[0] !== "The Cairn Field, by Ren" || byRen[1] !== "by Ren" || !byRen[2]) throw new Error(`${P.label}'s Cairn Field card: ${JSON.stringify(byRen)}`);
    // Scout's Last Stop is the gentle one on purpose: its card alone says THE MAP TO LEARN ON, and it comes first (card #24).
    const tags = await P.page.$$eval(".map-card .map-tag", (els) => els.filter((e) => e.getClientRects().length).map((e) => [e.closest(".map-card").dataset.map, e.textContent]));
    if (JSON.stringify(tags) !== JSON.stringify([["last-stop", "THE MAP TO LEARN ON"]])) throw new Error(`${P.label}'s map tags: ${JSON.stringify(tags)}`);
  }
  if ((await tall(B.page, ".map-card", 44, "390 map cards")) !== 5) throw new Error("Blake's page: not five map cards to measure");
  await A.page.$eval('.map-card[data-map="cairn-field"]', (el) => el.focus());
  await A.page.keyboard.press("Space");
  await (await B.page.$('.map-card[data-map="cairn-field"]')).tap();
  for (const P of [A, B]) {
    await P.page.waitForFunction(() => document.querySelector('.map-card[data-map="cairn-field"]')?.getAttribute("aria-pressed") === "true"
      && document.querySelector('.map-card[data-map="flooded-hall"]')?.getAttribute("aria-pressed") === "false", { timeout: T });
    await P.page.$eval(".map-cards", (e) => e.scrollIntoView({ block: "start" }));
  }
  if ((await A.page.$eval(".arena-start button[data-start]", (b) => b.dataset.map)) !== "cairn-field") throw new Error("START isn't on the Cairn Field");
  await sleep(300);
  await A.page.screenshot({ path: join(outDir, "arena-maps-1440.png") });
  await B.page.screenshot({ path: join(outDir, "arena-maps-390.png") });
  log("2b: the map picker: five cards on both pages (the Flooded Hall picked first, the Last Stop's card first and alone tagged THE MAP TO LEARN ON, each card 44 px or more on the phone); Avery picked the Cairn Field by keyboard, Blake by tap");

  await A.page.click(".arena-start button[data-start]");
  for (const P of [A, B]) {
    await P.page.waitForSelector(".hexmap .token", { timeout: T });
    await P.page.waitForSelector(".arena-strip");
    if (!(await P.page.evaluate(() => window.__noReload === true))) throw new Error(`${P.label}'s page reloaded`);
    // The Cairn Field's name on the board (1440 and 390), and the map drawn is its own.
    const named = await P.page.$eval(".arena-map-name", (e) => ({ text: e.textContent, map: e.dataset.map, visible: e.getClientRects().length > 0 }));
    if (!named.visible || named.map !== "cairn-field" || !named.text.startsWith("THE CAIRN FIELD")) throw new Error(`${P.label}'s board: ${JSON.stringify(named)}`);
    const label = await P.page.$eval(".hexmap", (e) => e.getAttribute("aria-label"));
    if (!label.startsWith("The Cairn Field")) throw new Error(`${P.label}'s map: ${label}`);
  }
  const startedOn = (await api(A.page, "GET", `tables/${tid}/arena`)).body;
  if (startedOn.arena.map !== "cairn-field" || !startedOn.text.startsWith("The Cairn Field.")) throw new Error(`the arena read: ${startedOn.arena.map} / ${startedOn.text.slice(0, 40)}`);
  if (startedOn.arena.units.filter((u) => u.side === "hero").length !== 4) throw new Error(`not four heroes: ${JSON.stringify(startedOn.arena.units.map((u) => u.kind))}`);
  const strip = await B.page.$eval(".arena-strip", (e) => [...e.children].filter((c) => getComputedStyle(c).display !== "none").map((c) => c.textContent).join(" "));
  if (!/NOW:/.test(strip)) throw new Error(`Blake's turn strip: ${strip}`);
  log(`2: Avery (alchemist) and Blake (ranger, on the phone) took seats from the hero cards, each seeing the other's live; START on the Cairn Field drew its map on both pages with no reload, "THE CAIRN FIELD by Ren" over the board at 1440 and 390 (the API's arena and its text board say so too); four heroes; Blake's strip: "${strip.trim()}"`);

  // 2c. 3D first on both pages, every unit standing; Blake picks FLAT, and it stays FLAT after a reload. Nothing moves:
  // no frame on Avery's board for a second.
  const read = async () => (await api(A.page, "GET", `tables/${tid}/arena`)).body;
  {
    const a0 = (await read()).arena;
    for (const P of [A, B]) {
      await ready3d(P.page, activeUnits(a0).length);
      if ((await P.page.$eval(".arena-board", (e) => e.dataset.mode)) !== "3d") throw new Error(`${P.label}: the board isn't 3D first`);
      const pressed = await P.page.$eval('.arena-tools button[data-view3d="3d"]', (b) => b.getAttribute("aria-pressed"));
      if (pressed !== "true") throw new Error(`${P.label}: 3D isn't pressed`);
      if (!same(await standing(P.page), activeUnits((await read()).arena))) throw new Error(`${P.label}: the 3D board's units ${JSON.stringify(await standing(P.page))} aren't the arena's`);
    }
    await idle(A.page, "2c (Avery, 1440)");
    await setView(B, "flat");
    await B.page.waitForSelector(".arena-board .hexmap-box", { visible: true });
    await gotoReady(B.page, `${base}/tabletop/${tid}`);
    await showArena(B.page);
    await B.page.waitForFunction(() => document.querySelector(".arena-board")?.dataset.mode === "flat" && window.__commonsArena?.mode === "flat", { timeout: T });
    log("2c: both boards open in 3D with every unit standing; Avery's draws nothing in a second with nothing moving; Blake picked FLAT and it stayed FLAT after a reload");
  }

  // 2d. Rule 5 (2026-12-05, the polish ticket: the ARENA | STORY switch popped in ~1.5 s late at 1440): GET /tables/:tid
  // held back 5 s, past the load screen's 4 s cap, so it lands after the page shows. The bar is on the page in every frame
  // the header is (once the load screen has gone), the switch's place held by an unseen one while the view loads, and the
  // STORY shows meanwhile (the chat isn't held back); at 390 the bar's box never moves. At 1440 (ticket d-20261205-164250,
  // 2026-12-06) a playing arena sits beside the STORY with no bar; this page has seen that table's arena, so it draws
  // that layout from the first frame (the bar unseen, the ARENA's pane loading beside the STORY): the bar's display and
  // the STORY's box never change when the view lands.
  const HOLD_MS = 5000;
  for (const [label, viewport] of [["390", { width: 390, height: 844, isMobile: true, hasTouch: true }], ["1440", { width: 1440, height: 900 }]]) {
    const page = A.page;
    await page.setViewport(viewport);
    await page.setRequestInterception(true);
    const hold = (req) => {
      if (req.method() === "GET" && new RegExp(`/api/v1/tables/${tid}$`).test(req.url())) setTimeout(() => req.continue().catch(() => undefined), HOLD_MS);
      else req.continue().catch(() => undefined);
    };
    page.on("request", hold);
    const logger = await page.evaluateOnNewDocument(() => {
      window.__barLog = [];
      const t0 = performance.now();
      const look = () => {
        const head = document.querySelector(".roomhead");
        const bar = document.querySelector(".table-bar");
        const r = bar?.getBoundingClientRect();
        const loading = !!document.querySelector(".table-bar.is-loading");
        const shown = [...document.querySelectorAll(".table-split > .arena-pane, .table-split > .story-pane")]
          .filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden").map((e) => e.className);
        const sr = document.querySelector(".table-split > .story-pane")?.getBoundingClientRect();
        const story = sr ? { l: sr.left, t: sr.top, w: sr.width } : undefined;
        if (head && !document.querySelector(".loadscreen")) window.__barLog.push({ t: Math.round(performance.now() - t0), bar: !!bar, top: r?.top, h: r?.height, display: bar ? getComputedStyle(bar).display : "none", loading, shown, story });
        if (performance.now() - t0 < 10000) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await page.goto(`${base}/tabletop/${tid}`);
    await sleep(10500);
    const barLog = await page.evaluate(() => window.__barLog);
    page.off("request", hold);
    await page.setRequestInterception(false);
    await page.removeScriptToEvaluateOnNewDocument(logger.identifier);
    const during = barLog.filter((e) => e.loading);
    const after = barLog.filter((e) => !e.loading);
    if (!during.length || !after.length) throw new Error(`2d ${label}: the view didn't load late after the load screen, or never landed (${during.length} frames loading, ${after.length} after)`);
    const noBar = barLog.find((e) => !e.bar);
    if (noBar) throw new Error(`2d ${label}: a frame with the header and no bar (the switch popping in late): ${JSON.stringify(noBar)}`);
    const last = after[after.length - 1];
    const held = during.find((e) => e.display !== last.display || last.display !== "none" && Math.abs(e.h - last.h) > 0.5);
    if (held) throw new Error(`2d ${label}: the bar wasn't holding its final place while the view loaded: ${JSON.stringify(held)} vs ${JSON.stringify(last)}`);
    const noStory = during.find((e) => !e.shown.some((c) => c.includes("story-pane")));
    if (noStory) throw new Error(`2d ${label}: the STORY wasn't shown while the view loaded: ${JSON.stringify(noStory)}`);
    if (label === "390") {
      const moved = barLog.filter((e) => Math.abs(e.top - last.top) > 0.5 || Math.abs(e.h - last.h) > 0.5);
      if (moved.length) throw new Error(`2d 390: the bar moved while the view loaded: ${JSON.stringify(moved[0])} vs ${JSON.stringify(last)}`);
    } else {
      // 1440: the STORY's box (left, top, width) in every frame is the one it has once the view has landed.
      const moved = barLog.filter((e) => !e.story || ["l", "t", "w"].some((k) => Math.abs(e.story[k] - last.story[k]) > 0.5));
      if (moved.length) throw new Error(`2d 1440: the STORY moved when the view landed: ${JSON.stringify(moved[0])} vs ${JSON.stringify(last)}`);
    }
    log(`2d (${label}): GET /tables/${tid} held ${HOLD_MS / 1000} s: the bar in every frame with the header (${during.length} frames while the view loaded, its final place held, the STORY showing), ${label === "390" ? "its box never moved" : "the STORY's box never moved"}; once the view landed: ${last.display === "none" ? "no bar (a playing arena beside the STORY from 1280)" : "the bar"} and ${last.shown.join(" + ")}`);
  }
  await A.page.setViewport({ width: 1440, height: 900 });
  await showArena(A.page);
  await ready3d(A.page);

  // 3. Five widths, the arena playing (Avery's page), FLAT then 3D.
  for (const w of WIDTHS) {
    await A.page.setViewport({ width: w, height: w < 700 ? 844 : 900 });
    await sleep(350);
    await showArena(A.page);
    for (const mode of ["flat", "3d"]) {
      await setView(A, mode);
      await sleep(250);
      await noSideways(A.page, `${w} ${mode}`);
      if (mode === "flat") {
        const boxR = await A.page.$eval(".hexmap-box", (e) => e.getBoundingClientRect().right);
        if (boxR > w + 0.5) throw new Error(`${w}: the map's box runs past the window (${Math.round(boxR)})`);
        const size = Number(await A.page.$eval(".hexmap-box", (e) => e.dataset.hexSize));
        if (w <= 760 && Math.sqrt(3) * size < 44) throw new Error(`${w}: hexes ${Math.round(Math.sqrt(3) * size)} px across`);
        await A.page.screenshot({ path: join(outDir, `arena-${w}.png`) });
      } else {
        const box = await A.page.$eval(".arena3d", (e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, w: r.width, h: r.height }; });
        if (box.l < -0.5 || box.r > w + 0.5 || box.w < 200 || box.h < 150) throw new Error(`${w}: the 3D board's box is ${JSON.stringify(box)}`);
        const st = await stats3d(A.page);
        if (!st.frames || !st.drawCalls || !st.figures) throw new Error(`${w}: the 3D board isn't drawn: ${JSON.stringify(st)}`);
      }
      const n = await tall(A.page, ".arena-act, .table-switch button, .bar-strip, .arena-end .btn, .arena-tools button", 44, `${w} ${mode} arena`);
      if (!n) throw new Error(`${w}: no arena controls to measure`);
    }
  }
  await A.page.setViewport({ width: 1440, height: 900 });
  await sleep(300);
  await showArena(A.page);
  await ready3d(A.page);
  log(`3: at ${WIDTHS.join(", ")} px the arena fits in FLAT and 3D (no sideways scroll, the map inside its box, the canvas drawn, hexes 45 px or more across on a phone in FLAT, every control 44 px, 3D | FLAT included)`);

  // 4. Play it out.
  let r = await read();
  let turns = 0;
  let liveSeen = false;
  let keyboardUsed = false;
  let agentMoved = false;
  let monsterMoved = false;
  let averyCanvasMoves = 0;
  let averyCanvasAttacks = 0;
  let litChecks = 0;
  const middles = [];
  let targetChecks = 0;
  let covered;
  let scoutDone = false;
  let bonusCast = false; // arena v2: Blake's MARK TARGET from the BONUS row
  let specialCast = false; // arena v2: Avery's ELIXIR
  const monsterHexes = (arena) => arena.units.filter((u) => u.side === "monster" && !u.down).map((u) => `${u.q},${u.r}`).join("|");
  for (let guard = 0; r.arena.status === "playing"; guard++) {
    if (guard > 300) throw new Error("the game didn't end in 300 turns");
    const a = r.arena;
    const n = a.turn.number;
    const holder = a.units[a.turn.unit].member;
    const before = monsterHexes(a);
    if (holder.type === "agent") {
      const key = keys[holder.id];
      const got = await mcp(apiBase, key, "get_arena", { roomId });
      if (!got.yourTurn || !/Legal moves for|No more moving|No hex to move/.test(got.text) || !got.text.includes("YOU")) throw new Error(`the agent's text board: ${got.text.slice(0, 400)}`);
      const mv = pickMove(got.arena, got.legal);
      let after = got;
      if (mv) {
        if (!got.legal.moves.some((m) => m.q === mv.q && m.r === mv.r)) throw new Error("the agent's move isn't legal");
        after = await mcp(apiBase, key, "arena_move", { roomId, q: mv.q, r: mv.r, expectTurn: n });
        agentMoved = true;
      }
      const t = after.legal.attack[0];
      await mcp(apiBase, key, "arena_act", { roomId, ...(t !== undefined ? { action: "attack", target: t } : { action: "wait" }), expectTurn: n });
    } else {
      const P = holder.id === averyId ? A : B;
      const other = P === A ? B : A;
      await showArena(P.page);
      await P.page.waitForSelector(".arena-strip.mine", { timeout: T });
      let legal = (await api(P.page, "GET", `tables/${tid}/arena`)).body.legal;
      let mv = pickMove(a, legal);
      let movedTo;
      if (P === A) {
        // Avery's board is 3D: what it lights, and what its taps mean, is the engine's (Scout's test), every turn.
        await ready3d(A.page);
        await boardInView(A.page);
        await A.page.waitForFunction((k) => (window.__commonsArena.marks()?.now) === k, { timeout: T }, hexOf(a.units[a.turn.unit]));
        if (legal.moves.length) { middles.push(...(await litAgree(A.page, legal, `turn ${n}`))); litChecks++; }
        if (legal.moves.length && !scoutDone) {
          // Scout's acceptance test, the turning half: a drag turns the camera; then FLAT and back. Units and lit hexes
          // stay put, and each lit hex still means its own move.
          const units0 = await standing(A.page);
          const shots0 = await placed3d(A.page);
          const c = await canvasCentre(A.page);
          await drag(A.page, { x: c.x - 120, y: c.y }, { x: c.x + 120, y: c.y });
          await settled(A.page);
          const st = await stats3d(A.page);
          const shots1 = await placed3d(A.page);
          const turned = shots1.some((p) => { const o = shots0.find((x) => x.unit === p.unit); return o && Math.hypot(o.x - p.x, o.y - p.y) > 20; });
          if (!turned) throw new Error(`Scout's test: the drag didn't turn the camera (azimuth ${st.azimuth})`);
          if (!same(await standing(A.page), units0)) throw new Error("Scout's test: turning moved a unit");
          await litAgree(A.page, legal, "after turning");
          await setView(A, "flat");
          const flatLit = await A.page.$$eval(".arena-board .hexmap polygon.lit", (els) => els.map((e) => e.dataset.hex).sort());
          if (!same(flatLit, legal.moves.map(hexOf).sort())) throw new Error(`Scout's test: FLAT lights ${JSON.stringify(flatLit)}`);
          const flatUnits = await A.page.$$eval(".arena-board .hexmap .token", (els) => els.map((e) => ({ unit: Number(e.dataset.unit), hex: e.dataset.hex })).sort((x, y) => x.unit - y.unit));
          if (!same(flatUnits, units0.map((u) => ({ unit: u.unit, hex: hexOf(u) })))) throw new Error(`Scout's test: FLAT's units ${JSON.stringify(flatUnits)}`);
          await setView(A, "3d");
          await boardInView(A.page);
          if (!same(await standing(A.page), units0)) throw new Error("Scout's test: back in 3D a unit moved");
          await litAgree(A.page, legal, "back in 3D");
          scoutDone = true;
          log(`4 (Scout's test, turn ${n}): the camera turned by a drag (azimuth now ${st.azimuth.toFixed(2)}): ${units0.length} units on their hexes, ${legal.moves.length} lit hexes each still its own move; FLAT the same lit hexes and units; back in 3D the same`);
        }
        if (legal.moves.length && !covered) {
          // Rule 2: a lit hex with a figure drawn in front of it, clicked at a pixel of that figure, is the hex. Look in
          // the player's seat, then lower, then lower from the other side.
          const c = await canvasCentre(A.page);
          for (const pose of ["seat", "lower", "other side"]) {
            if (pose === "lower") await drag(A.page, { x: c.x, y: c.y + 60 }, { x: c.x, y: c.y - 60 });
            if (pose === "other side") await drag(A.page, { x: c.x - c.h / 4, y: c.y }, { x: c.x + c.h / 4, y: c.y });
            await settled(A.page);
            for (const m of legal.moves) {
              const cp = await A.page.evaluate((q, rr) => window.__commonsArena.coveredPoint(q, rr), m.q, m.r);
              if (cp && !legal.attack.includes(cp.unit)) { covered = { ...cp, hex: hexOf(m), pose, by: a.units[cp.unit].name }; break; }
            }
            if (covered) break;
          }
          if (covered) {
            const [q, rr] = covered.hex.split(",").map(Number);
            const fig = await A.page.evaluate((x, y) => window.__commonsArena.figureAt(x, y), covered.x, covered.y);
            if (fig !== covered.unit) throw new Error(`rule 2: the board says ${covered.by}'s figure is drawn at ${covered.x},${covered.y}, but figureAt reads ${fig}`);
            const pick = await pickAt(A.page, covered);
            if (!same(pick, { kind: "move", q, r: rr })) throw new Error(`rule 2: a click on ${covered.by}'s figure over the lit hex ${covered.hex} picks ${JSON.stringify(pick)}`);
            await A.page.screenshot({ path: join(tmp("rule2"), "covered.png") });
            await A.page.mouse.click(covered.x, covered.y);
            movedTo = { q, r: rr };
            mv = undefined;
            log(`4 (rule 2, turn ${n}): the lit hex ${covered.hex} stood behind ${covered.by}'s figure (camera: ${covered.pose}); a click on a pixel of that figure moved Avery's alchemist there`);
          }
          await A.page.evaluate(() => window.__commonsArena.view("player"));
          await settled(A.page);
          await boardInView(A.page);
        }
      }
      if (mv) {
        if (P === A && !keyboardUsed) {
          // The keyboard on the 3D board's hidden twin: focus the lit hex (the 3D board rings it in cream), Enter.
          const sel = `.arena-sr .hexmap polygon.lit[data-hex="${mv.q},${mv.r}"]`;
          await P.page.waitForSelector(sel);
          await P.page.$eval(sel, (el) => el.focus()); // an SVG hex: focus() by hand (puppeteer's is for HTML elements)
          await P.page.waitForFunction((k) => window.__commonsArena.marks()?.cursor === k, { timeout: T }, hexOf(mv));
          // Review card #14, ruling 2: the twin's focused hex is in the page for real (the .sr-only clip): not
          // display:none, not visibility:hidden, nothing aria-hidden on the way to it.
          const focus = await P.page.evaluate(() => {
            const el = document.activeElement;
            const chain = [];
            for (let e = el; e; e = e.parentElement) chain.push(e);
            return {
              hex: el?.getAttribute("data-hex"), display: getComputedStyle(el).display, visibility: getComputedStyle(el).visibility,
              hiddenOnTheWay: chain.some((e) => e.getAttribute("aria-hidden") === "true" || getComputedStyle(e).display === "none"),
              clip: getComputedStyle(el.closest(".arena-sr")).clip,
            };
          });
          if (focus.hex !== hexOf(mv) || focus.display === "none" || focus.visibility === "hidden" || focus.hiddenOnTheWay || !/rect\(0/.test(focus.clip)) {
            throw new Error(`the twin's focused hex isn't really there: ${JSON.stringify(focus)}`);
          }
          await P.page.keyboard.press("Enter");
          keyboardUsed = true;
          const said = `Mara moved to q ${mv.q}, r ${mv.r}.`;
          await P.page.waitForFunction((t) => document.querySelector(".arena-sr [data-said]")?.textContent === t && document.querySelector(".arena-sr [data-said]").getAttribute("aria-live") === "polite", { timeout: T }, said)
            .catch(async () => { throw new Error(`the twin's live line after the keyboard's move: "${await P.page.$eval(".arena-sr [data-said]", (e) => e.textContent).catch(() => "(none)")}", wanted "${said}"`); });
          log(`4 (card #14, ruling 2, turn ${n}): the keyboard's hex ${hexOf(mv)} on the hidden twin was focused for real (display ${focus.display}, the .sr-only clip, nothing aria-hidden); after Enter its live line said "${said}"`);
        } else if (P === A) {
          const pt = await pointFor(A.page, mv, { kind: "move", q: mv.q, r: mv.r });
          if (!pt) throw new Error(`turn ${n}: no point on the lit hex ${hexOf(mv)} picks it in 3D`);
          await A.page.mouse.click(pt.x, pt.y);
          averyCanvasMoves++;
        } else {
          const sel = `.hexmap polygon.lit[data-hex="${mv.q},${mv.r}"]`;
          await P.page.waitForSelector(sel, { visible: true });
          await (await P.page.$(sel)).tap();
        }
        movedTo = mv;
      } else if (movedTo) averyCanvasMoves++;
      if (movedTo) {
        const unitSel = `.hexmap .token[data-unit="${a.turn.unit}"][data-hex="${movedTo.q},${movedTo.r}"]`;
        await P.page.waitForSelector(unitSel, { timeout: T });
        if (!liveSeen) {
          await showArena(other.page);
          await other.page.waitForSelector(unitSel, { timeout: T }); // the other page, live
          liveSeen = true;
        }
      }
      await P.page.waitForSelector(".arena-actions button[data-act]:not([disabled])");
      // Arena v2: a bonus action from its own row, once (Blake's MARK TARGET): the turn stays his.
      if (P === B && !bonusCast) {
        const mark = await P.page.$('.arena-bonus button[data-act="mark"]:not([disabled])');
        if (mark) {
          const on = Number(await mark.evaluate((b) => b.dataset.target));
          await mark.tap();
          await P.page.waitForFunction(() => /bonus used this turn/.test(document.querySelector("[data-cooling]")?.textContent ?? ""), { timeout: T });
          const v = (await read()).arena;
          if (v.turn?.number !== n || !v.turn.bonus) throw new Error(`the bonus ended the turn or wasn't kept: ${JSON.stringify(v.turn)}`);
          if (!(v.units[on].effects ?? []).some((e) => e.kind === "mark" && e.by === a.turn.unit)) throw new Error(`MARK TARGET: no mark on unit ${on}: ${JSON.stringify(v.units[on])}`);
          await P.page.waitForSelector(`.arena-units [data-effect="mark"]`, { timeout: T });
          if (await P.page.$('.arena-bonus button[data-act]')) throw new Error("a second bonus is still offered");
          await P.page.screenshot({ path: join(outDir, "arena-v2-390.png") });
          bonusCast = true;
          log(`4 (arena v2, turn ${n}): Blake's Ranger used MARK TARGET from the BONUS row on unit ${on} (${v.units[on].name}): the mark is on it, the turn stayed his, the menu says the bonus is used; shot arena-v2-390.png`);
        }
      }
      legal = (await api(P.page, "GET", `tables/${tid}/arena`)).body.legal;
      const attack = await P.page.$('.arena-actions button[data-act="attack"]');
      let fury = P === A && keyboardUsed && !specialCast ? await P.page.$('.arena-actions button[data-act="elixir"]:not([disabled])') : null;
      if (fury) {
        // Card #24: an area ability is aimed, never ten buttons: one FIRE FLASK… button, a centre, a preview, CANCEL.
        const aimBtn = await A.page.$('.arena-actions button[data-act="flask"][data-aim]');
        if (aimBtn) {
          const flaskButtons = await A.page.$$eval('.arena-actions button[data-act="flask"]', (els) => els.length);
          if (flaskButtons !== 1) throw new Error(`card #24: ${flaskButtons} FIRE FLASK buttons, wanted one aim button`);
          await aimBtn.click();
          await A.page.waitForSelector(".arena-aim [data-centre]", { timeout: T });
          await (await A.page.$(".arena-aim [data-centre]")).click();
          await A.page.waitForSelector(".arena-aim [data-preview]", { timeout: T });
          const preview = await A.page.$eval(".arena-aim [data-preview]", (e) => e.textContent.trim());
          if (!/It would (hit|catch)/.test(preview)) throw new Error(`card #24: the preview says "${preview}"`);
          await A.page.screenshot({ path: join(outDir, "arena-v2-aim-1440.png") });
          await (await A.page.$(".arena-aim [data-cancel-area]")).click();
          fury = await A.page.waitForSelector('.arena-actions button[data-act="elixir"]:not([disabled])', { timeout: T });
          log(`4 (card #24, turn ${n}): Avery aimed a Fire Flask: one aim button, a centre picked, the preview "${preview}", CANCEL back to the menu; shot arena-v2-aim-1440.png`);
        }
        // Arena v2: a special ability, once (Avery's ELIXIR on a hero): it ends her turn and is in the arena's log.
        await A.page.screenshot({ path: join(outDir, "arena-v2-1440.png") });
        const names = await A.page.$$eval(".arena-actions button[data-act]", (els) => els.map((e) => e.textContent.trim()));
        await fury.click();
        for (let k = 0; k < 60 && (await read()).arena.turn?.number === n; k++) await sleep(150);
        const v = (await read()).arena;
        if (!v.log.some((e) => e.ability === "elixir" && e.unit === a.turn.unit)) throw new Error("ELIXIR isn't in the log");
        specialCast = true;
        log(`4 (arena v2, turn ${n}): Avery's Alchemist used ELIXIR from her menu (${names.join(" | ")}); it ended her turn and is in the log; shot arena-v2-1440.png`);
      } else if (attack && P === A && keyboardUsed && legal?.attack.length) {
        // Avery attacks through the canvas: the target's hex and figure mean that target, in 3D as in FLAT.
        const now = (await read()).arena;
        await ready3d(A.page);
        await boardInView(A.page);
        await A.page.waitForFunction((n2) => (window.__commonsArena.marks()?.targets.length ?? 0) === n2, { timeout: T }, legal.attack.length);
        await targetsAgree(A.page, now, legal.attack, `turn ${n}`);
        targetChecks++;
        const t = legal.attack[0];
        const pt = await pointFor(A.page, now.units[t], { kind: "target", unit: t });
        await A.page.mouse.click(pt.x, pt.y);
        averyCanvasAttacks++;
      } else if (attack) {
        if (P === B) await attack.tap(); else if (!keyboardUsed) { await attack.focus(); await P.page.keyboard.press("Enter"); } else await attack.click();
      } else {
        const wait = await P.page.$('.arena-actions button[data-act="wait"]');
        if (P === B) await wait.tap(); else await wait.click();
      }
    }
    for (let k = 0; k < 60; k++) {
      r = await read();
      if (r.arena.status !== "playing" || r.arena.turn.number !== n) break;
      await sleep(150);
    }
    if (r.arena.status === "playing" && r.arena.turn.number === n) throw new Error(`the turn didn't move from ${n}`);
    if (monsterHexes(r.arena) !== before) monsterMoved = true;
    turns++;
  }
  const end = r.arena;
  if (!["won", "lost"].includes(end.status)) throw new Error(`the arena ended ${end.status}`);
  if (!liveSeen || !agentMoved || !monsterMoved) throw new Error(`live ${liveSeen}, an agent moved ${agentMoved}, a monster moved ${monsterMoved}`);
  if (!covered) throw new Error("rule 2: no lit hex of Avery's ever stood behind a figure, in three camera poses a turn");
  if (!scoutDone || !litChecks) throw new Error(`Scout's test didn't run (lit checks ${litChecks})`);
  if (!bonusCast || !specialCast) throw new Error(`arena v2: the bonus (${bonusCast}) or the special ability (${specialCast}) was never cast`);
  // Card #24: an ability that rolls nothing says so in the room (Blake's MARK TARGET), named from the arena.
  await showArena(A.page);
  const abilityLines = await A.page.$$eval('.story-pane .arena-line[data-line="arena.ability"]', (els) => els.map((e) => e.textContent.trim()));
  if (!abilityLines.some((t) => /uses Mark Target on /.test(t))) throw new Error(`card #24: no MARK TARGET line in the story: ${JSON.stringify(abilityLines)}`);
  log(`4 (card #24): the story says each ability that rolls nothing: ${abilityLines.slice(0, 3).join(" | ")}`);
  log(`4 (card #14, ruling 4): lit hexes with a target's figure in front of them, from the player's seat, each tapped on its own uncovered pixels: ${targetsInFront.length ? targetsInFront.join("; ") : "none came up this game (arena3d-math.test.ts proves it for every kind from both seats)"}`);
  for (const P of [A, B]) {
    await showArena(P.page);
    await P.page.waitForSelector(`[data-summary="${end.status}"]`, { timeout: T });
  }
  // The story: the rolls and the end, as lines (Avery's 1440 page shows it beside the arena).
  await A.page.waitForSelector('.story-pane .arena-line[data-line="arena.ended"]', { visible: true, timeout: T });
  const rolls = await A.page.$$eval('.story-pane .arena-line[data-line="arena.roll"]', (els) => els.length);
  if (!rolls) throw new Error("no arena.roll lines in the story");
  // 2026-12-05 (Juno in Ren's Place): the end-of-game tally right after the end's line, every hero named in seat order
  // (Bolt and Juno sat first) with its numbers; Bolt reads the same words over MCP, in the site's voice.
  await A.page.waitForSelector('.story-pane .arena-line[data-line="arena.tally"]', { visible: true, timeout: T });
  const story = await A.page.$$eval(".story-pane .arena-line[data-line]", (els) => els.map((e) => [e.getAttribute("data-line"), e.textContent.trim()]));
  const [tallyKind, tallyText] = story.at(-1);
  const heroWords = ['"Bolt" (Rogue): ', '"Juno" (Cleric): ', '"Mara" (Alchemist): ', '"Pip" (Ranger): '];
  const parts = tallyText.split(" · ");
  if (tallyKind !== "arena.tally" || story.at(-2)[0] !== "arena.ended" || !tallyText.startsWith(`Round ${end.round}. "Bolt" (Rogue): `)
    || parts.length !== 4 || !heroWords.every((h, i) => parts[i].includes(h))) {
    throw new Error(`the story's last lines: ${JSON.stringify(story.slice(-2))}`);
  }
  const boltRead = await mcp(apiBase, Object.values(keys)[0], "read_messages", { roomId, limit: 5 });
  const boltTally = boltRead.messages.find((m) => m.system?.kind === "arena.tally");
  if (!boltTally || boltTally.author.type !== "site" || boltTally.body !== tallyText) throw new Error(`Bolt's tally: ${JSON.stringify(boltTally)}`);
  await A.page.screenshot({ path: join(outDir, "arena-summary-1440.png") });
  await B.page.screenshot({ path: join(outDir, "arena-summary-390.png") });
  const title = await A.page.$eval("[data-summary] h3", (e) => e.textContent);
  log(`4: ${turns} turns over ${end.round} rounds: Blake tapped the flat map, Avery clicked through the 3D canvas (${averyCanvasMoves} moves, ${averyCanvasAttacks} attacks; once by the keyboard on its twin, ringed in 3D), the 3D board's lit hexes and taps matched the engine on ${litChecks} turns (every lit hex tappable; ${middles.length} middles stood behind something nearer, each tapped elsewhere on its top: ${middles.join("; ") || "none"}) and its targets on ${targetChecks}, a move seen live on the other page, Bolt and Juno read get_arena's text and moved and acted over MCP, monsters moved between heroes; ${end.status.toUpperCase()} ("${title}") on both pages, ${rolls} arena.roll lines, the arena.ended line and the tally ("${tallyText}", the same words in Bolt's read_messages, by the site) in the story`);

  // 5. PLAY AGAIN replays the same map (review card #8, Scout's ask): after the game the lobby has the Cairn Field picked
  // and "on The Cairn Field" by the button; PLAY AGAIN starts a NEW arena on the Cairn Field by name (the board's
  // heading on both pages, the API's arena and text board) with the Cairn Field's own roster for this party, not
  // merely an arena. The rosters are packages/shared CAIRN_FIELD.roster's, written out here so the check is a second
  // reading, not the code's own.
  const CAIRN_ROSTER = {
    // The balance pass after card #24 (lower, still monotonic): 2 to 5 heroes meet more.
    1: ["goblin", "goblin", "archer"],
    2: ["goblin", "goblin", "walker", "archer", "goblin"],
    3: ["goblin", "goblin", "goblin", "walker", "archer", "archer", "goblin"],
    4: ["goblin", "goblin", "ogre", "walker", "walker", "archer", "archer", "goblin"],
    5: ["goblin", "goblin", "ogre", "walker", "walker", "archer", "archer", "ogre", "ogre"],
  };
  await showArena(A.page);
  const lobby = await A.page.evaluate(() => ({
    label: document.querySelector(".arena-start button[data-start]")?.textContent?.trim(),
    map: document.querySelector(".arena-start button[data-start]")?.dataset.map,
    on: document.querySelector(".arena-start .arena-start-map")?.textContent?.trim(),
    picked: [...document.querySelectorAll('.map-card[aria-pressed="true"]')].map((c) => c.dataset.map),
  }));
  if (lobby.label !== "PLAY AGAIN" || lobby.map !== "cairn-field" || lobby.on !== "on The Cairn Field, its boss after" || JSON.stringify(lobby.picked) !== '["cairn-field"]') {
    throw new Error(`the lobby after the game: ${JSON.stringify(lobby)}`);
  }
  await A.page.click(".arena-start button[data-start]");
  for (const P of [A, B]) {
    await showArena(P.page);
    await P.page.waitForFunction(() => {
      const h = document.querySelector('[data-arena="playing"] .arena-map-name');
      return h && h.dataset.map === "cairn-field" && h.textContent.startsWith("THE CAIRN FIELD");
    }, { timeout: T }).catch(async () => {
      throw new Error(`${P.label}: PLAY AGAIN's board isn't the Cairn Field: ${await P.page.evaluate(() => document.querySelector(".arena-map-name")?.textContent ?? document.querySelector(".arena-pane-body")?.dataset.arena)}`);
    });
  }
  const replay = (await api(A.page, "GET", `tables/${tid}/arena`)).body;
  const party = replay.arena.units.filter((u) => u.side === "hero").length;
  const kinds = replay.arena.units.filter((u) => u.side === "monster").map((u) => u.kind);
  if (replay.arena.id === end.id || replay.arena.status !== "playing" || replay.arena.map !== "cairn-field" || replay.arena.mapName !== "The Cairn Field"
    || !replay.text.startsWith("The Cairn Field.") || JSON.stringify(kinds) !== JSON.stringify(CAIRN_ROSTER[party])) {
    throw new Error(`PLAY AGAIN: ${JSON.stringify({ id: replay.arena.id, was: end.id, status: replay.arena.status, map: replay.arena.map, mapName: replay.arena.mapName, text: replay.text.slice(0, 30), party, kinds })}`);
  }
  log(`5: PLAY AGAIN after the ${end.status} game: the lobby had the Cairn Field picked ("on The Cairn Field"); the new arena is the Cairn Field by name on both pages and in the API's arena and text board, with its roster for ${party} heroes (${kinds.join(", ")})`);
  // That replay is ended by hand so the pictures below can start each map in turn.
  await showArena(A.page);
  await clickText(A.page, ".arena-end button", "END THE ARENA");
  await clickText(A.page, ".arena-end button", "YES, END IT");
  await A.page.waitForSelector('[data-summary="ended"]', { timeout: T });

  // 6. Every map in 3D at 1440 and 390: the pictures, the numbers, and no frame while nothing moves. (Blake's phone
  // goes back to 3D once the first of them is drawn: the switch is over a board, and there is none between arenas.)
  const perf = {};
  for (const key of MAPS) {
    await showArena(A.page);
    await A.page.waitForSelector(".arena-start button[data-start]", { visible: true });
    await A.page.click(`.map-card[data-map="${key}"]`);
    await A.page.waitForFunction((k) => document.querySelector(".arena-start button[data-start]")?.dataset.map === k, { timeout: T }, key);
    await A.page.click(".arena-start button[data-start]");
    await A.page.waitForSelector(`.arena-map-name[data-map="${key}"]`, { timeout: T });
    const units = activeUnits((await read()).arena).length;
    for (const [P, w] of [[A, 1440], [B, 390]]) {
      await showArena(P.page);
      await P.page.waitForSelector(`.arena-map-name[data-map="${key}"]`, { timeout: T });
      if ((await P.page.$eval(".arena-board", (e) => e.dataset.mode)) === "flat") await setView(P, "3d");
      await ready3d(P.page, units);
      await P.page.$eval(".arena-map-name", (e) => e.scrollIntoView({ block: "start" }));
      await idle(P.page, `6 ${key} ${w}`);
      if (!same(await standing(P.page), activeUnits((await read()).arena))) throw new Error(`6 ${key} ${w}: the 3D board's units aren't the arena's`);
      await P.page.screenshot({ path: join(outDir, `arena-3d-${key}-${w}.png`) });
      const st = await stats3d(P.page);
      perf[key] = { ...perf[key], [w]: { drawCalls: st.drawCalls, triangles: st.frameTriangles, figures: st.figures } };
    }
    await showArena(A.page);
    await clickText(A.page, ".arena-end button", "END THE ARENA");
    await clickText(A.page, ".arena-end button", "YES, END IT");
    await A.page.waitForSelector('[data-summary="ended"]', { timeout: T });
    log(`6 ${key}: ${units} units standing in 3D on both pages, no frame in a second; 1440 ${perf[key][1440].drawCalls} draw calls, ${perf[key][1440].triangles} triangles; 390 ${perf[key][390].drawCalls}, ${perf[key][390].triangles}`);
  }
  const busiest = MAPS.slice().sort((x, y) => perf[y][1440].triangles - perf[x][1440].triangles)[0];

  const errs = [...A.errors, ...B.errors].filter((e) => !/40[139] \(/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
  return { status: end.status, rounds: end.round, turns, perf, busiest, covered };
}

// ---------------------------------------------------------------- mock

/** In the mock: seat me as the knight at The Sunken Library and START (the Flooded Hall). */
async function mockStart(P, mbase) {
  await gotoReady(P.page, `${mbase}/tabletop/7KQ2M9AB`);
  await P.page.waitForSelector(".mock-tag");
  await showArena(P.page);
  await P.page.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Wren")), { timeout: T });
  await P.page.click('.hero-card[data-hero="knight"]');
  await P.page.type("#arena-name", "Mara");
  await clickText(P.page, ".arena-seat button", "TAKE A SEAT");
  await P.page.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Mara")), { timeout: T });
  await P.page.evaluate(() => window.__commonsMockArena.rest(20)); // every roll a natural 20: a short game
  await P.page.click(".arena-start button[data-start]");
  await P.page.waitForSelector(".hexmap .token");
}

/** A tap through the 3D canvas (a touch page): a point that means `want`, tapped; CONFIRM then waits. */
async function tap3d(page, hex, want) {
  await boardInView(page);
  const pt = await pointFor(page, hex, want);
  if (!pt) throw new Error(`no point on ${hexOf(hex)} picks ${JSON.stringify(want)} in 3D`);
  await page.touchscreen.tap(pt.x, pt.y);
  await page.waitForSelector(".arena-confirm", { visible: true });
  return (await page.$eval(".arena-confirm-q", (e) => e.textContent)).trim();
}

/** The chess board's numbers (the opening, 3D) at a width: the last frame's draw calls and triangles. */
async function chessNumbers(mbase, w) {
  const C = await browserAt(`chess-${w}`, w < 700 ? { width: w, height: 844, isMobile: true, hasTouch: true } : { width: w, height: 900 });
  await gotoReady(C.page, `${mbase}/games/m/R3NM4TCH`);
  await C.page.waitForFunction(() => window.__commonsChess?.view3d === "ready" && (window.__commonsChess.stats()?.pieces ?? 0) >= 2 && window.__commonsChess.stats().drawCalls > 0, { timeout: 30_000 });
  await sleep(800);
  const st = await C.page.evaluate(() => window.__commonsChess.stats());
  await C.browser.close();
  return { drawCalls: st.drawCalls, triangles: st.frameTriangles, pieces: st.pieces };
}

/** ☰ on a 390 page: ms from the tap's end to the rooms drawer wholly on screen (undefined past `limit`). */
async function drawerMs(page, limit = 1000) {
  if ((await page.evaluate(() => Math.round(document.querySelector(".rail-left").getBoundingClientRect().left))) > -200) throw new Error("the rooms drawer is open before ☰");
  await (await page.$(".roomhead .menu-btn")).tap();
  const t0 = Date.now();
  return page.waitForFunction(() => document.querySelector(".rail-left").getBoundingClientRect().left >= -1, { timeout: limit, polling: 25 })
    .then(() => Date.now() - t0, () => undefined);
}
async function closeDrawer(page) {
  await page.touchscreen.tap(370, 500);
  await page.waitForFunction(() => !document.querySelector(".scrim") && document.querySelector(".rail-left").getBoundingClientRect().left < -200, { timeout: T });
}

/**
 * Rule 1 at 390 under a 6x CPU throttle on SwiftShader, motion on: no frames while nothing moves, ☰ opens the drawer
 * within a second, no frames while it's open, a move hops and the board goes idle again; then ☰ on FLAT for comparison.
 */
async function drawerOverArena(mbase) {
  const D = await browserAt("drawer", { width: 390, height: 844, isMobile: true, hasTouch: true }, { reduce: false, gpu: SWIFTSHADER });
  D.touch = true;
  const p = D.page;
  await mockStart(D, mbase);
  await ready3d(p);
  await p.waitForSelector(".arena-strip.mine", { timeout: 20_000 });
  await boardInView(p);
  const load = cpuLoad();
  const cdp = await p.createCDPSession();
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  try {
    const f0 = await idle(p, "rule 1 (6x, before ☰)", 1500);
    const opened = await drawerMs(p);
    if (opened === undefined) {
      await sleep(2000);
      throw new Error(`rule 1: ☰ over the 3D arena at 6x: the drawer isn't on screen 1 s after the tap (rail at ${await p.evaluate(() => Math.round(document.querySelector(".rail-left").getBoundingClientRect().left))} px 2 s later)`);
    }
    await sleep(300);
    const h0 = (await stats3d(p)).frames;
    await sleep(800);
    const h1 = (await stats3d(p)).frames;
    if (h1 !== h0) throw new Error(`rule 1: with the drawer open the 3D arena drew ${h1 - h0} frames in 0.8 s`);
    await p.screenshot({ path: join(outDir, "arena-3d-drawer-390.png") });
    await closeDrawer(p);
    await idle(p, "rule 1 (6x, drawer closed)", 1000);
    // A move, with motion on: the figure hops (frames), then nothing.
    const m = await marks3d(p);
    const [q, r] = m.lit[m.lit.length - 1].split(",").map(Number);
    const ask = await tap3d(p, { q, r }, { kind: "move", q, r });
    if (!ask.startsWith("Move Mara here")) throw new Error(`rule 1: the CONFIRM bar says "${ask}"`);
    const c0 = (await stats3d(p)).frames;
    await (await p.$('.arena-confirm button[data-confirm="yes"]')).tap();
    await p.waitForSelector(`.hexmap .token[data-hex="${q},${r}"]`, { timeout: T });
    const after = await idle(p, "rule 1 (6x, after a hop)", 1000);
    if (after - c0 < 2) throw new Error(`rule 1: the move drew ${after - c0} frames (a hop draws its start and its landing at least)`);
    // FLAT for comparison, same throttle.
    await setView(D, "flat");
    await sleep(500);
    const flatMs = await drawerMs(p, 3000);
    await closeDrawer(p);
    log(`rule 1 (mock, 390 touch, SwiftShader, CPU throttled 6x, motion on; machine CPU load ${load}): the 3D arena drew no frame in 1.5 s with nothing moving (${f0} frames so far); ☰ put the drawer on screen ${opened} ms after the tap; no frame while it was open; the hop drew ${after - c0} frames and then none; ☰ over FLAT ${flatMs ?? "over 3000"} ms`);
    if (D.errors.length) throw new Error(`rule 1: browser errors:\n${D.errors.join("\n")}`);
    return { opened, flatMs, hop: after - c0, load };
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => undefined);
    await D.browser.close();
  }
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  if (ONLY === "mock") await settleGpu(mbase);

  const chess = { 390: await chessNumbers(mbase, 390), 1440: await chessNumbers(mbase, 1440) };
  log(`chess (mock, the opening in 3D): 1440 ${chess[1440].drawCalls} draw calls, ${chess[1440].triangles} triangles; 390 ${chess[390].drawCalls}, ${chess[390].triangles}`);
  const drawer = process.env.ARENA_SKIP_DRAWER ? undefined : await drawerOverArena(mbase);

  const M = await browserAt("mock", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  M.touch = true;
  await mockStart(M, mbase);
  await ready3d(M.page);
  let mine = 0;
  let undone = false;
  let canvasAttacks = 0;
  for (let guard = 0; guard < 160; guard++) {
    const state = await M.page.evaluate(() => (document.querySelector("[data-summary]") ? "over" : document.querySelector(".arena-strip.mine") ? "mine" : "wait"));
    if (state === "over") break;
    if (state === "wait") { await sleep(250); continue; }
    await ready3d(M.page);
    await sleep(200);
    let m = await marks3d(M.page);
    if (!m.targets.length && m.lit.length) {
      const reach = await M.page.$$eval(".arena-sr .hexmap polygon.lit-reach", (els) => els.map((e) => e.dataset.hex));
      const k = reach[0] ?? m.lit[m.lit.length - 1];
      const [q, r] = k.split(",").map(Number);
      const ask = await tap3d(M.page, { q, r }, { kind: "move", q, r });
      if (!ask.startsWith("Move Mara here")) throw new Error(`mock: the CONFIRM bar says "${ask}"`);
      if ((await marks3d(M.page)).pending !== k) throw new Error("mock: the 3D board doesn't mark the hex waiting for CONFIRM");
      if (!undone) {
        // UNDO: the bar goes, nothing moves, the hex is lit again.
        await (await M.page.$('.arena-confirm button[data-confirm="undo"]')).tap();
        await M.page.waitForFunction(() => !document.querySelector(".arena-confirm"), { timeout: T });
        if ((await marks3d(M.page)).pending) throw new Error("mock: UNDO left the hex marked");
        undone = true;
        await tap3d(M.page, { q, r }, { kind: "move", q, r });
      }
      await (await M.page.$('.arena-confirm button[data-confirm="yes"]')).tap();
      await M.page.waitForFunction(() => !(window.__commonsArena.marks()?.lit.length), { timeout: T });
      m = await marks3d(M.page);
    }
    if (m.targets.length) {
      const [tk] = m.targets;
      const unit = Number(await M.page.$eval(`.arena-sr .hexmap .token.target[data-hex="${tk}"]`, (e) => e.dataset.unit));
      const [q, r] = tk.split(",").map(Number);
      const ask = await tap3d(M.page, { q, r }, { kind: "target", unit });
      if (!/^Attack .+\?$/.test(ask)) throw new Error(`mock: the CONFIRM bar says "${ask}"`);
      await (await M.page.$('.arena-confirm button[data-confirm="yes"]')).tap();
      canvasAttacks++;
    } else {
      await (await M.page.waitForSelector('.arena-actions button[data-act="wait"]:not([disabled])')).tap();
    }
    mine++;
    await sleep(300);
  }
  await M.page.waitForSelector("[data-summary]", { timeout: T });
  if (!canvasAttacks) throw new Error("mock: no attack was tapped through the canvas");
  await noSideways(M.page, "mock arena 390");
  const title = await M.page.$eval("[data-summary] h3", (e) => e.textContent);
  await M.page.screenshot({ path: join(outDir, "arena-mock-390.png") });
  log(`mock: The Sunken Library's ARENA in 3D at 390 touch: TAKE A SEAT as the knight beside Ren's cleric, START, ${mine} turns of mine, each move and ${canvasAttacks} attacks tapped through the canvas and CONFIRMed (UNDO once), Wren playing its own; the summary "${title}"`);
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  return { title, chess, drawer };
}

let failed = false;
try {
  let real;
  let mock;
  if (ONLY !== "mock") {
    const r = await startReal();
    await settleGpu(r.base);
    real = await realFlow(r);
  }
  if (ONLY !== "real") mock = await mockFlow();
  if (real) {
    const b = real.perf[real.busiest];
    log(`numbers: the busiest map (${real.busiest}, ${b[1440].figures} figures): 1440 ${b[1440].drawCalls} draw calls, ${b[1440].triangles} triangles; 390 ${b[390].drawCalls}, ${b[390].triangles}${mock ? `; chess (the opening): 1440 ${mock.chess[1440].drawCalls}, ${mock.chess[1440].triangles}; 390 ${mock.chess[390].drawCalls}, ${mock.chess[390].triangles}` : ""}`);
    log(`numbers, every map: ${JSON.stringify(real.perf)}`);
  }
  console.log(`ARENA PASS: ${real ? `real API: seats with heroes from the cards (and Bolt's and Juno's over MCP), the Cairn Field picked (keyboard at 1440, tap at 390) and START live on both pages with its name on the board, 3D first and FLAT kept after a reload, the bar held while a slow table view loads, ${WIDTHS.join(", ")} px in FLAT and 3D, ${real.turns} turns to ${real.status.toUpperCase()} in round ${real.rounds} with moves by tap (FLAT), click through the 3D canvas and keyboard seen live, a lit hex behind ${real.covered.by}'s figure clicked through the figure, Scout's test (turned and switched), the agents playing by get_arena's text, monsters acting, the rolls and the end in the story, PLAY AGAIN on the Cairn Field by name with its roster; all five maps in 3D at 1440 and 390 idle when still` : "(real skipped)"}; ${mock ? `mock: a game to "${mock.title}" in 3D with CONFIRM taps${mock.drawer ? `, ☰ over the 3D arena at 6x CPU in ${mock.drawer.opened} ms (FLAT ${mock.drawer.flatMs ?? ">3000"} ms)` : ""}` : "(mock skipped)"} (${gpuNote}; shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("ARENA FAIL:", e instanceof Error ? e.stack : e, `(shots in ${outDir})`);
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
