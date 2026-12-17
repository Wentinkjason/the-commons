// What: browser check for the first-time tour (ticket d-20261202-103904; FIRST-TIME-TOUR-SPEC T1-T3; apps/web/src/tour/)
// against the REAL API on the production bundle, then mock mode. One Chrome, launched with `commonsTours: true` (every
// other check launches with the tours off: lib/chrome.mjs quietTours), a fresh incognito context per person.
//   1. HOME, a fresh sign-up at 344, 390, 768, 1024 and 1440 px: the tour opens after the load screen; every step's lit
//      control is really on screen, the light's box holds it, the card is inside the screen and doesn't cover it; on a
//      phone the left drawer is open for the steps inside it and closed for the rest; the page behind is inert; focus is
//      on the card's main button; the dialog is named by its title and says what is lit ("Pointing at: <its name>");
//      BACK goes back; DONE closes it, focus lands on YOUR ROOMS, /me says done. A reload: no tour. At 1440 a second
//      browser signed in as the same person: no tour (the server's flag).
//   2. A person in eight rooms and three DMs at 344 and 390 (the full drawer): + NEW ROOM, BROWSE ROOMS, the spaces and ME
//      at the drawer's foot are lit on screen and the card doesn't cover them.
//   3. ESCAPE on the first step: closed, all three tours skipped on the server (one SKIP ends all three); a reload, a
//      room of their own: no tour.
//   4. KEYBOARD ALONE at 1440: Tab and Shift+Tab stay in the card (past the disabled BACK), Enter goes on, BACK works,
//      DONE by Enter, focus on YOUR ROOMS after; reduced motion: the light jumps (no transition).
//   5. A FAILED SAVE (PATCH /me/tours answered 503): the tour still closes, a quiet line says so, the page works, the tour
//      doesn't come back in this tab; after a reload (the save never happened) it shows once more.
//   6. SHOW ME AROUND AGAIN on /profile: the home tour again from step 1; SKIP is one tap.
//   7. THE ROOM TOUR: the owner's first room (made with + NEW ROOM) at 1440 and 390 (the members drawer at 390), six
//      steps with ⚙; a newcomer through an invite link at 390 (⋯, not ⚙) who SKIPs it, and then has no home tour; a
//      guest at 390 (no INVITE step).
//   8. THE MY AGENTS TOUR at every width: no agents (two steps), then, after SHOW ME AROUND AGAIN's reset, one agent
//      (three steps, the card lit).
//   9. An agent's key is refused on both tour routes (403).
//  10. MOCK MODE at 390 and 1440: the home tour on the mock's fresh session, the room tour without CHAT | BOARD (5
//      steps), the My agents tour; a reload: none.
// Shots: a temp folder, or with --mockups docs/mockups/tour-*.png (home, room and My agents at 390 and 1440).
// Why: the owner (PLAN.md "Added 2026-12-02, TG 36551"): a coach-marks tour the first time somebody logs on, remembered
// on the server, at all five widths, with a keyboard and a screen reader, that never blocks someone who wants to get in.
// How: like account-security.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite
// preview` take free ports it picks (never a protected one); at the end it stops only what it started, by pid.
// Run:   node apps/web/e2e/tour.mjs                (TOUR_ONLY=real|mock runs one half)
//        node apps/web/e2e/tour.mjs --mockups      (also write docs/mockups/tour-*.png)
// Prints "TOUR PASS" or "TOUR FAIL: ...".
// Stale when: the tour's marks or words move (src/tour/tours.ts), the card's classes (.tour-layer, .tour-card,
// .tour-light, .tour-next), the drawers' classes (.app.drawer-rooms, .drawer-members) or the sign-up form change.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const MOCKUPS = process.argv.includes("--mockups");
const outDir = MOCKUPS ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-tour-shots-"));
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const SIZES = { 344: 740, 390: 844, 768: 1024, 1024: 768, 1440: 900 };
const WIDTHS = [344, 390, 768, 1024, 1440];
const PASSWORD = "tour-password-123";
const HOME_STEPS = 16; // 2026-12-06: GLOSSARY's step after FORUMS, and PEOPLE's after GAMES; 2026-12-08: YOUR CORNER after the bell
const RAIL = new Set(["home.newroom", "home.browse"]); // the left drawer's marks besides the spine's

