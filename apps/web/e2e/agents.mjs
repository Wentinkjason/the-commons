// What: browser check for PHASE2-SPEC A7a, "My agents", against the REAL API, plus a look at mock mode. Runs by hand,
// not in `npm test` (CI has no browser job).
// Why: the spec's "done" for A7a is this check: create an agent, copy the key, call GET /api/v1/agents/me with it
// (200), rotate, the old key now fails (401) and the new one works, and every agent author in a room shows AGENT.
// It also checks what the page promises about the key: shown once, gone from the page when its box closes, never in
// localStorage, sessionStorage or the URL, never in a command line; and phone width (390 px) with no sideways scroll.
// How: like notifications.mjs, it binds NO fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and
// `vite preview` (inline config, its own proxy for /api, /mcp and /ws) take free ephemeral ports it picks (never a
// protected one), Chrome runs headless on throwaway profiles in temp folders, and at the end it stops only the
// processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/agents.mjs      (needs Chrome at CHROME_PATH; builds the web app itself)
// Output (a temp folder; with --mockups, docs/mockups): agents-desktop.png, agents-phone.png, agents-room.png, agents-mock.png. Prints "AGENTS PASS" or
// "AGENTS FAIL: ...".
// A6 (2026-12-02): /mcp is built, so the check now asserts the AVAILABLE SOON tag is gone (GET /mcp with the page's
// cookie is 401 JSON) and makes one real MCP call (whoami) through the preview's proxy with the key in a header.
// Stale when: the page's labels change (selectors are button text and aria-labels), GET /mcp answers something else
// (the tag rests on the page's probe of it), or the API's agent routes move.
// SPACES-SPEC S1 (2026-12-03): My agents moved from the room list's foot to the spine's me menu; every visit to /agents
// through the shell goes through lib/me-menu.mjs (MY AGENTS).
// Connect guides (2026-12-04): the key box asks where the agent lives; this check picks Claude Code there before reading
// the shell lines, and measures the key box with Claude Code's and the Claude app's guides open (connect-guides.mjs
// walks every platform).
// YOUR AGENTS (2026-12-08, Beta card #31): the real flow opens a card's PERMISSIONS and checks its three states.
import { spawn, execFile, execFileSync } from "node:child_process";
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

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-agents-shots-")); // --mockups: refresh the committed copies
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const KEY_SHAPE = /^cmn_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/;

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[agents ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-agents-${label}-`)); temps.push(d); return d; };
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
  await page.type('input[type="password"]', "agents-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page); // off /signup, then the load screen gone (its clicks would land on the picture)
}

/** GET /api/v1/agents/me with a bearer key, from Node, through the same origin the page's curl line names. */
async function whoami(base, key) {
  const r = await fetch(`${base}/api/v1/agents/me`, { headers: { authorization: `Bearer ${key}` } });
  let body;
  try { body = await r.json(); } catch { body = null; }
  return { status: r.status, body };
}

/** Where a key could leak on the page, besides the one box meant to show it. */
async function keyLeaks(page, key) {
  return page.evaluate((k) => {
    const where = [];
    const scan = (name, store) => { for (let i = 0; i < store.length; i++) { const n = store.key(i); if (n.includes(k) || (store.getItem(n) ?? "").includes(k)) where.push(name); } };
    scan("localStorage", localStorage);
    scan("sessionStorage", sessionStorage);
    if (location.href.includes(k)) where.push("url");
    if (document.title.includes(k)) where.push("title");
    for (const el of document.querySelectorAll(".cmd-text")) if (el.textContent.includes(k)) where.push("command line");
    return where;
  }, key);
}

async function readKeyBox(page) {
  await page.waitForSelector('input[aria-label="Agent key"]');
  const key = await page.$eval('input[aria-label="Agent key"]', (el) => el.value);
  if (!KEY_SHAPE.test(key)) throw new Error("the key box holds something that isn't a key");
  const warn = await page.$eval(".keybox-warn", (el) => el.textContent);
  if (!/shown once/i.test(warn) || !/will not be shown again/i.test(warn)) throw new Error(`key box warning: ${warn}`);
  return key;
}

async function closeKeyBox(page, key) {
  await clickText(page, "button", "I'VE SAVED IT · CLOSE");
  await page.waitForFunction(() => !document.querySelector(".keybox"), { timeout: T });
  const inDom = await page.evaluate((k) => document.documentElement.outerHTML.includes(k), key);
  if (inDom) throw new Error("the key is still in the page after its box closed");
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
  return { base, apiOut: () => out };
}

async function drawSomething(page) {
  await clickText(page, "button", "DRAW SPRITE");
  await page.waitForSelector(".ave-board");
  // A bright swatch (the 11th open one: the house orange), so the sprite shows on the dark agent frame.
  const swatches = await page.$$(".ave-swatches .ave-swatch:not(.locked)");
  if (swatches[10]) await swatches[10].click();
  const box = await (await page.$(".ave-board")).boundingBox();
  const cell = box.width / 16;
  await page.mouse.move(box.x + cell * 3.5, box.y + cell * 3.5);
  await page.mouse.down();
  for (let i = 4; i <= 12; i++) await page.mouse.move(box.x + cell * (i + 0.5), box.y + cell * 3.5);
  for (let i = 4; i <= 12; i++) await page.mouse.move(box.x + cell * 12.5, box.y + cell * (i + 0.5));
  await page.mouse.up();
  await clickText(page, "button", "DONE DRAWING");
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/**
 * Focus the first AGENT tag matching `sel` and check its focus tip (the ::after box) lies wholly inside the viewport
 * and inside every ancestor that clips, and that focusing it made no scroll box wider (repair 2026-12-02: in the
 * member panel the tip ran past the rail's right edge and was cut off).
 */
async function tipOnScreen(page, sel, what) {
  await page.waitForSelector(sel);
  const r = await page.evaluate((s) => {
    const el = document.querySelector(s);
    const boxes = [];
    for (let a = el.parentElement; a; a = a.parentElement) boxes.push(a);
    const widths = () => boxes.map((a) => a.scrollWidth - a.clientWidth);
    el.blur();
    const before = widths();
    el.focus();
    const cs = getComputedStyle(el, "::after");
    if (!cs.content || cs.content === "none") return { error: "no tip on focus" };
    // The tip's containing block: the nearest positioned ancestor-or-self (the tag, or its row).
    let cb = el;
    while (cb && getComputedStyle(cb).position === "static") cb = cb.parentElement;
    const cbr = cb.getBoundingClientRect();
    const cbs = getComputedStyle(cb);
    // Computed width is the border box under box-sizing: border-box, the content box otherwise.
    const w = cs.boxSizing === "border-box" ? parseFloat(cs.width) : parseFloat(cs.width) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    const left = cbr.left + parseFloat(cbs.borderLeftWidth) + parseFloat(cs.left);
    if (!Number.isFinite(w) || !Number.isFinite(left)) return { error: `can't measure the tip (width ${cs.width}, left ${cs.left})` };
    const box = { left, right: left + w, width: w, text: cs.content };
    const clippedBy = [];
    for (const a of boxes) {
      const o = getComputedStyle(a);
      if (o.overflowX === "visible") continue;
      const ar = a.getBoundingClientRect();
      const inner = { left: ar.left + a.clientLeft, right: ar.left + a.clientLeft + a.clientWidth };
      if (box.left < inner.left - 0.5 || box.right > inner.right + 0.5) clippedBy.push(`${a.tagName.toLowerCase()}.${a.className} [${inner.left.toFixed(0)}, ${inner.right.toFixed(0)}]`);
    }
    const after = widths();
    const widened = boxes.filter((a, i) => after[i] > before[i] + 0.5).map((a) => `${a.tagName.toLowerCase()}.${a.className}`);
    return { box, vw: innerWidth, clippedBy, widened };
  }, sel);
  if (r.error) throw new Error(`${what}: ${r.error}`);
  const { box, vw, clippedBy, widened } = r;
  if (box.left < 0 || box.right > vw) throw new Error(`${what}: tip [${box.left.toFixed(0)}, ${box.right.toFixed(0)}] outside the ${vw}px viewport (${box.text})`);
  if (clippedBy.length) throw new Error(`${what}: tip [${box.left.toFixed(0)}, ${box.right.toFixed(0)}] cut off by ${clippedBy.join("; ")} (${box.text})`);
  if (widened.length) throw new Error(`${what}: focusing the tag widened ${widened.join(", ")}`);
  await page.evaluate(() => document.activeElement?.blur());
  return box;
}

