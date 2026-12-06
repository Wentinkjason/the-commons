// What: the hex arena's 3D board, its pure half (arena3d-math.ts): every map laid out as shared's engine reads it (each
// hex's tile, centred, a point's hex back), the prism and figure ray tests, the tap rule (a lit hex behind a figure that
// isn't a target is the hex; a target's own pixels are the target; between its pixels, the hex behind), a sprite as cubes
// (depth, feet, runs), the board's meshes (one top a hex, no side where a neighbour as high covers it, every normal a
// unit vector) and the pixel textures.
// How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import { ARENA_MAP_KEYS, ARENA_SPRITES, ARENA_MAPS, hexKey, tileAt } from "@commons/shared";
import {
  APOTHEM, BASE_H, DEPTH_EDGE, DEPTH_IN, HEX_R, PIT_Y, VOXEL, WALL_LOW, WALL_TALL, WATER_Y, arenaLayout, boardMeshes,
  LEAN_FROM, RUN_MARGIN, brickTexture, doorWay, drawnUnits, hexAtPoint, hexWorld, leanFor, leanOffset, pickArena, rayFigure, rayHex,
  rayHexPrism, spriteFigure, stoneTexture, topOf, waterTexture, TEX_SIZE, type PickFigure, type V3,
} from "./arena3d-math";

const norm = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
const toward = (from: V3, to: V3): V3 => norm([to[0] - from[0], to[1] - from[1], to[2] - from[2]]);

describe("the layout", () => {
  it("lays out every map's hexes with shared's tiles, centred, each centre's hex itself", () => {
    for (const key of ARENA_MAP_KEYS) {
      const l = arenaLayout(key);
      const m = ARENA_MAPS[key];
      expect(l.hexes).toHaveLength(m.rows.length * m.rows[0].length);
      for (const h of l.hexes) {
        expect(h.tile).toBe(tileAt(m, h.hex));
        expect(hexAtPoint(l, h.x, h.z)).toEqual(h.hex);
        // A point just inside a corner is still this hex.
        expect(hexAtPoint(l, h.x + APOTHEM * 0.9, h.z)).toEqual(h.hex);
        expect(h.top).toBe(topOf(h.tile, h.border));
        expect(h.pickTop).toBe(h.tile === "pit" ? 0 : h.top);
        expect(hexWorld(l, h.hex)).toEqual([h.x, h.z]);
      }
      expect(Math.abs(l.minX + l.maxX)).toBeLessThan(1e-6);
      expect(Math.abs(l.minZ + l.maxZ)).toBeLessThan(1e-6);
      // Every map's heroes start on its west side (the player's end of the board on a phone).
      expect(l.heroSide.x).toBeLessThan(0);
    }
  });
  it("the ring of walls is low, every wall inside it a column; water sunk; a pit deep", () => {
    const l = arenaLayout("flooded-hall");
    const at = (q: number, r: number) => l.byKey.get(hexKey({ q, r }))!;
    expect(at(0, 0).tile).toBe("wall");
    expect(at(0, 0).top).toBe(WALL_LOW);
    // The Flooded Hall's pillar at column 2, row 5 (axial q = 2 - 2).
    const pillar = at(0, 5);
    expect(pillar.tile).toBe("wall");
    expect(pillar.border).toBe(false);
    expect(pillar.top).toBe(WALL_TALL);
    const water = l.hexes.find((h) => h.tile === "water")!;
    expect(water.top).toBe(WATER_Y);
    const pit = l.hexes.find((h) => h.tile === "pit")!;
    expect(pit.top).toBe(PIT_Y);
  });
});