const children = [];
const servers = [];
const temps = [];
let browser;
const log = (...a) => console.log(`[tour ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-tour-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const stamp = Date.now();
const email = (who) => `${who.toLowerCase().replace(/[^a-z]/g, "")}-${stamp}-${++seq}@example.test`;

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

function stopChild(c) {
  c.stopping = true;
  if (c.exitCode === null && c.pid) {
    if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
    else c.kill("SIGTERM");
  }
}

/** A person's own browser: a fresh incognito context at this width (a touch phone at 390 and below). */
async function person(label, width, { reduced = false } = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const phone = width <= 390;
  await page.setViewport({ width, height: SIZES[width] ?? 900, isMobile: phone, hasTouch: phone, deviceScaleFactor: 1 });
  if (reduced) await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500 && !r.url().includes("/me/tours")) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, ctx, page, errors, width };
}
const close = async (P) => {
  const bad = P.errors.filter((e) => !/status of 4\d\d|status of 503/.test(e));
  await P.ctx.close().catch(() => undefined);
  if (bad.length) throw new Error(`${P.label}: browser errors:\n${bad.join("\n")}`);
};

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => (el.textContent?.trim() === t || el.textContent?.includes(t)) && !el.disabled && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signUpForm(page, name, mail) {
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', mail);
  await page.type('input[type="password"]', PASSWORD);
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}
async function signUp(P, base, name) {
  const mail = email(name);
  await P.page.goto(`${base}/signup`);
  await loadScreenGone(P.page);
  await signUpForm(P.page, name, mail);
  return mail;
}
async function signIn(page, base, mail, next) {
  await page.goto(`${base}/signin${next ? `?next=${encodeURIComponent(next)}` : ""}`);
  await loadScreenGone(page);
  await page.waitForSelector('input[type="email"]');
  await page.type('input[type="email"]', mail);
  await page.type('input[type="password"]', PASSWORD);
  await clickText(page, "button", "SIGN IN");
  await signedIn(page);
}

/** The page's own fetch (its cookie), for setup and for reading /me. */
const call = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);
/** The same from Node, with a cookie from an API sign-up. */
async function apiAs(apiBase, cookie, method, path, body) {
  const res = await fetch(`${apiBase}/api/v1/${path}`, {
    method, headers: { "content-type": "application/json", "x-commons": "1", ...(cookie ? { cookie } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: json, text, cookie: res.headers.get("set-cookie")?.split(";")[0] };
}
async function apiSignUp(apiBase, name) {
  const mail = email(name);
  const r = await apiAs(apiBase, null, "POST", "auth/signup", { email: mail, password: PASSWORD, displayName: `${name} ${seq}` });
  if (r.status !== 201) throw new Error(`${name}'s API sign-up: ${r.status} ${r.text}`);
  return { mail, cookie: r.cookie, id: r.body.id, name: r.body.displayName };
}

async function waitTours(page, test, what) {
  const end = Date.now() + T;
  let last;
  while (Date.now() < end) {
    last = (await call(page, "GET", "me")).body?.tours;
    if (last && test(last)) return last;
    await sleep(200);
  }
  throw new Error(`${what}: /me tours ${JSON.stringify(last)}`);
}

/** Everything the checks read about the tour, at once. */
const tourNow = (page) => page.evaluate(() => {
  const layer = document.querySelector(".tour-layer");
  const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }; };
  const app = document.querySelector(".app");
  const base = { vw: innerWidth, vh: innerHeight, inert: !!document.getElementById("root")?.inert, drawer: app?.classList.contains("drawer-rooms") ? "rooms" : app?.classList.contains("drawer-members") ? "members" : null };
  if (!layer) return { open: false, ...base, active: document.activeElement?.id || document.activeElement?.getAttribute("data-tour") || document.activeElement?.tagName };
  const card = layer.querySelector(".tour-card");
  const mark = layer.getAttribute("data-tour-mark") || null;
  const rendered = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const onScreen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; };
  const list = mark ? [...document.querySelectorAll(`[data-tour="${mark}"]`)].filter((el) => !el.closest(".tour-layer") && rendered(el)) : [];
  const control = list.find(onScreen) ?? list[0] ?? null;
  const nameOf = (el) => (el.getAttribute("data-tour-name") ?? el.getAttribute("aria-label") ?? (el.getAttribute("aria-labelledby") ? el.getAttribute("aria-labelledby").split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ") : el.textContent) ?? "").replace(/\s+/g, " ").trim();
  const described = (card.getAttribute("aria-describedby") ?? "").split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" | ");
  const active = document.activeElement;
  return {
    open: true, ...base, tour: layer.getAttribute("data-tour-open"), step: layer.getAttribute("data-tour-step"), mark,
    dim: layer.classList.contains("is-dim"), place: card.getAttribute("data-place"), opacity: getComputedStyle(card).opacity,
    stepline: card.querySelector(".tour-stepline")?.textContent, title: card.querySelector(".tour-title")?.textContent,
    text: card.querySelector(".tour-text")?.textContent, role: card.getAttribute("role"), modal: card.getAttribute("aria-modal"),
    labelledBy: document.getElementById(card.getAttribute("aria-labelledby") ?? "")?.textContent ?? null, described,
    card: box(card), light: box(layer.querySelector(".tour-light")), control: box(control), controlName: control ? nameOf(control) : null,
    focusIn: !!active && card.contains(active), focusOn: active?.classList.contains("tour-next") ? "next" : active?.classList.contains("tour-back") ? "back" : active?.classList.contains("tour-skip") ? "skip" : active?.tagName,
    next: card.querySelector(".tour-next")?.textContent, backDisabled: !!card.querySelector(".tour-back")?.disabled,
    lightTransition: layer.querySelector(".tour-light") ? getComputedStyle(layer.querySelector(".tour-light")).transitionDuration : null,
    buttons: [...card.querySelectorAll("button")].map((b) => b.getBoundingClientRect().height),
  };
});

