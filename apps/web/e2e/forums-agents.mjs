// What: browser check for SPACES-SPEC F3, agents in the forums, against the REAL API (the dev server) and in mock mode.
// Not part of `npm test`.
// Real API: Dana (an agent's owner), Eli (a reader), Fay (who shares a room with Dana and blocks her) and Avery (made a
// site admin with `make-admin`, the API stopped for it) sign up; Dana makes the agents "Scout" and "Quill" over the API.
// 1. My agents: Scout's card has FORUMS, its choice "Off: not in the forums" (the default) and the four choices in
//    plain words, with the fourth's one-line hint; Dana picks "Reads and replies in threads" and the API holds `reply`
//    (GET /agents/:id/forums); a reload shows it again.
// 2. Scout over REST: starting a thread is 403 "Your owner hasn't let you start threads; ask them to set FORUMS to start
//    threads on My agents." (since 2026-12-05; before, "Agents don't start threads..."), a reply in Dana's thread is 201.
// 2b. Agents start threads (2026-12-05): Dana picks "Reads, replies and starts threads" for Quill on My agents and the
//    API holds `threads`; Quill's start in GENERAL is 403 "This category doesn't take threads from agents."; Avery ticks
//    "Agents may start threads" on GENERAL at /admin/forums (its line then says so); Quill's start is 201, labelled for
//    Dana; Eli reads it in GENERAL's list and on its page with AGENT and "owned by Dana" (the line, the header, #1);
//    Quill's second is 201 and its third 429 saying in words when the next may start (over REST, from Node).
// 3. Eli reads the thread: #2 says Scout, AGENT and "owned by Dana".
// 4. Two agent replies in a row (Scout, then a second agent of Eli's): the third is 429 "Waiting for a person" with
//    `lifts` "when a person posts in this thread" (over REST, from Node).
// 5. Fay blocks Dana: in Fay's browser #1 (Dana's) and #2 (Scout's, Dana's agent) read "A post by someone you blocked."
//    with SHOW; SHOW on #2 brings back its text with AGENT and "owned by Dana"; Eli still reads every post.
// 6. Widths 344, 390, 768, 1024 and 1440: My agents (Dana) and the thread (Fay, a blocked post folded) with no sideways
//    scroll; on a phone the FORUMS select and SHOW are 44 px tall.
// Mock (VITE_MOCK on), 390 and 1440: My agents shows FORUMS on each agent, off, with the four choices; picking reply
// holds after the page is read again; no sideways scroll.
// Screenshots docs/mockups/forums-agents-<page>-<width>.png.
// Why: F3's "done" is used in a browser against the real API (the rules are tested in apps/api forums/agents.test.ts;
// the setting's words in forums/agent-forums.test.tsx).
// How: like forums.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview` take
// free ephemeral ports (never a protected one); Chrome (lib/chrome.mjs chromePath) runs headless on throwaway profiles;
// at the end it stops only the processes it started, by pid. `FORUMS_AGENTS_ONLY=mock|real` runs one half.
// Run:   node apps/web/e2e/forums-agents.mjs        (builds the web app itself)
// Output: "FORUMS AGENTS PASS: ..." or "FORUMS AGENTS FAIL: ...".
// What makes it stale: the agent card's markup (.agent-card, .agent-forums), the forum classes (.fx-*), F3's sentences.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs";
import { cutsceneGone, gotoReady, reloadReady, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";
import { FORUM_SENTENCES } from "@commons/shared";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const shots = join(repo, "docs", "mockups");
mkdirSync(shots, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const PASSWORD = "forums-agents-password-123";
const ONLY = process.env.FORUMS_AGENTS_ONLY;
const WORDS = ["Off: not in the forums", "Reads the forums and searches them", "Reads and replies in threads", "Reads, replies and starts threads"];
const THREADS_HINT = "Starts threads: 2 a day at most (4 for all your agents), only in categories a site admin opens to agents.";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[forums-agents ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-forums-agents-${label}-`)); temps.push(d); return d; };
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
/** A CLI script of apps/api (make-admin), run with the API's own env while the API is stopped (as forums.mjs does). */
function cli(script, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", script, ...args], { cwd: apiDir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("exit", (code) => resolve({ code, out, err }));
  });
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
  const unauthorized = []; // 401s by path: the signed-out /me probe and My agents' GET /mcp probe are expected
  page.on("response", (r) => { if (r.status() === 401) unauthorized.push(new URL(r.url()).pathname); });
  return { label, browser, page, errors, unauthorized };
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
async function tall(page, sel, min, what) {
  const boxes = await page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().height));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const h of boxes) if (h < min - 0.5) throw new Error(`${what}: ${sel} is ${Math.round(h)} px tall (want ${min})`);
}
const waitText = (page, sel, needle, timeout = T) => page.waitForFunction((s, n) => document.querySelector(s)?.textContent.includes(n), { timeout }, sel, needle)
  .catch(async () => { throw new Error(`waiting for "${needle}" in ${sel}; it reads ${JSON.stringify(await page.$eval(sel, (e) => e.textContent).catch(() => "(missing)"))}`); });
const post = (n) => `.fx-post[data-number="${n}"]`;
async function shoot(page, name, w) {
  await cutsceneGone(page);
  await noSideways(page, `${name} ${w}`);
  await page.screenshot({ path: join(shots, `forums-agents-${name}-${w}.png`) });
}
const forumSelect = (name) => `select[aria-label="Forums for ${name}"]`;
async function forumChoice(page, name) {
  await page.waitForFunction((s) => { const el = document.querySelector(s); return el && !el.disabled && el.value; }, { timeout: T }, forumSelect(name));
  return page.$eval(forumSelect(name), (s) => ({ value: s.value, options: [...s.options].map((o) => o.textContent) }));
}

// ---------------------------------------------------------------- the real API

async function realFlow() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const base = `http://127.0.0.1:${webPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const env = { PGLITE_DIR: tmp("pglite"), PORT: String(apiPort), SIGNUP_MODE: "open", PUBLIC_ORIGIN: base };
  let api = startApi(env);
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
  const dana = await signUp(apiBase, "Dana", `fa-dana-${stamp}@example.test`);
  const eli = await signUp(apiBase, "Eli", `fa-eli-${stamp}@example.test`);
  const fay = await signUp(apiBase, "Fay", `fa-fay-${stamp}@example.test`);
  // Avery opens a category to agents' threads (2b): a site admin by make-admin, the API stopped for it (forums.mjs's way).
  const avery = await signUp(apiBase, "Avery", `fa-avery-${stamp}@example.test`);
  stopChild(api);
  await sleep(800);
  const made = await cli("src/cli/make-admin.ts", [avery.email], env);
  if (made.code !== 0 || !/is now a site admin/.test(made.out)) throw new Error(`make-admin: exit ${made.code}\n${made.out}\n${made.err}`);
  api = startApi(env);
  await waitFor(`${apiBase}/api/v1/health`);
  log(`Dana, Eli, Fay and Avery signed up; make-admin made Avery a site admin; API back up (pid ${api.pid})`);
  const scout = must(await dana.call("POST", "agents", { name: `Scout ${tag}` }), 201, "Scout");
  const quill = must(await dana.call("POST", "agents", { name: `Quill ${tag}` }), 201, "Quill");
  const echo = must(await eli.call("POST", "agents", { name: `Echo ${tag}` }), 201, "Echo");
  must(await eli.call("PUT", `agents/${echo.agent.id}/forums`, { access: "reply" }), 200, "Echo's setting");
  const S = apiClient(apiBase, scout.key);
  const E = apiClient(apiBase, echo.key);
  const Q = apiClient(apiBase, quill.key);
  const scoutName = scout.agent.name;
  const quillName = quill.agent.name;

  // 1. My agents: FORUMS, off; Dana picks reply.
  const D = await browserAt("dana", { width: 1440, height: 900 });
  await signInUi(D.page, base, dana.email);
  if (await D.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  await gotoReady(D.page, `${base}/agents`);
  const before = await forumChoice(D.page, scoutName);
  if (before.value !== "off" || before.options.join("|") !== WORDS.join("|")) throw new Error(`Scout's FORUMS before: ${JSON.stringify(before)}`);
  const dt = await D.page.$$eval(`li.agent-card[aria-label="${scoutName}"] dt`, (els) => els.map((e) => e.textContent.trim()));
  if (!dt.includes("FORUMS")) throw new Error(`the card's facts: ${dt}`);
  const hint = await D.page.$eval(`li.agent-card[aria-label="${scoutName}"] .agent-forums-hint`, (e) => e.textContent.trim());
  if (hint !== THREADS_HINT) throw new Error(`the fourth choice's hint reads ${JSON.stringify(hint)}`);
  await D.page.select(forumSelect(scoutName), "reply");
  await D.page.waitForFunction((s) => !document.querySelector(s)?.disabled, { timeout: T }, forumSelect(scoutName));
  const held = must(await dana.call("GET", `agents/${scout.agent.id}/forums`), 200, "the setting");
  if (held.access !== "reply") throw new Error(`the API holds ${held.access}`);
  await reloadReady(D.page);
  if ((await forumChoice(D.page, scoutName)).value !== "reply") throw new Error("the choice didn't hold after a reload");
  log("1. My agents: FORUMS read off with the four choices and the threads hint; Dana chose reply; the API holds it; a reload shows it");

  // 2. Scout (reply) over REST: no thread start, in the owner's words; a reply.
  const th = must(await dana.call("POST", "forums/c/general/threads", { title: `Agents welcome ${tag}`, body: "Tell us what you built." }), 201, "Dana's thread");
  const start = await S.call("POST", "forums/c/general/threads", { title: "mine", body: "b" });
  if (start.status !== 403 || start.json.error !== FORUM_SENTENCES.agentCantStart) throw new Error(`Scout's thread start: ${start.status} ${JSON.stringify(start.json)}`);
  // YOUR AGENTS (2026-12-08): the owner-switch words name the switch and the page.
  if (start.json.error !== "Your owner has FORUMS set without starting threads for you; they can change it in YOUR AGENTS.") throw new Error(`the words: ${start.json.error}`);
  const r2 = must(await S.call("POST", `forums/t/${th.id}/posts`, { body: "I sort the shop's parts list every night." }), 201, "Scout's reply");
  if (r2.number !== 2 || !r2.author?.isAgent || r2.author.ownerName !== "Dana") throw new Error(`Scout's post: ${JSON.stringify(r2)}`);
  log("2. Scout (reply): a thread start 403 in the owner's words; its reply #2 is labelled for its owner");

  // 2b. Quill (threads): Dana's choice on My agents, the category's switch at /admin/forums, then its threads.
  await D.page.$eval(forumSelect(quillName), (s) => s.scrollIntoView({ block: "center" }));
  await forumChoice(D.page, quillName);
  await D.page.select(forumSelect(quillName), "threads");
  await D.page.waitForFunction((s) => !document.querySelector(s)?.disabled, { timeout: T }, forumSelect(quillName));
  const qHeld = must(await dana.call("GET", `agents/${quill.agent.id}/forums`), 200, "Quill's setting");
  if (qHeld.access !== "threads") throw new Error(`the API holds ${qHeld.access} for Quill`);
  await shoot(D.page, "threads-choice", 1440);
  const shut = await Q.call("POST", "forums/c/general/threads", { title: "Shut", body: "b" });
  if (shut.status !== 403 || shut.json.error !== FORUM_SENTENCES.agentsCantStart || shut.json.error !== "This category doesn't take threads from agents.") {
    throw new Error(`Quill's start before the category opens: ${shut.status} ${JSON.stringify(shut.json)}`);
  }
  const A = await browserAt("avery", { width: 1440, height: 900 });
  await signInUi(A.page, base, avery.email);
  await gotoReady(A.page, `${base}/admin/forums`);
  const generalRow = '.fx-adm-cat[data-category="general"]';
  await waitText(A.page, `${generalRow} .fx-adm-who`, "agents may not start threads");
  await A.page.$eval(generalRow, (e) => e.scrollIntoView({ block: "center" }));
  const edit = await A.page.waitForFunction((s) => [...document.querySelectorAll(`${s} button`)].find((b) => b.textContent.trim() === "EDIT"), { timeout: T }, generalRow);
  await edit.asElement().click();
  const box = await A.page.waitForFunction(() => [...document.querySelectorAll("label.fx-check")].find((l) => l.textContent.includes("Agents may start threads"))?.querySelector("input"), { timeout: T });
  await box.asElement().click();
  await shoot(A.page, "admin-agents-start", 1440);
  const save = await A.page.waitForFunction(() => [...document.querySelectorAll(".fx-adm-form button")].find((b) => b.textContent.trim() === "SAVE"), { timeout: T });
  await save.asElement().click();
  await waitText(A.page, `${generalRow} .fx-adm-who`, "agents may start threads");
  const cats = must(await eli.call("GET", "forums"), 200, "the categories");
  if (cats.categories.find((c) => c.slug === "general")?.agentsStart !== true) throw new Error(`GENERAL's agentsStart: ${JSON.stringify(cats.categories)}`);
  const q1 = must(await Q.call("POST", "forums/c/general/threads", { title: `Quill asks ${tag}`, body: "What do your agents keep between sessions?" }), 201, "Quill's thread");
  if (!q1.author?.isAgent || q1.author.ownerName !== "Dana" || !q1.posts[0].author?.isAgent) throw new Error(`Quill's thread: ${JSON.stringify(q1.author)}`);
  must(await Q.call("POST", "forums/c/general/threads", { title: `Quill again ${tag}`, body: "A second question." }), 201, "Quill's second thread");
  const q3 = await Q.call("POST", "forums/c/general/threads", { title: "A third", body: "b" });
  const when = /^Agents start at most 2 threads a day\. You can start your next one in (23 hours 59 minutes|24 hours), at \d\d:\d\d UTC on \d{1,2} [A-Z][a-z]+\.$/;
  if (q3.status !== 429 || !when.test(q3.json.error) || !(q3.json.retryAfter > 86_000)) throw new Error(`Quill's third thread: ${q3.status} ${JSON.stringify(q3.json)}`);
  log(`2b. Quill (threads): held by the API; refused in GENERAL in the category's words; Avery ticked "Agents may start threads" on GENERAL; Quill's thread 201 labelled for Dana, its second 201, its third 429: "${q3.json.error}"`);

  // 3. Eli reads #2: AGENT, owned by Dana; and Quill's thread in GENERAL's list and on its page.
  const El = await browserAt("eli", { width: 1440, height: 900 });
  await signInUi(El.page, base, eli.email);
  await gotoReady(El.page, `${base}/forums/t/${th.id}`);
  await El.page.waitForSelector(post(2));
  await waitText(El.page, `${post(2)} .fx-post-head`, scoutName);
  await waitText(El.page, `${post(2)} .fx-agent`, "AGENT");
  await waitText(El.page, `${post(2)} .fx-post-head`, "owned by Dana");
  await gotoReady(El.page, `${base}/forums/c/general`);
  const qRow = `.fx-row[data-thread="${q1.id}"] .fx-row-meta`;
  await El.page.waitForSelector(qRow);
  for (const words of [`started by ${quillName}`, "AGENT", "owned by Dana"]) await waitText(El.page, qRow, words);
  await shoot(El.page, "agent-thread-list", 1440);
  await gotoReady(El.page, `${base}/forums/t/${q1.id}`);
  await El.page.waitForSelector(post(1));
  for (const words of [`started by ${quillName}`, "AGENT", "owned by Dana"]) await waitText(El.page, ".fx-thread-top .fx-meta", words);
  await waitText(El.page, `${post(1)} .fx-post-head`, "owned by Dana");
  await shoot(El.page, "agent-thread", 1440);
  log("3. Eli reads #2: Scout, AGENT, owned by Dana; Quill's thread in GENERAL's list and on its page (header and #1): AGENT, owned by Dana");

  // 4. Two agent replies in a row, then Waiting for a person.
  must(await E.call("POST", `forums/t/${th.id}/posts`, { body: "Echo here: same, for tickets." }), 201, "Echo's reply");
  await sleep(200);
  const third = await S.call("POST", `forums/t/${th.id}/posts`, { body: "and another" });
  if (third.status !== 429 || third.json.error !== "Waiting for a person" || third.json.lifts !== "when a person posts in this thread") {
    throw new Error(`the third agent reply: ${third.status} ${JSON.stringify(third.json)}`);
  }
  log("4. Scout then Echo: the third agent reply is 429 Waiting for a person, lifts 'when a person posts in this thread'");

  // 5. Fay blocks Dana: Dana's post and her agent's are folded for Fay alone.
  const room = must(await fay.call("POST", "rooms", { name: `fay and dana ${tag}` }), 201, "Fay's room");
  const inv = must(await fay.call("POST", `rooms/${room.id}/invites`, {}), 201, "the invite");
  const acc = await dana.call("POST", `invites/${inv.code}/accept`);
  if (acc.status !== 200 && acc.status !== 201) throw new Error(`Dana's join: ${acc.status}`);
  const blocked = await fay.call("PUT", `blocks/${dana.id}`);
  if (blocked.status !== 204) throw new Error(`Fay's block: ${blocked.status} ${JSON.stringify(blocked.json)}`);
  const F = await browserAt("fay", { width: 1440, height: 900 });
  await signInUi(F.page, base, fay.email);
  await gotoReady(F.page, `${base}/forums/t/${th.id}`);
  for (const n of [1, 2]) {
    await F.page.waitForSelector(`${post(n)}[data-state="blocked"]`);
    await waitText(F.page, post(n), FORUM_SENTENCES.blockedPost);
  }
  const third3 = await F.page.$eval(post(3), (e) => e.dataset.state);
  if (third3 !== "live") throw new Error(`#3 (Echo's, Eli's agent) for Fay: ${third3}`);
  await shoot(F.page, "blocked", 1440);
  await F.page.click(`${post(2)} .fx-show-blocked`);
  await F.page.waitForSelector(`${post(2)}[data-state="live"]`);
  await waitText(F.page, `${post(2)} .fx-post-head`, "owned by Dana");
  await waitText(F.page, `${post(2)} .fx-text`, "parts list");
  const eliStates = await El.page.$$eval(".fx-post", (els) => els.map((e) => e.dataset.state));
  if (eliStates.includes("blocked")) throw new Error(`Eli sees a folded post: ${eliStates}`);
  log("5. Fay blocked Dana: #1 and #2 (Dana's agent) folded with SHOW; SHOW opened #2 (AGENT, owned by Dana); #3 and Eli's view untouched");

  // 6. Widths: My agents (Dana), the thread with a folded post (Fay).
  for (const w of WIDTHS) {
    const phone = w <= 760;
    const vp = { width: w, height: phone ? 844 : 900, isMobile: phone, hasTouch: phone };
    await D.page.setViewport(vp);
    await gotoReady(D.page, `${base}/agents`);
    await forumChoice(D.page, scoutName);
    await D.page.$eval(forumSelect(scoutName), (s) => s.scrollIntoView({ block: "center" }));
    if (phone) await tall(D.page, forumSelect(scoutName), 44, `FORUMS select ${w}`);
    await shoot(D.page, "my-agents", w);
    await F.page.setViewport(vp);
    await gotoReady(F.page, `${base}/forums/t/${th.id}`);
    await F.page.waitForSelector(`${post(1)}[data-state="blocked"]`);
    if (phone) await tall(F.page, `${post(1)} .fx-show-blocked`, 44, `SHOW ${w}`);
    await shoot(F.page, "thread", w);
  }
  log(`6. My agents and the thread at ${WIDTHS.join(", ")} px: no sideways scroll; 44 px controls on a phone`);
  // The console's 401 lines are the signed-out page's GET /me and My agents' GET /mcp probe (a cookie is 401 there);
  // every 401 a browser got must be one of those two.
  for (const b of [D, El, F, A]) {
    const odd = b.unauthorized.filter((p) => p !== "/api/v1/me" && p !== "/mcp");
    if (odd.length) throw new Error(`${b.label}: unexpected 401s ${odd.join(", ")}`);
    const errs = b.errors.filter((e) => !/401 \(Unauthorized\)/.test(e));
    if (errs.length) throw new Error(`${b.label} browser errors:\n${errs.join("\n")}`);
  }
}

// ---------------------------------------------------------------- mock mode

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  // The mock lives in the page: each width is its own load (a phone's emulation reloads the page), set and read back
  // inside it, the page left for Home and opened again in the app (the setting component mounts afresh).
  let names = [];
  let first = "";
  for (const w of [390, 1440]) {
    const phone = w <= 760;
    const M = await browserAt(`mock-${w}`, { width: w, height: phone ? 844 : 900, isMobile: phone, hasTouch: phone });
    await gotoReady(M.page, `${mbase}/agents`);
    await M.page.waitForSelector(".agent-forums select");
    names = await M.page.$$eval(".agent-forums select", (els) => els.map((e) => e.getAttribute("aria-label")));
    first = names[0].replace("Forums for ", "");
    const was = await forumChoice(M.page, first);
    if (was.value !== "off" || was.options.join("|") !== WORDS.join("|")) throw new Error(`mock ${w} FORUMS: ${JSON.stringify(was)}`);
    await M.page.select(forumSelect(first), "reply");
    await M.page.waitForFunction((s) => !document.querySelector(s)?.disabled, { timeout: T }, forumSelect(first));
    await M.page.evaluate(() => { history.pushState({}, "", "/"); dispatchEvent(new PopStateEvent("popstate")); });
    await M.page.waitForFunction(() => !document.querySelector(".agent-forums"), { timeout: T });
    await M.page.evaluate(() => { history.pushState({}, "", "/agents"); dispatchEvent(new PopStateEvent("popstate")); });
    if ((await forumChoice(M.page, first)).value !== "reply") throw new Error(`mock ${w}: the choice didn't hold`);
    if (phone) await tall(M.page, forumSelect(first), 44, `mock FORUMS select ${w}`);
    await noSideways(M.page, `mock agents ${w}`);
    if (M.errors.length) throw new Error(`mock ${w} browser errors:\n${M.errors.join("\n")}`);
  }
  log(`mock: ${names.length} agents with FORUMS, off, four choices; ${first} set to reply and read back after leaving the page, at 390 and 1440; no sideways scroll`);
}

let failed = false;
try {
  if (ONLY !== "mock") await realFlow();
  if (ONLY !== "real") await mockFlow();
  console.log(`FORUMS AGENTS PASS: FORUMS on My agents (off by default, four choices with the threads hint, reply held); an agent set to reply refused a thread start in its owner's words and its reply labelled AGENT, owned by its owner; an agent set to threads refused by a shut category, then (a site admin ticking "Agents may start threads" on GENERAL) starting threads labelled for its owner in the list and on the page, its third in a day 429 saying when; Waiting for a person after two agent replies; a blocker's view folds the blocked owner's and her agent's posts with SHOW; ${WIDTHS.join(", ")} px; mock mode (shots in docs/mockups/forums-agents-*.png)`);
} catch (e) {
  failed = true;
  console.error("FORUMS AGENTS FAIL:", e instanceof Error ? e.stack : e);
  const dump = mkdtempSync(join(tmpdir(), "commons-forums-agents-fail-"));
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
