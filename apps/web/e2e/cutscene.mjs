// What: browser check for the cutscenes between spaces (PLAN.md "Added 2026-12-04 (Jason, TG 37039)";
// apps/web/src/home/Cutscene.tsx, cutscene-rules.ts, the art registry's "cut-<space>" places), in mock mode.
// 1. 1440 px, in #hand-project (WORK) with the floating chat open: LIBRARY on the spine shows the Library's cutscene
//    (the registry's cut-library picture, the load screen's card saying LIBRARY) before the Library page is ever painted
//    without it (a frame recorder); while it is up the spine link keeps the focus, #root is not inert, a click in the
//    middle of the screen reaches the page (pointer-events: none), the floating chat is on top of it and takes typing;
//    then it fades (the load screen's fade) and goes, the Library page under it, in under a second and a bit.
// 2. Within a space none: LIBRARY to MY WORKS; a room to another room. Back and forward (POP) none, across spaces too.
// 3. Under prefers-reduced-motion: TABLES shows its picture's still frame, holds its beat and goes with no fade.
// 4. 390 px: from the ☰ drawer, TABLES (switch the list, then go): the cutscene fits the phone (the picture inside its
//    box and the screen, never stretched, the card on screen, no sideways scroll), then the TABLETOP page.
// 5. Screenshots, the cutscene held up (its two timers stretched in that page only): cutscene-library-1440.png,
//    cutscene-tables-1440.png (the owner's party march), cutscene-chat-1440.png (the floating chat over it),
//    cutscene-library-390.png, cutscene-tables-390.png, cutscene-reduced-1440.png (the still).
// FORUMS is not a live space yet, so no link reaches it; GAMES went live with G2 (2026-12-04) and this check doesn't
// walk into it yet. Both slots, the tavern and chess-night, are unit-tested (src/art/picker.test.ts,
// src/home/cutscene-rules.test.ts).
// Why: the owner: "If you click on chess it shows the people playing chess and then it transitions into the chess game
// page ... Same with the tabletop dice game adventure thing." "Yeah same exact thing as the load screen".
// How: NO fixed port: `vite preview` of a mock build (mode "mock": the mock is opt-in since M23) on a free ephemeral
// port, never a protected one. ONE Chrome launch, headless, on a throwaway profile (through lib/chrome.mjs, loaded by
// lib/load-screen.mjs); each part is its own browser context. At the end it closes only what it started and removes its
// temp folders. Run it alone: never beside another browser check or the API tests.
// Run:   node apps/web/e2e/cutscene.mjs             (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/cutscene.mjs --mockups   (also copies the cutscene-*.png screenshots to docs/mockups)
// Prints "CUTSCENE PASS: ..." or "CUTSCENE FAIL: ...".
// What makes it stale: the cutscene's markup (.cutscene, data-space, .leaving), its times (CUT_MIN_MS 1500, CUT_CAP_MS
// 3000: the held shots stretch exactly those), the spine's and the drawer's selectors, or the mock's rooms.
import { copyFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";
import { SCENES } from "../src/art/registry.ts";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const mockups = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : undefined;
const outDir = mkdtempSync(join(tmpdir(), "commons-cutscene-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
/** The cutscene's shortest stay and its cap (src/home/cutscene-rules.ts), and the load screen's fade. */
const CUT_MIN_MS = 1500;
const CUT_CAP_MS = 3000;
const FADE_MS = 450;
const SHOTS = ["cutscene-library-1440.png", "cutscene-tables-1440.png", "cutscene-chat-1440.png", "cutscene-library-390.png", "cutscene-tables-390.png", "cutscene-reduced-1440.png"];
/** Each space's picture as the registry places it (one scene per cutscene place today). */
const slot = (space) => {
  const s = SCENES.filter((x) => x.places.includes(`cut-${space}`));
  if (s.length !== 1) throw new Error(`cut-${space} lists ${s.length} scenes; this check expects one`);
  return s[0];
};
const SPINE = (space) => `nav[aria-label="Spaces"] a[data-space="${space}"]`;
const PANEL = "section.floatchat";

const servers = [];
const browsers = [];
const temps = [];
const report = [];
const log = (...a) => console.log(`[cutscene ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-cutscene-${label}-`)); temps.push(d); return d; };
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

/**
 * One browser context with the recorder: every cutscene that comes in (its space), starts to leave, and goes, with
 * times; and, per animation frame, whether the watched page (window.__cut.watch) was drawn with no cutscene over it
 * before the cutscene had gone (a flash of the page).
 */
async function person(browser, label, viewport) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport(viewport);
  page.setDefaultTimeout(T);
  // Headless Chrome on a Windows box with "Animation effects" off reads as reduce (home.mjs 9b): ask for none.
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  await page.evaluateOnNewDocument(() => {
    const t0 = performance.now();
    const now = () => Math.round(performance.now() - t0);
    window.__cut = { events: [], flash: false, watch: null };
    new MutationObserver((list) => {
      for (const m of list) {
        for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList.contains("cutscene")) window.__cut.events.push({ e: "in", space: n.dataset.space, at: now() });
        for (const n of m.removedNodes) if (n.nodeType === 1 && n.classList.contains("cutscene")) window.__cut.events.push({ e: "out", at: now() });
        if (m.type === "attributes" && m.target.classList?.contains("cutscene") && m.target.classList.contains("leaving")) window.__cut.events.push({ e: "leaving", at: now() });
      }
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    const frame = () => {
      const c = window.__cut;
      if (c.watch && document.querySelector(c.watch) && !document.querySelector(".cutscene") && !c.events.some((e) => e.e === "out")) c.flash = true;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  return { label, page, errors, ctx };
}

/** Start a fresh record; `watch` is the new page's selector (the frame recorder looks for a flash of it). */
const resetRecord = (page, watch = null) => page.evaluate((w) => { window.__cut.events = []; window.__cut.flash = false; window.__cut.watch = w; }, watch);
const record = (page) => page.evaluate(() => window.__cut);

/** Wait for the cutscene to go; return the record with its times (in, leaving, out). */
async function gone(page, what) {
  await page.waitForFunction(() => !document.querySelector(".cutscene"), { timeout: CUT_CAP_MS + FADE_MS + 3000 })
    .catch(async () => { throw new Error(`${what}: the cutscene never went: ${JSON.stringify(await record(page))}`); });
  const r = await record(page);
  const at = (e) => r.events.find((x) => x.e === e)?.at;
  return { ...r, in: at("in"), leaving: at("leaving"), out: at("out"), ins: r.events.filter((e) => e.e === "in") };
}

/** No cutscene comes in within `ms` (longer than one would take to start). */
async function none(page, what, ms = 1200) {
  await sleep(ms);
  const r = await record(page);
  const ins = r.events.filter((e) => e.e === "in");
  if (ins.length || (await page.$(".cutscene"))) throw new Error(`${what}: a cutscene showed (${JSON.stringify(ins)})`);
}

/** The cutscene's picture and card, measured as e2e/art.mjs measures the load screen's. */
async function measureCurtain(page, what) {
  await page.waitForFunction(() => { const i = document.querySelector(".cutscene img"); return i && i.complete && i.naturalWidth > 0; }, { timeout: T })
    .catch(() => { throw new Error(`${what}: no loaded cutscene picture`); });
  const m = await page.evaluate(() => {
    const c = document.querySelector(".cutscene");
    const i = c.querySelector("img");
    const r = i.getBoundingClientRect();
    const b = c.querySelector("picture").getBoundingClientRect();
    const card = c.querySelector(".loadscreen-card").getBoundingClientRect();
    const cs = getComputedStyle(i);
    const bw = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    const bh = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    return {
      space: c.dataset.space, scene: c.querySelector("picture")?.dataset.scene, src: new URL(i.currentSrc).pathname, title: c.querySelector(".loadscreen-title")?.textContent,
      nw: i.naturalWidth, nh: i.naturalHeight, cw: r.width - bw, ch: r.height - bh, rendering: cs.imageRendering,
      l: r.left, r: r.right, t: r.top, b: r.bottom, box: { l: b.left, r: b.right, t: b.top, b: b.bottom },
      card: { l: card.left, r: card.right, t: card.top, b: card.bottom }, vw: innerWidth, vh: innerHeight, sw: document.documentElement.scrollWidth,
    };
  });
  const at = `${what} (${m.scene})`;
  if (m.rendering !== "pixelated") throw new Error(`${at}: image-rendering is ${m.rendering}`);
  if (Math.abs(m.cw / m.ch - m.nw / m.nh) / (m.nw / m.nh) > 0.02) throw new Error(`${at}: stretched (${m.cw.toFixed(1)}x${m.ch.toFixed(1)}, file ${m.nw}x${m.nh})`);
  if (m.l < m.box.l - 0.5 || m.r > m.box.r + 0.5 || m.t < m.box.t - 0.5 || m.b > m.box.b + 0.5) throw new Error(`${at}: the picture leaves its box ${JSON.stringify(m)}`);
  if (m.l < -0.5 || m.r > m.vw + 0.5 || m.t < -0.5 || m.b > m.vh + 0.5) throw new Error(`${at}: the picture leaves the screen ${JSON.stringify(m)}`);
  if (m.card.l < 0 || m.card.r > m.vw || m.card.t < 0 || m.card.b > m.vh) throw new Error(`${at}: the card is off the screen ${JSON.stringify(m.card)}`);
  if (m.b > m.card.t + 0.5) throw new Error(`${at}: the picture runs under the card`);
  if (m.sw > m.vw) throw new Error(`${at}: the page scrolls sideways (${m.sw} > ${m.vw})`);
  return m;
}

/** On a phone: open the ☰ drawer and go to a space by its spine entry (the first tap shows its list, the second goes). */
async function phoneSpace(page, space) {
  // The room has loaded (its message box drawn), so the header's ☰ is the one that stays.
  await page.waitForSelector('textarea[aria-label^="Message #"]', { visible: true });
  await page.waitForSelector(".roomhead button.menu-btn", { visible: true });
  await page.click(".roomhead button.menu-btn");
  await page.waitForSelector(`.app.drawer-rooms ${SPINE(space)}`, { visible: true });
  await sleep(350); // the drawer's 0.18 s slide in (no reduced motion here): a tap mid-slide lands off its box
  await page.click(SPINE(space)); // switches the drawer's list (Spine.tsx spineTapAction)
  await page.waitForSelector(`${SPINE(space)}.listed`);
  await page.click(SPINE(space)); // the space whose list shows: follows the link
}

/** Stretch the cutscene's two timers (its shortest stay and its cap) in this page's next loads, so it can be photographed. */
async function holdCutscenes(page) {
  return page.evaluateOnNewDocument((min, cap) => {
    const real = window.setTimeout;
    window.setTimeout = function (fn, ms, ...rest) { return real.call(window, fn, ms === min || ms === cap ? 600_000 : ms, ...rest); };
  }, CUT_MIN_MS, CUT_CAP_MS);
}

async function flow(base) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp("chrome"), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
  });
  browsers.push(browser);
  const lib = slot("library");
  const tables = slot("tables");

  // 1. WORK -> LIBRARY at 1440, the floating chat open.
  const A = await person(browser, "desktop", DESKTOP);
  await gotoReady(A.page, `${base}/r/r_hand`);
  if (!(await A.page.$(".mock-tag"))) throw new Error("the web app is not on the mock API");
  await A.page.waitForSelector(SPINE("library"));
  await A.page.click(".spine-chat");
  await A.page.waitForSelector(`${PANEL} .compose textarea`, { visible: true });
  if (await A.page.$(".cutscene")) throw new Error("a cutscene showed on the first page of the load");
  await resetRecord(A.page, ".library");
  await A.page.click(SPINE("library"));
  await A.page.waitForSelector(".cutscene");
  const during = await A.page.evaluate((panel) => {
    const c = document.querySelector(".cutscene");
    const mid = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    const box = document.querySelector(`${panel} .compose textarea`).getBoundingClientRect();
    const onChat = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return {
      leaving: c.classList.contains("leaving"), space: c.dataset.space, role: c.getAttribute("role"), label: c.getAttribute("aria-label"),
      scene: c.querySelector("picture")?.dataset.scene, title: c.querySelector(".loadscreen-title")?.textContent,
      focus: document.activeElement?.getAttribute("data-space") ?? document.activeElement?.tagName, inert: !!document.getElementById("root")?.inert,
      midOnCurtain: !!mid?.closest(".cutscene"), chatOnTop: !!onChat?.closest(panel), pointer: getComputedStyle(c).pointerEvents,
      path: location.pathname,
    };
  }, PANEL);
  if (during.leaving) throw new Error(`the cutscene was already leaving when first read: ${JSON.stringify(during)}`);
  if (during.space !== "library" || during.scene !== lib.id || during.title !== "LIBRARY" || during.role !== "status" || during.label !== "Opening Library") throw new Error(`WORK -> LIBRARY showed ${JSON.stringify(during)} (want library, ${lib.id})`);
  if (during.focus !== "library") throw new Error(`the cutscene moved the focus: ${during.focus}`);
  if (during.inert) throw new Error("the cutscene made #root inert");
  if (during.midOnCurtain || during.pointer !== "none") throw new Error(`a click in the middle lands on the cutscene (pointer-events ${during.pointer})`);
  if (!during.chatOnTop) throw new Error("the floating chat is not on top of the cutscene");
  await A.page.type(`${PANEL} .compose textarea`, "ok");
  const typed = await A.page.evaluate((panel) => ({ v: document.querySelector(`${panel} .compose textarea`).value, up: !!document.querySelector(".cutscene") }), PANEL);
  if (!typed.v.endsWith("ok")) throw new Error(`typing in the floating chat during the cutscene gave ${JSON.stringify(typed.v)}`);
  await A.page.evaluate((panel) => { const t = document.querySelector(`${panel} .compose textarea`); t.focus(); t.select(); }, PANEL);
  await A.page.keyboard.press("Backspace"); // never send it
  const r1 = await gone(A.page, "WORK -> LIBRARY");
  await A.page.waitForSelector(".library");
  if (r1.flash) throw new Error("the Library page was drawn before its cutscene covered it");
  if (r1.ins.length !== 1 || r1.ins[0].space !== "library") throw new Error(`cutscenes: ${JSON.stringify(r1.events)}`);
  if (r1.leaving === undefined) throw new Error("no fade: the cutscene never had its leaving step");
  const up = r1.out - r1.in;
  if (up < CUT_MIN_MS) throw new Error(`the cutscene left after ${up} ms, under its ${CUT_MIN_MS} ms beat`);
  // With the page ready the cutscene leaves at its beat plus the fade. The margin is the 0.5 s design's (500 + 450 fade,
  // ceiling 1300 = 350 over); 2d2e5b1 moved the beat to 1.5 s and left 1300 behind, which no run could pass (the floor
  // above is 1500). Ship 35's walk, 2026-12-05: 1967 ms measured.
  const CEIL = CUT_MIN_MS + FADE_MS + 350;
  if (up > CEIL) throw new Error(`the cutscene stayed ${up} ms with the page ready (want its ${CUT_MIN_MS} ms beat plus the ${FADE_MS} ms fade, under ${CEIL} ms)`);
  report.push(`1 (1440): WORK -> LIBRARY showed ${lib.id} with LIBRARY on the load screen's card before the page was drawn; the LIBRARY link kept the focus, #root not inert, a click in the middle reached the page, the floating chat on top took typing${typed.up ? " while it was up" : ""}; fade at ${r1.leaving - r1.in} ms, gone at ${up} ms`);
  log(report.at(-1));

  // 2. Within a space, and back / forward: none.
  await resetRecord(A.page);
  await A.page.click('.lib-rail a[href="/library/mine"]');
  await A.page.waitForFunction(() => location.pathname === "/library/mine");
  await none(A.page, "LIBRARY -> MY WORKS");
  await A.page.goBack(); // /library: within
  await A.page.waitForFunction(() => location.pathname === "/library");
  await A.page.goBack(); // /r/r_hand: across spaces, by back
  await A.page.waitForFunction(() => location.pathname === "/r/r_hand");
  await none(A.page, "back from the Library to the room");
  await A.page.goForward();
  await A.page.waitForFunction(() => location.pathname === "/library");
  await none(A.page, "forward into the Library");
  await gotoReady(A.page, `${base}/r/r_hand`);
  await resetRecord(A.page);
  const other = await A.page.evaluateHandle(() => [...document.querySelectorAll(".rail-left a.roomlink")].find((a) => /^\/r\//.test(a.getAttribute("href") ?? "") && !a.getAttribute("href").includes("r_hand")));
  if (!other.asElement()) throw new Error("no other room in WORK's list");
  const href = await other.evaluate((a) => a.getAttribute("href"));
  await other.asElement().click();
  await A.page.waitForFunction((h) => location.pathname === h, {}, href);
  await none(A.page, "a room to another room");
  await A.page.click('nav[aria-label="Spaces"] a[aria-label="Home"]');
  await A.page.waitForFunction(() => location.pathname === "/");
  await none(A.page, "a room to Home");
  report.push(`2: none within a space (LIBRARY -> MY WORKS, ${href.slice(0, 12)}… from #hand-project), none on back or forward (Library -> room by back, room -> Library by forward), none to Home`);
  log(report.at(-1));

  // 3. Reduced motion: TABLES shows its still, holds its beat, goes with no fade.
  await A.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await resetRecord(A.page, ".tabletop");
  await A.page.click(SPINE("tables"));
  await A.page.waitForSelector(".cutscene");
  // The picture's source is chosen a moment after it is put in the page (currentSrc is "" until then): read it once it
  // is. (2026-12-04: read at once, it said "/" 1 run in 3; the still holds for CUT_MIN_MS, far longer than the wait.)
  await A.page.waitForFunction(() => !!document.querySelector(".cutscene img")?.currentSrc, { timeout: 2000 }).catch(() => undefined);
  const still = await A.page.evaluate(() => new URL(document.querySelector(".cutscene img")?.currentSrc || "http://x/").pathname);
  const r3 = await gone(A.page, "Home -> TABLES, reduced motion");
  await A.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  if (tables.still === tables.file) throw new Error(`${tables.id} has no still frame of its own`);
  if (still !== tables.still) throw new Error(`under reduced motion the cutscene showed ${still}, not the still ${tables.still}`);
  if (r3.leaving !== undefined) throw new Error("under reduced motion the cutscene faded");
  if (r3.ins[0]?.space !== "tables") throw new Error(`Home -> TABLES: ${JSON.stringify(r3.events)}`);
  if (r3.out - r3.in < CUT_MIN_MS - 20) throw new Error(`under reduced motion it flashed for ${r3.out - r3.in} ms`);
  if (r3.flash) throw new Error("the TABLETOP page was drawn before its cutscene covered it");
  report.push(`3 (reduced motion): Home -> TABLES showed ${still}, held ${r3.out - r3.in} ms and went with no fade`);
  log(report.at(-1));
  if (A.errors.length) throw new Error(`browser errors:\n${A.errors.join("\n")}`);

  // 4. A phone: from the ☰ drawer to TABLES.
  const P = await person(browser, "phone", PHONE);
  await gotoReady(P.page, `${base}/r/r_hand`);
  await resetRecord(P.page, ".tabletop");
  await phoneSpace(P.page, "tables");
  await P.page.waitForSelector(".cutscene");
  const pm = await measureCurtain(P.page, "TABLES at 390");
  if (pm.space !== "tables" || pm.scene !== tables.id) throw new Error(`the phone's cutscene: ${JSON.stringify(pm)}`);
  const r4 = await gone(P.page, "TABLES at 390");
  await P.page.waitForSelector(".tabletop");
  if (r4.flash) throw new Error("on the phone the TABLETOP page was drawn before its cutscene covered it");
  report.push(`4 (390): from the drawer, TABLES showed ${pm.scene} ${Math.round(pm.cw)}x${Math.round(pm.ch)}, whole and inside the screen, the card on screen, no sideways scroll; gone at ${r4.out - r4.in} ms, then TABLETOP`);
  log(report.at(-1));
  if (P.errors.length) throw new Error(`phone browser errors:\n${P.errors.join("\n")}`);

  // 5. Screenshots, the cutscene held.
  const S = await person(browser, "shots", DESKTOP);
  await holdCutscenes(S.page);
  const shot = async (file) => { await S.page.screenshot({ path: join(outDir, file) }); };
  const held = async (what) => { await measureCurtain(S.page, what); await sleep(250); if (!(await S.page.$(".cutscene:not(.leaving)"))) throw new Error(`${what}: the held cutscene left`); };
  for (const [space, file] of [["library", "cutscene-library-1440.png"], ["tables", "cutscene-tables-1440.png"]]) {
    await gotoReady(S.page, `${base}/r/r_hand`);
    await S.page.click(SPINE(space));
    await held(`${space} at 1440`);
    await shot(file);
  }
  await gotoReady(S.page, `${base}/r/r_hand`);
  await S.page.click(".spine-chat");
  await S.page.waitForSelector(`${PANEL} .compose textarea`, { visible: true });
  await S.page.click(SPINE("library"));
  await held("library with the floating chat");
  await shot("cutscene-chat-1440.png");
  await S.page.click(".spine-chat"); // close it again (it is remembered per device)
  await S.page.setViewport(PHONE);
  for (const [space, file] of [["library", "cutscene-library-390.png"], ["tables", "cutscene-tables-390.png"]]) {
    await gotoReady(S.page, `${base}/r/r_hand`);
    await phoneSpace(S.page, space);
    await S.page.waitForFunction(() => !document.querySelector(".app.drawer-rooms"), { timeout: T });
    await sleep(300); // the drawer's slide out
    await held(`${space} at 390`);
    await shot(file);
  }
  await S.page.setViewport(DESKTOP);
  await S.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await gotoReady(S.page, `${base}/r/r_hand`);
  await S.page.click(SPINE("library"));
  await held("library, reduced motion");
  const heldStill = await S.page.evaluate(() => new URL(document.querySelector(".cutscene img").currentSrc).pathname);
  if (heldStill !== lib.still) throw new Error(`the reduced-motion shot shows ${heldStill}, not ${lib.still}`);
  await shot("cutscene-reduced-1440.png");
  report.push(`5: screenshots ${SHOTS.join(", ")}`);
  log(report.at(-1));
}

let failed = false;
try {
  log(`screenshots go to ${outDir}${mockups ? ` (and the cutscene-*.png to ${mockups})` : ""}`);
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.mock: VITE_MOCK=1
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  log(`preview :${port} up (mock)`);
  await flow(`http://127.0.0.1:${port}`);
  if (mockups) {
    mkdirSync(mockups, { recursive: true });
    for (const f of SHOTS) copyFileSync(join(outDir, f), join(mockups, f));
  }
  console.log(`CUTSCENE PASS:\n- ${report.join("\n- ")}\nScreenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.log(`CUTSCENE FAIL: ${e?.stack ?? e}`);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* Chrome may still hold a file */ } }
}
process.exit(failed ? 1 : 0);
