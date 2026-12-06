// What: the browser check for MODEL-DOCS-SPEC CAD1d, the model page, against the REAL API (dev-server, models on) and in
// mock mode, in the steps of the spec's "The browser check". Avery (owner) and Blake (member) share a room; an agent
// of Avery's makes a CadQuery model and posts the bracket STL as build 1 over HTTP: both pages draw it, the facts read
// its size and triangles, the badge `Matches the text`. The agent writes new text: build 1 reads `Behind the text`.
// Build 2 arrives (live) with Blake's camera kept. A second agent that read version 1 posts build 3 with version 1's
// exact text (`Behind the text`, never `isn't in the doc`) and build 4 from text never in the doc; SOURCE OF THIS BUILD
// shows each build's own text. Build 5 fails: the dimmed mesh of build 4 under the error. Blake scrubs (slider, keys),
// build 6 arrives: the bar, SHOW. Avery keeps build 6 as `v1`; the agent's unkeep is 403; Blake downloads the STL with
// Chrome (a valid binary STL equal to the walker's copy). Avery removes build 2: the stub for both, its file 404, not
// drawn from Blake's cache. Privacy: a stranger 404 on every model address (and the PUT with a wrong content type), a
// `mentions` agent 404, signed out 401, `private, no-store` and no ETag. Hostile: an STL with HTML in its header,
// normals and attribute bytes is stored rebuilt without it; a GLB is refused; Chrome sent to a file address downloads
// it and runs nothing. The five widths; reduced motion; a profile with WebGL off; no three chunk off a model page. Then
// the API restarts with MODELS_ENABLED=0 on the same database: nothing of the model page shows (the doc opens as
// text). Mock mode: steps 1, 5, 6 and 10, and with the mock's switch off no model shows.
// CAD1c part 2 (keep, remove, steps, the model.* events) may not be on the API yet: the check finds out (PATCH answers
// 501) and then runs the same steps by reading the page again where an event would have come, and lists every check it
// could not make. It prints MODELS PASS only when nothing was left out; else MODELS PARTIAL with the list (exit 2).
// Why: CAD1d's "done" is this check (the rules are unit-tested in src/model/*.test.ts and src/api/mock-models.test.ts).
// How: as docs.mjs: no fixed port (API on a fresh temp PGLITE_DIR, `vite preview` on free ports, never a protected
// one); Chrome headless on throwaway profiles through lib/chrome.mjs (loaded by lib/load-screen.mjs); it stops only
// what it started, by pid, and removes its temp folders. Headless Chrome may have no GPU: the check asks for WebGL 2 and,
// if it is missing, starts Chrome again with SwiftShader (--use-angle=swiftshader --enable-unsafe-swiftshader) and says
// so; the no-WebGL fallback is checked either way with WebGL turned off.
// Run:   node apps/web/e2e/models.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: screenshots in a temp folder whose path is printed (kept). Prints "MODELS PASS: ...", "MODELS PARTIAL: ..."
// or "MODELS FAIL: ...".
// Since CAD1c part 2 merged (2026-12-03) the PARTIAL list comes out empty: MODELS PASS.
// Step 14 (2026-12-05, models on the MCP door): an agent with only tool calls makes a model with create_doc and a `lang`
// and posts a 16 x 16-voxel sprite with add_model_build (the STL in the call); Avery's page draws it.
// Stale when: the page's labels or classes change, CAD2
// (claims: spec step 2 of CAD2 adds a claim step), CAD11 (GLB views).
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { walkStl } from "@commons/shared";
import { gotoReady, loadScreenGone, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = mkdtempSync(join(tmpdir(), "commons-models-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const BRACKET = new Uint8Array(readFileSync(join(repo, "packages", "shared", "test", "fixtures", "model", "bracket_t0.1.stl")));

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const skipped = [];
let gpuArgs = [];
let gpuNote = "WebGL 2 ran in headless Chrome as it is";
const log = (...a) => console.log(`[models ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-models-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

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

/** A ring STL (as the mock's), so a build can differ from the bracket. */
function ringStl(seg = 40, R = 24, r = 6) {
  const n = 2 * seg * seg;
  const out = new Uint8Array(84 + 50 * n);
  const dv = new DataView(out.buffer);
  dv.setUint32(80, n, true);
  const p = (i, j) => {
    const u = (2 * Math.PI * (i % seg)) / seg, w = (2 * Math.PI * (j % seg)) / seg;
    return [(R + r * Math.cos(w)) * Math.cos(u), (R + r * Math.cos(w)) * Math.sin(u), r + r * Math.sin(w)];
  };
  let rec = 84;
  for (let i = 0; i < seg; i++) for (let j = 0; j < seg; j++) {
    for (const tri of [[p(i, j), p(i + 1, j), p(i + 1, j + 1)], [p(i, j), p(i + 1, j + 1), p(i, j + 1)]]) {
      tri.flat().forEach((f, k) => dv.setFloat32(rec + 12 + 4 * k, f, true));
      rec += 50;
    }
  }
  return out;
}

/**
 * Step 14: a 16 x 16 sprite as voxels ('#' a 2 mm cube, 12 triangles), the same one as apps/api's testing/models.ts
 * SPRITE_16: a border, two eyes, a nose and a smile, 84 voxels, 1,008 triangles, 32 x 32 x 2 mm.
 */
function spriteStl(mm = 2) {
  const rows = [
    "################", "#..............#", "#..##......##..#", "#..##......##..#", "#..............#", "#......##......#",
    "#......##......#", "#..............#", "#.#..........#.#", "#..#........#..#", "#...########...#", "#..............#",
    "#..............#", "#..............#", "#..............#", "################",
  ];
  const tris = [];
  rows.forEach((row, r) => [...row].forEach((ch, c) => {
    if (ch !== "#") return;
    const [x0, y0, x1, y1] = [c * mm, (rows.length - 1 - r) * mm, (c + 1) * mm, (rows.length - r) * mm];
    const p = [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0], [x0, y0, mm], [x1, y0, mm], [x1, y1, mm], [x0, y1, mm]];
    for (const [a, b, cc, d] of [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]) {
      tris.push([...p[a], ...p[b], ...p[cc]], [...p[a], ...p[cc], ...p[d]]);
    }
  }));
  const out = new Uint8Array(84 + 50 * tris.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => t.forEach((f, k) => dv.setFloat32(84 + 50 * i + 12 + 4 * k, f, true)));
  return out;
}

async function browserAt(label, viewport, extraArgs = []) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", ...gpuArgs, ...extraArgs], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  const requests = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("request", (r) => requests.push(r.url()));
  page.on("response", (r) => { if (r.status() >= 500 && r.status() !== 501) errors.push(`http ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => { errors.push(`dialog: ${d.message()}`); void d.accept(); });
  return { label, browser, page, errors, requests };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => (el.textContent?.trim() === t || el.textContent?.includes(t)) && el.getClientRects().length && !el.disabled),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}
async function clickSel(page, sel) {
  await page.waitForSelector(sel, { visible: true, timeout: T });
  await page.click(sel);
}
async function signup(page, name, email) {
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "models-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}
const textIn = (page, sel, text, ms = T) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout: ms }, sel, text)
    .catch(async (e) => { throw new Error(`${sel} never held ${JSON.stringify(text)}: it holds ${JSON.stringify(await page.$$eval(sel, (els) => els.map((x) => x.textContent)).catch(() => "(none)"))} (${e.message})`); });
