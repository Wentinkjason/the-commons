// What: the browser check for UPLOADS-SPEC F1f part 2 (the composer's pictures), in MOCK mode only (the real API's
// files stay off in the web until F1d attaches and F1h's gate passes: api/client.ts HTTP_FILES_READY). Not `npm test`.
// Steps (a subset of the spec's "The browser check: files.mjs", the rest lands with F1g and against the real API):
//  0. files OFF (the default): no + button, and a pasted picture still says F0's sentence.
//  1. files ON (localStorage commons.mock.files = "1"): the + (44 px, "Add pictures") opens the file chooser; three
//     pictures (a big JPEG that is shrunk, a PNG screenshot sent as it is, a WebP the web converts) go RESIZING…,
//     SENDING n%, CHECKING…, READY · kept until; while any is going SEND is off and reads "SEND waits for ..."; the
//     who-sees line shows. A GIF gets its "coming soon" sentence and no tile.
//  2. X on a READY tile takes it out (and out of the draft).
//  3. A reload keeps the text and rebuilds the READY tiles from the draft.
//  4. A picture picked, then another room opened mid-upload: the room list reads "1 picture uploading" for the first
//     room, and back there the picture is READY (the queue lives in the app).
//  5. At 344, 390, 768, 1024 and 1440 px with ten tiles: no sideways page scroll; every tile (scrolled into the tray's
//     view), its X, the + and SEND wholly on screen; the eleventh pick gets the API's sentence and no tile; the
//     description sheet (+ ALT) on screen and SAVE marks the tile; on a touch screen (390, 344) + opens the two-row
//     sheet, PHOTO LIBRARY and TAKE A PHOTO on screen; dragging files over the room shows DROP TO ADD TO #room only
//     from 768. Screenshots of the tray at 390 and 1440.
//  6. SEND attaches: the message shows its text and "(10 pictures)", the tray empties, the draft forgets them.
// Binds NO fixed ports (a free ephemeral port, the protected list skipped), throwaway Chrome profiles only (through
// lib/chrome.mjs, via load-screen.mjs). Stops only what it started.
// Run:   node apps/web/e2e/files.mjs [--mockups]   (needs Chrome at CHROME_PATH; builds the web app itself)
// Output: with --mockups, docs/mockups/files-tray-390.png and files-tray-1440.png (else a temp folder).
// Prints "FILES PASS" or "FILES FAIL: ...".
// How to tell it works: it prints FILES PASS. Stale when: the tray's markup (.attach-tile, .attach-x, .attach-plus,
// data-words) or its words change, or F1g draws the pictures in the feed (the "(n pictures)" note goes).
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { gotoReady, loadScreenGone } from "./lib/load-screen.mjs";
import { build, preview } from "vite";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const outDir = process.argv.includes("--mockups") ? join(repo, "docs", "mockups") : mkdtempSync(join(tmpdir(), "commons-files-shots-"));
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const T = 20_000;
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8810, 8799, 8788, 8820, 8080, 8790, 8792, 8796]);
const WIDTHS = [344, 390, 768, 1024, 1440];
const SHOTS = new Set([390, 1440]);
const ROOM = "/r/r_work";
const F0_SENTENCE = "Pictures are coming soon; paste a link for now.";
const GIF_SENTENCE = "Animated pictures are coming soon. Add a still picture or share a link.";
const TOO_MANY = "A message can carry up to 10 files. Send the rest in another message.";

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

// ------------------------------------------------------------------ the steps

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
  await page.waitForFunction(() => [...document.querySelectorAll(".msg")].some((m) => m.textContent.includes("two from the bench") && m.querySelector(".msg-pictures")?.textContent === "(10 pictures)"));
  await page.waitForFunction(() => !document.querySelector(".attach-tile"));
  await sleep(450);
  const d = await draftOf(page);
  if (d && (d.uploads.length || d.text)) throw new Error(`the draft kept what was sent: ${JSON.stringify(d)}`);
  log("6. SEND: the message shows its text and \"(10 pictures)\", the tray is empty, the draft forgot them");
  const errs = errors.filter((e) => !/favicon/.test(e));
  if (errs.length) throw new Error(`browser errors:\n${errs.join("\n")}`);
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
  const port = await freePort();
  const dist = tmp("dist-mock");
  await build({ root: webDir, logLevel: "warn", build: { outDir: dist, emptyOutDir: true } }); // default mode: the mock
  const server = await preview({ root: webDir, configFile: false, logLevel: "warn", build: { outDir: dist }, preview: { port, strictPort: true, host: "127.0.0.1", proxy: {} } });
  servers.push(server);
  const base = `http://127.0.0.1:${port}`;
  await filesOff(base);
  await filesOn(base);
  console.log(`FILES PASS: files off shows no + and F0's sentence; with the mock's files on, the + opens the chooser, three pictures go RESIZING, SENDING, CHECKING to READY while SEND waits, a GIF is refused, X, a reload keeps text and tiles, another room mid-upload shows "1 picture uploading", ten tiles at five widths with the description and touch sheets and the drop overlay from 768, the eleventh refused, SEND attaches (shots in ${outDir})`);
} catch (e) {
  failed = true;
  console.error("FILES FAIL:", e instanceof Error ? e.stack : e);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  for (const s of servers) await s.close().catch(() => undefined);
  await sleep(500);
  for (const d of temps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* chrome may hold a file briefly */ } }
}
process.exit(failed ? 1 : 0);
