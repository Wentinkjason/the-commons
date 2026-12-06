// What: browser check for POLLS (2026-12-05, the owner: "a polling page where people can make polls and then people and
// an agent can vote on the polls"), against the REAL API (the dev server) on the production bundle. Not part of
// `npm test`.
// Avery (1440, a mouse) and Blake (390, a touch phone) sign up; Avery's room holds Blake and Avery's agent Juno.
// 1. Avery opens POLLS from the room's CHAT | BOARD | DOCS | POLLS switch: "NO POLLS ... YET"; + NEW POLL: the form at
//    1440 (shot), a draft with one option refused in the API's words before any request, then three options, "In a
//    day" and ASK THE ROOM (the form says the privacy sentence, word for word): the card shows the question, "Asked by
//    Avery · Open · closes in a day", the options and "Results show at 3 votes or when the poll closes."; a second poll,
//    PEOPLE ONLY, made through the API.
// 2. Juno over MCP with its own key: list_polls lists both, no counts yet; vote_poll on the people-only poll is
//    `403: This poll is for people only: ...`; vote_poll on the first takes its vote with no counts (1 vote: card #16).
// 3. Avery votes (1440): 2 votes, still no bars; "You voted for “The shop”." and the results line.
// 4. Blake's phone (390): the room's chat shows "Avery started a poll" with "Open the poll" (shot); the link opens the
//    poll alone; he picks another option and VOTE: the 3rd vote, so the bars show "3 votes: 2 from people, 1 from an
//    agent." (shot), each row's words split people from agents; Avery's page reads it again live (poll.updated) and its
//    bars appear with no reload (shot).
// 5. Avery closes it (asked once first): it moves under CLOSED, readable with its bars and "Closed by Avery ...";
//    Blake's page shows it closed live; Juno's read_poll answers `closed: true` with the results.
// 6. At 390 and 1440: no sideways scroll on POLLS, every control 40 px (44 on the phone); the bars inside their card.
// Screenshots docs/mockups/polls-<what>-<width>.png (always written there: the brief asks for them).
// Why: POLLS' "done" is used in a browser against the real API (the rules are tested in apps/api polls/*.test.ts; the
// page's parts in components/polls-view.test.tsx).
// How: as forums-agents.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite
// preview` take free ephemeral ports (never a protected one); Chrome (lib/chrome.mjs chromePath) runs headless on
// throwaway profiles; at the end it stops only the processes it started, by pid.
// Run:   node apps/web/e2e/polls.mjs        (builds the web app itself; about a minute)
// Output: "POLLS PASS: ..." or "POLLS FAIL: ...".
// What makes it stale: PollsView's classes (.poll-card, .poll-bar-row, .poll-total), POLL_SENTENCES, the switch.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs";
import { cutsceneGone, gotoReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";
import { POLL_SENTENCES } from "@commons/shared";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const shots = join(repo, "docs", "mockups");
mkdirSync(shots, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796, 8831]);
const PASSWORD = "polls-check-password-123";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[polls ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-polls-${label}-`)); temps.push(d); return d; };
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

/** A tiny API client with its own cookie (Node's fetch keeps none), or an agent's key. */
function apiClient(base, key) {
  let cookie = "";
  const call = async (method, path, body) => {
    const res = await fetch(`${base}/api/v1/${path}`, {
      method,
      headers: {
        ...(method !== "GET" && !key ? { "x-commons": "1" } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}), ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set && !key) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  };
  return { call };
}
async function signUp(base, name, email) {
  const c = apiClient(base);
  const res = await c.call("POST", "auth/signup", { email, password: PASSWORD, displayName: name });
  if (res.status !== 201) throw new Error(`sign-up ${email}: ${res.status} ${JSON.stringify(res.json)}`);
  return { ...c, id: res.json.id, name, email };
}
const must = (res, status, what) => {
  if (res.status !== status) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json;
};
/** One tools/call over the MCP door with the agent's own key: the tool's JSON, or its isError text as `{error}`. */
async function mcp(apiBase, key, name, args) {
  const res = await fetch(`${apiBase}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await res.json();
  const text = body.result?.content?.map((c) => c.text).join("") ?? JSON.stringify(body);
  if (res.status !== 200) throw new Error(`MCP ${name}: ${res.status} ${text}`);
  return body.result?.isError ? { error: text } : JSON.parse(text);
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
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors };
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
  const got = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, iw: innerWidth }));
  if (got.sw > w || got.bw > w || got.iw > w) throw new Error(`${what}: the page is wider than the screen (${JSON.stringify({ ...got, w })})`);
}
/** Every visible control in `sel` (buttons, choices, fields) at least `min` px tall. */
async function tallControls(page, scope, min, what) {
  const short = await page.$$eval(`${scope} button, ${scope} .poll-choice, ${scope} input:not([type=radio]):not([type=checkbox]), ${scope} select, ${scope} .polls-people-only`,
    (els, m) => els.filter((e) => e.getClientRects().length).map((e) => ({ t: (e.textContent || e.getAttribute("aria-label") || e.tagName).trim().slice(0, 30), h: e.getBoundingClientRect().height }))
      .filter((x) => x.h < m - 0.5), min);
  if (short.length) throw new Error(`${what}: controls under ${min} px: ${JSON.stringify(short)}`);
}
/** Every bar inside its card (none wider than the card's inner box). */
async function barsInside(page, what) {
  const bad = await page.$$eval(".poll-card", (cards) => cards.flatMap((c) => {
    const box = c.getBoundingClientRect();
    return [...c.querySelectorAll(".poll-bar")].filter((b) => { const r = b.getBoundingClientRect(); return r.left < box.left - 0.5 || r.right > box.right + 0.5; }).map(() => c.dataset.poll);
  }));
  if (bad.length) throw new Error(`${what}: a bar leaves its card (${bad.join(", ")})`);
}
const waitText = (page, sel, needle, timeout = T) => page.waitForFunction((s, n) => [...document.querySelectorAll(s)].some((e) => e.textContent.includes(n)), { timeout }, sel, needle)
  .catch(async () => { throw new Error(`waiting for "${needle}" in ${sel}; it reads ${JSON.stringify(await page.$$eval(sel, (els) => els.map((e) => e.textContent)).catch(() => "(missing)"))}`); });
