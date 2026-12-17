// What: browser check for profiles and signatures (PHASE1-SPEC "Profiles and signatures", 2026-12-02) against the REAL
// API, plus mock mode. Three people sign up. A and B share a private room; A also has a public room and an agent in the
// shared room. A fills every field in the /profile editor (bio, a 2-line signature, two outside links added, one moved
// up with the buttons; a bad link is refused on screen in the API's words with no request sent). B opens A's name card
// from A's message (signature, "{Agent}'s person", VIEW PROFILE; Escape closes it and focus returns to the name), then
// A's page: each link shows its label with the real host beside it (a punycode host stays xn--), opens in a new tab with
// rel="noopener noreferrer nofollow ugc", the stream link says LIVE STREAM; ROOMS marks the shared room SHARED; AGENTS
// lists A's agent, whose page reads "{Agent} · {A}'s agent" and links back to A. C shares no room with A: A's address is
// the not-found page, the same as an id that doesn't exist. A switches to "everyone signed in": C sees the page and its
// public room, never the private one. At 344, 390, 768, 1024 and 1440 the page, the card and the editor fit (no
// sideways scroll, every control on screen and at least 32 px tall, 44 for primary actions on a phone). Mock mode: Sam's
// full page, Quinn's not-found page, an agent's page, a card from a message.
// Honors (2026-12-05): with the API stopped, make-admin makes a fourth person (Dana) a site admin and the honors CLI
// (`founding grant` by email and by agent:<id>, `title grant Architect agent:<id>` with --by) gives A the founding badge
// and A's agent the founding badge and the Architect title; the API starts again on the same store. B sees "Founding
// member" on A's card and page and "Founding agent" plus the framed "Architect" on the agent's card and page, each with
// its day in its tooltip and its spoken words (and shown on a page); B's own page and the long-named agent's card show
// none. Dana, the admin, takes A's badge back on A's page (asked first) and it is gone, moves Architect to A (card #15:
// the API's 409 names the agent, the strip asks, MOVE IT HERE sends move: true) and back, grants the badge again; B sees
// no admin strip, and B's PUT and the agent key's PUT on the admin route are 404 and 403. Each chip is a named img
// (ruling 3) outside the name's heading; the founding badge's day is the day the member joined (ruling 7).
// At 390 and 1440: founding-badge-{person,agent}-{page,card}-<w>.png (with --mockups in docs/mockups), and Dana's strip
// at 390 (no sideways scroll, 44 px buttons).
// Why: the slice's "done" is this check; the rules are unit-tested (packages/shared/test/profile.test.ts,
// apps/api/src/profiles/profiles.test.ts, apps/web/src/pages/profile-edit.test.ts, components/name-card.test.ts).
// How: like home.mjs it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview` take
// free ephemeral ports it picks (never a protected one), Chrome runs headless on throwaway profiles in temp folders,
// every page load waits through e2e/lib/load-screen.mjs, and at the end it stops only the processes it started, by pid,
// and removes its temp folders.
// Run:   node apps/web/e2e/profiles.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/profiles.mjs --mockups    (screenshots into docs/mockups instead of a temp folder)
// Output: profile-<w>.png, profile-card-<w>.png, profile-editor-<w>.png, profile-mock.png; prints "PROFILES PASS" or
// "PROFILES FAIL: ...".
// UX walk card #34 (2026-12-17): a profile hub is drawn in the shell, so its card is .profile-page (the ShellPage body), not
// main.profile-page.
// Stale when: the labels change (selectors are class names, aria-labels and button text), or the routes move.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { build, preview } from "vite";
import { gotoReady, signedIn } from "./lib/load-screen.mjs";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-profiles-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const SIZES = [[344, 882], [390, 844], [768, 1000], [1024, 768], [1440, 900]];
const REL = "noopener noreferrer nofollow ugc";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[profiles ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-profiles-${label}-`)); temps.push(d); return d; };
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
  const patches = []; // every PATCH /api/v1/me this page sent
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  page.on("request", (r) => { if (r.method() === "PATCH" && new URL(r.url()).pathname === "/api/v1/me") patches.push(r.postData() ?? ""); });
  return { label, browser, page, errors, patches };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t || el.textContent?.includes(t)),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, base, name, email) {
  await gotoReady(page, `${base}/signup`);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "profiles-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null), text: "" };
}, method, path, body);
const ok = (res, what) => { if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`); return res.body; };

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/**
 * Every control under `root` that has a size: within the screen's width and at least 32 px tall; with `primary` (a
 * selector) on a phone, those at least 44 px. A radio counts by its label (the label is the target).
 */
async function controlsFit(page, root, what, primary) {
  const sel = `${root} :is(a, button, select, textarea, input:not([type=radio]):not([type=checkbox]), label:has(> input[type=radio]))`;
  const boxes = await page.$$eval(sel, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { name: `${el.tagName.toLowerCase()}.${el.className}:${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24)}`, l: b.left, r: b.right, h: b.height, w: innerWidth, vis: b.width > 0 && b.height > 0 };
  }));
  const shown = boxes.filter((b) => b.vis);
  if (!shown.length) throw new Error(`${what}: no controls under ${root}`);
  for (const b of shown) {
    if (b.l < -0.5 || b.r > b.w + 0.5) throw new Error(`${what}: ${b.name} at [${b.l},${b.r}] outside 0..${b.w}`);
    if (b.h < 31.5) throw new Error(`${what}: ${b.name} is ${b.h}px tall (want >= 32)`);
  }
  const width = await page.evaluate(() => innerWidth);
  if (primary && width <= 760) {
    const hs = await page.$$eval(primary, (els) => els.map((el) => el.getBoundingClientRect().height).filter((h) => h > 0));
    if (!hs.length) throw new Error(`${what}: no primary action matches ${primary}`);
    if (hs.some((h) => h < 43.5)) throw new Error(`${what}: primary ${primary} heights ${hs.join(",")} (want >= 44 on a phone)`);
  }
  return shown.length;
}

/** Type into the control found by `find` (run in the page), replacing what it holds. */
async function typeInto(page, handle, text) {
  await handle.click();
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(text);
}
const fieldByLabel = (page, label, tag) => page.evaluateHandle((l, t) => {
  const lab = [...document.querySelectorAll("label.field")].find((x) => x.querySelector(":scope > .pix")?.textContent?.trim() === l);
  return lab?.querySelector(t) ?? null;
}, label, tag);

/** The real API's port, store and process (honors: stopped for the CLIs, then started again on the same store and port). */
const apiRun = { port: 0, env: {}, child: null };

