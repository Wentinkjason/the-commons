// What: the browser check for UPLOADS-SPEC F1f part 2 (the composer's pictures) and F1g (the feed, the viewer, removal),
// first against the REAL dev API (DEPLOY step 18 part C: api/client.ts HTTP_FILES_READY is true, so the web asks the
// API's GET /files/config, and dev-server.ts has files on), then in MOCK mode for everything else. Not `npm test`.
//  R. The real API, files on (its own FILES_DIR in a temp folder): sign up, a new room, a phone's screen; + opens the
//     sheet, PHOTO LIBRARY the chooser; one still PNG (drawn by Chrome) goes to READY; SEND; the message draws the
//     picture from the API, and again after a reload; the viewer opens it; DOWNLOAD's address answers 200, image/png,
//     an attachment. The files-OFF path against the real API is e2e/f0-pictures.mjs (FILES_ENABLED=0).
// Then the mock:
//  0. files OFF (the default): no + button, and a pasted picture still says F0's sentence.
//  1. files ON (localStorage commons.mock.files = "1"): the + (44 px, "Add pictures") opens the file chooser; three
//     pictures (a big JPEG that is shrunk, a PNG screenshot sent as it is, a WebP the web converts) go RESIZING…,
//     SENDING n%, CHECKING…, READY · kept until; while any is going SEND is off and reads "SEND waits for ..."; the
//     who-sees line shows. A GIF gets its "coming soon" sentence and no tile.
//  2. X on a READY tile takes it out (and out of the draft).
//  3. A reload keeps the text and rebuilds the READY tiles from the draft.
//  4. Another room opened mid-upload: the room list reads "1 picture uploading"; back there the picture is READY.
//  5. Five widths with ten tiles: no sideways scroll; tiles, X, + and SEND on screen; the description and touch sheets;
//     the drop overlay only from 768. Screenshots of the tray at 390 and 1440.
//  6. SEND attaches: the message draws four squares, the last reading "+6"; the tray and the draft empty.
//  7. (F1g) The viewer: "2 / 10", focus inside, arrows, Tab kept inside, Esc, the back button; DOWNLOAD saves picture-<8 hex>.<ext>.
//  8. (F1g) REMOVE my picture: the dialog's words and buttons, the tile's words, the undo bar, UNDO; REMOVE NOW leaves no
//     undo; the delete confirm says "...and its 9 pictures."
//  9. (F1g) Seeded pictures (#hand-project): a content request forced to fail once says "Couldn't load this picture. TAP
//     TO TRY AGAIN" and recovers by itself; the removed tile "Picture removed by a mod".
// 10-11. The member panel's agents line (no files settings for the owner since walk card #39); the header's ⚙ > FILES…
//     dialog: the usage in one unit and the owner's switch (saved); the bell's file.removed line.
// 12. Five widths: the pictures, the viewer's buttons and the mod's remove dialog wholly on screen, no sideways scroll.
// 13. The owner removes Sam's picture: a reason is required; REMOVE AND REPORT TO THE SITE'S ADMIN; no undo.
// 14. A DM: "Picture from Sam. SHOW", then the picture.  15. /admin/files: instruction, numbers, LOOK, SHOW PICTURE,
//     HOLD, RELEASE; five widths.
// Binds NO fixed ports (free ephemeral ports, the protected list skipped), throwaway Chrome profiles only (through
// lib/chrome.mjs, via load-screen.mjs). Stops only what it started (the dev API child, by its own pid).
// Run:   node apps/web/e2e/files.mjs [--mockups]   (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: with --mockups, docs/mockups/files-{tray,feed,viewer,admin}-{390,1440}.png and files-remove-390.png.
// Prints "FILES PASS" or "FILES FAIL: ...".
// How to tell it works: it prints FILES PASS. Stale when: the tray's or the pictures' markup (.attach-*, .pic-*, .viewer*,
// .pic-dialog, .adm-file) or words change, the mock's seeds change, dev-server.ts stops having files on by default, or
// HTTP_FILES_READY goes back to false (step R then sees no + button).
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { gotoReady, loadScreenGone, signedIn } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const apiDir = join(repo, "apps", "api");
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-files-shots-"));
const CHROME = chromePath();
const T = 20_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const SHOTS = new Set([390, 1440]);
const ROOM = "/r/r_work";
const F0_SENTENCE = "Pictures are coming soon; paste a link for now.";
const GIF_SENTENCE = "Animated pictures are coming soon. Add a still picture or share a link.";
const TOO_MANY = "A message can carry up to 10 files. Send the rest in another message.";

const children = [];
const servers = [];
const browsers = [];
const temps = [];
const log = (...a) => console.log(`[files ${new Date().toISOString().slice(11, 19)}]`, ...a);
const tmp = (label) => { const d = mkdtempSync(join(tmpdir(), `commons-files-${label}-`)); temps.push(d); return d; };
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
  return { page, errors };
}

// ------------------------------------------------------------------ pictures made by Chrome itself

/** Draw test pictures on a canvas (in the page) and write them to disk: a big JPEG, a PNG screenshot, a WebP. */
async function makePictures(page) {
  const dir = tmp("pics");
  const made = await page.evaluate(async () => {
    async function draw(w, h, type, q, label, squares = 400) {
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext("2d");
      const grad = g.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, "#2b3474"); grad.addColorStop(1, "#f2a541");
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
      g.fillStyle = "#f3e9d2"; g.font = `${Math.round(h / 8)}px sans-serif`; g.fillText(label, w / 10, h / 2);
      for (let i = 0; i < squares; i++) { g.fillStyle = `hsl(${i * 7 % 360} 70% 60%)`; g.fillRect((i * 97) % w, (i * 53) % h, w / 60, h / 60); }
      const b = await c.convertToBlob({ type, quality: q });
      const bytes = new Uint8Array(await b.arrayBuffer());
      let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { type: b.type, b64: btoa(s) };
    }
    return {
      jpeg: await draw(3200, 2400, "image/jpeg", 0.92, "camera"),
      png: await draw(640, 480, "image/png", undefined, "screenshot", 24), // small: ten of them fit the mock's kept store
      webp: await draw(1200, 900, "image/webp", 0.9, "webp"),
    };
  });
  if (made.webp.type !== "image/webp") throw new Error(`this Chrome can't make a WebP (${made.webp.type})`);
  const files = {
    jpeg: join(dir, "camera.jpg"), png: join(dir, "screenshot.png"), webp: join(dir, "sketch.webp"), gif: join(dir, "moving.gif"),
  };
  writeFileSync(files.jpeg, Buffer.from(made.jpeg.b64, "base64"));
  writeFileSync(files.png, Buffer.from(made.png.b64, "base64"));
  writeFileSync(files.webp, Buffer.from(made.webp.b64, "base64"));
  // A one-pixel GIF (it is refused by its type at the pick; its bytes are never read).
  writeFileSync(files.gif, Buffer.from("47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b", "hex"));
  return files;
}

