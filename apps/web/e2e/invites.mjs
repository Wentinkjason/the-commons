// What: browser check for PHASE3-SPEC M1's invite half (2026-12-05; the owner's decision 5 of 2026-12-04, PLAN.md TG 37223:
// "Invite links: a list with REVOKE; new links last 7 days and 25 uses"; web components/InviteButton.tsx and
// RoomInvites.tsx, API apps/api/src/rooms/invites.ts), against the REAL API:
//   1. The owner (1440) presses + INVITE: the popover says "A new link lasts 7 days, 25 uses." and MAKE LINK before any
//      code exists (the API lists none); MAKE LINK makes one, and the API holds it with 25 uses and a 7 day end.
//   2. A second person on a 390 px touch phone opens the link and joins with ▶ JOIN ROOM.
//   3. The owner opens ⚙ > INVITES…: the row reads ACTIVE, 1 of 25 uses, made by you; REVOKE asks once, naming the code;
//      REVOKE then makes the row REVOKED, "Revoked by you". The person already in stays in.
//   4. A third person opens the link: the invite page says "That invite has expired or been used up." with no JOIN ROOM,
//      and an accept through the API is 410 in the same words.
//   5. The member on the phone: + INVITE says the defaults there too; ⋯ > INVITES… lists only their own link, with its
//      REVOKE 40 px or taller, nothing sideways; they revoke it. The owner at 390 sees both rows, the member's "Revoked by".
//   Beta checklist item 7 (2026-12-23), in steps 2 and 4: while the join page is open, no API request it sends carries a
//   Referer (the page's address holds the code: InvitePage's useNoReferrer), and its document says no-referrer.
// Why: the decision is the owner's, and the flow is his: see the defaults, send a link, see it used, stop it.
// How: like start-here.mjs it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview`
// take free ephemeral ports it picks (never a protected one), Chrome runs headless on throwaway profiles in temp
// folders (lib/chrome.mjs chromePath()), and at the end it stops only the processes it started, by pid, and removes its
// temp folders.
// Run:   node apps/web/e2e/invites.mjs          (needs Chrome; builds the web app itself)
// Output: screenshots in a temp folder (printed); with --mockups, docs/mockups/invites-*.png. Prints "INVITES PASS" or
// "INVITES FAIL: ...".
// Stale when: the labels change (selectors are aria-labels, classes and button text), or the invite routes move.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs"; // Chrome on any OS (CHROME_PATH first), as every check since M29
import { gotoReady, loadScreenGone, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-invites-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 3517, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const DEFAULTS = "A new link lasts 7 days, 25 uses.";
const GONE = "That invite has expired or been used up.";
const DAY = 86_400_000;

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[invites ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-invites-${label}-`)); temps.push(d); return d; };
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
  // Every 401, by method and path: the only one expected is the signed-out GET /me at boot, before sign-up.
  const unauthorized = [];
  page.on("response", (r) => { if (r.status() === 401) unauthorized.push(`${r.request().method()} ${new URL(r.url()).pathname}`); });
  // Every request with its Referer header (checklist item 7): the join page's must carry none.
  const sent = [];
  page.on("request", (r) => sent.push({ method: r.method(), path: new URL(r.url()).pathname, referer: r.headers().referer ?? null }));
  return { label, browser, page, errors, unauthorized, sent };
}

/**
 * Checklist item 7: the join page's API requests from index `from` on carry no Referer, and the document says
 * no-referrer. Returns how many it looked at (at least the preview's GET /api/v1/invites/<code>).
 */
async function noReferrer(P, from, what) {
  const policy = await P.page.evaluate(() => [...document.querySelectorAll('meta[name="referrer"]')].map((m) => m.content));
  if (!policy.includes("no-referrer")) throw new Error(`${what}: the join page's referrer policy is ${JSON.stringify(policy)}`);
  const api = P.sent.slice(from).filter((r) => r.path.startsWith("/api/"));
  if (!api.some((r) => r.path.startsWith("/api/v1/invites/"))) throw new Error(`${what}: no preview request was seen`);
  // The code is in the join page's path (/invite/<code>), so a leak from it always names that path. A request the page
  // before sent can be logged after `from` (12/23: GET /notifications <- "/", once in two runs); it holds no code.
  const leaked = api.filter((r) => r.referer && new URL(r.referer).pathname !== "/");
  if (leaked.length) throw new Error(`${what}: requests carried a Referer: ${leaked.map((r) => `${r.method} ${r.path} <- ${r.referer}`).join("; ")}`);
  return api.length;
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => (el.textContent?.trim() === t || el.textContent?.includes(t)) && !el.disabled && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, base, name, email) {
  await gotoReady(page, `${base}/signup`);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "invites-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every element `sel` matches is wholly on screen (nothing cut off by the viewport). */
async function onScreen(page, sel, what) {
  const off = await page.$$eval(sel, (els) => els.filter((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1);
  }).map((e) => e.textContent?.trim().slice(0, 40)));
  if (off.length) throw new Error(`${what}: off screen: ${JSON.stringify(off)}`);
}

/** Every button `sel` matches is at least `min` px tall. */
async function tall(page, sel, min, what) {
  const short = await page.$$eval(sel, (els, m) => els.filter((e) => e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().height < m)
    .map((e) => `${e.textContent?.trim()} ${Math.round(e.getBoundingClientRect().height)}px`), min);
  if (short.length) throw new Error(`${what}: under ${min} px: ${short.join(", ")}`);
}

const textOf = (page, sel) => page.$eval(sel, (el) => el.textContent ?? "").catch(() => null);
const hasEl = (page, sel) => page.$(sel).then((h) => !!h);
const rowSel = (code) => `li.invite-row[data-code="${code}"]`;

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

/** The room page is drawn: its header, its feed and its composer. */
async function roomReady(page, roomId) {
  await page.waitForFunction((id) => location.pathname === `/r/${id}` && !!document.querySelector(".roomview .roomhead") && !!document.querySelector(".compose textarea"), { timeout: T }, roomId);
}

/** + INVITE: the defaults line and MAKE LINK, before any code; then MAKE LINK; returns the link. */
async function makeLink(page, roomId, shot, tap = false) {
  const before = await api(page, "GET", `rooms/${roomId}/invites`);
  if (before.status !== 200) throw new Error(`list before: ${before.status} ${JSON.stringify(before.body)}`);
  if (tap) await page.tap('button[aria-label="Invite people"]'); else await page.click('button[aria-label="Invite people"]');
  await page.waitForSelector(".invite-pop .invite-defaults");
  const said = await textOf(page, ".invite-pop .invite-defaults");
  if (said !== DEFAULTS) throw new Error(`the popover says ${JSON.stringify(said)} before the link, not ${JSON.stringify(DEFAULTS)}`);
  if (await hasEl(page, ".invite-pop .invite-link")) throw new Error("a link was shown before MAKE LINK");
  const still = await api(page, "GET", `rooms/${roomId}/invites`);
  if (still.body.length !== before.body.length) throw new Error("opening + INVITE made a code before MAKE LINK");
  await onScreen(page, ".invite-pop, .invite-pop button, .invite-pop .invite-defaults", "the popover before MAKE LINK");
  await page.screenshot({ path: join(outDir, shot) });
  if (tap) await page.tap(".invite-pop .invite-make"); else await page.click(".invite-pop .invite-make");
  await page.waitForSelector(".invite-pop .invite-link");
  const link = await page.$eval(".invite-link", (el) => el.value);
  const made = await textOf(page, ".invite-pop .invite-made");
  if (!/^This link: 25 uses, until /.test(made ?? "")) throw new Error(`the made line reads ${JSON.stringify(made)}`);
  await page.click('.invite-pop button[aria-label="Close"]');
  return link;
}

async function openInvites(page, menuLabel) {
  await page.click(`button[aria-label="${menuLabel}"]`);
  await clickText(page, ".roommenu-pop button", "INVITES");
  await page.waitForSelector(".room-invites");
  await page.waitForFunction(() => !!document.querySelector(".room-invites .invite-list, .room-invites .invite-empty"), { timeout: T });
}

async function realFlow({ base }) {
  const stamp = Date.now();
  // 1. The owner at 1440: the defaults before the code, then the code with them.
  const A = await browserAt("owner", { width: 1440, height: 900 });
  await signup(A.page, base, "Avery Owner", `avery-${stamp}@example.com`);
  const made = await api(A.page, "POST", "rooms", { name: "porch-crew" });
  if (made.status !== 201) throw new Error(`create room: ${made.status}`);
  const roomId = made.body.id;
  await gotoReady(A.page, `${base}/r/${roomId}`);
  await roomReady(A.page, roomId);
  const link = await makeLink(A.page, roomId, "invites-defaults-1440.png");
  const code = link.split("/invite/")[1];
  const listed = await api(A.page, "GET", `rooms/${roomId}/invites`);
  const row = listed.body.find((i) => i.code === code);
  if (!row || row.maxUses !== 25 || row.status !== "active") throw new Error(`the API holds ${JSON.stringify(row)}`);
  const days = (Date.parse(row.expiresAt) - Date.parse(row.createdAt)) / DAY;
  if (Math.abs(days - 7) > 0.001) throw new Error(`the code lasts ${days} days, not 7`);
  log(`owner 1440: + INVITE said "${DEFAULTS}" before the code; MAKE LINK made ${code} (25 uses, 7 days)`);

  // 2. A second person joins with it on a 390 px touch phone.
  const B = await browserAt("phone", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await signup(B.page, base, "Blake Member", `blake-${stamp}@example.com`);
  const bFrom = B.sent.length;
  await gotoReady(B.page, link.replace(/^https?:\/\/[^/]+/, base));
  await B.page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent?.includes("JOIN ROOM")), { timeout: T });
  const bLooked = await noReferrer(B, bFrom, "phone 390");
  await B.page.screenshot({ path: join(outDir, "invites-join-390.png") });
  await clickText(B.page, "button", "JOIN ROOM");
  await roomReady(B.page, roomId);
  const bLeft = await B.page.evaluate(() => document.querySelectorAll('meta[name="referrer"]').length);
  if (bLeft !== 0) throw new Error(`the room page still carries ${bLeft} no-referrer tag(s) after the join page closed`);
  log(`phone 390: ${bLooked} API requests from the join page, none with a Referer; joined with the link; the tag left with the page`);

  // 3. The owner's ⚙ > INVITES…: the row, then REVOKE with its confirm.
  await openInvites(A.page, "Room settings");
  await A.page.waitForSelector(rowSel(code));
  const rowText = await textOf(A.page, rowSel(code));
  for (const want of ["ACTIVE", "1 of 25 uses", "Made by you", "Ends "]) {
    if (!rowText?.includes(want)) throw new Error(`owner's row lacks ${JSON.stringify(want)}: ${JSON.stringify(rowText)}`);
  }
  await A.page.screenshot({ path: join(outDir, "invites-list-1440.png") });
  await A.page.click(`${rowSel(code)} button.invite-revoke`);
  await A.page.waitForSelector(`${rowSel(code)} .invite-confirm`);
  const ask = await textOf(A.page, `${rowSel(code)} .invite-confirm p`);
  if (!ask?.includes(`code ${code}?`)) throw new Error(`the confirm doesn't name the code: ${JSON.stringify(ask)}`);
  await A.page.screenshot({ path: join(outDir, "invites-confirm-1440.png") });
  if ((await api(A.page, "GET", `invites/${code}`)).body.valid !== true) throw new Error("the code stopped before the confirm");
  await A.page.click(`${rowSel(code)} button.invite-revoke-go`);
  await A.page.waitForFunction((sel) => document.querySelector(`${sel} .invite-status`)?.textContent === "REVOKED", { timeout: T }, rowSel(code));
  const after = await textOf(A.page, rowSel(code));
  if (!after?.includes("Revoked by you")) throw new Error(`the revoked row reads ${JSON.stringify(after)}`);
  if (await hasEl(A.page, `${rowSel(code)} button.invite-revoke`)) throw new Error("REVOKE still offered on a revoked row");
  await A.page.screenshot({ path: join(outDir, "invites-revoked-1440.png") });
  await clickText(A.page, ".room-invites button", "CLOSE");
  if ((await api(B.page, "GET", `rooms/${roomId}`)).status !== 200) throw new Error("the member already in lost the room");
  log("owner 1440: ⚙ > INVITES… row ACTIVE, 1 of 25 uses; REVOKE asked once naming the code; REVOKED, Revoked by you");

  // 4. A third person is refused, in the expired words.
  const C = await browserAt("late", { width: 1440, height: 900 });
  await signup(C.page, base, "Casey Late", `casey-${stamp}@example.com`);
  const cFrom = C.sent.length;
  await gotoReady(C.page, link.replace(/^https?:\/\/[^/]+/, base));
  await C.page.waitForFunction((g) => document.querySelector(".box .form-error")?.textContent?.includes(g), { timeout: T }, GONE);
  log(`third person 1440: ${await noReferrer(C, cFrom, "late 1440")} API requests from the join page, none with a Referer`);
  if (await C.page.evaluate(() => [...document.querySelectorAll("button")].some((b) => b.textContent?.includes("JOIN ROOM")))) {
    throw new Error("the invite page offers JOIN ROOM on a revoked code");
  }
  await C.page.screenshot({ path: join(outDir, "invites-refused-1440.png") });
  const refused = await api(C.page, "POST", `invites/${code}/accept`);
  if (refused.status !== 410 || refused.body?.error !== GONE.replace(/\.$/, "")) throw new Error(`accept: ${refused.status} ${JSON.stringify(refused.body)}`);
  log(`third person: the invite page says "${GONE}" with no JOIN ROOM; accept is 410 in the same words`);

  // 5. The member on the phone: their own link, their own list, their own REVOKE.
  const mine = await makeLink(B.page, roomId, "invites-defaults-390.png", true);
  const myCode = mine.split("/invite/")[1];
  await openInvites(B.page, "Room options");
  const codes = await B.page.$$eval("li.invite-row", (els) => els.map((e) => e.getAttribute("data-code")));
  if (codes.length !== 1 || codes[0] !== myCode) throw new Error(`the member's list holds ${JSON.stringify(codes)}, not only ${myCode}`);
  await noSidewaysScroll(B.page, "member's INVITES at 390");
  await onScreen(B.page, ".room-invites button", "member's INVITES buttons at 390");
  await tall(B.page, ".room-invites button", 40, "member's INVITES at 390");
  await B.page.screenshot({ path: join(outDir, "invites-list-390.png") });
  await B.page.tap(`${rowSel(myCode)} button.invite-revoke`);
  await B.page.waitForSelector(`${rowSel(myCode)} .invite-confirm`);
  await tall(B.page, `${rowSel(myCode)} .invite-confirm button`, 40, "the confirm at 390");
  await noSidewaysScroll(B.page, "the confirm at 390");
  await B.page.screenshot({ path: join(outDir, "invites-confirm-390.png") });
  await B.page.tap(`${rowSel(myCode)} button.invite-revoke-go`);
  await B.page.waitForFunction((sel) => document.querySelector(`${sel} .invite-status`)?.textContent === "REVOKED", { timeout: T }, rowSel(myCode));
  if ((await textOf(B.page, rowSel(myCode)))?.includes("Revoked by")) throw new Error("a member reads who revoked (the owner and mods only)");
  log("member 390: + INVITE said the defaults; ⋯ > INVITES… lists only their link; REVOKE (40 px+) asked, then REVOKED");

  // The owner at 390: both rows, the member's revoked "by Blake".
  await A.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await reloadReady(A.page);
  await roomReady(A.page, roomId);
  await openInvites(A.page, "Room settings");
  await A.page.waitForSelector(rowSel(myCode));
  const theirs = await textOf(A.page, rowSel(myCode));
  if (!theirs?.includes("Made by Blake Member") || !theirs.includes("Revoked by Blake Member")) throw new Error(`owner's view of the member's row: ${JSON.stringify(theirs)}`);
  const order = await A.page.$$eval("li.invite-row", (els) => els.map((e) => e.getAttribute("data-code")));
  if (order[0] !== myCode || order[1] !== code) throw new Error(`newest first: ${JSON.stringify(order)}`);
  await noSidewaysScroll(A.page, "owner's INVITES at 390");
  await A.page.screenshot({ path: join(outDir, "invites-owner-390.png") });
  log("owner 390: both rows, newest first; the member's reads Made by and Revoked by Blake Member; nothing sideways");

  // Expected console lines: the signed-out GET /me before sign-up, which the browser logs as a failed load (401), as
  // start-here.mjs allows; and the third person's page reading the revoked code (preview is 200 valid:false, no error).
  // The API's 410 for the accept above came through fetch in page.evaluate: Chrome logs it as a failed load too.
  for (const P of [A, B, C]) {
    const stray401 = P.unauthorized.filter((r) => r !== "GET /api/v1/me");
    if (stray401.length) throw new Error(`${P.label}: unexpected 401s: ${stray401.join(", ")}`);
    const errs = P.errors.filter((e) => !/status of 401 \(Unauthorized\)/.test(e) && !(P === C && /status of 410 \(Gone\)/.test(e)));
    if (errs.length) throw new Error(`${P.label} browser errors:\n${errs.join("\n")}`);
  }
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  await realFlow(await startReal());
  console.log("INVITES PASS: + INVITE said 'A new link lasts 7 days, 25 uses.' before MAKE LINK made a 25-use, 7-day code; a second person joined with it at 390; the owner's ⚙ > INVITES… showed it ACTIVE, 1 of 25 uses, and REVOKE asked once naming the code; a third person got 'That invite has expired or been used up.' and a 410; a member at 390 saw only their own link and revoked it (40 px buttons, nothing sideways); the owner at 390 saw both, newest first");
} catch (e) {
  failed = true;
  console.error("INVITES FAIL:", e instanceof Error ? e.stack : e);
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
