// SITE THEME (2026-12-10, owner's complaint 11:01: "all the pages should look the same to you ... whatever color you want").
// What: a person's My Corner look becomes THEIR whole site, for their own view only. Five colours (background, panels,
// text, accent, borders) map onto the site's design tokens (apps/web/src/styles.css :root), so every page that uses the
// tokens follows without per-page work. Colours are either picked (`design.siteColors`, a preset or any hex) or follow the
// Corner's built-in theme palette when none were picked.
// Why: the Corner's options used to style only the Corner box on the profile page.
// How to tell it works: site-theme.test.ts (mapping, contrast guard), web theme/site-theme.test.tsx (applied on a non-Corner page).
// What makes it stale: a new :root colour token in styles.css that isn't mapped in siteThemeTokens.
import { CORNER_ACCENT_COLORS, CORNER_PRESETS, type CornerAccent, type CornerTemplate } from "./corner.js";

export const SITE_COLOR_KEYS = ["background", "surface", "text", "accent", "border"] as const;
export type SiteColorKey = (typeof SITE_COLOR_KEYS)[number];
export type SiteColors = Record<SiteColorKey, string>;
export const SITE_COLOR_LABEL: Record<SiteColorKey, string> = {
  background: "Background", surface: "Panels", text: "Text", accent: "Accent & buttons", border: "Borders",
};

export const SITE_THEME_PRESET_IDS = ["classic", "warm-brown", "pink", "forest", "midnight", "high-contrast"] as const;
export type SiteThemePresetId = (typeof SITE_THEME_PRESET_IDS)[number];
/** Classic blue is today's site, exactly the :root values in styles.css. */
export const SITE_THEME_PRESETS: Readonly<Record<SiteThemePresetId, { name: string; colors: SiteColors }>> = {
  classic: { name: "Classic blue", colors: { background: "#14183a", surface: "#232a5e", text: "#f3e9d2", accent: "#f2a541", border: "#3b4489" } },
  "warm-brown": { name: "Warm brown", colors: { background: "#2a1d14", surface: "#3d2b1f", text: "#f5e6d3", accent: "#e0a458", border: "#6b4a32" } },
  pink: { name: "Pink", colors: { background: "#ffe4ee", surface: "#fff5f9", text: "#3a1426", accent: "#ad1457", border: "#e59ab8" } },
  forest: { name: "Forest", colors: { background: "#14241a", surface: "#1f3527", text: "#e8f3e4", accent: "#9ccc65", border: "#3f6b4c" } },
  midnight: { name: "Midnight", colors: { background: "#0b0d17", surface: "#171a2b", text: "#e6e8f5", accent: "#8ab4ff", border: "#2e3350" } },
  "high-contrast": { name: "High contrast", colors: { background: "#000000", surface: "#111111", text: "#ffffff", accent: "#ffd400", border: "#ffffff" } },
};
export const SITE_DEFAULT_COLORS: SiteColors = SITE_THEME_PRESETS.classic.colors;

/** WCAG AA: 4.5:1 for body text. Accent is link text and button fill, so it gets the same bar against the background. */
export const SITE_CONTRAST_MIN = 4.5;

const HEX = /^#[0-9a-f]{6}$/i;
export function checkSiteColors(input: unknown): SiteColors | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const x = input as Record<string, unknown>;
  if (!Object.keys(x).every((k) => (SITE_COLOR_KEYS as readonly string[]).includes(k))) return null;
  const out = {} as SiteColors;
  for (const k of SITE_COLOR_KEYS) {
    const v = x[k];
    if (typeof v !== "string" || !HEX.test(v)) return null;
    out[k] = v.toLowerCase();
  }
  return out;
}

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const hexOf = ([r, g, b]: Rgb) => "#" + [r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
/** `t` of the way from a to b. */
export function mixHex(a: string, b: string, t: number): string {
  const x = rgb(a), y = rgb(b);
  return hexOf([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * t) as Rgb);
}
function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (hi + 0.05) / (lo + 0.05);
}
/** Light when black text reads better on it than white. */
export function siteTone(background: string): "light" | "dark" {
  return contrastRatio(background, "#000000") > contrastRatio(background, "#ffffff") ? "light" : "dark";
}

export interface SiteContrastIssue { pair: "text-background" | "text-surface" | "accent-background"; ratio: number; message: string }
export function siteContrastIssues(c: SiteColors): SiteContrastIssue[] {
  const out: SiteContrastIssue[] = [];
  const say = (pair: SiteContrastIssue["pair"], a: string, b: string, what: string) => {
    const ratio = contrastRatio(a, b);
    if (ratio < SITE_CONTRAST_MIN) {
      out.push({ pair, ratio, message: `${what} is ${ratio.toFixed(1)}:1; it needs at least ${SITE_CONTRAST_MIN}:1 to be readable.` });
    }
  };
  say("text-background", c.text, c.background, "Text on the background");
  say("text-surface", c.text, c.surface, "Text on panels");
  say("accent-background", c.accent, c.background, "The accent (links and buttons) on the background");
  return out;
}