describe("rays", () => {
  it("meets a hex prism from above at its top, from the side at its side, and misses beside it", () => {
    expect(rayHexPrism([0, 50, 0], [0, -1, 0], 0, 0, -6, 0)).toBeCloseTo(50);
    expect(rayHexPrism([APOTHEM - 0.1, 50, 0], [0, -1, 0], 0, 0, -6, 0)).toBeCloseTo(50);
    expect(rayHexPrism([APOTHEM + 0.1, 50, 0], [0, -1, 0], 0, 0, -6, 0)).toBeUndefined();
    // A corner's point (0, R) is in; past it is out.
    expect(rayHexPrism([0, 50, HEX_R - 0.05], [0, -1, 0], 0, 0, -6, 0)).toBeCloseTo(50);
    expect(rayHexPrism([0, 50, HEX_R + 0.05], [0, -1, 0], 0, 0, -6, 0)).toBeUndefined();
    // Level, from the west, at a wall's middle height: its west side.
    expect(rayHexPrism([-100, 5, 0], [1, 0, 0], 0, 0, -6, 13)).toBeCloseTo(100 - APOTHEM);
    expect(rayHexPrism([-100, 14, 0], [1, 0, 0], 0, 0, -6, 13)).toBeUndefined();
  });
  it("the first hex a ray meets: a wall's top, water's surface, a pit's mouth", () => {
    const l = arenaLayout("flooded-hall");
    const pillar = l.byKey.get(hexKey({ q: 0, r: 5 }))!;
    const down: V3 = [0, -1, 0];
    expect(rayHex(l, [pillar.x, 100, pillar.z], down)).toMatchObject({ hex: { key: pillar.key }, t: 100 - WALL_TALL });
    const water = l.hexes.find((h) => h.tile === "water")!;
    expect(rayHex(l, [water.x, 100, water.z], down)!.t).toBeCloseTo(100 - WATER_Y);
    const pit = l.hexes.find((h) => h.tile === "pit")!;
    expect(rayHex(l, [pit.x, 100, pit.z], down)).toMatchObject({ hex: { key: pit.key }, t: 100 });
  });
});

describe("a sprite as a figure", () => {
  it("each pixel a column DEPTH_EDGE or DEPTH_IN deep, the feet at y 0 and centred, one run a stretch of pixels", () => {
    const rows = ARENA_SPRITES.knight;
    const f = spriteFigure(rows);
    const pixels = rows.join("").replace(/\./g, "").length;
    const columns = new Map<string, number>();
    for (const c of f.cubes) columns.set(`${c.x},${c.y}`, (columns.get(`${c.x},${c.y}`) ?? 0) + 1);
    expect(columns.size).toBe(pixels);
    for (const n of columns.values()) expect([DEPTH_EDGE, DEPTH_IN]).toContain(n);
    expect(Math.min(...f.cubes.map((c) => c.y))).toBe(0.5);
    const opaqueRows = rows.map((r, i) => (/[^.]/.test(r) ? i : -1)).filter((i) => i >= 0);
    expect(f.height).toBe(opaqueRows[opaqueRows.length - 1] - opaqueRows[0] + 1); // whatever the knight's picture is
    // The feet (rows 11 to 14: boots at columns 4..11) straddle x = 0.
    const feet = f.cubes.filter((c) => c.y < 1);
    expect(Math.min(...feet.map((c) => c.x)) + Math.max(...feet.map((c) => c.x))).toBeCloseTo(0);
    const runs = rows.reduce((n, r) => n + (r.match(/[^.]+/g)?.length ?? 0), 0);
    expect(f.runs).toHaveLength(runs);
    expect(spriteFigure(["....", "...."]).cubes).toHaveLength(0);
  });
  it("every kind's sprite makes a figure", () => {
    for (const [kind, rows] of Object.entries(ARENA_SPRITES)) {
      const f = spriteFigure(rows);
      expect(f.cubes.length, kind).toBeGreaterThan(100);
      expect(f.height, kind).toBeGreaterThan(9);
    }
  });
});

