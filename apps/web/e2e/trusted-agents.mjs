// What: browser check for AGENT-PERMISSIONS-SPEC P1, the trusted agent (per room), against the REAL API. Runs by hand,
// not in `npm test` (CI has no browser job).
// Why: the slice's done-means: the room's owner grants TRUSTED from the room's AGENTS panel, the TRUSTED tag shows at
// 390 and 1440 (on the owner's panel and a member's, who sees it come by itself), the room's line appears for both
// ("Avery made Porch Bot a trusted agent here"), the agent's key can then make a board, and TAKE TRUST AWAY removes the
// tag for both, draws the second line, and the agent's next board write is 403.
// How: like agents-in-rooms.mjs, it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite
// preview` take free ephemeral ports it picks (never a protected one), Chrome runs headless on throwaway profiles in temp
// folders (launched only through lib/chrome.mjs's path), and at the end it stops only the processes it started, by pid,
// and removes its temp folders. People, the room and the agent are made through the API (what this checks is the grant,
// not sign-up or My agents, which agents-in-rooms.mjs walks); the grant and its taking away are clicked.
// Run:   node apps/web/e2e/trusted-agents.mjs [--mockups]   (needs Chrome at CHROME_PATH; builds the web app itself)
// Output (a temp folder; with --mockups, docs/mockups): trusted-agent-<390|1440>-popover.png (the owner's popover with
// MAKE TRUSTED), -tag.png (the owner's panel with the tag), -member.png (the member's panel with the tag, live),
// -line.png (the room's line in the member's feed), -untrusted.png (after TAKE TRUST AWAY).
// Prints "TRUSTED AGENTS PASS" or "TRUSTED AGENTS FAIL: ...".
// Stale when: the panel's labels change (selectors are class names, button text and aria-labels), the line's words
// (live/system-lines.ts), or the grant's routes move.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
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
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-trusted-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8831, 8080, 8790, 8792, 8796]);
const NOT_TRUSTED = "Only a trusted agent can make or change boards and columns here; the room's owner or a mod decides who is trusted";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[trusted-agents ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-trust-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, name) => page.screenshot({ path: join(outDir, `trusted-agent-${name}.png`) });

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
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, name, email) {
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "trusted-agents-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

/** The page's own session calls (cookie + X-Commons), for what this check doesn't click (a room, an invite, an agent). */
const pageFetch = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, body: b === undefined ? undefined : JSON.stringify(b) });
  let json = null;
  try { json = await res.json(); } catch { /* 204 */ }
  return { status: res.status, body: json };
}, method, path, body);

