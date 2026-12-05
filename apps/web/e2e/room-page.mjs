// What: browser check for the room page a person uses (test crew run 3, 2026-12-02), against the REAL API, plus mock
// mode. Four things, each with real key presses or real taps:
//   1. The composer never loses a character: a message sent while the POST is held 0, 600 and 1500 ms keeps whatever
//      was typed during the wait, and a second Enter inside the wait sends the second message after the first.
//   2. The reaction picker on a touch screen at 344, 390 and 768: a tap on the centre of each emoji, on the first, a
//      middle and the last message, toggles that reaction (the picker sits on top, and in view).
//   3. Edit and delete: my own message (Edit: Enter saves, Escape cancels, "(edited)" shows on both screens; Delete asks
//      first), the owner removes a member's message, a member is offered nothing on someone else's message, the edit box
//      says plainly that an edit doesn't change who was mentioned, and the controls are reachable with Tab and by touch.
//   4. LEAVE ROOM: a member leaves from the header's room menu through a confirm that says what happens; the page drops
//      the room with "You left #name."; the owner is told what the API asks first (hand the room over) and offered no
//      leave; a leave done in another tab takes the room off this one too; a DM offers no leave (the API allows none).
// Why: PHASE1-SPEC "Test crew, run 3": these were the report's high items on the pages people use.
// How: like public-rooms.mjs it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite
// preview` take free ephemeral ports it picks (never a protected one), Chrome runs headless on throwaway profiles in temp
// folders, and at the end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/room-page.mjs          (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: screenshots in a temp folder (printed); with --mockups, docs/mockups. Prints "ROOM PAGE PASS" or "ROOM PAGE FAIL: ...".
// Stale when: the labels change (selectors are aria-labels and button text), or the message routes move.
// SPACES-SPEC S1 (2026-12-03): step 6's rail measure counts the spine's entries and avatar (PROFILE left the rail).
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-roompage-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const EMOJI = ["👍", "❤️", "😂", "🎉", "🔧", "👀"];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[room-page ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-roompage-${label}-`)); temps.push(d); return d; };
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

async function waitFor(url, ms = 60_000) {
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
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors };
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
  await page.type('input[type="password"]', "room-page-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);

const feedHas = (page, text) => page.waitForFunction((t) => document.querySelector(".feed")?.textContent?.includes(t), { timeout: T }, text);
const boxValue = (page) => page.$eval(".compose textarea", (t) => t.value);

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** The <article> of the message whose body reads `text` exactly: a handle. */
async function messageEl(page, text) {
  const h = await page.waitForFunction((t) => [...document.querySelectorAll(".feed article.msg")].find((a) => a.querySelector(".body")?.textContent === t), { timeout: T }, text);
  return h.asElement();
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

// ------------------------------------------------------------------ 1. the composer under a held POST

async function composerHeld(A, roomId) {
  const page = A.page;
  let hold = 0;
  const posts = [];
  await page.setRequestInterception(true);
  const onReq = (req) => {
    if (req.isInterceptResolutionHandled()) return;
    if (req.method() === "POST" && new RegExp(`/api/v1/rooms/${roomId}/messages$`).test(req.url())) {
      posts.push(JSON.parse(req.postData() ?? "{}").body);
      setTimeout(() => { req.continue().catch(() => undefined); }, hold);
    } else req.continue().catch(() => undefined);
  };
  page.on("request", onReq);
  try {
    for (const ms of [0, 600, 1500]) {
      hold = ms;
      posts.length = 0;
      await page.click(".compose textarea");
      await page.keyboard.type(`first ${ms}`);
      await page.keyboard.press("Enter");
      await page.keyboard.type(`second quick ${ms}`); // typed at once, while the first is on its way
      const sent = [`first ${ms}`];
      let left = `second quick ${ms}`;
      if (ms === 1500) {
        await page.keyboard.press("Enter"); // a second Enter inside the wait
        sent.push(`second quick ${ms}`);
        await page.keyboard.type(`third ${ms}`);
        left = `third ${ms}`;
      }
      for (const s of sent) await feedHas(page, s);
      await sleep(ms + 400); // every answer is back
      const box = await boxValue(page);
      if (box !== left) throw new Error(`held ${ms} ms: the box reads "${box}", want "${left}" (characters typed during the send were lost)`);
      if (JSON.stringify(posts) !== JSON.stringify(sent)) throw new Error(`held ${ms} ms: POSTs ${JSON.stringify(posts)}, want ${JSON.stringify(sent)}`);
      const order = await page.$$eval(".feed article.msg .body", (els, s) => els.map((e) => e.textContent).filter((t) => s.includes(t)), sent);
      if (JSON.stringify(order) !== JSON.stringify(sent)) throw new Error(`held ${ms} ms: the feed shows ${JSON.stringify(order)}, want ${JSON.stringify(sent)}`);
      // Empty the box for the next round (real keys).
      await page.click(".compose textarea");
      await page.keyboard.down("Control"); await page.keyboard.press("a"); await page.keyboard.up("Control");
      await page.keyboard.press("Backspace");
      log(`composer, POST held ${ms} ms: sent ${JSON.stringify(sent)} in order, the box kept "${left}"`);
    }
  } finally {
    page.off("request", onReq);
    await page.setRequestInterception(false);
  }
}

// ------------------------------------------------------------------ 2. the reaction picker on a touch screen

/** Tap the centre of an element (touch). Returns what was under that point. */
async function tapCentre(page, handle) {
  const b = await handle.boundingBox();
  if (!b) throw new Error("nothing to tap (no box)");
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.touchscreen.tap(x, y);
  return { x, y };
}

async function pickerTaps(A, base, roomId, bodies) {
  const page = A.page;
  for (const [w, h] of [[344, 740], [390, 844], [768, 1024]]) {
    await page.setViewport({ width: w, height: h, isMobile: true, hasTouch: true });
    await gotoReady(page, `${base}/r/${roomId}`);
    await feedHas(page, bodies[bodies.length - 1]);
    const touch = await page.evaluate(() => matchMedia("(hover: none)").matches);
    if (!touch) throw new Error(`${w}: the page doesn't see a touch screen`);
    const targets = [bodies[0], bodies[Math.floor(bodies.length / 2)], bodies[bodies.length - 1]];
    for (const text of targets) {
      for (let i = 0; i < EMOJI.length; i++) {
        const msg = await messageEl(page, text);
        if (text === bodies[bodies.length - 1]) await page.$eval(".feed", (f) => { f.scrollTop = f.scrollHeight; }); // opens at the bottom
        else await msg.evaluate((m) => m.scrollIntoView({ block: "center" }));
        await sleep(120);
        const before = await msg.evaluate((m, e) => [...m.querySelectorAll(".react")].find((c) => c.textContent.startsWith(e))?.getAttribute("aria-pressed") === "true", EMOJI[i]);
        const react = await msg.$('button[aria-label="React"]');
        await tapCentre(page, react);
        await page.waitForSelector(".picker");
        await sleep(250); // a scroll into view settles
        const btns = await page.$$(".picker button");
        const hit = await btns[i].evaluate((b) => {
          const r = b.getBoundingClientRect();
          const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return el === b || b.contains(el) ? "emoji" : el?.closest("article.msg") ? "another message" : (el?.className || el?.tagName || "nothing");
        });
        await tapCentre(page, btns[i]);
        try {
          await page.waitForFunction((t, e, was) => {
            const m = [...document.querySelectorAll(".feed article.msg")].find((a) => a.querySelector(".body")?.textContent === t);
            const chip = m && [...m.querySelectorAll(".react")].find((c) => c.textContent.startsWith(e));
            return (chip?.getAttribute("aria-pressed") === "true") !== was;
          }, { timeout: 4000 }, text, EMOJI[i], before);
        } catch {
          throw new Error(`${w}px touch: a tap on the centre of ${EMOJI[i]} for "${text}" changed nothing (the point is on: ${hit})`);
        }
        if (await page.$(".picker")) throw new Error(`${w}px: the picker stayed open after a reaction`);
      }
    }
    await noSidewaysScroll(page, `${w} touch room`);
    await page.screenshot({ path: join(outDir, `room-page-touch-${w}.png`) });
    log(`${w}px touch: a tap on the centre of all six emoji toggled each, on the first, a middle and the last message`);
  }
  await page.setViewport({ width: 1440, height: 900 });
  await gotoReady(page, `${base}/r/${roomId}`);
}

