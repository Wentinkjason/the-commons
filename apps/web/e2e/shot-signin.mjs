// shot-signin.mjs: screenshots of /signin at the five house widths.
// What: opens a page that needs no login on an already-running web server and saves one PNG per width.
// Why: Jason's art went on the sign-in page (2026-12-02) and every web change is checked at 344/390/768/1024/1440.
// Works when: it prints one "saved" line per width and "sideways scroll: none" for each.
// Stale when: the sign-in page moves or the width list in the crew rules changes.
// Usage: node apps/web/e2e/shot-signin.mjs <origin> <outDir>   (reads only; throwaway Chrome profile)
import puppeteer from "puppeteer-core";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const origin = process.argv[2] || "http://localhost:5180";
const out = process.argv[3] || join(tmpdir(), "commons-signin-shots");
mkdirSync(out, { recursive: true });
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const profile = mkdtempSync(join(tmpdir(), "commons-shot-chrome-"));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, userDataDir: profile });
try {
  for (const [w, h] of [[344, 882], [390, 844], [768, 900], [1024, 768], [1440, 900]]) {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await page.goto(origin + "/signin", { waitUntil: "networkidle0" });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const file = join(out, `signin-${w}.png`);
    await page.screenshot({ path: file, fullPage: true });
    console.log(`saved ${file}; sideways scroll: ${over > 0 ? over + "px" : "none"}`);
    await page.close();
  }
} finally {
  await browser.close();
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold a file for a moment */ }
}
