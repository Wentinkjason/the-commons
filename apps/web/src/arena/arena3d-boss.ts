// What: a unit's 3D figure as the board builds it (pure: no three): a regular's from its 16x16 sprite as before, a
// boss's from its 32x32 LOOK (packages/shared arena-boss-sprites.ts, the look bossLook picked) in finer cubes, BOSS_CUBE
// of a regular's on a side, so its 32 rows stand about 1.6 times a regular's 16. The figure comes back already scaled
// into a regular's cube units (its height, depth, edges and tap boxes, and the merged mesh's corners), so arena3d.ts
// places, poses, lays down and picks a boss with the same VOXEL arithmetic as every other figure.
// Why: card #8, a boss should look like a boss: bigger than a regular and its picture changing with the fight (a phase,
// dazed). Twice the pixels at half the cube volume keep the board's pixel look and stay inside its triangle budget
// (docs/HEX-ARENA-SPEC.md: a regular is 680 to 1,372 triangles; the whole frame about 22,500 with eleven figures).
// How to tell it works: arena3d-boss.test.ts (the heights against a Knight's and an Ogre's, the triangles, the scaled
// tap boxes, a look's change, a regular unchanged); e2e/arena-boss-art.mjs draws them on the real board.
// What makes it stale: VOXEL or the sprite depths (arena3d-math.ts), a boss look that isn't 32x32, a boss with frames.
import { ARENA_FIGURES, ARENA_SPRITES, bossLookRows, isBossKind, type ArenaUnitKind } from "@commons/shared";
import { mergedMesh, type MergedMesh } from "../games/voxels";
import { letterColour, spriteFigure, type SpriteFigure } from "./arena3d-math";

/** A boss's cube, in a regular's cubes: 0.8 on a side is about half the volume (0.51), and 32 rows of it 25.6 cubes. */
export const BOSS_CUBE = 0.8;
/**
 * A boss look's depths in its own cubes, 2.4 and 4 of a regular's (a regular is 2 and 4). Both odd, as a regular's are both
 * even: an edge column and an inside one then share a grid, so the faces between them merge away (3 and 6 cost 8,124
 * triangles on the Cairn-King; 3 and 5, 5,100).
 */
export const BOSS_DEPTH = Object.freeze({ edge: 3, inner: 5 });

export interface FigureMesh { fig: SpriteFigure; merged: MergedMesh }

/** A figure's sizes, cubes and tap boxes times `s`. */
export function scaleFigure(f: SpriteFigure, s: number): SpriteFigure {
  return {
    cubes: f.cubes.map((c) => ({ ...c, x: c.x * s, y: c.y * s, z: c.z * s })),
    height: f.height * s, width: f.width * s, halfDepth: f.halfDepth * s, left: f.left * s, right: f.right * s,
    runs: f.runs.map((r) => ({ x0: r.x0 * s, x1: r.x1 * s, y0: r.y0 * s, y1: r.y1 * s })),
  };
}

/** A merged mesh's corners times `s` (faces, normals and colours as they are). */
export function scaleMesh(m: MergedMesh, s: number): MergedMesh {
  return { ...m, positions: m.positions.map((v) => v * s) };
}

/**
 * The figure for a unit of `kind` (a boss: in `look`, "base" when it has no such look), and its merged mesh with each
 * cube's colour lifted by `lift`. The cubes are merged on their own grid first (faces between two cubes dropped), then
 * scaled, so a boss's mesh is as lean as a regular's per cube.
 */
export function figureMesh(kind: ArenaUnitKind, look: string | undefined, lift: number): FigureMesh {
  const colour = (c: { ch: string; shade: number }) => letterColour(c.ch, c.shade * lift);
  if (!isBossKind(kind)) {
    // (2026-12-09: a kind's 3D figure grid where it differs from its token: the Necromancer's, its 2D outline dropped.)
    const fig = spriteFigure(ARENA_FIGURES[kind] ?? ARENA_SPRITES[kind]);
    return { fig, merged: mergedMesh(fig.cubes, colour) };
  }
  const raw = spriteFigure(bossLookRows(kind, look), BOSS_DEPTH);
  return { fig: scaleFigure(raw, BOSS_CUBE), merged: scaleMesh(mergedMesh(raw.cubes, colour), BOSS_CUBE) };
}
