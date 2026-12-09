// What: browser check for PHASE3-SPEC B6, card comments in the browser, against the REAL API, plus mock mode. Two
// people share a room and its board; the room also holds two of Avery's agents, Scout (scope `mentions`) and Atlas
// (scope `full`). Avery opens a card: the COMMENTS section says the 4,000 limit in words and offers a MENTION list of
// people and agents in two named groups, never herself. She posts a comment that mentions Blake (what is sent is his
// id): Blake's board, a second session, shows "1 comment" under the card with no reload and his bell says who mentioned
// him on which card. He opens the card from the bell and Avery's next comment arrives in his open dialog live. Avery
// picks Scout: the picker says "Mentioning lets this agent read this card and its comments." before anything is sent
// (and not for Atlas, on `full`); the sentence is checked for truth with Scout's own key: its GET of the card and of
// its comments is 404 before and 200 after, and 404 again once she DELETEs that comment, which then reads "This
// comment was removed." for both people. EDIT changes her text and marks it "edited" for both. Blake has EDIT and
// DELETE on his own comment only; Avery, the room's owner, has DELETE on his. A comment that looks like HTML is text.
// Typed text asks before the dialog closes, and a reload with typed text asks first and brings the text back. Atlas posts four comments with its own key: both dialogs say "Waiting for
// a person", the API refuses its fifth with those words, and the note goes when Blake comments. The keyboard alone
// posts a comment. At Jason's five widths (344, 390, 768, 1024, 1440) and on Blake's phone (390, touch) the board with
// its comment counts and the dialog with the thread and the composer never scroll sideways, and every button, the list
// and the text box are at least 40 px tall (44 on the phone). Mock mode: post with a mention, the sentence, edit,
// delete, the count, by the mock's rules.
// B6 followers (2026-12-03, the owner's first use): a line under the box says who a comment reaches; COMMENT with the
// box empty says "Write something first." and, with a member picked, "Write something first: a mention is sent with a
// comment." and sends nothing; each picked name carries "<name> will be told when you press COMMENT."; and Avery, who
// made card #2 and has no comment on it and no assignment, sees her bell light with "Blake commented on card #2" when
// Blake comments there naming nobody (review 2026-12-03: on card #1 she is also an earlier commenter, which proved
// nothing about the maker). The same words are checked at the five widths, on Blake's phone and in mock mode.
// Why: B6's "done" is this check (the rules themselves are tested in apps/api/src/boards/comments.test.ts and
// comments-live.test.ts, the page's words in live/comments.test.ts, the mock in api/mock-boards.test.ts).
// How: as cards.mjs and assignees.mjs: NO fixed port (the API on a fresh temp PGLITE_DIR and `vite preview` on free
// ephemeral ports it picks, never a protected one); Chrome headless on throwaway profiles, launched only through
// lib/chrome.mjs (loaded by lib/load-screen.mjs); at the end it stops only the processes it started, by pid, and
// removes its temp folders. The agents are made and brought into the room through the API from Avery's signed-in page.
// Run:   node apps/web/e2e/card-comments.mjs              (needs Chrome at CHROME_PATH; builds the web app itself)
//        node apps/web/e2e/card-comments.mjs --mockups    (also copy card-comments-desktop.png and card-comments-phone.png to docs/mockups)
// Output: card-comments-desktop.png, card-comments-phone.png, card-comments-refusal.png,
// card-comments-phone-refusal.png and card-comments-<width>.png in a temp folder whose path
// is printed (kept); with --mockups the first two are also written to docs/mockups. Prints "CARD COMMENTS PASS: ..." or
// "CARD COMMENTS FAIL: ...".
// Stale when: the labels change (selectors are aria-labels, button text and the page's classes) or the sentences change
// (live/comments.ts MENTION_SCOPE_SENTENCE, COMMENT_LIMIT_WORDS, WAITING_WORDS, REMOVED_WORDS, REACH_WORDS, toldWords,
// WRITE_FIRST, WRITE_FIRST_MENTION), or who the API tells of a comment (boards/comments.ts, the followers).
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const mockups = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : undefined;
const outDir = mkdtempSync(join(tmpdir(), "commons-card-comments-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const SENTENCE = "Mentioning lets this agent read this card and its comments.";
const LIMIT = "A comment can be up to 4,000 characters.";
const REMOVED = "This comment was removed.";
const WAITING = "Waiting for a person";
/** The card's line when its run trips (2026-12-05, packages/shared cardWaitingWords(4)). */
const CARD_WAITING = "Agents are waiting for a person: 4 agent comments in a row on this card. Any person's comment here lets them comment again.";
// B6 followers (2026-12-03): live/comments.ts REACH_WORDS, WRITE_FIRST, WRITE_FIRST_MENTION.
const REACH = "A comment reaches the card's maker, everyone with a comment still here, anyone assigned, and anyone you mention.";
const WRITE_FIRST = "Write something first.";
const WRITE_FIRST_MENTION = "Write something first: a mention is sent with a comment.";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[card-comments ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-card-comments-${label}-`)); temps.push(d); return d; };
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

async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`), // throwaway profile, never the owner's
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  // Every frame the app's socket receives, kept in window.__ws, so the check can wait for the room's subscription.
  await page.evaluateOnNewDocument(() => {
    window.__ws = [];
    const Real = window.WebSocket;
    window.WebSocket = class extends Real {
      constructor(...a) {
        super(...a);
        this.addEventListener("message", (m) => { try { window.__ws.push(JSON.parse(m.data)); } catch { /* not JSON */ } });
      }
    };
  });
  const errors = [];
  // A reload or a navigation with a comment typed and not sent asks first (beforeunload): leave, and count it. Any other
  // dialog is a failure (the app shows none of its own).
  const asked = [];
  page.on("dialog", (d) => {
    if (d.type() === "beforeunload") asked.push(d.type());
    else errors.push(`dialog: ${d.type()} ${d.message()}`);
    void d.accept().catch(() => undefined);
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors, asked };
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => (el.textContent?.trim() === t || el.textContent?.includes(t)) && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

async function signup(page, name, email) {
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "card-comments-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

async function noSidewaysScroll(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen at ${fit.w}px (${JSON.stringify(fit)})`);
}

/** Every element matching `sel` (at least one) has a size and lies wholly across the viewport; `minHeight` when given. */
async function across(page, sel, what, minHeight = 0) {
  const boxes = await page.$$eval(sel, (els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, h: b.height, w: innerWidth, vis: b.width > 0 && b.height > 0 };
  }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const r of boxes) {
    if (!r.vis) throw new Error(`${what}: ${sel} has no size`);
    if (r.l < -0.5 || r.r > r.w + 0.5) throw new Error(`${what}: ${sel} at [${r.l},${r.r}] outside 0..${r.w}`);
    if (r.h < minHeight - 0.5) throw new Error(`${what}: ${sel} is ${r.h}px tall, under ${minHeight}`);
  }
}

const textIn = (page, sel, text) =>
  page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((el) => el.textContent?.includes(t)), { timeout: T }, sel, text);
const subscribed = (page, roomId) =>
  page.waitForFunction((id) => window.__ws.some((f) => f.op === "subscribed" && Array.isArray(f.roomIds) && f.roomIds.includes(id)), { timeout: T }, roomId);

/** Tab from the top of the page until the focused element matches `want` (aria-label or text), at most `max` presses. */
async function tabTo(page, want, max = 200) {
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  const seen = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const here = await page.evaluate(() => {
      const el = document.activeElement;
      return el ? (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.textContent || "").trim() : "";
    });
    seen.push(here);
    if (here === want) return seen;
  }
  throw new Error(`keyboard: "${want}" not reached in ${max} Tabs (saw: ${seen.join(" | ")})`);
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

/** + CARD in the named column, type the title, ADD; resolves when the card shows in that column. */
async function addCard(page, column, title) {
  // Wait for the button before clicking it: on a busy machine the board can still be drawing its columns when
  // this runs (2026-12-03 10:24, assignees.mjs failed here with "No element found" while a builder ran npm ci;
  // the same first-run failure was seen once on 12/3 06:38 with its message lost).
  await page.waitForSelector(`button[aria-label="Add a card to ${column}"]`, { timeout: T });
  await page.click(`button[aria-label="Add a card to ${column}"]`);
  await page.waitForSelector(".card-add input");
  await page.type(".card-add input", title);
  await page.click(".card-add button[type=submit]");
  await page.waitForFunction((col, t) => {
    const box = [...document.querySelectorAll(".board-col")].find((c) => c.querySelector(".col-name")?.textContent === col);
    return box && [...box.querySelectorAll(".card-chip-title")].some((e) => e.textContent === t);
  }, { timeout: T }, column, title);
}

/** One API call from a signed-in page (its cookie, the write header): {status, json}. Setup only, never the thing checked. */
const call = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, {
    method: m, credentials: "include",
    headers: { "x-commons": "1", ...(b ? { "content-type": "application/json" } : {}) }, ...(b ? { body: JSON.stringify(b) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}, method, path, body);

// ---------------------------------------------------------------- the COMMENTS section

/** The MENTION list in the open card dialog: its groups, and each option's value and words. */
const choicesIn = (page) => page.$$eval(".modal .comment-mention select optgroup", (groups) => groups.map((g) => ({
  group: g.label, options: [...g.querySelectorAll("option")].map((o) => ({ value: o.value, text: o.textContent })),
})));
/** Pick the option whose words start with `name` in the MENTION list. */
async function pick(page, name) {
  await page.waitForSelector(".modal .comment-mention select");
  const all = (await choicesIn(page)).flatMap((g) => g.options);
  const hit = all.find((o) => o.text === name || o.text.startsWith(`${name} (`));
  if (!hit) throw new Error(`MENTION has no "${name}" (it has: ${all.map((o) => o.text).join(" | ")})`);
  await page.select(".modal .comment-mention select", hit.value);
  return hit;
}
const noteShown = (page) => page.evaluate(() => document.querySelector(".modal .comment-note")?.textContent ?? null);
/** COMMENT's refusal by the box, and the line under the first picked name (B6 followers, 2026-12-03). */
const refusalShown = (page) => page.evaluate(() => document.querySelector(".modal .comment-refusal")?.textContent ?? null);
const toldShown = (page) => page.evaluate(() => document.querySelector(".modal .comment-pick-told")?.textContent ?? null);
/** The thread as the dialog shows it, oldest first: each comment's author, kind, text and marks. */
const thread = (page) => page.$$eval(".modal .comment", (rows) => rows.map((r) => ({
  author: r.querySelector(".comment-author")?.textContent, kind: r.querySelector(".comment-kind")?.textContent,
  body: r.querySelector(".comment-body")?.textContent, edited: !!r.querySelector(".comment-edited"),
  removed: r.classList.contains("comment-removed"), mentions: r.querySelector(".comment-mentions")?.textContent ?? null,
  buttons: [...r.querySelectorAll(".comment-act")].map((b) => b.textContent),
})));
/** Wait until the thread's texts are exactly `want`, oldest first. */
const bodiesAre = (page, want) => page.waitForFunction((w) => {
  const got = [...document.querySelectorAll(".modal .comment .comment-body")].map((e) => e.textContent);
  return JSON.stringify(got) === JSON.stringify(w);
}, { timeout: T }, want).catch(async (e) => { throw new Error(`thread is ${JSON.stringify((await thread(page)).map((c) => c.body))}, wanted ${JSON.stringify(want)} (${e.message})`); });
/** Type a comment into the composer and press COMMENT (a click, or a tap on a touch screen). */
async function post(page, text, tap = false) {
  await page.waitForSelector(".modal .comment-form textarea");
  await page.type(".modal .comment-form textarea", text);
  await page.waitForFunction(() => !document.querySelector(".modal .comment-send")?.disabled, { timeout: T });
  if (tap) await page.tap(".modal .comment-send"); else await page.click(".modal .comment-send");
  await page.waitForFunction(() => document.querySelector(".modal .comment-form textarea")?.value === "", { timeout: T });
}
/** Press the button `act` (EDIT or DELETE) on the comment whose text is `body`. */
async function act(page, body, name) {
  const h = await page.waitForFunction((b, n) => {
    const row = [...document.querySelectorAll(".modal .comment")].find((r) => r.querySelector(".comment-body")?.textContent === b);
    return row && [...row.querySelectorAll(".comment-act")].find((x) => x.textContent === n && !x.disabled);
  }, { timeout: T }, body, name);
  await h.asElement().click();
}
/** The "n comments" line under the card titled `title` on the board (null when there is none). */
const boardCountIs = (page, title, want) => page.waitForFunction((t, w) => {
  const card = [...document.querySelectorAll(".col-card")].find((c) => c.querySelector(".card-chip-title")?.textContent === t);
  return !!card && (card.querySelector(".card-chip-comments")?.textContent ?? null) === w;
}, { timeout: T }, title, want);
const waitingShown = (page) => page.evaluate(() => document.querySelector(".modal .comment-waiting")?.textContent ?? null);

async function realFlow({ base }) {
  const stamp = Date.now();
  const roomName = `talk room ${String(stamp).slice(-4)}`;
  const A = await browserAt("avery", { width: 1440, height: 900 });
  const B = await browserAt("blake", { width: 1440, height: 900 });

  // Avery makes a room and invites Blake.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  await clickText(A.page, "button", "+ NEW ROOM");
  await A.page.type('input[aria-label="Room name"]', roomName);
  await clickText(A.page, "button", "CREATE");
  await A.page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  const roomId = A.page.url().split("/r/")[1];
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await clickText(A.page, "button", "+ INVITE");
  await clickText(A.page, "button", "MAKE LINK"); // M1 (2026-12-05): the popover says the 7 day / 25 use defaults first
  await A.page.waitForSelector(".invite-link");
  const link = await A.page.$eval(".invite-link", (el) => el.value);
  await A.page.click('button[aria-label="Close"]');
  await gotoReady(B.page, link.replace(/^https?:\/\/[^/]+/, base));
  await clickText(B.page, "a", "MAKE AN ACCOUNT");
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  await B.page.waitForFunction(() => location.pathname.startsWith("/invite/"));
  await clickText(B.page, "button", "JOIN ROOM");
  await B.page.waitForFunction((id) => location.pathname === `/r/${id}`, {}, roomId);

  // Avery's two agents, brought into the room through the API: Scout reads only what is addressed to it, Atlas everything.
  const agents = {};
  for (const [name, scope] of [["Scout", "mentions"], ["Atlas", "full"]]) {
    const made = await call(A.page, "POST", "agents", { name: `${name} ${String(stamp).slice(-5)}` });
    if (made.status !== 201) throw new Error(`make agent ${name}: ${made.status} ${JSON.stringify(made.json)}`);
    const id = made.json.agent.id;
    const added = await call(A.page, "POST", `rooms/${roomId}/agents`, { agentId: id });
    if (added.status !== 201) throw new Error(`add agent ${name}: ${added.status} ${JSON.stringify(added.json)}`);
    const scoped = await call(A.page, "PATCH", `rooms/${roomId}/agents/${id}`, { scope });
    if (scoped.status !== 200) throw new Error(`scope agent ${name}: ${scoped.status} ${JSON.stringify(scoped.json)}`);
    agents[name] = { id, key: made.json.key, name: made.json.agent.name };
  }
  /** What Scout's own key reads: the card's and its comments' HTTP status (the sentence's promise, from the agent's side). */
  const scoutReads = async (cardId) => {
    const get = (path) => fetch(`${base}/api/v1/${path}`, { headers: { authorization: `Bearer ${agents.Scout.key}` } });
    return [(await get(`cards/${cardId}`)).status, (await get(`cards/${cardId}/comments`)).status].join(",");
  };
  /** A comment posted with Atlas's own key: {status, error}. */
  const atlasSays = async (cardId, body) => {
    const res = await fetch(`${base}/api/v1/cards/${cardId}/comments`, {
      method: "POST", headers: { authorization: `Bearer ${agents.Atlas.key}`, "content-type": "application/json" }, body: JSON.stringify({ body }),
    });
    return { status: res.status, error: res.ok ? undefined : (await res.json()).error };
  };

  // Avery makes a board and two cards; both people on the board (Blake's page must not reload from here on).
  await gotoReady(A.page, `${base}/r/${roomId}/board`);
  await clickText(A.page, "button", "+ NEW KANBAN BOARD");
  await A.page.waitForSelector(".board-form input");
  await A.page.type(".board-form input", "Talk");
  await A.page.click(".board-form button[type=submit]");
  await A.page.waitForFunction((id) => new RegExp(`^/r/${id}/board/[0-9a-f-]{36}$`).test(location.pathname), {}, roomId);
  const boardId = A.page.url().split("/board/")[1];
  await addCard(A.page, "To do", "Fix the hinge");
  await addCard(A.page, "To do", "Order the screws");
  const hrefs = await A.page.$$eval(".board-card", (els) => els.map((el) => [el.querySelector(".card-chip-title").textContent, el.getAttribute("href")]));
  const cardHref = hrefs.find(([t]) => t === "Fix the hinge")[1];
  const cardId = cardHref.split("/card/")[1];
  await gotoReady(B.page, `${base}/r/${roomId}/board/${boardId}`);
  await textIn(B.page, ".board-name", "Talk");
  await subscribed(B.page, roomId);
  await B.page.evaluate(() => { window.__noReload = true; });
  await boardCountIs(B.page, "Fix the hinge", null);
  const stillLoaded = async () => { if (!(await B.page.evaluate(() => window.__noReload === true))) throw new Error("Blake's page reloaded"); };
  log(`Avery and Blake on board ${boardId} in #${roomName}; agents ${agents.Scout.name} (mentions) and ${agents.Atlas.name} (full) in the room`);

  // Avery opens the card: no comments yet; the limit is said in words; the MENTION list tells people and agents apart.
  await A.page.click(`a.board-card[href="${cardHref}"]`);
  await A.page.waitForSelector('.modal[role="dialog"] .card-comments');
  await textIn(A.page, ".modal .card-comments", "No comments yet.");
  await textIn(A.page, ".modal .comment-limit", LIMIT);
  const groups = await choicesIn(A.page);
  if (JSON.stringify(groups.map((g) => g.group)) !== JSON.stringify(["People", "Agents"])) throw new Error(`MENTION groups: ${JSON.stringify(groups)}`);
  const words = groups.map((g) => g.options.map((o) => o.text));
  if (JSON.stringify(words[0]) !== JSON.stringify(["Blake"])) throw new Error(`People (never myself): ${words[0]}`);
  if (JSON.stringify(words[1]) !== JSON.stringify([`${agents.Atlas.name} (agent of Avery)`, `${agents.Scout.name} (agent of Avery)`])) throw new Error(`Agents: ${words[1]}`);
  if (await A.page.$eval(".modal .comment-mention-add", (b) => !b.disabled)) throw new Error("ADD MENTION is pressable with nobody picked");
  // Who a comment reaches, in one line under the box (B6 followers, 2026-12-03).
  await textIn(A.page, ".modal .comment-reach", REACH);
  const sent = [];
  A.page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith(`/cards/${cardId}/comments`)) sent.push(r.postData()); });
  // COMMENT with nothing written is never a silent nothing: it says so by the box, and sends nothing.
  await A.page.click(".modal .comment-send");
  await A.page.waitForFunction((w) => document.querySelector(".modal .comment-refusal")?.textContent === w, { timeout: T }, WRITE_FIRST)
    .catch(async () => { throw new Error(`COMMENT with nothing typed said: ${await refusalShown(A.page)}`); });

  // Post, mentioning a person: no sentence for a person; the id is what is sent.
  const blakeChoice = await pick(A.page, "Blake");
  if (await noteShown(A.page)) throw new Error("the scope sentence showed for a person");
  await A.page.click(".modal .comment-mention-add");
  await A.page.waitForSelector(".modal .comment-pick");
  const chip = await A.page.$eval(".modal .comment-pick", (el) => `${el.querySelector(".comment-pick-name").textContent}: ${el.querySelector(".comment-pick-kind").textContent}`);
  if (chip !== "Blake: person") throw new Error(`the picked mention reads "${chip}"`);
  // Picking is not sending: the line under the name says when Blake is told, and COMMENT with an empty box refuses in
  // words (the owner took ADD MENTION for a sent mention, 2026-12-03).
  if ((await toldShown(A.page)) !== "Blake will be told when you press COMMENT.") throw new Error(`under the picked name: ${await toldShown(A.page)}`);
  await A.page.click(".modal .comment-send");
  await A.page.waitForFunction((w) => document.querySelector(".modal .comment-refusal")?.textContent === w, { timeout: T }, WRITE_FIRST_MENTION)
    .catch(async () => { throw new Error(`COMMENT with a mention and nothing typed said: ${await refusalShown(A.page)}`); });
  await sleep(300);
  if (sent.length) throw new Error(`COMMENT with nothing typed sent something: ${sent.join(" | ")}`);
  await A.page.screenshot({ path: join(outDir, "card-comments-refusal.png") });
  await post(A.page, "Blake, can you take this?");
  if (await refusalShown(A.page)) throw new Error("the refusal stayed after a comment was written and sent");
  await bodiesAre(A.page, ["Blake, can you take this?"]);
  const first = (await thread(A.page))[0];
  if (first.author !== "Avery" || first.kind !== "person" || first.mentions !== "Mentions Blake (person)" || first.edited || first.removed) throw new Error(`the first comment reads ${JSON.stringify(first)}`);
  // Open the author card from inside the already-open work card. Close restores keyboard focus without closing the thread.
  await A.page.click(".modal .comment-author.namecard-btn");
  await A.page.waitForSelector("dialog.namecard[open] .namecard-view[href^='/u/']", { visible: true });
  await A.page.keyboard.press("Escape");
  await A.page.waitForFunction(() => document.activeElement?.matches(".modal .comment-author.namecard-btn"), { timeout: T });
  const body = JSON.parse(sent[0]);
  const blakeId = blakeChoice.value.split(":")[1];
  if (JSON.stringify(body) !== JSON.stringify({ body: "Blake, can you take this?", mentions: [{ type: "user", id: blakeId }] })) throw new Error(`what was sent: ${sent[0]}`);
  if (await A.page.$(".modal .comment-pick")) throw new Error("the picked mention stayed after the comment was sent");

  // The second session: the board's count, the bell, then the card opened from the bell (all with no reload).
  await boardCountIs(B.page, "Fix the hinge", "1 comment");
  await B.page.waitForFunction(() => document.querySelector(".nbell-badge")?.textContent === "1", { timeout: T });
  await B.page.click(".nbell-btn");
  await B.page.waitForSelector(".nbell-item.unread");
  const bellLine = (await B.page.$eval(".nbell-item", (el) => el.textContent)).replace(/\s+/g, " ").trim();
  if (!bellLine.includes("Avery") || !bellLine.includes("mentioned you on card #1 in") || !bellLine.includes("Blake, can you take this?")) throw new Error(`Blake's bell: ${bellLine}`);
  await B.page.click(".nbell-item");
  await B.page.waitForFunction((h) => location.pathname === h, { timeout: T }, cardHref);
  await B.page.waitForSelector('.modal[role="dialog"] .card-comments');
  await bodiesAre(B.page, ["Blake, can you take this?"]);
  await stillLoaded();
  // Live arrival: Avery's next comment shows in Blake's open dialog.
  await post(A.page, "Second thought: before Friday.");
  await bodiesAre(B.page, ["Blake, can you take this?", "Second thought: before Friday."]);
  await stillLoaded();
  log(`Avery mentioned Blake by id; Blake's board said "1 comment", his bell said "${bellLine.slice(0, 80)}", and Avery's next comment arrived in his open dialog, all with no reload`);

  // Mention an agent: the sentence shows for Scout (scope mentions) before anything is sent, and not for Atlas (full).
  if ((await scoutReads(cardId)) !== "404,404") throw new Error(`Scout could read the card before it was mentioned: ${await scoutReads(cardId)}`);
  await pick(A.page, agents.Atlas.name);
  if (await noteShown(A.page)) throw new Error(`the sentence showed for ${agents.Atlas.name} (full)`);
  await pick(A.page, agents.Scout.name);
  await A.page.waitForSelector(".modal .comment-note");
  if ((await noteShown(A.page)) !== SENTENCE) throw new Error(`the scope sentence reads: ${await noteShown(A.page)}`);
  await A.page.click(".modal .comment-mention-add");
  await A.page.waitForSelector(".modal .comment-pick");
  if ((await noteShown(A.page)) !== SENTENCE) throw new Error("the sentence left once the agent was added to the list");
  await A.page.type(".modal .comment-form textarea", "Scout, please check the hinge size.");
  await A.page.evaluate(() => document.querySelector(".modal .card-comments")?.scrollIntoView({ block: "start" }));
  await A.page.screenshot({ path: join(outDir, "card-comments-desktop.png") });
  await A.page.click(".modal .comment-send");
  await bodiesAre(A.page, ["Blake, can you take this?", "Second thought: before Friday.", "Scout, please check the hinge size."]);
  // The comment can reach the thread by its socket event before the POST's answer clears the composer: wait for the
  // answer (the text box empties with the picked list), then the sentence must be gone.
  await A.page.waitForFunction(() => document.querySelector(".modal .comment-form textarea")?.value === "", { timeout: T });
  if (await noteShown(A.page)) throw new Error("the sentence stayed after the comment was sent");
  if (await A.page.$(".modal .comment-pick")) throw new Error("the picked agent stayed after the comment was sent");
  if ((await scoutReads(cardId)) !== "200,200") throw new Error(`Scout can't read the card it was mentioned on: ${await scoutReads(cardId)}`);
  const third = (await thread(A.page))[2];
  if (third.mentions !== `Mentions ${agents.Scout.name} (agent of Avery)`) throw new Error(`the third comment's mentions read "${third.mentions}"`);
  log(`the sentence showed for ${agents.Scout.name} (mentions) and not for ${agents.Atlas.name} (full); mentioned, ${agents.Scout.name}'s own key read the card and its comments (404 before, 200 after)`);

  // EDIT: her own text changes and is marked edited, for both people.
  await act(A.page, "Blake, can you take this?", "EDIT");
  await A.page.waitForSelector(".modal .comment-edit textarea");
  await A.page.$eval(".modal .comment-edit textarea", (el) => el.select());
  await A.page.keyboard.type("Blake, can you take this one?");
  await clickText(A.page, ".modal .comment-edit button", "SAVE");
  for (const who of [A, B]) {
    await bodiesAre(who.page, ["Blake, can you take this one?", "Second thought: before Friday.", "Scout, please check the hinge size."]);
    await who.page.waitForFunction(() => !!document.querySelector(".modal .comment .comment-edited"), { timeout: T });
    const rows = await thread(who.page);
    if (!rows[0].edited || rows[1].edited || rows[0].mentions !== "Mentions Blake (person)") throw new Error(`${who.label} after the edit: ${JSON.stringify(rows.slice(0, 2))}`);
  }
  // DELETE: asked first; then it reads as removed for both, and Scout loses the card it was only mentioned on.
  await act(A.page, "Scout, please check the hinge size.", "DELETE");
  await A.page.waitForSelector(".modal .card-comments [role=alertdialog]");
  await clickText(A.page, ".modal .card-comments [role=alertdialog] button", "CANCEL");
  await A.page.waitForFunction(() => !document.querySelector(".modal .card-comments [role=alertdialog]"), { timeout: T });
  await act(A.page, "Scout, please check the hinge size.", "DELETE");
  await clickText(A.page, ".modal .card-comments [role=alertdialog] button", "DELETE");
  for (const who of [A, B]) {
    await bodiesAre(who.page, ["Blake, can you take this one?", "Second thought: before Friday.", REMOVED]);
    const last = (await thread(who.page))[2];
    if (!last.removed || last.buttons.length || last.mentions) throw new Error(`${who.label}: the removed comment reads ${JSON.stringify(last)}`);
  }
  if ((await scoutReads(cardId)) !== "404,404") throw new Error(`Scout can still read the card after the comment was removed: ${await scoutReads(cardId)}`);
  await stillLoaded();
  log(`EDIT changed Avery's text and marked it edited for both; DELETE asked first, then both read "${REMOVED}" and ${agents.Scout.name}'s key reads 404 again`);

  // Who may do what, in words: Blake has EDIT and DELETE on his own comment only; Avery (the owner) has DELETE on his.
  // Avery made the card and nobody has told her of anything yet: her bell is dark.
  if (await A.page.$(".nbell-badge")) throw new Error(`Avery's bell is lit before anyone commented to her: ${await A.page.$eval(".nbell-badge", (el) => el.textContent)}`);
  // B6 followers (2026-12-03): the owner's own case, a comment on a card he made, has no comment on and is not
  // assigned to. Card #2 ("Order the screws") is that card for Avery: Blake comments there naming nobody (setup through
  // his signed-in page), and her bell lights with no reload, saying Blake commented on card #2 (never "assigned you").
  // On card #1 Avery is also an earlier commenter, so it could not show that the maker alone is told (review 2026-12-03).
  const screwsId = hrefs.find(([t]) => t === "Order the screws")[1].split("/card/")[1];
  const onScrews = await call(B.page, "POST", `cards/${screwsId}/comments`, { body: "Screws are on order." });
  if (onScrews.status !== 201) throw new Error(`Blake's comment on card #2: ${onScrews.status} ${JSON.stringify(onScrews.json)}`);
  await A.page.waitForFunction(() => document.querySelector(".nbell-badge")?.textContent === "1", { timeout: T })
    .catch(() => { throw new Error("the card's maker was not told of a comment with no mention (her bell stayed dark)"); });
  await A.page.$eval(".nbell-btn", (b) => b.click()); // a DOM click: the card dialog stays open over the header
  await A.page.waitForSelector(".nbell-item.unread");
  const makerLine = (await A.page.$eval(".nbell-item.unread", (el) => el.textContent)).replace(/\s+/g, " ").trim();
  if (!makerLine.startsWith("Blake commented on card #2 in") || !makerLine.includes("Screws are on order.") || /assigned/.test(makerLine)) throw new Error(`Avery's bell: ${makerLine}`);
  await A.page.$eval(".nbell-btn", (b) => b.click());
  await A.page.waitForFunction(() => !document.querySelector(".nbell-panel"), { timeout: T });
  log(`Avery made card #2 and had no comment on it and no assignment; Blake's comment with no mention lit her bell: "${makerLine.slice(0, 80)}"`);
  await post(B.page, "On it.");
  for (const who of [A, B]) await bodiesAre(who.page, ["Blake, can you take this one?", "Second thought: before Friday.", REMOVED, "On it."]);
  // On card #1 she is the maker and an earlier commenter: told again, a second unread row (one per card).
  await A.page.waitForFunction(() => document.querySelector(".nbell-badge")?.textContent === "2", { timeout: T })
    .catch(async () => { throw new Error(`Avery's bell after Blake's comment on card #1: ${await A.page.$eval(".nbell-badge", (el) => el.textContent).catch(() => "dark")}`); });
  const blakeSees = await thread(B.page);
  const averySees = await thread(A.page);
  const buttons = (rows) => JSON.stringify(rows.map((r) => r.buttons));
  if (buttons(blakeSees) !== JSON.stringify([[], [], [], ["EDIT", "DELETE"]])) throw new Error(`Blake's buttons: ${buttons(blakeSees)}`);
  if (buttons(averySees) !== JSON.stringify([["EDIT", "DELETE"], ["EDIT", "DELETE"], [], ["DELETE"]])) throw new Error(`Avery's buttons: ${buttons(averySees)}`);
  if (blakeSees[3].author !== "Blake" || blakeSees[3].kind !== "person") throw new Error(`Blake's comment reads ${JSON.stringify(blakeSees[3])}`);
  // A comment that looks like HTML is text.
  const html = "<b>not bold</b> <img src=x onerror=alert(1)>";
  await post(A.page, html);
  await bodiesAre(B.page, ["Blake, can you take this one?", "Second thought: before Friday.", REMOVED, "On it.", html]);
  for (const who of [A, B]) {
    if (await who.page.evaluate(() => document.querySelectorAll(".modal .comment b, .modal .comment img").length)) throw new Error(`${who.label}: a comment was rendered as HTML`);
  }
  // The limit in words: near the end it counts down; over it nothing can be typed.
  await A.page.$eval(".modal .comment-form textarea", (el, n) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, "x".repeat(n));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, 3950);
  await textIn(A.page, ".modal .comment-form .comment-limit", `${LIMIT} 50 left.`);
  if ((await A.page.$eval(".modal .comment-form textarea", (el) => el.maxLength)) !== 4000) throw new Error("the text box takes more than 4,000 characters");
  // Typed and not sent: Escape asks before closing; CANCEL keeps the dialog and the text.
  await A.page.keyboard.press("Escape");
  await A.page.waitForSelector(".modal [role=alertdialog]");
  await textIn(A.page, ".modal [role=alertdialog]", "Close without sending?");
  await clickText(A.page, ".modal [role=alertdialog] button", "CANCEL");
  if ((await A.page.$eval(".modal .comment-form textarea", (el) => el.value.length)) !== 3950) throw new Error("CANCEL lost the typed comment");
  // Typed and not sent: a reload asks first (the browser's own question), and the text is back in the card afterwards
  // (kept in this tab per card: review 2026-12-03).
  const askedBefore = A.asked.length;
  await reloadReady(A.page);
  if (A.asked.length <= askedBefore) throw new Error("a reload with a comment typed did not ask first");
  await A.page.waitForSelector(".modal .comment-form textarea");
  await A.page.waitForFunction(() => document.querySelector(".modal .comment-form textarea")?.value.length === 3950, { timeout: T });
  await subscribed(A.page, roomId); // the loop guard below needs Avery's new page to hear the agent's comments
  await A.page.$eval(".modal .comment-form textarea", (el) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, "");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await boardCountIs(B.page, "Fix the hinge", "4 comments"); // five posted, one removed
  log("Blake has EDIT and DELETE on his own comment only, Avery DELETE on his; an HTML-looking comment shows as typed; the limit counts down in words; Escape with typed text asks first; a reload with typed text asks first and the text comes back");

  // The loop guard: four agent comments in a row, and both dialogs say agents are waiting for a person.
  for (let i = 1; i <= 4; i++) {
    const res = await atlasSays(cardId, `Atlas note ${i}`);
    if (res.status !== 201) throw new Error(`Atlas's comment ${i}: ${res.status} ${res.error}`);
  }
  const fifth = await atlasSays(cardId, "Atlas note 5");
  if (fifth.status !== 429 || fifth.error !== WAITING) throw new Error(`Atlas's fifth comment: ${fifth.status} ${fifth.error}`);
  // The room's brake (2026-12-05): the card shows the server's line, at the room's number (4 by default), once the fifth
  // was refused; it arrives live with the room's card.waiting line.
  for (const who of [A, B]) {
    await textIn(who.page, ".modal .comment-waiting", CARD_WAITING);
    const rows = await thread(who.page);
    if (rows.length !== 9 || rows[8].author !== agents.Atlas.name || rows[8].kind !== "agent of Avery") throw new Error(`${who.label}: the agent's comments read ${JSON.stringify(rows.slice(5))}`);
  }
  const waitingWords = await waitingShown(A.page);
  await post(B.page, "A person is here.");
  for (const who of [A, B]) await who.page.waitForFunction(() => !document.querySelector(".modal .comment-waiting"), { timeout: T });
  const sixth = await atlasSays(cardId, "Atlas note 5, now allowed");
  if (sixth.status !== 201) throw new Error(`Atlas after a person commented: ${sixth.status} ${sixth.error}`);
  await stillLoaded();
  log(`four comments from ${agents.Atlas.name}: both dialogs said "${waitingWords}", the API refused its fifth with "${WAITING}", and Blake's comment lifted it`);

  // The keyboard alone: Tab to the text box, type, Tab to COMMENT, Enter.
  await tabTo(A.page, "Add a comment");
  await A.page.keyboard.type("Typed by keyboard");
  for (let i = 0; i < 6; i++) {
    await A.page.keyboard.press("Tab");
    if ((await A.page.evaluate(() => document.activeElement?.textContent ?? "")) === "COMMENT") break;
  }
  if ((await A.page.evaluate(() => document.activeElement?.textContent ?? "")) !== "COMMENT") throw new Error("keyboard: Tab from the text box did not reach COMMENT");
  await A.page.keyboard.press("Enter");
  await A.page.waitForFunction(() => [...document.querySelectorAll(".modal .comment-body")].at(-1)?.textContent === "Typed by keyboard", { timeout: T });
  await boardCountIs(B.page, "Fix the hinge", "11 comments");
  log("keyboard: Tab to the text box, type, Tab to COMMENT, Enter posted a comment");

  // The five widths: the board with its comment count, and the card dialog with the thread and the composer.
  mkdirSync(outDir, { recursive: true });
  const report = [];
  for (const w of WIDTHS) {
    await A.page.setViewport({ width: w, height: w <= 390 ? 800 : 900 });
    await gotoReady(A.page, `${base}/r/${roomId}/board/${boardId}`);
    await A.page.waitForFunction(() => document.querySelectorAll(".board-card").length === 2, { timeout: T });
    await boardCountIs(A.page, "Fix the hinge", "11 comments");
    await boardCountIs(A.page, "Order the screws", "1 comment"); // Blake's, for the maker's bell
    await sleep(200);
    await noSidewaysScroll(A.page, `board ${w}`);
    for (const sel of [".board-col", ".board-card", ".card-chip-comments"]) await across(A.page, sel, `board ${w}`);
    await A.page.screenshot({ path: join(outDir, `card-comments-board-${w}.png`) });
    await gotoReady(A.page, `${base}${cardHref}`);
    await A.page.waitForSelector('.modal[role="dialog"] .comment');
    await A.page.waitForFunction(() => document.querySelectorAll(".modal .comment").length === 12, { timeout: T });
    // An agent with a narrow scope picked and added, and a comment being edited, so every control is on the page.
    await pick(A.page, agents.Scout.name);
    await A.page.click(".modal .comment-mention-add");
    await A.page.waitForSelector(".modal .comment-note");
    // COMMENT with the box empty and Scout picked: the refusal by the box (B6 followers, 2026-12-03).
    await A.page.click(".modal .comment-send");
    await A.page.waitForSelector(".modal .comment-refusal");
    await act(A.page, "Second thought: before Friday.", "EDIT");
    await A.page.waitForSelector(".modal .comment-edit textarea");
    await sleep(150);
    await noSidewaysScroll(A.page, `card dialog ${w}`);
    for (const sel of ['.modal[role="dialog"]', ".modal .card-comments", ".modal .comment", ".modal .comment-body", ".modal .comment-limit", ".modal .comment-note", ".modal .comment-pick", ".modal .comment-pick-told", ".modal .comment-reach", ".modal .comment-refusal"]) {
      await across(A.page, sel, `card dialog ${w}`);
    }
    for (const sel of [".modal .comment-act", ".modal .comment-form textarea", ".modal .comment-edit textarea", ".modal .comment-mention select", ".modal .comment-mention-add", ".modal .comment-unpick", ".modal .comment-send", ".modal .comment-edit .btn"]) {
      await across(A.page, sel, `card dialog ${w}`, 40);
    }
    await A.page.evaluate(() => document.querySelector(".modal .comment-form")?.scrollIntoView({ block: "center" }));
    await A.page.screenshot({ path: join(outDir, `card-comments-${w}.png`) });
    report.push(`${w}px`);
  }

  // Blake's phone (390, touch): the board's count, then the dialog; taps, not clicks. He posts from it.
  await B.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(B.page, `${base}/r/${roomId}/board/${boardId}`);
  await B.page.waitForFunction(() => document.querySelectorAll(".board-card").length === 2, { timeout: T });
  await boardCountIs(B.page, "Fix the hinge", "11 comments");
  await noSidewaysScroll(B.page, "Blake's phone board");
  await across(B.page, ".card-chip-comments", "Blake's phone board");
  // Owner's report (2026-12-03, TG 36823): on his Fold only the title box opened a card. Blake taps the "11 comments"
  // line instead, which must open the card too (BoardView openFromTap).
  const countLine = await B.page.evaluateHandle((h) => document.querySelector(`a.board-card[href="${h}"]`).closest("li").querySelector(".card-chip-comments"), cardHref);
  await countLine.asElement().tap();
  await B.page.waitForSelector('.modal[role="dialog"] .comment');
  await B.page.waitForFunction(() => document.querySelectorAll(".modal .comment").length === 12, { timeout: T });
  await pick(B.page, agents.Scout.name);
  await B.page.waitForSelector(".modal .comment-note");
  if ((await noteShown(B.page)) !== SENTENCE) throw new Error(`Blake's phone: the sentence reads ${await noteShown(B.page)}`);
  await B.page.tap(".modal .comment-mention-add");
  await B.page.waitForSelector(".modal .comment-pick");
  // A tap on COMMENT with the box empty and Scout picked: the refusal by the box, then the screen measured with it.
  await B.page.tap(".modal .comment-send");
  await B.page.waitForFunction((w) => document.querySelector(".modal .comment-refusal")?.textContent === w, { timeout: T }, WRITE_FIRST_MENTION);
  if ((await toldShown(B.page)) !== `${agents.Scout.name} will be told when you press COMMENT.`) throw new Error(`Blake's phone, under the picked name: ${await toldShown(B.page)}`);
  await noSidewaysScroll(B.page, "Blake's phone dialog");
  for (const sel of ['.modal[role="dialog"]', ".modal .comment", ".modal .comment-body", ".modal .comment-limit", ".modal .comment-note", ".modal .comment-pick", ".modal .comment-pick-told", ".modal .comment-reach", ".modal .comment-refusal"]) await across(B.page, sel, "Blake's phone dialog");
  await B.page.evaluate(() => document.querySelector(".modal .comment-form")?.scrollIntoView({ block: "start" }));
  await sleep(150);
  await B.page.screenshot({ path: join(outDir, "card-comments-phone-refusal.png") });
  for (const sel of [".modal .comment-act", ".modal .comment-form textarea", ".modal .comment-mention select", ".modal .comment-mention-add", ".modal .comment-unpick", ".modal .comment-send"]) await across(B.page, sel, "Blake's phone dialog", 44);
  await B.page.tap(".modal .comment-unpick");
  await B.page.waitForFunction(() => !document.querySelector(".modal .comment-pick"), { timeout: T });
  await B.page.tap(".modal .comment-form textarea");
  await post(B.page, "Sent from my phone.", true);
  await B.page.waitForFunction(() => [...document.querySelectorAll(".modal .comment-body")].at(-1)?.textContent === "Sent from my phone.", { timeout: T });
  await B.page.evaluate(() => document.querySelector(".modal .comment-form")?.scrollIntoView({ block: "end" }));
  await sleep(150);
  await B.page.screenshot({ path: join(outDir, "card-comments-phone.png") });
  log(`five widths (${report.join(", ")}) and Blake's phone (390, touch): the board's comment counts and the dialog's thread, text boxes, list, buttons and sentence with no sideways scroll`);

  for (const who of [A, B]) {
    // Expected console line: the signed-out GET /me before sign-up (401). Anything else fails.
    const errs = who.errors.filter((e) => !/401 \(Unauthorized\)/.test(e));
    if (errs.length) throw new Error(`${who.label} browser errors:\n${errs.join("\n")}`);
  }
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const M = await browserAt("mock", { width: 1440, height: 900 });
  const mbase = `http://127.0.0.1:${port}`;
  await gotoReady(M.page, `${mbase}/r/r_hand/board`);
  await M.page.waitForSelector(".mock-tag");
  await clickText(M.page, "button", "+ NEW KANBAN BOARD");
  await M.page.type(".board-form input", "Mock board");
  await M.page.click(".board-form button[type=submit]");
  await textIn(M.page, ".board-name", "Mock board");
  await addCard(M.page, "To do", "Mock card");
  // The mock lives in the page: open the card through the app (a link click), not a fresh load.
  await M.page.click(".board-card");
  await M.page.waitForSelector('.modal[role="dialog"] .card-comments');
  await textIn(M.page, ".modal .card-comments", "No comments yet.");
  await textIn(M.page, ".modal .comment-limit", LIMIT);
  const groups = await choicesIn(M.page);
  if (JSON.stringify(groups.map((g) => g.group)) !== JSON.stringify(["People", "Agents"])) throw new Error(`mock MENTION groups: ${JSON.stringify(groups)}`);
  // The mock's #hand-project: Sam is a person; Bolt is an agent on since_join; Ren is an agent on full; I am Jason.
  if (groups[0].options.some((o) => o.text === "Jason")) throw new Error("mock MENTION offers myself");
  const person = groups[0].options.find((o) => o.text === "Sam");
  const agent = groups[1].options.find((o) => o.text.startsWith("Bolt ("));
  const fullAgent = groups[1].options.find((o) => o.text.startsWith("Ren ("));
  if (!person || !agent || !fullAgent) throw new Error(`mock MENTION: ${JSON.stringify(groups)}`);
  await M.page.select(".modal .comment-mention select", person.value);
  if (await noteShown(M.page)) throw new Error("mock: the sentence showed for a person");
  await M.page.select(".modal .comment-mention select", fullAgent.value);
  if (await noteShown(M.page)) throw new Error("mock: the sentence showed for an agent on full scope");
  await M.page.select(".modal .comment-mention select", agent.value);
  await M.page.waitForSelector(".modal .comment-note");
  if ((await noteShown(M.page)) !== SENTENCE) throw new Error(`mock: the sentence reads ${await noteShown(M.page)}`);
  await M.page.click(".modal .comment-mention-add");
  await M.page.waitForSelector(".modal .comment-pick");
  // The same words in mock mode: who a comment reaches, when Bolt is told, and COMMENT's refusal with nothing written.
  await textIn(M.page, ".modal .comment-reach", REACH);
  if ((await toldShown(M.page)) !== "Bolt will be told when you press COMMENT.") throw new Error(`mock, under the picked name: ${await toldShown(M.page)}`);
  await M.page.click(".modal .comment-send");
  await M.page.waitForFunction((w) => document.querySelector(".modal .comment-refusal")?.textContent === w, { timeout: T }, WRITE_FIRST_MENTION);
  if ((await thread(M.page)).length) throw new Error("mock: COMMENT with nothing typed posted something");
  await post(M.page, "A mock comment for Bolt");
  await bodiesAre(M.page, ["A mock comment for Bolt"]);
  const made = (await thread(M.page))[0];
  if (made.author !== "Jason" || made.kind !== "person" || !made.mentions?.startsWith("Mentions Bolt (agent of ")) throw new Error(`mock: the comment reads ${JSON.stringify(made)}`);
  await post(M.page, "A second one");
  await act(M.page, "A second one", "EDIT");
  await M.page.waitForSelector(".modal .comment-edit textarea");
  await M.page.$eval(".modal .comment-edit textarea", (el) => el.select());
  await M.page.keyboard.type("A second one, edited");
  await clickText(M.page, ".modal .comment-edit button", "SAVE");
  await bodiesAre(M.page, ["A mock comment for Bolt", "A second one, edited"]);
  if (!(await thread(M.page))[1].edited) throw new Error("mock: the edited comment is not marked edited");
  await act(M.page, "A mock comment for Bolt", "DELETE");
  await clickText(M.page, ".modal .card-comments [role=alertdialog] button", "DELETE");
  await bodiesAre(M.page, [REMOVED, "A second one, edited"]);
  await M.page.keyboard.press("Escape");
  await M.page.waitForFunction(() => !document.querySelector('.modal[role="dialog"]'), { timeout: T });
  await boardCountIs(M.page, "Mock card", "1 comment");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
  log("mock mode: a comment mentioning an agent (the sentence for the one on since_join, not for the one on full), an edit, a delete, the board's count");
}

let failed = false;
try {
  log(`screenshots go to ${outDir}${mockups ? ` (and card-comments-desktop.png, card-comments-phone.png to ${mockups})` : ""}`);
  await realFlow(await startReal());
  await mockFlow();
  if (mockups) {
    mkdirSync(mockups, { recursive: true });
    for (const f of ["card-comments-desktop.png", "card-comments-phone.png"]) copyFileSync(join(outDir, f), join(mockups, f));
  }
  console.log(`CARD COMMENTS PASS: a comment that mentions a person (by id) showed on the second session's board, bell and open dialog with no reload; mentioning an agent with a narrow scope showed "${SENTENCE}" and the agent's own key read the card only while that comment stood; EDIT and DELETE in words for those allowed, a removed comment reads "${REMOVED}"; four agent comments in a row said "${WAITING}" until a person commented; the card's maker's bell lit for a comment that named nobody, on a card she had not commented on and was not assigned to; COMMENT with an empty box said "${WRITE_FIRST}" and, with a mention picked, "${WRITE_FIRST_MENTION}"; keyboard alone posts; five widths and a phone with no sideways scroll; mock mode follows. Screenshots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("CARD COMMENTS FAIL:", e instanceof Error ? e.stack : e);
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
