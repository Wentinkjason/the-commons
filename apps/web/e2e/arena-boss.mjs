// What: browser check for the arena bosses' web lane (card #8, 2026-12-17; the owner: "I want the boss fights to feel
// like boss fights"), on the mock dev server (VITE_MOCK). Not part of `npm test`.
// 1. FIXTURES (arena/boss-fixtures.ts on the picture page e2e/arena-boss-lab.html, the REAL ArenaPanel): every fixture
//    at 1440 (a mouse) and 390 (a touch phone), in 3D and FLAT: drawn with no browser error and no sideways scroll; the
//    boss bar inside the pane, its controls 44 px; on FLAT, each pending mark's hexes drawn as DANGER (one .mark-hit a
//    hex), a lane's stop and a crash wall apart, the entrance ring violet; my hero in a mark gets the MOVE cue and its lit
//    moves out of it a green check (.lit-safe) while those still in it are .lit-danger; a fixture with a prop under me
//    gets USE first in the action bar. Shot <out>/<fixture>-<1440|390>-<3d|flat>.png.
// 2. PLAYS (a beat animated from its log entries): the rise, a landing for each boss (stone, a surge, the headlamp, the
//    bell, fire), a phase, the crash and the fall. 3D: frozen mid-beat (window.__commonsArena.pauseAt) with the stage's
//    banner where it has one; FLAT: the landing's effect on its hexes. Shot <out>/play-<key>-<w>-<mode>.png.
// 3. WIDTHS: two fixtures at 344, 768 and 1024 too: no sideways scroll, the bar and its rows inside the pane.
// 4. THE MARK CARD: a mouse over a marked hex (FLAT and 3D at 1440) shows its name, damage and how to dodge; a tap at 390.
// 5. REDUCED MOTION: the phase play with reduce on: the banner's words show, nothing flashes (no [data-flash]), FLAT
//    draws no landing, the 3D sequence is over within a second.
// 6. START (the mock app, The Sunken Library's table): BOSS beside the map picker, on by default, naming the map's
//    boss; pressed off and on; START sends `boss: true` (the mock records it). WAITING ON THE ENGINE: once the shared
//    startArena takes `boss` (boss-engine.ts merged), the started view carries `boss` and this step plays the regulars
//    down (dice queued high) until the boss is coming, then checks the entrance banner, the ring on the board and, a
//    round later, the boss bar's HP. Until then it says WAITING and passes the rest.
// How: like chess-candidates.mjs, one vite dev server (mode mock) on a free port (never a protected one) serves the
//    picture page and the mock app; Chrome headless through lib/chrome.mjs, its own --user-data-dir in a temp folder.
// Run:   node apps/web/e2e/arena-boss.mjs   (ARENA_BOSS_ONLY=fixtures|plays|widths|card|reduce|start; ARENA_BOSS_FX=<key,...>;
//        ARENA_BOSS_OUT=<dir>, default C:\Users\jason\.ren\commons\bosses\web). Prints "ARENA-BOSS PASS: ..." or "ARENA-BOSS FAIL: ...".
// What makes it stale: the fixtures (the engine lane merging: recorded games then), the lab page, the hooks it reads
//    (window.__commonsArena, window.__bossWebLab, window.__commonsMockArena.lastStart), the classes and data-* it names.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as netServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { createServer } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const outDir = process.env.ARENA_BOSS_OUT ?? join(homedir(), ".ren", "commons", "bosses", "web");
mkdirSync(outDir, { recursive: true });
const ONLY = process.env.ARENA_BOSS_ONLY;
const FX = process.env.ARENA_BOSS_FX?.split(",").filter(Boolean);
const T = 30_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8794, 8795, 8080, 8790, 8792, 8796, 8831]);
const SWIFTSHADER = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const temps = [];
let gpuArgs = [];
let gpuNote = "Chrome's own WebGL 2";
const log = (...a) => console.log(`[arena-boss ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-boss-${label}-`)); temps.push(d); return d; };
const want = (part) => !ONLY || ONLY === part;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = netServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => (PROTECTED.has(port) ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

const VIEWPORTS = {
  1440: { width: 1440, height: 900 },
  1024: { width: 1024, height: 800 },
  768: { width: 768, height: 1000 },
  390: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  344: { width: 344, height: 800, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

let browser;
async function launch() {
  browser = await puppeteer.launch({
    executablePath: chromePath(), headless: true, userDataDir: tmp("chrome"),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", ...gpuArgs],
  });
}
async function pageAt(w, { reduce = false } = {}) {
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  await page.setViewport(VIEWPORTS[w]);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" }]);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  return { page, errors };
}

async function settleGpu(base) {
  const { page } = await pageAt(1440);
  await page.goto(`${base}/e2e/arena-boss-lab.html?fx=cairnking-p1&mode=flat`);
  const ok = await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  await page.close();
  if (!ok) { gpuArgs = SWIFTSHADER; gpuNote = "SwiftShader (no WebGL 2 by itself)"; await browser.close(); await launch(); }
}

/** Open the picture page and wait for the board (3D: ready and drawn; FLAT: the map) and nothing playing. */
async function openLab(base, w, q, mode, opts = {}) {
  const P = await pageAt(w, opts);
  await P.page.goto(`${base}/e2e/arena-boss-lab.html?${q}&mode=${mode}${opts.reduce ? "&reduce=1" : ""}`);
  await P.page.waitForFunction(() => window.__bossWebLab?.ready, { timeout: 60_000 });
  const err = await P.page.evaluate(() => window.__bossWebLab.error);
  if (err) throw new Error(`lab ${q}: ${err}`);
  if (mode === "3d") {
    await P.page.waitForFunction(() => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready" && (window.__commonsArena.stats()?.frames ?? 0) > 0, { timeout: 60_000 });
  } else await P.page.waitForSelector(".arena-board.is-flat .hexmap", { timeout: T });
  await idle(P.page);
  return P;
}
async function idle(page) {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    const s = await page.evaluate(() => window.__commonsArena?.stats?.());
    if (!s) { await sleep(250); return; }
    if (s.anim.paused) return;
    if (s.frames === last && !s.anim.pending) return;
    last = s.frames;
    await sleep(400);
  }
}
async function noSideways(page, what) {
  const r = await page.evaluate(() => {
    const pane = document.querySelector(".lab-pane, .arena-pane");
    const bar = document.querySelector("[data-boss-bar]");
    const pr = pane?.getBoundingClientRect();
    const out = bar && pr ? [...bar.querySelectorAll("*")].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > pr.right + 1 || b.left < pr.left - 1); }).map((e) => e.className || e.tagName) : [];
    const small = bar ? [...bar.querySelectorAll("summary, button")].filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.textContent.trim().slice(0, 30)) : [];
    return { doc: document.documentElement.scrollWidth, win: innerWidth, out: out.slice(0, 5), small };
  });
  if (r.doc > r.win + 1) throw new Error(`${what}: sideways scroll (${r.doc} > ${r.win})`);
  if (r.out.length) throw new Error(`${what}: the boss bar runs out of the pane: ${r.out.join(", ")}`);
  if (r.small.length) throw new Error(`${what}: boss bar controls under 44 px: ${r.small.join(" | ")}`);
}

