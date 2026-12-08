// Browser check for uploads spec F0 (2026-12-03), against the REAL API and in mock mode. Not part of `npm test`.
// WHY: F0's "done" is used in a browser: a picture pasted or dropped on the message box shows "Pictures are coming soon;
// paste a link for now." under the box and nothing is inserted; pasted text is left alone; and a file dropped anywhere
// on the page never replaces the app (desktop Chrome used to open it in the tab).
// What it does, at 344, 390, 768, 1024 and 1440 px: pastes a PNG into the composer (a ClipboardEvent carrying a File),
// checks the sentence is on screen under the box with no sideways scroll, types to clear it, then drops a PNG on the
// box; a text paste is not cancelled and says nothing. Then a TRUSTED drop of a real file on the page's middle (CDP
// Input.dispatchDragEvent with a file path, the way a person's drag arrives) leaves the app on its own address and opens
// no file tab; a control drop on a plain page with no handlers first proves the probe can see a file being opened
// (headless Chrome opens it in a new tab). Then mock mode: the same at five widths.
// Binds NO fixed ports (free ephemeral ports, the protected list skipped), throwaway Chrome profiles only.
// Run:   node apps/web/e2e/f0-pictures.mjs [--mockups]   (needs Chrome at CHROME_PATH; builds the web app itself)
// Output (a temp folder; with --mockups, docs/mockups): f0-390.png, f0-1440.png, f0-mock.png. Prints "F0 PASS" or "F0 FAIL".
// Since pictures went live (DEPLOY step 18 part C, HTTP_FILES_READY true) the sentence is what a server with files OFF
// shows: the real API here starts with FILES_ENABLED=0, and the mock keeps its files switch off (commons.mock.files).
// Works when: it prints F0 PASS. Stale when: the files-off path loses the sentence, dev-server.ts stops reading
// FILES_ENABLED, or the composer's markup (.compose, .compose-pictures, textarea[aria-label^="Message #"]) changes.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-f0-shots-"));
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const SENTENCE = "Pictures are coming soon; paste a link for now."; // packages/shared PICTURES_SOON
const WIDTHS = [344, 390, 768, 1024, 1440];
const SHOT_WIDTHS = new Set([390, 1440]);

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[f0 ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-f0-${label}-`)); temps.push(d); return d; };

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
    await new Promise((r) => setTimeout(r, 300));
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
  return { page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(t)), { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

/** Paste (kind "paste") or drop (kind "drop") a PNG, or paste text, on the composer; returns whether it was cancelled. */
function sendToBox(page, box, kind, what) {
  return page.evaluate((sel, k, w) => {
    const el = document.querySelector(sel);
    const dt = new DataTransfer();
    if (w === "picture") dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "sketch.png", { type: "image/png" }));
    else dt.setData("text/plain", "just words");
    const e = k === "paste"
      ? new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })
      : new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  }, box, kind, what);
}

const note = (page) => page.evaluate(() => {
  const n = document.querySelector(".compose-pictures");
  if (!n) return null;
  const r = n.getBoundingClientRect();
  const box = document.querySelector(".compose textarea").getBoundingClientRect();
  return {
    text: n.textContent, top: r.top, bottom: r.bottom, left: r.left, right: r.right, boxBottom: box.bottom,
    w: innerWidth, h: innerHeight, sideways: document.documentElement.scrollWidth > innerWidth,
  };
});

async function clearNote(page, box) {
  await page.type(box, "a");
  await page.keyboard.press("Backspace");
  await page.waitForFunction(() => !document.querySelector(".compose-pictures"), { timeout: T });
}

/** Paste, then drop, a picture at each width; text paste is untouched. `prefix` names the screenshots. */
async function widths(page, box, prefix) {
  for (const width of WIDTHS) {
    await page.setViewport({ width, height: width < 700 ? 844 : 900 });
    await new Promise((r) => setTimeout(r, 250));
    if (await sendToBox(page, box, "paste", "text")) throw new Error(`${width}px: a text paste was cancelled`);
    if (await page.$(".compose-pictures")) throw new Error(`${width}px: a text paste showed the sentence`);
    for (const kind of ["paste", "drop"]) {
      if (!(await sendToBox(page, box, kind, "picture"))) throw new Error(`${width}px: a ${kind}d picture was not cancelled`);
      await page.waitForSelector(".compose-pictures");
      const n = await note(page);
      if (n.text !== SENTENCE) throw new Error(`${width}px ${kind}: sentence was "${n.text}"`);
      if (n.top < n.boxBottom - 1) throw new Error(`${width}px ${kind}: sentence not under the box ${JSON.stringify(n)}`);
      if (n.left < 0 || n.right > n.w || n.bottom > n.h || n.sideways) throw new Error(`${width}px ${kind}: sentence off screen ${JSON.stringify(n)}`);
      if ((await page.$eval(box, (el) => el.value)) !== "") throw new Error(`${width}px ${kind}: something went into the box`);
      if (kind === "paste" && SHOT_WIDTHS.has(width) && prefix) {
        mkdirSync(outDir, { recursive: true });
        await page.screenshot({ path: join(outDir, `${prefix}-${width}.png`) });
      }
      await clearNote(page, box);
    }
    log(`${width}px: paste and drop show the sentence under the box, on screen; text paste untouched`);
  }
}

async function dropFile(page) {
  const file = join(tmp("drop"), "sketch.png");
  writeFileSync(file, Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4f40000000049454e44ae426082", "hex"));
  const cdp = await page.createCDPSession();
  const { w, h } = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  const data = { items: [], files: [file], dragOperationsMask: 1 }; // 1 = copy
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    await cdp.send("Input.dispatchDragEvent", { type, x: Math.round(w / 2), y: Math.round(h / 3), data });
  }
  await new Promise((r) => setTimeout(r, 1500));
  await cdp.detach().catch(() => undefined);
}

/** Tabs that show a local file: where Chrome opens a file dropped on a page that doesn't cancel the drop. */
async function fileTabs(browser) {
  const pages = await browser.pages();
  return pages.filter((p) => p.url().startsWith("file:")).length;
}

/**
 * The control: the same trusted drop on a plain page with no handlers must open the file (Chrome's default; headless
 * Chrome opens it in a new tab, a desktop window in the same tab), or this probe proves nothing. Returns whether it did.
 */
async function controlDrop(browser) {
  const srv = createHttpServer((_q, r) => { r.setHeader("content-type", "text/html"); r.end("<p style='height:100vh'>no handlers here</p>"); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${srv.address().port}/`);
  const before = await fileTabs(browser);
  await dropFile(page);
  const opened = page.url().startsWith("file:") || (await fileTabs(browser)) > before;
  await page.close();
  for (const p of await browser.pages()) if (p.url().startsWith("file:")) await p.close();
  srv.close();
  return opened;
}

