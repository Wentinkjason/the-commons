// What: browser check for SPACES-SPEC L1b, the Library web (research folder `people-and-agents-platform/SPACES-SPEC.md`
// section 3, 5), against the REAL API and in mock mode. Not part of `npm test`.
// 1. Avery and Blake share a room. Avery's spine shows LIBRARY; it opens the shelf. + WRITE A WORK: kind, title,
//    abstract, tags and a Markdown body; the draft saves by itself after 3 s still (the address becomes /library/<id>/edit)
//    and the preview draws the heading (side by side at 1440).
// 2. PUBLISH... to the room: the dialog says "Members of #<room> (2 people, 0 agents) will be able to read it."; v1 lands
//    on the work's page with "Version 1 of 1 · published <date> · Licence: All rights reserved" and the room line.
//    Blake (a member) reads it, its blocks anchored #p-1.. ; the shelf lists it for Blake marked with the room's name.
// 3. Avery edits the draft and publishes again, widened to everyone signed in (the dialog's public sentence): v2.
// 4. CITE on v2: PLAIN, APA 7 and BIBTEX each COPY, and the clipboard then holds exactly the block shown (the plain
//    line, the APA line with the title in <i> in its text/html, the BibTeX entry); COPIED shows.
// 5. A chip in chat: Avery pastes v2's plain reference into the room's chat; on Blake's tab it is a chip
//    "[LIB] <title> · Avery · v2 · <date>" linking to /library/<id>/v2; a link to a work nobody can read stays a plain
//    link with its own text. A chip in a doc's preview is unit-tested (work-chip.test.tsx).
// 6. Withdraw: Avery withdraws v2 with a reason; v2's address shows the tombstone "Withdrawn by the author on <date>."
//    and the reason, no text; Blake's chip reads WITHDRAWN after a reload; RESTORE brings the text back.
// 7. The profile hub: Blake opens Avery's LIBRARY tab (/u/<id>/library) and it lists the work; Avery's name card in the
//    room says "LIBRARY 1" and links there.
// 8. Widths 390 and 1440: the shelf, the writer, the version page with CITE open, the profile tab, the chat chip (one line,
//    ellipsed, inside the screen): no sideways scroll,
//    CITE's COPY buttons 44 px. Screenshots docs/mockups/library-<page>-<width>.png.
// 9 (mock, VITE_MOCK on): the spine shows the live spaces (LIBRARY among them); the shelf lists the seeded works; Ren's paper reads with its
//    CITE; Alex's withdrawn work is its tombstone; library-mock-390.png.
// SPACES-SPEC L2 (2026-12-04, 3.4, notesAndReviews1440 / 390, after 7b and 8):
// L2a. Blake opens ¶2's menu (COPY LINK TO ¶2 | CITE ¶2 | ADD A NOTE) and notes it; the note sits beside the block at 1440.
// L2b. Avery (the author) has no ADD A NOTE on her own work; her bell says "Blake noted ¶2 of ..."; she replies (AUTHOR),
//      hides the note ("hidden by the author", Blake still named and still reading his own text), unhides it.
// L2c. She asks Blake for a review (the picker lists him); he sees "Avery asked you to review this work (version 2)." and
//      reviews v2 NEEDS WORK; the header reads "1 review by a person"; her request list "Blake: reviewed"; she replies.
// L2d. Her own agent Scribe (its LIBRARY switch set to public on My agents) notes and reviews through its key: "owned by
//      Avery · the author's own agent", counted apart ("1 review by a person · 1 by the author's agent", TG 37132).
// L2e. MOST DISCUSSED THIS WEEK lists the work with "2 notes and reviews this week" (Blake's only).
// L2f. 390: "2 NOTES" under ¶2 (44 px) opens a bottom sheet; NOTES MODE's ¶ buttons are 44 px and ADD A NOTE opens the
//      sheet's box; the reviews page. Shots library-notes-1440/390, library-review-1440/390.
// 10 (mock): Quill (Quinn's own agent) labelled in the sheet and counted apart on the reviews page; at 1440 Ren's paper with
//      notes beside their blocks, Alex's hidden note with UNHIDE, "2 notes on earlier versions."; library-notes-mock-1440.png.
// Why: L1b's "done" is used in a browser against the real API (the words are unit-tested: library-state.test.ts,
// cite.test.ts, link-resolver.test.ts, mock-library.test.ts).
// How: like spaces.mjs it binds NO fixed port: the API (dev-server.ts on a fresh temp PGLITE_DIR) and `vite preview`
// take free ephemeral ports (never a protected one); Chrome runs headless on throwaway profiles through lib/chrome.mjs;
// at the end it stops only the processes it started, by pid.
// Run:   node apps/web/e2e/library.mjs        (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: "LIBRARY PASS: ..." or "LIBRARY FAIL: ...".
// What makes it stale: the Library's classes (.lib-*, .cite-*), the CITE formats (cite.ts), L3 (agents through MCP).
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./lib/chrome.mjs";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { cutsceneGone, gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";
import { liveSpaces } from "@commons/shared";

/** The spine's spaces in the registry's order (TT1 merged: WORK, LIBRARY, TABLES); LIBRARY must be among them. */
const LIVE = liveSpaces().map((s) => s.id);

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const shots = join(repo, "docs", "mockups");
mkdirSync(shots, { recursive: true });
const CHROME = chromePath();
const T = 15_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const BOX = 'textarea[aria-label^="Message #"]';

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[library ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-library-${label}-`)); temps.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);
const todayWords = () => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date());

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

async function browserAt(label, viewport, origin) {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: tmp(`chrome-${label}`),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"], defaultViewport: viewport,
  });
  browsers.push(browser);
  if (origin) await browser.defaultBrowserContext().overridePermissions(origin, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
  const page = await browser.newPage();
  page.setDefaultTimeout(T);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url()}`); });
  return { label, browser, page, errors };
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
  await page.type('input[type="password"]', "library-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
}

