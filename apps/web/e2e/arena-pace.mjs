// What: browser check for THE PACE (arena/arena-pace.ts; the owner, 2026-12-23 08:31: "When playing in the arena by
// myself using NPC partners, the turns happen instantly... We need to get that pacing in there so that you can actually
// see the other players making turns and moving"), against the REAL API on the production bundle (dev-server.ts on a
// fresh temp PGLITE_DIR, `vite build` + `vite preview`), full motion (prefers-reduced-motion forced off). Not part of
// `npm test`. A person alone at their own table as the knight, four NPC partners (FILL), on the Flooded Hall:
// 1. In 3D and in FLAT, at 1440 x 900 (a mouse) and 390 x 844 (a touch phone): WAIT ends my turn; the round the answer
//    brings plays out: my WAIT is gone and the strip says the round plays until it has, the unit acting is named over the
//    board with SKIP, nothing of it is dropped (the board's pace().skipped stays 0), the units move (FLAT: a token
//    stands between hexes in some frame); then my turn opens. A frame every ~450 ms through one whole round, put in one
//    contact sheet: docs/mockups/arena-pace-<3d|flat>-<w>.png (each frame's time and who was acting under it).
// 2. SKIP: the key S at 1440, the button at 390: my turn opens at once.
// 3. A hidden tab (1440 FLAT): a round that lands while the page is hidden waits at most the old 4 s; shown again, it
//    lands near the final state.
// 4. REDUCE MOTION (1440 3D, the browser's setting): my turn opens at once, nothing held.
// 5. How long one real round takes at NORMAL with 1, 3 and 5 heroes (1440 FLAT, three rounds each), printed.
// Round 2 (the lead, 2026-12-23):
// 6. When my turn opens, my hero and its lit hexes are inside the board's uncovered part (below the sticky tools row,
//    inside the pane and the window), 3D and FLAT, 1440 and 390; that frame is docs/mockups/arena-pace-<view>-<w>-myturn.png.
//    The tools row's height is logged. The bar over the board: its words at least 4.5:1 on its background, and in FLAT
//    never over the unit acting.
// 7. A raise on film: a Necromancer party in 3D at 1440 (me a Necromancer, an NPC Necromancer too): a round where the NPC
//    casts Borrow Bones, one where I do, and a crumble, each a sheet docs/mockups/arena-pace-raise-{npc,mine,crumble}.png.
// 9. Round 3 (2026-12-23): SKIP tapped 24 times at 390 in FLAT and in 3D, each at a different moment of a round: every
//    tap opens my turn within 2 s, and SKIP keeps the same rect and side before the tap, at pointerdown and at pointerup.
// 8. Two people (1440 3D and 390 FLAT) and an NPC Cleric: while one takes a turn, the other's board plays it and their
//    turn opens no later than that round's own length after it landed; then a websocket drop (offline 3 s) mid-round.
// How: binds NO fixed port (free ephemeral ports, never a protected one); Chrome headless on throwaway profiles through
// lib/chrome.mjs (SwiftShader when the GPU gives no WebGL 2); stops only the processes it started, by pid.
// Run:   node apps/web/e2e/arena-pace.mjs
// Output: apps/web/e2e/out/arena-pace/ (every frame; never committed) and the contact sheets in docs/mockups/.
// Prints "ARENA PACE PASS: ..." or "ARENA PACE FAIL: ...".
// What makes it stale: the classes it reads (.arena-acting, [data-act="skip"], [data-act="wait"], [data-round],
// [data-npc-fill], [data-npc-pick], [data-start], .hexmap [data-unit]), window.__commonsArena.pace().
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const outDir = fileURLToPath(new URL("./out/arena-pace/", import.meta.url));
const mockups = join(repo, "docs", "mockups");
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 30_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8080, 8443, 8554, 8555, 8788, 8790, 8791, 8792, 8794, 8795, 8796, 8799, 8810, 8812, 8820, 8821, 8831]);
const SWIFTSHADER = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
let gpuArgs = [];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[arena-pace ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-arena-pace-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => (PROTECTED.has(port) || port <= 20000 ? freePort().then(resolve, reject) : resolve(port)));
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

async function browserAt(label, viewport, { reduce = false } = {}) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", ...gpuArgs], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" }]);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors, touch: !!viewport.hasTouch };
}

async function settleGpu(base) {
  const probe = await browserAt("gpu", { width: 800, height: 600 });
  await probe.page.goto(`${base}/`);
  const ok = await probe.page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  await probe.browser.close();
  if (!ok) { gpuArgs = SWIFTSHADER; log("no WebGL 2 by itself: SwiftShader"); }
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

const press = async (P, el) => { if (P.touch) await el.tap(); else await el.click(); };
const pace = (page) => page.evaluate(() => window.__commonsArena?.pace?.());
const myTurn = (page) => page.evaluate(() => { const b = document.querySelector('.arena-actions button[data-act="wait"]'); return !!b && b.getClientRects().length > 0; });
const over = (page) => page.evaluate(() => !!document.querySelector("[data-summary]") || document.querySelector(".arena-pane-body")?.dataset.arena === "finale");

/** A person alone at a new table as the knight with `npcs` NPC partners (4: FILL), the arena started, `view` chosen. */
async function setUp(base, label, viewport, view, npcs, opts = {}) {
  const hero = opts.hero ?? "knight";
  const P = await browserAt(label, viewport, opts);
  const { page } = P;
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  await gotoReady(page, `${base}/signup`);
  await signup(page, `Pace ${label} ${stamp.slice(-4)}`.slice(0, 30), `pace-${stamp}@example.test`);
  const made = await api(page, "POST", "tables", { name: `Pace ${label}`.slice(0, 40) });
  if (made.status !== 201) throw new Error(`POST /tables: ${JSON.stringify(made)}`);
  await gotoReady(page, `${base}/tabletop/${made.body.id}`);
  await page.waitForSelector(".table-bar .table-switch button");
  await showArena(page);
  await page.waitForSelector(`.hero-card[data-hero="${hero}"]`);
  await page.click(`.hero-card[data-hero="${hero}"]`);
  await page.type("#arena-name", "Mara");
  await clickText(page, ".arena-seat button", "TAKE A SEAT");
  await page.waitForFunction(() => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes("Mara"))
    && document.querySelectorAll("[data-npcs] [data-npc-pick]").length === 4, { timeout: T });
  if (Array.isArray(npcs)) {
    for (const [i, k] of npcs.entries()) await page.select(`#npc-seat-${i}`, k);
  } else if (npcs === 4) {
    await press(P, await page.$("[data-npc-fill]"));
    await page.waitForFunction(() => [...document.querySelectorAll("[data-npc-pick] select")].every((s) => s.value), { timeout: T });
  } else {
    const kinds = ["cleric", "wizard", "ranger", "rogue"].slice(0, npcs);
    for (const [i, k] of kinds.entries()) await page.select(`#npc-seat-${i}`, k);
  }
  const party = await page.$$eval("[data-npc-pick] select", (els) => els.map((s) => s.value).filter(Boolean));
  if (party.length !== (Array.isArray(npcs) ? npcs.length : npcs)) throw new Error(`${label}: ${party.length} NPCs picked, wanted ${npcs}`);
  await press(P, await page.$("[data-start]"));
  await page.waitForSelector('.arena-pane-body[data-arena="playing"]', { visible: true });
  const btn = await page.waitForSelector(`.arena-tools button[data-view3d="${view}"]`, { visible: true });
  await press(P, btn);
  await page.waitForFunction((v) => document.querySelector(".arena-board")?.dataset.mode === v && (v === "flat" || window.__commonsArena?.view3d === "ready"), { timeout: T }, view);
  await page.waitForFunction(() => !!document.querySelector('.arena-actions button[data-act="wait"]'), { timeout: T });
  return { P, party };
}

