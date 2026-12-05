// What: browser check for room delete (PHASE1-SPEC S2 "Room delete", 2026-12-02) against the REAL API, plus mock mode.
// Two people in one room; the owner opens the room's ⚙ menu, DELETE ROOM; a wrong name is refused (the button stays
// disabled, a forced submit is refused, the API itself answers 400); the right name deletes; the second person's open
// tab loses the room WITHOUT a reload; the owner restores it from the profile; both see it again with its messages
// (the second person's tab still never reloaded). The confirm and the profile list are checked at phone width (390 px).
// Repair (2026-12-02, verifier findings): a mention's text is not in the second person's bell while the room is
// deleted (and is again after the restore); with the second person's socket down through a second delete, their tab
// leaves the room once the socket is back; a room named with two spaces is deleted by typing it as shown.
// Why: the spec's "done" for the web half is this check; unit tests cover the rules (live/room-delete.test.ts).
// How: like agents.mjs, it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview`
// take free ephemeral ports it picks (never a protected one), Chrome runs headless on throwaway profiles in temp
// folders, and at the end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/room-delete.mjs      (needs Chrome at CHROME_PATH; builds the web app itself)
// Output (a temp folder; with --mockups, docs/mockups): room-delete-confirm.png, room-delete-phone.png, room-delete-gone.png, room-delete-profile.png,
// room-delete-restored.png. Prints "ROOM DELETE PASS" or "ROOM DELETE FAIL: ...".
// Stale when: the labels change (selectors are button text and aria-labels), or the room routes move.
// SPACES-SPEC S1 (2026-12-03): mock mode reaches the profile through the spine's me menu (lib/me-menu.mjs).
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { meMenuItem } from "./lib/me-menu.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-room-delete-shots-")); // --mockups: refresh the committed copies
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[room-delete ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-roomdel-${label}-`)); temps.push(d); return d; };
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

async function waitFor(url, ms = 180_000) { // 180 s: a loaded machine took over 60 s to start the API (2026-12-02)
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
  // Repair (2026-12-02): a switch to take this page's websocket down without a reload. window.__wsDown() closes every
  // socket the page opened and makes new ones dial ws://127.0.0.1:9 (the discard port: nothing of ours listens there,
  // nothing is bound, the dial just fails) until window.__wsUp().
  await page.evaluateOnNewDocument(() => {
    const Real = window.WebSocket;
    const all = [];
    let down = false;
    window.WebSocket = class extends Real {
      constructor(url, protocols) { super(down ? "ws://127.0.0.1:9/blocked" : url, protocols); all.push(this); }
    };
    window.__wsDown = () => { down = true; for (const s of all) if (s.readyState <= 1) s.close(); };
    window.__wsUp = () => { down = false; };
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t || el.textContent?.includes(t)),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, name, email) {
  await loadScreenGone(page); // a cold load of /signup shows the load screen until the session check answers
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "room-delete-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page); // off /signup, then the load screen gone (its clicks would land on the picture)
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** The box of `sel` lies wholly inside the viewport. */
async function onScreen(page, sel, what) {
  const r = await page.$eval(sel, (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: innerWidth, h: innerHeight }; });
  if (r.l < 0 || r.t < 0 || r.r > r.w + 0.5 || r.b > r.h + 0.5) throw new Error(`${what}: [${r.l},${r.t},${r.r},${r.b}] outside ${r.w}x${r.h}`);
}

const roomNames = (page) => page.$$eval(".roomlist .roomlink .roomname", (els) => els.map((e) => e.textContent));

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

async function realFlow({ base }) {
  const stamp = Date.now();
  const roomName = `test room ${String(stamp).slice(-4)}`;
  const A = await browserAt("owner", { width: 1280, height: 900 });
  const B = await browserAt("member", { width: 1280, height: 900 });

  // Owner signs up, makes the room, says something.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  await clickText(A.page, "button", "+ NEW ROOM");
  await A.page.type('input[aria-label="Room name"]', roomName);
  await clickText(A.page, "button", "CREATE");
  await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  const roomId = A.page.url().split("/r/")[1];
  const box = `textarea[aria-label="Message #${roomName}"]`;
  await A.page.waitForSelector(box);
  await A.page.type(box, "first words in the test room");
  await A.page.keyboard.press("Enter");
  await A.page.waitForFunction(() => document.querySelector(".feed")?.textContent?.includes("first words in the test room"));
  const code = await A.page.evaluate(async (r) => {
    const res = await fetch(`/api/v1/rooms/${r}/invites`, { method: "POST", headers: { "content-type": "application/json", "x-commons": "1" }, body: "{}" });
    return (await res.json()).code;
  }, roomId);
  log(`Avery made #${roomName} (${roomId}) and posted; invite ${code}`);

  // The second person joins through the invite page and answers.
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  await B.page.waitForSelector(".roomlist");
  // A room of Blake's own, so a tab that leaves the deleted room lands in a room view (the bell lives in its header).
  const own = await B.page.evaluate(async () => (await fetch("/api/v1/rooms", {
    method: "POST", headers: { "content-type": "application/json", "x-commons": "1" }, body: JSON.stringify({ name: "blake corner", visibility: "private" }),
  })).status);
  if (own !== 201) throw new Error(`Blake's own room: ${own}`);
  await gotoReady(B.page, `${base}/invite/${code}`);
  await clickText(B.page, "button", "JOIN ROOM");
  await B.page.waitForFunction((r) => location.pathname === `/r/${r}`, { timeout: T }, roomId);
  await B.page.waitForFunction(() => document.querySelector(".feed")?.textContent?.includes("first words in the test room"));
  await B.page.type(box, "blake was here");
  await B.page.keyboard.press("Enter");
  await A.page.waitForFunction(() => document.querySelector(".feed")?.textContent?.includes("blake was here"), { timeout: T });
  // From here on Blake's tab must never reload: a marker on window would vanish with a reload.
  await B.page.evaluate(() => { window.__noReload = "still the same page"; });
  const bMenu = await B.page.$('button[aria-label="Room settings"]');
  if (bMenu) throw new Error("a member (not the owner) sees the room's ⚙ menu");
  log("Blake joined through the invite page and posted; Blake (a member) has no ⚙ menu");

  // Repair (2026-12-02, critical): a mention's text must not outlive the room in Blake's bell. Posted through the API
  // (the composer's @ picker isn't what this checks); Blake's bell has it while the room exists.
  const SECRET = "the door code is PLATYPUS77";
  const posted = await A.page.evaluate(async (r, body) => {
    const res = await fetch(`/api/v1/rooms/${r}/messages`, { method: "POST", headers: { "content-type": "application/json", "x-commons": "1" }, body: JSON.stringify({ body }) });
    return res.status;
  }, roomId, `@Blake ${SECRET}`);
  if (posted !== 201) throw new Error(`mention post: ${posted}`);
  const bellText = (page) => page.evaluate(async () => (await fetch("/api/v1/notifications")).text());
  if (!(await bellText(B.page)).includes(SECRET)) throw new Error("Blake's notifications lack the mention while the room exists");
  log("Avery mentioned Blake; Blake's GET /notifications carries the excerpt while the room exists");

  // Owner: ⚙ -> DELETE ROOM… -> the confirm says what happens.
  await A.page.click('button[aria-label="Room settings"]');
  await clickText(A.page, '.roommenu-pop button', "DELETE ROOM");
  await A.page.waitForSelector('form.delete-room[role="dialog"]');
  const says = await A.page.$eval("form.delete-room p", (e) => e.textContent);
  if (!says.includes(`Everyone in #${roomName} loses the room now`) || !says.includes("restore it from your profile for 30 days")) throw new Error(`the confirm says: ${says}`);
  // A wrong name: the button stays disabled, a forced submit is refused, and the room is still there.
  const confirmInput = 'input[aria-label="Room name to confirm"]';
  await A.page.type(confirmInput, roomName.toUpperCase());
  const goOff = await A.page.$eval(".delete-room-go", (b) => b.disabled);
  if (!goOff) throw new Error("DELETE ROOM is enabled with the wrong name typed");
  await A.page.$eval("form.delete-room", (f) => f.requestSubmit());
  await A.page.waitForFunction(() => document.querySelector("form.delete-room .form-error")?.textContent?.includes("Type the room's name exactly"), { timeout: T });
  const api400 = await A.page.evaluate(async (r) => {
    const res = await fetch(`/api/v1/rooms/${r}`, { method: "DELETE", headers: { "content-type": "application/json", "x-commons": "1" }, body: JSON.stringify({ confirmName: "not the name" }) });
    return { status: res.status, body: await res.json() };
  }, roomId);
  if (api400.status !== 400 || api400.body.error !== "Type the room's name to delete it") throw new Error(`API with a wrong name: ${JSON.stringify(api400)}`);
  const stillThere = await B.page.evaluate(async (r) => (await fetch(`/api/v1/rooms/${r}`)).status, roomId);
  if (stillThere !== 200) throw new Error(`room after a refused delete: ${stillThere}`);
  log(`wrong name "${roomName.toUpperCase()}": DELETE ROOM disabled, forced submit refused on the page, API 400 "${api400.body.error}", room still 200`);

  // Phone width: the confirm fits.
  await A.page.setViewport({ width: 390, height: 844 });
  await sleep(300);
  await noSidewaysScroll(A.page, "room with the delete confirm open, 390");
  await onScreen(A.page, "form.delete-room", "delete confirm, 390");
  await A.page.screenshot({ path: join(outDir, "room-delete-phone.png") });
  await A.page.setViewport({ width: 1280, height: 900 });
  await sleep(200);
  log("phone width (390): the confirm is wholly on screen, no sideways scroll; room-delete-phone.png");

  // The right name.
  await A.page.$eval(confirmInput, (el) => { el.focus(); el.select(); });
  await A.page.keyboard.press("Backspace");
  await A.page.type(confirmInput, roomName);
  await A.page.waitForFunction(() => !document.querySelector(".delete-room-go")?.disabled);
  await A.page.screenshot({ path: join(outDir, "room-delete-confirm.png") });
  await clickText(A.page, "form.delete-room button", "DELETE ROOM");
  await A.page.waitForFunction((r) => !location.pathname.includes(r), { timeout: T }, roomId);
  await A.page.waitForFunction(() => document.querySelector(".room-notice")?.textContent?.includes("You deleted #"), { timeout: T });
  if ((await roomNames(A.page)).includes(roomName)) throw new Error("the owner's list still has the room");
  log(`deleted: Avery left the room (now ${new URL(A.page.url()).pathname}) with "${await A.page.$eval(".room-notice span", (e) => e.textContent)}"`);

  // Blake's open tab loses the room with no reload.
  await B.page.waitForFunction((n) => ![...document.querySelectorAll(".roomlist .roomlink .roomname")].some((e) => e.textContent === n), { timeout: T }, roomName);
  await B.page.waitForFunction((r) => !location.pathname.includes(r), { timeout: T }, roomId);
  await B.page.waitForFunction(() => document.querySelector(".room-notice")?.textContent?.includes("was deleted"), { timeout: T });
  const marker1 = await B.page.evaluate(() => window.__noReload);
  if (marker1 !== "still the same page") throw new Error("Blake's tab reloaded");
  if (await B.page.$(".roomview")) {
    const head = await B.page.$eval(".roomview", (e) => e.getAttribute("aria-label"));
    if (head === `#${roomName}`) throw new Error("Blake still shows the deleted room");
  }
  const bGet = await B.page.evaluate(async (r) => (await fetch(`/api/v1/rooms/${r}`)).status, roomId);
  if (bGet !== 404) throw new Error(`Blake GET /rooms/:id after the delete: ${bGet}`);
  const bellGone = await bellText(B.page);
  if (bellGone.includes("PLATYPUS77") || bellGone.includes(roomId)) throw new Error(`Blake's bell after the delete: ${bellGone}`);
  await B.page.click(".nbell-btn");
  await B.page.waitForSelector(".nbell-panel");
  await sleep(500);
  const panel = await B.page.$eval(".nbell-panel", (e) => e.innerText);
  if (panel.includes("PLATYPUS77")) throw new Error(`the deleted room's text shows in Blake's bell: ${panel}`);
  await B.page.click('button[aria-label="Close notifications"]');
  log(`Blake's bell after the delete: no PLATYPUS77 in GET /notifications or the open bell ("${panel.replace(/\s+/g, " ").trim().slice(0, 120)}")`);
  await B.page.screenshot({ path: join(outDir, "room-delete-gone.png") });
  log(`Blake's open tab (no reload): the room left the list, the page left it ("${await B.page.$eval(".room-notice span", (e) => e.textContent)}"); GET /rooms/:id -> 404; room-delete-gone.png`);

  // Owner restores from the profile.
  await clickText(A.page, ".room-notice a", "PROFILE");
  await A.page.waitForFunction(() => location.pathname === "/profile");
  await A.page.waitForSelector('section[aria-label="Deleted rooms"] li.deleted-room');
  const row = await A.page.$eval('section[aria-label="Deleted rooms"] li.deleted-room', (e) => e.textContent);
  if (!row.includes(`#${roomName}`) || !row.includes("GONE FOR GOOD") || !row.includes("2 members")) throw new Error(`deleted list row: ${row}`);
  await A.page.screenshot({ path: join(outDir, "room-delete-profile.png"), fullPage: true });
  await A.page.setViewport({ width: 390, height: 844 });
  await sleep(300);
  await noSidewaysScroll(A.page, "/profile with a deleted room, 390");
  await A.page.setViewport({ width: 1280, height: 900 });
  log(`profile: "${row.replace(/\s+/g, " ").trim()}"; fits at 390; room-delete-profile.png`);
  await clickText(A.page, "li.deleted-room button", "RESTORE");
  await A.page.waitForFunction(() => document.querySelector('section[aria-label="Deleted rooms"] [role="status"]')?.textContent?.includes("is back for everyone"), { timeout: T });
  await clickText(A.page, 'section[aria-label="Deleted rooms"] a', "OPEN");
  await A.page.waitForFunction((r) => location.pathname === `/r/${r}`, { timeout: T }, roomId);
  await A.page.waitForFunction(() => {
    const t = document.querySelector(".feed")?.textContent ?? "";
    return t.includes("first words in the test room") && t.includes("blake was here");
  }, { timeout: T });
  log("restored from the profile; OPEN shows the room with both messages for Avery");

  // Blake's tab (still no reload) gets the room back in its list, and it opens with its messages.
  await B.page.waitForFunction((n) => [...document.querySelectorAll(".roomlist .roomlink .roomname")].some((e) => e.textContent === n), { timeout: T }, roomName);
  const marker2 = await B.page.evaluate(() => window.__noReload);
  if (marker2 !== "still the same page") throw new Error("Blake's tab reloaded before the room came back");
  await clickText(B.page, ".roomlist .roomlink", roomName);
  await B.page.waitForFunction(() => {
    const t = document.querySelector(".feed")?.textContent ?? "";
    return t.includes("first words in the test room") && t.includes("blake was here");
  }, { timeout: T });
  // And it is live again for Blake: Avery's next message arrives without a reload.
  await A.page.type(box, "welcome back");
  await A.page.keyboard.press("Enter");
  await B.page.waitForFunction(() => document.querySelector(".feed")?.textContent?.includes("welcome back"), { timeout: T });
  const marker3 = await B.page.evaluate(() => window.__noReload);
  if (marker3 !== "still the same page") throw new Error("Blake's tab reloaded");
  await B.page.screenshot({ path: join(outDir, "room-delete-restored.png") });
  log("Blake's tab (never reloaded): the room came back in the list, opens with both messages, and Avery's next message arrives live; room-delete-restored.png");
  if (!(await bellText(B.page)).includes(SECRET)) throw new Error("the mention's text didn't come back with the restore");
  log("after the restore Blake's GET /notifications carries the mention's text again");

  // Repair (2026-12-02): Blake's socket is down while Avery deletes the room again, so Blake never hears room.deleted.
  // When the socket comes back the list is re-read; the open room is not in it, so the tab leaves it (no reload).
  await B.page.evaluate(() => window.__wsDown());
  await sleep(300);
  const again = await A.page.evaluate(async (r, n) => (await fetch(`/api/v1/rooms/${r}`, {
    method: "DELETE", headers: { "content-type": "application/json", "x-commons": "1" }, body: JSON.stringify({ confirmName: n }),
  })).status, roomId, roomName);
  if (again !== 204) throw new Error(`second delete: ${again}`);
  await sleep(1500);
  if (!B.page.url().includes(roomId)) throw new Error("Blake left the room while the socket was down (the check needs it to have missed room.deleted)");
  await B.page.evaluate(() => window.__wsUp());
  await B.page.waitForFunction((r) => !location.pathname.includes(r), { timeout: T }, roomId);
  await B.page.waitForFunction(() => document.querySelector(".room-notice")?.textContent?.includes("is gone"), { timeout: T });
  if ((await roomNames(B.page)).includes(roomName)) throw new Error("Blake's list still has the room after the reconnect");
  if (await B.page.$(`textarea[aria-label="Message #${roomName}"]`)) throw new Error("Blake still has the dead room's composer");
  if ((await B.page.evaluate(() => window.__noReload)) !== "still the same page") throw new Error("Blake's tab reloaded");
  log(`Blake's socket was down through the delete: after it came back the tab left the room (no reload), "${await B.page.$eval(".room-notice span", (e) => e.textContent)}"`);

  // Repair (2026-12-02, testers): the deleted room's invite link (410) says what to do next, not only that it expired.
  // (Blake's tab is done with its no-reload checks, so it may go to the link now.)
  await gotoReady(B.page, `${base}/invite/${code}`);
  await B.page.waitForSelector(".form-error .refusal-next");
  const inviteSays = await B.page.$eval(".form-error", (e) => ({ all: e.textContent, next: e.querySelector(".refusal-next")?.textContent ?? "" }));
  const inviteNext = "Ask the person who sent it for a new link: anyone in the room but a guest can make one with + INVITE in the room's header.";
  if (inviteSays.all !== `That invite has expired or been used up.${inviteNext}` || inviteSays.next !== inviteNext) throw new Error(`the deleted room's invite page says "${inviteSays.all}"`);
  log(`the deleted room's invite link: "That invite has expired or been used up." then "${inviteNext}"`);

  // Repair (2026-12-02): a name with two spaces in a row is deleted by typing it as the page shows it (one space).
  const spaced = `two  spaces ${String(stamp).slice(-4)}`;
  const shown = spaced.replace(/\s+/g, " ");
  await clickText(A.page, "button", "+ NEW ROOM");
  await A.page.type('input[aria-label="Room name"]', spaced);
  await clickText(A.page, "button", "CREATE");
  await A.page.waitForFunction((r) => /\/r\/[0-9a-f-]{36}$/.test(location.pathname) && !location.pathname.includes(r), { timeout: T }, roomId);
  const spacedId = A.page.url().split("/r/")[1];
  const stored = await A.page.evaluate(async (r) => (await (await fetch(`/api/v1/rooms/${r}`)).json()).name, spacedId);
  if (stored !== spaced) throw new Error(`the room was stored as ${JSON.stringify(stored)}, not with its two spaces: this step checks nothing`);
  await A.page.click('button[aria-label="Room settings"]');
  await clickText(A.page, ".roommenu-pop button", "DELETE ROOM");
  await A.page.waitForSelector('form.delete-room[role="dialog"]');
  await A.page.type(confirmInput, "two spaces");
  await A.page.waitForSelector(".delete-room-hint");
  const hint = await A.page.$eval(".delete-room-hint", (e) => e.textContent);
  await A.page.type(confirmInput, shown.slice("two spaces".length));
  await A.page.waitForFunction(() => !document.querySelector(".delete-room-go")?.disabled, { timeout: T });
  if (await A.page.$(".delete-room-hint")) throw new Error("the 'doesn't match' hint is still there with the name typed");
  await clickText(A.page, "form.delete-room button", "DELETE ROOM");
  await A.page.waitForFunction((r) => !location.pathname.includes(r), { timeout: T }, spacedId);
  const spacedGet = await A.page.evaluate(async (r) => (await fetch(`/api/v1/rooms/${r}`)).status, spacedId);
  if (spacedGet !== 404) throw new Error(`the two-space room after its delete: ${spacedGet}`);
  log(`"${spaced}" (stored with two spaces) deleted by typing "${shown}"; while partly typed the confirm said "${hint}"`);

  for (const who of [A, B]) {
    // Expected console lines: the signed-out GET /me before sign-up (401), the deliberate wrong-name DELETE (400), and
    // reads of the deleted room still in flight when it went (404), and the dials to the blocked port while Blake's
    // socket was taken down on purpose, and the deleted room's invite link (410). Anything else fails the check.
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)|404 \(Not Found\)|400 \(Bad Request\)|410 \(Gone\)|127\.0\.0\.1:9\/blocked/.test(e));
    if (errs.length) throw new Error(`${who.label} browser errors:\n${errs.join("\n")}`);
  }
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 1280, height: 900 });
  const mbase = `http://127.0.0.1:${port}`;
  await gotoReady(M.page, `${mbase}/r/r_sage`);
  await M.page.waitForSelector(".mock-tag");
  await M.page.waitForSelector('button[aria-label="Room settings"]');
  await M.page.click('button[aria-label="Room settings"]');
  await clickText(M.page, ".roommenu-pop button", "DELETE ROOM");
  await M.page.type('input[aria-label="Room name to confirm"]', "planter-sage");
  await clickText(M.page, "form.delete-room button", "DELETE ROOM");
  await M.page.waitForFunction(() => document.querySelector(".room-notice")?.textContent?.includes("You deleted #planter-sage"), { timeout: T });
  if ((await roomNames(M.page)).includes("planter-sage")) throw new Error("mock: the room is still listed");
  await meMenuItem(M.page, "profile");
  await M.page.waitForSelector("li.deleted-room");
  await clickText(M.page, "li.deleted-room button", "RESTORE");
  await M.page.waitForFunction(() => document.body.textContent.includes("is back for everyone"), { timeout: T });
  await clickText(M.page, 'section[aria-label="Deleted rooms"] a', "OPEN");
  await M.page.waitForFunction(() => document.querySelector(".feed")?.textContent?.includes("Soil at 41%"), { timeout: T });
  // A room I don't own has no ⚙ menu.
  await clickText(M.page, ".roomlist .roomlink", "workroom");
  await M.page.waitForFunction(() => document.querySelector(".roomview")?.getAttribute("aria-label") === "#workroom", { timeout: T });
  if (await M.page.$('button[aria-label="Room settings"]')) throw new Error("mock: a room I don't own shows the ⚙ menu");
  log("mock mode: #planter-sage deleted from the ⚙ menu, listed on the profile, restored with its messages; #workroom (not mine) has no menu");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  await realFlow(await startReal());
  await mockFlow();
  console.log("ROOM DELETE PASS: wrong name refused (page and API), delete, the other person's open tab loses the room without a reload, restore from the profile, both see it again with its messages, phone width, mock mode");
} catch (e) {
  failed = true;
  console.error("ROOM DELETE FAIL:", e instanceof Error ? e.stack : e);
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
