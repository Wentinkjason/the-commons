// What: DOWNLOAD MY DATA against the REAL API (2026-12-22), the half data-export.mjs (mock only) can't show: the page's
// button, the password, the streamed file saved by the browser, and what is and isn't in it. Not part of `npm test`.
// Ada and Bea share a room. Ada posts; Bea posts and writes in Ada's doc; Ada writes in it last. On /profile Ada types a
// wrong password (the API's sentence), then the right one; the saved file must be whole ("complete": true), hold Ada's
// line and email, and hold none of Bea's words, name or email, nor Ada's password.
// Why: a download that carries another member's words can't be taken back; the unit tests read the API, not the page.
// How: no fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview` take free ones; Chrome runs
// headless on a throwaway profile (lib/chrome.mjs); at the end it stops only what it started.
// Run: node apps/web/e2e/data-export-real.mjs     Output: "DATA EXPORT REAL PASS: ..." or "DATA EXPORT REAL FAIL: ...".
// What makes it stale: the section's field name or words (legal/DownloadMyData.tsx), the doc or message routes.
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";
import puppeteer, { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const apiDir = fileURLToPath(new URL("../../api", import.meta.url));
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8080, 8087, 8088, 8788, 8790, 8792, 8795, 8796, 8799, 8810, 8820]);
const PASSWORD = "ada-export-password-1";
const temps = [];
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-export-real-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const need = (ok, words) => { if (!ok) throw new Error(words); };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => (PROTECTED.has(port) ? freePort().then(resolve, reject) : resolve(port))); });
  });
}
async function until(what, fn, ms = 120_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(250); }
  throw new Error(`timed out waiting for ${what}`);
}

let api, server, browser;
let failed = false;
try {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  api = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: tmp("pglite"), PORT: String(apiPort), SIGNUP_MODE: "open", PUBLIC_ORIGIN: base }, stdio: "ignore",
  });
  const dist = tmp("dist");
  await build({ root: webDir, mode: "real", logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root: webDir, configFile: false, logLevel: "error", build: { outDir: dist }, preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": apiBase } } });
  await until("the API", async () => (await fetch(`${base}/api/v1/health`)).ok);

  const person = async (name, email, password) => {
    let cookie = "";
    const call = async (method, path, body, want) => {
      const res = await fetch(`${apiBase}/api/v1/${path}`, {
        method, headers: { "x-commons": "1", ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body),
      });
      const set = res.headers.get("set-cookie");
      if (set) cookie = set.split(";")[0];
      const text = await res.text();
      need(want === undefined ? res.ok : res.status === want, `${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
      return text ? JSON.parse(text) : undefined;
    };
    const me = await call("POST", "auth/signup", { email, password, displayName: name });
    return { call, id: me.id, cookie: () => cookie };
  };
  const at = Date.now();
  const bea = { name: `Beatrix Planted ${at}`, email: `bea-planted-${at}@example.test`, line: `BEA-LINE-${at}`, doc: `BEA-DOC-${at}` };
  const adaEmail = `ada-export-${at}@example.test`;
  const ada = await person("Ada Export", adaEmail, PASSWORD);
  const b = await person(bea.name, bea.email, "bea-export-password-1");
  const room = await ada.call("POST", "rooms", { name: "Export room", visibility: "private" });
  const { code } = await ada.call("POST", `rooms/${room.id}/invites`, {});
  await b.call("POST", `invites/${code}/accept`);
  await ada.call("POST", `rooms/${room.id}/messages`, { body: `ADA-LINE-${at}` });
  await b.call("POST", `rooms/${room.id}/messages`, { body: bea.line });
  const doc = await ada.call("POST", `rooms/${room.id}/docs`, { kind: "markdown", title: `ADA-DOC-${at}`, text: "Ada opens it." });
  const write = async (p, words) => {
    const now = await p.call("GET", `docs/${doc.id}`);
    await p.call("PUT", `docs/${doc.id}/text`, { text: `${now.text} ${words}`, baseVersion: now.version });
  };
  await write(b, bea.doc);
  await write(ada, "Ada writes last.");

  browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, userDataDir: tmp("chrome"), args: ["--no-first-run", "--disable-extensions"], defaultViewport: { width: 1280, height: 900 } });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const [name, value] = [ada.cookie().slice(0, ada.cookie().indexOf("=")), ada.cookie().slice(ada.cookie().indexOf("=") + 1)];
  await page.setCookie({ name, value, url: base, httpOnly: true });
  const downloads = tmp("downloads");
  const cdp = await browser.target().createCDPSession();
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  await gotoReady(page, `${base}/profile`);
  await page.waitForSelector('input[name="exportPassword"]');
  const press = () => page.$$eval(".acct-export button", (els) => els.at(-1).click());
  const said = (words) => until(`"${words}" on the page`, () => page.$eval(".acct-export", (e, w) => e.textContent.includes(w), words), 30_000);

  await page.type('input[name="exportPassword"]', "not-her-password");
  await press();
  await until("the refusal", () => page.$(".acct-export .form-error"), 30_000);
  need(readdirSync(downloads).length === 0, "a wrong password saved a file");
  const refusal = await page.$eval(".acct-export .form-error", (e) => e.textContent);

  await page.click('input[name="exportPassword"]', { clickCount: 3 });
  await page.type('input[name="exportPassword"]', PASSWORD);
  await press();
  await said("Your file is downloaded");
  const file = await until("the saved file", () => readdirSync(downloads).find((f) => /^commons-my-data-\d{4}-\d\d-\d\d\.json$/.test(f)), 30_000);
  const text = readFileSync(join(downloads, file), "utf8");
  const json = JSON.parse(text);
  need(json.complete === true, "the file has no complete: true");
  for (const w of [`ADA-LINE-${at}`, adaEmail]) need(text.includes(w), `the file is missing Ada's own ${w}`);
  for (const w of [bea.line, bea.doc, bea.name, bea.email, PASSWORD]) need(!text.includes(w), `THE FILE CARRIES ${w}`);
  const mine = json.sections.docs.items.find((d) => d.id === doc.id);
  need(mine?.textLeftOut === true, `the shared doc is not marked textLeftOut: ${JSON.stringify(mine)}`);
  need(!errors.length, `page errors: ${errors.join("; ")}`);
  console.log(`DATA EXPORT REAL PASS: ${file}, ${text.length} characters, ${Object.keys(json.sections).length} sections; Ada's line and email are in it; Bea's line, doc words, name and email are not, nor the password; the shared doc says textLeftOut; a wrong password said "${refusal.trim()}" and saved nothing`);
} catch (e) {
  failed = true;
  console.error("DATA EXPORT REAL FAIL:", e instanceof Error ? e.stack : e);
} finally {
  await browser?.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  api?.kill();
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
