import { describe, expect, it } from "vitest";
import { PALETTE, SAMPLE_SPRITES, UNLOCKS, spriteToSvg, validateSprite, blankRows } from "../src/index.js";

const good = () => [...SAMPLE_SPRITES.ren];

function errorsOf(input: unknown, opts?: Parameters<typeof validateSprite>[1]): string[] {
  const r = validateSprite(input, opts);
  if (r.ok) throw new Error("expected validation to fail");
  return r.errors;
}

describe("validateSprite", () => {
  it.each(Object.keys(SAMPLE_SPRITES))("mockup sprite %s passes", (name) => {
    const r = validateSprite({ rows: SAMPLE_SPRITES[name as keyof typeof SAMPLE_SPRITES] });
    expect(r).toEqual({ ok: true, sprite: { rows: SAMPLE_SPRITES[name as keyof typeof SAMPLE_SPRITES] } });
  });

  it("accepts a bare array of rows and a sprite with frames", () => {
    expect(validateSprite(good()).ok).toBe(true);
    const r = validateSprite({ rows: good(), frames: [good(), good(), good()] });
    expect(r.ok).toBe(true);
  });

  it("keeps the mockup letters k h s g w b r y c m e in the palette", () => {
    for (const k of "khsgwbrycme") expect(PALETTE[k]).toBeDefined();
  });

  it("returns a clean copy", () => {
    const rows = good();
    const r = validateSprite({ rows });
    if (!r.ok) throw new Error("should pass");
    rows[0] = "x";
    expect(r.sprite.rows[0]).toBe(SAMPLE_SPRITES.ren[0]);
  });

  it("rejects 15 rows", () => {
    expect(errorsOf({ rows: good().slice(0, 15) })).toEqual(["rows: expected 16 rows, got 15"]);
  });

  it("rejects a 17-char row", () => {
    const rows = good();
    rows[4] = rows[4] + ".";
    expect(errorsOf({ rows })).toEqual(["rows row 5: expected 16 chars, got 17"]);
  });

  it("rejects an unknown char", () => {
    const rows = good();
    rows[2] = "..hhhhhZhhhhh...";
    expect(errorsOf({ rows })[0]).toMatch(/row 3 col 8: unknown color "Z"/);
  });

  it("rejects markup smuggled in a row", () => {
    const rows = good();
    rows[0] = "<script>alert(1)";
    expect(rows[0]).toHaveLength(16);
    expect(errorsOf({ rows })[0]).toMatch(/unknown color "<"/);
  });

  it("rejects 5 frames", () => {
    const errs = errorsOf({ rows: good(), frames: [good(), good(), good(), good()] });
    expect(errs[0]).toMatch(/at most 4 frames in total.*got 5/);
  });

  it.each([
    ["null", null],
    ["number", 42],
    ["string", "....hhhh"],
    ["undefined", undefined],
  ])("rejects non-object input (%s)", (_n, input) => {
    expect(errorsOf(input)[0]).toMatch(/sprite must be an object/);
  });

  it("rejects non-string rows", () => {
    const rows: unknown[] = good();
    rows[3] = 1234567890123456;
    expect(errorsOf({ rows })).toEqual(["rows row 4: must be a string, got number"]);
  });

  it("rejects missing rows, non-array rows, bad frames and extra fields", () => {
    expect(errorsOf({})).toContain('missing "rows"');
    expect(errorsOf({ rows: "abc" })[0]).toMatch(/must be an array/);
    expect(errorsOf({ rows: good(), frames: "x" })[0]).toMatch(/frames: must be an array/);
    expect(errorsOf({ rows: good(), frames: [good().slice(1)] })[0]).toMatch(/frame 1: expected 16 rows, got 15/);
    expect(errorsOf({ rows: good(), onload: "x" })[0]).toMatch(/unknown field "onload"/);
  });

  it("caps the error list on hostile input", () => {
    const rows = Array.from({ length: 16 }, () => "ZZZZZZZZZZZZZZZZ");
    const frames = [rows, rows, rows];
    expect(errorsOf({ rows, frames }).length).toBeLessThanOrEqual(20);
  });

  it("enforces unlocks when given", () => {
    const rows = blankRows();
    rows[0] = "p" + rows[0].slice(1);
    expect(validateSprite({ rows }).ok).toBe(true);
    expect(errorsOf({ rows }, { unlocked: [] })[0]).toMatch(/color 'p' \(plum\) is locked/);
    expect(validateSprite({ rows }, { unlocked: ["palette_plus"] }).ok).toBe(true);
    expect(errorsOf({ rows: good(), frames: [good()] }, { unlocked: [] })[0]).toMatch(/animation frames are locked/);
    expect(validateSprite({ rows: good(), frames: [good()] }, { unlocked: ["idle_anim"] }).ok).toBe(true);
    expect(errorsOf({ rows: good(), frames: [good(), good()] }, { unlocked: ["idle_anim"] })[0]).toMatch(/talking frames are locked/);
  });
});