function spawnApi() {
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir, env: { ...process.env, ...apiRun.env }, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}\n${out.slice(-2000)}`); });
  children.push(child);
  apiRun.child = child;
  return child;
}

function stopChild(c) {
  c.stopping = true;
  if (c.exitCode === null && c.pid) {
    // Our own child by pid (never by name): /T takes tsx's node child with it.
    if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
    else c.kill("SIGTERM");
  }
}

/** One of the API's CLIs against the stopped API's store: { code, out, err }. */
function cli(script, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", script, ...args], { cwd: apiDir, env: { ...process.env, ...apiRun.env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("exit", (code) => resolve({ code, out, err }));
  });
}

async function startReal() {
  const apiPort = await freePort();
  const webPort = await freePort();
  apiRun.port = apiPort;
  apiRun.env = { PGLITE_DIR: tmp("pglite"), PORT: String(apiPort) };
  const child = spawnApi();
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

/** Open the name card from A's message in the open room; returns the card's text once its page answered. */
async function openCardFromMessage(page, name) {
  const btn = await page.waitForFunction(
    (n) => [...document.querySelectorAll(".msg .msg-head .namecard-btn.who")].find((b) => b.textContent?.trim() === n),
    { timeout: T }, name,
  );
  await btn.asElement().click();
  await page.waitForSelector("dialog.namecard[open] .namecard-view");
  await cardSettled(page);
  return page.$eval("dialog.namecard[open]", (d) => d.textContent ?? "");
}

/**
 * FRIENDS (2026-12-06): the card keeps growing after VIEW PROFILE appears (ADD FRIEND and BLOCK, then the LIBRARY and
 * FORUMS counts load), and the centred dialog moves as it grows; a click aimed before it stops lands beside VIEW PROFILE.
 * Wait until the card's box has held still for 300 ms.
 */
async function cardSettled(page) {
  await page.waitForFunction(() => {
    const d = document.querySelector("dialog.namecard[open]");
    if (!d) return false;
    const r = d.getBoundingClientRect();
    const key = `${r.top}|${r.height}`;
    const w = window;
    if (w.__cardKey !== key) { w.__cardKey = key; w.__cardSince = performance.now(); return false; }
    return performance.now() - w.__cardSince > 300;
  }, { timeout: T, polling: 50 });
}

/**
 * Repair 2026-12-02 (review "person-on-a-phone"): an agent's card. It is drawn into <body> (not the row that opened it),
 * focus starts on Close (the tag is no tab stop, so its tip can't cover the card), the centre of VIEW PROFILE is the
 * link itself (the tip used to sit there), the tie line is the site's, and the signature carries a mark the tie lacks.
 */
async function checkAgentCard(page, what, tie, { sig = true } = {}) {
  await page.waitForSelector("dialog.namecard[open] .namecard-view");
  const c = await page.$eval("dialog.namecard[open]", (d) => {
    const view = d.querySelector(".namecard-view").getBoundingClientRect();
    const hit = document.elementFromPoint(view.left + view.width / 2, view.top + view.height / 2);
    const sig = d.querySelector(".namecard-sig");
    const tieEl = d.querySelector(".namecard-tie");
    const b = d.getBoundingClientRect();
    return {
      parent: d.parentElement?.tagName, active: document.activeElement?.className ?? "", hitsLink: !!hit?.closest(".namecard-view"),
      tie: tieEl?.textContent, sigBar: sig ? parseFloat(getComputedStyle(sig).borderLeftWidth) : -1,
      tieBar: tieEl ? parseFloat(getComputedStyle(tieEl).borderLeftWidth) : -1,
      tagFocusable: d.querySelector(".agent-tag")?.getAttribute("tabindex"), inside: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight,
      avatar: d.querySelector(".avatar")?.getBoundingClientRect().width,
    };
  });
  if (c.parent !== "BODY") throw new Error(`${what}: the card is drawn inside ${c.parent}, not <body>`);
  if (!c.active.includes("namecard-close")) throw new Error(`${what}: focus starts on "${c.active}", not Close`);
  if (c.tagFocusable !== null) throw new Error(`${what}: the card's AGENT tag is a tab stop (tabindex ${c.tagFocusable})`);
  if (!c.hitsLink) throw new Error(`${what}: the centre of VIEW PROFILE is covered`);
  if (tie && c.tie !== tie) throw new Error(`${what}: tie line "${c.tie}", want "${tie}"`);
  if ((sig && !(c.sigBar >= 2)) || c.tieBar !== 0) throw new Error(`${what}: signature bar ${c.sigBar}px, tie bar ${c.tieBar}px`);
  if (!c.inside) throw new Error(`${what}: the card isn't wholly on screen`);
  if (Math.round(c.avatar) !== 48) throw new Error(`${what}: the card's avatar is ${c.avatar}px (want 48: no row CSS inside the card)`);
}

/** Open the member panel (a drawer below 1100 px) and click the plain name of agent `name`. */
async function openAgentCardFromMembers(page, name) {
  const narrow = await page.$eval(".members-btn", (b) => getComputedStyle(b).display !== "none").catch(() => false);
  if (narrow) {
    await page.click(".members-btn");
    await sleep(300); // the drawer slides in
  }
  const btn = await page.waitForFunction(
    (n) => [...document.querySelectorAll(".ra-agent-head .namecard-btn.member-name")].find((b) => b.textContent?.trim() === n),
    { timeout: T }, name,
  );
  await btn.asElement().click();
}

/**
 * Honors (2026-12-05): the badges under `root`, in order: each chip's words, its tooltip, and what a screen reader hears
 * (card #15, ruling 3: the chip is role="img" named from the server's fields, outside the name's heading); the list is
 * labelled "Honors", the chips are in the pixel font with a drawn mark, every badge lies within the screen's width, and
 * with `shown` (a page) the day is shown beside each chip, hidden from a screen reader; on a card there is no day line.
 */
