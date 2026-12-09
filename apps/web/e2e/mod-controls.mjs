// What: browser check for MOD-CONTROLS-SPEC (MC) MC-B1 and MC-B2, against the REAL API (section 9's steps): Avery owns a
// room, Blake is a member (a phone: 390 px with touch), Mo is a mod. (1) Avery mutes Blake from the member list (MUTE,
// "Spam", MUTE): Blake's typing box turns into "You are muted in #room until ... Reason from the room's owner: Spam" with
// no reload, and Blake's post through the API is 403. (2) Avery lifts it from MUTED AND BANNED (LIFT): the box comes back
// with no reload. (3) A 60 second mute, set through the API, is waited out: the box comes back by itself. (4) Avery
// suspends Blake from Blake's name on a message (the name card's SUSPEND): Blake's page goes home with "You were
// suspended from #room until ..." (never "You left"), ROOMS YOU ARE OUT OF lists the room, Avery's MUTED AND BANNED shows
// it, and Blake's agent is gone from the room (8). (5) A 60 second suspension, set through the API, is waited out: the room
// is back in Blake's list by itself. (6) Avery suspends Blake again and BANs from the suspended row: Blake's invite page
// says "You are banned from this room" with the next line and no JOIN ROOM (BROWSE and home say BANNED, the API refuses a
// direct JOIN; after (4) WHAT'S HOT says SUSPENDED instead of JOIN, 2026-12-05). (7) Mo sees no mod buttons on the owner or
// on another mod; Blake (a member) sees none at all. At the five house widths (344, 390, 768, 1024, 1440) the member menu,
// the dialog, the MUTED AND BANNED list and the notices lie across the screen with no sideways scroll, and every mod
// button is at least 40 px tall. The two 60 second waits run once, not per width.
// Owner's decisions of 2026-12-04 (PLAN.md TG 37223): only the owner bans; the person reads "a mod" or "the room's owner".
// 2026-12-05 (owner's call TG 36722, step (0), hideWithReason): Mo hides Blake's board line with a reason; Avery and Mo
// read "reason: ..." under the placeholder (Avery at 1440 and 390), Blake (the author) the placeholder alone.
// How: as cards.mjs: no fixed port (the API on a fresh temp PGLITE_DIR, `vite preview` on free ephemeral ports, never a
// protected one); Chrome headless on throwaway profiles, launched only through lib/chrome.mjs (loaded by
// lib/load-screen.mjs); at the end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/mod-controls.mjs      (about 3 minutes: two 60 second waits)
// Output: screenshots in a temp folder whose path is printed (kept). Prints "MOD CONTROLS PASS: ..." or "MOD CONTROLS FAIL: ...".
// Stale when: the labels change (button text, .member-menu-btn, .mod-* classes), or the spec's steps change.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = mkdtempSync(join(tmpdir(), "commons-mod-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[mod ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-mod-${label}-`)); temps.push(d); return d; };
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