async function agentCall(base, key, method, path, body) {
  const r = await fetch(`${base}/api/v1${path}`, {
    method, headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await r.json(); } catch { /* none */ }
  return { status: r.status, body: json };
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every button inside `sel` lies inside the viewport (after scrolling it into view). */
async function controlsReachable(page, sel, what) {
  const bad = await page.evaluate((s) => {
    const out = [];
    const root = document.querySelector(s);
    if (!root) return [`${s} not found`];
    for (const el of root.querySelectorAll("button, select, input, a")) {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const b = el.getBoundingClientRect();
      if (b.width === 0 && b.height === 0) continue;
      if (b.left < -0.5 || b.right > innerWidth + 0.5 || b.top < -0.5 || b.bottom > innerHeight + 0.5) {
        out.push(`${el.tagName.toLowerCase()} "${(el.textContent || "").trim().slice(0, 30)}" at [${b.left.toFixed(0)},${b.top.toFixed(0)},${b.right.toFixed(0)},${b.bottom.toFixed(0)}]`);
      }
    }
    return out;
  }, sel);
  if (bad.length) throw new Error(`${what}: controls outside the screen: ${bad.join("; ")}`);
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
  await sleep(250);
}
async function closeMembers(page) {
  if (await page.$(".app.drawer-members")) {
    await page.mouse.click(4, Math.round((await page.evaluate(() => innerHeight)) / 2));
    await page.waitForFunction(() => !document.querySelector(".app.drawer-members"), { timeout: T });
    await sleep(300);
  }
}

/** The agent row named `name` carries the TRUSTED tag (`want` true) or not, in the AGENTS panel. */
const tagIs = (page, name, want, what) => page.waitForFunction((n, w) => {
  const row = [...document.querySelectorAll(".room-agents .ra-agent")].find((r) => r.querySelector(".member-name")?.textContent === n);
  return !!row && !!row.querySelector(".ra-tag.ra-trusted") === w;
}, { timeout: T }, name, want).catch(async () => {
  const rows = await page.$$eval(".room-agents .ra-agent", (rs) => rs.map((r) => r.textContent.trim()));
  throw new Error(`${what}: the TRUSTED tag is ${want ? "missing" : "still there"}: ${JSON.stringify(rows)}`);
});

/** A stored line with `text` in the feed (its author's name in bold, then the words). */
const lineShown = (page, text, what) => page.waitForFunction((t) =>
  [...document.querySelectorAll(".feed .system-line")].some((l) => l.textContent.replace(/\s+/g, " ").includes(t)), { timeout: T }, text)
  .catch(async () => {
    const lines = await page.$$eval(".feed .system-line", (ls) => ls.map((l) => l.textContent.trim()));
    throw new Error(`${what}: no line "${text}": ${JSON.stringify(lines)}`);
  });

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
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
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

async function flow(base, width) {
  const stamp = `${Date.now()}`.slice(-6);
  const vp = { width, height: width < 700 ? 820 : 900 };
  const A = await browserAt(`owner-${width}`, vp);
  const B = await browserAt(`member-${width}`, vp);
  const agentName = `Porch Bot ${width}`;
  // Avery (the room's owner) and Blake (a member, the agent's owner); the room and Blake's agent through the API.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, `Avery ${width}`, `avery-trust-${width}-${stamp}@example.test`);
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, `Blake ${width}`, `blake-trust-${width}-${stamp}@example.test`);
  const room = await pageFetch(A.page, "POST", "/rooms", { name: `porch ${width}`, visibility: "private" });
  if (room.status !== 201) throw new Error(`room: ${room.status}`);
  const roomId = room.body.id;
  const inv = await pageFetch(A.page, "POST", `/rooms/${roomId}/invites`, {});
  const joined = await pageFetch(B.page, "POST", `/invites/${inv.body.code}/accept`);
  if (joined.status !== 200) throw new Error(`Blake's join: ${joined.status}`);
  const made = await pageFetch(B.page, "POST", "/agents", { name: agentName });
  if (made.status !== 201) throw new Error(`Blake's agent: ${made.status} ${JSON.stringify(made.body)}`);
  const { key } = made.body;
  const agentId = made.body.agent.id;
  const added = await pageFetch(B.page, "POST", `/rooms/${roomId}/agents`, { agentId });
  if (added.status !== 201) throw new Error(`add the agent: ${added.status}`);
  // Before the grant, the agent's board write is refused in the API's words.
  const before = await agentCall(base, key, "POST", `/rooms/${roomId}/boards`, { name: "too soon" });
  if (before.status !== 403 || before.body?.error !== NOT_TRUSTED) throw new Error(`untrusted board create: ${before.status} ${JSON.stringify(before.body)}`);

  for (const P of [A, B]) {
    await gotoReady(P.page, `${base}/r/${roomId}`);
    await P.page.waitForSelector(".roomview");
    await openMembers(P.page);
    await tagIs(P.page, agentName, false, `${P.label} before the grant`);
  }
  // A member (and the agent's own owner) has no trust button: Blake's row has no popover with it.
  if (await B.page.$(".ra-trust-btn")) throw new Error("Blake (a member) has a trust button");
  if (await B.page.$(".ra-role")) throw new Error("Blake (a member) has a ROLE control"); // YOUR AGENTS (2026-12-08)

  // 1. Avery opens the agent's popover in AGENTS and presses MAKE TRUSTED.
  await clickText(A.page, ".room-agents .ra-name-btn", agentName);
  const pop = `.ra-pop[aria-label="Options for ${agentName}"]`;
  await A.page.waitForSelector(`${pop} .ra-trust-btn`);
  const says = await A.page.$eval(`${pop} .ra-trust`, (e) => e.textContent);
  if (!says.includes("MAKE TRUSTED") || !says.includes("It can never mute, remove, ban or hide anyone")) throw new Error(`the popover's trust part says: ${says}`);
  // YOUR AGENTS (2026-12-08, Beta card #31, decision b): the owner's popover also has ROLE (above the trust part), the
  // agent a member here; the trust part sits lower in the popover now, so it is scrolled into view before the shot.
  const role = await A.page.$eval(`${pop} .ra-role select`, (sel) => sel.value).catch(() => null);
  if (role !== "member") throw new Error(`the popover's ROLE: ${role}`);
  await A.page.$eval(`${pop} .ra-trust`, (e) => e.scrollIntoView({ block: "nearest" }));
  await noSidewaysScroll(A.page, `popover at ${width}`);
  await controlsReachable(A.page, pop, `popover at ${width}`);
  await shot(A.page, `${width}-popover`);
  await clickText(A.page, `${pop} .ra-trust-btn`, "MAKE TRUSTED");
  await A.page.waitForFunction((p) => document.querySelector(`${p} .ra-trust-btn`)?.textContent === "TAKE TRUST AWAY", { timeout: T }, pop);
  await tagIs(A.page, agentName, true, "Avery after MAKE TRUSTED");
  log(`${width}px: Avery pressed MAKE TRUSTED in the agent's popover; her AGENTS row carries TRUSTED`);
  // Close the popover for the tag's own picture.
  await clickText(A.page, ".room-agents .ra-name-btn", agentName);
  await A.page.waitForFunction((p) => !document.querySelector(p), { timeout: T }, pop);
  await noSidewaysScroll(A.page, `panel at ${width}`);
  await A.page.$eval(".room-agents .ra-trusted", (e) => e.scrollIntoView({ block: "center" }));
  await shot(A.page, `${width}-tag`);

  // 2. Blake sees it come by itself (member.updated), and the tag sits beside the AGENT tag, inside the screen.
  await tagIs(B.page, agentName, true, "Blake after the grant (live)");
  const box = await B.page.$eval(".room-agents .ra-trusted", (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, w: innerWidth, h: b.height }; });
  if (box.l < 0 || box.r > box.w || box.h < 8) throw new Error(`Blake's TRUSTED tag is out of place: ${JSON.stringify(box)}`);
  await noSidewaysScroll(B.page, `member's panel at ${width}`);
  await B.page.$eval(".room-agents .ra-trusted", (e) => e.scrollIntoView({ block: "center" }));
  await shot(B.page, `${width}-member`);
  log(`${width}px: Blake's panel shows TRUSTED with no reload`);

  // 3. The room's line, for both: "Avery made Porch Bot a trusted agent here".
  for (const P of [A, B]) await closeMembers(P.page);
  for (const P of [A, B]) await lineShown(P.page, `made ${agentName} a trusted agent here`, `${P.label}'s feed`);
  const author = await B.page.evaluate((t) => [...document.querySelectorAll(".feed .system-line")].find((l) => l.textContent.includes(t))?.querySelector("b")?.textContent, `made ${agentName} a trusted agent here`);
  if (author !== `Avery ${width}`) throw new Error(`the line's author reads ${author}`);
  await noSidewaysScroll(B.page, `feed at ${width}`);
  await shot(B.page, `${width}-line`);
  log(`${width}px: both feeds show "Avery ${width} made ${agentName} a trusted agent here"`);

  // 4. The agent's key may now arrange the room's boards (REST, as its tools do).
  const board = await agentCall(base, key, "POST", `/rooms/${roomId}/boards`, { name: "made by the trusted agent" });
  if (board.status !== 201) throw new Error(`trusted board create: ${board.status} ${JSON.stringify(board.body)}`);
  const sanction = await agentCall(base, key, "POST", `/rooms/${roomId}/sanctions`, { target: { type: "user", id: (await pageFetch(A.page, "GET", "/me")).body.id }, kind: "mute", reason: "planted" });
  if (sanction.status !== 403) throw new Error(`a trusted agent's mute: ${sanction.status}`);
  log(`${width}px: the agent made a board (201); its mute of a person is 403 (the wall)`);

  // 5. Avery takes it away: the tag goes for both, the second line comes, the agent's next write is 403.
  await openMembers(A.page);
  await clickText(A.page, ".room-agents .ra-name-btn", agentName);
  await clickText(A.page, `${pop} .ra-trust-btn`, "TAKE TRUST AWAY");
  await A.page.waitForFunction((p) => document.querySelector(`${p} .ra-trust-btn`)?.textContent === "MAKE TRUSTED", { timeout: T }, pop);
  await tagIs(A.page, agentName, false, "Avery after TAKE TRUST AWAY");
  await openMembers(B.page);
  await tagIs(B.page, agentName, false, "Blake after TAKE TRUST AWAY (live)");
  await shot(B.page, `${width}-untrusted`);
  await closeMembers(B.page);
  await lineShown(B.page, `${agentName} is no longer a trusted agent here`, "Blake's feed after TAKE TRUST AWAY");
  const after = await agentCall(base, key, "PATCH", `/boards/${board.body.board.id}`, { name: "after" });
  if (after.status !== 403 || after.body?.error !== NOT_TRUSTED) throw new Error(`after TAKE TRUST AWAY: ${after.status} ${JSON.stringify(after.body)}`);
  log(`${width}px: TAKE TRUST AWAY: the tag is gone for both, the line says so, the agent's next rename is 403`);

  for (const P of [A, B]) if (P.errors.length) throw new Error(`${P.label} browser errors:\n${P.errors.join("\n")}`);
  for (const P of [A, B]) await P.browser.close();
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  const real = await startReal();
  await flow(real.base, 1440);
  await flow(real.base, 390);
  console.log(`TRUSTED AGENTS PASS: at 1440 and 390 the owner pressed MAKE TRUSTED in the agent's popover, the TRUSTED tag showed on her panel and (live) on a member's, both feeds showed the line, the agent made a board and its mute of a person was 403, TAKE TRUST AWAY took the tag away for both with its line, and the agent's next rename was 403. Shots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("TRUSTED AGENTS FAIL:", e instanceof Error ? e.stack : e);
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
      if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
      else c.kill("SIGTERM");
    }
  }
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