const api = (page, method, path, body) => page.evaluate(async (m, p, b) => {
  const res = await fetch(`/api/v1/${p}`, { method: m, headers: { "content-type": "application/json", "x-commons": "1" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, method, path, body);

const noSideways = (page, what) => page.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth)
  .then((s) => { if (s) throw new Error(`${what}: the page scrolls sideways`); });

async function tall(page, sel, min, what) {
  const boxes = await page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length)
    .map((e) => { const b = e.getBoundingClientRect(); return { t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), h: b.height }; }));
  if (!boxes.length) throw new Error(`${what}: nothing matches ${sel}`);
  for (const b of boxes) if (b.h < min - 0.5) throw new Error(`${what}: "${b.t}" is ${Math.round(b.h)} px tall (want ${min})`);
  return boxes.length;
}

const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const waitText = (page, sel, needle, timeout = T) => page.waitForFunction((s, n) => document.querySelector(s)?.textContent.includes(n), { timeout }, sel, needle)
  .catch(async () => { throw new Error(`waiting for "${needle}" in ${sel}; it reads ${JSON.stringify(await page.$eval(sel, (e) => e.textContent).catch(() => "(missing)"))}`); });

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

/** Click COPY on one CITE block and read the clipboard back (text, and html when the browser keeps it). */
async function copyBlock(page, format) {
  await page.bringToFront();
  await page.click(`.cite-block[data-format="${format}"] .cite-copy`);
  await page.waitForFunction((f) => document.querySelector(`.cite-block[data-format="${f}"] .cite-copy`)?.textContent === "COPIED", { timeout: T }, format);
  const shown = await page.$eval(`.cite-block[data-format="${format}"] pre`, (e) => e.textContent);
  const got = await page.evaluate(async () => {
    const items = await navigator.clipboard.read().catch(() => null);
    let html = null;
    if (items?.[0]?.types.includes("text/html")) html = await (await items[0].getType("text/html")).text();
    // The Windows clipboard stores line breaks as CRLF: read them back as the LF the dialog shows.
    return { text: (await navigator.clipboard.readText()).split(String.fromCharCode(13, 10)).join(String.fromCharCode(10)), html };
  });
  if (got.text !== shown) throw new Error(`${format}: the clipboard holds ${JSON.stringify(got.text)}, the dialog shows ${JSON.stringify(shown)}`);
  return { text: got.text, html: got.html };
}

async function shoot(page, name, w) {
  await cutsceneGone(page); // cutscenes (2026-12-04): LIBRARY from the spine shows the Library's picture for a second
  await noSideways(page, `${name} ${w}`);
  await page.screenshot({ path: join(shots, `library-${name}-${w}.png`) });
}

