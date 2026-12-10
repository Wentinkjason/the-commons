// What: browser check for SEES PICTURES (2026-12-10; the owner's decision 12/9 17:21-17:23) on YOUR AGENTS, in mock
// mode: each agent card's SEES PICTURES select has exactly Off / Downscaled / Full scale, reads Downscaled by default,
// and a change sticks; the card's PERMISSIONS view shows the same setting as a YOURS line under Pictures & files and
// follows a change made on the card; no sideways scroll at 390 px. Shots at 1440 and 390 px.
// Why: the contract asks for the setting seen in a browser at both widths. The API half is apps/api
// files/agent-view.test.ts; the web logic is pages/agent-permissions*.test.ts.
// How: like agents.mjs' mock half. It builds the app in mode mock into a temp folder, serves it with `vite preview` on a
// free ephemeral port (never a protected one), drives headless Chrome on a throwaway profile, and at the end stops only
// what it started and removes its temp folders.
// Run:   node apps/web/e2e/sees-pictures.mjs [--mockups]   (needs Chrome at CHROME_PATH)
// Output (a temp folder; with --mockups, docs/mockups): agents-sees-pictures-1440.png, agents-sees-pictures-390.png.
// Prints "SEES PICTURES PASS" or "SEES PICTURES FAIL: ...".
// Stale when: the card's labels change (SEES PICTURES, PERMISSIONS), the line's id (pictures.sees), the mock's agents.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { build, preview } from "vite";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const temps = [];
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-sees-${label}-`)); temps.push(d); return d; };
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : tmp("shots");
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const log = (...a) => console.log(`[sees-pictures ${new Date().toISOString().slice(11, 19)}]`, ...a);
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

let server;
let browser;
async function main() {
  const port = await freePort();
  const dist = tmp("dist");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  browser = await puppeteer.launch({
    executablePath: chromePath(), headless: true, userDataDir: tmp("chrome"),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: { width: 1440, height: 900 },
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  const base = `http://127.0.0.1:${port}`;
  await gotoReady(page, `${base}/agents`);
  // Every card's SEES PICTURES select, read (enabled) from the mock.
  await page.waitForFunction(() => {
    const cards = document.querySelectorAll("li.agent-card");
    const sees = [...document.querySelectorAll("li.agent-card .agent-sees-pictures select")];
    return cards.length >= 2 && sees.length === cards.length && sees.every((s) => !s.disabled);
  }, { timeout: T });
  const first = await page.$("li.agent-card");
  const opts = await first.$$eval(".agent-sees-pictures select option", (os) => os.map((o) => [o.value, o.textContent]));
  if (JSON.stringify(opts) !== JSON.stringify([["off", "Off"], ["downscaled", "Downscaled"], ["full", "Full scale"]])) throw new Error(`options: ${JSON.stringify(opts)}`);
  const label = await first.$eval(".agent-sees-pictures", (el) => el.closest("dd").previousElementSibling.textContent);
  if (label !== "SEES PICTURES") throw new Error(`label: ${label}`);
  if (await first.$eval(".agent-sees-pictures select", (s) => s.value) !== "downscaled") throw new Error("not downscaled by default");
  await first.$eval(".agent-sees-pictures select", (s) => s.scrollIntoView({ block: "center" }));
  await page.select("li.agent-card .agent-sees-pictures select", "full");
  await page.waitForFunction(() => document.querySelector("li.agent-card .agent-sees-pictures select")?.value === "full" && !document.querySelector("li.agent-card .agent-sees-pictures select").disabled, { timeout: T });
  log("card: Off / Downscaled / Full scale under SEES PICTURES, downscaled by default; Full scale sticks");
  // The PERMISSIONS view: the same setting as a YOURS line, now Full scale.
  const permsBtn = await first.$(".agent-perms button");
  await permsBtn.click();
  await page.waitForSelector('li.agent-card [data-perm="pictures.sees"] select:not([disabled])', { timeout: T });
  const line = await page.$eval('li.agent-card [data-perm="pictures.sees"]', (el) => ({
    state: el.dataset.state, tag: el.querySelector(".perm-tag")?.textContent, title: el.querySelector(".perm-title")?.textContent, value: el.querySelector("select").value,
  }));
  if (JSON.stringify(line) !== JSON.stringify({ state: "switch", tag: "YOURS", title: "Sees pictures", value: "full" })) throw new Error(`permissions line: ${JSON.stringify(line)}`);
  log("PERMISSIONS: Sees pictures is a YOURS line reading Full scale");
  for (const w of [1440, 390]) {
    await page.setViewport({ width: w, height: w === 390 ? 844 : 900 });
    await sleep(300);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (wide > 0) throw new Error(`sideways scroll at ${w}: ${wide} px`);
    const heights = await page.$$eval("li.agent-card .agent-sees-pictures select", (ss) => ss.filter((s) => s.getClientRects().length).map((s) => s.getBoundingClientRect().height));
    if (!heights.length || heights.some((h) => h < 31.5)) throw new Error(`SEES PICTURES selects under 32 px at ${w}: ${heights}`);
    // The card's setting with the PERMISSIONS line beside or below it: one shot of the card's settings and one of the group.
    await page.$eval("li.agent-card .agent-sees-pictures", (el) => el.scrollIntoView({ block: "start" }));
    await page.evaluate(() => window.scrollBy(0, -160));
    await sleep(200);
    await page.screenshot({ path: join(outDir, `agents-sees-pictures-${w}.png`) });
    const group = await page.$('li.agent-card [data-area="pictures"]');
    await group.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await sleep(200);
    await group.screenshot({ path: join(outDir, `agents-sees-pictures-perms-${w}.png`) });
  }
  if (errors.length) throw new Error(`browser errors:\n${errors.join("\n")}`);
  console.log(`SEES PICTURES PASS (shots in ${outDir})`);
}

main().catch((e) => {
  console.log(`SEES PICTURES FAIL: ${e?.stack ?? e}`);
  process.exitCode = 1;
}).finally(async () => {
  await browser?.close().catch(() => {});
  await server?.close?.().catch?.(() => {});
  await new Promise((r) => server?.httpServer?.close(() => r()) ?? r());
  for (const d of temps) if (d !== outDir) { try { rmSync(d, { recursive: true, force: true }); } catch { /* a locked profile file */ } }
});
