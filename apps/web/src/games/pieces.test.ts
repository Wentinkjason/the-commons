// What: SPACES-SPEC G2's piece set as data (games/pieces.ts), since 2026-12-05 Lamplight: every flat sprite is 16 x 16
// in the set's letters, every letter used has a colour on both sides and the flat board draws every letter
// (PieceSprite's order), the twelve sprites tell apart (each kind's silhouette differs from every other's by 16 pixels
// and more, its lights are its own, White and Black far apart, the outline clear of both squares), the SVG paths
// cover exactly the drawn pixels, and the 3D models are well formed (16 wide, symmetric where spun, carved views the
// right size, heights in Staunton order); the other candidates' models pass the same checks.
// Why: the owner picked the set from pictures; a typo in a map must fail here, not on the board.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a new set (it is checked by the same loops).
import { describe, expect, it } from "vitest";
import { BOARD_COLOURS, LAMPLIGHT_SET, MODEL_TONES, PIECE_KINDS, PIECE_SET, PIECE_SETS, TONES, spritePaths, type PieceModel, type SolidSet } from "./pieces";
import { CANDIDATES } from "./pieces-candidates";
import { SPRITE_ORDER } from "./PieceSprite";
import { modelHeight } from "./voxels";

const SOLID_SETS: readonly SolidSet[] = [LAMPLIGHT_SET, ...CANDIDATES.filter((c) => c.id !== "C")];
const spunRows = (m: PieceModel) => m.rows.filter((_, r) => !m.carve || r < m.carve.from || r > m.carve.to);
/** Relative luminance of a #rrggbb colour (WCAG). */
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe("the piece set", () => {
  it("is Lamplight, the one registered, and the boards' default", () => {
    expect(PIECE_SET).toBe(LAMPLIGHT_SET);
    expect(PIECE_SETS).toEqual({ lamplight: LAMPLIGHT_SET });
    expect(LAMPLIGHT_SET.name).toBe("Lamplight");
    expect(LAMPLIGHT_SET.knightAngle).toBe(50);
    expect(BOARD_COLOURS.light).toBe("#c9a27e");
    expect(BOARD_COLOURS.dark).toBe("#8a6d55");
  });

  it("every sprite is 16 rows of 16 letters from the set's tones and ., the shadow on the last row", () => {
    for (const set of Object.values(PIECE_SETS)) {
      for (const k of PIECE_KINDS) {
        const rows = set.sprites[k];
        expect(rows, `${set.id} ${k}`).toHaveLength(16);
        for (const r of rows) expect(r, `${set.id} ${k}`).toMatch(/^[obhstagkd.]{16}$/);
        expect(rows[15], `${set.id} ${k}`).toMatch(/^[.d]+$/);
      }
    }
  });

  it("every letter used has a colour for White and Black, and the flat board draws every letter", () => {
    expect([...SPRITE_ORDER].sort()).toEqual([...TONES].sort());
    for (const set of Object.values(PIECE_SETS)) {
      const used = new Set(PIECE_KINDS.flatMap((k) => set.sprites[k].join("").replace(/\./g, "").split("")));
      for (const t of used) {
        expect(set.flat.white[t as "o"], `${set.id} white ${t}`).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
        expect(set.flat.black[t as "o"], `${set.id} black ${t}`).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
      }
    }
  });

  it("the twelve sprites tell apart: silhouettes 16 pixels apart and more, each kind's lights its own, the sides far apart", () => {
    const set = PIECE_SET;
    const mask = (k: string) => set.sprites[k as "K"].slice(0, 15).join("").split("").map((c) => c !== "." && c !== "d");
    for (const a of PIECE_KINDS) {
      for (const b of PIECE_KINDS) {
        if (a >= b) continue;
        const ma = mask(a);
        const mb = mask(b);
        expect(ma.filter((v, i) => v !== mb[i]).length, `${a} v ${b}`).toBeGreaterThanOrEqual(16); // the closest, B v K: 18
      }
    }
    // The lamplight is the king's cross, the bishop's slit and the rook's window; amber the queen's orb and the eye.
    const has = (k: string, t: string) => set.sprites[k as "K"].join("").includes(t);
    expect(PIECE_KINDS.filter((k) => has(k, "g"))).toEqual(["K", "R", "B"]);
    expect(PIECE_KINDS.filter((k) => has(k, "a"))).toEqual(["Q", "N"]);
    expect(set.sprites.K.slice(0, 4).join("")).toMatch(/g/); // the cross is on top
    // White and Black: bodies far apart; the outline stands out on both colours of square.
    expect(contrast(set.flat.white.b, set.flat.black.b)).toBeGreaterThan(4);
    for (const side of ["white", "black"] as const) {
      for (const sq of [BOARD_COLOURS.light, BOARD_COLOURS.dark]) {
        expect(contrast(set.flat[side].o, sq), `${side} outline on ${sq}`).toBeGreaterThan(3);
      }
    }
  });

  it("spritePaths draws one 1 x 1 cell per pixel, grouped by letter, and nothing for '.'", () => {
    const paths = spritePaths(["o.", ".a"]);
    expect(paths).toEqual({ o: "M0 0h1v1h-1z", a: "M1 1h1v1h-1z" });
    const king = spritePaths(PIECE_SET.sprites.K);
    const cells = Object.values(king).join("").match(/M/g)?.length;
    expect(cells).toBe(PIECE_SET.sprites.K.join("").replace(/\./g, "").length);
  });
});

