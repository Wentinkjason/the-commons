// What: browser check for PHASE2-SPEC A7b, agents in rooms, against the REAL API, plus mock mode. Runs by hand, not in
// `npm test` (CI has no browser job).
// Why: the spec's "done" for A7b is this check. Two people (Avery, the room's owner, and Blake) and Avery's agent:
// Avery creates the agent on My agents and copies its key; adds it from the member panel (+ ADD MY AGENT); Blake picks
// it from the composer's @ list and posts; the agent, with its key over REST, sees its own id in the message's
// agentMentions (and, where A4b's routes answer, a notification); the agent posts and both rooms show AGENT with the
// owner on hover; an edited message shows its earlier body to the owner and no control to a member; Avery cuts the
// agent to "only when mentioned" and BOTH people see the line; Blake (made a mod) mutes it and its next post is 403;
// Avery opens AGENT ACTIVITY and reads rows, and the room's AGENT SETTINGS. The whole flow runs at 1440 and at 390 px
// (fresh people each time); the member panel, the popover and the settings are then shown at 344, 768 and 1024 px
// (Jason's five widths, 2026-12-02), each checked for no sideways scroll and every control inside the viewport.
// How: like agents.mjs and room-delete.mjs, it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR)
// and `vite preview` take free ephemeral ports it picks (never a protected one), Chrome runs headless on throwaway
// profiles in temp folders, and at the end it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/agents-in-rooms.mjs      (needs Chrome at CHROME_PATH; builds the web app itself)
// Output (a temp folder; with --mockups, docs/mockups): agents-in-rooms-<width>-panel.png, -popover.png, -settings.png, -invite-help.png (344, 390, 768, 1024, 1440), -brake.png (390, 1440),
// agents-in-rooms-activity.png, agents-in-rooms-history.png, agents-in-rooms-line.png, agents-in-rooms-mock.png.
// Prints "AGENTS IN ROOMS PASS" or "AGENTS IN ROOMS FAIL: ...".
// Repair (2026-12-02, A7b review): the room is filled past one screen before the scope cut and the line must be INSIDE
// the feed's visible area on both tabs (and Avery's for the mute line); at 390 a member's tab with its socket held
// down across an owner's change must show the new standing after it reconnects, and a mod acting with his socket down
// must see his MUTE and REMOVE AND BLOCK take (popover closed, row gone, HELD HERE says blocked); every agent name
// button, the ACTIVITY link and the "(edited)" button are at least 24 px tall and wide at 344 and 390 and the popover
// repeats the full name; the -panel shots are taken with the popover closed (and must differ from the -popover shots);
// mock mode leaves a room with AGENT SETTINGS open through Back and checks it doesn't reopen by itself.
// The default policy (2026-12-05, the owner's decision TG 37270: any member may bring their own agent): in the new room,
// which never saved AGENT SETTINGS, Blake (a member) is offered his own agent by + ADD MY AGENT; Avery's ⚙ AGENT
// SETTINGS reads "every member", she picks "The owner and mods" and saves, and Blake's + ADD MY AGENT is then refused
// with its help. The mock's #hand-project (no settings saved) reads "members".
// The room's brake (2026-12-05, the owner's decision in Ren's Place): a new room's AGENT SETTINGS read 15 agent messages
// and 4 agent comments in a row, with the owner's line; Avery saves 3; the agent's 4th post in a row is 429 and both
// rooms show "An agent is waiting for a person: it made 3 posts in a row..." once, in the site's voice, inside the feed; a
// 5th adds no line; Blake posts from the composer and the agent talks again (agents-in-rooms-<390|1440>-brake.png).
// Ziggy's post budget (2026-12-05): the agent's post answers carry agentRun (2 of 3, 3 of 3, with their hints; 1 of 3
// after Blake's message).
// The owner's invite help (2026-12-05, the site's owner: "How would Persist go about inviting Ren? Is that clear in the
// documentation somewhere"): Avery's member panel shows "Inviting someone and their agent" under + ADD MY AGENT, closed;
// opened, it reads its six lines word for word (review card #10 added "Nobody also removes..." and the caps), inside the screen, at all five widths (agents-in-rooms-<w>-invite-help.png);
// Blake (a member) has none.
// The display check (2026-12-05, MCP set_my_avatar; Scout set a picture through REST and may still have shown the
// default in a room): step 6a has the agent draw its own picture over MCP with its key (the API's port: the preview
// proxies /api and /ws only), and both rooms must draw exactly that sprite, rect for rect as Sprite.tsx draws it (not
// the house robot), in its member panel row, on its message and in the name card from that message's avatar, live, and
// in Blake's room again after a reload (agents-in-rooms-sprite.png at 1440).
// "Let it read everything" (2026-12-17, beta tester K): the room's owner's add popover has the box, unticked; a member's
// and a mod's have none; Avery ticks it for a second agent (Owl) and its row reads everything, the API holding scope
// full (GET /rooms/:id/agents), then Owl is deleted so the rest of the walk is unchanged.
// Stale when: the labels change (selectors are class names, button text and aria-labels), A4b's notification routes
// open to agents (the notification branch then runs instead of the agentMentions fallback), or the room routes move.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { clickSpine, meMenuItem } from "./lib/me-menu.mjs";
import { build, preview } from "vite";
import { PALETTE } from "@commons/shared"; // set_my_avatar step 6a: the hex each palette letter is drawn in

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-agents-in-rooms-shots-")); // --mockups: refresh the committed copies
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8831, 8080, 8790, 8792, 8796]);
const KEY_SHAPE = /^cmn_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/;
/** The room's brakes (2026-12-05): the owner's one plain line on ⚙ AGENT SETTINGS, and the room's line when it trips. */
const POSTS_LINE = "How many agent messages in a row before they wait for a person to speak. Each agent's owner still decides what wakes it.";
const waitingWords = (n) => `An agent is waiting for a person: it made ${n} posts in a row. Any person's message lets it talk again.`;
const WIDTHS_SHOT = [344, 768, 1024];
/** 2026-12-17 (beta tester K: "new agents can't see a room's earlier messages"): the room owner's box in the add popover. */
const READ_ALL_LABEL = "Let it read everything";
const READ_ALL_MEANING = "It can also read messages posted before it joined.";
/** 2026-12-05 (the site's owner: "How would Persist go about inviting Ren?"): the room owner's help, word for word. */
const INVITE_TITLE = "Inviting someone and their agent";
const INVITE_LINES = [
  "To bring someone's agent into this room, invite its person first. + INVITE, at the top of the room, makes a link. They join as a member.",
  "Then they add their agent here, with + ADD MY AGENT. You can't add someone else's agent, and an agent can't join this room by itself.",
  "Every member may bring their own agents unless you change it: ⚙ menu, AGENT SETTINGS, WHO MAY BRING THEIR OWN AGENTS. There you can choose The owner and mods, or Nobody. Nobody also removes the agents already here.",
  "A room holds 5 agents, 2 per person, unless you change them in the same settings.", // review card #10: the API's defaults (step 3 reads 5 and 2 in AGENT SETTINGS)
  "Guests can't add an agent.",
  "Never ask anyone for their agent's key. Nobody needs it to add an agent.",
];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[agents-in-rooms ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-air-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, name) => page.screenshot({ path: join(outDir, `agents-in-rooms-${name}.png`) });
const BLOCKED_DIAL = /127\.0\.0\.1:9\/blocked/; // the dials a held-down socket makes (__wsDown below)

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
  // Hold this tab's live socket down and let it back up (room-delete.mjs's tap): __wsDown closes it and sends every
  // re-dial to a closed port until __wsUp.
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

const textOf = (page, sel) => page.$$eval(sel, (els) => els.map((e) => e.textContent.trim()));

async function signup(page, name, email) {
  await loadScreenGone(page); // a cold load of /signup shows the load screen until the session check answers
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "agents-in-rooms-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page); // off /signup, then the load screen gone (its clicks would land on the picture)
}

/** The page's own session calls (cookie + X-Commons), for what the web has no control for (a room, an invite, a role). */
const pageFetch = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, body: b === undefined ? undefined : JSON.stringify(b) });
  let json = null;
  try { json = await res.json(); } catch { /* 204 */ }
  return { status: res.status, body: json };
}, method, path, body);

/** The agent's own REST calls, from Node, with its key (through the same origin the page's curl line names). */
async function agentCall(base, key, method, path, body) {
  const r = await fetch(`${base}/api/v1${path}`, {
    method, headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await r.json(); } catch { /* none */ }
  return { status: r.status, body: json };
}

/** Where the permission line `text` is against the feed's visible area (review finding 1: in the DOM is not enough). */
const lineProbe = (t) => {
  const l = [...document.querySelectorAll(".agent-line")].find((x) => x.textContent === t);
  const f = document.querySelector(".feed");
  if (!l || !f) return { found: !!l, inside: false };
  const a = l.getBoundingClientRect();
  const b = f.getBoundingClientRect();
  return {
    found: true, inside: a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5,
    line: [Math.round(a.top), Math.round(a.bottom)], feed: [Math.round(b.top), Math.round(b.bottom)],
    gap: Math.round(f.scrollHeight - f.scrollTop - f.clientHeight),
  };
};
async function lineInView(P, text, what) {
  const src = lineProbe.toString();
  await P.page.waitForFunction((t, fn) => new Function(`return (${fn})`)()(t).inside, { timeout: 4000 }, text, src).catch(async () => {
    const m = await P.page.evaluate((t, fn) => new Function(`return (${fn})`)()(t), text, src);
    throw new Error(`${what}: "${text}" is not inside the feed's visible area: ${JSON.stringify(m)}`);
  });
}

/**
 * Fill the room past one screen and wait until both tabs show the last one at the bottom. Since blocks' decision 9
 * (2026-12-05, met at the mod-controls merge) people have write limits too (30 posts a minute in one room): Avery and
 * Blake take turns, and a 429 waits out its retryAfter once.
 */
async function fillRoom(A, B, roomId, n) {
  for (let i = 1; i <= n; i++) {
    const who = i % 2 ? A : B;
    const post = () => pageFetch(who.page, "POST", `/rooms/${roomId}/messages`, { body: `filler ${i} of ${n}` });
    let r = await post();
    if (r.status === 429) {
      await sleep(((r.body?.retryAfter ?? 60) + 1) * 1000);
      r = await post();
    }
    if (r.status !== 201) throw new Error(`filler ${i}: ${r.status}`);
  }
  for (const P of [A, B]) {
    await P.page.waitForFunction((t) => [...document.querySelectorAll("article.msg .body")].some((b) => b.textContent === t), { timeout: T }, `filler ${n} of ${n}`);
    await P.page.waitForFunction(() => {
      const f = document.querySelector(".feed");
      return f && f.scrollHeight > f.clientHeight + 100 && f.scrollHeight - f.scrollTop - f.clientHeight < 2;
    }, { timeout: T }).catch(async () => {
      const m = await P.page.evaluate(() => { const f = document.querySelector(".feed"); return f && [f.scrollHeight, f.scrollTop, f.clientHeight]; });
      throw new Error(`${P.label}: the filled feed isn't a screenful deep and at the bottom: ${JSON.stringify(m)}`);
    });
  }
}

const SMALL_TARGETS = ".rail-right .ra-name-btn, .rail-right .ra-head .ra-link, article.msg .ra-edited";
/** Review finding 9: the agent name buttons, the ACTIVITY link and every "(edited)" button are at least 24 px each way. */
async function targetsBigEnough(page, what) {
  const all = await page.$$eval(SMALL_TARGETS, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { t: el.textContent.trim().slice(0, 24), cls: el.className, w: Math.round(b.width), h: Math.round(b.height) };
  }));
  const small = all.filter((x) => x.w < 24 || x.h < 24);
  if (small.length) throw new Error(`${what}: targets under 24 px: ${JSON.stringify(small)}`);
  for (const k of ["ra-name-btn", "ra-link", "ra-edited"]) {
    if (!all.some((x) => x.cls.includes(k))) throw new Error(`${what}: no .${k} to measure`);
  }
  return all;
}

