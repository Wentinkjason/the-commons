// What: PEOPLE (2026-12-06) in a real browser against the REAL API (no mock, no Docker): two fresh accounts find each
// other, one invites the other to a room, the other accepts from the bell and lands in the room; and the paste box.
// The owner's case: his son joined, made a room, and had no way to get its link to him.
// Steps:
//   1. Morgan (the father) signs up and opens PEOPLE from the spine: his page is for room-mates only, so the page says
//      he isn't listed and offers SHOW ME HERE; he presses it (his page opens to everyone signed in).
//   2. Riley (the son) signs up, makes #riley's room, opens PEOPLE, searches "Morgan": Morgan's card (name, member since,
//      MESSAGE, INVITE TO A ROOM). Shots at 1440 and 390, and the card alone.
//   3. Riley: INVITE TO A ROOM -> #riley's room -> INVITED ✓ and the line.
//   4. Riley opens his room's + INVITE: the member search finds Morgan as INVITED ✓ (shots at 1440 and 390).
//   5. Morgan's bell rings live (1 unread): "Riley invited you to #riley's room" with JOIN / NO THANKS (shots at 1440 and
//      390) -> JOIN -> he lands in /r/<room>, the room is in his list and the member list shows Riley and him.
//   6. The paste box: Riley makes a link to a second room; Morgan pastes it on his home page -> the join page.
// SAFE BY CONSTRUCTION (as blocks.mjs): its own free ports (never a protected one), its own throwaway PGlite dir, the
// production bundle built to a temp folder and served by vite's preview with configFile: false, and it stops only the
// processes it started (by pid). Throwaway Chrome profiles.
// Run:   node apps/web/e2e/people.mjs        (Chrome from lib/chrome.mjs chromePath(): CHROME_PATH first)
// Output: a temp folder with people-1440.png, people-390.png, person-card-390.png, people-hidden-me-1440.png,
// invite-search-1440.png, invite-search-390.png, invite-bell-1440.png, invite-bell-390.png, joined-1440.png,
// paste-home-390.png (the path is printed).
// Works when: it prints "PEOPLE PASS". Stale when: the words (packages/shared people.ts) or the selectors below
// (.people-q, .person-card, .person-rooms-pop, .invite-pop, .invite-members, .nbell-item, .nbell-answer, .paste-invite) change.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs";
import { cutsceneGone, gotoReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
function freePort() {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => (PROTECTED.has(port) ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.env.PEOPLE_SHOTS ?? mkdtempSync(join(tmpdir(), "commons-people-shots-"));
const CHROME = chromePath();
const T = 15_000;
const temps = [];
let apiProc;
let vite;
const settle = () => new Promise((r) => setTimeout(r, 500));
const log = (...a) => console.log(`[people ${new Date().toISOString().slice(11, 19)}]`, ...a);

async function waitFor(url, ms = 180_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function newUser(label) {
  const dir = mkdtempSync(join(tmpdir(), `commons-people-${label}-`));
  temps.push(dir);
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: dir,
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
    defaultViewport: { width: 1440, height: 900 },
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.request().method()} ${r.url()}`); });
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t && el.getClientRects().length)
      ?? [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(t) && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}
const textIn = (page, selector, text, timeout = T) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout }, selector, text);
const call = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, {
    method: m, credentials: "include",
    headers: { ...(m === "GET" ? {} : { "x-commons": "1" }), ...(b === undefined ? {} : { "content-type": "application/json" }) },
    ...(b === undefined ? {} : { body: JSON.stringify(b) }),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}, method, path, body);

async function signup(page, base, name, email) {
  await gotoReady(page, `${base}/signup`);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "people-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page); // (no tour: lib/chrome.mjs starts every page with __COMMONS_NO_TOURS__)
}

/** Nothing on the page is wider than the window; each of `sels` is on screen and takes its own click. */
async function fits(page, what, sels) {
  const r = await page.evaluate((list) => {
    const wide = document.documentElement.scrollWidth > window.innerWidth + 1;
    const hits = list.map((s) => {
      const el = [...document.querySelectorAll(s)].find((x) => x.getClientRects().length);
      if (!el) return `${s}: missing`;
      el.scrollIntoView({ block: "center" });
      const b = el.getBoundingClientRect();
      if (b.right > window.innerWidth + 1 || b.left < -1) return `${s}: off screen`;
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return hit && (hit === el || el.contains(hit)) ? null : `${s}: covered by ${hit?.className}`;
    }).filter(Boolean);
    return { wide, hits };
  }, sels);
  if (r.wide) throw new Error(`${what}: the page is wider than the window`);
  if (r.hits.length) throw new Error(`${what}: ${r.hits.join("; ")}`);
}

async function main() {
  const API_PORT = await freePort();
  const WEB_PORT = await freePort();
  if (PROTECTED.has(API_PORT) || PROTECTED.has(WEB_PORT)) throw new Error("refusing a protected port");
  const pgdir = mkdtempSync(join(tmpdir(), "commons-people-pglite-"));
  temps.push(pgdir);
  apiProc = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: pgdir, PORT: String(API_PORT), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  let apiOut = "";
  apiProc.stdout.on("data", (d) => { apiOut += d; });
  apiProc.stderr.on("data", (d) => { apiOut += d; });
  const dist = mkdtempSync(join(tmpdir(), "commons-people-dist-"));
  temps.push(dist);
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.real: VITE_MOCK=0
  vite = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: {
      port: WEB_PORT, strictPort: true, host: "127.0.0.1",
      proxy: { "/api": `http://127.0.0.1:${API_PORT}`, "/ws": { target: `ws://127.0.0.1:${API_PORT}`, ws: true } },
    },
  });
  const base = `http://127.0.0.1:${WEB_PORT}`;
  try {
    await waitFor(`http://127.0.0.1:${API_PORT}/api/v1/health`);
  } catch (e) {
    throw new Error(`${e.message}\n${apiOut.slice(-2000)}`);
  }
  await waitFor(`${base}/api/v1/health`);
  log(`api :${API_PORT} + vite :${WEB_PORT} up`);

  const stamp = Date.now();
  const M = await newUser("morgan");
  const R = await newUser("riley");
  try {
    // 1. Morgan: PEOPLE from the spine; not listed yet; SHOW ME HERE.
    await signup(M.page, base, "Morgan", `morgan-${stamp}@example.test`);
    if (await M.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
    await M.page.click('.spine a[data-space="people"]');
    await M.page.waitForFunction(() => location.pathname === "/people");
    await cutsceneGone(M.page);
    await textIn(M.page, ".people-hidden-me", "others can't find you here");
    await M.page.screenshot({ path: join(outDir, "people-hidden-me-1440.png") });
    await clickText(M.page, ".people-hidden-me button", "SHOW ME HERE");
    await M.page.waitForFunction(() => !document.querySelector(".people-hidden-me"), { timeout: T });
    log("1: Morgan opened PEOPLE from the spine, was told he isn't listed, and pressed SHOW ME HERE");

    // 2. Riley: signs up, makes his room, finds Morgan.
    await signup(R.page, base, "Riley", `riley-${stamp}@example.test`);
    const made = await call(R.page, "POST", "rooms", { name: "riley's room", visibility: "private" });
    if (made.status !== 201) throw new Error(`room: ${made.status}`);
    const roomId = made.json.id;
    await gotoReady(R.page, `${base}/people`);
    await R.page.type(".people-q", "Morg");
    await R.page.waitForFunction(() => [...document.querySelectorAll(".person-card .person-name")].some((a) => a.textContent === "Morgan"), { timeout: T });
    await textIn(R.page, ".person-card", "Member since");
    await R.page.screenshot({ path: join(outDir, "people-1440.png") });
    await fits(R.page, "/people at 1440", [".people-q", ".person-card .person-name", '.person-card button[aria-label="Message Morgan"]', '.person-card button[aria-label="Invite Morgan to a room"]']);
    await R.page.setViewport({ width: 390, height: 844 });
    await R.page.waitForFunction(() => window.innerWidth === 390);
    await settle(); // the rails slide off (0.18 s) at the phone width
    await fits(R.page, "/people at 390", [".people-q", ".person-card .person-name", '.person-card button[aria-label="Message Morgan"]', '.person-card button[aria-label="Invite Morgan to a room"]']);
    await R.page.screenshot({ path: join(outDir, "people-390.png") });
    log("2: Riley found Morgan on /people by part of his name (1440 and 390 fit)");

    // 3. INVITE TO A ROOM from the card (at 390: the phone, as the son would).
    await R.page.click('.person-card button[aria-label="Invite Morgan to a room"]');
    await R.page.waitForSelector(".person-rooms-pop");
    await textIn(R.page, ".person-rooms-pop", "#riley's room");
    await R.page.evaluate(() => document.querySelector(".person-rooms-pop").scrollIntoView({ block: "center" }));
    const card = await R.page.$(".person-card");
    await card.screenshot({ path: join(outDir, "person-card-390.png") });
    await R.page.screenshot({ path: join(outDir, "person-rooms-390.png") });
    await fits(R.page, "the room list at 390", [`.person-rooms-pop button[aria-label="Invite Morgan to #riley's room"]`]);
    await R.page.click(`.person-rooms-pop button[aria-label="Invite Morgan to #riley's room"]`);
    await textIn(R.page, ".person-rooms-pop", "INVITED ✓");
    await textIn(R.page, ".person-line", "Invited Morgan to #riley's room. They'll see it in their bell.");
    log("3: Riley invited Morgan to #riley's room in one click: INVITED ✓");

    // 4. + INVITE in the room: the member search.
    await R.page.setViewport({ width: 1440, height: 900 });
    await gotoReady(R.page, `${base}/r/${roomId}`);
    await R.page.click('button[aria-label="Invite people"]');
    await R.page.waitForSelector(".invite-pop .invite-members");
    await R.page.type(".invite-members-q", "Morgan");
    await R.page.waitForFunction(() => [...document.querySelectorAll(".invite-members-list li")].some((li) => li.textContent.includes("Morgan") && li.textContent.includes("INVITED ✓")), { timeout: T });
    await R.page.screenshot({ path: join(outDir, "invite-search-1440.png") });
    await R.page.setViewport({ width: 390, height: 844 });
    await R.page.waitForFunction(() => window.innerWidth === 390);
    await settle(); // the rails slide off (0.18 s) at the phone width
    await fits(R.page, "+ INVITE at 390", [".invite-members-q", ".invite-members-list li .btn", ".invite-make"]);
    await R.page.screenshot({ path: join(outDir, "invite-search-390.png") });
    log("4: + INVITE's member search shows Morgan as INVITED ✓ (1440 and 390 fit)");

    // 5. Morgan's bell: live, JOIN.
    await gotoReady(M.page, `${base}/`);
    await M.page.waitForFunction(() => /1 unread/.test(document.querySelector(".nbell-btn")?.getAttribute("aria-label") ?? ""), { timeout: T });
    await M.page.click(".nbell-btn");
    await textIn(M.page, ".nbell-item", "Riley invited you to #riley's room");
    await M.page.waitForSelector(".nbell-answer");
    await M.page.screenshot({ path: join(outDir, "invite-bell-1440.png") });
    await M.page.setViewport({ width: 390, height: 844 });
    await M.page.waitForFunction(() => window.innerWidth === 390);
    await settle();
    await fits(M.page, "the bell at 390", [".nbell-answer .btn:not(.btn-ghost)", ".nbell-answer .btn-ghost"]);
    await M.page.screenshot({ path: join(outDir, "invite-bell-390.png") });
    await M.page.setViewport({ width: 1440, height: 900 });
    await M.page.waitForFunction(() => window.innerWidth === 1440);
    await settle();
    if (!await M.page.$(".nbell-panel")) await M.page.click(".nbell-btn");
    await M.page.click(`.nbell-answer button[aria-label="Join #riley's room"]`);
    await M.page.waitForFunction((id) => location.pathname === `/r/${id}`, { timeout: T }, roomId);
    await textIn(M.page, ".roomhead", "RILEY'S ROOM").catch(async (e) => { // the header draws the name in capitals
      await M.page.screenshot({ path: join(outDir, "FAILED-joined.png") });
      throw e;
    });
    await textIn(M.page, ".memberpanel", "Riley");
    await textIn(M.page, ".roomlist", "riley's room");
    await cutsceneGone(M.page);
    await M.page.screenshot({ path: join(outDir, "joined-1440.png") });
    // Riley's member list hears Morgan join.
    await gotoReady(R.page, `${base}/r/${roomId}`);
    await textIn(R.page, ".memberpanel", "Morgan");
    log("5: Morgan's bell said \"Riley invited you to #riley's room\"; JOIN put him in the room (both member lists show it)");

    // 6. The paste box: a link to a second room, pasted on Morgan's home.
    const second = await call(R.page, "POST", "rooms", { name: "workbench", visibility: "private" });
    const link = await call(R.page, "POST", `rooms/${second.json.id}/invites`, {});
    if (link.status !== 201) throw new Error(`link: ${link.status}`);
    // Beta card #42 (UX walk 9/9): the empty box's placeholder shows whole on a phone (it was cut at "…AbC123xyz_-9, or").
    const placeholderFits = [];
    for (const width of [344, 390]) {
      await M.page.setViewport({ width, height: 844 });
      await gotoReady(M.page, `${base}/`);
      await M.page.waitForSelector(".paste-invite.in-home .paste-input");
      await M.page.evaluate(() => document.fonts?.ready);
      const p = await M.page.$eval(".paste-invite.in-home .paste-input", (i) => {
        const cs = getComputedStyle(i);
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        return { text: i.placeholder, need: ctx.measureText(i.placeholder).width, room: i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) };
      });
      if (!p.text || p.need > p.room) throw new Error(`the paste box's placeholder is cut at ${width}: "${p.text}" needs ${Math.ceil(p.need)} px, the box has ${Math.floor(p.room)}`);
      placeholderFits.push(`${width}: ${Math.ceil(p.need)} of ${Math.floor(p.room)} px`);
    }
    await M.page.type(".paste-invite.in-home .paste-input", `see you there: ${base}/invite/${link.json.code}`);
    await fits(M.page, "the paste box at 390", [".paste-invite.in-home .paste-input", ".paste-invite.in-home button[type=submit]"]);
    await M.page.screenshot({ path: join(outDir, "paste-home-390.png") });
    await M.page.click(".paste-invite.in-home button[type=submit]");
    await M.page.waitForFunction((c) => location.pathname === `/invite/${c}`, { timeout: T }, link.json.code);
    await M.page.waitForFunction(() => document.body.textContent.toLowerCase().includes("workbench"), { timeout: T }); // the join page names the room (in capitals)
    log(`6: the home page's paste box shows its whole placeholder (${placeholderFits.join(", ")}); a link pasted into it went to its join page`);

    const errs = [...M.errors.map((e) => `M ${e}`), ...R.errors.map((e) => `R ${e}`)]
      .filter((e) => !/401 \(Unauthorized\)|403 \(Forbidden\)|404 \(Not Found\)|409 \(Conflict\)/.test(e));
    if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
    console.log(`PEOPLE PASS: two fresh accounts found each other on /people, INVITE TO A ROOM in one click, + INVITE's member search, the bell's JOIN into the room, the paste box. Screenshots in ${outDir}`);
  } finally {
    await M.browser.close().catch(() => undefined);
    await R.browser.close().catch(() => undefined);
  }
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error("PEOPLE FAIL:", e instanceof Error ? e.stack : e);
} finally {
  await vite?.close().catch(() => undefined);
  if (apiProc?.pid && apiProc.exitCode === null) {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/pid", String(apiProc.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ }
    } else apiProc.kill("SIGTERM");
  }
  await new Promise((r) => setTimeout(r, 500));
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
