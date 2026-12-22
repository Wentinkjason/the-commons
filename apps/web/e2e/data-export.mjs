// What: browser check for DOWNLOAD MY DATA on /profile (2026-12-22; legal/DownloadMyData.tsx), mock mode, at 390 and
// 1440 px: the section sits just above DELETE MY ACCOUNT in the side column and says what the file holds and what it
// doesn't (pictures listed, not included); no sideways scroll, the password box and the button inside the width and 40 px
// or taller; no password is refused in the page's words, a wrong one in the API's sentence with its next step; the right
// one shows MAKING YOUR FILE… while the file is made (nothing to press meanwhile), then the browser saves
// commons-my-data-<day>.json (a JSON file of the API's shape, `"complete": true`) and the done line shows. DELETE MY
// ACCOUNT's section and dialog both say to download first.
// Why: the brief's point 7 (fits at 390, matches the page, a working state, a plain error) checked where people see it.
// How: like shell-pages.mjs it binds NO fixed port: `vite preview` of a mock build on a free ephemeral port (never a
// protected one), headless Chrome on throwaway profiles, the download into a temp folder; it closes only what it started.
// Run:   node apps/web/e2e/data-export.mjs      (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: export-<width>.png, export-working-<width>.png, export-done-<width>.png, delete-first-<width>.png in
// DATA_EXPORT_OUT or a temp folder (never committed). Prints "DATA EXPORT PASS" or "DATA EXPORT FAIL: ...".
// What makes it stale: .acct-export, .acct-delete, .delete-first, the button's words, or the mock's password rule (any
// 10+ characters until a password is changed: api/mock-account.ts).
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const outDir = process.env.DATA_EXPORT_OUT ?? mkdtempSync(join(tmpdir(), "commons-data-export-"));
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8794, 8795, 8080, 8790, 8792, 8796, 8087, 8088]);
const browsers = [];
const servers = [];
const temps = [];
const problems = [];
const log = (...a) => console.log(`[data-export ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-dataexport-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (what) => { problems.push(what); log(`PROBLEM ${what}`); };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => (PROTECTED.has(port) || port < 47000 ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

async function check(base, width) {
  const at = `${width}`;
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${width}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: { width, height: width < 600 ? 844 : 900 },
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  const downloads = tmp(`dl-${width}`);
  const cdp = await page.createCDPSession();
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });

  await gotoReady(page, `${base}/profile`);
  await page.waitForSelector(".acct-export");
  const shape = await page.evaluate(() => {
    const sec = document.querySelector(".acct-export");
    const r = (el) => el.getBoundingClientRect();
    const input = sec.querySelector("input[type=password]");
    const btn = sec.querySelector("button");
    return {
      next: sec.nextElementSibling?.className ?? "",
      line: sec.querySelector("p")?.textContent ?? "",
      sideways: document.documentElement.scrollWidth - window.innerWidth,
      input: { left: r(input).left, right: r(input).right, h: r(input).height },
      btn: { left: r(btn).left, right: r(btn).right, h: r(btn).height, text: btn.textContent },
      vw: window.innerWidth,
    };
  });
  if (!/acct-delete/.test(shape.next)) fail(`${at}: DOWNLOAD MY DATA isn't just above DELETE MY ACCOUNT (next: ${shape.next})`);
  if (!/listed by name, not included/.test(shape.line) || !/Other members' words aren't in it/.test(shape.line)) fail(`${at}: the line doesn't say what's in the file: ${shape.line}`);
  if (shape.sideways > 0) fail(`${at}: scrolls sideways by ${shape.sideways} px`);
  for (const [name, b] of [["password box", shape.input], ["button", shape.btn]]) {
    if (b.left < 0 || b.right > shape.vw) fail(`${at}: the ${name} runs past the width (${b.left}..${b.right} of ${shape.vw})`);
    if (b.h < 40) fail(`${at}: the ${name} is ${b.h} px tall`);
  }
  if (shape.btn.text !== "DOWNLOAD MY DATA") fail(`${at}: the button reads ${shape.btn.text}`);
  await page.$eval(".acct-export", (el) => el.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: join(outDir, `export-${width}.png`) });

  const alertText = () => page.$eval(".acct-export [role=alert]", (el) => el.textContent).catch(() => "");
  // No password: the page's own words.
  await page.click(".acct-export button");
  if (!/Type your password first/.test(await alertText())) fail(`${at}: no password gave "${await alertText()}"`);
  // A wrong one (the mock's rule: shorter than 10 is never right): the API's sentence and the next step.
  await page.type(".acct-export input[type=password]", "short");
  await page.click(".acct-export button");
  await page.waitForFunction(() => /current password/.test(document.querySelector(".acct-export [role=alert]")?.textContent ?? ""), { timeout: T }).catch(() => undefined);
  const wrong = await alertText();
  if (!/That isn't your current password/.test(wrong) || !/Forgotten it\?/.test(wrong)) fail(`${at}: a wrong password gave "${wrong}"`);
  // The right one: the working state, then the file.
  await page.$eval(".acct-export input[type=password]", (el) => { el.value = ""; });
  await page.click(".acct-export input[type=password]", { clickCount: 3 });
  await page.keyboard.press("Backspace");
  await page.type(".acct-export input[type=password]", "a long enough password");
  await page.evaluate(() => {
    window.__seen = [];
    const btn = document.querySelector(".acct-export button");
    new MutationObserver(() => window.__seen.push([btn.textContent, btn.disabled, document.querySelector(".acct-export input").disabled]))
      .observe(btn, { childList: true, characterData: true, subtree: true, attributes: true });
  });
  await page.click(".acct-export button");
  await sleep(30);
  await page.screenshot({ path: join(outDir, `export-working-${width}.png`) });
  await page.waitForSelector(".acct-export .acct-done", { timeout: T }).catch(() => fail(`${at}: no done line`));
  const seen = await page.evaluate(() => window.__seen);
  if (!seen.some(([t, d, i]) => t === "MAKING YOUR FILE…" && d && i)) fail(`${at}: no working state (${JSON.stringify(seen)})`);
  await page.screenshot({ path: join(outDir, `export-done-${width}.png`) });
  let file;
  for (let i = 0; i < 50 && !file; i++) {
    file = readdirSync(downloads).find((f) => /^commons-my-data-\d{4}-\d{2}-\d{2}\.json$/.test(f));
    if (!file) await sleep(100);
  }
  if (!file) fail(`${at}: no commons-my-data-<day>.json saved (${readdirSync(downloads).join(", ")})`);
  else {
    const json = JSON.parse(readFileSync(join(downloads, file), "utf8"));
    if (json.format !== "commons-data-export" || json.complete !== true) fail(`${at}: the file isn't the API's shape`);
  }

  // DELETE MY ACCOUNT says to download first, in its section and its dialog.
  const delLine = await page.$eval(".acct-delete p", (el) => el.textContent);
  if (!/DOWNLOAD MY DATA before you delete/.test(delLine)) fail(`${at}: DELETE MY ACCOUNT's line doesn't say to download first`);
  await page.click(".acct-delete button");
  await page.waitForSelector(".delete-dialog .delete-first");
  const first = await page.$eval(".delete-dialog .delete-first", (el) => el.textContent);
  if (!/DOWNLOAD MY DATA/.test(first)) fail(`${at}: the dialog doesn't say to download first`);
  await page.screenshot({ path: join(outDir, `delete-first-${width}.png`) });
  if (errors.length) fail(`${at}: browser errors ${errors.join(" | ")}`);
  await browser.close();
  log(`${at}: checked`);
}

async function main() {
  const port = await freePort();
  const dist = tmp("dist");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  servers.push(await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } }));
  const base = `http://127.0.0.1:${port}`;
  log(`mock base ${base}, shots in ${outDir}`);
  for (const w of [390, 1440]) await check(base, w);
}

main()
  .catch((e) => fail(`crashed: ${e?.stack ?? e}`))
  .finally(async () => {
    for (const b of browsers) await b.close().catch(() => undefined);
    for (const s of servers) await new Promise((r) => s.httpServer.close(r)).catch(() => undefined);
    for (const d of temps) if (existsSync(d)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
    console.log(problems.length ? `DATA EXPORT FAIL: ${problems.join("; ")}` : "DATA EXPORT PASS");
    process.exit(problems.length ? 1 : 0);
  });
