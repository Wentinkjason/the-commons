import { expect, it } from "vitest";
import {
  checkCornerAppearance, checkCornerLayout, CORNER_ACCENT_COLORS, CORNER_ACCENTS, CORNER_BACKGROUNDS, CORNER_BLOCKS,
  CORNER_DENSITIES, CORNER_FONTS, CORNER_LAYOUTS, CORNER_PATTERNS, CORNER_PRESETS, CORNER_RADII, CORNER_SHELF_STYLES,
  CORNER_SLOTS, CORNER_TEMPLATES, cornerSlot, starterCorner,
} from "./corner.js";

function channels(s: string) {
  return [1, 3, 5].map((i) => Number.parseInt(s.slice(i, i + 2), 16) / 255);
}
function luminance(rgb: number[]) {
  const linear = rgb.map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
}
function ratio(a: string, bg: number[]) {
  const x = luminance(channels(a)), y = luminance(bg);
  return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
}
it("all predefined Corner palettes and accent overrides keep normal text at WCAG AA contrast", () => {
  expect(CORNER_TEMPLATES).toHaveLength(15);
  for (const id of CORNER_TEMPLATES) {
    const { palette } = CORNER_PRESETS[id];
    const ink = channels(palette.ink), base = channels(palette.base), alt = channels(palette.alternate);
    // The sheen in every bundled pattern is the same 8% sRGB mix, and gradients stay on this base-alt segment.
    const shades = Array.from({ length: 11 }, (_, i) => base.map((v, h) => v * (10 - i) / 10 + alt[h] * i / 10));
    const grounds = [...shades, channels(palette.card), base.map((v, i) => v * .92 + ink[i] * .08)];
    for (const bg of grounds) for (const fg of [palette.ink, ...Object.values(CORNER_ACCENT_COLORS[palette.tone])]) {
      expect(ratio(fg, bg), `${id}: ${fg} on ${bg.join(",")}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(checkCornerLayout(starterCorner(id))?.template).toBe(id);
  }
});
it("only accepts a built-in value for each field and keeps old looks readable without a design", () => {
  const designOptions = {
    background: CORNER_BACKGROUNDS, pattern: CORNER_PATTERNS, shelfStyle: CORNER_SHELF_STYLES, radius: CORNER_RADII,
    density: CORNER_DENSITIES, headingFont: CORNER_FONTS, bodyFont: CORNER_FONTS, layout: CORNER_LAYOUTS,
  };
  const original = starterCorner();
  expect(checkCornerLayout(original)).toEqual(original);
  for (const [field, values] of Object.entries(designOptions)) {
    for (const value of values) expect(checkCornerLayout({ ...original, design: { [field]: value } })?.design).toEqual({ [field]: value });
    expect(checkCornerLayout({ ...original, design: { [field]: "not built in" } })).toBeNull();
  }
  for (const accent of CORNER_ACCENTS) expect(checkCornerLayout({ ...original, accent })?.accent).toBe(accent);
  for (const slot of CORNER_SLOTS) for (const block of CORNER_BLOCKS) {
    const design = { placement: { [block]: slot } };
    expect(cornerSlot(checkCornerLayout({ ...original, design })?.design, block)).toBe(slot);
  }
  const { pins: _pins, ...appearance } = original;
  expect(checkCornerAppearance({ ...appearance, design: { layout: "sidebar-left" } })?.design).toEqual({ layout: "sidebar-left" });
  expect(checkCornerAppearance({ ...original, design: { layout: "sidebar-left" } })).toBeNull();
  expect(checkCornerLayout({ ...original, design: { placement: { identity: "hidden" } } })).toBeNull();
  expect(checkCornerLayout({ ...original, design: { placement: JSON.parse('{"__proto__":"main"}') } })).toBeNull();
});
