// What: the site's palette and font for drawings (DESIGN-TOOLS-SPEC D1): Mermaid's themeVariables (its `base` theme,
// dark) and Vega-Lite's config (axes, legends, titles, the category colours). Read from styles.css's :root variables
// at draw time (the fallbacks are the same values), so a palette change there reaches the drawings.
// Why: the libraries' own themes are light; their dark text on the docs' navy panel was unreadable.
// How to tell it works: e2e/diagrams.mjs's screenshots (docs/mockups/diagrams-*.png), read by eye; theme.test.ts
// checks every colour handed to Mermaid is a hex colour (its colour library throws on anything else).
// What makes it stale: a new palette variable in styles.css (add it here), a diagram type whose own variables need
// setting (pie, gantt, git, quadrant, xychart... the base theme derives the rest from these).

export interface Palette {
  navy: string; navy2: string; panel: string; line: string; cream: string; dim: string;
  accent: string; green: string; pink: string; cyan: string; font: string;
}

const FALLBACK: Palette = {
  navy: "#14183a", navy2: "#1d2350", panel: "#232a5e", line: "#3b4489", cream: "#f3e9d2", dim: "#a9a6c4",
  accent: "#f2a541", green: "#7bd389", pink: "#ef6f8c", cyan: "#6cc7e0",
  font: 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
};

/** The palette from the page's :root (a variable that is missing or not a hex colour keeps its fallback). */
export function sitePalette(): Palette {
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return { ...FALLBACK };
  const css = getComputedStyle(document.documentElement);
  const out = { ...FALLBACK };
  for (const k of Object.keys(FALLBACK) as (keyof Palette)[]) {
    if (k === "font") continue;
    const v = css.getPropertyValue(`--${k}`).trim();
    if (/^#[0-9a-fA-F]{6}$/.test(v)) out[k] = v.toLowerCase();
  }
  const font = css.getPropertyValue("--font-body").trim();
  if (font && !/[<>{};]/.test(font)) out.font = font;
  return out;
}

/** Mermaid's `base` theme in the site's colours (dark). */
export function mermaidThemeVariables(p: Palette): Record<string, string | boolean> {
  return {
    darkMode: true,
    background: p.navy2,
    fontFamily: p.font,
    fontSize: "15px",
    primaryColor: p.panel,
    primaryTextColor: p.cream,
    primaryBorderColor: p.accent,
    secondaryColor: "#2b3474",
    secondaryTextColor: p.cream,
    secondaryBorderColor: p.cyan,
    tertiaryColor: p.navy,
    tertiaryTextColor: p.cream,
    tertiaryBorderColor: p.line,
    lineColor: p.dim,
    textColor: p.cream,
    mainBkg: p.panel,
    nodeBorder: p.accent,
    nodeTextColor: p.cream,
    clusterBkg: p.navy,
    clusterBorder: p.line,
    titleColor: p.cream,
    edgeLabelBackground: p.navy2,
    noteBkgColor: "#2b3474",
    noteTextColor: p.cream,
    noteBorderColor: p.cyan,
    actorBkg: p.panel,
    actorBorder: p.accent,
    actorTextColor: p.cream,
    actorLineColor: p.dim,
    signalColor: p.cream,
    signalTextColor: p.cream,
    labelBoxBkgColor: p.panel,
    labelBoxBorderColor: p.accent,
    labelTextColor: p.cream,
    loopTextColor: p.cream,
    activationBkgColor: "#2b3474",
    activationBorderColor: p.cyan,
    sequenceNumberColor: p.navy,
    sectionBkgColor: p.panel,
    altSectionBkgColor: p.navy,
    sectionBkgColor2: "#2b3474",
    taskBkgColor: p.cyan,
    taskTextColor: p.navy,
    taskTextLightColor: p.navy,
    taskTextOutsideColor: p.cream,
    taskTextDarkColor: p.navy,
    taskBorderColor: p.cyan,
    activeTaskBkgColor: p.accent,
    activeTaskBorderColor: p.accent,
    doneTaskBkgColor: p.green,
    doneTaskBorderColor: p.green,
    critBkgColor: p.pink,
    critBorderColor: p.pink,
    gridColor: p.line,
    todayLineColor: p.pink,
    pie1: p.accent, pie2: p.cyan, pie3: p.green, pie4: p.pink, pie5: "#b48ef0", pie6: p.cream,
    pie7: "#e0c36c", pie8: "#5a9be0", pie9: "#c97b5a", pie10: "#8fd4c1", pie11: p.dim, pie12: "#f0a0c0",
    pieTitleTextColor: p.cream,
    pieSectionTextColor: p.navy,
    pieLegendTextColor: p.cream,
    pieStrokeColor: p.navy2,
    pieOuterStrokeColor: p.line,
    git0: p.accent, git1: p.cyan, git2: p.green, git3: p.pink, git4: "#b48ef0", git5: "#e0c36c", git6: "#5a9be0", git7: p.cream,
    gitBranchLabel0: p.navy, gitBranchLabel1: p.navy, gitBranchLabel2: p.navy, gitBranchLabel3: p.navy,
    commitLabelColor: p.cream,
    commitLabelBackground: p.panel,
    quadrant1Fill: p.panel, quadrant2Fill: "#2b3474", quadrant3Fill: p.navy, quadrant4Fill: "#262d66",
    quadrantPointFill: p.accent,
    quadrantTitleFill: p.cream,
    quadrantXAxisTextFill: p.cream,
    quadrantYAxisTextFill: p.cream,
    quadrant1TextFill: p.cream, quadrant2TextFill: p.cream, quadrant3TextFill: p.cream, quadrant4TextFill: p.cream,
    quadrantInternalBorderStrokeFill: p.line,
    quadrantExternalBorderStrokeFill: p.line,
    cScale0: p.panel, cScale1: "#2b3474", cScale2: "#3a2f5e", cScale3: "#22405a", cScale4: "#3d3a2a", cScale5: "#2a4a3a",
    cScale6: "#4a2a3a", cScale7: "#2a3a4a", cScale8: "#33395e", cScale9: "#3b2f4a", cScale10: "#2f3f4f", cScale11: "#40364a",
    cScaleLabel0: p.cream, cScaleLabel1: p.cream, cScaleLabel2: p.cream, cScaleLabel3: p.cream, cScaleLabel4: p.cream,
    cScaleLabel5: p.cream, cScaleLabel6: p.cream, cScaleLabel7: p.cream, cScaleLabel8: p.cream, cScaleLabel9: p.cream,
    cScaleLabel10: p.cream, cScaleLabel11: p.cream,
  };
}

/** Vega-Lite's config in the site's colours: a transparent background (the panel shows), light text, the palette. */
export function vegaConfig(p: Palette): Record<string, unknown> {
  const label = { labelColor: p.dim, titleColor: p.cream, labelFont: p.font, titleFont: p.font, labelFontSize: 12, titleFontSize: 13 };
  return {
    background: null,
    font: p.font,
    padding: 8,
    view: { stroke: p.line, continuousWidth: 400, continuousHeight: 260 },
    title: { color: p.cream, subtitleColor: p.dim, font: p.font, fontSize: 15, fontWeight: 600 },
    axis: { ...label, domainColor: p.line, tickColor: p.line, gridColor: "#2c3470" },
    legend: { ...label },
    header: { ...label },
    mark: { color: p.accent },
    text: { color: p.cream },
    range: { category: [p.accent, p.cyan, p.green, p.pink, "#b48ef0", "#e0c36c", "#5a9be0", p.cream, "#c97b5a", "#8fd4c1"] },
  };
}