const noText = async (page, sel, text) => {
  if (await page.$$eval(sel, (els, t) => els.some((el) => el.textContent?.includes(t)), text)) throw new Error(`${sel} holds ${JSON.stringify(text)}`);
};
/** The view has drawn this build (the page's test hook) and the viewer is up. */
const drawn = (page, buildId, ms = T) =>
  page.waitForFunction((id) => window.__commonsModelView?.state === "ready" && window.__commonsModelView?.drawnId === id, { timeout: ms }, buildId)
    .catch(async (e) => { throw new Error(`build ${buildId} never drawn: hook ${JSON.stringify(await page.evaluate(() => ({ s: window.__commonsModelView?.state, d: window.__commonsModelView?.drawnId })))} (${e.message})`); });
const factsHas = (page, text, ms) => textIn(page, ".model-facts", text, ms);
const badgeIs = (page, text) => textIn(page, ".model-badge", text);
const subscribed = (page, roomId) =>
  page.waitForFunction((id) => window.__ws?.some((f) => f.op === "subscribed" && Array.isArray(f.roomIds) && f.roomIds.includes(id)), { timeout: T }, roomId);

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}
/** Every visible button and link-button on the model page lies across the screen; at least `minH` px tall. */
async function controlsFit(page, what, minH) {
  const bad = await page.evaluate((min) => {
    const out = [];
    for (const el of document.querySelectorAll(".model-page button, .model-page a.btn, .model-page input[type=range], .room-tabs a")) {
      if (!el.getClientRects().length) continue;
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.height === 0) continue;
      const word = (el.textContent || el.getAttribute("aria-label") || "").trim();
      if (!word) out.push(`a control with no word: ${el.outerHTML.slice(0, 80)}`);
      if (b.left < -0.5 || b.right > innerWidth + 0.5) out.push(`${word} at [${b.left},${b.right}] outside 0..${innerWidth}`);
      if (min && b.height < min - 0.5) out.push(`${word} ${b.height}px tall`);
    }
    return out;
  }, minH);
  if (bad.length) throw new Error(`${what}: ${bad.join("; ")}`);
}

/** One API call from a signed-in page (its cookie and the write header): {status, json, headers}. */
const call = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, {
    method: m, credentials: "include",
    headers: { "x-commons": "1", ...(b ? { "content-type": "application/json" } : {}) }, ...(b ? { body: JSON.stringify(b) } : {}),
  });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : undefined; } catch { json = text; }
  return { status: res.status, json, headers: Object.fromEntries(res.headers.entries()) };
}, method, path, body);

/** An agent's HTTP door (Node, Bearer key), as an agent on its own machine would call. */
function agentDoor(base, key) {
  const req = async (method, path, body, headers = {}) => {
    const isBytes = body instanceof Uint8Array;
    const res = await fetch(`${base}/api/v1/${path}`, {
      method, headers: { authorization: `Bearer ${key}`, ...(body && !isBytes ? { "content-type": "application/json" } : {}), ...headers },
      ...(body ? { body: isBytes ? body : JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json; try { json = text ? JSON.parse(text) : undefined; } catch { json = text; }
    return { status: res.status, json };
  };
  return {
    req,
    /** POST the build and PUT its STL: the build view after the last file (or the refusal). */
    async build(docId, { source, sourceVersion, stl, note, error }) {
      const files = stl ? [{ format: "stl", size: stl.length, sha256: sha256(stl) }] : undefined;
      const start = await req("POST", `docs/${docId}/builds`, { source, ...(source !== null ? { sourceVersion } : {}), ...(note ? { note } : {}), ...(error ? { error } : {}), ...(files ? { files } : {}) });
      if (start.status !== 201) throw new Error(`build start: ${start.status} ${JSON.stringify(start.json)}`);
      if (!stl) return start.json.build;
      const put = await req("PUT", `model-builds/${start.json.build.id}/files/stl`, stl, { "content-type": "application/octet-stream" });
      if (put.status !== 200) throw new Error(`file PUT: ${put.status} ${JSON.stringify(put.json)}`);
      return { ...put.json.build, readyMs: Date.now() };
    },
  };
}

async function startApi(pgliteDir, port, env = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: pgliteDir, PORT: String(port), ...env }, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}\n${out.slice(-2000)}`); });
  children.push(child);
  await waitFor(`http://127.0.0.1:${port}/api/v1/health`);
  return child;
}
function stopChild(c) {
  c.stopping = true;
  if (c.exitCode === null && c.pid) {
    if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
    else c.kill("SIGTERM");
  }
}

async function startReal() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const pglite = tmp("pglite");
  const api = await startApi(pglite, apiPort);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${webPort}`;
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} (pid ${api.pid}) + preview :${webPort} up`);
  return { base, apiPort, pglite, api };
}

/** Does this Chrome start WebGL 2? If not, use SwiftShader for every browser after this. */
async function settleGpu(base) {
  const probe = await browserAt("gpu-probe", { width: 800, height: 600 });
  await probe.page.goto(`${base}/api/v1/health`);
  const ok = await probe.page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  await probe.browser.close();
  if (ok) return;
  gpuArgs = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
  const again = await browserAt("gpu-probe2", { width: 800, height: 600 });
  await again.page.goto(`${base}/api/v1/health`);
  const ok2 = await again.page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  await again.browser.close();
  gpuNote = ok2 ? "headless Chrome had no WebGL 2 by itself; the check ran it on SwiftShader (--use-angle=swiftshader --enable-unsafe-swiftshader)"
    : "headless Chrome had no WebGL 2 even on SwiftShader: only the fallback was checked";
  if (!ok2) gpuArgs = [];
  log(gpuNote);
}

async function makeAgent(page, roomId, name, scope) {
  const made = await call(page, "POST", "agents", { name });
  if (made.status !== 201) throw new Error(`make agent: ${made.status} ${JSON.stringify(made.json)}`);
  const added = await call(page, "POST", `rooms/${roomId}/agents`, { agentId: made.json.agent.id });
  if (added.status !== 201) throw new Error(`add agent: ${added.status} ${JSON.stringify(added.json)}`);
  const scoped = await call(page, "PATCH", `rooms/${roomId}/agents/${made.json.agent.id}`, { scope });
  if (scoped.status !== 200) throw new Error(`scope agent: ${scoped.status} ${JSON.stringify(scoped.json)}`);
  return { id: made.json.agent.id, key: made.json.key, name };
}

