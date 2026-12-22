// What: browser check for SPACES-SPEC F2, the Forums web, the profile's FORUMS tab, COPY REFERENCE and chips in posts
// (research folder `people-and-agents-platform/SPACES-SPEC.md` sections 4 and 5), against the REAL API (the dev server)
// and in mock mode. Not part of `npm test`.
// Real API: Avery (made a site admin with `make-admin`, the API stopped for it), Blake and Cass sign up; ten more people
// fill a 31-post thread through the API meanwhile.
// 1. FORUMS is on the spine (the registry's live spaces); it opens /forums: the seed categories in order (seven since GAMES, 2026-12-06).
// 2. Avery starts "Do rooms need memory? <n>" in GENERAL from + NEW THREAD: its #1, "No replies yet · started by
//    Avery", FOLLOWING (the starter follows).
// 3. Blake QUOTEs #1 and replies naming @Avery: #2 carries "#1 by Avery: ..."; Avery's spine reads "Forums, unread" live,
//    her open thread shows #2 by itself within the 30 s refresh (spec 4 "Live"), the bell's "Blake mentioned you in"
//    opens /forums/t/<tid>/2, and the FORUMS mark goes once the thread is read.
// 4. COPY REFERENCE on #2: the clipboard holds `"<title>" #2, Blake, <day>. The Commons Forums.
//    https://koinon.place/forums/t/<tid>/2` exactly (5.1); COPY LINK the address.
// 5. Chips in posts: Avery's #3 pastes the reference, the thread's address and an unknown thread's: Blake reads
//    [POST] #2 in <title> · Blake and [THREAD] <title> · 2 replies, the unknown one a plain link; the reference pasted in
//    a room's chat is a [POST] chip on Blake's screen.
// 6. Avery EDITs #3 ("edited") and #1's title; Blake posts #4 and DELETEs it: "#4 deleted by its author" in its place.
// 7. Cass REPORTs #3: "Thanks: it's sent."; Avery's /admin/reports links to the post, which opens.
// 8. Avery moderates: HIDE #2 with a reason (her line "A moderator hid #2."; Blake reads "hidden by a moderator: off
//    topic" with his text; Cass reads "hidden by a moderator" with no text and the [POST] chip to #2 is a plain link
//    for her), SHOW AGAIN; LOCK (Blake's composer is "Locked by a moderator. No new replies."), UNLOCK; PIN (PINNED,
//    first in GENERAL); MOVE to THEORIES AND IDEAS (its line); HISTORY of #3; DELETE THREAD on Blake's "Delete me"
//    (Blake gets NOT FOUND), RESTORE on /admin/forums (back, with its line); + NEW CATEGORY there (a bad address refused
//    in the API's words, then made last) and ▲ (one up, on /forums too).
// 9. Search: Avery's word finds #1; in GENERAL, nothing (the thread moved).
// 10. Two pages: the filled thread reads PAGE 1 OF 2, ▶ opens page 2, /forums/t/<tid>/31 lands on page 2 with #31 marked.
// 11. FOLLOW / FOLLOWING on it, kept after a reload.
// 12. The profile hub: Blake opens Avery's FORUMS tab (tabs ABOUT, LIBRARY, FORUMS, PLAY; her thread and posts); Avery's
//     name card in their room says "FORUMS 2" and links there.
// 13. Rules in the browser: Cass (an account a day old at most) gets "New accounts can start 2 threads in their first
//     day. Try again in about 24 hours." under her third thread; Blake sees ANNOUNCEMENTS' "Only moderators start
//     threads in this category." and no + NEW THREAD.
// 14. Phone, 390 px: the ☰ drawer holds the spine and the categories; a category tapped there opens and closes it;
//     QUOTE, a reply, COPY REFERENCE from the ⋯ menu.
// 15. Widths 344, 390, 768, 1024 and 1440: the categories, a category, the thread, search and the FORUMS tab with no
//     sideways scroll; on a phone every control tapped is 44 px tall; the reply box at least 180 px wide; a post's ⋯
//     menu inside the screen.
// Mock (VITE_MOCK on), 390 and 1440: the seeded "Do rooms need memory?" with its QUOTE, its [LIB] and [THREAD] chips, the
// hidden #4 with its reason (the mock's Jason is a moderator), "#5 deleted by its author" and its line; a reply; COPY
// REFERENCE; Sam's reply through window.__commonsMockForums lights FORUMS live; the 34-post thread's two pages; no
// sideways scroll at the five widths.
// Screenshots docs/mockups/forums-<page>-<width>.png.
// Why: F2's "done" is used in a browser against the real API (the words are unit-tested: forum-state.test.ts,
// cite.test.ts, mock-forums.test.ts, forum-chip.test.tsx).
// How: like library.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview`
// take free ephemeral ports (never a protected one); Chrome (lib/chrome.mjs chromePath) runs headless on throwaway
// profiles; at the end it stops only the processes it started, by pid. `FORUMS_ONLY=mock|real` runs one half.
// Run:   node apps/web/e2e/forums.mjs        (builds the web app itself)
// Output: "FORUMS PASS: ..." or "FORUMS FAIL: ...".
// What makes it stale: F3 (agents in the forums), the forum classes (.fx-*), the seed categories, spec 4's sentences.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { cutsceneGone, gotoReady, loadScreenGone, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";
import { FORUM_CATEGORY_SEED, liveSpaces } from "@commons/shared";

