// What: browser check for the Warden (2026-12-10, card #12, the owner's design) on the mock bundle (VITE_MOCK, The
// Sunken Library's table, Ren's cleric Wren playing its own turns). Not part of `npm test`.
// At 1440 (a mouse, the 3D board) and at 390 (a touch phone, FLAT), full motion forced on:
// 1. The hero picker has the WARDEN card (its kit: Resurrection, Guard, Bubble (bonus)); TAKE A SEAT as the Warden
//    (Ward), START. Shot warden-picker-<w>.png.
// 2. Each of my turns, in this order:
//    - BUBBLE (the bonus) on the first hero offered, once: the bubble's dome is drawn on that hero (the FLAT map, or in 3D
//      the board's hidden FLAT twin: [data-bubble]); shot warden-bubble-<w>.png (the buttons and the board).
//    - GUARD, once, when a hero stands next to me (walking next to Wren first when I can): the shield mark is drawn on it
//      ([data-guarded]); shot warden-guard-<w>.png.
//    - Once both are done, the mock's dice go to 20 (every monster crits) until Wren is down, then back to random.
//    - RESURRECTION when offered: the button names the fallen hero, the FLAT map draws it lying in a gold ring
//      ([data-rez-target]; shot warden-rez-offered-<w>.png); at 1440 the 3D rise is frozen mid-way (pauseAt("raise",
//      0.45); shot warden-rise-3d-1440.png); then Wren stands on the board again (warden-rez-<w>.png).
//    - Otherwise ATTACK the first target in reach (moving into reach first), else WAIT.
//    A game that ends before all three: PLAY AGAIN (at most 4 games).
// 3. No browser errors; at 1440 the 3D board's units are the server's after each turn.
// How: binds NO fixed port (a free one, never a protected one); Chrome headless through lib/chrome.mjs.
// Run:   node apps/web/e2e/warden.mjs        Prints "WARDEN PASS: ..." or "WARDEN FAIL: ...".
// Output: apps/web/e2e/out/warden/ (never committed).
// What makes it stale: the hooks (window.__commonsArena pauseAt/resume/stats/placed, window.__commonsMockArena
// rest/clear), the buttons' data-act (bubble, guard, resurrect, attack, wait), the mock table's id (7KQ2M9AB).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const outDir = fileURLToPath(new URL("./out/warden/", import.meta.url));
mkdirSync(outDir, { recursive: true });
const T = 20_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796, 8831]);
const temps = [];
const log = (...a) => console.log(`[warden ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-warden-${label}-`)); temps.push(d); return d; };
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

/** Wait for the board to settle: the 3D board's frames stop (a pause resumed), or FLAT after a short beat. */
async function idle(page, what, flat) {
  if (flat) { await sleep(700); return; }
  let last = -1;
  for (let i = 0; i < 60; i++) {
    const s = await stats(page);
    if (!s && await page.$("[data-summary]")) return;
    if (s?.anim.paused) { await page.evaluate(() => window.__commonsArena.resume()); last = -1; await sleep(100); continue; }
    if (s && s.frames === last && !s.anim.pending) return;
    last = s?.frames ?? -1;
    await sleep(500);
  }
  throw new Error(`${what}: the board kept drawing`);
}