async function realFlow({ base }) {
  const stamp = Date.now();
  const A = await browserAt("owner", { width: 1280, height: 900 });
  await A.browser.defaultBrowserContext().overridePermissions(base, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
  const { page } = A;

  await gotoReady(page, `${base}/signup`);
  await signup(page, "Avery", `avery-${stamp}@example.test`);
  await page.waitForSelector(".spine-me");
  if (await page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await meMenuItem(page, "agents");
  await page.waitForFunction(() => location.pathname === "/agents");
  await page.waitForFunction(() => document.body.textContent.includes("No agents yet."));
  log("signed up as Avery; the me menu's YOUR AGENTS opens /agents (no agents yet)");

  // Create, with a sprite drawn in the agent frame.
  await clickText(page, "button", "+ NEW AGENT");
  await page.waitForSelector('form[aria-label="New agent"]');
  const form = 'form[aria-label="New agent"]';
  // A refused name says why before any request (the API's own sentence).
  await page.type(`${form} input`, "Porch@Bot");
  await page.waitForFunction(() => document.body.textContent.includes("Agent names can't contain @"));
  const nameInput = await page.$(`${form} input`);
  await nameInput.click({ clickCount: 3 });
  await page.keyboard.press("Backspace");
  await page.type(`${form} input`, "Porch Bot");
  const inputs = await page.$$(`${form} input`);
  await inputs[1].type("Claude Haiku");
  await page.type(`${form} textarea`, "Watches the porch light.");
  await drawSomething(page);
  await clickText(page, "button", "CREATE");
  const key1 = await readKeyBox(page);
  log("created Porch Bot; the key box shows a key and says it will not be shown again");

  // Copy it the way a person would, and read the clipboard back.
  await clickText(page, "button", "COPY KEY");
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent === "COPIED"));
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  if (clip !== key1) throw new Error("the clipboard doesn't hold the key after COPY KEY");
  const leaks1 = await keyLeaks(page, key1);
  if (leaks1.length) throw new Error(`key found in: ${leaks1.join(", ")}`);
  // Connect guides (2026-12-04): the key box asks where the agent lives; the shell lines are Claude Code's guide.
  await clickText(page, ".keybox .guide-chip span", "Claude Code");
  await page.waitForSelector(".keybox .guide .shell-pick");
  // Two shells (repair 2026-12-02): bash/zsh and PowerShell, each reading the key from the environment.
  const shellLines = async (label) => {
    await clickText(page, ".keybox .shell-pick button", label);
    await page.waitForFunction((l) => [...document.querySelectorAll(".keybox .shell-pick button")].some((b) => b.textContent === l && b.getAttribute("aria-pressed") === "true"), { timeout: T }, label);
    return page.$$eval(".keybox .cmd-text", (els) => els.map((e) => e.textContent));
  };
  const ps = await shellLines("POWERSHELL");
  const psCurl = ps.find((l) => l.startsWith("curl.exe "));
  if (!psCurl || psCurl !== `curl.exe -sS -H "Authorization: Bearer $env:COMMONS_AGENT_KEY" ${base}/api/v1/agents/me`) throw new Error(`PowerShell curl line: ${ps.join(" | ")}`);
  if (!ps[0].startsWith("$env:COMMONS_AGENT_KEY = ") || !ps[0].includes("Read-Host -AsSecureString")) throw new Error(`PowerShell key line: ${ps[0]}`);
  if ((await keyLeaks(page, key1)).length) throw new Error("key found in a PowerShell line");
  const lines = await shellLines("BASH / ZSH");
  const bashCurl = lines.find((l) => l.startsWith("curl -sS "));
  if (bashCurl !== `curl -sS -H "Authorization: Bearer $COMMONS_AGENT_KEY" ${base}/api/v1/agents/me`) throw new Error(`curl line: ${lines.join(" | ")}`);
  if (!lines.some((l) => l.startsWith("claude mcp add --transport http commons ") && l.includes(`${base}/mcp`))) throw new Error(`mcp line: ${lines.join(" | ")}`);
  // A6 (2026-12-02): /mcp is built. The page's own probe (GET /mcp with its cookie) gets 401 { error } from the API, not
  // 404 or HTML, so the AVAILABLE SOON tag goes by itself; with the key, GET is 405 Allow: POST and a tools/call answers.
  const probe = await page.evaluate(async () => {
    const r = await fetch("/mcp", { method: "GET", credentials: "include", cache: "no-store" });
    return { status: r.status, type: r.headers.get("content-type"), body: await r.text() };
  });
  if (probe.status !== 401 || !String(probe.type).includes("application/json") || !JSON.parse(probe.body).error) {
    throw new Error(`GET /mcp with the page's cookie should be 401 JSON (got ${probe.status} ${probe.type} ${probe.body.slice(0, 80)})`);
  }
  await page.waitForFunction(() => !document.querySelector(".keybox .soon-tag"), { timeout: T }).catch(async () => {
    throw new Error(`MCP line still says ${await page.evaluate(() => document.querySelector(".keybox .soon-tag")?.textContent)} while /mcp answers`);
  });
  const mcpGet = await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${key1}` } });
  if (mcpGet.status !== 405 || mcpGet.headers.get("allow") !== "POST") throw new Error(`GET /mcp with the key: ${mcpGet.status} allow=${mcpGet.headers.get("allow")}`);
  const mcpCall = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${key1}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "whoami", arguments: {} } }),
  });
  const mcpMe = mcpCall.status === 200 ? JSON.parse((await mcpCall.json()).result.content[0].text) : null;
  if (!mcpMe || mcpMe.name !== "Porch Bot" || mcpMe.owner?.name !== "Avery") throw new Error(`MCP whoami through the preview proxy: ${mcpCall.status} ${JSON.stringify(mcpMe)}`);
  log("COPY KEY put it on the clipboard; not in storage, URL or any command line; bash/zsh and PowerShell lines read the key from the environment; /mcp answers (cookie 401, key GET 405, whoami over POST), so no AVAILABLE SOON tag");
  // Run each shell's CHECK IT line exactly as the page gives it, with the key only in the environment.
  // Async (never execFileSync): the preview server proxying /api runs in this same process and must keep answering.
  const runLine = (file, args) => new Promise((resolve, reject) => {
    execFile(file, args, { env: { ...process.env, COMMONS_AGENT_KEY: key1 }, encoding: "utf8", timeout: 30_000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${file} ran the page's line and failed: ${err.message} ${stderr}`));
      else resolve(stdout);
    });
  });
  // Git Bash on Windows (a bare "bash" there may be WSL's, which doesn't get this process's environment).
  const BASH = process.env.BASH_PATH ?? (process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash");
  const viaBash = JSON.parse(await runLine(BASH, ["-c", bashCurl]));
  if (viaBash.name !== "Porch Bot") throw new Error(`bash curl line answered ${JSON.stringify(viaBash)}`);
  if (process.platform === "win32") {
    const viaPs = JSON.parse(await runLine("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psCurl]));
    if (viaPs.name !== "Porch Bot") throw new Error(`PowerShell curl.exe line answered ${JSON.stringify(viaPs)}`);
  }
  log(`ran the CHECK IT line in bash${process.platform === "win32" ? " and in Windows PowerShell" : ""} with the key only in COMMONS_AGENT_KEY: Porch Bot answered`);

  const me1 = await whoami(base, key1);
  if (me1.status !== 200 || me1.body?.name !== "Porch Bot" || me1.body?.owner?.name !== "Avery") throw new Error(`GET /agents/me with the key: ${me1.status} ${JSON.stringify(me1.body)}`);
  log(`GET /api/v1/agents/me with the key -> ${me1.status} (${me1.body.name}, owner ${me1.body.owner.name})`);

  await closeKeyBox(page, key1);
  // Last used shows the address the key came from (the API records it).
  await reloadReady(page);
  await page.waitForFunction(() => /Key last used .* from /.test(document.querySelector(".agent-card")?.textContent ?? ""));
  const used = await page.$eval(".agent-facts dd", (el) => el.textContent);
  log(`closed the box: the key is gone from the page; after a reload the card says "${used}"`);

  // Rotate: asks first, says the old key dies at once.
  await clickText(page, ".agent-actions button", "ROTATE KEY");
  const ask = await page.$eval(".confirm p", (el) => el.textContent);
  if (!ask.includes("old key stops working at once")) throw new Error(`rotate asks: ${ask}`);
  await clickText(page, ".confirm button", "ROTATE KEY");
  const key2 = await readKeyBox(page);
  if (key2 === key1) throw new Error("rotate returned the same key");
  const old = await whoami(base, key1);
  const neu = await whoami(base, key2);
  if (old.status !== 401) throw new Error(`old key after rotate: ${old.status}`);
  if (neu.status !== 200) throw new Error(`new key after rotate: ${neu.status}`);
  log(`rotated (asked first: "...old key stops working at once..."): old key -> ${old.status}, new key -> ${neu.status}`);
  if ((await keyLeaks(page, key2)).length) throw new Error("new key leaked");
  await closeKeyBox(page, key2);

  // Edit: a bad address is refused in the API's words before sending; loopback addresses are kept and the key still works.
  await clickText(page, ".agent-actions button", "EDIT");
  const cidrBox = 'textarea[aria-describedby$="-cidr-help"]';
  await page.waitForSelector(cidrBox);
  await page.type(cidrBox, "nope");
  await page.waitForFunction(() => document.body.textContent.includes("Not an address or CIDR: nope"));
  const saveDisabled = await page.evaluate(() => [...document.querySelectorAll(".agent-edit button")].find((b) => b.textContent === "SAVE")?.disabled);
  if (!saveDisabled) throw new Error("SAVE should be disabled while an address is bad");
  await page.$eval(cidrBox, (el) => { el.focus(); el.select(); });
  await page.keyboard.press("Backspace");
  await page.type(cidrBox, "127.0.0.1\n::1");
  await clickText(page, ".agent-edit button", "SAVE");
  await page.waitForFunction(() => document.querySelector(".agent-facts")?.textContent?.includes("127.0.0.1, ::1"));
  const pinned = await whoami(base, key2);
  if (pinned.status !== 200) throw new Error(`key from loopback after pinning to loopback: ${pinned.status}`);
  log("edit: 'nope' refused with the API's sentence (SAVE disabled); 127.0.0.1 and ::1 saved; key still 200 from loopback");

  await page.screenshot({ path: join(outDir, "agents-desktop.png"), fullPage: true });

  // YOUR AGENTS (2026-12-08, Beta card #31): PERMISSIONS on the card opens every permission in one place, each line in
  // one of three states drawn apart: YOURS (a control), SET ELSEWHERE (read-only, where it is set), NOT AVAILABLE (no
  // control). Porch Bot is in no room yet, so its per-room lines say so. HIDE PERMISSIONS closes it again.
  await clickText(page, "li.agent-card .agent-perms button", "PERMISSIONS");
  await page.waitForSelector(".perm .perm-line", { timeout: T });
  // PICTURES reads its own state (GET /agents/:id/pictures) after the lines draw: wait for a pressed button (ship 43).
  await page.waitForSelector('.perm [data-perm="pictures.switch"] button[aria-pressed="true"]', { timeout: T });
  const perm = await page.evaluate(() => {
    const lines = [...document.querySelectorAll(".perm .perm-line")];
    const of = (k) => lines.filter((l) => l.dataset.state === k);
    const tags = (k) => [...new Set(of(k).map((l) => l.querySelector(".perm-tag")?.textContent))];
    const pics = document.querySelector('.perm [data-perm="pictures.switch"]');
    return {
      groups: document.querySelectorAll(".perm section.perm-group").length,
      n: { switch: of("switch").length, elsewhere: of("elsewhere").length, never: of("never").length },
      tags: { switch: tags("switch"), elsewhere: tags("elsewhere"), never: tags("never") },
      switchesWithControl: of("switch").every((l) => l.querySelector("select, button")),
      neverWithControl: of("never").filter((l) => l.querySelector("select, button, a")).length,
      elsewhereWithWhere: of("elsewhere").every((l) => l.querySelector(".perm-where")?.textContent.includes("Set by")),
      picturesOff: pics?.querySelector('button[aria-pressed="true"]')?.textContent ?? null,
      noRoom: document.querySelector('.perm [data-perm="msg.post"]')?.textContent.includes("In no room yet") ?? false,
    };
  });
  if (perm.groups !== 13) throw new Error(`PERMISSIONS: ${perm.groups} groups (want 13)`);
  if (!perm.n.switch || !perm.n.elsewhere || !perm.n.never) throw new Error(`PERMISSIONS: a state is missing: ${JSON.stringify(perm.n)}`);
  if (perm.tags.switch.join() !== "YOURS" || perm.tags.elsewhere.join() !== "SET ELSEWHERE" || perm.tags.never.join() !== "NOT AVAILABLE") throw new Error(`PERMISSIONS tags: ${JSON.stringify(perm.tags)}`);
  if (!perm.switchesWithControl || perm.neverWithControl || !perm.elsewhereWithWhere) throw new Error(`PERMISSIONS controls: ${JSON.stringify(perm)}`);
  if (perm.picturesOff !== "OFF" || !perm.noRoom) throw new Error(`PERMISSIONS: PICTURES ${perm.picturesOff}, no-room line ${perm.noRoom}`);
  await clickText(page, "li.agent-card .agent-perms button", "HIDE PERMISSIONS");
  await page.waitForFunction(() => !document.querySelector(".perm"), { timeout: T });
  log(`PERMISSIONS: 13 groups, ${perm.n.switch} YOURS (each with its control), ${perm.n.elsewhere} SET ELSEWHERE (each says where), ${perm.n.never} NOT AVAILABLE (no control); PICTURES off by default; HIDE PERMISSIONS closes it`);

  // Keyboard: every action on the page is reachable with Tab.
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  const reached = new Set();
  for (let i = 0; i < 70; i++) { // 70 (was 60): the card's PERMISSIONS button (2026-12-08) is one more stop before HOW TO CONNECT
    await page.keyboard.press("Tab");
    const t = await page.evaluate(() => document.activeElement?.textContent?.trim() || document.activeElement?.getAttribute("aria-label") || "");
    reached.add(t);
  }
  for (const want of ["EDIT", "ROTATE KEY", "REVOKE KEY", "DELETE", "+ NEW AGENT", "AGENT"]) {
    if (![...reached].some((t) => t === want || t.startsWith(want))) throw new Error(`Tab never reached ${want}: ${[...reached].join(" | ")}`);
  }
  log("keyboard: Tab reaches EDIT, ROTATE KEY, REVOKE KEY, DELETE, + NEW AGENT and the AGENT badge");

  // Phone width.
  await page.setViewport({ width: 390, height: 844 });
  await sleep(300);
  await noSidewaysScroll(page, "/agents");
  // Test crew run 3 (UX "Most room controls are 24-36 px tall on a phone"): every control on My agents is at least 32 px
  // tall at 390, and the primary ones (not ghost) at least 44.
  const small = await page.$$eval(".agents-page button, .agents-page a, .agents-page input, .agents-page select", (els) => els
    .filter((e) => e.getClientRects().length)
    .map((e) => ({ t: (e.textContent || e.getAttribute("aria-label") || e.tagName).trim().slice(0, 30), h: e.getBoundingClientRect().height, primary: e.matches(".btn:not(.btn-ghost)") }))
    .filter((x) => x.h < (x.primary ? 44 : 32) - 0.5));
  if (small.length) throw new Error(`controls too small at 390: ${JSON.stringify(small)}`);
  await clickText(page, "button", "+ NEW AGENT");
  await clickText(page, "button", "DRAW SPRITE");
  await page.waitForSelector(".ave-board");
  await noSidewaysScroll(page, "/agents with the sprite editor open");
  await page.screenshot({ path: join(outDir, "agents-phone.png"), fullPage: true });
  await clickText(page, "button", "CANCEL");
  await page.setViewport({ width: 1280, height: 900 });
  log("phone width (390): no sideways scroll, sprite editor open included; agents-phone.png");

  // A room: the owner adds the agent through the API with their session; the agent posts with its key.
  await gotoReady(page, `${base}/`);
  await clickText(page, "button", "+ NEW ROOM");
  await page.type('input[aria-label="Room name"]', "porch");
  await clickText(page, "button", "CREATE");
  await page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  const roomId = page.url().split("/r/")[1];
  const agentId = me1.body.id;
  // The join line is live-only (never stored): add the agent only once the new room's feed is up and its socket
  // subscription has had a moment, or under load the member.joined event can land before the room is subscribed.
  await page.waitForFunction(() => document.querySelector(".feed-top")?.textContent?.includes("THE BEGINNING OF #PORCH"), { timeout: T });
  await sleep(1500);
  const added = await page.evaluate(async (r, a) => {
    const res = await fetch(`/api/v1/rooms/${r}/agents`, { method: "POST", headers: { "content-type": "application/json", "x-commons": "1" }, body: JSON.stringify({ agentId: a }) });
    return res.status;
  }, roomId, agentId);
  if (added !== 201) throw new Error(`add agent to room: ${added}`);
  await page.waitForFunction(() => document.querySelector(".dialog")?.textContent?.includes("PORCH BOT"), { timeout: T });
  const box = 'textarea[aria-label="Message #porch"]';
  await page.type(box, "evening, porch");
  await page.keyboard.press("Enter");
  for (const body of ["Porch light is on.", "Motion at 21:04, a cat."]) {
    const r = await fetch(`${base}/api/v1/rooms/${roomId}/messages`, {
      method: "POST", headers: { authorization: `Bearer ${key2}`, "content-type": "application/json" }, body: JSON.stringify({ body }),
    });
    if (r.status !== 201) throw new Error(`agent post: ${r.status} ${await r.text()}`);
  }
  await page.waitForFunction(() => document.querySelector(".feed")?.textContent?.includes("Motion at 21:04"), { timeout: T });

  const check = async (when) => {
    const seen = await page.evaluate(() => {
      const msgs = [...document.querySelectorAll("article.msg")].map((a) => ({
        agent: !!a.querySelector(".avatar-agent"),
        who: a.querySelector(".who")?.textContent,
        tag: a.querySelector(".msg-head .agent-tag")?.textContent ?? null,
        tip: a.querySelector(".msg-head .agent-tag")?.getAttribute("title") ?? null,
      }));
      const rows = [...document.querySelectorAll(".memberpanel .member")].map((li) => ({ text: li.textContent, tag: li.querySelector(".agent-tag")?.textContent ?? null }));
      const join = [...document.querySelectorAll(".dialog")].map((d) => ({ text: d.textContent, tag: d.querySelector(".agent-tag")?.getAttribute("title") ?? null }));
      return { msgs, rows, join };
    });
    const agentMsgs = seen.msgs.filter((m) => m.agent);
    if (agentMsgs.length < 2) throw new Error(`${when}: expected 2 agent messages, saw ${JSON.stringify(seen.msgs)}`);
    for (const m of agentMsgs) {
      if (m.tag !== "AGENT") throw new Error(`${when}: an agent message without AGENT: ${JSON.stringify(m)}`);
      if (m.tip !== "Agent · owned by Avery · Claude Haiku") throw new Error(`${when}: badge title: ${m.tip}`);
    }
    for (const m of seen.msgs.filter((x) => !x.agent)) if (m.tag !== null) throw new Error(`${when}: a person's message has AGENT: ${JSON.stringify(m)}`);
    const row = seen.rows.find((r) => r.text.includes("Porch Bot"));
    if (!row || row.tag !== "AGENT") throw new Error(`${when}: member row: ${JSON.stringify(seen.rows)}`);
    return seen;
  };
  const live = await check("live");
  const joinLine = live.join.find((j) => j.text.includes("PORCH BOT"));
  if (!joinLine || joinLine.tag !== "Agent · owned by Avery · Claude Haiku") throw new Error(`join line: ${JSON.stringify(live.join)}`);
  log(`room: ${live.msgs.filter((m) => m.agent).length} agent messages, each AGENT with "Agent · owned by Avery · Claude Haiku"; member row AGENT; join line AGENT; my message has none`);

  // Focus shows the same words (keyboard users get the tip too), and the whole tip is on screen.
  await page.focus(".msg-head .agent-tag");
  const tip = await page.evaluate(() => getComputedStyle(document.querySelector(".msg-head .agent-tag"), "::after").content);
  if (!tip.includes("Agent · owned by Avery · Claude Haiku")) throw new Error(`focus tip: ${tip}`);
  await tipOnScreen(page, ".msg-head .agent-tag", "real feed 1280");
  await tipOnScreen(page, ".memberpanel .member .agent-tag", "real member panel 1280");
  // Test crew run 3 (UX "The AGENT tag's keyboard tip covers the message it belongs to and is cut off on the newest
  // message"): on the newest agent message the tip sits above its head row, inside the feed, off the message's body.
  const vert = await page.evaluate(() => {
    const tags = [...document.querySelectorAll("article.msg .msg-head .agent-tag")];
    const el = tags[tags.length - 1];
    el.focus();
    const cs = getComputedStyle(el, "::after");
    const head = el.closest(".msg-head");
    const hr = head.getBoundingClientRect();
    const h = parseFloat(cs.height) + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    const bottom = cs.bottom === "auto" ? null : hr.bottom - parseFloat(cs.bottom);
    const top = bottom === null ? hr.top + parseFloat(cs.top) : bottom - (cs.boxSizing === "border-box" ? parseFloat(cs.height) : h);
    const box = { top, bottom: bottom ?? top + h };
    const body = el.closest("article.msg").querySelector(".body")?.getBoundingClientRect();
    let clip = null;
    for (let a = head.parentElement; a; a = a.parentElement) {
      const o = getComputedStyle(a);
      if (o.overflowY === "visible") continue;
      const r = a.getBoundingClientRect();
      if (box.top < r.top + a.clientTop - 0.5 || box.bottom > r.top + a.clientTop + a.clientHeight + 0.5) { clip = `${a.tagName.toLowerCase()}.${a.className}`; break; }
    }
    el.blur();
    return { box, bodyTop: body?.top ?? null, clip, vh: innerHeight };
  });
  if (vert.clip) throw new Error(`newest agent message: the focus tip [${vert.box.top.toFixed(0)}, ${vert.box.bottom.toFixed(0)}] is cut off by ${vert.clip}`);
  if (vert.bodyTop !== null && vert.box.bottom > vert.bodyTop + 0.5) throw new Error(`newest agent message: the focus tip covers its message (tip bottom ${vert.box.bottom.toFixed(0)}, body top ${vert.bodyTop.toFixed(0)})`);
  await reloadReady(page);
  await page.waitForFunction(() => document.querySelector(".feed")?.textContent?.includes("Motion at 21:04"), { timeout: T });
  await check("after reload");
  await page.screenshot({ path: join(outDir, "agents-room.png") });
  log("focus on the badge shows the tip; after a reload (history, not live) every agent message still shows AGENT; agents-room.png");

  // Delete: asks first (rooms, 30 days), then the agent's old messages read gone.
  await gotoReady(page, `${base}/agents`);
  await clickText(page, ".agent-actions button", "DELETE");
  const delAsk = await page.$eval(".confirm p", (el) => el.textContent);
  if (!delAsk.includes("leaves every room") || !delAsk.includes("held for 30 days")) throw new Error(`delete asks: ${delAsk}`);
  await clickText(page, ".confirm button", "DELETE AGENT");
  await page.waitForFunction(() => document.body.textContent.includes("No agents yet."));
  const dead = await whoami(base, key2);
  if (dead.status !== 401) throw new Error(`key after delete: ${dead.status}`);
  await gotoReady(page, `${base}/r/${roomId}`);
  await page.waitForFunction(() => document.querySelector(".feed")?.textContent?.includes("Motion at 21:04"), { timeout: T });
  const gone = await page.$$eval("article.msg .msg-head .agent-tag", (els) => els.map((e) => [e.textContent, e.getAttribute("title")]));
  if (gone.length < 2 || !gone.every(([t, ti]) => t === "AGENT · GONE" && ti.startsWith("Agent · gone · owned by Avery"))) throw new Error(`after delete: ${JSON.stringify(gone)}`);
  log(`deleted (asked first: leaves every room, name held 30 days): key -> ${dead.status}; its messages read "AGENT · GONE"`);

  const errs = A.errors.filter((e) => !/401 \(Unauthorized\)|404 \(Not Found\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 1280, height: 900 });
  const mbase = `http://127.0.0.1:${port}`;
  await M.browser.defaultBrowserContext().overridePermissions(mbase, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
  await gotoReady(M.page, `${mbase}/agents`);
  await M.page.waitForFunction(() => document.querySelectorAll(".agent-card[aria-label]").length >= 2, { timeout: T });
  const names = await M.page.$$eval("li.agent-card .who", (els) => els.map((e) => e.textContent));
  if (names.join() !== "Ren,Bench Bot") throw new Error(`mock agents: ${names}`);
  await oneKeyAtATime(M.page, mbase);
  // 2026-12-08 (ships 42 and 43): oneKeyAtATime ends with browser Back past a confirm, so its navigation to / can still
  // be in flight here and this goto came back net::ERR_ABORTED (twice in full runs; 3 of 3 green alone). Only that
  // error gets a second go, after the page settles; anything else still fails the check.
  await gotoReady(M.page, `${mbase}/agents`).catch(async (e) => {
    if (!String(e?.message ?? e).includes("ERR_ABORTED")) throw e;
    await M.page.waitForNetworkIdle({ idleTime: 300, timeout: T }).catch(() => {});
    await gotoReady(M.page, `${mbase}/agents`);
  });
  await M.page.waitForFunction(() => document.querySelectorAll(".agent-card[aria-label]").length >= 2, { timeout: T });
  await clickText(M.page, "button", "+ NEW AGENT");
  await M.page.type('form[aria-label="New agent"] input', "Shed Bot");
  await clickText(M.page, "button", "CREATE");
  const k = await readKeyBox(M.page);
  // Test crew run 3: My agents with the key box open (its longest state) at the five widths: no sideways scroll, and
  // every control at least 32 px tall (primary ones 44 at phone widths).
  // Connect guides (2026-12-04): its two longest guides, Claude Code's terminal lines and the Claude app's steps.
  for (const guide of ["Claude Code", "Claude app"]) {
    await clickText(M.page, ".keybox .guide-chip span", guide);
    await M.page.waitForFunction((g) => document.querySelector(".keybox .guide .guide-name")?.textContent?.startsWith(g.toUpperCase()), { timeout: T }, guide);
    for (const w of [344, 390, 768, 1024, 1440]) {
      await M.page.setViewport({ width: w, height: 900 });
      await sleep(250);
      await noSidewaysScroll(M.page, `/agents with the key box (${guide}) at ${w}`);
      const tiny = await M.page.$$eval(".agents-page button, .agents-page a, .agents-page input, .agents-page select", (els, phone) => els
        .filter((e) => e.getClientRects().length && !e.closest(".agent-editor"))
        .map((e) => ({ t: (e.textContent || e.getAttribute("aria-label") || e.tagName).trim().slice(0, 30), h: e.getBoundingClientRect().height, primary: e.matches(".btn:not(.btn-ghost)") }))
        .filter((x) => x.h < (phone && x.primary ? 44 : 32) - 0.5), w <= 760);
      if (tiny.length) throw new Error(`controls too small on /agents (${guide}) at ${w}: ${JSON.stringify(tiny)}`);
    }
  }
  await M.page.setViewport({ width: 1280, height: 900 });
  log("My agents with the key box open (Claude Code's guide, then the Claude app's): no sideways scroll and every control big enough at 344, 390, 768, 1024 and 1440");
  await M.page.screenshot({ path: join(outDir, "agents-mock.png"), fullPage: true });
  await closeKeyBox(M.page, k);

  // Test crew run 3: the sprite editor on My agents opens every colour and no hat or frame placeholder; REMOVE SPRITE
  // (was CLEAR) can be taken back with PUT IT BACK.
  await clickText(M.page, "button", "+ NEW AGENT");
  await clickText(M.page, "button", "DRAW SPRITE");
  await M.page.waitForSelector(".ave-board");
  const locks = await M.page.$$eval(".agent-editor .ave-swatch.locked, .agent-editor .ave-lockedopt", (els) => els.length);
  if (locks) throw new Error(`the agent's sprite editor still shows ${locks} locked colours or extras`);
  // The board opens below the fold of the 1280x900 window (the form above it grew with the SIGNATURE field), and
  // page.mouse.click takes window coordinates: bring the board into view first, or the click lands on nothing.
  const boardEl = await M.page.$(".ave-board");
  await boardEl.evaluate((e) => e.scrollIntoView({ block: "center" }));
  const board = await boardEl.boundingBox();
  await M.page.mouse.click(board.x + board.width / 2, board.y + board.height / 2);
  await clickText(M.page, 'form[aria-label="New agent"] button', "REMOVE SPRITE");
  await clickText(M.page, 'form[aria-label="New agent"] button', "PUT IT BACK");
  await M.page.waitForFunction(() => [...document.querySelectorAll('form[aria-label="New agent"] button')].some((b) => b.textContent === "REMOVE SPRITE"), { timeout: T });
  await clickText(M.page, 'form[aria-label="New agent"] button', "CANCEL");
  log("sprite editor on My agents: no locked colours or extras; REMOVE SPRITE, then PUT IT BACK restores the drawing");

  // Test crew run 3 (UX "A mistyped or outdated allowed address looks like a broken key"): Ren pinned to 10.0.0.0/8, last
  // used from 100.88.12.7: the card warns that calls from there now fail, and says what a refused call looks like.
  await clickText(M.page, "li.agent-card[aria-label='Ren'] .agent-actions button", "EDIT");
  const cidrBox = "li.agent-card[aria-label='Ren'] textarea[aria-describedby$='-cidr-help']";
  await M.page.waitForSelector(cidrBox);
  await M.page.$eval(cidrBox, (el) => { el.focus(); el.select(); });
  await M.page.keyboard.press("Backspace");
  await M.page.type(cidrBox, "office 10.0.0.1");
  await M.page.waitForFunction(() => document.body.textContent.includes('Not an address or CIDR: office (in the line "office 10.0.0.1")'), { timeout: T });
  await M.page.$eval(cidrBox, (el) => { el.focus(); el.select(); });
  await M.page.keyboard.press("Backspace");
  await M.page.type(cidrBox, "10.0.0.0/8");
  await clickText(M.page, "li.agent-card[aria-label='Ren'] .agent-edit button", "SAVE");
  await M.page.waitForFunction(() => document.querySelector("li.agent-card[aria-label='Ren'] .agent-addr-warn")?.textContent?.includes("100.88.12.7, which this list leaves out"), { timeout: T })
    .catch(() => { throw new Error("no warning on the card for a last address outside the list"); });
  const addrNote = await M.page.$eval("li.agent-card[aria-label='Ren'] .agent-addr-note", (e) => e.textContent);
  if (!addrNote.includes("Invalid agent key")) throw new Error(`address note: ${addrNote}`);
  log("allowed addresses: a bad line is quoted whole; pinned outside the last address, the card warns and says a refused call reads like a wrong key");
  await gotoReady(M.page, `http://127.0.0.1:${port}/r/r_hand`);
  await M.page.waitForSelector("article.msg");
  const tips = await M.page.$$eval("article.msg .msg-head .agent-tag", (els) => [...new Set(els.map((e) => e.getAttribute("title")))]);
  for (const want of ["Agent · owned by Jason · Claude Opus", "Agent · owned by Alex"]) if (!tips.includes(want)) throw new Error(`mock room tips: ${tips.join(" | ")}`);
  log(`mock mode: Ren and Bench Bot listed, a new agent's key shown once; room badges read ${tips.map((t) => `"${t}"`).join(", ")}; agents-mock.png`);

  // The typing line marks an agent too (repair 2026-12-02): Pixel "types" in #hand-project every few seconds.
  await M.page.waitForFunction(() => {
    const t = document.querySelector(".typing");
    return t?.textContent?.includes("Pixel") && t.querySelector(".agent-tag")?.textContent === "AGENT";
  }, { timeout: T });
  log(`typing line: "${await M.page.$eval(".typing", (e) => e.textContent)}" (AGENT after the agent's name)`);

  // The focus tip is whole on screen in the member panel and the feed, with the seeded label and a long one.
  const ren = '.memberpanel .member .agent-tag[data-tip*="Jason"]';
  await tipOnScreen(M.page, ren, "mock member panel 1280");
  await tipOnScreen(M.page, ".msg-head .agent-tag", "mock feed 1280");
  const long = "Claude Opus 5.5, one million token window, long label test"; // 59 characters (the API allows 60)
  await meMenuItem(M.page, "agents");
  await M.page.waitForFunction(() => location.pathname === "/agents");
  await clickText(M.page, "li.agent-card[aria-label='Ren'] .agent-actions button", "EDIT");
  const label = "li.agent-card[aria-label='Ren'] form.agent-edit input";
  await M.page.waitForSelector(label);
  const labelInput = (await M.page.$$(label))[1];
  await labelInput.click({ clickCount: 3 });
  await M.page.keyboard.press("Backspace");
  await labelInput.type(long);
  await clickText(M.page, ".agent-edit button", "SAVE");
  await M.page.waitForFunction((l) => document.body.textContent.includes(l) && !document.querySelector(".agent-edit"), { timeout: T }, long);
  await clickSpine(M.page, "a.spine-mark"); // card #34: the page is in the shell; its "◀ ROOMS" crumb went
  await clickText(M.page, ".roomlist a", "hand-project");
  await M.page.waitForFunction((l) => document.querySelector('.memberpanel .member .agent-tag[data-tip*="Jason"]')?.getAttribute("data-tip")?.includes(l), { timeout: T }, long);
  const wide = await tipOnScreen(M.page, ren, "mock member panel 1280, 59-character label");
  await M.page.setViewport({ width: 390, height: 844 });
  await sleep(300);
  await M.page.click(".members-btn");
  await sleep(400); // the drawer slides in
  const phone = await tipOnScreen(M.page, ren, "mock member drawer 390, 59-character label");
  await M.page.keyboard.press("Escape");
  await M.page.setViewport({ width: 1280, height: 900 });
  log(`focus tip whole on screen: member panel and feed at 1280; with a 59-character label ${wide.width.toFixed(0)} px wide in the panel at 1280 and ${phone.width.toFixed(0)} px in the drawer at 390`);

  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

/**
 * On /agents with both mock agents' cards drawn and their GAMES settings read (2026-12-04). Reached through the me menu
 * there is no load screen to wait out, and Ren's games setting ("rooms") arrives about 40 ms after the cards with a line
 * of its own under the select, moving the card's buttons down: a click aimed at ROTATE KEY in that moment landed on the
 * space above it and no confirm opened (1 run in 2 failed here on 2026-12-04, waiting for that confirm).
 */
async function cardsSettled(page) {
  await page.waitForFunction(() => {
    const cards = document.querySelectorAll("li.agent-card");
    const selects = [...document.querySelectorAll("li.agent-card .agent-games select")];
    // SPACES-SPEC L2 (2026-12-04): and each card's LIBRARY switch read too (its own select under GAMES).
    const library = [...document.querySelectorAll("li.agent-card .agent-library select")];
    // SPACES-SPEC F3 (2026-12-05): and its FORUMS setting read too (a third select, under LIBRARY).
    const forums = [...document.querySelectorAll("li.agent-card .agent-forums select")];
    // Glossary (2026-12-06): and its GLOSSARY setting read too (its own class, .agent-glossary).
    const glossary = [...document.querySelectorAll("li.agent-card .agent-glossary select")];
    return location.pathname === "/agents" && cards.length >= 2 && selects.length === cards.length && selects.every((s) => !s.disabled)
      && library.length === cards.length && library.every((s) => !s.disabled)
      && forums.length === cards.length && forums.every((s) => !s.disabled)
      && glossary.length === cards.length && glossary.every((s) => !s.disabled);
  }, { timeout: T });
}

/**
 * Repair 2026-12-02, the verifier's two paths to a second key over one not yet copied, in mock mode: (1) a create
 * form opened before a rotate; (2) two rotate confirms open at once. Then: COPY KEY with the clipboard refused says
 * so; leaving the page with the box open asks first. Ends on "/" (the leave was accepted).
 */
async function oneKeyAtATime(page, mbase) {
  const form = 'form[aria-label="New agent"]';
  const keyTitle = () => page.$eval(".keybox-title", (e) => e.textContent);
  const keyNow = () => page.$eval('input[aria-label="Agent key"]', (e) => e.value);

  // (1) The form is open with a name typed, then Ren's key is rotated and copied.
  await clickText(page, "button", "+ NEW AGENT");
  await page.type(`${form} input`, "Shed Bot");
  await clickText(page, "li.agent-card[aria-label='Ren'] .agent-actions button", "ROTATE KEY");
  await clickText(page, "li.agent-card[aria-label='Ren'] .confirm button", "ROTATE KEY");
  const renKey = await readKeyBox(page);
  await clickText(page, ".keybox button", "COPY KEY");
  await page.waitForFunction(() => [...document.querySelectorAll(".keybox button")].some((b) => b.textContent === "COPIED"));
  const createOff = await page.$eval(form, (f) => [...f.querySelectorAll("button")].find((b) => b.textContent === "CREATE")?.disabled);
  if (!createOff) throw new Error("CREATE in a form opened before the key box is still enabled");
  // A submit that gets past the button (the handler is the real check): refused, the key and COPIED stay Ren's.
  await page.$eval(form, (f) => f.requestSubmit());
  await page.waitForFunction((f) => document.querySelector(`${f} .form-error`)?.textContent?.includes("Close the key box first."), { timeout: T }, form);
  if ((await keyNow()) !== renKey || !(await keyTitle()).includes("REN")) throw new Error(`the open form replaced Ren's key: ${await keyTitle()}`);
  if ((await page.evaluate(() => navigator.clipboard.readText())) !== renKey) throw new Error("the clipboard no longer holds Ren's key");
  const agentsNow = await page.$$eval("li.agent-card .who", (els) => els.map((e) => e.textContent));
  if (agentsNow.includes("Shed Bot")) throw new Error("the refused create made an agent anyway");
  log("(1) form opened before a rotate: CREATE disabled, a forced submit refused (\"Close the key box first.\"), Ren's key and the clipboard unchanged");
  await clickText(page, `${form} button`, "CANCEL");
  await closeKeyBox(page, renKey);

  // (2) Two rotate confirms open at once; confirm the first, the second can't replace its key.
  await clickText(page, "li.agent-card[aria-label='Ren'] .agent-actions button", "ROTATE KEY");
  await clickText(page, "li.agent-card[aria-label='Bench Bot'] .agent-actions button", "NEW KEY");
  await clickText(page, "li.agent-card[aria-label='Ren'] .confirm button", "ROTATE KEY");
  const renKey2 = await readKeyBox(page);
  // Test crew run 3 (UX "NEW KEY after a revoke still talks about an old key"): Bench Bot has no key, so its confirm
  // asks to make one, with a NEW KEY button, and says nothing about an old key.
  const benchAsk = await page.$eval("li.agent-card[aria-label='Bench Bot'] .confirm", (c) => ({ ask: c.querySelector("p")?.textContent ?? "", go: c.querySelector(".btn-danger")?.textContent ?? "" }));
  if (!benchAsk.ask.startsWith("Make a key for Bench Bot?") || /old key/i.test(benchAsk.ask) || benchAsk.go !== "NEW KEY") throw new Error(`Bench Bot's NEW KEY confirm: ${JSON.stringify(benchAsk)}`);
  const secondOff = await page.$eval("li.agent-card[aria-label='Bench Bot'] .confirm", (c) => c.querySelector(".btn-danger")?.disabled);
  if (!secondOff) throw new Error("the second rotate confirm is still enabled while a key is shown");
  await page.$eval("li.agent-card[aria-label='Bench Bot'] .confirm .btn-danger", (b) => b.click());
  await sleep(300);
  if ((await keyNow()) !== renKey2 || !(await keyTitle()).includes("REN")) throw new Error(`the second confirm replaced the key: ${await keyTitle()}`);
  const bench = await page.$eval("li.agent-card[aria-label='Bench Bot'] .agent-facts dd", (e) => e.textContent);
  if (!bench.startsWith("No key")) throw new Error(`Bench Bot got a key behind the box: ${bench}`);
  log("(2) two confirms open: after the first, the second's button is disabled and Ren's key stays; Bench Bot still has no key");
  await clickText(page, "li.agent-card[aria-label='Bench Bot'] .confirm button", "CANCEL");
  // COPIED is per key: a new box starts at COPY KEY.
  const label0 = await page.$eval(".keybox .btn", (b) => b.textContent);
  if (label0 !== "COPY KEY") throw new Error(`a new key's box says ${label0}`);

  // The clipboard refused: the box says so and selects the key.
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new DOMException("blocked", "NotAllowedError")); });
  await clickText(page, ".keybox button", "COPY KEY");
  await page.waitForFunction(() => document.querySelector(".keybox .copy-refused")?.textContent?.includes("Couldn't copy for you"), { timeout: T });
  const btn = await page.$eval(".keybox .btn", (b) => b.textContent);
  if (btn !== "COPY KEY") throw new Error(`after a refused copy the button reads ${btn}`);
  log("clipboard refused: the box says \"Couldn't copy for you ... press Ctrl+C\" and the button never says COPIED");

  // Leaving with the box open asks first: dismiss stays, accept leaves and the key is gone.
  page.once("dialog", (d) => void d.dismiss());
  await clickSpine(page, "a.spine-mark"); // card #34: the shell's HOME asks the same question
  await sleep(300);
  if (new URL(page.url()).pathname !== "/agents" || (await keyNow()) !== renKey2) throw new Error("dismissing the leave question left the page or lost the key");
  let asked = "";
  page.once("dialog", (d) => { asked = d.message(); void d.accept(); });
  await clickSpine(page, "a.spine-mark"); // card #34: the shell's HOME asks the same question
  await page.waitForFunction(() => location.pathname === "/", { timeout: T });
  if (!asked.includes("key box is still open")) throw new Error(`leave question: ${asked}`);
  if (await page.evaluate((k) => document.documentElement.outerHTML.includes(k), renKey2)) throw new Error("the key is still in the page after leaving");
  log("leaving with the box open asks first (\"The key box is still open...\"): cancel stays with the key, OK leaves and the key is gone");

  // Test crew run 3 (bug "Browser Back with the agent key box open leaves the page without asking"): the browser's
  // Back asks the same question; Cancel stays with the key, OK goes back to the page before and the key is gone.
  await meMenuItem(page, "agents");
  await cardsSettled(page);
  await clickText(page, "li.agent-card[aria-label='Ren'] .agent-actions button", "ROTATE KEY");
  await clickText(page, "li.agent-card[aria-label='Ren'] .confirm button", "ROTATE KEY");
  const renKey3 = await readKeyBox(page);
  let backAsked = "";
  page.once("dialog", (d) => { backAsked = d.message(); void d.dismiss(); });
  await page.evaluate(() => history.back());
  await sleep(600);
  if (!backAsked.includes("key box is still open")) throw new Error(`Back with the box open didn't ask (asked: "${backAsked}")`);
  if (new URL(page.url()).pathname !== "/agents" || (await keyNow()) !== renKey3) throw new Error("Back, then Cancel: left the page or lost the key");
  page.once("dialog", (d) => void d.accept());
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => location.pathname === "/", { timeout: T });
  if (await page.evaluate((k) => document.documentElement.outerHTML.includes(k), renKey3)) throw new Error("the key is still in the page after Back + OK");
  log("browser Back with the box open asks the same question: Cancel stays with the key, OK goes back to / and the key is gone");

  // Test crew run 3 (bug "The key box keeps saying 'Copy it now' for a key that was just revoked"): REVOKE KEY on the
  // agent whose box is open closes the box.
  await meMenuItem(page, "agents");
  await cardsSettled(page);
  await clickText(page, "li.agent-card[aria-label='Ren'] .agent-actions button", "ROTATE KEY");
  await clickText(page, "li.agent-card[aria-label='Ren'] .confirm button", "ROTATE KEY");
  await readKeyBox(page);
  await clickText(page, "li.agent-card[aria-label='Ren'] .agent-actions button", "REVOKE KEY");
  await clickText(page, "li.agent-card[aria-label='Ren'] .confirm button", "REVOKE KEY");
  await page.waitForFunction(() => !document.querySelector(".keybox"), { timeout: T })
    .catch(() => { throw new Error("the key box still offers a key that was just revoked"); });
  log("REVOKE KEY on the agent whose box is open closes the box (no COPY KEY for a dead key)");
  void mbase;
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  // AGENTS_ONLY=mock skips the real-API half (a quick look at mock-mode behaviour while changing the page).
  if (process.env.AGENTS_ONLY !== "mock") await realFlow(await startReal());
  await mockFlow();
  if (process.env.AGENTS_ONLY === "mock") console.log("AGENTS PASS (MOCK ONLY, the real-API half was skipped)");
  else console.log("AGENTS PASS: create, copy key, /agents/me 200, rotate (old 401, new 200), edit addresses, phone width, keyboard, AGENT on every agent author (live, reload, gone), mock mode");
} catch (e) {
  failed = true;
  console.error("AGENTS FAIL:", e instanceof Error ? e.stack : e);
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