const LIVE = liveSpaces().map((s) => s.id);
const SLUGS = FORUM_CATEGORY_SEED.map((c) => c.slug);
const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const shots = join(repo, "docs", "mockups");
mkdirSync(shots, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const PASSWORD = "forums-password-123";
const BOX = 'textarea[aria-label^="Message #"]';
const ONLY = process.env.FORUMS_ONLY;

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[forums ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-forums-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const utcDay = (iso) => new Date(iso).toISOString().slice(0, 10);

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

function startApi(env) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], { cwd: apiDir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}\n${out.slice(-2000)}`); });
  children.push(child);
  return child;
}
function stopChild(c) {
  c.stopping = true;
  if (c.exitCode === null && c.pid) {
    if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
    else c.kill("SIGTERM");
  }
}
function cli(script, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", script, ...args], { cwd: apiDir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("exit", (code) => resolve({ code, out, err }));
  });
}

/** A tiny API client with its own cookie (Node's fetch keeps none). */
function apiClient(base) {
  let cookie = "";
  const call = async (method, path, body) => {
    const res = await fetch(`${base}/api/v1/${path}`, {
      method,
      headers: { ...(method !== "GET" ? { "x-commons": "1" } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  };
  return { call };
}
async function signUp(base, name, email) {
  const c = apiClient(base);
  const res = await c.call("POST", "auth/signup", { email, password: PASSWORD, displayName: name });
  if (res.status !== 201) throw new Error(`sign-up ${email}: ${res.status} ${JSON.stringify(res.json)}`);
  return { ...c, id: res.json.id, name, email };
}

async function browserAt(label, viewport, origin) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  if (origin) await browser.defaultBrowserContext().overridePermissions(origin, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors };
}

async function signInUi(page, base, email) {
  await gotoReady(page, `${base}/signin`);
  await page.waitForSelector('input[type="email"]');
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  await clickText(page, "button", "SIGN IN");
  await signedIn(page);
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => (el.textContent?.trim() === t || el.textContent?.includes(t)) && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

/**
 * Nothing wider than the screen. Measured against the width the check set, not innerWidth: with a phone's emulation
 * (isMobile) Chrome widens the layout viewport to fit wide content, so innerWidth grows with the overflow it should catch.
 */
async function noSideways(page, what) {
  const w = page.viewport()?.width ?? 0;
  const got = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, iw: innerWidth }));
  if (got.sw > w || got.bw > w || got.iw > w) throw new Error(`${what}: the page is wider than the screen (${JSON.stringify({ ...got, w })})`);
}

async function tall(page, sel, min, what) {
  const boxes = await page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length)
    .map((e) => { const b = e.getBoundingClientRect(); return { t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), h: b.height }; }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const b of boxes) if (b.h < min - 0.5) throw new Error(`${what}: "${b.t}" is ${Math.round(b.h)} px tall (want ${min})`);
  return boxes.length;
}

const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const waitText = (page, sel, needle, timeout = T) => page.waitForFunction((s, n) => document.querySelector(s)?.textContent.includes(n), { timeout }, sel, needle)
  .catch(async () => { throw new Error(`waiting for "${needle}" in ${sel}; it reads ${JSON.stringify(await page.$eval(sel, (e) => e.textContent).catch(() => "(missing)"))}`); });
const post = (n) => `.fx-post[data-number="${n}"]`;

/** Open a ⋯ menu inside `scope` and choose the item that reads `item`. A click that didn't open it is said and tried again. */
async function menu(page, scope, item) {
  for (let i = 1; ; i++) {
    const before = await page.$eval(`${scope} .fx-more`, (b) => { const r = b.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)}`; });
    await page.click(`${scope} .fx-more`);
    if (await page.waitForSelector(`${scope} .fx-menu`, { timeout: 2_000 }).then(() => true, () => false)) break;
    const after = await page.$eval(`${scope} .fx-more`, (b) => { const r = b.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)}`; });
    if (i === 3) throw new Error(`the ⋯ menu in ${scope} didn't open after ${i} clicks (button at ${before}, then ${after})`);
    log(`(the ⋯ in ${scope} didn't open on click ${i}: the button was at ${before}, now ${after}; again)`);
  }
  await clickText(page, `${scope} .fx-menu button`, item);
}

/** The clipboard's plain text and html (the Windows clipboard keeps CRLF: read back as LF). */
async function clipboard(page) {
  await page.bringToFront();
  return page.evaluate(async () => {
    const items = await navigator.clipboard.read().catch(() => null);
    let html = null;
    if (items?.[0]?.types.includes("text/html")) html = await (await items[0].getType("text/html")).text();
    return { text: (await navigator.clipboard.readText()).split(String.fromCharCode(13, 10)).join(String.fromCharCode(10)), html };
  });
}

async function reply(page, body) {
  await page.waitForSelector('textarea[aria-label="Reply"]');
  await page.click('textarea[aria-label="Reply"]');
  await page.type('textarea[aria-label="Reply"]', body);
  const before = await page.evaluate(() => location.pathname);
  await page.click(".fx-send");
  await page.waitForFunction((b) => location.pathname !== b && /\/forums\/t\/[0-9A-Z]{8}\/\d+$/.test(location.pathname), { timeout: T }, before)
    .catch(async () => { throw new Error(`the reply didn't post: ${await page.$eval(".fx-composer", (e) => e.textContent).catch(() => "(no composer)")}`); });
  const n = Number(await page.evaluate(() => location.pathname.split("/").pop()));
  await page.waitForSelector(`${post(n)}.fx-target`);
  return n;
}

async function shoot(page, name, w) {
  await cutsceneGone(page);
  await noSideways(page, `${name} ${w}`);
  await page.screenshot({ path: join(shots, `forums-${name}-${w}.png`) });
}

const spineMark = (page) => page.$eval('a[data-space="forums"]', (a) => a.getAttribute("aria-label"));

// ---------------------------------------------------------------- the real API