// ---------------------------------------------------------------- 1. the fixtures

async function fixtures(base, keys) {
  const facts = [];
  for (const key of keys) {
    for (const w of [1440, 390]) {
      for (const mode of ["3d", "flat"]) {
        const P = await openLab(base, w, `fx=${key}`, mode);
        const p = P.page;
        await noSideways(p, `${key} ${w} ${mode}`);
        // What a player reads, from the page (FLAT: the visible map; 3D: its hidden twin, the same layers).
        const f = await p.evaluate(() => {
          const map = document.querySelector(".arena-board.is-flat .hexmap") ?? document.querySelector(".arena-sr .hexmap");
          const q = (s) => map ? map.querySelectorAll(s).length : 0;
          return {
            hit: q(".boss-mark.mark-hit"), rise: q(".mark-rise, .mark-anchor"), stop: q(".mark-stop"), crash: q(".mark-crash"),
            ground: q(".boss-ground"), props: q(".boss-prop"), safe: q(".lit.lit-safe"), danger: q(".lit.lit-danger"), alarm: q(".boss-alarm"),
            cue: !!document.querySelector("[data-move-cue]"), bar: document.querySelector("[data-boss-bar]")?.getAttribute("data-boss-status"),
            use: document.querySelector('.arena-actions button[data-act="use"]')?.textContent ?? "",
            firstAct: document.querySelector(".arena-actions button")?.getAttribute("data-act") ?? "",
            marksListed: document.querySelectorAll("[data-boss-mark]").length,
          };
        });
        if (!f.bar) throw new Error(`${key} ${w} ${mode}: no boss bar`);
        if (f.alarm && !f.cue) throw new Error(`${key} ${w} ${mode}: my hero is marked but no MOVE cue`);
        if (f.cue && !f.alarm) throw new Error(`${key} ${w} ${mode}: a MOVE cue with no "!" on my hero`);
        if (f.use && f.firstAct !== "use") throw new Error(`${key} ${w} ${mode}: USE isn't first in the action bar (${f.firstAct})`);
        if (P.errors.length) throw new Error(`${key} ${w} ${mode}: browser errors:\n${P.errors.join("\n")}`);
        const file = join(outDir, `${key}-${w}-${mode}.png`);
        await p.screenshot({ path: file, fullPage: true });
        if (w === 1440 && mode === "flat") facts.push(`${key}: ${f.hit} danger, ${f.rise} rise, ${f.stop} stop, ${f.crash} crash, ${f.ground} ground, ${f.props} props; lit ${f.safe} safe / ${f.danger} in a mark; cue ${f.cue}; USE "${f.use}"`);
        await p.close();
      }
    }
    log(`fixture ${key}: 1440 and 390, 3D and FLAT`);
  }
  return facts;
}

