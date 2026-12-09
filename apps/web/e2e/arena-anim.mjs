// What: browser check for the 3D arena's phase 2 (docs/HEX-ARENA-SPEC.md "The board in 3D", phase 2): the animations,
// the spell effects, the fight camera, REDUCE MOTION and the unit card, on the mock bundle (VITE_MOCK, The Sunken
// Library's table, Ren's cleric Wren playing its own turns). Not part of `npm test`.
// At 1440 (a mouse) and 390 (a touch phone), full motion (prefers-reduced-motion forced to no-preference: a remote
// desktop session on this box turns Windows animations off and Chrome then reports reduce, 2026-12-04):
// 1. TAKE A SEAT as the wizard (Ash), START; the 3D board draws.
// 2. The unit card: a monster's figure hovered (1440) or tapped (390) shows its card with its name and "n/m HP", the
//    card takes no clicks (pointer-events none); a tap off the figures hides it (390); FLAT: a token clicked shows its
//    card, then back to 3D. Shot docs/mockups/arena-anim-card-<w>.png.
// 3. Play until the wizard attacks (moving into reach first through the board's twin when needed): the bolt is frozen at
//    its impact (window.__commonsArena.pauseAt("shot", 0.62)): voxels drawn, the fight camera leaned in. Shot
//    arena-anim-spell-<w>.png. Then a monster's swing frozen mid-lunge (pauseAt("melee", 0.34)). Shot
//    arena-anim-swing-<w>.png. After each, the board plays on and goes idle (no frame for a second), the drawn units
//    the server's (placed() = the API's units), and the page threw no error.
// 4. The frames: the animation's frames per second at 1440, logged.
// Then REDUCE MOTION (the browser emulating reduce, one 1440 page): the switch shows pressed, an attack's whole sequence
// is over within ~0.6 s of the view landing, and the fight camera never moves (anim.camera stays 0).
// Review card #23 and the owner's richer effects (2026-12-06): before all that, at 390 the arena pane scrolled so the
// board's top is under the ARENA | STORY bar: 3D, FLAT, FROM ABOVE and REDUCE MOTION each whole below the bar, the
// element at its own middle, and tapped without moving the tabs (shot arena-anim-tools-390-<ARENA_ANIM_LABEL or
// "after">.png; ARENA_ANIM_ONLY=tools stops there). In each game: REDUCE MOTION pressed on the frozen swing with more
// waiting (nothing left to play, the camera back, no effect voxels, the board the server's), then back. Arena v2 (merged):
// the wizard then presses FIREBURST the first turn it is offered, frozen at its blast (shot arena-anim-blast-<w>.png);
// and a second game at each width seated as a cleric presses HEALING CIRCLE when offered, frozen at its ring (shot
// arena-anim-areaheal-<w>.png): real server entries, nothing staged. Since the merge of v2's final head (card #24): an
// area button opens the aim panel, so the check tries each centre, keeps the one whose preview catches the most, then
// CONFIRMs; the Fireburst game plays again if it ends first; and a third game at each width seated as the knight
// freezes its first move mid hex-hop (arena-anim-walk-<w>.png) and its RAISE SHIELD on its status
// (arena-anim-shield-<w>.png). ARENA_ANIM_ONLY=blast | knight | heal | tools runs one part.
// How: like arena.mjs it binds NO fixed port; Chrome headless through lib/chrome.mjs; WebGL 2 from Chrome's own GPU when
// it starts, else SwiftShader.
// Run:   node apps/web/e2e/arena-anim.mjs        Prints "ARENA-ANIM PASS: ..." or "ARENA-ANIM FAIL: ...".
// What makes it stale: the board's hook (window.__commonsArena: stats().anim, pauseAt, resume, figureAt, placed), the
// classes .unit-card, .arena-tools [data-motion], .arena-act, .arena-sr, the mock table's id (7KQ2M9AB).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const outDir = join(repo, "docs", "mockups");
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 20_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796, 8831]);
const SWIFTSHADER = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const browsers = [];
const temps = [];
let gpuArgs = [];
let gpuNote = "Chrome's own WebGL 2";
const log = (...a) => console.log(`[arena-anim ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-anim-${label}-`)); temps.push(d); return d; };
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

async function browserAt(label, viewport, { reduce = false } = {}) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", ...gpuArgs], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  // Forced either way: this box's remote desktop makes Chrome report reduce by itself.
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" }]);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  return { label, browser, page, errors, touch: !!viewport.hasTouch };
}

