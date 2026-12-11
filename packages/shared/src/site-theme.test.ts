import { describe, expect, it } from "vitest";
import { checkCornerLayout, CORNER_TEMPLATES, CORNER_ACCENTS, starterCorner } from "./corner.js";
import {
  checkSiteColors, contrastRatio, cornerTemplateSiteColors, fixSiteContrast, SITE_CONTRAST_MIN, SITE_DEFAULT_COLORS,
  SITE_THEME_PRESET_IDS, SITE_THEME_PRESETS, siteColorsOf, siteColorsReadable, siteContrastIssues, siteThemeTokens, siteTone,
} from "./site-theme.js";

describe("site theme", () => {
  it("Classic blue is exactly today's :root tokens", () => {
    expect(SITE_DEFAULT_COLORS).toEqual({ background: "#14183a", surface: "#232a5e", text: "#f3e9d2", accent: "#f2a541", border: "#3b4489" });
  });
  it("every named preset reads at WCAG AA (text on background and panels, accent on background)", () => {
    expect(SITE_THEME_PRESET_IDS).toEqual(["classic", "warm-brown", "pink", "forest", "midnight", "high-contrast"]);
    for (const id of SITE_THEME_PRESET_IDS) expect(siteContrastIssues(SITE_THEME_PRESETS[id].colors), id).toEqual([]);
  });
  it("maps the five colours onto every colour token of the site", () => {
    const t = siteThemeTokens(SITE_THEME_PRESETS["warm-brown"].colors);
    expect(t["--navy"]).toBe("#2a1d14");
    expect(t["--panel"]).toBe("#3d2b1f");
    expect(t["--cream"]).toBe("#f5e6d3");
    expect(t["--accent"]).toBe("#e0a458");
    expect(t["--line"]).toBe("#6b4a32");
    expect(t["color-scheme"]).toBe("dark");
    for (const k of ["--navy2", "--dim", "--green", "--pink", "--cyan", "--dialog-top", "--dialog-bottom"]) expect(t[k]).toMatch(/^#[0-9a-f]{6}$/);
    // Muted text stays readable on the page, the rails and the panels.
    for (const bg of [t["--navy"], t["--navy2"], t["--panel"]]) expect(contrastRatio(t["--dim"], bg)).toBeGreaterThanOrEqual(SITE_CONTRAST_MIN);
  });
  it("a light theme gets dark status colours and a light colour-scheme", () => {
    const t = siteThemeTokens(SITE_THEME_PRESETS.pink.colors);
    expect(siteTone(SITE_THEME_PRESETS.pink.colors.background)).toBe("light");
    expect(t["color-scheme"]).toBe("light");
    for (const k of ["--green", "--pink", "--cyan"]) expect(contrastRatio(t[k], t["--navy"])).toBeGreaterThanOrEqual(3);
  });
  it("every Corner theme and accent gives a readable site", () => {
    for (const template of CORNER_TEMPLATES) for (const accent of CORNER_ACCENTS) {
      const c = siteColorsOf({ template, accent }, 1)!;
      expect(siteColorsReadable(c), `${template}/${accent}`).toBe(true);
    }
  });
  it("no saved Corner (version 0) or Classic blue picked is the site's default (null)", () => {
    expect(siteColorsOf(starterCorner(), 0)).toBeNull();
    expect(siteColorsOf({ ...starterCorner(), design: { siteColors: SITE_DEFAULT_COLORS } }, 3)).toBeNull();
    expect(siteColorsOf({ ...starterCorner("copper-foundry") }, 2)).toEqual(cornerTemplateSiteColors("copper-foundry", "amber"));
  });
  it("picked colours win over the Corner theme", () => {
    const pink = SITE_THEME_PRESETS.pink.colors;
    expect(siteColorsOf({ ...starterCorner("forest-cabin"), design: { siteColors: pink } }, 1)).toEqual(pink);
  });
  it("the contrast guard names each failing pair, and the one-click fix makes it readable", () => {
    const bad = { background: "#202020", surface: "#303030", text: "#404040", accent: "#252525", border: "#555555" };
    const issues = siteContrastIssues(bad);
    expect(issues.map((i) => i.pair)).toEqual(["text-background", "text-surface", "accent-background"]);
    expect(issues[0].message).toMatch(/needs at least 4\.5:1/);
    const fixed = fixSiteContrast(bad);
    expect(siteContrastIssues(fixed)).toEqual([]);
    expect(fixed.background).toBe(bad.background); // the person's background is kept
  });
  it("fixes a pair where panels sit on the other side of the text", () => {
    const bad = { background: "#000000", surface: "#ffffff", text: "#777777", accent: "#ffd400", border: "#444444" };
    expect(siteColorsReadable(fixSiteContrast(bad))).toBe(true);
  });
  it("a stored unreadable look is shown readable, never as stored", () => {
    const bad = { background: "#ffffff", surface: "#ffffff", text: "#eeeeee", accent: "#ffff00", border: "#dddddd" };
    expect(siteColorsReadable(siteColorsOf({ ...starterCorner(), design: { siteColors: bad } }, 1)!)).toBe(true);
  });
  it("only five #rrggbb colours pass; a Corner layout carries them in design", () => {
    expect(checkSiteColors({ ...SITE_DEFAULT_COLORS, background: "#ABCDEF" })?.background).toBe("#abcdef");
    expect(checkSiteColors({ ...SITE_DEFAULT_COLORS, background: "red" })).toBeNull();
    expect(checkSiteColors({ ...SITE_DEFAULT_COLORS, background: "url(x)" })).toBeNull();
    expect(checkSiteColors({ ...SITE_DEFAULT_COLORS, extra: "#000000" })).toBeNull();
    const { border: _b, ...four } = SITE_DEFAULT_COLORS;
    expect(checkSiteColors(four)).toBeNull();
    const layout = checkCornerLayout({ ...starterCorner(), design: { siteColors: SITE_THEME_PRESETS.forest.colors } });
    expect(layout?.design?.siteColors).toEqual(SITE_THEME_PRESETS.forest.colors);
    expect(checkCornerLayout({ ...starterCorner(), design: { siteColors: { ...SITE_DEFAULT_COLORS, text: "white" } } })).toBeNull();
  });
});