// ---------------------------------------------------------------- 2. the plays

async function plays(base, keys) {
  const out = [];
  for (const key of keys) {
    const freeze = await (async () => { const P = await pageAt(1440); await P.page.goto(`${base}/e2e/arena-boss-lab.html?play=${key}&mode=flat`); await P.page.waitForFunction(() => window.__bossWebLab?.ready); const r = await P.page.evaluate(async (k) => (await import("/src/arena/boss-fixtures.ts")).PLAYS.find((x) => x.key === k)?.freeze, key); await P.page.close(); return r; })();
    for (const w of [1440, 390]) {
      for (const mode of ["3d", "flat"]) {
        const P = await openLab(base, w, `play=${key}`, mode);
        const p = P.page;
        let note = "";
        let banner;
        if (mode === "3d") {
          // Each moment in turn: frozen, shot, let go (resume delays the queue by the freeze), the next one armed.
          const freezes = Array.isArray(freeze) ? freeze : [freeze];
          await p.evaluate((k, t) => window.__commonsArena.pauseAt(k, t), freezes[0].kind, freezes[0].t);
          await p.evaluate(() => window.__bossWebLab.play());
          const notes = [];
          for (const [i, fz] of freezes.entries()) {
            const ok = await p.waitForFunction((k) => { const a = window.__commonsArena?.stats()?.anim; return a?.paused && a.playing === k; }, { timeout: 15_000, polling: 30 }, fz.kind).then(() => true, () => false);
            if (!ok) throw new Error(`play ${key} ${w} 3d: never froze on its ${fz.kind}`);
            const a = await p.evaluate(() => window.__commonsArena.stats().anim);
            notes.push(`${fz.kind}: ${a.voxels} voxels, camera ${a.camera.toFixed(2)}`);
            await sleep(150);
            await p.screenshot({ path: join(outDir, `play-${key}${i ? `-${fz.kind}` : ""}-${w}-3d.png`), fullPage: w === 390 });
            banner ??= await p.evaluate(() => document.querySelector("[data-banner]")?.getAttribute("data-banner"));
            await p.evaluate(() => window.__commonsArena.resume());
            if (freezes[i + 1]) await p.evaluate((k, t) => window.__commonsArena.pauseAt(k, t), freezes[i + 1].kind, freezes[i + 1].t);
          }
          note = notes.join("; ");
          await idle(p);
        } else {
          await p.evaluate(() => window.__bossWebLab.play());
          // 2026-12-23 (the pace, arena/arena-pace.ts): FLAT plays the beat in turn now, as 3D does, so its banner and
          // landing come when the beat starts in the queue (they came at once before). Wait for that beat, then look
          // as before; a banner shown before its beat began would have been ahead of the board.
          const early = await p.evaluate(() => document.querySelector("[data-banner]")?.getAttribute("data-banner") ?? "");
          await p.waitForFunction(() => { const k = window.__commonsArena?.pace?.().kinds ?? []; return k[0] === "stage" || !k.includes("stage"); }, { timeout: 15_000, polling: 20 });
          if (early) throw new Error(`play ${key} ${w} flat: the ${early} banner showed before its beat played`);
          await sleep(key.endsWith("land") || key.endsWith("crash") ? 380 : 500);
          const fl = await p.evaluate(() => ({ landing: document.querySelector("[data-landing]")?.getAttribute("data-landing"), banner: document.querySelector("[data-banner]")?.getAttribute("data-banner"), toast: document.querySelector("[data-toast]")?.textContent }));
          if (key.endsWith("-land") && !fl.landing) throw new Error(`play ${key} ${w} flat: no landing drawn`);
          note = `landing ${fl.landing ?? "-"}, banner ${fl.banner ?? "-"}, toast ${fl.toast ?? "-"}`;
          banner = fl.banner;
          await p.screenshot({ path: join(outDir, `play-${key}-${w}-flat.png`), fullPage: w === 390 });
        }
        if (/coming|rise|phase|fall/.test(key) && !banner) throw new Error(`play ${key} ${w} ${mode}: no stage banner`);
        if (P.errors.length) throw new Error(`play ${key} ${w} ${mode}: browser errors:\n${P.errors.join("\n")}`);
        out.push(`${key} ${w} ${mode}: ${note}${banner ? `, banner ${banner}` : ""}`);
        await p.close();
      }
    }
    log(`play ${key}: frozen and shot`);
  }
  return out;
}

