// What: the owner's decisions of 2026-12-04 items 7, 8 and 10 in a real browser against the REAL API (no mock, no
// Docker): DM requests, the personal block, and the reaction cap's sentence.
// Steps: Avery makes #square and opens it to everyone; Blake joins it (they share only a public room).
//   1. Blake: member panel -> Avery -> MESSAGE: no DM opens; the menu says "Request sent. You can message Avery once
//      they accept." Avery's bell rings live: "Blake asked to message you"; the rail shows MESSAGE REQUESTS 1.
//   2. Avery: the bell row -> /requests (MESSAGE REQUESTS) at 390 and 1440 px (rows fit, ACCEPT and DECLINE hit-tested)
//      -> ACCEPT -> lands in the DM; Blake's DIRECT lists Avery live; Blake writes, Avery reads it.
//   3. Avery opens Blake's name card from his message in the DM -> BLOCK -> the confirm -> BLOCK: "You blocked Blake."
//   4. Blake writes in the DM: the composer says "You can't message this person. Your message is back in the box." and
//      nothing reaches Avery; Blake's reaction there says the same under the message.
//   5. Avery /profile -> BLOCKED PEOPLE lists Blake -> UNBLOCK: "You unblocked Blake." and "You haven't blocked anyone.";
//      Blake writes again and Avery reads it.
//   6. The reaction cap: a message in #square carries 20 different reactions (made through the API); Blake's 21st from
//      the picker says "This message already has 20 different reactions. Add yours to one of them."; adding to one there
//      works.
// SAFE BY CONSTRUCTION (as profiles.mjs): its own free ports (never a protected one), its own throwaway PGlite dir, the
// production bundle built to a temp folder and served by vite's preview with configFile: false, and it stops only the
// processes it started (by pid). Throwaway Chrome profiles.
// Run:   node apps/web/e2e/blocks.mjs        (Chrome from lib/chrome.mjs chromePath(): CHROME_PATH first)
// Output: a temp folder with requests-1440.png, requests-390.png, namecard-blocked.png, dm-refused.png,
// profile-blocked.png, reaction-cap.png (the path is printed).
// Works when: it prints "BLOCKS PASS". Stale when: the words (components/block-words.ts, packages/shared blocks.ts), the
// selectors below (.member-menu-btn, .member-menu-note, .nbell-item, .dmr-row, .namecard, .block-ctl, .compose-error,
// .react-error, .blocked-row) or the dev server's PORT/PGLITE_DIR env names change.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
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
const outDir = mkdtempSync(join(tmpdir(), "commons-blocks-shots-"));
const CHROME = chromePath();
const T = 15_000;
const temps = [];
let apiProc;
let vite;
const log = (...a) => console.log(`[blocks ${new Date().toISOString().slice(11, 19)}]`, ...a);