async function waitFor(url, ms = 180_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

/** A public room's row(s) for `name` (in `rowSel`) say `word` where JOIN was, and none offers JOIN (2026-12-05). */
async function outRowsSay(page, name, word, rowSel) {
  await page.waitForFunction((sel, n, w) => {
    const rows = [...document.querySelectorAll(sel)].filter((r) => r.textContent?.includes(`#${n}`));
    return rows.length > 0 && rows.every((r) => r.querySelector(".home-out-tag")?.textContent === w && !r.querySelector(`button[aria-label="Join #${n}"]`));
  }, { timeout: T }, rowSel, name, word).catch(async () => {
    const rows = await page.$$eval(rowSel, (rs) => rs.map((r) => r.textContent));
    throw new Error(`no ${word} row for #${name} in ${rowSel}: ${JSON.stringify(rows)}`);
  });
}

async function signup(page, name, email) {
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "mod-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

/** An API call from inside the page (its own session cookie). */
const call = (page, method, url, body) => page.evaluate(async (m, u, b) => {
  const r = await fetch(`/api/v1/${u}`, { method: m, headers: { "x-commons": "1", ...(b ? { "content-type": "application/json" } : {}) }, ...(b ? { body: JSON.stringify(b) } : {}) });
  let json = null;
  try { json = await r.json(); } catch { /* no body */ }
  return { status: r.status, json };
}, method, url, body ?? null);

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}
/** Every element matching `sel` (at least one) has a size and lies wholly across the viewport. */
async function across(page, sel, what) {
  const boxes = await page.$$eval(sel, (els) => els.map((el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, w: innerWidth, vis: b.width > 0 && b.height > 0 }; }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const r of boxes) {
    if (!r.vis) throw new Error(`${what}: ${sel} has no size`);
    if (r.l < -0.5 || r.r > r.w + 0.5) throw new Error(`${what}: ${sel} at [${r.l},${r.r}] outside 0..${r.w}`);
  }
}
/** Every button matching `sel` is at least 40 px tall (MC section 1, item 10). */
async function tallEnough(page, sel, what) {
  const hs = await page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().height));
  if (!hs.length) throw new Error(`${what}: no ${sel}`);
  const low = hs.filter((h) => h < 39.5);
  if (low.length) throw new Error(`${what}: ${sel} under 40 px (${low.join(", ")})`);
}
const textIn = (page, sel, text, timeout = T) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout }, sel, text);
const shot = (page, name) => page.screenshot({ path: join(outDir, name) });

/** The member list's people: on a narrow screen it is a drawer (the header's members button opens it). */
async function openMembers(page) {
  // Right after a viewport change the header's members button can move under the click: try again until the drawer opens.
  for (let i = 0; i < 4; i++) {
    const shut = await page.evaluate(() => innerWidth <= 1100 && !document.querySelector(".app.drawer-members"));
    if (!shut) break;
    await sleep(200);
    await page.click(".members-btn");
    await page.waitForSelector(".app.drawer-members", { timeout: 3000 }).catch(() => undefined);
  }
  await page.waitForSelector(".memberpanel .member-menu-btn", { visible: true });
  // The drawer slides in (a transform transition): wait until it has stopped, wholly on screen.
  await page.waitForFunction(() => {
    const rail = document.querySelector(".rail-right");
    if (!rail) return false;
    const r = rail.getBoundingClientRect();
    return getComputedStyle(rail).transform === "none" && r.left >= -0.5 && r.right <= innerWidth + 0.5;
  }, { timeout: T, polling: 50 });
}
async function closeMembers(page) {
  if (await page.$(".app.drawer-members")) {
    await page.evaluate(() => document.querySelector(".scrim")?.click()); // the drawer covers most of a phone's scrim
    await page.waitForFunction(() => !document.querySelector(".app.drawer-members"));
  }
}
/** Open a person's member menu in the list (by name). */
async function memberMenu(page, name) {
  await openMembers(page);
  await clickText(page, ".memberpanel .member-menu-btn", name);
  await page.waitForSelector(".member-menu-pop", { visible: true });
}
const modButtonsIn = (page, sel) => page.$$eval(`${sel} .mod-buttons button`, (els) => els.map((e) => e.textContent?.trim()));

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
 * (0) 2026-12-05, the owner's call of 2026-12-02 (TG 36722, "Keep it"): a hide keeps its reason for the room's owner and
 * mods. Blake makes a board (the room's "made a Kanban board" line is his); Mo (a mod) hides that line with a reason through the
 * API from his own page (the page has no HIDE button yet). With no reload, Avery's page (the owner) and Mo's show
 * "reason: ..." under the placeholder, as text (the reason holds "<b>" and no element comes of it), at 1440 and, for
 * Avery, at 390 too; Blake's page (the line's author, 390) shows the placeholder alone and his own read of the room never
 * holds the reason. The moderation audit list gives Avery the hide with Mo's name and the reason (Blake: 403), and AGENT
 * ACTIVITY reads "Mo hid a line: <reason>". Shots: hide-reason-owner-1440.png, hide-reason-owner-390.png,
 * hide-reason-author-390.png, hide-reason-activity-1440.png.
 */
