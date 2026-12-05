// What: makes every Chrome the browser checks launch skip Chrome's "is the Windows password blank" test. Loading this
// file wraps puppeteer-core's one shared `launch`, so each new throwaway profile gets a two-key `Local State` file
// written into it before Chrome starts. load-screen.mjs loads it, so a check that imports load-screen.mjs needs no
// line of its own; a check that does not must import puppeteer from here instead of from "puppeteer-core".
// Why: on Windows, Chrome's password manager finds out whether the OS password is blank by trying a logon with an
// empty password (LogonUser), once per profile that has no stored answer. Every check gives every browser a fresh
// profile, so every launch was one failed logon for the Windows account (Security event 4625, chrome.exe). The local
// policy locks the account after 50 failures in 10 minutes, and a locked account stops every scheduled task on the
// box. Measured 2026-12-02: 350 failures and 7 lockouts in three hours from these checks.
// How it works: Chrome keeps its answer in Local State as password_manager.os_password_blank and
// password_manager.os_password_last_changed, and tries the logon again only when the Windows password was changed
// AFTER the stored time (chrome/browser/password_manager/password_manager_util_win.cc, CheckBlankPasswordWithPrefs:
// no recheck when stored > 0 and changed <= stored). Storing "not blank, as of now" is therefore taken as fresh.
// How to tell it works: from an elevated shell, `node tools/chrome-4625-probe.mjs lib` prints "fromOurPids": 0
// (and `node tools/chrome-4625-probe.mjs fresh`, the old way, prints 1). One Chrome launch per run; do not loop it.
// What makes it stale: Chrome renames those two keys, moves them out of Local State, or changes the recheck rule (the
// probe then prints 1 again); or the checks stop using Google Chrome on Windows.
// Also here (outside review 2026-12-02, M29): chromePath(), where Chrome is on Windows, macOS or Linux (CHROME_PATH
// first), which every browser check asks instead of assuming the Windows path; e2e/lib/chrome.test.mjs checks it.
// And (the first-time tour, 2026-12-05): quietTours(), so the checks' fresh people meet no tour unless a check launches
// with `commonsTours: true` (e2e/tour.mjs); chrome.test.mjs checks it on a stand-in browser.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import puppeteer from "puppeteer-core";

/** Microseconds between 1601-01-01 (Chrome's clock) and 1970-01-01 (JavaScript's). */
const EPOCH_GAP_US = 11_644_473_600_000_000n;

/**
 * Write the stored answer into a profile folder that has no Local State yet. A profile Chrome has already used is left
 * alone (it holds Chrome's own answer). The file holds nothing else: no cookies, no storage, nothing shared between
 * profiles, so each browser is as separate as before.
 */
export function seedProfile(userDataDir) {
  const file = join(userDataDir, "Local State");
  if (existsSync(file)) return;
  mkdirSync(userDataDir, { recursive: true });
  const now = BigInt(Date.now()) * 1000n + EPOCH_GAP_US;
  const state = { password_manager: { os_password_blank: false, os_password_last_changed: String(now) } };
  try {
    writeFileSync(file, JSON.stringify(state), { flag: "wx" }); // wx: never write over a file that appeared meanwhile
  } catch (e) {
    if (e?.code !== "EEXIST") throw e;
  }
}

/**
 * Outside review 2026-12-02, M29: where Chrome is, on any OS. CHROME_PATH when set; else the first that exists of
 * Chrome's (then Chromium's) usual places on this platform. Every browser check used to fall back to the Windows path
 * alone, so on Linux or a Mac a check failed at launch unless the person knew to set CHROME_PATH. Throws, saying so,
 * when none is found. (`env`, `platform` and `exists` are for e2e/lib/chrome.test.mjs.)
 */
export function chromePath(env = process.env, platform = process.platform, exists = existsSync) {
  if (env.CHROME_PATH) return env.CHROME_PATH;
  const win = (base) => (base ? [`${base}/Google/Chrome/Application/chrome.exe`, `${base}/Chromium/Application/chrome.exe`] : []);
  const candidates = platform === "win32"
    ? [...win(env.PROGRAMFILES ?? "C:/Program Files"), ...win(env["PROGRAMFILES(X86)"] ?? "C:/Program Files (x86)"), ...win(env.LOCALAPPDATA)]
    : platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"];
  const found = candidates.find((p) => exists(p));
  if (found) return found;
  throw new Error(`No Chrome or Chromium found (looked in: ${candidates.join(", ")}). Set CHROME_PATH to its executable.`);
}

/**
 * The first-time tour (2026-12-05, apps/web/src/tour/): a fresh person meets a tour on Home, on their first room and on
 * My agents, and while it shows the page behind is inert. The checks sign fresh people up all the time and were written
 * before the tour, so every page a launched browser opens (browser.newPage, or a context's newPage) sets
 * `window.__COMMONS_NO_TOURS__ = true` before the app's own script runs, and the app starts no tour there
 * (src/tour/tour-store.ts toursSwitchedOff). A check that tests the tour launches with `commonsTours: true`
 * (e2e/tour.mjs). Nothing is written to the server: a person whose tab had the switch has still not seen the tours.
 */
export const NO_TOURS_SCRIPT = "window.__COMMONS_NO_TOURS__ = true;";
export function quietTours(browser) {
  const wrapContext = (ctx) => {
    if (!ctx || ctx.__commonsQuiet) return ctx;
    const newPage = ctx.newPage.bind(ctx);
    ctx.newPage = async (...args) => {
      const page = await newPage(...args);
      await page.evaluateOnNewDocument(NO_TOURS_SCRIPT);
      return page;
    };
    ctx.__commonsQuiet = true;
    return ctx;
  };
  wrapContext(browser.defaultBrowserContext()); // browser.newPage() opens its page through this context
  const create = browser.createBrowserContext.bind(browser);
  browser.createBrowserContext = async (...args) => wrapContext(await create(...args));
  return browser;
}

const launch = puppeteer.launch.bind(puppeteer);
puppeteer.launch = async (options = {}) => {
  const { commonsTours, ...rest } = options;
  if (process.platform === "win32" && rest.userDataDir) seedProfile(rest.userDataDir);
  const browser = await launch(rest);
  return commonsTours ? browser : quietTours(browser);
};

export default puppeteer;