// ------------------------------------------------------------------ reading the tray

const tiles = (page) => page.$$eval(".attach-tile", (els) => els.map((e) => ({ words: e.getAttribute("data-words"), cls: e.className })));
const readyCount = async (page) => (await tiles(page)).filter((t) => t.words.startsWith("READY")).length;

/** Record every tile word, wait line and room-list line the page shows, from now on (a MutationObserver). */
function watchWords(page) {
  return page.evaluate(() => {
    const seen = (window.__seen = { words: new Set(), wait: new Set(), list: new Set(), sendOffWhileGoing: true });
    const look = () => {
      const going = [...document.querySelectorAll(".attach-tile")].some((e) => !/^(READY|DIDN'T|This picture)/.test(e.getAttribute("data-words") ?? ""));
      for (const e of document.querySelectorAll(".attach-tile")) seen.words.add(e.getAttribute("data-words"));
      for (const e of document.querySelectorAll(".compose-wait")) seen.wait.add(e.textContent);
      for (const e of document.querySelectorAll(".uploading-line")) seen.list.add(e.textContent);
      const send = [...document.querySelectorAll(".compose .send")][0];
      if (going && send && !send.disabled) seen.sendOffWhileGoing = false;
    };
    window.__look = look;
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    look();
  });
}
const seenWords = (page) => page.evaluate(() => ({
  words: [...window.__seen.words], wait: [...window.__seen.wait], list: [...window.__seen.list], sendOffWhileGoing: window.__seen.sendOffWhileGoing,
}));

async function waitReady(page, n) {
  await page.waitForFunction((k) => {
    const t = [...document.querySelectorAll(".attach-tile")];
    return t.length === k && t.every((e) => (e.getAttribute("data-words") ?? "").startsWith("READY"));
  }, { timeout: 60_000 }, n);
}

/** Pick through the hidden library input (what the + and PHOTO LIBRARY open). */
async function pickByInput(page, paths) {
  const input = await page.$('input[data-attach="library"]');
  await input.uploadFile(...paths);
}

const draftOf = (page) => page.evaluate(() => {
  const k = Object.keys(localStorage).find((x) => x.startsWith("commons.draft.") && x.endsWith(".r_work"));
  return k ? JSON.parse(localStorage.getItem(k)) : null;
});

// ------------------------------------------------------------------ R: the real API, files on

async function waitFor(url, ms = 180_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${url}`);
}

/** The dev API (files on, its default; its own PGlite and files folders) behind a real-mode build. Returns the web's base. */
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
  log(`R. api :${apiPort} (files on) + preview :${webPort} up`);
  return base;
}

async function clickText(page, selector, text) {
  const h = await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(t)), { timeout: T }, selector, text,
  );
  await h.asElement().click();
}

const REAL_TEXT = "from the real darkroom";
/** The sent message's picture has drawn (its bytes came back from the API). */
const realPictureDrawn = (page) => page.waitForFunction((t) => [...document.querySelectorAll(".msg")].some((m) => m.textContent.includes(t)
  && [...m.querySelectorAll(".pic-tile img")].some((i) => i.complete && i.naturalWidth > 0)), { timeout: 30_000 }, REAL_TEXT);

async function realApi(base) {
  const { page, errors } = await browserAt("real", { width: 1280, height: 800 });
  await gotoReady(page, `${base}/signup`);
  await loadScreenGone(page);
  await page.waitForSelector('input[autocomplete="nickname"]');
  await page.type('input[autocomplete="nickname"]', "Avery");
  await page.type('input[type="email"]', `avery-files-${Date.now()}@example.test`);
  await page.type('input[type="password"]', "files-password-123");
  await clickText(page, "button", "CREATE ACCOUNT");
  await signedIn(page);
  await clickText(page, "button", "+ NEW ROOM");
  await page.type('input[aria-label="Room name"]', "darkroom");
  await clickText(page, "button", "CREATE");
  await page.waitForFunction(() => /\/r\/[0-9a-f-]{36}$/.test(location.pathname));
  if (await page.$(".mock-tag")) throw new Error("R: the web app is on the MOCK api");
  const roomPath = new URL(page.url()).pathname;
  const config = await page.evaluate(async () => (await fetch("/api/v1/files/config", { credentials: "include" })).json());
  if (config.enabled !== true) throw new Error(`R: the dev API's files config is ${JSON.stringify(config)}, not on`);
  const pics = await makePictures(page);

  // A phone's screen: + opens the sheet, PHOTO LIBRARY the chooser (a change of touch reloads the page).
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await loadScreenGone(page);
  await page.waitForSelector(".attach-plus");
  await page.tap(".compose textarea");
  await page.keyboard.type(REAL_TEXT);
  await page.tap(".attach-plus");
  await page.waitForSelector(".attach-sheet");
  const rows = await page.$$eval(".attach-sheet-row", (bs) => bs.map((b) => b.textContent));
  if (JSON.stringify(rows) !== JSON.stringify(["PHOTO LIBRARY", "TAKE A PHOTO"])) throw new Error(`R: the sheet's rows ${JSON.stringify(rows)}`);
  const [chooser] = await Promise.all([page.waitForFileChooser(), page.tap(".attach-sheet-row")]);
  await chooser.accept([pics.png]);
  await waitReady(page, 1);
  const tile = (await tiles(page))[0].words;
  if (!/^READY · kept until \d{1,2}:\d\d (AM|PM)$/.test(tile)) throw new Error(`R: the tile reads "${tile}"`);
  log(`R. 390 px touch: + opened PHOTO LIBRARY / TAKE A PHOTO; PHOTO LIBRARY's chooser took a PNG; the tile reads "${tile}"`);

  // SEND: the message draws the picture, its bytes from the real API; a reload shows it again.
  await page.waitForFunction(() => !document.querySelector(".compose .send")?.disabled);
  await page.tap(".compose .send");
  await page.waitForFunction(() => !document.querySelector(".attach-tile"));
  await realPictureDrawn(page);
  const src = await page.$$eval(".msg", (ms, t) => ms.find((m) => m.textContent.includes(t)).querySelector(".pic-tile img").getAttribute("src"), REAL_TEXT);
  if (!/^\/api\/v1\/files\/[^/]+\/(thumb|content)$/.test(src ?? "")) throw new Error(`R: the picture's address is "${src}"`);
  log(`R. SEND: the message shows its text and the picture (${src})`);
  await page.reload();
  await loadScreenGone(page);
  await realPictureDrawn(page);
  if (!page.url().endsWith(roomPath)) throw new Error(`R: a reload left the room: ${page.url()}`);
  log("R. after a reload the room still shows the picture (the API's, not the tab's)");

  // The viewer and DOWNLOAD.
  const opener = await page.evaluateHandle((t) => {
    const b = [...document.querySelectorAll(".msg")].find((m) => m.textContent.includes(t)).querySelector(".pic-open");
    b.scrollIntoView({ block: "center" });
    return b;
  }, REAL_TEXT);
  await opener.asElement().tap();
  await page.waitForSelector(".viewer");
  await page.waitForFunction(() => { const i = document.querySelector(".viewer-stage img"); return i && i.complete && i.naturalWidth > 0; }, { timeout: 15_000 });
  const dl = await page.$eval(".viewer-actions a", (a) => ({ href: a.getAttribute("href"), name: a.getAttribute("download") }));
  if (!/^\/api\/v1\/files\/[^/]+\/content\?download=1$/.test(dl.href ?? "") || !/^picture-[0-9a-f]{8}$/.test(dl.name ?? "")) throw new Error(`R: DOWNLOAD is ${JSON.stringify(dl)}`);
  const got = await page.evaluate(async (href) => {
    const r = await fetch(href, { credentials: "include" });
    const b = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, type: r.headers.get("content-type"), disp: r.headers.get("content-disposition"), bytes: b.length, png: b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 };
  }, dl.href);
  if (got.status !== 200 || got.type !== "image/png" || !/^attachment/.test(got.disp ?? "") || !got.png || got.bytes < 100) throw new Error(`R: DOWNLOAD answered ${JSON.stringify(got)}`);
  log(`R. the viewer drew the picture; DOWNLOAD (${dl.href}, "${dl.name}") answered ${got.status} ${got.type}, ${got.disp}, ${got.bytes} bytes of PNG`);
  const errs = errors.filter((e) => !/401 \(Unauthorized\)/.test(e)); // the signed-out /me check before sign-up
  if (errs.length) throw new Error(`R: browser errors:\n${errs.join("\n")}`);
  await page.browser().close();
}

// ------------------------------------------------------------------ the steps (mock)

async function filesOff(base) {
  const { page, errors } = await browserAt("off", { width: 1280, height: 800 });
  await gotoReady(page, `${base}${ROOM}`);
  await page.waitForSelector(".mock-tag");
  await page.waitForSelector(".compose textarea");
  await sleep(400); // the config has answered by now
  if (await page.$(".attach-plus")) throw new Error("files off: the + button shows");
  const prevented = await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "s.png", { type: "image/png" }));
    const e = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
    document.querySelector(".compose textarea").dispatchEvent(e);
    return e.defaultPrevented;
  });
  const note = await page.$eval(".compose-pictures", (n) => n.textContent).catch(() => null);
  if (!prevented || note !== F0_SENTENCE) throw new Error(`files off: a pasted picture said "${note}" (F0's sentence expected)`);
  if (await page.$(".attach-tile, .attach")) throw new Error("files off: a tray showed");
  if (errors.length) throw new Error(`files off: browser errors\n${errors.join("\n")}`);
  log("0. files off: no + button, a pasted picture says F0's sentence, no tray");
  await page.browser().close();
}