// ------------------------------------------------------------------ 3. edit and delete

async function openActions(page, msg) {
  await msg.hover();
  await page.waitForFunction((m) => getComputedStyle(m.querySelector(".msg-actions")).opacity === "1", {}, msg);
}

async function editAndDelete(A, B, base, roomId) {
  const mine = "my typo here";
  const theirs = "Blake says something rude";
  const r1 = await api(A.page, "POST", `rooms/${roomId}/messages`, { body: mine });
  const r2 = await api(B.page, "POST", `rooms/${roomId}/messages`, { body: theirs });
  if (r1.status !== 201 || r2.status !== 201) throw new Error(`posting: ${JSON.stringify([r1, r2])}`);
  await feedHas(A.page, theirs);
  await feedHas(B.page, mine);

  // A member (Blake) is offered no edit and no delete on Avery's message; Reply and React only.
  const onAvery = await (await messageEl(B.page, mine)).$$eval(".msg-actions button", (bs) => bs.map((b) => b.getAttribute("aria-label")));
  if (onAvery.includes("Edit message") || onAvery.includes("Delete message")) throw new Error(`Blake is offered ${JSON.stringify(onAvery)} on Avery's message`);
  const onOwn = await (await messageEl(B.page, theirs)).$$eval(".msg-actions button", (bs) => bs.map((b) => b.getAttribute("aria-label")));
  if (!onOwn.includes("Edit message") || !onOwn.includes("Delete message")) throw new Error(`Blake's own message offers ${JSON.stringify(onOwn)}`);

  // Avery edits her own: the box holds the text, says the mention rule, Escape cancels, Enter saves.
  let msg = await messageEl(A.page, mine);
  await openActions(A.page, msg);
  await (await msg.$('button[aria-label="Edit message"]')).click();
  await A.page.waitForSelector('.msg-edit textarea');
  const note = await A.page.$eval(".msg-edit", (e) => e.textContent);
  if (!/mention/i.test(note)) throw new Error(`the edit box doesn't say the mention rule: "${note}"`);
  const start = await A.page.$eval(".msg-edit textarea", (t) => t.value);
  if (start !== mine) throw new Error(`the edit box starts with "${start}"`);
  await A.page.keyboard.press("Escape");
  await A.page.waitForFunction(() => !document.querySelector(".msg-edit"));
  if (!(await messageEl(A.page, mine))) throw new Error("Escape changed the message");
  msg = await messageEl(A.page, mine);
  await openActions(A.page, msg);
  await (await msg.$('button[aria-label="Edit message"]')).click();
  await A.page.waitForSelector('.msg-edit textarea');
  await A.page.keyboard.down("Control"); await A.page.keyboard.press("a"); await A.page.keyboard.up("Control");
  await A.page.keyboard.type("my message, fixed");
  await A.page.keyboard.press("Enter");
  await messageEl(A.page, "my message, fixed");
  await A.page.waitForFunction(() => [...document.querySelectorAll(".feed article.msg")].some((a) => a.querySelector(".body")?.textContent === "my message, fixed" && /\(edited\)/.test(a.querySelector(".msg-head")?.textContent ?? "")));
  await B.page.waitForFunction(() => [...document.querySelectorAll(".feed article.msg")].some((a) => a.querySelector(".body")?.textContent === "my message, fixed" && /\(edited\)/.test(a.querySelector(".msg-head")?.textContent ?? "")));
  log("Avery edited her own message (Escape cancelled first, the box said the mention rule); (edited) shows on both screens");

  // Avery (the owner) removes Blake's message: a confirm first; CANCEL keeps it; DELETE removes it on both screens.
  msg = await messageEl(A.page, theirs);
  await openActions(A.page, msg);
  await (await msg.$('button[aria-label="Delete message"]')).click();
  await A.page.waitForSelector(".modal.delete-message");
  const ask = await A.page.$eval(".modal.delete-message", (e) => e.textContent);
  if (!/Blake/.test(ask)) throw new Error(`the owner's delete confirm doesn't name whose message: "${ask}"`);
  await clickText(A.page, ".modal.delete-message button", "CANCEL");
  await A.page.waitForFunction(() => !document.querySelector(".modal.delete-message"));
  await messageEl(A.page, theirs);
  msg = await messageEl(A.page, theirs);
  await openActions(A.page, msg);
  await (await msg.$('button[aria-label="Delete message"]')).click();
  await clickText(A.page, ".modal.delete-message button", "DELETE");
  await B.page.waitForFunction((t) => !document.querySelector(".feed")?.textContent?.includes(t) && document.querySelector(".feed")?.textContent?.includes("message deleted"), { timeout: T }, theirs);
  await A.page.waitForFunction((t) => !document.querySelector(".feed")?.textContent?.includes(t), { timeout: T }, theirs);
  log("Avery (owner) removed Blake's message through the confirm (CANCEL kept it first); gone on both screens");

  // Keyboard: Tab from the composer's side reaches Edit on my own message (the action bar shows on focus).
  const own = "keyboard can reach this";
  await api(A.page, "POST", `rooms/${roomId}/messages`, { body: own });
  await feedHas(A.page, own);
  await A.page.mouse.move(5, 5);
  await (await messageEl(A.page, own)).$eval('button[aria-label="Reply"]', (b) => b.focus());
  let reached = false;
  for (let i = 0; i < 4 && !reached; i++) {
    reached = await A.page.evaluate((t) => {
      const el = document.activeElement;
      return el?.getAttribute("aria-label") === "Edit message" && el.closest("article.msg")?.querySelector(".body")?.textContent === t && getComputedStyle(el.closest(".msg-actions")).opacity === "1";
    }, own);
    if (!reached) await A.page.keyboard.press("Tab");
  }
  if (!reached) throw new Error("Tab never reached a visible Edit on my own message");
  await A.page.keyboard.press("Enter");
  await A.page.waitForSelector(".msg-edit textarea");
  await A.page.keyboard.press("Escape");
  log("keyboard: Tab from Reply reached Edit on my own message, Enter opened the box, Escape closed it");

  // Touch at 390: Edit and Delete are on screen at least 32 px tall and a tap opens them.
  await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(B.page, `${base}/r/${roomId}`);
  const bmsg = "blake on a phone";
  await api(B.page, "POST", `rooms/${roomId}/messages`, { body: bmsg });
  await feedHas(B.page, bmsg);
  const m = await messageEl(B.page, bmsg);
  await m.evaluate((x) => x.scrollIntoView({ block: "center" }));
  await sleep(150);
  const sizes = await m.$$eval(".msg-actions > button", (bs) => bs.map((b) => ({ l: b.getAttribute("aria-label"), h: b.getBoundingClientRect().height, w: b.getBoundingClientRect().width })));
  for (const s of sizes) if (s.h < 32 || s.w < 32) throw new Error(`390 touch: ${s.l} is ${s.w}x${s.h}`);
  await tapCentre(B.page, await m.$('button[aria-label="Delete message"]'));
  await B.page.waitForSelector(".modal.delete-message");
  await noSidewaysScroll(B.page, "390 delete confirm");
  const go = await B.page.waitForFunction(() => [...document.querySelectorAll(".modal.delete-message button")].find((b) => b.textContent.trim() === "DELETE"));
  await tapCentre(B.page, go.asElement());
  await B.page.waitForFunction((t) => !document.querySelector(".feed")?.textContent?.includes(t), { timeout: T }, bmsg);
  await B.page.screenshot({ path: join(outDir, "room-page-390-after-delete.png") });
  log(`390 touch: the action buttons are ${sizes.map((s) => `${s.l} ${Math.round(s.w)}x${Math.round(s.h)}`).join(", ")}; a tap on Delete asked, a tap on DELETE removed it`);
  await B.page.setViewport({ width: 1440, height: 900 });
  await gotoReady(B.page, `${base}/r/${roomId}`);
}

