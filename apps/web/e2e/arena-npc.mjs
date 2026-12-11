// What: browser check for NPC heroes (2026-12-10, the owner: "we need to make an option where you can play with NPCs...
// At the very least you should be able to choose a party of NPCs to play with you"), against the REAL API on the
// production bundle (dev-server.ts on a fresh temp PGLITE_DIR, `vite build` + `vite preview`). Not part of `npm test`.
// At 1440 x 900 (a mouse) and at 390 x 844 (a touch phone), each a person alone at their own new table:
// 1. ARENA, the knight's card, a name, TAKE A SEAT. NPC HEROES shows four empty seats (Seat 2..5, each tagged NPC, a
//    select of every class); every select and FILL/CLEAR 44 px tall on the phone; no sideways scroll. Shot
//    arena-npc-picker-<w>.png.
// 2. FILL: all four seats get a class, a healer among them; START says "with 4 NPCs". Shot arena-npc-fill-<w>.png.
// 3. START: the board, the units list with four "NPC <Class>" heroes, the strip never NOW an NPC between writes (the
//    server plays their turns in the same request). Shot arena-npc-playing-<w>.png.
// 4. The fight, played out: on my turn a simple player's move (over the API, as arena.mjs's agents do) and the page's own
//    ATTACK or WAIT button; after each, the board's units are the server's, and the strip's NOW is me or the fight is
//    over. It ends won or lost (never the NPC cap's "ended"): the summary lists the NPCs as "NPC <Class>"; the room's
//    story holds NPC rolls named "NPC <Class>" (and at 1440 the STORY column shows one). Shot arena-npc-summary-<w>.png.
// How: like arena.mjs it binds NO fixed port (free ephemeral ports, never a protected one); Chrome headless on throwaway
// profiles through lib/chrome.mjs; it stops only the processes it started, by pid. The board in FLAT (no WebGL needed).
// Run:   node apps/web/e2e/arena-npc.mjs
// Output: apps/web/e2e/out/arena-npc/ (never committed). Prints "ARENA NPC PASS: ..." or "ARENA NPC FAIL: ...".
// What makes it stale: the lobby's classes (.arena-npcs, [data-npc-pick], [data-npc-fill], [data-npc-count], [data-start],
// .arena-units, .arena-strip, [data-summary]), the API's START body (`npcs`).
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
const outDir = fileURLToPath(new URL("./out/arena-npc/", import.meta.url));
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 20_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796, 8831]);

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[arena-npc ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-arena-npc-${label}-`)); temps.push(d); return d; };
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
  return base;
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
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors, touch: !!viewport.hasTouch };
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

async function tall(page, sel, min, what) {
  const boxes = await page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden")
    .map((e) => { const b = e.getBoundingClientRect(); return { t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 30), h: b.height }; }));
  for (const b of boxes) if (b.h < min - 0.5) throw new Error(`${what}: "${b.t}" is ${Math.round(b.h)} px tall (want ${min})`);
  return boxes.length;
}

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

const hexDist = (a, b) => (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
function pickMove(arena, legal) {
  if (!legal?.moves?.length || legal.attack.length) return undefined;
  const reach = legal.moves.find((m) => m.targets.length);
  if (reach) return reach;
  const monsters = arena.units.filter((u) => u.side === "monster" && !u.down);
  const near = (h) => Math.min(...monsters.map((m) => hexDist(h, m)));
  const best = legal.moves.slice().sort((a, b) => near(a) - near(b) || a.cost - b.cost)[0];
  return near(best) < near(arena.units[legal.unit]) ? best : undefined;
}

async function flow(base, label, viewport) {
  const P = await browserAt(label, viewport);
  const { page } = P;
  const w = viewport.width;
  const stamp = Date.now();
  await gotoReady(page, `${base}/signup`);
  await signup(page, `Solo ${w}`, `solo-${w}-${stamp}@example.test`);
  if (await page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  const made = await api(page, "POST", "tables", { name: `NPC Hall ${w}` });
  if (made.status !== 201) throw new Error(`POST /tables: ${JSON.stringify(made)}`);
  const { id: tid, roomId } = made.body;

  // 1. Sit as the knight; the NPC seats.
  await gotoReady(page, `${base}/tabletop/${tid}`);
  await page.waitForSelector(".table-bar .table-switch button");
  await showArena(page);
  await page.waitForSelector('.hero-card[data-hero="knight"]');
  await page.click('.hero-card[data-hero="knight"]');
  await page.type("#arena-name", "Mara");
  await clickText(page, ".arena-seat button", "TAKE A SEAT");
  // The owner may start unseated, so the picker is up before the seat lands: wait for Mara on AT THE TABLE and four seats.
  await page.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Mara"))
    && document.querySelectorAll("[data-npcs] [data-npc-pick]").length === 4, { timeout: T });
  const rows = await page.$$eval("[data-npc-pick]", (els) => els.map((e) => [e.querySelector("label")?.textContent?.trim(), e.querySelector("select")?.value, [...e.querySelectorAll("option")].length]));
  if (rows.length !== 4 || rows.some((r, i) => r[0] !== `Seat ${i + 2} NPC` || r[1] !== "" || r[2] < 8)) throw new Error(`${label}: the NPC seats: ${JSON.stringify(rows)}`);
  if (P.touch) {
    await tall(page, "[data-npc-pick] select", 44, `${label} NPC selects`);
    await tall(page, "[data-npc-fill], [data-npc-clear], [data-start]", 44, `${label} NPC buttons`);
  }
  await noSideways(page, `${label} lobby`);
  await page.$eval("[data-npcs]", (e) => e.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: join(outDir, `arena-npc-picker-${w}.png`) });

  // 2. FILL.
  if (P.touch) await (await page.$("[data-npc-fill]")).tap(); else await page.click("[data-npc-fill]");
  await page.waitForFunction(() => [...document.querySelectorAll("[data-npc-pick] select")].every((s) => s.value), { timeout: T });
  const party = await page.$$eval("[data-npc-pick] select", (els) => els.map((s) => s.value));
  if (!party.includes("cleric")) throw new Error(`${label}: FILL beside a knight brought no healer: ${party}`);
  const count = await page.$eval("[data-npc-count]", (e) => e.textContent);
  if (!count.includes("with 4 NPCs")) throw new Error(`${label}: START's line says "${count}"`);
  await page.screenshot({ path: join(outDir, `arena-npc-fill-${w}.png`) });
  log(`${label}: FILL picked ${party.join(", ")}`);

  // 3. START.
  if (P.touch) await (await page.$("[data-start]")).tap(); else await page.click("[data-start]");
  await page.waitForSelector('.arena-pane-body[data-arena="playing"]', { visible: true });
  const flat = await page.waitForSelector('.arena-tools button[data-view3d="flat"]', { visible: true });
  if (P.touch) await flat.tap(); else await flat.click();
  await page.waitForFunction(() => document.querySelector(".arena-board")?.dataset.mode === "flat", { timeout: T });
  const names = await page.$$eval(".arena-units .unit-name", (els) => els.map((e) => e.textContent));
  const npcNames = names.filter((n) => n.startsWith("NPC "));
  if (npcNames.length !== 4) throw new Error(`${label}: the units list: ${JSON.stringify(names)}`);
  await noSideways(page, `${label} playing`);
  await page.screenshot({ path: join(outDir, `arena-npc-playing-${w}.png`) });

  // 4. Play it out.
  let turns = 0;
  for (;;) {
    const read = await api(page, "GET", `tables/${tid}/arena`);
    const a = read.body.arena;
    if (a.status !== "playing") break;
    const now = a.units[a.turn.unit];
    if (now.npc) throw new Error(`${label}: an NPC (${now.name}) holds the turn between writes`);
    if (!read.body.yourTurn) throw new Error(`${label}: not my turn and not over: ${JSON.stringify(a.turn)}`);
    if (++turns > 40) throw new Error(`${label}: a stall: 40 turns of mine`);
    const strip = await page.$eval(".arena-strip .strip-wide, .arena-strip", (e) => e.textContent);
    if (/NOW: NPC/.test(strip)) throw new Error(`${label}: the strip says ${strip}`);
    const move = pickMove(a, read.body.legal);
    if (move) {
      const r = await api(page, "POST", `tables/${tid}/arena/move`, { to: { q: move.q, r: move.r }, expectTurn: a.turn.number });
      if (r.status !== 200) throw new Error(`${label}: move ${JSON.stringify(r)}`);
    }
    // The page's own button: ATTACK when one is lit, else WAIT (after the move's game.state arrives: the hint says act).
    await page.waitForFunction((moved) => !!document.querySelector('.arena-actions button[data-act="wait"]')
      && (!moved || /^Now act/.test(document.querySelector(".arena-actions .arena-hint")?.textContent ?? "")), { timeout: T }, !!move);
    const btn = (await page.$('.arena-actions button[data-act="attack"]')) ?? (await page.$('.arena-actions button[data-act="wait"]'));
    const before = a.turn.number;
    if (P.touch) await btn.tap(); else await btn.click();
    await page.waitForFunction(async (t, b) => {
      const r = await fetch(`/api/v1/tables/${t}/arena`, { headers: { "x-commons": "1" } });
      const j = await r.json();
      return j.arena.status !== "playing" || j.arena.turn.number > b + 1;
    }, { timeout: T, polling: 300 }, tid, before);
  }
  const done = (await api(page, "GET", `tables/${tid}/arena`)).body.arena;
  if (!["won", "lost"].includes(done.status)) throw new Error(`${label}: the fight ended "${done.status}" (${done.reason})`);
  await page.waitForSelector("[data-summary]", { visible: true, timeout: 30_000 });
  const summary = await page.$$eval("[data-summary] li b", (els) => els.map((e) => e.textContent));
  if (summary.filter((s) => s.startsWith("NPC ")).length !== 4) throw new Error(`${label}: the summary: ${JSON.stringify(summary)}`);
  // The NPCs' rolls in the room, named NPC.
  const msgs = (await api(page, "GET", `rooms/${roomId}/messages?limit=100`)).body.messages;
  const npcLines = msgs.filter((m) => typeof m.body === "string" && m.body.startsWith("NPC ") && m.system?.kind?.startsWith("arena."));
  if (!npcLines.length) throw new Error(`${label}: no NPC line in the story`);
  if (!P.touch) {
    await page.waitForFunction(() => [...document.querySelectorAll(".arena-line")].some((e) => e.textContent.includes("NPC ")), { timeout: T });
  }
  await page.$eval("[data-summary]", (e) => e.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: join(outDir, `arena-npc-summary-${w}.png`) });
  await noSideways(page, `${label} summary`);
  if (P.errors.length) throw new Error(`${label}: browser errors: ${P.errors.join(" | ")}`);
  log(`${label}: ${done.status} in round ${done.round} after ${turns} turns of mine; ${npcLines.length} NPC lines in the story; summary ${summary.join(", ")}`);
  return { label, status: done.status, round: done.round, turns, party };
}

let failed = false;
try {
  const base = await startReal();
  const results = [];
  results.push(await flow(base, "1440", { width: 1440, height: 900 }));
  results.push(await flow(base, "390", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }));
  console.log(`ARENA NPC PASS: ${results.map((r) => `${r.label}: solo knight + FILL (${r.party.join(", ")}), ${r.turns} turns of mine, ${r.status.toUpperCase()} in round ${r.round}`).join("; ")}; the turn never an NPC's between writes; NPC labels on the seats, units, summary and story (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("ARENA NPC FAIL:", e instanceof Error ? e.stack : e, `(shots in ${outDir})`);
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
