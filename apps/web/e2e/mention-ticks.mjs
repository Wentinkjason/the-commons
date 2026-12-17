// What: browser check for Beta card #32, the boxes in the composer's @ list (the owner: "just a checkbox comes up next to
// each name so you can just click the checkbox and then send them all at once (the ones you want)"), against the REAL
// API. Avery owns a room with Blake Ash, Cora Sun and Avery's agent Scout Bot in it. At four widths Avery ticks all
// three and sends one message, and the POST that reaches the API carries exactly three `mentions` ids (two people and
// the agent); the server takes it (201) and the agent's id comes back in the message's agentMentions.
//   1440, mouse: a click on Blake's box, then "c" typed to filter (Blake stays ticked), Shift+Enter on Cora, the filter
//        changed to "sc", a click on Scout's box, then a click on ADD 3; Enter sends.
//   768, keyboard only: arrows and Shift+Enter tick all three (filtering between), Enter adds them with the lit name,
//        Enter sends. Escape first, on a list with a tick, closes it and adds nothing.
//   390 and 344, touch: a tap on each box (each box and ADD n at least 44 by 44 px), a tap on ADD 3, a tap on SEND.
//   Every width: the list and its footer inside the screen, nothing sideways; a single pick with nothing ticked (Enter
//   on the lit name) still puts in "@Name " at once.
// Why: every ticked name must be a mention by id (an agent is reached no other way); the screenshot is the thing the
// owner looks at. Shots mention-ticks-<width>.png (three ticked, the list open) and mention-ticks-<width>-sent.png in
// C:\Users\jason\.ren\commons\mentions\ (or MENTION_TICKS_OUT).
// How to tell it works: `node apps/web/e2e/mention-ticks.mjs` prints "MENTION TICKS PASS". On the code before the card
// there is no .mention-tick in the list and it fails at the first tick.
// How: like room-page.mjs it binds NO fixed port (the API's dev-server.ts on a fresh temp PGLITE_DIR, `vite preview` on
// free ports it picks, never a protected one), Chrome headless on throwaway profiles, and it stops only what it started.
// What makes it stale: the list's classes (.mentions, .mention-tick, .mention-name, .mentions-add, .mentions-status),
// the composer's SEND button, or the routes for rooms, invites, agents and messages moving.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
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
const outDir = process.env.MENTION_TICKS_OUT || "C:\\Users\\jason\\.ren\\commons\\mentions";
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8794, 8795, 8080, 8790, 8792, 8796]);

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[mention-ticks ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-mticks-${label}-`)); temps.push(d); return d; };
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

async function waitFor(url, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await sleep(300);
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
  return { label, browser, page, errors };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, name, email) {
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "mention-ticks-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);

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
  log(`api :${apiPort} (pid ${child.pid}) + preview :${webPort} up`);
  return { base };
}

// ------------------------------------------------------------------ helpers on the open list

const BOX = ".compose textarea";
const listOpen = (page) => page.waitForSelector(".mentions [role=option]", { visible: true });
const status = (page) => page.$eval(".mentions-status", (e) => e.textContent);
/** The <li> whose name reads `name` exactly. */
async function row(page, name) {
  const h = await page.waitForFunction((n) => [...document.querySelectorAll(".mentions [role=option]")].find((li) => li.querySelector(".mention-name")?.textContent === n), { timeout: T }, name);
  return h.asElement();
}
const checked = async (page, name) => (await row(page, name)).evaluate((li) => li.getAttribute("aria-checked"));

async function typeQuery(page, q) {
  // Replace the "@partial" after "hey " with "@" + q, by real keys.
  const v = await page.$eval(BOX, (t) => t.value);
  const at = v.lastIndexOf("@");
  for (let i = 0; i < v.length - at - 1; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type(q);
  await listOpen(page);
}

/** Arrow down until the lit option (aria-selected) is `name`; the box's aria-activedescendant must name it. */
async function lightUp(page, name) {
  for (let i = 0; i < 8; i++) {
    const lit = await page.evaluate(() => {
      const t = document.querySelector(".compose textarea");
      const id = t.getAttribute("aria-activedescendant");
      const li = document.querySelector(".mentions [aria-selected=true]");
      return { name: li?.querySelector(".mention-name")?.textContent, same: !!li && li.id === id };
    });
    if (!lit.same) throw new Error("the box's aria-activedescendant doesn't name the lit option");
    if (lit.name === name) return;
    await page.keyboard.press("ArrowDown");
  }
  throw new Error(`never lit ${name}`);
}

async function fits(page, what) {
  const r = await page.evaluate(() => {
    const m = document.querySelector(".mentions").getBoundingClientRect();
    return { top: m.top, bottom: m.bottom, left: m.left, right: m.right, w: innerWidth, h: innerHeight, sw: document.documentElement.scrollWidth };
  });
  if (r.top < 0 || r.left < 0 || r.right > r.w + 0.5 || r.bottom > r.h + 0.5) throw new Error(`${what}: the @ list runs off screen ${JSON.stringify(r)}`);
  if (r.sw > r.w) throw new Error(`${what}: the page scrolls sideways (${r.sw} > ${r.w})`);
}

async function clearBox(page) {
  await page.click(BOX);
  await page.keyboard.down("Control"); await page.keyboard.press("a"); await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
}

// ------------------------------------------------------------------ one width

async function round(A, base, roomId, ids, width) {
  const page = A.page;
  const touch = width < 700;
  const height = { 344: 740, 390: 844, 768: 1024, 1440: 900 }[width];
  await page.setViewport({ width, height, isMobile: touch, hasTouch: touch });
  await gotoReady(page, `${base}/r/${roomId}`);
  await page.waitForSelector(BOX);
  if (touch && !(await page.evaluate(() => matchMedia("(pointer: coarse)").matches))) throw new Error(`${width}: the page doesn't see a touch screen`);
  const posts = [];
  const onReq = (req) => { if (req.method() === "POST" && req.url().endsWith(`/api/v1/rooms/${roomId}/messages`)) posts.push(JSON.parse(req.postData() ?? "{}")); };
  page.on("request", onReq);
  try {
    // 0. A single pick with nothing ticked is still one key: Enter on the lit name.
    await clearBox(page);
    await page.keyboard.type("@cor");
    await listOpen(page);
    await page.keyboard.press("Enter");
    await page.waitForFunction((s) => document.querySelector(s).value === "@Cora Sun ", { timeout: 3000 }, BOX)
      .catch(async () => { throw new Error(`${width}: a single pick reads "${await page.$eval(BOX, (t) => t.value)}"`); });
    await clearBox(page);

    const body = `hey team ${width}`;
    await page.keyboard.type("hey @");
    await listOpen(page);
    const hint = await status(page);
    const wantHint = touch ? "Tick the boxes to add several at once." : "Tick boxes, or Shift+Enter, to add several at once.";
    if (hint !== wantHint) throw new Error(`${width}: the list's footer says "${hint}", want "${wantHint}"`);

    if (width === 768) {
      // Escape on a list with a tick: closed, nothing added, and the tick is gone when it opens again.
      await lightUp(page, "Blake Ash");
      await page.keyboard.down("Shift"); await page.keyboard.press("Enter"); await page.keyboard.up("Shift");
      if ((await checked(page, "Blake Ash")) !== "true") throw new Error("768: Shift+Enter didn't tick Blake");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".mentions"), { timeout: 3000 });
      if ((await page.$eval(BOX, (t) => t.value)) !== "hey @") throw new Error("768: Escape added something");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("@");
      await listOpen(page);
      if ((await checked(page, "Blake Ash")) !== "false") throw new Error("768: the tick outlived Escape");
      // Keyboard only: Shift+Enter on each lit name, the filter typed between.
      await lightUp(page, "Blake Ash");
      await page.keyboard.down("Shift"); await page.keyboard.press("Enter"); await page.keyboard.up("Shift");
      await typeQuery(page, "c");
      await lightUp(page, "Cora Sun");
      await page.keyboard.down("Shift"); await page.keyboard.press("Enter"); await page.keyboard.up("Shift");
      await typeQuery(page, "sc");
      await lightUp(page, "Scout Bot");
      await page.keyboard.down("Shift"); await page.keyboard.press("Enter"); await page.keyboard.up("Shift");
    } else if (touch) {
      for (const [q, name] of [["", "Blake Ash"], ["c", "Cora Sun"], ["sc", "Scout Bot"]]) {
        if (q) await typeQuery(page, q);
        const tick = await (await row(page, name)).$(".mention-tick");
        const b = await tick.boundingBox();
        if (b.width < 44 || b.height < 44) throw new Error(`${width}: ${name}'s box is ${b.width}x${b.height}, under 44 px`);
        await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
        await page.waitForFunction((n) => [...document.querySelectorAll(".mentions [role=option]")].find((li) => li.querySelector(".mention-name")?.textContent === n)?.getAttribute("aria-checked") === "true", { timeout: 3000 }, name)
          .catch(() => { throw new Error(`${width}: a tap on ${name}'s box didn't tick it`); });
      }
    } else {
      await (await (await row(page, "Blake Ash")).$(".mention-tick")).click();
      await typeQuery(page, "c");
      await lightUp(page, "Cora Sun");
      await page.keyboard.down("Shift"); await page.keyboard.press("Enter"); await page.keyboard.up("Shift");
      await typeQuery(page, "sc");
      await (await (await row(page, "Scout Bot")).$(".mention-tick")).click();
    }
    const said = await status(page);
    if (said !== "3 ticked: Blake Ash, Cora Sun, Scout Bot.") throw new Error(`${width}: the footer says "${said}"`);
    if ((await checked(page, "Scout Bot")) !== "true") throw new Error(`${width}: Scout isn't shown ticked`);
    // The filter emptied again: all three still ticked, side by side (the shot the owner looks at).
    await typeQuery(page, "");
    for (const n of ["Blake Ash", "Cora Sun", "Scout Bot"]) if ((await checked(page, n)) !== "true") throw new Error(`${width}: ${n} lost its tick when the filter changed`);
    await fits(page, `${width}px`);
    await page.screenshot({ path: join(outDir, `mention-ticks-${width}.png`) });

    // One press adds all three (by keyboard: Enter on a ticked name adds it with the others).
    if (width === 768) { await lightUp(page, "Scout Bot"); await page.keyboard.press("Enter"); }
    else {
      const add = await page.waitForSelector(".mentions-add");
      const label = await add.evaluate((b) => b.textContent);
      if (label !== "ADD 3") throw new Error(`${width}: the add button reads "${label}"`);
      const b = await add.boundingBox();
      if (touch) {
        if (b.width < 44 || b.height < 44) throw new Error(`${width}: ADD 3 is ${b.width}x${b.height}, under 44 px`);
        await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
      } else await add.click();
    }
    await page.waitForFunction((s) => document.querySelector(s).value === "hey @Blake Ash @Cora Sun @Scout Bot ", { timeout: 3000 }, BOX)
      .catch(async () => { throw new Error(`${width}: after the add the box reads "${await page.$eval(BOX, (t) => t.value)}"`); });
    // The composer puts the caret after the names on the next frame (as for a single pick); a person never types faster.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.keyboard.type(body.slice(4)); // "team <width>"
    if (touch) {
      const send = await page.$("button.send");
      const b = await send.boundingBox();
      await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    } else await page.keyboard.press("Enter");
    const text = `hey @Blake Ash @Cora Sun @Scout Bot ${body.slice(4)}`;
    await page.waitForFunction((t) => [...document.querySelectorAll(".feed article.msg .body")].some((b) => b.textContent === t), { timeout: T }, text)
      .catch(async () => {
        await page.screenshot({ path: join(outDir, `mention-ticks-${width}-fail.png`) });
        const seen = await page.evaluate(() => ({ box: document.querySelector(".compose textarea")?.value, err: document.querySelector(".compose-error")?.textContent, last: [...document.querySelectorAll(".feed .body")].slice(-1).map((b) => b.textContent) }));
        throw new Error(`${width}: "${text}" never reached the feed ${JSON.stringify(seen)} posts ${JSON.stringify(posts)}`);
      });
    await sleep(300);
    const post = posts.find((p) => p.body === text);
    if (!post) throw new Error(`${width}: no POST with "${text}" (saw ${JSON.stringify(posts)})`);
    const want = [{ type: "user", id: ids.blake }, { type: "user", id: ids.cora }, { type: "agent", id: ids.scout }];
    if (JSON.stringify(post.mentions) !== JSON.stringify(want)) throw new Error(`${width}: the POST's mentions are ${JSON.stringify(post.mentions)}, want ${JSON.stringify(want)}`);
    const page1 = await api(page, "GET", `rooms/${roomId}/messages`);
    const list = page1.body?.messages ?? page1.body?.items ?? page1.body;
    const mine = Array.isArray(list) ? list.find((m) => m.body === text) : undefined;
    if (!mine || JSON.stringify(mine.agentMentions) !== JSON.stringify([ids.scout])) throw new Error(`${width}: the stored message reads ${JSON.stringify(mine ?? page1.body).slice(0, 400)}`);
    await page.screenshot({ path: join(outDir, `mention-ticks-${width}-sent.png`) });
    log(`${width}px ${width === 768 ? "keyboard" : touch ? "touch" : "mouse"}: three ticked (filtered between), one press added "@Blake Ash @Cora Sun @Scout Bot", the POST carried ${JSON.stringify(post.mentions.map((m) => m.type))} ids, agentMentions [Scout]`);
  } finally {
    page.off("request", onReq);
  }
}