async function realFlow(env) {
  const { base } = env;
  const stamp = Date.now();
  const roomName = `model room ${String(stamp).slice(-4)}`;
  const A = await browserAt("avery", { width: 1440, height: 900 });
  const B = await browserAt("blake", { width: 1440, height: 900 });
  for (const p of [A.page, B.page]) {
    await p.evaluateOnNewDocument(() => {
      window.__ws = [];
      const Real = window.WebSocket;
      window.WebSocket = class extends Real {
        constructor(...a) { super(...a); this.addEventListener("message", (m) => { try { window.__ws.push(JSON.parse(m.data)); } catch { /* not JSON */ } }); }
      };
    });
  }

  // Avery makes a room and invites Blake.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  await clickText(A.page, "button", "+ NEW ROOM");
  await A.page.waitForSelector('input[aria-label="Room name"]');
  await A.page.type('input[aria-label="Room name"]', roomName);
  await clickText(A.page, "button", "CREATE");
  await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  const roomId = A.page.url().split("/r/")[1];
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await clickText(A.page, "button", "+ INVITE");
  await clickText(A.page, "button", "MAKE LINK"); // M1 (2026-12-05): the popover says the 7 day / 25 use defaults first
  await A.page.waitForSelector(".invite-link");
  const link = await A.page.$eval(".invite-link", (el) => el.value);
  await clickSel(A.page, 'button[aria-label="Close"]');
  await gotoReady(B.page, link.replace(/^https?:\/\/[^/]+/, base));
  await clickText(B.page, "a", "MAKE AN ACCOUNT");
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  await B.page.waitForFunction(() => location.pathname.startsWith("/invite/"));
  await clickText(B.page, "button", "JOIN ROOM");
  await B.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, roomId);

  // Step 13 (part): chat and the docs list never fetch three.
  const agent = await makeAgent(A.page, roomId, `Ren ${String(stamp).slice(-5)}`, "full");
  const agent2 = await makeAgent(A.page, roomId, `Ren second key ${String(stamp).slice(-5)}`, "full");
  const ren = agentDoor(base, agent.key);
  const ren2 = agentDoor(base, agent2.key);

  // Step 1: the agent makes a CadQuery model and reads it (version 1). The second agent reads version 1 too.
  const created = await ren.req("POST", `rooms/${roomId}/docs`, { kind: "model", title: "Wall bracket", lang: "cadquery" });
  if (created.status !== 201) throw new Error(`create model: ${created.status} ${JSON.stringify(created.json)}`);
  const docId = created.json.id;
  const v1 = (await ren.req("GET", `docs/${docId}`)).json;
  const v1ForSecond = (await ren2.req("GET", `docs/${docId}`)).json;
  if (v1.version !== 1 || v1ForSecond.text !== v1.text) throw new Error(`version 1 read: ${JSON.stringify(v1)}`);

  // Does the API carry CAD1c part 2 (keep, remove, steps, events)?
  // (Asked as the person, with no body: part 1 answers a made-up id's DELETE 501 `Models: this route isn't built yet`,
  // part 2 its 404. A PATCH body is refused by the edge before the route while part 1 has no schema for it.)
  const probe = await call(A.page, "DELETE", "model-builds/00000000-0000-4000-8000-000000000001");
  const part2 = !(probe.status === 501 && probe.json?.error === "Models: this route isn't built yet");
  log(`part 2 probe: DELETE of a made-up build as a person answered ${probe.status} ${JSON.stringify(probe.json)}`);
  log(part2 ? "CAD1c part 2 is on the API: every step runs live" : "CAD1c part 2 is NOT on the API (a build DELETE is 501): event, keep, remove and step checks are left out and listed");
  const skip = (what) => { skipped.push(what); log(`LEFT OUT (needs CAD1c part 2): ${what}`); };

  // Both open the docs list (the MODEL tag), then the model page.
  await gotoReady(A.page, `${base}/r/${roomId}/docs`);
  await textIn(A.page, ".docs-meta", "MODEL · no builds yet");
  await A.page.screenshot({ path: join(outDir, "real-list-1440.png") });
  if (A.requests.some((u) => /\/viewer-[^/]*\.js/.test(u))) throw new Error("the docs list fetched the three chunk");
  await clickSel(A.page, 'a[aria-label="Open document Wall bracket"]');
  await A.page.waitForSelector(".model-page");
  await gotoReady(B.page, `${base}/r/${roomId}/docs/${docId}`);
  await B.page.waitForSelector(".model-page");
  await textIn(B.page, ".model-card", "No builds yet");
  await subscribed(B.page, roomId);
  await subscribed(A.page, roomId);

  // Step 1: build 1, the bracket, drawn in both tabs within a second of ready.
  const b1 = await ren.build(docId, { source: v1.text, sourceVersion: 1, stl: BRACKET, note: "first pass" });
  const facts1 = "Build 1 by";
  if (part2) {
    const t0 = b1.readyMs;
    await Promise.all([A.page, B.page].map((p) => drawn(p, b1.id, 5_000)));
    const ms = Date.now() - t0;
    if (ms > 1000) throw new Error(`both tabs drew build 1 ${ms} ms after ready (over a second)`);
    log(`step 1: both tabs drew build 1 ${ms} ms after ready`);
  } else {
    skip("step 1: both tabs draw a new build within a second of ready (model.build events)");
    await Promise.all([A.page, B.page].map((p) => reloadReady(p)));
    await Promise.all([A.page, B.page].map((p) => drawn(p, b1.id)));
  }
  for (const p of [A.page, B.page]) {
    await factsHas(p, facts1);
    await factsHas(p, "60 × 40 × 34 mm · 3,840 triangles");
    await badgeIs(p, "Matches the text");
  }
  await A.page.screenshot({ path: join(outDir, "real-build1-1440.png") });
  log("step 1: build 1 drawn in both tabs; facts `60 × 40 × 34 mm · 3,840 triangles` (the fixture's own); `Matches the text`");

  // Step 2: a step note; the agent's new text turns build 1 behind; build 2 arrives with Blake's camera kept.
  if (part2) {
    const st = await ren.req("POST", `docs/${docId}/steps`, { text: "added the mounting holes" });
    if (st.status !== 201) throw new Error(`step: ${st.status} ${JSON.stringify(st.json)}`);
    for (const p of [A.page, B.page]) await textIn(p, ".model-steps", "added the mounting holes");
  } else skip("step 2: a step note shows in both STEPS lists (POST /docs/:id/steps)");
  const v2text = `${v1.text}# mounting holes\nresult = result.faces(">Z").workplane().hole(5)\n`;
  const put = await ren.req("PUT", `docs/${docId}/text`, { text: v2text, baseVersion: 1 });
  if (put.status !== 200) throw new Error(`agent PUT: ${put.status} ${JSON.stringify(put.json)}`);
  for (const p of [A.page, B.page]) await badgeIs(p, "Behind the text");
  log("step 2: the agent's PUT turned build 1's badge to `Behind the text` live (doc.updated)");
  // Blake turns his camera, then build 2 arrives.
  await B.page.focus(".model-canvas");
  await B.page.keyboard.press("ArrowLeft");
  await B.page.keyboard.press("ArrowLeft");
  await sleep(300);
  const camBefore = await B.page.evaluate(() => window.__commonsModelView.camera());
  const b2 = await ren.build(docId, { source: v2text, sourceVersion: 2, stl: ringStl(), note: "holes" });
  if (part2) {
    await drawn(B.page, b2.id);
    const camAfter = await B.page.evaluate(() => window.__commonsModelView.camera());
    if (JSON.stringify(camAfter) !== JSON.stringify(camBefore)) throw new Error(`Blake's camera moved: ${JSON.stringify(camBefore)} -> ${JSON.stringify(camAfter)}`);
    await badgeIs(B.page, "Matches the text");
    log("step 2: build 2 redrew live; Blake's camera unchanged (test hook); `Matches the text`");
  } else {
    skip("step 2: build 2 redraws live with Blake's camera unchanged (model.build events)");
    await reloadReady(B.page);
    await drawn(B.page, b2.id);
    await badgeIs(B.page, "Matches the text");
  }

  // Step 3: the second agent posts build 3 from version 1's exact text, then build 4 from text never in the doc.
  const b3 = await ren2.build(docId, { source: v1ForSecond.text, sourceVersion: 1, stl: BRACKET, note: "from v1" });
  const neverText = `${v1.text}# a text this doc never had\n`;
  const b4 = await ren2.build(docId, { source: neverText, sourceVersion: 2, stl: ringStl(32), note: "my own copy" });
  if (b3.sourceInDoc !== true || b3.sourceState !== "based_on" || b4.sourceInDoc !== false) throw new Error(`badges from the API: ${JSON.stringify([b3, b4].map((b) => [b.sourceState, b.sourceInDoc]))}`);
  if (!part2) { skip("step 3: builds 3 and 4 arrive live (model.build events)"); await reloadReady(B.page); }
  await drawn(B.page, b4.id);
  await badgeIs(B.page, "Made from text that isn't in the doc");
  await factsHas(B.page, `Build 4 by ${agent2.name}`);
  const src4 = await ren2.req("GET", `model-builds/${b4.id}/source`);
  if (src4.status !== 200 || src4.json.text !== neverText) throw new Error(`build 4's source from the API: ${src4.status} ${JSON.stringify(src4.json)}`);
  // The page settles (the model re-read after the reload can move the right column) before the switch is pressed.
  const switched = () => B.page.waitForFunction(() => document.querySelector(".model-switch [aria-selected=true]")?.textContent === "SOURCE OF THIS BUILD", { timeout: 3000 }).then(() => true, () => false);
  await sleep(500);
  await clickText(B.page, ".model-source button", "SOURCE OF THIS BUILD");
  if (!(await switched())) {
    const where = await B.page.evaluate(() => { const b = [...document.querySelectorAll(".model-switch button")][1]; const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { r: [r.left, r.top, r.width, r.height], top: top?.outerHTML.slice(0, 120), h: innerHeight }; });
    log(`the switch press missed once: ${JSON.stringify(where)}; pressing again`);
    await clickText(B.page, ".model-source button", "SOURCE OF THIS BUILD");
    if (!(await switched())) throw new Error(`SOURCE OF THIS BUILD did not switch: ${JSON.stringify(where)}`);
  }
  await textIn(B.page, ".model-source-note", "Build 4's own text");
  await textIn(B.page, ".model-code", "# a text this doc never had");
  await clickText(B.page, ".model-steps button", "Build 3 by");
  await drawn(B.page, b3.id);
  await badgeIs(B.page, "Behind the text");
  await noText(B.page, ".model-badge", "isn't in the doc");
  await textIn(B.page, ".model-source-note", "based on version 1");
  const code3 = await B.page.$eval(".model-code pre", (el) => el.innerText);
  if (!code3.includes('result = cq.Workplane("XY").box(20, 20, 5)') || code3.includes("mounting holes")) throw new Error(`build 3's own source is wrong: ${code3}`);
  await clickText(B.page, ".model-source button", "DOC TEXT");
  await textIn(B.page, ".model-source-note", "version 2 · updated by");
  log(`step 3: build 3 (second agent, version 1's text) reads \`Behind the text\`, never "isn't in the doc"; build 4 reads \`Made from text that isn't in the doc\`; SOURCE OF THIS BUILD shows each build's own text`);

  // Step 4: build 5 fails: the dimmed mesh of build 4 under the error.
  const b5 = await ren.build(docId, { source: v2text, sourceVersion: 2, error: "ValueError: wall thickness must be positive" });
  if (!part2) { skip("step 4: the failed build arrives live (model.build events)"); await reloadReady(A.page); }
  else { await clickText(A.page, ".model-timeline button", "LIVE"); }
  await textIn(A.page, ".model-card.failed", "Build 5 failed: ValueError: wall thickness must be positive");
  await drawn(A.page, b4.id); // the last good mesh, dimmed under the words
  await A.page.screenshot({ path: join(outDir, "real-failed-1440.png") });
  log("step 4: build 5 failed: build 4's mesh stays, dimmed, with the error as text");

  // Step 5: Blake scrubs to build 1 by the slider and by keys (LIVE off); build 6 arrives: the bar; SHOW jumps.
  await reloadReady(B.page);
  await B.page.waitForSelector(".model-slider input");
  await B.page.focus(".model-slider input");
  for (let i = 0; i < 6; i++) await B.page.keyboard.press("ArrowLeft");
  await textIn(B.page, ".model-slider", "Build 1 of 5");
  await textIn(B.page, ".model-timeline button[aria-pressed]", "LIVE: OFF");
  await drawn(B.page, b1.id);
  await B.page.$eval(".model-slider input", (el) => {
    // React tracks the value: set it through the prototype's setter (as the browser does on a drag), or onChange never runs.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "1");
    el.dispatchEvent(new Event("input", { bubbles: true })); });
  await textIn(B.page, ".model-slider", "Build 2 of 5");
  await drawn(B.page, b2.id);
  await B.page.focus(".model-slider input");
  await B.page.keyboard.press("ArrowLeft");
  await drawn(B.page, b1.id);
  const b6 = await ren.build(docId, { source: v2text, sourceVersion: 2, stl: BRACKET, note: "thicker wall" });
  if (part2) {
    await textIn(B.page, ".model-arrived", `Build 6 by ${agent.name} just arrived.`);
    await textIn(B.page, ".model-slider", "Build 1 of");
    await clickText(B.page, ".model-arrived button", "SHOW");
    await drawn(B.page, b6.id);
    await textIn(B.page, ".model-timeline button[aria-pressed]", "LIVE: ON");
    log("step 5: Blake scrubbed by keys and slider (LIVE off); build 6 arrived as the bar; SHOW jumped to it");
  } else {
    skip("step 5: build 6 arrives while scrubbing as `Build 6 by ... just arrived. SHOW` (model.build events)");
    await reloadReady(B.page);
    await drawn(B.page, b6.id);
  }

  // Step 6: Avery keeps build 6 as v1; the agent's unkeep is 403; Blake downloads the STL.
  await reloadReady(A.page);
  await drawn(A.page, b6.id);
  if (part2) {
    await clickText(A.page, ".model-menu button", "BUILD 6 ACTIONS");
    await clickText(A.page, ".model-menu-items button", "KEEP AS FINAL");
    await A.page.type(".model-ask input", "v1");
    await clickText(A.page, ".model-ask button", "KEEP AS FINAL");
    for (const p of [A.page, B.page]) await textIn(p, ".model-final", "FINAL: v1 (build 6)");
    const un = await ren.req("PATCH", `model-builds/${b6.id}`, { kept: false });
    if (un.status !== 403 || un.json?.error !== "A person kept this build. Only a person can unkeep or relabel it.") throw new Error(`agent unkeep: ${un.status} ${JSON.stringify(un.json)}`);
    log("step 6: A kept build 6 as v1, both headers read `FINAL: v1 (build 6)`; the agent's unkeep was 403");
  } else skip("step 6: keep as v1 shows `FINAL: v1 (build 6)` in both headers; the agent's unkeep is 403 (PATCH /model-builds/:id)");
  const dl = tmp("downloads");
  const cdp = await B.page.createCDPSession();
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dl });
  await clickText(B.page, ".model-files a", "DOWNLOAD");
  let got;
  for (let i = 0; i < 100 && !got; i++) { await sleep(100); got = readdirSync(dl).find((f) => f.endsWith(".stl")); }
  if (!got) throw new Error(`no STL downloaded (${readdirSync(dl).join(", ")})`);
  const saved = new Uint8Array(readFileSync(join(dl, got)));
  const n = new DataView(saved.buffer).getUint32(80, true);
  const expected = walkStl(BRACKET);
  if (saved.length !== 84 + 50 * n || !expected.ok || sha256(saved) !== sha256(expected.bytes)) throw new Error(`downloaded ${got}: ${saved.length} bytes, not the walker's copy`);
  if (got !== "wall-bracket-build6.stl") throw new Error(`download name ${got}`);
  log(`step 6: Blake's Chrome saved ${got}: a valid binary STL (84 + 50 × ${n}), SHA-256 equal to the walker's rebuilt copy`);

  // Step 7: Avery removes build 2: the stub in both tabs; its file 404 for Blake; not drawn from his cache.
  if (part2) {
    await clickText(B.page, ".model-steps button", "Build 2 by");
    await drawn(B.page, b2.id);
    await clickText(A.page, ".model-steps button", "Build 2 by");
    await clickText(A.page, ".model-menu button", "BUILD 2 ACTIONS");
    await clickText(A.page, ".model-menu-items button", "REMOVE BUILD");
    await textIn(A.page, ".model-ask", "Remove build 2? Its files are deleted now for everyone. There is no undo.");
    await clickText(A.page, ".model-ask button", "YES, REMOVE");
    for (const p of [A.page, B.page]) await textIn(p, ".model-steps", "Build 2 removed by a mod");
    await B.page.waitForFunction((id) => window.__commonsModelView.drawnId !== id, { timeout: T }, b2.id);
    const f = await call(B.page, "GET", `model-builds/${b2.id}/files/stl`);
    if (f.status !== 404) throw new Error(`removed build's file: ${f.status}`);
    log("step 7: build 2 removed: the stub in both tabs, its file 404 for Blake, no longer drawn from his cache");
  } else skip("step 7: removing build 2 shows the stub in both tabs and drops it from Blake's cache (DELETE /model-builds/:id)");

  // Step 6 again, from the other side: Avery (a person) unkeeps build 6 through the page; both headers go back to LATEST.
  if (part2) {
    await clickText(A.page, ".model-steps button", "Build 6 by");
    await drawn(A.page, b6.id);
    await clickText(A.page, ".model-menu button", "BUILD 6 ACTIONS");
    await clickText(A.page, ".model-menu-items button", "UNKEEP");
    await textIn(A.page, ".model-ask", "Unkeep build 6? Its files stay for 24 hours");
    await clickText(A.page, ".model-ask button", "YES, UNKEEP");
    for (const p of [A.page, B.page]) await textIn(p, ".model-final", "LATEST: build 6");
    const relabel = await ren.req("PATCH", `model-builds/${b6.id}`, { kept: true, label: "agent v1" });
    if (relabel.status !== 200) throw new Error(`agent keep after the person's unkeep: ${relabel.status} ${JSON.stringify(relabel.json)}`);
    for (const p of [A.page, B.page]) await textIn(p, ".model-final", "FINAL: agent v1 (build 6)");
    log("step 6b: Avery unkept build 6 on the page (both headers `LATEST: build 6`); the agent's own keep `agent v1` showed live in both");
  }

  // Step 8: privacy.
  const C = await browserAt("casey", { width: 1024, height: 800 });
  await gotoReady(C.page, `${base}/signup`);
  await signup(C.page, "Casey", `casey-${stamp}@example.test`);
  const doors = [`docs/${docId}/model`, `docs/${docId}/timeline`, `model-builds/${b1.id}`, `model-builds/${b1.id}/source`, `model-builds/${b1.id}/files/stl`];
  for (const d of doors) {
    const r = await call(C.page, "GET", d);
    if (r.status !== 404) throw new Error(`stranger GET ${d}: ${r.status}`);
  }
  const strangerPut = await C.page.evaluate(async (id) => (await fetch(`/api/v1/model-builds/${id}/files/stl`, { method: "PUT", credentials: "include", headers: { "x-commons": "1", "content-type": "text/plain" }, body: "x" })).status, b1.id);
  if (strangerPut !== 404) throw new Error(`stranger file PUT with a wrong content type: ${strangerPut}`);
  // A room lets each owner bring 2 agents by default; Avery's third (the quiet one) needs the cap raised first.
  // Rule F (rooms/agents.ts bindSiblings): setting this one to `mentions` narrows Avery's two Ren agents to `mentions`
  // too, in the database (the rail then says "Reads only when mentioned" on all three, truly). The later steps still
  // hold: Ren made the model doc, so it stays visible to Ren at `mentions` (core/access.ts unitVisibleSql, "made by it").
  const cap = await call(A.page, "PATCH", `rooms/${roomId}/settings`, { agents: { maxPerOwner: 3 } });
  if (cap.status !== 200) throw new Error(`raise agents per owner: ${cap.status} ${JSON.stringify(cap.json)}`);
  const mentions = await makeAgent(A.page, roomId, `Quiet ${String(stamp).slice(-5)}`, "mentions");
  const quiet = agentDoor(base, mentions.key);
  for (const d of doors) {
    const r = await quiet.req("GET", d);
    if (r.status !== 404) throw new Error(`mentions agent GET ${d}: ${r.status}`);
  }
  if (part2) {
    const own = await call(A.page, "GET", `rooms/${roomId}/messages`);
    if (!JSON.stringify(own.json).includes("model.built")) throw new Error(`the room holds no model.built line for a person to read: ${own.status}`);
    const msgs = await quiet.req("GET", `rooms/${roomId}/messages`);
    if (msgs.status !== 200) throw new Error(`mentions agent's message read: ${msgs.status}`);
    if (JSON.stringify(msgs.json).includes("model.built")) throw new Error("the mentions agent's message read holds a model.built line");
  } else skip("step 8: the mentions agent's message read has no model.built line (room lines are part 2's)");
  const signedOut = await fetch(`${base}/api/v1/docs/${docId}/model`);
  if (signedOut.status !== 401) throw new Error(`signed out: ${signedOut.status}`);
  const head = await call(B.page, "GET", `model-builds/${b1.id}/files/stl`);
  if (head.status !== 200 || head.headers["cache-control"] !== "private, no-store" || head.headers.etag) throw new Error(`download headers: ${JSON.stringify(head.headers)}`);
  log("step 8: a stranger 404 on every model address and on the file PUT with a wrong content type; a mentions agent 404; signed out 401; `private, no-store`, no ETag");

  // Step 9: hostile files.
  const hostile = BRACKET.slice();
  const marker = new TextEncoder().encode("<script>window.__canary=1</script>");
  hostile.fill(0, 0, 80); hostile.set(marker.slice(0, 80), 0);
  const dv = new DataView(hostile.buffer);
  const tris = dv.getUint32(80, true);
  for (let t = 0; t < tris; t++) {
    const rec = 84 + 50 * t;
    for (let k = 0; k < 12; k++) hostile[rec + k] = marker[(t + k) % marker.length]; // the normal's 12 bytes
    hostile[rec + 48] = 0x3c; hostile[rec + 49] = 0x73; // "<s" in the attribute word
  }
  const bh = await ren.build(docId, { source: v2text, sourceVersion: 2, stl: hostile, note: "hostile" });
  const stored = await B.page.evaluate(async (id) => {
    const r = await fetch(`/api/v1/model-builds/${id}/files/stl`, { credentials: "include" });
    return [...new Uint8Array(await r.arrayBuffer())];
  }, bh.id);
  const storedBytes = Uint8Array.from(stored);
  const storedText = Buffer.from(storedBytes).toString("latin1");
  if (storedText.includes("<script>") || storedText.includes("__canary")) throw new Error("the stored copy still holds the planted HTML");
  if (!walkStl(hostile).ok || sha256(storedBytes) !== sha256(walkStl(hostile).bytes)) throw new Error("the stored copy isn't the walker's rebuild");
  const glbDeclared = await ren.req("POST", `docs/${docId}/builds`, { source: v2text, sourceVersion: 2, files: [{ format: "glb", size: 100, sha256: "a".repeat(64) }] });
  if (glbDeclared.status !== 400 || glbDeclared.json?.error !== "Send one binary STL per build for now") throw new Error(`GLB declared: ${glbDeclared.status} ${JSON.stringify(glbDeclared.json)}`);
  const glb = new Uint8Array(200); glb.set(new TextEncoder().encode("glTF"), 0);
  const glbStart = await ren.req("POST", `docs/${docId}/builds`, { source: v2text, sourceVersion: 2, files: [{ format: "stl", size: glb.length, sha256: sha256(glb) }] });
  const glbPut = await ren.req("PUT", `model-builds/${glbStart.json.build.id}/files/stl`, glb, { "content-type": "application/octet-stream" });
  if (glbPut.status !== 400) throw new Error(`GLB bytes as an STL: ${glbPut.status} ${JSON.stringify(glbPut.json)}`);
  const before = B.page.url();
  await B.page.goto(`${base}/api/v1/model-builds/${bh.id}/files/stl`).catch(() => undefined); // a download aborts the navigation
  await sleep(800);
  if (B.page.url() !== before && !B.page.url().startsWith(before)) throw new Error(`navigating to a file address left the page: ${B.page.url()}`);
  if (await B.page.evaluate(() => window.__canary !== undefined)) throw new Error("a script ran from a model file");
  log(`step 9: the hostile STL was stored rebuilt without its HTML; a GLB was refused (\`Send one binary STL per build for now\`, and as bytes ${glbPut.status} ${JSON.stringify(glbPut.json?.error)}); Chrome sent to a file address downloaded it and ran nothing`);

  // Step 10: the five widths (Avery's page), with screenshots.
  await reloadReady(A.page);
  await A.page.waitForSelector(".model-page");
  for (const w of WIDTHS) {
    const phone = w < 600;
    await A.page.setViewport({ width: w, height: phone ? 800 : 900, isMobile: phone, hasTouch: phone });
    await reloadReady(A.page);
    await A.page.waitForSelector(".model-page");
    await A.page.waitForFunction(() => window.__commonsModelView?.state === "ready" && !!window.__commonsModelView?.drawnId, { timeout: T });
    await sleep(300);
    await noSidewaysScroll(A.page, `${w}px`);
    const tabs = await A.page.$(".model-tabs");
    if (phone !== !!tabs) throw new Error(`${w}px: tabs ${tabs ? "shown" : "missing"}`);
    await controlsFit(A.page, `${w}px`, phone ? 44 : 0);
    await A.page.screenshot({ path: join(outDir, `real-model-${w}.png`) });
    if (phone) {
      for (const t of ["STEPS", "SOURCE", "FILES"]) {
        await clickText(A.page, ".model-tabs button", t);
        await sleep(150);
        await noSidewaysScroll(A.page, `${w}px ${t}`);
        await controlsFit(A.page, `${w}px ${t}`, 44);
        if (w === 390) await A.page.screenshot({ path: join(outDir, `real-model-${w}-${t.toLowerCase()}.png`) });
      }
      await clickText(A.page, ".model-tabs button", "VIEW");
    }
  }
  log(`step 10: ${WIDTHS.join(", ")} px: no sideways scroll; tabs under 600 px; every control on screen with a word, 44 px or taller on the phones`);
  await A.page.setViewport({ width: 1440, height: 900 });

  // Step 11: reduced motion: no damping, views jump, PLAY steps with no tween.
  await A.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await reloadReady(A.page);
  await A.page.waitForFunction(() => window.__commonsModelView?.state === "ready" && !!window.__commonsModelView?.drawnId, { timeout: T });
  await clickText(A.page, ".model-viewbar button", "FRONT");
  await clickText(A.page, ".model-timeline button", "PLAY");
  await sleep(1800);
  const m1 = await A.page.evaluate(() => window.__commonsModelView.motion());
  if (!m1 || m1.damping || m1.tweens !== 0 || m1.playTweens !== 0 || !m1.reducedMotion) throw new Error(`reduced motion: ${JSON.stringify(m1)}`);
  await clickText(A.page, ".model-timeline button", "STOP");
  await A.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  await reloadReady(A.page);
  await A.page.waitForFunction(() => window.__commonsModelView?.state === "ready" && !!window.__commonsModelView?.drawnId, { timeout: T });
  await clickText(A.page, ".model-viewbar button", "FRONT");
  await sleep(400);
  const m2 = await A.page.evaluate(() => window.__commonsModelView.motion());
  if (!m2.damping || m2.tweens !== 1) throw new Error(`motion allowed: ${JSON.stringify(m2)}`);
  log(`step 11: reduced motion: no damping, FRONT jumped (0 tweens), PLAY stepped with no tween; without it damping is on and FRONT moved in ${m2.tweens} tween`);

  // Step 12: WebGL off: the fallback with the facts and DOWNLOAD.
  const W = await browserAt("nowebgl", { width: 390, height: 800, isMobile: true, hasTouch: true }, ["--disable-webgl", "--disable-3d-apis"]);
  await W.page.setCookie(...(await B.page.cookies()));
  await gotoReady(W.page, `${base}/r/${roomId}/docs/${docId}`);
  await textIn(W.page, ".model-card", "This device can't draw 3D here.");
  await W.page.waitForSelector(".model-facts");
  // The newest build is step 9's refused GLB (failed, no files): FILES says so; SHOW FINAL brings build 6 and its DOWNLOAD.
  await textIn(W.page, ".model-files", "A failed build has no files.");
  await clickText(W.page, ".model-head button", "SHOW FINAL");
  await textIn(W.page, ".model-files a", "DOWNLOAD");
  await W.page.screenshot({ path: join(outDir, "real-nowebgl-390.png") });
  if (W.requests.some((u) => /\/viewer-[^/]*\.js/.test(u))) throw new Error("a device with no WebGL fetched the three chunk");
  log("step 12: WebGL off: `This device can't draw 3D here.` with the facts and DOWNLOAD; three never fetched");

  // Step 13: the network log: three only on a model page.
  if (!A.requests.some((u) => /\/viewer-[^/]*\.js/.test(u))) throw new Error("the model page never fetched the three chunk");
  const C2 = await browserAt("chat-only", { width: 1024, height: 800 });
  await C2.page.setCookie(...(await A.page.cookies()));
  await gotoReady(C2.page, `${base}/r/${roomId}`);
  await sleep(800);
  await gotoReady(C2.page, `${base}/r/${roomId}/docs`);
  await textIn(C2.page, ".docs-meta", "MODEL · build");
  await sleep(500);
  if (C2.requests.some((u) => /\/viewer-[^/]*\.js|\/ModelPage-[^/]*\.js/.test(u))) throw new Error("chat or the docs list fetched the model page or three");
  log("step 13: chat and the docs list fetched neither the model page's chunk nor three; the model page did");

  // Step 14 (2026-12-05, models on the MCP door, ticket d-20261205-220722): an agent with only tool calls (the MCP door,
  // straight to the API: the preview proxies /api and /ws only) makes a model with create_doc and a `lang`, posts a
  // 16 x 16-voxel sprite with add_model_build (the STL inside the call as base64), and Avery's page draws it.
  const mcp = async (name, args) => {
    const res = await fetch(`http://127.0.0.1:${env.apiPort}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${agent.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const body = await res.json();
    const text = body.result?.content?.map((c) => c.text).join("") ?? JSON.stringify(body);
    if (res.status !== 200 || body.result?.isError) throw new Error(`MCP ${name}: ${res.status} ${text}`);
    return JSON.parse(text);
  };
  const sprite = await mcp("create_doc", { roomId, kind: "model", title: "Sprite in 3D", lang: "openscad" });
  const spriteText = await mcp("read_doc", { docId: sprite.id });
  const spriteBytes = spriteStl();
  const spriteBuild = await mcp("add_model_build", {
    docId: sprite.id, source: spriteText.text, sourceVersion: spriteText.version, note: "16 x 16 sprite", stlBase64: Buffer.from(spriteBytes).toString("base64"),
  });
  if (spriteBuild.build.state !== "ready" || spriteBuild.build.number !== 1) throw new Error(`add_model_build: ${JSON.stringify(spriteBuild.build)}`);
  if (!spriteBuild.link.endsWith(`/r/${roomId}/docs/${sprite.id}`)) throw new Error(`add_model_build's link: ${spriteBuild.link}`);
  await gotoReady(A.page, `${base}/r/${roomId}/docs/${sprite.id}`);
  await A.page.waitForSelector(".model-page");
  await drawn(A.page, spriteBuild.build.id);
  await factsHas(A.page, "32 × 32 × 2 mm · 1,008 triangles");
  await badgeIs(A.page, "Matches the text");
  await A.page.screenshot({ path: join(outDir, "real-mcp-sprite-1440.png") });
  log(`step 14: an agent made a model over MCP (create_doc with lang) and posted a 16 x 16-voxel sprite with add_model_build (${spriteBytes.length} bytes of STL in the call); Avery's page drew build 1: \`32 × 32 × 2 mm · 1,008 triangles\`, \`Matches the text\``);

  for (const who of [A, B, C, W, C2]) {
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)/.test(e) && !/404 \(Not Found\)/.test(e) && !/403 \(Forbidden\)/.test(e) && !/400 \(Bad Request\)/.test(e) && !/net::ERR_ABORTED/.test(e));
    if (errs.length) throw new Error(`${who.label} browser errors:\n${errs.join("\n")}`);
  }
  return { roomId, docId, A };
}

