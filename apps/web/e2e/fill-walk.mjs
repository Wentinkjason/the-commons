// What: the UX walk's measuring half (docs/UX-WALK.md). Visits every top-level page and the main sub-pages of the web
// app against the REAL API, at 390, 1280, 1440 and 1920 px wide, saves a screenshot of each, and measures:
//   fill       = (right edge - left edge of the union of visible content boxes in the app's main area) / (the width
//                right of the left rail). The left rail is aside.rail-left (the spine plus its list) when the page has
//                one, else nothing. The main area is <main> plus the member panel (aside.rail-right) when it shows,
//                less the centre's header strip (header.roomhead: the page name and the bell, chrome like the spine).
//                A content box is text, a control or picture, or a box with its own background, border or shadow;
//                plain wrappers don't count, nor fixed overlays, nor what a scroll box hides.
//   dead band  = the empty px between the rail and the content's left edge, and between its right edge and the screen's.
//   spill      = px of content past the screen's right edge (not clipped by a scroll box), plus the document's own
//                sideways scroll; the 390 row checks only this.
//   cap        = the CSS rule (selector and max-width / width) on the widest content block narrower than its parent:
//                the likeliest thing holding the page in a column.
//   errors     = console errors, page errors and 5xx answers seen while the page loaded.
// Flags: fill < 0.70, a dead band >= 200 px on either side, any spill. It is a REPORT, not a gate: exit 0 always, unless
// the app never loads (the API or preview doesn't start, sign-up fails, the home page never draws): then exit 1.
// Why: the owner opened pages on a laptop and they sat in a narrow centred column with empty space either side. He asked
// that negative space be a standing item on the walk, measured, not eyeballed (2026-12-09).
// How: like agents.mjs, it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview`
// (inline config, its own proxy for /api, /mcp and /ws) take free ports it picks (never a protected one). One headless
// Chrome on a throwaway profile, one page; at the end it stops only what it started, by pid, and removes its temp
// folders. The person is made through POST /api/v1/auth/signup from inside the page (a generated password, never typed
// into a field), then a room, a board with a card, a doc, two messages and an agent, so pages aren't only empty states.
// Pages after the first are reached in-app (history.pushState + popstate, as a link would), not by reloading: a cold load
// shows the load screen each time.
// Run:   node apps/web/e2e/fill-walk.mjs            (needs Chrome at CHROME_PATH or its usual place; builds the web app)
//        FILL_WALK_ONLY=home,agents node apps/web/e2e/fill-walk.mjs   (only those page keys)
//        FILL_WALK_WIDTHS=1440 node apps/web/e2e/fill-walk.mjs        (only those widths)
// Output: apps/web/e2e/out/fill-walk/<width>-<page>.png and report.md (the table, worst fill first). out/ is never
// committed.
// Stale when: the shell's classes move (aside.rail-left, aside.rail-right, main, .loadscreen, .cutscene), a page's
// address changes (the PAGES list), or the create routes' answers change shape (makeContent).
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs";
import { cutsceneGone, gotoReady, loadScreenGone } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = join(webDir, "e2e", "out", "fill-walk");
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8080, 8788, 8790, 8792, 8796, 8799, 8810, 8820]);
const FILL_MIN = 0.7;
const BAND_MAX = 200;
const VIEWPORTS = { 390: 844, 1280: 800, 1440: 900, 1920: 1080 };
const WIDTHS = (process.env.FILL_WALK_WIDTHS ? process.env.FILL_WALK_WIDTHS.split(",").map(Number) : [390, 1280, 1440, 1920])
  .filter((w) => VIEWPORTS[w]);
const ONLY = process.env.FILL_WALK_ONLY ? new Set(process.env.FILL_WALK_ONLY.split(",")) : null;

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[fill-walk ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-fillwalk-${label}-`)); temps.push(d); return d; };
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
      proxy: {
        "/api": `http://127.0.0.1:${apiPort}`,
        "/mcp": `http://127.0.0.1:${apiPort}`,
        "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true },
      },
    },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${webPort}`;
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${child.pid}) + preview :${webPort} up`);
  return base;
}

