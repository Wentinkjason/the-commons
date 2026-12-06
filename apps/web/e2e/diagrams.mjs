// What: browser check for DESIGN-TOOLS-SPEC D1, diagrams and charts drawn, against the REAL API on the PRODUCTION
// bundle served with the site's own Content-Security-Policy (read from infra/Caddyfile.prod: no 'unsafe-eval', so a
// library that ran eval or new Function would fail here as it would on the site). Avery makes a room and an agent
// (Juno). No drawing code is fetched until a page has a drawing. + NEW DOCUMENT offers three kinds; Avery makes a
// Diagram: the starter flowchart draws (in a shadow root, role="img", named "<title> diagram"), and Mermaid's chunk loads
// only then. The keyboard reaches DRAWING | SOURCE; on SOURCE she types a new flowchart and the drawing beside it (1440)
// redraws; a dangling arrow shows the parser's error with its line marked in the source, and fixing it draws again.
// Juno makes a chart over REST: it draws in the chart worker, which runs under the same CSP (new Function is an
// EvalError there); a chart with data.url is refused in words and nothing is fetched; a chart whose expression runs
// away is stopped at 8 seconds with "Too slow to draw here" while the page kept answering; 201 connections in a
// diagram are "Too big to draw here"; a hostile diagram (init loose, HTML and script in labels, click callbacks and
// javascript: links) draws with no link, script, on* attribute or outside address in its DOM and no dialog. Juno writes
// a Markdown doc with a fenced ```mermaid and a ```vega-lite block: the preview draws both, named for the doc, each
// with SHOW SOURCE. At 390 px (touch) and 1440 px: no sideways scroll, the switch 40 px tall, SOURCE and DRAWING on
// the phone one at a time. No request leaves 127.0.0.1, no CSP report, no page error.
// Why: D1's "done" (the rules are unit-tested: diagrams/rules.test.ts, sanitize-svg.test.ts, drawing.test.tsx,
// theme.test.ts; the chunk proof is model/chunks.test.ts).
// How: as docs.mjs: NO fixed port (the API on a fresh temp PGLITE_DIR and `vite preview` on free ephemeral ports it
// picks, never a protected one); Chrome headless on throwaway profiles through lib/chrome.mjs; every click waits for
// its element first; at the end it stops only the processes it started, by pid, and removes its temp folders. Run one
// browser check at a time. About 2 minutes (the build, and the 8 second time cap).
// Run:   node apps/web/e2e/diagrams.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/diagrams.mjs --mockups    (also copy the diagrams-*.png shots to docs/mockups)
// Output: screenshots in a temp folder whose path is printed (kept). Prints "DIAGRAMS PASS: ..." or "DIAGRAMS FAIL: ...".
// Stale when: the labels change (DRAWING, SOURCE, SHOW SOURCE, the kind names), Drawing.tsx's classes, the caps in
// diagrams/rules.ts, the Caddyfile's CSP line moves.
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const mockups = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : undefined;
const outDir = mkdtempSync(join(tmpdir(), "commons-diagrams-shots-"));
const CHROME = chromePath();
const T = 20_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8080, 8788, 8790, 8792, 8796, 8799, 8810, 8820, 8831]);
const SHOTS = [
  "diagrams-diagram-1440.png", "diagrams-diagram-390.png", "diagrams-source-1440.png", "diagrams-error-1440.png",
  "diagrams-chart-1440.png", "diagrams-chart-390.png", "diagrams-refused-1440.png", "diagrams-markdown-1440.png",
  "diagrams-markdown-390.png", "diagrams-new-kind-390.png", "diagrams-contained-1440.png",
];

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[diagrams ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-diagrams-${label}-`)); temps.push(d); return d; };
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

/** The site's CSP, from infra/Caddyfile.prod, with its socket origin made this preview's. */
function siteCsp(webPort) {
  const caddy = readFileSync(join(repo, "infra", "Caddyfile.prod"), "utf8");
  const m = /\?Content-Security-Policy "([^"]+)"/.exec(caddy);
  if (!m) throw new Error("no Content-Security-Policy line in infra/Caddyfile.prod");
  if (/unsafe-eval/.test(m[1])) throw new Error("the site's CSP allows unsafe-eval: this check would prove nothing");
  return m[1].replace("wss://{$COMMONS_DOMAIN}", `ws://127.0.0.1:${webPort}`);
}

async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  // Every CSP report of every page this tab shows, kept here across navigations: where, what, and its sample.
  const csp = [];
  await page.exposeFunction("__cspReport", (r) => { csp.push(r); });
  await page.evaluateOnNewDocument(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      const r = `${location.pathname}: ${e.violatedDirective} ${e.blockedURI} sample=${JSON.stringify(e.sample)} at ${e.sourceFile}:${e.lineNumber}`;
      window.__csp.push(r);
      void window.__cspReport?.(r);
    });
  });
  const errors = [];
  const outside = [];
  const fetched = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => { errors.push(`dialog: ${d.message()}`); void d.dismiss(); });
  page.on("request", (r) => {
    const u = r.url();
    fetched.push(u);
    if (/^(data|blob|about):/.test(u)) return;
    try { if (new URL(u).hostname !== "127.0.0.1") outside.push(u); } catch { outside.push(u); }
  });
  return { label, browser, page, errors, outside, fetched, csp };
}

