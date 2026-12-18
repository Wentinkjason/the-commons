// What: browser check for a room's one header (walk card #39, 2026-12-17) against the REAL dev API, where the header also
// holds the CHAT | BOARD | DOCS | POLLS switch (the mock hides it). Avery, the room's OWNER, opens a short-named room and
// one with a 24-character name on CHAT, BOARD, DOCS and POLLS at 344, 390, 768, 1024, 1280 and 1440 px. On every one:
// the switch's four links, PRIVATE, + INVITE, + ADD MY AGENT, the settings gear, the pop-out and the bell are wholly on
// screen (none clipped by the window or the header), no two of them overlap, the page doesn't scroll sideways, and the
// switch is reachable (its links on screen, not covered). The name may end in "…" by design (its title holds it whole);
// the check prints how much of it shows. Header tidy (2026-12-17): the buttons and the switch sit on at most two rows
// from 901 px (it fails on the old three, + AGENT alone on the last at 1024 and 1280 with the long name) and three
// below, PRIVATE is in words from 901, + INVITE reads "+ INVITE" and the members button "<n> MEMBER(S)" wherever drawn.
// Why: the team lead (2026-12-17): every header shot so far was the mock, which hides the switch; on the real site the
// header holds that too, and a crowded header at 1024 to 1440 would clip or overlap.
// How: like polls.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR, SIGNUP_MODE=open) and
// `vite preview` of the real bundle take free ports it picks (never a protected one); Chrome runs headless on a
// throwaway profile, signed in once (the API limits sign-ins per address) and resized for each width; at the end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/room-head-real.mjs   (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: shots room-head-real-<short|long>-<tab>-<size>.png in ROOM_HEAD_OUT, or a temp folder (never committed).
// Prints "ROOM HEAD REAL PASS" or "ROOM HEAD REAL FAIL: ...".
// What makes it stale: the header's class names (.room-tabs, .vis-tag, .invite-btn, .ra-door-btn, .roommenu-btn,
// .float-pop, .nbell-btn, .members-btn, .menu-btn), or the API's sign-up and room routes.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs";
import { cutsceneGone, gotoReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.env.ROOM_HEAD_OUT || mkdtempSync(join(tmpdir(), "commons-room-head-real-shots-"));
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8794, 8795, 8831, 8080, 8790, 8792, 8796]);
const PASSWORD = "room-head-check-password-123";
// A size is "<width>" (height 844 under 760 px, else 900) or "<width>x<height>": 844x390 is a phone held sideways.
const SIZES = (process.env.ROOM_HEAD_WIDTHS || "344,390,768,844x390,1024,1280,1440").split(",").map((s) => {
  const [w, h] = s.split("x").map(Number);
  return { width: w, height: h || (w < 760 ? 844 : 900), label: h ? s : String(w) };
});
const WIDTHS = SIZES.map((s) => s.label);
const TABS = [["chat", ""], ["board", "/board"], ["docs", "/docs"], ["polls", "/polls"]];
const LONG = "friday-build-night-crew1"; // 24 characters
/** Every header control that must be wholly on screen, never overlapping another. */
const MUST = { "PRIVATE": ".vis-tag", "CHAT | BOARD | DOCS | POLLS": ".room-tabs", "+ INVITE": ".invite-btn", "+ ADD MY AGENT": ".ra-door-btn", "gear": ".roommenu-btn", "bell": ".nbell-btn" };
/** Also checked for overlap when drawn (the ☰ and the members button come and go with the width). */
const MAYBE = { "☰": ".menu-btn", "members": ".members-btn", "name": ".head-title .name", "pop-out": ".float-pop" }; // pop-out: none on a phone (FloatingChat.tsx)

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[room-head-real ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-rhr-${label}-`)); temps.push(d); return d; };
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
function startApi(env) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], { cwd: apiDir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}\n${out.slice(-2000)}`); });
  children.push(child);
}
function stopChild(c) {
  c.stopping = true;
  if (c.exitCode === null && c.pid) {
    if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
    else c.kill("SIGTERM");
  }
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
const must = (res, status, what) => {
  if (res.status !== status) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json;
};

/** The header's measure: each control's box (drawn ones only), the window, the header, the name's shown share. */
const measure = (page, must, maybe) => page.evaluate((must, maybe) => {
  const head = document.querySelector(".roomhead");
  const box = (sel) => {
    const el = head?.querySelector(sel);
    if (!el) return null;
    const st = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (st.display === "none" || st.visibility === "hidden" || r.width === 0 || r.height === 0) return null;
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  };
  const boxes = {};
  for (const [k, sel] of Object.entries({ ...must, ...maybe })) boxes[k] = box(sel);
  const name = head?.querySelector(".head-title .name");
  // The switch is reachable: the middle of each link is that link (or inside it), not something drawn over it.
  const tabsReachable = [...(head?.querySelectorAll(".room-tabs a") ?? [])].map((a) => {
    const r = a.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { label: a.textContent, ok: !!hit && (hit === a || a.contains(hit)) };
  });
  const hr = head?.getBoundingClientRect();
  // Header tidy (2026-12-17): the rows the buttons and the switch sit on (a new row where a centre is more than 12 px
  // below the last); the name and PRIVATE are left out (on a narrow phone they stack, by design).
  const mids = Object.entries(boxes).filter(([k, b]) => b && k !== "name" && k !== "PRIVATE").map(([, b]) => (b.top + b.bottom) / 2).sort((a, b) => a - b);
  let rows = mids.length ? 1 : 0;
  for (let i = 1; i < mids.length; i++) if (mids[i] - mids[i - 1] > 12) rows++;
  const text = (sel) => head?.querySelector(sel)?.textContent?.replace(/\s+/g, " ").trim() ?? null;
  return {
    rows, invite: text(".invite-btn"), membersText: boxes.members ? text(".members-btn") : null,
    privateWhole: !!head?.querySelector(".vis-tag:not(.is-compact)"),
    boxes, tabsReachable, w: innerWidth, h: innerHeight,
    head: hr ? { left: hr.left, right: hr.right, top: hr.top, bottom: hr.bottom } : null,
    sideways: document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth,
    name: name ? { shown: name.clientWidth, whole: name.scrollWidth, text: name.textContent } : null,
  };
}, must, maybe);

async function run() {
  const fails = [];
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  startApi({ PGLITE_DIR: tmp("pglite"), PORT: String(apiPort), SIGNUP_MODE: "open", PUBLIC_ORIGIN: base });
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  servers.push(await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": apiBase, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  }));
  await waitFor(`${apiBase}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} + preview :${webPort} up`);

  const stamp = Date.now();
  const email = `room-head-${stamp}@example.test`;
  const avery = apiClient(apiBase);
  must(await avery.call("POST", "auth/signup", { email, password: PASSWORD, displayName: "Avery" }), 201, "sign-up");
  const rooms = {
    short: must(await avery.call("POST", "rooms", { name: "porch" }), 201, "the short room"),
    long: must(await avery.call("POST", "rooms", { name: LONG }), 201, "the long room"),
  };

  // One browser, one sign-in (the API limits sign-ins per address), the window resized for each width.
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp("chrome"),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: { width: 1440, height: 900 },
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  await gotoReady(page, `${base}/signin`);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  const go = await page.waitForFunction(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "SIGN IN"));
  await go.asElement().click();
  await signedIn(page);
  if (await page.$(".mock-tag")) throw new Error("web app is on the MOCK api");

  for (const { width, height, label } of SIZES) {
    const touch = width < 1000;
    const short = height <= 500; // a phone held sideways: two rows, + INVITE beside + AGENT (Board.css)
    await page.setViewport({ width, height, hasTouch: touch, isMobile: touch });
    for (const [key, room] of Object.entries(rooms)) {
      const names = [];
      const rowsSeen = [];
      for (const [tab, path] of TABS) {
        const what = `${key} ${tab.toUpperCase()} at ${label}`;
        await gotoReady(page, `${base}/r/${room.id}${path}`);
        await cutsceneGone(page);
        await page.waitForSelector(".roomhead .room-tabs a");
        await sleep(400);
        const m = await measure(page, MUST, MAYBE);
        for (const [label, sel] of Object.entries(MUST)) {
          const b = m.boxes[label];
          if (!b) { fails.push(`${what}: ${label} (${sel}) not drawn`); continue; }
          if (b.left < -0.5 || b.right > m.w + 0.5 || b.top < -0.5 || b.bottom > m.h + 0.5) fails.push(`${what}: ${label} clipped by the window ${JSON.stringify(b)}`);
          if (m.head && (b.left < m.head.left - 0.5 || b.right > m.head.right + 0.5 || b.top < m.head.top - 0.5 || b.bottom > m.head.bottom + 0.5)) fails.push(`${what}: ${label} outside the header`);
        }
        const drawn = Object.entries(m.boxes).filter(([, b]) => b);
        for (let i = 0; i < drawn.length; i++) {
          for (let j = i + 1; j < drawn.length; j++) {
            const [a, A] = drawn[i];
            const [b, B] = drawn[j];
            const x = Math.min(A.right, B.right) - Math.max(A.left, B.left);
            const y = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top);
            if (x > 1 && y > 1) fails.push(`${what}: ${a} and ${b} overlap (${Math.round(x)} x ${Math.round(y)} px)`);
          }
        }
        if (m.tabsReachable.length !== 4 || m.tabsReachable.some((t) => !t.ok)) fails.push(`${what}: the switch isn't reachable ${JSON.stringify(m.tabsReachable)}`);
        if (m.sideways) fails.push(`${what}: the page scrolls sideways`);
        // Header tidy (2026-12-17): two rows from 901 px up (three before, + AGENT alone on the last, at 1024 and 1280
        // with the long name), three at most below; PRIVATE in words from 901; + INVITE and the members button in words.
        const maxRows = short || width > 900 ? 2 : 3;
        if (m.rows > maxRows) fails.push(`${what}: the header's controls take ${m.rows} rows (at most ${maxRows})`);
        if (width > 900 && !short && !m.privateWhole) fails.push(`${what}: PRIVATE is shrunk to its icon`);
        if (m.invite !== "+ INVITE") fails.push(`${what}: + INVITE reads "${m.invite}"`);
        if (m.membersText !== null && !/^\d+ MEMBERS?$/.test(m.membersText)) fails.push(`${what}: the members button reads "${m.membersText}"`);
        rowsSeen.push(m.rows);
        const cur = await page.$eval(".roomhead .room-tabs [aria-current=page]", (a) => a.textContent).catch(() => "none");
        if (cur !== tab.toUpperCase()) fails.push(`${what}: the switch marks ${cur}`);
        names.push(m.name ? `${Math.round((100 * m.name.shown) / m.name.whole)}%` : "none");
        await page.screenshot({ path: join(outDir, `room-head-real-${key}-${tab}-${label}.png`) });
      }
      log(`${label} ${key}: CHAT, BOARD, DOCS, POLLS checked; the name shows ${names.join(", ")} of its width; rows ${rowsSeen.join(", ")}`);
    }
  }
  if (errors.length) fails.push(`browser errors: ${errors.join(" | ")}`);
  return fails;
}

let code = 0;
try {
  const fails = await run();
  if (fails.length) { console.log(`ROOM HEAD REAL FAIL: ${fails.join("; ")}`); code = 1; }
  else console.log(`ROOM HEAD REAL PASS: as the room's owner, on the real API, CHAT | BOARD | DOCS | POLLS, PRIVATE, + INVITE, + ADD MY AGENT, the gear, the pop-out and the bell wholly on screen with no overlap and no sideways scroll, the switch reachable, on all four tabs at ${WIDTHS.join(", ")} px, for "porch" and "${LONG}" (shots in ${outDir})`);
} catch (e) {
  console.log(`ROOM HEAD REAL FAIL: ${e.stack || e.message}`); code = 1;
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await new Promise((r) => s.httpServer.close(r)).catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
}
process.exit(code);
