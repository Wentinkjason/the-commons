// What: the arena bosses' art (src/arena-boss-sprites.ts, card #8): every look 32 rows of 32 palette letters, every boss
// has "base", the looks each design asked for are there, the tokens are valid 16x16 sprites, the designs' marks are in
// the art, and bossLook draws each rule's own look (BossRule.look) through every phase, "base" where the art has none.
// Why: the board, the 3D figure and the unit card all draw a boss from these; a short row or a missing "base" breaks
// all three at once, and a look a rule names that the art doesn't draw must fall back, never draw nothing.
// How to tell it works: `npx vitest run test/arena-boss-sprites.test.ts` in packages/shared.
// What makes it stale: a new look name (add it to EXPECTED), a sixth boss, a rule's look() changing (WALK says what
// each phase draws).
import { describe, expect, it } from "vitest";
import {
  ARENA_BOSSES, ARENA_SPRITES, BOSS_LOOK_SIZE, BOSS_LOOKS, BOSS_RULES, BOSS_TOKENS, PALETTE, actHero, arenaView,
  bossApi, bossLook, bossLookRows, startArena, validateSprite, type ArenaState, type ArenaUnit, type ArenaView, type BossKind,
  type Draw,
} from "../src/index.js";

const EXPECTED: Record<BossKind, string[]> = {
  cairnking: ["base", "phase3", "dazed"],
  undertow: ["base"],
  conductor: ["base", "phase2", "phase3"],
  bellfounder: ["base", "phase3"],
  corvin: ["base", "phase3"],
};

describe("the bosses' looks", () => {
  it("every boss has base and its design's looks, each 32 rows of 32 palette letters or '.'", () => {
    expect(BOSS_LOOK_SIZE).toBe(32);
    expect(Object.keys(BOSS_LOOKS).sort()).toEqual([...ARENA_BOSSES].sort());
    for (const k of ARENA_BOSSES) {
      expect(Object.keys(BOSS_LOOKS[k]), k).toEqual(EXPECTED[k]);
      for (const [name, rows] of Object.entries(BOSS_LOOKS[k])) {
        expect(rows, `${k} ${name}`).toHaveLength(32);
        rows.forEach((row, y) => {
          expect(row, `${k} ${name} row ${y}`).toHaveLength(32);
          for (const ch of row) expect(ch === "." || ch in PALETTE, `${k} ${name} row ${y}: ${ch}`).toBe(true);
        });
        // Something stands on the grid's foot (the board anchors a look by its lowest row) and nothing is a stray letter.
        expect(rows.slice(28).join("").replace(/\./g, "").length, `${k} ${name}`).toBeGreaterThan(0);
      }
      // Each look differs from base, or there is no point in it.
      for (const name of EXPECTED[k].slice(1)) expect(BOSS_LOOKS[k][name].join(""), `${k} ${name}`).not.toBe(BOSS_LOOKS[k].base.join(""));
    }
  });

  it("the tokens are valid 16x16 sprites and are ARENA_SPRITES' bosses", () => {
    for (const k of ARENA_BOSSES) {
      const r = validateSprite({ rows: [...BOSS_TOKENS[k]] });
      expect(r.ok, `${k}: ${r.ok ? "" : r.errors.join("; ")}`).toBe(true);
      expect(ARENA_SPRITES[k]).toBe(BOSS_TOKENS[k]);
    }
  });

  it("the designs' own marks are in the art: the Undertow's lantern held, the Conductor's lamp in three colours, Corvin's hem alight", () => {
    const at = (k: BossKind, look: string, x: number, y: number) => BOSS_LOOKS[k][look][y][x];
    // The kelp arm reaches the lantern: kelp at the hand over it, the lantern's amber under the hand.
    expect(at("undertow", "base", 28, 13)).toBe("f");
    expect(at("undertow", "base", 28, 14)).toBe("y");
    // The headlamp: amber, then hot orange, then dark.
    expect(at("conductor", "base", 15, 5)).toBe("y");
    expect(at("conductor", "phase2", 15, 5)).toBe("o");
    expect(at("conductor", "phase3", 15, 5)).toBe("k");
    // The punch is in a fist at the top of the raised arm: brass, then the fist's silver right under it.
    expect(at("conductor", "base", 2, 1)).toBe("t");
    expect(at("conductor", "base", 3, 6)).toBe("g");
    // Corvin's coat hem burns in phase 3 (amber, gold and cream) and not before; up to his waist (row 20).
    const fire = (look: string, y0: number, y1: number) => BOSS_LOOKS.corvin[look].slice(y0, y1).join("").replace(/[^yaw]/g, "").length;
    expect(fire("base", 20, 29)).toBe(0);
    expect(fire("phase3", 24, 29)).toBeGreaterThan(30);
    expect(fire("phase3", 20, 22)).toBeGreaterThan(4);
  });

  it("Corvin is rust and shadow, not rose: his coat, hood and token carry no rose; his face is night with two ember eyes", () => {
    for (const rows of [...Object.values(BOSS_LOOKS.corvin), BOSS_TOKENS.corvin]) {
      const all = rows.join("");
      expect(all).not.toContain("r");
      expect(all.split("o").length).toBeGreaterThan(all.split("d").length); // rust the main colour, umber its folds
    }
    expect(BOSS_LOOKS.corvin.base[9].slice(9, 19)).toBe("nnyannaynn");
    // The torch apart from the coat: an umber shaft, no rust in its flame.
    expect(BOSS_LOOKS.corvin.base[12].slice(25, 28)).toBe("kdk");
    expect(BOSS_LOOKS.corvin.base.slice(0, 7).map((r) => r.slice(22)).join("")).not.toContain("o");
  });

  it("the Conductor stands as tall as the others; the Undertow's robe is broken by folds and kelp", () => {
    const tall = (rows: readonly string[]) => rows.filter((r) => /[^.]/.test(r)).length;
    for (const k of ARENA_BOSSES) expect(tall(BOSS_LOOKS[k].base), k).toBeGreaterThanOrEqual(30);
    // His coat's edges are lit: blue or silver inside the outline down both sides.
    for (let y = 16; y <= 27; y++) {
      const r = BOSS_LOOKS.conductor.base[y];
      expect("bg", `row ${y}`).toContain(r[r.indexOf("k") + 1]);
      expect("bgk", `row ${y}`).toContain(r[r.lastIndexOf("k") - 1]);
    }
    // The Undertow's robe (rows 15-27, inside its outline) is no longer one grey: night folds, blue, kelp.
    const robe = BOSS_LOOKS.undertow.base.slice(15, 28).map((r) => r.slice(3, 25)).join("");
    for (const ch of ["n", "b", "f"]) expect(robe.split(ch).length - 1, ch).toBeGreaterThan(12);
  });
});