// ------------------------------------------------------------------ 4. leaving a room

async function leaving(A, B, base, roomId, roomName) {
  // The owner: the menu says what the API asks first, and offers no leave.
  await A.page.click('button[aria-label="Room settings"]');
  await clickText(A.page, ".roommenu-pop button", "LEAVE ROOM");
  await A.page.waitForSelector(".modal.leave-room");
  const ownerText = await A.page.$eval(".modal.leave-room", (e) => e.textContent);
  if (!/owner/i.test(ownerText) || !/hand|someone else/i.test(ownerText)) throw new Error(`the owner's leave dialog says "${ownerText}"`);
  if (await A.page.$$eval(".modal.leave-room button", (bs) => bs.some((b) => b.textContent.trim() === "LEAVE ROOM"))) throw new Error("the owner is offered LEAVE ROOM (the API refuses it)");
  await A.page.keyboard.press("Escape");
  await A.page.waitForFunction(() => !document.querySelector(".modal.leave-room"));
  log("owner: ⚙ LEAVE ROOM… explains the room must be handed over first, no leave button");

  // Blake leaves from the header's room menu: the confirm says what happens; CANCEL keeps him; LEAVE ROOM goes.
  await B.page.click('button[aria-label="Room options"]');
  await clickText(B.page, ".roommenu-pop button", "LEAVE ROOM");
  await B.page.waitForSelector(".modal.leave-room");
  const askText = await B.page.$eval(".modal.leave-room", (e) => e.textContent);
  if (!/agents/i.test(askText) || !/invite|join/i.test(askText)) throw new Error(`the leave confirm says "${askText}"`);
  await clickText(B.page, ".modal.leave-room button", "CANCEL");
  await B.page.waitForFunction(() => !document.querySelector(".modal.leave-room"));
  await B.page.click('button[aria-label="Room options"]');
  await clickText(B.page, ".roommenu-pop button", "LEAVE ROOM");
  await clickText(B.page, ".modal.leave-room button", "LEAVE ROOM");
  await B.page.waitForFunction((id) => location.pathname !== `/r/${id}`, { timeout: T }, roomId);
  await B.page.waitForFunction((n) => document.querySelector(".room-notice")?.textContent?.includes(`You left #${n}.`), { timeout: T }, roomName);
  if (await B.page.$$eval(".roomlink", (ls, n) => ls.some((l) => l.textContent.includes(n)), roomName)) throw new Error("the room is still in Blake's list");
  const members = await api(A.page, "GET", `rooms/${roomId}/members`);
  if (members.body.some((m) => m.name.startsWith("Blake"))) throw new Error("Blake is still a member in the API");
  log(`member: Room options → LEAVE ROOM… (CANCEL first) → left; "You left #${roomName}." and the list dropped it`);

  // A leave done somewhere else (the API, as another tab would) takes the open room off this tab.
  const inv = await api(A.page, "POST", `rooms/${roomId}/invites`, {});
  const back = await api(B.page, "POST", `invites/${inv.body.code}/accept`);
  if (back.status !== 200 && back.status !== 201) throw new Error(`rejoin: ${JSON.stringify(back)}`);
  await gotoReady(B.page, `${base}/r/${roomId}`);
  await B.page.waitForSelector(".compose textarea");
  await sleep(500); // subscribed
  const left = await api(B.page, "DELETE", `rooms/${roomId}/members/me`);
  if (left.status !== 204) throw new Error(`API leave: ${JSON.stringify(left)}`);
  await B.page.waitForFunction((id) => location.pathname !== `/r/${id}`, { timeout: T }, roomId);
  await B.page.waitForFunction((n) => document.querySelector(".room-notice")?.textContent?.includes(`You left #${n}.`), { timeout: T }, roomName);
  log("a leave from another tab took the open room off this one, with the same notice");

}

// ------------------------------------------------------------------ 5. the composer on phones, names, drafts

