// What: chromePath() (lib/chrome.mjs; outside review 2026-12-02, M29) finds Chrome on Windows, macOS and Linux (or
// takes CHROME_PATH), says where it looked when it finds none, and every browser check asks it instead of falling back
// to the Windows path.
// Why: 33 checks fell back to "C:/Program Files/Google/Chrome/Application/chrome.exe", so on Linux or a Mac a check
// failed at launch unless the person knew to set CHROME_PATH.
// How to tell it works: `npm test -w apps/web` (vitest picks up this .test.mjs). On the code before, chromePath is
// missing and the scan finds the Windows path in 33 checks.
// What makes it stale: Chrome's install paths changing, or a check that launches a browser some other way.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { chromePath, NO_TOURS_SCRIPT, quietTours } from "./chrome.mjs";

const only = (path) => (p) => p === path;

describe("M29: chromePath", () => {
  it("CHROME_PATH wins", () => {
    expect(chromePath({ CHROME_PATH: "/opt/my/chrome" }, "linux", () => false)).toBe("/opt/my/chrome");
  });

  it("finds Chrome or Chromium in each platform's usual places", () => {
    expect(chromePath({}, "linux", only("/usr/bin/chromium"))).toBe("/usr/bin/chromium");
    expect(chromePath({}, "linux", only("/usr/bin/google-chrome"))).toBe("/usr/bin/google-chrome");
    expect(chromePath({}, "darwin", only("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")))
      .toBe("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    expect(chromePath({ PROGRAMFILES: "D:/Apps" }, "win32", only("D:/Apps/Google/Chrome/Application/chrome.exe")))
      .toBe("D:/Apps/Google/Chrome/Application/chrome.exe");
    expect(chromePath({}, "win32", only("C:/Program Files/Google/Chrome/Application/chrome.exe")))
      .toBe("C:/Program Files/Google/Chrome/Application/chrome.exe");
  });

  it("none found: an error that says where it looked and to set CHROME_PATH", () => {
    expect(() => chromePath({}, "linux", () => false)).toThrow(/\/usr\/bin\/google-chrome.*Set CHROME_PATH/);
  });

  it("every browser check asks chromePath; none falls back to the Windows Chrome path", () => {
    const e2e = join(dirname(fileURLToPath(import.meta.url)), "..");
    const checks = readdirSync(e2e).filter((f) => f.endsWith(".mjs"));
    const launching = checks.filter((f) => /executablePath/.test(readFileSync(join(e2e, f), "utf8")));
    expect(launching.length).toBeGreaterThan(20);
    const windowsOnly = launching.filter((f) => readFileSync(join(e2e, f), "utf8").includes("Google/Chrome/Application/chrome.exe"));
    expect(windowsOnly).toEqual([]);
    const asking = launching.filter((f) => readFileSync(join(e2e, f), "utf8").includes("chromePath()"));
    expect(asking).toEqual(launching);
  });
});

describe("the first-time tour: quietTours", () => {
  const fakePage = () => ({ scripts: [], async evaluateOnNewDocument(s) { this.scripts.push(s); } });
  const fakeContext = () => ({ pages: [], async newPage() { const p = fakePage(); this.pages.push(p); return p; } });
  const fakeBrowser = () => {
    const main = fakeContext();
    return {
      main,
      defaultBrowserContext: () => main,
      async newPage() { return main.newPage(); }, // as puppeteer's Browser.newPage: through the default context
      async createBrowserContext() { return fakeContext(); },
    };
  };

  it("every page of the browser and of a new context gets the switch before anything loads", async () => {
    const b = quietTours(fakeBrowser());
    expect((await b.newPage()).scripts).toEqual([NO_TOURS_SCRIPT]);
    const ctx = await b.createBrowserContext();
    expect((await ctx.newPage()).scripts).toEqual([NO_TOURS_SCRIPT]);
    quietTours(b); // twice is once
    expect((await b.newPage()).scripts).toEqual([NO_TOURS_SCRIPT]);
  });

  it("the app reads the same name (src/tour/tour-store.ts toursSwitchedOff)", () => {
    const store = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../src/tour/tour-store.ts"), "utf8");
    expect(NO_TOURS_SCRIPT).toBe("window.__COMMONS_NO_TOURS__ = true;");
    expect(store).toContain("__COMMONS_NO_TOURS__ === true");
  });

  it("only tour.mjs launches with the tours on", () => {
    const e2e = join(dirname(fileURLToPath(import.meta.url)), "..");
    const on = readdirSync(e2e).filter((f) => f.endsWith(".mjs") && /commonsTours:\s*true/.test(readFileSync(join(e2e, f), "utf8")));
    expect(on).toEqual(["tour.mjs"]);
  });
});