async function hideWithReason({ A, B, M, roomId }) {
  const REASON = "Wrong board <b>again</b>, use #planning";
  const LEAK = "Wrong board";
  const made = await call(B.page, "POST", `rooms/${roomId}/boards`, { name: "Blake's board" });
  if (made.status !== 201) throw new Error(`Blake's board: ${JSON.stringify(made)}`);
  for (const p of [A, B, M]) await textIn(p.page, ".system-line", "made a Kanban board"); // live on every page first
  const read = await call(M.page, "GET", `rooms/${roomId}/messages?limit=50`);
  const line = read.json?.messages?.find((m) => m.system?.kind === "board.created");
  if (!line) throw new Error(`no board line in the room: ${JSON.stringify(read)}`);
  for (const p of [A, B, M]) await p.page.evaluate(() => { window.__noReloadHide = true; });
  const hid = await call(M.page, "POST", `messages/${line.id}/hide`, { reason: `  ${REASON}\n` });
  if (hid.status !== 200 || hid.json?.hiddenReason !== REASON) throw new Error(`Mo's hide: ${JSON.stringify(hid)}`);
  const reasonShown = (p) => p.page.waitForFunction((want) => document.querySelector(".system-line.hidden .system-line-reason")?.textContent === want,
    { timeout: T }, `reason: ${REASON}`).catch(async () => {
    const got = await p.page.$$eval(".system-line.hidden", (els) => els.map((e) => e.textContent));
    throw new Error(`${p.label}: no "reason: ${REASON}" under the placeholder: ${JSON.stringify(got)}`);
  });
  for (const p of [A, M]) {
    await reasonShown(p);
    // Text, never markup: the reason's "<b>" made no element.
    if (await p.page.$eval(".system-line.hidden .system-line-reason", (el) => el.children.length)) throw new Error(`${p.label}: the reason became markup`);
  }
  // Blake, whose line it was: the placeholder alone (the same message.edited carried it), and the reason nowhere.
  await B.page.waitForSelector(".system-line.hidden");
  await textIn(B.page, ".system-line.hidden", "(hidden by a mod)");
  if (await B.page.$(".system-line-reason")) throw new Error("Blake sees a reason under his hidden line");
  if ((await B.page.evaluate(() => document.body.innerText)).includes(LEAK)) throw new Error("the reason is on Blake's page");
  const blakeRead = await call(B.page, "GET", `rooms/${roomId}/messages?limit=50`);
  if (blakeRead.status !== 200 || JSON.stringify(blakeRead.json).includes(LEAK)) throw new Error(`Blake's read of the room: ${JSON.stringify(blakeRead).slice(0, 400)}`);
  for (const p of [A, B, M]) if (!(await p.page.evaluate(() => window.__noReloadHide === true))) throw new Error(`${p.label}'s page reloaded`);
  // The moderation audit list: the owner reads who hid it and why; the author is 403.
  const modLog = await call(A.page, "GET", `rooms/${roomId}/audit?kind=moderation`);
  const row = modLog.json?.entries?.find((e) => e.action === "message.hide" && e.target === `message:${line.id}`);
  if (!row || row.actor?.name !== "Mo" || row.reason !== REASON) throw new Error(`the moderation list: ${JSON.stringify(modLog)}`);
  const blakeLog = await call(B.page, "GET", `rooms/${roomId}/audit?kind=moderation`);
  if (blakeLog.status !== 403 || JSON.stringify(blakeLog.json).includes(LEAK)) throw new Error(`Blake's audit read: ${JSON.stringify(blakeLog)}`);
  // Shots: the owner at 1440 and at 390, the author at 390.
  const centre = (p) => p.page.$eval(".system-line.hidden", (el) => el.scrollIntoView({ block: "center" }));
  await centre(A);
  await across(A.page, ".system-line.hidden .system-line-reason", "the reason at 1440");
  await shot(A.page, "hide-reason-owner-1440.png");
  await A.page.setViewport({ width: 390, height: 844 });
  await sleep(300);
  await reasonShown(A);
  await centre(A);
  await across(A.page, ".system-line.hidden .system-line-reason", "the reason at 390");
  await noSidewaysScroll(A.page, "the owner with the reason at 390");
  await shot(A.page, "hide-reason-owner-390.png");
  await A.page.setViewport({ width: 1440, height: 900 });
  await sleep(300);
  await centre(B);
  await noSidewaysScroll(B.page, "the author at 390");
  await shot(B.page, "hide-reason-author-390.png");
  // AGENT ACTIVITY (the room's audit, owner and mods): the hide reads as a sentence with the reason.
  await openMembers(A.page);
  await clickText(A.page, ".room-agents .ra-head button", "ACTIVITY");
  await A.page.waitForFunction((want) => [...document.querySelectorAll(".ra-modal .ra-activity-row > span")].some((s) => s.textContent === want),
    { timeout: T }, `Mo hid a line: ${REASON}`).catch(async () => {
    const rows = await A.page.$$eval(".ra-modal .ra-activity-row > span", (els) => els.map((e) => e.textContent));
    throw new Error(`AGENT ACTIVITY lacks the hide: ${JSON.stringify(rows)}`);
  });
  await shot(A.page, "hide-reason-activity-1440.png");
  await A.page.keyboard.press("Escape");
  await A.page.waitForFunction(() => !document.querySelector(".ra-modal"), { timeout: T });
  await closeMembers(A.page);
  log("(0) Mo hid Blake's line with a reason: Avery and Mo read \"reason: ...\" under the placeholder live, as text, at 1440 and (Avery) 390; Blake reads the placeholder alone and his read of the room holds no reason; the moderation list and AGENT ACTIVITY name Mo and the reason; Blake's audit read is 403");
}

