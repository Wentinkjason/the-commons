// SITE THEME (2026-12-10, owner's complaint: "when I customize my corner ... all the pages should look the same to you").
// What: puts a signed-in person's site colours (shared/site-theme.ts, saved in their My Corner) on <html> as inline CSS
// custom properties, overriding styles.css :root, so every page that uses the tokens follows. Only in their own browser
// tab: nothing here touches what anyone else sees.
// Why on <html>: one place, no per-page work, and anything outside #root (dialogs, toasts, the splash) follows too.
// Before first paint: main.tsx calls bootSiteTheme() before React renders, from a copy kept in localStorage; the GET
// of their Corner then confirms or corrects it (SiteThemeSync.tsx). Signing out puts the default back and forgets the copy.
// How to tell it works: theme/site-theme.test.tsx; e2e/site-theme.mjs screenshots.
// What makes it stale: a new colour token in styles.css :root not mapped in shared siteThemeTokens.
import { checkSiteColors, SITE_DEFAULT_COLORS, siteThemeTokens, type SiteColors } from "@commons/shared";

export const SITE_THEME_KEY = "commons.siteTheme.v1";
const TOKEN_NAMES = Object.keys(siteThemeTokens(SITE_DEFAULT_COLORS));
const DEFAULT_META = SITE_DEFAULT_COLORS.background;

let saved: SiteColors | null = null;
let previewing = false;

function root(): HTMLElement | null { return typeof document === "undefined" ? null : document.documentElement; }

/** Paints these colours now (null: the site's default). */
function paint(colors: SiteColors | null) {
  const el = root();
  if (!el) return;
  for (const name of TOKEN_NAMES) el.style.removeProperty(name);
  if (colors) {
    for (const [name, value] of Object.entries(siteThemeTokens(colors))) el.style.setProperty(name, value);
    el.dataset.siteTheme = "custom";
  } else delete el.dataset.siteTheme;
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute("content", colors?.background ?? DEFAULT_META);
}

function readCache(): { userId: string; colors: SiteColors | null } | undefined {
  try {
    const raw = JSON.parse(localStorage.getItem(SITE_THEME_KEY) ?? "null") as { userId?: unknown; colors?: unknown } | null;
    if (!raw || typeof raw.userId !== "string") return;
    return { userId: raw.userId, colors: raw.colors === null ? null : checkSiteColors(raw.colors) };
  } catch { return; }
}

/** Before the first render: the last signed-in person's colours on this browser, if any. */
export function bootSiteTheme(): string | undefined {
  const cached = readCache();
  saved = cached?.colors ?? null;
  paint(saved);
  return cached?.userId;
}
export function cachedSiteThemeUser(): string | undefined { return readCache()?.userId; }

/** The person's saved colours (their Corner's), applied and remembered for the next load. null: the default. */
export function setSavedSiteTheme(userId: string, colors: SiteColors | null) {
  saved = colors;
  try { localStorage.setItem(SITE_THEME_KEY, JSON.stringify({ userId, colors })); } catch { /* private mode: no copy, still painted */ }
  if (!previewing) paint(saved);
}
/** Signed out (or someone else signed in): the default, and no copy left behind. */
export function clearSiteTheme() {
  saved = null;
  previewing = false;
  try { localStorage.removeItem(SITE_THEME_KEY); } catch { /* nothing to forget */ }
  paint(null);
}
/** The Corner editor's live preview of a draft (never cached); endSitePreview puts the saved colours back. */
export function previewSiteTheme(colors: SiteColors | null) { previewing = true; paint(colors); }
export function endSitePreview() { previewing = false; paint(saved); }
export function currentSiteTheme(): SiteColors | null { return saved; }