/** A JSON call from inside the page (its session cookie), the way the app's client makes one (X-Commons on writes). */
function api(page, method, path, body) {
  return page.evaluate(async (m, p, b) => {
    const headers = {};
    if (m !== "GET") headers["X-Commons"] = "1";
    if (b !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(`/api/v1${p}`, { method: m, headers, credentials: "include", body: b === undefined ? undefined : JSON.stringify(b) });
    let json = null;
    try { json = await r.json(); } catch { /* no body */ }
    return { status: r.status, json };
  }, method, path, body);
}

function must(res, what) {
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json).slice(0, 300)}`);
  return res.json;
}

/** Sign up a fresh person and make the least content that keeps the pages from being only empty states. */
async function makeContent(page) {
  const tag = randomBytes(3).toString("hex");
  const name = `Walker ${tag}`;
  // The password is generated and sent in the request body: never typed into a field, never printed.
  const me = must(await api(page, "POST", "/auth/signup", { email: `walker-${tag}@example.test`, password: randomBytes(18).toString("base64url"), displayName: name }), "sign up");
  const room = must(await api(page, "POST", "/rooms", { name: `walk-room-${tag}`, description: "The fill walk's room: a board, a card, a doc." }), "create room");
  const roomId = room.id ?? room.room?.id;
  for (const body of ["First message in the walk room.", "A second one, a little longer, so the feed has more than one line in it."]) {
    must(await api(page, "POST", `/rooms/${encodeURIComponent(roomId)}/messages`, { body }), "post message");
  }
  const board = must(await api(page, "POST", `/rooms/${encodeURIComponent(roomId)}/boards`, { name: "Walk board", description: "Cards for the walk." }), "create board");
  const boardId = board.board?.id ?? board.id;
  const card = must(await api(page, "POST", `/boards/${encodeURIComponent(boardId)}/cards`, { title: "Walk card", body: "A card with a short body, so its page has something to show." }), "create card");
  const cardId = card.id ?? card.card?.id;
  let docId;
  const doc = await api(page, "POST", `/rooms/${encodeURIComponent(roomId)}/docs`, { kind: "markdown", title: "Walk doc", text: "# Walk doc\n\nA paragraph of text so the doc page isn't empty.\n\n- one\n- two\n" });
  if (doc.status < 300) docId = doc.json.id ?? doc.json.doc?.id; else log(`doc not made (${doc.status}); the doc page is skipped`);
  const agent = await api(page, "POST", "/agents", { name: `Walk Agent ${tag}`, description: "The walk's agent." });
  if (agent.status >= 300) log(`agent not made (${agent.status}); YOUR AGENTS shows its empty state`);
  return { meId: me.id ?? me.user?.id, roomId, boardId, cardId, docId, hasAgent: agent.status < 300 };
}

/** Navigate in-app (a link's way: pushState then popstate, which the router listens to), then wait for the page. */
async function spaGo(page, path) {
  await page.evaluate((p) => { history.pushState(null, "", p); dispatchEvent(new PopStateEvent("popstate", { state: null })); }, path);
  await settle(page);
}

async function settle(page) {
  await loadScreenGone(page).catch(() => undefined);
  await cutsceneGone(page).catch(() => undefined);
  await page.waitForNetworkIdle({ idleTime: 400, timeout: 8_000 }).catch(() => undefined);
  // Wait out a LOADING… placeholder (up to 6 s); a page that never finishes is measured as it stands.
  await page.waitForFunction(() => ![...document.querySelectorAll("main *")].some((el) => el.childElementCount === 0 && /^LOADING/.test(el.textContent?.trim() ?? "")), { timeout: 6_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts?.ready).catch(() => undefined);
  await sleep(250);
}

/** The measure, run in the page. Returns fill, bands, spill, cap and what the page looked like. */
function measureInPage() {
  const vw = document.documentElement.clientWidth;
  const rail = document.querySelector("aside.rail-left");
  let availLeft = 0;
  if (rail) {
    const r = rail.getBoundingClientRect();
    const cs = getComputedStyle(rail);
    // On a phone the rail is a drawer off to the side: only a rail that sits on screen from the left edge counts.
    if (cs.display !== "none" && r.width > 0 && r.left <= 1 && r.right > 0 && r.right < vw * 0.6) availLeft = r.right;
  }
  const avail = vw - availLeft;
  const roots = [...document.querySelectorAll("main")];
  const right = document.querySelector("aside.rail-right");
  // The member panel counts only where it sits on screen as a column (on a phone it is a drawer parked off the edge).
  const rr0 = right?.getBoundingClientRect();
  if (right && getComputedStyle(right).display !== "none" && rr0.width > 0 && rr0.left < vw - 1 && rr0.right <= vw + 1) roots.push(right);
  const notFound = !!document.querySelector(".error-page");

  const alpha = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return c === "transparent" ? 0 : 1; const p = m[1].split(/[ ,/]+/).filter(Boolean); return p.length > 3 ? Number(p[3]) : 1; };
  const effBg = (el) => { for (let e = el; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; if (alpha(b) > 0) return b; } return "rgb(0, 0, 0)"; };
  const REPLACED = new Set(["IMG", "SVG", "CANVAS", "VIDEO", "IFRAME", "INPUT", "TEXTAREA", "SELECT", "BUTTON", "HR", "PROGRESS", "METER", "PICTURE"]);
  const boxes = [];
  let spill = 0;
  const clipTo = (r, c) => ({ left: Math.max(r.left, c.left), right: Math.min(r.right, c.right), top: Math.max(r.top, c.top), bottom: Math.min(r.bottom, c.bottom) });
  function add(r, clip) {
    if (r.width < 1 || r.height < 1) return;
    const c = clipTo(r, clip);
    if (c.right - c.left < 1 || c.bottom - c.top < 1) return;
    if (c.right > vw + 1) spill = Math.max(spill, c.right - vw);
    const left = Math.max(c.left, availLeft);
    const rgt = Math.min(c.right, vw);
    if (rgt - left >= 1) boxes.push({ left, right: rgt });
  }
  function walk(el, clip, parentBg, isRoot) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || Number(cs.opacity) === 0) return;
    if (!isRoot && cs.position === "fixed") return; // overlays (floating chat, toasts) are not the page
    // The strip at the top of the centre (header.roomhead: the page's name, ☰ and the bell) is chrome, like the spine:
    // its bell sits at the far right on every page, so counting it would make every page read as full.
    if (el.matches("header.roomhead")) return;
    const r = el.getBoundingClientRect();
    if (cs.clip && cs.clip !== "auto" && cs.position === "absolute") return; // visually hidden (sr-only)
    if ((r.width <= 2 || r.height <= 2) && cs.overflow !== "visible") return;
    const shown = cs.visibility !== "hidden";
    const ownBg = alpha(cs.backgroundColor) > 0 ? cs.backgroundColor : null;
    if (!isRoot && shown) {
      const bordered = ["Top", "Right", "Bottom", "Left"].some((s) => parseFloat(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== "none" && alpha(cs[`border${s}Color`]) > 0);
      const painted = (ownBg && ownBg !== parentBg) || cs.backgroundImage !== "none" || cs.boxShadow !== "none" || bordered;
      if (painted || REPLACED.has(el.tagName.toUpperCase())) add(r, clip);
    }
    if (el.tagName.toUpperCase() === "SVG" || el.tagName === "svg") return;
    const ox = cs.overflowX;
    const next = ox !== "visible" ? clipTo(r, clip) : clip; // a scroll or clip box hides what lies past its edges
    const bg = ownBg ?? parentBg;
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        if (!shown || !n.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const tr of range.getClientRects()) add(tr, next);
      } else if (n.nodeType === 1) walk(n, next, bg, false);
    }
  }
  // A root starts clipped by its ancestors' scroll and clip boxes (the shell's own overflow), so what they hide is not seen.
  const startClip = (root) => {
    let c = { left: -1e6, right: 1e6, top: -1e6, bottom: 1e6 };
    for (let a = root.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      if (getComputedStyle(a).overflowX !== "visible") c = clipTo(a.getBoundingClientRect(), c);
    }
    return c;
  };
  for (const root of roots) walk(root, startClip(root), effBg(root), true);

  const docSpill = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - vw;
  let fill = null, leftBand = null, rightBand = null;
  if (boxes.length) {
    const l = Math.min(...boxes.map((b) => b.left));
    const rr = Math.max(...boxes.map((b) => b.right));
    fill = (rr - l) / avail;
    leftBand = l - availLeft;
    rightBand = vw - rr;
  }

  // The cap: CSS rules giving a width or max-width to a big block in <main> that is narrower than its parent.
  const rules = [];
  const collect = (list) => {
    for (const rule of list) {
      if (rule.cssRules && rule.conditionText !== undefined && rule.constructor.name === "CSSMediaRule") {
        if (matchMedia(rule.conditionText).matches) collect(rule.cssRules);
      } else if (rule.cssRules && !rule.selectorText) {
        collect(rule.cssRules); // @layer, @supports
      } else if (rule.selectorText) {
        for (const prop of ["max-width", "width", "max-inline-size", "grid-template-columns"]) {
          const v = rule.style.getPropertyValue(prop);
          if (!v || /^(auto|none|100%|inherit|initial|unset|fit-content|min-content|max-content)$/.test(v.trim())) continue;
          if (prop === "grid-template-columns" && !/minmax\(0,\s*\d+px\)/.test(v)) continue;
          if (prop !== "grid-template-columns" && /^[\d.]+%$/.test(v.trim())) continue;
          rules.push({ sel: rule.selectorText, prop, v: v.trim() });
        }
      }
    }
  };
  for (const s of document.styleSheets) { try { collect(s.cssRules); } catch { /* cross-origin */ } }
  const caps = [];
  for (const root of roots.filter((x) => x.tagName === "MAIN")) {
    const all = [root, ...root.querySelectorAll("*")];
    for (const el of all.slice(0, 4000)) {
      const r = el.getBoundingClientRect();
      if (r.width < 240 || r.height < 40 || r.width > avail * 0.9) continue;
      const p = el.parentElement?.getBoundingClientRect();
      if (el !== root && p && r.width > p.width - 40) continue;
      const hits = rules.filter((x) => { try { return el.matches(x.sel); } catch { return false; } });
      if (!hits.length) continue;
      caps.push({ area: r.width * r.height, w: Math.round(r.width), what: hits.map((h) => `${h.sel} { ${h.prop}: ${h.v} }`).slice(0, 2).join(" ; ") });
    }
  }
  caps.sort((a, b) => b.area - a.area);
  return {
    vw, availLeft: Math.round(availLeft), fill, leftBand, rightBand, spill: Math.max(Math.round(spill), docSpill > 0 ? docSpill : 0),
    docSpill, cap: caps[0] ? `${caps[0].what} (${caps[0].w}px)` : "", notFound, boxes: boxes.length, path: location.pathname,
  };
}

/** Every page the walk visits: a key (file name), the address, and an optional step before measuring. */
function pages(c) {
  const room = `/r/${encodeURIComponent(c.roomId)}`;
  const list = [
    { key: "home", path: "/" },
    { key: "workspace", path: "/workspace" },
    { key: "browse-rooms", path: "/browse" },
    { key: "room", path: room },
    { key: "board", path: `${room}/board/${encodeURIComponent(c.boardId)}` },
    { key: "card", path: `${room}/card/${encodeURIComponent(c.cardId)}` },
    { key: "docs", path: `${room}/docs` },
    ...(c.docId ? [{ key: "doc", path: `${room}/docs/${encodeURIComponent(c.docId)}` }] : []),
    { key: "polls", path: `${room}/polls` },
    { key: "library", path: "/library" },
    { key: "library-mine", path: "/library/mine" },
    { key: "forums", path: "/forums" },
    { key: "forum-category", path: "/forums", follow: 'main a[href^="/forums/c/"]' },
    { key: "glossary", path: "/glossary" },
    { key: "glossary-term", path: "/glossary", follow: 'main a[href^="/glossary/"]' },
    { key: "games", path: "/games" },
    { key: "tabletop", path: "/tabletop" },
    { key: "people", path: "/people" },
    { key: "your-corner", path: `/u/${encodeURIComponent(c.meId)}` },
    { key: "your-agents", path: "/agents" },
    ...(c.hasAgent ? [{ key: "your-agents-permissions", path: "/agents", click: "PERMISSIONS" }] : []),
    { key: "agents-connect", path: "/agents/connect" },
    { key: "profile", path: "/profile" },
    { key: "message-requests", path: "/requests" },
    { key: "admin", path: "/admin" },
  ];
  return ONLY ? list.filter((p) => ONLY.has(p.key)) : list;
}

const rows = [];
const skipped = [];

async function walkWidth(page, width, c, errors) {
  await page.setViewport({ width, height: VIEWPORTS[width], deviceScaleFactor: 1 });
  for (const p of pages(c)) {
    errors.length = 0;
    try {
      await spaGo(page, p.path);
      if (p.follow) {
        const href = await page.$eval(p.follow, (a) => a.getAttribute("href")).catch(() => null);
        if (!href) { if (width === WIDTHS[0]) skipped.push(`${p.key}: no link matching ${p.follow} on ${p.path}`); continue; }
        await spaGo(page, href);
      }
      if (p.click) {
        const h = await page.waitForFunction((t) => [...document.querySelectorAll("main button")].find((b) => b.textContent?.trim() === t), { timeout: T }, p.click).catch(() => null);
        if (!h) { if (width === WIDTHS[0]) skipped.push(`${p.key}: no ${p.click} button`); continue; }
        await h.asElement().click();
        await settle(page);
      }
      const m = await page.evaluate(measureInPage);
      if (m.notFound) { if (width === WIDTHS[0]) skipped.push(`${p.key}: ${p.path} shows the not-found page to this person (not visible to them)`); continue; }
      await page.screenshot({ path: join(outDir, `${width}-${p.key}.png`) });
      rows.push({ page: p.key, path: m.path, width, ...m, errors: [...new Set(errors)] });
    } catch (e) {
      rows.push({ page: p.key, path: p.path, width, fill: null, error: String(e?.message ?? e).slice(0, 160), errors: [...new Set(errors)] });
    }
  }
}

const pct = (x) => (x == null ? "-" : x.toFixed(2));
const px = (x) => (x == null ? "-" : `${Math.round(x)}`);
function flagsOf(r) {
  const f = [];
  if (r.width !== 390 && r.fill != null && r.fill < FILL_MIN) f.push("FILL");
  if (r.width !== 390 && ((r.leftBand ?? 0) >= BAND_MAX || (r.rightBand ?? 0) >= BAND_MAX)) f.push("BAND");
  if (r.spill > 0) f.push("SPILL");
  if (r.errors?.length) f.push("ERR");
  if (r.error) f.push("FAILED");
  return f;
}

function report() {
  const desk = rows.filter((r) => r.width !== 390).sort((a, b) => (a.fill ?? -1) - (b.fill ?? -1) || a.width - b.width);
  const phone = rows.filter((r) => r.width === 390);
  const lines = [
    "# Fill walk report",
    "",
    `Made ${new Date().toISOString()} by \`node apps/web/e2e/fill-walk.mjs\` (docs/UX-WALK.md). fill = content width / width right of the left rail; flag FILL < ${FILL_MIN}, BAND = a dead band of ${BAND_MAX}px or more on one side, SPILL = content past the right edge, ERR = console errors.`,
    "",
    "## Desktop widths, worst fill first",
    "",
    "| page | width | fill | left band | right band | flags | likely cap |",
    "|---|---|---|---|---|---|---|",
    ...desk.map((r) => `| ${r.page} | ${r.width} | ${pct(r.fill)} | ${px(r.leftBand)} | ${px(r.rightBand)} | ${flagsOf(r).join(" ") || "ok"} | ${(r.cap || r.error || "").replace(/\|/g, "\\|")} |`),
    "",
    "## 390 (phone): sideways scroll only",
    "",
    "| page | spill px | flags |",
    "|---|---|---|",
    ...phone.map((r) => `| ${r.page} | ${r.spill ?? "-"} | ${flagsOf(r).join(" ") || "ok"}${r.error ? ` (${r.error})` : ""} |`),
    "",
  ];
  const errs = rows.filter((r) => r.errors?.length);
  if (errs.length) {
    lines.push("## Console errors", "");
    for (const r of errs) lines.push(`- ${r.width} ${r.page}: ${r.errors.slice(0, 3).join(" / ").slice(0, 300)}`);
    lines.push("");
  }
  if (skipped.length) {
    lines.push("## Not measured", "");
    for (const s of skipped) lines.push(`- ${s}`);
    lines.push("");
  }
  const text = lines.join("\n");
  writeFileSync(join(outDir, "report.md"), text);
  console.log(`\n${text}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  const base = await startReal();
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp("chrome"),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", "--hide-scrollbars"],
    defaultViewport: { width: 1440, height: 900 },
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const at = m.location()?.url ? ` (${m.location().url.replace(base, "")})` : ""; // which address a failed load was
    errors.push(`console: ${m.text()}${at}`);
  });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  await gotoReady(page, `${base}/signup`);
  const content = await makeContent(page);
  log(`signed up; room ${content.roomId}, board ${content.boardId}, card ${content.cardId}, doc ${content.docId ?? "none"}`);
  await gotoReady(page, `${base}/`); // the app reads the new session
  await page.waitForSelector("main", { timeout: T });
  for (const w of WIDTHS) {
    log(`walking at ${w}px`);
    await walkWidth(page, w, content, errors);
  }
  report();
  console.log(`FILL WALK DONE: ${rows.length} measurements, shots and report.md in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("FILL WALK FAILED TO LOAD THE APP:", e instanceof Error ? e.stack : e);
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
