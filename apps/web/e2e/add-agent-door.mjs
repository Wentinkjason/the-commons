// What: browser check for the room header's + ADD MY AGENT door (2026-12-17, the beta testers K and Kevin: the member
// column, the only place the button lived, folds away in split screen and narrow windows, so "their agent can't get in").
// In mock mode, at 344, 390, 768, 1024, 1280 and 1440 px (touch at 344, 390 and 768), for a room (#hand-project, Jason
// owns it) and a table (The Sunken Library, /tabletop/7KQ2M9AB): it first writes down where + ADD MY AGENT can be
// reached without the door (the member column on screen, or behind the header's members button, and how many clicks),
// then checks the door: in the header, on screen with no click, a real button reachable by Tab, 44 px tall on touch,
// no sideways scroll, one click opens the same popover as the member column's (Jason's agents with ADD, the explainer),
// Escape closes it and focus goes back to the door; ADD from the door puts the agent in the room's AGENTS list. In
// #workroom (Sam's room, its owner chose "the owner and mods") the door says the refusal the member column says for the
// API's sentence (refusal-help.ts), with the help line saying who can change it. At 1440 the member column's own button is still there, and the two don't look
// the same (the header's is the outlined one, like + INVITE).
// Why: K, 2026-12-15: "Could the button also live somewhere that never folds away, like the room header or the room's
// menu?" This is the check that fails without the door.
// How: like tabletop.mjs's mock step it binds NO fixed port: vite builds the mock bundle into a temp folder and
// `vite preview` serves it on a free ephemeral port (never a protected one); Chrome runs headless on a throwaway profile
// (lib/chrome.mjs); at the end it closes only what it started.
// Run:   node apps/web/e2e/add-agent-door.mjs      (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: shots add-agent-door-{room,table}-<width>.png (door open) in ADD_AGENT_DOOR_OUT, or a temp folder (never
// committed). Prints the before/after table, then "ADD AGENT DOOR PASS" or "ADD AGENT DOOR FAIL: ...".
// What makes it stale: the door's class names (.ra-door, .ra-door-btn, .ra-door-pop), the member column's (.room-agents,
// .ra-add-btn, .members-btn), the mock's rooms and agents (r_hand, r_work, 7KQ2M9AB, Bench Bot), or the API's
// refusal sentence for policy "mods" (apps/api/src/rooms/agents.ts policyRefusal).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs";
import { gotoReady } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const outDir = process.env.ADD_AGENT_DOOR_OUT || mkdtempSync(join(tmpdir(), "commons-add-agent-door-shots-"));
mkdirSync(outDir, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8794, 8795, 8831, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1280, 1440];
const SHOT_WIDTHS = new Set([344, 390, 768, 1440]);
const TOUCH = new Set([344, 390, 768]);
const PLACES = [
  { key: "room", url: "/r/r_hand", what: "#hand-project" },
  { key: "table", url: "/tabletop/7KQ2M9AB", what: "The Sunken Library" },
];
/** The API's refusal for policy "mods" (apps/api/src/rooms/agents.ts; the mock says the same: mock-room-agents.test.ts),
 *  as the member column has shown it since the testers' repair of 2026-12-02 (refusal-help.ts addRefusalHelp, keyed on
 *  the API's sentence): the sentence, then who can change it and where. The door draws the same component. */
const MODS_REFUSAL = "Only this room's owner and mods can bring AI agents in.";
const MODS_NEXT = "The owner can open this to every member in the room's settings (the ⚙ menu in the room's header, AGENT SETTINGS, WHO MAY BRING THEIR OWN AGENTS).";