async function filesOn(base) {
  const { page, errors } = await browserAt("on", { width: 1280, height: 860 });
  await gotoReady(page, `${base}${ROOM}`);
  const pics = await makePictures(page);
  await page.evaluate(() => localStorage.setItem("commons.mock.files", "1"));
  await page.reload();
  await loadScreenGone(page);
  await page.waitForSelector(".attach-plus");
  const roomName = await page.$eval(".compose textarea", (t) => t.getAttribute("aria-label").replace(/^Message #/, ""));
  const plus = await page.$eval(".attach-plus", (b) => ({ name: b.getAttribute("aria-label"), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height }));
  if (plus.name !== "Add pictures" || plus.w < 44 || plus.h < 44) throw new Error(`the + button: ${JSON.stringify(plus)}`);

  // 1. The + opens the chooser; three pictures to READY.
  // Text in the box first: SEND must still wait for the pictures.
  await page.click(".compose textarea");
  await page.keyboard.type("pics:");
  await watchWords(page);
  const [chooser] = await Promise.all([page.waitForFileChooser(), page.click(".attach-plus")]);
  if (!chooser.isMultiple()) throw new Error("the + button's chooser doesn't take several pictures");
  await chooser.accept([pics.jpeg, pics.png, pics.webp]);
  await waitReady(page, 3);
  await page.evaluate(() => window.__look());
  const s1 = await seenWords(page);
  if (!s1.sendOffWhileGoing) throw new Error("SEND was live while an upload was still going");
  const saw = (re) => s1.words.some((w) => re.test(w));
  for (const [re, what] of [[/^RESIZING…$/, "RESIZING…"], [/^SENDING \d+% · \d+\.\d of \d+\.\d MB$/, "SENDING n% · a of b MB"], [/^CHECKING…$/, "CHECKING…"], [/^READY · kept until \d{1,2}:\d\d (AM|PM)$/, "READY · kept until"]]) {
    if (!saw(re)) throw new Error(`no tile said ${what}: ${JSON.stringify(s1.words)}`);
  }
  if (!s1.wait.some((w) => /^SEND waits for \d+ uploads? \(\d+%\)$/.test(w))) throw new Error(`no "SEND waits for" line: ${JSON.stringify(s1.wait)}`);
  if (await page.$eval(".compose .send", (b) => b.disabled)) throw new Error("SEND is off with three READY pictures");
  if (await page.$(".compose-wait")) throw new Error("the wait line stayed after every picture was READY");
  const who = await page.$eval(".attach-who", (e) => e.textContent);
  if (!who.startsWith(`Everyone in #${roomName} will see this: `)) throw new Error(`who-sees line: "${who}"`);
  log(`1. + opened the chooser; three pictures went ${["RESIZING…", "SENDING", "CHECKING…", "READY"].join(", ")}; SEND waited ("${s1.wait[0]}"); "${who}"`);

  // The GIF: its sentence, and no tile.
  await pickByInput(page, [pics.gif]);
  await page.waitForFunction((s) => document.querySelector(".attach-notice")?.textContent === s, {}, GIF_SENTENCE);
  if ((await tiles(page)).length !== 3) throw new Error("the GIF made a tile");
  log("1. a GIF: \"" + GIF_SENTENCE + "\" and no tile");

  // 2. X on the third.
  const third = (await draftOf(page)).uploads[2];
  await page.click('button[aria-label="Remove picture 3"]');
  await page.waitForFunction(() => document.querySelectorAll(".attach-tile").length === 2);
  await page.waitForFunction((id) => {
    const k = Object.keys(localStorage).find((x) => x.startsWith("commons.draft.") && x.endsWith(".r_work"));
    const d = k && JSON.parse(localStorage.getItem(k));
    return d && !d.uploads.includes(id) && !d.discarded.includes(id); // the DELETE answered
  }, {}, third);
  log("2. X: the tile went, the draft dropped it and its DELETE was answered");

  // 3. A reload keeps the text and the READY tiles.
  await page.click(".compose textarea");
  await page.keyboard.down("Control"); await page.keyboard.press("KeyA"); await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("two from the bench");
  await sleep(450); // the draft writes 300 ms after the last change
  const before = (await draftOf(page)).uploads;
  await page.reload();
  await loadScreenGone(page);
  await page.waitForSelector(".attach-plus");
  await waitReady(page, 2);
  const box = await page.$eval(".compose textarea", (t) => t.value);
  if (box !== "two from the bench") throw new Error(`after a reload the box reads "${box}"`);
  const after = (await draftOf(page)).uploads;
  if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error(`the draft's pictures changed over a reload: ${before} -> ${after}`);
  log("3. reload: the text and both READY tiles came back from the draft");

  // 4. Another room mid-upload; the room list's line; back, READY.
  await watchWords(page);
  await pickByInput(page, [pics.jpeg]);
  await page.waitForFunction(() => document.querySelectorAll(".attach-tile").length === 3);
  await page.click('a.roomlink[href="/r/r_hand"]');
  await page.waitForFunction(() => location.pathname === "/r/r_hand");
  await page.waitForFunction(() => document.querySelector('a.roomlink[href="/r/r_work"] .uploading-line')?.textContent === "1 picture uploading", { timeout: 5000 })
    .catch(async () => { throw new Error(`the room list never read "1 picture uploading": ${JSON.stringify((await seenWords(page)).list)}`); });
  await page.waitForFunction(() => !document.querySelector('a.roomlink[href="/r/r_work"] .uploading-line'), { timeout: 30_000 });
  await page.click('a.roomlink[href="/r/r_work"]');
  await waitReady(page, 3);
  log("4. another room opened mid-upload: the room list read \"1 picture uploading\"; back in the room the picture is READY");

  // 5. Ten tiles, five widths.
  const more = Array.from({ length: 7 }, () => pics.png);
  await pickByInput(page, more);
  await waitReady(page, 10);
  await pickByInput(page, [pics.png]);
  await page.waitForFunction((s) => document.querySelector(".attach-notice")?.textContent === s, {}, TOO_MANY);
  if ((await tiles(page)).length !== 10) throw new Error("the eleventh picture made a tile");
  log(`5. ten READY tiles; the eleventh: "${TOO_MANY}"`);
  for (const width of WIDTHS) await atWidth(page, width, roomName);

  // 6. SEND attaches.
  await page.setViewport({ width: 1280, height: 860 });
  await sleep(200);
  await page.click(".compose .send");
  // F1g: the message draws its pictures: four squares, the last reading "+6".
  await page.waitForFunction(() => [...document.querySelectorAll(".msg")].some((m) => m.textContent.includes("two from the bench")
    && m.querySelectorAll(".pics-grid .pic-tile").length === 4 && m.querySelector(".pic-more")?.textContent === "+6"));
  await page.waitForFunction(() => !document.querySelector(".attach-tile"));
  await sleep(450);
  const d = await draftOf(page);
  if (d && (d.uploads.length || d.text)) throw new Error(`the draft kept what was sent: ${JSON.stringify(d)}`);
  log("6. SEND: the message shows its text and its ten pictures as four squares with \"+6\", the tray is empty, the draft forgot them");
  await feedAndViewer(page);
  const errs = errors.filter((e) => !/favicon/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
}

// ------------------------------------------------------------------ F1g: the feed, the viewer, removal (my pictures)

/** The message that says `text`, as a selector-friendly index among .msg articles. */
const msgIndex = (page, text) => page.$$eval(".msg", (ms, t) => ms.findIndex((m) => m.textContent.includes(t)), text);
const viewerState = (page) => page.evaluate(() => {
  const v = document.querySelector(".viewer");
  return v ? { count: v.querySelector(".viewer-count")?.textContent, img: v.querySelector(".viewer-stage img")?.getAttribute("src") ?? null } : null;
});
/** Every listed element wholly inside the viewport (and the page not scrolling sideways). */
const onScreen = (page, sels) => page.evaluate((list) => {
  const vw = innerWidth; const vh = innerHeight;
  const out = [];
  for (const s of list) {
    const els = [...document.querySelectorAll(s)];
    if (!els.length) { out.push(`${s} (missing)`); continue; }
    for (const el of els) { const r = el.getBoundingClientRect(); if (!(r.left >= -0.5 && r.right <= vw + 0.5 && r.top >= -0.5 && r.bottom <= vh + 0.5 && r.width > 0)) out.push(`${s} ${JSON.stringify({ l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) })}`); }
  }
  return { out, sideways: document.documentElement.scrollWidth > vw + 0.5 };
}, sels);

async function feedAndViewer(page) {
  const i = await msgIndex(page, "two from the bench");
  const square = async (n) => (await page.$$(".msg"))[i].$$(".pic-open").then((b) => b[n]);

  // The viewer: "2 / 10", the arrow key moves, Esc closes; the phone's back button closes it and stays in the room.
  await (await square(1)).click();
  await page.waitForSelector(".viewer");
  let v = await viewerState(page);
  if (v?.count !== "2 / 10") throw new Error(`the viewer opened at ${JSON.stringify(v)}, not "2 / 10"`);
  const focusIn = await page.evaluate(() => document.querySelector(".viewer").contains(document.activeElement));
  if (!focusIn) throw new Error("the viewer's focus isn't inside it");
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(() => document.querySelector(".viewer-count")?.textContent === "3 / 10");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.waitForFunction(() => document.querySelector(".viewer-count")?.textContent === "1 / 10");
  // Tab stays inside the dialog.
  for (let k = 0; k < 8; k++) await page.keyboard.press("Tab");
  if (!(await page.evaluate(() => document.querySelector(".viewer").contains(document.activeElement)))) throw new Error("Tab left the viewer");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".viewer"));
  await (await square(0)).click();
  await page.waitForSelector(".viewer");
  await page.goBack();
  await page.waitForFunction(() => !document.querySelector(".viewer"));
  if (!page.url().endsWith(ROOM)) throw new Error(`the back button left the room: ${page.url()}`);
  await sleep(300);
  if (await page.$(".viewer")) throw new Error("the viewer came back after the back button");
  log("7. the viewer: opened at \"2 / 10\", focus inside, the arrows moved (3 / 10, 1 / 10), Tab stayed inside, Esc closed it, the back button closed it and stayed in the room");

  // DOWNLOAD saves picture-<8 hex>.<ext>.
  const dl = tmp("download");
  const cdp = await page.target().createCDPSession();
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dl });
  await (await square(0)).click();
  await page.waitForSelector(".viewer");
  const want = await page.$eval(".viewer-actions a", (a) => a.getAttribute("download"));
  if (!/^picture-[0-9a-f]{8}$/.test(want)) throw new Error(`DOWNLOAD's name is "${want}"`);
  await page.click(".viewer-actions a");
  const { readdirSync } = await import("node:fs");
  let saved = [];
  for (let k = 0; k < 40 && !saved.some((f) => !f.endsWith(".crdownload")); k++) { await sleep(150); saved = readdirSync(dl); }
  const file = saved.find((f) => !f.endsWith(".crdownload"));
  if (!file || !file.startsWith(want)) throw new Error(`DOWNLOAD saved ${JSON.stringify(saved)} (wanted ${want}.*)`);
  log(`7. DOWNLOAD saved "${file}"`);

  // REMOVE (mine): the dialog's words, the tile's words, the undo bar; UNDO brings it back; REMOVE NOW leaves no undo.
  await page.click(".viewer-actions .pic-danger");
  await page.waitForSelector(".pic-dialog");
  const dlg = await page.$eval(".pic-dialog", (d) => ({ text: d.textContent, buttons: [...d.querySelectorAll("button")].map((b) => b.textContent), why: !!d.querySelector("textarea") }));
  if (!dlg.text.includes("Remove this picture? It disappears for everyone now. Copies are destroyed within the hour unless the site's admin has been asked to look at it.")) throw new Error(`the remove dialog says: ${dlg.text}`);
  if (JSON.stringify(dlg.buttons) !== JSON.stringify(["REMOVE", "REMOVE NOW (NO UNDO)", "CANCEL"]) || dlg.why) throw new Error(`my own picture's dialog: ${JSON.stringify(dlg)}`);
  await page.click(".pic-dialog .pic-danger");
  await page.waitForFunction(() => !document.querySelector(".viewer"));
  await page.waitForFunction((k) => document.querySelectorAll(".msg")[k].querySelector(".pic-removed")?.textContent.includes("Picture removed by the person who added it"), {}, i);
  await page.waitForSelector(".undo-bar", { timeout: 5000 });
  await page.waitForSelector(".pic-removed .pic-btn", { timeout: 5000 });
  const bar = await page.$eval(".undo-bar", (b) => b.textContent);
  if (!/^You removed a picture\.UNDO \((59|60) min\)✕$/.test(bar)) throw new Error(`the undo bar reads "${bar}"`);
  const tileUndo = await page.$eval(".pic-removed .pic-btn", (b) => b.textContent);
  await page.click(".undo-bar .pic-btn");
  await page.waitForFunction((k) => !document.querySelectorAll(".msg")[k].querySelector(".pic-removed") && !document.querySelector(".undo-bar"), {}, i);
  log(`8. REMOVE (mine): the dialog's words and REMOVE / REMOVE NOW (NO UNDO) / CANCEL; the tile read "Picture removed by the person who added it" with "${tileUndo}"; the bar "${bar.replace("✕", "")}"; UNDO put it back`);
  await (await square(0)).click();
  await page.waitForSelector(".viewer");
  await page.click(".viewer-actions .pic-danger");
  await page.waitForSelector(".pic-dialog");
  await page.click(".pic-dialog .pic-danger:nth-of-type(2)");
  await page.waitForFunction((k) => document.querySelectorAll(".msg")[k].querySelector(".pic-removed"), {}, i);
  if (await page.$(".undo-bar") || await page.$(".pic-removed .pic-btn")) throw new Error("REMOVE NOW left an undo");
  log("8. REMOVE NOW: the tile is removed and no undo is offered");

  // Deleting the message: "...and its 9 pictures." (one is already removed); CANCEL.
  const article = (await page.$$(".msg"))[i];
  await article.hover();
  const del = await article.$('button[aria-label^="Delete"]');
  if (del) {
    await del.click();
    await page.waitForSelector(".delete-message");
    const line = await page.$eval(".delete-message-pictures", (p) => p.textContent).catch(() => null);
    if (line !== "...and its 9 pictures.") throw new Error(`the delete confirm's pictures line: "${line}"`);
    await page.click(".delete-message .btn-ghost");
    log(`8. the delete confirm says "${line}"`);
  } else log("8. (no Delete button found on hover: the delete line is unit-tested)");
}

