// What: browser check for WEBHOOK-SPEC W2, the WEBHOOK section on My agents (docs/WEBHOOK-SPEC.md 5.4 and section 8's
// "Browser"), against the REAL API and in mock mode, at 344, 390, 768, 1024 and 1440 px. Runs by hand, not in `npm test`
// (CI has no browser job).
// Real API (dev-server.ts with a throwaway WEBHOOK_SEAL_KEY, a fresh temp PGlite; one new person and agent per width,
// since the API allows 20 webhook changes an hour per person): http://, https://localhost/ and https://10.0.0.1/ are
// refused with the API's sentences under the field; saving https://example.com/commons-hook (real DNS only: no event
// fires and TEST is never pressed, so nothing is ever posted anywhere) opens the secret box; the secret has its shape,
// COPY SECRET puts it on the clipboard, it is in no storage, URL, title, command line or console message, ROTATE KEY
// waits while it is open (one box at a time), leaving asks; once the box closes it is gone from the page and GET
// /agents never carries it; ROTATE SECRET asks in 5.4's words and shows a new one; CLEAR asks ("Notices stop at once.")
// and the section is empty.
// Mock mode (the pretend sender in api/mock-webhooks.ts, driven through window.__commonsMockWebhooks): Ren's seeded
// RECENT and SHOW 20; TEST delivered and failed; an event to a receiver answering 500 gives the failing line; five
// more failures pause it, the card says so live (the bell's agent.webhook_paused re-reads the page) and the bell's line
// "Ren's webhook paused: 6 tries in a row failed" opens My agents; the receiver fixed, TEST resumes it; a 410 pauses at
// once with its own line; ROTATE SECRET's confirm and box; three quick events fold into one notice; Bench Bot (no key)
// gets a first address, its secret box, and the "Off: ... has no key" line; every control at least 32 px tall and the
// primary ones 44 on a phone, and nothing wider than the screen, with the secret box open and with it closed.
// How: like agents.mjs, it binds NO fixed port (free ephemeral ports, never a protected one), Chrome runs headless on
// throwaway profiles in temp folders, and at the end it stops only the processes it started, by pid.
// Run:   node apps/web/e2e/webhook.mjs [--mockups]    (needs Chrome at CHROME_PATH; builds the web app itself)
//        WEBHOOK_ONLY=mock | WEBHOOK_ONLY=real runs one half.
// Output (a temp folder; with --mockups, docs/mockups): webhook-secret-1440.png, webhook-secret-390.png (real API),
// webhook-failing-*.png, webhook-paused-*.png, webhook-bell-*.png (mock), at 1440 and 390. Prints "WEBHOOK PASS" or
// "WEBHOOK FAIL: ...".
// What makes it stale: the section's labels (selectors are button text, aria-labels and the classes in AgentWebhook.tsx),
// 5.4's wording (webhook-state.ts), W1's sentences (packages/shared WEBHOOK_SENTENCES), or the mock's pretend receiver.
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs"; // Chrome on any OS (CHROME_PATH first), as every check since M29
import { gotoReady, signedIn, loadScreenGone } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-webhook-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const SHOTS = new Set([390, 1440]);
const SECRET_SHAPE = /^whsec_[A-Za-z0-9+/]{43}=$/;
const ROTATE_ASK = "The old secret stops working at once. Your receiver refuses notices until it has the new one; the ones that fail meanwhile are tried again.";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[webhook ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-webhook-${label}-`)); temps.push(d); return d; };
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

async function launch(label) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
  });
  browsers.push(browser);
  return browser;
}

/** A page in its own browser context (its own cookies), with every console line and error kept. */
async function pageIn(browser, base, width) {
  const ctx = await browser.createBrowserContext();
  await ctx.overridePermissions(base, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
  const page = await ctx.newPage();
  await page.setViewport({ width, height: 900 });
  page.setDefaultTimeout(T);
  const errors = [];
  const consoleLines = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { consoleLines.push(m.text()); if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { ctx, page, errors, consoleLines };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

/** Put `text` in an input the way a person would: select what is there, delete it, type. */
async function setField(page, sel, text) {
  await page.$eval(sel, (el) => { el.focus(); el.select(); });
  await page.keyboard.press("Backspace");
  await page.type(sel, text);
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every control on My agents at least 32 px tall, the primary ones (not ghost) 44 at phone widths (agents.mjs's rule). */
async function bigEnough(page, what, width) {
  const tiny = await page.$$eval(".agents-page button, .agents-page a, .agents-page input, .agents-page select", (els, phone) => els
    .filter((e) => e.getClientRects().length && !e.closest(".agent-editor"))
    .map((e) => ({ t: (e.textContent || e.getAttribute("aria-label") || e.tagName).trim().slice(0, 30), h: e.getBoundingClientRect().height, primary: e.matches(".btn:not(.btn-ghost)") }))
    .filter((x) => x.h < (phone && x.primary ? 44 : 32) - 0.5), width <= 760);
  if (tiny.length) throw new Error(`${what}: controls too small at ${width}: ${JSON.stringify(tiny)}`);
}

/** Where a secret could leak on the page, besides the one box meant to show it. */
async function secretLeaks(page, secret) {
  return page.evaluate((s) => {
    const where = [];
    const scan = (name, store) => { for (let i = 0; i < store.length; i++) { const n = store.key(i); if (n.includes(s) || (store.getItem(n) ?? "").includes(s)) where.push(name); } };
    scan("localStorage", localStorage);
    scan("sessionStorage", sessionStorage);
    if (location.href.includes(s)) where.push("url");
    if (document.title.includes(s)) where.push("title");
    if (document.cookie.includes(s)) where.push("cookie");
    for (const el of document.querySelectorAll(".cmd-text")) if (el.textContent.includes(s)) where.push("command line");
    // In the page only as its box's input value: never as text anywhere.
    if (document.body.textContent.includes(s)) where.push("page text");
    return where;
  }, secret);
}

const card = (name) => `li.agent-card[aria-label="${name}"]`;
const stateOf = (page, name) => page.$eval(`${card(name)} .webhook-state`, (e) => e.textContent).catch(() => null);
async function stateIs(page, name, want, what) {
  await page.waitForFunction((sel, w) => {
    const t = document.querySelector(sel)?.textContent ?? "";
    return w.startsWith("/") ? new RegExp(w.slice(1, -1)).test(t) : t === w;
  }, { timeout: T }, `${card(name)} .webhook-state`, want instanceof RegExp ? String(want) : want)
    .catch(async () => { throw new Error(`${what}: ${name}'s state line is "${await stateOf(page, name)}", wanted ${want}`); });
}