async function realFlow({ base }) {
  const stamp = Date.now();
  const A = await browserAt("a", { width: 1440, height: 900 });
  const B = await browserAt("b", { width: 1024, height: 800 });
  const C = await browserAt("c", { width: 1024, height: 800 });
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, "Blake Ash", `blake-${stamp}@example.test`);
  await gotoReady(C.page, `${base}/signup`);
  await signup(C.page, "Cora Sun", `cora-${stamp}@example.test`);
  const room = await api(A.page, "POST", "rooms", { name: "crew" });
  if (room.status !== 201) throw new Error(`room: ${JSON.stringify(room)}`);
  const roomId = room.body.id;
  for (const who of [B, C]) {
    const inv = await api(A.page, "POST", `rooms/${roomId}/invites`, {});
    const acc = await api(who.page, "POST", `invites/${inv.body.code}/accept`);
    if (acc.status !== 200 && acc.status !== 201) throw new Error(`accept: ${JSON.stringify(acc)}`);
  }
  const made = await api(A.page, "POST", "agents", { name: "Scout Bot" });
  if (made.status !== 201) throw new Error(`agent: ${JSON.stringify(made)}`);
  const added = await api(A.page, "POST", `rooms/${roomId}/agents`, { agentId: made.body.agent.id });
  if (added.status !== 200 && added.status !== 201) throw new Error(`add agent: ${JSON.stringify(added)}`);
  const ids = {
    blake: (await api(B.page, "GET", "me")).body.id,
    cora: (await api(C.page, "GET", "me")).body.id,
    scout: made.body.agent.id,
  };
  log(`Avery owns #crew with Blake Ash, Cora Sun and the agent Scout Bot`);
  await B.browser.close();
  await C.browser.close();
  for (const w of [1440, 768, 390, 344]) await round(A, base, roomId, ids, w);
  const errs = A.errors.filter((e) => !/401 \(Unauthorized\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

let failed = false;
try {
  mkdirSync(outDir, { recursive: true });
  log(`screenshots go to ${outDir}`);
  await realFlow(await startReal());
  console.log("MENTION TICKS PASS: at 1440 (mouse), 768 (keyboard), 390 and 344 (touch, 44 px boxes and ADD 3) three names ticked in the @ list with the filter typed between, one press added them, and the POST reached the API with three mention ids (two people and an agent; agentMentions holds the agent); a single pick is still one Enter; Escape adds nothing and drops the tick");
} catch (e) {
  failed = true;
  console.error("MENTION TICKS FAIL:", e instanceof Error ? e.stack : e);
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