/** WAIT (my turn ends), then follow the round until my turn opens: timings, who acted, frames if asked. */
async function playRound(P, { frames = false, frameMs = 450, action = "wait" } = {}) {
  const { page } = P;
  const shots = [];
  const acted = [];
  let sawHold = false, sawBetween = false, maxSkipped = 0, waitGoneWhileHolding = true, barOff = 0, barOver = 0, minContrast = 99;
  const skipCovered = [];
  const kinds = new Set();
  const t0 = Date.now();
  const stripBefore = await page.evaluate(() => document.querySelector('[data-strip="arena"]')?.textContent ?? "");
  if (frames) shots.push({ at: 0, who: `(my ${action})`, data: await page.screenshot({ type: "jpeg", quality: 72 }) });
  await press(P, await page.$(`.arena-actions button[data-act="${action}"]`));
  let lastShot = 0;
  // Where the server has every unit now (its answer): FLAT draws some elsewhere while the round plays.
  // The answer has landed: something to play, or my buttons gone (the old view's are still up until it does).
  await page.waitForFunction((before) => window.__commonsArena?.pace?.().pending > 0 || !!document.querySelector("[data-summary]")
    || document.querySelector('[data-strip="arena"]')?.textContent !== before, { timeout: 8000 }, stripBefore).catch(() => undefined);
  await page.evaluate(async () => {
    const tid = location.pathname.split("/").pop();
    const r = await fetch(`/api/v1/tables/${tid}`, { headers: { "x-commons": "1" } }).then((x) => x.json()).catch(() => undefined);
    window.__commonsArenaFinal = Object.fromEntries((r?.arena?.units ?? []).map((u, i) => [String(i), `${u.q},${u.r}`]));
  });
  for (;;) {
    const now = Date.now() - t0;
    if (now > 90_000) throw new Error(`${P.label}: the round never finished playing`);
    // One read of the page: the pace, the name over the board, my WAIT (separate reads raced a render).
    const snap = await page.evaluate(() => ({
      p: window.__commonsArena?.pace?.(),
      name: document.querySelector(".arena-acting-name")?.textContent ?? "",
      bar: (() => { const b = document.querySelector(".arena-acting")?.getBoundingClientRect(); return b && b.width > 0 && b.top >= 0 && b.bottom <= innerHeight ? true : !!b && "offscreen"; })(),
      // Round 3: a finger at SKIP's middle touches SKIP (nothing over it: not the sticky tools row, not off screen).
      skipHit: (() => {
        const b = document.querySelector('button[data-act="skip"]');
        const r = b?.getBoundingClientRect();
        if (!b || !r || !r.width) return "none";
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return at && (at === b || b.contains(at)) ? "ok" : (at?.className?.toString?.() ?? "nothing").slice(0, 40);
      })(),
      // FLAT: is the unit acting under the bar?
      over: (() => {
        const bar = document.querySelector(".arena-acting")?.getBoundingClientRect();
        const A = window.__commonsArena;
        const i = A?.pace?.().acting;
        if (!bar || i === undefined) return false;
        // FLAT: the token's own place; 3D: the unit's hex where the board has it (placed()), its point on the canvas.
        let x, y;
        if (A.mode === "3d") {
          const at = A.placed().find((u) => u.unit === i) ?? A.placed()[i];
          const pt = at ? A.screenPoint(at.q, at.r) : undefined;
          if (!pt) return false;
          x = pt.x; y = pt.y;
        } else {
          const t = document.querySelector(`.hexmap [data-unit="${i}"]`)?.getBoundingClientRect();
          if (!t || !t.width) return false;
          x = t.left + t.width / 2; y = t.top + t.height / 2;
        }
        return x > bar.left && x < bar.right && y > bar.top && y < bar.bottom;
      })(),
      // The bar's words on its background (WCAG contrast of the computed colours).
      contrast: (() => {
        const bar = document.querySelector(".arena-acting");
        if (!bar) return 99;
        const rgb = (c) => (c.match(/[0-9.]+/g) ?? []).slice(0, 3).map(Number);
        const lum = (c) => { const v = rgb(c).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
        const bg = getComputedStyle(bar).backgroundColor;
        const ratio = (fg) => { const a = lum(fg), b = lum(bg); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
        return Math.min(...[".arena-acting-name", ".arena-skip", ".arena-fast"].flatMap((q) => { const el = bar.querySelector(q); return el ? [ratio(getComputedStyle(el).color)] : []; }));
      })(),
      wait: (() => { const b = document.querySelector('.arena-actions button[data-act="wait"]'); return !!b && b.getClientRects().length > 0; })(),
    }));
    const p = snap.p;
    for (const k of p?.kinds ?? []) kinds.add(k);
    if (await over(page)) return { ms: now, acted, shots, sawHold, sawBetween, maxSkipped, over: true, waitGoneWhileHolding, barOff, barOver, minContrast, kinds, skipCovered };
    if (p?.holding) {
      sawHold = true;
      maxSkipped = Math.max(maxSkipped, p.skipped);
      if (snap.wait) waitGoneWhileHolding = false;
      if (snap.name && acted.at(-1) !== snap.name) acted.push(snap.name);
      if (!snap.bar) throw new Error(`${P.label}: holding, but nobody named over the board`);
      if (snap.bar === "offscreen") barOff++;
      if (snap.over) barOver++;
      if (snap.skipHit !== "ok") skipCovered.push(snap.skipHit);
      minContrast = Math.min(minContrast, snap.contrast);
      // FLAT: a token drawn at a hex other than the server's (a unit still to walk, or mid-walk).
      if (!sawBetween) sawBetween = await page.evaluate(() => [...document.querySelectorAll(".hexmap [data-unit]")].some((g) => {
        const want = window.__commonsArenaFinal?.[g.getAttribute("data-unit")];
        return want !== undefined && want !== g.getAttribute("data-hex");
      }));
    } else if (await myTurn(page)) {
      if (frames) shots.push({ at: now, who: "YOUR TURN", data: await page.screenshot({ type: "jpeg", quality: 72 }) });
      return { ms: now, acted, shots, sawHold, sawBetween, maxSkipped, over: false, waitGoneWhileHolding, barOff, barOver, minContrast, kinds, skipCovered };
    }
    if (frames && now - lastShot >= frameMs) {
      lastShot = now;
      const who = (await page.evaluate(() => document.querySelector(".arena-acting-name")?.textContent ?? "")) || "(my wait)";
      shots.push({ at: now, who, data: await page.screenshot({ type: "jpeg", quality: 72 }) });
    } else await sleep(60);
  }
}

/** The frames in one picture, each with its time and who was acting. */
async function contactSheet(P, shots, name, viewport) {
  const cols = viewport.width > 800 ? 4 : 8;
  const w = viewport.width > 800 ? 480 : 195;
  const h = Math.round((w * viewport.height) / viewport.width);
  const cells = shots.map((s, i) => `<figure><img src="data:image/jpeg;base64,${Buffer.from(s.data).toString("base64")}" width="${w}" height="${h}"><figcaption>${i + 1}. ${(s.at / 1000).toFixed(1)} s, ${s.who.replace(/</g, "")}</figcaption></figure>`).join("");
  const html = `<!doctype html><html><body style="margin:0;background:#14101c;color:#f3e9d2;font:12px monospace">
    <h1 style="font-size:14px;margin:8px">${name}: one round after my action, a frame every ~450 ms (time from it, who was acting)</h1>
    <div style="display:grid;grid-template-columns:repeat(${cols},${w}px);gap:6px;padding:6px">${cells}</div>
    <style>figure{margin:0}figcaption{padding:2px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;width:${w}px}img{display:block;border:1px solid #444}</style></body></html>`;
  const sheet = await P.browser.newPage();
  await sheet.setViewport({ width: cols * (w + 6) + 12, height: 400 });
  await sheet.setContent(html, { waitUntil: "load" });
  const file = join(mockups, `${name}.png`);
  await sheet.screenshot({ path: file, fullPage: true });
  await sheet.close();
  shots.forEach((s, i) => writeFileSync(join(outDir, `${name}-${String(i + 1).padStart(2, "0")}.jpg`), s.data));
  return file;
}

async function framesRun(base, viewport, view) {
  const w = viewport.width;
  const label = `${view}-${w}`;
  const { P, party } = await setUp(base, label, viewport, view, 4);
  // Two rounds to bring the monsters in, the third on film; then SKIP on the fourth.
  let r;
  for (let k = 0; k < 2; k++) { r = await playRound(P); if (r.over) throw new Error(`${label}: over too soon`); }
  r = await playRound(P, { frames: true });
  if (!r.sawHold) throw new Error(`${label}: my turn was never held (the round didn't play)`);
  if (!r.waitGoneWhileHolding) throw new Error(`${label}: my WAIT showed while the round still played`);
  if (r.maxSkipped) throw new Error(`${label}: ${r.maxSkipped} events dropped from a live round`);
  if (r.acted.length < 2) throw new Error(`${label}: only ${r.acted.length} unit(s) named acting: ${r.acted}`);
  if (r.barOff) throw new Error(`${label}: the name over the board was off screen in ${r.barOff} reads`);
  if (view === "flat" && !r.sawBetween) throw new Error(`${label}: FLAT never drew a unit anywhere but the server's final hex (no movement)`);
  if (r.skipCovered.length) throw new Error(`${label}: SKIP was covered or off screen in ${r.skipCovered.length} reads (under: ${[...new Set(r.skipCovered)].join(", ")})`);
  if (r.minContrast < 4.5) throw new Error(`${label}: the bar's words are ${r.minContrast.toFixed(2)}:1 on it (want 4.5)`);
  if (view === "flat" && r.barOver) throw new Error(`${label}: the bar covered the unit acting in ${r.barOver} reads`);
  const shown = await revealCheck(P, label);
  const sheet = await contactSheet(P, r.shots, `arena-pace-${view}-${w}`, viewport);
  // SKIP: S at 1440, the button at 390.
  if (!(await over(P.page))) {
    await press(P, await P.page.$('.arena-actions button[data-act="wait"]'));
    await P.page.waitForFunction(() => window.__commonsArena?.pace?.().holding, { timeout: T });
    await sleep(700);
    // What the tap met (round 3): SKIP's rect before and at pointerdown/up, the elements hit; and on a timeout the page's
    // state (the pace, my hero, the finale), so a miss says why.
    await P.page.evaluate(() => {
      window.__skipLog = [];
      const rec = (e) => { const b = document.querySelector('button[data-act="skip"]')?.getBoundingClientRect(); window.__skipLog.push({ type: e.type, target: (e.target.closest?.("[data-act], [data-pace], button, canvas, .hexmap") ?? e.target).outerHTML?.slice(0, 60), skip: b ? [Math.round(b.left), Math.round(b.top)] : null }); };
      for (const k of ["pointerdown", "pointerup", "click", "keydown"]) document.addEventListener(k, rec, { capture: true, once: true });
    });
    const under = await P.page.evaluate(() => { const b = document.querySelector('button[data-act="skip"]'); const r = b.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return at && (at === b || b.contains(at)) ? "" : (at?.className?.toString?.() ?? "off screen"); });
    if (under) throw new Error(`${label}: SKIP is under "${under}" when the finger comes`);
    const t = Date.now();
    if (P.touch) await (await P.page.$('button[data-act="skip"]')).tap(); else await P.page.keyboard.press("s");
    await P.page.waitForFunction(() => !!document.querySelector('.arena-actions button[data-act="wait"]') || !!document.querySelector("[data-summary]"), { timeout: 2000 }).catch(async (e) => {
      const st = await P.page.evaluate(async () => {
        const tid = location.pathname.split("/").pop();
        const v = await fetch(`/api/v1/tables/${tid}`, { headers: { "x-commons": "1" } }).then((x) => x.json()).catch(() => undefined);
        const me = v?.arena?.units?.find((u) => u.name === "Mara");
        return { pace: window.__commonsArena?.pace?.(), log: window.__skipLog, arena: document.querySelector(".arena-pane-body")?.dataset.arena, status: v?.arena?.status, meDown: !!me?.down, turnUnit: v?.arena?.turn?.unit, strip: document.querySelector('[data-strip="arena"]')?.textContent, hint: document.querySelector(".arena-actions .arena-hint")?.textContent };
      });
      await P.page.screenshot({ path: join(outDir, `skip-timeout-${label}.png`) });
      throw new Error(`${label}: SKIP didn't open my turn in 2 s: ${JSON.stringify(st)} (${e.message})`);
    });
    log(`${label}: SKIP (${P.touch ? "the button" : "the S key"}) opened my turn ${Date.now() - t} ms after the press`);
  }
  if (P.errors.length) throw new Error(`${label}: ${P.errors.join("; ")}`);
  log(`${label}: when my turn opened: ${shown}; bar contrast ${r.minContrast.toFixed(2)}:1, over the unit acting in ${r.barOver} reads`);
  log(`${label}: party knight + ${party.join(", ")}; the filmed round took ${(r.ms / 1000).toFixed(1)} s, ${r.shots.length} frames, acting in turn: ${r.acted.join(" > ")}; sheet ${sheet}`);
  await P.browser.close();
  return { label, ms: r.ms, frames: r.shots.length, acted: r.acted.length, sheet };
}

/** Round 2: my hero and its lit hexes inside the board's uncovered part when my turn opens; the tools row's rows. */
async function revealCheck(P, label) {
  const { page } = P;
  await sleep(900); // a smooth scroll's time
  const r = await page.evaluate(async () => {
    const tid = location.pathname.split("/").pop();
    const v = await fetch(`/api/v1/tables/${tid}`, { headers: { "x-commons": "1" } }).then((x) => x.json());
    const me = v.arena.units.findIndex((u) => u.name === "Mara");
    const A = window.__commonsArena;
    const tools = document.querySelector(".arena-tools").getBoundingClientRect();
    const pane = document.querySelector(".arena-pane")?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight };
    const boardBox = document.querySelector(".arena3d, .hexmap-box").getBoundingClientRect();
    const top = Math.max(tools.bottom, pane.top, boardBox.top, 0), bottom = Math.min(pane.bottom, innerHeight, boardBox.bottom);
    const left = boardBox.left, right = boardBox.right;
    const pts = [];
    if (A.mode === "3d") {
      const u = v.arena.units[me];
      const pt = A.screenPoint(u.q, u.r); if (pt) pts.push({ ...pt, what: "hero" });
      for (const k of A.marks()?.lit ?? []) { const [q, r2] = k.split(",").map(Number); const p2 = A.screenPoint(q, r2); if (p2) pts.push({ ...p2, what: "lit" }); }
    } else {
      const h = document.querySelector(`.hexmap [data-unit="${me}"]`)?.getBoundingClientRect();
      if (h) pts.push({ x: h.left + h.width / 2, y: h.top + h.height / 2, what: "hero" });
      for (const el of document.querySelectorAll(".hexmap polygon.lit")) { const b = el.getBoundingClientRect(); pts.push({ x: b.left + b.width / 2, y: b.top + b.height / 2, what: "lit" }); }
    }
    const inside = (p) => p.y > top && p.y < bottom && p.x > left && p.x < right;
    const btn = document.querySelector(".arena-tools button")?.getBoundingClientRect().height ?? 44;
    const widths = [...document.querySelectorAll(".arena-tools button")].filter((b) => b.getClientRects().length).map((b) => `${b.textContent.trim()} ${Math.round(b.getBoundingClientRect().width)}`);
    return { widths, hero: pts.filter((p) => p.what === "hero").map(inside), lit: pts.filter((p) => p.what === "lit").length, litIn: pts.filter((p) => p.what === "lit" && inside(p)).length, rows: Math.round((tools.height - 8) / (btn + 8 / 2)) || 1, toolsH: Math.round(tools.height) };
  });
  const w = page.viewport().width;
  await page.screenshot({ path: join(mockups, `arena-pace-${label}-myturn.png`) });
  if (!r.hero.length || !r.hero[0]) throw new Error(`${label}: my hero is under the tools row or off the board when my turn opens (${JSON.stringify(r)})`);
  if (r.litIn < r.lit) throw new Error(`${label}: ${r.lit - r.litIn} of ${r.lit} lit hexes covered when my turn opens`);
  if (w >= 1024 && r.rows > 1) throw new Error(`${label}: the tools row takes ${r.rows} rows at ${w}: ${r.widths.join(", ")}`);
  return `hero in view, ${r.litIn}/${r.lit} lit hexes in view, tools row ${r.toolsH} px (${r.rows} row${r.rows > 1 ? "s" : ""}) at ${w}: ${r.widths.join(", ")}`;
}

/** Round 2: a raise on film (3D, 1440): an NPC Necromancer's Borrow Bones, mine, and a crumble, each a sheet. */
async function raiseRun(base) {
  const vp = { width: 1440, height: 900 };
  const want = { npc: undefined, mine: undefined, crumble: undefined };
  for (let game = 0; game < 4 && !(want.npc && want.mine && want.crumble); game++) {
    const { P } = await setUp(base, `raise-${game}`, vp, "3d", ["necromancer", "knight", "cleric", "wizard"], { hero: "necromancer" });
    for (let k = 0; k < 16 && !(want.npc && want.mine && want.crumble); k++) {
      // Round 3: no body in reach yet: walk my Necromancer (through the 3D canvas, a lit hex's own point) toward the
      // nearest fallen monster first, so my own Borrow Bones comes up (three games of WAIT alone sometimes never had one).
      if (!want.mine && !(await P.page.$('.arena-actions button[data-act="bones"]'))) {
        const pt = await P.page.evaluate(async () => {
          const tid = location.pathname.split("/").pop();
          const v = await fetch(`/api/v1/tables/${tid}`, { headers: { "x-commons": "1" } }).then((x) => x.json()).catch(() => undefined);
          const units = v?.arena?.units ?? [];
          const me = units.find((u) => u.name === "Mara");
          const bodies = units.filter((u) => u.side === "monster" && u.down);
          const A = window.__commonsArena;
          const lit = (A?.marks()?.lit ?? []).map((k) => { const [q, r] = k.split(",").map(Number); return { q, r }; });
          if (!me || !bodies.length || !lit.length) return undefined;
          const d = (a, b) => (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
          const near = (h) => Math.min(...bodies.map((b) => d(h, b)));
          const best = lit.slice().sort((a, b) => near(a) - near(b))[0];
          return near(best) < near(me) ? A.screenPoint(best.q, best.r) : undefined;
        });
        if (pt) { await P.page.mouse.click(pt.x, pt.y); await sleep(1500); }
      }
      const canBones = !want.mine && !!(await P.page.$('.arena-actions button[data-act="bones"]'));
      const r = await playRound(P, { frames: true, action: canBones ? "bones" : "wait" });
      const raise = r.kinds.has("raise");
      const tag = canBones && r.shots.length > 2 ? "mine" : !canBones && raise ? "npc" : r.kinds.has("crumble") ? "crumble" : undefined;
      if (tag && !want[tag]) {
        want[tag] = await contactSheet(P, r.shots, `arena-pace-raise-${tag}`, vp);
        log(`raise (${tag}): ${[...r.kinds].join(", ")}; ${r.shots.length} frames; ${want[tag]}`);
      }
      if (r.kinds.has("crumble") && !want.crumble && tag !== "crumble") {
        want.crumble = await contactSheet(P, r.shots, "arena-pace-raise-crumble", vp);
        log(`raise (crumble, in the ${tag ?? "plain"} round): ${want.crumble}`);
      }
      if (r.kinds.has("destroyed")) log(`raise: a pet was destroyed by a blow this round (DESTROYED on the board)`);
      if (r.over) break;
    }
    if (P.errors.length) throw new Error(`raise: ${P.errors.join("; ")}`);
    await P.browser.close();
  }
  for (const [k, v] of Object.entries(want)) if (!v) throw new Error(`raise: no ${k} round filmed in four games`);
  return want;
}

/** Round 2: two people and an NPC; each one's turn opens no later than the round they watch; then a websocket drop. */
async function twoPeople(base) {
  const A = await browserAt("two-avery", { width: 1440, height: 900 });
  // Every WebSocket the page opens, kept: the drop below closes them for real (offline mode alone may leave one up).
  await A.page.evaluateOnNewDocument(() => {
    const W = window.WebSocket;
    window.__sockets = [];
    window.WebSocket = class extends W { constructor(...a) { super(...a); window.__sockets.push(this); } };
  });
  const B = await browserAt("two-blake", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const stamp = Date.now();
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery Pace", `avery-${stamp}@example.test`);
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, "Blake Pace", `blake-${stamp}@example.test`);
  const made = await api(A.page, "POST", "tables", { name: "Two at the pace" });
  const { id: tid, roomId } = made.body;
  const inv = await api(A.page, "POST", `rooms/${roomId}/invites`, {});
  const ok = await api(B.page, "POST", `invites/${inv.body.code}/accept`);
  if (ok.status !== 200) throw new Error(`two: the invite: ${JSON.stringify(ok)}`);
  for (const [P, name, hero] of [[A, "Mara", "knight"], [B, "Pip", "ranger"]]) {
    await gotoReady(P.page, `${base}/tabletop/${tid}`);
    await showArena(P.page);
    await P.page.waitForSelector(`.hero-card[data-hero="${hero}"]`);
    await press(P, await P.page.$(`.hero-card[data-hero="${hero}"]`));
    await P.page.type("#arena-name", name);
    await clickText(P.page, ".arena-seat button", "TAKE A SEAT");
    await P.page.waitForFunction((n) => [...document.querySelectorAll(".arena-seats li")].some((li) => li.textContent.includes(n)), { timeout: T }, name);
  }
  await A.page.waitForFunction(() => document.querySelectorAll("[data-npcs] [data-npc-pick]").length === 3, { timeout: T });
  await A.page.select("#npc-seat-0", "cleric");
  await press(A, await A.page.$("[data-start]"));
  for (const [P, view] of [[A, "3d"], [B, "flat"]]) {
    await P.page.waitForSelector('.arena-pane-body[data-arena="playing"]', { visible: true, timeout: T });
    await press(P, await P.page.waitForSelector(`.arena-tools button[data-view3d="${view}"]`, { visible: true }));
  }
  const turnOf = async (P) => P.page.evaluate(() => { const b = document.querySelector('.arena-actions button[data-act="wait"]'); return !!b && b.getClientRects().length > 0 && !b.disabled; });
  const watch = async (P, ms) => { // the watcher: from the moment the view lands with others' events to its turn opening
    const t0 = Date.now();
    let landed, backlog = 0, held = false;
    while (Date.now() - t0 < ms) {
      const p = await pace(P.page);
      if (!landed && p?.pending > 0) { landed = Date.now(); backlog = p.backlog; }
      if (p?.holding) held = true;
      if (await turnOf(P)) return { landed, backlog, opened: Date.now(), held };
      if (await over(P.page)) return { over: true };
      await sleep(50);
    }
    return { timeout: true };
  };
  const notes = [];
  let dropped = false;
  for (let k = 0; k < 6; k++) {
    const mover = (await turnOf(A)) ? A : (await turnOf(B)) ? B : undefined;
    if (!mover) { await sleep(300); k--; continue; }
    const other = mover === A ? B : A;
    // The mover's single turn: WAIT. Their own buttons: back no later than whatever round they then watch.
    const waitBtn = await mover.page.$('.arena-actions button[data-act="wait"]');
    await waitBtn.evaluate((b) => b.scrollIntoView({ block: "center" }));
    await press(mover, waitBtn);
    if (!dropped && other === A) {
      // A websocket drop mid-round on Avery's page: offline 3 s once the round is playing there, then back.
      const seen = await A.page.waitForFunction(() => window.__commonsArena?.pace?.().holding, { timeout: 8000 }).then(() => true, () => false);
      if (seen) {
        const before = await A.page.evaluate(() => ({ n: window.__sockets?.length ?? 0, open: (window.__sockets ?? []).filter((x) => x.readyState === 1).length, p: window.__commonsArena.pace() }));
        await A.page.setOfflineMode(true);
        await A.page.evaluate(() => { for (const x of window.__sockets ?? []) x.close(); });
        await sleep(3000);
        await A.page.setOfflineMode(false);
        await A.page.waitForFunction((n) => (window.__sockets ?? []).length > n && window.__sockets.at(-1).readyState === 1, { timeout: 20_000 }, before.n);
        const after = await A.page.evaluate(() => window.__commonsArena.pace());
        dropped = true;
        notes.push(`Avery's socket closed mid-round (${before.open} open, ${before.p.pending} events to play), the network off 3 s, a new socket open after; ${after.skipped - before.p.skipped} events dropped across it`);
      }
    }
    const w = await Promise.race([watch(other, 60_000), watch(mover, 60_000).then((x) => ({ ...x, self: true }))]);
    if (w.over) break;
    if (w.timeout) throw new Error("two: nobody's turn opened in 60 s");
    if (w.landed) {
      const late = w.opened - w.landed - w.backlog;
      notes.push(`${w.self ? "the mover" : "the watcher"} held ${w.opened - w.landed} ms for a ${Math.round(w.backlog)} ms round`);
      if (late > 2500) throw new Error(`two: a turn opened ${late} ms after the round it watched had played`);
    } else notes.push(`${w.self ? "the mover" : "the watcher"}: no round to watch, turn at once`);
  }
  for (const P of [A, B]) if (P.errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|Failed to fetch/.test(e)).length) throw new Error(`two (${P.label}): ${P.errors.join("; ")}`);
  if (!dropped) notes.push("NO websocket drop happened (Avery never watched a round)");
  log(`two people: ${notes.join("; ")}`);
  await A.browser.close();
  await B.browser.close();
  return notes;
}

/**
 * Round 2: a boss fight at the pace (3D, 1440, five heroes, the map's boss on as START sends it): WAIT round after round
 * until the boss's banners come; each banner must show when its own beat starts playing in the queue (never at the
 * landing of the write, ahead of the board), within 400 ms; a banner queued behind another (BANNER_READ_MS apart) is
 * logged, not judged. Shot docs/mockups/arena-pace-boss-<beat>-1440.png at each banner's first frame.
 */
async function bossRun(base) {
  const vp = { width: 1440, height: 900 };
  const { P } = await setUp(base, "boss-1440", vp, "3d", 4);
  const { page } = P;
  const seen = [];
  for (let k = 0; k < 40 && seen.length < 2; k++) {
    if (await over(page)) break;
    // My turn (or the end: my hero may be down while the NPCs play on); attack when I can, so the regulars fall sooner.
    const ready = await page.waitForFunction(() => !!document.querySelector('.arena-actions button[data-act="wait"]') || !!document.querySelector("[data-summary]"), { timeout: 120_000 }).then(() => true, () => false);
    if (!ready || (await page.$("[data-summary]"))) break;
    // One step in the page (a re-render between finding the button and clicking it detached it once).
    const did = await page.evaluate(() => {
      const b = document.querySelector('.arena-actions button[data-act="attack"]:not([disabled])') ?? document.querySelector('.arena-actions button[data-act="wait"]:not([disabled])');
      if (!b) return false;
      b.scrollIntoView({ block: "center" });
      b.click();
      return true;
    });
    if (!did) { await sleep(200); continue; }
    let stageAt, lastBanner;
    const t0 = Date.now();
    for (;;) {
      if (Date.now() - t0 > 90_000) throw new Error("boss: a round never finished");
      const snap = await page.evaluate(() => ({
        p: window.__commonsArena?.pace?.(),
        banner: [...document.querySelectorAll(".stage-banner")].find((b) => b.getClientRects().length)?.getAttribute("data-banner") ?? "",
        mine: !!document.querySelector('.arena-actions button[data-act="wait"]'),
        over: !!document.querySelector("[data-summary]") || document.querySelector(".arena-pane-body")?.dataset.arena === "finale",
      }));
      const now = Date.now();
      if (snap.p?.kinds?.[0] === "stage" && stageAt === undefined) stageAt = now;
      if (snap.banner && snap.banner !== lastBanner) {
        lastBanner = snap.banner;
        const lag = stageAt === undefined ? undefined : now - stageAt;
        seen.push({ beat: snap.banner, lag, first: seen.filter((x) => x.round === k).length === 0, round: k });
        await page.screenshot({ path: join(mockups, `arena-pace-boss-${snap.banner}-1440.png`) });
        log(`boss: banner ${snap.banner} in round ${k}, ${lag === undefined ? "with no stage event yet playing (AHEAD of the board)" : `${lag} ms after its beat began playing`}`);
      }
      if (snap.over || (snap.mine && !snap.p?.holding)) break;
      await sleep(40);
    }
  }
  if (!seen.length) log("boss: NO banner came in 40 rounds (the boss never arrived): not judged");
  for (const x of seen) if (x.first && (x.lag === undefined || x.lag > 400)) throw new Error(`boss: the ${x.beat} banner didn't land with its beat (${x.lag} ms)`);
  if (P.errors.length) throw new Error(`boss: ${P.errors.join("; ")}`);
  await P.browser.close();
  return seen;
}

/**
 * Round 3 (the lead, 2026-12-23: "the SKIP tap didn't open my turn within 2000 ms" at flat-390): SKIP tapped over and
 * over at 390 (FLAT and 3D), each time at a different moment of the round. Each tap logs SKIP's rect before it and at
 * pointerup, the bar's side, the elements the pointerdown and pointerup landed on, and whether my turn opened in 2 s.
 * ARENA_PACE_SKIP_TRIES (default 24) taps a view. Returns the misses.
 */
async function skipLoop(base, view) {
  const tries = Number(process.env.ARENA_PACE_SKIP_TRIES ?? 24);
  const vp = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
  let { P } = await setUp(base, `skip-${view}`, vp, view, 4);
  const misses = [];
  const moved = [];
  let done = 0;
  for (let k = 0; done < tries && k < tries * 3; k++) {
    if (await over(P.page)) { await P.browser.close(); ({ P } = await setUp(base, `skip-${view}-${k}`, vp, view, 4)); }
    const page = P.page;
    const waitBtn = await page.$('.arena-actions button[data-act="wait"]');
    if (!waitBtn) { await sleep(300); continue; }
    await waitBtn.evaluate((b) => b.scrollIntoView({ block: "center" }));
    await press(P, waitBtn);
    const held = await page.waitForFunction(() => window.__commonsArena?.pace?.().holding, { timeout: 8000 }).then(() => true, () => false);
    if (!held) continue;
    await sleep(200 + ((k * 397) % 1600)); // a different moment each time
    if (!(await page.evaluate(() => window.__commonsArena?.pace?.().holding))) continue;
    // Every third tap, first as a person reading the units below would: the pane scrolled until the board's bottom is
    // under the sticky tools row (where a bar inside the board went: the lead's flat-390 miss, round 3).
    const scrolled = done % 3 === 1 ? await page.evaluate(() => {
      const pane = document.querySelector(".arena-pane"), board = document.querySelector(".arena-board"), tools = document.querySelector(".arena-tools");
      if (!pane || !board || !tools) return false;
      pane.scrollBy({ top: board.getBoundingClientRect().bottom - tools.getBoundingClientRect().bottom + 20, behavior: "auto" });
      return true;
    }) : false;
    const under = await page.evaluate(() => { const b = document.querySelector('button[data-act="skip"]'); const r = b?.getBoundingClientRect(); if (!b || !r) return "no SKIP"; const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return at && (at === b || b.contains(at)) ? "" : (at?.className?.toString?.() || "off screen"); });
    await page.evaluate(() => {
      window.__skipLog = [];
      const rec = (e) => {
        const b = document.querySelector('button[data-act="skip"]')?.getBoundingClientRect();
        window.__skipLog.push({ type: e.type, x: Math.round(e.clientX ?? 0), y: Math.round(e.clientY ?? 0), target: (e.target.closest?.("[data-act], [data-pace], [data-unit], button, .arena-acting, .hexmap, canvas") ?? e.target).outerHTML?.slice(0, 80),
          skip: b ? [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)] : null, side: document.querySelector(".arena-acting")?.getAttribute("data-side") });
      };
      for (const t of ["pointerdown", "pointerup", "click"]) document.addEventListener(t, rec, { capture: true, once: true });
    });
    const before = await page.evaluate(() => { const b = document.querySelector('button[data-act="skip"]')?.getBoundingClientRect(); return { rect: b ? [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)] : null, side: document.querySelector(".arena-acting")?.getAttribute("data-side") }; });
    const skip = await page.$('button[data-act="skip"]');
    if (!skip) continue;
    const t0 = Date.now();
    let err;
    await skip.tap().catch((e) => { err = String(e).slice(0, 80); });
    const opened = await page.waitForFunction(() => !!document.querySelector('.arena-actions button[data-act="wait"]') || !!document.querySelector("[data-summary]"), { timeout: 2000 }).then(() => true, () => false);
    const evs = await page.evaluate(() => window.__skipLog);
    done++;
    const line = `${view} try ${done}${scrolled ? " (pane scrolled first)" : ""}: ${under ? `SKIP UNDER "${under}"; ` : ""}before ${JSON.stringify(before)}; ${err ? `tap threw ${err}; ` : ""}events ${JSON.stringify(evs)}; ${opened ? `opened in ${Date.now() - t0} ms` : "NOT OPENED in 2 s"}`;
    // SKIP must not move under a finger: the same rect and side before the tap, at pointerdown and at pointerup.
    const rects = [before.rect, ...evs.filter((e) => e.type !== "click").map((e) => e.skip)].map((r) => JSON.stringify(r));
    const sides = new Set([before.side, ...evs.map((e) => e.side)]);
    if (new Set(rects).size > 1 || sides.size > 1 || under) moved.push(line);
    if (!opened) { misses.push(line); await page.screenshot({ path: join(outDir, `skip-miss-${view}-${done}.png`) }); }
    log(line);
    if (!opened) await page.waitForFunction(() => !!document.querySelector('.arena-actions button[data-act="wait"]') || !!document.querySelector("[data-summary]"), { timeout: 60_000 }).catch(() => undefined);
  }
  await P.browser.close();
  log(`skip ${view}: ${misses.length} of ${done} taps missed; SKIP moved during ${moved.length} of them`);
  if (misses.length || moved.length) throw new Error(`skip ${view}: ${misses.length} missed, ${moved.length} moved under the tap:${[...misses, ...moved].map((l) => ` ${l}`).join("")}`);
  return { view, tries: done, misses: misses.length, moved: moved.length };
}

