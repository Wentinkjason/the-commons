// @vitest-environment jsdom
// SITE THEME (2026-12-10): a person's Corner colours on <html> for every page they open, only for them, with no flash of
// the default on the next load; the editor's contrast warning, FIX CONTRAST and RESET TO DEFAULT THEME.
// How to tell it works: `npm test -w apps/web`. What makes it stale: SiteThemeSync reading something other than GET
// /users/:me/corner, or the editor's words changing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import {
  fixSiteContrast, SITE_DEFAULT_COLORS, SITE_THEME_PRESETS, siteContrastIssues, starterCorner, type CornerView, type Me, type SiteColors,
} from "@commons/shared";
import { api } from "../api/client";
import { AuthContext } from "../auth";
import { SiteColorsEditor } from "../corner/CornerProfile";
import { SiteThemeSync } from "./SiteThemeSync";
import { bootSiteTheme, endSitePreview, previewSiteTheme, setSavedSiteTheme, SITE_THEME_KEY } from "./site-theme";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
beforeEach(() => { localStorage.clear(); document.documentElement.removeAttribute("style"); });
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});
const html = () => document.documentElement;
const token = (name: string) => html().style.getPropertyValue(name);
const pink = SITE_THEME_PRESETS.pink.colors, brown = SITE_THEME_PRESETS["warm-brown"].colors;
const me = (id: string) => ({ id, displayName: id, email: `${id}@x.test`, tours: {} }) as unknown as Me;
const corner = (siteColors: SiteColors | undefined, version = 2): CornerView => ({
  ...starterCorner("copper-foundry"), pins: [],
  editor: { version, layout: { ...starterCorner("copper-foundry"), ...(siteColors ? { design: { siteColors } } : {}) } },
});
async function mount(who: Me | undefined, page = <main className="forums-page"><h1>Forums</h1></main>) {
  const div = document.createElement("div");
  document.body.append(div);
  root = createRoot(div);
  const value = { me: who, ready: true } as unknown as Parameters<typeof AuthContext.Provider>[0]["value"];
  await act(async () => {
    root!.render(<MemoryRouter><AuthContext.Provider value={value}><SiteThemeSync />{page}</AuthContext.Provider></MemoryRouter>);
  });
  await act(async () => { await Promise.resolve(); });
}

describe("the site theme on every page", () => {
  it("paints my saved Corner colours on <html> on a non-Corner page (the forums), and caches them for the next load", async () => {
    const read = vi.spyOn(api, "getCorner").mockResolvedValue(corner(pink));
    await mount(me("u1"));
    expect(read).toHaveBeenCalledWith("u1");
    expect(document.querySelector(".forums-page")).not.toBeNull();
    expect(token("--navy")).toBe(pink.background);
    expect(token("--panel")).toBe(pink.surface);
    expect(token("--cream")).toBe(pink.text);
    expect(token("--accent")).toBe(pink.accent);
    expect(token("--line")).toBe(pink.border);
    expect(token("color-scheme")).toBe("light");
    expect(html().dataset.siteTheme).toBe("custom");
    expect(JSON.parse(localStorage.getItem(SITE_THEME_KEY)!)).toEqual({ userId: "u1", colors: pink });
  });

  it("with no colours picked, follows my Corner theme's palette; with none saved (version 0), the default", async () => {
    vi.spyOn(api, "getCorner").mockResolvedValueOnce(corner(undefined));
    await mount(me("u2"));
    expect(token("--navy")).toBe("#322219"); // Copper Foundry's base
    act(() => root?.unmount());
    vi.spyOn(api, "getCorner").mockResolvedValueOnce(corner(undefined, 0));
    await mount(me("u3"));
    expect(token("--navy")).toBe("");
  });

  it("boots from the cached copy before any render, then a different person signing in never sees it", async () => {
    localStorage.setItem(SITE_THEME_KEY, JSON.stringify({ userId: "u1", colors: brown }));
    expect(bootSiteTheme()).toBe("u1");
    expect(token("--navy")).toBe(brown.background); // before React: no flash of navy
    const read = vi.spyOn(api, "getCorner").mockReturnValue(new Promise(() => undefined)); // never answers
    await mount(me("someone-else"));
    expect(read).toHaveBeenCalledWith("someone-else");
    expect(token("--navy")).toBe("");
    expect(localStorage.getItem(SITE_THEME_KEY)).toBeNull();
  });

  it("signed out: the default, and nothing remembered", async () => {
    setSavedSiteTheme("u1", pink);
    expect(token("--navy")).toBe(pink.background);
    await mount(undefined);
    expect(token("--navy")).toBe("");
    expect(html().dataset.siteTheme).toBeUndefined();
    expect(localStorage.getItem(SITE_THEME_KEY)).toBeNull();
  });

  it("a preview paints the draft and ending it puts my saved colours back", () => {
    setSavedSiteTheme("u1", brown);
    previewSiteTheme(pink);
    expect(token("--navy")).toBe(pink.background);
    setSavedSiteTheme("u1", brown); // a save while previewing doesn't cut the preview short
    expect(token("--navy")).toBe(pink.background);
    endSitePreview();
    expect(token("--navy")).toBe(brown.background);
  });
});

describe("the editor's readability guard", () => {
  async function editor(value: SiteColors | undefined, onChange = vi.fn()) {
    const div = document.createElement("div");
    document.body.append(div);
    root = createRoot(div);
    await act(async () => { root!.render(<SiteColorsEditor value={value} template="workshop" accent="amber" onChange={onChange} />); });
    return onChange;
  }
  const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(name))!;

  it("names the unreadable pair, offers FIX CONTRAST that makes it readable, and always shows RESET TO DEFAULT THEME", async () => {
    const grey = { ...pink, text: "#f0dde4" };
    const onChange = await editor(grey);
    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toMatch(/Hard to read\. Text on the background is 1\.\d:1; it needs at least 4\.5:1/);
    act(() => button("FIX CONTRAST").click());
    const fixed = onChange.mock.calls[0][0] as SiteColors;
    expect(fixed).toEqual(fixSiteContrast(grey));
    expect(siteContrastIssues(fixed)).toEqual([]);
    act(() => button("RESET TO DEFAULT THEME").click());
    expect(onChange.mock.calls[1][0]).toEqual(SITE_DEFAULT_COLORS);
  });

  it("a readable look shows no warning; presets and any colour per role", async () => {
    const onChange = await editor(brown);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(button("RESET TO DEFAULT THEME")).toBeTruthy();
    for (const name of ["Match your Corner theme", "Classic blue", "Warm brown", "Pink", "Forest", "Midnight", "High contrast"]) {
      expect(button(name), name).toBeTruthy();
    }
    expect(button("Warm brown").getAttribute("aria-pressed")).toBe("true");
    act(() => button("Pink").click());
    expect(onChange.mock.calls[0][0]).toEqual(pink);
    act(() => button("Match your Corner theme").click());
    expect(onChange.mock.calls[1][0]).toBeUndefined();
    expect(document.querySelectorAll('input[type="color"]')).toHaveLength(5);
  });
});