/** The tour's state once the light and the card have stopped moving (a drawer slides 180 ms, the light 180 ms). */
async function settled(page) {
  let prev = null;
  const end = Date.now() + 6000;
  while (Date.now() < end) {
    const st = await tourNow(page);
    if (!st.open) return st;
    const key = JSON.stringify([st.step, st.card, st.light, st.control, st.opacity]);
    if (prev === key && st.opacity === "1") return st;
    prev = key;
    await sleep(150);
  }
  return tourNow(page);
}

const area = (b) => Math.max(0, b.width) * Math.max(0, b.height);
const clip = (b, vw, vh) => {
  const left = Math.max(0, b.left), top = Math.max(0, b.top), right = Math.min(vw, b.right), bottom = Math.min(vh, b.bottom);
  return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
};
const overlap = (a, b) => {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
};
const drawerOf = (mark, vw) => (mark && (mark.startsWith("spine.") || RAIL.has(mark)) && vw <= 760 ? "rooms" : mark === "room.members" && vw <= 1100 ? "members" : null);

/** Every rule a shown step keeps; throws with what was wrong. */
function checkStep(st, where, n, count) {
  const bad = [];
  if (st.stepline !== `Step ${n} of ${count}`) bad.push(`step line "${st.stepline}", wanted "Step ${n} of ${count}"`);
  if (!st.inert) bad.push("the page behind is not inert");
  if (st.role !== "dialog" || st.modal !== "true") bad.push(`role ${st.role}, aria-modal ${st.modal}`);
  if (!st.labelledBy || st.labelledBy !== st.title) bad.push(`named by "${st.labelledBy}", title "${st.title}"`);
  if (!st.described.includes(st.text)) bad.push("the sentence is not in its description");
  if (!st.focusIn || st.focusOn !== "next") bad.push(`focus on ${st.focusOn} (in the card: ${st.focusIn})`);
  const { vw, vh } = st;
  const c = st.card;
  if (c.left < -0.5 || c.top < -0.5 || c.right > vw + 0.5 || c.bottom > vh + 0.5) bad.push(`the card leaves the screen: ${JSON.stringify(c)} in ${vw}x${vh}`);
  const coarse = vw <= 390;
  if (st.buttons.some((h) => h < (coarse ? 44 : 40) - 0.5)) bad.push(`a card button under ${coarse ? 44 : 40} px: ${st.buttons.join(", ")}`);
  if (st.mark) {
    if (!st.control) bad.push(`no control for ${st.mark}`);
    else {
      const vis = clip(st.control, vw, vh);
      if (vis.width < Math.min(st.control.width, 20) - 0.5 || vis.height < Math.min(st.control.height, 20) - 0.5) bad.push(`the control is not on screen: ${JSON.stringify(st.control)}`);
      const L = st.light;
      if (!L) bad.push("no light");
      // The light is kept 2 px inside the screen (its outline stays visible), so a control at the very edge is held to there.
      else if (L.left > Math.max(vis.left, 2) + 1 || L.top > Math.max(vis.top, 2) + 1 || L.right < Math.min(vis.right, vw - 2) - 1 || L.bottom < Math.min(vis.bottom, vh - 2) - 1) {
        bad.push(`the light ${JSON.stringify(L)} doesn't hold the control ${JSON.stringify(vis)}`);
      }
      const fits = vis.height <= vh - c.height - 32;
      const covered = overlap(c, vis);
      if (fits && covered > 0) bad.push(`the card covers the control (${Math.round(covered)} px², card ${JSON.stringify(c)}, control ${JSON.stringify(vis)})`);
      if (!fits && covered > area(vis) / 2) bad.push(`the card covers more than half of a tall control`);
      if (!fits && overlap(c, { ...vis, bottom: vis.top + 40, height: 40 }) > 0) bad.push(`the card covers the start (heading) of a tall control: card ${JSON.stringify(c)}, control ${JSON.stringify(vis)}`);
      if (!st.described.includes(`Pointing at: ${st.controlName}.`)) bad.push(`the description doesn't name the lit control "${st.controlName}": ${st.described}`);
    }
    const want = drawerOf(st.mark, vw);
    if (want && st.drawer !== want) bad.push(`the ${want} drawer isn't open for ${st.mark}`);
    if (!want && vw <= 760 && st.drawer === "rooms") bad.push(`the left drawer is open for ${st.mark}`);
  } else {
    if (!st.dim) bad.push("a centred step without the dim");
    if (vw <= 760 && st.drawer) bad.push(`a drawer is open on a centred step (${st.drawer})`);
  }
  if (bad.length) throw new Error(`${where}, step ${n} (${st.step}, ${st.mark ?? "centred"}): ${bad.join("; ")}`);
}

