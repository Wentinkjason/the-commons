// What: browser check for the Necromancer (2026-12-09, ticket d-20261209-084536) on the mock bundle (VITE_MOCK, The
// Sunken Library's table, Ren's cleric Wren playing its own turns). Not part of `npm test`.
// At 1440 (a mouse), full motion forced on:
// 1. TAKE A SEAT as the necromancer (Mor), START; the 3D board draws.
// 2. Each of my turns: LIFE TAP (the bonus) on the first ally offered, once: the tapped unit carries the green glow (the
//    board's hidden FLAT twin draws [data-lifetap]; shot necromancer/lifetap-3d-1440.png, then FLAT
//    lifetap-flat-1440.png). Then BORROW BONES when a corpse is in reach: the raise frozen mid-rise
//    (window.__commonsArena.pauseAt("raise", 0.45); shot raise-3d-1440.png), then the skeleton standing on the board
//    (skeleton-1440.png). Otherwise GRAVE BOLT the first target in reach (the mock's dice queued to a natural 20, so a
//    goblin falls and leaves a corpse), moving into reach first; else WAIT.
// 3. No browser errors; after each turn the 3D board's units are the server's.
// How: binds NO fixed port (a free one, never a protected one); Chrome headless through lib/chrome.mjs.
// Run:   node apps/web/e2e/necromancer.mjs        Prints "NECROMANCER PASS: ..." or "NECROMANCER FAIL: ...".
// Output: apps/web/e2e/out/necromancer/ (never committed).
// What makes it stale: the hooks (window.__commonsArena pauseAt/resume/stats/placed, window.__commonsMockArena.queue),
// the buttons' data-act (bones, lifetap, attack, wait), the mock table's id (7KQ2M9AB).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const outDir = fileURLToPath(new URL("./out/necromancer/", import.meta.url));
mkdirSync(outDir, { recursive: true });
const T = 20_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796, 8831]);
const temps = [];
const log = (...a) => console.log(`[necromancer ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-necro-${label}-`)); temps.push(d); return d; };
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

const stats = (page) => page.evaluate(() => window.__commonsArena?.stats?.());

async function idle(page, what) {
  let last = -1;
  for (let i = 0; i < 60; i++) {
    const s = await stats(page);
    if (!s && await page.$("[data-summary]")) return undefined;
    if (s?.anim.paused) { await page.evaluate(() => window.__commonsArena.resume()); last = -1; await sleep(100); continue; }
    if (s && s.frames === last && !s.anim.pending) return s;
    last = s?.frames ?? -1;
    await sleep(500);
  }
  throw new Error(`${what}: the board kept drawing`);
}

async function finalWins(page, what) {
  if (!(await page.evaluate(() => !!window.__commonsArena)) && await page.$("[data-summary]")) return;
  const bad = await page.evaluate(() => {
    const placed = window.__commonsArena.placed().filter((p) => !p.down).map((p) => `${p.unit}@${p.q},${p.r}`).sort();
    const tokens = [...document.querySelectorAll(".arena-sr .hexmap .token")].map((t) => `${t.dataset.unit}@${t.dataset.hex}`).sort();
    return JSON.stringify(placed) === JSON.stringify(tokens) ? undefined : { placed, tokens };
  });
  if (bad) throw new Error(`${what}: the 3D board's units aren't the server's: ${JSON.stringify(bad)}`);
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction((sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(t) && el.getClientRects().length), { timeout: T }, selector, text);
  await h.asElement().click();
}