/** The bar as a finger finds it: inside the full-screen element (if any), on screen, and SKIP the element at its middle. */
const barState = (page) => page.evaluate(() => {
  const bar = document.querySelector(".arena-acting");
  const skip = document.querySelector('button[data-act="skip"]');
  const fs = document.fullscreenElement;
  if (!bar || !skip) return { bar: false };
  const r = bar.getBoundingClientRect(), k = skip.getBoundingClientRect();
  const at = document.elementFromPoint(k.left + k.width / 2, k.top + k.height / 2);
  return {
    bar: true, inFull: fs ? fs.contains(bar) : null, full: fs ? (fs.className || fs.tagName).toString().slice(0, 40) : null,
    rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    onScreen: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    skipHit: !!at && (at === skip || skip.contains(at)), under: at && !(at === skip || skip.contains(at)) ? (at.className || at.tagName).toString().slice(0, 40) : "",
  };
});

/**
 * Round 4 (the lead, 2026-12-23): FULL SCREEN while a round plays (1440, and a phone held sideways at 844 x 390: the
 * button isn't drawn at 760 px and below), 3D and FLAT: the bar inside the full-screen element and on screen, SKIP the
 * element at its middle, and a press of SKIP (S at 1440, a tap on the phone) opening my turn within 2 s. A frame each:
 * docs/mockups/arena-pace-fullscreen-<view>-<w>.png.
 */