/** Models off on the same database: nothing of the model page shows; the doc reads as text. */
async function offFlow(env, { roomId, docId, A }) {
  stopChild(env.api);
  await sleep(800);
  env.api = await startApi(env.pglite, env.apiPort, { MODELS_ENABLED: "0" });
  log("api restarted with MODELS_ENABLED=0 on the same database");
  const O = await browserAt("off", { width: 1440, height: 900 });
  await O.page.setCookie(...(await A.page.cookies()));
  await gotoReady(O.page, `${env.base}/r/${roomId}/docs`);
  await textIn(O.page, ".docs-meta", "Text ·");
  await noText(O.page, ".docs-list", "MODEL");
  await O.page.click('a[aria-label="Open document Wall bracket"]');
  await O.page.waitForSelector("textarea.doc-text");
  if (await O.page.$(".model-page")) throw new Error("models off: the model page showed");
  await textIn(O.page, ".doc-preview", "Plain text. There's no preview for it.");
  await sleep(500);
  if (O.requests.some((u) => /\/viewer-[^/]*\.js/.test(u))) throw new Error("models off: three was fetched");
  await O.page.screenshot({ path: join(outDir, "real-models-off-1440.png") });
  log("models off: the list says `Text` (no MODEL tag), the doc opens in the text editor, no model page, no three");
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  const M = await browserAt("mock", { width: 1440, height: 900 });

  // Off (the mock's default): no model in the list, the address is a missing document.
  await gotoReady(M.page, `${mbase}/r/r_hand/docs`);
  await M.page.waitForSelector(".mock-tag");
  await textIn(M.page, ".board-empty", "NO DOCUMENTS IN");
  await gotoReady(M.page, `${mbase}/r/r_hand/docs/doc_model_bracket`);
  await textIn(M.page, ".board-empty", "THIS DOCUMENT ISN'T HERE.");
  if (await M.page.$(".model-page")) throw new Error("mock off: the model page showed");
  log("mock, models off (the default): no model in the list; its address is a missing document");

  // On.
  await M.page.evaluate(() => localStorage.setItem("commons.mock.models", "1"));
  await gotoReady(M.page, `${mbase}/r/r_hand/docs`);
  await textIn(M.page, ".docs-meta", "MODEL · build 2");
  await clickSel(M.page, 'a[aria-label="Open document Wall bracket"]');
  await M.page.waitForSelector(".model-page");
  // Step 1: the newest build failed: the final's mesh dimmed under the error; the final in the header.
  await textIn(M.page, ".model-final", "FINAL: first fit (build 2)");
  await textIn(M.page, ".model-card.failed", "Build 3 failed: ValueError: wall thickness must be positive");
  await M.page.waitForFunction(() => window.__commonsModelView?.state === "ready" && !!window.__commonsModelView?.drawnId, { timeout: T });
  const finalMesh = await M.page.evaluate(() => window.__commonsModelView.drawnId);
  await clickText(M.page, ".model-steps button", "Build 1 by Ren");
  await factsHas(M.page, "60 × 40 × 34 mm · 3,840 triangles");
  await badgeIs(M.page, "Behind the text");
  // Build 1's own bytes drawn (not the final's mesh, still on screen while they load).
  await M.page.waitForFunction((was) => { const d = window.__commonsModelView?.drawnId; return !!d && d !== was && !document.querySelector(".model-loading"); }, { timeout: T }, finalMesh);
  await M.page.screenshot({ path: join(outDir, "mock-build1-1440.png") });
  log("mock step 1: the bracket draws with `60 × 40 × 34 mm · 3,840 triangles` and `Behind the text`; the failed newest build shows over the final's dimmed mesh");

  // Step 5: scrub by keys (LIVE off); an agent's build arrives: the bar; SHOW jumps.
  await M.page.focus(".model-slider input");
  await M.page.keyboard.press("ArrowRight");
  await textIn(M.page, ".model-slider", "Build 2 of 3");
  await textIn(M.page, ".model-timeline button[aria-pressed]", "LIVE: OFF");
  const b4 = await M.page.evaluate(() => window.__commonsMockModels.agentBuild());
  await textIn(M.page, ".model-arrived", "Build 4 by Ren just arrived.");
  await textIn(M.page, ".model-slider", "Build 2 of 4");
  await clickText(M.page, ".model-arrived button", "SHOW");
  await M.page.waitForFunction((id) => window.__commonsModelView?.drawnId === id, { timeout: T }, b4.id);
  await textIn(M.page, ".model-timeline button[aria-pressed]", "LIVE: ON");
  log("mock step 5: scrubbed by keys (LIVE off); build 4 arrived as the bar; SHOW jumped to it");

  // Step 6: keep build 4 as v1; the agent's unkeep refused; the download is the walker's copy.
  await clickText(M.page, ".model-menu button", "BUILD 4 ACTIONS");
  await clickText(M.page, ".model-menu-items button", "KEEP AS FINAL");
  await M.page.type(".model-ask input", "v1");
  await clickText(M.page, ".model-ask button", "KEEP AS FINAL");
  await textIn(M.page, ".model-final", "FINAL: v1 (build 4)");
  await textIn(M.page, ".model-kept", "kept by Jason");
  const refused = await M.page.evaluate(async (id) => { try { await window.__commonsMockModels.agentUnkeep(id); return "ok"; } catch (e) { return `${e.status} ${e.message}`; } }, b4.id);
  if (refused !== "403 A person kept this build. Only a person can unkeep or relabel it.") throw new Error(`mock agent unkeep: ${refused}`);
  const file = await M.page.evaluate(async () => {
    const a = document.querySelector(".model-files a");
    const r = await fetch(a.href);
    const b = new Uint8Array(await r.arrayBuffer());
    return { name: a.getAttribute("download"), len: b.length, n: new DataView(b.buffer).getUint32(80, true), head: new TextDecoder().decode(b.slice(0, 27)) };
  });
  if (file.len !== 84 + 50 * file.n || file.head !== "binary STL from The Commons" || file.name !== "wall-bracket-build4.stl") throw new Error(`mock download: ${JSON.stringify(file)}`);
  log("mock step 6: build 4 kept as v1 (`FINAL: v1 (build 4)`, kept by Jason); the agent's unkeep 403; the download is a rebuilt binary STL");

  // Step 10: the five widths.
  for (const w of WIDTHS) {
    const phone = w < 600;
    await M.page.setViewport({ width: w, height: phone ? 800 : 900, isMobile: phone, hasTouch: phone });
    // A change of isMobile/hasTouch reloads the page: wait out the load screen and for the model drawn again, or the
    // checks below measure the load screen.
    await loadScreenGone(M.page);
    await M.page.waitForSelector(".model-page");
    await M.page.waitForFunction(() => window.__commonsModelView?.state === "ready" && !!window.__commonsModelView?.drawnId && !document.querySelector(".model-loading"), { timeout: T });
    await sleep(300);
    await noSidewaysScroll(M.page, `mock ${w}px`);
    if (phone !== !!(await M.page.$(".model-tabs"))) throw new Error(`mock ${w}px: tabs wrong`);
    await controlsFit(M.page, `mock ${w}px`, phone ? 44 : 0);
    await M.page.screenshot({ path: join(outDir, `mock-model-${w}.png`) });
  }
  log(`mock step 10: ${WIDTHS.join(", ")} px fit, tabs under 600 px`);
  const errs = M.errors.filter((e) => !/404 \(Not Found\)/.test(e));
  if (errs.length) throw new Error(`mock browser errors:\n${errs.join("\n")}`);
}

