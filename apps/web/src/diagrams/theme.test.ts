// What: the drawings' palette (diagrams/theme.ts, DESIGN-TOOLS-SPEC D1): it matches styles.css's :root (the fallbacks
// are the same values, so a page that can't read the variables still draws in the site's colours), every colour handed
// to Mermaid is a #rrggbb hex (its colour library throws on anything else), and light text sits on the dark panel.
// Why: the libraries' own themes are light; dark text on the docs' navy panel was unreadable.
// How to tell it works: `npm test -w apps/web`; the screenshots of e2e/diagrams.mjs, by eye.
// Stale when styles.css's palette changes (then the fallbacks follow it).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mermaidThemeVariables, sitePalette, vegaConfig, type Palette } from "./theme";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const root = /:root\s*\{([\s\S]*?)\}/.exec(css)![1];
const varOf = (k: string) => new RegExp(`--${k}:\\s*([^;]+);`).exec(root)?.[1].trim();

/** WCAG contrast of two #rrggbb colours. */
function contrast(a: string, b: string) {
  const lum = (h: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

describe("the drawings' palette", () => {
  const p = sitePalette(); // no document here: the fallbacks
  it("matches styles.css's :root", () => {
    for (const k of ["navy", "navy2", "panel", "line", "cream", "dim", "accent", "green", "pink", "cyan"] as (keyof Palette)[]) {
      expect(p[k], k).toBe(varOf(k));
    }
    expect(p.font).toBe(varOf("font-body"));
  });
  it("hands Mermaid only #rrggbb colours (and its font, size and dark switch)", () => {
    for (const [k, v] of Object.entries(mermaidThemeVariables(p))) {
      if (k === "darkMode") expect(v).toBe(true);
      else if (k === "fontFamily") expect(v).toBe(p.font);
      else if (k === "fontSize") expect(v).toBe("15px");
      else expect(v, k).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
  it("puts light text on the dark panel: diagram labels, chart titles and axis labels read at 4.5:1 or better", () => {
    const m = mermaidThemeVariables(p) as Record<string, string>;
    expect(contrast(m.primaryTextColor, m.primaryColor)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(m.textColor, m.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(m.taskTextColor, m.taskBkgColor)).toBeGreaterThanOrEqual(4.5);
    const v = vegaConfig(p) as { title: { color: string }; axis: { labelColor: string }; background: unknown };
    expect(v.background).toBeNull();
    expect(contrast(v.title.color, p.navy2)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(v.axis.labelColor, p.navy2)).toBeGreaterThanOrEqual(4.5);
  });
});