async function checkHonors(page, root, want, what, shown = false) {
  const got = await page.$eval(root, (r, isShown) => {
    const list = r.querySelector("ul.honors");
    if (!list) return null;
    return {
      label: list.getAttribute("aria-label"),
      inHeading: !!list.closest("h1, h2"),
      items: [...list.querySelectorAll(":scope > li")].map((li) => {
        const chip = li.querySelector(".honor-chip");
        const day = li.querySelector(".honor-when");
        const b = li.getBoundingClientRect();
        return {
          chip: chip?.textContent, tip: li.getAttribute("title"), said: chip?.getAttribute("aria-label"), role: chip?.getAttribute("role"),
          mark: !!chip?.querySelector(".honor-mark"),
          pix: chip ? getComputedStyle(chip).fontFamily.includes("Press Start 2P") : false,
          day: isShown ? !!day && day.getBoundingClientRect().width > 0 && day.getAttribute("aria-hidden") === "true" : !day,
          inside: b.left >= 0 && b.right <= innerWidth + 0.5,
        };
      }),
    };
  }, shown);
  if (!got) throw new Error(`${what}: no honors list`);
  if (got.label !== "Honors") throw new Error(`${what}: the list is labelled "${got.label}"`);
  if (got.inHeading) throw new Error(`${what}: the badges are inside the name's heading`);
  const plain = got.items.map(({ chip, tip, said }) => ({ chip, tip, said }));
  if (JSON.stringify(plain) !== JSON.stringify(want)) throw new Error(`${what}: honors ${JSON.stringify(plain)}, want ${JSON.stringify(want)}`);
  for (const i of got.items) {
    if (!i.pix) throw new Error(`${what}: "${i.chip}" isn't in the pixel font`);
    if (i.role !== "img" || !i.mark) throw new Error(`${what}: "${i.chip}" is role ${i.role}, mark ${i.mark} (want a named img with its drawn mark)`);
    if (!i.day) throw new Error(`${what}: "${i.chip}" ${shown ? "has no visible day beside it (hidden from a screen reader)" : "shows a day line on a card"}`);
    if (!i.inside) throw new Error(`${what}: "${i.chip}" runs off the screen`);
  }
}

/** Focus the first AGENT tag under `root` (a tap does the same) and require no sideways scroll. */
async function focusTagFits(page, root, what) {
  await page.$eval(`${root} .agent-tag`, (t) => t.focus());
  await sleep(50);
  await noSidewaysScroll(page, `${what} with the AGENT tag focused`);
}