async function fullscreenRun(base, vp, view) {
  const label = `fs-${view}-${vp.width}`;
  const { P } = await setUp(base, label, vp, view, 4);
  const { page } = P;
  await playRound(P); // the monsters in
  await press(P, await page.waitForSelector(".arena-tools .fs-btn", { visible: true }));
  await page.waitForFunction(() => !!document.fullscreenElement, { timeout: T });
  await sleep(600);
  await page.evaluate(() => document.querySelector('.arena-actions button[data-act="wait"]').click());
  await page.waitForFunction(() => window.__commonsArena?.pace?.().holding, { timeout: T });
  await sleep(1200);
  const st = await barState(page);
  await page.screenshot({ path: join(mockups, `arena-pace-fullscreen-${view}-${vp.width}.png`) });
  if (!st.bar || !st.inFull || !st.onScreen || !st.skipHit) throw new Error(`${label}: the bar in FULL SCREEN: ${JSON.stringify(st)}`);
  const t = Date.now();
  if (P.touch) await (await page.$('button[data-act="skip"]')).tap(); else await page.keyboard.press("s");
  await page.waitForFunction(() => !!document.querySelector('.arena-actions button[data-act="wait"]') || !!document.querySelector("[data-summary]"), { timeout: 2000 });
  const still = await page.evaluate(() => !!document.fullscreenElement);
  log(`${label}: full screen on ${st.full}; the bar inside it ${st.inFull}, on screen at ${st.rect.join(",")}, SKIP under a finger ${st.skipHit}; SKIP opened my turn in ${Date.now() - t} ms, still full screen ${still}`);
  if (P.errors.length) throw new Error(`${label}: ${P.errors.join("; ")}`);
  await P.browser.close();
  return { label, ...st };
}

