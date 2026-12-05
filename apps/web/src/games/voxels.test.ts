// What: SPACES-SPEC G2's 3D builder (games/voxels.ts) on the set (Lamplight) and the other candidates: spun rows are
// round discs as wide as the row, every piece stands on the board inside its square with no hidden cube and the same
// cubes every time; the knight's head and the king's cross are carved; the king's cross is the highest cube and the
// set's only lit top (the queen's orb is plain amber); the bishop's slit is lit (or cut) and the rook's battlements leave
// gaps round a dark floor; knights face their opponent turned toward the middle; the merged mesh keeps exactly the faces
// no other cube covers, outward, in the cubes' colours, and the 32-piece opening is about half the triangles merged.
// Why: the 3D board draws nothing else (board3d.ts); its shapes are checked here without WebGL.
// How to tell it works: `npm test -w apps/web`. What makes it stale: new model rules, a new set, the board's square size.
import { describe, expect, it } from "vitest";
import { LAMPLIGHT_SET, PIECE_KINDS, PIECE_SET, type SolidSet } from "./pieces";
import { CANDIDATES } from "./pieces-candidates";
import { buildModel, cubeColour, geometryOf, hash01, mergedMesh, modelHeight, pickProfile, pieceHeight, pieceTurn, srgbToLinear } from "./voxels";

const SOLID_SETS: readonly SolidSet[] = [LAMPLIGHT_SET, ...CANDIDATES.filter((c) => c.id !== "C")];
const key = (v: { x: number; y: number; z: number }) => `${v.x},${v.y},${v.z}`;
const at = (vs: ReturnType<typeof buildModel>, y: number) => vs.filter((v) => v.y === y);

describe("buildModel", () => {
  it("stands every piece on the board inside its square, no cube hidden, the same cubes every time", () => {
    for (const set of SOLID_SETS) {
      for (const k of PIECE_KINDS) {
        const m = set.models[k];
        const cubes = buildModel(k, m);
        expect(cubes.length, `${set.id} ${k}`).toBeGreaterThan(50);
        expect(Math.min(...cubes.map((c) => c.y))).toBe(0.5);
        expect(Math.max(...cubes.map((c) => c.y))).toBe(modelHeight(m) - 0.5);
        expect(pieceHeight(k, set)).toBe(modelHeight(m));
        for (const c of cubes) {
          expect(Math.abs(c.x), `${set.id} ${k} x`).toBeLessThanOrEqual(7.5);
          expect(Math.abs(c.z), `${set.id} ${k} z`).toBeLessThanOrEqual(7.5);
          expect(c.shade).toBeGreaterThanOrEqual(0.97 - 1e-9);
          expect(c.shade).toBeLessThanOrEqual(1.03 * 1.05 + 1e-9);
        }
        const have = new Set(cubes.map(key));
        for (const c of cubes) {
          const n = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
            .filter(([dx, dy, dz]) => have.has(key({ x: c.x + dx, y: c.y + dy, z: c.z + dz }))).length;
          expect(n, `${set.id} ${k} ${key(c)}`).toBeLessThan(6);
        }
        expect(buildModel(k, m)).toEqual(cubes);
      }
    }
    expect(hash01("Q", 1.5, 2.5, -0.5)).toBe(hash01("Q", 1.5, 2.5, -0.5));
  });

  it("spins a row into a round disc as wide as the row: the pawn's base (10 wide) reaches 5 from the axis", () => {
    const base = at(buildModel("P", PIECE_SET.models.P), 0.5);
    const reach = Math.max(...base.map((v) => Math.hypot(v.x, v.z)));
    expect(reach).toBeLessThanOrEqual(5);
    expect(reach).toBeGreaterThan(4);
    expect(Math.max(...base.map((v) => v.x))).toBe(Math.max(...base.map((v) => v.z)));
  });

  it("carves the knight's head with depth: two ears apart, a crest down the middle of its back", () => {
    for (const set of SOLID_SETS) {
      const n = buildModel("N", set.models.N);
      const topY = Math.max(...n.map((c) => c.y));
      const ears = new Set(at(n, topY).map((c) => c.z));
      expect(ears.size, set.id).toBe(2); // two ears, one either side, nothing between
      const crest = n.filter((c) => c.tone === "t" && c.y > 6.5);
      expect(crest.length, set.id).toBeGreaterThan(0);
      for (const c of crest) expect(Math.abs(c.z), set.id).toBeLessThanOrEqual(0.5);
    }
  });

  it("makes the king's cross its highest cube, two cubes thick; in the set the only lit top (the queen's orb is amber)", () => {
    for (const set of SOLID_SETS) {
      const k = buildModel("K", set.models.K);
      const topY = Math.max(...k.map((c) => c.y));
      const top = k.filter((c) => c.y === topY);
      expect(top.every((c) => c.tone === "a" || c.tone === "g"), set.id).toBe(true);
      expect(new Set(top.map((c) => c.z))).toEqual(new Set([-0.5, 0.5]));
    }
    const lit = (kind: "K" | "Q") => buildModel(kind, PIECE_SET.models[kind]).filter((c) => c.tone === "g").length;
    expect(lit("K")).toBeGreaterThan(20);
    expect(lit("Q")).toBe(0);
    const q = buildModel("Q", PIECE_SET.models.Q);
    const qTop = Math.max(...q.map((c) => c.y));
    expect(q.filter((c) => c.y === qTop).every((c) => c.tone === "a")).toBe(true);
  });

  it("lights (or cuts) the bishop's slit, and notches the rook's battlements round a dark floor", () => {
    for (const set of SOLID_SETS) {
      const b = set.models.B;
      const slot = b.slot![0];
      const cut = buildModel("B", b);
      if (slot.tone) expect(cut.some((c) => c.tone === slot.tone), set.id).toBe(true);
      else expect(cut.length, set.id).not.toBe(buildModel("B", { ...b, slot: [] }).length);
      const r = set.models.R;
      const rook = buildModel("R", r);
      const topY = modelHeight(r) - 0.5;
      expect(at(rook, topY).length, set.id).toBeLessThan(at(buildModel("R", { ...r, notch: [] }), topY).length);
      for (const c of at(rook, topY)) expect(Math.abs(c.x) >= 1 && Math.abs(c.z) >= 1, `${set.id} merlon at ${key(c)}`).toBe(true);
      expect(at(rook, topY - 2).filter((c) => Math.hypot(c.x, c.z) < 1.5).every((c) => c.tone === "k"), set.id).toBe(true);
    }
    expect(buildModel("R", PIECE_SET.models.R).some((c) => c.tone === "g")).toBe(true); // the lit window
  });
});