const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[add-agent-door ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-aad-${label}-`)); temps.push(d); return d; };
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

async function pageAt(width) {
  const touch = TOUCH.has(width);
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${width}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
    defaultViewport: { width, height: width < 760 ? 844 : 900, hasTouch: touch, isMobile: touch },
  });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  return { page, errors, touch };
}

/** Is this element drawn inside the viewport (not translated off it, not hidden)? */
const onScreen = (page, sel) => page.evaluate((sel) => {
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (st.visibility === "hidden" || st.display === "none" || r.width === 0 || r.height === 0) continue;
    if (r.right > 0 && r.left < innerWidth - 1 && r.bottom > 0 && r.top < innerHeight) return true;
  }
  return false;
}, sel);

async function noSideways(page, what) {
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w: innerWidth }));
  if (fit.sw > fit.w || fit.bw > fit.w) throw new Error(`${what}: wider than the screen (${JSON.stringify(fit)})`);
}

/** Without the door: where + ADD MY AGENT is reachable, and in how many clicks (counting the press that opens it). */
async function withoutDoor(page) {
  if (await onScreen(page, ".room-agents .ra-add-btn")) return "member column, 1 click";
  if (await onScreen(page, ".roomhead .members-btn")) {
    await page.click(".roomhead .members-btn");
    await sleep(400); // the drawer's slide
    const there = await onScreen(page, ".room-agents .ra-add-btn");
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.evaluate(() => document.querySelector(".scrim")?.click());
    await sleep(300);
    return there ? "behind the N MEMBERS button, 2 clicks" : "not reachable";
  }
  return "not reachable";
}

async function run() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const base = `http://127.0.0.1:${port}`;
  const rows = [];
  const fails = [];

  for (const width of WIDTHS) {
    const { page, errors, touch } = await pageAt(width);
    for (const place of PLACES) {
      const what = `${place.what} at ${width}`;
      await gotoReady(page, `${base}${place.url}`);
      await page.waitForSelector(".roomhead");
      await sleep(300);
      const before = await withoutDoor(page);
      const door = await onScreen(page, ".roomhead .ra-door-btn");
      rows.push({ width, place: place.key, before, door: door ? "header, 1 click" : "none" });
      if (!door) { fails.push(`${what}: no + ADD MY AGENT door on screen in the header`); continue; }

      // Keyboard: Tab reaches it (it is a real button, not hidden from the tab order).
      const tabbable = await page.$eval(".roomhead .ra-door-btn", (b) => b.tagName === "BUTTON" && b.tabIndex >= 0 && !b.disabled);
      if (!tabbable) fails.push(`${what}: the door is not a tabbable button`);
      const h = await page.$eval(".roomhead .ra-door-btn", (b) => b.getBoundingClientRect().height);
      if (touch && h < 44) fails.push(`${what}: the door is ${h} px tall on touch`);
      const name = await page.$eval(".roomhead .ra-door-btn", (b) => b.getAttribute("aria-label") ?? b.textContent);
      if (!/add my agent/i.test(name)) fails.push(`${what}: the door's name reads "${name}"`);
      await noSideways(page, `${what}, door closed`);

      // Open it from the keyboard: focus, Enter.
      await page.focus(".roomhead .ra-door-btn");
      await page.keyboard.press("Enter");
      await page.waitForSelector(".roomhead .ra-door-pop");
      await page.waitForFunction(() => /ADD|no agents|already here/i.test(document.querySelector(".roomhead .ra-door-pop")?.textContent ?? ""), { timeout: T });
      const pop = await page.$eval(".roomhead .ra-door-pop", (p) => {
        const r = p.getBoundingClientRect();
        return { left: r.left, right: r.right, text: p.textContent ?? "", adds: [...p.querySelectorAll(".ra-add-list li .member-name")].map((x) => x.textContent) };
      });
      if (pop.left < 0 || pop.right > width + 0.5) fails.push(`${what}: the popover runs off the screen (${pop.left}..${pop.right})`);
      if (!pop.adds.length) fails.push(`${what}: the door's popover offers no agent: "${pop.text}"`);
      if (!pop.text.includes("If you leave this room, your agents leave with you.")) fails.push(`${what}: the popover has no explainer`);
      await noSideways(page, `${what}, door open`);
      if (SHOT_WIDTHS.has(width)) await page.screenshot({ path: join(outDir, `add-agent-door-${place.key}-${width}.png`) });
      await page.keyboard.press("Escape");
      await sleep(100);
      if (await page.$(".roomhead .ra-door-pop")) fails.push(`${what}: Escape didn't close the popover`);
      const back = await page.evaluate(() => document.activeElement?.classList.contains("ra-door-btn"));
      if (!back) fails.push(`${what}: focus didn't go back to the door after Escape`);

      // 1440: both buttons on screen, not two identical loud ones.
      if (width === 1440) {
        const looks = await page.evaluate(() => {
          const a = document.querySelector(".roomhead .ra-door-btn"), b = document.querySelector(".room-agents .ra-add-btn");
          const s = (el) => { const c = getComputedStyle(el); return `${c.backgroundColor}|${c.color}|${c.borderColor}`; };
          return a && b ? { door: s(a), column: s(b) } : undefined;
        });
        if (!looks) fails.push(`${what}: the member column's + ADD MY AGENT is gone at 1440`);
        else if (looks.door === looks.column) fails.push(`${what}: the door and the column's button look the same (${looks.door})`);
      }
    }

    // ADD from the door (once, at 390 and 1440): the agent lands in the AGENTS list.
    if ((width === 390 || width === 1440) && rows.some((r) => r.width === width && r.door !== "none")) {
      await gotoReady(page, `${base}/r/r_arcade`);
      await page.waitForSelector(".roomhead .ra-door-btn");
      await page.click(".roomhead .ra-door-btn");
      await page.waitForSelector(".roomhead .ra-door-pop .ra-add-list li");
      const agent = await page.$eval(".roomhead .ra-door-pop .ra-add-list li .member-name", (x) => x.textContent);
      await page.click(".roomhead .ra-door-pop .ra-add-list li .ra-go");
      await page.waitForFunction(() => !document.querySelector(".roomhead .ra-door-pop"), { timeout: T });
      await page.waitForFunction((n) => [...document.querySelectorAll(".room-agents li")].some((li) => li.textContent?.includes(n)), { timeout: T }, agent)
        .catch(() => fails.push(`#arcade at ${width}: ADD ${agent} from the door, and the AGENTS list never showed it`));
      log(`${width}px: ADD ${agent} from the header door in #arcade; the member list holds it`);

      // A room whose owner chose "the owner and mods": the API's refusal, word for word, with who can change it.
      await gotoReady(page, `${base}/r/r_work`);
      await page.waitForSelector(".roomhead .ra-door-btn");
      await page.click(".roomhead .ra-door-btn");
      await page.waitForFunction((s) => { const t = document.querySelector(".roomhead .ra-door-pop")?.textContent ?? ""; return t.includes(s[0]) && t.includes(s[1]); }, { timeout: T }, [MODS_REFUSAL, MODS_NEXT])
        .catch(async () => fails.push(`#workroom at ${width}: the door's refusal reads "${await page.$eval(".roomhead .ra-door-pop", (p) => p.textContent).catch(() => "(no popover)")}"`));
      await noSideways(page, `#workroom at ${width}, refusal open`);
      if (SHOT_WIDTHS.has(width)) await page.screenshot({ path: join(outDir, `add-agent-door-refused-${width}.png`) });
      log(`${width}px: #workroom's door says "${MODS_REFUSAL}" with its help`);
    }
    if (errors.length) fails.push(`browser errors at ${width}:\n${errors.join("\n")}`);
  }

  console.log("width | place | without the door | the door");
  for (const r of rows) console.log(`${r.width} | ${r.place} | ${r.before} | ${r.door}`);
  if (fails.length) throw new Error(fails.join("\n"));
}

let failed = false;
try {
  await run();
  console.log(`ADD AGENT DOOR PASS: the header's + ADD MY AGENT at ${WIDTHS.join(", ")} px in a room and at a table; keyboard, 44 px on touch, no sideways scroll, ADD works, the API's refusal (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("ADD AGENT DOOR FAIL:", e instanceof Error ? e.message : e, `(shots in ${outDir})`);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  await sleep(300);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
