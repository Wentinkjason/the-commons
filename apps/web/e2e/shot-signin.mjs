// shot-signin.mjs: screenshots of /signin at the five house widths.
// What: opens a page that needs no login on an already-running web server and saves one PNG per width.
// Why: Jason's art went on the sign-in page (2026-12-02) and every web change is checked at 344/390/768/1024/1440.
// Rotation (2026-12-03): the sign-in scene is picked per page load from src/art/registry.ts ("signin"); this script
// forces one with ?art=signin:<id> (the laughing friends strip unless --art=<id> names another, for example
// --art=commons-room) and fails if the page shows another picture, or the picture is wider than the screen.
// Works when: it prints one "saved" line per width, each naming the forced picture, "inside the width" and
// "sideways scroll: none".
// Stale when: the sign-in page moves, the width list in the crew rules changes, or the scene's id changes.
// Usage: node apps/web/e2e/shot-signin.mjs <origin> <outDir> [--art=<scene id>]   (reads only; throwaway Chrome profile)
import puppeteer from "./lib/chrome.mjs"; // puppeteer-core, launching without a failed Windows logon
import { chromePath } from "./lib/chrome.mjs"; // outside review 2026-12-02, M29: Chrome on any OS (CHROME_PATH first)
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gotoReady } from "./lib/load-screen.mjs";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const art = process.argv.find((a) => a.startsWith("--art="))?.slice(6) || "friends-laughing";
const origin = args[0] || "http://localhost:5180";
const out = args[1] || join(tmpdir(), "commons-signin-shots");
mkdirSync(out, { recursive: true });
const CHROME = chromePath();
const profile = mkdtempSync(join(tmpdir(), "commons-shot-chrome-"));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, userDataDir: profile });
let failed = false;
try {
  for (const [w, h] of [[344, 882], [390, 844], [768, 900], [1024, 768], [1440, 900]]) {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    // Against a mock-mode server (the default `vite` dev server) the mock signs everyone in, and /signin then moves
    // on to the home page; its own signed-out flag keeps this page on /signin. A real server ignores the key.
    await page.evaluateOnNewDocument(() => { try { localStorage.setItem("commons.mock.signedOut", "1"); } catch { /* no storage */ } });
    // The shared wait (repair 2026-12-02): a cold load of /signin shows the load screen until the session check
    // answers; a shot taken before it left photographed the picture, not the page.
    await gotoReady(page, `${origin}/signin?art=signin:${art}`, { waitUntil: "networkidle0" });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const pic = await page.evaluate(() => {
      const p = document.querySelector(".auth-page > .scene");
      const b = p?.querySelector("img")?.getBoundingClientRect();
      return p && b ? { id: p.getAttribute("data-scene"), left: b.left, right: b.right, w: innerWidth } : null;
    });
    if (!pic || pic.id !== art) throw new Error(`at ${w} the sign-in scene is ${pic?.id ?? "missing"}, not the forced ${art}`);
    if (pic.left < -0.5 || pic.right > pic.w + 0.5) throw new Error(`at ${w} the sign-in scene runs past the screen: ${JSON.stringify(pic)}`);
    if (over > 0) throw new Error(`at ${w} the sign-in page scrolls sideways by ${over}px`);
    const file = join(out, `signin-${w}.png`);
    await page.screenshot({ path: file, fullPage: true });
    console.log(`saved ${file}; picture ${pic.id}, inside the width; sideways scroll: none`);
    await page.close();
  }
} catch (e) {
  failed = true;
  console.error("SIGNIN SHOTS FAIL:", e instanceof Error ? e.message : e);
} finally {
  await browser.close();
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold a file for a moment */ }
}
process.exit(failed ? 1 : 0);