describe("the 3D models (the set's, and the other candidates')", () => {
  it("are rows of 16 letters from b t a k w g and ., with no empty top or bottom row", () => {
    for (const set of SOLID_SETS) {
      for (const k of PIECE_KINDS) {
        const m = set.models[k];
        expect(m.rows.length, `${set.id} ${k}`).toBeGreaterThanOrEqual(8);
        for (const r of m.rows) expect(r, `${set.id} ${k}`).toMatch(/^[btakwg.]{16}$/);
        expect(m.rows[0], `${set.id} ${k} top`).toMatch(/[^.]/);
        expect(m.rows[m.rows.length - 1], `${set.id} ${k} base`).toMatch(/[^.]/);
      }
    }
  });

  it("spin symmetric rows (only carved rows may lean)", () => {
    for (const set of SOLID_SETS) {
      for (const k of PIECE_KINDS) {
        for (const r of spunRows(set.models[k])) expect(r, `${set.id} ${k}`).toBe([...r].reverse().join(""));
      }
    }
  });

  it("carve with one front row per carved row, 16 wide, and a 16 x 16 top view when given; the knight always carved", () => {
    for (const set of SOLID_SETS) {
      for (const k of PIECE_KINDS) {
        const c = set.models[k].carve;
        if (!c) continue;
        expect(c.from).toBeGreaterThanOrEqual(0);
        expect(c.to).toBeLessThan(set.models[k].rows.length);
        expect(c.front, `${set.id} ${k}`).toHaveLength(c.to - c.from + 1);
        for (const r of c.front) expect(r).toMatch(/^[bt.]{16}$/);
        if (c.top) {
          expect(c.top).toHaveLength(16);
          for (const r of c.top) expect(r).toMatch(/^[b.]{16}$/);
        }
      }
      // A head with depth, not a cut-out of one thickness: the front view changes width.
      expect(new Set(set.models.N.carve!.front.map((r) => r.replace(/\./g, "").length)).size, set.id).toBeGreaterThan(1);
    }
  });

  it("colour every letter on both sides, White's body unlike Black's", () => {
    for (const set of SOLID_SETS) {
      for (const side of ["white", "black"] as const) {
        for (const t of MODEL_TONES) {
          const c = set.palette[side][t];
          expect(Number.isInteger(c) && c >= 0 && c <= 0xffffff, `${set.id} ${side} ${t}`).toBe(true);
        }
      }
      expect(set.palette.white.b).not.toBe(set.palette.black.b);
    }
  });

  it("stand in Staunton order: the king tallest, the queen over the rook and the knight, the pawn shortest", () => {
    for (const set of SOLID_SETS) {
      const h = Object.fromEntries(PIECE_KINDS.map((k) => [k, modelHeight(set.models[k])]));
      for (const k of PIECE_KINDS) {
        if (k !== "K") expect(h.K, `${set.id} K over ${k}`).toBeGreaterThan(h[k]);
        if (k !== "P") expect(h.P, `${set.id} P under ${k}`).toBeLessThan(h[k]);
      }
      expect(h.Q).toBeGreaterThan(h.R);
      expect(h.Q).toBeGreaterThan(h.N);
    }
  });
});