async function readSecretBox(page, name) {
  await page.waitForSelector(`${card(name)} .secretbox input[aria-label="Webhook secret"]`);
  const secret = await page.$eval(`${card(name)} .secretbox input[aria-label="Webhook secret"]`, (e) => e.value);
  if (!SECRET_SHAPE.test(secret)) throw new Error("the secret box holds something that isn't a webhook secret");
  const box = await page.$eval(`${card(name)} .secretbox`, (e) => ({
    title: e.querySelector(".keybox-title")?.textContent ?? "",
    warn: e.querySelector(".keybox-warn")?.textContent ?? "",
    steps: e.querySelectorAll(".webhook-steps li").length,
    readOnly: e.querySelector('input[aria-label="Webhook secret"]')?.readOnly,
  }));
  if (!/shown once/.test(box.warn) || !/will not be shown again/.test(box.warn)) throw new Error(`secret box warning: ${box.warn}`);
  if (box.steps !== 7 || !box.readOnly) throw new Error(`secret box: ${JSON.stringify(box)}`);
  return { secret, ...box };
}

async function closeSecretBox(page, name, secret) {
  await clickText(page, `${card(name)} .secretbox button`, "I'VE SAVED IT · CLOSE");
  await page.waitForFunction(() => !document.querySelector(".secretbox"), { timeout: T });
  if (await page.evaluate((s) => document.documentElement.outerHTML.includes(s), secret)) throw new Error("the secret is still in the page after its box closed");
}