describe("pickProfile", () => {
  it("is each row's x and z span in the piece's own frame: every cube inside, the cross one cube deep, the head off-axis", () => {
    for (const k of PIECE_KINDS) {
      const cubes = buildModel(k, PIECE_SET.models[k]);
      const prof = pickProfile(cubes);
      expect(prof).toHaveLength(modelHeight(PIECE_SET.models[k]));
      for (const c of cubes) {
        const r = prof[Math.floor(c.y)]!;
        expect(c.x - 0.5 >= r.x0 && c.x + 0.5 <= r.x1 && c.z - 0.5 >= r.z0 && c.z + 0.5 <= r.z1, `${k} ${c.x},${c.y},${c.z}`).toBe(true);
      }
      // Tight: each row's span is touched by a cube on every side.
      prof.forEach((r, i) => {
        const row = cubes.filter((c) => Math.floor(c.y) === i);
        expect(r!.x0).toBe(Math.min(...row.map((c) => c.x)) - 0.5);
        expect(r!.z1).toBe(Math.max(...row.map((c) => c.z)) + 0.5);
      });
    }
    const king = pickProfile(buildModel("K", PIECE_SET.models.K));
    const top = king[king.length - 1]!;
    expect([top.x0, top.x1, top.z0, top.z1]).toEqual([-1, 1, -1, 1]); // the cross's top: two cubes wide, two deep
    const arms = king[king.length - 3]!;
    expect([arms.x0, arms.x1, arms.z0, arms.z1]).toEqual([-3, 3, -1, 1]); // its arms: six wide, still two deep
    const knight = pickProfile(buildModel("N", PIECE_SET.models.N));
    const head = knight[knight.length - 7]!; // a muzzle row: reaches x = -7, stops short of the mane side
    expect(head.x0).toBe(-7);
    expect(head.x1).toBeLessThan(6);
  });
});