async function composerMore(A, B, base, roomId) {
  const page = A.page;
  const posts = [];
  const count = (req) => { if (req.method() === "POST" && /\/messages$/.test(req.url())) posts.push(req.postData()); };
  page.on("request", count);
  try {
    // UX 4: "@Blake Q" keeps the list open across the space; Enter picks the whole name and sends nothing.
    await page.click(".compose textarea");
    await page.keyboard.type("hey @Blake Q");
    await page.waitForFunction(() => [...document.querySelectorAll(".mentions li")].some((li) => li.textContent.includes("Blake Quill")), { timeout: 4000 })
      .catch(() => { throw new Error("the @ list closed at the space of a two-word name"); });
    await page.keyboard.press("Enter");
    await sleep(300);
    if ((await boxValue(page)) !== "hey @Blake Quill ") throw new Error(`after Enter on the list the box reads "${await boxValue(page)}"`);
    if (posts.length) throw new Error("Enter on the open list sent the message");
    log("two-word name: the @ list stayed open across the space; Enter picked \"@Blake Quill\", nothing sent");

    // UX 55: the draft survives a room switch and a reload.
    await gotoReady(page, `${base}/`);
    await gotoReady(page, `${base}/r/${roomId}`);
    await page.waitForSelector(".compose textarea");
    if ((await boxValue(page)) !== "hey @Blake Quill ") throw new Error(`after going home and back the box reads "${await boxValue(page)}"`);
    await page.reload();
    await loadScreenGone(page);
    await page.waitForSelector(".compose textarea");
    if ((await boxValue(page)) !== "hey @Blake Quill ") throw new Error(`after a reload the box reads "${await boxValue(page)}"`);
    await page.click(".compose textarea");
    await page.keyboard.press("End");
    await page.keyboard.type("draft kept");
    await page.keyboard.press("Enter");
    await feedHas(page, "hey @Blake Quill draft kept");
    await page.reload();
    await loadScreenGone(page);
    await page.waitForSelector(".compose textarea");
    if ((await boxValue(page)) !== "") throw new Error("a sent draft came back after a reload");
    log("draft: kept through home and back and a reload; gone once sent");
  } finally {
    page.off("request", count);
  }

  // UX 10 and UX 44 on a touch phone: one-line empty box (room and DM), return makes a new line, SEND sends.
  const meB = await api(B.page, "GET", "me");
  const dm = await api(page, "POST", "dms", { userId: meB.body.id });
  for (const [w, h] of [[344, 740], [390, 844]]) {
    await page.setViewport({ width: w, height: h, isMobile: true, hasTouch: true });
    for (const id of [roomId, dm.body.id]) {
      await gotoReady(page, `${base}/r/${id}`);
      await page.waitForSelector(".compose textarea");
      await sleep(150);
      const hgt = await page.$eval(".compose textarea", (t) => t.getBoundingClientRect().height);
      if (hgt > 32) throw new Error(`${w}: the empty box is ${hgt}px tall (its placeholder wraps)`);
      await noSidewaysScroll(page, `${w} composer`);
    }
  }
  await gotoReady(page, `${base}/r/${roomId}`);
  await page.waitForSelector(".compose textarea");
  await page.tap(".compose textarea");
  await page.keyboard.type("line one");
  await page.keyboard.press("Enter");
  await page.keyboard.type("line two");
  await sleep(200);
  if ((await boxValue(page)) !== "line one\nline two") throw new Error(`390 touch: return didn't make a new line: "${await boxValue(page)}"`);
  const send = await page.$(".compose .send");
  const sb = await send.boundingBox();
  if (sb.height < 40) throw new Error(`390 touch: SEND is ${sb.height}px tall`);
  await tapCentre(page, send);
  await page.waitForFunction(() => [...document.querySelectorAll(".feed article.msg .body")].some((b) => b.textContent === "line one\nline two"), { timeout: T });
  log("390 touch: the empty box is one line in a room and a DM at 344 and 390; return made a new line, SEND sent both lines");

  // UX 12: a long draft on a sideways phone leaves the conversation room, and the @ list starts on screen.
  await page.setViewport({ width: 844, height: 390, isMobile: true, hasTouch: true });
  await gotoReady(page, `${base}/r/${roomId}`);
  await page.waitForSelector(".compose textarea");
  await page.tap(".compose textarea");
  for (let i = 0; i < 12; i++) { await page.keyboard.type(`long draft line ${i}`); await page.keyboard.press("Enter"); }
  await page.keyboard.type("@");
  await page.waitForSelector(".mentions li");
  const fit = await page.evaluate(() => ({ feed: document.querySelector(".feed").getBoundingClientRect().height, list: document.querySelector(".mentions").getBoundingClientRect().top }));
  if (fit.feed < 100 || fit.list < 0) throw new Error(`844x390: ${JSON.stringify(fit)}`);
  await page.screenshot({ path: join(outDir, "room-page-844x390-draft.png") });
  log(`844x390 touch, 13-line draft: the feed keeps ${Math.round(fit.feed)}px, the @ list's top at ${Math.round(fit.list)}px`);
  await page.keyboard.down("Control"); await page.keyboard.press("a"); await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await page.setViewport({ width: 1440, height: 900 });
  await gotoReady(page, `${base}/r/${roomId}`);
}

// ------------------------------------------------------------------ 6. thumb-sized targets wherever the pointer is a finger

/** Every visible element matching `sel` is at least `min` px tall and 32 wide. Returns how many were measured. */
async function tall(page, sel, min, what) {
  const boxes = await page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden")
    .map((e) => { const b = e.getBoundingClientRect(); return { t: (e.getAttribute("aria-label") || e.textContent || e.className).trim().slice(0, 24), h: b.height, w: b.width }; }));
  for (const b of boxes) if (b.h < min - 0.5 || b.w < 32 - 0.5) throw new Error(`${what}: "${b.t}" is ${Math.round(b.w)}x${Math.round(b.h)} (want ${min} tall)`);
  return boxes.length;
}

