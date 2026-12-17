// What: browser check for the art rotation and the reaction layer (2026-12-03; src/art/registry.ts, picker.ts,
// ReactionLayer.tsx), against the REAL API.
// Places: at 390 and at 1440, every scene a place may show at that width is forced in turn (?art=<place>:<id>) and must
// show, loaded, with its width and height set, pixelated, its shape kept (never stretched), inside its box and the
// screen, with no sideways scroll: the sign-in page (signed out), the load screen (a cold load with the room list held),
// the home page of a person with no rooms, and a room with no messages. Then once unforced (?art=random): the pick
// must be one the place allows at that width. Under prefers-reduced-motion each place shows its scene's still frame
// instead of the animation. Since 2026-12-04 the load screen is the owner's Cozy Office at every width, and two places
// came with his Tabletop series: the TABLETOP landing with no tables (the robot at its pedestal on a phone, the party
// over the crystal wider, between START A TABLE and PUBLIC TABLES) and a table with nothing said yet (the camp at
// night), each photographed at 1440 and 390. The cutscenes' places are e2e/cutscene.mjs's.
// The dead-space places (2026-12-05, the art sheet's "Do these first"; registry STILL_PLACES, CROP_PLACES), each at 390
// and 1440 like the rest, each showing its still frame always (never the animation), each photographed at both widths
// (art-<place>-<width>.png): the Library shelf's foot (under "Nothing published yet"), the GAMES lobby's foot (under
// WATCH), the TABLETOP landing's foot once Avery has a table (with no picture under YOUR TABLES), the Flooded Hall's
// cover in the arena lobby (since 2026-12-05 in its card on the map picker, right of the card's words at 1440, the only
// card with one; at 390 not drawn and never fetched), a fight in the
// table's story while the arena plays (the troll's still at 1440, the dragon at 390; it replaces the campfire live when
// the arena starts with the story open, and the campfire comes back when the arena ends), and the profile card's cover
// strip (cropped with object-fit cover at 50% 55%, the card's whole width, 220 px tall from 1100 (wide pages, 2026-12-09;
// 170 between 761 and 1099) and 120 at 390, where
// the card starts at the top of the page).
// Reactions: on a board, the thumbs-up robot plays when I move a card into the Done column with MOVE: once (its CSS
// animation runs one time and stops on the last frame), in the bottom right corner inside the screen, never on the
// bell, never taking focus or clicks, with the polite words "Card N moved to Done"; it is gone about two seconds later
// and does not come back. It does NOT play for a card made in Done, a move inside one column, a move out of Done, or a
// move into Done by someone else (it reaches my page live). From the card dialog it plays with no words of its own
// (the dialog already says "In Done"). With "Little celebrations" off on /profile it does not play; under
// prefers-reduced-motion it does not play.
// Why: the owner's ask (2026-12-03): pictures that rotate and fit their places, and "a little robot that pops out of
// the corner of the screen with a thumbs-up" when you finish a task on the board.
// How: like card-moves.mjs, NO fixed port (the API on a fresh temp PGLITE_DIR and `vite preview` on free ephemeral
// ports, never a protected one). ONE Chrome launch, headless, on a throwaway profile, through lib/chrome.mjs (loaded by
// lib/load-screen.mjs); the three people are three browser contexts inside it. At the end it stops only the processes it
// started, by pid, and removes its temp folders. Run it alone: never beside another browser check or the API tests.
// Run:   node apps/web/e2e/art.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/art.mjs --mockups    (also copies the art-*.png screenshots to docs/mockups)
// Output: art-load-phone.png, art-load-desktop.png, art-signin.png, art-empty-home.png, art-empty-room.png,
// art-reaction.png, art-empty-tables-1440.png, art-empty-tables-390.png, art-empty-table-1440.png and
// art-empty-table-390.png, and (2026-12-05) art-<place>-1440.png and art-<place>-390.png for library-foot, games-foot,
// tables-foot, arena-cover, empty-fight and profile-cover, in a temp folder whose path is printed (kept). Prints
// "ART PASS: ..." or "ART FAIL: ...".
// Review fixes (2026-12-03): what each place may show is read from src/art/registry.ts itself (no hand copy); the load
// screen is also checked 56 px shorter than 100vh (a phone's browser bar showing) and must still fit unstretched; and
// a card someone else moved into Done while my edit was open is "In Done" after CANCEL, with no move into Done offered.
// Stale when: the registry stops loading in plain Node (it must import nothing and hold no enum), the places' classes
// change, or the reaction's timing changes (PLAY_MS and the window it is measured in).
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";
import { CROP_PLACES, eligible, PLACE_RULES, SCENES, STILL_PLACES } from "../src/art/registry.ts";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const mockups = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : undefined;
const outDir = mkdtempSync(join(tmpdir(), "commons-art-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const SHOTS = [
  "art-load-phone.png", "art-load-desktop.png", "art-signin.png", "art-empty-home.png", "art-empty-room.png", "art-reaction.png",
  // The owner's Tabletop series (2026-12-04): the TABLETOP landing with no tables, and a table with nothing said yet.
  "art-empty-tables-1440.png", "art-empty-tables-390.png", "art-empty-table-1440.png", "art-empty-table-390.png",
  // The dead-space places (2026-12-05): each at both widths.
  ...["library-foot", "games-foot", "tables-foot", "arena-cover", "empty-fight", "profile-cover"].flatMap((p) => [`art-${p}-1440.png`, `art-${p}-390.png`]),
];
/** The screenshots of a place at both widths (2026-12-05's naming, art-<place>-<width>.png). */
const shotsOf = (place) => ({ 1440: `art-${place}-1440.png`, 390: `art-${place}-390.png` });

/**
 * What each place may show at a phone's width and at a desktop's, read from the registry itself (review 2026-12-03:
 * a hand copy here made a newly added scene fail the unforced pick at random). Node loads registry.ts as it is.
 */
const SETS = Object.fromEntries(Object.keys(PLACE_RULES).map((p) => [p, { 390: eligible(p, 390).map((s) => s.id), 1440: eligible(p, 1440).map((s) => s.id) }]));
/** Each scene's still frame (a drawing that does not move is its own still). */
const STILLS = Object.fromEntries(SCENES.map((s) => [s.id, s.still]));
/** The scene a place's still check and screenshot use: its first animated one (at this width), else its first. */
const moving = (place, w) => {
  const from = w ? eligible(place, w) : SCENES.filter((s) => s.places.includes(place));
  return (from.find((s) => s.still !== s.file) ?? from[0]).id;
};
/** Where each place's picture sits, and the box it must stay inside. */
const WHERE = {
  load: { img: ".loadscreen .scene img", box: ".loadscreen picture", vertical: true },
  signin: { img: ".auth-page > .scene img", box: ".auth-page" },
  "empty-home": { img: ".home .empty-state .scene img", box: ".home-body" },
  "empty-room": { img: ".feed .empty-state .scene img", box: ".feed" },
  "empty-tables": { img: ".tabletop .empty-state .scene img", box: ".tabletop .ws-body" },
  "empty-table": { img: ".feed .empty-state .scene img", box: ".feed" },
  // The dead-space places (2026-12-05). reveal: scrolled into view (nearest) before its screenshot, the feet sitting
  // under lists that may run past the first screen; hiddenBelow: not in the page (and never fetched) under that width,
  // `holder` the block it would sit in; crop:
  // object-fit cover at that position, so the drawn box may have another shape than the file; decorative: alt="" and
  // aria-hidden on its <picture>; lazy: loading="lazy" (the feet may sit below the first screen).
  "library-foot": { img: ".library .lib-foot .scene img", box: ".lib-body", reveal: true, decorative: true, lazy: true },
  "games-foot": { img: ".games .games-foot .scene img", box: ".games .ws-body", reveal: true, decorative: true, lazy: true },
  "tables-foot": { img: ".tabletop .tables-foot .scene img", box: ".tabletop .ws-body", reveal: true, decorative: true, lazy: true },
  // 2026-12-05 (the arena contest's map picker): the cover lives in the Flooded Hall's card, right of its words.
  "arena-cover": { img: '.arena-pane .map-card[data-map="flooded-hall"] .scene img', box: '.arena-pane .map-card[data-map="flooded-hall"]', hiddenBelow: 1024, holder: '.arena-pane .map-card[data-map="flooded-hall"]', decorative: true },
  // The fight is the empty state's picture, as the campfire it replaces: its words are the registry's alt.
  "empty-fight": { img: '.story-pane .feed .empty-state[data-place="empty-fight"] .scene img', box: ".story-pane .feed", reveal: true },
  "profile-cover": { img: ".profile-cover .scene img", box: ".profile-box", crop: "50% 55%", decorative: true },
};
/** The thumbs-up: 9 frames of 140 ms, then REST_MS 600 and LEAVE_MS 260 (src/art/ReactionLayer.tsx). */
const PLAY_MS = 9 * 140;

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[art ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-art-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];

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
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.real: VITE_MOCK=0
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: {
      port: webPort, strictPort: true, host: "127.0.0.1",
      proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } },
    },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${webPort}`;
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${child.pid}) + preview :${webPort} up`);
  return { base };
}