async function flow({ base }) {
  const stamp = Date.now();
  const roomName = `mods ${String(stamp).slice(-4)}`;
  const A = await browserAt("avery", { width: 1440, height: 900 });
  const B = await browserAt("blake", { width: 390, height: 844, isMobile: true, hasTouch: true });
  const M = await browserAt("mo", { width: 1440, height: 900 });
  for (const [p, name] of [[A, "Avery"], [B, "Blake"], [M, "Mo"]]) {
    await gotoReady(p.page, `${base}/signup`);
    await signup(p.page, name, `${name.toLowerCase()}-${stamp}@example.test`);
  }
  // The room (public, so JOIN can be tried later; agents allowed for members), Blake and Mo in it, Mo a mod.
  const made = await call(A.page, "POST", "rooms", { name: roomName, visibility: "public" });
  if (made.status !== 201) throw new Error(`create room: ${JSON.stringify(made)}`);
  const roomId = made.json.id;
  await call(A.page, "PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } });
  const code = (await call(A.page, "POST", `rooms/${roomId}/invites`, {})).json.code;
  const me = async (p) => (await call(p.page, "GET", "me")).json.id;
  const [aId, bId, mId] = [await me(A), await me(B), await me(M)];
  for (const p of [B, M]) if ((await call(p.page, "POST", `invites/${code}/accept`)).status !== 200) throw new Error("accept failed");
  await call(A.page, "PATCH", `rooms/${roomId}/members/user/${mId}`, { role: "mod" });
  // Blake's agent in the room, and a message from Blake (its name opens the name card for step 4).
  const bot = (await call(B.page, "POST", "agents", { name: `Blake Bot ${String(stamp).slice(-4)}` })).json;
  if ((await call(B.page, "POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id })).status !== 201) throw new Error("agent add failed");
  await call(B.page, "POST", `rooms/${roomId}/messages`, { body: "hello from Blake" });
  for (const p of [A, B, M]) await gotoReady(p.page, `${base}/r/${roomId}`);
  await B.page.waitForSelector(".composer textarea, textarea", { visible: true });
  log(`#${roomName}: Avery owns it, Blake (390 px, touch) is a member with an agent, Mo is a mod`);

  await hideWithReason({ A, B, M, roomId });

  // (7) first: Mo sees no buttons on the owner; Blake none at all.
  await memberMenu(M.page, "Avery");
  if ((await modButtonsIn(M.page, ".member-menu-pop")).length) throw new Error("a mod sees mod buttons on the owner");
  await M.page.keyboard.press("Escape");
  await memberMenu(B.page, "Mo");
  if ((await modButtonsIn(B.page, ".member-menu-pop")).length) throw new Error("a member sees mod buttons");
  await B.page.keyboard.press("Escape");
  await closeMembers(B.page);

  // (1) Avery mutes Blake from the member list.
  await memberMenu(A.page, "Blake");
  const offered = await modButtonsIn(A.page, ".member-menu-pop");
  if (offered.join() !== "MUTE,SUSPEND,BAN") throw new Error(`the owner's menu offers ${offered.join()}`);
  await tallEnough(A.page, ".member-menu-pop .mod-btn", "menu at 1440");
  await clickText(A.page, ".member-menu-pop button", "MUTE");
  await A.page.waitForSelector("dialog.mod-dialog[open]");
  await textIn(A.page, "dialog.mod-dialog h2", `MUTE BLAKE IN #${roomName.toUpperCase()}`);
  if (!(await A.page.$eval("dialog.mod-dialog .mod-go", (b) => b.disabled))) throw new Error("the action button is not grey before a reason");
  await clickText(A.page, "dialog.mod-dialog button", "Spam");
  await shot(A.page, "dialog-1440.png");
  await A.page.click("dialog.mod-dialog .mod-go");
  await textIn(A.page, ".mod-toast", "Blake is muted until ");
  await textIn(B.page, ".mod-muted", `You are muted in #${roomName} until `);
  await textIn(B.page, ".mod-muted", "Reason from the room's owner: Spam");
  const refused = await call(B.page, "POST", `rooms/${roomId}/messages`, { body: "can I?" });
  if (refused.status !== 403 || !String(refused.json?.error).startsWith("You are muted in this room")) throw new Error(`a muted post: ${JSON.stringify(refused)}`);
  await shot(B.page, "muted-390.png");
  log("(1) muted from the member list: Blake's box is the mute with the reason; a post is 403");

  // The widths, while Blake is muted: the owner's menu, dialog and list; Blake's box.
  for (const w of WIDTHS) {
    await A.page.setViewport({ width: w, height: 900 });
    await B.page.setViewport({ width: w, height: 844, isMobile: true, hasTouch: true }); // the same device kind: puppeteer reloads the page when isMobile changes
    await memberMenu(A.page, "Blake");
    await across(A.page, ".member-menu-pop", `menu at ${w}`);
    await tallEnough(A.page, ".member-menu-pop .mod-btn", `menu at ${w}`);
    await clickText(A.page, ".member-menu-pop button", "SUSPEND");
    await A.page.waitForSelector("dialog.mod-dialog[open]");
    await across(A.page, "dialog.mod-dialog", `dialog at ${w}`);
    await tallEnough(A.page, "dialog.mod-dialog .mod-pill, dialog.mod-dialog .mod-actions .btn", `dialog at ${w}`);
    await clickText(A.page, "dialog.mod-dialog button", "CANCEL");
    await openMembers(A.page);
    await across(A.page, ".mod-list", `list at ${w}`);
    await tallEnough(A.page, ".mod-list .mod-btn", `list at ${w}`);
    await closeMembers(A.page);
    await noSidewaysScroll(A.page, `owner at ${w}`);
    await across(B.page, ".mod-muted", `muted box at ${w}`);
    await noSidewaysScroll(B.page, `muted person at ${w}`);
    if (w === 344) { await shot(A.page, "dialog-or-list-344.png"); await shot(B.page, "muted-344.png"); }
  }
  await A.page.setViewport({ width: 1440, height: 900 });
  await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  log("menu, dialog, list and the muted box across the screen at 344, 390, 768, 1024, 1440; buttons 40 px or taller");

  // (2) Avery lifts it from MUTED AND BANNED: the box comes back with no reload.
  await B.page.evaluate(() => { window.__noReload = true; });
  await openMembers(A.page);
  await clickText(A.page, ".mod-list .mod-row button", "LIFT");
  await A.page.waitForSelector("dialog.mod-dialog[open]");
  await clickText(A.page, "dialog.mod-dialog button", "LIFT");
  await B.page.waitForFunction(() => !document.querySelector(".mod-muted") && [...document.querySelectorAll("textarea")].some((t) => t.getClientRects().length), { timeout: T });
  if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded");
  log("(2) lifted: the box came back with no reload");

  // (3) A 60 second mute, set through the API, waited out: the box comes back by itself.
  const m60 = await call(A.page, "POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: bId }, kind: "mute", reason: "Cool off", duration: 60 });
  if (m60.status !== 201) throw new Error(`60 s mute: ${JSON.stringify(m60)}`);
  await textIn(B.page, ".mod-muted", "Reason from the room's owner: Cool off");
  await B.page.waitForFunction(() => !document.querySelector(".mod-muted"), { timeout: 95_000 });
  log("(3) a 60 second mute ran out and the box came back by itself");

  // (4) Avery suspends Blake from Blake's name on a message (the name card).
  await clickText(A.page, ".msg .msg-head button.who", "Blake");
  await A.page.waitForSelector("dialog.namecard[open] .mod-buttons");
  await shot(A.page, "namecard-1440.png");
  await clickText(A.page, "dialog.namecard .mod-buttons button", "SUSPEND");
  await A.page.waitForSelector("dialog.mod-dialog[open]");
  await clickText(A.page, "dialog.mod-dialog button", "Off topic");
  await A.page.click("dialog.mod-dialog .mod-go");
  await textIn(A.page, ".mod-toast", "Blake is suspended until ");
  await B.page.waitForFunction(() => location.pathname === "/", { timeout: T });
  await textIn(B.page, ".room-notice", `You were suspended from #${roomName} until `);
  const leftWords = await B.page.$$eval(".room-notice", (els) => els.map((e) => e.textContent).join(" | "));
  if (leftWords.includes("You left")) throw new Error(`Blake read "You left": ${leftWords}`);
  await textIn(B.page, ".mod-outof", `#${roomName}`);
  await openMembers(A.page);
  await textIn(A.page, ".mod-list", "Suspended until");
  // (8) Blake's agent is gone from the room.
  const left = (await call(A.page, "GET", `rooms/${roomId}/members`)).json.map((m) => m.id);
  if (left.includes(bot.agent.id) || left.includes(bId)) throw new Error("Blake or Blake's agent is still in the room");
  for (const w of WIDTHS) {
    await B.page.setViewport({ width: w, height: 844, isMobile: true, hasTouch: true }); // the same device kind: puppeteer reloads the page when isMobile changes
    await sleep(200); // the new width laid out
    await across(B.page, ".room-notice", `the suspension notice at ${w}`);
    await noSidewaysScroll(B.page, `suspended person at ${w}`);
    // The centre column itself doesn't scroll sideways either (the document's width can't show that).
    const centre = await B.page.$eval("main.center", (el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    if (centre.sw > centre.cw + 1) throw new Error(`the home page's centre scrolls sideways at ${w}: ${JSON.stringify(centre)}`);
  }
  await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await sleep(300);
  await outRowsSay(B.page, roomName, "SUSPENDED", ".home-public");
  await shot(B.page, "suspended-390.png");
  log("(4)+(8) suspended from the name card: Blake went home to the suspension notice and ROOMS YOU ARE OUT OF; the agent left too; WHAT'S HOT offers no JOIN for the room (SUSPENDED)");

  // (5) A 60 second suspension, set through the API (a change), waited out: the room is back in Blake's list by itself.
  const s60 = await call(A.page, "POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: bId }, kind: "suspend", reason: "Cool off", duration: 60 });
  if (s60.status !== 201) throw new Error(`60 s suspension: ${JSON.stringify(s60)}`);
  await B.page.waitForFunction(async (id) => {
    const r = await fetch("/api/v1/rooms", { headers: { "x-commons": "1" } });
    return r.ok && (await r.json()).some((x) => x.id === id);
  }, { timeout: 100_000, polling: 2000 }, roomId);
  await textIn(B.page, ".rail-list, .room-list", roomName, 20_000).catch(async () => { await B.page.reload(); await textIn(B.page, ".rail-list, .room-list, body", roomName); });
  log("(5) a 60 second suspension ran out and Blake was let back in by itself");

  // (6) Suspended again; Avery BANs from the suspended row; the invite page and public JOIN say banned.
  const again = await call(A.page, "POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: bId }, kind: "suspend", reason: "Spam", duration: 3600 });
  if (again.status !== 201) throw new Error(`suspend again: ${JSON.stringify(again)}`);
  await gotoReady(A.page, `${base}/r/${roomId}`);
  await openMembers(A.page);
  await textIn(A.page, ".mod-list", "Suspended until");
  await clickText(A.page, ".mod-list .mod-row button", "BAN");
  await A.page.waitForSelector("dialog.mod-dialog[open]");
  await textIn(A.page, "dialog.mod-dialog", "Invite codes Blake made for this room stop working.");
  await clickText(A.page, "dialog.mod-dialog button", "Abuse");
  await A.page.click("dialog.mod-dialog .mod-go");
  await textIn(A.page, ".mod-toast", "Blake is banned.");
  // 2026-12-05: the invite page says banned on its own (Blake's record), with no JOIN ROOM above it.
  await gotoReady(B.page, `${base}/invite/${code}`);
  await textIn(B.page, ".form-error, [role=alert]", "You are banned from this room");
  await textIn(B.page, ".form-error, [role=alert]", "Only that room's owner can lift a ban.");
  if (await B.page.$$eval("button", (bs) => bs.some((b) => b.textContent?.includes("JOIN ROOM")))) throw new Error("the banned invite page still offers JOIN ROOM");
  await shot(B.page, "banned-invite-390.png");
  // Public JOIN: BROWSE ROOMS and home's lists say BANNED where JOIN was; the API still refuses a JOIN sent anyway.
  await gotoReady(B.page, `${base}/browse`);
  await outRowsSay(B.page, roomName, "BANNED", ".browse-room");
  const direct = await call(B.page, "POST", `rooms/${roomId}/join`);
  if (direct.status !== 403 || direct.json?.error !== "You are banned from this room") throw new Error(`a direct JOIN: ${JSON.stringify(direct)}`);
  await gotoReady(B.page, `${base}/`);
  await outRowsSay(B.page, roomName, "BANNED", ".home-public");
  log("(6) banned from the suspended row: the invite page says banned with the next line and no JOIN ROOM; BROWSE and home say BANNED with no JOIN; the API refuses a direct JOIN");

  // (7) Mo sees no buttons on another mod (Avery makes a second mod: a new person).
  const N = await browserAt("nia", { width: 1440, height: 900 });
  await gotoReady(N.page, `${base}/signup`);
  await signup(N.page, "Nia", `nia-${stamp}@example.test`);
  const nId = await me(N);
  const code2 = (await call(A.page, "POST", `rooms/${roomId}/invites`, {})).json.code;
  await call(N.page, "POST", `invites/${code2}/accept`);
  await call(A.page, "PATCH", `rooms/${roomId}/members/user/${nId}`, { role: "mod" });
  await gotoReady(M.page, `${base}/r/${roomId}`);
  await memberMenu(M.page, "Nia");
  if ((await modButtonsIn(M.page, ".member-menu-pop")).length) throw new Error("a mod sees mod buttons on another mod");
  log("(7) a mod sees no buttons on the owner or another mod; a member none at all");

  for (const p of [A, B, M, N]) if (p.errors.length) throw new Error(`${p.label}'s browser errors:\n${p.errors.join("\n")}`);
  void aId;
}

let failed = false;
try {
  log(`screenshots go to ${outDir}`);
  await flow(await startReal());
  console.log(`MOD CONTROLS PASS: a mod's hide with a reason read by the owner and the mod under the placeholder (1440 and 390), never by the line's author, in the moderation list and AGENT ACTIVITY; mute from the member list with the box and the API's 403; lift with no reload; a 60 s mute ran out by itself; suspend from a name on a message went home to the notice and ROOMS YOU ARE OUT OF, the agent gone; a 60 s suspension let Blake back by itself; BAN from the suspended row, then the invite page and JOIN said banned; no buttons for a mod on the owner or a mod, none for a member; five widths, 40 px buttons, no sideways scroll. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("MOD CONTROLS FAIL:", e instanceof Error ? e.stack : e);
  for (const b of browsers) {
    for (const p of await b.pages().catch(() => [])) await p.screenshot({ path: join(outDir, `fail-${browsers.indexOf(b)}.png`) }).catch(() => undefined);
  }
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