/** A trusted drop of a real file on the middle of the page (CDP): the app stays on `path` and no file tab opens. */
async function trustedDrop(page, path) {
  if (!(await controlDrop(page.browser()))) throw new Error("control: a dropped file did not open on a page with no handlers, so the probe can't tell");
  await page.bringToFront();
  const before = await fileTabs(page.browser());
  await dropFile(page);
  const now = await page.evaluate(() => ({ href: location.href, app: !!document.getElementById("root")?.firstElementChild && !document.querySelector("#root > .static-front") }));
  const opened = (await fileTabs(page.browser())) - before;
  if (!now.href.endsWith(path) || !now.app || opened) throw new Error(`a dropped file was opened: ${JSON.stringify({ ...now, opened })}`);
}

async function startReal() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    // FILES_ENABLED=0 (DEPLOY step 18 part C): dev-server.ts has files on by default and the web asks the real API since
    // HTTP_FILES_READY flipped, so F0's sentence is the off path now: the server's own config says off.
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: tmp("pglite"), PORT: String(apiPort), FILES_ENABLED: "0" }, stdio: ["ignore", "pipe", "pipe"],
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
  log(`api :${apiPort} + preview :${webPort} up`);
  return base;
}

async function realFlow(base) {
  const A = await browserAt("a", { width: 1280, height: 800 });
  await gotoReady(A.page, `${base}/signup`);
  await loadScreenGone(A.page);
  await A.page.waitForSelector('input[autocomplete="nickname"]');
  await A.page.type('input[autocomplete="nickname"]', "Avery");
  await A.page.type('input[type="email"]', `avery-${Date.now()}@example.test`);
  await A.page.type('input[type="password"]', "f0-password-123");
  await clickText(A.page, "button", "CREATE ACCOUNT");
  await signedIn(A.page);
  await clickText(A.page, "button", "+ NEW ROOM");
  await A.page.type('input[aria-label="Room name"]', "sketches");
  await clickText(A.page, "button", "CREATE");
  await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  const path = new URL(A.page.url()).pathname;
  const box = 'textarea[aria-label="Message #sketches"]';
  await A.page.waitForSelector(box);
  await widths(A.page, box, "f0");
  await A.page.setViewport({ width: 1280, height: 800 });
  await trustedDrop(A.page, path);
  log("a real file dropped on the page (trusted drag): the app stays on its address");
  const errs = A.errors.filter((e) => !/401 \(Unauthorized\)/.test(e)); // the signed-out /me check before sign-up
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 390, height: 844 });
  await gotoReady(M.page, `http://127.0.0.1:${port}/r/r_work`);
  await M.page.waitForSelector(".mock-tag");
  const box = 'textarea[aria-label^="Message #"]';
  await M.page.waitForSelector(box);
  await widths(M.page, box, null);
  await M.page.setViewport({ width: 390, height: 844 });
  await sendToBox(M.page, box, "paste", "picture");
  await M.page.waitForSelector(".compose-pictures");
  await M.page.screenshot({ path: join(outDir, "f0-mock.png") });
  await trustedDrop(M.page, "/r/r_work");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  log("mock mode: the same sentence at five widths, a trusted drop keeps the app; f0-mock.png");
}

let failed = false;
try {
  await realFlow(await startReal());
  await mockFlow();
  console.log(`F0 PASS: picture paste and drop say the sentence at five widths, text paste untouched, a dropped file keeps the app, mock mode (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("F0 FAIL:", e instanceof Error ? e.stack : e);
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
  await new Promise((r) => setTimeout(r, 500));
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
