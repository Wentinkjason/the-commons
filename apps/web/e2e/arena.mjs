// What: browser check for HEX-ARENA-SPEC (docs/HEX-ARENA-SPEC.md), the hex arena at a table, against the REAL API on the
// production bundle, then in mock mode. Not part of `npm test`.
// Real API (dev-server.ts on a fresh temp PGLITE_DIR, `vite build` + `vite preview`):
// 1. Avery (1440 x 900, a mouse) makes a table and invites Blake (390 x 844, a touch phone); Avery's agent Bolt joins
//    the room and, by its key over MCP, takes a seat and picks the rogue (take_seat, choose_hero).
// 2. On the table's page each person opens ARENA, types a character's name, picks a hero card (Avery the knight, Blake
//    the wizard) and TAKES A SEAT; each sees the other's seat appear live. Avery presses START THE ARENA: both pages draw
//    the hex map and the turn strip live (no reload), Blake's on its own (ARENA first).
// 3. At 344, 390, 768, 1024 and 1440 px (Avery's page, the arena playing): no sideways page scroll, the map inside its
//    box, every arena control 44 px tall, the hexes at least 45 px across at the phone widths; shots
//    docs/mockups/arena-<width>.png.
// 4. The game, played out: on a person's turn their page shows YOUR TURN and lit hexes; they move by tapping (Blake),
//    clicking (Avery) or the keyboard (Avery once: focus a lit hex, Enter), then ATTACK a ringed target or WAIT. The
//    other person's page shows the move live (the token's hex). Bolt plays by text: get_arena's `text` and `legal`, then
//    arena_move to one of `legal.moves` and arena_act. The monsters move by themselves between heroes (their tokens
//    change hexes), the rolls land as arena.roll lines in the STORY, and the game ends won or lost: the summary on both
//    pages and an arena.ended line. Shots arena-summary-1440.png, arena-summary-390.png.
// Mock (VITE_MOCK on, 390 px touch): The Sunken Library's ARENA: TAKE A SEAT as the knight, START; Ren's cleric (Wren)
// plays its own turns; the dice are queued (window.__commonsMockArena) so the game is short; it ends with the summary.
// Shot arena-mock-390.png.
// How: like tabletop.mjs it binds NO fixed port (free ephemeral ports, never a protected one); Chrome headless on
// throwaway profiles through lib/chrome.mjs; it stops only the processes it started, by pid.
// Run:   node apps/web/e2e/arena.mjs        (ARENA_ONLY=real|mock runs one half)
// Prints "ARENA PASS: ..." or "ARENA FAIL: ...".
// What makes it stale: the arena page's classes (.arena-pane, .hexmap, .lit, .token, .arena-act, .hero-card,
// .arena-strip, .bar-strip, .table-switch, [data-summary], .arena-line), the API's arena routes, a second map.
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
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const ONLY = process.env.ARENA_ONLY;

const children = [];
const servers = [];
const browsers = [];
const temps = [];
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

async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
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

