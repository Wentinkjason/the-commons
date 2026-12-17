// What: arena3d-boss.ts, a boss's 3D figure from its 32x32 look: about 1.6 times a regular's height (a Knight's, an
// Ogre's), inside the board's triangle budget, its tap boxes and depth scaled with it, its look changing the figure,
// and a regular's figure exactly as before.
// Why: arena3d.ts places, picks and lays down a boss with the regulars' arithmetic; that only holds if the figure
// arrives scaled, and the budget (docs/HEX-ARENA-SPEC.md: a regular 680 to 1,372 triangles, a frame about 22,500 with
// eleven figures) only holds if the boss's mesh is measured.
// How to tell it works: `npx vitest run src/arena/arena3d-boss.test.ts` in apps/web.
// What makes it stale: BOSS_CUBE or BOSS_DEPTH changing (the numbers here move with them), a new boss or look.
import { describe, expect, it } from "vitest";
import { ARENA_BOSSES, ARENA_SPRITES, BOSS_LOOKS } from "@commons/shared";
import { mergedMesh } from "../games/voxels";
import { letterColour, spriteFigure } from "./arena3d-math";
import { BOSS_CUBE, figureMesh } from "./arena3d-boss";

const LIFT = 1.22;

describe("a boss's 3D figure", () => {
  const knight = figureMesh("knight", undefined, LIFT);
  const ogre = figureMesh("ogre", undefined, LIFT);

  it("a regular's figure is its sprite's, as before", () => {
    const fig = spriteFigure(ARENA_SPRITES.ogre);
    expect(ogre.fig).toEqual(fig);
    expect(ogre.merged.triangles).toBe(mergedMesh(fig.cubes, (c) => letterColour(c.ch, c.shade * LIFT)).triangles);
  });

  it("stands about 1.6 times a regular (1.45 to 1.85 a Knight and an Ogre), inside the board's budget", () => {
    const rows: string[] = [];
    for (const k of ARENA_BOSSES) {
      for (const look of Object.keys(BOSS_LOOKS[k])) {
        const b = figureMesh(k, look, LIFT);
        const vsKnight = b.fig.height / knight.fig.height;
        const vsOgre = b.fig.height / ogre.fig.height;
        rows.push(`${k} ${look}: ${b.fig.height.toFixed(1)} cubes, x${vsKnight.toFixed(2)} knight, x${vsOgre.toFixed(2)} ogre, ${b.merged.triangles} triangles`);
        expect(vsKnight, `${k} ${look}`).toBeGreaterThan(1.45);
        expect(vsOgre, `${k} ${look}`).toBeLessThan(1.85);
        // Budget: at most 6,000 triangles a look (about four Knights), so a frame with the party, the fallen and the boss
        // stays near what the arena drew with eleven figures (e2e/arena-boss-art.mjs measures the frame).
        expect(b.merged.triangles, `${k} ${look}`).toBeLessThan(6000);
      }
    }
    rows.push(`knight ${knight.fig.height} cubes ${knight.merged.triangles} triangles; ogre ${ogre.fig.height} cubes ${ogre.merged.triangles}`);
    console.log(rows.join("\n"));
  });

  it("arrives scaled: its height, depth, edges, tap boxes and mesh corners in a regular's cubes", () => {
    const raw = spriteFigure(BOSS_LOOKS.cairnking.base, { edge: 3, inner: 5 });
    const b = figureMesh("cairnking", "base", LIFT);
    expect(b.fig.height).toBeCloseTo(raw.height * BOSS_CUBE);
    expect(b.fig.halfDepth).toBeCloseTo(2.5 * BOSS_CUBE);
    expect(b.fig.left).toBeCloseTo(raw.left * BOSS_CUBE);
    expect(b.fig.runs[0].x1).toBeCloseTo(raw.runs[0].x1 * BOSS_CUBE);
    let top = -Infinity;
    for (let i = 1; i < b.merged.positions.length; i += 3) top = Math.max(top, b.merged.positions[i]);
    expect(top).toBeCloseTo(b.fig.height); // the mesh's top is the figure's height (the bar and the gem sit on it)
    expect(b.merged.triangles).toBe(mergedMesh(raw.cubes, (c) => letterColour(c.ch, c.shade * LIFT)).triangles);
  });

  it("a look is its own figure; an unknown look is base", () => {
    const base = figureMesh("cairnking", "base", LIFT);
    const p3 = figureMesh("cairnking", "phase3", LIFT);
    expect(p3.merged.colours).not.toEqual(base.merged.colours);
    expect(figureMesh("cairnking", "nonsense", LIFT).merged.colours).toEqual(base.merged.colours);
    expect(figureMesh("cairnking", undefined, LIFT).merged.colours).toEqual(base.merged.colours);
  });
});