/**
 * Round 4: a very short window (390 x 560) while a round plays: what the fixed bar covers. The pane is scrolled through
 * from top to bottom; at each place every control in the pane (buttons, links, the turn strip) that intersects the bar
 * and isn't the element at its own middle is listed. A control covered at every scroll place is unreachable while the
 * round plays. Frames docs/mockups/arena-pace-short-390x560-<top|bottom>.png.
 */
async function shortRun(base, view = "flat") {
  const vp = { width: 390, height: 560, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
  const label = `short-${view}`;
  const { P } = await setUp(base, label, vp, view, 4);
  const { page } = P;
  await playRound(P);
  await page.evaluate(() => document.querySelector('.arena-actions button[data-act="wait"]').click());
  await page.waitForFunction(() => window.__commonsArena?.pace?.().holding, { timeout: T });
  await sleep(500);
  const r = await page.evaluate(async () => {
    const pane = document.querySelector(".arena-pane");
    const bar = document.querySelector(".arena-acting").getBoundingClientRect();
    const name = (el) => (el.getAttribute("data-act") || el.getAttribute("aria-label") || el.textContent || "").trim().replace(/[ ]+/g, " ").slice(0, 30) || el.className.toString().slice(0, 30);
    const controls = () => [...pane.querySelectorAll("button, a, [role=button], [data-strip]")].filter((e) => e.getClientRects().length && !e.closest(".arena-acting") && !e.closest(".arena-sr"));
    const reach = new Map(); // name -> reachable at some scroll place
    const covered = new Set();
    const max = pane.scrollHeight - pane.clientHeight;
    for (let y = 0; ; y = Math.min(max, y + 60)) {
      pane.scrollTop = y;
      await new Promise((res) => requestAnimationFrame(() => res()));
      for (const el of controls()) {
        const b = el.getBoundingClientRect();
        if (b.bottom <= 0 || b.top >= innerHeight) continue; // off screen here
        const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        const ok = !!hit && (hit === el || el.contains(hit));
        const n = name(el);
        if (ok) reach.set(n, true); else if (!reach.get(n)) reach.set(n, false);
        if (!ok && b.bottom > bar.top && b.top < bar.bottom && b.right > bar.left && b.left < bar.right) covered.add(n);
      }
      if (y >= max) break;
    }
    const unreachable = [...reach].filter(([, ok]) => !ok).map(([n]) => n);
    return { bar: [Math.round(bar.left), Math.round(bar.top), Math.round(bar.width), Math.round(bar.height)], max, covered: [...covered], unreachable, controls: reach.size };
  });
  await page.evaluate(() => { document.querySelector(".arena-pane").scrollTop = 0; });
  await page.screenshot({ path: join(mockups, `arena-pace-short-390x560-top.png`) });
  await page.evaluate(() => { const p = document.querySelector(".arena-pane"); p.scrollTop = p.scrollHeight; });
  await sleep(150);
  await page.screenshot({ path: join(mockups, `arena-pace-short-390x560-bottom.png`) });
  log(`${label} 390x560: bar at ${r.bar.join(",")}; pane scrolls ${r.max} px; ${r.controls} controls; covered by the bar at some place: ${r.covered.join(" | ") || "none"}; unreachable at every place while the round plays: ${r.unreachable.join(" | ") || "none"}`);
  await P.browser.close();
  if (r.unreachable.length) throw new Error(`${label} 390x560: unreachable while the round plays: ${r.unreachable.join(" | ")}`);
  return r;
}

async function hiddenTab(base) {
  const { P } = await setUp(base, "hidden-1440", { width: 1440, height: 900 }, "flat", 4);
  const { page } = P;
  await playRound(P); // monsters in
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await press(P, await page.$('.arena-actions button[data-act="wait"]'));
  await page.waitForFunction(() => { const p = window.__commonsArena?.pace?.(); return p && p.pending > 0; }, { timeout: T }).catch(() => {});
  const hiddenP = await pace(page);
  if (hiddenP.backlog > 4100) throw new Error(`hidden tab: ${hiddenP.backlog} ms waiting (the old rule's 4 s for a hidden tab)`);
  await sleep(1200);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const t = Date.now();
  await page.waitForFunction(() => !!document.querySelector('.arena-actions button[data-act="wait"]') || !!document.querySelector("[data-summary]"), { timeout: 6000 });
  log(`hidden tab: ${hiddenP.backlog} ms queued while hidden (${hiddenP.skipped} dropped), my turn ${Date.now() - t} ms after it was shown again`);
  await P.browser.close();
  return { queued: hiddenP.backlog, after: Date.now() - t };
}

async function reducedRun(base) {
  const { P } = await setUp(base, "reduce-1440", { width: 1440, height: 900 }, "3d", 4, { reduce: true });
  const { page } = P;
  let worst = 0;
  for (let k = 0; k < 3; k++) {
    const t = Date.now();
    await press(P, await page.$('.arena-actions button[data-act="wait"]'));
    await page.waitForFunction(() => !!document.querySelector('.arena-actions button[data-act="wait"]') || !!document.querySelector("[data-summary]"), { timeout: T });
    if (await page.$('button[data-act="skip"]')) throw new Error("reduce: SKIP shown (something held)");
    worst = Math.max(worst, Date.now() - t);
    if (await over(page)) break;
  }
  log(`reduce: my turn back ${worst} ms after WAIT at worst (the request's own time)`);
  await P.browser.close();
  return worst;
}

async function timings(base) {
  const out = {};
  for (const npcs of [0, 2, 4]) {
    const { P } = await setUp(base, `time-${npcs + 1}`, { width: 1440, height: 900 }, "flat", npcs);
    const ms = [];
    for (let k = 0; k < 3; k++) { const r = await playRound(P); ms.push(r.ms); if (r.over) break; }
    out[npcs + 1] = ms;
    log(`${npcs + 1} hero(es): rounds took ${ms.map((x) => (x / 1000).toFixed(1)).join(", ")} s`);
    await P.browser.close();
  }
  return out;
}

async function main() {
  const base = await startReal();
  await settleGpu(base);
  // ARENA_PACE_ONLY=boss|raise|two runs that step alone.
  const only = process.env.ARENA_PACE_ONLY;
  if (only) {
    const r = only === "fs" ? [
      await fullscreenRun(base, { width: 1440, height: 900 }, "3d"), await fullscreenRun(base, { width: 1440, height: 900 }, "flat"),
      await fullscreenRun(base, { width: 844, height: 390, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }, "3d"),
      await fullscreenRun(base, { width: 844, height: 390, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }, "flat"),
    ].map((x) => x.label) : only === "short" ? [await shortRun(base, "flat"), await shortRun(base, "3d")] : only === "frames" ? await (async () => { const out = []; for (let k = 0; k < Number(process.env.ARENA_PACE_REPEAT ?? 3); k++) out.push(await framesRun(base, { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }, process.env.ARENA_PACE_VIEW ?? "flat")); return out.map((x) => x.label); })() : only === "skip" ? [await skipLoop(base, "flat"), await skipLoop(base, "3d")] : only === "boss" ? await bossRun(base) : only === "raise" ? await raiseRun(base) : only === "two" ? await twoPeople(base) : undefined;
    console.log(`ARENA PACE PASS (${only}): ${JSON.stringify(r)}`);
    return;
  }
  const runs = [];
  for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }]) {
    for (const view of ["3d", "flat"]) runs.push(await framesRun(base, vp, view));
  }
  const skips = [await skipLoop(base, "flat"), await skipLoop(base, "3d")];
  const raise = await raiseRun(base);
  const two = await twoPeople(base);
  const hidden = await hiddenTab(base);
  const reduce = await reducedRun(base);
  const times = await timings(base);
  console.log(`ARENA PACE PASS: SKIP at 390 ${skips.map((x) => `${x.view} ${x.tries} taps, ${x.misses} missed, ${x.moved} moved`).join(", ")}; raise sheets ${Object.values(raise).length}; two people: ${two.length} turns watched; ${runs.map((r) => `${r.label} round ${(r.ms / 1000).toFixed(1)} s, ${r.acted} units named, ${r.frames} frames`).join("; ")}; hidden tab queued ${hidden.queued} ms, turn ${hidden.after} ms after shown; reduce: turn back in ${reduce} ms; rounds by party: ${Object.entries(times).map(([k, v]) => `${k}: ${v.map((x) => (x / 1000).toFixed(1)).join("/")} s`).join(", ")}`);
}

async function cleanup() {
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

let failed = false;
try { await main(); } catch (e) { failed = true; console.error("ARENA PACE FAIL:", e instanceof Error ? e.stack : e, `(frames in ${outDir})`); }
finally { await cleanup(); }
process.exit(failed ? 1 : 0);
