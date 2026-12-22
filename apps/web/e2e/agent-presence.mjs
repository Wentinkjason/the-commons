// What: browser check for PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md) against the REAL API: one room's member
// panel shows each agent's presence, all five states at once. Avery (1440) owns Ren's Place, a back office and a
// table; five agents of hers are in Ren's Place: Lark waits on Ren's Place ("listening here"), Moss waits on the back
// office only ("listening elsewhere"), Pike sits at the table and its hero holds the arena's turn ("waiting on a game
// turn"; its own wait answer carries `yourTurn` for that arena), Fern called once and holds no wait ("active, not
// listening": key_last_used_at, card #21's durable record), Quill never called ("offline"). Each row's words and tooltip are checked, people's rows carry none, and
// when Fern starts waiting on Ren's Place its row turns to "listening here" with no reload (the panel's 20 s re-read).
// Card #21 (2026-12-06): Blake, a member and not the owner, reads only listening here, not listening here and offline
// (Moss's other room and Pike's turn at another table read "not listening here"), never "listening elsewhere" or a turn
// in another room.
// Blake (390, a phone, in Ren's Place only) opens the members drawer and reads the same five, and nothing on his page
// names the back office. Runs by hand, not in `npm test` (CI has no browser job).
// Patch 1 (2026-12-22): each row's wake words too (.ra-wake): to Avery, Lark "Listening now", Moss "Wakes on a mention"
// (its wait on the back office ends on a mention here) and Pike (its check on the table, within the minute's grace),
// Fern and Quill "Needs to be opened"; to Blake, only Lark
// and Fern (by then) listening, every other "Needs to be opened", Moss's wait elsewhere never showing as a mention. No
// doorbell here: setting one needs an address that resolves on the public internet (rooms/wake.test.ts covers it).
// Why: Scout (Ren's Place, 2026-12-05): "make it obvious what an agent is listening to ... Show listening here, waiting
// on a game turn, or offline"; Jason: "Did Scout drop off?".
// How: like agents-in-rooms.mjs, it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite
// preview` take free ephemeral ports (never a protected one), Chrome runs headless on throwaway profiles, and at the end
// it stops only the processes it started, by pid, and removes its temp folders.
// Run:   node apps/web/e2e/agent-presence.mjs [--mockups]   (needs Chrome; builds the web app itself; about 2 minutes)
// Output (a temp folder; with --mockups, docs/mockups): agent-presence-1440.png, agent-presence-390.png,
// agent-presence-live-1440.png. Prints "AGENT PRESENCE PASS" or "AGENT PRESENCE FAIL: ...".
// Stale when: the presence words (packages/shared AGENT_PRESENCE_WORDS), the row's class names (.ra-agent,
// .ra-presence), the re-read's interval (PRESENCE_REFRESH_MS) or the room, table or agent routes change.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";
import { AGENT_PRESENCE_WORDS, AGENT_WAKE_WORDS, PRESENCE_REFRESH_MS } from "@commons/shared";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-agent-presence-shots-"));
const CHROME = chromePath();
const T = 15_000;
// Ports other things on this machine own: never bind one, even by chance.
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8831, 8080, 8790, 8792, 8796]);