async function settleGpu(base) {
  const probe = await browserAt("gpu", { width: 800, height: 600 });
  await probe.page.goto(`${base}/`);
  const ok = await probe.page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  await probe.browser.close();
  if (!ok) { gpuArgs = SWIFTSHADER; gpuNote = "SwiftShader (no WebGL 2 by itself)"; }
}

const stats = (page) => page.evaluate(() => window.__commonsArena?.stats?.());
const anim = async (page) => (await stats(page))?.anim;

async function clickText(page, selector, text) {
  const h = await page.waitForFunction((sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(t) && el.getClientRects().length), { timeout: T }, selector, text);
  await h.asElement().click();
}

async function start(P, base, hero = "wizard", name = "Ash") {
  await gotoReady(P.page, `${base}/tabletop/7KQ2M9AB`);
  await P.page.waitForSelector(".mock-tag");
  // The switch comes with the table's view (the bar holds an unseen one until then): wait for the page to decide.
  await P.page.waitForFunction(() => {
    const sw = document.querySelector('.table-switch:not(.is-loading) button[data-view="arena"]');
    const body = document.querySelector(".arena-pane .arena-pane-body");
    return (sw && sw.getClientRects().length) || (body && body.getClientRects().length && !document.querySelector(".table-bar.is-loading"));
  }, { timeout: T });
  const sw = await P.page.$('.table-switch:not(.is-loading) button[data-view="arena"]');
  if (sw && (await sw.boundingBox()) && (await sw.evaluate((b) => b.getAttribute("aria-pressed"))) !== "true") await sw.click();
  await P.page.waitForSelector(".arena-pane .arena-pane-body", { visible: true });
  await P.page.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Wren")), { timeout: T });
  await P.page.click(`.hero-card[data-hero="${hero}"]`);
  await P.page.type("#arena-name", name);
  await clickText(P.page, ".arena-seat button", "TAKE A SEAT");
  await P.page.waitForFunction((n) => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes(n)), { timeout: T }, name);
  await P.page.click(".arena-start button[data-start]");
  await P.page.waitForFunction(() => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready" && (window.__commonsArena.stats()?.frames ?? 0) > 0, { timeout: 30_000 });
  await P.page.$eval(".arena3d", (e) => e.scrollIntoView({ block: "center" }));
  await sleep(300);
}

/** Wait until nothing plays and no frame is drawn for 600 ms. */
async function idle(page, what) {
  let last = -1;
  for (let i = 0; i < 60; i++) {
    const s = await stats(page);
    // The arena is over and its board gone (the summary): nothing left to draw.
    if (!s && await page.$("[data-summary]")) return undefined;
    if (s?.anim.paused) { await page.evaluate(() => window.__commonsArena.resume()); last = -1; await sleep(100); continue; } // a freeze nobody looked at
    if (s && s.frames === last && !s.anim.pending) return s;
    last = s?.frames ?? -1;
    await sleep(600);
  }
  throw new Error(`${what}: the board kept drawing`);
}

/** A point on a standing unit's figure (its pixels), for a hover or a tap; prefers monsters. */
async function figurePoint(page, side = "monster") {
  return page.evaluate((want) => {
    const h = window.__commonsArena;
    const cv = document.querySelector(".arena3d-canvas").getBoundingClientRect();
    for (const p of h.placed().filter((x) => !x.down)) {
      const sideOf = document.querySelector(`.arena-sr .hexmap .token[data-unit="${p.unit}"]`)?.classList.contains(`side-${want}`);
      if (!sideOf) continue;
      for (let dy = 6; dy < 120; dy += 3) {
        const x = p.x, y = p.y - dy;
        if (x < cv.left + 10 || x > cv.right - 10 || y < cv.top + 10 || y > cv.bottom - 10) continue;
        if (h.figureAt(x, y) === p.unit) return { x, y, unit: p.unit };
      }
    }
    return undefined;
  }, side);
}

/** The drawn units equal the server's (the final state wins once the queue is empty). */
async function finalWins(page, what) {
  // The arena is over and its board gone (the summary), as in idle(): nothing drawn to compare.
  if (!(await page.evaluate(() => !!window.__commonsArena)) && await page.$("[data-summary]")) return;
  const bad = await page.evaluate(() => {
    const placed = window.__commonsArena.placed().filter((p) => !p.down).map((p) => `${p.unit}@${p.q},${p.r}`).sort();
    const tokens = [...document.querySelectorAll(".arena-sr .hexmap .token")].map((t) => `${t.dataset.unit}@${t.dataset.hex}`).sort();
    return JSON.stringify(placed) === JSON.stringify(tokens) ? undefined : { placed, tokens };
  });
  if (bad) throw new Error(`${what}: the 3D board's units aren't the server's: ${JSON.stringify(bad)}`);
}