async function realFlow() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const env = { PGLITE_DIR: tmp("pglite"), PORT: String(apiPort), SIGNUP_MODE: "open", PUBLIC_ORIGIN: base };
  let api = startApi(env);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": apiBase, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  await waitFor(`${apiBase}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${api.pid}) + preview :${webPort} up`);

  // 0. People; Avery becomes a site admin (the API stopped for make-admin, as the runbook says).
  const stamp = Date.now();
  const tag = String(stamp).slice(-5);
  const avery = await signUp(apiBase, "Avery", `forums-avery-${stamp}@example.test`);
  const blake = await signUp(apiBase, "Blake", `forums-blake-${stamp}@example.test`);
  const cass = await signUp(apiBase, "Cass", `forums-cass-${stamp}@example.test`);
  const fillers = [];
  for (let i = 1; i <= 10; i++) fillers.push(await signUp(apiBase, `Filler ${tag} ${i}`, `forums-filler-${i}-${stamp}@example.test`));
  stopChild(api);
  await sleep(800);
  const made = await cli("src/cli/make-admin.ts", [avery.email], env);
  if (made.code !== 0 || !/is now a site admin/.test(made.out)) throw new Error(`make-admin: exit ${made.code}\n${made.out}\n${made.err}`);
  api = startApi(env);
  await waitFor(`${apiBase}/api/v1/health`);
  log(`Avery, Blake, Cass and 10 fillers signed up; make-admin made Avery a site admin; API back up (pid ${api.pid})`);

  // The 31-post thread, filled through the API while the browsers work (10 seconds between one person's posts in a thread).
  const fill = (async () => {
    const th = await fillers[0].call("POST", "forums/c/agents-and-tools/threads", { title: `The counting game ${tag}`, body: "1" });
    if (th.status !== 201) throw new Error(`filler thread: ${th.status} ${JSON.stringify(th.json)}`);
    let n = 2;
    await sleep(10_500);
    for (let round = 0; round < 3; round++) {
      const started = Date.now();
      for (const f of fillers) {
        const r = await f.call("POST", `forums/t/${th.json.id}/posts`, { body: String(n++) });
        if (r.status !== 201) throw new Error(`filler post ${n - 1}: ${r.status} ${JSON.stringify(r.json)}`);
      }
      if (round < 2) await sleep(Math.max(0, 10_500 - (Date.now() - started)));
    }
    return th.json.id;
  })();
  fill.catch(() => undefined); // awaited in step 10

  // A room Avery and Blake share (the chat chip, the name card).
  const room = await avery.call("POST", "rooms", { name: `forum talk ${tag}` });
  if (room.status !== 201) throw new Error(`room: ${room.status}`);
  const inv = await avery.call("POST", `rooms/${room.json.id}/invites`, {});
  const acc = await blake.call("POST", `invites/${inv.json.code}/accept`);
  if (acc.status !== 200 && acc.status !== 201) throw new Error(`Blake's join: ${acc.status}`);
  const roomId = room.json.id;

  const A = await browserAt("avery", { width: 1440, height: 900 }, base);
  const B = await browserAt("blake", { width: 1440, height: 900 }, base);
  const C = await browserAt("cass", { width: 1440, height: 900 }, base);
  await signInUi(A.page, base, avery.email);
  await signInUi(B.page, base, blake.email);
  await signInUi(C.page, base, cass.email);
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");

  // 1. FORUMS on the spine; the categories.
  await gotoReady(A.page, `${base}/`);
  await A.page.waitForSelector('nav[aria-label="Spaces"] a[data-space="forums"]');
  const spine = await A.page.$$eval('nav[aria-label="Spaces"] a[data-space]', (as) => as.map((a) => a.dataset.space));
  if (spine.join(",") !== LIVE.join(",") || !spine.includes("forums")) throw new Error(`the spine holds ${JSON.stringify(spine)}`);
  await A.page.click('a[data-space="forums"]');
  await A.page.waitForFunction(() => location.pathname === "/forums");
  await A.page.waitForFunction(() => document.querySelector('a[data-space="forums"]')?.getAttribute("aria-current") === "page");
  await A.page.waitForSelector(".fx-cat-row");
  const cats = await A.page.$$eval(".fx-cat-row", (els) => els.map((e) => e.dataset.category));
  if (cats.join(",") !== SLUGS.join(",")) throw new Error(`the categories: ${cats}`);
  const rail = await A.page.$$eval(".fx-rail .fx-railitem .roomname", (els) => els.map((e) => e.textContent));
  if (!rail.includes("GENERAL") || rail.at(-1) !== "SEARCH") throw new Error(`the rail: ${rail}`);
  await shoot(A.page, "categories", 1440);
  log(`1: FORUMS on the spine (${spine.join(", ")}) opened /forums: the ${cats.length} categories in order (${cats.join(", ")}), the rail lists them and SEARCH`);

  // 2. Avery starts a thread.
  const title = `Do rooms need memory? ${tag}`;
  const word = `zyx${tag}`;
  await A.page.click('.fx-cat-row[data-category="general"] .fx-cat-name');
  await A.page.waitForFunction(() => location.pathname === "/forums/c/general");
  await waitText(A.page, ".fx-category", "No threads yet.");
  await A.page.click(".fx-new");
  await A.page.type('.fx-newthread input[aria-label="Title"]', title);
  await A.page.type('textarea[aria-label="First post"]', `What if every room kept a memory? ${word}`);
  await A.page.click(".fx-post-thread");
  await A.page.waitForFunction(() => /^\/forums\/t\/[0-9A-Z]{8}$/.test(location.pathname));
  const tid = A.page.url().split("/forums/t/")[1];
  await waitText(A.page, ".fx-title", title);
  await waitText(A.page, ".fx-meta", "No replies yet · started by Avery");
  await waitText(A.page, `${post(1)} .fx-author`, "Avery");
  if (await text(A.page, ".fx-follow") !== "FOLLOWING") throw new Error("the starter isn't following");
  await waitText(A.page, ".fx-audience-line", "Everyone signed in to The Commons can read this.");
  log(`2: Avery started ${tid} in GENERAL: #1, "No replies yet · started by Avery", FOLLOWING, the composer's audience sentence`);

  // 3. Blake quotes and replies; Avery hears of it live and her thread reads it by itself.
  await gotoReady(B.page, `${base}/forums/c/general`);
  await B.page.waitForSelector(`.fx-row[data-thread="${tid}"]`);
  await B.page.click(`.fx-row[data-thread="${tid}"] .fx-row-title`);
  await B.page.waitForSelector(post(1));
  await B.page.click(`${post(1)} .fx-quote-btn`);
  await waitText(B.page, ".fx-quoting", "Quoting #1 by Avery");
  const loadedAt = Date.now();
  const n2 = await reply(B.page, "Yes, @Avery, if the room can correct it.");
  if (n2 !== 2) throw new Error(`Blake's reply is #${n2}`);
  await waitText(B.page, `${post(2)} .fx-quote`, `#1 by Avery: What if every room kept a memory? ${word}`);
  await A.page.waitForFunction(() => document.querySelector('a[data-space="forums"]')?.getAttribute("aria-label") === "Forums, unread", { timeout: T })
    .catch(async () => { throw new Error(`Avery's FORUMS mark: ${await spineMark(A.page)}`); });
  await A.page.waitForSelector(post(2), { timeout: 40_000 });
  const lag = Math.round((Date.now() - loadedAt) / 1000);
  // The thread on screen read the new post, so it marks the notice read: the spine's mark goes by itself.
  await A.page.waitForFunction(() => document.querySelector('a[data-space="forums"]')?.getAttribute("aria-label") === "Forums", { timeout: T })
    .catch(async () => { throw new Error(`Avery's FORUMS mark stayed: ${await spineMark(A.page)}`); });
  await A.page.click(".nbell-btn");
  await clickText(A.page, ".nbell-item", "Blake mentioned you in");
  await A.page.waitForFunction((t) => location.pathname === `/forums/t/${t}/2`, {}, tid);
  await A.page.waitForSelector(`${post(2)}.fx-target`);
  await shoot(A.page, "thread", 1440);
  log(`3: Blake QUOTEd #1 and replied (#2 with "#1 by Avery"); Avery's spine read "Forums, unread" live, #2 appeared on her open thread by itself (${lag} s) and the mark went as it did; the bell's "Blake mentioned you in" opened /forums/t/${tid}/2`);

  // 4. COPY REFERENCE and COPY LINK.
  const p2At = await A.page.$eval(`${post(2)} time`, (t) => t.getAttribute("datetime"));
  const reference = `"${title}" #2, Blake, ${utcDay(p2At)}. The Commons Forums. https://koinon.place/forums/t/${tid}/2`;
  await menu(A.page, post(2), "COPY REFERENCE");
  await waitText(A.page, ".fx-note-text", "Reference copied");
  const ref = await clipboard(A.page);
  if (ref.text !== reference) throw new Error(`COPY REFERENCE: ${JSON.stringify(ref.text)} (want ${JSON.stringify(reference)})`);
  if (ref.html !== null && !ref.html.includes(`<a href="https://koinon.place/forums/t/${tid}/2">`)) throw new Error(`the reference's html: ${ref.html}`);
  await menu(A.page, post(2), "COPY LINK");
  await waitText(A.page, ".fx-note-text", "Link copied");
  const link = await clipboard(A.page);
  if (link.text !== `https://koinon.place/forums/t/${tid}/2`) throw new Error(`COPY LINK: ${link.text}`);
  log(`4: COPY REFERENCE put ${JSON.stringify(reference)} on the clipboard${ref.html ? " (and its html, the address linked)" : ""}; COPY LINK the post's address`);

  // 5. Chips in a post and in chat.
  await A.page.click(".fx-note .iconbtn");
  const n3 = await reply(A.page, `Blake said it best: ${reference}\n\nThe whole thread: https://koinon.place/forums/t/${tid} and nothing at https://koinon.place/forums/t/ZZZZZZZZ`);
  if (n3 !== 3) throw new Error(`Avery's reply is #${n3}`);
  await reloadReady(B.page);
  await B.page.waitForSelector(`${post(3)} a.fx-chip[data-chip="post"]`, { timeout: 20_000 });
  await B.page.waitForSelector(`${post(3)} a.fx-chip[data-chip="thread"]`, { timeout: 20_000 });
  const chips = await B.page.$$eval(`${post(3)} a.fx-chip`, (as) => as.map((a) => [a.getAttribute("aria-label"), a.getAttribute("href")]));
  const wantChips = [[`POST #2 in ${title} · Blake`, `/forums/t/${tid}/2`], [`THREAD ${title} · 2 replies`, `/forums/t/${tid}`]];
  if (JSON.stringify(chips) !== JSON.stringify(wantChips)) throw new Error(`the chips: ${JSON.stringify(chips)}`);
  const plain = await B.page.$$eval(`${post(3)} a.md-link`, (as) => as.map((a) => a.textContent));
  if (!plain.includes("https://koinon.place/forums/t/ZZZZZZZZ")) throw new Error(`the unknown thread's link: ${plain}`);
  const around = await text(B.page, `${post(3)} .fx-text`);
  if (!around.includes("Blake said it best:") || !around.includes("The Commons Forums.")) throw new Error(`the text around the chip: ${around}`);
  await gotoReady(A.page, `${base}/r/${roomId}`);
  await A.page.waitForSelector(BOX);
  await A.page.type(BOX, `From the forums: ${reference}`);
  await A.page.keyboard.press("Enter");
  await gotoReady(B.page, `${base}/r/${roomId}`);
  await B.page.waitForSelector('a.fx-chip[data-chip="post"]', { timeout: 20_000 });
  const chatChip = await B.page.$eval('a.fx-chip[data-chip="post"]', (a) => a.getAttribute("aria-label"));
  if (chatChip !== `POST #2 in ${title} · Blake`) throw new Error(`the chat chip: ${chatChip}`);
  await shoot(B.page, "chat-chip", 1440);
  log(`5: #3's pasted reference is "${wantChips[0][0]}" and the thread's address "${wantChips[1][0]}" on Blake's screen; an unknown thread stayed a plain link; in their room's chat the reference is a [POST] chip`);

  // 6. Edit and delete.
  await gotoReady(A.page, `${base}/forums/t/${tid}/3`);
  await A.page.waitForSelector(`${post(3)}.fx-target`);
  await menu(A.page, post(3), "EDIT");
  await A.page.waitForSelector(`${post(3)} .fx-edit textarea`);
  await A.page.click(`${post(3)} .fx-edit textarea`);
  await A.page.keyboard.down("Control"); await A.page.keyboard.press("End"); await A.page.keyboard.up("Control");
  await A.page.keyboard.type("\n\n(Edited to add: rooms already have docs.)");
  await A.page.click(`${post(3)} .fx-save`);
  await waitText(A.page, `${post(3)} .fx-post-head`, "edited");
  await waitText(A.page, `${post(3)} .fx-text`, "rooms already have docs");
  const title2 = `${title} (yes)`;
  await A.page.goto(`${base}/forums/t/${tid}/1`);
  await loadScreenGone(A.page);
  await A.page.waitForSelector(`${post(1)}.fx-target`);
  await menu(A.page, post(1), "EDIT");
  await A.page.waitForSelector(`${post(1)} .fx-edit input[aria-label="Title"]`);
  await A.page.click(`${post(1)} .fx-edit input[aria-label="Title"]`);
  await A.page.keyboard.press("End");
  await A.page.keyboard.type(" (yes)");
  await A.page.click(`${post(1)} .fx-save`);
  await waitText(A.page, ".fx-title", title2);
  await gotoReady(B.page, `${base}/forums/t/${tid}`);
  const n4 = await reply(B.page, "Wrong thread, sorry.");
  const blakeLastAt = Date.now(); // the API's 10 seconds between one person's posts in one thread count from here
  await menu(B.page, post(n4), "DELETE");
  await B.page.waitForSelector(".fx-dialog .fx-danger-btn");
  await B.page.click(".fx-dialog .fx-danger-btn");
  await waitText(B.page, `${post(n4)} .fx-gone-line`, `#${n4} deleted by its author`);
  log(`6: Avery EDITed #3 ("edited") and #1's title (now "${title2}"); Blake posted #${n4} and DELETEd it: "#${n4} deleted by its author"`);

  // 7. Cass reports #3; Avery's reports list opens it.
  await gotoReady(C.page, `${base}/forums/t/${tid}/3`);
  await C.page.waitForSelector(`${post(3)}.fx-target`);
  await menu(C.page, post(3), "REPORT");
  await C.page.waitForSelector(".report-box textarea");
  await waitText(C.page, ".report-box", "Sent with your report: post #3 and the page's path.");
  await C.page.type(".report-box textarea", "Testing the forum report.");
  await clickText(C.page, ".report-box button", "SEND");
  await waitText(C.page, ".modal", "Thanks: it's sent.");
  await clickText(C.page, ".modal button", "CLOSE");
  await gotoReady(A.page, `${base}/admin/reports`);
  await A.page.waitForSelector(".fx-report-link");
  if (await text(A.page, ".fx-report-link") !== "ABOUT FORUM POST #3: OPEN IT ▶") throw new Error(`the report's link: ${await text(A.page, ".fx-report-link")}`);
  await A.page.click(".fx-report-link");
  await A.page.waitForFunction((t) => location.pathname === `/forums/t/${t}/3`, {}, tid);
  await A.page.waitForSelector(`${post(3)}.fx-target`);
  log("7: Cass REPORTed #3 (\"Thanks: it's sent.\"); Avery's /admin/reports said ABOUT FORUM POST #3 and opened it");

  // 8. Moderation.
  await menu(A.page, post(2), "HIDE…");
  await A.page.type('.fx-dialog input[aria-label="Reason"]', "off topic");
  await A.page.click(".fx-hide-go");
  await waitText(A.page, `${post(2)} .fx-hidden-line`, "hidden by a moderator: off topic");
  await waitText(A.page, ".fx-posts", "A moderator hid #2.");
  await reloadReady(B.page);
  await gotoReady(B.page, `${base}/forums/t/${tid}`);
  await waitText(B.page, `${post(2)} .fx-hidden-line`, "hidden by a moderator: off topic");
  await waitText(B.page, `${post(2)} .fx-text`, "if the room can correct it");
  await gotoReady(C.page, `${base}/forums/t/${tid}`);
  await waitText(C.page, `${post(2)} .fx-hidden-line`, "hidden by a moderator");
  if ((await text(C.page, `${post(2)} .fx-hidden-line`)).includes("off topic")) throw new Error("Cass reads the reason");
  if (await C.page.$(`${post(2)} .fx-text`)) throw new Error("Cass reads the hidden text");
  await C.page.waitForFunction((t) => [...document.querySelectorAll(".fx-post[data-number=\"3\"] a.md-link")].some((a) => a.textContent.endsWith(`/forums/t/${t}/2`)), { timeout: 20_000 }, tid);
  if (await C.page.$(`${post(3)} a.fx-chip[data-chip="post"]`)) throw new Error("a hidden post is still a chip for Cass");
  await shoot(A.page, "moderated", 1440);
  await A.page.click(`${post(2)} .fx-unhide`);
  await waitText(A.page, ".fx-posts", "A moderator showed #2 again.");
  await menu(A.page, ".fx-thread-top", "LOCK");
  await waitText(A.page, ".fx-lockednote", "Locked by a moderator. No new replies.");
  await gotoReady(B.page, `${base}/forums/t/${tid}`);
  await waitText(B.page, ".fx-lockednote", "Locked by a moderator. No new replies.");
  if (await B.page.$('textarea[aria-label="Reply"]') || await B.page.$(".fx-quote-btn")) throw new Error("a locked thread still offers a reply or QUOTE");
  await waitText(B.page, ".fx-meta", "LOCKED");
  await menu(A.page, ".fx-thread-top", "UNLOCK");
  await A.page.waitForSelector('textarea[aria-label="Reply"]');
  await menu(A.page, ".fx-thread-top", "PIN");
  await waitText(A.page, ".fx-meta", "PINNED");
  await gotoReady(B.page, `${base}/forums/c/general`);
  await B.page.waitForSelector(".fx-row");
  const firstRow = await B.page.$eval(".fx-row", (e) => ({ id: e.dataset.thread, t: e.textContent }));
  if (firstRow.id !== tid || !firstRow.t.includes("PINNED")) throw new Error(`GENERAL's first row: ${JSON.stringify(firstRow)}`);
  await menu(A.page, ".fx-thread-top", "MOVE…");
  await A.page.waitForSelector('.fx-dialog select[aria-label="Category"] option[value="theories-and-ideas"]');
  await A.page.select('.fx-dialog select[aria-label="Category"]', "theories-and-ideas");
  await A.page.click(".fx-move-go");
  await waitText(A.page, ".fx-posts", "A moderator moved this thread from GENERAL to THEORIES AND IDEAS.");
  await waitText(A.page, ".fx-crumb", "THEORIES AND IDEAS");
  if ((await text(A.page, ".fx-meta")).includes("PINNED")) throw new Error("a moved thread kept its pin");
  await menu(A.page, post(3), "HISTORY");
  await waitText(A.page, ".fx-history", "Blake said it best:");
  await A.page.keyboard.press("Escape");
  // DELETE THREAD on Blake's throwaway, then RESTORE.
  await gotoReady(B.page, `${base}/forums/c/help-and-feedback`);
  await (await B.page.waitForSelector(".fx-new")).click();
  await B.page.type('.fx-newthread input[aria-label="Title"]', `Delete me ${tag}`);
  await B.page.type('textarea[aria-label="First post"]', "A thread a moderator will delete.");
  await B.page.click(".fx-post-thread");
  await B.page.waitForFunction(() => /^\/forums\/t\/[0-9A-Z]{8}$/.test(location.pathname));
  const gone = B.page.url().split("/forums/t/")[1];
  await gotoReady(A.page, `${base}/forums/t/${gone}`);
  await A.page.waitForSelector(post(1));
  await menu(A.page, ".fx-thread-top", "DELETE THREAD");
  await A.page.click(".fx-dialog .fx-danger-btn");
  await A.page.waitForFunction(() => location.pathname === "/forums/c/help-and-feedback");
  await reloadReady(B.page);
  await B.page.waitForSelector(".fx-notfound");
  await gotoReady(A.page, `${base}/admin/forums`);
  await A.page.waitForSelector(`.fx-adm-deleted[data-thread="${gone}"]`);
  await shoot(A.page, "admin", 1440);
  await A.page.click(`.fx-adm-deleted[data-thread="${gone}"] .fx-restore`);
  await A.page.waitForFunction((g) => !document.querySelector(`.fx-adm-deleted[data-thread="${g}"]`), {}, gone);
  await reloadReady(B.page);
  await waitText(B.page, ".fx-posts", "A moderator restored this thread.");
  // + NEW CATEGORY (a refused address first, in the API's words), last in the order; ▲ moves it up one.
  const slug = `off-topic-${tag}`;
  await A.page.click(".fx-adm-new");
  await A.page.type('.fx-adm-form input[aria-label="Name"]', "OFF TOPIC");
  // Patch 1 (2026-12-22): ADDRESS fills in from NAME, and the rule is written under it in the API's words.
  const filled = await A.page.$eval('.fx-adm-form input[aria-label="Address"]', (e) => e.value);
  if (filled !== "off-topic") throw new Error(`ADDRESS filled in from NAME as ${filled}`);
  await waitText(A.page, ".fx-adm-form .fx-slug-rule", "not starting or ending with a hyphen");
  await A.page.click('.fx-adm-form input[aria-label="Address"]', { clickCount: 3 });
  await A.page.type('.fx-adm-form input[aria-label="Address"]', "Off Topic");
  await A.page.type('.fx-adm-form input[aria-label="Description"]', "Anything at all.");
  await clickText(A.page, ".fx-adm-form button", "MAKE IT");
  await waitText(A.page, ".fx-admin .form-error", "A category's address is 2 to 40 lowercase letters, digits or hyphens, not starting or ending with a hyphen");
  await A.page.click('.fx-adm-form input[aria-label="Address"]', { clickCount: 3 });
  await A.page.type('.fx-adm-form input[aria-label="Address"]', slug);
  await clickText(A.page, ".fx-adm-form button", "MAKE IT");
  await A.page.waitForSelector(`.fx-adm-cat[data-category="${slug}"]`);
  const order = async () => A.page.$$eval(".fx-adm-cat", (els) => els.map((e) => e.dataset.category));
  if ((await order()).join(",") !== [...SLUGS, slug].join(",")) throw new Error(`the categories after + NEW CATEGORY: ${await order()}`);
  await A.page.click(`.fx-adm-cat[data-category="${slug}"] button[aria-label="Move OFF TOPIC up"]`);
  await A.page.waitForFunction((s) => [...document.querySelectorAll(".fx-adm-cat")].at(-2)?.dataset.category === s, {}, slug);
  await gotoReady(C.page, `${base}/forums`);
  await C.page.waitForSelector(`.fx-cat-row[data-category="${slug}"]`);
  const shown = await C.page.$$eval(".fx-cat-row", (els) => els.map((e) => e.dataset.category));
  if (shown.at(-2) !== slug) throw new Error(`/forums lists the new category at ${shown.indexOf(slug)}: ${shown}`);
  log(`8: Avery HID #2 (Blake read the reason and his text, Cass neither, and the chip to #2 became a plain link for her), SHOW AGAIN; LOCK took Blake's composer, UNLOCK; PIN put it first in GENERAL; MOVE wrote its line; HISTORY showed #3's first text; DELETE THREAD left Blake with NOT FOUND and RESTORE brought it back; + NEW CATEGORY filled ADDRESS from NAME, refused "Off Topic" in the API's words, made ${slug} last, and ▲ moved it up one (Cass's /forums too)`);

  // 9. Search.
  await gotoReady(B.page, `${base}/forums`);
  await B.page.type(".fx-search input", word);
  await B.page.click(".fx-search .btn");
  await B.page.waitForFunction((w) => location.pathname === "/forums/search" && new URLSearchParams(location.search).get("q") === w, {}, word);
  await B.page.waitForSelector(`.fx-hit[data-thread="${tid}"][data-number="1"]`);
  await shoot(B.page, "search", 1440);
  await B.page.waitForSelector('select[aria-label="Category"] option[value="general"]');
  await B.page.select('select[aria-label="Category"]', "general");
  await waitText(B.page, ".fx-searchpage", "Nothing matches.");
  log(`9: searching "${word}" found #1; in GENERAL nothing (the thread moved)`);

  // 10. Two pages.
  const fid = await fill;
  await gotoReady(B.page, `${base}/forums/t/${fid}`);
  await waitText(B.page, ".fx-pager-top .fx-pager-where", "PAGE 1 OF 2");
  const onFirst = await B.page.$$eval(".fx-post", (els) => els.length);
  if (onFirst !== 30) throw new Error(`page 1 holds ${onFirst} posts`);
  await B.page.click(".fx-pager-top .fx-next");
  await B.page.waitForFunction(() => location.search === "?page=2");
  await waitText(B.page, ".fx-pager-top .fx-pager-where", "PAGE 2 OF 2");
  await B.page.waitForSelector(post(31));
  await gotoReady(B.page, `${base}/forums/t/${fid}/31`);
  await B.page.waitForSelector(`${post(31)}.fx-target`);
  await waitText(B.page, ".fx-pager-top .fx-pager-where", "PAGE 2 OF 2");
  log(`10: the filled thread ${fid} reads PAGE 1 OF 2 with 30 posts, ▶ opened page 2, /forums/t/${fid}/31 landed there with #31 marked`);

  // 11. FOLLOW.
  if (await text(B.page, ".fx-follow") !== "FOLLOW") throw new Error("Blake already follows the filled thread");
  await B.page.click(".fx-follow");
  await B.page.waitForFunction(() => document.querySelector(".fx-follow")?.textContent === "FOLLOWING" && document.querySelector(".fx-follow")?.getAttribute("aria-pressed") === "true");
  await reloadReady(B.page);
  await B.page.waitForFunction(() => document.querySelector(".fx-follow")?.textContent === "FOLLOWING");
  log("11: FOLLOW became FOLLOWING (aria-pressed) and stayed after a reload");

  // 12. The profile hub and the name card.
  await gotoReady(B.page, `${base}/u/${avery.id}/forums`);
  await B.page.waitForSelector(`.fx-tab-list[data-list="threads"] [data-thread="${tid}"]`);
  const tabs = await B.page.$$eval(".profile-tabs a", (as) => as.map((a) => `${a.textContent}${a.getAttribute("aria-current") ? "*" : ""}`));
  if (tabs.join(",") !== "ABOUT,LIBRARY,FORUMS*,PLAY") throw new Error(`the tabs: ${tabs}`);
  const listed = await B.page.$$eval('.fx-tab-list[data-list="posts"] [data-number]', (els) => els.map((e) => Number(e.dataset.number)));
  if (listed.join(",") !== "3,1") throw new Error(`Avery's newest posts: ${listed}`);
  await shoot(B.page, "profile", 1440);
  await gotoReady(B.page, `${base}/r/${roomId}`);
  const nameBtn = await B.page.waitForFunction(() => [...document.querySelectorAll(".msg .msg-head .namecard-btn.who")].find((b) => b.textContent?.trim() === "Avery"), { timeout: T });
  await nameBtn.asElement().click();
  await B.page.waitForSelector('.namecard .namecard-space[data-space="forums"]');
  const line = await B.page.$eval('.namecard .namecard-space[data-space="forums"]', (a) => ({ t: a.textContent, href: a.getAttribute("href") }));
  if (line.t !== "FORUMS 2" || line.href !== `/u/${avery.id}/forums`) throw new Error(`the name card's line: ${JSON.stringify(line)}`);
  await B.page.keyboard.press("Escape");
  log(`12: Avery's FORUMS tab (tabs ${tabs.join(", ")}) lists her thread and posts #3, #1; her name card says "${line.t}" to it`);

  // 13. The first day, and a category for moderators only.
  for (const t of ["one", "two"]) {
    const r = await cass.call("POST", "forums/c/general/threads", { title: `Cass ${t} ${tag}`, body: "b" });
    if (r.status !== 201) throw new Error(`Cass's thread ${t}: ${r.status} ${JSON.stringify(r.json)}`);
  }
  await gotoReady(C.page, `${base}/forums/c/general`);
  await (await C.page.waitForSelector(".fx-new")).click();
  await C.page.type('.fx-newthread input[aria-label="Title"]', "A third");
  await C.page.type('textarea[aria-label="First post"]', "b");
  await C.page.click(".fx-post-thread");
  await waitText(C.page, ".fx-newthread .form-error", "New accounts can start 2 threads in their first day. Try again in about 24 hours.");
  await gotoReady(B.page, `${base}/forums/c/announcements`);
  await waitText(B.page, ".fx-modsonly", "Only moderators start threads in this category.");
  if (await B.page.$(".fx-new")) throw new Error("Blake is offered + NEW THREAD in ANNOUNCEMENTS");
  log("13: Cass's third thread on her first day: \"New accounts can start 2 threads in their first day. Try again in about 24 hours.\"; ANNOUNCEMENTS says moderators start threads and offers Blake no + NEW THREAD");

  // 14. A phone.
  await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(B.page, `${base}/forums`);
  await B.page.waitForSelector(".fx-cat-row");
  await shoot(B.page, "categories", 390);
  await B.page.click(".forums .roomhead .menu-btn");
  await B.page.waitForFunction(() => { const r = document.querySelector(".fx-rail")?.getBoundingClientRect(); return r && r.left >= 0 && r.right <= innerWidth && r.width > 100; });
  await tall(B.page, ".fx-rail .fx-railitem", 44, "390 drawer");
  await clickText(B.page, ".fx-rail .fx-railitem", "THEORIES AND IDEAS");
  await B.page.waitForFunction(() => location.pathname === "/forums/c/theories-and-ideas");
  await B.page.waitForFunction(() => !document.querySelector(".app.drawer-rooms"));
  await (await B.page.waitForSelector(`.fx-row[data-thread="${tid}"] .fx-row-title`)).click();
  await B.page.waitForSelector(post(3));
  await B.page.click(`${post(3)} .fx-quote-btn`);
  await waitText(B.page, ".fx-quoting", "Quoting #3 by Avery");
  await sleep(Math.max(0, 11_000 - (Date.now() - blakeLastAt))); // Blake's #4 may be under 10 s old: the API would say "Wait 10 seconds..."
  const n5 = await reply(B.page, "From my phone: agreed.");
  await waitText(B.page, `${post(n5)} .fx-quote`, "#3 by Avery");
  await menu(B.page, post(n5), "COPY REFERENCE");
  await waitText(B.page, ".fx-note-text", "Reference copied");
  const phoneRef = await clipboard(B.page);
  if (!phoneRef.text.startsWith(`"${title2}" #${n5}, Blake, `) || !phoneRef.text.endsWith(`The Commons Forums. https://koinon.place/forums/t/${tid}/${n5}`)) throw new Error(`390 COPY REFERENCE: ${phoneRef.text}`);
  await B.page.click(".fx-note .iconbtn");
  await shoot(B.page, "thread", 390);
  log(`14: 390 px: the ☰ drawer holds the categories (44 px rows), THEORIES AND IDEAS opened and closed it; QUOTE #3 and a reply (#${n5}); COPY REFERENCE from the ⋯ menu`);

  // 15. Five widths.
  for (const w of WIDTHS) {
    const phone = w <= 760;
    await B.page.setViewport({ width: w, height: phone ? 844 : 900, isMobile: phone, hasTouch: phone });
    await gotoReady(B.page, `${base}/forums`);
    await B.page.waitForSelector(".fx-cat-row");
    await noSideways(B.page, `${w} categories`);
    if (phone) await tall(B.page, ".fx-search .btn, .fx-cat-name", 44, `${w} categories`);
    await gotoReady(B.page, `${base}/forums/c/theories-and-ideas`);
    await B.page.waitForSelector(".fx-row");
    await noSideways(B.page, `${w} category`);
    if (phone) await tall(B.page, ".fx-new", 44, `${w} category`);
    await gotoReady(B.page, `${base}/forums/t/${tid}`);
    await B.page.waitForSelector(post(3));
    await noSideways(B.page, `${w} thread`);
    const box = await B.page.$eval('textarea[aria-label="Reply"]', (e) => e.getBoundingClientRect().width);
    if (box < 180) throw new Error(`${w}: the reply box is ${Math.round(box)} px wide`);
    if (phone) await tall(B.page, ".fx-actions .btn, .fx-post-actions .btn, .fx-send, .fx-crumb", 44, `${w} thread`);
    await B.page.click(`${post(3)} .fx-more`);
    await B.page.waitForSelector(`${post(3)} .fx-menu`);
    const m = await B.page.$eval(`${post(3)} .fx-menu`, (e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right }; });
    if (m.l < -0.5 || m.r > w + 0.5) throw new Error(`${w}: #3's menu sits at [${m.l}, ${m.r}]`);
    if (phone) await tall(B.page, `${post(3)} .fx-menu button`, 44, `${w} post menu`);
    await B.page.keyboard.press("Escape");
    await gotoReady(B.page, `${base}/forums/search?q=${word}`);
    await B.page.waitForSelector(".fx-hit");
    await noSideways(B.page, `${w} search`);
    await gotoReady(B.page, `${base}/u/${avery.id}/forums`);
    await B.page.waitForSelector(".fx-tab-row");
    await noSideways(B.page, `${w} FORUMS tab`);
    if (w === 390) await shoot(B.page, "profile", 390);
  }
  log(`15: ${WIDTHS.join(", ")} px: the categories, a category, the thread (reply box >= 180 px, #3's menu inside the screen), search and the FORUMS tab with no sideways scroll; 44 px controls on phones`);

  // The refusals this check asks for on purpose (a bad address 400, the NOT FOUND 404s, the first day's 429) log as
  // "Failed to load resource"; anything else is a failure.
  const errs = [...A.errors, ...B.errors, ...C.errors].filter((e) => !/status of (400|401|404|409|429)|401 \(Unauthorized\)|404 \(Not Found\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

// ---------------------------------------------------------------- mock mode

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // the mock is opt-in since M23
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  const M = await browserAt("mock", { width: 390, height: 844, isMobile: true, hasTouch: true }, mbase);
  await gotoReady(M.page, `${mbase}/forums`);
  await M.page.waitForSelector(".fx-cat-row");
  const spine = await M.page.$$eval('nav[aria-label="Spaces"] a[data-space]', (as) => as.map((a) => a.dataset.space));
  if (spine.join(",") !== LIVE.join(",")) throw new Error(`mock spine ${spine}`);
  const cats = await M.page.$$eval(".fx-cat-row", (els) => els.map((e) => e.dataset.category));
  if (cats.join(",") !== SLUGS.join(",")) throw new Error(`mock categories ${cats}`);
  await gotoReady(M.page, `${mbase}/forums/t/9F3KQ2W1`);
  await M.page.waitForSelector(post(6));
  await waitText(M.page, `${post(2)} .fx-quote`, "#1 by Sam: What if every room");
  await M.page.waitForSelector(`${post(3)} a.lib-chip`, { timeout: 20_000 });
  await M.page.waitForSelector(`${post(6)} a.fx-chip[data-chip="thread"]`, { timeout: 20_000 });
  const thread = await M.page.$eval(`${post(6)} a.fx-chip`, (a) => a.getAttribute("aria-label"));
  if (thread !== "THREAD Welcome to the forums · 2 replies") throw new Error(`the mock's thread chip: ${thread}`);
  await waitText(M.page, `${post(4)} .fx-hidden-line`, "hidden by a moderator: spam");
  await waitText(M.page, `${post(5)} .fx-gone-line`, "#5 deleted by its author");
  await waitText(M.page, ".fx-posts", "A moderator hid #4.");
  const n = await reply(M.page, "A reply in mock mode.");
  if (n !== 7) throw new Error(`the mock reply is #${n}`);
  const at = await M.page.$eval(`${post(2)} time`, (t) => t.getAttribute("datetime"));
  await menu(M.page, post(2), "COPY REFERENCE");
  await waitText(M.page, ".fx-note-text", "Reference copied");
  const ref = await clipboard(M.page);
  const want = `"Do rooms need memory?" #2, Alex, ${utcDay(at)}. The Commons Forums. https://koinon.place/forums/t/9F3KQ2W1/2`;
  if (ref.text !== want) throw new Error(`mock COPY REFERENCE: ${ref.text}`);
  await M.page.click(".fx-note .iconbtn");
  await M.page.screenshot({ path: join(shots, "forums-mock-390.png") });
  // Someone else's reply in a thread I follow lights FORUMS live; reading the thread puts it out.
  if (await spineMark(M.page) !== "Forums") throw new Error(`the mock's FORUMS mark before: ${await spineMark(M.page)}`);
  await M.page.evaluate(() => window.__commonsMockForums.postAs("u_sam", "9F3KQ2W1", "Thanks for the write-up."));
  await M.page.waitForFunction(() => document.querySelector('a[data-space="forums"]')?.getAttribute("aria-label") === "Forums, unread", { timeout: T });
  // In the app, no reload (the mock's state lives in the page): the bell's line opens Sam's post, which reads it.
  await M.page.click(".forums .nbell-btn");
  await clickText(M.page, ".nbell-item", "Sam replied in");
  await M.page.waitForFunction(() => location.pathname === "/forums/t/9F3KQ2W1/8");
  await M.page.waitForSelector(`${post(8)}.fx-target`);
  await M.page.waitForFunction(() => document.querySelector('a[data-space="forums"]')?.getAttribute("aria-label") === "Forums", { timeout: T });
  await gotoReady(M.page, `${mbase}/forums/t/C0VNT1NG`);
  await waitText(M.page, ".fx-pager-top .fx-pager-where", "PAGE 1 OF 2");
  for (const w of WIDTHS) {
    const phone = w <= 760;
    await M.page.setViewport({ width: w, height: phone ? 844 : 900, isMobile: phone, hasTouch: phone });
    for (const path of ["/forums", "/forums/c/theories-and-ideas", "/forums/t/9F3KQ2W1", "/forums/search?q=memory"]) {
      await gotoReady(M.page, `${mbase}${path}`);
      await M.page.waitForSelector(".fx-cat-row, .fx-row, .fx-post, .fx-hit");
      await noSideways(M.page, `mock ${w} ${path}`);
    }
  }
  log("mock: the seeded thread's QUOTE, [LIB] and [THREAD] chips, the hidden #4 with its reason, #5 deleted, its line; a reply (#7); COPY REFERENCE; Sam's reply lit FORUMS live and reading it put it out; the counting thread's two pages; no sideways scroll at five widths");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  if (ONLY !== "mock") await realFlow();
  if (ONLY !== "real") await mockFlow();
  console.log(`FORUMS PASS: FORUMS on the spine; the categories; a thread started, QUOTEd and replied to with Avery's spine and bell live and her open thread refreshing itself; COPY REFERENCE and COPY LINK read back from the clipboard; [POST] and [THREAD] chips in a post and in chat, an unknown thread a plain link; EDIT and DELETE; REPORT to /admin/reports; HIDE, SHOW AGAIN, LOCK, PIN, MOVE, HISTORY, DELETE THREAD and RESTORE; search; two pages; FOLLOW; the FORUMS tab and the name card; the first day's limit; ANNOUNCEMENTS for moderators; the phone's drawer; ${WIDTHS.join(", ")} px; mock mode (shots in docs/mockups/forums-*.png)`);
} catch (e) {
  failed = true;
  console.error("FORUMS FAIL:", e instanceof Error ? e.stack : e);
  // What each browser showed when it failed (kept: the folder is printed, never removed).
  const dump = mkdtempSync(join(tmpdir(), "commons-forums-fail-"));
  for (const b of browsers) {
    for (const [i, p] of (await b.pages().catch(() => [])).entries()) {
      const url = p.url();
      await p.screenshot({ path: join(dump, `${browsers.indexOf(b)}-${i}.png`) }).catch(() => undefined);
      console.error(`  browser ${browsers.indexOf(b)} page ${i}: ${url}`);
    }
  }
  console.error(`  screenshots in ${dump}`);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
