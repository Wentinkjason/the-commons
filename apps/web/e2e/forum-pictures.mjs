// What: the browser check for pictures inline in forum posts (2026-12-10), against the REAL dev API (files on, its own
// PGlite and files folders): sign up; + NEW THREAD in GENERAL; type a paragraph, + PICTURE (the library input) mid-post,
// the picture uploads to READY and its line sits where the caret was; LEFT; type the next paragraphs below it; a second
// picture, CENTER; one more paragraph; POST THREAD. The thread draws: text, the LEFT picture with the next paragraph
// wrapping beside it (its box beside the text at 1440), text, the CENTER picture on its own line, text; the bytes come
// from the API. At 390 px the LEFT picture is full width (the phone fallback). The viewer opens on a tap.
// SIZE (2026-12-10): in PREVIEW the LEFT picture's corner handle is dragged with the mouse to about 30% of the column;
// the line reads width=NN mid-drag (live) and at the end, the preview draws that percent with the aspect ratio kept,
// the posted thread draws it at that width beside its paragraph, and at 390 px it is still full width.
// Screenshots: forum-pictures-{1440,390}.png (the screen), forum-pictures-post-{1440,390}.png (the whole post) and
// forum-pictures-resize-1440.png (the preview after the drag) and forum-pictures-size-row-390.png (a reply's row after
// its SIZE + tap: width=70) in FORUM_SHOTS_DIR (or a temp folder; the path is printed).
// Binds NO fixed ports (free ephemeral ports, the protected list skipped), throwaway Chrome profiles only (lib/chrome.mjs).
// Stops only what it started (the dev API child, by its own pid).
// Run:   node apps/web/e2e/forum-pictures.mjs   (needs Chrome at CHROME_PATH; builds the web app itself)
// Prints "FORUM PICTURES PASS" or "FORUM PICTURES FAIL: ...".
// Stale when: the composer's or the body's markup (.fx-newthread, .fx-pic-row, .fx-align, .fx-body, figure.fx-pic-*,
// .fx-pic-handle) changes.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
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
const outDir = process.env.FORUM_SHOTS_DIR || mkdtempSync(join(tmpdir(), "commons-forum-pictures-shots-"));
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 30_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[forum-pictures ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-fp-${label}-`)); temps.push(d); return d; };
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

async function startReal() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "src/dev-server.ts"], {
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: tmp("pglite"), FILES_DIR: tmp("files-dir"), PORT: String(apiPort), FILES_ENABLED: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !child.stopping) log(`api exited ${code}`, out.slice(-2000)); });
  children.push(child);
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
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
  log(`api :${apiPort} (files on) + preview :${webPort} up`);
  return base;
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(t)), { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

/** Two photos drawn by Chrome: a wide one (the arm on the bench) and a tall one (the gripper). */
async function makePictures(page) {
  const dir = tmp("pics");
  const made = await page.evaluate(async () => {
    async function draw(w, h, label, hue) {
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext("2d");
      const grad = g.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, `hsl(${hue} 45% 30%)`); grad.addColorStop(1, `hsl(${(hue + 60) % 360} 70% 60%)`);
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
      g.strokeStyle = "#f3e9d2"; g.lineWidth = Math.round(w / 60);
      g.beginPath(); g.moveTo(w * 0.2, h * 0.85); g.lineTo(w * 0.45, h * 0.45); g.lineTo(w * 0.75, h * 0.3); g.stroke();
      g.fillStyle = "#f3e9d2"; g.font = `${Math.round(h / 10)}px sans-serif`; g.fillText(label, w / 12, h / 6);
      const b = await c.convertToBlob({ type: "image/jpeg", quality: 0.9 });
      const bytes = new Uint8Array(await b.arrayBuffer());
      let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    }
    return { bench: await draw(1600, 1200, "base + shoulder", 210), grip: await draw(1200, 900, "gripper", 30) };
  });
  const files = { bench: join(dir, "bench.jpg"), grip: join(dir, "gripper.jpg") };
  writeFileSync(files.bench, Buffer.from(made.bench, "base64"));
  writeFileSync(files.grip, Buffer.from(made.grip, "base64"));
  return files;
}

const P1 = "Day one of the robot arm build. The base plate is 6 mm aluminium, drilled for the slewing bearing, with the shoulder servo bolted underneath.";
const P2 = "The shoulder joint took three tries. The first bracket flexed under load, so I doubled the gusset and moved the pivot 10 mm closer to the bearing. Now it holds a 2 kg test weight at full reach without sagging, and the servo stays cool after twenty minutes of sweeps. Next up is the elbow, which wants a belt reduction so the motor can sit back near the shoulder and keep the forearm light.";
const P3 = "Here is the gripper, printed in PETG with TPU pads.";
const P4 = "Next session: wiring the limit switches and the first homing routine.";

async function waitRowsReady(page, n) {
  await page.waitForFunction((k) => {
    const rows = [...document.querySelectorAll(".fx-newthread .fx-pic-row")];
    return rows.length === k && rows.every((r) => /READY/.test(r.querySelector(".fx-pic-state")?.textContent ?? ""));
  }, { timeout: 90_000 }, n);
}

/**
 * The whole first post in one picture: the page scrolls inside its own column, so the window is made tall enough for
 * the post (same width and touch, so nothing reloads), the shot taken, and the window put back.
 */
async function shootPost(page, name) {
  const vp = page.viewport();
  const h = await page.$eval(".fx-post", (p) => Math.ceil(p.getBoundingClientRect().bottom - p.getBoundingClientRect().top) + 400);
  await page.setViewport({ ...vp, height: Math.max(vp.height, h) });
  await page.waitForFunction(() => [...document.querySelectorAll(".fx-post .fx-body figure img")].every((i) => i.complete && i.naturalWidth > 0), { timeout: 15_000 });
  await page.$eval(".fx-post", (p) => p.scrollIntoView({ block: "start" }));
  await (await page.$(".fx-post")).screenshot({ path: join(outDir, name) });
  await page.setViewport(vp);
}

async function run(base) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp("chrome"),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: { width: 1440, height: 900 },
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });

  await gotoReady(page, `${base}/signup`);
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', "Jason");
  await page.type('input[type="email"]', `jason-fp-${Date.now()}@example.test`);
  await page.type('input[type="password"]', "forum-pictures-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
  const pics = await makePictures(page);

  await gotoReady(page, `${base}/forums/c/general`);
  await loadScreenGone(page);
  await clickText(page, "button", "NEW THREAD");
  await page.waitForSelector(".fx-newthread");
  await page.type('.fx-newthread input[aria-label="Title"]', "Robot arm build log");
  const box = '.fx-newthread textarea[aria-label="First post"]';
  await page.click(box);
  await page.keyboard.type(P1);
  await page.keyboard.press("Enter");
  // + PICTURE mid-post: the line goes in at the caret.
  await page.waitForSelector(".fx-newthread input[data-attach='library']");
  await (await page.$(".fx-newthread input[data-attach='library']")).uploadFile(pics.bench);
  await waitRowsReady(page, 1);
  await page.click(".fx-newthread .fx-pic-row .fx-align"); // LEFT
  await page.$eval(".fx-newthread .fx-pic-caption", (i) => i.focus());
  await page.keyboard.type("Base plate and shoulder");
  // Keep typing below the picture.
  await page.$eval(box, (t) => { t.focus(); t.setSelectionRange(t.value.length, t.value.length); });
  await page.keyboard.press("Enter");
  await page.keyboard.type(P2);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type(P3);
  await page.keyboard.press("Enter");
  await (await page.$(".fx-newthread input[data-attach='library']")).uploadFile(pics.grip);
  await waitRowsReady(page, 2);
  await page.$eval(box, (t) => { t.focus(); t.setSelectionRange(t.value.length, t.value.length); });
  await page.keyboard.press("Enter");
  await page.keyboard.type(P4);
  const text = await page.$eval(box, (t) => t.value);
  const order = text.split("\n").filter((l) => l.trim()).map((l) => (l.startsWith("![") ? l.replace(/\(file:[0-9a-f-]{36}\)/, "(file:ID)") : l.slice(0, 12)));
  log("the text before POST:", JSON.stringify(order));
  const want = [P1.slice(0, 12), "![Base plate and shoulder](file:ID){align=left}", P2.slice(0, 12), P3.slice(0, 12), "![](file:ID)", P4.slice(0, 12)];
  if (JSON.stringify(order) !== JSON.stringify(want)) throw new Error(`the composer's text is ${JSON.stringify(order)}, want ${JSON.stringify(want)}`);
  // PREVIEW draws the post before it goes.
  await clickText(page, ".fx-newthread button", "PREVIEW");
  await page.waitForSelector(".fx-newthread .fx-preview figure.fx-pic-left");
  // SIZE: grab the LEFT picture's corner with the mouse and drag it in to about 30% of the column.
  await page.waitForFunction(() => { const i = document.querySelector(".fx-newthread .fx-preview figure.fx-pic-left img"); return i && i.complete && i.naturalWidth > 0; }, { timeout: 15_000 });
  const before = await page.evaluate(() => {
    const body = document.querySelector(".fx-newthread .fx-preview .fx-body");
    const fig = body.querySelector("figure.fx-pic-left");
    fig.scrollIntoView({ block: "center" });
    return { w: fig.getBoundingClientRect().width, col: body.clientWidth, ratio: fig.querySelector("img").getBoundingClientRect().height / fig.querySelector("img").getBoundingClientRect().width };
  });
  const handle = await (await page.$(".fx-newthread .fx-preview figure.fx-pic-left .fx-pic-handle")).boundingBox();
  const hx = handle.x + handle.width / 2;
  const hy = handle.y + handle.height / 2;
  const dx = before.col * 0.3 - before.w;
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + dx / 2, hy, { steps: 6 });
  const mid = await page.$eval(box, (t) => /width=(\d+)/.exec(t.value)?.[1]); // live: the line changes during the drag
  await page.mouse.move(hx + dx, hy, { steps: 6 });
  await page.mouse.up();
  const sized = await page.evaluate(() => {
    const body = document.querySelector(".fx-newthread .fx-preview .fx-body");
    const img = body.querySelector("figure.fx-pic-left img").getBoundingClientRect();
    return { w: body.querySelector("figure.fx-pic-left").getBoundingClientRect().width, col: body.clientWidth, ratio: img.height / img.width, line: document.querySelector('.fx-newthread textarea[aria-label="First post"]').value.split("\n").find((l) => l.includes("Base plate")) };
  });
  const width = Number(/\{align=left width=(\d+)\}$/.exec(sized.line)?.[1]);
  if (!(width >= 27 && width <= 33)) throw new Error(`the drag wrote ${JSON.stringify(sized.line)} (want about width=30)`);
  if (!mid || Number(mid) <= width) throw new Error(`mid-drag the line read width=${mid} (want live, between ${Math.round((before.w / before.col) * 100)} and ${width})`);
  if (Math.abs(sized.w / sized.col - width / 100) > 0.02) throw new Error(`the preview draws ${sized.w} of ${sized.col} px for width=${width}`);
  if (Math.abs(sized.ratio - before.ratio) > 0.02) throw new Error(`the aspect ratio moved ${before.ratio} -> ${sized.ratio}`);
  await (await page.$(".fx-newthread .fx-preview")).screenshot({ path: join(outDir, "forum-pictures-resize-1440.png") });
  log(`corner drag: ${Math.round(before.w)} -> ${Math.round(sized.w)} px of ${sized.col} (width=${width}, mid-drag ${mid}), aspect kept; shot`);
  await clickText(page, "button", "POST THREAD");
  await page.waitForFunction(() => /^\/forums\/t\/[A-Z0-9]{8}/i.test(location.pathname), { timeout: T });
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll(".fx-post .fx-body figure img")];
    return imgs.length === 2 && imgs.every((i) => i.complete && i.naturalWidth > 0);
  }, { timeout: 30_000 });

  const layout = await page.evaluate(() => {
    const body = document.querySelector(".fx-post .fx-body");
    const kids = [...body.children].map((e) => (e.tagName === "FIGURE" ? e.className : "text"));
    const left = body.querySelector("figure.fx-pic-left").getBoundingClientRect();
    const wrapped = [...body.querySelectorAll(".fx-text")][1].getBoundingClientRect();
    const srcs = [...body.querySelectorAll("figure img")].map((i) => i.getAttribute("src"));
    return { kids, left: { x: left.x, w: left.width, top: left.top, bottom: left.bottom }, bodyW: body.getBoundingClientRect().width, textTop: wrapped.top, srcs, scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
  });
  if (JSON.stringify(layout.kids) !== JSON.stringify(["text", "fx-pic fx-pic-left fx-pic-sized", "text", "fx-pic fx-pic-center", "text"])) throw new Error(`1440: the body's order ${JSON.stringify(layout.kids)}`);
  if (Math.abs(layout.left.w / layout.bodyW - width / 100) > 0.02) throw new Error(`1440: the LEFT picture is ${layout.left.w} of ${layout.bodyW} px, not width=${width}`);
  if (!(layout.textTop < layout.left.bottom)) throw new Error("1440: the paragraph after the LEFT picture doesn't wrap beside it");
  if (!layout.srcs.every((s) => /^\/api\/v1\/files\/[0-9a-f-]{36}\/content$/.test(s))) throw new Error(`the pictures' addresses ${JSON.stringify(layout.srcs)}`);
  if (layout.scrollW > layout.innerW) throw new Error(`1440: sideways scroll ${layout.scrollW} > ${layout.innerW}`);
  await page.screenshot({ path: join(outDir, "forum-pictures-1440.png"), fullPage: true });
  await shootPost(page, "forum-pictures-post-1440.png");
  log(`1440: text, LEFT at width=${width} (${Math.round(layout.left.w)} px of ${Math.round(layout.bodyW)}, the next paragraph beside it), text, CENTER, text; shot`);

  // The viewer on a tap.
  await page.click(".fx-post figure.fx-pic-left .fx-pic-open");
  await page.waitForSelector(".viewer");
  await page.waitForFunction(() => { const i = document.querySelector(".viewer-stage img"); return i && i.complete && i.naturalWidth > 0; }, { timeout: 15_000 });
  const viewer = await page.evaluate(() => ({ count: document.querySelector(".viewer-count")?.textContent, who: [...document.querySelectorAll(".viewer-meta")].map((p) => p.textContent).join(" | "), buttons: [...document.querySelectorAll(".viewer-actions .btn")].map((b) => b.textContent) }));
  if (viewer.count !== "1 / 2" || viewer.buttons.includes("REMOVE")) throw new Error(`the viewer ${JSON.stringify(viewer)}`);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".viewer"));
  log(`the viewer: ${viewer.count}, ${viewer.who}, ${viewer.buttons.join(" / ")}`);

  // A phone: LEFT falls back to full width.
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await loadScreenGone(page);
  await page.waitForFunction(() => [...document.querySelectorAll(".fx-post .fx-body figure img")].every((i) => i.complete && i.naturalWidth > 0));
  const phone = await page.evaluate(() => {
    const body = document.querySelector(".fx-post .fx-body");
    const left = body.querySelector("figure.fx-pic-left");
    const cs = getComputedStyle(left);
    const bs = getComputedStyle(body);
    return {
      w: left.getBoundingClientRect().width, bodyW: body.clientWidth - parseFloat(bs.paddingLeft) - parseFloat(bs.paddingRight), float: cs.float,
      css: `${cs.width} m ${cs.marginLeft}/${cs.marginRight} body p ${bs.paddingLeft}/${bs.paddingRight}`, scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
    };
  });
  if (phone.float !== "none" || phone.w < phone.bodyW - 2) throw new Error(`390: the sized LEFT didn't fall back to full width ${JSON.stringify(phone)}`);
  if (phone.scrollW > phone.innerW) throw new Error(`390: sideways scroll ${phone.scrollW} > ${phone.innerW}`);
  await page.screenshot({ path: join(outDir, "forum-pictures-390.png"), fullPage: true });
  await shootPost(page, "forum-pictures-post-390.png");
  log(`390: LEFT is full width (${Math.round(phone.w)} of ${Math.round(phone.bodyW)} px, float ${phone.float}); shot`);

  // A reply on the phone: + opens the sheet (PHOTO LIBRARY / TAKE A PHOTO); a picture goes in mid-reply.
  await page.tap("#fx-reply");
  await page.keyboard.type("Elbow next.");
  await page.tap(".fx-composer .attach-plus");
  await page.waitForSelector(".attach-sheet");
  const rows = await page.$$eval(".attach-sheet-row", (bs) => bs.map((b) => b.textContent));
  if (JSON.stringify(rows) !== JSON.stringify(["PHOTO LIBRARY", "TAKE A PHOTO"])) throw new Error(`390: the sheet's rows ${JSON.stringify(rows)}`);
  const [chooser] = await Promise.all([page.waitForFileChooser(), page.tap(".attach-sheet-row")]);
  await chooser.accept([pics.grip]);
  await page.waitForFunction(() => /READY/.test(document.querySelector(".fx-composer .fx-pic-row .fx-pic-state")?.textContent ?? ""), { timeout: 90_000 });
  const reply = await page.$eval("#fx-reply", (t) => t.value);
  if (!/^Elbow next\.\n!\[\]\(file:[0-9a-f-]{36}\)\n?$/.test(reply)) throw new Error(`390: the reply's text ${JSON.stringify(reply)}`);
  log("390: + opened PHOTO LIBRARY / TAKE A PHOTO; the picture went in after the words");
  // SIZE on a phone without dragging: the row's + (44 px), the percent read out, the full-width hint.
  await page.tap(".fx-composer [aria-label='Bigger (picture 1)']");
  await page.waitForFunction(() => document.querySelector(".fx-composer .fx-size-now")?.textContent === "70%");
  const sizedReply = await page.$eval("#fx-reply", (t) => t.value);
  if (!/\(file:[0-9a-f-]{36}\)\{width=70\}/.test(sizedReply)) throw new Error(`390: + wrote ${JSON.stringify(sizedReply)}`);
  const hint = await page.$eval(".fx-composer .fx-pic-size-hint", (h) => h.textContent);
  await page.$eval(".fx-composer .fx-pics", (p) => p.scrollIntoView({ block: "center" }));
  await (await page.$(".fx-composer .fx-pics")).screenshot({ path: join(outDir, "forum-pictures-size-row-390.png") });
  log(`390: SIZE + made the reply's picture width=70 ("${hint}"); shot`);

  const errs = errors.filter((e) => !/401 \(Unauthorized\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

let failed = false;
try {
  await run(await startReal());
  console.log(`FORUM PICTURES PASS: a thread with a LEFT-wrapped and a CENTER picture placed mid-post, drawn in place from the real API, the viewer, the phone fallback and the phone's sheet (shots: ${join(outDir, "forum-pictures-1440.png")}, ${join(outDir, "forum-pictures-390.png")})`);
} catch (e) {
  failed = true;
  console.error("FORUM PICTURES FAIL:", e instanceof Error ? e.stack : e);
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
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
