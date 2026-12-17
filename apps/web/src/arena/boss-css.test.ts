// What: the arena boss's styles (arena/Boss.css) hold the board's rules: everything that moves is off under reduced
// motion (the browser's setting, and the board's own REDUCE MOTION's `.still`), nothing moves in the 3D board's hidden
// twin, the layers and the mark card never take a tap, and the bar's controls are 44 px.
// How to tell it works: `npx vitest run src/arena/boss-css.test.ts` (from apps/web; node: the CSS is read from the file).
// What makes it stale: a new animation in Boss.css (add it to the lists below, with its reduced-motion rule).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./Boss.css", import.meta.url), "utf8");

describe("Boss.css", () => {
  it("everything it animates is off under reduced motion", () => {
    const animated = [...css.matchAll(/([^{}]+)\{[^}]*animation:\s*([^;}]+)/g)].filter((m) => !/none/.test(m[2])).map((m) => m[1].trim().split("\n").pop()!.trim());
    expect(animated.length).toBeGreaterThan(0);
    const reduce = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
    // The FLAT effects (the alarm, the daze, a landing, a shock) and the stage (its dim, its banner; its flash hidden).
    for (const sel of [".hexmap .boss-alarm", ".hexmap .dazed-spin", ".hexmap .boss-shock", ".stage-dim", ".stage-banner"]) expect(reduce, sel).toContain(sel);
    expect(reduce).toContain(".hexmap .boss-land *");
    expect(reduce).toMatch(/\.stage-flash \{ display: none; \}/);
    // The board's own switch (BossLayer sets .still) does the same.
    expect(css).toContain(".hexmap .boss-over.still .boss-alarm, .hexmap .boss-over.still .dazed-spin { animation: none; }");
    expect(css).toContain(".boss-stage.still .stage-dim, .boss-stage.still .stage-banner { animation: none; }");
    expect(css).toContain(".arena-sr .boss-alarm, .arena-sr .dazed-spin { animation: none; }");
  });
  it("its layers, its stage and the mark card take no taps; the bar's rows are 44 px", () => {
    expect(css).toContain(".hexmap .boss-under, .hexmap .boss-over { pointer-events: none; }");
    expect(css).toMatch(/\.boss-stage \{[^}]*pointer-events: none/);
    expect(css).toMatch(/\.mark-card \{[^}]*pointer-events: none/);
    expect(css).toMatch(/\.boss-marks summary \{ min-height: 44px/);
    expect(css).toMatch(/\.boss-switch \.btn \{ min-height: 44px; \}/);
  });
});