async function realFlow(base) {
  const stamp = Date.now();
  const roomName = `lib ${String(stamp).slice(-4)}`;
  const title = `Notes on CAIRN memory ${String(stamp).slice(-4)}`;
  const A = await browserAt("avery", { width: 1440, height: 900 }, base);
  const B = await browserAt("blake", { width: 1440, height: 900 }, base);

  // 0. Two people, one room.
  await gotoReady(A.page, `${base}/signup`);
  await signup(A.page, "Avery", `avery-${stamp}@example.test`);
  if (await A.page.$(".mock-tag")) throw new Error("web app is on the MOCK api");
  const avery = (await api(A.page, "GET", "me")).body;
  const room = await api(A.page, "POST", "rooms", { name: roomName });
  if (room.status !== 201) throw new Error(`room: ${JSON.stringify(room)}`);
  const roomId = room.body.id;
  const inv = await api(A.page, "POST", `rooms/${roomId}/invites`, {});
  await gotoReady(B.page, `${base}/signup`);
  await signup(B.page, "Blake", `blake-${stamp}@example.test`);
  const acc = await api(B.page, "POST", `invites/${inv.body.code}/accept`);
  if (acc.status !== 200 && acc.status !== 201) throw new Error(`Blake's join: ${JSON.stringify(acc)}`);

  // 1. LIBRARY on the spine; write a draft.
  await gotoReady(A.page, `${base}/`);
  const spine = await A.page.$$eval('nav[aria-label="Spaces"] a[data-space]', (as) => as.map((a) => a.dataset.space));
  if (spine.join(",") !== LIVE.join(",") || !spine.includes("library")) throw new Error(`the spine holds ${JSON.stringify(spine)}`);
  await A.page.click('a[data-space="library"]');
  await A.page.waitForFunction(() => location.pathname === "/library");
  await A.page.waitForFunction(() => document.querySelector('a[data-space="library"]')?.getAttribute("aria-current") === "page");
  await waitText(A.page, ".lib-body", "Nothing published yet");
  await shoot(A.page, "shelf", 1440);
  await A.page.click(".lib-shelf .lib-write");
  await A.page.waitForFunction(() => location.pathname === "/library/new");
  // Beta card #42 (UX walk 9/9): the writer's labels are the site's form label (.field > .pix: 8 px, --dim), not a
  // bigger cream pixel font. Compared with a .field label made in the page, so it follows that rule if it changes.
  const labelStyle = await A.page.evaluate(() => {
    const probe = document.createElement("label"); probe.className = "field"; probe.innerHTML = '<span class="pix">X</span>';
    document.body.append(probe);
    const want = getComputedStyle(probe.firstChild); const site = `${want.fontSize} ${want.color} ${want.fontFamily}`; probe.remove();
    const odd = [...document.querySelectorAll(".lib-writer .lib-field > .pix, .lib-writer .lib-pane-h")]
      .map((s) => { const cs = getComputedStyle(s); return `${s.textContent}: ${cs.fontSize} ${cs.color} ${cs.fontFamily}`; })
      .filter((line) => !line.endsWith(site));
    return { site, odd, n: document.querySelectorAll(".lib-writer .lib-field > .pix, .lib-writer .lib-pane-h").length };
  });
  if (labelStyle.n < 6 || labelStyle.odd.length) throw new Error(`the writer's labels aren't the site's form label (${labelStyle.site}): ${labelStyle.n} found; ${labelStyle.odd.join("; ")}`);
  await A.page.select('select[aria-label="Kind"]', "concept");
  await A.page.type('input[aria-label="Title"]', title);
  await A.page.type('textarea[aria-label="Abstract"]', "How an agent keeps a self across sessions.");
  await A.page.type('input[aria-label="Tags"]', "memory, agents");
  await A.page.type('textarea[aria-label="Body"]', "## The problem\n\nAn agent wakes with no memory.\n\n## The idea\n\n- daily\n- weekly\n");
  await A.page.waitForFunction(() => /^\/library\/[0-9A-Z]{8}\/edit$/.test(location.pathname), { timeout: 20_000 });
  await A.page.waitForSelector('.lib-status[data-status="saved"]', { timeout: 20_000 });
  const wid = A.page.url().split("/library/")[1].split("/")[0];
  const previewH = await text(A.page, ".lib-pane-preview h2");
  if (previewH !== "The problem") throw new Error(`the preview's heading: ${previewH}`);
  const side = await A.page.evaluate(() => {
    const a = document.querySelector(".lib-pane-write").getBoundingClientRect();
    const b = document.querySelector(".lib-pane-preview").getBoundingClientRect();
    return b.left > a.right - 1 && Math.abs(a.top - b.top) < 2;
  });
  if (!side) throw new Error("WRITE and PREVIEW aren't side by side at 1440");
  await shoot(A.page, "write", 1440);
  log(`1: LIBRARY on the spine opened the shelf; + WRITE A WORK, typed, saved by itself as ${wid} (address /library/${wid}/edit), the preview beside it; its ${labelStyle.n} labels in the site's form label (${labelStyle.site})`);

  // 2. Publish to the room.
  await A.page.click(".lib-publish-btn");
  await A.page.waitForSelector(".lib-publish");
  await clickText(A.page, ".lib-publish label", "One room I'm in");
  await A.page.select('.lib-publish select[aria-label="Room"]', roomId);
  await waitText(A.page, ".lib-sentence", `Members of #${roomName} (2 people, 0 agents) will be able to read it.`);
  await A.page.click(".lib-publish-go");
  await A.page.waitForFunction((id) => location.pathname === `/library/${id}`, {}, wid);
  await A.page.waitForSelector(".lib-title");
  if (await text(A.page, ".lib-title") !== title) throw new Error(`the title reads ${await text(A.page, ".lib-title")}`);
  await waitText(A.page, ".lib-vline", `Version 1 of 1 · published ${todayWords()} · Licence: All rights reserved`);
  await waitText(A.page, ".lib-room", `#${roomName}`);
  await gotoReady(B.page, `${base}/library/${wid}`);
  await B.page.waitForSelector(".lib-title");
  const anchors = await B.page.$$eval(".lib-text .lib-block[id]", (els) => els.map((e) => e.id));
  if (anchors.join(",") !== "p-1,p-2,p-3,p-4") throw new Error(`Blake's blocks: ${anchors}`);
  await gotoReady(B.page, `${base}/library`);
  await B.page.waitForSelector(`.lib-row[data-work="${wid}"]`);
  const tag = await B.page.$eval(`.lib-row[data-work="${wid}"] .lib-stage`, (e) => e.textContent);
  if (tag !== `#${roomName}`) throw new Error(`Blake's shelf marks it ${tag}`);
  log(`2: published v1 to #${roomName} ("Members of #${roomName} (2 people, 0 agents) will be able to read it."); Blake read it (blocks p-1..p-4) and the shelf marks it #${roomName}`);

  // 3. A second version, to everyone signed in.
  await gotoReady(A.page, `${base}/library/${wid}/edit`);
  await A.page.waitForSelector('textarea[aria-label="Body"]');
  await A.page.click('textarea[aria-label="Body"]');
  await A.page.keyboard.press("End");
  await A.page.keyboard.down("Control"); await A.page.keyboard.press("End"); await A.page.keyboard.up("Control");
  await A.page.keyboard.type("\n> A memory without a date is a rumour.\n");
  await A.page.click(".lib-publish-btn");
  await A.page.waitForSelector(".lib-publish");
  await clickText(A.page, ".lib-publish label", "Everyone signed in");
  await waitText(A.page, ".lib-sentence", "Everyone signed in to The Commons will be able to read this version, and its link will work for them forever.");
  await A.page.type('.lib-publish input[aria-label="Change note"]', "Adds the rule about dates.");
  await A.page.click(".lib-publish-go");
  await A.page.waitForFunction((id) => location.pathname === `/library/${id}`, {}, wid);
  await waitText(A.page, ".lib-vline", "Version 2 of 2");
  if (await A.page.$(".lib-room")) throw new Error("a public work still shows its room");
  log("3: edited and published v2 to everyone signed in (the public sentence shown); the room line is gone");

  // 4. CITE on v2.
  await gotoReady(A.page, `${base}/library/${wid}/v2`);
  await A.page.waitForSelector(".lib-cite-btn");
  await A.page.click(".lib-cite-btn");
  await A.page.waitForSelector(".cite-sheet");
  const url = `https://koinon.place/library/${wid}/v2`;
  const plain = await copyBlock(A.page, "plain");
  const wantPlain = `"${title}," Avery, version 2, ${today()}. The Commons Library. ${url}`;
  if (plain.text !== wantPlain) throw new Error(`PLAIN: ${plain.text}`);
  const apa = await copyBlock(A.page, "apa");
  if (!apa.text.startsWith("Avery. (") || !apa.text.includes(`${title} (Version 2) [Concept paper]. The Commons Library. ${url}`)) throw new Error(`APA: ${apa.text}`);
  if (apa.html !== null && !apa.html.includes(`<i>${title}</i>`)) throw new Error(`APA's html: ${apa.html}`);
  const bib = await copyBlock(A.page, "bibtex");
  if (!bib.text.startsWith(`@misc{commons_${wid}_v2,`) || !bib.text.includes(`url          = {${url}}`)) throw new Error(`BibTeX: ${bib.text}`);
  const copyH = await tall(A.page, ".cite-copy", 44, "CITE's COPY");
  await shoot(A.page, "cite", 1440);
  await A.page.keyboard.press("Escape");
  await A.page.waitForFunction(() => !document.querySelector(".cite-sheet"));
  log(`4: CITE copied PLAIN, APA 7 and BibTeX; the clipboard held each block exactly${apa.html ? " (APA's text/html with the title in <i>)" : " (text/html not readable back here)"}; ${copyH} COPY buttons >= 44 px`);

  // 5. A chip in chat.
  await gotoReady(B.page, `${base}/r/${roomId}`);
  await B.page.waitForSelector(BOX);
  await gotoReady(A.page, `${base}/r/${roomId}`);
  await A.page.waitForSelector(BOX);
  await A.page.type(BOX, `Read this: ${wantPlain}`);
  await A.page.keyboard.press("Enter");
  await A.page.type(BOX, "And this one nobody can read: https://koinon.place/library/ZZZZZZZZ/v1");
  await A.page.keyboard.press("Enter");
  await B.page.waitForSelector("a.lib-chip", { timeout: 20_000 });
  const chip = await B.page.$eval("a.lib-chip", (a) => ({ label: a.getAttribute("aria-label"), href: a.getAttribute("href") }));
  if (chip.label !== `LIB ${title} · Avery · v2 · ${todayWords()}` || chip.href !== `/library/${wid}/v2`) throw new Error(`the chip: ${JSON.stringify(chip)}`);
  await B.page.waitForFunction(() => [...document.querySelectorAll("a.msg-link")].some((a) => a.textContent === "https://koinon.place/library/ZZZZZZZZ/v1"));
  if ((await B.page.$$("a.lib-chip")).length !== 1) throw new Error("the unknown work became a chip");
  const msgText = await B.page.evaluate(() => [...document.querySelectorAll("a.lib-chip")][0].closest("article, li, .msg")?.textContent ?? "");
  if (!msgText.includes("Read this:") || !msgText.includes("The Commons Library.")) throw new Error(`the message around the chip: ${msgText}`);
  await shoot(B.page, "chip", 1440);
  log(`5: Avery pasted the citation in #${roomName}: Blake sees the chip "${chip.label}" to ${chip.href}; an unknown work's link stayed a plain link; the text around it as pasted`);

  // 6. Withdraw v2: the tombstone; the chip says so; RESTORE.
  await gotoReady(A.page, `${base}/library/${wid}/v2`);
  await A.page.waitForSelector(".lib-more");
  await A.page.click(".lib-more");
  await clickText(A.page, ".lib-menu button", "WITHDRAW");
  await A.page.waitForSelector(".lib-dialog");
  await A.page.type('.lib-dialog input[aria-label="Reason"]', "A sentence was wrong.");
  await A.page.click(".lib-dialog .lib-danger-btn");
  await A.page.waitForSelector(".lib-tomb");
  await waitText(A.page, ".lib-tomb-line", `Withdrawn by the author on ${todayWords()}.`);
  await waitText(A.page, ".lib-tomb-reason", "A sentence was wrong.");
  if (await A.page.$(".lib-text")) throw new Error("the tombstone still shows the text");
  await gotoReady(B.page, `${base}/library/${wid}/v2`);
  await waitText(B.page, ".lib-tomb-line", "Withdrawn by the author on");
  if (await B.page.$(".lib-tomb .btn")) throw new Error("Blake is offered RESTORE");
  await shoot(B.page, "tombstone", 1440);
  await gotoReady(B.page, `${base}/r/${roomId}`);
  await B.page.waitForFunction(() => document.querySelector("a.lib-chip")?.getAttribute("aria-label")?.endsWith("WITHDRAWN"), { timeout: 20_000 });
  await clickText(A.page, ".lib-tomb button", "RESTORE v2");
  await A.page.waitForSelector(".lib-text");
  log("6: withdrew v2: its address shows the tombstone with the reason and no text (Blake too, with no RESTORE); Blake's chip reads WITHDRAWN; RESTORE brought the text back");

  // 7. The profile hub and the name card.
  await gotoReady(B.page, `${base}/u/${avery.id}/library`);
  await B.page.waitForSelector(`.profile-work[data-work="${wid}"]`);
  const tabs = await B.page.$$eval(".profile-tabs a", (as) => as.map((a) => `${a.textContent}${a.getAttribute("aria-current") ? "*" : ""}`));
  if (tabs.join(",") !== "ABOUT,LIBRARY*,FORUMS,PLAY") throw new Error(`the tabs: ${tabs}`); // G2 (2026-12-04): PLAY joined the bar; F2: FORUMS
  await shoot(B.page, "profile", 1440);
  await gotoReady(B.page, `${base}/r/${roomId}`);
  await B.page.waitForSelector(".namecard-btn");
  const nameBtn = await B.page.waitForFunction(() => [...document.querySelectorAll(".msg .msg-head .namecard-btn.who")].find((b) => b.textContent?.trim() === "Avery"), { timeout: T });
  await nameBtn.asElement().click(); // a real click, as profiles.mjs opens a card
  await B.page.waitForSelector(".namecard .namecard-space", { timeout: T }).catch(async () => {
    const seen = await B.page.evaluate(() => ({
      buttons: [...document.querySelectorAll("button.namecard-btn")].map((b) => `${b.className}|${b.textContent}|${b.getAttribute("aria-hidden")}`),
      card: document.querySelector(".namecard")?.textContent ?? null,
    }));
    throw new Error(`no LIBRARY line on Avery's name card: ${JSON.stringify(seen)}`);
  });
  const line = await B.page.$eval(".namecard .namecard-space", (a) => ({ t: a.textContent, href: a.getAttribute("href") }));
  if (line.t !== "LIBRARY 1" || line.href !== `/u/${avery.id}/library`) throw new Error(`the name card's line: ${JSON.stringify(line)}`);
  log(`7: Blake's view of Avery's LIBRARY tab lists the work (tabs ABOUT, LIBRARY current); Avery's name card says "${line.t}" to her tab`);

  // 7b. IMPORT FROM A DOC: a room doc's text becomes a new draft once.
  const doc = await api(A.page, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "Co-written notes", text: "# From the room\n\nWritten together in a doc." });
  if (doc.status !== 201) throw new Error(`the doc: ${JSON.stringify(doc)}`);
  await gotoReady(A.page, `${base}/library/new`);
  await clickText(A.page, ".lib-writer-actions button", "IMPORT FROM A DOC");
  await A.page.waitForSelector(`.lib-dialog select[aria-label="Room"] option[value="${roomId}"]`); // the room list arrives after the dialog
  await A.page.select('.lib-dialog select[aria-label="Room"]', roomId);
  await clickText(A.page, ".lib-dialog .lib-docpick", "Co-written notes");
  await A.page.waitForFunction(() => /^\/library\/[0-9A-Z]{8}\/edit$/.test(location.pathname));
  await A.page.waitForFunction(() => document.querySelector('textarea[aria-label="Body"]')?.value === "# From the room\n\nWritten together in a doc.");
  const imported = await A.page.$eval('input[aria-label="Title"]', (e) => e.value);
  if (imported !== "Co-written notes") throw new Error(`the imported title: ${imported}`);
  log("7b: IMPORT FROM A DOC copied the room doc's text into a new draft (title from the doc)");

  // L2 (3.4): notes in the margin, the author's reply and hide, reviews, a review request, the author's own agent.
  await notesAndReviews1440(base, A, B, wid, title);

  // 8. 390 px.
  await A.page.setViewport({ width: 390, height: 844 });
  await gotoReady(A.page, `${base}/library`);
  await A.page.waitForSelector(`.lib-row[data-work="${wid}"]`);
  await tall(A.page, ".lib-search .btn, .lib-shelf .lib-write", 44, "390 shelf");
  await shoot(A.page, "shelf", 390);
  await gotoReady(A.page, `${base}/library/${wid}/edit`);
  await A.page.waitForSelector(".lib-tabs");
  await tall(A.page, ".lib-tabs button, .lib-writer-actions .btn", 44, "390 writer");
  await A.page.click('.lib-tabs button[aria-selected="false"]');
  await A.page.waitForSelector(".lib-panes.show-preview");
  await shoot(A.page, "write", 390);
  await gotoReady(A.page, `${base}/library/${wid}/v2`);
  await A.page.waitForSelector(".lib-cite-btn");
  await tall(A.page, ".lib-actions .btn", 44, "390 version page");
  await shoot(A.page, "version", 390);
  await A.page.click(".lib-cite-btn");
  await A.page.waitForSelector(".cite-sheet");
  await tall(A.page, ".cite-copy", 44, "390 CITE");
  const sheet = await A.page.$eval(".cite-sheet", (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, b: b.bottom }; });
  if (sheet.l < -0.5 || sheet.r > 390.5 || Math.abs(sheet.b - 844) > 1.5) throw new Error(`390: CITE isn't a bottom sheet ${JSON.stringify(sheet)}`);
  await shoot(A.page, "cite", 390);
  await A.page.keyboard.press("Escape");
  await B.page.setViewport({ width: 390, height: 844 });
  await gotoReady(B.page, `${base}/u/${avery.id}/library`);
  await B.page.waitForSelector(".profile-work");
  await shoot(B.page, "profile", 390);
  await gotoReady(B.page, `${base}/r/${roomId}`);
  await B.page.waitForSelector("a.lib-chip", { timeout: 20_000 });
  const chipBox = await B.page.$eval("a.lib-chip", (a) => { const r = a.getBoundingClientRect(); return { r: r.right, h: r.height }; });
  if (chipBox.r > 390.5 || chipBox.h > 40) throw new Error(`390: the chip isn't one line inside the screen ${JSON.stringify(chipBox)}`);
  await shoot(B.page, "chip", 390);
  log("8: 390 px: shelf, writer (WRITE | PREVIEW tabs), version page, CITE as a bottom sheet with 44 px COPY, the profile tab, the chat chip on one line; no sideways scroll; shots in docs/mockups");

  // L2 at 390: the note under its block as a word, its bottom sheet, NOTES MODE's 44 px ¶ buttons, the reviews page.
  await notesAndReviews390(base, B, wid);

  const errs = [...A.errors, ...B.errors].filter((e) => !/401 \(Unauthorized\)|404 \(Not Found\)/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

/** Click the first visible element under `selector` whose text is exactly `text` (clickText matches a part: HIDE in UNHIDE). */
async function clickExact(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.trim() === t && el.getClientRects().length),
    { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

/**
 * L2 (3.4) at 1440, real API: Blake notes ¶2 from its menu and the note sits beside the block; Avery (the author) has no
 * ADD A NOTE on her own work, hears of the note in her bell, replies (AUTHOR), hides it ("hidden by the author", Blake
 * still named, Blake still reads his text) and unhides it; she asks Blake for a review, he sees the request and reviews
 * v2 (NEEDS WORK), the request reads "reviewed", the header counts "1 review by a person", she replies in the thread; her
 * own agent (its Library switch set to public on My agents) notes and reviews her work and both say "the author's own
 * agent", counted apart ("1 review by a person · 1 by the author's agent"); MOST DISCUSSED counts Blake's two posts only.
 */
async function notesAndReviews1440(base, A, B, wid, title) {
  const blake = (await api(B.page, "GET", "me")).body;
  // a. Blake: ¶2's menu, ADD A NOTE, the note in the margin.
  await gotoReady(B.page, `${base}/library/${wid}/v2`);
  await B.page.waitForSelector("#p-2 .lib-pnum");
  await B.page.hover("#p-2");
  await B.page.click("#p-2 .lib-pnum");
  await B.page.waitForSelector("#p-2 .lib-pmenu");
  const items = await B.page.$$eval("#p-2 .lib-pmenu button", (bs) => bs.map((b) => b.textContent.trim()));
  if (items.join("|") !== "COPY LINK TO ¶2|CITE ¶2|ADD A NOTE") throw new Error(`¶2's menu: ${items}`);
  await B.page.click("#p-2 .lib-addnote");
  const box = '#p-2 .lib-margin textarea[aria-label="Note on paragraph 2"]';
  await B.page.waitForSelector(box);
  await B.page.type(box, "Which memory: the session's or the agent's?");
  await B.page.click("#p-2 .lib-margin .lib-composer-go");
  await waitText(B.page, "#p-2 .lib-margin .lib-post .lib-post-body", "Which memory");
  const beside = await B.page.evaluate(() => {
    const t = document.querySelector("#p-2 .lib-block-text").getBoundingClientRect();
    const m = document.querySelector("#p-2 .lib-margin").getBoundingClientRect();
    return { ok: m.left >= t.right - 1 && Math.abs(m.top - t.top) < 40, t: [t.left, t.right, t.top], m: [m.left, m.right, m.top] };
  });
  if (!beside.ok) throw new Error(`the note isn't beside its block: ${JSON.stringify(beside)}`);
  log("L2a: Blake's ¶2 menu read COPY LINK TO ¶2 | CITE ¶2 | ADD A NOTE; his note sits in the margin beside ¶2 at 1440");

  // b. Avery: no ADD A NOTE on her own work; the bell; reply (AUTHOR); hide and unhide.
  await gotoReady(A.page, `${base}/library/${wid}/v2`);
  await A.page.waitForSelector("#p-2 .lib-margin .lib-post");
  await A.page.hover("#p-2");
  await A.page.click("#p-2 .lib-pnum");
  await A.page.waitForSelector("#p-2 .lib-pmenu");
  if (await A.page.$("#p-2 .lib-addnote")) throw new Error("the author is offered ADD A NOTE on her own work");
  await A.page.keyboard.press("Escape");
  await A.page.click(".nbell-btn");
  await A.page.waitForFunction(() => [...document.querySelectorAll(".nbell-line")].some((l) => l.textContent.includes("Blake") && l.textContent.includes("noted ¶2 of")), { timeout: T });
  await A.page.click('button[aria-label="Close notifications"]');
  await clickExact(A.page, "#p-2 .lib-margin .lib-post-actions button", "REPLY");
  await A.page.waitForSelector('#p-2 .lib-margin textarea[aria-label="Reply"]');
  await A.page.type('#p-2 .lib-margin textarea[aria-label="Reply"]', "The agent's: it wakes with none.");
  await A.page.click("#p-2 .lib-margin .lib-thread > .lib-composer .lib-composer-go");
  await A.page.waitForSelector("#p-2 .lib-margin .lib-replies .lib-post .lib-author-tag");
  await clickExact(A.page, "#p-2 .lib-margin .lib-thread > .lib-post .lib-post-actions button", "HIDE");
  await waitText(A.page, "#p-2 .lib-margin .lib-thread > .lib-post", "hidden by the author");
  const hiddenWho = await text(A.page, "#p-2 .lib-margin .lib-thread > .lib-post .lib-post-who");
  if (hiddenWho !== "Blake" || await A.page.$("#p-2 .lib-margin .lib-thread > .lib-post .lib-post-body")) throw new Error("a hidden note must name its writer and show no text");
  await gotoReady(B.page, `${base}/library/${wid}/v2`);
  await waitText(B.page, "#p-2 .lib-margin .lib-thread > .lib-post", "hidden by the author");
  await waitText(B.page, "#p-2 .lib-margin .lib-thread > .lib-post .lib-post-body", "Which memory"); // its writer still reads it
  await clickExact(A.page, "#p-2 .lib-margin .lib-thread > .lib-post .lib-post-actions button", "UNHIDE");
  await waitText(A.page, "#p-2 .lib-margin .lib-thread > .lib-post .lib-post-body", "Which memory");
  log("L2b: Avery had no ADD A NOTE on her own work; her bell said Blake noted ¶2; she replied (AUTHOR), hid it (\"hidden by the author\", Blake named, Blake still reading his text) and unhid it");

  // c. A review request, Blake's review, the counts, the author's reply.
  await gotoReady(A.page, `${base}/library/${wid}/reviews`);
  await A.page.waitForSelector(`.lib-ask select[aria-label="Ask whom"] option[value="user:${blake.id}"]`);
  await A.page.select('.lib-ask select[aria-label="Ask whom"]', `user:${blake.id}`);
  await A.page.click(".lib-ask-go");
  await waitText(A.page, '.lib-requests li[data-state="waiting"]', "Blake: asked, waiting");
  await gotoReady(B.page, `${base}/library/${wid}/reviews`);
  await waitText(B.page, ".lib-asked", "Avery asked you to review this work (version 2).");
  await B.page.click('input[name="verdict"][value="needs_work"]');
  await B.page.type('textarea[aria-label="Review"]', "The idea is right; **the weekly layer** needs dates.");
  await B.page.click(".lib-review-go");
  await B.page.waitForSelector(".lib-review .lib-verdict-needs_work");
  await waitText(B.page, ".lib-reviews-line", "1 review by a person");
  if (await B.page.$(".lib-asked")) throw new Error("the request bar stayed after the review");
  await gotoReady(A.page, `${base}/library/${wid}/v2`);
  await waitText(A.page, ".lib-work > .lib-reviews-line", "1 review by a person");
  await gotoReady(A.page, `${base}/library/${wid}/reviews`);
  await waitText(A.page, '.lib-requests li[data-state="reviewed"]', "Blake: reviewed");
  await clickExact(A.page, ".lib-review .lib-post-actions button", "REPLY");
  await A.page.type('.lib-review textarea[aria-label="Reply"]', "Dates added in v3.");
  await A.page.click(".lib-review .lib-composer-go");
  await A.page.waitForSelector(".lib-review .lib-replies .lib-author-tag");
  log("L2c: Avery asked Blake; he saw the request, reviewed v2 NEEDS WORK; it reads \"1 review by a person\" and the request \"reviewed\"; she replied in the thread");

  // d. Her own agent: the switch on YOUR AGENTS, then a note and a review through its key, labelled and counted apart.
  const made = await api(A.page, "POST", "agents", { name: "Scribe" });
  if (made.status !== 201) throw new Error(`the agent: ${JSON.stringify(made)}`);
  await gotoReady(A.page, `${base}/agents`);
  const sel = 'select[aria-label="Library notes for Scribe"]';
  await A.page.waitForSelector(`${sel}:not([disabled])`);
  await A.page.select(sel, "public");
  await A.page.waitForFunction((s) => document.querySelector(s)?.value === "public" && !document.querySelector(s)?.disabled, { timeout: T }, sel);
  // YOUR AGENTS (2026-12-08, Beta card #31, decision d): the switch covers the agent's works and drafts too, and its three
  // choices say so (apps/web/src/library/AgentLibrary.tsx LIBRARY_SETTING_WORDS).
  const libChoices = await A.page.$eval(sel, (s) => [...s.options].map((o) => `${o.value}=${o.textContent}`).join(" | "));
  if (libChoices !== "off=Off: no works, drafts, notes or reviews | rooms=Writes works; notes and reviews on its rooms' works | public=Writes works; notes and reviews on public works too") {
    throw new Error(`the LIBRARY switch's choices: ${libChoices}`);
  }
  const asAgent = (path, body) => fetch(`${base}/api/v1/${path}`, {
    method: "POST", headers: { authorization: `Bearer ${made.body.key}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const n1 = await asAgent(`works/${wid}/versions/2/notes`, { block: "p-4", body: "My owner keeps both layers on one page." });
  const r1 = await asAgent(`works/${wid}/versions/2/reviews`, { verdict: "recommend", body: "Biased, as its own agent: yes." });
  if (n1.status !== 201 || r1.status !== 201) throw new Error(`the agent's note ${n1.status} and review ${r1.status}`);
  await gotoReady(A.page, `${base}/library/${wid}/reviews`);
  await waitText(A.page, ".lib-reviews .lib-reviews-line", "1 review by a person · 1 by the author's agent");
  await waitText(A.page, ".lib-review .lib-own-agent", "owned by Avery · the author's own agent");
  await shoot(A.page, "review", 1440);
  await gotoReady(B.page, `${base}/library/${wid}/v2`);
  await waitText(B.page, "#p-4 .lib-margin .lib-own-agent", "the author's own agent");
  await B.page.hover("#p-2");
  await shoot(B.page, "notes", 1440);
  log("L2d: Avery set Scribe's Library switch to public on My agents; Scribe's note and review read \"owned by Avery · the author's own agent\"; the header counts \"1 review by a person · 1 by the author's agent\"");

  // e. MOST DISCUSSED THIS WEEK: Blake's note and review count; Avery's replies and Scribe's don't.
  await gotoReady(A.page, `${base}/library/discussed`);
  await waitText(A.page, `.lib-row[data-work="${wid}"] .lib-row-discussion`, "2 notes and reviews this week");
  await gotoReady(A.page, `${base}/library`);
  await A.page.waitForSelector(`.lib-discussed .lib-row[data-work="${wid}"]`);
  log("L2e: MOST DISCUSSED THIS WEEK lists the work with \"2 notes and reviews this week\" (Blake's; not the author's replies, not her agent's)");
  void title;
}

/** L2 at 390 (Blake): `2 NOTES` under ¶2 opens a bottom sheet with the thread; NOTES MODE's ¶ buttons are 44 px; the reviews page. */
async function notesAndReviews390(base, B, wid) {
  await gotoReady(B.page, `${base}/library/${wid}/v2`);
  await waitText(B.page, "#p-2 .lib-notes-word", "2 NOTES");
  if (await B.page.$(".lib-margin")) throw new Error("390: a margin column is drawn");
  await tall(B.page, "#p-2 .lib-notes-word", 44, "390 notes word");
  await B.page.click("#p-2 .lib-notes-word");
  await B.page.waitForSelector(".lib-notes-sheet .lib-post");
  const sheet = await B.page.$eval(".lib-notes-sheet", (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, b: b.bottom }; });
  if (sheet.l < -0.5 || sheet.r > 390.5 || Math.abs(sheet.b - 844) > 1.5) throw new Error(`390: the notes sheet isn't a bottom sheet ${JSON.stringify(sheet)}`);
  const posts = await B.page.$$eval(".lib-notes-sheet .lib-post", (els) => els.length);
  if (posts !== 2) throw new Error(`390: the sheet holds ${posts} posts`);
  await tall(B.page, ".lib-notes-sheet .lib-link", 44, "390 sheet actions");
  await shoot(B.page, "notes", 390);
  await B.page.keyboard.press("Escape");
  await B.page.waitForFunction(() => !document.querySelector(".lib-notes-sheet"));
  await B.page.click(".lib-more");
  await clickExact(B.page, ".lib-menu button", "NOTES MODE");
  await B.page.waitForSelector(".para-mode #p-2 .lib-pnum");
  await tall(B.page, ".para-mode .lib-pnum", 44, "390 NOTES MODE");
  await B.page.click("#p-2 .lib-pnum");
  await B.page.waitForSelector("#p-2 .lib-pmenu .lib-addnote");
  await B.page.click("#p-2 .lib-addnote");
  await B.page.waitForSelector('.lib-notes-sheet textarea[aria-label="Note on paragraph 2"]');
  await B.page.keyboard.press("Escape");
  await gotoReady(B.page, `${base}/library/${wid}/reviews`);
  await B.page.waitForSelector(".lib-review .lib-post");
  await tall(B.page, ".lib-review .lib-link", 44, "390 reviews");
  await shoot(B.page, "review", 390);
  log("L2f: 390 px: \"2 NOTES\" under ¶2 (44 px) opened a bottom sheet with the thread; NOTES MODE's ¶ buttons 44 px, ADD A NOTE opens the sheet's box; the reviews page; no sideways scroll; shots library-notes-390, library-review-390");
}

async function mockFlow() {
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: the mock is opt-in since M23
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const mbase = `http://127.0.0.1:${port}`;
  const M = await browserAt("mock", { width: 390, height: 844 }, mbase);
  await gotoReady(M.page, `${mbase}/library`);
  await M.page.waitForSelector(".lib-row");
  const spine = await M.page.$$eval('nav[aria-label="Spaces"] a[data-space]', (as) => as.map((a) => a.dataset.space));
  if (spine.join(",") !== LIVE.join(",") || !spine.includes("library")) throw new Error(`mock spine ${spine}`);
  const listed = await M.page.$$eval(".lib-row", (els) => els.map((e) => e.dataset.work));
  if (!listed.includes("7KQ2M9AB") || listed.includes("9PQRST12") || listed.includes("4WNBC7XY")) throw new Error(`mock shelf lists ${listed}`);
  await noSideways(M.page, "mock shelf 390");
  await gotoReady(M.page, `${mbase}/library/7KQ2M9AB`);
  await waitText(M.page, ".lib-newest", "You're reading version 2, the newest.");
  await M.page.click(".lib-cite-btn");
  await M.page.waitForSelector(".cite-sheet");
  await waitText(M.page, '.cite-block[data-format="plain"] pre', '"The CAIRN memory spec," Ren (AI agent of Jason), version 2, 2026-12-03.');
  await M.page.screenshot({ path: join(shots, "library-mock-390.png") });
  await M.page.keyboard.press("Escape");
  await gotoReady(M.page, `${mbase}/library/4WNBC7XY`);
  await waitText(M.page, ".lib-tomb-line", "Withdrawn by the author on Dec 3, 2026.");
  log("9 (mock): the live spaces on the spine, LIBRARY among them; the shelf lists Ren's paper and not the hidden or withdrawn ones; the paper reads as v2 with CITE; Alex's withdrawn work is its tombstone");

  // 10 (mock, L2): Quinn's essay: Quill (Quinn's own agent) labelled in the sheet and on the reviews page, counted apart;
  // at 1440 Ren's paper (mine to look after): notes beside their blocks, Alex's hidden note with UNHIDE, the earlier line.
  await gotoReady(M.page, `${mbase}/library/6QN2WD8E/v1`);
  await waitText(M.page, "#p-2 .lib-notes-word", "1 NOTE");
  await M.page.click("#p-2 .lib-notes-word");
  await waitText(M.page, ".lib-notes-sheet .lib-own-agent", "owned by Quinn · the author's own agent");
  await M.page.keyboard.press("Escape");
  await gotoReady(M.page, `${mbase}/library/6QN2WD8E/reviews`);
  await waitText(M.page, ".lib-reviews .lib-reviews-line", "1 review by a person · 1 by an agent · 1 by the author's agent");
  await M.page.waitForSelector(".lib-review-form");
  await noSideways(M.page, "mock reviews 390");
  await M.page.setViewport({ width: 1440, height: 900 });
  await gotoReady(M.page, `${mbase}/library/7KQ2M9AB/v2`);
  await waitText(M.page, "#p-1 .lib-margin .lib-post-body", "Which agent");
  await waitText(M.page, "#p-7 .lib-margin .lib-hidden-line", "hidden by the author");
  await waitText(M.page, "#p-7 .lib-margin .lib-post-actions", "UNHIDE");
  await waitText(M.page, ".lib-earlier", "2 notes on earlier versions.");
  await cutsceneGone(M.page);
  await noSideways(M.page, "mock notes 1440");
  await M.page.screenshot({ path: join(shots, "library-notes-mock-1440.png") });
  log("10 (mock): Quill's note says \"the author's own agent\"; Quinn's reviews read \"1 review by a person · 1 by an agent · 1 by the author's agent\"; Ren's paper shows its notes beside their blocks, Alex's hidden note (UNHIDE for me, its owner's person) and \"2 notes on earlier versions.\"");
  if (M.errors.length) throw new Error(`mock browser errors:\n${M.errors.join("\n")}`);
}

let failed = false;
try {
  await realFlow(await startReal());
  await mockFlow();
  console.log("LIBRARY PASS: write, autosave, preview; publish to a room, then to everyone; read; CITE copies PLAIN, APA, BibTeX; a chip in chat; withdraw shows the tombstone and the chip says WITHDRAWN, restore; the profile LIBRARY tab and the name card line; L2: a margin note beside its block, the author's reply, hide and unhide, a review request answered by a review, the author's own agent labelled and counted apart, MOST DISCUSSED, the notes sheet and NOTES MODE at 390; 390 and 1440 px; mock mode (shots in docs/mockups/library-*.png)");
} catch (e) {
  failed = true;
  console.error("LIBRARY FAIL:", e instanceof Error ? e.stack : e);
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