async function realFlow(base) {
  const stamp = `${Date.now()}`.slice(-5);
  const names = { A: `Avery${stamp}`, B: `Blake${stamp}`, C: `Casey${stamp}` };
  const agentName = `Kit${stamp}`;
  const A = await browserAt("a", { width: 1440, height: 900 });
  const B = await browserAt("b", { width: 1440, height: 900 });
  const C = await browserAt("c", { width: 1440, height: 900 });
  await signup(A.page, base, names.A, `avery-${stamp}@example.test`);
  await signup(B.page, base, names.B, `blake-${stamp}@example.test`);
  await signup(C.page, base, names.C, `casey-${stamp}@example.test`);
  const meA = ok(await api(A.page, "GET", "me"), "A /me");

  // The world: a private room A and B share, a public room of A's, A's agent in the shared room, A's message there.
  const secretName = `secret bench ${stamp}`;
  const publicName = `open shop ${stamp}`;
  const shared = ok(await api(A.page, "POST", "rooms", { name: secretName, visibility: "private" }), "room");
  const code = ok(await api(A.page, "POST", `rooms/${shared.id}/invites`, {}), "invite").code;
  ok(await api(B.page, "POST", `invites/${code}/accept`), "accept");
  const pub = ok(await api(A.page, "POST", "rooms", { name: publicName, visibility: "private" }), "public room");
  ok(await api(A.page, "PATCH", `rooms/${pub.id}`, { visibility: "public", confirm: true }), "make public");
  const agentMade = ok(await api(A.page, "POST", "agents", { name: agentName, modelLabel: "Test Model" }), "agent");
  const agent = agentMade.agent;
  ok(await api(A.page, "POST", `rooms/${shared.id}/agents`, { agentId: agent.id }), "add agent");
  ok(await api(A.page, "PATCH", `agents/${agent.id}`, { signature: "Keeps the print queue." }), "agent signature");
  // A 39-character agent name: the member panel must wrap it, not cut it to "Supercali..." (review "person-on-a-phone").
  const longAgentName = `Supercalifragilisticexpialidocious${stamp}`;
  const longAgent = ok(await api(A.page, "POST", "agents", { name: longAgentName }), "long agent").agent;
  ok(await api(A.page, "POST", `rooms/${shared.id}/agents`, { agentId: longAgent.id }), "add long agent");
  ok(await api(A.page, "POST", `rooms/${shared.id}/messages`, { body: "Fit check on the wrist mount tonight." }), "post");

  // 1. A fills every field in the editor. A bad link first: refused on screen in the API's words, nothing sent.
  await gotoReady(A.page, `${base}/profile`);
  await A.page.waitForSelector("form.profile");
  await typeInto(A.page, await fieldByLabel(A.page, "BIO", "textarea"), "Builds robot hands. Prints most nights.");
  await typeInto(A.page, await fieldByLabel(A.page, "SIGNATURE", "textarea"), "Measure twice, print once.\nAsk me about tendons.");
  await clickText(A.page, "button", "+ ADD LINK");
  const focusedLabel = () => A.page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
  // Repair 2026-12-02: the new row takes focus, and its address starts empty (it was prefilled with "https://").
  if ((await focusedLabel()) !== "Link 1 label") throw new Error(`after + ADD LINK focus is on ${await focusedLabel()}`);
  if ((await A.page.$eval('input[aria-label="Link 1 address"]', (i) => i.value)) !== "") throw new Error("a new link's address isn't empty");
  await typeInto(A.page, await A.page.waitForSelector('input[aria-label="Link 1 label"]'), "Bench stream");
  const before = A.patches.length;
  // Enter in a link field doesn't submit the form (it saved, with the answer off-screen on a phone).
  await A.page.keyboard.press("Enter");
  await sleep(400);
  if (A.patches.length !== before || (await A.page.$("form.profile #pe-note"))) throw new Error("Enter in a link field submitted the form");
  await typeInto(A.page, await A.page.$('input[aria-label="Link 1 address"]'), "http://www.twitch.tv/averybench");
  await A.page.select('select[aria-label="Link 1 kind"]', "stream");
  await clickText(A.page, "button", "SAVE");
  await A.page.waitForFunction(() => document.querySelector("form.profile .form-error")?.textContent?.includes("Link 1: Links must start with https://"), { timeout: T });
  if (A.patches.length !== before) throw new Error("the editor sent a refused link to the API");
  // The refusal focuses the field it is about and marks it.
  const refused = await A.page.evaluate(() => ({ label: document.activeElement?.getAttribute("aria-label"), invalid: document.activeElement?.getAttribute("aria-invalid") }));
  if (refused.label !== "Link 1 address" || refused.invalid !== "true") throw new Error(`after a refused link, focus: ${JSON.stringify(refused)}`);
  // A whole address pasted after "https://" collapses to one scheme.
  await typeInto(A.page, await A.page.$('input[aria-label="Link 1 address"]'), "https://https://www.twitch.tv/averybench");
  const collapsed = await A.page.$eval('input[aria-label="Link 1 address"]', (i) => i.value);
  if (collapsed !== "https://www.twitch.tv/averybench") throw new Error(`a doubled scheme stayed: ${collapsed}`);
  await clickText(A.page, "button", "+ ADD LINK");
  await typeInto(A.page, await A.page.waitForSelector('input[aria-label="Link 2 label"]'), "Books");
  await typeInto(A.page, await A.page.$('input[aria-label="Link 2 address"]'), "https://bücher.example/shelf");
  await A.page.select('select[aria-label="Link 2 kind"]', "site");
  await A.page.click('button[aria-label="Move link 2 up"]');
  // The moved row became first: its UP went disabled, so focus is on its DOWN, and the move is said aloud.
  if ((await focusedLabel()) !== "Move link 1 down") throw new Error(`after a move to the top focus is on ${await focusedLabel()}`);
  const moved = await A.page.$eval(".pe-status", (s) => s.textContent);
  if (moved !== "Link moved to 1 of 2") throw new Error(`move status: ${moved}`);
  await clickText(A.page, "button", "+ ADD LINK");
  await A.page.click('button[aria-label="Remove link 3"]');
  if ((await focusedLabel()) !== "Link 2 label") throw new Error(`after removing the last link focus is on ${await focusedLabel()}`);
  // Leaving with unsaved changes asks first; dismissing keeps the draft.
  A.page.once("dialog", (d) => void d.dismiss());
  await clickText(A.page, "form.profile a", "VIEW MY PAGE");
  await sleep(300);
  if (!(await A.page.evaluate(() => location.pathname === "/profile")) || (await A.page.$$(".pe-link")).length !== 2) {
    throw new Error("VIEW MY PAGE left the editor without asking, or the draft was lost");
  }
  await clickText(A.page, "button", "SAVE");
  await A.page.waitForFunction(() => document.querySelector('form.profile #pe-note')?.textContent?.includes("Saved."), { timeout: T });
  const sent = JSON.parse(A.patches[A.patches.length - 1]);
  if ("displayName" in sent) throw new Error(`the editor sent an unchanged name: ${JSON.stringify(sent)}`);
  const saved = ok(await api(A.page, "GET", "me"), "A /me after");
  const wantLinks = [
    { label: "Books", url: "https://xn--bcher-kva.example/shelf", kind: "site" },
    { label: "Bench stream", url: "https://www.twitch.tv/averybench", kind: "stream" },
  ];
  if (JSON.stringify(saved.links) !== JSON.stringify(wantLinks)) throw new Error(`links saved: ${JSON.stringify(saved.links)}`);
  if (saved.signature !== "Measure twice, print once.\nAsk me about tendons.") throw new Error(`signature saved: ${JSON.stringify(saved.signature)}`);
  log(`A's editor: a bad link refused on screen with no request; bio, 2-line signature and two links saved (moved with ▲ UP; sent ${Object.keys(sent).join(", ")})`);

  // 1b. Honors (2026-12-05): the API stopped; Dana made a site admin; the honors CLI gives A the founding badge and A's
  // agent the founding badge and the Architect title (as Dana: the store's one admin, then --by); the API back up.
  const danaEmail = `dana-${stamp}@example.test`;
  const D = await browserAt("d", { width: 1440, height: 900 });
  await signup(D.page, base, `Dana${stamp}`, danaEmail);
  // Every page leaves the site while the API is down (a poll through the proxy would be a 502 in the error log); each
  // step below opens its page again.
  for (const x of [A, B, C, D]) await x.page.goto("about:blank");
  stopChild(apiRun.child);
  await sleep(800);
  const steps = [
    ["src/cli/make-admin.ts", [danaEmail], /is now a site admin/],
    ["src/cli/honors.ts", ["founding", "grant", `avery-${stamp}@example.test`], /is now a founding member/],
    ["src/cli/honors.ts", ["founding", "grant", `agent:${agent.id}`], /is now a founding agent/],
    ["src/cli/honors.ts", ["title", "grant", "Architect", `agent:${agent.id}`, "--by", danaEmail], /now holds Architect, a one-of-a-kind title/],
  ];
  for (const [script, args, want] of steps) {
    const r = await cli(script, args);
    if (r.code !== 0 || !want.test(r.out)) throw new Error(`${script} ${args.join(" ")}: exit ${r.code}\n${r.out}\n${r.err}`);
  }
  spawnApi();
  await waitFor(`http://127.0.0.1:${apiRun.port}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`honors CLI with the API stopped: Dana made an admin; A founding member; ${agentName} founding agent and Architect (as Dana, --by); API back up (pid ${apiRun.child.pid})`);

  // 2. B opens A's card from A's message, then the page.
  await gotoReady(B.page, `${base}/r/${shared.id}`);
  const card = await openCardFromMessage(B.page, names.A);
  for (const want of ["Measure twice, print once.", `${agentName}'s person`, "VIEW PROFILE"]) {
    if (!card.includes(want)) throw new Error(`B's card for A lacks "${want}": ${card}`);
  }
  // Repair 2026-12-02: drawn into <body> (out of the chat's live region), the signature marked apart from the tie line.
  const placed = await B.page.$eval("dialog.namecard[open]", (d) => ({
    parent: d.parentElement?.tagName, inLog: !!d.closest('[role="log"]'),
    sigBar: parseFloat(getComputedStyle(d.querySelector(".namecard-sig")).borderLeftWidth),
    tieBar: parseFloat(getComputedStyle(d.querySelector(".namecard-tie")).borderLeftWidth),
  }));
  if (placed.parent !== "BODY" || placed.inLog || !(placed.sigBar >= 2) || placed.tieBar !== 0) throw new Error(`A's card: ${JSON.stringify(placed)}`);
  await B.page.keyboard.press("Escape");
  await B.page.waitForFunction(() => !document.querySelector("dialog.namecard[open]"), { timeout: T });
  const focused = await B.page.evaluate(() => ({ cls: document.activeElement?.className ?? "", text: document.activeElement?.textContent?.trim() }));
  if (!focused.cls.includes("namecard-btn") || focused.text !== names.A) throw new Error(`focus after Escape: ${JSON.stringify(focused)}`);
  const label = await B.page.$eval("dialog.namecard", () => "").catch(() => "gone");
  if (label !== "gone") throw new Error("the card stayed in the page after Escape");
  await openCardFromMessage(B.page, names.A);
  const dialogName = await B.page.$eval("dialog.namecard[open]", (d) => document.getElementById(d.getAttribute("aria-labelledby") ?? "")?.textContent);
  if (dialogName !== names.A) throw new Error(`the card's accessible name: ${dialogName}`);
  await B.page.keyboard.press("Escape");
  await B.page.waitForFunction(() => !document.querySelector("dialog.namecard[open]"), { timeout: T });
  // The agent's card, from the member panel (review "person-on-a-phone": its AGENT tag's tip covered VIEW PROFILE).
  await openAgentCardFromMembers(B.page, agentName);
  await checkAgentCard(B.page, "the agent's card at 1440", `${agentName} · ${names.A}'s agent`);
  await B.page.keyboard.press("Escape");
  await B.page.waitForFunction(() => !document.querySelector("dialog.namecard[open]"), { timeout: T });
  // A card opened from the avatar returns focus to the message's visible name, not the aria-hidden avatar button.
  await B.page.click(".msg > .namecard-btn.avatar-btn");
  await B.page.waitForSelector("dialog.namecard[open] .namecard-view");
  await B.page.keyboard.press("Escape");
  await B.page.waitForFunction(() => !document.querySelector("dialog.namecard[open]"), { timeout: T });
  const afterAvatar = await B.page.evaluate(() => ({ hidden: document.activeElement?.getAttribute("aria-hidden"), cls: document.activeElement?.className ?? "", text: document.activeElement?.textContent?.trim() }));
  if (afterAvatar.hidden === "true" || !afterAvatar.cls.includes("who") || afterAvatar.text !== names.A) throw new Error(`focus after a card from the avatar: ${JSON.stringify(afterAvatar)}`);
  await openCardFromMessage(B.page, names.A);
  await clickText(B.page, "dialog.namecard[open] a", "VIEW PROFILE");
  await B.page.waitForFunction((id) => location.pathname === `/u/${id}`, { timeout: T }, meA.id);
  await B.page.waitForSelector(".profile-page .profile-links");
  const links = await B.page.$$eval(".profile-link", (els) => els.map((li) => {
    const a = li.querySelector("a");
    return { label: a?.textContent, href: a?.getAttribute("href"), rel: a?.getAttribute("rel"), target: a?.getAttribute("target"),
      host: li.querySelector(".profile-host")?.textContent, stream: !!li.querySelector(".profile-stream") };
  }));
  const wantShown = [
    { label: "Books", href: "https://xn--bcher-kva.example/shelf", rel: REL, target: "_blank", host: "xn--bcher-kva.example", stream: false },
    { label: "Bench stream", href: "https://www.twitch.tv/averybench", rel: REL, target: "_blank", host: "www.twitch.tv", stream: true },
  ];
  if (JSON.stringify(links) !== JSON.stringify(wantShown)) throw new Error(`links on A's page for B: ${JSON.stringify(links)}`);
  const pageText = await B.page.$eval(".profile-page", (m) => m.textContent ?? "");
  for (const want of ["Builds robot hands.", secretName, "SHARED", publicName, "PUBLIC", agentName]) {
    if (!pageText.includes(want)) throw new Error(`A's page for B lacks "${want}"`);
  }
  await B.page.click(".profile-agent-link");
  await B.page.waitForFunction((id) => location.pathname === `/agent/${id}`, { timeout: T }, agent.id);
  await B.page.waitForSelector(".profile-tie");
  const tie = await B.page.$eval(".profile-tie", (e) => e.textContent);
  if (tie !== `${agentName} · ${names.A}'s agent`) throw new Error(`the agent's tie line: ${tie}`);
  const ownerHref = await B.page.$eval(".profile-owner a", (a) => a.getAttribute("href"));
  if (ownerHref !== `/u/${meA.id}`) throw new Error(`owned by links to ${ownerHref}`);
  log(`B: A's card from a message (signature, "${agentName}'s person"; Escape closed it, focus back on the name), A's page (links with real hosts, punycode kept, rel "${REL}", LIVE STREAM; the shared room SHARED), the agent's page "${tie}"`);

  // 2b. Honors as B sees them: the words, the day in the tooltip and spoken (shown on a page), none where none was given.
  const aSince = ok(await api(B.page, "GET", `users/${meA.id}/profile`), "A's page for B").foundingSince;
  const agentPageApi = ok(await api(B.page, "GET", `agents/${agent.id}/profile`), "the agent's page for B");
  if (!aSince || !agentPageApi.foundingSince || agentPageApi.titles?.[0]?.label !== "Architect") throw new Error(`honors in the API: ${aSince} ${JSON.stringify(agentPageApi)}`);
  const dayOf = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); // the reader's own day: this machine's clock, as headless Chrome's
  const personWant = (since) => [{ chip: "Founding member", tip: `Founding member since ${dayOf(since)}`, said: `Founding member since ${dayOf(since)}` }];
  let wantPerson = personWant(aSince);
  let wantAgent = [
    { chip: "Founding agent", tip: `Founding agent since ${dayOf(agentPageApi.foundingSince)}`, said: `Founding agent since ${dayOf(agentPageApi.foundingSince)}` },
    { chip: "Architect", tip: `Architect, a one-of-a-kind title, held since ${dayOf(agentPageApi.titles[0].since)}`, said: `Architect, a one-of-a-kind title, held since ${dayOf(agentPageApi.titles[0].since)}` },
  ];
  await gotoReady(B.page, `${base}/r/${shared.id}`);
  await openCardFromMessage(B.page, names.A);
  await checkHonors(B.page, "dialog.namecard[open] .namecard-who", wantPerson, "A's card");
  await B.page.keyboard.press("Escape");
  await B.page.waitForFunction(() => !document.querySelector("dialog.namecard[open]"), { timeout: T });
  await openAgentCardFromMembers(B.page, agentName);
  await checkAgentCard(B.page, "the agent's card with its honors", `${agentName} · ${names.A}'s agent`);
  await checkHonors(B.page, "dialog.namecard[open] .namecard-who", wantAgent, "the agent's card");
  const titleFramed = await B.page.$eval("dialog.namecard[open] .honor-title", (c) => getComputedStyle(c).borderTopWidth);
  if (parseFloat(titleFramed) < 2) throw new Error(`the Architect chip has no frame (${titleFramed})`);
  await B.page.keyboard.press("Escape");
  await B.page.waitForFunction(() => !document.querySelector("dialog.namecard[open]"), { timeout: T });
  await openAgentCardFromMembers(B.page, longAgentName);
  await B.page.waitForSelector("dialog.namecard[open] .namecard-view");
  if (await B.page.$("dialog.namecard[open] ul.honors")) throw new Error("the long-named agent's card shows honors it was never given");
  await B.page.keyboard.press("Escape");
  await B.page.waitForFunction(() => !document.querySelector("dialog.namecard[open]"), { timeout: T });
  await gotoReady(B.page, `${base}/u/${meA.id}`);
  await B.page.waitForSelector(".profile-page .profile-id ul.honors");
  await checkHonors(B.page, ".profile-page .profile-id", wantPerson, "A's page", true);
  await gotoReady(B.page, `${base}/agent/${agent.id}`);
  await B.page.waitForSelector(".profile-page .profile-id ul.honors");
  await checkHonors(B.page, ".profile-page .profile-id", wantAgent, "the agent's page", true);
  if (await B.page.$(".honors-admin")) throw new Error("B (no admin) sees the honors strip");
  const meB = ok(await api(B.page, "GET", "me"), "B /me");
  await gotoReady(B.page, `${base}/u/${meB.id}`);
  await B.page.waitForSelector(".profile-page .profile-id");
  if (await B.page.$(".profile-page ul.honors")) throw new Error("B's own page shows honors B was never given");
  const selfGrant = await api(B.page, "PUT", `admin/founding/user/${meB.id}`);
  if (selfGrant.status !== 404) throw new Error(`B granting themselves: ${selfGrant.status}`);
  const keyGrant = await fetch(`${base}/api/v1/admin/founding/agent/${agent.id}`, { method: "PUT", headers: { authorization: `Bearer ${agentMade.key}` } });
  if (keyGrant.status !== 403) throw new Error(`the agent's key on the admin route: ${keyGrant.status}`);
  log(`B: "Founding member" on A's card and page, "Founding agent" and the framed "Architect" on the agent's card and page, the day in each tooltip and spoken (shown on a page); none on B's page or the long-named agent's card; B's self-grant 404, the agent key 403`);

  // 3. C shares no room with A: A's page is the not-found page, the same as an id that doesn't exist.
  const missing = "00000000-0000-4000-8000-000000000000";
  await gotoReady(C.page, `${base}/u/${meA.id}`);
  await C.page.waitForSelector(".error-page");
  const hiddenText = await C.page.$eval("main", (m) => m.textContent);
  await gotoReady(C.page, `${base}/u/${missing}`);
  await C.page.waitForSelector(".error-page");
  const missingText = await C.page.$eval("main", (m) => m.textContent);
  if (hiddenText !== missingText) throw new Error(`not-found twins differ:\n${hiddenText}\n${missingText}`);
  const apiHidden = await api(C.page, "GET", `users/${meA.id}/profile`);
  const apiMissing = await api(C.page, "GET", `users/${missing}/profile`);
  if (apiHidden.status !== 404 || JSON.stringify(apiHidden) !== JSON.stringify(apiMissing)) throw new Error(`API twins: ${JSON.stringify([apiHidden, apiMissing])}`);
  await gotoReady(C.page, `${base}/agent/${agent.id}`);
  await C.page.waitForSelector(".error-page");

  // 4. A shows the page to everyone signed in: C sees it, and A's public room, never the private one.
  await gotoReady(A.page, `${base}/profile`);
  await clickText(A.page, "form.profile label", "Everyone signed in here");
  await clickText(A.page, "button", "SAVE");
  await A.page.waitForFunction(() => document.querySelector('form.profile #pe-note')?.textContent?.includes("Saved."), { timeout: T });
  const visSent = JSON.parse(A.patches[A.patches.length - 1]);
  if (JSON.stringify(visSent) !== JSON.stringify({ profileVisibility: "everyone" })) throw new Error(`the switch sent ${JSON.stringify(visSent)}`);
  await gotoReady(C.page, `${base}/u/${meA.id}`);
  await C.page.waitForSelector(".profile-page .profile-rooms");
  const forC = await C.page.$eval(".profile-page", (m) => m.textContent ?? "");
  if (!forC.includes(publicName)) throw new Error("C doesn't see A's public room");
  if (forC.includes(secretName) || forC.includes("SHARED") || /\bmore\b/.test(forC)) throw new Error(`C's view of A hints at the private room: ${forC}`);
  const forCApi = ok(await api(C.page, "GET", `users/${meA.id}/profile`), "C reads A");
  if (JSON.stringify(forCApi).includes(shared.id)) throw new Error("the private room's id reached C");
  log("C: the not-found page for A (the same as a missing id, page and API); after A chose everyone, A's page with the public room only");

  // 4b. Honors: Dana, the site admin, on A's page (open to everyone signed in now): REMOVE FOUNDING asks first, then the
  // badge is gone (page and API); GIVE TITLE moves Architect from the agent to A; then back, and the badge granted again.
  const strip = async (label) => { await clickText(D.page, ".profile-page .honors-admin button", label); };
  const quietAfter = (sel, gone) => D.page.waitForFunction((s, g) => (g ? !document.querySelector(s) : !!document.querySelector(s)), { timeout: T }, sel, gone);
  await gotoReady(D.page, `${base}/u/${meA.id}`);
  await D.page.waitForSelector(".profile-page .honors-admin");
  await strip("REMOVE FOUNDING");
  await D.page.waitForSelector(".honors-confirm");
  await strip("YES, REMOVE");
  await quietAfter(".profile-page .profile-id .honor-founding", true);
  if (ok(await api(D.page, "GET", `users/${meA.id}/profile`), "A after the removal").foundingSince) throw new Error("A's badge is still in the API after REMOVE");
  const field = await D.page.$(".profile-page .honors-give input");
  await typeInto(D.page, field, "Architect");
  const conflicts = [];
  const onConflict = (r) => { if (r.status() === 409) conflicts.push(`${r.request().method()} ${new URL(r.url()).pathname}`); };
  D.page.on("response", onConflict);
  await strip("GIVE TITLE");
  // Card #15, ruling 2: the agent holds it, so the API's 409 names the agent and the strip asks before it moves.
  await D.page.waitForSelector(".profile-page .honors-move");
  D.page.off("response", onConflict);
  // That one 409 is the designed answer (Chrome logs it as a failed load): exactly one, from the title grant, and only
  // that one console line is taken out of Dana's error log; any other stays and fails the check.
  if (JSON.stringify(conflicts) !== JSON.stringify(["POST /api/v1/admin/titles"])) throw new Error(`409s while giving a held title: ${JSON.stringify(conflicts)}`);
  const line409 = "console: Failed to load resource: the server responded with a status of 409 (Conflict)";
  for (let i = 0; i < 20 && !D.errors.includes(line409); i++) await sleep(100); // the console line can trail the response
  const logged = D.errors.indexOf(line409);
  if (logged < 0) throw new Error(`the held title's 409 isn't in Dana's log: ${JSON.stringify(D.errors)}`);
  D.errors.splice(logged, 1);
  const asked = await D.page.$eval(".honors-move", (m) => m.textContent);
  if (!asked.includes(`Architect is held by ${agentName} (an agent)`)) throw new Error(`the move question: ${asked}`);
  if ((await api(D.page, "GET", `agents/${agent.id}/profile`)).body.titles?.[0]?.label !== "Architect") throw new Error("Architect moved before the confirm");
  await strip("MOVE IT HERE");
  await quietAfter(".profile-page .profile-id .honor-title", false);
  const gaveTitle = await D.page.$eval(".honors-done", (p) => p.textContent);
  if (!gaveTitle.includes("holds Architect now")) throw new Error(`after GIVE TITLE: ${gaveTitle}`);
  if (ok(await api(D.page, "GET", `agents/${agent.id}/profile`), "the agent after the move").titles) throw new Error("Architect has two holders");
  const D390 = { width: 390, height: 844 };
  await D.page.setViewport(D390);
  await noSidewaysScroll(D.page, "Dana's honors strip at 390");
  await controlsFit(D.page, ".profile-page .honors-admin", "Dana's honors strip at 390", ".profile-page .honors-admin .btn");
  await D.page.screenshot({ path: join(outDir, "founding-badge-admin-390.png"), fullPage: true });
  await D.page.setViewport({ width: 1440, height: 900 });
  await strip("TAKE BACK ARCHITECT");
  await quietAfter(".profile-page .profile-id .honor-title", true);
  await strip("GRANT FOUNDING MEMBER");
  await quietAfter(".profile-page .profile-id .honor-founding", false);
  await gotoReady(D.page, `${base}/agent/${agent.id}`);
  await D.page.waitForSelector(".profile-page .honors-admin");
  await typeInto(D.page, await D.page.$(".profile-page .honors-give input"), "Architect");
  await strip("GIVE TITLE");
  await quietAfter(".profile-page .profile-id .honor-title", false);
  const back = ok(await api(D.page, "GET", "admin/titles"), "the titles");
  if (back.length !== 1 || back[0].holder.id !== agent.id) throw new Error(`titles after the round trip: ${JSON.stringify(back)}`);
  // The badge and the title were given again: their days are read again for the widths below.
  wantPerson = personWant(ok(await api(B.page, "GET", `users/${meA.id}/profile`), "A's page again").foundingSince);
  wantAgent = [wantAgent[0], { ...wantAgent[1], tip: `Architect, a one-of-a-kind title, held since ${dayOf(back[0].since)}`, said: `Architect, a one-of-a-kind title, held since ${dayOf(back[0].since)}` }];
  log("Dana (site admin): REMOVE FOUNDING asked first and the badge went (page and API); GIVE TITLE moved Architect to A and off the agent; TAKE BACK, GRANT FOUNDING MEMBER, and Architect back to the agent; the strip fits at 390");

  // 5. Five widths: A's page and the agent's page (B), the card from a message (B), the editor (A).
  for (const [w, h] of SIZES) {
    await B.page.setViewport({ width: w, height: h });
    await A.page.setViewport({ width: w, height: h });
    await gotoReady(B.page, `${base}/u/${meA.id}`);
    await B.page.waitForSelector(".profile-page .profile-links");
    await noSidewaysScroll(B.page, `A's page at ${w}`);
    const n1 = await controlsFit(B.page, ".profile-page", `A's page at ${w}`, ".profile-page .profile-join");
    await B.page.screenshot({ path: join(outDir, `profile-${w}.png`), fullPage: true });
    // Honors (2026-12-05): the badges on every width; shots of them at 390 and 1440 (the brief's two).
    const badgeShots = w === 390 || w === 1440;
    await checkHonors(B.page, ".profile-page .profile-id", wantPerson, `A's page at ${w}`, true);
    if (badgeShots) await B.page.screenshot({ path: join(outDir, `founding-badge-person-page-${w}.png`) });
    await focusTagFits(B.page, ".profile-page .profile-agent", `A's page at ${w}`);
    await gotoReady(B.page, `${base}/agent/${agent.id}`);
    await B.page.waitForSelector(".profile-tie");
    await noSidewaysScroll(B.page, `the agent's page at ${w}`);
    await controlsFit(B.page, ".profile-page", `the agent's page at ${w}`);
    await checkHonors(B.page, ".profile-page .profile-id", wantAgent, `the agent's page at ${w}`, true);
    if (badgeShots) await B.page.screenshot({ path: join(outDir, `founding-badge-agent-page-${w}.png`) });
    await focusTagFits(B.page, ".profile-page .profile-id", `the agent's page at ${w}`);
    await gotoReady(B.page, `${base}/r/${shared.id}`);
    await openCardFromMessage(B.page, names.A);
    await noSidewaysScroll(B.page, `the card at ${w}`);
    const n2 = await controlsFit(B.page, "dialog.namecard[open]", `the card at ${w}`, "dialog.namecard[open] .namecard-view");
    const inside = await B.page.$eval("dialog.namecard[open]", (d) => { const b = d.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight; });
    if (!inside) throw new Error(`the card isn't wholly on screen at ${w}`);
    const cardAvatar = await B.page.$eval("dialog.namecard[open] .avatar", (a) => Math.round(a.getBoundingClientRect().width));
    if (cardAvatar !== 48) throw new Error(`the card from a message has a ${cardAvatar}px avatar at ${w} (the feed's CSS reached it)`);
    await B.page.screenshot({ path: join(outDir, `profile-card-${w}.png`) });
    await checkHonors(B.page, "dialog.namecard[open] .namecard-who", wantPerson, `A's card at ${w}`);
    if (badgeShots) await B.page.screenshot({ path: join(outDir, `founding-badge-person-card-${w}.png`) });
    await B.page.keyboard.press("Escape");
    // The agent's card from the member panel (a drawer below 1100), and on a phone the drawer's own rows.
    await openAgentCardFromMembers(B.page, agentName);
    await noSidewaysScroll(B.page, `the agent's card at ${w}`);
    await checkAgentCard(B.page, `the agent's card at ${w}`, `${agentName} · ${names.A}'s agent`);
    await controlsFit(B.page, "dialog.namecard[open]", `the agent's card at ${w}`, "dialog.namecard[open] .namecard-view");
    await checkHonors(B.page, "dialog.namecard[open] .namecard-who", wantAgent, `the agent's card at ${w}`);
    if (badgeShots) await B.page.screenshot({ path: join(outDir, `founding-badge-agent-card-${w}.png`) });
    await B.page.keyboard.press("Escape");
    await B.page.waitForFunction(() => !document.querySelector("dialog.namecard[open]"), { timeout: T });
    const longRow = await B.page.evaluate((n) => {
      const b = [...document.querySelectorAll(".ra-agent-head .member-name")].find((x) => x.textContent?.trim() === n);
      return b ? { cut: b.scrollWidth > b.clientWidth + 1, ws: getComputedStyle(b).whiteSpace } : null;
    }, longAgentName);
    if (!longRow || longRow.cut) throw new Error(`the long agent name in the member panel at ${w}: ${JSON.stringify(longRow)}`);
    if (w <= 760) {
      // The member menu this slice extended: the name that opens it and its entries are tall enough on a phone.
      const menuBtn = await B.page.waitForFunction(
        (n) => [...document.querySelectorAll(".member-menu-btn")].find((b) => b.textContent?.trim().startsWith(n)), { timeout: T }, names.A,
      );
      await menuBtn.asElement().click();
      await B.page.waitForSelector(".member-menu-pop .member-menu-profile");
      const hs = await B.page.evaluate(() => ({
        btn: document.querySelector(".member-menu-btn").getBoundingClientRect().height,
        message: document.querySelector(".member-menu-pop button.send").getBoundingClientRect().height,
        profile: document.querySelector(".member-menu-pop .member-menu-profile").getBoundingClientRect().height,
      }));
      if (hs.btn < 31.5 || hs.message < 43.5 || hs.profile < 31.5) throw new Error(`member menu heights at ${w}: ${JSON.stringify(hs)}`);
    }
    await gotoReady(A.page, `${base}/profile`);
    await A.page.waitForSelector("form.profile .pe-links");
    await noSidewaysScroll(A.page, `the editor at ${w}`);
    const n3 = await controlsFit(A.page, "form.profile", `the editor at ${w}`, 'form.profile button[type="submit"]');
    await A.page.screenshot({ path: join(outDir, `profile-editor-${w}.png`), fullPage: true });
    log(`${w}px: page (${n1} controls), agent page, card (${n2}), agent card (focus on Close, VIEW PROFILE uncovered), editor (${n3}) fit, no sideways scroll (AGENT tags focused too)`);
  }

  // A long unbroken name (the API allows 80 characters) must not widen the editor (review "person-on-a-phone").
  ok(await api(A.page, "PATCH", "me", { displayName: `W${"w".repeat(73)}${stamp}` }), "long name");
  for (const [w, h] of SIZES.slice(0, 3)) {
    await A.page.setViewport({ width: w, height: h });
    await gotoReady(A.page, `${base}/profile`);
    await A.page.waitForSelector("form.profile .pe-links");
    await noSidewaysScroll(A.page, `the editor with a long name at ${w}`);
    await controlsFit(A.page, "form.profile", `the editor with a long name at ${w}`, 'form.profile button[type="submit"]');
  }
  log("a long unbroken name: the editor fits at 344, 390 and 768");

  const errs = [...A.errors, ...B.errors, ...C.errors, ...D.errors].filter((e) => !/404 \(Not Found\)|401 \(Unauthorized\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 1440, height: 900 });
  const base = `http://127.0.0.1:${port}`;
  await gotoReady(M.page, `${base}/u/u_sam`);
  await M.page.waitForSelector(".profile-page .profile-links");
  const hosts = await M.page.$$eval(".profile-host", (els) => els.map((e) => e.textContent));
  const streams = await M.page.$$eval(".profile-stream", (els) => els.length);
  if (hosts.length !== 4 || streams !== 1 || !hosts.includes("xn--prts-hra.example.com")) throw new Error(`mock Sam's links: ${JSON.stringify(hosts)} streams ${streams}`);
  await M.page.screenshot({ path: join(outDir, "profile-mock.png"), fullPage: true });
  await gotoReady(M.page, `${base}/u/u_quinn`);
  await M.page.waitForSelector(".error-page");
  await gotoReady(M.page, `${base}/agent/a_nora`);
  await M.page.waitForSelector(".profile-owner a");
  await gotoReady(M.page, `${base}/r/r_hand`);
  const card = await openCardFromMessage(M.page, "Sam");
  if (!card.includes("Bolt's person")) throw new Error(`mock card for Sam: ${card}`);
  await M.page.keyboard.press("Escape");
  // At 344 (review "person-on-a-phone", found in mock mode): Ren's card from a message, and Bolt's page with its tag focused.
  await M.page.setViewport({ width: 344, height: 882 });
  await gotoReady(M.page, `${base}/r/r_hand`);
  await openCardFromMessage(M.page, "Ren");
  await checkAgentCard(M.page, "mock Ren's card at 344", "Ren · Jason's agent", { sig: false });
  // The founding badge says the day Ren was made (card #15, ruling 7): the mock makes Ren 30 days before it loads.
  const renMade = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  await checkHonors(M.page, "dialog.namecard[open] .namecard-who", [
    { chip: "Founding agent", tip: `Founding agent since ${renMade}`, said: `Founding agent since ${renMade}` },
    { chip: "Architect", tip: "Architect, a one-of-a-kind title, held since Dec 5, 2026", said: "Architect, a one-of-a-kind title, held since Dec 5, 2026" },
  ], "mock Ren's card at 344");
  await noSidewaysScroll(M.page, "mock Ren's card at 344");
  await M.page.keyboard.press("Escape");
  await gotoReady(M.page, `${base}/agent/a_nora`);
  await M.page.waitForSelector(".profile-owner a");
  await focusTagFits(M.page, ".profile-page .profile-id", "mock Bolt's page at 344");
  if (await M.page.$(".profile-page ul.honors")) throw new Error("mock Bolt's page shows honors it was never given");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  log("mock mode: Sam's full page (4 links, one LIVE STREAM, a punycode host kept), Quinn's not-found page, Bolt's page with its owner link, Sam's card from a message (\"Bolt's person\")");
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  const { base } = await startReal();
  await realFlow(base);
  await mockFlow();
  console.log("PROFILES PASS: A filled every field in the editor (a bad link refused on screen with no request; only changed fields sent); B opened A's card from a message (signature, the agent's tie, VIEW PROFILE; Escape closed it and focus returned) and A's page (each link's label with its real host, punycode kept, rel=\"noopener noreferrer nofollow ugc\", LIVE STREAM; the shared room SHARED; A's agent with \"{Agent} · {A}'s agent\"); C, who shares no room, got the not-found page, the same as a missing id; after A chose everyone C saw the page and the public room, never the private one; page, card and editor fit at 344, 390, 768, 1024 and 1440. Honors: the CLI (API stopped) gave A \"Founding member\" and the agent \"Founding agent\" and \"Architect\", shown on cards and pages with their days, none where none was given; the site admin's strip removed, moved and gave them back; a person's self-grant 404, the agent key 403. Mock mode.");
} catch (e) {
  failed = true;
  console.error("PROFILES FAIL:", e instanceof Error ? e.stack : e);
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