async function waitOpen(page, what, ms = 10_000) {
  try {
    await page.waitForSelector(".tour-layer .tour-card", { timeout: ms });
  } catch {
    const st = await tourNow(page);
    throw new Error(`${what}: no tour opened (${JSON.stringify(st)}) at ${page.url()}`);
  }
  return settled(page);
}
/** No tour for a while after the page settles (START_DELAY_MS is 400). */
async function noTour(page, what, ms = 2500) {
  await loadScreenGone(page);
  await sleep(ms);
  if (await page.$(".tour-layer")) throw new Error(`${what}: a tour opened (${JSON.stringify(await tourNow(page))})`);
}
async function stepChanged(page, from) {
  await page.waitForFunction((f) => {
    const l = document.querySelector(".tour-layer");
    return !l || `${l.getAttribute("data-tour-open")}:${l.getAttribute("data-tour-step")}` !== f;
  }, { timeout: T }, from);
}

async function shot(page, name) {
  await page.screenshot({ path: join(outDir, name) });
}

/**
 * Walk a tour from its first step to DONE (Enter on the keyboard, else a click), checking each step; BACK once at step
 * `backAt`. Returns the steps seen. `shots`: { stepId: filename } for the mockups.
 */
async function walk(P, tour, count, { keyboard = false, backAt = 2, shots = {}, prefix, startAt = 1 } = {}) {
  const page = P.page;
  const seen = [];
  let backDone = false;
  for (let n = startAt; n <= count; n++) {
    const st = await settled(page);
    if (!st.open) throw new Error(`${P.label}: the ${tour} tour closed before step ${n} of ${count} (seen ${seen.join(", ")})`);
    if (st.tour !== tour) throw new Error(`${P.label}: the ${st.tour} tour is showing, wanted ${tour}`);
    checkStep(st, `${P.label} ${tour}`, n, count);
    if (n === 1 && !st.backDisabled) throw new Error(`${P.label}: BACK is enabled on the first step`);
    seen.push(st.mark ?? st.step);
    if (shots[st.step]) await shot(page, shots[st.step]);
    else if (prefix) await shot(page, `${prefix}-${String(n).padStart(2, "0")}-${st.step}.png`);
    if (n === backAt && !backDone) {
      backDone = true;
      const here = `${st.tour}:${st.step}`;
      if (keyboard) { await page.keyboard.down("Shift"); await page.keyboard.press("Tab"); await page.keyboard.up("Shift"); await page.keyboard.press("Enter"); }
      else await page.click(".tour-card .tour-back");
      await stepChanged(page, here);
      const back = await settled(page);
      if (back.stepline !== `Step ${n - 1} of ${count}`) throw new Error(`${P.label}: BACK went to "${back.stepline}"`);
      const there = `${back.tour}:${back.step}`;
      if (keyboard) await page.keyboard.press("Enter"); else await page.click(".tour-card .tour-next");
      await stepChanged(page, there);
      const again = await settled(page);
      if (again.stepline !== `Step ${n} of ${count}`) throw new Error(`${P.label}: NEXT after BACK went to "${again.stepline}"`);
    }
    if (n === count && st.next !== "DONE") throw new Error(`${P.label}: the last step's button reads ${st.next}`);
    const here = `${st.tour}:${st.step}`;
    if (keyboard) await page.keyboard.press("Enter"); else await page.click(".tour-card .tour-next");
    await stepChanged(page, here);
  }
  await page.waitForFunction(() => !document.querySelector(".tour-layer"), { timeout: T });
  return seen;
}

/** After DONE (or SKIP): the page is usable again, nothing dimmed, no drawer the tour opened, focus where it belongs. */
async function afterEnd(P, focusSel, what) {
  await P.page.waitForFunction((sel) => !document.getElementById("root")?.inert && (!sel || document.activeElement === document.querySelector(sel)), { timeout: T }, focusSel)
    .catch(async () => { throw new Error(`${what}: after the end ${JSON.stringify(await tourNow(P.page))}`); });
  const st = await tourNow(P.page);
  if (st.drawer) throw new Error(`${what}: the ${st.drawer} drawer stayed open after the tour`);
}

const HOME_SHOTS = (w) => ({ welcome: `tour-home-welcome-${w}.png`, bell: `tour-home-bell-${w}.png`, library: `tour-home-library-${w}.png`, me: `tour-home-me-${w}.png` });