describe("what a tap means", () => {
  // The Flooded Hall's open floor: F at column 6, row 6 (a figure stands there), L its north-east neighbour (lit),
  // the camera south of both and above, as the player's seat is.
  const l = arenaLayout("flooded-hall");
  const F = { q: 3, r: 6 };
  const L = { q: 4, r: 5 };
  const [fx, fz] = hexWorld(l, F);
  const [lx, lz] = hexWorld(l, L);
  const ogre = spriteFigure(ARENA_SPRITES.ogre);
  const fig: PickFigure = { unit: 5, x: fx, y: BASE_H, z: fz, yaw: 0, runs: ogre.runs, halfDepth: ogre.halfDepth };
  const eye: V3 = [fx, 70, fz + 60];
  /** Points on L's top, and the ray to each from the eye. */
  const rays = () => {
    const out: { p: V3; d: V3 }[] = [];
    for (let i = 0; i < 400; i++) {
      const a = (i / 400) * Math.PI * 2 * 7;
      const rr = (i / 400) * APOTHEM * 0.9;
      const p: V3 = [lx + Math.cos(a) * rr, 0, lz + Math.sin(a) * rr];
      out.push({ p, d: toward(eye, p) });
    }
    return out;
  };
  const lit = new Set([hexKey(L)]);
  it("sanity: the tiles are floor", () => {
    expect(l.byKey.get(hexKey(F))!.tile).toBe("floor");
    expect(l.byKey.get(hexKey(L))!.tile).toBe("floor");
  });
  it("a lit hex behind a figure that isn't a target: every point of it drawn behind the figure is the hex", () => {
    const covered = rays().filter(({ d }) => {
      const hex = rayHex(l, eye, d);
      const t = rayFigure(eye, d, fig, 0);
      return hex?.hex.key === hexKey(L) && t !== undefined && t < hex.t;
    });
    expect(covered.length, "the figure stands in front of part of the lit hex").toBeGreaterThan(5);
    for (const { d } of covered) {
      expect(pickArena(eye, d, { layout: l, lit, targetAt: new Map(), figures: [] })).toEqual({ kind: "move", ...L });
    }
  });
  it("the same figure as a target: its own pixels are the target, the air between them the lit hex", () => {
    const targetAt = new Map([[hexKey(F), 5]]);
    let onFigure = 0;
    let between = 0;
    for (const { d } of rays()) {
      const hex = rayHex(l, eye, d)!;
      if (hex.hex.key !== hexKey(L)) continue;
      const drawn = rayFigure(eye, d, fig, 0);
      const thumb = rayFigure(eye, d, fig);
      const got = pickArena(eye, d, { layout: l, lit, targetAt, figures: [fig] });
      if (drawn !== undefined && drawn < hex.t) { onFigure++; expect(got).toEqual({ kind: "target", unit: 5 }); }
      if (thumb === undefined) { between++; expect(got).toEqual({ kind: "move", ...L }); }
    }
    expect(onFigure).toBeGreaterThan(5);
    expect(between).toBeGreaterThan(5);
  });
  it("a target's own hex is the target, as on the flat map; a hex with nothing on it is nothing", () => {
    const targetAt = new Map([[hexKey(F), 5]]);
    const d = toward(eye, [fx + 4, 0, fz + 6]); // the near part of F's hex, in front of the figure
    expect(pickArena(eye, d, { layout: l, lit, targetAt, figures: [fig] })).toEqual({ kind: "target", unit: 5 });
    const [ex, ez] = hexWorld(l, { q: 2, r: 6 });
    expect(pickArena(eye, toward(eye, [ex, 0, ez]), { layout: l, lit, targetAt, figures: [] })).toEqual({ kind: "none", hex: { q: 2, r: 6 } });
  });
  it("a figure leans back as the camera looks down (none from the seat, face up from straight above), and is met where it lies", () => {
    expect(leanFor(0.67)).toBe(0);
    expect(leanFor(LEAN_FROM)).toBe(0);
    expect(leanFor(0)).toBeCloseTo(Math.PI / 2);
    expect(leanFor(LEAN_FROM / 2)).toBeCloseTo(Math.PI / 4);
    // Face up, a run's middle is under the figure's feet point, toward -z by its height: a ray straight down meets it.
    const run = ogre.runs[Math.floor(ogre.runs.length / 2)];
    const xc = ((run.x0 + run.x1) / 2) * VOXEL;
    const yc = ((run.y0 + run.y1) / 2) * VOXEL;
    const flat: PickFigure = { ...fig, lean: Math.PI / 2 };
    const over: V3 = [fig.x + xc, 50, fig.z - yc];
    expect(rayFigure(over, [0, -1, 0], flat, 0)).toBeDefined();
    // Standing, the same ray passes behind it.
    expect(rayFigure(over, [0, -1, 0], fig, 0)).toBeUndefined();
    const [, oy, oz] = leanOffset(ogre.height, ogre.halfDepth, Math.PI / 2);
    expect(oy).toBeCloseTo(ogre.halfDepth * VOXEL);
    expect(oz).toBeCloseTo((ogre.height * VOXEL) / 2); // toward the camera: lying, it covers its own hex
  });
  it("a figure turned to the camera is met where it stands, whatever the turn", () => {
    for (const yaw of [0, 1, -2, Math.PI]) {
      const eye2: V3 = [fx + Math.sin(yaw) * 80, 60, fz + Math.cos(yaw) * 80];
      const chest: V3 = [fx, BASE_H + 7 * VOXEL, fz];
      expect(rayFigure(eye2, toward(eye2, chest), { ...fig, yaw })).toBeDefined();
    }
  });
});