describe("pieceTurn", () => {
  it("turns a knight to face its opponent, toward the board's middle; nothing else turns", () => {
    // The muzzle is at -x in the map: after the turn it points to Black's side (-z) for White and White's (+z) for Black.
    const muzzle = (phi: number) => ({ x: -Math.cos(phi), z: Math.sin(phi) });
    for (const sq of ["b1", "g1", "c3", "f6"]) {
      const middle = "abcd".includes(sq[0]) ? 1 : -1;
      const w = muzzle(pieceTurn("N", "white", sq, 50));
      const b = muzzle(pieceTurn("N", "black", sq, 50));
      expect(w.z, sq).toBeLessThan(0);
      expect(b.z, sq).toBeGreaterThan(0);
      expect(Math.sign(w.x), sq).toBe(middle);
      expect(Math.sign(b.x), sq).toBe(middle);
      expect(muzzle(pieceTurn("N", "white", sq, 0)).z).toBeCloseTo(-1);
    }
    for (const k of PIECE_KINDS) if (k !== "N") expect(pieceTurn(k, "white", "b1", 50)).toBe(0);
  });
});

describe("mergedMesh", () => {
  const grey = () => [0.5, 0.5, 0.5] as const;

  it("draws one cube as six outward faces, two touching cubes as ten", () => {
    const one = mergedMesh([{ x: 0.5, y: 0.5, z: 0.5, tone: "b", shade: 1 }], grey);
    expect(one.faces).toBe(6);
    expect(one.triangles).toBe(12);
    expect(one.positions.length).toBe(6 * 4 * 3);
    expect(one.index.length).toBe(6 * 6);
    // Each face's corners average to the cube's centre plus half its normal; each triangle winds outward.
    for (let f = 0; f < 6; f++) {
      const n = [one.normals[f * 12], one.normals[f * 12 + 1], one.normals[f * 12 + 2]];
      const c = [0, 1, 2].map((a) => [0, 1, 2, 3].reduce((s, v) => s + one.positions[f * 12 + v * 3 + a], 0) / 4);
      expect(c.map((v, a) => v - 0.5 - n[a] * 0.5).every((v) => Math.abs(v) < 1e-6)).toBe(true);
      const p = (i: number) => [0, 1, 2].map((a) => one.positions[one.index[f * 6 + i] * 3 + a]);
      const [p0, p1, p2] = [p(0), p(1), p(2)];
      const e1 = p1.map((v, a) => v - p0[a]);
      const e2 = p2.map((v, a) => v - p0[a]);
      const cross = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      expect(cross[0] * n[0] + cross[1] * n[1] + cross[2] * n[2]).toBeGreaterThan(0);
    }
    const two = mergedMesh([{ x: 0.5, y: 0.5, z: 0.5, tone: "b", shade: 1 }, { x: 1.5, y: 0.5, z: 0.5, tone: "b", shade: 1 }], grey);
    expect(two.faces).toBe(10);
    expect(geometryOf([{ x: 0.5, y: 0.5, z: 0.5 }, { x: 1.5, y: 0.5, z: 0.5 }])).toEqual({ cubes: 2, triangles: 24, mergedTriangles: 20 });
  });

  it("bakes each cube's colour (linear, as three takes vertex colours; lamplight times the glow)", () => {
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(1)).toBeCloseTo(1, 6);
    expect(srgbToLinear(0.5)).toBeCloseTo(0.214, 3);
    const lit = cubeColour(PIECE_SET, "white", { x: 0, y: 0, z: 0, tone: "g", shade: 1 });
    const plain = cubeColour({ ...PIECE_SET, glow: 1 }, "white", { x: 0, y: 0, z: 0, tone: "g", shade: 1 });
    lit.forEach((v, i) => expect(v).toBeCloseTo(plain[i] * PIECE_SET.glow, 6));
    const k = buildModel("K", PIECE_SET.models.K);
    const mesh = mergedMesh(k, (c) => cubeColour(PIECE_SET, "black", c));
    expect(mesh.colours.length).toBe(mesh.positions.length);
    expect(mesh.triangles).toBe(geometryOf(k).mergedTriangles);
  });

  it("halves the opening: the 32 pieces' merged triangles are under 55% of their cubes drawn one by one", () => {
    const counts: Record<string, number> = { P: 16, R: 4, N: 4, B: 4, Q: 2, K: 2 };
    let cubes = 0;
    let merged = 0;
    for (const k of PIECE_KINDS) {
      const g = geometryOf(buildModel(k, PIECE_SET.models[k]));
      cubes += g.triangles * counts[k];
      merged += g.mergedTriangles * counts[k];
    }
    expect(merged / cubes).toBeLessThan(0.55);
  });
});