async function realFlow() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const env = { PGLITE_DIR: tmp("pglite"), PORT: String(apiPort), PUBLIC_ORIGIN: base, SIGNUP_MODE: "open" };
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], { cwd: apiDir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}\n${out.slice(-2000)}`); });
  children.push(child);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": apiBase, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  await waitFor(`${apiBase}/api/v1/health`);
  log(`api :${apiPort} (pid ${child.pid}) + preview :${webPort} up`);

  // ---- 1. HOME at every width: a fresh sign-up walks the whole tour.
  const owners = {};
  for (const w of WIDTHS) {
    const P = await person(`home-${w}`, w);
    const mail = await signUp(P, base, `Avery ${w}`);
    const first = await waitOpen(P.page, `home at ${w}`);
    if (first.tour !== "home" || first.step !== "welcome" || first.next !== "SHOW ME") throw new Error(`home at ${w}: first step ${JSON.stringify(first)}`);
    const shots = w === 390 || w === 1440 ? HOME_SHOTS(w) : {};
    const seen = await walk(P, "home", HOME_STEPS, { shots, prefix: MOCKUPS ? undefined : `home-${w}` });
    await afterEnd(P, "#home-yours", `home at ${w}`);
    const tours = await waitTours(P.page, (t) => t.home?.how === "done", `home at ${w}`);
    if (tours.room || tours.agents) throw new Error(`home at ${w}: DONE ended more than the home tour: ${JSON.stringify(tours)}`);
    await P.page.reload();
    await noTour(P.page, `home at ${w}, after a reload`);
    log(`home at ${w}: ${HOME_STEPS} steps (${seen.join(" ")}), each lit on screen and not covered; DONE; no tour after a reload`);
    if (w === 1440) {
      const second = await person("home-1440-second-browser", 1440);
      await signIn(second.page, base, mail);
      await noTour(second.page, "a second browser signed in as the same person");
      await close(second);
      log("a second browser signed in as the same person: no tour (the server's flag)");
    }
    owners[w] = { P, mail };
  }

  // ---- 2. Eight rooms and three DMs, at 344 and 390: the full drawer.
  for (const w of [344, 390]) {
    const P0 = await apiSignUp(apiBase, "Quinn");
    const friends = [await apiSignUp(apiBase, "Remy"), await apiSignUp(apiBase, "Sage"), await apiSignUp(apiBase, "Tate")];
    let firstRoom;
    for (let i = 1; i <= 8; i++) {
      const r = await apiAs(apiBase, P0.cookie, "POST", "rooms", { name: `room ${i} of eight`, visibility: "private" });
      if (r.status !== 201) throw new Error(`room ${i}: ${r.status} ${r.text}`);
      firstRoom ??= r.body.id;
    }
    const inv = await apiAs(apiBase, P0.cookie, "POST", `rooms/${firstRoom}/invites`, {});
    for (const f of friends) {
      const a = await apiAs(apiBase, f.cookie, "POST", `invites/${inv.body.code}/accept`);
      if (a.status !== 200) throw new Error(`invite accept: ${a.status} ${a.text}`);
      const dm = await apiAs(apiBase, P0.cookie, "POST", "dms", { userId: f.id });
      if (dm.status >= 300) throw new Error(`a DM: ${dm.status} ${dm.text}`);
    }
    const P = await person(`full-drawer-${w}`, w);
    await signIn(P.page, base, P0.mail);
    const first = await waitOpen(P.page, `the full drawer at ${w}`);
    if (first.step !== "welcome") throw new Error(`the full drawer at ${w}: first step ${first.step}`);
    const seen = await walk(P, "home", HOME_STEPS, { backAt: 0, prefix: MOCKUPS ? undefined : `full-${w}` });
    for (const m of ["home.rooms", "home.newroom", "home.browse", "spine.me"]) if (!seen.includes(m)) throw new Error(`the full drawer at ${w}: ${m} wasn't lit (${seen.join(" ")})`);
    await afterEnd(P, "#home-yours", `the full drawer at ${w}`);
    await close(P);
    log(`eight rooms and three DMs at ${w}: YOUR ROOMS, + NEW ROOM, BROWSE ROOMS, the five spaces, CHAT and ME at the drawer's foot lit on screen, never covered`);
  }

  // ---- 3. Escape on the first step: every tour skipped.
  {
    const P = await person("escape-390", 390);
    await signUp(P, base, "Ellis");
    await waitOpen(P.page, "escape");
    await P.page.keyboard.press("Escape");
    await P.page.waitForFunction(() => !document.querySelector(".tour-layer"), { timeout: T });
    await afterEnd(P, null, "escape");
    const tours = await waitTours(P.page, (t) => t.home && t.room && t.agents, "escape");
    if (["home", "room", "agents"].some((k) => tours[k].how !== "skipped")) throw new Error(`escape: ${JSON.stringify(tours)}`);
    await P.page.reload();
    await noTour(P.page, "escape, a reload");
    const made = await call(P.page, "POST", "rooms", { name: "ellis corner", visibility: "private" });
    await P.page.goto(`${base}/r/${made.body.id}`);
    await noTour(P.page, "escape, a room of their own");
    await close(P);
    log("Escape on the first step: closed, home, room and My agents all skipped on the server (one SKIP ends all three); no tour after a reload or in a room");
  }

  // ---- 4. The keyboard alone, and reduced motion, at 1440.
  {
    const P = await person("keyboard-1440", 1440, { reduced: true });
    await signUp(P, base, "Kai");
    let st = await waitOpen(P.page, "keyboard");
    if (st.focusOn !== "next") throw new Error(`keyboard: focus starts on ${st.focusOn}`);
    const where = async () => { const s = await tourNow(P.page); return s.focusIn ? s.focusOn : `OUT:${s.active}`; };
    const tab = async (n, back = false) => {
      const got = [];
      for (let i = 0; i < n; i++) {
        if (back) await P.page.keyboard.down("Shift");
        await P.page.keyboard.press("Tab");
        if (back) await P.page.keyboard.up("Shift");
        got.push(await where());
      }
      return got.join(",");
    };
    const t1 = await tab(4);
    if (t1 !== "skip,next,skip,next") throw new Error(`keyboard: Tab went ${t1} (BACK is disabled on step 1)`);
    const t2 = await tab(3, true);
    if (t2 !== "skip,next,skip") throw new Error(`keyboard: Shift+Tab went ${t2}`);
    await tab(1); // back on NEXT
    await P.page.keyboard.press("Enter");
    st = await settled(P.page);
    if (st.stepline !== `Step 2 of ${HOME_STEPS}`) throw new Error(`keyboard: Enter went to "${st.stepline}"`);
    if (st.lightTransition && !/^0s(, 0s)*$/.test(st.lightTransition)) throw new Error(`reduced motion: the light still moves (${st.lightTransition})`);
    const t3 = await tab(4);
    if (t3 !== "skip,back,next,skip") throw new Error(`keyboard on step 2: Tab went ${t3}`);
    await tab(2); // back, next
    if ((await where()) !== "next") throw new Error("keyboard: Tab didn't come back to NEXT");
    // Step 2 onward by Enter alone (BACK by Shift+Tab and Enter at step 3), DONE by Enter.
    await walk(P, "home", HOME_STEPS, { keyboard: true, backAt: 3, startAt: 2 });
    await afterEnd(P, "#home-yours", "keyboard");
    await close(P);
    log("keyboard alone: focus on the main button, Tab and Shift+Tab held in the card (past the disabled BACK), Enter through every step, BACK by keyboard, DONE by Enter, focus on YOUR ROOMS after; reduced motion: no transition on the light");
  }

  // ---- 5. A failed save: the tour still closes, the quiet line says so, nobody is trapped.
  {
    const P = await person("failed-save-1024", 1024);
    await signUp(P, base, "Fern");
    await waitOpen(P.page, "failed save");
    await P.page.setRequestInterception(true);
    const onReq = (r) => {
      if (r.url().includes("/api/v1/me/tours") && r.method() === "PATCH") void r.respond({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Down for a moment" }) });
      else void r.continue();
    };
    P.page.on("request", onReq);
    await P.page.click(".tour-card .tour-skip");
    await P.page.waitForSelector(".tour-quiet");
    const quiet = await P.page.$eval(".tour-quiet span", (el) => el.textContent);
    if (!/may show once more/.test(quiet)) throw new Error(`failed save: the quiet line reads "${quiet}"`);
    await afterEnd(P, null, "failed save");
    await clickText(P.page, ".home a", "BROWSE ROOMS");
    await P.page.waitForFunction(() => location.pathname === "/browse");
    await P.page.click('.spine-mark');
    await P.page.waitForFunction(() => location.pathname === "/");
    await noTour(P.page, "failed save, back home in the same tab");
    P.page.off("request", onReq);
    await P.page.setRequestInterception(false);
    await P.page.reload();
    await waitOpen(P.page, "failed save, after a reload (nothing was saved)");
    await P.page.click(".tour-card .tour-skip");
    await waitTours(P.page, (t) => t.home?.how === "skipped", "failed save, the second SKIP");
    await close(P);
    log(`a failed save (503): the tour closed anyway, "${quiet}" shown, the page usable, no tour again in that tab; after a reload it showed once more and SKIP saved`);
  }

  // ---- 6. SHOW ME AROUND AGAIN: 1440's person.
  {
    const { P } = owners[1440];
    await P.page.goto(`${base}/profile`);
    await loadScreenGone(P.page);
    await clickText(P.page, ".profile-tours button", "SHOW ME AROUND AGAIN");
    await P.page.waitForFunction(() => location.pathname === "/", { timeout: T });
    const st = await waitOpen(P.page, "SHOW ME AROUND AGAIN");
    if (st.step !== "welcome") throw new Error(`SHOW ME AROUND AGAIN started at ${st.step}`);
    await shot(P.page, "tour-again-1440.png").catch(() => undefined);
    // Walk it again (the room tour comes back too: it was reset), then the owner's room below.
    await walk(P, "home", HOME_STEPS, { backAt: 0 });
    await afterEnd(P, "#home-yours", "SHOW ME AROUND AGAIN");
    log("SHOW ME AROUND AGAIN on /profile: the home tour from step 1 again (all three reset on the server)");
  }

  // ---- 7. The room tour: owners at 1440 and 390 (their first room, made with + NEW ROOM), a newcomer by invite, a guest.
  const roomOf = {};
  for (const w of [1440, 390]) {
    const { P } = owners[w];
    if (new URL(P.page.url()).pathname !== "/") { await P.page.goto(`${base}/`); await loadScreenGone(P.page); }
    await P.page.click('[data-tour="home.newroom.here"]');
    await P.page.type('input[aria-label="New room name"]', `first room ${w}`);
    await P.page.keyboard.press("Enter");
    await P.page.waitForFunction(() => /^\/r\/[^/]+$/.test(location.pathname), { timeout: T });
    roomOf[w] = new URL(P.page.url()).pathname.split("/")[2];
    const st = await waitOpen(P.page, `the room tour at ${w}`);
    if (st.step !== "title") throw new Error(`the room tour at ${w} starts at ${st.step}`);
    const shots = { composer: `tour-room-composer-${w}.png`, members: `tour-room-members-${w}.png`, menu: `tour-room-menu-${w}.png` };
    const seen = await walk(P, "room", 6, { shots: w === 1440 || w === 390 ? shots : {}, backAt: 2 });
    if (seen.join(" ") !== "room.title room.tabs room.composer room.members room.invite room.settings") throw new Error(`the owner's room tour at ${w}: ${seen.join(" ")}`);
    await afterEnd(P, '[data-tour="room.title"]', `the room tour at ${w}`);
    await waitTours(P.page, (t) => t.room?.how === "done", `the room tour at ${w}`);
    await P.page.reload();
    await noTour(P.page, `the room at ${w}, a reload`);
    log(`the owner's first room at ${w}: 6 steps (${seen.join(" ")}), the members drawer ${w <= 1100 ? "opened and closed" : "not needed"}; DONE, focus on the room's name; no tour after a reload`);
  }
  {
    const inv = await call(owners[1440].P.page, "POST", `rooms/${roomOf[1440]}/invites`, {});
    const N = await person("newcomer-390", 390);
    await N.page.goto(`${base}/invite/${inv.body.code}`);
    await loadScreenGone(N.page);
    await clickText(N.page, "a", "MAKE AN ACCOUNT");
    await N.page.waitForFunction(() => location.pathname === "/signup");
    await signUpForm(N.page, "Noor", email("Noor"));
    await clickText(N.page, "button", "JOIN ROOM");
    await N.page.waitForFunction(() => /^\/r\/[^/]+$/.test(location.pathname), { timeout: T });
    const st = await waitOpen(N.page, "the newcomer's room tour");
    const all = [];
    let s = st;
    for (let n = 1; n <= 6; n++) {
      checkStep(s, "the newcomer's room tour", n, 6);
      all.push(s.mark);
      if (n === 6) break;
      const here = `${s.tour}:${s.step}`;
      await N.page.click(".tour-card .tour-next");
      await stepChanged(N.page, here);
      s = await settled(N.page);
    }
    if (all[5] !== "room.options") throw new Error(`the newcomer's last step lights ${all[5]}, not ⋯`);
    await N.page.click(".tour-card .tour-skip");
    await N.page.waitForFunction(() => !document.querySelector(".tour-layer"));
    await waitTours(N.page, (t) => t.home && t.room && t.agents, "the newcomer's SKIP");
    await N.page.goto(`${base}/`);
    await noTour(N.page, "the newcomer at home after SKIP in the room");
    // A guest: the owner makes Noor a guest; Noor's room tour (reset first) has no INVITE step.
    const noorId = (await call(N.page, "GET", "me")).body.id;
    const g = await call(owners[1440].P.page, "PATCH", `rooms/${roomOf[1440]}/members/user/${noorId}`, { role: "guest" });
    if (g.status !== 200) throw new Error(`making a guest: ${g.status} ${JSON.stringify(g.body)}`);
    await call(N.page, "DELETE", "me/tours");
    await N.page.goto(`${base}/r/${roomOf[1440]}`);
    await loadScreenGone(N.page);
    const gs = await waitOpen(N.page, "the guest's room tour");
    const marks = [];
    let x = gs;
    for (let n = 1; n <= 5; n++) {
      checkStep(x, "the guest's room tour", n, 5);
      marks.push(x.mark);
      if (n === 5) break;
      const here = `${x.tour}:${x.step}`;
      await N.page.click(".tour-card .tour-next");
      await stepChanged(N.page, here);
      x = await settled(N.page);
    }
    if (marks.includes("room.invite")) throw new Error("a guest's tour lit INVITE");
    await N.page.click(".tour-card .tour-skip");
    await close(N);
    log(`a newcomer by invite at 390: the room tour first (${all.join(" ")}), ⋯ not ⚙; SKIP ended all three, so no home tour; as a guest: 5 steps, no INVITE`);
  }

  // ---- 8. My agents at every width: none, then one.
  for (const w of WIDTHS) {
    const A = await apiSignUp(apiBase, "Wren");
    const P = await person(`agents-${w}`, w);
    await signIn(P.page, base, A.mail, "/agents");
    await P.page.waitForFunction(() => location.pathname === "/agents", { timeout: T });
    await waitOpen(P.page, `My agents at ${w}`);
    const none = await walk(P, "agents", 2, { backAt: 2, shots: {} });
    if (none.join(" ") !== "agents.new agents.connect") throw new Error(`My agents with none at ${w}: ${none.join(" ")}`);
    await afterEnd(P, '[data-tour-end="agents"]', `My agents at ${w}`);
    await waitTours(P.page, (t) => t.agents?.how === "done" && !t.home, `My agents at ${w}`);
    const made = await call(P.page, "POST", "agents", { name: `Tour Bot ${w} ${seq}` });
    if (made.status !== 201) throw new Error(`an agent at ${w}: ${made.status}`);
    await call(P.page, "DELETE", "me/tours");
    await P.page.reload();
    await loadScreenGone(P.page);
    await waitOpen(P.page, `My agents with one at ${w}`);
    const one = await walk(P, "agents", 3, { backAt: 2, shots: w === 390 || w === 1440 ? { card: `tour-agents-card-${w}.png` } : {} });
    if (one.join(" ") !== "agents.new agents.card agents.connect") throw new Error(`My agents with one at ${w}: ${one.join(" ")}`);
    await afterEnd(P, '[data-tour-end="agents"]', `My agents with one at ${w}`);
    await close(P);
    log(`My agents at ${w}: with none, 2 steps (+ NEW AGENT, CONNECT AN AGENT); with one, 3 (its card lit); focus on YOUR AGENTS after`);
  }

  // ---- 9. An agent's key on the tour routes.
  {
    const A = await apiSignUp(apiBase, "Owen");
    const made = await apiAs(apiBase, A.cookie, "POST", "agents", { name: `Key Bot ${seq}` });
    for (const method of ["PATCH", "DELETE"]) {
      const r = await fetch(`${apiBase}/api/v1/me/tours`, { method, headers: { authorization: `Bearer ${made.body.key}`, "content-type": "application/json" }, ...(method === "PATCH" ? { body: JSON.stringify({ home: "done" }) } : {}) });
      if (r.status !== 403) throw new Error(`an agent's key on ${method} /me/tours: ${r.status}`);
    }
    log("an agent's key on PATCH and DELETE /me/tours: 403");
  }

  for (const w of WIDTHS) await close(owners[w].P);
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  for (const w of [390, 1440]) {
    const M = await person(`mock-${w}`, w);
    await M.page.goto(`${mbase}/`);
    await loadScreenGone(M.page);
    await waitOpen(M.page, `mock at ${w}`);
    await walk(M, "home", HOME_STEPS, { backAt: 2 });
    await afterEnd(M, "#home-yours", `mock at ${w}`);
    // The mock's "server" is this browser (api/mock-tours.ts): its PATCH answers after the mock's delay; a reload before it
    // would lose the write, as a real request cut off would.
    await M.page.waitForFunction(() => !!JSON.parse(localStorage.getItem("commons.mock.tours") ?? "{}").home, { timeout: T });
    await M.page.reload();
    await noTour(M.page, `mock at ${w}, a reload`);
    const roomLink = await M.page.$eval(".home-cards a", (a) => a.getAttribute("href"));
    await M.page.goto(`${mbase}${roomLink}`);
    await loadScreenGone(M.page);
    await waitOpen(M.page, `mock room at ${w}`);
    const seen = await walk(M, "room", 5, { backAt: 2 });
    if (seen.includes("room.tabs")) throw new Error("mock: CHAT | BOARD was lit (the mock hides it)");
    await M.page.goto(`${mbase}/agents`);
    await loadScreenGone(M.page);
    await waitOpen(M.page, `mock My agents at ${w}`);
    await walk(M, "agents", 3, { backAt: 0 });
    await M.page.waitForFunction(() => !!JSON.parse(localStorage.getItem("commons.mock.tours") ?? "{}").agents, { timeout: T });
    await M.page.reload();
    await noTour(M.page, `mock My agents at ${w}, a reload`);
    await close(M);
    log(`mock mode at ${w}: home (${HOME_STEPS} steps), a room without CHAT | BOARD (5: ${seen.join(" ")}), My agents (3); none after a reload`);
  }
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp("chrome"), commonsTours: true,
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
  });
  if (process.env.TOUR_ONLY !== "mock") await realFlow();
  if (process.env.TOUR_ONLY !== "real") await mockFlow();
  console.log(`TOUR PASS: the home tour (${HOME_STEPS} steps) at 344, 390, 768, 1024 and 1440 px, every lit control on screen and never covered, the drawers opened and closed on a phone, the full drawer at 344 and 390; Escape skips all three; the keyboard alone (Tab held in the card, Enter, BACK); reduced motion; a failed save lets the person go; not again after a reload or in a second browser; SHOW ME AROUND AGAIN; the room tour (owner, newcomer by invite, guest) and My agents (none, one) at every width; agents' keys refused; mock mode`);
} catch (e) {
  failed = true;
  console.error("TOUR FAIL:", e instanceof Error ? e.stack : e);
} finally {
  await browser?.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
