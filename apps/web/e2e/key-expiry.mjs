// What: browser check for key expiry (2026-12-22) on YOUR AGENTS, against the REAL API: make an agent whose key ends in
// 30 days (KEY EXPIRES on NEW AGENT) and see the date on its card; move the API's clock past the end (the dev server
// restarted on the same data with CLOCK_OFFSET_MS); sign in again and see KEY EXPIRED and the EXPIRED line, and the old
// key refused at the API with the expiry sentence; ROTATE KEY with 90 days and see the new date, the tag gone, the new
// key working. Screenshots at a laptop width (1280) and a phone width (390) at each of the three steps, with no
// sideways scroll on the phone. Runs by hand, not in `npm test` (CI has no browser job).
// Why: the lead's step 5 for key expiry: the dates and the expired state as a person sees them.
// How: like agents.mjs, no fixed port. The API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview` (inline
// config, proxying /api, /mcp and /ws) take free ports at 47000 or above that it picks (never a protected one); Chrome
// runs headless on a throwaway profile; at the end it stops only the processes it started, by pid, and removes its temp
// folders except the screenshots'.
// Run:   node apps/web/e2e/key-expiry.mjs      (needs Chrome at CHROME_PATH; builds the web app itself)
// Output (a temp folder it prints): key-1-laptop.png, key-1-phone.png (the date), key-2-laptop.png, key-2-phone.png
// (EXPIRED), key-3-laptop.png, key-3-phone.png (rotated, the new date). Prints "KEY EXPIRY PASS" or "KEY EXPIRY FAIL: ...".
// Stale when: the page's labels change (KEY EXPIRES, ROTATE KEY, KEY EXPIRED, the KEY line's words), or CLOCK_OFFSET_MS
// stops moving the dev server's clock.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { meMenuItem } from "./lib/me-menu.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = mkdtempSync(join(tmpdir(), "commons-key-expiry-shots-"));
const CHROME = chromePath();
const T = 15_000;
const DAY = 24 * 60 * 60 * 1000;
const LAPTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const PASSWORD = "expiry-password-123";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[key-expiry ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-keyexp-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A free port at 47000 or above (the builder rules: protected ports live below it). */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => (port < 47000 ? freePort().then(resolve, reject) : resolve(port)));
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

function stop(child) {
  child.stopping = true;
  if (child.exitCode === null && child.pid) {
    // Our own child by pid (never by name): /T takes tsx's node child with it.
    if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
    else child.kill("SIGTERM");
  }
}

/** The dev server on `port` over `dataDir`, its clock moved by `offsetMs`. */
async function startApi(port, dataDir, offsetMs) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    // NODE_ENV: vite's build sets it to production in this process, and the dev server refuses CLOCK_OFFSET_MS then.
    cwd: apiDir, env: { ...process.env, NODE_ENV: "development", PGLITE_DIR: dataDir, PORT: String(port), CLOCK_OFFSET_MS: String(offsetMs) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}\n${out.slice(-2000)}`); });
  children.push(child);
  await waitFor(`http://127.0.0.1:${port}/api/v1/health`);
  log(`api :${port} (pid ${child.pid}) up, clock offset ${offsetMs} ms`);
  return child;
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t || el.textContent?.includes(t)),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** The agent's card, scrolled to, shot at both widths. */
async function shoot(page, name) {
  for (const [w, vp] of [["laptop", LAPTOP], ["phone", PHONE]]) {
    await page.setViewport(vp);
    await loadScreenGone(page); // a change of isMobile reloads the page
    const card = await page.waitForSelector('li.agent-card[aria-label="Timer Bot"]');
    await card.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await sleep(200);
    if (w === "phone") await noSidewaysScroll(page, name);
    const file = join(outDir, `${name}-${w}.png`);
    await page.screenshot({ path: file });
    log(`shot ${file}`);
  }
  // Switching isMobile reloads the page in Chrome: wait for the load screen and the card again before going on.
  await page.setViewport(LAPTOP);
  await loadScreenGone(page);
  await page.waitForSelector('li.agent-card[aria-label="Timer Bot"] .agent-actions');
}