/** Moves `fg` toward black or white (whichever suits `bgs[0]`) until it reaches `min` against every background. */
function pushApart(fg: string, bgs: string[], min: number): string {
  const pole = siteTone(bgs[0]) === "light" ? "#000000" : "#ffffff";
  for (let t = 0; t <= 1.0001; t += 0.05) {
    const c = mixHex(fg, pole, Math.min(1, t));
    if (bgs.every((bg) => contrastRatio(c, bg) >= min)) return c;
  }
  return pole;
}
/** The one-click fix: the nearest readable version of these colours (text, then panels, then accent). */
export function fixSiteContrast(input: SiteColors): SiteColors {
  const c = { ...input };
  if (contrastRatio(c.text, c.background) < SITE_CONTRAST_MIN || contrastRatio(c.text, c.surface) < SITE_CONTRAST_MIN) {
    c.text = pushApart(c.text, [c.background, c.surface], SITE_CONTRAST_MIN);
  }
  // Panels on the other side of the text from the background: bring the panels toward the background.
  for (let t = 0.1; contrastRatio(c.text, c.surface) < SITE_CONTRAST_MIN && t <= 1.0001; t += 0.1) {
    c.surface = mixHex(input.surface, c.background, Math.min(1, t));
  }
  if (contrastRatio(c.accent, c.background) < SITE_CONTRAST_MIN) c.accent = pushApart(c.accent, [c.background], SITE_CONTRAST_MIN);
  return c;
}
export const siteColorsReadable = (c: SiteColors) => siteContrastIssues(c).length === 0;

/** The colours a Corner theme gives the site when no site colours were picked. */
export function cornerTemplateSiteColors(template: CornerTemplate, accent: CornerAccent): SiteColors {
  const p = CORNER_PRESETS[template].palette;
  return { background: p.base, surface: p.alternate, text: p.ink, accent: CORNER_ACCENT_COLORS[p.tone][accent], border: p.border };
}
/**
 * A person's site colours from their saved Corner. `null`: the site's default (no Corner saved yet, version 0, or
 * Classic blue picked). Always readable: a stored look that somehow fails AA is shown through fixSiteContrast.
 */
export function siteColorsOf(layout: { template: CornerTemplate; accent: CornerAccent; design?: { siteColors?: SiteColors } } | undefined,
  version: number): SiteColors | null {
  if (!layout || version <= 0) return null;
  const picked = layout.design?.siteColors ? checkSiteColors(layout.design.siteColors) : null;
  const colors = picked ?? cornerTemplateSiteColors(layout.template, layout.accent);
  const safe = siteColorsReadable(colors) ? colors : fixSiteContrast(colors);
  return sameSiteColors(safe, SITE_DEFAULT_COLORS) ? null : safe;
}
export const sameSiteColors = (a: SiteColors, b: SiteColors) => SITE_COLOR_KEYS.every((k) => a[k].toLowerCase() === b[k].toLowerCase());

const STATUS: Record<"light" | "dark", { green: string; pink: string; cyan: string }> = {
  dark: { green: "#7bd389", pink: "#ef6f8c", cyan: "#6cc7e0" },
  light: { green: "#1d7a35", pink: "#b3264a", cyan: "#0b6a85" },
};
/** Some text on dim must still be read: the darkest (or lightest) mix of text into the background that keeps AA on every surface. */
function dimOf(c: SiteColors, rails: string): string {
  for (let t = 0.4; t > 0; t -= 0.05) {
    const d = mixHex(c.text, c.background, t);
    if ([c.background, c.surface, rails].every((bg) => contrastRatio(d, bg) >= SITE_CONTRAST_MIN)) return d;
  }
  return c.text;
}
/**
 * The site's CSS custom properties (styles.css :root) for these colours. Every colour token is set, so nothing stays
 * the default navy behind a picked theme.
 */
export function siteThemeTokens(c: SiteColors): Record<string, string> {
  const tone = siteTone(c.background);
  const rails = mixHex(c.background, c.surface, 0.5);
  const status = STATUS[tone];
  const readable = (x: string) => contrastRatio(x, c.background) >= 3 ? x : pushApart(x, [c.background], 3);
  return {
    "--navy": c.background,
    "--navy2": rails,
    "--panel": c.surface,
    "--line": c.border,
    "--cream": c.text,
    "--dim": dimOf(c, rails),
    "--accent": c.accent,
    "--green": readable(status.green),
    "--pink": readable(status.pink),
    "--cyan": readable(status.cyan),
    "--dialog-top": mixHex(c.surface, c.text, 0.06),
    "--dialog-bottom": rails,
    "color-scheme": tone,
  };
}
