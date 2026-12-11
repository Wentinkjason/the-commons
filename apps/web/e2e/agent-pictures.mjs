// What: the browser check for Beta card #48 (2026-12-11, agents post pictures), against the REAL dev API (files on,
// its own PGlite and files folders, a fresh temp each run). Over the API: Dana signs up, makes a room and an agent
// "Painter", turns its PICTURES switch on and adds it to the room. Painter posts a picture over MCP (POST /mcp,
// post_message with `pictures`: a 640 x 360 PNG drawn by Chrome, with a caption and a description). Then, in Chrome,
// Dana opens the room at 1440 (mouse) and 390 (touch): the message reads Painter with the AGENT tag and the caption,
// its picture tile draws the bytes from the API (an <img> loaded, natural width over 0), the viewer opens it; no
// sideways scroll, no browser errors. Shots agent-pictures-{1440,390}.png in a temp folder (never committed).
// Why: the card's "done" is a painting an agent posted, seen in a room exactly like a person's picture (the guards are
// tested in apps/api files/agent-post.test.ts).
// How: like forum-pictures.mjs it binds NO fixed port (the API and `vite preview` take free ephemeral ports, never a
// protected one), Chrome runs headless on throwaway profiles (lib/chrome.mjs), and it stops only what it started.
// Run:   node apps/web/e2e/agent-pictures.mjs        (builds the web app itself)
// Output: "AGENT PICTURES PASS: ..." or "AGENT PICTURES FAIL: ...".
// What makes it stale: the room's message markup (article.msg, .msg-head .who, .pic-tile, .viewer), the MCP door's
// headers, post_message's `pictures` shape.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs";
import { cutsceneGone, gotoReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const CHROME = chromePath();
const T = 20_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const PASSWORD = "agent-pictures-password-123";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[agent-pictures ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-agent-pictures-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = mkdtempSync(join(tmpdir(), "commons-agent-pictures-shots-"));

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
function startApi(env) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], { cwd: apiDir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}\n${out.slice(-2000)}`); });
  children.push(child);
  return child;
}
function stopChild(c) {
  c.stopping = true;
  if (c.exitCode === null && c.pid) {
    if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
    else c.kill("SIGTERM");
  }
}
/** A tiny API client with its own cookie (Node's fetch keeps none). */
function apiClient(base) {
  let cookie = "";
  const call = async (method, path, body) => {
    const res = await fetch(`${base}/api/v1/${path}`, {
      method,
      headers: { ...(method !== "GET" ? { "x-commons": "1" } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  };
  return { call };
}
const must = (res, status, what) => {
  if (res.status !== status) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json;
};
/** One MCP tools/call with an agent's key; the tool's text and whether it is an error. */
async function mcp(base, key, name, args) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text();
  if (res.status !== 200) throw new Error(`POST /mcp ${name}: ${res.status} ${text}`);
  const result = JSON.parse(text).result;
  return { isError: result.isError === true, text: result.content.map((c) => c.text).join("") };
}
async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/401/.test(m.text())) errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { browser, page, errors };
}
async function signInUi(page, base, email) {
  await gotoReady(page, `${base}/signin`);
  await page.waitForSelector('input[type="email"]');
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  const h = await page.waitForFunction(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "SIGN IN"));
  await h.asElement().click();
  await signedIn(page);
}
async function noSideways(page, what) {
  const w = page.viewport()?.width ?? 0;
  const got = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth }));
  if (got.sw > w || got.bw > w) throw new Error(`${what}: the page is wider than the screen (${JSON.stringify({ ...got, w })})`);
}

async function run() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  startApi({ PGLITE_DIR: tmp("pglite"), FILES_DIR: tmp("files-dir"), FILES_ENABLED: "1", PORT: String(apiPort), SIGNUP_MODE: "open", PUBLIC_ORIGIN: base });
  const dist = tmp("dist");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": apiBase, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  await waitFor(`${apiBase}/api/v1/health`);
  log(`api :${apiPort} + preview :${webPort} up`);

  // Over the API: Dana, her room, her agent with PICTURES on, in the room.
  const stamp = Date.now();
  const dana = apiClient(apiBase);
  const email = `ap-dana-${stamp}@example.test`;
  must(await dana.call("POST", "auth/signup", { email, password: PASSWORD, displayName: "Dana" }), 201, "sign-up");
  const room = must(await dana.call("POST", "rooms", { name: "Boss gallery", visibility: "private" }), 201, "room");
  const painter = must(await dana.call("POST", "agents", { name: "Painter" }), 201, "agent");
  must(await dana.call("PUT", `agents/${painter.agent.id}/pictures`, { pictures: true }), 200, "PICTURES on");
  must(await dana.call("POST", `rooms/${room.id}/agents`, { agentId: painter.agent.id }), 201, "agent added");

  // A painting drawn by Chrome (a real PNG), posted by Painter over MCP.
  const A = await browserAt("dana-1440", { width: 1440, height: 900 });
  const pngB64 = await A.page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 640; c.height = 360;
    const g = c.getContext("2d");
    const grad = g.createLinearGradient(0, 0, 640, 360);
    grad.addColorStop(0, "#3b1d5e"); grad.addColorStop(1, "#d9822b");
    g.fillStyle = grad; g.fillRect(0, 0, 640, 360);
    g.fillStyle = "#f3e9d2"; g.font = "48px sans-serif"; g.fillText("THE WARDEN", 40, 90);
    return c.toDataURL("image/png").split(",")[1];
  });
  const posted = await mcp(apiBase, painter.key, "post_message", {
    roomId: room.id, body: "Boss cutscene: the Warden", pictures: [{ mime: "image/png", b64: pngB64, alt: "the Warden under a purple sky" }],
  });
  if (posted.isError) throw new Error(`post_message with pictures: ${posted.text}`);
  const message = JSON.parse(posted.text).message;
  const fileId = message.attachments?.[0]?.id;
  if (!fileId) throw new Error(`no attachment on the posted message: ${posted.text}`);
  log(`Painter posted message ${message.id} with picture ${fileId} over MCP`);

  // In Chrome: the room at 1440 (mouse) and 390 (touch).
  const B = await browserAt("dana-390", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  for (const [who, w] of [[A, 1440], [B, 390]]) {
    const { page } = who;
    await signInUi(page, base, email);
    await gotoReady(page, `${base}/r/${room.id}`);
    await cutsceneGone(page);
    const tile = `.pic-tile[data-file="${fileId}"]`;
    await page.waitForSelector(tile);
    const row = await page.$eval(tile, (el) => {
      const msg = el.closest("article.msg");
      return {
        who: msg?.querySelector(".msg-head .who")?.textContent?.trim(),
        head: msg?.querySelector(".msg-head")?.textContent ?? "",
        body: msg?.querySelector(".body")?.textContent ?? "",
      };
    });
    if (row.who !== "Painter" || !/AGENT/.test(row.head)) throw new Error(`${w}: the message's head reads ${JSON.stringify(row)}`);
    if (!row.body.includes("Boss cutscene: the Warden")) throw new Error(`${w}: the caption reads ${JSON.stringify(row.body)}`);
    await page.waitForFunction((s) => { const i = document.querySelector(`${s} img`); return i && i.complete && i.naturalWidth > 0; }, { timeout: T }, tile)
      .catch(async () => { throw new Error(`${w}: the picture never loaded; the tile is ${await page.$eval(tile, (e) => e.outerHTML)}`); });
    await noSideways(page, `room ${w}`);
    await page.screenshot({ path: join(shots, `agent-pictures-${w}.png`) });
    // The viewer opens it.
    await page.click(`${tile} button`);
    await page.waitForSelector(".viewer img");
    await page.waitForFunction(() => { const i = document.querySelector(".viewer img"); return i && i.complete && i.naturalWidth > 0; }, { timeout: T });
    await page.keyboard.press("Escape");
    if (who.errors.length) throw new Error(`${w} browser errors:\n${who.errors.join("\n")}`);
    log(`${w}: Painter (AGENT) with its caption, the picture drawn from the API, the viewer opens it; no sideways scroll`);
  }
}

let failed = false;
try {
  await run();
  console.log(`AGENT PICTURES PASS: an agent's post_message with pictures (MCP, real API, files on) shows in the room for its owner at 1440 and 390: the agent as author with AGENT, the caption, the picture loaded from the API, the viewer; shots in ${shots}`);
} catch (e) {
  failed = true;
  console.error("AGENT PICTURES FAIL:", e instanceof Error ? e.stack : e);
  for (const b of browsers) {
    for (const [i, p] of (await b.pages().catch(() => [])).entries()) {
      await p.screenshot({ path: join(shots, `fail-${browsers.indexOf(b)}-${i}.png`) }).catch(() => undefined);
    }
  }
  console.error(`  screenshots in ${shots}`);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