// ------------------------------------------------------------------ F1g: seeded pictures (someone else's), five widths

async function seeded(base) {
  const { page, errors } = await browserAt("seeded", { width: 1440, height: 900 });
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem("commons.mock.files", "1");
    // Every word a picture tile says, from the first paint (the failed load's line lasts only until its 2 s retry).
    window.__tileWords = new Set();
    addEventListener("DOMContentLoaded", () => new MutationObserver(() => {
      for (const e of document.querySelectorAll(".pic-tile")) window.__tileWords.add(e.textContent);
    }).observe(document.body, { subtree: true, childList: true, characterData: true }));
  });
  // A content request forced to fail once: the tile asks, says "Couldn't load this picture", and recovers by itself.
  await page.setRequestInterception(true);
  let failedOnce = false;
  const onRequest = (r) => {
    if (r.isInterceptResolutionHandled?.()) return;
    if (!failedOnce && r.url().endsWith("/art/commons-window.jpg")) { failedOnce = true; void r.abort("failed"); return; }
    void r.continue();
  };
  page.on("request", onRequest);
  await gotoReady(page, `${base}/r/r_hand`);
  const seedPics = ".pics:has([data-file='5eed0000000000000000000000000002'])";
  await page.waitForSelector(seedPics);
  await page.$eval(seedPics, (e) => e.scrollIntoView({ block: "center" }));
  await page.waitForFunction(() => [...window.__tileWords].some((w) => w.includes("Couldn't load this picture. TAP TO TRY AGAIN")), { timeout: 8000 })
    .catch(() => { throw new Error(`the forced failure never said "Couldn't load this picture" (failed once: ${failedOnce})`); });
  await page.waitForFunction(() => { const img = document.querySelector("[data-file='5eed0000000000000000000000000002'] img"); return img && img.complete && img.naturalWidth > 0; }, { timeout: 8000 });
  log("9. a content request failed once: the tile said \"Couldn't load this picture. TAP TO TRY AGAIN\" and loaded by itself");
  page.off("request", onRequest);
  await page.setRequestInterception(false);

  const tilesText = await page.$eval(seedPics, (e) => ({ n: e.querySelectorAll(".pic-tile").length, removed: e.querySelector(".pic-removed")?.textContent }));
  if (tilesText.n !== 3 || !tilesText.removed?.startsWith("Picture removed by a mod")) throw new Error(`the seeded message: ${JSON.stringify(tilesText)}`);
  log(`9. the seeded message: three squares, one reading "${tilesText.removed}"`);

  // The room's files (owner). Walk card #39 (2026-12-17): not in the member panel any more (only the agents line is),
  // but in the header's ⚙ menu, FILES…: a dialog with the usage in one unit and the switch.
  if (await page.$(".memberpanel .room-files")) throw new Error("the owner's member panel still holds the room's files");
  const agentsLine = await page.$eval(".room-files-agents", (e) => e.textContent);
  await page.click(".roomhead .roommenu-btn");
  await page.waitForSelector(".roommenu-pop");
  const filesItem = await page.waitForFunction(() => [...document.querySelectorAll(".roommenu-pop [role=menuitem]")].find((b) => b.textContent === "FILES…"), { timeout: T });
  await filesItem.asElement().click();
  await page.waitForSelector(".room-files-dialog .room-files-line");
  const files = await page.$eval(".room-files-dialog", (e) => ({ line: e.querySelector(".room-files-line")?.textContent, choices: [...e.querySelectorAll(".room-files-choice")].map((c) => c.textContent) }));
  if (!/^[\d.]+ MB of 1 GB used in this room\. Yours: [\d.]+ MB of 341 MB\.$/.test(files.line ?? "") || JSON.stringify(files.choices) !== JSON.stringify(["Members", "Owner and mods", "Nobody"])) throw new Error(`the room's files: ${JSON.stringify(files)}`);
  await page.click(".room-files-dialog .room-files-choice:nth-of-type(2) input");
  await page.waitForFunction(() => document.querySelector(".room-files-dialog .room-files-choice:nth-of-type(2) input").checked && !document.querySelector(".room-files-dialog .room-files-who").disabled);
  await page.screenshot({ path: join(outDir, "files-settings-1280.png") });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".room-files-dialog"));
  log(`10. member panel: "${agentsLine}" and no files settings; ⚙ > FILES…: "${files.line}", the switch ${files.choices.join(" / ")}; Owner and mods saved`);

  // The bell's file.removed line.
  await page.click(".nbell-btn");
  await page.waitForSelector(".nbell-panel");
  const bell = await page.$$eval(".nbell-item", (els) => els.map((e) => e.querySelector(".nbell-line").textContent + ": " + (e.querySelector(".nbell-excerpt")?.textContent ?? "")));
  if (!bell.some((l) => l.startsWith("A mod removed your picture in #workroom:: Blurry"))) throw new Error(`the bell: ${JSON.stringify(bell)}`);
  await page.keyboard.press("Escape");
  log(`11. the bell: "${bell.find((l) => l.startsWith("A mod")).replace("::", ":")}"`);

  // Five widths: the feed's pictures, the viewer and the mod's remove dialog all on screen.
  for (const width of WIDTHS) {
    const touch = width < 768;
    await page.setViewport({ width, height: width < 700 ? 844 : 900, isMobile: touch, hasTouch: touch });
    await loadScreenGone(page);
    await page.waitForSelector(seedPics);
    await page.$eval(seedPics, (e) => e.scrollIntoView({ block: "center" }));
    await sleep(300);
    const feed = await onScreen(page, [`${seedPics} .pic-tile`]);
    if (feed.sideways || feed.out.length) throw new Error(`${width}px: the feed's pictures: ${JSON.stringify(feed)}`);
    if (SHOTS.has(width)) await page.screenshot({ path: join(outDir, `files-feed-${width}.png`) });
    const press = (sel) => (touch ? page.tap(sel) : page.click(sel));
    await press(`${seedPics} .pic-open`);
    await page.waitForSelector(".viewer");
    await page.waitForFunction(() => document.querySelector(".viewer-stage img")?.complete);
    const vs = await onScreen(page, [".viewer-close", ".viewer-actions .btn", ".viewer-nav", ".viewer-count"]);
    if (vs.sideways || vs.out.length) throw new Error(`${width}px: the viewer: ${JSON.stringify(vs)}`);
    const count = (await viewerState(page)).count;
    if (count !== "1 / 2") throw new Error(`${width}px: the viewer reads ${count}`);
    if (SHOTS.has(width)) await page.screenshot({ path: join(outDir, `files-viewer-${width}.png`) });
    await press(".viewer-actions .pic-danger");
    await page.waitForSelector(".pic-dialog");
    const ds = await onScreen(page, [".pic-dialog", ".pic-dialog textarea", ".pic-dialog-actions .btn"]);
    if (ds.out.length) throw new Error(`${width}px: the remove dialog: ${JSON.stringify(ds)}`);
    if (width === 390) await page.screenshot({ path: join(outDir, "files-remove-390.png") });
    await press(".pic-dialog .btn-ghost");
    await page.waitForFunction(() => !document.querySelector(".pic-dialog"));
    await press(".viewer-close");
    await page.waitForFunction(() => !document.querySelector(".viewer"));
    log(`12. ${width}px: no sideways scroll; the pictures, the viewer's ${["CLOSE", "DOWNLOAD", "REMOVE", "SOMETHING WRONG?", "‹ ›"].join(", ")} and the mod's remove dialog wholly on screen`);
  }

  // The owner removes Sam's picture: a reason is required; REMOVE AND REPORT TO THE SITE'S ADMIN; no undo.
  await page.setViewport({ width: 1440, height: 900, isMobile: false, hasTouch: false });
  await loadScreenGone(page);
  await page.waitForSelector(seedPics);
  await page.click(`${seedPics} .pic-open`);
  await page.waitForSelector(".viewer");
  await page.click(".viewer-actions .pic-danger");
  await page.waitForSelector(".pic-dialog");
  const mod = await page.$eval(".pic-dialog", (d) => ({ text: d.textContent, buttons: [...d.querySelectorAll("button")].map((b) => b.textContent) }));
  if (!mod.text.includes("Why? The person who added it will see this.") || JSON.stringify(mod.buttons) !== JSON.stringify(["REMOVE", "REMOVE NOW (NO UNDO)", "REMOVE AND REPORT TO THE SITE'S ADMIN", "CANCEL"])) throw new Error(`the mod's dialog: ${JSON.stringify(mod)}`);
  await page.click(".pic-dialog .pic-danger");
  await page.waitForFunction(() => document.querySelector(".pic-dialog .form-error")?.textContent === "Say why (3 to 500 characters). The person who added it will see it.");
  await page.type(".pic-dialog textarea", "Wrong room for this one");
  await page.click(".pic-dialog .pic-danger:nth-of-type(3)");
  await page.waitForFunction(() => !document.querySelector(".viewer"));
  await page.waitForFunction((s) => [...document.querySelectorAll(`${s} .pic-removed`)].length === 2, {}, seedPics);
  if (await page.$(".undo-bar")) throw new Error("REMOVE AND REPORT offered an undo");
  log("13. the owner on Sam's picture: \"Why? ...\" and REMOVE AND REPORT TO THE SITE'S ADMIN; no reason refused; reported, no undo");

  // The DM cover: "Picture from Sam. SHOW", then the picture.
  await page.goto(`${base}/r/r_dm_sam`);
  await loadScreenGone(page);
  await page.waitForSelector(".pics-covered");
  const cover = await page.$eval(".pics-covered", (e) => e.textContent);
  if (cover !== "Picture from Sam.SHOW") throw new Error(`the DM cover reads "${cover}"`);
  if (await page.$(".pics-covered img")) throw new Error("the DM cover shows the picture");
  await page.click(".pics-covered .pic-btn");
  await page.waitForSelector(".pics-one img");
  log("14. a DM: the picture is covered (\"Picture from Sam. SHOW\") until SHOW, then shown");

  // The admin page: the instruction, the numbers, the reported pictures; LOOK, SHOW PICTURE, HOLD, RELEASE; five widths.
  await page.goto(`${base}/admin/files`);
  await loadScreenGone(page);
  await page.waitForSelector(".adm-numbers");
  await page.waitForSelector(".adm-file");
  const adm = await page.evaluate(() => ({ warn: document.querySelector(".adm-warn")?.textContent, files: document.querySelectorAll(".adm-file").length }));
  if (!adm.warn?.startsWith("For anything that looks like sexual abuse of a child: press REMOVE AND REPORT TO THE SITE'S ADMIN") || adm.files < 1) throw new Error(`the admin page: ${JSON.stringify(adm)}`);
  const item = ".adm-file[aria-label='File 5eed0000000000000000000000000002']";
  await page.click(`${item} .btn`);
  await page.waitForFunction((s) => document.querySelector(`${s} .muted.small`)?.textContent.startsWith("READY"), {}, item);
  if (await page.$(`${item} img`)) throw new Error("LOOK showed the picture before SHOW PICTURE");
  await page.click(`${item} .btn-ghost`);
  await page.waitForSelector(`${item} img`);
  await page.type(`${item} input`, "looking into it");
  await page.$$eval(`${item} .btn`, (bs) => bs.find((b) => b.textContent === "HOLD").click());
  await page.waitForFunction((s) => document.querySelector(`${s} .adm-done`)?.textContent.startsWith("Held"), {}, item);
  await page.$$eval(`${item} .btn`, (bs) => bs.find((b) => b.textContent === "RELEASE").click());
  await page.waitForFunction((s) => document.querySelector(`${s} .adm-done`)?.textContent.startsWith("Released"), {}, item);
  for (const width of WIDTHS) {
    const touch = width < 768;
    await page.setViewport({ width, height: width < 700 ? 844 : 900, isMobile: touch, hasTouch: touch });
    await loadScreenGone(page);
    await page.waitForSelector(".adm-numbers");
    const a = await onScreen(page, [".adm-box h1"]);
    if (a.sideways) throw new Error(`${width}px: the admin page scrolls sideways`);
    if (SHOTS.has(width)) await page.screenshot({ path: join(outDir, `files-admin-${width}.png`), fullPage: true });
  }
  log("15. /admin/files: the instruction, the numbers, the reported picture: LOOK (facts only), SHOW PICTURE, HOLD, RELEASE; no sideways scroll at five widths");
  const errs = errors.filter((e) => !/favicon|ERR_FAILED|net::/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
  await page.browser().close();
}