describe("spriteToSvg", () => {
  const svg = spriteToSvg({ rows: SAMPLE_SPRITES.ren });

  it("has a 16x16 viewBox and crisp edges", () => {
    expect(svg).toMatch(/^<svg [^>]*viewBox="0 0 16 16"/);
    expect(svg).toContain('shape-rendering="crispEdges"');
    expect(svg.endsWith("</svg>")).toBe(true);
  });

  it("contains no script", () => {
    expect(svg.toLowerCase()).not.toContain("<script");
    // Even an unvalidated hostile sprite cannot inject markup: unknown chars are skipped.
    const evil = spriteToSvg({ rows: ['"><script>x</script>', ...blankRows().slice(1)] }, 0, { title: "</title><script>x</script>" });
    expect(evil.toLowerCase()).not.toContain("<script");
  });

  it("only uses palette colors and merges runs", () => {
    const fills = [...svg.matchAll(/fill="([^"]+)"/g)].map((m) => m[1]);
    const hexes = new Set(Object.values(PALETTE).map((c) => c.hex));
    for (const f of fills) expect(hexes.has(f)).toBe(true);
    // the last row "......kkk......." is one 3-wide rect
    expect(svg).toContain('<rect x="6" y="15" width="3" height="1" fill="#14183a"/>');
  });

  it("renders the chosen frame and falls back to rows", () => {
    const alt = blankRows();
    alt[0] = "r" + alt[0].slice(1);
    const s = { rows: blankRows(), frames: [alt] };
    expect(spriteToSvg(s, 1)).toContain('<rect x="0" y="0" width="1" height="1" fill="#ef6f8c"/>');
    expect(spriteToSvg(s, 0)).not.toContain("<rect");
    expect(spriteToSvg(s, 3)).not.toContain("<rect");
  });

  it("border grows the viewBox, hat draws over", () => {
    expect(spriteToSvg({ rows: blankRows() }, 0, { border: true })).toContain('viewBox="-1 -1 18 18"');
    expect(spriteToSvg({ rows: blankRows() }, 0, { hat: "hat_crown" })).toContain("<rect");
  });
});

describe("UNLOCKS", () => {
  it("each unlock has an id, label and a known achievement", () => {
    const ach = new Set(["first_message", "card_shipped", "game_won", "week_streak"]);
    const ids = new Set<string>();
    for (const u of UNLOCKS) {
      expect(u.id && u.label).toBeTruthy();
      expect(ach.has(u.achievement)).toBe(true);
      expect(ids.has(u.id)).toBe(false);
      ids.add(u.id);
    }
    expect(new Set(UNLOCKS.map((u) => u.kind))).toEqual(new Set(["colors", "hat", "border", "idle", "talk"]));
  });

  it("every locked palette color points at a real unlock", () => {
    for (const c of Object.values(PALETTE)) if (c.unlock) expect(UNLOCKS.some((u) => u.id === c.unlock)).toBe(true);
  });
});
