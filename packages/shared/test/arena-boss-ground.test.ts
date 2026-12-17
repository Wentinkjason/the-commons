// What: burning ground where it meets the rest of the engine (card #8, 2026-12-17; found building Corvin, the first boss
// to light any): a jump into the fire says so, a Borrow Bones skeleton the fire fells doesn't strike, one that stands in
// it burns, and a beaten boss's fire hurts nobody.
// Why apart from arena-boss.test.ts: that file is every boss's engine; this is the one ground that hurts.
// How to tell it works: `npx vitest run test/arena-boss-ground.test.ts` (in packages/shared).
// What makes it stale: a second kind of ground that hurts; a summon of a new kind.
import { describe, expect, it } from "vitest";
import {
  actHero, bossApi, hexKey, legalFor, moveHero, offsetToAxial as cr, startArena, statsOf, type ArenaState, type Draw, type HeroKind,
} from "../src/index.js";
import { summon } from "../src/arena/turns.js";

const die = (face: number): Draw => (n) => (n === 20 ? face - 1 : 0);

/** Corvin is up at `boss`, the heroes where asked, the first to act. */
function fire(kinds: HeroKind[], at: [number, number][], boss: [number, number]): ArenaState {
  const s = startArena(kinds.map((kind, i) => ({ kind, name: `H${i}` })), die(10), "ashen-stacks", { boss: true });
  for (const u of s.units) if (u.side === "monster") { u.down = true; u.hp = 0; }
  kinds.forEach((_, i) => { const u = s.units[i]; delete u.down; delete u.effects; Object.assign(u, cr(1, 1 + i), { hp: statsOf(u).hp }); });
  s.order = [...s.units.keys()]; s.at = 0; s.moved = false; s.round = 1; s.status = "playing";
  kinds.forEach((_, i) => actHero(s, i, "wait", undefined, die(10)));
  expect(s.boss!.status).toBe("up");
  Object.assign(s.units[s.boss!.unit!], cr(...boss));
  kinds.forEach((_, i) => Object.assign(s.units[i], cr(...at[i])));
  s.log = [];
  return s;
}
/** Bones for hero 0, raised at `at` on an earlier turn. */
function bones(s: ArenaState, at: [number, number]): number {
  const corpse = s.units.findIndex((u) => u.side === "monster" && u.down);
  Object.assign(s.units[corpse], cr(...at));
  const i = summon(s, { kind: "skeleton", by: 0, of: corpse, ability: "bones", control: "caster", acts: 3, withCaster: true });
  delete s.units[i].summon!.fresh;
  return i;
}
const blows = (s: ArenaState, unit: number) => s.log.filter((e) => e.t === "attack" && e.unit === unit).length;

describe("burning ground and the rest of the engine", () => {
  it("a Blink into the fire is lit as one that burns, and one beside it isn't", () => {
    const s = fire(["wizard"], [[2, 4]], [10, 4]);
    bossApi(s, die(10)).ground("burning", [cr(3, 4)], 1);
    expect(actHero(s, 0, "blink", undefined, die(10))).toBeNull();
    const lit = (c: number, r: number) => legalFor(s)!.moves.find((m) => hexKey(m) === hexKey(cr(c, r)))!;
    expect(lit(3, 4).burns).toBe(true);
    expect(lit(2, 3).burns).toBeUndefined();
    const hp = s.units[0].hp;
    expect(moveHero(s, 0, cr(3, 4), die(10))).toBeNull();
    expect(s.units[0].hp).toBe(hp - 2);
  });

  it("a skeleton the fire fells on its way doesn't strike", () => {
    const s = fire(["necromancer"], [[1, 1]], [8, 4]);
    const k = bones(s, [5, 4]);
    s.units[k].hp = 2;
    bossApi(s, die(10)).ground("burning", [1, 2, 3, 4, 5, 6, 7].map((r) => cr(6, r)).concat([1, 2, 3, 4, 5, 6, 7].map((r) => cr(7, r))), 1);
    actHero(s, 0, "wait", undefined, die(10));
    expect(s.units[k].down).toBe(true);
    expect(blows(s, k)).toBe(0);
  });

  it("a skeleton that ends its activation standing in the fire burns, once a round", () => {
    const s = fire(["necromancer"], [[1, 1]], [8, 4]);
    const k = bones(s, [7, 4]); // beside him: it doesn't walk
    bossApi(s, die(10)).ground("burning", [cr(7, 4)], 1);
    actHero(s, 0, "wait", undefined, die(2));
    expect(s.log.filter((e) => e.t === "harm" && e.unit === k && e.cause === "burning")).toHaveLength(1);
  });

  it("the blow that beats him puts the fire out: the winner standing in it isn't hurt", () => {
    const s = fire(["knight"], [[9, 4]], [10, 4]);
    s.units[s.boss!.unit!].hp = 1;
    s.units[0].hp = 2;
    bossApi(s, die(10)).ground("burning", [cr(9, 4)], 1);
    expect(actHero(s, 0, "attack", s.boss!.unit, die(20))).toBeNull();
    expect([s.status, s.units[0].hp, s.units[0].down]).toEqual(["won", 2, undefined]);
  });
});
