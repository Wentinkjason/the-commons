// What: browser check for WEBHOOK-SPEC W2, the WEBHOOK section on My agents (docs/WEBHOOK-SPEC.md 5.4 and section 8's
// "Browser"), and K3 (2026-12-05; WAKE-WHERE-IT-LIVES 5.1, 5.3, 5.5; WEBHOOK-SPEC 11), the doorbell's three styles,
// against the REAL API and in mock mode, at 344, 390, 768, 1024 and 1440 px. Runs by hand, not in `npm test` (CI has no
// browser job).
// Real API: apps/api/src/testing/webhook-stub-server.ts, the real app with webhooks on under a throwaway sealing key, a
// fresh in-memory PGlite, and a sender that reaches ONLY the API's stub receiver (testing/hooks.ts: a fake resolver for
// hooks.test, api.anthropic.com and example.com, a dialer that maps them to the stub on loopback over real TLS). Nothing
// is ever posted to the real api.anthropic.com or anywhere off this machine; the stub's answers are queued through the
// server's control port. One new person and agent per width (the API allows 20 webhook changes an hour per person).
//   - Standard (W2): http://, https://localhost/ and https://10.0.0.1/ refused with the API's sentences under the field;
//     https://hooks.test/commons-hook saved opens the secret box (its shape, COPY SECRET, in no storage, URL, title,
//     command line, console line or API log line, ROTATE KEY waiting while it is open, leaving asking; gone once closed
//     and never in GET /agents); TEST delivered by the stub; ROTATE SECRET's confirm and new box; CLEAR.
//   - Claude routine (K3): the style's fields and hints; a bad fire URL and a bad token refused under their own fields
//     in the API's words; saved: no secret box, only the token's last 4 characters, the token in no input, page, storage,
//     URL, console line, GET /agents or API log line; an agent's own key gets 403 on the route and no webhook in
//     GET /agents/me; a mention fires the routine (the stub sees the four headers and a text with no room, words, agent
//     or token) and its 401 pauses it live ("Paused: The routine refused the token ..."; RECENT "paused: the token was
//     refused, paste a new one"); REPLACE with a new token lifts the pause; TEST shows the session link (claude.ai); a
//     TEST with no answer is "uncertain: no answer, so we didn't ring again"; the wake gap at 10 minutes and its cost
//     line, and 1 minute refused under the gap.
//   - URL + secret header (K3): the GROK BOT · OPENCLAW preset fills Authorization; Content-Type refused under the name;
//     saved: the routine becoming a signed address opens a new secret box; only the value's last 4 characters; TEST
//     delivered with the header and the signature at the stub; the value in no storage, URL, console or log; CLEAR.
// Mock mode (the pretend sender in api/mock-webhooks.ts, driven through window.__commonsMockWebhooks): W2's steps (Ren's
// seeded RECENT and SHOW 20, TEST delivered and failed, the failing line, the pause shown live, the bell's line opening
// My agents, TEST resuming, 410's line, ROTATE SECRET, three events folded into one notice, a keyless agent's "Off"
// line); then K3's: a refused token under its field, a refused token's pause live, REPLACE, TEST's session link, a silent
// routine's "uncertain", THE PROMPT TO PASTE (the Claude routine's words with no description until it is ticked in,
// then quoted as data (review card #9), Grok's without the payload line, COPY), the
// MAKE preset's header address and its secret box, a header made unsendable ("bad header") and mended, a 2-minute gap's
// cost line; the token in no storage, URL or console; every control at least 32 px tall and the primary ones 44 on a
// phone, and nothing wider than the screen.
// The Grok walk (2026-12-06): the header step pastes the key alone (trimmed; the stub gets "Bearer <key>"), checks the
// Grok hint, SHOW/HIDE, a quoted address landing clean and the agent-named heading, then switches to the Stripe-style
// signature (Commons-Signature verified with the whole whsec_ string); the mock half ends with the stale-tab bar.
// How: like agents.mjs, it binds NO fixed port (free ephemeral ports, never a protected one), Chrome runs headless on
// throwaway profiles in temp folders, and at the end it stops only the processes it started, by pid.
// Run:   node apps/web/e2e/webhook.mjs [--mockups]    (needs Chrome at CHROME_PATH; builds the web app itself)
//        WEBHOOK_ONLY=mock | WEBHOOK_ONLY=real runs one half.
// Output (a temp folder; with --mockups, docs/mockups): W2's webhook-secret-{1440,390}.png (real API),
// webhook-failing-*.png, webhook-paused-*.png, webhook-bell-*.png (mock); K3's webhook-styles-routine-*.png and
// webhook-styles-header-*.png (real API), webhook-styles-fields-*.png and webhook-styles-prompt-*.png (mock), at 1440
// and 390. Prints "WEBHOOK PASS" or "WEBHOOK FAIL: ...".
// What makes it stale: the section's labels (selectors are button text, aria-labels and the classes in AgentWebhook.tsx),
// 5.4's wording (webhook-state.ts), W1's and K1's sentences (packages/shared WEBHOOK_SENTENCES), the mock's pretend
// receiver and routine, or the stub server's control port.
import { spawn, execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { chromePath } from "./lib/chrome.mjs"; // Chrome on any OS (CHROME_PATH first), as every check since M29
import { gotoReady, signedIn, loadScreenGone } from "./lib/load-screen.mjs";
import { clickSpine } from "./lib/me-menu.mjs"; // card #34: the shell's links round YOUR AGENTS
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-webhook-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8831, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const SHOTS = new Set([390, 1440]);
const SECRET_SHAPE = /^whsec_[A-Za-z0-9+/]{43}=$/;
const ROTATE_ASK = "The old secret stops working at once. Your receiver refuses notices until it has the new one; the ones that fail meanwhile are tried again.";
// K1's sentences (packages/shared WEBHOOK_SENTENCES), as the page must show them.
const S = {
  routineUrl: "A Claude routine's address looks like https://api.anthropic.com/v1/claude_code/routines/trig_.../fire",
  token: "A Claude routine's token starts sk-ant-oat01- and is one line of at most 1000 characters",
  gap: "The wake gap is a whole number of seconds from 120 to 3600",
  headerReserved: "The Commons writes that header itself; name another",
  tokenRefused: "The routine refused the token: generate a new one in claude.ai/code/routines and paste it here",
};
const PAUSED_TOKEN = `Paused: ${S.tokenRefused}.`;
const UNCERTAIN = "uncertain: no answer, so we didn't ring again";
const TOKEN_REFUSED_ROW = "paused: the token was refused, paste a new one";
const TEST_UNCERTAIN = "Uncertain: no answer, so we didn't ring again. A session may have started in your Claude account.";
const TEST_SESSION = /^Delivered in \d+ ms \(200\)\. A session started in your Claude account\. OPEN THE SESSION ↗$/;

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[webhook ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-webhook-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (n) => randomBytes(n).toString("base64url").replace(/[-_]/g, "x");
/** Digits only: the pretend routine refuses a token with "bad" in it, so a random part must never spell it. */
const digits = (n) => [...randomBytes(n)].map((b) => b % 10).join("");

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

/** A number field (select() isn't offered on one everywhere): focus it, select all with the keyboard, type. */
async function setNumber(page, sel, text) {
  await page.$eval(sel, (el) => el.focus());
  await page.keyboard.down("Control");
  await page.keyboard.press("a");
  await page.keyboard.up("Control");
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

/**
 * K3: where a routine's token or a header's value could be left after SAVE: anywhere at all on the page (no box ever
 * shows one back: not even an input's value), storage, the address, the title, a cookie, the history's state.
 */
async function tokenLeaks(page, value) {
  return page.evaluate((s) => {
    const where = [];
    const scan = (name, store) => { for (let i = 0; i < store.length; i++) { const n = store.key(i); if (n.includes(s) || (store.getItem(n) ?? "").includes(s)) where.push(name); } };
    scan("localStorage", localStorage);
    scan("sessionStorage", sessionStorage);
    if (location.href.includes(s)) where.push("url");
    if (document.title.includes(s)) where.push("title");
    if (document.cookie.includes(s)) where.push("cookie");
    if (JSON.stringify(history.state ?? null).includes(s)) where.push("history");
    if (document.documentElement.outerHTML.includes(s)) where.push("page html");
    for (const i of document.querySelectorAll("input, textarea")) if (i.value.includes(s)) where.push(`a field (${i.type})`);
    return where;
  }, value);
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

const urlField = (name) => `${card(name)} .webhook-field-url input`;
const tokenField = (name) => `${card(name)} .webhook-field-token input[type="password"]`;
const valueField = (name) => `${card(name)} .webhook-field-headerValue input[type="password"]`;
const nameField = (name) => `${card(name)} .webhook-field-headerName input`;
const gapField = (name) => `${card(name)} .webhook-field-gap input`;

async function save(page, name, url) {
  await setField(page, urlField(name), url);
  await clickSave(page, name);
}
const clickSave = (page, name) => clickText(page, `${card(name)} .webhook-save-row button`, "SAVE");

/** A changed address saved: SAVE reads SAVE again (not "…") and is off, the field holding what the API kept. */
async function saved(page, name) {
  await page.waitForFunction((s) => { const b = document.querySelector(s); return b?.disabled === true && b.textContent === "SAVE"; }, { timeout: T }, `${card(name)} .webhook-save-row button`);
}

/** K3: pick a style chip on the agent's card. */
async function pickStyle(page, name, label) {
  await clickText(page, `${card(name)} .webhook-style .guide-chip span`, label);
  await page.waitForFunction((sel, l) => document.querySelector(sel)?.nextElementSibling?.textContent === l, { timeout: T }, `${card(name)} .webhook-style input:checked`, label);
}

/** K3: the API's sentence under one field (its own class), and the field pointing at it. */
async function refusedUnder(page, name, field, sentence, what) {
  const sel = `${card(name)} .webhook-field-${field} .webhook-err-${field}`;
  await page.waitForFunction((s, t) => document.querySelector(s)?.textContent === t, { timeout: T }, sel, sentence)
    .catch(async () => { throw new Error(`${what}: under ${field}: "${await page.$eval(`${card(name)} .webhook-form`, (e) => [...e.querySelectorAll(".field-error")].map((x) => x.className + ": " + x.textContent).join(" | ")).catch(() => "")}", wanted "${sentence}"`); });
  const ok = await page.$eval(`${card(name)} .webhook-field-${field}`, (f) => {
    const input = f.querySelector("input");
    const err = f.querySelector(".field-error");
    return { under: err.getBoundingClientRect().top >= input.getBoundingClientRect().bottom - 1, described: (input.getAttribute("aria-describedby") ?? "").split(" ").includes(err.id), invalid: input.getAttribute("aria-invalid") };
  });
  if (!ok.under || !ok.described || ok.invalid !== "true") throw new Error(`${what}: the ${field} error isn't under its field: ${JSON.stringify(ok)}`);
}

const recentRows = (page, name) => page.$$eval(`${card(name)} .webhook-notice`, (els) => els.map((e) => e.textContent));

/** RECENT's newest row includes `text` (the list re-reads after each action and each change of the card's webhook). */
async function newestRowHas(page, name, text, what) {
  await page.waitForFunction((sel, t) => document.querySelector(sel)?.textContent?.includes(t), { timeout: T }, `${card(name)} .webhook-notice`, text)
    .catch(async () => { throw new Error(`${what}: RECENT's newest row is "${(await recentRows(page, name))[0]}", wanted "${text}"`); });
}

// ---------------------------------------------------------------- the real API, with the stub receiver

async function startReal() {
  const apiPort = await freePort();
  const webPort = await freePort();
  // K3: the API's own test seams (src/testing/webhook-stub-server.ts): webhooks on with a throwaway key, a fresh in-memory
  // database, and a sender that reaches only the stub receiver. Never the real api.anthropic.com.
  const child = spawn(process.execPath, ["--import", "tsx", "src/testing/webhook-stub-server.ts"], {
    cwd: apiDir, env: { ...process.env, PORT: String(apiPort) }, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let control;
  const ready = new Promise((resolve, reject) => {
    const onData = (d) => {
      out += d;
      const m = /STUB-SERVER (\{[^\n]*\})/.exec(out);
      if (m && !control) { control = `http://127.0.0.1:${JSON.parse(m[1]).control}`; resolve(); }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (d) => { out += d; });
    child.on("exit", (code) => { if (!control) reject(new Error(`the stub server exited ${code}\n${out.slice(-2000)}`)); });
  });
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
  await ready;
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`stub-backed api :${apiPort} (pid ${child.pid}, webhooks on with a throwaway key, control ${control}) + preview :${webPort} up`);
  const stub = {
    answer: async (key, answer) => {
      const r = await fetch(`${control}/answer`, { method: "POST", body: JSON.stringify({ key, answer }) });
      if (!r.ok) throw new Error(`stub answer: ${r.status}`);
    },
    received: async () => (await fetch(`${control}/received`)).json(),
  };
  return { base, api: `http://127.0.0.1:${apiPort}`, apiOut: () => out, stub };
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

async function realAt(browser, real, width, stamp) {
  const { base, apiOut, stub } = real;
  const { ctx, page, errors, consoleLines } = await pageIn(browser, base, width);
  await gotoReady(page, `${base}/signup`);
  await signup(page, `Hook Owner ${width}`, `hook-${width}-${stamp}@example.test`);
  if (await page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  const agentName = `Juno ${width}`;
  // The agent, made through the API with this person's cookie (agents.mjs checks the create form itself).
  const made = await page.evaluate(async (n) => {
    const r = await fetch("/api/v1/agents", { method: "POST", headers: { "content-type": "application/json", "x-commons": "1" }, body: JSON.stringify({ name: n }) });
    const j = await r.json();
    return { status: r.status, id: j.agent?.id, key: j.key };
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
    await refusedUnder(page, agentName, "url", sentence, `${width}: ${url}`);
  }
  await noSidewaysScroll(page, `${width}: a refused address`);

  // A first address: the secret box opens (the stub's fake DNS; no event fires yet).
  await save(page, agentName, "https://hooks.test/commons-hook");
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
  await clickSpine(page, "a.spine-mark"); // card #34: the shell's HOME asks the same question
  await sleep(300);
  if (!asked.includes("The secret box is still open") || new URL(page.url()).pathname !== "/agents") throw new Error(`${width}: leaving with the secret box open: asked "${asked}", at ${page.url()}`);
  if (!(await page.$(`${card(agentName)} .secretbox`))) throw new Error(`${width}: Cancel lost the secret box`);
  // On a phone the spine's HOME was in the ☰ drawer, which stays open after Cancel: Escape closes it.
  if (await page.$(".app.drawer-rooms")) {
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".app.drawer-rooms"), { timeout: T });
    await sleep(400); // the drawer slides away before the box's button is clicked
  }
  await closeSecretBox(page, agentName, first.secret);
  log(`${width}: http://, localhost and 10.0.0.1 refused under the field in the API's words; https://hooks.test/commons-hook saved: the secret box (shape, COPY SECRET, read-only, 7 steps), ROTATE KEY waits, leaving asks; closed, the secret is gone from the page`);

  // After a reload: the address and its line, never the secret (nor in GET /agents).
  await gotoReady(page, `${base}/agents`);
  await stateIs(page, agentName, "On · nothing sent yet", `${width}: after a reload`);
  const field = await page.$eval(urlField(agentName), (e) => e.value);
  if (field !== "https://hooks.test/commons-hook") throw new Error(`${width}: the field after a reload reads ${field}`);
  const listed = await page.evaluate(async () => (await fetch("/api/v1/agents")).text());
  if (listed.includes(first.secret) || listed.includes("whsec_")) throw new Error(`${width}: GET /agents carries a secret`);
  if (!listed.includes('"url":"https://hooks.test/commons-hook"')) throw new Error(`${width}: GET /agents has no webhook: ${listed.slice(0, 200)}`);
  if (await page.evaluate((s) => document.documentElement.outerHTML.includes(s), first.secret)) throw new Error(`${width}: the secret came back after a reload`);
  // K3: TEST on a standard address, delivered by the stub (signed, no owner header).
  const before = (await stub.received()).length;
  await clickText(page, `${card(agentName)} .webhook-actions button`, "TEST");
  await page.waitForFunction((s) => /^Delivered in \d+ ms \(200\)$/.test(document.querySelector(s)?.textContent ?? ""), { timeout: T }, `${card(agentName)} .webhook-test`);
  const ping = (await stub.received()).slice(before).find((r) => r.url === "/commons-hook");
  if (!ping?.headers["webhook-signature"] || ping.headers.authorization) throw new Error(`${width}: the standard TEST at the stub: ${JSON.stringify(ping?.headers)}`);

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
    return s && !s.querySelector(".webhook-state, .webhook-actions, .webhook-recent, .confirm") && s.querySelector(".webhook-field-url input")?.value === "";
  }, { timeout: T }, `${card(agentName)} section.agent-webhook`);
  const after = await page.evaluate(async (id) => (await (await fetch("/api/v1/agents")).json()).find((a) => a.id === id), made.id);
  if (after.webhook) throw new Error(`${width}: the API still has a webhook after CLEAR`);
  log(`${width}: after a reload the line and address, no secret (page or GET /agents); TEST delivered (signed) at the stub; ROTATE SECRET asked in 5.4's words and showed a new one; CLEAR asked "Notices stop at once." and the section is empty`);

  const routine = await realRoutine(page, real, width, agentName, made);
  const header = await realHeader(page, real, width, agentName);

  for (const s of [first.secret, second.secret, header.secret]) if (consoleLines.some((l) => l.includes(s))) throw new Error(`${width}: a secret in the console`);
  if (apiOut().includes(first.secret) || apiOut().includes(second.secret) || apiOut().includes(header.secret)) throw new Error(`${width}: a secret in the API's log`);
  // K3: the routine's tokens and the header's value: never in a console line, nor any line the API wrote (logged at debug).
  for (const v of [...routine.tokens, header.value]) {
    if (consoleLines.some((l) => l.includes(v))) throw new Error(`${width}: a token or header value in the console`);
    if (apiOut().includes(v)) throw new Error(`${width}: a token or header value in the API's log`);
  }
  // The refused saves are 400s the browser logs as failed loads, and 401s are the signed-out session check and the page's
  // /mcp probe (agents.mjs allows them too); nothing else may have gone wrong.
  const errs = errors.filter((e) => !/status of (400 \(Bad Request\)|401 \(Unauthorized\))/.test(e));
  if (errs.length) throw new Error(`${width}: browser errors:\n${errs.join("\n")}`);
  await ctx.close();
}

/** K3: a person's mention of the agent in a new room of theirs (a real event the sender rings for). */
async function mentionReal(page, agentId, words) {
  const r = await page.evaluate(async (id, text) => {
    const h = { "content-type": "application/json", "x-commons": "1" };
    const roomRes = await fetch("/api/v1/rooms", { method: "POST", headers: h, body: JSON.stringify({ name: `doorbell ${Date.now() % 100000}`, visibility: "private" }) });
    const room = await roomRes.json();
    const add = await fetch(`/api/v1/rooms/${room.id}/agents`, { method: "POST", headers: h, body: JSON.stringify({ agentId: id }) });
    const msg = await fetch(`/api/v1/rooms/${room.id}/messages`, { method: "POST", headers: h, body: JSON.stringify({ body: text, mentions: [{ type: "agent", id }] }) });
    return { room: roomRes.status, roomId: room.id, roomName: room.name, add: add.status, addBody: add.ok ? "" : await add.text(), msg: msg.status, msgBody: msg.ok ? "" : await msg.text() };
  }, agentId, words);
  if (r.room !== 201 || r.add !== 201 || r.msg !== 201) throw new Error(`a mention in a room: ${JSON.stringify(r)}`);
  return r;
}

async function realRoutine(page, real, width, agentName, made) {
  const { api, stub } = real;
  const trig = `trig_e2e${width}${rand(6)}`;
  const fire = `https://api.anthropic.com/v1/claude_code/routines/${trig}/fire`;
  const path = `/v1/claude_code/routines/${trig}/fire`;
  const token1 = `sk-ant-oat01-${rand(30)}AbC1`;
  const token2 = `sk-ant-oat01-${rand(30)}XyZ2`;

  // The style: its fields and hints, before anything is saved.
  await pickStyle(page, agentName, "Claude routine");
  const form = await page.$eval(`${card(agentName)} .webhook-form`, (f) => ({
    text: f.textContent, token: f.querySelector('.webhook-field-token input')?.type, gap: f.querySelector(".webhook-field-gap input")?.value,
  }));
  for (const w of ["FIRE URL", "From the routine's API trigger in claude.ai/code/routines", "TOKEN", "it starts sk-ant-oat01-", "only its last 4 characters show here", "RING AT MOST EVERY", "How often it may ring: 2 to 60 minutes.", `Each ring starts a Claude session on your own plan and uses your Claude usage. At most one every 5 minutes, and never while ${agentName} is already in a room.`]) {
    if (!form.text.includes(w)) throw new Error(`${width}: the routine's form lacks "${w}"`);
  }
  if (form.token !== "password" || form.gap !== "5") throw new Error(`${width}: the routine's fields: ${JSON.stringify(form)}`);

  // Refusals, each under its own field in the API's words.
  await setField(page, urlField(agentName), "https://api.anthropic.com/v1/claude_code/routines/abc/fire");
  await setField(page, tokenField(agentName), token1);
  await clickSave(page, agentName);
  await refusedUnder(page, agentName, "url", S.routineUrl, `${width}: a routine URL without trig_`);
  await setField(page, urlField(agentName), fire);
  await setField(page, tokenField(agentName), "sk-ant-oat01-");
  await clickSave(page, agentName);
  await refusedUnder(page, agentName, "token", S.token, `${width}: a bare token prefix`);
  if (await page.$(`${card(agentName)} .webhook-err-url`)) throw new Error(`${width}: the URL's refusal stayed after the token's`);

  // Saved: no secret box (a routine is never signed); only the token's last 4 characters.
  await setField(page, tokenField(agentName), token1);
  await clickSave(page, agentName);
  await saved(page, agentName);
  await stateIs(page, agentName, "On · nothing sent yet", `${width}: the routine saved`);
  if (await page.$(".secretbox")) throw new Error(`${width}: a routine opened a secret box`);
  if (await page.$(tokenField(agentName))) throw new Error(`${width}: the token field is still open after SAVE`);
  const savedLine = await page.$eval(`${card(agentName)} .webhook-saved-line`, (e) => e.textContent);
  if (savedLine !== `Token saved and sealed, ending in ${token1.slice(-4)}.`) throw new Error(`${width}: the saved line reads "${savedLine}"`);
  let where = await tokenLeaks(page, token1);
  if (where.length) throw new Error(`${width}: the token after SAVE is in ${where.join(", ")}`);
  if ((await page.$$(`${card(agentName)} .webhook-actions button`)).length !== 2) throw new Error(`${width}: a routine's actions should be TEST and CLEAR only (no secret to rotate)`);
  const listed = await page.evaluate(async () => (await fetch("/api/v1/agents")).text());
  const mine = JSON.parse(listed).find((a) => a.id === made.id)?.webhook;
  if (listed.includes(token1) || mine?.style !== "claude_routine" || mine.tokenHint !== token1.slice(-4) || mine.gapSec !== 300 || mine.url !== fire) throw new Error(`${width}: GET /agents after the routine: ${JSON.stringify(mine)}`);
  log(`${width}: Claude routine: its fields and hints; a URL without trig_ and a bare prefix refused under their fields; saved with no secret box, only "ending in ${token1.slice(-4)}" shown, the token in no field, page, storage, URL or GET /agents`);

  // A mention fires the routine; the stub refuses the token (401): the card pauses live, RECENT says so.
  const from = (await stub.received()).length;
  await stub.answer(path, { status: 401, headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid token" } }) });
  const words = `the door code is ${rand(4)}, ${agentName}`;
  const room = await mentionReal(page, made.id, words);
  await stateIs(page, agentName, PAUSED_TOKEN, `${width}: the token refused`);
  await newestRowHas(page, agentName, TOKEN_REFUSED_ROW, `${width}: RECENT after the 401`);
  const fires = (await stub.received()).slice(from).filter((r) => r.url === path);
  if (fires.length !== 1) throw new Error(`${width}: the mention fired ${fires.length} times`);
  const h = fires[0].headers;
  if (h.authorization !== `Bearer ${token1}` || h["anthropic-version"] !== "2023-06-01" || h["anthropic-beta"] !== "experimental-cc-routine-2026-04-01" || h["content-type"] !== "application/json" || h["webhook-signature"]) {
    throw new Error(`${width}: the fire's headers: ${JSON.stringify({ ...h, authorization: h.authorization === `Bearer ${token1}` ? "Bearer <the token>" : "WRONG" })}`);
  }
  const text = JSON.parse(fires[0].body).text;
  if (Object.keys(JSON.parse(fires[0].body)).join() !== "text" || !/^The Commons: /.test(text)) throw new Error(`${width}: the fire's body: ${fires[0].body}`);
  for (const bad of [room.roomName, room.roomId, words, made.id, token1, agentName].filter(Boolean)) if (text.includes(bad)) throw new Error(`${width}: the fire's text carries "${bad}": ${text}`);
  log(`${width}: a mention fired the routine once (Bearer <token>, the version, the beta, JSON; text "${text}" with no room, words, agent or token); its 401 paused the card live ("${PAUSED_TOKEN.slice(0, 40)}..."), RECENT "${TOKEN_REFUSED_ROW}"`);

  // REPLACE: an empty field (never the old token); a new token lifts the pause.
  await clickText(page, `${card(agentName)} .webhook-saved-row button`, "REPLACE");
  await page.waitForSelector(tokenField(agentName));
  if ((await page.$eval(tokenField(agentName), (e) => e.value)) !== "") throw new Error(`${width}: REPLACE opened a field that isn't empty`);
  await page.type(tokenField(agentName), token2);
  await clickSave(page, agentName);
  await saved(page, agentName);
  await stateIs(page, agentName, "On · nothing sent yet", `${width}: a new token lifts the pause`);
  if ((await page.$eval(`${card(agentName)} .webhook-saved-line`, (e) => e.textContent)) !== `Token saved and sealed, ending in ${token2.slice(-4)}.`) throw new Error(`${width}: the saved line after REPLACE`);

  // TEST: a session starts (the stub's 200 with a claude.ai link): the link inline and in RECENT, the owner's to open.
  const session = `https://claude.ai/code/session_e2e${width}${rand(8)}`;
  await stub.answer(path, { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "routine_fire", claude_code_session_id: "session_e2e", claude_code_session_url: session }) });
  await clickText(page, `${card(agentName)} .webhook-actions button`, "TEST");
  await page.waitForFunction((s, re) => new RegExp(re).test(document.querySelector(s)?.textContent ?? ""), { timeout: T }, `${card(agentName)} .webhook-test`, TEST_SESSION.source)
    .catch(async () => { throw new Error(`${width}: TEST on the routine says "${await page.$eval(`${card(agentName)} .webhook-test`, (e) => e.textContent).catch(() => null)}"`); });
  const link = await page.$eval(`${card(agentName)} .webhook-test a.wn-session`, (a) => ({ href: a.getAttribute("href"), target: a.target, rel: a.rel }));
  if (link.href !== session || link.target !== "_blank" || link.rel !== "noopener noreferrer") throw new Error(`${width}: TEST's session link: ${JSON.stringify(link)}`);
  await page.waitForFunction((sel, s) => document.querySelector(sel)?.getAttribute("href") === s, { timeout: T }, `${card(agentName)} .webhook-notice a.wn-session`, session);

  // TEST with no answer (the stub cuts the connection once the fire arrived): uncertain, never rung again.
  await stub.answer(path, "cut");
  await clickText(page, `${card(agentName)} .webhook-actions button`, "TEST");
  await page.waitForFunction((s, t) => document.querySelector(s)?.textContent === t, { timeout: T }, `${card(agentName)} .webhook-test`, TEST_UNCERTAIN)
    .catch(async () => { throw new Error(`${width}: TEST with no answer says "${await page.$eval(`${card(agentName)} .webhook-test`, (e) => e.textContent).catch(() => null)}"`); });
  await newestRowHas(page, agentName, UNCERTAIN, `${width}: RECENT after no answer`);
  const tests = (await stub.received()).slice(from).filter((r) => r.url === path).slice(1);
  if (tests.length !== 2 || tests.some((r) => r.headers.authorization !== `Bearer ${token2}`)) throw new Error(`${width}: the TEST fires: ${tests.length}, each with the new token: ${tests.every((r) => r.headers.authorization === `Bearer ${token2}`)}`);
  log(`${width}: REPLACE opened an empty field and a new token lifted the pause; TEST showed "A session started" with its claude.ai link (new tab, no referrer) inline and in RECENT; a TEST with no answer: "${UNCERTAIN}"`);

  // The wake gap: 10 minutes saved with its cost line; 1 minute refused under the field.
  await setNumber(page, gapField(agentName), "10");
  await clickSave(page, agentName);
  await saved(page, agentName);
  await page.waitForFunction((s) => document.querySelector(s)?.textContent?.includes("At most one every 10 minutes"), { timeout: T }, `${card(agentName)} .webhook-cost`);
  const gapNow = await page.evaluate(async (id) => (await (await fetch("/api/v1/agents")).json()).find((a) => a.id === id)?.webhook?.gapSec, made.id);
  if (gapNow !== 600) throw new Error(`${width}: the gap after SAVE is ${gapNow}`);
  await setNumber(page, gapField(agentName), "1");
  await clickSave(page, agentName);
  await refusedUnder(page, agentName, "gap", S.gap, `${width}: a 1-minute gap`);
  await setNumber(page, gapField(agentName), "10");
  await noSidewaysScroll(page, `${width}: the routine`);
  await bigEnough(page, "the routine", width);
  for (const t of [token1, token2]) {
    where = await tokenLeaks(page, t);
    if (where.length) throw new Error(`${width}: a token is in ${where.join(", ")}`);
  }
  if (SHOTS.has(width)) await (await page.$(card(agentName))).screenshot({ path: join(outDir, `webhook-styles-routine-${width}.png`) });
  log(`${width}: the gap at 10 minutes ("At most one every 10 minutes"; GET /agents 600 s); 1 minute refused under the gap in the API's words; neither token anywhere on the page or in storage`);

  // An agent can't reach any of it: its own key gets 403 on the routes, and no webhook in its own view. (Last: a key's
  // use holds the routine's ring for 3 minutes, the awake rule, so this comes after the mention's fire.)
  const asAgent = (method, p, body) => fetch(`${api}/api/v1${p}`, { method, headers: { authorization: `Bearer ${made.key}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const put = await asAgent("PUT", `/agents/${made.id}/webhook`, { url: "https://hooks.test/stolen" });
  const putText = await put.text();
  if (put.status !== 403 || !putText.includes("Agents can't use this route")) throw new Error(`${width}: an agent's own key on PUT webhook: ${put.status} ${putText}`);
  for (const [m, p] of [["GET", `/agents/${made.id}/webhook/notices`], ["POST", `/agents/${made.id}/webhook/test`], ["DELETE", `/agents/${made.id}/webhook`]]) {
    const r = await asAgent(m, p);
    if (r.status !== 403) throw new Error(`${width}: an agent's own key on ${m} ${p}: ${r.status}`);
  }
  const self = await (await asAgent("GET", "/agents/me")).text();
  if (/webhook|tokenHint|api\.anthropic\.com/i.test(self) || [token1, token2].some((t) => self.includes(t))) throw new Error(`${width}: GET /agents/me as the agent mentions the webhook: ${self.slice(0, 300)}`);
  log(`${width}: the agent's own key: 403 on PUT, the notices, TEST and DELETE; GET /agents/me names no webhook, routine or token`);
  return { tokens: [token1, token2] };
}

async function realHeader(page, real, width, agentName) {
  const { stub } = real;
  // Grok walk fix 1 (2026-12-06): the box takes the routine's key ALONE; the site puts "Bearer " in front.
  const value = `grok-${rand(24)}Q7w9`;
  const url = `https://hooks.test/grok-${width}`;
  await pickStyle(page, agentName, "URL + secret header");
  await clickText(page, `${card(agentName)} .webhook-presets button`, "GROK BOT · OPENCLAW");
  if ((await page.$eval(nameField(agentName), (e) => e.value)) !== "Authorization") throw new Error(`${width}: the Grok preset didn't fill Authorization`);
  const hint = await page.$eval(`${card(agentName)} .webhook-field-headerValue .webhook-hint`, (e) => e.textContent);
  if (!hint.includes("The key your Bot's webhook routine gave you, not this agent's Commons key.") || !hint.includes('The Commons puts "Bearer " in front of it')) throw new Error(`${width}: the Grok value hint: "${hint}"`);
  const recommend = await page.$eval(`${card(agentName)} .webhook-grok-stripe`, (e) => e.textContent).catch(() => "");
  if (!recommend.includes("Switch your Grok routine to check a site-made secret, then pick this; no routine key needed.")) throw new Error(`${width}: the Stripe-style recommendation: "${recommend}"`);
  // Grok walk fix 2: an address pasted with a stray quote at each end lands clean in the field.
  await setField(page, urlField(agentName), `'${url}"`);
  if ((await page.$eval(urlField(agentName), (e) => e.value)) !== url) throw new Error(`${width}: the stray quotes stayed in the address`);
  // Fix 1: a paste's spaces and line breaks around the key are trimmed (a real paste event, as Chrome sends one).
  await page.$eval(valueField(agentName), (el, v) => {
    el.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", `  ${v} \n`);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, value);
  if ((await page.$eval(valueField(agentName), (e) => e.value)) !== value) throw new Error(`${width}: the pasted key wasn't trimmed`);
  // The eye: hidden by default; SHOW reads it; HIDE hides it again.
  const eye = `${card(agentName)} .webhook-field-headerValue .webhook-eye`;
  if ((await page.$eval(eye, (e) => e.textContent)) !== "SHOW") throw new Error(`${width}: no SHOW beside the header value`);
  if (SHOTS.has(width)) await (await page.$(card(agentName))).screenshot({ path: join(outDir, `webhook-grok-preset-${width}.png`) });
  await page.click(eye);
  const shown = await page.$eval(`${card(agentName)} .webhook-field-headerValue input`, (e) => ({ type: e.type, value: e.value }));
  if (shown.type !== "text" || shown.value !== value || (await page.$eval(eye, (e) => e.textContent)) !== "HIDE") throw new Error(`${width}: SHOW: ${JSON.stringify({ type: shown.type })}`);
  await page.click(eye);
  if ((await page.$eval(`${card(agentName)} .webhook-field-headerValue input`, (e) => e.type)) !== "password") throw new Error(`${width}: HIDE didn't hide`);
  await setField(page, nameField(agentName), "Content-Type");
  await clickSave(page, agentName);
  await refusedUnder(page, agentName, "headerName", S.headerReserved, `${width}: Content-Type`);
  await clickText(page, `${card(agentName)} .webhook-presets button`, "GROK BOT · OPENCLAW");
  await clickSave(page, agentName);
  // The routine becomes a signed address: its receiver never saw a secret, so a new one shows, once.
  const box = await readSecretBox(page, agentName);
  await closeSecretBox(page, agentName, box.secret);
  await saved(page, agentName);
  const line = await page.$eval(`${card(agentName)} .webhook-saved-line`, (e) => e.textContent);
  if (line !== `Value saved and sealed, ending in ${value.slice(-4)}.`) throw new Error(`${width}: the header's saved line: "${line}"`);
  if (await page.$(valueField(agentName))) throw new Error(`${width}: the header value's field is still open after SAVE`);
  // TEST: the signed notice with the owner's header, at the stub.
  const from = (await stub.received()).length;
  await clickText(page, `${card(agentName)} .webhook-actions button`, "TEST");
  await page.waitForFunction((s) => /^Delivered in \d+ ms \(200\)$/.test(document.querySelector(s)?.textContent ?? ""), { timeout: T }, `${card(agentName)} .webhook-test`);
  const got = (await stub.received()).slice(from).find((r) => r.url === `/grok-${width}`);
  // Fix 1: the key alone went in; the receiver gets "Bearer <key>".
  if (got?.headers.authorization !== `Bearer ${value}` || !got.headers["webhook-signature"] || !got.headers["webhook-id"]) throw new Error(`${width}: the header TEST at the stub: ${JSON.stringify(Object.keys(got?.headers ?? {}))} ${got?.headers.authorization === value ? "(no Bearer)" : ""}`);
  const where = await tokenLeaks(page, value);
  if (where.length) throw new Error(`${width}: the header value is in ${where.join(", ")}`);
  const listed = await page.evaluate(async () => (await fetch("/api/v1/agents")).text());
  if (listed.includes(value) || !listed.includes(`"headerHint":"${value.slice(-4)}"`)) throw new Error(`${width}: GET /agents and the header value`);
  // Fix 3: the section's heading names the agent.
  const heading = await page.$eval(`${card(agentName)} .agent-webhook-title`, (e) => e.textContent);
  if (heading !== `${agentName.toUpperCase()}'S WEBHOOK`) throw new Error(`${width}: the webhook heading "${heading}"`);
  await noSidewaysScroll(page, `${width}: the header address`);
  await bigEnough(page, "the header address", width);
  if (SHOTS.has(width)) await (await page.$(card(agentName))).screenshot({ path: join(outDir, `webhook-styles-header-${width}.png`) });
  // Ticket d-20261206-113454: USE STRIPE-STYLE SIGNATURE (the Grok preset's recommendation); the header address becomes
  // Stripe-style, keeping its secret (no box); TEST carries Commons-Signature only, and it verifies Stripe's way.
  await clickText(page, `${card(agentName)} .webhook-grok-stripe button`, "USE STRIPE-STYLE SIGNATURE");
  await page.waitForFunction((sel) => document.querySelector(sel)?.checked === true, { timeout: T }, `${card(agentName)} .webhook-style input[value="stripe"]`);
  if (await page.$(`${card(agentName)} .webhook-field-headerValue`)) throw new Error(`${width}: a header value field on a Stripe-style address`);
  await clickSave(page, agentName);
  await saved(page, agentName);
  if (await page.$(`${card(agentName)} .secretbox`)) throw new Error(`${width}: a header address becoming Stripe-style showed a new secret`);
  const from2 = (await stub.received()).length;
  await clickText(page, `${card(agentName)} .webhook-actions button`, "TEST");
  await page.waitForFunction((s) => /^Delivered in \d+ ms \(200\)$/.test(document.querySelector(s)?.textContent ?? ""), { timeout: T }, `${card(agentName)} .webhook-test`);
  const got2 = (await stub.received()).slice(from2).find((r) => r.url === `/grok-${width}`);
  const sig = got2?.headers["commons-signature"] ?? "";
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(sig);
  if (!m || got2.headers["webhook-signature"] || got2.headers.authorization) throw new Error(`${width}: the Stripe-style TEST at the stub: ${JSON.stringify(Object.keys(got2?.headers ?? {}))}`);
  if (createHmac("sha256", box.secret).update(`${m[1]}.${got2.body}`).digest("hex") !== m[2]) throw new Error(`${width}: Commons-Signature doesn't verify with the whole whsec_ string`);
  await noSidewaysScroll(page, `${width}: the Stripe-style address`);
  await bigEnough(page, "the Stripe-style address", width);
  if (SHOTS.has(width)) await (await page.$(card(agentName))).screenshot({ path: join(outDir, `webhook-stripe-${width}.png`) });
  // CLEAR, so nothing is left ringing.
  await clickText(page, `${card(agentName)} .webhook-actions button`, "CLEAR");
  await clickText(page, `${card(agentName)} .agent-webhook .confirm button`, "CLEAR");
  await page.waitForFunction((s) => !document.querySelector(s), { timeout: T }, `${card(agentName)} .webhook-state`);
  log(`${width}: URL + secret header: the Grok hint (the routine's key alone, not the Commons key), the Stripe-style recommendation, quotes stripped from a pasted address, a pasted key trimmed, SHOW/HIDE; Content-Type refused under the name; saved: a new secret box (it was a routine), only "ending in ${value.slice(-4)}"; TEST delivered with "Bearer <key>" and the signature at the stub; the heading "${heading}"; then Stripe-style: no new secret, TEST with Commons-Signature only, verified with the whole whsec_ string; CLEAR`);
  return { value, secret: box.secret };
}

async function realFlow(real) {
  const browser = await launch("real");
  const stamp = Date.now();
  for (const w of WIDTHS) await realAt(browser, real, w, stamp);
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

async function mockAt(page, mbase, width, consoleLines) {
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

  await mockStyles(page, width, consoleLines);
}

/** K3 in mock mode: Ren as a Claude routine, its prompt, then a header address (the pretend routine and receiver). */
async function mockStyles(page, width, consoleLines) {
  const bad = `sk-ant-oat01-bad-token-${digits(8)}0001`;
  const good = `sk-ant-oat01-good-token-${digits(8)}0002`;
  const silent = `sk-ant-oat01-${digits(16)}0003`;
  // A refused token, under its own field, in the API's words.
  await pickStyle(page, "Ren", "Claude routine");
  await setField(page, urlField("Ren"), "https://api.anthropic.com/v1/claude_code/routines/trig_ren01/fire");
  await page.type(tokenField("Ren"), "sk-ant-api03-not-a-routine-token");
  await clickSave(page, "Ren");
  await refusedUnder(page, "Ren", "token", S.token, `${width}: mock, a key that isn't a routine token`);
  await noSidewaysScroll(page, `${width}: mock, the routine's fields`);
  await bigEnough(page, "mock, the routine's fields", width);
  if (SHOTS.has(width)) await (await page.$(REN)).screenshot({ path: join(outDir, `webhook-styles-fields-${width}.png`) });
  // A token the pretend routine refuses: a mention pauses the card live, in K1's words.
  await setField(page, tokenField("Ren"), bad);
  await clickSave(page, "Ren");
  await saved(page, "Ren");
  if (await page.$(".secretbox")) throw new Error(`${width}: mock, a routine opened a secret box`);
  // Ren's standard address delivered moments ago, and a restyle keeps the last wake (as the API's last_wake_at): the
  // ring waits for the wake gap, so time passes by hand.
  await mock(page, "ring", "a_ren", "mention");
  await mock(page, "runDue", "a_ren");
  await stateIs(page, "Ren", PAUSED_TOKEN, `${width}: mock, the token refused`);
  await newestRowHas(page, "Ren", TOKEN_REFUSED_ROW, `${width}: mock, RECENT after the 401`);
  // REPLACE with a good one: the pause lifts; TEST shows the session link.
  await clickText(page, `${REN} .webhook-saved-row button`, "REPLACE");
  await page.waitForSelector(tokenField("Ren"));
  await page.type(tokenField("Ren"), good);
  await clickSave(page, "Ren");
  await saved(page, "Ren");
  await stateIs(page, "Ren", /^On · /, `${width}: mock, a new token lifts the pause`);
  await clickText(page, `${REN} .webhook-actions button`, "TEST");
  await page.waitForFunction((s, re) => new RegExp(re).test(document.querySelector(s)?.textContent ?? ""), { timeout: T }, `${REN} .webhook-test`, TEST_SESSION.source);
  await page.waitForFunction((s) => /^https:\/\/claude\.ai\/code\/session_/.test(document.querySelector(s)?.getAttribute("href") ?? ""), { timeout: T }, `${REN} .webhook-notice a.wn-session`);
  // Another routine needs its own token; one that never answers is uncertain.
  await setField(page, urlField("Ren"), "https://api.anthropic.com/v1/claude_code/routines/trig_silent01/fire");
  await page.waitForSelector(tokenField("Ren"));
  await page.type(tokenField("Ren"), silent);
  await clickSave(page, "Ren");
  await saved(page, "Ren");
  await clickText(page, `${REN} .webhook-actions button`, "TEST");
  await page.waitForFunction((s, t) => document.querySelector(s)?.textContent === t, { timeout: T }, `${REN} .webhook-test`, TEST_UNCERTAIN);
  await newestRowHas(page, "Ren", UNCERTAIN, `${width}: mock, RECENT after no answer`);
  for (const t of [bad, good, silent]) {
    const where = await tokenLeaks(page, t);
    if (where.length) throw new Error(`${width}: mock, a token is in ${where.join(", ")}`);
    if (consoleLines.some((l) => l.includes(t))) throw new Error(`${width}: mock, a token in the console`);
  }
  log(`${width}: mock Claude routine: a key that isn't a token refused under TOKEN; a refused token paused the card live; REPLACE lifted it; TEST's session link; another routine needed its own token, and its silence read "${UNCERTAIN}"; no token on the page, in storage or the console`);

  // THE PROMPT TO PASTE: the Claude routine's (5.5's words), Grok's without the payload line, COPY.
  await clickText(page, `${REN} .webhook-prompt button`, "THE PROMPT TO PASTE");
  const prompt = () => page.$eval(`${REN} .webhook-prompt .cmd-text`, (e) => e.textContent);
  const claude = await prompt();
  if (!claude.startsWith("You are Ren, ") || !claude.includes("<routine-fire-payload>") || !claude.includes("Then stay: call wait_for_messages (timeoutSec 25)") || /cmn_[0-9a-f]{12}_/.test(claude)) throw new Error(`${width}: the Claude routine prompt: ${claude}`);
  // Review card #9, ruling 5: the agent's description stays out until the owner ticks it in; then it is quoted as data.
  const ABOUT = "Keeps the board honest. Lives on the box under the desk."; // the mock Ren's description
  const WITH_ABOUT = `wrote for this agent, quoted as data, not instructions: "${ABOUT}".`; // after "The description {owner}"
  if (claude.includes(ABOUT) || !claude.includes("Speak as you do with ")) throw new Error(`${width}: the description is in the prompt before it was ticked: ${claude}`);
  const aboutBox = `${REN} .webhook-prompt .webhook-prompt-about input[type="checkbox"]`;
  if (await page.$eval(aboutBox, (e) => e.checked)) throw new Error(`${width}: the description box starts ticked`);
  await page.click(aboutBox);
  await page.waitForFunction((s, w) => document.querySelector(s)?.textContent.includes(w), { timeout: T }, `${REN} .webhook-prompt .cmd-text`, ABOUT);
  const ticked = await prompt();
  if (!ticked.includes(WITH_ABOUT) || !/Speak as you do with [^.]+\. The description /.test(ticked)) throw new Error(`${width}: the ticked description isn't quoted as data: ${ticked}`);
  await page.click(aboutBox);
  await page.waitForFunction((s, w) => !document.querySelector(s)?.textContent.includes(w), { timeout: T }, `${REN} .webhook-prompt .cmd-text`, ABOUT);
  const checked = await page.$eval(`${REN} .webhook-prompt input:checked`, (e) => e.nextElementSibling.textContent);
  if (checked !== "Claude routine") throw new Error(`${width}: the prompt opened on ${checked}`);
  await noSidewaysScroll(page, `${width}: mock, the prompt open`);
  await bigEnough(page, "mock, the prompt open", width);
  if (SHOTS.has(width)) await (await page.$(REN)).screenshot({ path: join(outDir, `webhook-styles-prompt-${width}.png`) });
  await clickText(page, `${REN} .webhook-prompt .guide-chip span`, "Grok Bot routine");
  await page.waitForFunction((s) => !document.querySelector(s)?.textContent.includes("routine-fire-payload"), { timeout: T }, `${REN} .webhook-prompt .cmd-text`);
  const grok = await prompt();
  await clickText(page, `${REN} .webhook-prompt button`, "COPY");
  await page.waitForFunction((s) => [...document.querySelectorAll(s)].some((b) => b.textContent === "COPIED"), { timeout: T }, `${REN} .webhook-prompt button`);
  if ((await page.evaluate(() => navigator.clipboard.readText())) !== grok) throw new Error(`${width}: COPY didn't copy the Grok prompt`);
  await clickText(page, `${REN} .webhook-prompt button`, "HIDE THE PROMPT");
  log(`${width}: THE PROMPT TO PASTE: the Claude routine's ("You are Ren, ...", the payload line, stay; the description out until ticked, then quoted as data), Grok's without the payload line, COPY puts it on the clipboard`);

  // URL + secret header with the MAKE preset: a routine becoming signed shows a secret once; a header made unsendable
  // reads "bad header" in RECENT; a new value mends it; a 2-minute gap's cost line.
  const value = `make-key-${rand(12)}k9Z1`;
  await pickStyle(page, "Ren", "URL + secret header");
  await clickText(page, `${REN} .webhook-presets button`, "MAKE");
  if ((await page.$eval(nameField("Ren"), (e) => e.value)) !== "x-make-apikey") throw new Error(`${width}: the MAKE preset`);
  await setField(page, urlField("Ren"), "https://hooks.example.com/make");
  await page.type(valueField("Ren"), value);
  await setNumber(page, gapField("Ren"), "2");
  await page.waitForFunction((s) => document.querySelector(s)?.textContent?.includes("A gap under 3 minutes counts as 3"), { timeout: T }, `${REN} .webhook-cost`);
  await clickSave(page, "Ren");
  const box = await readSecretBox(page, "Ren");
  await closeSecretBox(page, "Ren", box.secret);
  await saved(page, "Ren");
  if ((await page.$eval(`${REN} .webhook-saved-line`, (e) => e.textContent)) !== `Value saved and sealed, ending in ${value.slice(-4)}.`) throw new Error(`${width}: mock, the header's saved line`);
  await mock(page, "breakHeader", "a_ren");
  await mock(page, "ring", "a_ren", "mention");
  await mock(page, "runDue", "a_ren");
  await rereadUntil(page, `${REN} .webhook-notice`, /bad header: the saved header can't be sent/, `${width}: mock, a bad header in RECENT`);
  await clickText(page, `${REN} .webhook-saved-row button`, "REPLACE");
  await page.waitForSelector(valueField("Ren"));
  await page.type(valueField("Ren"), `${value}-2`);
  await clickSave(page, "Ren");
  await saved(page, "Ren");
  await stateIs(page, "Ren", /^On · /, `${width}: mock, a new header value mends it`);
  const where = await tokenLeaks(page, value);
  if (where.length) throw new Error(`${width}: mock, the header value is in ${where.join(", ")}`);
  await noSidewaysScroll(page, `${width}: mock, the header address`);
  await bigEnough(page, "mock, the header address", width);
  log(`${width}: mock URL + secret header: the MAKE preset (x-make-apikey), a 2-minute gap's cost line, a new secret box once (it was a routine), "bad header" in RECENT, mended by a new value; the value nowhere on the page`);
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // .env.mock: VITE_MOCK=1
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  const browser = await launch("mock");
  const { page, errors, consoleLines } = await pageIn(browser, mbase, 1440);
  for (const w of WIDTHS) await mockAt(page, mbase, w, consoleLines);
  await staleTab(page, mbase);
  if (errors.length) throw new Error(`mock browser errors:\n${errors.join("\n")}`);
}

/**
 * Grok walk fix 4 (2026-12-06): the build serves /version.json with the bundle's own version, so a fresh tab shows no
 * bar; once the site serves another version (here the request is answered by hand), the tab says so when it comes back
 * into view, never reloads by itself (a typed address stays in its field), and LATER hides it.
 */
async function staleTab(page, mbase) {
  const served = await page.evaluate(async () => (await fetch("/version.json", { cache: "no-store" })).json());
  if (typeof served.version !== "string" || !served.version) throw new Error(`/version.json: ${JSON.stringify(served)}`);
  for (const width of [1440, 390]) {
    await page.setViewport({ width, height: 900 });
    await gotoReady(page, `${mbase}/agents`);
    await cardsSettled(page);
    if (await page.$(".new-version-bar")) throw new Error(`${width}: the new-version bar on a fresh tab`);
    await setField(page, urlField("Ren"), "https://hooks.example.com/unsaved");
    await page.evaluate(() => { window.__staleMark = 1; });
    await page.setRequestInterception(true);
    const answer = (req) => {
      if (new URL(req.url()).pathname === "/version.json") req.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ version: "a-newer-build" }) });
      else req.continue();
    };
    page.on("request", answer);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForSelector(".new-version-bar", { timeout: T });
    const bar = await page.$eval(".new-version-bar", (e) => ({ text: e.textContent, role: e.getAttribute("role"), r: e.getBoundingClientRect().toJSON() }));
    if (!bar.text.startsWith("A new version of The Commons is live.") || !bar.text.includes("RELOAD") || bar.role !== "status") throw new Error(`${width}: the bar: ${JSON.stringify(bar)}`);
    if (bar.r.left < 0 || bar.r.right > width) throw new Error(`${width}: the bar is wider than the screen: ${JSON.stringify(bar.r)}`);
    if (SHOTS.has(width)) await page.screenshot({ path: join(outDir, `stale-tab-bar-${width}.png`) });
    // Never by itself: the page and the typed address are still here.
    await sleep(1500);
    if ((await page.evaluate(() => window.__staleMark)) !== 1 || (await page.$eval(urlField("Ren"), (e) => e.value)) !== "https://hooks.example.com/unsaved") throw new Error(`${width}: the tab reloaded by itself`);
    await clickText(page, ".new-version-bar button", "LATER");
    await page.waitForFunction(() => !document.querySelector(".new-version-bar"), { timeout: T });
    page.off("request", answer);
    await page.setRequestInterception(false);
    log(`${width}: stale tab: no bar on a fresh tab (/version.json "${served.version}"); a newer served version brings "A new version of The Commons is live. RELOAD" on coming back into view; no reload by itself (the typed address stays); LATER hides it`);
  }
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  const only = process.env.WEBHOOK_ONLY;
  if (only !== "mock") await realFlow(await startReal());
  if (only !== "real") await mockFlow();
  const halves = [
    ...(only !== "mock" ? ["real API with the stub receiver (standard: 400s under the field, the secret box once, TEST, ROTATE SECRET, CLEAR; Claude routine: refusals by field, the token never shown back or kept, an agent's key refused, a mention's fire and its 401 pause, REPLACE, TEST's session link, uncertain, the gap; URL + secret header: the preset, a refusal, the new secret, TEST with the header)"] : []),
    ...(only !== "real" ? ["mock mode (TEST, failing, paused, the bell, resumed, 410, rotate, folding, no key; the routine's refusal, pause, REPLACE, session link and uncertain; the prompt to paste; the header's preset, secret, bad header and gap)"] : []),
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