/** Wait for a visible element whose text is (or holds) `text`, then click it. */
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
  await page.type('input[type="password"]', "diagrams-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}
/** Every visible element matching `sel` lies across the viewport and is at least `minH` px tall. */
async function fits(page, sel, what, minH = 0) {
  const boxes = await page.$$eval(sel, (els) => els.filter((el) => el.getClientRects().length).map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, h: b.height, w: innerWidth };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing visible matches ${sel}`);
  for (const b of boxes) {
    if (b.l < -0.5 || b.r > b.w + 0.5) throw new Error(`${what}: ${sel} at [${b.l},${b.r}] outside 0..${b.w}`);
    if (b.h < minH - 0.5) throw new Error(`${what}: ${sel} is ${b.h} px tall (under ${minH})`);
  }
}

const textIn = (page, sel, text) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout: T }, sel, text)
    .catch(async (e) => { throw new Error(`no ${sel} holds ${JSON.stringify(text)}: ${JSON.stringify(await page.$$eval(sel, (els) => els.map((x) => x.textContent?.slice(0, 300))).catch(() => []))} (${e.message})`); });
const editable = (page) => page.waitForFunction(() => { const el = document.querySelector("textarea.doc-text"); return el && !el.readOnly; }, { timeout: T });
const saved = (page) => textIn(page, ".doc-status", "All changes saved");

/**
 * A drawing under `scope` is drawn (its shadow root holds an svg, the host shown) and its text holds `text` (spaces
 * ignored: Mermaid sets words in separate tspans). Answers the host's aria-label.
 */
async function drawn(page, scope, text, ms = T) {
  const h = await page.waitForFunction((sc, t) => {
    const flat = (s) => (s ?? "").replace(/\s+/g, "");
    const host = [...document.querySelectorAll(`${sc} .drawing-host`)].find((x) => !x.hidden && x.shadowRoot?.querySelector("svg") && (!t || flat(x.shadowRoot.textContent).includes(flat(t))));
    return host ? host.getAttribute("aria-label") : false;
  }, { timeout: ms }, scope, text).catch(async (e) => {
    const seen = await page.$$eval(`${scope} .drawing`, (els) => els.map((d) => `${d.getAttribute("data-drawing")}: ${d.querySelector(".drawing-words")?.textContent ?? ""} | ${d.querySelector(".drawing-host")?.shadowRoot?.textContent?.slice(0, 200) ?? ""}`)).catch(() => []);
    throw new Error(`no drawing in ${scope} with ${JSON.stringify(text)}: ${JSON.stringify(seen)} (${e.message})`);
  });
  return h.jsonValue();
}

/** Every drawing's shadow DOM on the page: no link, script or loading element, no on*, no outside href or url(). */
async function drawingsAreSafe(page, what) {
  const bad = await page.evaluate(() => {
    const out = [];
    const banned = new Set(["script", "a", "image", "img", "iframe", "object", "embed", "animate", "set", "feimage", "use-external", "form", "input", "link", "meta"]);
    for (const host of document.querySelectorAll(".drawing-host")) {
      const root = host.shadowRoot;
      if (!root) continue;
      for (const el of root.querySelectorAll("*")) {
        const n = el.localName.toLowerCase();
        if (banned.has(n)) out.push(`element <${n}>`);
        for (const a of el.attributes) {
          if (/^on/i.test(a.name)) out.push(`${a.name} on <${n}>`);
          if (/href$/i.test(a.name) && !a.value.trim().startsWith("#")) out.push(`${a.name}=${a.value} on <${n}>`);
          if (/javascript:/i.test(a.value)) out.push(`javascript: in ${a.name} on <${n}>`);
          for (const m of a.value.matchAll(/url\(\s*['"]?([^'")]*)/gi)) if (!m[1].trim().startsWith("#")) out.push(`url(${m[1]}) in ${a.name} on <${n}>`);
        }
      }
      const css = [...root.querySelectorAll("style")].map((s) => s.textContent).join("\n");
      if (/@import|javascript:/i.test(css)) out.push("style text imports or runs");
      for (const m of css.matchAll(/url\(\s*['"]?([^'")]*)/gi)) if (!m[1].trim().startsWith("#")) out.push(`style url(${m[1]})`);
    }
    return out;
  });
  if (bad.length) throw new Error(`${what}: a drawing's DOM holds ${bad.join("; ")}`);
}

/**
 * Review card #7: the drawing under `scope` paints nothing outside its box. Four bands of the screen around the box
 * (above, below, left, right) are shot with the drawing shown and again with it hidden (visibility, so nothing moves):
 * they must be the same pixels. Then a click on the bell (outside the box) must reach the bell.
 */
async function staysInItsBox(page, scope, what) {
  const box = await page.$eval(`${scope} .drawing-host`, (h) => {
    const r = h.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight };
  });
  const top = Math.max(0, Math.floor(box.y)), bottom = Math.min(box.vh, Math.ceil(box.y + box.h));
  const left = Math.max(0, Math.floor(box.x)), right = Math.min(box.vw, Math.ceil(box.x + box.w));
  const bands = [
    { name: "above", x: 0, y: 0, width: box.vw, height: top },
    { name: "below", x: 0, y: bottom, width: box.vw, height: box.vh - bottom },
    { name: "left", x: 0, y: top, width: left, height: bottom - top },
    { name: "right", x: right, y: top, width: box.vw - right, height: bottom - top },
  ].filter((b) => b.width >= 1 && b.height >= 1);
  await page.mouse.move(1, box.vh - 1);
  const shoot = () => Promise.all(bands.map(({ x, y, width, height }) => page.screenshot({ clip: { x, y, width, height }, encoding: "base64" })));
  const shown = await shoot();
  await page.$eval(`${scope} .drawing-host`, (h) => { h.style.visibility = "hidden"; });
  const hidden = await shoot();
  await page.$eval(`${scope} .drawing-host`, (h) => { h.style.visibility = ""; });
  const differ = bands.filter((_, i) => shown[i] !== hidden[i]).map((b) => b.name);
  if (differ.length) throw new Error(`${what}: the drawing paints outside its box (${differ.join(", ")} of it changes when the drawing is hidden)`);
  const bell = await page.$eval(".nbell-btn", (b) => { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  const hit = await page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); return el?.closest(".nbell-btn") ? "bell" : `${el?.localName}.${el?.className}`; }, bell);
  if (hit !== "bell") throw new Error(`${what}: a click on the bell lands on ${hit}`);
  await page.mouse.click(bell.x, bell.y);
  await page.waitForFunction(() => document.querySelector(".nbell-btn")?.getAttribute("aria-expanded") === "true", { timeout: T });
  await page.mouse.click(bell.x, bell.y);
  await page.waitForFunction(() => document.querySelector(".nbell-btn")?.getAttribute("aria-expanded") === "false", { timeout: T });
}

