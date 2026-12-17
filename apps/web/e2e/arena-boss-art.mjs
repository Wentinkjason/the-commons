// What: browser check and pictures for the arena bosses' art (card #8, the art lane, 2026-12-17): e2e/arena-boss-art.html
// (src/arena/boss-art-lab.tsx) draws the REAL arena board with one boss beside a Knight (west of it, or with knight=nw
// on the hex its art rises over) and an Ogre, the Knight's turn: lit hexes round the boss, the boss a target. For every
// boss and every look, at 780 and at 390 px (a phone): FLAT, shot; the art takes no tap (at each lit hex it overlaps,
// its middle and six points round it are the lit hex) and every such hex is outlined over it (full strength off the
// boss, 30% across it); the Knight's middle is the Knight; its own hex is its token (hover: the unit card with its big
// look); its look is the one asked for. In 3D, every boss's base look and the others, shot, with the
// board's draw calls and triangles (the boss and two regulars standing, the shadow pass included) and its height on
// screen beside the Knight's and the Ogre's.
// Why: the art is judged by looking at it on the board the site draws, and the tap rule (never cover another hex's
// target) is checked where it can break: in the browser.
// How: vite's dev server from apps/web on a free ephemeral port (never a protected one) serves the page; Chrome headless
// through lib/chrome.mjs with a throwaway profile in a temp folder (never the owner's); WebGL 2 from Chrome's own GPU,
// else SwiftShader.
// Run:   node apps/web/e2e/arena-boss-art.mjs   (BOSS_ART_OUT=<dir> for the pictures; default e2e/out/arena-boss-art)
//        Prints "BOSS ART PASS: {...}" or "BOSS ART FAIL: ...".
// What makes it stale: the lab page's query, ArenaBoard's hook (window.__commonsArena), HexMap's classes (.lit, .token,
// .boss-art, .boss-hit, .unit-card), a real table that can reach a boss (then check it there too).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { createServer } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const outDir = process.env.BOSS_ART_OUT || join(webDir, "e2e", "out", "arena-boss-art");
mkdirSync(outDir, { recursive: true });
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8794, 8795, 8080, 8790, 8792, 8796, 8831]);
const LOOKS = {
  cairnking: ["base", "phase3", "dazed"], undertow: ["base"], conductor: ["base", "phase2", "phase3"],
  bellfounder: ["base", "phase3"], corvin: ["base", "phase3"],
};
const browsers = [];
const temps = [];
let server;
const log = (...a) => console.log(`[boss-art ${new Date().toISOString().slice(11, 19)}]`, ...a);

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

async function launch(gpu = []) {
  const dir = mkdtempSync(join(tmpdir(), "commons-boss-art-"));
  temps.push(dir);
  const browser = await puppeteer.launch({
    executablePath: chromePath(), headless: true, userDataDir: dir, // a throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", ...gpu],
  });
  browsers.push(browser);
  return browser;
}

async function open(browser, base, q, viewport = { width: 780, height: 720 }) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // A failed load is told by its response (with its address: the dev page has no favicon, which is not an error here).
  page.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text()); });
  page.on("response", (r) => { if (r.status() >= 400 && !r.url().endsWith("/favicon.ico")) errors.push(`${r.status()} ${r.url()}`); });
  await page.setViewport({ ...viewport, deviceScaleFactor: 2 });
  await page.goto(`${base}/e2e/arena-boss-art.html?${new URLSearchParams(q)}`, { waitUntil: "load" });
  await page.waitForFunction(() => window.__bossLab?.ready === true, { timeout: 60_000 });
  return { page, errors };
}