async function finalWins(page, what) {
  if (!(await page.evaluate(() => !!window.__commonsArena?.placed)) || await page.$("[data-summary]")) return;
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

/** The pane (board and buttons) as one shot. */
async function shotPane(p, file) {
  const pane = await p.$(".arena-pane .arena-pane-body");
  await pane.screenshot({ path: join(outDir, file) });
}

/** Wren's unit number and hex, from the map's tokens (any hexmap: FLAT or the 3D board's twin); undefined while down. */
const wren = (p) => p.evaluate(() => {
  const t = [...document.querySelectorAll(".hexmap .token")].find((x) => (x.getAttribute("aria-label") ?? "").toLowerCase().includes("wren"));
  return t ? { unit: t.dataset.unit, hex: t.dataset.hex } : undefined;
});

/** Move (by the map's lit hexes) to a hex within `within` of `hex` ("q,r"), the nearest such first. False when none is lit. */
const walkNear = (p, hex, within) => p.evaluate((h, w) => {
  const [q, r] = h.split(",").map(Number);
  const d = (k) => { const [a, b] = k.split(",").map(Number); return Math.max(Math.abs(a - q), Math.abs(b - r), Math.abs(a + b - q - r)); };
  const lit = [...document.querySelectorAll(".hexmap polygon.lit")].filter((x) => d(x.dataset.hex) <= w && d(x.dataset.hex) > 0)
    .sort((x, y) => d(x.dataset.hex) - d(y.dataset.hex))[0];
  if (!lit) return false;
  lit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  return true;
}, hex, within);

async function run(browser, base, width) {
  const flat = width < 768;
  const p = await browser.newPage();
  await p.setViewport(flat ? { width, height: 844, isMobile: true, hasTouch: true } : { width, height: 900 });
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
  const card = await p.waitForSelector('.hero-card[data-hero="warden"]', { visible: true });
  const kit = await card.$eval('[data-kit="warden"]', (e) => e.textContent);
  if (kit !== "Resurrection · Guard · Bubble (bonus)") throw new Error(`the Warden card's kit: ${kit}`);
  await card.click();
  await p.type("#arena-name", "Ward");
  await card.evaluate((e) => e.scrollIntoView({ block: "center" }));
  await sleep(200);
  await p.screenshot({ path: join(outDir, `warden-picker-${width}.png`) });
  await clickText(p, ".arena-seat button", "TAKE A SEAT");
  // My seat on AT THE TABLE ([data-seats], "Ward (Jason): Warden"), never the NPC picker's rows: they share .arena-seats,
  // and their class list's "Warden" contains "Ward", so a loose match let START be pressed while TAKE A SEAT still ran.
  await p.waitForFunction(() => [...document.querySelectorAll(".arena-seats[data-seats] li:not(.arena-npc-seat)")].some((li) => li.textContent.includes("Ward (")), { timeout: T });
  await p.waitForSelector(".arena-start button[data-start]:not([disabled])", { timeout: T });

  const done = { bubble: false, guard: false, rez: false };
  let games = 0;
  while (games < 4 && !(done.bubble && done.guard && done.rez)) {
    games++;
    await p.click(".arena-start button[data-start]");
    if (flat) {
      await p.waitForSelector(".arena-board .hexmap", { timeout: 30_000 });
      if (await p.$('.arena-tools button[data-view3d="flat"]')) await toView(p, "flat");
    } else {
      await p.waitForFunction(() => window.__commonsArena?.mode === "3d" && window.__commonsArena.view3d === "ready" && (window.__commonsArena.stats()?.frames ?? 0) > 0, { timeout: 30_000 });
      await p.$eval(".arena3d", (e) => e.scrollIntoView({ block: "center" }));
    }
    let forcing = false;
    let lastWren;
    for (let turn = 0; turn < 60 && !(done.bubble && done.guard && done.rez); turn++) {
      await p.waitForSelector(".arena-strip.mine, [data-summary]", { timeout: 45_000 });
      if (await p.$("[data-summary]")) break;
      await idle(p, `turn ${turn}`, flat);
      const btn = (act) => p.$(`.arena-actions button[data-act="${act}"]:not([disabled])`);
      // Bubble (the bonus), once.
      const bub = !done.bubble && await btn("bubble");
      if (bub) {
        const on = await bub.evaluate((b) => b.dataset.target);
        await bub.click();
        await p.waitForSelector(`.hexmap .token[data-unit="${on}"] [data-bubble]`, { timeout: T });
        await idle(p, "after Bubble", flat);
        await shotPane(p, `warden-bubble-${width}.png`);
        done.bubble = true;
        log(`${width}: BUBBLE on unit ${on}: its dome drawn`);
      }
      const seen = await wren(p);
      if (seen) lastWren = seen.hex;
      // Resurrection, when offered (walking toward her body first when it isn't in reach yet).
      let rez = await btn("resurrect");
      if (!rez && !seen && lastWren && forcing) {
        const moved = await walkNear(p, lastWren, 2);
        if (moved) { await p.waitForFunction(() => !document.querySelector(".hexmap polygon.lit"), { timeout: T }); await idle(p, "after my move", flat); }
        rez = await btn("resurrect");
      }
      if (rez) {
        const on = await rez.evaluate((b) => b.dataset.target);
        const label = await rez.evaluate((b) => b.textContent);
        if (!/^RESURRECTION /.test(label ?? "")) throw new Error(`the Resurrection button reads ${label}`);
        if (!flat) await toView(p, "flat");
        await p.waitForSelector(`.hexmap [data-rez-target="${on}"]`, { timeout: T });
        await shotPane(p, `warden-rez-offered-${width}.png`);
        if (!flat) {
          await toView(p, "3d");
          await p.evaluate(() => window.__commonsArena.pauseAt("raise", 0.45));
        }
        // Back to random dice first: the monsters play right after, and at 20s they would fell her again at once.
        await p.evaluate(() => { window.__commonsMockArena?.clear?.(); window.__commonsMockArena?.rest?.(1); });
        forcing = false;
        await (await btn("resurrect")).click();
        if (!flat) {
          const froze = await p.waitForFunction(() => { const a = window.__commonsArena?.stats()?.anim; return a?.paused && a.playing === "raise"; }, { timeout: 8000, polling: 30 }).then(() => true, () => false);
          if (!froze) throw new Error("the rise never froze mid-way");
          await sleep(150);
          await p.screenshot({ path: join(outDir, "warden-rise-3d-1440.png") });
          await p.evaluate(() => window.__commonsArena.resume());
        }
        await p.waitForSelector(`.hexmap .token[data-unit="${on}"]`, { timeout: T });
        await idle(p, "after Resurrection", flat);
        await shotPane(p, `warden-rez-${width}.png`);
        done.rez = true;
        log(`${width}: RESURRECTION on unit ${on}: it stands again`);
        await p.evaluate(() => window.__commonsMockArena?.clear?.());
        forcing = false;
        continue;
      }
      // Guard, once: walk next to Wren first when I can (and stay by her while the dice are forced, for Resurrection).
      if ((!done.guard && !(await btn("guard"))) || (done.guard && done.bubble && seen)) {
        if (seen) {
          const moved = await walkNear(p, seen.hex, 1);
          if (moved) { await p.waitForFunction(() => !document.querySelector(".hexmap polygon.lit"), { timeout: T }); await idle(p, "after my move", flat); }
        }
      }
      const grd = !done.guard && await btn("guard");
      if (grd) {
        const on = await grd.evaluate((b) => b.dataset.target);
        await shotPane(p, `warden-buttons-${width}.png`);
        // The mark can be gone again within a beat (a monster's hit used it up, or the round came back to me), so a
        // watcher notes whether it was ever drawn.
        await p.evaluate((u) => {
          window.__wardenSawGuard = false;
          const look = () => { if (document.querySelector(`.hexmap .token[data-unit="${u}"] [data-guarded]`)) window.__wardenSawGuard = true; };
          new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true });
        }, on);
        // The monsters play inside the same act: with every die a 1 they all miss, so the guard is still up when the view lands.
        await p.evaluate(() => window.__commonsMockArena?.rest?.(1));
        await grd.click();
        await p.waitForFunction(() => window.__wardenSawGuard === true, { timeout: T, polling: 50 }).catch(() => { throw new Error("GUARD: its shield mark was never drawn"); });
        await p.evaluate(() => window.__commonsMockArena?.clear?.());
        await idle(p, "after Guard", flat);
        await shotPane(p, `warden-guard-${width}.png`);
        done.guard = true;
        log(`${width}: GUARD on unit ${on}: its shield mark drawn`);
      } else if (forcing) {
        // Every die a 20: I only wait by her (my own crits would end the fight before she falls).
        await (await p.waitForSelector('.arena-actions button[data-act="wait"]:not([disabled])')).click();
      } else {
        let atk = await btn("attack");
        if (!atk) {
          const moved = await p.evaluate(() => {
            const lit = document.querySelector(".hexmap polygon.lit-reach") ?? [...document.querySelectorAll(".hexmap polygon.lit")].at(-1);
            if (!lit) return false;
            lit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            return true;
          });
          if (moved) { await p.waitForFunction(() => !document.querySelector(".hexmap polygon.lit"), { timeout: T }); await idle(p, "after my move", flat); }
          atk = await btn("attack");
        }
        if (atk) await atk.click();
        else await (await p.waitForSelector('.arena-actions button[data-act="wait"]:not([disabled])')).click();
      }
      // Both shown: the monsters crit until Wren is down, so Resurrection has a body.
      if (done.bubble && done.guard && !done.rez) {
        const up = await wren(p);
        if (up && !forcing) { await p.evaluate(() => window.__commonsMockArena?.rest?.(20)); forcing = true; }
        if (!up && forcing) { await p.evaluate(() => window.__commonsMockArena?.clear?.()); forcing = false; }
      }
      await p.evaluate(() => window.__commonsArena?.resume?.());
      await idle(p, `after turn ${turn}`, flat);
      if (!flat) await finalWins(p, `after turn ${turn}`);
    }
    await p.evaluate(() => window.__commonsMockArena?.clear?.());
    if (!(done.bubble && done.guard && done.rez)) {
      // Over (or out of turns): end it by hand if it still runs, then PLAY AGAIN.
      if (!(await p.$("[data-summary]"))) {
        const end = await p.$(".arena-end button");
        if (end) { await end.click(); await clickText(p, ".arena-end-ask button", "YES, END IT"); }
      }
      await p.waitForSelector("[data-summary]", { timeout: 45_000 });
      const shown = await p.$("[data-summary]");
      if (shown) { const b = await p.$(".arena-summary button, [data-act=\"summary\"]"); if (b) await b.click().catch(() => undefined); }
      await p.waitForSelector(".arena-start button[data-start]", { timeout: T });
    }
  }
  const missing = Object.entries(done).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) throw new Error(`${width}: never got to ${missing.join(", ")} in ${games} games`);
  const wide = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  if (wide) throw new Error(`${width}: the page scrolls sideways`);
  if (errors.length) throw new Error(`${width}: browser errors:\n${errors.join("\n")}`);
  await p.close();
  return games;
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
  const g1440 = await run(browser, base, 1440);
  const g390 = await run(browser, base, 390);
  console.log(`WARDEN PASS: the Warden card in the picker, seated and played at 1440 (3D, ${g1440} games) and 390 (FLAT, touch, ${g390} games): BUBBLE's dome, GUARD's shield mark, RESURRECTION offered with the fallen hero drawn in a gold ring, the rise frozen mid-way in 3D and the hero standing again; the drawn units the server's after every turn at 1440; no sideways scroll; no browser errors (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("WARDEN FAIL:", e instanceof Error ? e.stack : e);
} finally {
  await browser?.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file */ } }
}
process.exit(failed ? 1 : 0);