async function waitFor(url, ms = 180_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function newUser(label) {
  const dir = mkdtempSync(join(tmpdir(), `commons-blocks-${label}-`));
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
/** A same-origin API call from the page (the session cookie, X-Commons on writes). */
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
  await page.type('input[type="password"]', "blocks-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

/** Nothing on the page is wider than the window; each of `sels` is on screen and takes its own click. */
async function fits(page, what, sels) {
  const r = await page.evaluate((list) => {
    const wide = document.documentElement.scrollWidth > window.innerWidth + 1;
    const hits = list.map((s) => {
      const el = [...document.querySelectorAll(s)].find((x) => x.getClientRects().length);
      if (!el) return `${s}: missing`;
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
  const pgdir = mkdtempSync(join(tmpdir(), "commons-blocks-pglite-"));
  temps.push(pgdir);
  apiProc = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: pgdir, PORT: String(API_PORT), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  let apiOut = "";
  apiProc.stdout.on("data", (d) => { apiOut += d; });
  apiProc.stderr.on("data", (d) => { apiOut += d; });
  // The production bundle (as profiles.mjs): the dev server's StrictMode runs each effect twice, and the name card's
  // <dialog> closes itself on the second run there (showModal, close, showModal: the queued close event ends it).
  const dist = mkdtempSync(join(tmpdir(), "commons-blocks-dist-"));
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
  const A = await newUser("avery");
  const B = await newUser("blake");
  try {
    // Avery's public #square; Blake joins it: they share only a public room.
    await signup(A.page, base, "Avery", `avery-${stamp}@example.test`);
    if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
    const made = await call(A.page, "POST", "rooms", { name: "square", visibility: "private" });
    const squareId = made.json.id;
    const pub = await call(A.page, "PATCH", `rooms/${squareId}`, { visibility: "public", confirm: true });
    if (pub.status !== 200) throw new Error(`public: ${pub.status} ${JSON.stringify(pub.json)}`);
    await signup(B.page, base, "Blake", `blake-${stamp}@example.test`);
    const joined = await call(B.page, "POST", `rooms/${squareId}/join`);
    if (joined.status !== 200) throw new Error(`join: ${joined.status}`);
    await gotoReady(A.page, `${base}/r/${squareId}`);
    await gotoReady(B.page, `${base}/r/${squareId}`);
    log("Avery and Blake share only the public #square");

    // 1. Blake asks; the menu says so; no DM opens. Avery's bell rings and the rail shows MESSAGE REQUESTS 1.
    await textIn(B.page, ".memberpanel", "Avery");
    await clickText(B.page, ".member-menu-btn", "Avery");
    await clickText(B.page, ".member-menu-pop button", "MESSAGE");
    await textIn(B.page, ".member-menu-note", "Request sent. You can message Avery once they accept.");
    if (!B.page.url().endsWith(`/r/${squareId}`)) throw new Error("a request navigated away");
    await A.page.waitForFunction(() => /1 unread/.test(document.querySelector(".nbell-btn")?.getAttribute("aria-label") ?? ""), { timeout: T });
    await textIn(A.page, ".dm-requests-link", "MESSAGE REQUESTS");
    log("1: Blake's MESSAGE became a request (the menu says so); Avery's bell and rail show it live");

    // 2. Avery opens it from the bell: MESSAGE REQUESTS, at 390 and 1440, then ACCEPT.
    await A.page.click(".nbell-btn");
    await clickText(A.page, ".nbell-item", "Blake asked to message you");
    await A.page.waitForFunction(() => location.pathname === "/requests");
    await textIn(A.page, ".dmr-row", "Blake");
    await fits(A.page, "/requests at 1440", [".dmr-row .btn:not(.btn-ghost)", ".dmr-row .btn-ghost", ".dmr-who"]);
    mkdirSync(outDir, { recursive: true });
    await A.page.screenshot({ path: join(outDir, "requests-1440.png") });
    await A.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await loadScreenGone(A.page);
    await textIn(A.page, ".dmr-row", "Blake");
    await fits(A.page, "/requests at 390", [".dmr-row .btn:not(.btn-ghost)", ".dmr-row .btn-ghost", ".dmr-who"]);
    const tall = await A.page.$$eval(".dmr-row .btn", (bs) => bs.map((b) => b.getBoundingClientRect().height));
    if (tall.some((h) => h < 43.5)) throw new Error(`/requests at 390: a button under 44 px (${tall.join(", ")})`);
    await A.page.screenshot({ path: join(outDir, "requests-390.png") });
    await A.page.setViewport({ width: 1440, height: 900 });
    await loadScreenGone(A.page);
    await clickText(A.page, ".dmr-row button", "ACCEPT");
    await A.page.waitForFunction((sq) => /\/r\/[0-9a-f-]{36}$/.test(location.pathname) && !location.pathname.endsWith(sq), {}, squareId);
    const dmId = A.page.url().split("/r/")[1];
    await textIn(A.page, ".dm-title-name", "Blake");
    await textIn(B.page, ".dmlink", "Avery"); // live, no reload
    await gotoReady(B.page, `${base}/r/${dmId}`);
    await B.page.waitForSelector(".compose textarea");
    await B.page.type(".compose textarea", "thanks for saying yes");
    await B.page.keyboard.press("Enter");
    await textIn(A.page, ".feed", "thanks for saying yes");
    log(`2: /requests fits at 1440 and 390 (buttons ${tall.map(Math.round).join("/")} px); ACCEPT opened DM ${dmId}; Blake's DIRECT listed Avery live; Blake's line reached Avery`);

    // 3. Avery blocks Blake from the DM header's name card.
    await A.page.type(".compose textarea", "hello Blake");
    await A.page.keyboard.press("Enter");
    await textIn(A.page, ".feed", "hello Blake");
    await textIn(B.page, ".feed", "hello Blake");
    // Blake's name on his message in the DM opens his card (profiles.mjs's way in).
    await A.page.evaluate(() => [...document.querySelectorAll(".msg .msg-head .namecard-btn.who")].find((b) => b.textContent?.trim() === "Blake").click());
    await A.page.waitForSelector("dialog.namecard[open]");
    try {
      await A.page.waitForSelector("dialog.namecard[open] .block-ctl button");
    } catch (e) {
      const html = await A.page.evaluate(() => document.querySelector("dialog.namecard")?.outerHTML.slice(0, 1500) ?? "(no card in the page)");
      await A.page.screenshot({ path: join(outDir, "namecard-fail.png") });
      throw new Error(`no BLOCK on the card: ${html}\nerrors: ${A.errors.join("\n")}\nshot ${outDir}`);
    }
    await clickText(A.page, "dialog.namecard[open] .block-ctl button", "BLOCK");
    await textIn(A.page, "dialog.namecard[open] .block-ctl", "Block Blake?");
    await clickText(A.page, "dialog.namecard[open] .block-ctl button.block-yes", "BLOCK");
    await textIn(A.page, "dialog.namecard[open] .block-ctl", "You blocked Blake.");
    await A.page.screenshot({ path: join(outDir, "namecard-blocked.png") });
    await A.page.keyboard.press("Escape");
    log("3: Avery blocked Blake from his name card in the DM (confirm first)");

    // 4. Blake's line in the DM is refused, in plain words; his reaction too; nothing reaches Avery.
    await B.page.type(".compose textarea", "are you there");
    await B.page.keyboard.press("Enter");
    await textIn(B.page, ".compose-error", "You can't message this person. Your message is back in the box.");
    const box = await B.page.$eval(".compose textarea", (t) => t.value);
    if (box !== "are you there") throw new Error(`the refused text didn't come back: "${box}"`);
    await B.page.evaluate(() => {
      const art = [...document.querySelectorAll("article.msg")].find((a) => a.textContent.includes("hello Blake"));
      art.querySelector('button[aria-label="React"]').click();
    });
    await B.page.waitForSelector(".picker button");
    await B.page.evaluate(() => document.querySelector(".picker button").click());
    await textIn(B.page, ".react-error", "You can't message this person.");
    for (const e of [A, B]) {
      const said = await e.page.$eval(".feed", (f) => f.textContent);
      if (said.includes("are you there")) throw new Error(`${e.label} sees the refused line`);
      if (said.toLowerCase().includes("blocked")) throw new Error(`${e.label}'s feed says "blocked"`);
    }
    await B.page.screenshot({ path: join(outDir, "dm-refused.png") });
    log("4: Blake's post and reaction in the DM say \"You can't message this person.\" and reach nobody");

    // 5. Avery unblocks from BLOCKED PEOPLE; Blake writes again.
    await gotoReady(A.page, `${base}/profile`);
    await textIn(A.page, ".blocked-row", "Blake");
    await A.page.$eval(".blocked-people", (s) => s.scrollIntoView());
    await A.page.screenshot({ path: join(outDir, "profile-blocked.png") });
    await clickText(A.page, ".blocked-row button", "UNBLOCK");
    await textIn(A.page, ".blocked-people", "You unblocked Blake.");
    await textIn(A.page, ".blocked-people", "You haven't blocked anyone.");
    await B.page.$eval(".compose textarea", (t) => { t.focus(); });
    await B.page.keyboard.press("Enter");
    await gotoReady(A.page, `${base}/r/${dmId}`);
    await textIn(A.page, ".feed", "are you there");
    log("5: BLOCKED PEOPLE listed Blake; UNBLOCK emptied it; Blake's line went through and Avery read it");

    // 6. The reaction cap's sentence, in #square: 20 different reactions on Avery's message, then Blake's 21st.
    const note = await call(A.page, "POST", `rooms/${squareId}/messages`, { body: "react to this one" });
    const twenty = ["👍", "🎉", "🔥", "🙏", "💯", "🚀", "😍", "🤔", "👏", "🙌", "✅", "⭐", "🍕", "🌈", "🐢", "🎸", "🐙", "🌵", "nice", "lgtm"];
    for (const e of twenty) {
      const r = await call(A.page, "PUT", `messages/${note.json.id}/reactions/${encodeURIComponent(e)}`);
      if (r.status !== 200) throw new Error(`reaction ${e}: ${r.status} ${JSON.stringify(r.json)}`);
    }
    await gotoReady(B.page, `${base}/r/${squareId}`);
    await B.page.waitForFunction(() => [...document.querySelectorAll("article.msg")].some((a) => a.textContent.includes("react to this one") && a.querySelectorAll(".react").length === 20), { timeout: T });
    await B.page.evaluate(() => {
      const art = [...document.querySelectorAll("article.msg")].find((a) => a.textContent.includes("react to this one"));
      art.querySelector('button[aria-label="React"]').click();
    });
    await B.page.waitForSelector(".picker button");
    await B.page.evaluate(() => [...document.querySelectorAll(".picker button")].find((b) => b.textContent === "😂").click());
    await textIn(B.page, ".react-error", "This message already has 20 different reactions. Add yours to one of them.");
    await B.page.screenshot({ path: join(outDir, "reaction-cap.png") });
    await B.page.evaluate(() => {
      const art = [...document.querySelectorAll("article.msg")].find((a) => a.textContent.includes("react to this one"));
      [...art.querySelectorAll(".react")].find((b) => b.textContent.includes("nice")).click();
    });
    await B.page.waitForFunction(() => {
      const art = [...document.querySelectorAll("article.msg")].find((a) => a.textContent.includes("react to this one"));
      const chip = [...art.querySelectorAll(".react")].find((b) => b.textContent.includes("nice"));
      return chip?.getAttribute("aria-pressed") === "true" && chip.textContent.includes("2");
    }, { timeout: T });
    log("6: the 21st different reaction said the cap's sentence; adding to the word chip \"nice\" worked (2)");

    const errs = [...A.errors.map((e) => `A ${e}`), ...B.errors.map((e) => `B ${e}`)]
      // The refusals this check provokes on purpose answer 403 and 409; Chrome logs each failed fetch as a console error.
      .filter((e) => !/401 \(Unauthorized\)|403 \(Forbidden\)|409 \(Conflict\)/.test(e));
    if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
    console.log(`BLOCKS PASS: a request over a public room, the bell and MESSAGE REQUESTS (1440 and 390), ACCEPT, block from the name card, the DM's refusals in plain words, BLOCKED PEOPLE and UNBLOCK, the reaction cap. Screenshots in ${outDir}`);
  } finally {
    await A.browser.close().catch(() => undefined);
    await B.browser.close().catch(() => undefined);
  }
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error("BLOCKS FAIL:", e instanceof Error ? e.stack : e);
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