/** FLAT: the shot, the look drawn, the art under the lit hexes and the Knight, the card on a hover. */
async function flat(browser, base, boss, look, knight = "w", width = 780) {
  const phone = width < 600;
  const { page, errors } = await open(browser, base, { boss, look, mode: "flat", knight }, phone ? { width, height: 844, hasTouch: true, isMobile: true } : { width, height: 720 });
  await page.waitForSelector(".hexmap [data-boss-art]");
  const r = await page.evaluate(() => {
    const art = document.querySelector(".hexmap [data-boss-art]");
    const box = art.getBoundingClientRect();
    const hit = document.querySelector(".hexmap .boss-hit").getBoundingClientRect();
    const hexH = hit.height;
    // Every lit hex the art's box overlaps: at its middle and six points half way to its corners, what a tap meets must
    // be that lit hex (the art takes none), and its outline is drawn over the art.
    const under = [];
    for (const el of document.querySelectorAll(".hexmap .lit")) {
      const b = el.getBoundingClientRect();
      if (b.right < box.left || b.left > box.right || b.bottom < box.top || b.top > box.bottom) continue;
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      const pts = [[cx, cy], ...[0, 1, 2, 3, 4, 5].map((i) => { const a = (Math.PI / 3) * i - Math.PI / 6; return [cx + Math.cos(a) * b.height / 4, cy + Math.sin(a) * b.height / 4]; })];
      const tops = pts.map(([x, y]) => document.elementFromPoint(x, y)).map((t) => (t === el ? "lit" : t?.closest("[data-boss-art]") ? "ART" : t?.getAttribute("class") ?? t?.tagName));
      const hexK = el.getAttribute("data-hex");
      under.push({ hex: hexK, top: tops.every((t) => t === "lit") ? "lit" : tops.join(","), outline: !!document.querySelector(`[data-lit-over="${hexK}"]`) });
    }
    const k = document.querySelector('.hexmap .token[data-unit="0"]').getBoundingClientRect();
    const kt = document.elementFromPoint(k.x + k.width / 2, k.y + k.height / 2)?.closest("[data-unit]")?.getAttribute("data-unit");
    // The drawn art's height: its top opaque pixel row to its feet, against a hex corner to corner.
    const rects = [...art.querySelectorAll("rect")].map((e) => e.getBoundingClientRect());
    const drawn = Math.max(...rects.map((q) => q.bottom)) - Math.min(...rects.map((q) => q.top));
    return {
      look: art.getAttribute("data-look"), tall: drawn / hexH, under, knightTop: kt, artEvents: getComputedStyle(art).pointerEvents,
      clip: { x: Math.max(0, box.x - hexH * 0.6), y: Math.max(0, box.y - hexH * 0.3), width: box.width + hexH * 1.2, height: box.height + hexH * 0.75 },
    };
  });
  if (r.look !== look) throw new Error(`${boss} ${look}: FLAT drew ${r.look}`);
  if (r.artEvents !== "none") throw new Error(`${boss}: the art takes taps (${r.artEvents})`);
  const covered = r.under.filter((u) => u.top !== "lit" || !u.outline);
  if (covered.length) throw new Error(`${boss} ${look}: lit hexes under the art not tappable or not outlined: ${JSON.stringify(covered)}`);
  if (r.knightTop !== "0") throw new Error(`${boss} ${look}: the Knight's middle is ${r.knightTop}, not the Knight`);
  const tag = (knight === "w" ? "" : `-knight-${knight}`) + (phone ? `-${width}` : "");
  await (await page.$(".arena-board")).screenshot({ path: join(outDir, `flat-${boss}-${look}${tag}.png`) });
  await page.screenshot({ path: join(outDir, `flat-${boss}-${look}${tag}-close.png`), clip: r.clip });
  let card;
  if (!phone && knight === "w" && (look === "base" || boss === "conductor")) {
    // Hover the boss's own hex: the unit card, with its big look.
    const h = await page.$eval(".hexmap .boss-hit", (el) => { const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
    await page.mouse.move(h.x, h.y);
    await page.waitForSelector(".unit-card [data-card-art]", { timeout: 5000 });
    card = await page.$eval(".unit-card", (el) => el.getAttribute("aria-label"));
    await (await page.$(".arena-board")).screenshot({ path: join(outDir, `flat-${boss}-${look}-card.png`) });
  }
  if (errors.length) throw new Error(`${boss} ${look}: browser errors: ${errors.join(" | ")}`);
  await page.close();
  return { tall: +r.tall.toFixed(2), litUnderArt: r.under.length, ...(card ? { card } : {}) };
}

/** 3D: the shot and the numbers. */
async function three(browser, base, boss, look) {
  const { page, errors } = await open(browser, base, { boss, look, mode: "3d" }, { width: 900, height: 760 });
  await page.waitForFunction(() => window.__commonsArena?.view3d === "ready" || window.__commonsArena?.view3d === "none", { timeout: 60_000 });
  const v = await page.evaluate(() => window.__commonsArena.view3d);
  if (v !== "ready") throw new Error(`3D would not start (${v})`);
  await new Promise((r) => setTimeout(r, 900));
  const lab = await page.evaluate(() => window.__bossLab);
  // The camera on the three, as a person would: the boss slid to the middle (the right button), then a scroll in, then
  // the pointer off the board (no unit card in the shot).
  const mid = await page.$eval(".arena3d-canvas", (c) => { const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height * 0.6 }; });
  const slide = async () => {
    const at = await page.evaluate((h) => window.__commonsArena.screenPoint(h.q, h.r), lab.boss);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down({ button: "right" });
    for (let k = 1; k <= 8; k++) await page.mouse.move(at.x + ((mid.x - at.x) * k) / 8, at.y + ((mid.y - at.y) * k) / 8);
    await page.mouse.up({ button: "right" });
    await new Promise((r) => setTimeout(r, 300));
  };
  await slide();
  await page.mouse.move(mid.x, mid.y);
  for (let i = 0; i < 12; i++) { await page.mouse.wheel({ deltaY: -300 }); await new Promise((r) => setTimeout(r, 60)); }
  await new Promise((r) => setTimeout(r, 300));
  await slide();
  await page.mouse.move(2, 2);
  await new Promise((r) => setTimeout(r, 700));
  const st = await page.evaluate(() => window.__commonsArena.stats());
  // Heights on screen: each unit's feet (placed) to the highest of its pixels straight above (figureAt).
  const heights = await page.evaluate(() => {
    const A = window.__commonsArena;
    const out = {};
    for (const p of A.placed()) {
      let top = p.y;
      for (let y = p.y; y > p.y - 600; y -= 2) { if (A.figureAt(p.x, y) === p.unit) top = y; }
      out[p.unit] = p.y - top;
    }
    return out;
  });
  await (await page.$(".arena-board")).screenshot({ path: join(outDir, `3d-${boss}-${look}.png`) });
  if (errors.length) throw new Error(`${boss} ${look} 3D: browser errors: ${errors.join(" | ")}`);
  await page.close();
  return {
    drawCalls: st.drawCalls, frameTriangles: st.frameTriangles, triangles: st.triangles, figures: st.figures,
    tallVsKnight: +(heights[1] / heights[0]).toFixed(2), tallVsOgre: +(heights[1] / heights[2]).toFixed(2),
  };
}

const result = { flat: {}, three: {} };
try {
  const port = await freePort();
  const modules = createRequire(import.meta.url).resolve("vite/package.json").replace(/[\\/]vite[\\/]package\.json$/, "");
  server = await createServer({
    root: webDir, configFile: join(webDir, "vite.config.ts"), logLevel: "warn", clearScreen: false,
    server: { host: "127.0.0.1", port, strictPort: true, hmr: false, fs: { allow: [repo, modules] } },
  });
  await server.listen();
  const base = `http://127.0.0.1:${port}`;
  log(`picture page on ${base}/e2e/arena-boss-art.html, pictures to ${outDir}`);
  let b = await launch();
  const only = process.env.BOSS_ART_ONLY; // "flat" or "3d"
  if (only !== "3d") {
    for (const [boss, looks] of Object.entries(LOOKS)) {
      for (const look of looks) {
        result.flat[`${boss}/${look}`] = await flat(b, base, boss, look);
        log(`FLAT ${boss} ${look}: ${JSON.stringify(result.flat[`${boss}/${look}`])}`);
      }
      // The Knight on the hex the art rises over: its token on top and its own, the lit hexes still the lit hexes.
      result.flat[`${boss}/base, the Knight over its shoulder`] = await flat(b, base, boss, "base", "nw");
      // A 390 px phone (a coarse pointer: the map pans), every look.
      for (const look of looks) result.flat[`${boss}/${look} at 390`] = await flat(b, base, boss, look, "w", 390);
    }
  }
  if (only !== "flat") {
    const probe = await (await b.newPage());
    const gl2 = await probe.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
    await probe.close();
    if (!gl2) { await b.close(); b = await launch(["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]); log("3D on SwiftShader"); }
    const runs = [...Object.keys(LOOKS).map((k) => [k, "base"]), ["cairnking", "phase3"], ["cairnking", "dazed"], ["conductor", "phase2"], ["corvin", "phase3"], ["bellfounder", "phase3"]];
    for (const [boss, look] of runs) {
      result.three[`${boss}/${look}`] = await three(b, base, boss, look);
      log(`3D ${boss} ${look}: ${JSON.stringify(result.three[`${boss}/${look}`])}`);
    }
  }
  console.log(`BOSS ART PASS: ${JSON.stringify(result)}`);
} catch (e) {
  console.log(`BOSS ART FAIL: ${e?.stack ?? e}`);
  process.exitCode = 1;
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  await server?.close().catch(() => {});
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* Chrome may still hold a file */ } }
}