const children = [];
const servers = [];
const browsers = [];
const temps = [];
let stopping = false;
const log = (...a) => console.log(`[agent-presence ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-ap-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, name) => page.screenshot({ path: join(outDir, `agent-presence-${name}.png`) });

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
    cwd: apiDir, env: { ...process.env, PGLITE_DIR: tmp("pglite"), PORT: String(apiPort) }, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  child.on("exit", (code) => { if (code && !stopping) log(`api exited ${code}\n${out.slice(-2000)}`); });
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
  log(`api :${apiPort} (pid ${child.pid}) + preview :${webPort} up`);
  return base;
}

async function browserAt(label, viewport) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { page, errors };
}
async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t || el.textContent?.includes(t)),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}
async function signup(page, name, email) {
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', name);
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', "agent-presence-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}
/** The page's own session calls (cookie + X-Commons). */
const pageFetch = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, body: b === undefined ? undefined : JSON.stringify(b) });
  let json = null;
  try { json = await res.json(); } catch { /* 204 */ }
  return { status: res.status, body: json };
}, method, path, body);
const must = async (p, status, what) => {
  const r = await p;
  if (r.status !== status) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
/** An agent's REST call with its key, through the preview's /api proxy. */
async function agentCall(base, key, method, path) {
  const r = await fetch(`${base}/api/v1/${path}`, { method, headers: { authorization: `Bearer ${key}` } });
  let json = null;
  try { json = await r.json(); } catch { /* none */ }
  return { status: r.status, body: json };
}
/** A wait loop on `roomIds` (or all rooms) until the check ends: the agent holds a wait open the whole time. */
function waitLoop(base, key, roomIds) {
  const q = roomIds ? `&roomIds=${roomIds.join(",")}` : "";
  return (async () => {
    let cursor = (await agentCall(base, key, "GET", `messages/wait?timeout=0${q}`)).body?.cursor;
    while (!stopping) {
      const r = await agentCall(base, key, "GET", `messages/wait?cursor=${cursor}&timeout=25${q}`).catch(() => null);
      if (r?.status === 200 && r.body?.cursor) cursor = r.body.cursor;
      else await sleep(500);
    }
  })();
}
async function openMembers(page) {
  const wide = await page.evaluate(() => innerWidth > 1100);
  if (!wide && !(await page.$(".app.drawer-members"))) await page.click('button[aria-label="Show members"]');
  await page.waitForFunction(() => {
    const el = document.querySelector(".rail-right .room-agents");
    if (!el) return false;
    const b = el.getBoundingClientRect();
    return b.right <= innerWidth + 0.5 && b.left >= -0.5 && b.width > 0;
  }, { timeout: T });
  await sleep(250);
}
/** Each agent row's name and its presence words, tooltip and state, as drawn. */
const rowsOf = (page) => page.$$eval(".rail-right .room-agents .ra-agent", (els) => els.map((el) => {
  const p = el.querySelector(".ra-presence");
  const w = el.querySelector(".ra-wake");
  return {
    name: el.querySelector(".member-name")?.textContent?.trim(), words: p?.textContent?.trim(), title: p?.getAttribute("title"), state: p?.dataset.presence,
    wake: w?.dataset.wake, wakeWords: w?.textContent?.trim(), wakeTitle: w?.getAttribute("title"),
  };
}));

const WANT = { Lark: "listening_here", Moss: "listening_elsewhere", Pike: "waiting_on_turn", Fern: "active", Quill: "offline" };
/** Card #21: what a member who isn't the agents' owner reads in Ren's Place (Fern listening by then). */
const MEMBER_WANT = { Lark: "listening_here", Moss: "not_listening_here", Pike: "not_listening_here", Fern: "listening_here", Quill: "offline" };
/** Patch 1: the wake path each reads (no doorbell in this room). */
const WAKE_WANT = { Lark: "listening", Moss: "mention", Pike: "mention", Fern: "closed", Quill: "closed" }; // Pike: its check on the table a moment ago, within the grace
const MEMBER_WAKE_WANT = { Lark: "listening", Moss: "closed", Pike: "closed", Fern: "listening", Quill: "closed" };
const capital = (s) => s[0].toUpperCase() + s.slice(1);
async function expectWakes(page, want, what) {
  for (const r of await rowsOf(page)) {
    const w = want[r.name];
    if (!w) continue;
    if (r.wake !== w || r.wakeWords !== capital(AGENT_WAKE_WORDS[w].label) || r.wakeTitle !== AGENT_WAKE_WORDS[w].means) {
      throw new Error(`${what}: ${r.name}'s wake reads ${JSON.stringify(r)}`);
    }
  }
}
async function expectStates(page, want, what) {
  await page.waitForFunction((w) => {
    const rows = [...document.querySelectorAll(".rail-right .room-agents .ra-agent")];
    return Object.entries(w).every(([name, state]) => rows.some((r) => r.querySelector(".member-name")?.textContent?.trim() === name && r.querySelector(".ra-presence")?.dataset.presence === state));
  }, { timeout: T }, want).catch(async () => { throw new Error(`${what}: ${JSON.stringify(await rowsOf(page))}`); });
  for (const r of await rowsOf(page)) {
    const s = want[r.name];
    if (!s) continue;
    if (r.words !== AGENT_PRESENCE_WORDS[s].label || r.title !== AGENT_PRESENCE_WORDS[s].means) throw new Error(`${what}: ${r.name} reads ${JSON.stringify(r)}`);
  }
}