async function toView(p, view) {
  await p.click(`.arena-tools button[data-view3d="${view}"]`);
  if (view === "3d") {
    await p.waitForFunction(() => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready", { timeout: 30_000 });
    await p.$eval(".arena3d", (e) => e.scrollIntoView({ block: "center" }));
  } else await p.waitForSelector(".arena-board.is-flat .hexmap", { visible: true });
  await sleep(400);
}

let failed = false;
let server;
let browser;
try {
  const port = await freePort();
  const dist = tmp("dist");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  const base = `http://127.0.0.1:${port}`;
  browser = await puppeteer.launch({
    executablePath: chromePath(), headless: true, userDataDir: tmp("chrome"),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: { width: 1440, height: 900 },
  });
  const p = await browser.newPage();
  p.setDefaultTimeout(T);
  await p.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  const errors = [];
  p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  p.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });

  await gotoReady(p, `${base}/tabletop/7KQ2M9AB`);
  await p.waitForSelector(".mock-tag");
  await p.waitForFunction(() => {
    const sw = document.querySelector('.table-switch:not(.is-loading) button[data-view="arena"]');
    const body = document.querySelector(".arena-pane .arena-pane-body");
    return (sw && sw.getClientRects().length) || (body && body.getClientRects().length && !document.querySelector(".table-bar.is-loading"));
  }, { timeout: T });
  const sw = await p.$('.table-switch:not(.is-loading) button[data-view="arena"]');
  if (sw && (await sw.boundingBox()) && (await sw.evaluate((b) => b.getAttribute("aria-pressed"))) !== "true") await sw.click();
  await p.waitForSelector(".arena-pane .arena-pane-body", { visible: true });
  await p.waitForSelector('.hero-card[data-hero="necromancer"]', { visible: true });
  await p.click('.hero-card[data-hero="necromancer"]');
  await p.type("#arena-name", "Mor");
  await clickText(p, ".arena-seat button", "TAKE A SEAT");
  await p.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Mor")), { timeout: T });
  await p.click(".arena-start button[data-start]");
  await p.waitForFunction(() => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready" && (window.__commonsArena.stats()?.frames ?? 0) > 0, { timeout: 30_000 });
  await p.$eval(".arena3d", (e) => e.scrollIntoView({ block: "center" }));

  let tapped = false;
  let raised = false;
  for (let turn = 0; turn < 40 && !(tapped && raised); turn++) {
    if (await p.$("[data-summary]")) break;
    await p.waitForSelector(".arena-strip.mine, [data-summary]", { timeout: 30_000 });
    if (await p.$("[data-summary]")) break;
    await idle(p, `turn ${turn}`);
    // Life Tap (the bonus), once: the glow at the tapped unit's feet.
    const tap = !tapped && await p.$('.arena-actions button[data-act="lifetap"]:not([disabled])');
    if (tap) {
      const tapOn = await tap.evaluate((b) => b.dataset.target);
      await tap.click();
      await p.waitForSelector(".arena-sr .hexmap [data-lifetap]", { timeout: T });
      await idle(p, "after Life Tap");
      await sleep(200);
      await p.screenshot({ path: join(outDir, "lifetap-3d-1440.png") });
      const at = await p.evaluate((u) => window.__commonsArena.placed().find((x) => String(x.unit) === u), tapOn);
      if (at) await p.screenshot({ path: join(outDir, "lifetap-3d-1440-zoom-src.png"), clip: { x: at.x - 50, y: at.y - 80, width: 100, height: 100 } });
      await toView(p, "flat");
      await p.screenshot({ path: join(outDir, "lifetap-flat-1440.png") });
      await toView(p, "3d");
      tapped = true;
      log("Life Tap on an ally: the glow drawn (3D and FLAT)");
    }
    const bones = !raised && await p.$('.arena-actions button[data-act="bones"]:not([disabled])');
    if (bones) {
      const corpse = await bones.evaluate((b) => b.dataset.target);
      await p.evaluate(() => window.__commonsArena.pauseAt("raise", 0.45));
      await bones.click();
      const froze = await p.waitForFunction(() => { const a = window.__commonsArena?.stats()?.anim; return a?.paused && a.playing === "raise"; }, { timeout: 8000, polling: 30 }).then(() => true, () => false);
      if (!froze) throw new Error("the raise never froze mid-rise");
      const a = (await stats(p)).anim;
      if (a.voxels < 10) throw new Error(`the raise froze with ${a.voxels} voxels drawn`);
      await sleep(150);
      await p.screenshot({ path: join(outDir, "raise-3d-1440.png") });
      const at = await p.evaluate((u) => window.__commonsArena.placed().find((x) => String(x.unit) === u), corpse);
      if (at) await p.screenshot({ path: join(outDir, "raise-3d-1440-zoom-src.png"), clip: { x: at.x - 50, y: at.y - 80, width: 100, height: 100 } });
      await p.evaluate(() => window.__commonsArena.resume());
      await idle(p, "after the raise");
      await sleep(200);
      await p.screenshot({ path: join(outDir, "skeleton-1440.png") });
      raised = true;
      log(`Borrow Bones: frozen mid-rise with ${a.voxels} voxels; the skeleton stands`);
    } else {
      let atk = await p.$('.arena-actions button[data-act="attack"]:not([disabled])');
      if (!atk) {
        const moved = await p.evaluate(() => {
          const lit = document.querySelector(".arena-sr .hexmap polygon.lit-reach") ?? [...document.querySelectorAll(".arena-sr .hexmap polygon.lit")].at(-1);
          if (!lit) return false;
          lit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          return true;
        });
        if (moved) { await p.waitForFunction(() => !document.querySelector(".arena-sr .hexmap polygon.lit"), { timeout: T }); await idle(p, "after my move"); }
        atk = await p.$('.arena-actions button[data-act="attack"]:not([disabled])');
      }
      if (atk) { await p.evaluate(() => window.__commonsMockArena?.queue?.(20)); await atk.click(); }
      else await (await p.waitForSelector('.arena-actions button[data-act="wait"]:not([disabled])')).click();
    }
    await p.evaluate(() => window.__commonsArena?.resume?.());
    await idle(p, `after turn ${turn}`);
    await finalWins(p, `after turn ${turn}`);
  }
  // The ring check (Ren, 12/9): the Necromancer shares the Hookman's forest ring, so both are shot at board size, 3D and
  // FLAT, on the Bellfounder's Floor (the Hookman's map): ring-necromancer-hookman-{3d,flat}-<unit>.png, put side by side
  // after the run.
  {
    const q = await browser.newPage();
    q.setDefaultTimeout(T);
    await q.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
    await gotoReady(q, `${base}/tabletop/7KQ2M9AB`);
    await q.waitForSelector(".mock-tag");
    const sw2 = await q.waitForSelector('.table-switch:not(.is-loading) button[data-view="arena"]', { timeout: T }).catch(() => null);
    if (sw2 && (await sw2.boundingBox()) && (await sw2.evaluate((b) => b.getAttribute("aria-pressed"))) !== "true") await sw2.click();
    await q.waitForSelector('.hero-card[data-hero="necromancer"]', { visible: true });
    await q.click('.hero-card[data-hero="necromancer"]');
    await q.type("#arena-name", "Mor");
    await clickText(q, ".arena-seat button", "TAKE A SEAT");
    await q.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Mor")), { timeout: T });
    await q.click('.map-card[data-map="bellfounders-floor"]');
    await q.click(".arena-start button[data-start]");
    await q.waitForFunction(() => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready" && (window.__commonsArena.stats()?.frames ?? 0) > 0, { timeout: 30_000 });
    await q.$eval(".arena3d", (e) => e.scrollIntoView({ block: "center" }));
    await idle(q, "ring check");
    const units = await q.evaluate(() => {
      const find = (word) => [...document.querySelectorAll(".arena-sr .hexmap .token")].find((t) => (t.getAttribute("aria-label") ?? "").toLowerCase().includes(word))?.dataset.unit;
      return { necro: find("necromancer"), hook: find("hookman") };
    });
    if (units.necro === undefined || units.hook === undefined) throw new Error(`ring check: no Necromancer or Hookman on the board (${JSON.stringify(units)})`);
    for (const [name, unit] of Object.entries(units)) {
      const pt = await q.evaluate((u) => window.__commonsArena.placed().find((p) => String(p.unit) === u), unit);
      await q.screenshot({ path: join(outDir, `ring-3d-${name}.png`), clip: { x: Math.max(0, pt.x - 45), y: Math.max(0, pt.y - 80), width: 90, height: 100 } });
    }
    await toView(q, "flat");
    for (const [name, unit] of Object.entries(units)) {
      const box = await (await q.$(`.arena-board.is-flat .hexmap .token[data-unit="${unit}"]`)).boundingBox();
      await q.screenshot({ path: join(outDir, `ring-flat-${name}.png`), clip: { x: box.x - 6, y: box.y - 6, width: box.width + 12, height: box.height + 12 } });
    }
    await q.close();
    log("the ring check: the Necromancer and the Hookman shot in 3D and FLAT");
  }
  if (!tapped) throw new Error("LIFE TAP was never offered");
  if (!raised) throw new Error("BORROW BONES was never offered in 40 turns");
  if (errors.length) throw new Error(`browser errors:\n${errors.join("\n")}`);
  console.log(`NECROMANCER PASS: seated as the Necromancer at 1440, Life Tap's glow drawn in 3D and FLAT, Borrow Bones frozen mid-rise and its skeleton on the board, the drawn units the server's after every turn, no browser errors (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("NECROMANCER FAIL:", e instanceof Error ? e.stack : e);
} finally {
  await browser?.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file */ } }
}
process.exit(failed ? 1 : 0);