describe("review card #14 (Juno)", () => {
  const l = arenaLayout("flooded-hall");
  const figOf = (kind: keyof typeof ARENA_SPRITES, unit: number, h: { q: number; r: number }, yaw: number): PickFigure => {
    const f = spriteFigure(ARENA_SPRITES[kind]);
    const [x, z] = hexWorld(l, h);
    return { unit, x, y: BASE_H, z, yaw, runs: f.runs, halfDepth: f.halfDepth };
  };
  it("1: a down unit and a live one on one hex (Game 4: Goblin 2 down and Ogre 2 alive at 1,6): only the live one is drawn, and a tap there is it", () => {
    const units = [
      { q: 0, r: 3 }, // a hero
      { q: 1, r: 6, down: true as const }, // Goblin 2, down
      { q: 1, r: 6 }, // Ogre 2, alive on the same hex
      { q: 4, r: 4, down: true as const }, // a down unit alone on its hex: drawn (lying)
      { q: 5, r: 5, out: true as const }, // a hero who left: never drawn
    ];
    expect(drawnUnits(units)).toEqual([0, 2, 3]);
    // Down after the live one in the list, the same: the live one, never the lying one.
    expect(drawnUnits([units[2], units[1]])).toEqual([0]);
    // The tap: the ogre a target, its figure the only one on 1,6 (the down goblin is never a pick figure).
    const [x, z] = hexWorld(l, { q: 1, r: 6 });
    const eye: V3 = [x, 70, z + 60];
    const ogre = figOf("ogre", 2, { q: 1, r: 6 }, 0);
    const s = { layout: l, lit: new Set<string>(), targetAt: new Map([[hexKey({ q: 1, r: 6 }), 2]]), figures: [ogre] };
    expect(pickArena(eye, toward(eye, [x, 0, z + 4]), s)).toEqual({ kind: "target", unit: 2 });
    expect(pickArena(eye, toward(eye, [x, BASE_H + 8 * VOXEL, z]), s)).toEqual({ kind: "target", unit: 2 });
  });
  it("4: where a tap lands on a lit hex, a target's figure wins by its drawn pixels only, not by the thumb's half cube round them", () => {
    const F = { q: 3, r: 6 };
    const L = { q: 4, r: 5 };
    const [fx, fz] = hexWorld(l, F);
    const [lx, lz] = hexWorld(l, L);
    const eye: V3 = [fx, 70, fz + 60];
    const fig = figOf("ogre", 5, F, 0);
    const targetAt = new Map([[hexKey(F), 5]]);
    let inMargin = 0;
    for (let i = 0; i < 600; i++) {
      const a = (i / 600) * Math.PI * 2 * 11;
      const rr = (i / 600) * APOTHEM * 0.95;
      const d = toward(eye, [lx + Math.cos(a) * rr, 0, lz + Math.sin(a) * rr]);
      const hex = rayHex(l, eye, d);
      if (hex?.hex.key !== hexKey(L)) continue;
      const drawn = rayFigure(eye, d, fig, 0);
      const thumb = rayFigure(eye, d, fig, RUN_MARGIN);
      if (drawn === undefined && thumb !== undefined && thumb < hex.t) {
        inMargin++;
        // Lit: the hex's own pixel. Not lit: the thumb's margin round the target still means the target.
        expect(pickArena(eye, d, { layout: l, lit: new Set([hexKey(L)]), targetAt, figures: [fig] })).toEqual({ kind: "move", ...L });
        expect(pickArena(eye, d, { layout: l, lit: new Set(), targetAt, figures: [fig] })).toEqual({ kind: "target", unit: 5 });
      }
    }
    expect(inMargin, "rays through the margin round the figure onto the lit hex").toBeGreaterThan(3);
  });
  it("4: from either player's seat (40 to 62 degrees up, from the south or the heroes' end), no target, of any kind, hides a lit hex behind it whole", () => {
    // So no lit hex needs a ground marker of its own at the default camera: some point of it is always the move.
    const F = { q: 5, r: 4 };
    const [fx, fz] = hexWorld(l, F);
    const around = [{ q: 1, r: 0 }, { q: -1, r: 0 }, { q: 0, r: -1 }, { q: 1, r: -1 }, { q: -1, r: 1 }, { q: 0, r: 1 }]
      .map((d) => ({ q: F.q + d.q, r: F.r + d.r }))
      .filter((h) => ["floor", "water", "door"].includes(l.byKey.get(hexKey(h))!.tile));
    expect(around.length).toBeGreaterThan(3);
    let checked = 0;
    for (const kind of Object.keys(ARENA_SPRITES) as (keyof typeof ARENA_SPRITES)[]) {
      for (const from of ["south", "west"] as const) {
        for (const deg of [40, 52, 62]) {
          const el = (deg * Math.PI) / 180;
          const d0 = 330;
          const eye: V3 = from === "south" ? [fx, d0 * Math.sin(el), fz + d0 * Math.cos(el)] : [fx - d0 * Math.cos(el), d0 * Math.sin(el), fz];
          const yaw = Math.atan2(eye[0] - fx, eye[2] - fz);
          const fig = figOf(kind, 9, F, yaw);
          for (const L of around) {
            const h = l.byKey.get(hexKey(L))!;
            const s = { layout: l, lit: new Set([hexKey(L)]), targetAt: new Map([[hexKey(F), 9]]), figures: [fig] };
            let ok = false;
            for (let i = 0; i < 90 && !ok; i++) {
              const a = (i / 90) * Math.PI * 2 * 7;
              const rr = (i / 90) * APOTHEM * 0.95;
              const got = pickArena(eye, toward(eye, [h.x + Math.cos(a) * rr, h.pickTop, h.z + Math.sin(a) * rr]), s);
              ok = got.kind === "move" && got.q === L.q && got.r === L.r;
            }
            expect(ok, `${kind}, from the ${from} at ${deg} degrees: the lit hex ${hexKey(L)} behind it`).toBe(true);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe("the board's meshes", () => {
  it("one top a hex, sides only where the neighbour is lower, every normal a unit vector", () => {
    for (const key of ARENA_MAP_KEYS) {
      const l = arenaLayout(key);
      const b = boardMeshes(l);
      for (const m of [b.stone, b.water, b.brick]) {
        expect(m.index.length % 3).toBe(0);
        expect(m.positions.length / 3).toBe(m.normals.length / 3);
        expect(m.uvs.length / 2).toBe(m.positions.length / 3);
        expect(m.colours.length).toBe(m.positions.length);
        for (let i = 0; i < m.normals.length; i += 3) expect(Math.hypot(m.normals[i], m.normals[i + 1], m.normals[i + 2])).toBeCloseTo(1);
        for (const i of m.index) expect(i).toBeLessThan(m.positions.length / 3);
      }
      // Tops: six corners each, facing up; one a hex.
      const tops = [b.stone, b.water, b.brick].reduce((n, m) => {
        let up = 0;
        for (let i = 1; i < m.normals.length; i += 3) if (m.normals[i] === 1) up++;
        return n + up;
      }, 0);
      const doors = l.hexes.filter((h) => h.tile === "door").length;
      expect(tops).toBe(l.hexes.length * 6 + doors * 3 * 4); // each arch: three boxes, a top face each
      // Every side face (level normal) sits on the edge between a hex and a lower neighbour (or the board's edge). A face
      // of k corners is k - 2 triangles that all start at its first corner, so the faces are read from the index.
      for (const m of [b.stone, b.water, b.brick]) {
        const faces: { v: number; k: number }[] = [];
        for (let i = 0; i < m.index.length; i += 3) {
          const last = faces[faces.length - 1];
          if (last && last.v === m.index[i]) last.k++;
          else faces.push({ v: m.index[i], k: 3 });
        }
        for (const { v, k } of faces) {
          if (m.normals[v * 3 + 1] !== 0) continue;
          expect(k).toBe(4);
          const xs = [0, 1, 2, 3].map((j) => m.positions[(v + j) * 3]);
          const ys = [0, 1, 2, 3].map((j) => m.positions[(v + j) * 3 + 1]);
          const zs = [0, 1, 2, 3].map((j) => m.positions[(v + j) * 3 + 2]);
          const mx = xs.reduce((a, c) => a + c) / 4;
          const mz = zs.reduce((a, c) => a + c) / 4;
          const nx = m.normals[v * 3];
          const nz = m.normals[v * 3 + 2];
          const inner = l.byKey.get(hexKey(hexAtPoint(l, mx - nx * 0.5, mz - nz * 0.5)));
          const outer = l.byKey.get(hexKey(hexAtPoint(l, mx + nx * 0.5, mz + nz * 0.5)));
          if (inner?.tile === "door" && Math.max(...ys) > 0) continue; // an arch's post or lintel
          expect(inner, `a side face at ${mx.toFixed(1)}, ${mz.toFixed(1)} on ${key}`).toBeDefined();
          expect(Math.max(...ys)).toBeCloseTo(inner!.top);
          if (outer) expect(outer.top).toBeLessThan(inner!.top);
        }
      }
    }
  });
});

describe("door arches", () => {
  it("every door's way runs east-west: the outer doors out through the wall, the Last Stop's ticket gates between floors", () => {
    let doors = 0;
    for (const key of ARENA_MAP_KEYS) {
      const l = arenaLayout(key);
      for (const h of l.hexes.filter((x) => x.tile === "door")) {
        const [px, pz] = doorWay(l, h);
        expect(Math.abs(pz), `${key} ${h.key}`).toBeLessThan(1e-9);
        expect(Math.abs(px)).toBeGreaterThan(1);
        doors++;
      }
    }
    expect(doors).toBe(9); // the Hall's 2, the Cairn Field's 2, the Last Stop's 2 gates, the Floor's 2, the Stacks' 1
  });
});

describe("the pixel textures", () => {
  it("are TEX_SIZE square, opaque, and not one flat colour", () => {
    for (const t of [stoneTexture(), brickTexture(), waterTexture()]) {
      expect(t.length).toBe(TEX_SIZE * TEX_SIZE * 4);
      const values = new Set<number>();
      for (let i = 0; i < t.length; i += 4) { expect(t[i + 3]).toBe(255); values.add(t[i]); }
      expect(values.size).toBeGreaterThan(3);
    }
  });
});