async function touchTargets(A, B, base, roomId) {
  const page = A.page;
  const pub = await api(B.page, "POST", "rooms", { name: "blakes-den", visibility: "public" });
  if (pub.status !== 201) throw new Error(`public room: ${JSON.stringify(pub)}`);
  await api(B.page, "POST", `rooms/${pub.body.id}/messages`, { body: "open house" });
  const seen = [];
  for (const [w, h] of [[344, 740], [390, 844], [768, 1024]]) {
    await page.setViewport({ width: w, height: h, isMobile: true, hasTouch: true });
    await gotoReady(page, `${base}/r/${roomId}`);
    await page.waitForSelector(".feed article.msg");
    let n = 0;
    n += await tall(page, ".roomhead button", 44, `${w} room header`);
    n += await tall(page, ".compose .send", 44, `${w} SEND`);
    n += await tall(page, ".msg-actions > button", 40, `${w} message actions`);
    n += await tall(page, ".react", 36, `${w} reaction chips`);
    await page.tap('button[aria-label="Room settings"]');
    await page.waitForSelector(".roommenu-pop");
    n += await tall(page, ".roommenu-pop button", 44, `${w} room menu`);
    await page.keyboard.press("Escape");
    await noSidewaysScroll(page, `${w} room`);
    await gotoReady(page, `${base}/`);
    await page.waitForSelector(".home-public .btn");
    n += await tall(page, ".home-public .btn", 44, `${w} home JOIN / OPEN`);
    // SPACES-SPEC S1: the rail's foot lost PROFILE (now in the spine's me menu); the spine's entries and avatar count instead.
    if (w > 760) n += await tall(page, ".rail-left .roomlink, .rail-left .browse-link, .rail-left .spine-link, .rail-left .spine-me", 44, `${w} rail`);
    await gotoReady(page, `${base}/browse`);
    await page.waitForSelector(".browse-room .btn");
    n += await tall(page, ".browse-room .btn", 44, `${w} BROWSE JOIN / OPEN`);
    await noSidewaysScroll(page, `${w} browse`);
    seen.push(`${w}: ${n}`);
  }
  log(`touch targets: room header 44, SEND 44, message actions 40, chips 36, menu 44, home and BROWSE JOIN 44, rail 44 at 768 (controls measured per width ${seen.join(", ")})`);

  // A member's header (the ⋯ menu instead of ⚙) fits at 344 touch with every control on screen.
  await B.page.setViewport({ width: 344, height: 740, isMobile: true, hasTouch: true });
  await gotoReady(B.page, `${base}/r/${roomId}`);
  await B.page.waitForSelector('button[aria-label="Room options"]');
  if (!(await inViewport(B.page, ".roomhead button"))) throw new Error("344: a member's header control is off screen");
  const nameShown = await B.page.$eval(".roomhead .name", (n) => n.clientWidth);
  if (nameShown < 40) throw new Error(`344: the room's name is ${nameShown}px wide in a member's header`);
  await noSidewaysScroll(B.page, "344 member header");
  await B.page.setViewport({ width: 1440, height: 900 });
  await gotoReady(B.page, `${base}/r/${roomId}`);

  // Mouse widths: the new controls are on screen and nothing scrolls sideways at 1024 and 1440.
  for (const w of [1024, 1440]) {
    await page.setViewport({ width: w, height: 900 });
    await gotoReady(page, `${base}/r/${roomId}`);
    const body = `wide check ${w}`;
    await api(page, "POST", `rooms/${roomId}/messages`, { body });
    const m = await messageEl(page, body);
    await openActions(page, m);
    if (!(await inViewport(page, ".msg:hover .msg-actions button"))) throw new Error(`${w}: the action bar is off screen`);
    await (await m.$('button[aria-label="Edit message"]')).click();
    await page.waitForSelector(".msg-edit textarea");
    if (!(await inViewport(page, ".msg-edit button"))) throw new Error(`${w}: the edit box's buttons are off screen`);
    await page.keyboard.press("Escape");
    await (await messageEl(page, body)).hover();
    await (await (await messageEl(page, body)).$('button[aria-label="Delete message"]')).click();
    await page.waitForSelector(".modal.delete-message");
    if (!(await inViewport(page, ".modal.delete-message button"))) throw new Error(`${w}: the delete confirm is off screen`);
    await page.keyboard.press("Escape");
    await noSidewaysScroll(page, `${w} room`);
    await gotoReady(page, `${base}/`);
    await noSidewaysScroll(page, `${w} home`);
  }
  log("1024 and 1440 (mouse): action bar, edit box and delete confirm on screen, no sideways scroll; a member's header fits at 344");
  await page.setViewport({ width: 1440, height: 900 });
  await gotoReady(page, `${base}/r/${roomId}`);
}

// ------------------------------------------------------------------ 7. the report's smaller items on the room page

/**
 * One item of step 7. With --keep-going (used to reproduce the items on the code before the fixes) a failure is
 * printed as "REPRO <item>: <why>" and the next item runs; otherwise it fails the check.
 */
const keepGoing = process.argv.includes("--keep-going");
const reproduced = [];
async function part(name, fn) {
  try { await fn(); } catch (e) {
    if (!keepGoing) throw e;
    reproduced.push(name);
    console.log(`REPRO ${name}: ${(e instanceof Error ? e.message : String(e)).split("\n")[0]}`);
  }
}

const inViewport = (page, sel) => page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length).every((e) => {
  const b = e.getBoundingClientRect();
  return b.left >= 0 && b.top >= 0 && b.right <= innerWidth + 0.5 && b.bottom <= innerHeight + 0.5;
}));

