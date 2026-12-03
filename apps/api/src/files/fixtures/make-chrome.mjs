// What: makes the two Chrome canvas exports in the walker corpus (UPLOADS-SPEC F1b): chrome-canvas.jpg
// (toBlob "image/jpeg", 0.9) and chrome-canvas.png, from a 160 x 120 canvas drawn in headless Google Chrome. These
// are what F1f's web path will send, so they are real Chrome output, not stand-ins.
// Why: the walkers must accept exactly what our own page uploads; the spec asks for Chrome's, Safari's and Firefox's
// canvas exports (Safari and Firefox are still owed: nobody here has them).
// How to run (repo root, one browser at a time, never while the API tests run):
//   node apps/api/src/files/fixtures/make-chrome.mjs
// It uses apps/web/e2e/lib/chrome.mjs (the throwaway-profile launcher that avoids the Windows logon failures) with a
// fresh temp profile, never a real one, and removes the profile when done. CHROME_PATH overrides Chrome's location.
// Stale when: Chrome changes its encoders (re-run and compare: the walker test checks dimensions, not bytes).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "../../../../web/e2e/lib/chrome.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const profile = mkdtempSync(join(tmpdir(), "commons-fixture-chrome-"));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, userDataDir: profile });
try {
  const page = await browser.newPage();
  const out = await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 160;
    c.height = 120;
    const g = c.getContext("2d");
    const grad = g.createLinearGradient(0, 0, 160, 120);
    grad.addColorStop(0, "#1d3557");
    grad.addColorStop(1, "#e9c46a");
    g.fillStyle = grad;
    g.fillRect(0, 0, 160, 120);
    g.fillStyle = "#e63946";
    g.beginPath();
    g.arc(80, 60, 30, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#ffffff";
    g.font = "16px sans-serif";
    g.fillText("commons", 40, 110);
    const blob = (type, q) => new Promise((res) => c.toBlob(res, type, q));
    const b64 = async (b) => {
      const bytes = new Uint8Array(await b.arrayBuffer());
      let s = "";
      for (const x of bytes) s += String.fromCharCode(x);
      return btoa(s);
    };
    return {
      jpeg: await b64(await blob("image/jpeg", 0.9)),
      png: await b64(await blob("image/png")),
      ua: navigator.userAgent,
    };
  });
  writeFileSync(join(here, "chrome-canvas.jpg"), Buffer.from(out.jpeg, "base64"));
  writeFileSync(join(here, "chrome-canvas.png"), Buffer.from(out.png, "base64"));
  console.log("written chrome-canvas.jpg and .png from", out.ua);
} finally {
  await browser.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