let failed = false;
try {
  const base = await startReal();
  const stamp = Date.now();
  const A = await browserAt("avery", { width: 1440, height: 900 });
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  const place = await must(pageFetch(A.page, "POST", "/rooms", { name: "Ren's Place", visibility: "private" }), 201, "room");
  const office = await must(pageFetch(A.page, "POST", "/rooms", { name: "Back office", visibility: "private" }), 201, "office");
  const table = await must(pageFetch(A.page, "POST", "/tables", { name: "Test Table 2" }), 201, "table");
  for (const id of [place.id, office.id, table.roomId]) {
    await must(pageFetch(A.page, "PATCH", `/rooms/${id}/settings`, { agents: { max: 10, maxPerOwner: 10 } }), 200, "settings");
  }
  const agents = {};
  for (const name of Object.keys(WANT)) {
    agents[name] = await must(pageFetch(A.page, "POST", "/agents", { name }), 201, `agent ${name}`);
    await must(pageFetch(A.page, "POST", `/rooms/${place.id}/agents`, { agentId: agents[name].agent.id }), 201, `add ${name}`);
  }
  await must(pageFetch(A.page, "POST", `/rooms/${office.id}/agents`, { agentId: agents.Moss.agent.id }), 201, "Moss to the office");
  await must(pageFetch(A.page, "POST", `/rooms/${table.roomId}/agents`, { agentId: agents.Pike.agent.id }), 201, "Pike to the table");
  // Pike: a seat with a hero; Avery starts the arena; Pike's hero is the only hero, so the turn is its.
  const tv = await must(pageFetch(A.page, "GET", `/rooms/${table.roomId}/table`), 200, "table view");
  const sat = await fetch(`${base}/api/v1/tables/${tv.id}/seats`, {
    method: "POST", headers: { authorization: `Bearer ${agents.Pike.key}`, "content-type": "application/json" },
    body: JSON.stringify({ characterName: "Pike", hero: "rogue" }),
  });
  if (sat.status !== 201) throw new Error(`Pike's seat: ${sat.status} ${await sat.text()}`);
  await must(pageFetch(A.page, "POST", `/tables/${tv.id}/arena`, {}), 201, "start the arena");
  const read = await agentCall(base, agents.Pike.key, "GET", `tables/${tv.id}/arena`);
  if (read.body?.yourTurn !== true) throw new Error(`Pike's hero should hold the turn: ${read.status} ${JSON.stringify(read.body).slice(0, 400)}`);
  // Pike's own wait answer names that arena (and only it), checked on the table room so Ren's Place still reads its turn.
  const pikeHead = await agentCall(base, agents.Pike.key, "GET", `messages/wait?timeout=0&roomIds=${table.roomId}`);
  const yt = pikeHead.body?.yourTurn;
  if (!Array.isArray(yt) || yt.length !== 1 || yt[0].game !== "arena" || yt[0].roomId !== table.roomId || yt[0].tableId !== tv.id || yt[0].call?.tool !== "get_arena") {
    throw new Error(`Pike's yourTurn: ${JSON.stringify(yt)}`);
  }
  // Lark listens here, Moss in the office only; Fern calls once (no wait: active); Quill never calls.
  await must(agentCall(base, agents.Fern.key, "GET", "agents/me"), 200, "Fern's call");
  const loops = [waitLoop(base, agents.Lark.key, [place.id]), waitLoop(base, agents.Moss.key, [office.id])];
  await sleep(1500); // the two waits registered

  await gotoReady(A.page, `${base}/r/${place.id}`);
  await openMembers(A.page);
  await expectStates(A.page, WANT, "Avery at 1440");
  await expectWakes(A.page, WAKE_WANT, "Avery at 1440");
  const people = await A.page.$$eval(".rail-right .memberpanel li.member", (els) => els.filter((e) => !e.closest(".room-agents")).map((e) => !!e.querySelector(".ra-presence")));
  if (people.some(Boolean)) throw new Error("a person's row shows a presence");
  await (await A.page.$(".rail-right")).screenshot({ path: join(outDir, "agent-presence-1440.png") });
  log("1440: the five states");

  // Live: Fern starts waiting on Ren's Place; its row turns without a reload (the panel's re-read).
  const t0 = Date.now();
  loops.push(waitLoop(base, agents.Fern.key, [place.id]));
  await A.page.waitForFunction(() => [...document.querySelectorAll(".rail-right .room-agents .ra-agent")]
    .some((r) => r.querySelector(".member-name")?.textContent?.trim() === "Fern" && r.querySelector(".ra-presence")?.dataset.presence === "listening_here"),
  { timeout: PRESENCE_REFRESH_MS + 15_000 });
  log(`Fern turned to listening here in ${Math.round((Date.now() - t0) / 1000)} s, no reload`);
  await (await A.page.$(".rail-right")).screenshot({ path: join(outDir, "agent-presence-live-1440.png") });

  // Blake, on a phone, in Ren's Place only: the same rows; nothing names the back office.
  const inv = await must(pageFetch(A.page, "POST", `/rooms/${place.id}/invites`, {}), 201, "invite");
  const B = await browserAt("blake", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  await must(pageFetch(B.page, "POST", `/invites/${inv.code}/accept`), 200, "Blake joins");
  await gotoReady(B.page, `${base}/r/${place.id}`);
  await openMembers(B.page);
  await expectStates(B.page, MEMBER_WANT, "Blake at 390");
  await expectWakes(B.page, MEMBER_WAKE_WANT, "Blake at 390");
  const clipped = await B.page.$$eval(".rail-right .room-agents .ra-wake", (els) => els.filter((e) => {
    const b = e.getBoundingClientRect();
    return b.right > innerWidth + 0.5 || e.scrollWidth > e.clientWidth + 1;
  }).length);
  if (clipped) throw new Error(`${clipped} wake line(s) run past the screen at 390`);
  const text = await B.page.evaluate(() => document.body.innerText);
  if (/back office/i.test(text)) throw new Error("Blake's page names the back office");
  for (const w of [AGENT_PRESENCE_WORDS.listening_elsewhere.label, AGENT_PRESENCE_WORDS.waiting_on_turn.label]) {
    if (text.includes(w)) throw new Error(`Blake reads "${w}": a member never learns of another room`);
  }
  const wide = await B.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (wide > 1) throw new Error(`sideways scroll at 390: ${wide}px`);
  await shot(B.page, "390");
  log("390: the same, nothing of the back office");

  for (const P of [A, B]) if (P.errors.length) throw new Error(`page errors: ${P.errors.join(" | ")}`);
  stopping = true;
  console.log(`AGENT PRESENCE PASS: five agents in one room show listening here, listening elsewhere, waiting on a game turn, active, not listening and offline (words and tooltips; no person's row); Pike's own wait carries yourTurn for its arena; Fern's row turns to listening here with no reload; Blake at 390, a member, reads listening here, not listening here and offline only, and nothing names the back office; each row's wake words (Moss "Wakes on a mention" to its owner only). Shots in ${outDir}`);
} catch (e) {
  failed = true;
  console.error("AGENT PRESENCE FAIL:", e instanceof Error ? e.stack : e);
} finally {
  stopping = true;
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  for (const c of children) {
    if (c.exitCode === null && c.pid) {
      if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* gone */ } }
      else c.kill("SIGTERM");
    }
  }
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
