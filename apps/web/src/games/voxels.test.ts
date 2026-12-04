// What: SPACES-SPEC G2's voxel lathe (games/voxels.ts): spun rows are discs as wide as the sprite's row, the base sits
// on the board, the knight's head and the king's cross are cut-outs of the set's depth, the rook's and queen's notched
// rows lose wedges, the amber stays on the accent rows only, hidden cubes are culled, and the shading is deterministic.
// Why: the 3D board is the approved look; these are its shapes, checked without WebGL.
// How to tell it works: `npm test -w apps/web`. What makes it stale: new voxel rules or a new set.
import { describe, expect, it } from "vitest";
import { CLASSIC_SET, PIECE_KINDS } from "./pieces";
import { buildVoxels, hash01, pieceHeight, solidRows } from "./voxels";

const at = (vs: ReturnType<typeof buildVoxels>, y: number) => vs.filter((v) => v.y === y);
const key = (v: { x: number; y: number; z: number }) => `${v.x},${v.y},${v.z}`;

describe("buildVoxels", () => {
  it("drops the shadow row only (rows keep their sprite index): the base at y = 0.5, a pawn 12 tall, a king 15", () => {
    expect(solidRows(CLASSIC_SET.sprites.P)).toHaveLength(15);
    expect(solidRows(CLASSIC_SET.sprites.P)[0]).toBe("................");
    expect(pieceHeight("P", CLASSIC_SET)).toBe(12);
    expect(pieceHeight("K", CLASSIC_SET)).toBe(15);
    const pawn = buildVoxels("P", CLASSIC_SET);
    expect(Math.min(...pawn.map((v) => v.y))).toBe(0.5);
    expect(Math.max(...pawn.map((v) => v.y))).toBe(11.5); // the pawn's head is row 3 (rows 0-2 are empty)
    expect(Math.max(...buildVoxels("K", CLASSIC_SET).map((v) => v.y))).toBe(14.5);
  });

  it("spins a row into a disc as wide as the row: the pawn's base (12 pixels) reaches 6 from the axis", () => {
    const base = at(buildVoxels("P", CLASSIC_SET), 0.5);
    const reach = Math.max(...base.map((v) => Math.hypot(v.x, v.z)));
    expect(reach).toBeLessThanOrEqual(6);
    expect(reach).toBeGreaterThan(5);
    // Round: as wide across x as across z.
    expect(Math.max(...base.map((v) => v.x))).toBe(Math.max(...base.map((v) => v.z)));
  });

  it("cuts the knight's head out flat, 5 cubes thick at the neck and 3 at the muzzle and ears", () => {
    const n = buildVoxels("N", CLASSIC_SET);
    const neck = n.filter((v) => v.y === 14 - 6 + 0.5 && v.x === 9 - 7.5); // row 6, column 9 (inside the neck)
    expect(new Set(neck.map((v) => v.z))).toEqual(new Set([-2, 2])); // the middle layers are hidden: culled
    const muzzle = n.filter((v) => v.y === 14 - 6 + 0.5 && v.x === 1 - 7.5); // column 1: the muzzle's tip
    expect(new Set(muzzle.map((v) => v.z))).toEqual(new Set([-1, 0, 1]));
    // The eye is amber on the outer layers only.
    const eye = n.filter((v) => v.accent);
    expect(eye.length).toBeGreaterThan(0);
    for (const v of eye) expect(Math.abs(v.z)).toBeGreaterThanOrEqual(1);
  });

  it("cuts the king's cross out two cubes thick, all amber where the sprite is", () => {
    const k = buildVoxels("K", CLASSIC_SET);
    const cross = k.filter((v) => v.y >= 14 - 2 + 0.5);
    expect(new Set(cross.map((v) => v.z))).toEqual(new Set([-0.5, 0.5]));
    expect(cross.filter((v) => v.accent).length).toBeGreaterThan(cross.length / 2);
  });

  it("notches the rook's battlements: its notched row has fewer cubes than a full disc of the same width", () => {
    const r = buildVoxels("R", CLASSIC_SET);
    const plain = { ...CLASSIC_SET, voxel: { ...CLASSIC_SET.voxel, notch: {} } };
    const full = buildVoxels("R", plain);
    const y = 14 - 2 + 0.5;
    expect(at(r, y).length).toBeLessThan(at(full, y).length);
  });

  it("only the king, queen, bishop and knight carry amber, and it shows (after culling); the rook and pawn none", () => {
    for (const k of PIECE_KINDS) {
      const amber = buildVoxels(k, CLASSIC_SET).some((v) => v.accent);
      expect(amber, k).toBe(["K", "Q", "B", "N"].includes(k));
    }
    // The queen's and bishop's jewel is a bead on top: the highest centre cubes are amber.
    for (const k of ["Q", "B"] as const) {
      const vs = buildVoxels(k, CLASSIC_SET);
      const topY = Math.max(...vs.map((v) => v.y));
      expect(vs.filter((v) => v.y === topY && Math.hypot(v.x, v.z) < 1.2).every((v) => v.accent), k).toBe(true);
    }
  });

  it("culls every cube that has all six neighbours, and leaves the outside whole", () => {
    for (const k of PIECE_KINDS) {
      const vs = buildVoxels(k, CLASSIC_SET);
      const have = new Set(vs.map(key));
      for (const v of vs) {
        const n = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
          .filter(([dx, dy, dz]) => have.has(key({ x: v.x + dx, y: v.y + dy, z: v.z + dz }))).length;
        expect(n, `${k} ${key(v)}`).toBeLessThan(6);
      }
    }
    // A pawn is a few hundred cubes, not a solid thousand.
    expect(buildVoxels("P", CLASSIC_SET).length).toBeLessThan(700);
  });

  it("shades each cube a little, the same way every time", () => {
    const a = buildVoxels("Q", CLASSIC_SET);
    const b = buildVoxels("Q", CLASSIC_SET);
    expect(a).toEqual(b);
    for (const v of a) {
      expect(v.shade).toBeGreaterThanOrEqual(1 - (v.accent ? 0.02 : 0.035) - 1e-9);
      expect(v.shade).toBeLessThanOrEqual(1 + (v.accent ? 0.02 : 0.035) + 1e-9);
    }
    expect(hash01("Q", 1.5, 2.5, -0.5)).toBe(hash01("Q", 1.5, 2.5, -0.5));
    expect(new Set(a.map((v) => v.shade)).size).toBeGreaterThan(10);
  });
});
