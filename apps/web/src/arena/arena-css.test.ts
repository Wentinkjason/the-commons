// What: review card #14's rulings 2 and 7 as Arena.css holds them (the 3D board's own tests are ArenaBoard3d.test.tsx).
// 2: the 3D board's hidden twin (.arena-sr) is Profiles.css's .sr-only clip, declaration for declaration, never
// display:none or visibility:hidden, so the keyboard and screen readers keep it. 7: the only thing Arena.css animates
// is the flat map's target ring, which exists only on my turn (HexMap draws targets from my legal options), and it is
// off under reduced motion and in the hidden twin.
// How to tell it works: `npm test -w apps/web`. (Node, not jsdom: the CSS is read from the files.)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const arena = readFileSync(new URL("./Arena.css", import.meta.url), "utf8");
const profiles = readFileSync(new URL("../components/Profiles.css", import.meta.url), "utf8");

/** A top-level rule's declarations (`sel { a; b }` at a line's start), sorted. */
function decls(css: string, sel: string): string[] {
  const at = css.split(/\r?\n/).find((line) => line.startsWith(`${sel} {`));
  const body = at?.slice(at.indexOf("{") + 1, at.lastIndexOf("}")) ?? "";
  return body.split(";").map((d) => d.trim()).filter(Boolean).sort();
}

describe("review card #14 in Arena.css", () => {
  it("2: the hidden twin is .sr-only's clip, declaration for declaration: never display:none or visibility:hidden", () => {
    const sr = decls(profiles, ".sr-only");
    expect(sr).toContain("clip: rect(0 0 0 0)");
    expect(decls(arena, ".arena-sr")).toEqual(sr);
    for (const line of arena.split(/\r?\n/).filter((l) => l.startsWith(".arena-sr"))) {
      expect(line, line).not.toMatch(/display:\s*none|visibility:\s*hidden/);
    }
  });
  it("7: the pulse is the target ring's alone, off under reduced motion and in the hidden twin", () => {
    const animated = [...arena.matchAll(/([^{}]+)\{[^}]*animation:\s*([^;}]+)/g)].filter((m) => m[2].trim() !== "none").map((m) => m[1].trim());
    // 2026-12-06 (phase 2): FLAT's hit flash, once, off under reduced motion (and never set in the twin: no prop there).
    // 2026-12-09 (the Necromancer): FLAT's raise, once: the red ring and the token fading in, off under reduced motion
    // (the board's REDUCE MOTION sets `.still` and no `.raising`; the browser's turns both off here).
    expect(animated).toEqual([".hexmap .token.target .token-ring", ".hexmap .token.flash", ".hexmap .raise-ring", ".hexmap .token.raising svg"]);
    expect(arena).toContain("@media (prefers-reduced-motion: reduce) { .hexmap .raise-ring { animation: none; } .hexmap .token.raising svg { animation: none; } }");
    expect(arena).toContain(".hexmap .raise-ring.still { animation: none; }");
    expect(arena).toContain("@media (prefers-reduced-motion: reduce) { .hexmap .token.flash { animation: none; } }");
    expect(arena).toMatch(/\.unit-card \{[^}]*pointer-events: none/);
    // Card #23 (5): the mode row sticks to the top of the pane (never half under the ARENA | STORY bar), opaque.
    expect(arena).toMatch(/\.arena-tools \{ position: sticky; top: 0; z-index: \d+; background: var\(--navy\)/);
    expect(arena).toContain("@media (prefers-reduced-motion: reduce) { .hexmap .token.target .token-ring { animation: none; } }");
    expect(arena).toContain(".arena-sr .hexmap .token.target .token-ring { animation: none; }");
  });
});

// 2026-12-23 (the pace, rounds 3 and 4): the acting bar is fixed to the window's bottom while a round plays (SKIP never
// moves under a finger, never under the sticky tools row), and the pane has room under its last control for it (a 390 x
// 560 window: END THE ARENA sat behind the bar at the pane's bottom and couldn't be pressed until the round ended).
describe("the pace's bar in Arena.css", () => {
  it("fixed at the window's bottom; the playing pane padded under it by more than the bar's height", () => {
    const bar = decls(arena, ".arena-acting");
    expect(bar).toContain("position: fixed");
    expect(bar.some((d) => d.startsWith("bottom:"))).toBe(true);
    const pad = decls(arena, '.arena-pane-body[data-round="playing"]').find((d) => d.startsWith("padding-bottom:"));
    expect(pad).toBeDefined();
    const px = Number(/([0-9]+)px/.exec(pad!)?.[1] ?? 0);
    expect(px).toBeGreaterThan(44 + 12 + 8); // SKIP's 44 px, the bar's padding and border, its 12 px off the bottom
  });
});