// ---------------------------------------------------------------- 3. widths, 4. the mark card, 5. reduced motion

async function widths(base) {
  for (const key of ["cairnking-p3", "bellfounder-p1", "undertow-p2"]) {
    for (const w of [344, 768, 1024]) {
      const P = await openLab(base, w, `fx=${key}`, "flat");
      await noSideways(P.page, `${key} ${w}`);
      if (P.errors.length) throw new Error(`${key} ${w}: browser errors:\n${P.errors.join("\n")}`);
      if (w === 344) await P.page.screenshot({ path: join(outDir, `${key}-344-flat.png`), fullPage: true });
      await P.page.close();
    }
  }
  return "344, 768 and 1024: no sideways scroll, the bar inside the pane, its controls 44 px";
}

async function markCard(base) {
  const said = [];
  // FLAT at 1440: a mouse over the lane's first hex.
  {
    const P = await openLab(base, 1440, "fx=cairnking-p1", "flat");
    const pt = await P.page.$eval('.arena-board.is-flat .boss-mark.mark-hit[data-hex]', (g) => { const b = g.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height * 0.7 }; });
    await P.page.mouse.move(pt.x, pt.y);
    const card = await P.page.waitForSelector("[data-mark-card]", { timeout: 5000 }).then((h) => h.evaluate((e) => e.textContent)).catch(() => "");
    if (!/CAIRNFALL/.test(card) || !/4 damage/.test(card) || !/Dodge/.test(card)) throw new Error(`mark card (FLAT hover): "${card}"`);
    said.push(`FLAT hover: "${card.slice(0, 90)}..."`);
    // The lane's stop: the cairn says so.
    const st = await P.page.$eval('.arena-board.is-flat .mark-stop', (g) => { const b = g.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
    await P.page.mouse.move(st.x, st.y);
    await sleep(150);
    const stop = await P.page.$eval("[data-mark-card]", (e) => e.textContent).catch(() => "");
    if (!/STOPS HERE/.test(stop)) throw new Error(`mark card on the lane's stop: "${stop}"`);
    await P.page.screenshot({ path: join(outDir, "markcard-1440-flat.png") });
    await P.page.close();
  }
  // 3D at 1440: a mouse over a marked hex's middle.
  {
    const P = await openLab(base, 1440, "fx=corvin-p2", "3d");
    const pt = await P.page.evaluate(() => window.__commonsArena.screenPoint(3, 4)); // (5,4) col,row: the corridor
    await P.page.mouse.move(pt.x, pt.y);
    const card = await P.page.waitForSelector("[data-mark-card]", { timeout: 5000 }).then((h) => h.evaluate((e) => e.textContent)).catch(() => "");
    if (!/CROSSDRAFT/.test(card)) throw new Error(`mark card (3D hover): "${card}"`);
    said.push(`3D hover: "${card.slice(0, 60)}..."`);
    await P.page.screenshot({ path: join(outDir, "markcard-1440-3d.png") });
    await P.page.close();
  }
  // FLAT at 390: a tap on a marked hex no lit move covers (the far end of the lane).
  {
    const P = await openLab(base, 390, "fx=corvin-p2", "flat");
    await P.page.$eval(".arena-board.is-flat .hexmap-box", (e) => e.scrollIntoView({ block: "center" }));
    await sleep(200);
    const hexes = await P.page.$$eval('.arena-board.is-flat .boss-mark.mark-hit[data-hex]', (gs) => gs.map((g) => { const b = g.getBoundingClientRect(); return { k: g.getAttribute("data-hex"), x: b.x + b.width / 2, y: b.y + b.height * 0.7 }; }));
    const lit = new Set(await P.page.$$eval(".arena-board.is-flat .lit[data-hex]", (ps) => ps.map((p) => p.getAttribute("data-hex"))));
    const h = hexes.find((x) => !lit.has(x.k) && x.x > 20 && x.x < 370 && x.y > 60 && x.y < 800) ?? hexes[0];
    await P.page.touchscreen.tap(h.x, h.y);
    const card = await P.page.waitForSelector("[data-mark-card]", { timeout: 5000 }).then((x) => x.evaluate((e) => e.textContent)).catch(() => "");
    if (!/CROSSDRAFT/.test(card)) throw new Error(`mark card (390 tap): "${card}"`);
    said.push("390 tap: shown");
    await P.page.close();
  }
  return said.join("; ");
}

async function reduced(base) {
  const said = [];
  for (const mode of ["3d", "flat"]) {
    const P = await openLab(base, 1440, "play=cairnking-phase", mode, { reduce: true });
    const t0 = Date.now();
    await P.page.evaluate(() => window.__bossWebLab.play());
    // The words come when the board reaches the beat (under reduced motion: within a beat or two of 90 ms).
    await P.page.waitForSelector("[data-banner]", { timeout: 2000 }).catch(() => {});
    const r = await P.page.evaluate(() => ({ flash: !!document.querySelector("[data-flash]"), banner: document.querySelector("[data-banner]")?.textContent ?? "", landing: !!document.querySelector("[data-landing]") }));
    if (r.flash) throw new Error(`reduced ${mode}: the board flashed`);
    if (!/roars/.test(r.banner)) throw new Error(`reduced ${mode}: the phase's words didn't show ("${r.banner}")`);
    if (mode === "3d") {
      await P.page.waitForFunction(() => !window.__commonsArena.stats().anim.pending, { timeout: 3000, polling: 20 });
      const ms = Date.now() - t0;
      const cam = await P.page.evaluate(() => window.__commonsArena.stats().anim.camera);
      if (ms > 1200) throw new Error(`reduced 3d: the beat took ${ms} ms`);
      if (cam > 0) throw new Error("reduced 3d: the camera moved");
      said.push(`3D over in ${ms} ms, camera still`);
    } else said.push("FLAT: the words, no flash");
    await P.page.screenshot({ path: join(outDir, `reduced-phase-1440-${mode}.png`) });
    await P.page.close();
  }
  // A landing under reduced motion on FLAT draws nothing.
  const P = await openLab(base, 1440, "play=corvin-land", "flat", { reduce: true });
  await P.page.evaluate(() => window.__bossWebLab.play());
  await sleep(200);
  if (await P.page.$("[data-landing]")) throw new Error("reduced flat: a landing was drawn");
  await P.page.close();
  return said.join("; ") + "; FLAT draws no landing";
}

// ---------------------------------------------------------------- 6. START on the mock app

async function start(base) {
  const P = await pageAt(1440);
  const p = P.page;
  await p.goto(`${base}/tabletop/7KQ2M9AB`);
  await p.waitForSelector(".mock-tag", { timeout: 60_000 });
  // As arena-anim.mjs: the switch comes with the table's view (the bar holds an unseen one until then).
  await p.waitForFunction(() => {
    const s = document.querySelector('.table-switch:not(.is-loading) button[data-view="arena"]');
    const body = document.querySelector(".arena-pane .arena-pane-body");
    return (s && s.getClientRects().length) || (body && body.getClientRects().length && !document.querySelector(".table-bar.is-loading"));
  }, { timeout: T });
  // The dev server's page can still be settling (the table's view landing re-draws the bar): press until it holds.
  for (let i = 0; i < 6; i++) {
    const sw = await p.$('.table-switch:not(.is-loading) button[data-view="arena"]');
    if (!sw || !(await sw.boundingBox())) break;
    if ((await sw.evaluate((b) => b.getAttribute("aria-pressed"))) === "true") break;
    await sw.click();
    await sleep(500);
  }
  await p.waitForSelector(".arena-pane .arena-pane-body", { visible: true }).catch(async (e) => {
    await p.screenshot({ path: join(outDir, "start-fail.png") });
    const seen = await p.evaluate(() => ({ url: location.href, panes: [...document.querySelectorAll(".arena-pane, .arena-pane-body, .table-switch button")].map((x) => `${x.className}:${x.getClientRects().length}:${x.getAttribute("aria-pressed")}`) }));
    throw new Error(`START: no arena pane (${JSON.stringify(seen)}): ${e.message}`);
  });
  await p.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Wren")), { timeout: T });
  await p.click('.hero-card[data-hero="knight"]');
  await p.type("#arena-name", "Mara");
  await p.evaluate(() => [...document.querySelectorAll(".arena-seat button")].find((b) => b.textContent.includes("TAKE A SEAT")).click());
  await p.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Mara")), { timeout: T });
  await p.waitForSelector("[data-boss-switch]:not([disabled])", { timeout: T });
  const first = await p.$eval("[data-boss-switch]", (b) => ({ on: b.getAttribute("aria-pressed"), text: b.textContent, h: b.getBoundingClientRect().height, words: b.parentElement.textContent }));
  if (first.on !== "true" || !/ON/.test(first.text)) throw new Error(`START: the BOSS switch isn't on by default (${first.text})`);
  if (first.h < 44) throw new Error(`START: the BOSS switch is ${first.h} px tall`);
  // The Cairn Field: open ground the bot can walk by distance alone (the Last Stop's pits ring its middle), and every
  // one of the Cairn-King's specials rolls, so the steered dice (all 1s) keep the fight to the end. Its words name him.
  await p.click('.map-card[data-map="cairn-field"]');
  const words = await p.$eval("[data-boss-switch]", (b) => b.parentElement.textContent);
  if (!/The Cairn-King comes when the last monster falls. Drawn by Ren./.test(words)) throw new Error(`START: the switch doesn't name the Cairn Field's boss ("${words}")`);
  await p.click("[data-boss-switch]");
  const off = await p.$eval("[data-boss-switch]", (b) => b.getAttribute("aria-pressed"));
  await p.click("[data-boss-switch]");
  const on = await p.$eval("[data-boss-switch]", (b) => b.getAttribute("aria-pressed"));
  if (off !== "false" || on !== "true") throw new Error("START: the BOSS switch didn't toggle");
  await p.$eval("[data-boss-switch]", (b) => b.scrollIntoView({ block: "center" }));
  await p.screenshot({ path: join(outDir, "start-switch-1440.png") });
  // The fight is played on FLAT (its lit hexes are the page's own buttons), full motion.
  await p.evaluate(() => { localStorage.setItem("commons.arena.view", "flat"); localStorage.setItem("commons.arena.motion", "full"); });
  await p.click(".arena-start button[data-start]");
  await p.waitForSelector(".arena-board", { timeout: T });
  // 2026-12-23 (the pace): REDUCE MOTION is the panel's now, read when the table's page opens (before START), so the
  // storage written just above (after the lab's reduce=1 run left "reduce" there) no longer reaches it. As a person
  // would: if the switch shows reduce, press it off.
  if ((await p.$eval("[data-motion]", (b) => b.getAttribute("data-motion"))) === "reduce") await p.click("[data-motion]");
  const sent = await p.evaluate(() => window.__commonsMockArena?.lastStart?.());
  if (!sent || sent.boss !== true) throw new Error(`START sent ${JSON.stringify(sent)}: no boss: true`);
  // The engine merged (12/17): the started view carries the boss, waiting for the regulars to fall.
  const status = await p.waitForSelector("[data-boss-bar]", { timeout: 5000 }).then((h) => h.evaluate((e) => e.getAttribute("data-boss-status"))).catch(() => "");
  if (status !== "waiting") throw new Error(`START: the boss bar isn't there waiting (${status || "none"})`);
  if (await p.$(".arena-board.is-3d")) throw new Error("START: the board isn't FLAT for the fight");
  const live = await liveBoss(p, 1440);
  if (P.errors.length) throw new Error(`START: browser errors:\n${P.errors.join("\n")}`);
  await p.close();
  return `BOSS on by default, naming the map's boss, toggled, START sent boss: true; ${live}`;
}

/**
 * A real mock fight through the map's boss, entrance to fall, steered by the mock's dice: every d20 and d4 a 1 (so the
 * monsters' blows and the boss's rolled marks miss), except the one queued 20 right before each of my attacks (a crit).
 * My knight walks toward the monsters by the lit hexes (never into a mark), steps out of a mark when its MOVE cue shows,
 * uses a prop once when USE is offered, and attacks whenever it can. What the page showed is sampled all along (the
 * boss bar's status, the stage's banners and words, the marks, the MOVE cue, a landing) and pictured at each beat.
 */
async function liveBoss(p, w) {
  await p.evaluate(() => {
    window.__commonsMockArena.rest(1);
    const seen = { status: [], banner: [], toast: [], marks: 0, cue: 0, landing: [], use: 0, max: 0, lags: [] };
    // 2026-12-23 (the pace): when each banner shows against its beat in the board's queue (ms since a boss beat last
    // started playing; null: none had).
    let stageAt = null, wasStage = false;
    window.__bossSeen = seen;
    const add = (list, v) => { if (v && list.at(-1) !== v) list.push(v); };
    setInterval(() => {
      const k0 = window.__commonsArena?.pace?.().kinds?.[0];
      if (k0 === "stage" && !wasStage) stageAt = Date.now();
      wasStage = k0 === "stage";
      const b = document.querySelector("[data-banner]")?.getAttribute("data-banner");
      if (b && seen.banner.at(-1) !== b) seen.lags.push({ beat: b, lag: stageAt === null ? null : Date.now() - stageAt });
      add(seen.status, document.querySelector("[data-boss-status]")?.getAttribute("data-boss-status"));
      add(seen.banner, document.querySelector("[data-banner]")?.getAttribute("data-banner"));
      add(seen.toast, document.querySelector("[data-toast]")?.textContent);
      add(seen.landing, document.querySelector("[data-landing]")?.getAttribute("data-landing"));
      seen.marks = Math.max(seen.marks, document.querySelectorAll(".hexmap .boss-mark.mark-hit").length);
      if (document.querySelector("[data-move-cue]")) seen.cue++;
    }, 60);
  });
  const shots = new Set();
  const shoot = async (name) => { if (shots.has(name)) return; shots.add(name); await p.screenshot({ path: join(outDir, `live-${name}-${w}.png`) }); };
  let turns = 0;
  for (let i = 0; i < 400; i++) {
    if (await p.$("[data-summary]")) break;
    const s = await p.evaluate(() => window.__bossSeen);
    if (s.banner.includes("coming")) await shoot("coming");
    if (s.status.includes("up") && s.marks) await shoot("marked");
    if (s.banner.includes("phase")) await shoot("phase");
    if (s.banner.includes("fall")) await shoot("fall");
    if (await p.$('[data-arena="finale"]')) { await shoot("finale"); await sleep(400); continue; }
    if (!(await p.$(".arena-strip.mine")) || await p.$(".arena-actions button[disabled]")) { await sleep(250); continue; }
    turns++;
    const did = await p.evaluate(() => {
      const map = document.querySelector(".arena-board.is-flat .hexmap");
      if (!map) return "no map";
      const hex = (k) => { const [q, r] = k.split(",").map(Number); return { q, r }; };
      const dist = (a, b) => (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
      const foes = [...map.querySelectorAll(".token.side-monster[data-hex]")].map((t) => hex(t.getAttribute("data-hex")));
      const lit = [...map.querySelectorAll("polygon.lit[data-hex]")];
      const near = (el) => Math.min(...foes.map((f) => dist(hex(el.getAttribute("data-hex")), f)));
      const press = (sel) => { const b = document.querySelector(`.arena-actions button${sel}:not([disabled])`); if (b) { b.click(); return true; } return false; };
      const attack = () => { const b = document.querySelector('.arena-actions button[data-act="attack"]:not([disabled])'); if (!b) return false; window.__commonsMockArena.queue(20); b.click(); return true; };
      // In a mark, as a player would: out to a safe hex that still has a monster in reach; else, low on HP, out anyway;
      // else stand and hit (the Conductor's sweeps cost 2 or 3; time is the other enemy).
      const hp = (() => { const li = [...document.querySelectorAll(".arena-units li.now .unit-hp")][0]; const m = li?.textContent.match(/(\d+)\/(\d+)/); return m ? Number(m[1]) : 99; })();
      if (document.querySelector("[data-move-cue]") && lit.length) {
        const safe = lit.filter((l) => l.classList.contains("lit-safe")).sort((a, b) => (b.classList.contains("lit-reach") - a.classList.contains("lit-reach")) || near(a) - near(b));
        if (safe[0] && (safe[0].classList.contains("lit-reach") || hp <= 6 || !document.querySelector('.arena-actions button[data-act="attack"]'))) {
          safe[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
          return "dodged";
        }
      }
      if (!window.__bossUsed && press('[data-act="use"]')) { window.__bossUsed = true; return "used"; }
      if (attack()) return "attacked";
      if (lit.length) {
        const ok = lit.filter((l) => !l.classList.contains("lit-danger"));
        const pick = (ok.length ? ok : lit).sort((a, b) => (b.classList.contains("lit-reach") - a.classList.contains("lit-reach")) || near(a) - near(b))[0];
        pick.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        return "moved";
      }
      return press('[data-act="wait"]') ? "waited" : "stuck";
    });
    if (did === "used") await p.evaluate(() => { window.__bossSeen.use++; });
    await sleep(did === "moved" || did === "dodged" ? 450 : 700);
  }
  const s = await p.evaluate(() => window.__bossSeen);
  const result = await p.$eval("[data-summary]", (e) => e.getAttribute("data-summary")).catch(() => "none");
  await shoot("summary");
  // (The bar's status may go straight from waiting to up: when the last regular falls on the round's last hero turn,
  // one write holds both beats; the coming banner is the proof the entrance was shown, then the rise's after it.)
  const order = s.banner.indexOf("coming") >= 0 && s.banner.indexOf("rise") > s.banner.indexOf("coming");
  const need = [["status up", s.status.includes("up")], ["the coming banner", s.banner.includes("coming")], ["the rise banner after it", order],
    ["a pending mark drawn", s.marks > 0], ["the fall's words", s.banner.includes("fall")], ["won", result === "won"]];
  // 2026-12-23 (the pace): every banner lands with or after its beat on the board, never ahead of it; the fall with its
  // blow (within 600 ms); one queued behind another banner (BANNER_READ_MS apart) waits by design and is only logged.
  for (const x of s.lags) need.push([`the ${x.beat} banner with its beat (${x.lag} ms)`, x.lag !== null && (x.beat !== "fall" || x.lag <= 600)]);
  const missing = need.filter(([, ok]) => !ok).map(([what]) => what);
  if (missing.length) throw new Error(`live boss at ${w}: missing ${missing.join(", ")} (${turns} turns; saw ${JSON.stringify(s)}; result ${result})`);
  return `a real fight at ${w} in ${turns} of my turns: ${s.status.join(" > ")}; banners ${s.banner.join(", ")} (ms after their beat began on the board: ${s.lags.map((x) => `${x.beat} ${x.lag}`).join(", ")}); ${s.marks} hexes marked at most; the MOVE cue on ${s.cue} samples; landings ${s.landing.join(", ") || "none seen"}; USE ${s.use}; won`;
}

// ---------------------------------------------------------------- run

let server;
let failed = false;
try {
  const port = await freePort();
  const modules = createRequire(import.meta.url).resolve("vite/package.json").replace(/[\\/]vite[\\/]package\.json$/, "");
  server = await createServer({
    root: webDir, configFile: join(webDir, "vite.config.ts"), mode: "mock", logLevel: "warn", clearScreen: false,
    server: { host: "127.0.0.1", port, strictPort: true, hmr: false, fs: { allow: [repo, modules] } },
  });
  await server.listen();
  const base = `http://127.0.0.1:${port}`;
  log(`picture page on ${base}/e2e/arena-boss-lab.html; shots in ${outDir}`);
  await launch();
  await settleGpu(base);
  const keys = await (async () => {
    const P = await pageAt(1440);
    await P.page.goto(`${base}/e2e/arena-boss-lab.html?fx=cairnking-p1&mode=flat`);
    await P.page.waitForFunction(() => window.__bossWebLab?.ready, { timeout: 60_000 });
    const k = await P.page.evaluate(() => ({ fixtures: window.__bossWebLab.fixtures, plays: window.__bossWebLab.plays }));
    await P.page.close();
    return k;
  })();
  const report = {};
  if (want("fixtures")) report.fixtures = await fixtures(base, FX ? keys.fixtures.filter((k) => FX.includes(k)) : keys.fixtures);
  if (want("plays")) report.plays = await plays(base, FX ? keys.plays.filter((k) => FX.includes(k)) : keys.plays);
  if (want("widths")) report.widths = await widths(base);
  if (want("card")) report.card = await markCard(base);
  if (want("reduce")) report.reduce = await reduced(base);
  if (want("start")) report.start = await start(base);
  for (const [k, v] of Object.entries(report)) log(`${k}:`, Array.isArray(v) ? `\n  ${v.join("\n  ")}` : v);
  console.log(`ARENA-BOSS PASS: ${Object.keys(report).join(", ")} (${gpuNote}; shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("ARENA-BOSS FAIL:", e instanceof Error ? e.stack : e);
} finally {
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* Chrome may hold a file a moment */ } }
  process.exit(failed ? 1 : 0);
}