let code = 0;
try {
  log(`screenshots go to ${outDir}`);
  const env = await startReal();
  await settleGpu(env.base);
  const real = await realFlow(env);
  await offFlow(env, real);
  await mockFlow();
  if (skipped.length) {
    code = 2;
    console.log(`MODELS PARTIAL: everything run passed (${gpuNote}); left out because CAD1c part 2 is not on this API:\n  - ${skipped.join("\n  - ")}\nScreenshots in ${outDir}`);
  } else {
    console.log(`MODELS PASS: two people watched an agent's builds arrive live and drawn, the badge computed from hashes (behind, never "isn't in the doc" for an old text), a failed build over the dimmed last mesh, scrub with the arrival bar, keep and the agent's 403, Chrome's download equal to the walker's copy, removal for both, privacy and hostile files, five widths, reduced motion, no WebGL, three only on a model page, an agent's sprite built over MCP (create_doc with lang, add_model_build) and drawn, models off showing nothing, and mock mode (${gpuNote}). Screenshots in ${outDir}`);
  }
} catch (e) {
  code = 1;
  console.error("MODELS FAIL:", e instanceof Error ? e.stack : e);
  for (const b of browsers) {
    for (const p of await b.pages().catch(() => [])) {
      const seen = await p.evaluate(() => ({
        at: location.pathname,
        hook: window.__commonsModelView ? { state: window.__commonsModelView.state, drawn: window.__commonsModelView.drawnId } : null,
        said: [...document.querySelectorAll(".model-card, .model-facts, .model-badge, .board-error, .model-final")].map((el) => el.textContent.trim()),
      })).catch(() => undefined);
      if (seen) console.error("  page:", JSON.stringify(seen));
    }
  }
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(code);