/** The card's KEY line, as text. */
const keyLine = (page) => page.$eval('li.agent-card[aria-label="Timer Bot"] .agent-facts dd', (el) => el.textContent.replace(/\s+/g, " ").trim());
/** An ISO time as the page formats a date (YOUR AGENTS' dateFmt). */
const asShown = (page, iso) => page.evaluate((i) => new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" }).format(new Date(i)), iso);
/** The owner's view of the agent, read with the page's own cookie. */
const agentView = (page) => page.evaluate(async () => (await (await fetch("/api/v1/agents", { headers: { "x-commons": "1" } })).json()).find((a) => a.name === "Timer Bot"));

async function readKeyAndClose(page) {
  await page.waitForSelector('input[aria-label="Agent key"]');
  const key = await page.$eval('input[aria-label="Agent key"]', (el) => el.value);
  await clickText(page, "button", "I'VE SAVED IT · CLOSE");
  await page.waitForFunction(() => !document.querySelector(".keybox"), { timeout: T });
  return key;
}
const whoami = async (base, key) => {
  const r = await fetch(`${base}/api/v1/agents/me`, { headers: { authorization: `Bearer ${key}` } });
  return { status: r.status, body: await r.json().catch(() => null) };
};

async function run() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const dataDir = tmp("pglite");
  let api = await startApi(apiPort, dataDir, 0);
  const dist = tmp("dist");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  servers.push(await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: {
      port: webPort, strictPort: true, host: "127.0.0.1",
      proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/mcp": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } },
    },
  }));
  const base = `http://127.0.0.1:${webPort}`;
  await waitFor(`${base}/api/v1/health`);

  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp("chrome"),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: LAPTOP,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });

  // 1. Sign up, make Timer Bot with a 30-day key, see the date.
  const email = `timer-${Date.now()}@example.test`;
  await gotoReady(page, `${base}/signup`);
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', "Robin");
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
  await meMenuItem(page, "agents");
  await page.waitForFunction(() => location.pathname === "/agents");
  await clickText(page, "button", "+ NEW AGENT");
  const form = 'form[aria-label="New agent"]';
  await page.waitForSelector(form);
  await page.type(`${form} input`, "Timer Bot");
  const options = await page.$$eval(`${form} .agent-key-lifetime option`, (els) => els.map((e) => e.textContent));
  if (options.join("|") !== "Never|30 days|90 days|1 year") throw new Error(`KEY EXPIRES offers ${options.join(", ")}`);
  if ((await page.$eval(`${form} .agent-key-lifetime select`, (el) => el.value)) !== "never") throw new Error("KEY EXPIRES isn't preselected Never");
  await page.select(`${form} .agent-key-lifetime select`, "30");
  await clickText(page, "button", "CREATE");
  const key1 = await readKeyAndClose(page);
  const v1 = await agentView(page);
  const day1 = await asShown(page, v1.keyExpiresAt);
  await page.waitForFunction((d) => document.querySelector('li.agent-card[aria-label="Timer Bot"] .agent-facts dd')?.textContent.includes(`expires ${d}`), { timeout: T }, day1);
  if ((await whoami(base, key1)).status !== 200) throw new Error("the new key doesn't work");
  log(`made Timer Bot with a 30-day key; its card says: ${await keyLine(page)}`);
  await shoot(page, "key-1");

  // 2. The API's clock past the end: restart on the same data 31 days ahead, sign in again, see KEY EXPIRED.
  stop(api);
  await sleep(1000);
  api = await startApi(apiPort, dataDir, 31 * DAY);
  // The open page polled /api/v1/me while the API was down, and the preview proxy answered those 500: our own restart.
  errors.length = 0;
  const refused = await whoami(base, key1);
  if (refused.status !== 401 || !String(refused.body?.error).startsWith("This agent key expired at")) throw new Error(`the old key after its end: ${refused.status} ${JSON.stringify(refused.body)}`);
  await gotoReady(page, `${base}/signin`);
  await page.waitForSelector('input[type="email"]');
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  await clickText(page, "button", "SIGN IN");
  await signedIn(page);
  await gotoReady(page, `${base}/agents`);
  await page.waitForFunction(() => [...document.querySelectorAll('li.agent-card[aria-label="Timer Bot"] .tag')].some((t) => t.textContent === "KEY EXPIRED"), { timeout: T });
  await page.waitForFunction((d) => document.querySelector('li.agent-card[aria-label="Timer Bot"] .agent-facts dd')?.textContent.includes(`EXPIRED ${d}`), { timeout: T }, day1);
  log(`31 days on: the key is refused at the API (401, its sentence) and the card says: ${await keyLine(page)}`);
  await shoot(page, "key-2");

  // 3. ROTATE KEY with 90 days: the new date, no tag, the new key works.
  // A DOM click, not a mouse one: the card's settings rows load after it and move its buttons (agents.mjs cardsSettled),
  // so a click aimed at ROTATE KEY can land on the space above it.
  await page.waitForFunction(() => [...document.querySelectorAll('li.agent-card[aria-label="Timer Bot"] select')].every((s) => !s.disabled), { timeout: T });
  const texts = await page.$$eval('li.agent-card[aria-label="Timer Bot"] button', (bs) => bs.map((b) => b.textContent));
  const clicked = await page.$$eval('li.agent-card[aria-label="Timer Bot"] .agent-actions button', (bs) => { const b = bs.find((x) => x.textContent.trim() === "ROTATE KEY"); b?.click(); return !!b; });
  if (!clicked) throw new Error(`no ROTATE KEY on the card: ${texts.join(" | ")}`);
  await page.waitForSelector('li.agent-card[aria-label="Timer Bot"] .confirm .agent-key-lifetime select').catch(async (e) => {
    const html = await page.$eval('li.agent-card[aria-label="Timer Bot"] .agent-foot', (el) => el.outerHTML.slice(0, 1500));
    throw new Error(`${e.message}\nthe card's foot: ${html}`);
  });
  await page.select('li.agent-card[aria-label="Timer Bot"] .confirm .agent-key-lifetime select', "90");
  await clickText(page, 'li.agent-card[aria-label="Timer Bot"] .confirm button', "ROTATE KEY");
  const key2 = await readKeyAndClose(page);
  const v3 = await agentView(page);
  const day3 = await asShown(page, v3.keyExpiresAt);
  // made at t0 (its end t0 + 30 days); rotated at t0 + 31 days (the moved clock) for 90: its end is t0 + 121 days.
  if (Math.abs(Date.parse(v3.keyExpiresAt) - (Date.parse(v1.keyExpiresAt) - 30 * DAY) - 121 * DAY) > 10 * 60_000) throw new Error(`the rotated key's end ${v3.keyExpiresAt} isn't 90 days from the moved clock`);
  await page.waitForFunction((d) => document.querySelector('li.agent-card[aria-label="Timer Bot"] .agent-facts dd')?.textContent.includes(`expires ${d}`), { timeout: T }, day3);
  if (await page.$$eval('li.agent-card[aria-label="Timer Bot"] .tag', (ts) => ts.some((t) => t.textContent === "KEY EXPIRED"))) throw new Error("KEY EXPIRED still shown after the rotate");
  if ((await whoami(base, key2)).status !== 200) throw new Error("the rotated key doesn't work");
  log(`rotated with 90 days: the card says: ${await keyLine(page)}`);
  await shoot(page, "key-3");

  if (errors.length) throw new Error(`page errors: ${errors.join(" | ")}`);
}

let failed = false;
try {
  await run();
  console.log(`KEY EXPIRY PASS: date shown, KEY EXPIRED after the end (old key 401), rotated with a new date. Shots: ${outDir}`);
} catch (e) {
  failed = true;
  console.error("KEY EXPIRY FAIL:", e instanceof Error ? e.stack : e, `\nShots so far: ${outDir}`);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stop(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