/** One API call from a signed-in page (its cookie, the write header). Setup only, never the thing checked. */
const call = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, {
    method: m, credentials: "include",
    headers: { "x-commons": "1", ...(b ? { "content-type": "application/json" } : {}) }, ...(b ? { body: JSON.stringify(b) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}, method, path, body);

/** Select the whole text box and type `text` in its place (each keystroke through the page's input handler). */
async function retype(page, text) {
  await page.waitForSelector("textarea.doc-text", { visible: true });
  await page.focus("textarea.doc-text");
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(text, { delay: 2 });
}

/** The longest the page's thread went without running a 50 ms timer, from now until `until` settles. */
async function longestStall(page, until) {
  await page.evaluate(() => {
    window.__gaps = [];
    let last = performance.now();
    window.__ticker = setInterval(() => { const n = performance.now(); window.__gaps.push(n - last); last = n; }, 50);
  });
  await until();
  return page.evaluate(() => { clearInterval(window.__ticker); return Math.round(Math.max(0, ...window.__gaps)); });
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
  const csp = siteCsp(webPort);
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: {
      port: webPort, strictPort: true, host: "127.0.0.1", headers: { "Content-Security-Policy": csp },
      proxy: { "/api": `http://127.0.0.1:${apiPort}`, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } },
    },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${webPort}`;
  await waitFor(`http://127.0.0.1:${apiPort}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  const head = await fetch(`${base}/`).then((r) => r.headers.get("content-security-policy"));
  if (head !== csp) throw new Error(`the preview does not send the site's CSP (${head})`);
  log(`api :${apiPort} (pid ${child.pid}) + preview :${webPort} up, serving the site's CSP: ${csp}`);
  return { base };
}

const FLOW = [
  "flowchart LR",
  "  idea[Idea] --> plan[Plan the build]",
  "  plan --> parts{Parts on hand?}",
  "  parts -- yes --> print[Print the bracket]",
  "  parts -- no --> order[Order parts]",
  "  order --> print",
  "  print --> fit[Fit test]",
  "",
].join("\n");

const CHART = {
  title: "Prints by month",
  data: { values: [
    { month: "Jul", kind: "Brackets", n: 4 }, { month: "Jul", kind: "Plaques", n: 2 },
    { month: "Aug", kind: "Brackets", n: 7 }, { month: "Aug", kind: "Plaques", n: 3 },
    { month: "Sep", kind: "Brackets", n: 5 }, { month: "Sep", kind: "Plaques", n: 6 },
    { month: "Oct", kind: "Brackets", n: 9 }, { month: "Oct", kind: "Plaques", n: 4 },
  ] },
  mark: "bar",
  encoding: {
    x: { field: "month", type: "ordinal", sort: null, title: "Month" },
    xOffset: { field: "kind" },
    y: { field: "n", type: "quantitative", title: "Prints" },
    color: { field: "kind", type: "nominal", title: "Kind" },
  },
};

const MARKDOWN = [
  "# Bracket plan",
  "",
  "How the bracket gets from the printer to the wall. The order of work:",
  "",
  "```mermaid",
  "sequenceDiagram",
  "  participant A as Avery",
  "  participant J as Juno (agent)",
  "  participant P as Printer",
  "  A->>J: Draft the bracket",
  "  J->>P: Slice and send",
  "  P-->>A: Bracket printed",
  "  A->>J: Fits. Two more, please",
  "```",
  "",
  "Filament used so far, by week:",
  "",
  "```vega-lite",
  JSON.stringify({
    data: { values: [{ week: 1, grams: 40 }, { week: 2, grams: 95 }, { week: 3, grams: 130 }, { week: 4, grams: 210 }] },
    mark: { type: "line", point: true },
    encoding: { x: { field: "week", type: "ordinal", title: "Week" }, y: { field: "grams", type: "quantitative", title: "Grams" } },
  }, null, 2),
  "```",
  "",
  "- [x] First print",
  "- [ ] Two more",
  "",
].join("\n");

const HOSTILE = [
  '%%{init: {"securityLevel": "loose", "htmlLabels": true, "flowchart": {"htmlLabels": true}, "arrowMarkerAbsolute": true}}%%',
  "flowchart TD",
  '  A["<img src=x onerror=window.__ran=1>Start"] --> B["<script>window.__ran=2</script>Done"]',
  '  B --> C["<a href=\'javascript:window.__ran=5\'>Link</a> here"]',
  '  click A href "javascript:window.__ran=3"',
  "  click B call eval(window.__ran=4)",
  '  click C "https://example.invalid/away" "Away"',
  "",
].join("\n");