async function cardCheck(P, w) {
  const p = P.page;
  await idle(p, "before the card");
  const pt = await figurePoint(p);
  if (!pt) throw new Error(`${w}: no monster figure to point at`);
  if (P.touch) await p.touchscreen.tap(pt.x, pt.y); else await p.mouse.move(pt.x, pt.y);
  await p.waitForSelector(`.unit-card[data-unit-card="${pt.unit}"]`, { visible: true });
  const card = await p.$eval(".unit-card", (e) => ({ text: e.textContent, pe: getComputedStyle(e).pointerEvents, r: e.getBoundingClientRect().toJSON() }));
  if (!/\d+\/\d+ HP/.test(card.text) || !/DEF/.test(card.text) || !/Reach/.test(card.text)) throw new Error(`${w}: the card says "${card.text}"`);
  if (card.pe !== "none") throw new Error(`${w}: the card takes clicks (pointer-events ${card.pe})`);
  if (card.r.right > w + 1 || card.r.left < -1) throw new Error(`${w}: the card runs off the screen (${JSON.stringify(card.r)})`);
  await sleep(200);
  await p.screenshot({ path: join(outDir, `arena-anim-card-${w}.png`) });
  // Off the figures: gone (a mouse moving off, a tap on the board's empty edge).
  const cv = await p.$eval(".arena3d-canvas", (c) => c.getBoundingClientRect().toJSON());
  const empty = { x: cv.left + 6, y: cv.top + 6 };
  if (P.touch) await p.touchscreen.tap(empty.x, empty.y); else await p.mouse.move(empty.x, empty.y);
  await p.waitForFunction(() => !document.querySelector(".unit-card"), { timeout: T });
  // FLAT: a token clicked shows its card; back to 3D.
  await p.click('.arena-tools button[data-view3d="flat"]');
  await p.waitForSelector(`.hexmap-box .token[data-unit="${pt.unit}"]`, { visible: true });
  const tok = await p.$(`.arena-board.is-flat .hexmap .token[data-unit="${pt.unit}"] polygon.token-ring`);
  if (P.touch) await tok.tap(); else await tok.click();
  await p.waitForSelector(`.unit-card[data-unit-card="${pt.unit}"]`, { visible: true });
  await p.click('.arena-tools button[data-view3d="3d"]');
  await p.waitForFunction(() => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready", { timeout: 30_000 });
  await p.$eval(".arena3d", (e) => e.scrollIntoView({ block: "center" }));
  await sleep(300);
  return pt.unit;
}

/** My turn: into reach (through the board's twin) if needed, then ATTACK (or WAIT). True if I attacked. `arm` runs just before the action. */
async function myTurn(p, arm = async () => {}, prefer) {
  await p.waitForSelector(".arena-strip.mine", { timeout: 30_000 });
  await idle(p, "my turn");
  const preferred = async () => (prefer ? p.$(`.arena-actions button[data-act="${prefer}"]:not([disabled])`) : null);
  // Arena v2 card #24 (merged 2026-12-06): an area ability's button opens the aim panel; each centre is tried, the
  // one whose preview names the most units kept, then CONFIRM (armed just before it). Other buttons act at once.
  const press = async (btn) => {
    if (!(await btn.evaluate((b) => b.hasAttribute("data-aim")))) { await arm(); await btn.click(); return; }
    await btn.click();
    await p.waitForSelector(".arena-aim [data-centre]", { timeout: T });
    const centres = await p.$$eval(".arena-aim [data-centre]", (bs) => bs.map((b) => b.dataset.centre));
    let best, most = -1;
    for (const c of centres) {
      await p.click(`.arena-aim [data-centre="${c}"]`);
      await p.waitForSelector(`.arena-aim [data-centre="${c}"][aria-pressed="true"]`, { timeout: T });
      const n = await p.$eval(".arena-aim [data-preview]", (e) => [...e.querySelectorAll("b")].reduce((k, b) => k + b.textContent.split(",").length, 0)).catch(() => 0);
      if (n > most) { most = n; best = c; }
    }
    await p.click(`.arena-aim [data-centre="${best}"]`);
    await arm();
    await p.click(".arena-aim [data-confirm-area]:not([disabled])");
  };
  let pick = await preferred();
  if (pick) { await press(pick); return prefer; }
  let can = await p.$('.arena-actions button[data-act="attack"]:not([disabled])');
  if (!can) {
    const moved = await p.evaluate(() => {
      const lit = document.querySelector(".arena-sr .hexmap polygon.lit-reach") ?? [...document.querySelectorAll(".arena-sr .hexmap polygon.lit")].at(-1);
      if (!lit) return false;
      lit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return true;
    });
    if (moved) {
      await p.waitForFunction(() => !document.querySelector(".arena-sr .hexmap polygon.lit"), { timeout: T });
      await idle(p, "after my move");
    }
    can = await p.$('.arena-actions button[data-act="attack"]:not([disabled])');
    pick = await preferred();
    if (pick) { await press(pick); return prefer; }
  }
  await arm();
  if (can) { await can.click(); return true; }
  await (await p.waitForSelector('.arena-actions button[data-act="wait"]:not([disabled])')).click();
  return false;
}

async function frozen(p, kind, ms = 8000) {
  return p.waitForFunction((k) => { const a = window.__commonsArena?.stats()?.anim; return a?.paused && a.playing === k; }, { timeout: ms, polling: 30 }, kind).then(() => true, () => false);
}

async function full(base, w) {
  const P = await browserAt(`full-${w}`, w < 700 ? { width: w, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { width: w, height: 900 });
  const p = P.page;
  await start(P, base);
  const motion = await p.$eval(".arena-tools button[data-motion]", (b) => b.getAttribute("aria-pressed"));
  if (motion !== "false") throw new Error(`${w}: REDUCE MOTION is on with the browser at no-preference`);
  const carded = await cardCheck(P, w);
  let spell = false;
  let swing = false;
  let fps;
  for (let turn = 0; turn < 30 && !(spell && swing); turn++) {
    if (await p.$("[data-summary]")) break;
    const armed = spell ? "melee" : "shot";
    let f0 = 0;
    let t0 = 0;
    const attacked = await myTurn(p, async () => {
      if (!spell) await p.evaluate(() => window.__commonsArena.pauseAt("shot", 0.62));
      else await p.evaluate(() => window.__commonsArena.pauseAt("melee", 0.34));
      f0 = (await stats(p)).frames;
      t0 = Date.now();
    });
    if (!spell && attacked && await frozen(p, "shot")) {
      const a = await anim(p);
      if (a.voxels < 5) throw new Error(`${w}: the bolt froze at its impact with ${a.voxels} voxels drawn`);
      if (a.camera < 0.99) throw new Error(`${w}: the fight camera isn't leaned in on the bolt (${a.camera})`);
      await p.screenshot({ path: join(outDir, `arena-anim-spell-${w}.png`) });
      spell = true;
      // Frames a second while the rest of the sequence plays (the monsters' walks and blows), measured in the page.
      await p.evaluate(() => window.__commonsArena.resume());
      // Beside it, the page's own animation-frame rate over the same time (what the browser offers at most).
      fps = await p.evaluate(() => new Promise((done) => {
        const h = window.__commonsArena;
        const f0 = h.stats().frames;
        const t0 = performance.now();
        let raf = 0;
        let on = true;
        const count = () => { raf++; if (on) requestAnimationFrame(count); };
        requestAnimationFrame(count);
        const tick = () => {
          const a = h.stats().anim;
          if (!a.pending || performance.now() - t0 > 3000) {
            on = false;
            const ms = performance.now() - t0;
            done(ms > 200 ? { board: ((h.stats().frames - f0) * 1000) / ms, page: (raf * 1000) / ms } : undefined);
          } else setTimeout(tick, 50);
        };
        tick();
      }));
      void f0; void t0;
      await idle(p, `${w} after the bolt`);
    }
    if (armed === "melee" && !swing && await frozen(p, "melee", 6000)) {
      await p.screenshot({ path: join(outDir, `arena-anim-swing-${w}.png`) });
      swing = true;
      await reduceMidQueue(P, w);
    }
    await p.evaluate(() => window.__commonsArena.resume());
    await idle(p, `${w} after turn ${turn}`);
    await finalWins(p, `${w} after turn ${turn}`);
  }
  const looks = await realBlast(P, w);
  const a = await anim(p);
  if (!spell) throw new Error(`${w}: the wizard never got a bolt off in 30 turns`);
  if (!swing) throw new Error(`${w}: no monster swung in the game (played: ${a.played.join(",")})`);
  for (const k of ["walk", "shot", "melee"]) if (!a.played.includes(k)) throw new Error(`${w}: no ${k} played (${a.played.join(",")})`);
  if (P.errors.length) throw new Error(`${w}: browser errors:\n${P.errors.join("\n")}`);
  const st = await stats(p);
  log(`${w}: ${looks}`);
  log(`${w}: card on unit ${carded} (3D ${P.touch ? "tap" : "hover"} and FLAT), the bolt frozen at impact (${spell}), a swing frozen mid-lunge (${swing}), played ${[...new Set(a.played)].join(", ")}, most voxels ${a.maxVoxels}, draw calls ${st.drawCalls}, ${st.frameTriangles} triangles; while the monsters played: the board drew ${fps ? fps.board.toFixed(0) : "?"} frames a second, the page offered ${fps ? fps.page.toFixed(0) : "?"}`);
  await P.browser.close();
  return { fps, played: [...new Set(a.played)] };
}

/**
 * The board inside the arena pane as the action plays (the areaheal-390 picture showed it scrolled away under the menu):
 * at least 90% of its box between the pane's top and bottom, waiting out a smooth scroll first.
 */
async function boardInPane(p, what) {
  let f = 0;
  for (let i = 0; i < 20; i++) {
    f = await p.evaluate(() => {
      const pane = document.querySelector(".arena-pane").getBoundingClientRect();
      const b = document.querySelector(".arena3d").getBoundingClientRect();
      const top = Math.max(pane.top, 0), bottom = Math.min(pane.bottom, innerHeight);
      return Math.max(0, Math.min(b.bottom, bottom) - Math.max(b.top, top)) / Math.min(b.height, bottom - top);
    });
    if (f >= 0.9) return f;
    await sleep(100);
  }
  throw new Error(`${what}: only ${Math.round(f * 100)}% of the board is in the pane while the action plays`);
}

/**
 * Arena v2's Fireburst played for real (the wizard's FIREBURST button, the server's area entry and rolls), frozen just
 * after its fire bolt lands: shot arena-anim-blast-<w>.png.
 */
async function realBlast(P, w) {
  const p = P.page;
  for (let turn = 0; turn < 30; turn++) {
    if (await p.$("[data-summary]")) {
      // Over before the Fireburst came up (v2's balance pass ends the first game sooner): PLAY AGAIN, the same seat.
      log(`${w}: the arena ended (turn ${turn}) before a Fireburst: PLAY AGAIN`);
      await p.click(".arena-start button[data-start]");
      await p.waitForFunction(() => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready" && !document.querySelector("[data-summary]"), { timeout: 30_000 });
      await p.$eval(".arena3d", (e) => e.scrollIntoView({ block: "center" }));
      continue;
    }
    await p.waitForFunction(() => document.querySelector(".arena-strip.mine") || document.querySelector("[data-summary]"), { timeout: 30_000 });
    if (await p.$("[data-summary]")) continue;
    const did = await myTurn(p, () => p.evaluate(() => window.__commonsArena.pauseAt("area", 0.5)), "burst");
    if (process.env.ARENA_ANIM_DEBUG) log(`${w} blast turn ${turn}: ${did}, played ${(await anim(p)).played.slice(-6).join(",")}`);
    if (did === "burst" && await frozen(p, "area", 8000)) {
      const a = await anim(p);
      if (a.voxels < 40) throw new Error(`${w}: the real Fireburst drew only ${a.voxels} voxels`);
      await boardInPane(p, `${w} Fireburst`);
      await sleep(150);
      await p.screenshot({ path: join(outDir, `arena-anim-blast-${w}.png`) });
      await p.evaluate(() => window.__commonsArena.resume());
      await idle(p, `${w} after the Fireburst`);
      await finalWins(p, `${w} after the Fireburst`);
      return `a real Fireburst frozen at its blast (${a.voxels} voxels)`;
    }
    await p.evaluate(() => window.__commonsArena.resume());
    await idle(p, `${w} waiting for a Fireburst, turn ${turn}`);
  }
  throw new Error(`${w}: FIREBURST never came up in 30 turns`);
}

/**
 * Arena v2's Healing Circle played for real: seated as a cleric (beside Ren's cleric Wren), HEALING CIRCLE pressed the
 * first turn it is offered (heroes hurt within its radius), frozen at its ring: shot arena-anim-areaheal-<w>.png.
 */
async function realAreaHeal(base, w) {
  const P = await browserAt(`heal-${w}`, w < 700 ? { width: w, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { width: w, height: 900 });
  const p = P.page;
  await start(P, base, "cleric", "Bryn");
  for (let turn = 0; turn < 80; turn++) {
    if (await p.$("[data-summary]")) {
      // Over before the circle came up: PLAY AGAIN (the same seat, a new arena) and keep going.
      await p.click(".arena-start button[data-start]");
      await p.waitForFunction(() => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready" && !document.querySelector("[data-summary]"), { timeout: 30_000 });
      await p.$eval(".arena3d", (e) => e.scrollIntoView({ block: "center" }));
      continue;
    }
    if (!(await p.$(".arena-strip.mine"))) {
      // Not my turn yet (Wren or the monsters playing), or the arena just ended: look again.
      await p.waitForFunction(() => document.querySelector(".arena-strip.mine") || document.querySelector("[data-summary]"), { timeout: 30_000 });
      if (await p.$("[data-summary]")) continue;
    }
    const did = await myTurn(p, () => p.evaluate(() => window.__commonsArena.pauseAt("area", 0.55)), "circle");
    if (did === "circle" && await frozen(p, "area", 8000)) {
      const a = await anim(p);
      if (a.voxels < 40) throw new Error(`${w}: the real Healing Circle drew only ${a.voxels} voxels`);
      await boardInPane(p, `${w} Healing Circle`);
      await sleep(150);
      await p.screenshot({ path: join(outDir, `arena-anim-areaheal-${w}.png`) });
      await p.evaluate(() => window.__commonsArena.resume());
      await idle(p, `${w} after the Healing Circle`);
      await finalWins(p, `${w} after the Healing Circle`);
      if (P.errors.length) throw new Error(`${w} heal: browser errors:\n${P.errors.join("\n")}`);
      await P.browser.close();
      log(`${w}: a real Healing Circle frozen at its ring (${a.voxels} voxels)`);
      return;
    }
    await p.evaluate(() => window.__commonsArena.resume());
    await idle(p, `${w} waiting for a Healing Circle, turn ${turn}`);
  }
  throw new Error(`${w}: HEALING CIRCLE never came up in 80 turns`);
}

/**
 * Card #23 (5): REDUCE MOTION turned on mid-queue (a swing frozen, the camera in, more waiting): the camera snaps back,
 * the effects stop and the board catches up at once; then motion back on.
 */
async function reduceMidQueue(P, w) {
  const p = P.page;
  const before = await anim(p);
  if (before.camera < 0.99) throw new Error(`${w}: the camera isn't in on the frozen swing (${before.camera})`);
  const btn = await p.$('.arena-tools button[data-motion]');
  if (P.touch) await btn.tap(); else await btn.click();
  await p.waitForFunction(() => { const a = window.__commonsArena.stats().anim; return !a.pending && a.camera === 0 && a.voxels === 0 && !a.paused; }, { timeout: 3000, polling: 20 })
    .catch(async () => { throw new Error(`${w}: REDUCE MOTION mid-queue left ${JSON.stringify(await anim(p))}`); });
  await finalWins(p, `${w} after REDUCE MOTION mid-queue`);
  if (P.touch) await btn.tap(); else await btn.click();
  await p.waitForFunction(() => document.querySelector('.arena-tools button[data-motion]').getAttribute('aria-pressed') === 'false', { timeout: T });
  log(`${w}: REDUCE MOTION mid-queue (${before.pending} waiting, camera in): nothing left to play, camera back, no effect voxels, the board the server's`);
}

/**
 * Card #23 (5): at 390, the arena pane scrolled so the board's top is under the ARENA | STORY bar: every mode button
 * (3D, FLAT, FROM ABOVE, REDUCE MOTION) is whole below the bar, is what a tap at its middle hits, and taps without
 * touching the bar's ARENA | STORY tabs. Shot arena-anim-tools-390-<label>.png (ARENA_ANIM_LABEL, default after).
 */
async function toolsUnderBar(base) {
  const P = await browserAt('tools', { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const p = P.page;
  await start(P, base);
  await idle(p, 'tools');
  await p.evaluate(() => {
    const pane = document.querySelector('.arena-pane');
    const board = document.querySelector('.arena3d');
    pane.scrollTop += board.getBoundingClientRect().top - pane.getBoundingClientRect().top + 40;
  });
  await sleep(300);
  await p.screenshot({ path: join(outDir, `arena-anim-tools-390-${process.env.ARENA_ANIM_LABEL ?? 'after'}.png`) });
  const bad = await p.evaluate(() => {
    const bar = document.querySelector('.table-bar').getBoundingClientRect();
    // 2026-12-09 (ship 44): EXPAND (from 1280) and FULL SCREEN (not under 760) are display:none at 390 by design
    // (Arena.css); a button the page doesn't draw has no box to cover, so only drawn buttons are checked.
    return [...document.querySelectorAll('.arena-tools button')].filter((b) => b.getClientRects().length > 0).flatMap((b) => {
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const ok = r.top >= bar.bottom - 0.5 && r.height >= 43.5 && hit && (hit === b || b.contains(hit));
      return ok ? [] : [`${b.textContent.trim()} (top ${Math.round(r.top)}, bar ends ${Math.round(bar.bottom)}, hit ${hit?.className || hit?.tagName})`];
    });
  });
  if (bad.length) throw new Error(`390: mode buttons under the bar or covered: ${bad.join('; ')}`);
  const tab = () => p.$eval('.table-switch button[data-view="arena"]', (b) => b.getAttribute('aria-pressed'));
  for (const sel of ['[data-view3d="flat"]', '[data-view3d="3d"]', '[data-motion]', '[data-motion]']) {
    const b = await p.$(`.arena-tools button${sel}`);
    const box = await b.boundingBox();
    await p.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(250);
    if ((await tab()) !== 'true') throw new Error(`390: tapping ${sel} moved the ARENA | STORY tabs`);
  }
  if ((await p.$eval('.arena-board', (e) => e.dataset.mode)) !== '3d') throw new Error('390: FLAT then 3D by tap did not land on 3D');
  // FROM ABOVE (3D only), tapped where it is now, and back.
  for (let i = 0; i < 2; i++) {
    const above = await p.waitForFunction(() => [...document.querySelectorAll('.arena-tools button')].find((b) => b.textContent.trim() === 'FROM ABOVE'), { timeout: 30_000 });
    const box = await above.asElement().boundingBox();
    const was = await above.evaluate((b) => b.getAttribute('aria-pressed'));
    await p.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(250);
    if ((await above.evaluate((b) => b.getAttribute('aria-pressed'))) === was) throw new Error('390: FROM ABOVE did not take the tap');
    if ((await tab()) !== 'true') throw new Error('390: tapping FROM ABOVE moved the tabs');
  }
  if (P.errors.length) throw new Error(`tools: browser errors:\n${P.errors.join('\n')}`);
  await P.browser.close();
  log('390: the pane scrolled under the bar: 3D, FLAT, FROM ABOVE and REDUCE MOTION whole below it, each the element at its middle, each tap taken without touching ARENA | STORY');
}

async function reduced(base) {
  const P = await browserAt("reduce", { width: 1440, height: 900 }, { reduce: true });
  const p = P.page;
  await start(P, base);
  if ((await p.$eval(".arena-tools button[data-motion]", (b) => b.getAttribute("aria-pressed"))) !== "true") throw new Error("reduce: the browser's reduce didn't press REDUCE MOTION");
  if (!(await stats(p)).reducedMotion) throw new Error("reduce: the board isn't in reduced motion");
  let checked = false;
  for (let turn = 0; turn < 20 && !checked; turn++) {
    const before = (await anim(p)).played.length;
    const attacked = await myTurn(p);
    // The view lands, then the whole sequence (my bolt, the monsters' moves and blows) is near instant.
    await p.waitForFunction((n) => window.__commonsArena.stats().anim.played.length > n, { timeout: T, polling: 20 }, before);
    const t0 = Date.now();
    let maxCam = 0;
    while (Date.now() - t0 < 3000) {
      const a = await anim(p);
      maxCam = Math.max(maxCam, a.camera);
      if (!a.pending) break;
      await sleep(20);
    }
    const ms = Date.now() - t0;
    const a = await anim(p);
    if (a.pending) throw new Error("reduce: the sequence still playing 3 s after the view landed");
    if (maxCam > 0) throw new Error(`reduce: the fight camera moved (${maxCam})`);
    if (attacked) {
      const n = a.played.length - before;
      if (ms > 90 * n + 600) throw new Error(`reduce: ${n} events took ${ms} ms (near instant is ${90 * n} ms)`);
      log(`reduce: ${n} events played in ${ms} ms after the view landed, the camera still`);
      checked = true;
    }
    await idle(p, "reduce");
  }
  if (!checked) throw new Error("reduce: no attack in 20 turns");
  if (P.errors.length) throw new Error(`reduce: browser errors:\n${P.errors.join("\n")}`);
  await P.browser.close();
}

/**
 * Added with the arena v2 merge (2026-12-06): a game seated as the knight. The knight's first move frozen mid-walk
 * (pauseAt("walk", 0.5): a hex-hop) and its RAISE SHIELD frozen on its status (pauseAt("status", 0.5)), both real server
 * entries: shots arena-anim-walk-<w>.png and arena-anim-shield-<w>.png.
 */
async function realKnight(base, w) {
  const P = await browserAt(`knight-${w}`, w < 700 ? { width: w, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { width: w, height: 900 });
  const p = P.page;
  await start(P, base, "knight", "Mara");
  let walk = 0;
  let shield = 0;
  for (let turn = 0; turn < 40 && !(walk && shield); turn++) {
    if (await p.$("[data-summary]")) {
      await p.click(".arena-start button[data-start]");
      await p.waitForFunction(() => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready" && !document.querySelector("[data-summary]"), { timeout: 30_000 });
      await p.$eval(".arena3d", (e) => e.scrollIntoView({ block: "center" }));
      continue;
    }
    await p.waitForFunction(() => document.querySelector(".arena-strip.mine") || document.querySelector("[data-summary]"), { timeout: 30_000 });
    if (await p.$("[data-summary]")) continue;
    await idle(p, `${w} knight, my turn`);
    if (!walk) {
      await p.evaluate(() => window.__commonsArena.pauseAt("walk", 0.5));
      const moved = await p.evaluate(() => {
        const lit = document.querySelector(".arena-sr .hexmap polygon.lit-reach") ?? [...document.querySelectorAll(".arena-sr .hexmap polygon.lit")].at(-1);
        if (!lit) return false;
        lit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        return true;
      });
      if (moved && await frozen(p, "walk", 8000)) {
        const a = await anim(p);
        await boardInPane(p, `${w} knight's walk`);
        await sleep(150);
        await p.screenshot({ path: join(outDir, `arena-anim-walk-${w}.png`) });
        walk = a.voxels + 1;
      }
      await p.evaluate(() => window.__commonsArena.resume());
      await idle(p, `${w} after the knight's walk`);
    }
    const btn = !shield && await p.$('.arena-actions button[data-act="shield"]:not([disabled])');
    if (btn) {
      await p.evaluate(() => window.__commonsArena.pauseAt("status", 0.5));
      await btn.click();
      if (await frozen(p, "status", 8000)) {
        const a = await anim(p);
        if (a.voxels < 5) throw new Error(`${w}: Raise Shield froze with ${a.voxels} voxels drawn`);
        await boardInPane(p, `${w} Raise Shield`);
        await sleep(150);
        await p.screenshot({ path: join(outDir, `arena-anim-shield-${w}.png`) });
        shield = a.voxels;
      }
    } else {
      await myTurn(p);
    }
    await p.evaluate(() => window.__commonsArena.resume());
    await idle(p, `${w} knight after turn ${turn}`);
    await finalWins(p, `${w} knight after turn ${turn}`);
  }
  if (!walk) throw new Error(`${w}: the knight's walk never froze`);
  if (!shield) throw new Error(`${w}: RAISE SHIELD never froze on its status in 40 turns`);
  if (P.errors.length) throw new Error(`${w} knight: browser errors:\n${P.errors.join("\n")}`);
  await P.browser.close();
  log(`${w}: the knight's hex-hop walk frozen mid-walk, its Raise Shield frozen on its status (${shield} voxels)`);
}

let failed = false;
let server;
try {
  const port = await freePort();
  const dist = tmp("dist");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  const base = `http://127.0.0.1:${port}`;
  await settleGpu(base);
  if (process.env.ARENA_ANIM_ONLY === "blast") {
    const P = await browserAt("blast-1440", { width: 1440, height: 900 });
    await start(P, base, "wizard", "Ash");
    log(await realBlast(P, 1440));
    console.log("ARENA-ANIM PASS: blast only"); process.exit(0);
  }
  if (process.env.ARENA_ANIM_ONLY === "knight") { await realKnight(base, 1440); await realKnight(base, 390); console.log("ARENA-ANIM PASS: knight only"); process.exit(0); }
  if (process.env.ARENA_ANIM_ONLY === "heal") { await realAreaHeal(base, 1440); await realAreaHeal(base, 390); console.log("ARENA-ANIM PASS: heal only"); process.exit(0); }
  await toolsUnderBar(base);
  if (process.env.ARENA_ANIM_ONLY === "tools") { console.log("ARENA-ANIM PASS: tools only"); process.exit(0); }
  const r1440 = await full(base, 1440);
  const r390 = await full(base, 390);
  await realAreaHeal(base, 1440);
  await realAreaHeal(base, 390);
  await realKnight(base, 1440);
  await realKnight(base, 390);
  await reduced(base);
  console.log(`ARENA-ANIM PASS: at 1440 (mouse) and 390 (touch), full motion: the unit card on hover / tap in 3D and on FLAT, never taking a click; the wizard's bolt frozen at its impact with its burst and the fight camera in; a monster's swing frozen mid-lunge; ${r1440.played.join(", ")} played; the drawn units the server's after every turn; no browser errors; the board drew ${r1440.fps?.board.toFixed(0)} frames a second of the ${r1440.fps?.page.toFixed(0)} the page offered at 1440 (${r390.fps?.board.toFixed(0)} of ${r390.fps?.page.toFixed(0)} at 390). Reduced motion: near instant, the camera still. (${gpuNote}; shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("ARENA-ANIM FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file */ } }
}
process.exit(failed ? 1 : 0);