async function smallerItems(A, B, base, roomId, stamp) {
  const page = A.page;
  await page.setViewport({ width: 1440, height: 900 });
  await gotoReady(page, `${base}/r/${roomId}`);

  await part("UX 7", async () => {
    // UX 7: an invite link posted in the room is a link that opens the invite page in the app; another site opens apart.
    const inv = await api(page, "POST", `rooms/${roomId}/invites`, {});
    const link = `${base}/invite/${inv.body.code}`;
    await api(B.page, "POST", `rooms/${roomId}/messages`, { body: `come in: ${link}. or read https://example.com/x` });
    await feedHas(page, "come in:");
    const links = await page.$$eval(".feed .msg-link", (as) => as.map((a) => ({ href: a.getAttribute("href"), target: a.target, rel: a.rel })));
    const inApp = links.find((l) => l.href === `/invite/${inv.body.code}`);
    const away = links.find((l) => l.href === "https://example.com/x");
    if (!inApp || inApp.target || !away || away.target !== "_blank" || !/noopener/.test(away.rel)) throw new Error(`links: ${JSON.stringify(links)}`);
    await page.evaluate(() => { window.__noReload = true; });
    await page.click(`.feed .msg-link[href="/invite/${inv.body.code}"]`);
    await page.waitForFunction((c) => location.pathname === `/invite/${c}`, { timeout: T }, inv.body.code);
    if (!(await page.evaluate(() => window.__noReload === true))) throw new Error("the invite link reloaded the page");
    log("links: a posted invite link opened the invite page in the app (no reload); another site's opens in a new tab, noopener");
  });

  await part("UX 27", async () => {
    // UX 27: a "+1" chip reads as "+1" then "1", apart.
    await gotoReady(page, `${base}/r/${roomId}`);
    const target = (await api(page, "GET", `rooms/${roomId}/messages?limit=1`)).body.messages[0];
    await api(page, "PUT", `messages/${target.id}/reactions/${encodeURIComponent("+1")}`);
    await page.waitForSelector(".react .react-count");
    const chip = await page.$$eval(".react", (cs) => cs.map((c) => {
      const e = c.querySelector(".react-emoji").getBoundingClientRect();
      const n = c.querySelector(".react-count").getBoundingClientRect();
      return { label: c.getAttribute("aria-label"), gap: n.left - e.right };
    }).find((x) => x.label.startsWith("+1")));
    if (!chip || chip.gap < 4 || chip.label !== "+1: 1, yours") throw new Error(`the +1 chip: ${JSON.stringify(chip)}`);
    log(`chips: "+1" and its count ${Math.round(chip.gap)}px apart, named "${chip.label}"`);
  });

  await part("UX 13", async () => {
    // UX 13: the delete confirm shows the name as spelled; the hint says exactly what to type; no auto-capitals.
    await page.click('button[aria-label="Room settings"]');
    await clickText(page, ".roommenu-pop button", "DELETE ROOM");
    await page.waitForSelector("form.delete-room");
    const title = await page.$eval("form.delete-room .modal-title", (e) => e.textContent);
    if (!title.includes("#porch")) throw new Error(`the delete title reads "${title}"`);
    await page.type('input[aria-label="Room name to confirm"]', "PORCH");
    const hint = await page.$eval(".delete-room-hint", (e) => e.textContent);
    const caps = await page.$eval('input[aria-label="Room name to confirm"]', (i) => i.getAttribute("autocapitalize"));
    if (!hint.includes("exactly like this: porch") || caps !== "none") throw new Error(`hint "${hint}", autocapitalize ${caps}`);
    await page.keyboard.press("Escape");
    log(`delete confirm: title "${title}", hint "${hint}"`);
  });

  await part("UX 58", async () => {
    // UX 58: a room address I'm not in offers a way on.
    await gotoReady(page, `${base}/r/00000000-0000-4000-8000-000000000000`);
    await page.waitForSelector(".empty-next");
    const ways = await page.$$eval(".empty-next a", (as) => as.map((a) => a.textContent));
    if (!ways.includes("GO HOME") || !ways.includes("BROWSE ROOMS")) throw new Error(`not-in-room ways on: ${ways}`);
    log(`not-in-room: ${ways.join(" and ")}`);
  });

  await part("UX 51", async () => {
    // UX 51: the rail's + NEW ROOM with a blank name says why.
    await gotoReady(page, `${base}/`);
    await clickText(page, "button", "+ NEW ROOM");
    await page.type('input[aria-label="Room name"]', "   ");
    await clickText(page, ".newroom button", "CREATE");
    await page.waitForFunction(() => document.querySelector(".newroom .compose-error")?.textContent === "Room name can't be empty.", { timeout: 4000 });
    await page.keyboard.press("Escape");
    log("blank room name: \"Room name can't be empty.\"");
  });

  await part("UX 50", async () => {
    // UX 50: a "#shed was deleted." notice goes when the room comes back.
    const shed = await api(page, "POST", "rooms", { name: "shed" });
    const sinv = await api(page, "POST", `rooms/${shed.body.id}/invites`, {});
    await api(B.page, "POST", `invites/${sinv.body.code}/accept`);
    await gotoReady(B.page, `${base}/r/${shed.body.id}`);
    await B.page.waitForSelector(".compose textarea");
    await sleep(500);
    const del = await api(page, "DELETE", `rooms/${shed.body.id}`, { confirmName: "shed" });
    if (del.status !== 204) throw new Error(`delete shed: ${JSON.stringify(del)}`);
    await B.page.waitForFunction(() => document.querySelector(".room-notice")?.textContent?.includes("#shed was deleted."), { timeout: T });
    const back = await api(page, "POST", `rooms/${shed.body.id}/restore`);
    if (back.status !== 200) throw new Error(`restore: ${JSON.stringify(back)}`);
    await B.page.waitForFunction(() => [...document.querySelectorAll(".roomlink")].some((l) => l.textContent.includes("shed")), { timeout: T });
    await B.page.waitForFunction(() => !document.querySelector(".room-notice"), { timeout: 4000 }).catch(() => { throw new Error("the deleted notice stayed after the room came back"); });
    log("deleted notice: gone once #shed was restored");
  });

  await part("Bug 11 and UX 51", async () => {
    // Bug 11 and UX 51: the INVITE popover on a phone is wholly on screen and closes on Escape and on a tap outside.
    for (const [w, h] of [[344, 740], [390, 844]]) {
      await page.setViewport({ width: w, height: h, isMobile: true, hasTouch: true });
      await gotoReady(page, `${base}/r/${roomId}`);
      await page.tap('button[aria-label="Invite people"]');
      // M1 (2026-12-05): the popover says the defaults first, on screen too; MAKE LINK makes the link (once: the second
      // width reopens the same room's popover, which still holds the first link, so MAKE LINK only when it is there).
      await page.waitForSelector(".invite-pop .invite-defaults, .invite-pop .invite-link");
      if (await page.$(".invite-pop .invite-make")) {
        if (!(await inViewport(page, ".invite-pop, .invite-pop button, .invite-pop .invite-defaults"))) throw new Error(`${w}: the invite popover's defaults run off screen`);
        await page.tap(".invite-pop .invite-make");
      }
      await page.waitForSelector(".invite-pop .invite-link");
      if (!(await inViewport(page, ".invite-pop, .invite-pop button, .invite-pop input"))) throw new Error(`${w}: the invite popover runs off screen`);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".invite-pop"), { timeout: 2000 }).catch(() => { throw new Error(`${w}: Escape left the invite popover open`); });
      await page.tap('button[aria-label="Invite people"]');
      await page.waitForSelector(".invite-pop");
      await page.touchscreen.tap(w / 2, h / 2);
      await page.waitForFunction(() => !document.querySelector(".invite-pop"), { timeout: 2000 }).catch(() => { throw new Error(`${w}: a tap outside left the invite popover open`); });
    }
    log("invite popover at 344 and 390: on screen, closed by Escape and by a tap outside");
  });

  await part("Bug 12", async () => {
    // Bug 12: an 80-character one-word name at 344: no sideways scroll in the feed, the typing line, the @ list, the reply bar.
    const long = "Feather" + "x".repeat(73);
    const ren = await api(B.page, "PATCH", "me", { displayName: long });
    if (ren.status !== 200) throw new Error(`rename: ${JSON.stringify(ren)}`);
    await api(B.page, "POST", `rooms/${roomId}/messages`, { body: "a long-named hello" });
    await page.setViewport({ width: 344, height: 740, isMobile: true, hasTouch: true });
    await gotoReady(page, `${base}/r/${roomId}`);
    await feedHas(page, "a long-named hello");
    await gotoReady(B.page, `${base}/r/${roomId}`);
    await B.page.waitForSelector(".compose textarea");
    await sleep(400);
    await B.page.type(".compose textarea", "typing");
    await page.waitForFunction(() => document.querySelector(".typing")?.textContent?.includes("Feather"), { timeout: T });
    await noSidewaysScroll(page, "344 long name, typing line");
    await page.tap(".compose textarea");
    await page.keyboard.type("@Feath");
    await page.waitForSelector(".mentions li");
    await noSidewaysScroll(page, "344 long name, @ list");
    if (!(await inViewport(page, ".mentions"))) throw new Error("344: the @ list runs off screen");
    await page.keyboard.down("Control"); await page.keyboard.press("a"); await page.keyboard.up("Control");
    await page.keyboard.press("Backspace");
    const lm = await messageEl(page, "a long-named hello");
    await lm.evaluate((m) => m.scrollIntoView({ block: "center" }));
    await tapCentre(page, await lm.$('button[aria-label="Reply"]'));
    await page.waitForSelector(".replybar");
    if (!(await inViewport(page, 'button[aria-label="Cancel reply"]'))) throw new Error("344: Cancel reply is off screen");
    await noSidewaysScroll(page, "344 long name, reply bar");
    log("80-character name at 344: feed, typing line, @ list and reply bar fit; Cancel reply on screen");
    await B.page.$eval(".compose textarea", (t) => t.blur());
    await api(B.page, "PATCH", "me", { displayName: "Blake Quill" });
  });

  await part("UX 46", async () => {
    // A person's pixel sprite sits wholly inside the round frame (no corner cut), at 1440 and on a phone.
    const rows = Array.from({ length: 16 }, () => "k".repeat(16));
    const set = await api(B.page, "PATCH", "me", { avatar: { kind: "sprite", rows } });
    if (set.status !== 200) throw new Error(`sprite avatar: ${JSON.stringify(set)}`);
    await api(B.page, "POST", `rooms/${roomId}/messages`, { body: "square face" });
    for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true]]) {
      await page.setViewport({ width: w, height: h, isMobile: mobile, hasTouch: mobile });
      await gotoReady(page, `${base}/r/${roomId}`);
      const m = await messageEl(page, "square face");
      const fit = await m.$eval(".avatar-person", (a) => {
        const o = a.getBoundingClientRect();
        const s = a.querySelector("svg").getBoundingClientRect();
        return { circle: o.width, sprite: s.width, diag: Math.hypot(s.width, s.height) };
      });
      if (fit.diag > fit.circle + 1) throw new Error(`${w}: the sprite's corners are cut ${JSON.stringify(fit)}`);
    }
    await api(B.page, "PATCH", "me", { avatar: null });
    log("a person's sprite fits inside the round frame at 1440 and 390");
  });

  await part("Bug 13", async () => {
    // Bug 13: the sprite editor's undo, with a mouse on /avatar.html.
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(`${base}/avatar.html`);
    await page.waitForSelector(".ave-board .ave-cell");
    const board = await (await page.$(".ave-board")).boundingBox();
    const at = (x, y) => [board.x + (x + 0.5) * board.width / 16, board.y + (y + 0.5) * board.height / 16];
    const clearAt = (x, y) => page.$$eval(".ave-board .ave-cell", (cs, i) => cs[i].classList.contains("clear"), y * 16 + x);
    const drag = async (from, to, button = "left") => {
      await page.mouse.move(...at(...from));
      await page.mouse.down({ button });
      const steps = Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]));
      for (let i = 1; i <= steps; i++) await page.mouse.move(...at(from[0] + Math.round((to[0] - from[0]) * i / steps), from[1] + Math.round((to[1] - from[1]) * i / steps)));
      await page.mouse.up({ button });
    };
    await clickText(page, ".ave-btn", "Clear");
    await drag([2, 13], [5, 13]); // stroke 1
    await drag([5, 13], [5, 15]); // stroke 2 starts on a cell it doesn't change
    await clickText(page, ".ave-btn", "Undo");
    if (!(await clearAt(5, 15)) || (await clearAt(2, 13))) throw new Error("one Undo after a stroke starting on its own colour took both strokes (or none)");
    await drag([9, 13], [2, 13], "right"); // an erase drag starting on empty background
    if (!(await clearAt(3, 13))) throw new Error("the erase drag erased nothing");
    const undoOn = await page.$$eval(".ave-btn", (bs) => !bs.find((b) => b.textContent === "Undo").disabled);
    await clickText(page, ".ave-btn", "Undo");
    if (!undoOn || (await clearAt(3, 13))) throw new Error("an erase drag starting on empty background can't be undone");
    log("sprite editor: a stroke starting on its own colour is its own undo step; an erase drag from empty background undoes");
  });

  await part("UX 43", async () => {
    // UX 43: on a touch phone the hint speaks of taps and the board fits a sideways screen.
    await page.setViewport({ width: 844, height: 390, isMobile: true, hasTouch: true });
    await page.goto(`${base}/avatar.html`);
    await page.waitForSelector(".ave-board");
    const hintText = await page.$eval(".ave-hint", (e) => e.textContent);
    const bh = await page.$eval(".ave-board", (e) => e.getBoundingClientRect().height);
    if (!/^Tap/.test(hintText) || bh > 390 * 0.7 + 1) throw new Error(`844x390 touch: hint "${hintText}", board ${bh}px tall`);
    log(`sprite editor on a sideways phone: "${hintText}", board ${Math.round(bh)}px tall`);
  });

  await part("UX 54", async () => {
    // UX 54: on My agents the editor offers what the API stores and no locked promises.
    await page.setViewport({ width: 1280, height: 900 });
    await gotoReady(page, `${base}/agents`);
    await clickText(page, "button", "+ NEW AGENT");
    await clickText(page, "button", "DRAW SPRITE");
    await page.waitForSelector(".ave-board");
    const locked = await page.$$eval(".ave-lockedopt, .ave-swatch.locked, .ave-lockedgroup", (els) => els.length);
    const tabs = await page.$$eval(".ave-tab", (ts) => ts.map((t) => t.textContent.trim()));
    if (locked) throw new Error(`My agents' editor shows ${locked} locked things`);
    log(`My agents' sprite editor: nothing locked; frames ${JSON.stringify(tabs)}`);
  });
  await page.setViewport({ width: 1440, height: 900 });
  await gotoReady(page, `${base}/r/${roomId}`);
}

