// What: makes the app's PNG icons from Jason's art (apps/web/public/art/icon-heads.jpg: a person's head and an agent's
// head on navy): 192 and 512 for the manifest, a 512 "maskable" one (the heads inside the middle 80%, the rest the
// art's own navy, so a phone's round or squircle mask never cuts a head), a 180 apple-touch icon and a 32 favicon, all
// in apps/web/public/icons/.
// Why: the home page slice (2026-12-02) puts Jason's art on the app icon; the old icon.svg (a pixel house) is retired.
// How: a headless Chrome (puppeteer-core, already a dev dependency for the browser checks) on a THROWAWAY profile in a
// temp folder draws the picture on a canvas at each size and saves the PNG; no image library is added. Binds no port.
// How to tell it works: it prints one "wrote" line per file with its size; open them, or the manifest in Chrome's
// Application tab.
// What makes it stale: new icon art (run it again: node apps/web/scripts/make-icons.mjs), or the crop below.
// Run: node apps/web/scripts/make-icons.mjs        (CHROME_PATH overrides the Chrome location)
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const pub = fileURLToPath(new URL("../public", import.meta.url));
const src = join(pub, "art", "icon-heads.jpg");
const out = join(pub, "icons");
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
/** The square around the two heads in the 1254 x 1254 picture (they sit at about x 90..1160, y 370..880). */
const CROP = { x: 77, y: 77, size: 1100 };
const ICONS = [
  { file: "icon-192.png", size: 192, pad: 0 },
  { file: "icon-512.png", size: 512, pad: 0 },
  { file: "icon-512-maskable.png", size: 512, pad: 0.1 },
  { file: "apple-touch-icon.png", size: 180, pad: 0 },
  { file: "favicon-32.png", size: 32, pad: 0 },
];

mkdirSync(out, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "commons-icons-chrome-"));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, userDataDir: profile, args: ["--no-first-run", "--disable-extensions"] });
try {
  const page = await browser.newPage();
  const dataUrl = `data:image/jpeg;base64,${readFileSync(src).toString("base64")}`;
  for (const icon of ICONS) {
    const b64 = await page.evaluate(async (url, crop, size, pad) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = c.height = size;
      const g = c.getContext("2d");
      // The art's own background (its top-left corner) fills the canvas first, for the maskable icon's margin.
      const probe = document.createElement("canvas");
      probe.width = probe.height = 1;
      probe.getContext("2d").drawImage(img, 4, 4, 1, 1, 0, 0, 1, 1);
      const [r, gr, b] = probe.getContext("2d").getImageData(0, 0, 1, 1).data;
      g.fillStyle = `rgb(${r}, ${gr}, ${b})`;
      g.fillRect(0, 0, size, size);
      g.imageSmoothingEnabled = true; // a big pixel-art picture shrunk to a small one: smoothing keeps every head readable
      g.imageSmoothingQuality = "high";
      const inset = Math.round(size * pad);
      g.drawImage(img, crop.x, crop.y, crop.size, crop.size, inset, inset, size - 2 * inset, size - 2 * inset);
      return c.toDataURL("image/png").split(",")[1];
    }, dataUrl, CROP, icon.size, icon.pad);
    const file = join(out, icon.file);
    writeFileSync(file, Buffer.from(b64, "base64"));
    console.log(`wrote ${file} (${icon.size}x${icon.size}${icon.pad ? ", maskable" : ""})`);
  }
} finally {
  await browser.close();
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may hold a file for a moment */ }
}