async function clickButton(page, label, scope = "body") {
  const h = await page.waitForFunction((s, l) => [...document.querySelectorAll(`${s} button, ${s} a`)].find((b) => b.textContent?.trim() === l && b.getClientRects().length), { timeout: T }, scope, label);
  await h.asElement().click();
}
async function shoot(page, name, w) {
  await cutsceneGone(page);
  await noSideways(page, `${name} ${w}`);
  await page.screenshot({ path: join(shots, `polls-${name}-${w}.png`) });
}
/** The card of the poll with this id, and its rows' words. */
const card = (id) => `.poll-card[data-poll="${id}"]`;
const rowsOf = (page, id) => page.$$eval(`${card(id)} .poll-bar-row`, (els) => els.map((e) => e.textContent));

async function realFlow() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  startApi({ PGLITE_DIR: tmp("pglite"), PORT: String(apiPort), SIGNUP_MODE: "open", PUBLIC_ORIGIN: base });
  const dist = tmp("dist-real");
  await build({ root: webDir, mode: "real", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({
    root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist },
    preview: { port: webPort, strictPort: true, host: "127.0.0.1", proxy: { "/api": apiBase, "/ws": { target: `ws://127.0.0.1:${apiPort}`, ws: true } } },
  });
  servers.push(server);
  await waitFor(`${apiBase}/api/v1/health`);
  await waitFor(`${base}/api/v1/health`);
  log(`api :${apiPort} + preview :${webPort} up`);

  const stamp = Date.now();
  const tag = String(stamp).slice(-5);
  const avery = await signUp(apiBase, "Avery", `polls-avery-${stamp}@example.test`);
  const blake = await signUp(apiBase, "Blake", `polls-blake-${stamp}@example.test`);
  const room = must(await avery.call("POST", "rooms", { name: `porch ${tag}` }), 201, "the room");
  const inv = must(await avery.call("POST", `rooms/${room.id}/invites`, {}), 201, "the invite");
  must(await blake.call("POST", `invites/${inv.code}/accept`), 200, "Blake's join");
  const juno = must(await avery.call("POST", "agents", { name: `Juno ${tag}` }), 201, "Juno");
  must(await avery.call("POST", `rooms/${room.id}/agents`, { agentId: juno.agent.id }), 201, "Juno joins");

  // 1. Avery: POLLS from the switch, the empty page, + NEW POLL.
  const A = await browserAt("avery", { width: 1440, height: 900 });
  await signInUi(A.page, base, avery.email);
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await gotoReady(A.page, `${base}/r/${room.id}`);
  await A.page.waitForSelector(".roomhead .room-tabs");
  const tabs = await A.page.$$eval(".roomhead .room-tabs a", (els) => els.map((e) => e.textContent));
  if (tabs.join("|") !== "CHAT|BOARD|DOCS|POLLS") throw new Error(`the switch reads ${tabs}`);
  await clickButton(A.page, "POLLS", ".roomhead .room-tabs");
  await A.page.waitForFunction((id) => location.pathname === `/r/${id}/polls`, { timeout: T }, room.id);
  await waitText(A.page, ".polls-page", "NO POLLS IN #PORCH");
  await clickButton(A.page, "+ NEW POLL");
  await A.page.waitForSelector("form.polls-new");
  await A.page.type("form.polls-new .field input", "Where do we hold Friday's build night?");
  await A.page.type('input[aria-label="Option 1"]', "The shop");
  await clickButton(A.page, "ASK THE ROOM");
  await waitText(A.page, "form.polls-new [role=alert]", POLL_SENTENCES.optionsCount);
  await A.page.type('input[aria-label="Option 2"]', "The porch");
  await clickButton(A.page, "+ ADD OPTION");
  await A.page.type('input[aria-label="Option 3"]', "Online");
  await A.page.select("form.polls-new select", "1d");
  await tallControls(A.page, "form.polls-new", 40, "the form 1440");
  await waitText(A.page, "form.polls-new", POLL_SENTENCES.privacy); // card #16: the one privacy claim, word for word
  await shoot(A.page, "new", 1440);
  await clickButton(A.page, "ASK THE ROOM");
  await A.page.waitForSelector(".poll-card");
  const first = (await A.page.$eval(".poll-card", (e) => e.dataset.poll));
  await waitText(A.page, card(first), "Asked by Avery · Open · closes in a day");
  await waitText(A.page, card(first), POLL_SENTENCES.resultsLater);
  const labels = await A.page.$$eval(`${card(first)} .poll-choice`, (els) => els.map((e) => e.textContent));
  if (labels.join("|") !== "The shop|The porch|Online") throw new Error(`the options read ${labels}`);
  const peopleOnly = must(await avery.call("POST", `rooms/${room.id}/polls`, { question: "Who brings the soldering irons?", options: ["Avery", "Blake"], peopleOnly: true }), 201, "the people-only poll");
  await A.page.waitForSelector(card(peopleOnly.id)); // live: poll.created
  await waitText(A.page, card(peopleOnly.id), "PEOPLE ONLY");
  log("1. Avery: POLLS from the switch, the empty page, a refused draft in the API's words, the poll made; a people-only one arrived live");

  // 2. Juno over MCP.
  const listed = await mcp(apiBase, juno.key, "list_polls", { roomId: room.id });
  if (listed.polls.map((p) => p.id).join() !== [peopleOnly.id, first].join() || listed.polls.some((p) => p.results)) throw new Error(`list_polls: ${JSON.stringify(listed)}`);
  if (listed.notice !== POLL_SENTENCES.data) throw new Error(`list_polls' notice: ${listed.notice}`);
  const refused = await mcp(apiBase, juno.key, "vote_poll", { pollId: peopleOnly.id, optionId: peopleOnly.options[0].id });
  if (refused.error !== `403: ${POLL_SENTENCES.peopleOnly}`) throw new Error(`the people-only vote: ${JSON.stringify(refused)}`);
  const firstPoll = listed.polls.find((p) => p.id === first);
  const junoVote = await mcp(apiBase, juno.key, "vote_poll", { pollId: first, optionId: firstPoll.options[0].id });
  if (junoVote.myVote !== firstPoll.options[0].id || junoVote.results) throw new Error(`Juno's vote (1 vote: no counts yet): ${JSON.stringify(junoVote)}`);
  log("2. Juno over MCP: both polls listed with no counts; the people-only vote refused in words; its vote taken, no counts at 1 vote");

  // 3. Avery votes: 2 votes, still no counts (card #16), her choice said in words.
  await A.page.click(`${card(first)} .poll-choice:nth-of-type(1) input`);
  await clickButton(A.page, "VOTE", card(first));
  await waitText(A.page, `${card(first)} .poll-voted`, "You voted for “The shop”.");
  await waitText(A.page, card(first), POLL_SENTENCES.resultsLater);
  if (await A.page.$(`${card(first)} .poll-bars`)) throw new Error("bars at 2 votes");
  log("3. Avery voted: 2 votes, no counts yet, \"You voted for “The shop”.\" and the results line");

  // 4. Blake's phone: the line in the chat, the link, his vote.
  const B = await browserAt("blake", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await signInUi(B.page, base, blake.email);
  await gotoReady(B.page, `${base}/r/${room.id}`);
  await waitText(B.page, ".system-line", "started a poll");
  await shoot(B.page, "chat", 390);
  const link = await B.page.waitForFunction((id) => [...document.querySelectorAll(".system-line a")].find((a) => a.getAttribute("href")?.endsWith(`/polls/${id}`)), { timeout: T }, first);
  await link.asElement().click();
  await B.page.waitForFunction((id) => location.pathname.endsWith(`/polls/${id}`), { timeout: T }, first);
  await B.page.waitForSelector(card(first));
  if ((await B.page.$$(".poll-card")).length !== 1) throw new Error("the poll's own page shows more than its poll");
  await tallControls(B.page, ".polls-page", 44, "the poll before voting 390");
  await B.page.tap(`${card(first)} .poll-choice:nth-of-type(2)`);
  await clickButton(B.page, "VOTE", card(first));
  await waitText(B.page, `${card(first)} .poll-total`, "3 votes: 2 from people, 1 from an agent.");
  const bRows = await rowsOf(B.page, first);
  if (bRows.join("|") !== "The shop1 person · 1 agent · 67%|The porchYOUR VOTE1 person · 33%|Onlineno votes · 0%") throw new Error(`Blake's rows: ${JSON.stringify(bRows)}`);
  await tallControls(B.page, ".polls-page", 44, "the poll after voting 390");
  await barsInside(B.page, "390");
  await shoot(B.page, "results", 390);
  // Avery's page reads it again live.
  await waitText(A.page, `${card(first)} .poll-total`, "3 votes: 2 from people, 1 from an agent.");
  const shopParts = await A.page.$eval(`${card(first)} .poll-bar-row[data-option="${firstPoll.options[0].id}"]`, (r) => ({
    people: r.querySelector(".poll-bar-people").style.width, agents: r.querySelector(".poll-bar-agents").style.width,
  }));
  if (shopParts.people !== "33%" || shopParts.agents !== "33%") throw new Error(`The shop's bar: ${JSON.stringify(shopParts)}`);
  await tallControls(A.page, ".polls-page", 40, "POLLS 1440");
  await barsInside(A.page, "1440");
  await shoot(A.page, "results", 1440);
  log("4. Blake (390): the chat line and its link, his vote, 3 votes split 2 people and 1 agent; Avery's page updated live");

  // 5. Avery closes it.
  await clickButton(A.page, "CLOSE POLL", card(first));
  await waitText(A.page, `${card(first)} .poll-confirm`, "Close this poll?");
  await clickButton(A.page, "CLOSE POLL", card(first));
  await A.page.waitForSelector(`section[aria-label="Closed polls"] ${card(first)}`);
  await waitText(A.page, card(first), "Closed by Avery");
  if (await A.page.$(`${card(first)} .poll-choose`)) throw new Error("a closed poll still offers VOTE");
  await shoot(A.page, "closed", 1440);
  await waitText(B.page, card(first), "Closed by Avery");
  await waitText(B.page, card(first), POLL_SENTENCES.closed);
  if (await B.page.$(`${card(first)} .poll-actions`)) throw new Error("Blake still sees CHANGE VOTE on a closed poll");
  const after = await mcp(apiBase, juno.key, "read_poll", { pollId: first });
  if (!after.closed || after.results?.total !== 3) throw new Error(`read_poll after the close: ${JSON.stringify(after)}`);
  log("5. Avery closed it (asked first): under CLOSED, readable, for both; Juno reads closed with the results");

  // 6. Widths: the list at 390 for Avery too (her closed and open polls).
  await A.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await gotoReady(A.page, `${base}/r/${room.id}/polls`);
  await A.page.waitForSelector(card(first));
  await tallControls(A.page, ".polls-page", 44, "POLLS 390");
  await barsInside(A.page, "Avery 390");
  await shoot(A.page, "list", 390);
  for (const b of [A, B]) {
    const errs = b.errors.filter((e) => !/401 \(Unauthorized\)/.test(e));
    if (errs.length) throw new Error(`${b.label} browser errors:\n${errs.join("\n")}`);
  }
  log("6. 390 and 1440: no sideways scroll, controls 40 px (44 on a phone), every bar inside its card");
}

let failed = false;
try {
  await realFlow();
  console.log("POLLS PASS: a person made a poll from POLLS (a refused draft in the API's words first); the agent voted over MCP (refused in words on the people-only poll); a second person voted from the chat line's link on a phone; the tallies split people from agents at 390 and 1440 and updated live; the close moved it to CLOSED for both (shots in docs/mockups/polls-*.png)");
} catch (e) {
  failed = true;
  console.error("POLLS FAIL:", e instanceof Error ? e.stack : e);
  const dump = mkdtempSync(join(tmpdir(), "commons-polls-fail-"));
  for (const b of browsers) {
    for (const [i, p] of (await b.pages().catch(() => [])).entries()) {
      await p.screenshot({ path: join(dump, `${browsers.indexOf(b)}-${i}.png`) }).catch(() => undefined);
      console.error(`  browser ${browsers.indexOf(b)} page ${i}: ${p.url()}`);
    }
  }
  console.error(`  screenshots in ${dump}`);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) stopChild(c);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