async function atWidth(page, width, roomName) {
  const touch = width < 768;
  await page.setViewport({ width, height: width < 700 ? 844 : 900, isMobile: touch, hasTouch: touch });
  await loadScreenGone(page); // a change of touch reloads the page (the load screen comes back)
  await waitReady(page, 10).catch(() => undefined); // ... and the tray is rebuilt from the draft
  await sleep(200);
  const m = await page.evaluate(() => {
    const vw = innerWidth; const vh = innerHeight;
    const inside = (el) => { const r = el.getBoundingClientRect(); return r.left >= -0.5 && r.right <= vw + 0.5 && r.top >= -0.5 && r.bottom <= vh + 0.5 && r.width > 0; };
    const out = [];
    const tray = document.querySelector(".attach-tray");
    const all = [...document.querySelectorAll(".attach-tile")];
    for (const [i, t] of all.entries()) {
      t.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (!inside(t)) out.push(`tile ${i + 1} ${JSON.stringify(t.getBoundingClientRect())}`);
      if (!inside(t.querySelector(".attach-x"))) out.push(`X of tile ${i + 1}`);
    }
    tray.scrollLeft = 0;
    for (const sel of [".attach-plus", ".compose .send", ".attach-who"]) { const el = document.querySelector(sel); if (!el || !inside(el)) out.push(sel); }
    return { out, count: all.length, sideways: document.documentElement.scrollWidth > vw, tile: all[0]?.getBoundingClientRect().width };
  });
  if (m.count !== 10) throw new Error(`${width}px: ${m.count} tiles after the page reloaded for this screen, not 10`);
  if (m.sideways) throw new Error(`${width}px: the page scrolls sideways with ten tiles`);
  if (m.out.length) throw new Error(`${width}px: off screen: ${m.out.join(", ")}`);
  const wantTile = width <= 360 ? 64 : 72;
  if (Math.round(m.tile) !== wantTile) throw new Error(`${width}px: a tile is ${m.tile} px wide, not ${wantTile}`);
  if (SHOTS.has(width)) { mkdirSync(outDir, { recursive: true }); await page.screenshot({ path: join(outDir, `files-tray-${width}.png`) }); }

  // + ALT on the first tile: the sheet on screen; SAVE marks the tile.
  // A touch screen gets taps (headless Chrome under touch emulation sends no click for a mouse press).
  const press = (sel) => (touch ? page.tap(sel) : page.click(sel));
  await press(".attach-tile .attach-alt");
  await page.waitForSelector(".attach-alt-sheet");
  const sheetOk = await page.evaluate(() => {
    const vw = innerWidth; const vh = innerHeight;
    const r = (s) => document.querySelector(s).getBoundingClientRect();
    return [".attach-alt-sheet", ".attach-alt-sheet textarea", ".attach-alt-sheet .modal-actions"].every((s) => { const b = r(s); return b.left >= 0 && b.right <= vw && b.top >= 0 && b.bottom <= vh; })
      && document.querySelector(".attach-alt-title").textContent === "DESCRIBE THIS PICTURE";
  });
  if (!sheetOk) throw new Error(`${width}px: the description sheet isn't wholly on screen`);
  const alt = `a sketch at ${width}`;
  await page.$eval(".attach-alt-sheet textarea", (t) => { t.select(); });
  await page.keyboard.type(alt);
  await press(".attach-alt-sheet .modal-actions .btn:not(.btn-ghost)");
  await page.waitForFunction(() => !document.querySelector(".attach-alt-sheet") && document.querySelector(".attach-tile .attach-alt")?.textContent === "ALT ✓");

  // The touch sheet's two rows (a touch screen only); on a desktop + opens the chooser straight away.
  if (touch) {
    await page.tap(".attach-plus");
    await page.waitForSelector(".attach-sheet");
    const rows = await page.evaluate(() => {
      const vw = innerWidth; const vh = innerHeight;
      return [...document.querySelectorAll(".attach-sheet-row")].map((b) => { const r = b.getBoundingClientRect(); return { t: b.textContent, ok: r.left >= 0 && r.right <= vw && r.top >= 0 && r.bottom <= vh && r.height >= 44 }; });
    });
    if (rows.length !== 2 || rows[0].t !== "PHOTO LIBRARY" || rows[1].t !== "TAKE A PHOTO" || !rows.every((r) => r.ok)) throw new Error(`${width}px: the touch sheet ${JSON.stringify(rows)}`);
    const capture = await page.$eval('input[data-attach="camera"]', (i) => i.getAttribute("capture"));
    if (capture !== "environment") throw new Error(`${width}px: TAKE A PHOTO's input has capture="${capture}"`);
    // PHOTO LIBRARY opens the chooser (cancelled here: nothing is added).
    const [chooser] = await Promise.all([page.waitForFileChooser(), page.tap(".attach-sheet-row")]);
    await chooser.cancel();
    if ((await tiles(page)).length !== 10) throw new Error(`${width}px: a cancelled chooser changed the tray`);
    if (await page.$(".attach-sheet")) {
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".attach-sheet"));
    }
  }

  // Dragging files over the room: the overlay only from 768.
  const overlay = await page.evaluate(async () => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(8)], "x.png", { type: "image/png" }));
    const room = document.querySelector(".roomview");
    room.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 100));
    const el = document.querySelector(".drop-overlay");
    const r = el?.getBoundingClientRect();
    const shown = el ? { text: el.textContent, onScreen: r.width > 0 && r.right <= innerWidth && r.bottom <= innerHeight } : null;
    room.dispatchEvent(new DragEvent("dragleave", { dataTransfer: dt, bubbles: true, cancelable: true }));
    await new Promise((r2) => setTimeout(r2, 100));
    return { shown, gone: !document.querySelector(".drop-overlay") };
  });
  if (!overlay.gone) throw new Error(`${width}px: the drop overlay stayed after the drag left`);
  if (width >= 768 && (overlay.shown?.text !== `DROP TO ADD TO #${roomName}` || !overlay.shown.onScreen)) throw new Error(`${width}px: the drop overlay: ${JSON.stringify(overlay)}`);
  if (width < 768 && overlay.shown !== null) throw new Error(`${width}px: the drop overlay showed below 768`);
  log(`5. ${width}px: no sideways scroll; ten ${wantTile} px tiles, their X, + and SEND on screen; the description sheet on screen${touch ? "; the touch sheet's two rows" : ""}; drop overlay ${width >= 768 ? "shown" : "not shown"}`);
}

let failed = false;
try {
  await realApi(await startReal());
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, mode: "mock", logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // mode mock: .env.mock, VITE_MOCK=1 (the mock is opt-in since M23)
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const base = `http://127.0.0.1:${port}`;
  await filesOff(base);
  await filesOn(base);
  await seeded(base);
  console.log(`FILES PASS: the real API (files on): + and PHOTO LIBRARY on a phone's screen, a PNG to READY, SEND, the picture in the room and after a reload, the viewer, DOWNLOAD answers 200 image/png as an attachment; the mock: files off shows no + and F0's sentence; with the mock's files on, the + opens the chooser, three pictures go RESIZING, SENDING, CHECKING to READY while SEND waits, a GIF is refused, X, a reload keeps text and tiles, another room mid-upload shows "1 picture uploading", ten tiles at five widths with the description and touch sheets and the drop overlay from 768, the eleventh refused, SEND attaches as four squares with +6; F1g: the viewer, DOWNLOAD, REMOVE and UNDO, a failed load recovering, the removed tiles, the room's files, the bell, the mod's REMOVE AND REPORT, the DM cover and /admin/files at five widths (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("FILES FAIL:", e instanceof Error ? e.stack : e);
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