async function save(page, name, url) {
  await setField(page, `${card(name)} input.webhook-url`, url);
  await clickText(page, `${card(name)} .webhook-form button`, "SAVE");
}

/** A changed address saved: SAVE reads SAVE again (not "…") and is off, the field holding what the API kept. */
async function saved(page, name) {
  await page.waitForFunction((s) => { const b = document.querySelector(s); return b?.disabled === true && b.textContent === "SAVE"; }, { timeout: T }, `${card(name)} .webhook-form button`);
}

// ---------------------------------------------------------------- the real API

async function startReal() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir,
    // A throwaway sealing key: webhooks are on for this check only (W1: unset = off, 503).
    env: { ...process.env, PGLITE_DIR: tmp("pglite"), PORT: String(apiPort), WEBHOOK_SEAL_KEY: randomBytes(32).toString("hex") },
    stdio: ["ignore", "pipe", "pipe"],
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
      proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/mcp": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } },
    },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${webPort}`;
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${child.pid}, webhooks on with a throwaway key) + preview :${webPort} up`);
  return { base, apiOut: () => out };
}

async function signup(page, name, email) {
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "webhook-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

async function realAt(browser, base, width, stamp, apiOut) {
  const { ctx, page, errors, consoleLines } = await pageIn(browser, base, width);
  await gotoReady(page, `${base}/signup`);
  await signup(page, `Hook Owner ${width}`, `hook-${width}-${stamp}@example.test`);
  if (await page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  const agentName = `Juno ${width}`;
  // The agent, made through the API with this person's cookie (agents.mjs checks the create form itself).
  const made = await page.evaluate(async (n) => {
    const r = await fetch("/api/v1/agents", { method: "POST", headers: { "content-type": "application/json", "x-commons": "1" }, body: JSON.stringify({ name: n }) });
    const j = await r.json();
    return { status: r.status, id: j.agent?.id };
  }, agentName);
  if (made.status !== 201) throw new Error(`make an agent: ${made.status}`);
  await gotoReady(page, `${base}/agents`);
  await page.waitForSelector(`${card(agentName)} section.agent-webhook`);
  const sentences = await page.$eval(`${card(agentName)} section.agent-webhook`, (e) => e.textContent);
  if (!sentences.includes(`When someone mentions ${agentName}, assigns it a card, challenges it or it's its move, The Commons sends a short signed note to this address. Nothing from the room is in it: ${agentName} wakes and reads with its own key.`)
    || !sentences.includes(`Whoever runs this address sees when ${agentName} is called, never what was said.`)) throw new Error(`${width}: the section's two sentences: ${sentences.slice(0, 300)}`);
  if (await page.$(`${card(agentName)} .webhook-state`)) throw new Error(`${width}: a state line with no address`);

  // The API's own sentences under the field (the page doesn't pre-check: these are the API's answers).
  for (const [url, sentence] of [
    ["http://example.com/commons-hook", "Webhook addresses start with https://"],
    ["https://localhost/", "That host name needs a dot, like hooks.example.com"],
    ["https://10.0.0.1/", "Use a host name, not an IP address"],
  ]) {
    await save(page, agentName, url);
    await page.waitForFunction((sel, s) => document.querySelector(sel)?.textContent === s, { timeout: T }, `${card(agentName)} .webhook-form .field-error`, sentence)
      .catch(async () => { throw new Error(`${width}: ${url} -> "${await page.$eval(`${card(agentName)} .webhook-form`, (e) => e.textContent).catch(() => "")}", wanted "${sentence}"`); });
    const place = await page.$eval(`${card(agentName)} .webhook-form`, (f) => {
      const input = f.querySelector("input.webhook-url");
      const err = f.querySelector(".field-error");
      return { under: err.getBoundingClientRect().top >= input.getBoundingClientRect().bottom - 1, described: input.getAttribute("aria-describedby") === err.id, invalid: input.getAttribute("aria-invalid") };
    });
    if (!place.under || !place.described || place.invalid !== "true") throw new Error(`${width}: the error isn't under its field: ${JSON.stringify(place)}`);
  }
  await noSidewaysScroll(page, `${width}: a refused address`);

  // A first address: the secret box opens (real DNS; no event fires and TEST isn't pressed, so nothing is posted).
  await save(page, agentName, "https://example.com/commons-hook");
  const first = await readSecretBox(page, agentName);
  if (first.title !== `★ WEBHOOK SECRET · ${agentName.toUpperCase()}` || /old secret/.test(first.warn)) throw new Error(`${width}: first secret box: ${JSON.stringify(first)}`);
  await stateIs(page, agentName, "On · nothing sent yet", `${width}: after the first save`);
  const leaks = await secretLeaks(page, first.secret);
  if (leaks.length) throw new Error(`${width}: the secret is in ${leaks.join(", ")}`);
  // One box at a time: the key can't be rotated (nor an agent made) while the secret is on screen.
  const keyOff = await page.$eval(`${card(agentName)} .agent-actions`, (row) => {
    const b = [...row.querySelectorAll("button")].find((x) => x.textContent === "ROTATE KEY");
    return { disabled: b?.disabled, title: b?.title };
  });
  if (!keyOff.disabled || keyOff.title !== "Close the secret box first.") throw new Error(`${width}: ROTATE KEY with the secret box open: ${JSON.stringify(keyOff)}`);
  await noSidewaysScroll(page, `${width}: the secret box open`);
  await bigEnough(page, "the secret box open", width);
  if (SHOTS.has(width)) {
    const el = await page.$(card(agentName));
    await el.screenshot({ path: join(outDir, `webhook-secret-${width}.png`) });
  }
  // COPY SECRET puts it on the clipboard.
  await clickText(page, `${card(agentName)} .secretbox button`, "COPY SECRET");
  await page.waitForFunction((sel) => [...document.querySelectorAll(sel)].some((b) => b.textContent === "COPIED"), { timeout: T }, `${card(agentName)} .secretbox button`);
  if ((await page.evaluate(() => navigator.clipboard.readText())) !== first.secret) throw new Error(`${width}: the clipboard doesn't hold the secret after COPY SECRET`);
  // Leaving with the box open asks (in the secret's words); Cancel stays with the secret.
  let asked = "";
  page.once("dialog", (d) => { asked = d.message(); void d.dismiss(); });
  await clickText(page, "a", "◀ ROOMS");
  await sleep(300);
  if (!asked.includes("The secret box is still open") || new URL(page.url()).pathname !== "/agents") throw new Error(`${width}: leaving with the secret box open: asked "${asked}", at ${page.url()}`);
  if (!(await page.$(`${card(agentName)} .secretbox`))) throw new Error(`${width}: Cancel lost the secret box`);
  await closeSecretBox(page, agentName, first.secret);
  log(`${width}: http://, localhost and 10.0.0.1 refused under the field in the API's words; https://example.com/commons-hook saved: the secret box (shape, COPY SECRET, read-only, 7 steps), ROTATE KEY waits, leaving asks; closed, the secret is gone from the page`);

  // After a reload: the address and its line, never the secret (nor in GET /agents).
  await gotoReady(page, `${base}/agents`);
  await stateIs(page, agentName, "On · nothing sent yet", `${width}: after a reload`);
  const field = await page.$eval(`${card(agentName)} input.webhook-url`, (e) => e.value);
  if (field !== "https://example.com/commons-hook") throw new Error(`${width}: the field after a reload reads ${field}`);
  const listed = await page.evaluate(async () => (await fetch("/api/v1/agents")).text());
  if (listed.includes(first.secret) || listed.includes("whsec_")) throw new Error(`${width}: GET /agents carries a secret`);
  if (!listed.includes('"url":"https://example.com/commons-hook"')) throw new Error(`${width}: GET /agents has no webhook: ${listed.slice(0, 200)}`);
  if (await page.evaluate((s) => document.documentElement.outerHTML.includes(s), first.secret)) throw new Error(`${width}: the secret came back after a reload`);

  // ROTATE SECRET asks in 5.4's words, then shows a new one, once.
  await clickText(page, `${card(agentName)} .webhook-actions button`, "ROTATE SECRET");
  const ask = await page.$eval(`${card(agentName)} .agent-webhook .confirm p`, (e) => e.textContent);
  if (ask !== ROTATE_ASK) throw new Error(`${width}: ROTATE SECRET asks "${ask}"`);
  await clickText(page, `${card(agentName)} .agent-webhook .confirm button`, "ROTATE SECRET");
  const second = await readSecretBox(page, agentName);
  if (second.secret === first.secret) throw new Error(`${width}: ROTATE SECRET showed the same secret`);
  if (second.title !== `★ NEW WEBHOOK SECRET · ${agentName.toUpperCase()}` || !second.warn.includes("The old secret has already stopped working.")) throw new Error(`${width}: rotated box: ${JSON.stringify(second)}`);
  if ((await secretLeaks(page, second.secret)).length) throw new Error(`${width}: the rotated secret leaked`);
  await closeSecretBox(page, agentName, second.secret);

  // CLEAR asks, then the section is empty (and the API agrees).
  await clickText(page, `${card(agentName)} .webhook-actions button`, "CLEAR");
  const clearAsk = await page.$eval(`${card(agentName)} .agent-webhook .confirm p`, (e) => e.textContent);
  if (clearAsk !== "Notices stop at once.") throw new Error(`${width}: CLEAR asks "${clearAsk}"`);
  await clickText(page, `${card(agentName)} .agent-webhook .confirm button`, "CLEAR");
  await page.waitForFunction((sel) => {
    const s = document.querySelector(sel);
    return s && !s.querySelector(".webhook-state, .webhook-actions, .webhook-recent, .confirm") && s.querySelector("input.webhook-url")?.value === "";
  }, { timeout: T }, `${card(agentName)} section.agent-webhook`);
  const after = await page.evaluate(async (id) => (await (await fetch("/api/v1/agents")).json()).find((a) => a.id === id), made.id);
  if (after.webhook) throw new Error(`${width}: the API still has a webhook after CLEAR`);
  log(`${width}: after a reload the line and address, no secret (page or GET /agents); ROTATE SECRET asked in 5.4's words and showed a new one; CLEAR asked "Notices stop at once." and the section is empty`);

  for (const s of [first.secret, second.secret]) if (consoleLines.some((l) => l.includes(s))) throw new Error(`${width}: a secret in the console`);
  if (apiOut().includes(first.secret) || apiOut().includes(second.secret)) throw new Error(`${width}: a secret in the API's log`);
  // The three refused saves are 400s the browser logs as failed loads, and 401s are the signed-out session check and the
  // page's /mcp probe (agents.mjs allows them too); nothing else may have gone wrong.
  const errs = errors.filter((e) => !/status of (400 \(Bad Request\)|401 \(Unauthorized\))/.test(e));
  if (errs.length) throw new Error(`${width}: browser errors:\n${errs.join("\n")}`);
  await ctx.close();
}

async function realFlow({ base, apiOut }) {
  const browser = await launch("real");
  const stamp = Date.now();
  for (const w of WIDTHS) await realAt(browser, base, w, stamp, apiOut);
}

// ---------------------------------------------------------------- mock mode

/** The pretend sender's hands (api/mock-webhooks.ts through mock.ts). */
const mock = (page, fn, ...args) => page.evaluate((f, a) => window.__commonsMockWebhooks[f](...a), fn, args);

/** Re-read My agents the way the tab coming back does (visibilitychange), until `sel`'s text matches. */
async function rereadUntil(page, sel, want, what) {
  await page.waitForFunction((s, w) => {
    document.dispatchEvent(new Event("visibilitychange"));
    const t = document.querySelector(s)?.textContent ?? "";
    return w.startsWith("/") ? new RegExp(w.slice(1, -1)).test(t) : t === w;
  }, { timeout: T, polling: 400 }, sel, want instanceof RegExp ? String(want) : want)
    .catch(async () => { throw new Error(`${what}: "${await page.$eval(sel, (e) => e.textContent).catch(() => null)}", wanted ${want}`); });
}

async function cardsSettled(page) {
  await page.waitForFunction(() => {
    const cards = document.querySelectorAll("li.agent-card");
    const selects = [...document.querySelectorAll("li.agent-card .agent-games select")];
    return location.pathname === "/agents" && cards.length >= 2 && selects.length === cards.length && selects.every((s) => !s.disabled)
      && document.querySelector('li.agent-card[aria-label="Ren"] .webhook-notice');
  }, { timeout: T });
}

const REN = card("Ren");
const BENCH = card("Bench Bot");

async function mockAt(page, mbase, width) {
  await page.setViewport({ width, height: 900 });
  await gotoReady(page, `${mbase}/agents`); // a fresh mock (its state lives in the page)
  await cardsSettled(page);
  await stateIs(page, "Ren", "On · last delivered 12 minutes ago", `${width}: the seed`);

  // RECENT: five, SHOW 20 opens all eight, then back.
  const rows = () => page.$$eval(`${REN} .webhook-notice`, (els) => els.map((e) => e.textContent));
  if ((await rows()).length !== 5) throw new Error(`${width}: RECENT shows ${(await rows()).length}`);
  await clickText(page, `${REN} .webhook-more`, "SHOW 20");
  await page.waitForFunction((s) => document.querySelectorAll(s).length === 8, { timeout: T }, `${REN} .webhook-notice`);
  const all = await rows();
  if (!all[7].includes("TEST") || !all[1].includes("card assigned, card mention ×3") || !all.every((r) => r.includes("delivered"))) throw new Error(`${width}: RECENT: ${all.join(" | ")}`);
  await clickText(page, `${REN} .webhook-more`, "SHOW 5");
  await page.waitForFunction((s) => document.querySelectorAll(s).length === 5, { timeout: T }, `${REN} .webhook-notice`);

  // TEST delivered.
  await clickText(page, `${REN} .webhook-actions button`, "TEST");
  await page.waitForFunction((s) => /^Delivered in \d+ ms \(200\)$/.test(document.querySelector(s)?.textContent ?? ""), { timeout: T }, `${REN} .webhook-test`);
  // A receiver answering 500: a changed address (no secret box: Ren had one), and TEST fails.
  await save(page, "Ren", "https://down.example.com/ren");
  await saved(page, "Ren");
  if (await page.$(".secretbox")) throw new Error(`${width}: a changed address showed a secret box`);
  await clickText(page, `${REN} .webhook-actions button`, "TEST");
  await page.waitForFunction((s) => document.querySelector(s)?.textContent === "Failed: answered 500", { timeout: T }, `${REN} .webhook-test`)
    .catch(async () => { throw new Error(`${width}: TEST against a 500 says "${await page.$eval(`${REN} .webhook-test`, (e) => e.textContent).catch(() => null)}"`); });
  await stateIs(page, "Ren", "On · last delivered just now", `${width}: a failed TEST changes nothing`);

  // A mention: the notice fails, the card says Failing.
  await mock(page, "ring", "a_ren", "mention");
  await rereadUntil(page, `${REN} .webhook-state`, /^Failing since .+ · 1 of 6 tries · last: answered 500 · next try (any moment|in .+)$/, `${width}: failing`);
  if (SHOTS.has(width)) await (await page.$(REN)).screenshot({ path: join(outDir, `webhook-failing-${width}.png`) });
  // Five more: paused. The bell's agent.webhook_paused re-reads the page by itself (no nudge here).
  for (let i = 0; i < 5; i++) await mock(page, "runDue", "a_ren");
  await stateIs(page, "Ren", "Paused: 6 tries in a row failed over about 7 hours (last: answered 500). Fix the receiver, then press TEST to resume.", `${width}: paused live`);
  await page.waitForFunction((s) => document.querySelector(s)?.textContent?.includes("failed: answered 500"), { timeout: T }, `${REN} .webhook-notice`)
    .catch(async () => { throw new Error(`${width}: RECENT's newest after the pause: ${(await rows())[0]}`); });
  if (SHOTS.has(width)) await (await page.$(REN)).screenshot({ path: join(outDir, `webhook-paused-${width}.png`) });
  log(`${width}: seeded RECENT (5, SHOW 20 = 8); TEST delivered, then "Failed: answered 500"; a mention fails ("Failing since ... · 1 of 6 tries"), five more pause it and the card says so live`);

  // The bell: "Ren's webhook paused: 6 tries in a row failed" opens My agents (an in-app move: the mock keeps its state).
  await page.evaluate(() => { history.pushState({}, "", "/r/r_hand"); dispatchEvent(new PopStateEvent("popstate")); });
  await page.waitForSelector(".nbell-btn");
  await page.click(".nbell-btn");
  const line = await page.waitForFunction(() => [...document.querySelectorAll(".nbell-item")].find((b) => b.querySelector(".nbell-line")?.textContent === "Ren's webhook paused: 6 tries in a row failed"), { timeout: T })
    .catch(async () => { throw new Error(`${width}: the bell's lines: ${await page.$$eval(".nbell-line", (els) => els.map((e) => e.textContent).join(" | "))}`); });
  await noSidewaysScroll(page, `${width}: the bell open`);
  if (SHOTS.has(width)) await page.screenshot({ path: join(outDir, `webhook-bell-${width}.png`) });
  await line.asElement().click();
  await page.waitForFunction(() => location.pathname === "/agents", { timeout: T });
  await stateIs(page, "Ren", /^Paused: 6 tries in a row failed/, `${width}: My agents from the bell`);
  // The cards' GAMES settings and RECENT arrive just after them and move the buttons: settle before the next click.
  await cardsSettled(page);
  await sleep(200);
  log(`${width}: the bell reads "Ren's webhook paused: 6 tries in a row failed" and opens My agents`);

  // The receiver fixed: TEST resumes.
  await mock(page, "receiver", "down.example.com", 200);
  await clickText(page, `${REN} .webhook-actions button`, "TEST");
  await page.waitForFunction((s) => /^Delivered in \d+ ms \(200\)\. Resumed: notices are on again\.$/.test(document.querySelector(s)?.textContent ?? ""), { timeout: T }, `${REN} .webhook-test`);
  await stateIs(page, "Ren", "On · last delivered just now", `${width}: resumed`);
  // 410 Gone pauses at once, with its own line.
  await save(page, "Ren", "https://gone.example.com/ren");
  await saved(page, "Ren");
  await mock(page, "ring", "a_ren", "match.challenge");
  await stateIs(page, "Ren", "Paused: the address answered 410 Gone. Save a new address, or fix it and press TEST.", `${width}: 410`);
  log(`${width}: the receiver fixed, TEST says "Resumed" and the line is On; a 410 pauses at once ("Paused: the address answered 410 Gone ...")`);

  // ROTATE SECRET: 5.4's confirm, then a new secret once; the page with the box open fits and is big enough.
  await clickText(page, `${REN} .webhook-actions button`, "ROTATE SECRET");
  const ask = await page.$eval(`${REN} .agent-webhook .confirm p`, (e) => e.textContent);
  if (ask !== ROTATE_ASK) throw new Error(`${width}: ROTATE SECRET asks "${ask}"`);
  await clickText(page, `${REN} .agent-webhook .confirm button`, "ROTATE SECRET");
  const rotated = await readSecretBox(page, "Ren");
  if (rotated.title !== "★ NEW WEBHOOK SECRET · REN" || !rotated.warn.includes("The old secret has already stopped working.")) throw new Error(`${width}: rotated box: ${JSON.stringify(rotated)}`);
  await noSidewaysScroll(page, `${width}: mock, the secret box open`);
  await bigEnough(page, "mock, the secret box open", width);
  await closeSecretBox(page, "Ren", rotated.secret);

  // Three quick events fold into one notice.
  await save(page, "Ren", "https://hooks.example.com/ren");
  await saved(page, "Ren");
  await stateIs(page, "Ren", /^On · last delivered/, `${width}: a new address lifts the pause`);
  await mock(page, "ring", "a_ren", "mention");
  await mock(page, "ring", "a_ren", "card.assigned");
  await mock(page, "ring", "a_ren", "mention");
  await rereadUntil(page, `${REN} .webhook-notice`, /^.+mention, card assigned ×3delivered200\d+ ms$/, `${width}: three events folded`);
  log(`${width}: ROTATE SECRET asked in 5.4's words and showed a new one; three quick events went as one notice ("mention, card assigned ×3", delivered)`);

  // Bench Bot has no key: a first address opens its secret box, and the line says notices are off.
  await save(page, "Bench Bot", "https://hooks.example.com/bench");
  const bench = await readSecretBox(page, "Bench Bot");
  if (bench.title !== "★ WEBHOOK SECRET · BENCH BOT") throw new Error(`${width}: Bench Bot's box: ${bench.title}`);
  await closeSecretBox(page, "Bench Bot", bench.secret);
  await stateIs(page, "Bench Bot", "Off: Bench Bot has no key, so it couldn't read anyway. NEW KEY turns notices back on.", `${width}: no key`);
  await noSidewaysScroll(page, `${width}: mock, every section filled`);
  await bigEnough(page, "mock, every section filled", width);
  await clickText(page, `${BENCH} .webhook-actions button`, "CLEAR");
  await clickText(page, `${BENCH} .agent-webhook .confirm button`, "CLEAR");
  await page.waitForFunction((s) => !document.querySelector(s), { timeout: T }, `${BENCH} .webhook-state`);
  log(`${width}: Bench Bot (no key): its first address showed its secret box, then "Off: Bench Bot has no key ..."; CLEAR emptied it; no sideways scroll and every control big enough`);
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.mock: VITE_MOCK=1
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  const browser = await launch("mock");
  const { page, errors } = await pageIn(browser, mbase, 1440);
  for (const w of WIDTHS) await mockAt(page, mbase, w);
  if (errors.length) throw new Error(`mock browser errors:\n${errors.join("\n")}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  const only = process.env.WEBHOOK_ONLY;
  if (only !== "mock") await realFlow(await startReal());
  if (only !== "real") await mockFlow();
  const halves = [
    ...(only !== "mock" ? ["real API (400s under the field, the secret box once, ROTATE SECRET, CLEAR)"] : []),
    ...(only !== "real" ? ["mock mode (TEST, failing, paused, the bell, resumed, 410, rotate, folding, no key)"] : []),
  ];
  console.log(`WEBHOOK PASS${only ? ` (${only.toUpperCase()} ONLY)` : ""}: ${halves.join(" and ")} at ${WIDTHS.join(", ")} px; shots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("WEBHOOK FAIL:", e instanceof Error ? e.stack : e);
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
