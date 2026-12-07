// @vitest-environment jsdom
// What: Grok walk fix 4 (2026-12-06), the stale tab: a tab whose bundle is older than the one the site now serves says
// so ("A new version of The Commons is live. RELOAD") and never reloads by itself; the build writes its version to
// /version.json (vite.config.ts versionFilePlugin) for the tab to compare.
// Why: Jason's tab, open since before the 06:47 deploy, kept the old My agents (no HOW IT RINGS row), and he asked
// whether he had to delete his agent to find the option. A hard refresh fixed it; nothing on the page had said so.
// How to tell it works: `npm test -w apps/web -- new-version`; e2e/webhook.mjs steps it in a real browser.
// What makes it stale: the deploy no longer setting COMMONS_VERSION per build, or the bar moving.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { NEW_VERSION_LINE, NewVersionBar, servedIsNewer } from "./new-version";
// The file itself (vite.config.ts versionFilePlugin) is checked in Node: src/version-file.test.ts.

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("servedIsNewer", () => {
  it("a different real version served than loaded is newer; the same, none, junk or a dev build never is", () => {
    expect(servedIsNewer({ version: "b2c3d4e" }, "a1b2c3d")).toBe(true);
    expect(servedIsNewer({ version: "a1b2c3d" }, "a1b2c3d")).toBe(false);
    expect(servedIsNewer({ version: "b2c3d4e" }, "dev")).toBe(false);
    expect(servedIsNewer({ version: "dev" }, "a1b2c3d")).toBe(false);
    expect(servedIsNewer({ version: "" }, "a1b2c3d")).toBe(false);
    expect(servedIsNewer(null, "a1b2c3d")).toBe(false);
    expect(servedIsNewer("<!doctype html>", "a1b2c3d")).toBe(false);
    expect(servedIsNewer({ version: 7 }, "a1b2c3d")).toBe(false);
  });
});

describe("the bar", () => {
  let root: Root | undefined;
  let host: HTMLDivElement | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    vi.restoreAllMocks();
  });
  async function draw(served: unknown, loaded: string, reload = vi.fn()) {
    const fetchVersion = vi.fn(async () => served);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => { root!.render(<NewVersionBar loaded={loaded} fetchVersion={fetchVersion} reload={reload} />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return { fetchVersion, reload };
  }

  it("shows when the site serves a newer bundle; RELOAD reloads only when pressed (never by itself)", async () => {
    const { reload, fetchVersion } = await draw({ version: "b2c3d4e" }, "a1b2c3d");
    expect(fetchVersion).toHaveBeenCalled();
    const bar = document.querySelector(".new-version-bar");
    expect(bar?.getAttribute("role")).toBe("status");
    expect(bar?.textContent).toContain(NEW_VERSION_LINE);
    expect(NEW_VERSION_LINE).toBe("A new version of The Commons is live.");
    expect(reload).not.toHaveBeenCalled();
    await act(async () => { [...bar!.querySelectorAll("button")].find((b) => b.textContent === "RELOAD")!.click(); });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("LATER hides it; the same version is not offered again in this tab", async () => {
    await draw({ version: "b2c3d4e" }, "a1b2c3d");
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>(".new-version-bar button")].find((b) => b.textContent === "LATER")!.click(); });
    expect(document.querySelector(".new-version-bar")).toBeNull();
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await new Promise((r) => setTimeout(r, 0)); });
    expect(document.querySelector(".new-version-bar")).toBeNull();
  });

  it("nothing when the served version is this one, or can't be read", async () => {
    await draw({ version: "a1b2c3d" }, "a1b2c3d");
    expect(document.querySelector(".new-version-bar")).toBeNull();
    act(() => root?.unmount());
    host?.remove();
    await draw(null, "a1b2c3d");
    expect(document.querySelector(".new-version-bar")).toBeNull();
  });

  it("checks again when the tab comes back into view", async () => {
    const { fetchVersion } = await draw({ version: "a1b2c3d" }, "a1b2c3d");
    const n = fetchVersion.mock.calls.length;
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await new Promise((r) => setTimeout(r, 0)); });
    expect(fetchVersion.mock.calls.length).toBe(n + 1);
  });
});