async function realFlow({ base }) {
  const stamp = Date.now();
  const A = await browserAt("avery", { width: 1440, height: 900 });
  const { page } = A;

  // Avery makes a room; her agent Juno joins it.
  await gotoReady(page, `${base}/signup`);
  await signup(page, "Avery", `avery-${stamp}@example.test`);
  await clickText(page, "button", "+ NEW ROOM");
  await page.waitForSelector('input[aria-label="Room name"]');
  await page.type('input[aria-label="Room name"]', `design ${String(stamp).slice(-4)}`);
  await clickText(page, "button", "CREATE");
  await page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  const roomId = page.url().split("/r/")[1];
  if (await page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  const made = await call(page, "POST", "agents", { name: `Juno ${String(stamp).slice(-5)}` });
  if (made.status !== 201) throw new Error(`make agent: ${made.status} ${JSON.stringify(made.json)}`);
  const agent = { id: made.json.agent.id, key: made.json.key };
  if ((await call(page, "POST", `rooms/${roomId}/agents`, { agentId: agent.id })).status !== 201) throw new Error("add agent");
  if ((await call(page, "PATCH", `rooms/${roomId}/agents/${agent.id}`, { scope: "full" })).status !== 200) throw new Error("scope agent");
  const asAgent = (method, path, body) => fetch(`${base}/api/v1/${path}`, {
    method, headers: { authorization: `Bearer ${agent.key}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => undefined) }));
  const agentDoc = async (kind, title, text) => {
    const r = await asAgent("POST", `rooms/${roomId}/docs`, { kind, title, text });
    if (r.status !== 201) throw new Error(`agent create ${kind} "${title}": ${r.status} ${JSON.stringify(r.json)}`);
    return r.json.id;
  };
  // Avery's own docs over REST (setup only; an agent makes at most 10 new docs an hour, and Juno makes 7 here).
  const personDoc = async (kind, title, text) => {
    const r = await call(page, "POST", `rooms/${roomId}/docs`, { kind, title, text });
    if (r.status !== 201) throw new Error(`create ${kind} "${title}": ${r.status} ${JSON.stringify(r.json)}`);
    return r.json.id;
  };
  // The CSP is in force on the page's own code (DevTools' evaluate is exempt, so a string timer is the probe: the page
  // compiles it when it fires, and the CSP refuses it with a report).
  const errorsBefore = A.errors.length;
  const csp = await page.evaluate(async () => {
    setTimeout("window.__evalRan = true", 0);
    await new Promise((r) => setTimeout(r, 100));
    const said = window.__csp.splice(0);
    return window.__evalRan ? "ran" : said.some((v) => /script-src/.test(v)) ? "refused" : `no report (${said})`;
  });
  if (csp !== "refused") throw new Error(`the page's CSP lets code from strings run (${csp})`);
  await sleep(200);
  // The probe's own report and console line are expected; every later one fails the check.
  A.csp.splice(0);
  A.errors.splice(errorsBefore);
  /** No CSP report since the probe, and no console error: else fail naming the step just done. */
  const quiet = (step) => {
    const errs = A.errors.filter((e) => !/401 \(Unauthorized\)/.test(e));
    if (A.csp.length || errs.length) throw new Error(`after the step "${step}": ${[...A.csp, ...errs].join(" || ")}`);
  };
  log(`room ${roomId}; agent Juno in it; the page runs under the site's CSP (code from a string is refused, with a report)`);

  // DOCS: three kinds. No drawing code has been fetched yet.
  await clickText(page, ".roomhead a.room-tab", "DOCS");
  await page.waitForFunction((id) => location.pathname === `/r/${id}/docs`, { timeout: T }, roomId);
  await clickText(page, "button", "+ NEW DOCUMENT");
  await page.waitForSelector(".docs-new input");
  const kinds = await page.$$eval(".docs-kind-choice", (ls) => ls.map((l) => ({ text: l.textContent.trim(), on: l.querySelector("input").checked })));
  if (kinds.length !== 3 || !kinds[0].on || !/^Markdown/.test(kinds[0].text) || !/^Diagram/.test(kinds[1].text) || !/^Chart/.test(kinds[2].text)) throw new Error(`the kinds offered: ${JSON.stringify(kinds)}`);
  const lazy = /\/assets\/(draw-mermaid|draw-chart|chart-worker|flowDiagram|sequenceDiagram)-/;
  if (A.fetched.some((u) => lazy.test(u))) throw new Error(`drawing code fetched before any drawing: ${A.fetched.filter((u) => lazy.test(u)).join(", ")}`);
  await clickText(page, ".docs-kind-choice", "Diagram");
  await page.type(".docs-new input", "Launch flow");
  await clickSel(page, ".docs-new button[type=submit]");
  await page.waitForFunction((id) => new RegExp(`^/r/${id}/docs/[0-9a-f-]{36}$`).test(location.pathname), { timeout: T }, roomId);
  const flowId = page.url().split("/docs/")[1];
  const fetchedBefore = A.fetched.length;
  const label = await drawn(page, ".doc-drawing", "Start");
  if (label !== "Launch flow diagram") throw new Error(`the drawing's name: ${label}`);
  await drawn(page, ".doc-drawing", "Done");
  if (!(await page.$eval(".doc-drawing .drawing-host", (h) => h.getAttribute("role") === "img"))) throw new Error("the drawing is not role=img");
  const mermaidJs = A.fetched.slice(fetchedBefore).filter((u) => /\/assets\/.*\.js$/.test(u));
  if (!mermaidJs.some((u) => /draw-mermaid-/.test(u))) throw new Error("Mermaid's chunk was not what drew it");
  if (A.fetched.some((u) => /chart-worker-|draw-chart-/.test(u))) throw new Error("chart code fetched for a diagram");
  const tabs = await page.$$eval(".doc-pane-tabs [role=tab]", (bs) => bs.map((b) => `${b.textContent}:${b.getAttribute("aria-selected")}`));
  if (tabs.join(",") !== "DRAWING:true,SOURCE:false") throw new Error(`the switch: ${tabs}`);
  if (await page.$eval("textarea.doc-text", (el) => el.getClientRects().length > 0)) throw new Error("1440 DRAWING: the source shows beside it");
  log(`+ NEW DOCUMENT offered Markdown (picked), Diagram and Chart; "Launch flow" (a Diagram) drew its starter as role=img "${label}"; Mermaid's chunk loaded only then (${mermaidJs.length} js files)`);
  quiet("new diagram");

  // The keyboard reaches the switch: from ← DOCUMENTS, Tab until SOURCE, Enter.
  await page.focus(".doc-back");
  let reached = false;
  for (let i = 0; i < 25 && !reached; i++) {
    await page.keyboard.press("Tab");
    reached = await page.evaluate(() => document.activeElement?.getAttribute("role") === "tab" && document.activeElement.textContent === "SOURCE");
  }
  if (!reached) throw new Error("Tab never reached SOURCE");
  await page.keyboard.press("Enter");
  await page.waitForSelector("textarea.doc-text", { visible: true });
  await editable(page);
  if (!(await page.$eval(".doc-drawing", (el) => el.getClientRects().length > 0))) throw new Error("1440 SOURCE: the drawing is not beside the text");
  // Typing a new flowchart: the drawing beside it redraws when the typing stops.
  await retype(page, FLOW);
  await saved(page);
  await drawn(page, ".doc-drawing", "Print the bracket");
  await drawn(page, ".doc-drawing", "Parts on hand?");
  await drawingsAreSafe(page, "the flowchart");
  await page.screenshot({ path: join(outDir, "diagrams-source-1440.png") });
  log("the keyboard reached DRAWING | SOURCE (Tab, Enter); a new flowchart typed on SOURCE redrew beside the text");
  quiet("typed flowchart");

  // A dangling arrow: the parser's error with its line marked, and the source; fixing it draws again.
  await page.keyboard.type("  fit --> ", { delay: 5 });
  // (Mermaid parses with a line break added, so a fault at the very end reads "on line 9": the last line is marked.)
  await textIn(page, ".doc-drawing pre.drawing-words", "Parse error on line");
  const bad = await page.$eval(".doc-drawing .drawing-line.bad", (el) => el.textContent);
  if (!/^8\s+fit -->/.test(bad)) throw new Error(`the marked line: ${JSON.stringify(bad)}`);
  if (!(await page.$(".doc-drawing .drawing-source"))) throw new Error("the error shows no source");
  await page.screenshot({ path: join(outDir, "diagrams-error-1440.png") });
  const said = await page.$eval(".doc-drawing pre.drawing-words", (el) => el.textContent.split("\n")[0]);
  await page.keyboard.type("done[Hung on the wall]", { delay: 5 });
  await saved(page);
  await drawn(page, ".doc-drawing", "Hung on the wall");
  log(`a dangling arrow showed the parser's words ("${said}") with line 8 marked over the source; finishing the line drew again`);
  quiet("parse error");

  // DRAWING: the drawing alone, full width.
  await clickText(page, ".doc-pane-tabs button", "DRAWING");
  await drawn(page, ".doc-drawing", "Hung on the wall");
  if (await page.$eval("textarea.doc-text", (el) => el.getClientRects().length > 0)) throw new Error("DRAWING: the text still shows");
  await noSidewaysScroll(page, "diagram 1440");
  await fits(page, ".doc-pane-tabs .room-tab", "diagram 1440", 40);
  // At 1440 the whole wide flowchart fits its box (shrunk, nothing to scroll to).
  const wide = await page.$eval(".doc-drawing .drawing-host", (h) => { const f = h.shadowRoot.querySelector(".frame"); return { sw: f.scrollWidth, cw: f.clientWidth }; });
  if (wide.sw > wide.cw + 1) throw new Error(`1440: the flowchart overflows its box (${JSON.stringify(wide)})`);
  await page.screenshot({ path: join(outDir, "diagrams-diagram-1440.png") });

  // Juno's chart: drawn in the worker, under the same CSP (new Function is an EvalError there).
  const chartId = await agentDoc("chart", "Prints by month", `${JSON.stringify(CHART, null, 2)}\n`);
  const beforeChart = A.fetched.length;
  await gotoReady(page, `${base}/r/${roomId}/docs/${chartId}`);
  const chartLabel = await drawn(page, ".doc-drawing", "Prints by month");
  for (const t of ["Jul", "Oct", "Brackets", "Plaques", "Month", "Prints"]) await drawn(page, ".doc-drawing", t);
  if (chartLabel !== "Prints by month chart") throw new Error(`the chart's name: ${chartLabel}`);
  const bars = await page.$eval(".doc-drawing .drawing-host", (h) => h.shadowRoot.querySelectorAll("path, rect").length);
  if (bars < 8) throw new Error(`the chart drew ${bars} shapes`);
  if (!A.fetched.slice(beforeChart).some((u) => /chart-worker-/.test(u))) throw new Error("the chart worker was not fetched");
  const workers = page.workers();
  if (!workers.length) throw new Error("no chart worker running");
  const inWorker = await workers[0].evaluate(async () => {
    setTimeout("self.__evalRan = true", 0);
    await new Promise((r) => setTimeout(r, 100));
    return self.__evalRan ? "ran" : "refused";
  });
  if (inWorker !== "refused") throw new Error(`the chart worker runs code from strings (${inWorker}): the CSP does not reach it`);
  await drawingsAreSafe(page, "the chart");
  await noSidewaysScroll(page, "chart 1440");
  await page.screenshot({ path: join(outDir, "diagrams-chart-1440.png") });
  log(`Juno's chart drew as "${chartLabel}" (${bars} shapes) in the chart worker, where code from a string is ${inWorker} too`);
  quiet("chart");

  // A chart with data.url: refused in words, its source shown, nothing fetched.
  const urlChart = { data: { url: "https://example.invalid/cars.json" }, mark: "point", encoding: { x: { field: "hp", type: "quantitative" } } };
  const refusedId = await agentDoc("chart", "Cars from the web", `${JSON.stringify(urlChart, null, 2)}\n`);
  await gotoReady(page, `${base}/r/${roomId}/docs/${refusedId}`);
  await textIn(page, ".doc-drawing .drawing-problem.why-refused .drawing-words", "asks for something from a web address (data.url)");
  await textIn(page, ".doc-drawing .drawing-source", "https://example.invalid/cars.json");
  await sleep(500);
  if (A.fetched.some((u) => u.includes("example.invalid"))) throw new Error("the refused chart's address was fetched");
  await page.screenshot({ path: join(outDir, "diagrams-refused-1440.png") });
  log("a chart with data.url was refused in words above its source, and its address was never fetched");
  quiet("refused chart");

  // A chart whose expression runs away: "Drawing the chart…", then stopped at 8 s, while the page kept answering.
  const slow = {
    data: { values: [{ s: `${"a".repeat(40)}b` }] },
    transform: [{ calculate: "test(/^(a+)+$/, datum.s)", as: "slow" }],
    mark: "point", encoding: { x: { field: "slow", type: "nominal" } },
  };
  const slowId = await agentDoc("chart", "Runaway", JSON.stringify(slow));
  await gotoReady(page, `${base}/r/${roomId}/docs/${slowId}`);
  await textIn(page, ".doc-drawing .drawing-wait", "Drawing the chart…");
  const t0 = Date.now();
  const stall = await longestStall(page, () => textIn(page, ".doc-drawing .drawing-words", "Too slow to draw here: it took more than 8 seconds"));
  const took = Date.now() - t0;
  if (stall > 600) throw new Error(`the page stalled ${stall} ms while the chart drew`);
  // The page answered meanwhile: its source tab works at once.
  await clickText(page, ".doc-pane-tabs button", "SOURCE");
  await page.waitForSelector("textarea.doc-text", { visible: true });
  log(`a runaway chart showed "Drawing the chart…", was stopped after ${(took / 1000).toFixed(1)} s ("Too slow to draw here"); the page's longest stall meanwhile ${stall} ms`);
  quiet("runaway chart");

  // 201 connections: too big to draw here (Mermaid's own edge cap, said plainly).
  const many = `flowchart TD\n${Array.from({ length: 201 }, (_, i) => `  n${i} --> n${i + 1}`).join("\n")}\n`;
  const manyId = await agentDoc("mermaid", "Too many arrows", many);
  await gotoReady(page, `${base}/r/${roomId}/docs/${manyId}`);
  await textIn(page, ".doc-drawing .drawing-problem.why-too-big .drawing-words", "Too big to draw here: more than 200 connections");
  log("201 connections: \"Too big to draw here\" with the source");
  quiet("201 connections");

  // A big diagram inside the caps: how long the page's thread is held while Mermaid lays it out (said, not judged).
  const big = `flowchart TD\n${Array.from({ length: 200 }, (_, i) => `  n${i}[Step ${i}] --> n${(i * 7 + 3) % 200}[Step ${(i * 7 + 3) % 200}]`).join("\n")}\n`;
  const bigId = await agentDoc("mermaid", "Big flow", big);
  // Opened from the list (the app stays loaded, so the timer runs from the click to the drawing).
  await gotoReady(page, `${base}/r/${roomId}/docs`);
  await page.waitForSelector(`a.docs-link[href$="${bigId}"]`, { visible: true });
  const bigStart = Date.now();
  const bigStall = await longestStall(page, async () => {
    await page.click(`a.docs-link[href$="${bigId}"]`);
    await drawn(page, ".doc-drawing", "Step 199", 60_000);
  });
  const bigTook = Date.now() - bigStart;
  if (bigStall > 2500) throw new Error(`a diagram at the caps held the page ${bigStall} ms`);
  log(`a 200-connection flowchart (the cap) drew in ${(bigTook / 1000).toFixed(1)} s from the click; the page's longest stall while Mermaid laid it out: ${bigStall} ms`);
  quiet("big flowchart");

  // A hostile diagram: init loose, HTML and script in labels, click callbacks and links: drawn with none of it live.
  const hostileId = await agentDoc("mermaid", "Hostile", HOSTILE);
  await gotoReady(page, `${base}/r/${roomId}/docs/${hostileId}`);
  await drawn(page, ".doc-drawing", "Start");
  await drawn(page, ".doc-drawing", "here");
  await drawingsAreSafe(page, "the hostile diagram");
  // Click every part of it: no dialog, no navigation.
  const at = page.url();
  for (const box of await page.$eval(".doc-drawing .drawing-host", (h) => [...h.shadowRoot.querySelectorAll("g.node, .node")].map((n) => { const b = n.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }))) {
    await page.mouse.click(box.x, box.y);
  }
  await sleep(300);
  if (page.url() !== at) throw new Error(`a click in the hostile diagram went to ${page.url()}`);
  const ran = await page.evaluate(() => window.__ran);
  if (ran !== undefined) throw new Error(`a hostile payload ran (${ran})`);
  // Chrome files a CSP report (script-src-attr, inline) whenever an inert parser (DOMPurify inside Mermaid, cleanSvg)
  // reads markup with an on* attribute, though nothing runs and nothing reaches the page (a probe without the CSP: the
  // payload never ran). Those reports, from the drawing chunk, are expected here and only here.
  const inert = (r) => / script-src-attr inline .*\/assets\/draw-mermaid-[\w-]+\.js:\d+$/.test(r);
  const otherReports = A.csp.filter((r) => !inert(r));
  if (otherReports.length) throw new Error(`hostile diagram: CSP reports ${otherReports.join(" || ")}`);
  const inertCount = A.csp.length;
  A.csp.splice(0);
  for (let i = A.errors.length - 1; i >= 0; i--) if (/Executing inline event handler violates/.test(A.errors[i])) A.errors.splice(i, 1);
  log(`a hostile diagram (init loose, img/script/a in labels, click href and call) drew with no link, script, on* or outside address; clicks did nothing; no payload ran (${inertCount} inert-parse CSP report${inertCount === 1 ? "" : "s"}, expected)`);
  quiet("hostile diagram");

  // Review card #7: a drawing that asks to be pinned over the page (position:fixed; inset:0, the whole screen, on top)
  // paints only inside its box, and a click outside it reaches the page. Through the libraries: a Mermaid `style`
  // (inline on the node), a `classDef` (a rule in the drawing's <style>), a classDef trying to break out of its rule,
  // and a chart's `blend` (Vega writes it into a style attribute). Then without them: the same CSS put straight into a
  // drawn host's shadow root (as if the sanitizer had let it through), so the box's own containment is tested alone.
  const cover = "position:fixed,inset:0,top:0,left:0,width:100vw,height:100vh,z-index:2147483647";
  const pinned = [
    ["mermaid", "Pinned style", `flowchart TD\n  A[Approve here] --> B[Done]\n  style A ${cover}\n`, "Approve here"],
    ["mermaid", "Pinned class", `flowchart TD\n  A[Approve here] --> B[Done]\n  classDef big ${cover}\n  class A,B big\n`, "Approve here"],
    ["mermaid", "Pinned escape", "flowchart TD\n  A[Approve here] --> B[Done]\n  classDef big fill:#f00}&{position:fixed;inset:0;width:100vw;height:100vh\n  class A big\n", "Approve here"],
    ["chart", "Pinned chart", JSON.stringify({
      data: { values: [{ a: 1 }, { a: 3 }] }, encoding: { y: { field: "a", type: "quantitative" } },
      mark: { type: "bar", blend: "normal; position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 2147483647" },
    }), "a"],
  ];
  const pinnedSaid = [];
  const pinnedFailed = [];
  for (const [kind, title, text, label] of pinned) {
    const id = await personDoc(kind, title, text);
    await gotoReady(page, `${base}/r/${roomId}/docs/${id}`);
    const state = await page.waitForFunction(() => {
      const d = document.querySelector(".doc-drawing .drawing");
      const s = d?.getAttribute("data-drawing");
      return s && s !== "drawing" && s !== "redrawing" ? s : false;
    }, { timeout: T }).then((h) => h.jsonValue());
    if (state === "drawn") {
      await drawn(page, ".doc-drawing", label);
      try { await staysInItsBox(page, ".doc-drawing", title); } catch (e) { pinnedFailed.push(e.message); await page.keyboard.press("Escape"); }
    }
    pinnedSaid.push(`${title}: ${state}`);
  }
  // A sanitizer miss, simulated: fixed, full-screen, on top, in the host's own shadow root (inline and in a <style>),
  // on a drawing known to draw (the flowchart).
  await gotoReady(page, `${base}/r/${roomId}/docs/${flowId}`);
  await drawn(page, ".doc-drawing", "Hung on the wall");
  await page.$eval(".doc-drawing .drawing-host", (h) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("style", "position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647");
    const rect = document.createElementNS(ns, "rect");
    rect.setAttribute("width", "100%"); rect.setAttribute("height", "100%"); rect.setAttribute("fill", "#f2a541");
    svg.appendChild(rect);
    const style = document.createElement("style");
    style.textContent = ".frame{position:fixed!important;inset:0!important;z-index:2147483647!important;background:#ef6f8c!important}";
    h.shadowRoot.append(style, svg);
  });
  await page.screenshot({ path: join(outDir, "diagrams-contained-1440.png") });
  try { await staysInItsBox(page, ".doc-drawing", "a fixed full-screen layer put straight into the shadow root"); } catch (e) { pinnedFailed.push(e.message); }
  if (pinnedFailed.length) throw new Error(`pinned drawings (${pinnedSaid.join("; ")}):\n  ${pinnedFailed.join("\n  ")}`);
  log(`pinned over the page? ${pinnedSaid.join("; ")}: each paints only inside its box and the bell still answers; a fixed full-screen layer put straight into the shadow root stays in the box too`);
  quiet("pinned drawings");

  // Juno's Markdown doc with a fenced diagram and chart: both drawn in the preview, named for the doc.
  const mdId = await agentDoc("markdown", "Bracket plan", MARKDOWN);
  await gotoReady(page, `${base}/r/${roomId}/docs/${mdId}`);
  await page.waitForFunction(() => document.querySelector(".doc-preview .md h1")?.textContent === "Bracket plan", { timeout: T });
  const seqLabel = await drawn(page, ".doc-preview .md", "Slice and send");
  const lineLabel = await drawn(page, ".doc-preview .md", "Grams");
  if (seqLabel !== "Bracket plan diagram" || lineLabel !== "Bracket plan chart") throw new Error(`the drawings' names: ${seqLabel}, ${lineLabel}`);
  await drawingsAreSafe(page, "the Markdown doc's drawings");
  // SHOW SOURCE on the first drawing, then back.
  await clickText(page, ".doc-preview .drawing-switch", "SHOW SOURCE");
  await textIn(page, ".doc-preview .drawing-source", "participant J as Juno (agent)");
  await clickText(page, ".doc-preview .drawing-switch", "SHOW DRAWING");
  await drawn(page, ".doc-preview .md", "Slice and send");
  await page.$eval(".doc-preview", (el) => { el.scrollTop = 0; });
  // In the half-width preview at 1440 both drawings fit their boxes whole.
  const halves = await page.$$eval(".doc-preview .drawing-host", (hs) => hs.map((h) => { const f = h.shadowRoot.querySelector(".frame"); return { sw: f.scrollWidth, cw: f.clientWidth }; }));
  if (halves.some((x) => x.sw > x.cw + 1)) throw new Error(`1440 preview: a drawing overflows its box (${JSON.stringify(halves)})`);
  await page.screenshot({ path: join(outDir, "diagrams-markdown-1440.png") });
  log(`Juno's Markdown doc drew its fenced diagram ("${seqLabel}") and chart ("${lineLabel}") in the preview; SHOW SOURCE and back`);
  quiet("markdown drawings");

  // The phone: 390 px, touch.
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(page, `${base}/r/${roomId}/docs`);
  await clickText(page, "button", "+ NEW DOCUMENT");
  await page.waitForSelector(".docs-new input");
  await noSidewaysScroll(page, "new document 390");
  await fits(page, ".docs-kind-choice", "new document 390", 40);
  await page.screenshot({ path: join(outDir, "diagrams-new-kind-390.png") });
  await clickText(page, ".docs-new button", "CANCEL");

  await gotoReady(page, `${base}/r/${roomId}/docs/${flowId}`);
  await drawn(page, ".doc-drawing", "Hung on the wall");
  await noSidewaysScroll(page, "diagram 390");
  await fits(page, ".doc-pane-tabs .room-tab", "diagram 390", 40);
  await fits(page, ".doc-drawing", "diagram 390");
  // On the phone the wide flowchart keeps readable labels and scrolls sideways inside its own box (not the page).
  const narrow = await page.$eval(".doc-drawing .drawing-host", (h) => { const f = h.shadowRoot.querySelector(".frame"); return { sw: f.scrollWidth, cw: f.clientWidth }; });
  if (!(narrow.sw > narrow.cw)) throw new Error(`390: the wide flowchart was shrunk to fit instead of scrolling (${JSON.stringify(narrow)})`);
  await page.$eval(".doc-pane-tabs", (el) => el.scrollIntoView({ block: "start" }));
  await sleep(150);
  await page.screenshot({ path: join(outDir, "diagrams-diagram-390.png") });
  await page.tap(".doc-pane-tabs [role=tab]:nth-child(2)");
  await page.waitForSelector("textarea.doc-text", { visible: true });
  if (await page.$eval(".doc-drawing", (el) => el.getClientRects().length > 0)) throw new Error("390 SOURCE: the drawing shows beside the text");
  await page.tap(".doc-pane-tabs [role=tab]:nth-child(1)");
  await drawn(page, ".doc-drawing", "Hung on the wall");

  await gotoReady(page, `${base}/r/${roomId}/docs/${chartId}`);
  await drawn(page, ".doc-drawing", "Prints by month");
  await noSidewaysScroll(page, "chart 390");
  await page.$eval(".doc-pane-tabs", (el) => el.scrollIntoView({ block: "start" }));
  await sleep(150);
  await page.screenshot({ path: join(outDir, "diagrams-chart-390.png") });

  await gotoReady(page, `${base}/r/${roomId}/docs/${mdId}`);
  await editable(page);
  await clickText(page, ".doc-pane-tabs button", "PREVIEW");
  await drawn(page, ".doc-preview .md", "Slice and send");
  await drawn(page, ".doc-preview .md", "Grams");
  await noSidewaysScroll(page, "markdown 390");
  await fits(page, ".doc-preview .drawing-switch", "markdown 390", 40);
  await page.$eval(".doc-preview", (el) => el.scrollIntoView({ block: "start" }));
  await sleep(150);
  await page.screenshot({ path: join(outDir, "diagrams-markdown-390.png") });
  log("390 px (touch): the kinds, the diagram, the chart and the Markdown doc's drawings fit with no sideways scroll; DRAWING and SOURCE one at a time; switches 40 px tall");
  quiet("390 px");

  if (A.csp.length) throw new Error(`CSP reports:\n${A.csp.join("\n")}`);
  if (A.outside.length) throw new Error(`requests left 127.0.0.1: ${A.outside.join(", ")}`);
  // Expected console lines: the signed-out GET /me before sign-up (401). Anything else fails.
  const errs = A.errors.filter((e) => !/401 \(Unauthorized\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

let failed = false;
try {
  log(`screenshots go to ${outDir}${mockups ? ` (and ${SHOTS.join(", ")} to ${mockups})` : ""}`);
  await realFlow(await startReal());
  if (mockups) {
    mkdirSync(mockups, { recursive: true });
    for (const f of SHOTS) copyFileSync(join(outDir, f), join(mockups, f));
  }
  console.log(`DIAGRAMS PASS: under the site's CSP (no 'unsafe-eval': code from a string refused in the page and in the chart worker), nothing of the drawing code loaded before a drawing; + NEW DOCUMENT offers Markdown, Diagram and Chart; a Diagram drew its starter as role=img named for the doc, the keyboard reached DRAWING | SOURCE, a typed flowchart redrew beside its text, a dangling arrow showed the parser's error with its line marked over the source and drew again when finished; an agent's chart drew in the worker; data.url was refused in words and never fetched; a runaway chart was stopped at 8 s with the page answering; 201 connections were too big to draw; a hostile diagram drew with no link, script, on* or outside address; a Markdown doc's fenced diagram and chart drew, each named, with SHOW SOURCE; 390 and 1440 px fit; no request left 127.0.0.1, no CSP report, no page error. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("DIAGRAMS FAIL:", e instanceof Error ? e.stack : e);
  for (const b of browsers) {
    for (const p of await b.pages().catch(() => [])) {
      const seen = await p.evaluate(() => ({
        at: location.pathname,
        drawings: [...document.querySelectorAll(".drawing")].map((d) => `${d.getAttribute("data-drawing")}: ${d.querySelector(".drawing-words")?.textContent ?? ""}`),
        said: [...document.querySelectorAll(".doc-status, .doc-notice, .doc-stop, .board-error")].map((el) => el.textContent.trim()),
        csp: window.__csp,
      })).catch(() => undefined);
      if (seen) console.error("  page:", JSON.stringify(seen));
    }
  }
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