/**
 * One person: a page in its own browser context (its own cookies and storage) inside the one Chrome. `ctl.hold` holds
 * the page's GET /api/v1/rooms until released (the load screen waits for it); window.__reactions records every reaction
 * the layer puts in the page (when it came and when it went).
 */
async function person(browser, label, viewport) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport(viewport);
  page.setDefaultTimeout(T);
  await page.evaluateOnNewDocument(() => {
    window.__reactions = [];
    const t0 = performance.now();
    new MutationObserver((list) => {
      for (const m of list) {
        for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList.contains("reaction")) window.__reactions.push({ name: n.dataset.reaction, at: Math.round(performance.now() - t0), gone: 0 });
        for (const n of m.removedNodes) {
          if (n.nodeType === 1 && n.classList.contains("reaction")) {
            const r = window.__reactions.findLast((x) => !x.gone);
            if (r) r.gone = Math.round(performance.now() - t0);
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
  const ctl = { hold: null };
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (ctl.hold && req.method() === "GET" && u.pathname === "/api/v1/rooms") return void ctl.hold.then(() => req.continue().catch(() => undefined));
    req.continue().catch(() => undefined);
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, page, errors, ctl };
}

/** Hold the load screen up until release(): the room list is held and the gate's 4 s cap stretched in the next load. */
async function holdPicture(who) {
  let release;
  who.ctl.hold = new Promise((r) => { release = r; });
  const script = await who.page.evaluateOnNewDocument(() => {
    const realSetTimeout = window.setTimeout;
    window.setTimeout = function (fn, ms, ...rest) { return realSetTimeout.call(window, fn, ms === 4000 ? 600_000 : ms, ...rest); };
  });
  return async () => {
    release();
    who.ctl.hold = null;
    await who.page.removeScriptToEvaluateOnNewDocument(script.identifier).catch(() => undefined);
  };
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
  await page.type('input[type="password"]', "art-password-1234");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

/** The API from inside the page, with its session. */
const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);

/** Wait for the place's picture to be loaded, then measure it. A place not drawn at this width (hiddenBelow): wait for
 *  the block that would hold it, give a fetch time to start, then say whether a picture is drawn and whether any file
 *  of the place's scenes was fetched. */
async function measure(page, place) {
  const { img, box, hiddenBelow, holder } = WHERE[place];
  if (hiddenBelow && page.viewport().width < hiddenBelow) {
    await page.waitForSelector(holder, { timeout: T });
    await sleep(1200);
    const files = SCENES.filter((s) => s.places.includes(place)).flatMap((s) => [s.file, s.still]);
    return page.evaluate((s, fs) => {
      const i = document.querySelector(s);
      return {
        hidden: true, id: i?.closest("picture")?.getAttribute("data-scene"), inPage: !!i, drawn: !!i && i.getClientRects().length > 0 && i.getBoundingClientRect().width > 0,
        fetched: performance.getEntriesByType("resource").map((e) => new URL(e.name).pathname).filter((p) => fs.includes(p)), vw: innerWidth, sw: document.documentElement.scrollWidth,
      };
    }, img, files);
  }
  await page.waitForFunction((s) => { const i = document.querySelector(s); return i && i.complete && i.naturalWidth > 0; }, { timeout: T }, img)
    .catch(async () => { throw new Error(`${place}: no loaded picture at ${img} (${await page.evaluate((s) => document.querySelector(s)?.outerHTML ?? "none", img)})`); });
  return page.evaluate((imgSel, boxSel) => {
    const i = document.querySelector(imgSel);
    const r = i.getBoundingClientRect();
    const b = document.querySelector(boxSel)?.getBoundingClientRect();
    const cs = getComputedStyle(i);
    const bw = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    const bh = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    return {
      id: i.closest("picture")?.getAttribute("data-scene"), src: new URL(i.currentSrc).pathname, nw: i.naturalWidth, nh: i.naturalHeight,
      wAttr: i.getAttribute("width"), hAttr: i.getAttribute("height"), rendering: cs.imageRendering, fit: cs.objectFit, pos: cs.objectPosition,
      lazy: i.getAttribute("loading"), alt: i.getAttribute("alt"), hiddenFromReaders: i.closest("picture")?.getAttribute("aria-hidden") === "true",
      l: r.left, r: r.right, t: r.top, b: r.bottom, cw: r.width - bw, ch: r.height - bh,
      box: b ? { l: b.left, r: b.right, t: b.top, b: b.bottom } : null, vw: innerWidth, vh: innerHeight, sw: document.documentElement.scrollWidth,
    };
  }, img, box);
}

/** Every rule a placed picture must keep. */
function checkFit(m, place, w, want) {
  const at = `${place} at ${w} (${want ?? m.id})`;
  if (m.hidden) {
    // Not drawn at this width (2026-12-05: the Flooded Hall's cover under 1024 px): not in the page, nothing on the
    // screen, nothing downloaded (a lazy picture under display: none was fetched by Chrome, so it is left out).
    if (m.inPage || m.drawn) throw new Error(`${at}: in the page under ${WHERE[place].hiddenBelow} px (${JSON.stringify(m)})`);
    if (m.fetched.length) throw new Error(`${at}: not drawn, yet fetched ${m.fetched.join(", ")}`);
    if (m.sw > m.vw) throw new Error(`${at}: the page scrolls sideways (${m.sw} > ${m.vw})`);
    return `none (not in the page under ${WHERE[place].hiddenBelow} px, nothing fetched)`;
  }
  if (want && m.id !== want) throw new Error(`${at}: shows ${m.id}`);
  if (!m.wAttr || !m.hAttr) throw new Error(`${at}: no width and height set`);
  if (m.rendering !== "pixelated") throw new Error(`${at}: image-rendering is ${m.rendering}`);
  // A still place (2026-12-05: where people read or play) shows the still frame at every motion setting.
  if (STILL_PLACES.includes(place) && m.src !== STILLS[m.id]) throw new Error(`${at}: shows ${m.src}, not its still ${STILLS[m.id]} (a still place)`);
  if (WHERE[place].decorative && (m.alt !== "" || !m.hiddenFromReaders)) throw new Error(`${at}: decoration a screen reader can reach (alt "${m.alt}", aria-hidden ${m.hiddenFromReaders})`);
  if (WHERE[place].lazy && m.lazy !== "lazy") throw new Error(`${at}: loading is ${m.lazy}, not lazy`);
  const shape = m.nw / m.nh;
  const drawn = m.cw / m.ch;
  if (CROP_PLACES.includes(place)) {
    // Cropped to its box, never stretched: object-fit cover keeps the file's shape and cuts what overflows.
    if (m.fit !== "cover") throw new Error(`${at}: a cropped place drawn with object-fit ${m.fit}`);
    if (WHERE[place].crop && m.pos !== WHERE[place].crop) throw new Error(`${at}: object-position ${m.pos}, not ${WHERE[place].crop}`);
  } else if (Math.abs(drawn - shape) / shape > 0.02) throw new Error(`${at}: stretched (drawn ${m.cw.toFixed(1)}x${m.ch.toFixed(1)}, file ${m.nw}x${m.nh})`);
  if (m.l < -0.5 || m.r > m.vw + 0.5) throw new Error(`${at}: runs past the screen's sides ${JSON.stringify(m)}`);
  if (m.box && (m.l < m.box.l - 0.5 || m.r > m.box.r + 0.5)) throw new Error(`${at}: wider than its box ${JSON.stringify(m)}`);
  if (WHERE[place].vertical && (m.t < m.box.t - 0.5 || m.b > m.box.b + 0.5 || m.t < -0.5 || m.b > m.vh + 0.5)) throw new Error(`${at}: taller than its box ${JSON.stringify(m)}`);
  if (m.sw > m.vw) throw new Error(`${at}: the page scrolls sideways (${m.sw} > ${m.vw})`);
  return `${m.id} ${Math.round(m.cw)}x${Math.round(m.ch)}`;
}

/** Show the place at this width, forced to `id` (or ?art=random), and check it. `open` loads the page; returns the measure. */
async function showPlace(who, place, w, id, open) {
  await who.page.setViewport(w === 390 ? PHONE : DESKTOP);
  const m = await open(id ? `art=${place}:${id}` : "art=random");
  const got = checkFit(m, place, w, id);
  if (!id && !m.hidden && !SETS[place][w].includes(m.id)) throw new Error(`${place} at ${w}, unforced: picked ${m.id}, not one of ${SETS[place][w]}`);
  return got;
}

/**
 * Each scene the place allows at 390 and 1440, then one unforced pick at each; then the still under reduced motion (of
 * the place's first animated scene). `shotFile`: a screenshot of its first animated scene at 1440, or (2026-12-04)
 * `{ 1440: file, 390: file }`, one at each width of the scene that width shows.
 */
async function everyScene(who, place, open, shotFile) {
  const seen = [];
  const stillId = moving(place);
  const shots = typeof shotFile === "string" ? [{ w: 1440, file: shotFile }] : Object.entries(shotFile ?? {}).map(([w, file]) => ({ w: Number(w), file }));
  for (const w of [390, 1440]) {
    for (const id of SETS[place][w]) seen.push(`${w}: ${await showPlace(who, place, w, id, open)}`);
    seen.push(`${w} unforced: ${await showPlace(who, place, w, undefined, open)}`);
  }
  for (const shot of shots) {
    await who.page.setViewport(shot.w === 390 ? PHONE : DESKTOP);
    await open(`art=${place}:${moving(place, shot.w)}`, async () => {
      // A foot under lists that may run past the first screen: brought into view (nearest: no move when it is in view).
      if (WHERE[place].reveal) await who.page.evaluate((s) => document.querySelector(s)?.closest("picture")?.scrollIntoView({ block: "nearest" }), WHERE[place].img);
      await who.page.screenshot({ path: join(outDir, shot.file) });
    });
  }
  await who.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await who.page.setViewport(DESKTOP);
  const m = await open(`art=${place}:${stillId}`);
  await who.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  if (m.src !== STILLS[stillId]) throw new Error(`${place} under reduced motion shows ${m.src}, not the still ${STILLS[stillId]}`);
  checkFit(m, place, 1440, stillId);
  report.push(`${place}: ${seen.join("; ")}; reduced motion: ${m.src}`);
  log(report.at(-1));
}

/** The board as the page draws it: column name to card titles. */
const drawn = (page) => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll(".board-col:not(.board-add)")].map((c) => [c.querySelector(".col-name")?.textContent ?? "", [...c.querySelectorAll(".card-chip-title")].map((e) => e.textContent)]),
));
async function shows(page, col, title) {
  await page.waitForFunction((c, t) => {
    const box = [...document.querySelectorAll(".board-col")].find((b) => b.querySelector(".col-name")?.textContent === c);
    return box && [...box.querySelectorAll(".card-chip-title")].some((e) => e.textContent === t);
  }, { timeout: T }, col, title).catch(async () => { throw new Error(`the board never showed "${title}" in ${col}: ${JSON.stringify(await drawn(page))}`); });
}
const toggleOf = (title) => `.col-card button.card-move-toggle[aria-label$=": ${title}"]`;
async function choose(page, title, choice) {
  const sel = toggleOf(title);
  await page.waitForSelector(sel);
  if ((await page.$eval(sel, (el) => el.getAttribute("aria-expanded"))) !== "true") await page.click(sel);
  await page.waitForFunction((s, c) => [...(document.querySelector(s)?.closest(".col-card")?.querySelectorAll(".card-move-menu button") ?? [])].some((b) => b.getAttribute("aria-label") === c), { timeout: T }, sel, choice);
  const h = await page.evaluateHandle((s, c) => [...document.querySelector(s).closest(".col-card").querySelectorAll(".card-move-menu button")].find((b) => b.getAttribute("aria-label") === c), sel, choice);
  await h.asElement().click();
}
const reactionCount = (page) => page.evaluate(() => window.__reactions.length);
/** Nothing new plays within `ms` (longer than the layer needs to load the sheet and start). */
async function noReaction(page, before, what, ms = 2500) {
  await sleep(ms);
  const n = await reactionCount(page);
  if (n !== before || (await page.$(".reaction"))) throw new Error(`a reaction played for ${what} (${n - before} new)`);
}

async function realFlow({ base }) {
  const stamp = `${Date.now()}`.slice(-6);
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp("chrome"), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
  });
  browsers.push(browser);
  const S = await person(browser, "signed-out", DESKTOP);
  const A = await person(browser, "Avery", DESKTOP);
  const B = await person(browser, "Blake", DESKTOP);

  // 1. Sign-in (signed out).
  await everyScene(S, "signin", async (q, shoot) => {
    await gotoReady(S.page, `${base}/signin?${q}`);
    const m = await measure(S.page, "signin");
    if (shoot) await shoot();
    return m;
  }, "art-signin.png");

  // 2. The home page of a person with no rooms.
  await gotoReady(A.page, `${base}/signup?art=load:cozy-office`);
  await signup(A.page, `Avery${stamp.slice(-3)}`, `avery-art-${stamp}@example.test`);
  await everyScene(A, "empty-home", async (q, shoot) => {
    await gotoReady(A.page, `${base}/?${q}`);
    await A.page.waitForSelector(".home .empty-state .empty-actions .btn");
    const m = await measure(A.page, "empty-home");
    if (shoot) await shoot();
    return m;
  }, "art-empty-home.png");

  // 3. The load screen: a cold load of "/", the room list held while the picture is measured.
  await everyScene(A, "load", async (q, shoot) => {
    const release = await holdPicture(A);
    try {
      await A.page.goto(`${base}/?${q}`);
      await A.page.waitForSelector(".loadscreen:not(.leaving)");
      const m = await measure(A.page, "load");
      const card = await A.page.$eval(".loadscreen-card", (c) => { const b = c.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, vw: innerWidth, vh: innerHeight }; });
      if (card.l < 0 || card.r > card.vw || card.t < 0 || card.b > card.vh) throw new Error(`the load screen's name card is off the screen: ${JSON.stringify(card)}`);
      if (m.b > card.t + 0.5) throw new Error(`the load screen's picture runs under its name card: picture bottom ${m.b}, card top ${card.t}`);
      if (shoot) await shoot();
      return m;
    } finally {
      await release();
      await loadScreenGone(A.page);
    }
  });
  for (const [w, file] of [[390, "art-load-phone.png"], [1440, "art-load-desktop.png"]]) {
    const id = moving("load", w);
    await A.page.setViewport(w === 390 ? PHONE : DESKTOP);
    const release = await holdPicture(A);
    await A.page.goto(`${base}/?art=load:${id}`);
    await A.page.waitForSelector(".loadscreen:not(.leaving)");
    await measure(A.page, "load");
    await A.page.screenshot({ path: join(outDir, file) });
    await release();
    await loadScreenGone(A.page);
  }
  // A phone's browser bar showing (review 2026-12-03): there 100vh is the screen with the bar hidden, while the fixed
  // load screen is only as tall as what shows. Headless Chrome has no bar, so the check makes the load screen 56 px
  // shorter than 100vh; every load scene must still fit its box unstretched.
  const bar = [];
  for (const w of [390, 1440]) {
    for (const id of SETS.load[w]) {
      await A.page.setViewport(w === 390 ? PHONE : DESKTOP);
      const release = await holdPicture(A);
      try {
        await A.page.goto(`${base}/?art=load:${id}`);
        await A.page.waitForSelector(".loadscreen:not(.leaving)");
        await A.page.addStyleTag({ content: ".loadscreen { bottom: 56px !important; }" });
        const m = await measure(A.page, "load");
        try { bar.push(`${w}: ${checkFit(m, "load", w, id)}`); } catch (e) { throw new Error(`with a 56 px browser bar showing: ${e.message}`); }
      } finally {
        await release();
        await loadScreenGone(A.page);
      }
    }
  }
  report.push(`load screen with a 56 px browser bar showing (the screen shorter than 100vh): ${bar.join("; ")}`);
  log(report.at(-1));

  // 3a (2026-12-05, the art sheet's "Do these first"). The Library shelf's foot: a fresh site has nothing published, so
  // the picture sits right under "Nothing published yet", centred, nothing under it.
  const centred = (m) => Math.abs((m.l + m.r) / 2 - (m.box.l + m.box.r) / 2) <= 24; // the box's padding and a scrollbar
  await everyScene(A, "library-foot", async (q, shoot) => {
    await gotoReady(A.page, `${base}/library?${q}`);
    await A.page.waitForSelector(".library .lib-foot");
    const m = await measure(A.page, "library-foot");
    const empty = await A.page.$eval(".library .lib-empty", (e) => e.getBoundingClientRect().bottom);
    if (!(m.t >= empty)) throw new Error(`the Library's picture is not under "Nothing published yet" (${m.t} < ${empty})`);
    if (!centred(m)) throw new Error(`the Library's picture is not centred: ${JSON.stringify(m)}`);
    if (shoot) await shoot();
    return m;
  }, shotsOf("library-foot"));

  // 3a. The GAMES lobby's foot, under WATCH once every list is in.
  await everyScene(A, "games-foot", async (q, shoot) => {
    await gotoReady(A.page, `${base}/games?${q}`);
    await A.page.waitForSelector(".games .games-foot");
    const m = await measure(A.page, "games-foot");
    const watch = await A.page.evaluate(() => { const h = document.getElementById("watch"); const after = h?.nextElementSibling; return Math.max(h?.getBoundingClientRect().bottom ?? NaN, after?.getBoundingClientRect().bottom ?? NaN); });
    if (!(m.t > watch)) throw new Error(`the GAMES picture is not under WATCH (${m.t} <= ${watch})`);
    if (!centred(m)) throw new Error(`the GAMES picture is not centred: ${JSON.stringify(m)}`);
    const want = m.vw >= 1024 ? 320 : 260;
    if (Math.abs(m.r - m.l - want) > 8) throw new Error(`the GAMES picture is ${Math.round(m.r - m.l)} px wide at ${m.vw}, not about ${want}`);
    if (shoot) await shoot();
    return m;
  }, shotsOf("games-foot"));

  // 3a. The profile card's cover strip (Avery's own page): the card's whole width, cropped at 50% 55%, 170 px tall at
  // 1440 and 120 at 390, at the card's very top; on the phone the card starts at the top of the page. Wide pages
  // (2026-12-09): from 1100 px the card is up to 1160 px wide and the strip 220 px tall (Profiles.css), so the wider crop
  // keeps both faces.
  const meA = await api(A.page, "GET", "me");
  if (meA.status !== 200) throw new Error(`GET /me: ${JSON.stringify(meA)}`);
  await everyScene(A, "profile-cover", async (q, shoot) => {
    await gotoReady(A.page, `${base}/u/${meA.body.id}?${q}`);
    await A.page.waitForSelector(".profile-page .profile-name");
    const m = await measure(A.page, "profile-cover");
    const tall = m.vw <= 760 ? 120 : m.vw >= 1100 ? 220 : 170;
    if (Math.abs(m.ch - tall) > 1) throw new Error(`the profile cover is ${m.ch} px tall at ${m.vw}, not ${tall}`);
    if (m.l > m.box.l + 4 || m.r < m.box.r - 4 || m.t > m.box.t + 4) throw new Error(`the profile cover does not span the card's top: ${JSON.stringify(m)}`);
    // Since 2026-12-17 the page is in the app's shell: the card starts under the centre's header, not at the screen's top.
    const under = await A.page.$eval(".shell-head", (e) => e.getBoundingClientRect().bottom);
    if (m.vw <= 760 && m.box.t - under > 30) throw new Error(`on a phone the profile card does not start under the header (its top at ${m.box.t}, the header ends at ${under})`);
    if (shoot) await shoot();
    return m;
  }, shotsOf("profile-cover"));

  // 3b (2026-12-04, the owner's Tabletop series). The TABLETOP landing with no tables (Avery has none yet): under YOUR
  // TABLES, the robot at its pedestal on a phone, the party over the crystal wider; START A TABLE stays above it.
  await everyScene(A, "empty-tables", async (q, shoot) => {
    await gotoReady(A.page, `${base}/tabletop?${q}`);
    await A.page.waitForFunction(() => document.querySelector(".tabletop .ws-empty")?.textContent?.includes("You're not at any tables yet"), { timeout: T });
    const m = await measure(A.page, "empty-tables");
    const order = await A.page.evaluate(() => {
      const top = (s) => document.querySelector(s)?.getBoundingClientRect().top ?? NaN;
      return { start: top(".tabletop .start-table"), art: top(".tabletop .empty-state"), pub: top("#public-tables") };
    });
    if (!(order.start < order.art && order.art < order.pub)) throw new Error(`the TABLETOP picture is not between START A TABLE and PUBLIC TABLES: ${JSON.stringify(order)}`);
    if (shoot) await shoot();
    return m;
  }, { 1440: "art-empty-tables-1440.png", 390: "art-empty-tables-390.png" });

  // 3c. A table with nothing said yet: the camp at night in its STORY's feed (a workspace room keeps its own, step 4).
  const table = await api(A.page, "POST", "tables", { name: `art table ${stamp.slice(-4)}`, visibility: "private" });
  if (table.status !== 201) throw new Error(`start a table: ${JSON.stringify(table)}`);
  await everyScene(A, "empty-table", async (q, shoot) => {
    await gotoReady(A.page, `${base}/tabletop/${table.body.id}?${q}`);
    await A.page.waitForFunction(() => document.querySelector(".feed .empty-state")?.textContent?.includes("Say hi"), { timeout: T });
    const m = await measure(A.page, "empty-table");
    if (shoot) await shoot();
    return m;
  }, { 1440: "art-empty-table-1440.png", 390: "art-empty-table-390.png" });

  // 3d (2026-12-05). The TABLETOP landing's foot, now that Avery has a table: under PUBLIC TABLES, and no picture under
  // YOUR TABLES (one per page).
  const tid = table.body.id;
  await everyScene(A, "tables-foot", async (q, shoot) => {
    await gotoReady(A.page, `${base}/tabletop?${q}`);
    await A.page.waitForSelector(".tabletop .tables-foot");
    if (await A.page.$(".tabletop .empty-state")) throw new Error("the TABLETOP landing shows the no-tables picture beside its foot");
    const m = await measure(A.page, "tables-foot");
    const pub = await A.page.evaluate(() => { const h = document.getElementById("public-tables"); return Math.max(...[h, h?.nextElementSibling].map((e) => e?.getBoundingClientRect().bottom ?? NaN)); });
    if (!(m.t > pub)) throw new Error(`the TABLETOP foot is not under PUBLIC TABLES (${m.t} <= ${pub})`);
    if (!centred(m)) throw new Error(`the TABLETOP foot is not centred: ${JSON.stringify(m)}`);
    if (m.r - m.l > 481) throw new Error(`the TABLETOP foot is ${m.r - m.l} px wide (at most 480)`);
    if (shoot) await shoot();
    return m;
  }, shotsOf("tables-foot"));

  // 3e. The Flooded Hall's cover in the arena lobby (no arena yet: ARENA from the switch). Since 2026-12-05 (the arena
  // contest's map picker) it sits in the Flooded Hall's map card: at 1440 right of the card's name, author and blurb,
  // all three to its left; at 390 not drawn and not fetched.
  const hall = '.arena-pane .map-card[data-map="flooded-hall"]';
  const arenaView = async () => {
    // The switch arrives with the table's view, which can land after the app is drawn (ship 35's walk, 2026-12-05: under
    // load it came ~1.5 s after gotoReady, and a one-instant look skipped the click and waited 15 s on a STORY page).
    // Wait for the page to decide (the switch, or the arena pane already showing), then click if it's the switch.
    await A.page.waitForFunction(() => {
      const sw = document.querySelector('.table-switch button[data-view="arena"]');
      const intro = document.querySelector(".arena-pane .arena-intro");
      return (sw && sw.getClientRects().length) || (intro && intro.getClientRects().length);
    }, { timeout: T });
    const sw = await A.page.$('.table-switch button[data-view="arena"]');
    if (sw && (await sw.isVisible()) && (await sw.evaluate((b) => b.getAttribute("aria-pressed") !== "true"))) await sw.click();
    await A.page.waitForSelector(hall, { visible: true });
  };
  await everyScene(A, "arena-cover", async (q, shoot) => {
    await gotoReady(A.page, `${base}/tabletop/${tid}?${q}`);
    await arenaView();
    const m = await measure(A.page, "arena-cover");
    if (!m.hidden) {
      // The text itself (a Range over it): its lines are what wrap.
      const words = await A.page.evaluate((h) => [".map-name", ".map-by", ".map-blurb"].map((s) => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector(`${h} ${s}`));
        const r = range.getBoundingClientRect();
        return { t: r.top, r: r.right };
      }), hall);
      for (const x of words) if (x.r > m.l + 0.5) throw new Error(`the Flooded Hall's words run under its cover: ${JSON.stringify({ words, cover: m })}`);
      if (Math.abs(words[0].t - m.t) > 12) throw new Error(`the cover does not start beside the map's name: ${JSON.stringify({ words, cover: m })}`);
      if (m.box && m.r < m.box.r - 20) throw new Error(`the cover is not at the card's right: ${JSON.stringify(m)}`);
      // Only the Flooded Hall's card has a cover (the contest's four have no art of their own: their small maps only).
      const covers = await A.page.$$eval(".arena-pane .map-card", (els) => els.filter((e) => e.querySelector(".scene")).map((e) => e.dataset.map));
      if (JSON.stringify(covers) !== JSON.stringify(["flooded-hall"])) throw new Error(`map cards with a cover: ${JSON.stringify(covers)}`);
    }
    if (shoot) await shoot();
    return m;
  }, shotsOf("arena-cover"));

  // 3f. A fight in the story. With the story open at 1440 and the campfire showing, the arena starts (a seat with a
  // hero, then START, over the API): the fight replaces the campfire live, with no reload.
  await A.page.setViewport(DESKTOP);
  await gotoReady(A.page, `${base}/tabletop/${tid}?art=random`);
  await A.page.waitForSelector('.story-pane .feed .empty-state[data-place="empty-table"] .scene img');
  const seat = await api(A.page, "POST", `tables/${tid}/seats`, { characterName: "Mara", hero: "knight" });
  if (seat.status !== 200 && seat.status !== 201) throw new Error(`take a seat: ${JSON.stringify(seat)}`);
  const started = await api(A.page, "POST", `tables/${tid}/arena`, {});
  if (started.status !== 200 && started.status !== 201) throw new Error(`start the arena: ${JSON.stringify(started)}`);
  await A.page.waitForFunction(() => {
    const i = document.querySelector('.story-pane .feed .empty-state[data-place="empty-fight"] .scene img');
    return i && i.complete && i.naturalWidth > 0 && !document.querySelector('.story-pane [data-place="empty-table"]');
  }, { timeout: T }).catch(async () => { throw new Error(`the arena started and the story still shows ${await A.page.evaluate(() => document.querySelector(".story-pane .feed .empty-state")?.outerHTML.slice(0, 300) ?? "no empty state")}`); });
  const live = await measure(A.page, "empty-fight");
  checkFit(live, "empty-fight", 1440, "tabletop-troll-battle");
  report.push(`a fight starting with the story open: the campfire gave way to ${live.id} (${live.src}) live, no reload`);
  log(report.at(-1));
  await everyScene(A, "empty-fight", async (q, shoot) => {
    await gotoReady(A.page, `${base}/tabletop/${tid}?${q}`);
    // While an arena plays, a phone opens on ARENA: STORY (from 1280 px the two sit side by side, the switch hidden).
    const sw = await A.page.$('.table-switch button[data-view="story"]');
    if (sw && (await sw.isVisible())) await sw.click();
    await A.page.waitForFunction(() => document.querySelector('.story-pane .feed .empty-state[data-place="empty-fight"]')?.textContent?.includes("Say hi"), { timeout: T });
    const m = await measure(A.page, "empty-fight");
    if (shoot) await shoot();
    return m;
  }, shotsOf("empty-fight"));

  // 3g. The arena over: the camp at night again.
  const ended = await api(A.page, "POST", `tables/${tid}/arena/end`, {});
  if (ended.status !== 200 && ended.status !== 201) throw new Error(`end the arena: ${JSON.stringify(ended)}`);
  await gotoReady(A.page, `${base}/tabletop/${tid}?art=random`);
  await A.page.waitForSelector('.story-pane .feed .empty-state[data-place="empty-table"] picture[data-scene="tabletop-campfire"]', { timeout: T });
  if (await A.page.$('.story-pane [data-place="empty-fight"]')) throw new Error("the arena ended and the story still shows a fight");
  report.push("the arena ended: the story shows the campfire again");
  log(report.at(-1));

  // 4. A room with no messages (a public one, so Blake can join it later).
  const made = await api(A.page, "POST", "rooms", { name: `art room ${stamp.slice(-4)}`, visibility: "public" });
  if (made.status !== 201) throw new Error(`make a room: ${JSON.stringify(made)}`);
  const roomId = made.body.id;
  await everyScene(A, "empty-room", async (q, shoot) => {
    await gotoReady(A.page, `${base}/r/${roomId}?${q}`);
    await A.page.waitForFunction(() => document.querySelector(".feed .empty-state")?.textContent?.includes("Say hi"), { timeout: T });
    const m = await measure(A.page, "empty-room");
    if (shoot) await shoot();
    return m;
  }, "art-empty-room.png");

  // 5. The reaction. A board with cards in Doing; Blake joins the room to move one himself.
  await A.page.setViewport(DESKTOP);
  const boardRes = await api(A.page, "POST", `rooms/${roomId}/boards`, { name: "Art board" });
  if (boardRes.status !== 201) throw new Error(`make a board: ${JSON.stringify(boardRes)}`);
  const boardId = boardRes.body.board.id;
  const col = Object.fromEntries(boardRes.body.columns.map((c) => [c.name, c.id]));
  if (!boardRes.body.columns.find((c) => c.name === "Done")?.done) throw new Error("the new board's Done column does not count as done");
  const cards = {};
  for (const t of ["One", "Two", "Three", "Four", "Five", "Six"]) {
    const c = await api(A.page, "POST", `boards/${boardId}/cards`, { title: t, columnId: col.Doing });
    if (c.status !== 201) throw new Error(`card ${t}: ${JSON.stringify(c)}`);
    cards[t] = c.body;
  }
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, `Blake${stamp.slice(-3)}`, `blake-art-${stamp}@example.test`);
  const joined = await api(B.page, "POST", `rooms/${roomId}/join`);
  if (joined.status !== 200) throw new Error(`Blake's join: ${JSON.stringify(joined)}`);
  await gotoReady(A.page, `${base}/r/${roomId}/board/${boardId}`);
  await shows(A.page, "Doing", "Six");
  let n = await reactionCount(A.page);

  // Not for: a card made in Done; a move inside one column; someone else's move into Done (it reaches me live).
  await A.page.click('button[aria-label="Add a card to Done"]');
  await A.page.waitForSelector(".card-add input");
  await A.page.type(".card-add input", "Made in Done");
  await A.page.click(".card-add button[type=submit]");
  await shows(A.page, "Done", "Made in Done");
  await noReaction(A.page, n, "a card made in Done");
  await choose(A.page, "One", "Move down one");
  await A.page.waitForFunction(() => { const d = [...document.querySelectorAll(".board-col")].find((b) => b.querySelector(".col-name")?.textContent === "Doing"); return d?.querySelectorAll(".card-chip-title")[1]?.textContent === "One"; }, { timeout: T });
  await noReaction(A.page, n, "a move inside one column");
  const moved = await api(B.page, "POST", `cards/${cards.Two.id}/move`, { columnId: col.Done });
  if (moved.status !== 200) throw new Error(`Blake's move: ${JSON.stringify(moved)}`);
  await shows(A.page, "Done", "Two");
  await noReaction(A.page, n, "Blake's move into Done, seen live");
  report.push("no reaction for a card made in Done, a move inside one column, or another person's move into Done (live)");

  // Mine: MOVE on One, then Done. It plays once, in the corner, and leaves.
  await A.page.evaluate(() => document.activeElement?.blur());
  await choose(A.page, "One", "Move to Done");
  await A.page.waitForSelector(".reaction", { timeout: 5000 }).catch(() => { throw new Error("no reaction after my move into Done"); });
  const play = await A.page.evaluate(() => {
    const r = document.querySelector(".reaction");
    const s = r.querySelector(".reaction-sprite");
    const cs = getComputedStyle(s);
    const b = r.getBoundingClientRect();
    const bell = document.querySelector(".nbell-btn")?.getBoundingClientRect();
    return {
      name: r.dataset.reaction, hidden: r.getAttribute("aria-hidden"), pointer: getComputedStyle(r).pointerEvents,
      anim: cs.animationName, iterations: cs.animationIterationCount, fill: cs.animationFillMode, duration: cs.animationDuration, timing: cs.animationTimingFunction,
      box: { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width }, vw: innerWidth, vh: innerHeight,
      onBell: !!bell && bell.left < b.right && bell.right > b.left && bell.top < b.bottom && bell.bottom > b.top,
      focusInside: r.contains(document.activeElement), focusables: r.querySelectorAll("a, button, input, [tabindex]").length,
    };
  });
  if (play.name !== "card-done") throw new Error(`the reaction is ${play.name}`);
  if (play.hidden !== "true" || play.pointer !== "none" || play.focusInside || play.focusables) throw new Error(`the reaction can take focus or clicks: ${JSON.stringify(play)}`);
  if (play.anim !== "reaction-play" || play.iterations !== "1" || play.fill !== "forwards" || play.duration !== `${PLAY_MS / 1000}s`) throw new Error(`the reaction's animation is not one play that stops on its last frame: ${JSON.stringify(play)}`);
  if (play.box.l < 0 || play.box.r > play.vw || play.box.t < 0 || play.box.b > play.vh) throw new Error(`the reaction is off the screen: ${JSON.stringify(play)}`);
  if (play.box.r < play.vw - 40 || play.box.b < play.vh - 200) throw new Error(`the reaction is not in the bottom right corner: ${JSON.stringify(play)}`);
  if (play.onBell) throw new Error("the reaction covers the bell");
  if (play.box.w < 96 || play.box.w > 140) throw new Error(`the reaction is ${play.box.w}px wide`);
  await A.page.waitForFunction(() => /^Card \d+ moved to Done$/.test(document.querySelector(".reaction-words")?.textContent ?? ""), { timeout: 2000 })
    .catch(async () => { throw new Error(`the polite line says "${await A.page.$eval(".reaction-words", (e) => e.textContent)}"`); });
  const words = await A.page.$eval(".reaction-words", (e) => `${e.textContent} (${e.getAttribute("role")}, aria-live ${e.getAttribute("aria-live")})`);
  await sleep(PLAY_MS + 150); // on the last frame, resting
  await A.page.screenshot({ path: join(outDir, "art-reaction.png") });
  const last = await A.page.$eval(".reaction-sprite", (s) => getComputedStyle(s).backgroundPositionX).catch(() => "gone");
  if (last !== "100%") throw new Error(`after the play the sprite is at ${last}, not its last frame (100%)`);
  await A.page.waitForFunction(() => !document.querySelector(".reaction"), { timeout: 5000 }).catch(() => { throw new Error("the reaction never left"); });
  await sleep(1500);
  const life = await A.page.evaluate(() => window.__reactions);
  const mine = life.slice(n);
  if (mine.length !== 1 || (await A.page.$(".reaction"))) throw new Error(`one move played ${mine.length} reactions, or it came back: ${JSON.stringify(mine)}`);
  const lasted = mine[0].gone - mine[0].at;
  if (lasted < PLAY_MS + 300 || lasted > PLAY_MS + 2000) throw new Error(`the reaction stayed ${lasted} ms`);
  if (await A.page.$eval(".reaction-words", (e) => e.textContent)) throw new Error("the polite line kept its words after the reaction left");
  n += 1;
  report.push(`my move into Done: one play (${play.anim}, ${play.iterations} iteration, fill ${play.fill}, ${play.duration}, ${play.timing}), ${play.box.w}px at the bottom right, aria-hidden, pointer-events none, focus untouched, the bell clear; it said "${words}"; it rested on the last frame and was gone ${lasted} ms after it came, and did not come back`);
  log(report.at(-1));

  // A move out of Done: nothing.
  await choose(A.page, "One", "Move to Doing");
  await shows(A.page, "Doing", "One");
  await noReaction(A.page, n, "a move out of Done");

  // From the card dialog: it plays, with no words of its own (the dialog says "In Done").
  await gotoReady(A.page, `${base}/r/${roomId}/card/${cards.Three.id}`);
  await A.page.waitForSelector('.modal[role="dialog"] .card-move-menu');
  await clickText(A.page, ".modal .card-move-menu button", "Done");
  await A.page.waitForSelector(".reaction", { timeout: 5000 }).catch(() => { throw new Error("no reaction after my move into Done from the card dialog"); });
  const dialogWords = await A.page.$eval(".reaction-words", (e) => e.textContent);
  if (dialogWords) throw new Error(`from the dialog the layer said "${dialogWords}" over the dialog's own line`);
  await A.page.waitForFunction(() => document.querySelector(".modal .card-move-where")?.textContent?.startsWith("In Done"), { timeout: T });
  await A.page.waitForFunction(() => !document.querySelector(".reaction"), { timeout: 5000 });
  // (the page loads again below; each load keeps its own record)
  await A.page.keyboard.press("Escape");
  report.push(`from the card dialog: it played, with no words of its own (the dialog says "In Done")`);

  // Review (2026-12-03): Blake moves a card into Done while my EDIT is open in its dialog. The dialog skips live news
  // while I edit; after CANCEL it must read the card again, so it says "In Done", offers no move into Done (whose
  // answer would have celebrated Blake's move), and nothing plays.
  await gotoReady(A.page, `${base}/r/${roomId}/card/${cards.Six.id}`);
  await A.page.waitForFunction(() => document.querySelector(".modal .card-move-where")?.textContent?.startsWith("In Doing"), { timeout: T });
  n = await reactionCount(A.page);
  await clickText(A.page, ".modal .card-show .board-form-buttons button", "EDIT");
  await A.page.waitForSelector(".modal form.card-edit");
  const sixMoved = await api(B.page, "POST", `cards/${cards.Six.id}/move`, { columnId: col.Done });
  if (sixMoved.status !== 200) throw new Error(`Blake's move of Six: ${JSON.stringify(sixMoved)}`);
  await shows(A.page, "Done", "Six"); // the board behind the dialog has the news
  await clickText(A.page, ".modal form.card-edit .board-form-buttons button", "CANCEL");
  await A.page.waitForFunction(() => document.querySelector(".modal .card-move-where")?.textContent?.startsWith("In Done"), { timeout: 5000 })
    .catch(async () => { throw new Error(`after CANCEL the dialog says "${await A.page.$eval(".modal .card-move-where", (e) => e.textContent).catch(() => "nothing")}" for a card Blake moved to Done`); });
  if (await A.page.$('.modal .card-move-menu button[aria-label="Move to Done"]')) throw new Error("after CANCEL the dialog still offers a move into Done for a card already there");
  await noReaction(A.page, n, "Blake's move into Done while my edit was open");
  await A.page.keyboard.press("Escape");
  report.push(`a card Blake moved to Done while my edit was open: after CANCEL the dialog says "In Done", offers no move into Done, and nothing played`);

  // "Little celebrations" off on /profile: nothing. On again afterwards.
  await gotoReady(A.page, `${base}/profile`);
  const box = await A.page.waitForFunction(() => [...document.querySelectorAll(".pe-check")].find((l) => l.textContent.includes("Little celebrations"))?.querySelector("input"), { timeout: T });
  if (!(await box.evaluate((i) => i.checked))) throw new Error("Little celebrations is not on by default");
  await box.click();
  const stored = await A.page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("commons.celebrations.")));
  if (stored.length !== 1 || stored[0][1] !== "off") throw new Error(`the switch stored ${JSON.stringify(stored)}`);
  await A.page.screenshot({ path: join(outDir, "art-switch.png") });
  await gotoReady(A.page, `${base}/r/${roomId}/board/${boardId}`);
  n = await reactionCount(A.page); // a page load starts its own record
  await choose(A.page, "Four", "Move to Done");
  await shows(A.page, "Done", "Four");
  await noReaction(A.page, n, "my move into Done with Little celebrations off");
  await gotoReady(A.page, `${base}/profile`);
  const box2 = await A.page.waitForFunction(() => [...document.querySelectorAll(".pe-check")].find((l) => l.textContent.includes("Little celebrations"))?.querySelector("input"), { timeout: T });
  if (await box2.evaluate((i) => i.checked)) throw new Error("the switch did not stay off across a page load");
  await box2.click();
  report.push(`"Little celebrations" off on /profile (stored ${stored[0][0]} = off in this browser): my move into Done played nothing; on again after`);

  // Reduced motion: nothing, with the switch on.
  await A.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await gotoReady(A.page, `${base}/r/${roomId}/board/${boardId}`);
  n = await reactionCount(A.page);
  await choose(A.page, "Five", "Move to Done");
  await shows(A.page, "Done", "Five");
  await noReaction(A.page, n, "my move into Done under prefers-reduced-motion");
  await A.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  report.push("prefers-reduced-motion: my move into Done played nothing");

  for (const who of [S, A, B]) {
    // Expected: the signed-out GET /me before sign-up or on the sign-in page (401). Anything else fails.
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)/.test(e));
    if (errs.length) throw new Error(`${who.label} browser errors:\n${errs.join("\n")}`);
  }
}

let failed = false;
try {
  log(`screenshots go to ${outDir}${mockups ? ` (and the ${SHOTS.length} art-*.png to ${mockups})` : ""}`);
  await realFlow(await startReal());
  if (mockups) {
    mkdirSync(mockups, { recursive: true });
    for (const f of SHOTS) copyFileSync(join(outDir, f), join(mockups, f));
  }
  console.log(`ART PASS:\n- ${report.join("\n- ")}\nScreenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("ART FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) {
    c.stopping = true;
    if (c.exitCode === null && c.pid) {
      // Our own child by pid (never by name): /T takes tsx's node child with it.
      if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
      else c.kill("SIGTERM");
    }
  }
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