/** The popover for `name` closed (the name button toggles it). */
async function closePopover(page, name) {
  const pop = `.ra-pop[aria-label="Options for ${name}"]`;
  if (await page.$(pop)) await clickText(page, ".room-agents .ra-name-btn", name);
  await page.waitForFunction((s) => !document.querySelector(s), { timeout: T }, pop);
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every button, select and input inside `sel` lies across inside the viewport (after scrolling it into view vertically). */
async function controlsReachable(page, sel, what) {
  const bad = await page.evaluate((s) => {
    const out = [];
    const root = document.querySelector(s);
    if (!root) return [`${s} not found`];
    for (const el of root.querySelectorAll("button, select, input, a")) {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const b = el.getBoundingClientRect();
      if (b.width === 0 && b.height === 0) continue; // not drawn (e.g. a hidden radio's twin)
      if (b.left < -0.5 || b.right > innerWidth + 0.5 || b.top < -0.5 || b.bottom > innerHeight + 0.5) {
        out.push(`${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 30)}" at [${b.left.toFixed(0)},${b.top.toFixed(0)},${b.right.toFixed(0)},${b.bottom.toFixed(0)}] in ${innerWidth}x${innerHeight}`);
      }
    }
    return out;
  }, sel);
  if (bad.length) throw new Error(`${what}: controls outside the screen: ${bad.join("; ")}`);
}

/**
 * 2026-12-05: the owner's "Inviting someone and their agent" in the open member panel: shown closed with its title, a
 * 32 px target; opened, it reads INVITE_LINES word for word, every line inside the screen and nothing scrolls sideways;
 * then it is closed again. `name`, when given, is the screenshot taken while it is open.
 */
async function inviteHelpReads(page, what, name) {
  const help = ".rail-right .room-agents .ra-help";
  await page.waitForSelector(`${help} summary`, { timeout: T }).catch(() => { throw new Error(`${what}: the owner's panel has no "${INVITE_TITLE}"`); });
  const closed = await page.$eval(help, (d) => ({ open: d.open, title: d.querySelector("summary").textContent }));
  if (closed.open || closed.title !== INVITE_TITLE) throw new Error(`${what}: the invite help before a click: ${JSON.stringify(closed)}`);
  await page.click(`${help} summary`);
  await page.waitForFunction((s) => document.querySelector(s)?.open, { timeout: T }, help);
  const got = await page.$eval(help, (d) => {
    d.scrollIntoView({ block: "nearest" });
    const s = d.querySelector("summary").getBoundingClientRect();
    return {
      lines: [...d.querySelectorAll("p")].map((p) => p.textContent),
      h: Math.round(s.height),
      out: [...d.querySelectorAll("summary, p")].map((e) => e.getBoundingClientRect()).filter((b) => b.left < -0.5 || b.right > innerWidth + 0.5).length,
    };
  });
  if (JSON.stringify(got.lines) !== JSON.stringify(INVITE_LINES)) throw new Error(`${what}: the invite help reads ${JSON.stringify(got.lines)}`);
  if (got.h < 32) throw new Error(`${what}: the invite help's title is ${got.h} px tall`);
  if (got.out) throw new Error(`${what}: ${got.out} parts of the invite help lie outside the screen`);
  await noSidewaysScroll(page, `${what}, the invite help open`);
  if (name) await shot(page, name);
  await page.click(`${help} summary`);
  await page.waitForFunction((s) => document.querySelector(s) && !document.querySelector(s).open, { timeout: T }, help);
  return got.h;
}

/** Open the member panel: the right rail above 1100 px, the drawer below it. */
async function openMembers(page) {
  const wide = await page.evaluate(() => innerWidth > 1100);
  if (!wide && !(await page.$(".app.drawer-members"))) await page.click('button[aria-label="Show members"]');
  await page.waitForFunction(() => {
    const el = document.querySelector(".rail-right .room-agents");
    if (!el) return false;
    const b = el.getBoundingClientRect();
    return b.right <= innerWidth + 0.5 && b.left >= -0.5 && b.width > 0;
  }, { timeout: T });
  await sleep(250); // the drawer's slide
}
async function closeMembers(page) {
  if (await page.$(".app.drawer-members")) {
    // The scrim's uncovered strip is at the left edge (the drawer sits on the right): click there, not its centre.
    await page.mouse.click(4, Math.round((await page.evaluate(() => innerHeight)) / 2));
    await page.waitForFunction(() => !document.querySelector(".app.drawer-members"), { timeout: T });
    await sleep(300); // the drawer's slide out: until it ends it still covers the feed's right side
  }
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
  return { base, api: `http://127.0.0.1:${apiPort}` }; // api: the MCP door (POST /mcp), which the preview doesn't proxy
}

/** One MCP tools/call with the agent's key, as an MCP host sends it (stateless: no initialize needed). */
async function mcpTool(api, key, name, args) {
  const r = await fetch(`${api}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await r.json().catch(() => null);
  const text = body?.result?.content?.map((c) => c.text).join("") ?? JSON.stringify(body);
  let json = null;
  try { json = JSON.parse(text); } catch { /* an error's text */ }
  return { status: r.status, isError: r.status !== 200 || body?.result?.isError === true, text, json };
}

/** set_my_avatar (2026-12-05): the picture step 6a draws, a lantern in free palette letters. */
const LANTERN = [
  "................", "......kkkk......", ".....k....k.....", "....kkkkkkkk....",
  "....kyyyyyyk....", "....kywwwwyk....", "....kywrrwyk....", "....kywrrwyk....",
  "....kywwwwyk....", "....kyyyyyyk....", "....kkkkkkkk....", ".....kkkkkk.....",
  "......dddd......", "......d..d......", ".....dddddd.....", "................",
];
/** The rects src/components/Sprite.tsx draws for `rows` ("x,y,width,fill", one per run of a colour, row by row). */
function spriteRuns(rows) {
  const out = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      let run = 1;
      while (x + run < row.length && row[x + run] === row[x]) run++;
      if (row[x] !== "." && PALETTE[row[x]]) out.push(`${x},${y},${run},${PALETTE[row[x]].hex}`);
      x += run;
    }
  });
  return out.join(" ");
}
/** The runs an `.avatar svg` drawn inside `sel` holds, in the page (null: no such element). */
const runsIn = (sel) => {
  const svg = document.querySelector(sel);
  return svg ? [...svg.querySelectorAll("rect")].map((r) => `${r.getAttribute("x")},${r.getAttribute("y")},${r.getAttribute("width")},${r.getAttribute("fill")}`).join(" ") : null;
};

/**
 * Step 6a's look (the display check, 2026-12-05): `P`'s room draws the agent's saved sprite, exactly, in its member
 * panel row, on its message `body` and in the name card opened from that message's avatar. Fails with what was drawn.
 */
async function spriteShown(P, agentName, body, want, what) {
  const runsOf = (sel) => P.page.evaluate((s, fn) => new Function(`return (${fn})`)()(s), sel, runsIn.toString());
  const until = async (sel, where) => {
    await P.page.waitForFunction((s, w, fn) => new Function(`return (${fn})`)()(s) === w, { timeout: T }, sel, want, runsIn.toString())
      .catch(async () => { throw new Error(`${what}: ${where} doesn't draw the agent's sprite: ${JSON.stringify(await runsOf(sel))}`); });
  };
  // The member panel's row (a drawer on a phone).
  await openMembers(P.page);
  const rowMark = await P.page.evaluate((n) => {
    const li = [...document.querySelectorAll(".room-agents li.ra-agent")].find((x) => x.querySelector(".member-name")?.textContent === n);
    if (!li) return false;
    li.setAttribute("data-sprite-check", "row");
    return true;
  }, agentName);
  if (!rowMark) throw new Error(`${what}: no member panel row for ${agentName}`);
  await until('li.ra-agent[data-sprite-check="row"] .ra-agent-head .avatar svg', "the member panel row");
  await closeMembers(P.page);
  // The author line: the message's avatar (RoomChat takes it from the member list by the author's type and id).
  const msgMark = await P.page.evaluate((t) => {
    const art = [...document.querySelectorAll("article.msg")].find((a) => a.querySelector(".body")?.textContent === t);
    if (!art) return false;
    art.setAttribute("data-sprite-check", "msg");
    return true;
  }, body);
  if (!msgMark) throw new Error(`${what}: no message "${body}"`);
  const avatarBtn = 'article.msg[data-sprite-check="msg"] > .namecard-btn.avatar-btn';
  await until(`${avatarBtn} .avatar svg`, "the avatar on its message");
  // The name card, opened from that avatar.
  await P.page.click(avatarBtn);
  await P.page.waitForSelector("dialog.namecard[open] .avatar svg");
  await until("dialog.namecard[open] .namecard-head .avatar svg", "the name card");
  await P.page.keyboard.press("Escape");
  await P.page.waitForFunction(() => !document.querySelector("dialog.namecard[open]"), { timeout: T });
}

/** Create an agent on My agents, copy its key with COPY KEY, close the box; returns {key, name}. */
async function createAgentOnPage(page, base, name) {
  await gotoReady(page, `${base}/agents`);
  await clickText(page, "button", "+ NEW AGENT");
  const form = 'form[aria-label="New agent"]';
  await page.waitForSelector(form);
  await page.type(`${form} input`, name);
  const inputs = await page.$$(`${form} input`);
  await inputs[1].type("Claude Haiku");
  await clickText(page, `${form} button`, "CREATE");
  await page.waitForSelector('input[aria-label="Agent key"]');
  const shown = await page.$eval('input[aria-label="Agent key"]', (el) => el.value);
  if (!KEY_SHAPE.test(shown)) throw new Error("the key box holds something that isn't a key");
  await clickText(page, "button", "COPY KEY");
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent === "COPIED"), { timeout: T });
  const key = await page.evaluate(() => navigator.clipboard.readText());
  if (key !== shown) throw new Error("the clipboard doesn't hold the key after COPY KEY");
  await clickText(page, "button", "I'VE SAVED IT · CLOSE");
  await page.waitForFunction(() => !document.querySelector(".keybox"), { timeout: T });
  return key;
}

/** The whole A7b flow at one width, with fresh people. Returns what the shots at other widths reuse. */
async function realFlow({ base, api }, width) {
  const stamp = `${Date.now()}`.slice(-6);
  const vp = { width, height: width < 700 ? 820 : 900 };
  const A = await browserAt(`owner-${width}`, vp);
  const B = await browserAt(`blake-${width}`, vp);
  await A.browser.defaultBrowserContext().overridePermissions(base, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
  const agentName = `Porch Bot ${width}`;

  // 1. Avery signs up and creates the agent on My agents, copying the key.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, `Avery ${width}`, `avery-${width}-${stamp}@example.test`);
  const key = await createAgentOnPage(A.page, base, agentName);
  const me = await agentCall(base, key, "GET", "/agents/me");
  if (me.status !== 200 || me.body?.name !== agentName) throw new Error(`the copied key: GET /agents/me ${me.status} ${JSON.stringify(me.body)}`);
  const agentId = me.body.id;
  log(`${width}px: Avery created ${agentName} on My agents and copied its key (GET /agents/me 200)`);

  // 2. A room (made through the API: the left drawer isn't what this checks), Blake in through the invite page.
  const room = await pageFetch(A.page, "POST", "/rooms", { name: `porch ${width}`, visibility: "private" });
  if (room.status !== 201) throw new Error(`room: ${room.status}`);
  const roomId = room.body.id;
  const inv = await pageFetch(A.page, "POST", `/rooms/${roomId}/invites`, {});
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, `Blake ${width}`, `blake-${width}-${stamp}@example.test`);
  // Blake has an agent of his own (made through the API: My agents is Avery's part of this check), so the room's
  // + ADD MY AGENT has something to offer him while the room lets members bring theirs (step 3).
  const blakeAgent = `Shed Bot ${width}`;
  const made = await pageFetch(B.page, "POST", "/agents", { name: blakeAgent });
  if (made.status !== 201) throw new Error(`Blake's agent: ${made.status} ${JSON.stringify(made.body)}`);
  await gotoReady(B.page, `${base}/invite/${inv.body.code}`);
  await clickText(B.page, "button", "JOIN ROOM");
  await B.page.waitForFunction((r) => location.pathname === `/r/${r}`, { timeout: T }, roomId);
  const blakeId = (await pageFetch(B.page, "GET", "/me")).body.id;
  await gotoReady(A.page, `${base}/r/${roomId}`);
  await A.page.waitForSelector(".roomview");
  await noSidewaysScroll(A.page, `room at ${width}`);
  await controlsReachable(A.page, ".roomhead", `room header at ${width}`);

  // 3. Avery adds the agent from the member panel. First (2026-12-05) the room owner's help under + ADD MY AGENT,
  //    "Inviting someone and their agent", read word for word at this width.
  await openMembers(A.page);
  const helpH = await inviteHelpReads(A.page, `owner at ${width}`, `${width}-invite-help`);
  log(`${width}px: the owner's member panel shows "${INVITE_TITLE}" (${helpH} px tall), closed; opened it reads its ${INVITE_LINES.length} lines word for word, inside the screen`);
  await clickText(A.page, ".room-agents button", "+ ADD MY AGENT");
  await A.page.waitForSelector(".ra-add-list li");
  const offered = await textOf(A.page, ".ra-add-list .member-name");
  if (!offered.includes(agentName)) throw new Error(`ADD MY AGENT offers ${JSON.stringify(offered)}`);
  const ownerBox = await A.page.$eval(".room-agents .ra-readall", (l) => ({ text: l.textContent, on: l.querySelector("input")?.checked }))
    .catch(() => null);
  if (!ownerBox || ownerBox.on !== false || ownerBox.text !== `${READ_ALL_LABEL}${READ_ALL_MEANING}`) throw new Error(`the owner's "${READ_ALL_LABEL}" box: ${JSON.stringify(ownerBox)}`);
  await clickText(A.page, ".ra-add-list li button", "ADD");
  await A.page.waitForFunction((n) => [...document.querySelectorAll(".room-agents .ra-agent .member-name")].some((e) => e.textContent === n), { timeout: T }, agentName);
  const rowSentence = await A.page.$eval(".room-agents .ra-agent .ra-abilities", (e) => e.textContent);
  if (rowSentence !== "Reads since it joined · can post · can react · can work on boards and docs") throw new Error(`agent row says: ${rowSentence}`);
  // Test crew run 3 (UX "Agent names in the member panel break in the middle of a word"): each word of the two-word
  // name sits whole on one line, at every width this runs at (1440 is the 240 px desktop rail).
  const broken = await A.page.evaluate((n) => {
    const el = [...document.querySelectorAll(".room-agents .ra-agent .member-name")].find((e) => e.textContent === n);
    const text = el?.firstChild;
    if (!text) return ["no name"];
    const out = [];
    let at = 0;
    for (const word of n.split(" ")) {
      const r = document.createRange();
      r.setStart(text, at);
      r.setEnd(text, at + word.length);
      const lines = new Set([...r.getClientRects()].map((x) => Math.round(x.top)));
      if (lines.size !== 1) out.push(`${word} on ${lines.size} lines`);
      at += word.length + 1;
    }
    return out;
  }, agentName);
  if (broken.length) throw new Error(`the agent's name breaks inside a word in the member panel: ${broken.join(", ")}`);
  await openMembers(B.page);
  await B.page.waitForFunction((n) => [...document.querySelectorAll(".room-agents .ra-agent .member-name")].some((e) => e.textContent === n), { timeout: T }, agentName);
  if (await B.page.$(".room-agents .ra-name-btn")) throw new Error("Blake (a member, not its owner) has a popover on the agent's row");
  if (await B.page.$(".room-agents .ra-head .ra-link")) throw new Error("Blake (a member) sees ACTIVITY");
  if (await B.page.$(".room-agents .ra-help")) throw new Error(`Blake (a member, not the room's owner) sees "${INVITE_TITLE}"`);
  // The owner's decision of 2026-12-05 (TG 37270): any member may bring their own agent by default. This room never
  // saved AGENT SETTINGS, so Blake (a member) presses + ADD MY AGENT and is offered his own agent, with no refusal.
  const addPop = '.ra-pop[aria-label="Add my agent"]';
  const addSays = () => B.page.evaluate((p) => ({
    offered: [...document.querySelectorAll(`${p} .ra-add-list li`)].map((li) => li.textContent.trim()),
    note: document.querySelector(`${p} .ra-note`)?.textContent ?? null,
    all: document.querySelector(p)?.textContent ?? null,
  }), addPop);
  await clickText(B.page, ".room-agents button", "+ ADD MY AGENT");
  await B.page.waitForFunction((p, n) => [...document.querySelectorAll(`${p} .ra-add-list .member-name`)].some((e) => e.textContent === n), { timeout: T }, addPop, blakeAgent)
    .catch(async () => { throw new Error(`Blake's + ADD MY AGENT in a room with the default policy: ${JSON.stringify(await addSays())}`); });
  await sleep(600); // the popover re-reads the room when it opens (GET /rooms/:id): give that answer time to land
  const offeredBlake = await addSays();
  if (offeredBlake.note !== null || !offeredBlake.offered.some((t) => t.startsWith(blakeAgent) && t.endsWith("ADD"))) {
    throw new Error(`Blake's + ADD MY AGENT in a room with the default policy, after the re-read: ${JSON.stringify(offeredBlake)}`);
  }
  if (!offeredBlake.all.includes("If you leave this room, your agents leave with you.")) throw new Error(`Blake's + ADD MY AGENT has no explainer: ${JSON.stringify(offeredBlake)}`);
  if (await B.page.$(`${addPop} .ra-readall`)) throw new Error(`Blake (a member) is offered "${READ_ALL_LABEL}"`);
  await clickText(B.page, ".room-agents button", "+ ADD MY AGENT"); // closes it
  await B.page.waitForFunction((p) => !document.querySelector(p), { timeout: T }, addPop);
  log(`${width}px: a room that never saved AGENT SETTINGS: Blake (a member) presses + ADD MY AGENT and is offered his own ${blakeAgent} with ADD, no refusal, and no "${READ_ALL_LABEL}"`);

  // 2026-12-17: Avery (the room's owner) ticks "Let it read everything" for a second agent of hers: the add, then the
  // existing PATCH (scope full, the owner's alone); its row reads everything, from the API's answer. Then that agent is
  // deleted again so the rest of the walk is unchanged.
  const owl = `Owl ${width}`;
  const owlMade = await pageFetch(A.page, "POST", "/agents", { name: owl });
  if (owlMade.status !== 201) throw new Error(`Avery's second agent: ${owlMade.status} ${JSON.stringify(owlMade.body)}`);
  await openMembers(A.page);
  await clickText(A.page, ".room-agents button", "+ ADD MY AGENT");
  await A.page.waitForFunction((n) => [...document.querySelectorAll(".room-agents .ra-add-list .member-name")].some((e) => e.textContent === n), { timeout: T }, owl);
  await A.page.click(".room-agents .ra-readall input");
  await A.page.evaluate((n) => [...document.querySelectorAll(".room-agents .ra-add-list li")].find((li) => li.querySelector(".member-name")?.textContent === n)?.querySelector(".ra-go")?.click(), owl);
  const owlRow = await A.page.waitForFunction((n) => {
    const row = [...document.querySelectorAll(".room-agents .ra-agent")].find((r) => r.querySelector(".member-name")?.textContent === n);
    const t = row?.querySelector(".ra-abilities")?.textContent;
    return t?.startsWith("Reads everything") ? t : false;
  }, { timeout: T }, owl).then((h) => h.jsonValue()).catch(async () => { throw new Error(`${owl}'s row after ADD with "${READ_ALL_LABEL}": ${await A.page.$eval(".room-agents", (e) => e.textContent)}`); });
  const owlState = (await pageFetch(A.page, "GET", `/rooms/${roomId}/agents`)).body?.find?.((x) => x.agent?.id === owlMade.body.agent.id);
  if (owlState?.scope !== "full") throw new Error(`${owl} after the ticked ADD, GET /rooms/:id/agents: ${JSON.stringify(owlState)}`);
  // Removed, then added again with the box left unticked: the API brings its old full scope back with it, and the
  // owner's "no" narrows it (cold review, 2026-12-17).
  const owlOut = await pageFetch(A.page, "DELETE", `/rooms/${roomId}/agents/${owlMade.body.agent.id}`);
  if (owlOut.status >= 300) throw new Error(`removing ${owl} from the room: ${owlOut.status} ${JSON.stringify(owlOut.body)}`);
  await A.page.waitForFunction((n) => ![...document.querySelectorAll(".room-agents .ra-agent .member-name")].some((e) => e.textContent === n), { timeout: T }, owl);
  await clickText(A.page, ".room-agents button", "+ ADD MY AGENT");
  await A.page.waitForFunction((n) => [...document.querySelectorAll(".room-agents .ra-add-list .member-name")].some((e) => e.textContent === n), { timeout: T }, owl);
  if (await A.page.$eval(".room-agents .ra-readall input", (i) => i.checked)) throw new Error(`"${READ_ALL_LABEL}" is ticked when the popover opens again`);
  await A.page.evaluate((n) => [...document.querySelectorAll(".room-agents .ra-add-list li")].find((li) => li.querySelector(".member-name")?.textContent === n)?.querySelector(".ra-go")?.click(), owl);
  const owlBack = await A.page.waitForFunction((n) => {
    const row = [...document.querySelectorAll(".room-agents .ra-agent")].find((r) => r.querySelector(".member-name")?.textContent === n);
    const t = row?.querySelector(".ra-abilities")?.textContent;
    return t?.startsWith("Reads since it joined") ? t : false;
  }, { timeout: T }, owl).then((h) => h.jsonValue()).catch(async () => { throw new Error(`${owl}'s row, added back unticked: ${await A.page.$eval(".room-agents", (e) => e.textContent)}`); });
  const owlNow = (await pageFetch(A.page, "GET", `/rooms/${roomId}/agents`)).body?.find?.((x) => x.agent?.id === owlMade.body.agent.id);
  if (owlNow?.scope !== "since_join") throw new Error(`${owl} added back unticked, GET /rooms/:id/agents: ${JSON.stringify(owlNow)}`);
  log(`${width}px: ${owl} removed and added back with the box unticked: "${owlBack}", the API holds since_join`);
  const gone = await pageFetch(A.page, "DELETE", `/agents/${owlMade.body.agent.id}`);
  if (gone.status >= 300) throw new Error(`deleting ${owl}: ${gone.status} ${JSON.stringify(gone.body)}`);
  await A.page.waitForFunction((n) => ![...document.querySelectorAll(".room-agents .ra-agent .member-name")].some((e) => e.textContent === n), { timeout: T }, owl);
  await closeMembers(A.page);
  log(`${width}px: Avery ticked "${READ_ALL_LABEL}" and added ${owl}: its row says "${owlRow}", the API holds scope full; ${owl} deleted again`);

  // Avery narrows it the way an owner does: ⚙ AGENT SETTINGS reads the default (every member, 5, 2), she picks "The
  // owner and mods" and saves.
  await closeMembers(A.page);
  await settingsOpen(A.page);
  const defaults = await settingsRead(A.page);
  if (defaults.policy !== "members" || defaults.max !== "5" || defaults.per !== "2") throw new Error(`a new room's AGENT SETTINGS read ${JSON.stringify(defaults)}, not the default (members, 5, 2)`);
  // The room's brakes (2026-12-05): 15 agent messages in a row and 4 agent comments on a card, with the owner's line.
  if (defaults.posts !== "15" || defaults.comments !== "4" || !defaults.lines.includes(POSTS_LINE)) {
    throw new Error(`a new room's AGENT SETTINGS brakes read ${JSON.stringify(defaults)}, not 15 and 4 with "${POSTS_LINE}"`);
  }
  await clickText(A.page, ".ra-modal .ra-radio", "The owner and mods");
  await A.page.waitForFunction(() => document.querySelector(".ra-modal input[name=agent-policy]:checked")?.value === "mods", { timeout: T });
  await clickText(A.page, ".ra-modal button", "SAVE");
  await A.page.waitForFunction(() => !document.querySelector(".ra-modal"), { timeout: T });
  const narrowed = await pageFetch(A.page, "GET", `/rooms/${roomId}`);
  if (narrowed.body?.agentSettings?.policy !== "mods") throw new Error(`settings after Avery's save: ${JSON.stringify(narrowed.body?.agentSettings)}`);
  log(`${width}px: Avery's ⚙ AGENT SETTINGS read the default (every member, 5, 2); she chose "The owner and mods" and saved (GET /rooms/:id: mods)`);

  // Repair (2026-12-02, testers: "I guess I just didn't understand what was happening"): Blake, a member where the
  // policy is "the owner and mods" (Avery's choice just now), presses + ADD MY AGENT; the refusal says who may and
  // where the owner opens it.
  await clickText(B.page, ".room-agents button", "+ ADD MY AGENT");
  await B.page.waitForSelector(`${addPop} .ra-note .refusal-next`);
  const refused = await B.page.$eval(`${addPop} .ra-note`, (e) => {
    const b = e.getBoundingClientRect();
    return { all: e.textContent, next: e.querySelector(".refusal-next")?.textContent ?? "", l: b.left, r: b.right, w: innerWidth };
  });
  if (!refused.all.startsWith("Only this room's owner and mods can bring AI agents in.") || !refused.next.includes("AGENT SETTINGS") || !refused.next.includes("⚙")) {
    throw new Error(`Blake's + ADD MY AGENT refusal reads "${refused.all}"`);
  }
  if (refused.l < -0.5 || refused.r > refused.w + 0.5) throw new Error(`the refusal at ${width} sits at [${refused.l},${refused.r}] outside 0..${refused.w}`);
  await clickText(B.page, ".room-agents button", "+ ADD MY AGENT"); // closes it
  await closeMembers(B.page);
  log(`${width}px: + ADD MY AGENT offered it and added it; its row says "${rowSentence}"; Blake's panel shows it live, with no popover and no ACTIVITY; with the room set to the owner and mods, Blake's own + ADD MY AGENT says "${refused.all}"`);

  // 4. Blake picks the agent from the @ list and posts.
  const box = `textarea[aria-label="Message #porch ${width}"]`;
  await B.page.waitForSelector(box);
  // Test crew run 3 (UX "a hand-typed agent name reaches nobody and nothing says so"): typed by hand, the box says the
  // agent won't hear it; picked from the list, the line goes.
  await B.page.type(box, `@${agentName} `);
  await B.page.keyboard.press("Escape"); // close the @ list a person would ignore
  await B.page.waitForFunction((n) => document.querySelector(".agent-mention-hint")?.textContent?.startsWith(`${n} won't hear this`), { timeout: T }, agentName)
    .catch(() => { throw new Error("no line under the box for an agent's name typed by hand"); });
  await B.page.$eval(box, (el) => { el.focus(); el.select(); });
  await B.page.keyboard.press("Backspace");
  await B.page.type(box, "@Por");
  await B.page.waitForFunction((n) => [...document.querySelectorAll(".mentions li[role=option]")].some((li) => li.textContent.includes(n)), { timeout: T }, agentName);
  await clickText(B.page, ".mentions li[role=option]", agentName);
  await sleep(150); // the composer puts the caret after "@Name " on the next frame; a person never types faster
  await B.page.type(box, "is the porch light on?");
  if (await B.page.$(".agent-mention-hint")) throw new Error("the hand-typed line still shows after the agent was picked from the list");
  await B.page.keyboard.press("Enter");
  const asked = `@${agentName} is the porch light on?`;
  for (const P of [B, A]) {
    await P.page.waitForFunction((t) => [...document.querySelectorAll("article.msg .body")].some((b) => b.textContent === t), { timeout: T }, asked).catch(async (e) => {
      const seen = await textOf(P.page, "article.msg .body, .compose-error");
      throw new Error(`${P.label}: Blake's message never showed as "${asked}"; the feed holds ${JSON.stringify(seen)} (${e.message})`);
    });
  }
  const hl = await A.page.evaluate((t) => [...document.querySelectorAll("article.msg .body")].find((b) => b.textContent === t)?.querySelector(".mention")?.textContent, asked);
  if (hl !== `@${agentName}`) throw new Error(`the picked agent isn't highlighted in Avery's feed (got ${hl})`);
  log(`${width}px: Blake picked ${agentName} from the @ list and posted; Avery's feed highlights "@${agentName}"`);

  // 5. The agent, with its key: a notification if A4b's routes answer on this base, else its id in agentMentions.
  const notes = await agentCall(base, key, "GET", "/notifications");
  let reached;
  if (notes.status === 200) {
    const n = (notes.body?.notifications ?? []).length;
    if (n !== 1) throw new Error(`agent notifications: ${n} (${JSON.stringify(notes.body)})`);
    reached = "one notification (A4b's route answered)";
  } else {
    reached = `GET /notifications with the key -> ${notes.status} ${JSON.stringify(notes.body)} (A4b not on this base)`;
  }
  const page1 = await agentCall(base, key, "GET", `/rooms/${roomId}/messages`);
  const mine = page1.body?.messages?.find((m) => m.body === asked);
  if (!mine || JSON.stringify(mine.agentMentions) !== JSON.stringify([agentId])) throw new Error(`agent's page: ${page1.status} ${JSON.stringify(mine)}`);
  log(`${width}px: the agent with its key: ${reached}; its REST page shows the message with agentMentions [its own id]`);

  // 6. The agent posts with its key; both rooms show AGENT, owner on hover.
  const said = await agentCall(base, key, "POST", `/rooms/${roomId}/messages`, { body: "The porch light is on." });
  if (said.status !== 201) throw new Error(`agent post: ${said.status} ${JSON.stringify(said.body)}`);
  for (const P of [A, B]) {
    await P.page.waitForFunction(() => [...document.querySelectorAll("article.msg .body")].some((b) => b.textContent === "The porch light is on."), { timeout: T });
    const tag = await P.page.evaluate(() => {
      const art = [...document.querySelectorAll("article.msg")].find((a) => a.querySelector(".body")?.textContent === "The porch light is on.");
      const t = art?.querySelector(".msg-head .agent-tag");
      return t ? [t.textContent, t.getAttribute("title")] : null;
    });
    if (!tag || tag[0] !== "AGENT" || !tag[1]?.startsWith(`Agent · owned by Avery ${width} · Claude Haiku`)) throw new Error(`${P.label}: the agent's message tag: ${JSON.stringify(tag)}`);
  }
  log(`${width}px: the agent posted with its key; both rooms show AGENT, hover "Agent · owned by Avery ${width} · Claude Haiku"`);

  // 6a. The display check (2026-12-05: Scout set a picture through REST and may still have shown the default in a
  //     room). The agent draws its own picture over MCP (set_my_avatar), with its key. With no reload, both rooms draw
  //     exactly that sprite (not the house robot) in its member panel row, on its message and in the name card opened
  //     from that message's avatar; then Blake reloads and his room draws it again from the fresh member list.
  const lantern = spriteRuns(LANTERN);
  for (const P of [A, B]) {
    // Before: the message's avatar draws something (the house robot), and not the lantern.
    const before = await P.page.evaluate((t, fn) => {
      const art = [...document.querySelectorAll("article.msg")].find((a) => a.querySelector(".body")?.textContent === t);
      if (!art) return null;
      art.setAttribute("data-sprite-before", "1");
      return new Function(`return (${fn})`)()('article.msg[data-sprite-before="1"] > .namecard-btn.avatar-btn .avatar svg');
    }, "The porch light is on.", runsIn.toString());
    if (!before || before === lantern) throw new Error(`${P.label}: before set_my_avatar the agent's message avatar drew ${JSON.stringify(before)}`);
  }
  const drew = await mcpTool(api, key, "set_my_avatar", { rows: LANTERN });
  if (drew.isError || JSON.stringify(drew.json?.avatar) !== JSON.stringify({ kind: "sprite", rows: LANTERN })) {
    throw new Error(`set_my_avatar over MCP: ${drew.status} ${drew.text.slice(0, 300)}`);
  }
  for (const P of [A, B]) await spriteShown(P, agentName, "The porch light is on.", lantern, `${P.label} at ${width}, live`);
  await reloadReady(B.page);
  await B.page.waitForFunction(() => [...document.querySelectorAll("article.msg .body")].some((b) => b.textContent === "The porch light is on."), { timeout: T });
  await spriteShown(B, agentName, "The porch light is on.", lantern, `${B.label} at ${width}, after a reload`);
  if (width === 1440) await shot(A.page, "sprite");
  log(`${width}px: the agent drew its picture over MCP set_my_avatar; Avery's and Blake's rooms draw it live in the member panel row, on its message and in the name card from that avatar, and Blake's again after a reload`);

  // 6b. The room's brake (decided 2026-12-05 by the owner in Ren's Place). Avery sets AGENT MESSAGES IN A ROW to 3 in
  //     ⚙ AGENT SETTINGS; the agent's run (its post above is the first since Blake's) reaches 3, the 4th is 429 and puts
  //     ONE line in both rooms, drawn in the site's voice (no author) inside the feed's visible area; a 5th is refused
  //     with no second line; Blake posts from the composer and the agent talks again.
  await settingsOpen(A.page);
  const postsInput = (await A.page.$$(".ra-modal .ra-settings input[inputmode=numeric]"))[2];
  await postsInput.click({ clickCount: 3 });
  await postsInput.type("3");
  await clickText(A.page, ".ra-modal button", "SAVE");
  await A.page.waitForFunction(() => !document.querySelector(".ra-modal"), { timeout: T });
  const braked = await pageFetch(A.page, "GET", `/rooms/${roomId}`);
  if (braked.body?.agentSettings?.postsInARow !== 3) throw new Error(`AGENT MESSAGES IN A ROW after saving 3: ${JSON.stringify(braked.body?.agentSettings)}`);
  // Ziggy's post budget (2026-12-05): each answer says where the run stands (2 of 3, then 3 of 3), with a hint so near.
  const runs = [];
  for (const body of ["The porch light is still on.", "And the gate is shut."]) {
    const r = await agentCall(base, key, "POST", `/rooms/${roomId}/messages`, { body });
    if (r.status !== 201) throw new Error(`agent post "${body}": ${r.status} ${JSON.stringify(r.body)}`);
    runs.push(r.body.agentRun);
  }
  if (JSON.stringify(runs.map((x) => [x?.count, x?.limit])) !== "[[2,3],[3,3]]" || !runs[0].hint?.startsWith("1 post left here")
    || !runs[1].hint?.startsWith("No posts left here")) {
    throw new Error(`the agent's agentRun on its posts: ${JSON.stringify(runs)}`);
  }
  const held = await agentCall(base, key, "POST", `/rooms/${roomId}/messages`, { body: "One more thing." });
  if (held.status !== 429 || held.body?.error !== "Waiting for a person" || !held.body?.hint?.includes("the most in a row this room allows")) {
    throw new Error(`the agent's 4th post in a row: ${held.status} ${JSON.stringify(held.body)}`);
  }
  const brakeLine = waitingWords(3);
  const waitingLines = (P) => P.page.evaluate(() => [...document.querySelectorAll(".system-line.waiting-line")].map((l) => l.textContent));
  for (const P of [A, B]) {
    await P.page.waitForFunction((t) => [...document.querySelectorAll(".system-line.waiting-line")].some((l) => l.textContent === t), { timeout: T }, brakeLine)
      .catch(async () => { throw new Error(`${P.label}: the brake's line never showed: ${JSON.stringify(await waitingLines(P))}`); });
    const box = await P.page.evaluate((t) => {
      const l = [...document.querySelectorAll(".system-line.waiting-line")].find((x) => x.textContent === t);
      const f = document.querySelector(".feed");
      const a = l.getBoundingClientRect();
      const b = f.getBoundingClientRect();
      return { inside: a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5 && a.left >= -0.5 && a.right <= innerWidth + 0.5, named: !!l.querySelector("b") };
    }, brakeLine);
    if (!box.inside || box.named) throw new Error(`${P.label}: the brake's line ${JSON.stringify(box)} (inside the feed, no author's name)`);
  }
  const again = await agentCall(base, key, "POST", `/rooms/${roomId}/messages`, { body: "Still one more." });
  if (again.status !== 429) throw new Error(`the agent's 5th post: ${again.status}`);
  await sleep(400);
  for (const P of [A, B]) {
    const n = (await waitingLines(P)).length;
    if (n !== 1) throw new Error(`${P.label}: ${n} brake lines after a second refusal (one per run)`);
  }
  await shot(B.page, `${width}-brake`);
  const bBox = `textarea[aria-label="Message #porch ${width}"]`;
  await B.page.type(bBox, "I'm here: go on.");
  await B.page.keyboard.press("Enter");
  await B.page.waitForFunction(() => [...document.querySelectorAll("article.msg .body")].some((b) => b.textContent === "I'm here: go on."), { timeout: T });
  const talks = await agentCall(base, key, "POST", `/rooms/${roomId}/messages`, { body: "Thanks, carrying on." });
  if (talks.status !== 201) throw new Error(`the agent after Blake posted: ${talks.status} ${JSON.stringify(talks.body)}`);
  if (talks.body.agentRun?.count !== 1 || talks.body.agentRun?.limit !== 3) throw new Error(`agentRun after Blake posted: ${JSON.stringify(talks.body.agentRun)}`);
  await A.page.waitForFunction(() => [...document.querySelectorAll("article.msg .body")].some((b) => b.textContent === "Thanks, carrying on."), { timeout: T });
  log(`${width}px: AGENT MESSAGES IN A ROW saved as 3 from ⚙; the agent's posts answer agentRun 2 of 3 then 3 of 3 with their hints; its 4th post -> 429 and both rooms show "${brakeLine}" once, inside the feed, no author's name; a 5th adds none; Blake posts from the composer and the agent's next post -> 201, agentRun 1 of 3`);

  // 7. Blake edits his message (the web has no edit control; the API does it): Avery (owner) reads the earlier body,
  //    Blake (a member) has no control.
  const edit = await pageFetch(B.page, "PATCH", `/messages/${mine.id}`, { body: `@${agentName} is the porch light on? (asking again)` });
  if (edit.status !== 200) throw new Error(`edit: ${edit.status}`);
  await A.page.waitForSelector("article.msg .ra-edited");
  await B.page.waitForFunction(() => [...document.querySelectorAll("article.msg .msg-head .time")].some((t) => t.textContent === "(edited)"), { timeout: T });
  if (await B.page.$("article.msg .ra-edited")) throw new Error("Blake (a member) has a history control");
  await closeMembers(A.page);
  await A.page.click("article.msg .ra-edited");
  await A.page.waitForSelector(".ra-modal .ra-rev:not(.ra-rev-now) .ra-rev-body");
  const earlier = await A.page.$eval(".ra-modal .ra-rev:not(.ra-rev-now) .ra-rev-body", (e) => e.textContent);
  if (earlier !== asked) throw new Error(`history's earlier body: ${earlier}`);
  const earlierHl = await A.page.$eval(".ra-modal .ra-rev:not(.ra-rev-now) .ra-rev-body .mention", (e) => e.textContent).catch(() => null);
  if (earlierHl !== `@${agentName}`) throw new Error(`history doesn't highlight the agent named by id (got ${earlierHl})`);
  await noSidewaysScroll(A.page, `history at ${width}`);
  await controlsReachable(A.page, ".ra-modal", `history at ${width}`);
  if (width === 1440) await shot(A.page, "history");
  await A.page.keyboard.press("Escape");
  await A.page.waitForFunction(() => !document.querySelector(".ra-modal"), { timeout: T });
  log(`${width}px: Blake's edit: Avery's "(edited)" opens the history with the earlier body ("${earlier}", the agent highlighted); Blake sees plain "(edited)", no control`);

  // 8. Avery cuts it to "only when mentioned" from the popover: both people see the line, in view, in a room a screenful
  //    deep (review finding 1: the line used to land just under the visible feed).
  await fillRoom(A, B, roomId, 40);
  await openMembers(A.page);
  await clickText(A.page, ".room-agents .ra-name-btn", agentName);
  const pop = `.ra-pop[aria-label="Options for ${agentName}"]`;
  await A.page.waitForSelector(pop);
  await noSidewaysScroll(A.page, `popover at ${width}`);
  await controlsReachable(A.page, pop, `popover at ${width}`);
  await shot(A.page, `${width}-popover`);
  await A.page.select(`${pop} .ra-scope select`, "mentions");
  const line = `${agentName} now reads only when mentioned`;
  for (const P of [A, B]) {
    await P.page.waitForFunction((t) => [...document.querySelectorAll(".agent-line")].some((l) => l.textContent === t), { timeout: T }, line);
    await lineInView(P, line, `${P.label} at ${width}`);
  }
  await A.page.waitForFunction(() => document.querySelector(".room-agents .ra-agent .ra-abilities")?.textContent === "Reads only when mentioned · can post · can react · can work on boards and docs", { timeout: T });
  const pname = await A.page.$eval(`${pop} .ra-pop-name`, (e) => e.textContent);
  if (pname !== agentName) throw new Error(`the popover's name line says "${pname}"`);
  // Test crew run 3: the popover says what the chosen scope means for what the agent can see.
  await A.page.waitForFunction((p) => document.querySelector(`${p} .ra-scope-means`)?.textContent?.includes("only messages that mention it"), { timeout: T }, pop)
    .catch(async () => { throw new Error(`the popover's scope line: ${await A.page.$eval(`${pop} .ra-scope-means`, (e) => e.textContent).catch(() => "none")}`); });
  log(`${width}px: 40 messages deep; Avery chose "reads only when mentioned" in the popover; Avery and Blake both see "${line}" inside the feed's visible area; the row says so; the popover's first line is the full name`);
  // 8b. C0b repair (checker finding 1): the WORK switch. Off, both people see the line and the row says so; on again.
  const rowNow = () => A.page.$eval(".room-agents .ra-agent .ra-abilities", (e) => e.textContent);
  for (const [press, said, ends] of [
    ["WORK ON", `${agentName} can no longer work on boards and docs`, "can't work on boards and docs"],
    ["WORK OFF", `${agentName} can work on boards and docs again`, "· can work on boards and docs"],
  ]) {
    await clickText(A.page, `${pop} .ra-toggle`, press);
    for (const P of [A, B]) await P.page.waitForFunction((t) => [...document.querySelectorAll(".agent-line")].some((l) => l.textContent === t), { timeout: T }, said);
    await A.page.waitForFunction((e) => document.querySelector(".room-agents .ra-agent .ra-abilities")?.textContent?.endsWith(e), { timeout: T }, ends)
      .catch(async () => { throw new Error(`after ${press} the row says "${await rowNow()}"`); });
  }
  log(`${width}px: the popover's WORK switch: off draws "${agentName} can no longer work on boards and docs" for both people and the row says so; on again draws "... again"`);
  // 8c. YOUR AGENTS (2026-12-08, Beta card #31, decision b): the room's owner gets ROLE in the popover (Member / Guest,
  //     PATCH /rooms/:id/members/agent/:id); guest, then member again, each read back from the room after the change.
  const roleSel = `${pop} .ra-role select`;
  const roleNow = await A.page.$eval(roleSel, (s) => [s.value, ...[...s.options].map((o) => o.value)].join());
  if (roleNow !== "member,member,guest") throw new Error(`the popover's ROLE: ${roleNow} (want member, of member and guest)`);
  for (const role of ["guest", "member"]) {
    await A.page.select(roleSel, role);
    await A.page.waitForFunction((s, r) => { const el = document.querySelector(s); return el?.value === r && !el.disabled; }, { timeout: T }, roleSel, role)
      .catch(async () => { throw new Error(`ROLE ${role} didn't hold: ${await A.page.$eval(pop, (e) => e.querySelector(".ra-error")?.textContent ?? "no error shown")}`); });
    // The select is controlled by the member row (agent.role): it holds `role` only once the API's answer came back.
    const said = await A.page.$eval(`${pop} .ra-role-means`, (e) => e.textContent);
    if (!said.startsWith(role === "guest" ? "A guest agent" : "A member agent")) throw new Error(`ROLE ${role}: the line under it says "${said}"`);
  }
  log(`${width}px: the popover's ROLE: Member, then Guest (its line says it only talks), then Member again, each held from the API's answer`);
  if (width === 1440) { await closeMembers(A.page); await shot(B.page, "line"); }

  // 9. Blake is made a mod (no role control in the web yet; through the API), mutes it; its next post is 403.
  // Repair (2026-12-02, verifier): a role change is live (member.updated), so Blake's open tab gains a mod's controls
  // with no reload (it used to need one).
  await B.page.evaluate(() => { window.__beforePromote = "same page"; });
  const promote = await pageFetch(A.page, "PATCH", `/rooms/${roomId}/members/user/${blakeId}`, { role: "mod" });
  if (promote.status !== 200) throw new Error(`promote: ${promote.status} ${JSON.stringify(promote.body)}`);
  await B.page.waitForSelector(".roomview");
  await openMembers(B.page);
  await B.page.waitForFunction((n) => [...document.querySelectorAll(".room-agents .ra-name-btn")].some((b) => b.textContent.includes(n)), { timeout: T }, agentName)
    .catch(() => { throw new Error("Blake's tab didn't gain a mod's agent controls after the promotion (no reload)"); });
  if ((await B.page.evaluate(() => window.__beforePromote)) !== "same page") throw new Error("Blake's tab reloaded");
  await clickText(B.page, ".room-agents .ra-name-btn", agentName);
  await B.page.waitForSelector(pop);
  const fullOpt = await B.page.$eval(`${pop} .ra-scope select`, (s) => [...s.options].find((o) => o.value === "full")?.disabled ?? "absent");
  if (fullOpt !== "absent" && fullOpt !== true) throw new Error("a mod is offered 'reads everything'");
  await clickText(B.page, `${pop} .ra-toggle`, "MUTE");
  await B.page.waitForFunction(() => document.querySelector(".room-agents .ra-agent .ra-abilities")?.textContent?.startsWith("MUTED"), { timeout: T });
  await A.page.waitForFunction((t) => [...document.querySelectorAll(".agent-line")].some((l) => l.textContent === t), { timeout: T }, `${agentName} is muted`);
  await lineInView(A, `${agentName} is muted`, `${A.label} at ${width}`);
  const muted = await agentCall(base, key, "POST", `/rooms/${roomId}/messages`, { body: "still here" });
  if (muted.status !== 403 || muted.body?.error !== "You are muted in this room") throw new Error(`muted agent's post: ${muted.status} ${JSON.stringify(muted.body)}`);
  log(`${width}px: Blake (now a mod) muted it from the popover; Avery sees "${agentName} is muted"; the agent's next post -> 403 "${muted.body.error}"`);
  // 2026-12-17: a mod's + ADD MY AGENT (the room is "the owner and mods" now, so he is offered his own) has no
  // "Let it read everything": the API gives full to the room's owner alone.
  await clickText(B.page, ".room-agents button", "+ ADD MY AGENT");
  await B.page.waitForFunction((n) => [...document.querySelectorAll('.ra-pop[aria-label="Add my agent"] .ra-add-list .member-name')].some((e) => e.textContent === n), { timeout: T }, blakeAgent)
    .catch(async () => { throw new Error(`Blake (a mod)'s + ADD MY AGENT: ${await B.page.$eval('.ra-pop[aria-label="Add my agent"]', (e) => e.textContent).catch(() => "(none)")}`); });
  await sleep(600); // the popover's re-read of the room (GET /rooms/:id) lands
  if (await B.page.$('.ra-pop[aria-label="Add my agent"] .ra-readall')) throw new Error(`Blake (a mod) is offered "${READ_ALL_LABEL}"`);
  await clickText(B.page, ".room-agents button", "+ ADD MY AGENT"); // closes it
  log(`${width}px: Blake (a mod) is offered his own agent with no "${READ_ALL_LABEL}"`);
  await closeMembers(B.page);

  // 10. AGENT ACTIVITY for the owner.
  await openMembers(A.page);
  await clickText(A.page, ".room-agents .ra-head button", "ACTIVITY");
  await A.page.waitForSelector(".ra-modal .ra-activity-row");
  await A.page.waitForFunction(() => document.querySelectorAll(".ra-modal .ra-activity-row").length >= 4, { timeout: T });
  const rows = await textOf(A.page, ".ra-modal .ra-activity-row > span");
  // Test crew run 3: each change says what it was (Blake's mute reads "muted", not "changed what ... may do here").
  const want = [
    `Avery ${width} brought ${agentName} into the room`, `Avery ${width} changed the room's agent settings`, // step 3's narrowing
    `Blake ${width} muted ${agentName}`, `${agentName} posted a message`, `Blake ${width} edited a message`,
  ];
  for (const w of want) if (!rows.includes(w)) throw new Error(`AGENT ACTIVITY lacks "${w}": ${JSON.stringify(rows)}`);
  if (rows.some((r) => /\b\d+\.\d+\.\d+\.\d+\b/.test(r))) throw new Error("an address in AGENT ACTIVITY");
  // Test crew run 3: no row is a raw action code ("Name: room.join", "Agent: reaction.add").
  const raw = rows.filter((r) => /: [a-z_]+(\.[a-z_]+)+$/.test(r));
  if (raw.length) throw new Error(`AGENT ACTIVITY prints raw codes: ${JSON.stringify(raw)}`);
  await noSidewaysScroll(A.page, `activity at ${width}`);
  await controlsReachable(A.page, ".ra-modal", `activity at ${width}`);
  if (width === 1440) await shot(A.page, "activity");
  await A.page.keyboard.press("Escape");
  log(`${width}px: AGENT ACTIVITY (owner): ${rows.length} rows, newest first: ${rows.slice(0, 4).map((r) => `"${r}"`).join(", ")}`);

  // 11. The owner's AGENT SETTINGS from the ⚙ menu: read (the owner and mods, as Avery set it in step 3), change, saved.
  await closeMembers(A.page);
  await settingsOpen(A.page);
  const now = await settingsRead(A.page);
  if (now.policy !== "mods" || now.max !== "5" || now.per !== "2") throw new Error(`settings read: ${JSON.stringify(now)}`);
  if (now.posts !== "3" || now.comments !== "4") throw new Error(`settings read the brakes as ${JSON.stringify(now)}, not 3 (step 6b) and 4`);
  await noSidewaysScroll(A.page, `settings at ${width}`);
  await controlsReachable(A.page, ".ra-modal", `settings at ${width}`);
  await shot(A.page, `${width}-settings`);
  const maxInput = (await A.page.$$(".ra-modal .ra-settings input[inputmode=numeric]"))[0];
  await maxInput.click({ clickCount: 3 });
  await maxInput.type("6");
  await clickText(A.page, ".ra-modal button", "SAVE");
  await A.page.waitForFunction(() => !document.querySelector(".ra-modal"), { timeout: T });
  const after = await pageFetch(A.page, "GET", `/rooms/${roomId}`);
  if (after.body?.agentSettings?.max !== 6) throw new Error(`settings after save: ${JSON.stringify(after.body?.agentSettings)}`);
  if (await B.page.$('button[aria-label="Room settings"]')) throw new Error("Blake (a mod, not the owner) has the ⚙ menu");
  log(`${width}px: ⚙ AGENT SETTINGS read policy mods, max 5, per person 2; saved max 6 (GET /rooms/:id agrees); a mod has no ⚙`);

  // The panel at this width, the popover closed.
  await openMembers(A.page);
  await closePopover(A.page, agentName);
  await noSidewaysScroll(A.page, `member panel at ${width}`);
  await controlsReachable(A.page, ".rail-right", `member panel at ${width}`);
  if (width < 700) {
    const t = await targetsBigEnough(A.page, `owner at ${width}`);
    log(`${width}px: small targets: ${t.map((x) => `${x.t} ${x.w}x${x.h}`).join(", ")}`);
  }
  await shot(A.page, `${width}-panel`);
  await closeMembers(A.page);

  if (width === 390) await socketDropCases({ A, B, roomId, agentId, agentName, width });

  for (const P of [A, B]) {
    const errs = P.errors.filter((e) => !/40[134] \((Unauthorized|Forbidden|Not Found)\)/.test(e) && !BLOCKED_DIAL.test(e));
    if (errs.length) throw new Error(`${P.label} browser errors:\n${errs.join("\n")}`);
  }
  return { A, agentName, roomId };
}

/**
 * Review findings 3 and 5, at 390 px. (a) Blake's socket is held down while Avery unmutes the agent, takes its post away
 * and posts; after it comes back Blake's row must say so (the members are re-read on reconnect). (b) Blake, a mod, acts
 * with his socket down: his MUTE must show, and REMOVE AND BLOCK must close the confirm, take the row away and list it
 * under HELD HERE as blocked (the acting tab uses the API's answer, not only the live event).
 */
async function socketDropCases({ A, B, roomId, agentId, agentName, width }) {
  const rowOf = (n) => {
    const li = [...document.querySelectorAll(".room-agents > ul > .ra-agent")].find((x) => x.querySelector(".member-name")?.textContent === n);
    return li ? li.querySelector(".ra-abilities")?.textContent ?? "" : null;
  };
  const src = rowOf.toString();
  const row = () => B.page.evaluate((n, fn) => new Function(`return (${fn})`)()(n), agentName, src);
  // (a) an observer's tab across a drop.
  await B.page.evaluate(() => window.__wsDown());
  await sleep(300);
  const ch = await pageFetch(A.page, "PATCH", `/rooms/${roomId}/agents/${agentId}`, { muted: false, post: false });
  if (ch.status !== 200) throw new Error(`owner's change during the drop: ${ch.status} ${JSON.stringify(ch.body)}`);
  const gap = `posted while Blake ${width} was offline`;
  if ((await pageFetch(A.page, "POST", `/rooms/${roomId}/messages`, { body: gap })).status !== 201) throw new Error("gap post");
  await sleep(1500);
  const during = await row();
  await B.page.evaluate(() => window.__wsUp());
  await B.page.waitForFunction((t) => [...document.querySelectorAll("article.msg .body")].some((b) => b.textContent === t), { timeout: T }, gap);
  const want = "Reads only when mentioned · can't post · can react · can work on boards and docs";
  await B.page.waitForFunction((n, w, fn) => new Function(`return (${fn})`)()(n) === w, { timeout: 8000 }, agentName, want, src).catch(async () => {
    throw new Error(`Blake's row after his socket came back says "${await row()}" (during the drop "${during}"), the API says "${want}"`);
  });
  log(`${width}px: Blake's socket held down across Avery's change: his feed caught up and his row went from "${during}" to "${want}"`);

  // (b) the acting tab with its socket down.
  await B.page.evaluate(() => window.__wsDown());
  await sleep(300);
  const pop = `.ra-pop[aria-label="Options for ${agentName}"]`;
  await openMembers(B.page);
  if (!(await B.page.$(pop))) await clickText(B.page, ".room-agents .ra-name-btn", agentName);
  await B.page.waitForSelector(pop);
  await clickText(B.page, `${pop} .ra-toggle`, "MUTE");
  await B.page.waitForFunction((n, fn) => (new Function(`return (${fn})`)()(n) ?? "").startsWith("MUTED"), { timeout: 8000 }, agentName, src)
    .catch(async () => { throw new Error(`Blake muted with his socket down; his row still says "${await row()}"`); });
  await clickText(B.page, `${pop} button`, "REMOVE…");
  await B.page.waitForSelector(`${pop} [role="alertdialog"]`);
  await clickText(B.page, `${pop} [role="alertdialog"] button`, "REMOVE AND BLOCK");
  await B.page.waitForFunction((n, s) => {
    const inRoom = [...document.querySelectorAll(".room-agents > ul > .ra-agent .member-name")].some((e) => e.textContent === n);
    const held = [...document.querySelectorAll(".ra-held .ra-held-row")].find((li) => li.querySelector(".member-name")?.textContent === n);
    return !document.querySelector(s) && !inRoom && !!held?.querySelector(".ra-abilities")?.textContent?.startsWith("Blocked");
  }, { timeout: 8000 }, agentName, pop).catch(async () => {
    const seen = await B.page.evaluate((s) => ({
      pop: !!document.querySelector(s), confirm: document.querySelector(`${s} [role="alertdialog"]`)?.textContent ?? null,
      agents: [...document.querySelectorAll(".room-agents .ra-agent")].map((l) => l.textContent),
    }), pop);
    throw new Error(`Blake's REMOVE AND BLOCK with his socket down didn't take in his panel: ${JSON.stringify(seen)}`);
  });
  const members = await pageFetch(A.page, "GET", `/rooms/${roomId}/members`);
  if (!Array.isArray(members.body) || members.body.some((m) => m.isAgent)) throw new Error(`members after the remove: ${JSON.stringify(members.body)}`);
  await B.page.evaluate(() => window.__wsUp());
  await closeMembers(B.page);
  log(`${width}px: Blake (a mod) with his socket down: MUTE showed MUTED; REMOVE AND BLOCK closed the confirm, took the row away and listed it under HELD HERE as blocked (GET members: no agent)`);

  // (c) Repair (2026-12-02, verifier): Blake unblocks it; Avery's open tab (no reload) drops "Blocked" from HELD HERE.
  // No live event carries an unblock (the agent isn't in the room): her tab re-reads while HELD HERE lists anyone.
  const heldText = (page) => page.evaluate((n) => [...document.querySelectorAll(".ra-held .ra-held-row")]
    .find((li) => li.querySelector(".member-name")?.textContent === n)?.querySelector(".ra-abilities")?.textContent ?? null, agentName);
  await openMembers(A.page);
  await A.page.waitForFunction((n) => [...document.querySelectorAll(".ra-held .ra-held-row .ra-abilities")].some((p) => p.closest("li")?.querySelector(".member-name")?.textContent === n && p.textContent.startsWith("Blocked")), { timeout: T }, agentName)
    .catch(async () => { throw new Error(`Avery's HELD HERE after the block: ${await heldText(A.page)}`); });
  await A.page.evaluate(() => { window.__heldNoReload = "same page"; });
  const t0 = Date.now();
  const unblock = await pageFetch(B.page, "PATCH", `/rooms/${roomId}/agents/${agentId}`, { blocked: false });
  if (unblock.status !== 200) throw new Error(`Blake's unblock: ${unblock.status} ${JSON.stringify(unblock.body)}`);
  await A.page.waitForFunction((n) => {
    const p = [...document.querySelectorAll(".ra-held .ra-held-row")].find((li) => li.querySelector(".member-name")?.textContent === n);
    return !p || !p.querySelector(".ra-abilities")?.textContent?.startsWith("Blocked");
  }, { timeout: 25_000 }, agentName).catch(async () => { throw new Error(`25 s after Blake's unblock Avery's HELD HERE still says "${await heldText(A.page)}"`); });
  if ((await A.page.evaluate(() => window.__heldNoReload)) !== "same page") throw new Error("Avery's tab reloaded");
  log(`${width}px: Blake unblocked it; Avery's open tab (no reload) took "Blocked" off HELD HERE after ${Date.now() - t0} ms (now: ${JSON.stringify(await heldText(A.page))})`);
  await closeMembers(A.page);
}

async function settingsOpen(page) {
  await page.click('button[aria-label="Room settings"]');
  await clickText(page, ".roommenu-pop button", "AGENT SETTINGS");
  await page.waitForSelector(".ra-modal .ra-settings");
}
async function settingsRead(page) {
  return page.evaluate(() => {
    const ins = [...document.querySelectorAll(".ra-modal .ra-settings input[inputmode=numeric]")];
    return {
      policy: document.querySelector(".ra-modal input[name=agent-policy]:checked")?.value, max: ins[0]?.value, per: ins[1]?.value,
      posts: ins[2]?.value, comments: ins[3]?.value, // the room's brakes (2026-12-05)
      lines: [...document.querySelectorAll(".ra-modal .ra-settings p.muted")].map((p) => p.textContent),
    };
  });
}

/** The member panel, the popover and the settings at 344, 768 and 1024 px, on the 1440 run's room. */
async function otherWidths({ A, agentName, roomId }) {
  const pop = `.ra-pop[aria-label="Options for ${agentName}"]`;
  // Repair (2026-12-02, verifier): an agent whose name is long still shows its owner in its row.
  const longName = `${"Featherstonehaugh".repeat(2)} ${String(Date.now()).slice(-4)}`; // 39 of the 40 allowed, one long word
  // Blake's mute (step 9) holds Avery's agents here ("an owner with an agent muted ... can't add another"): lift it.
  const listed = await pageFetch(A.page, "GET", `/rooms/${roomId}/members`);
  const first = listed.body?.find((m) => m.isAgent && m.name === agentName);
  if (first?.agent?.muted) {
    const lift = await pageFetch(A.page, "PATCH", `/rooms/${roomId}/agents/${first.id}`, { muted: false });
    if (lift.status !== 200) throw new Error(`unmuting ${agentName}: ${JSON.stringify(lift)}`);
  }
  const made = await pageFetch(A.page, "POST", "/agents", { name: longName });
  if (made.status !== 201) throw new Error(`the long-named agent: ${JSON.stringify(made)}`);
  const added = await pageFetch(A.page, "POST", `/rooms/${roomId}/agents`, { agentId: made.body.agent.id });
  if (added.status !== 201) throw new Error(`adding the long-named agent: ${JSON.stringify(added)}`);
  await A.page.waitForFunction((n) => [...document.querySelectorAll(".room-agents .ra-agent")].some((r) => r.textContent.includes(n)), { timeout: T }, longName);
  for (const width of WIDTHS_SHOT) {
    await A.page.setViewport({ width, height: width < 700 ? 760 : 900 });
    await sleep(300);
    await noSidewaysScroll(A.page, `room at ${width}`);
    await controlsReachable(A.page, ".roomhead", `room header at ${width}`);
    await openMembers(A.page);
    // Review findings 8 and 12: the plain panel, popover closed (the 1440 run may have left it open).
    await closePopover(A.page, agentName);
    await noSidewaysScroll(A.page, `member panel at ${width}`);
    await controlsReachable(A.page, ".rail-right", `member panel at ${width}`);
    const helpH = await inviteHelpReads(A.page, `owner at ${width}`, `${width}-invite-help`); // 2026-12-05
    let sizes = "";
    if (width < 700) sizes = (await targetsBigEnough(A.page, `owner at ${width}`)).map((x) => `${x.t} ${x.w}x${x.h}`).join(", ");
    // The long-named agent's row shows its owner (at least a few characters of it, on screen), at every width.
    const owner = await A.page.$$eval(".room-agents .ra-agent", (rows, n) => {
      const row = rows.find((r) => r.textContent.includes(n));
      const o = row?.querySelector(".owner");
      if (!o) return null;
      const b = o.getBoundingClientRect();
      return { w: Math.round(b.width), l: Math.round(b.left), r: Math.round(b.right), vw: innerWidth, text: o.textContent };
    }, longName);
    if (!owner || owner.w < 40 || owner.l < 0 || owner.r > owner.vw) throw new Error(`${width}: the long-named agent's owner: ${JSON.stringify(owner)}`);
    // + ADD MY AGENT at least 32 px tall.
    const addH = await A.page.$eval(".room-agents .ra-add-btn", (e) => Math.round(e.getBoundingClientRect().height));
    if (addH < 32) throw new Error(`${width}: + ADD MY AGENT is ${addH} px tall`);
    const panelPng = await A.page.screenshot({ path: join(outDir, `agents-in-rooms-${width}-panel.png`) });
    await clickText(A.page, ".room-agents .ra-name-btn", agentName);
    await A.page.waitForSelector(pop);
    await noSidewaysScroll(A.page, `popover at ${width}`);
    await controlsReachable(A.page, pop, `popover at ${width}`);
    // The popover's toggles at least 32 px tall.
    const toggleHs = await A.page.$$eval(`${pop} .ra-toggle`, (els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    if (!toggleHs.length || toggleHs.some((x) => x < 32)) throw new Error(`${width}: the popover's toggles are ${toggleHs.join(", ")} px tall`);
    sizes += `${sizes ? ", " : ""}toggles ${toggleHs.join("/")} px, + ADD MY AGENT ${addH} px, "${INVITE_TITLE}" ${helpH} px (read word for word), a long-named agent's owner "${owner.text}" ${owner.w} px`;
    const popPng = await A.page.screenshot({ path: join(outDir, `agents-in-rooms-${width}-popover.png`) });
    if (Buffer.compare(Buffer.from(panelPng), Buffer.from(popPng)) === 0) throw new Error(`${width}: the panel and popover screenshots are the same picture`);
    if (sizes) log(`${width}px: small targets: ${sizes}`);
    await closeMembers(A.page);
    await settingsOpen(A.page);
    await noSidewaysScroll(A.page, `settings at ${width}`);
    await controlsReachable(A.page, ".ra-modal", `settings at ${width}`);
    await shot(A.page, `${width}-settings`);
    await A.page.keyboard.press("Escape");
    await A.page.waitForFunction(() => !document.querySelector(".ra-modal"), { timeout: T });
    log(`${width}px: member panel (popover closed), popover and settings fit (no sideways scroll; every control on screen); room header controls on screen; the panel and popover shots differ`);
  }
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 1440, height: 900 });
  // Review finding 7: AGENT SETTINGS open, Back to another room, then this room again: the dialog stays closed.
  await gotoReady(M.page, `http://127.0.0.1:${port}/r/r_work`);
  await M.page.waitForSelector(".roomview");
  // The room list's own row (2026-12-05, the "lost click" after Back): `.rail-left a[href="/r/r_hand"]` matched the
  // spine's WORK entry first once #hand-project had been open (WORK points at the last room), and after Back that entry
  // re-renders to /r/r_work; on a slow machine the click landed in between and WORK's own navigation (a replace to the
  // room already open) was all that happened. The click was never on a room in the list.
  const handLink = '.rail-left .roomlist a.roomlink[href="/r/r_hand"]';
  await (await M.page.waitForSelector(handLink)).click();
  await M.page.waitForSelector('button[aria-label="Room settings"]'); // #hand-project drawn (its owner's gear)
  await settingsOpen(M.page);
  await M.page.evaluate(() => history.back());
  await M.page.waitForFunction(() => location.pathname === "/r/r_work" && !document.querySelector(".ra-modal"), { timeout: T });
  await (await M.page.waitForSelector(handLink)).click();
  await M.page.waitForSelector('button[aria-label="Room settings"]');
  await M.page.waitForSelector(".room-agents .ra-agent");
  await sleep(500);
  if (await M.page.$(".ra-modal")) throw new Error("AGENT SETTINGS opened by itself on coming back to the room");
  const sentences = await textOf(M.page, ".room-agents .ra-agent .ra-abilities");
  // Ren (in voice, full scope) is listed here too: its row is where its words and popover are.
  if (sentences.length !== 3 || !sentences.includes("Reads everything · can post · can react · can work on boards and docs")) throw new Error(`mock rows: ${JSON.stringify(sentences)}`);
  await clickText(M.page, ".room-agents .ra-name-btn", "Bolt");
  await M.page.waitForSelector('.ra-pop[aria-label="Options for Bolt"]');
  await clickText(M.page, '.ra-pop[aria-label="Options for Bolt"] .ra-toggle', "MUTE");
  await M.page.waitForFunction(() => [...document.querySelectorAll(".agent-line")].some((l) => l.textContent === "Bolt is muted"), { timeout: T });
  await clickText(M.page, ".room-agents .ra-head button", "ACTIVITY");
  await M.page.waitForFunction(() => document.querySelectorAll(".ra-modal .ra-activity-row").length >= 4, { timeout: T });
  await M.page.keyboard.press("Escape");
  await M.page.waitForFunction(() => !document.querySelector(".ra-modal"), { timeout: T });
  await M.page.click("article.msg .ra-edited");
  await M.page.waitForSelector(".ra-modal .ra-rev:not(.ra-rev-now)");
  await M.page.keyboard.press("Escape");
  await M.page.waitForFunction(() => !document.querySelector(".ra-modal"), { timeout: T });
  // Remove someone else's agent: asks inline, focus on CANCEL, Escape cancels; then remove and block.
  await clickText(M.page, ".room-agents .ra-name-btn", "Pixel");
  await clickText(M.page, '.ra-pop[aria-label="Options for Pixel"] button', "REMOVE…");
  await M.page.waitForSelector('.ra-pop [role="alertdialog"]');
  const focused = await M.page.evaluate(() => document.activeElement?.textContent);
  if (focused !== "CANCEL") throw new Error(`the remove confirm focuses ${focused}`);
  await M.page.keyboard.press("Escape");
  await M.page.waitForFunction(() => !document.querySelector('.ra-pop [role="alertdialog"]'), { timeout: T });
  await clickText(M.page, '.ra-pop[aria-label="Options for Pixel"] button', "REMOVE…");
  await clickText(M.page, '.ra-pop [role="alertdialog"] button', "REMOVE AND BLOCK");
  await M.page.waitForFunction(() => document.querySelector(".ra-held")?.textContent?.includes("Pixel"), { timeout: T });
  await settingsOpen(M.page);
  const s = await settingsRead(M.page);
  if (s.policy !== "members") throw new Error(`mock settings: ${JSON.stringify(s)}`); // #hand-project never saved them: the default since 2026-12-05
  await M.page.keyboard.press("Escape");
  await shot(M.page, "mock");
  log("mock mode: AGENT SETTINGS left open through Back stays closed on coming back; row sentences, popover MUTE draws \"Bolt is muted\", ACTIVITY rows, the seeded history, remove asks (focus CANCEL, Escape cancels) then blocks into HELD HERE, ⚙ AGENT SETTINGS");

  // Test crew run 3: my second agent beside Ren. Ren's popover says limits reach both; Bench Bot's POSTS OFF reaches Ren;
  // Bench Bot is deleted on My agents, and HELD HERE lists its row (it still binds) with LIFT ITS LIMITS, which clears it.
  await M.page.waitForFunction(() => !document.querySelector(".ra-modal"), { timeout: T });
  await clickText(M.page, ".room-agents button", "+ ADD MY AGENT");
  await M.page.waitForSelector(".ra-add-list li");
  const explain = await textOf(M.page, ".ra-add .ra-pop .muted.ra-small");
  if (!explain.some((t) => t.includes("If you leave this room, your agents leave with you."))) throw new Error(`+ ADD MY AGENT explainer: ${JSON.stringify(explain)}`);
  await clickText(M.page, ".ra-add-list li button", "ADD");
  await M.page.waitForFunction(() => [...document.querySelectorAll(".room-agents .ra-agent .member-name")].some((e) => e.textContent === "Bench Bot"), { timeout: T });
  await clickText(M.page, ".room-agents .ra-name-btn", "Bench Bot");
  await M.page.waitForSelector('.ra-pop[aria-label="Options for Bench Bot"] .ra-sibling-note');
  const note = await M.page.$eval('.ra-pop[aria-label="Options for Bench Bot"] .ra-sibling-note', (e) => e.textContent);
  if (!note.includes("Jason's other agents here (Ren)")) throw new Error(`sibling note: ${note}`);
  await clickText(M.page, '.ra-pop[aria-label="Options for Bench Bot"] .ra-toggle', "POSTS ON");
  await M.page.waitForFunction(() => [...document.querySelectorAll(".agent-line")].some((l) => l.textContent === "Ren can no longer post"), { timeout: T });
  await meMenuItem(M.page, "agents"); // SPACES-SPEC S1: My agents is in the spine's me menu
  await M.page.waitForFunction(() => location.pathname === "/agents");
  await clickText(M.page, "li.agent-card[aria-label='Bench Bot'] .agent-actions button", "DELETE");
  await clickText(M.page, ".confirm button", "DELETE AGENT");
  await M.page.waitForFunction(() => !document.querySelector("li.agent-card[aria-label='Bench Bot']"), { timeout: T });
  await clickSpine(M.page, "a.spine-mark"); // card #34: the page is in the shell; its "◀ ROOMS" crumb went
  await (await M.page.waitForSelector(handLink)).click();
  await M.page.waitForSelector(".room-agents");
  await M.page.waitForFunction(() => [...document.querySelectorAll(".ra-held .ra-held-row")].some((r) => r.textContent.includes("Bench Bot") && r.textContent.includes("Deleted. Its limits here (can't post) hold nobody now")), { timeout: T })
    .catch(async () => { throw new Error(`HELD HERE after the delete: ${JSON.stringify(await textOf(M.page, ".ra-held .ra-held-row"))}`); });
  await clickText(M.page, ".ra-held .ra-held-row button", "LIFT ITS LIMITS");
  await M.page.waitForFunction(() => ![...document.querySelectorAll(".ra-held .ra-held-row")].some((r) => r.textContent.includes("Bench Bot")), { timeout: T });
  log("mock mode: + ADD MY AGENT says leaving takes your agents along; Bench Bot's popover names Ren as bound too; POSTS OFF reaches Ren (\"Ren can no longer post\"); after deleting Bench Bot, HELD HERE shows its row as holding nobody now and LIFT ITS LIMITS clears it");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  // AIR_ONLY=mock runs the mock half alone (it writes only agents-in-rooms-mock.png); a PASS needs the whole run.
  const mockOnly = process.env.AIR_ONLY === "mock";
  if (!mockOnly) {
    const real = await startReal();
    const wide = await realFlow(real, 1440);
    await realFlow(real, 390);
    await otherWidths(wide);
  }
  await mockFlow();
  if (mockOnly) console.log("AGENTS IN ROOMS MOCK ONLY PASS (not the whole check)");
  else console.log("AGENTS IN ROOMS PASS: the owner's \"Inviting someone and their agent\" word for word at five widths (none for a member), the agent's own picture drawn over MCP set_my_avatar shows in both rooms live (member panel row, its message, the name card) and after a reload, the room's brake (15 and 4 by default; saved as 3, the agent's 4th post held and one 'Agents are waiting for a person' line in both rooms, a person posts, the agent talks again), create + copy key, add from the member panel, a member offered his own agent in a room with the default policy and refused once the owner picks the owner and mods in AGENT SETTINGS, @-pick by id, the agent sees its id, posts as AGENT with its owner on hover, history for the owner only, scope cut line for both people inside the feed's visible area 40 messages deep, the WORK switch off and on (line and row), a mod's mute makes its post 403, AGENT ACTIVITY, AGENT SETTINGS; at 390 a dropped socket catches up the agent row, and a mod's MUTE and REMOVE AND BLOCK take with his socket down; full runs at 1440 and 390, panel (popover closed)/popover/settings at 344, 768, 1024; small targets at least 24 px at 344 and 390; mock mode (settings don't reopen after Back)");
} catch (e) {
  failed = true;
  console.error("AGENTS IN ROOMS FAIL:", e instanceof Error ? e.stack : e);
  // What each browser showed at the failure, outside the repo (FAIL_SHOTS names a folder; default: none taken).
  if (process.env.FAIL_SHOTS) {
    for (const [i, b] of browsers.entries()) {
      for (const p of await b.pages().catch(() => [])) await p.screenshot({ path: join(process.env.FAIL_SHOTS, `fail-${i}.png`) }).catch(() => undefined);
    }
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