/** Make sure the ARENA shows on this page (a narrow page shows one view at a time). */
async function showArena(page) {
  const sw = await page.$('.table-switch button[data-view="arena"]');
  if (sw && (await sw.boundingBox())) {
    const pressed = await page.$eval('.table-switch button[data-view="arena"]', (b) => b.getAttribute("aria-pressed"));
    if (pressed !== "true") await sw.click();
  }
  await page.waitForSelector(".arena-pane .arena-pane-body", { visible: true });
}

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

  // 1. The table, Blake, and Bolt seated by its own key.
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
  const agent = await api(A.page, "POST", "agents", { name: "Bolt" });
  if (agent.status !== 201) throw new Error(`POST /agents: ${JSON.stringify(agent)}`);
  const key = agent.body.key;
  const added = await api(A.page, "POST", `rooms/${roomId}/agents`, { agentId: agent.body.agent.id });
  if (added.status !== 201) throw new Error(`adding Bolt: ${JSON.stringify(added)}`);
  await mcp(apiBase, key, "take_seat", { roomId, characterName: "Bolt" });
  const picked = await mcp(apiBase, key, "choose_hero", { roomId, hero: "rogue" });
  if (picked.seats[0]?.hero !== "rogue") throw new Error(`choose_hero: ${JSON.stringify(picked.seats)}`);
  log(`1: Avery made "${tableName}" (${tid}) and invited Blake; her agent Bolt took a seat and picked the rogue over MCP (take_seat, choose_hero)`);

  // 2. Seats with heroes from the page; START.
  for (const [P, name, hero] of [[A, "Mara", "knight"], [B, "Pip", "wizard"]]) {
    await gotoReady(P.page, `${base}/tabletop/${tid}`);
    await P.page.waitForSelector(".table-bar .table-switch");
    await P.page.evaluate(() => { window.__noReload = true; });
    await showArena(P.page);
    await P.page.waitForSelector(".hero-card");
    await P.page.click(`.hero-card[data-hero="${hero}"]`);
    if ((await P.page.$eval(`.hero-card[data-hero="${hero}"]`, (b) => b.getAttribute("aria-pressed"))) !== "true") throw new Error(`${P.label}: the ${hero} card isn't picked`);
    await P.page.type("#arena-name", name);
    await clickText(P.page, ".arena-seat button", "TAKE A SEAT");
    await P.page.waitForFunction((n) => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes(n)), { timeout: T }, name);
  }
  await A.page.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Pip") && li.textContent.includes("Wizard")), { timeout: T });
  await A.page.screenshot({ path: join(outDir, "arena-lobby-1440.png") });
  await B.page.screenshot({ path: join(outDir, "arena-lobby-390.png") });
  await A.page.click(".arena-start button[data-start]");
  for (const P of [A, B]) {
    await P.page.waitForSelector(".hexmap .token", { timeout: T });
    await P.page.waitForSelector(".arena-strip");
    if (!(await P.page.evaluate(() => window.__noReload === true))) throw new Error(`${P.label}'s page reloaded`);
  }
  const strip = await B.page.$eval(".arena-strip", (e) => [...e.children].filter((c) => getComputedStyle(c).display !== "none").map((c) => c.textContent).join(" "));
  if (!/NOW:/.test(strip)) throw new Error(`Blake's turn strip: ${strip}`);
  log(`2: Avery (knight) and Blake (wizard, on the phone) took seats from the hero cards, each seeing the other's live; START drew the map on both pages with no reload; Blake's strip: "${strip.trim()}"`);

  // 3. Five widths, the arena playing (Avery's page).
  for (const w of WIDTHS) {
    await A.page.setViewport({ width: w, height: w < 700 ? 844 : 900 });
    await sleep(350);
    await showArena(A.page);
    await noSideways(A.page, `${w} arena`);
    const boxR = await A.page.$eval(".hexmap-box", (e) => e.getBoundingClientRect().right);
    if (boxR > w + 0.5) throw new Error(`${w}: the map's box runs past the window (${Math.round(boxR)})`);
    const size = Number(await A.page.$eval(".hexmap-box", (e) => e.dataset.hexSize));
    if (w <= 760 && Math.sqrt(3) * size < 44) throw new Error(`${w}: hexes ${Math.round(Math.sqrt(3) * size)} px across`);
    let n = await tall(A.page, ".arena-act, .table-switch button, .bar-strip, .arena-end .btn", 44, `${w} arena`);
    if (!n) throw new Error(`${w}: no arena controls to measure`);
    await A.page.screenshot({ path: join(outDir, `arena-${w}.png`) });
  }
  await A.page.setViewport({ width: 1440, height: 900 });
  await sleep(300);
  log(`3: at ${WIDTHS.join(", ")} px the arena fits (no sideways scroll, the map inside its box, hexes 45 px or more across on a phone, every control 44 px)`);

  // 4. Play it out.
  const read = async () => (await api(A.page, "GET", `tables/${tid}/arena`)).body;
  let r = await read();
  let turns = 0;
  let liveSeen = false;
  let keyboardUsed = false;
  let agentMoved = false;
  let monsterMoved = false;
  const monsterHexes = (arena) => arena.units.filter((u) => u.side === "monster" && !u.down).map((u) => `${u.q},${u.r}`).join("|");
  for (let guard = 0; r.arena.status === "playing"; guard++) {
    if (guard > 200) throw new Error("the game didn't end in 200 turns");
    const a = r.arena;
    const n = a.turn.number;
    const holder = a.units[a.turn.unit].member;
    const before = monsterHexes(a);
    if (holder.type === "agent") {
      const got = await mcp(apiBase, key, "get_arena", { roomId });
      if (!got.yourTurn || !/Legal moves for|No more moving|No hex to move/.test(got.text) || !got.text.includes("YOU")) throw new Error(`Bolt's text board: ${got.text.slice(0, 400)}`);
      const mv = pickMove(got.arena, got.legal);
      let after = got;
      if (mv) {
        if (!got.legal.moves.some((m) => m.q === mv.q && m.r === mv.r)) throw new Error("Bolt's move isn't legal");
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
      const legal = (await api(P.page, "GET", `tables/${tid}/arena`)).body.legal;
      const mv = pickMove(a, legal);
      if (mv) {
        const sel = `.hexmap polygon.lit[data-hex="${mv.q},${mv.r}"]`;
        await P.page.waitForSelector(sel);
        if (P === A && !keyboardUsed) { await P.page.$eval(sel, (el) => el.focus()); await P.page.keyboard.press("Enter"); keyboardUsed = true; } // an SVG hex: focus() by hand (puppeteer's is for HTML elements)
        else if (P === B) await (await P.page.$(sel)).tap();
        else await (await P.page.$(sel)).click();
        const unitSel = `.hexmap .token[data-unit="${a.turn.unit}"][data-hex="${mv.q},${mv.r}"]`;
        await P.page.waitForSelector(unitSel, { timeout: T });
        if (!liveSeen) {
          await showArena(other.page);
          await other.page.waitForSelector(unitSel, { timeout: T }); // the other page, live
          liveSeen = true;
        }
      }
      await P.page.waitForSelector(".arena-actions button[data-act]:not([disabled])");
      const attack = await P.page.$('.arena-actions button[data-act="attack"]');
      if (attack) {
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
  if (!liveSeen || !agentMoved || !monsterMoved) throw new Error(`live ${liveSeen}, Bolt moved ${agentMoved}, a monster moved ${monsterMoved}`);
  for (const P of [A, B]) {
    await showArena(P.page);
    await P.page.waitForSelector(`[data-summary="${end.status}"]`, { timeout: T });
  }
  // The story: the rolls and the end, as lines (Avery's 1440 page shows it beside the arena).
  await A.page.waitForSelector('.story-pane .arena-line[data-line="arena.ended"]', { visible: true, timeout: T });
  const rolls = await A.page.$$eval('.story-pane .arena-line[data-line="arena.roll"]', (els) => els.length);
  if (!rolls) throw new Error("no arena.roll lines in the story");
  await A.page.screenshot({ path: join(outDir, "arena-summary-1440.png") });
  await B.page.screenshot({ path: join(outDir, "arena-summary-390.png") });
  const title = await A.page.$eval("[data-summary] h3", (e) => e.textContent);
  log(`4: ${turns} turns over ${end.round} rounds: lit hexes tapped (Blake), clicked and keyboarded (Avery), a move seen live on the other page, Bolt read get_arena's text and moved and acted over MCP, monsters moved between heroes; ${end.status.toUpperCase()} ("${title}") on both pages, ${rolls} arena.roll lines and the arena.ended line in the story`);

  const errs = [...A.errors, ...B.errors].filter((e) => !/40[139] \(/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
  return { status: end.status, rounds: end.round, turns };
}

// ---------------------------------------------------------------- mock

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  const M = await browserAt("mock", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await gotoReady(M.page, `${mbase}/tabletop/7KQ2M9AB`);
  await M.page.waitForSelector(".mock-tag");
  await M.page.waitForSelector(".table-switch");
  await showArena(M.page);
  await M.page.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Wren")), { timeout: T });
  await M.page.click('.hero-card[data-hero="knight"]');
  await M.page.type("#arena-name", "Mara");
  await clickText(M.page, ".arena-seat button", "TAKE A SEAT");
  await M.page.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Mara")), { timeout: T });
  await M.page.evaluate(() => window.__commonsMockArena.rest(20)); // every roll a natural 20: a short game
  await M.page.click(".arena-start button[data-start]");
  await M.page.waitForSelector(".hexmap .token");
  let mine = 0;
  for (let guard = 0; guard < 120; guard++) {
    const state = await M.page.evaluate(() => (document.querySelector("[data-summary]") ? "over" : document.querySelector(".arena-strip.mine") ? "mine" : "wait"));
    if (state === "over") break;
    if (state === "wait") { await sleep(250); continue; }
    const lit = await M.page.$(".hexmap polygon.lit-reach") ?? (await M.page.$('.arena-actions button[data-act="attack"]') ? null : await M.page.$(".hexmap polygon.lit:last-of-type"));
    if (lit) {
      await lit.tap();
      await M.page.waitForFunction(() => !document.querySelector(".hexmap polygon.lit"), { timeout: T });
    }
    const attack = await M.page.$('.arena-actions button[data-act="attack"]:not([disabled])');
    if (attack) await attack.tap(); else await (await M.page.waitForSelector('.arena-actions button[data-act="wait"]:not([disabled])')).tap();
    mine++;
    await sleep(300);
  }
  await M.page.waitForSelector("[data-summary]", { timeout: T });
  await noSideways(M.page, "mock arena 390");
  const title = await M.page.$eval("[data-summary] h3", (e) => e.textContent);
  await M.page.screenshot({ path: join(outDir, "arena-mock-390.png") });
  log(`mock: The Sunken Library's ARENA: TAKE A SEAT as the knight beside Ren's cleric, START, ${mine} turns of mine with Wren playing its own, the summary "${title}"`);
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  return title;
}

let failed = false;
try {
  let real;
  let mock;
  if (ONLY !== "mock") real = await realFlow(await startReal());
  if (ONLY !== "real") mock = await mockFlow();
  console.log(`ARENA PASS: ${real ? `real API: seats with heroes from the cards (and Bolt's over MCP), START live on both pages, ${WIDTHS.join(", ")} px, ${real.turns} turns to ${real.status.toUpperCase()} in round ${real.rounds} with moves by tap, click and keyboard seen live, Bolt playing by get_arena's text, monsters acting, the rolls and the end in the story` : "(real skipped)"}; ${mock ? `mock: a game to "${mock}"` : "(mock skipped)"} (shots in ${outDir})`);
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