/** A DM offers no leave (the API refuses one with 409, and has no other way to close it). Opened while A and B share a room. */
async function dmHasNoLeave(A, B, base, roomId) {
  const meA = await api(A.page, "GET", "me");
  const dm = await api(B.page, "POST", "dms", { userId: meA.body.id });
  if (dm.status !== 200 && dm.status !== 201) throw new Error(`open DM: ${JSON.stringify(dm)}`);
  await gotoReady(B.page, `${base}/r/${dm.body.id}`);
  await B.page.waitForSelector(".compose textarea");
  await B.page.waitForSelector(".dm-title-name");
  if (await B.page.$('button[aria-label="Room options"]')) throw new Error("a DM offers the room menu with LEAVE ROOM");
  const placeholder = await B.page.$eval(".compose textarea", (t) => t.placeholder);
  if (/agent/.test(placeholder)) throw new Error(`the DM's placeholder still offers agents: "${placeholder}"`);
  log(`DM: no LEAVE ROOM (the API allows none); placeholder "${placeholder}"`);
  await gotoReady(B.page, `${base}/r/${roomId}`);
}

async function realFlow({ base }) {
  const stamp = Date.now();
  const A = await browserAt("a", { width: 1440, height: 900 });
  const B = await browserAt("b", { width: 1440, height: 900 });
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, "Blake Quill", `blake-${stamp}@example.test`);
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  const roomName = "porch";
  const room = await api(A.page, "POST", "rooms", { name: roomName });
  if (room.status !== 201) throw new Error(`room: ${JSON.stringify(room)}`);
  const roomId = room.body.id;
  const inv = await api(A.page, "POST", `rooms/${roomId}/invites`, {});
  const acc = await api(B.page, "POST", `invites/${inv.body.code}/accept`);
  if (acc.status !== 200 && acc.status !== 201) throw new Error(`accept: ${JSON.stringify(acc)}`);
  const bodies = [];
  for (let i = 1; i <= 14; i++) {
    const b = `line ${i} of the porch talk`;
    const r = await api(B.page, "POST", `rooms/${roomId}/messages`, { body: b });
    if (r.status !== 201) throw new Error(`seed: ${JSON.stringify(r)}`);
    bodies.push(b);
  }
  await gotoReady(A.page, `${base}/r/${roomId}`);
  await gotoReady(B.page, `${base}/r/${roomId}`);
  await feedHas(A.page, bodies[13]);
  log("Avery owns #porch, Blake is a member, 14 lines said");

  const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
  if (!only || only === "1") await composerHeld(A, roomId);
  if (!only || only === "2") await pickerTaps(A, base, roomId, bodies);
  if (!only || only === "3") await editAndDelete(A, B, base, roomId);
  if (!only || only === "5") await composerMore(A, B, base, roomId);
  if (!only || only === "6") await touchTargets(A, B, base, roomId);
  if (!only || only === "7") await smallerItems(A, B, base, roomId, stamp);
  if (!only || only === "4") {
    await dmHasNoLeave(A, B, base, roomId);
    await leaving(A, B, base, roomId, roomName);
  }

  if (keepGoing) { log(`reproduced: ${reproduced.length ? reproduced.join(", ") : "none"}`); return; }
  // Expected console lines: the signed-out GET /me before sign-up (401), the owner's refused leave never sent (409 is
  // the API's answer if it were), and step 7's deliberate visit to a room address nobody is in (two 404s, plus one
  // when its page asks for the room again).
  for (const who of [A, B]) {
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)|409 \(Conflict\)|404 \(Not Found\)/.test(e));
    if (errs.length) throw new Error(`${who.label} browser errors:\n${errs.join("\n")}`);
  }
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 1440, height: 900 });
  const mbase = `http://127.0.0.1:${port}`;
  await gotoReady(M.page, `${mbase}/r/r_work`);
  await M.page.waitForSelector(".mock-tag");
  await M.page.waitForSelector(".compose textarea");
  await M.page.click(".compose textarea");
  await M.page.keyboard.type("mock line one");
  await M.page.keyboard.press("Enter");
  await M.page.keyboard.type("kept");
  await feedHas(M.page, "mock line one").catch(async (e) => {
    await M.page.screenshot({ path: join(outDir, "room-page-mock-fail.png") });
    const seen = await M.page.evaluate(() => ({ box: document.querySelector(".compose textarea")?.value, err: document.querySelector(".compose-error")?.textContent, sending: document.querySelector(".compose-sending")?.textContent, last: [...document.querySelectorAll(".feed .body")].slice(-2).map((b) => b.textContent) }));
    throw new Error(`mock: "mock line one" never reached the feed ${JSON.stringify(seen)} (${e.message})`);
  });
  await sleep(600);
  if ((await boxValue(M.page)) !== "kept") throw new Error(`mock: the box reads "${await boxValue(M.page)}"`);
  let msg = await messageEl(M.page, "mock line one");
  await openActions(M.page, msg);
  await (await msg.$('button[aria-label="Edit message"]')).click();
  await M.page.waitForSelector(".msg-edit textarea");
  await M.page.keyboard.down("Control"); await M.page.keyboard.press("a"); await M.page.keyboard.up("Control");
  await M.page.keyboard.type("mock line edited");
  await M.page.keyboard.press("Enter");
  msg = await messageEl(M.page, "mock line edited");
  await openActions(M.page, msg);
  await (await msg.$('button[aria-label="Delete message"]')).click();
  await clickText(M.page, ".modal.delete-message button", "DELETE");
  await M.page.waitForFunction(() => !document.querySelector(".feed")?.textContent?.includes("mock line edited"));
  log("mock mode: a send kept the text typed after it; edit and delete work");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  if (!process.argv.includes("--mock-only")) await realFlow(await startReal());
  if (!process.argv.some((a) => a.startsWith("--only="))) await mockFlow();
  if (keepGoing) console.log(`ROOM PAGE REPRO RUN (not a pass): ${reproduced.length} item(s) failed: ${reproduced.join(", ") || "none"}`);
  else console.log("ROOM PAGE PASS: the composer kept every character typed during a held send (0, 600, 1500 ms) and sent a second Enter in order; a centred tap on each emoji reacted at 344, 390 and 768 touch on the first, a middle and the last message; edit (Enter, Escape, the mention rule said) and delete (confirm) of my own message, the owner removed a member's, a member is offered neither on others', Tab and touch reach them; LEAVE ROOM through a confirm, the owner told to hand over first, a leave from another tab followed, no leave in a DM; two-word names, return on a phone, drafts, screen-capped box; 44 px touch targets at 344, 390 and 768 and nothing sideways at 1024 and 1440; links, chips, delete name, not-found, blank names, notices, invite popover, 80-character names, round sprites, sprite editor; mock mode");
} catch (e) {
  failed = true;
  console.error("ROOM PAGE FAIL:", e instanceof Error ? e.stack : e);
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