/** Every d20 shows `face`; any other die its lowest. */
const die = (face: number): Draw => (n) => (n === 20 ? face - 1 : 0);

/** A knight alone on the boss's map with the regulars already down, waited on until the boss stands. */
function risen(kind: BossKind): ArenaState {
  const s = startArena([{ kind: "knight", name: "Mara", member: { type: "user", id: "u1" } }], die(10), BOSS_RULES[kind].map, { boss: true });
  for (const u of s.units) if (u.side === "monster") { u.down = true; u.hp = 0; }
  for (let i = 0; i < 4 && s.boss!.status !== "up"; i++) actHero(s, 0, "wait", undefined, die(10));
  expect(s.boss!.status, kind).toBe("up");
  return s;
}
const viewOf = (s: ArenaState) => arenaView(s, { id: "a", turnNumber: 1, startedBy: { type: "user", id: "u1" }, startedAt: "2026-12-17T12:00:00Z" });

/**
 * What each boss draws as it is walked down: at full HP; the 66% line crossed (announced, its rhythm not begun); phase 2
 * begun; the 33% line crossed; phase 3 begun; and (the Cairn-King) dazed. The Undertow's rule names "phase3", which the
 * art doesn't draw: base.
 */
const WALK: Record<BossKind, string[]> = {
  cairnking: ["base", "base", "base", "phase3", "phase3", "dazed"],
  undertow: ["base", "base", "base", "base", "base"],
  conductor: ["base", "base", "phase2", "phase2", "phase3"],
  bellfounder: ["base", "base", "base", "base", "phase3"],
  corvin: ["base", "base", "base", "phase3", "phase3"],
};

describe("bossLook: which look the board draws", () => {
  it("every rule walked through its phases: bossLook draws the rule's own look, or base where the art has none", () => {
    for (const kind of ARENA_BOSSES) {
      const s = risen(kind);
      const b = s.boss!;
      const me = b.unit!;
      const api = bossApi(s, die(10));
      const seen: string[] = [];
      const named: string[] = [];
      const look = () => {
        const rule = BOSS_RULES[kind].look(s, b);
        named.push(rule);
        const drawn = bossLook(viewOf(s), me);
        expect(drawn, `${kind} at ${s.units[me].hp} HP, phase ${b.phase}, next ${b.next}`).toBe(rule in BOSS_LOOKS[kind] ? rule : "base");
        seen.push(drawn);
      };
      const cross = (p: 2 | 3) => { while ((b.next ?? b.phase) < p && s.units[me].hp > 1) api.hurt(1); };
      const begin = () => { if (b.next) { b.phase = b.next; delete b.next; } }; // its next turn, as the engine begins it
      look();
      cross(2); look();
      begin(); look();
      cross(3); look();
      begin(); look();
      if (kind === "cairnking") { s.units[me].effects = [{ kind: "dazed", by: me, turns: 1 }]; look(); }
      expect(seen, kind).toEqual(WALK[kind]);
      // A look a rule names that the art doesn't have is the Undertow's phase 3 alone, and it fell back to base.
      const missing = [...new Set(named)].filter((n) => !(n in BOSS_LOOKS[kind]));
      expect(missing, kind).toEqual(kind === "undertow" ? ["phase3"] : []);
    }
  });

  it("base for a unit that isn't a boss, a unit that isn't there, a view with no boss, and an unknown look's rows", () => {
    const s = risen("cairnking");
    const v = viewOf(s);
    expect(bossLook(v, 0)).toBe("base"); // the knight
    expect(bossLook(v, 99)).toBe("base");
    const { boss: _gone, ...noBoss } = v;
    expect(bossLook(noBoss as ArenaView, s.boss!.unit!)).toBe("base");
    expect(bossLookRows("corvin", "nonsense")).toBe(BOSS_LOOKS.corvin.base);
    expect(bossLookRows("corvin", undefined)).toBe(BOSS_LOOKS.corvin.base);
    expect(bossLookRows("corvin", "toString")).toBe(BOSS_LOOKS.corvin.base);
    // A regular standing as if it were the boss's unit number is never drawn as a boss.
    const u: ArenaUnit = { ...s.units[0] };
    expect(bossLook({ units: [u], boss: v.boss }, 0)).toBe("base");
  });
});
