// What: the Undertow's own rules (src/arena/bosses/undertow.ts; Juno's design and its two revisions, card #8): both shores
// against the doc's maps, which shore he marks, what a tide does to the ground, the Pull and what stops it, the Drowned
// Lantern used and left alone, the gate, one heal a turn at most, and the fairness rule over many seeded positions.
// Why: his marks are the whole board's shape, so a wrong hex here is an unfair death there.
// How to tell it works: `npx vitest run test/arena-boss-undertow.test.ts` (in packages/shared).
// What makes it stale: a change to the design doc, the Flooded Hall's grid, or the contract.
import { describe, expect, it } from "vitest";
import {
  ARENA_HEROES, ARENA_MAPS, BOSS_RULES, HEX_DIRECTIONS, actHero, arenaText, axialToOffset, bossApi, currentUnit, hexDistance, hexKey, legalFor,
  logWords, offsetToAxial as cr, pathCosts, playBotTurn, startArena, statsIn, statsOf, tileAt,
  type ArenaLogEntry, type ArenaState, type Draw, type HeroKind, type Hex,
} from "../src/index.js";

const MAP = ARENA_MAPS["flooded-hall"];
/** Every d20 shows `face`; any other die its lowest. */
const die = (face: number): Draw => (n) => (n === 20 ? face - 1 : 0);
function seeded(seed: number): Draw {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}
type At = [number, number];
const off = (hs: readonly Hex[]) => hs.map((h) => { const o = axialToOffset(h); return `${o.col},${o.row}`; }).sort();

/** The doc's two maps, read from its "real grid" revision. His own hex, (6,4), is never marked, so south is 10. */
const NORTH = ["3,1", "4,1", "3,2", "4,2", "5,2", "6,2", "7,2", "2,3", "3,3", "4,3", "6,3", "7,3"].sort();
const SOUTH = ["3,4", "4,4", "5,4", "7,4", "3,5", "4,5", "5,5", "6,5", "5,6", "6,6"].sort();
const POOL: At[] = [[4, 2], [5, 2], [3, 3], [4, 3], [6, 3], [4, 4], [5, 4], [6, 4], [5, 5]];
const LANTERN = cr(4, 3);
/** His home in the doc's maps. */
const U: At = [6, 4];

/** He stands at `him`, the heroes where asked with their full HP, round 2 begun, the first hero to act. */
function hall(kinds: HeroKind[], at: At[], him: At, o: { phase?: 1 | 2 | 3; call?: boolean; special?: "tide" | "pull"; lantern?: boolean; hide?: boolean } = {}): ArenaState {
  const s = startArena(kinds.map((kind, i) => ({ kind, name: `H${i}` })), die(10), "flooded-hall", { boss: true });
  for (const u of s.units) if (u.side === "monster") { u.down = true; u.hp = 0; }
  kinds.forEach((_, i) => { const u = s.units[i]; delete u.down; delete u.effects; Object.assign(u, cr(1, [1, 2, 3, 4, 6][i]), { hp: statsOf(u).hp }); });
  s.order = [...s.units.keys()]; s.at = 0; s.moved = false; s.round = 1; s.status = "playing";
  kinds.forEach((_, i) => actHero(s, i, "wait", undefined, die(10)));
  expect(s.boss!.status).toBe("up");
  Object.assign(boss(s), cr(...him));
  kinds.forEach((_, i) => Object.assign(s.units[i], cr(...at[i])));
  s.boss!.phase = o.phase ?? 1;
  s.boss!.memo = { call: o.call ?? true, ...(o.special ? { special: o.special } : {}) };
  if (o.lantern) bossApi(s, die(10)).prop("lantern", [LANTERN]);
  // Nobody to walk to: he stays where he is put (a tide is never aimed, so it comes all the same).
  if (o.hide) kinds.forEach((_, i) => { s.units[i].effects = [{ kind: "hidden", by: i, turns: 99 }]; });
  s.log = [];
  return s;
}
const boss = (s: ArenaState) => s.units[s.boss!.unit!];
const wait = (s: ArenaState, d: Draw = die(10)) => actHero(s, currentUnit(s)!, "wait", undefined, d);
/** Every hero waits: he takes his turn. */
const turn = (s: ArenaState, d: Draw = die(10)) => { const r = s.round; while (s.status === "playing" && s.round === r) wait(s, d); };
const of = <K extends ArenaLogEntry["t"]>(s: ArenaState, t: K) => s.log.filter((e): e is Extract<ArenaLogEntry, { t: K }> => e.t === t);
const lashes = (s: ArenaState) => of(s, "attack").filter((e) => e.action === "lash").length;
const mends = (s: ArenaState) => of(s, "harm").filter((e) => e.cause === "mend");
const cost = (s: ArenaState, from: At, to: At) => {
  const t = JSON.parse(JSON.stringify(s)) as ArenaState;
  Object.assign(t.units[0], cr(...from));
  return pathCosts(t, 0).get(hexKey(cr(...to)))?.cost;
};

describe("Rising Tide", () => {
  it("north: the doc's 12 hexes, when more heroes stand in rows 1 to 3", () => {
    const s = hall(["wizard", "knight", "cleric"], [[3, 1], [7, 2], [8, 6]], U, { hide: true });
    turn(s);
    expect(s.boss!.marks.map((m) => m.kind)).toEqual(["tide"]);
    expect(off(s.boss!.marks[0].hexes)).toEqual(NORTH);
  });

  it("south: the doc's 11 hexes less his own, when more heroes stand in rows 4 to 7", () => {
    const s = hall(["cleric", "rogue", "knight"], [[5, 6], [1, 4], [8, 3]], U, { hide: true });
    turn(s);
    expect(off(s.boss!.marks[0].hexes)).toEqual(SOUTH);
  });

  it("his own hex is left out wherever he stands", () => {
    const s = hall(["wizard"], [[2, 2]], [6, 3], { hide: true });
    turn(s);
    expect(off(s.boss!.marks[0].hexes)).toEqual(NORTH.filter((h) => h !== "6,3"));
  });

  it("a tide, then a lash, then a tide; no lash on the turn he calls, nor on one where the tide hit", () => {
    const s = hall(["knight"], [[8, 4]], U); // in reach, dry, off the south shore
    turn(s);
    expect([s.boss!.marks.length, lashes(s)]).toEqual([1, 0]);
    turn(s);
    expect([s.boss!.marks.length, lashes(s)]).toEqual([0, 1]);
    turn(s);
    expect([s.boss!.marks.length, lashes(s)]).toEqual([1, 1]);
    Object.assign(s.units[0], cr(7, 4));
    const hp = s.units[0].hp;
    turn(s);
    expect([s.units[0].hp, lashes(s)]).toEqual([hp - 2, 1]);
  });

  it("2 to whoever stands in it, and the shore costs 2 until his next turn", () => {
    const s = hall(["knight", "cleric"], [[5, 6], [8, 6]], U, { hide: true });
    expect(cost(s, [4, 6], [5, 6])).toBe(1);
    turn(s);
    const hp = s.units.slice(0, 2).map((u) => u.hp);
    turn(s);
    expect(s.units.slice(0, 2).map((u) => u.hp)).toEqual([hp[0] - 2, hp[1]]);
    expect(off(s.boss!.ground!.map((g) => g.hex))).toEqual(SOUTH);
    expect(s.boss!.ground!.every((g) => g.kind === "flooded")).toBe(true);
    Object.assign(s.units[0], cr(1, 1));
    expect(cost(s, [4, 6], [5, 6])).toBe(2);
    turn(s);
    expect(s.boss!.ground).toBeUndefined();
    expect(cost(s, [4, 6], [5, 6])).toBe(1);
  });

  it("the fuller shore isn't fair: the other; neither is: a lash", () => {
    // (4,1) is in the north mark; its only ways out within 3 are (2,1), (1,1) and (2,2), and a friend stands on each.
    const s = hall(["knight", "cleric", "wizard", "rogue", "ranger"], [[4, 1], [2, 1], [1, 1], [2, 2], [8, 6]], U, { hide: true });
    turn(s);
    expect(off(s.boss!.marks[0].hexes)).toEqual(SOUTH);
    // Fire on every hex neither tide would mark: nobody in either shore has a way out.
    const t = hall(["knight", "cleric"], [[4, 1], [5, 6]], U);
    const api = bossApi(t, die(10));
    const shores = new Set([...NORTH, ...SOUTH]);
    api.ground("burning", api.hexes().filter((h) => !shores.has(off([h])[0])), 5);
    turn(t);
    expect(t.boss!.marks).toEqual([]);
    expect(lashes(t)).toBe(1);
  });

  it("phase 1: he heals 1 ending a turn in water, once a tide, and not on dry floor", () => {
    const s = hall(["knight"], [[1, 1]], U, { hide: true });
    boss(s).hp = 14;
    turn(s); // calls: 15
    expect(boss(s).hp).toBe(15);
    turn(s); // the same tide lands: no second
    expect(boss(s).hp).toBe(15);
    turn(s);
    expect(boss(s).hp).toBe(16);
    const t = hall(["knight"], [[1, 1]], [8, 4], { hide: true });
    boss(t).hp = 14;
    turn(t); turn(t);
    expect(boss(t).hp).toBe(14);
  });
});

describe("Undertow Pull", () => {
  /** He walks (2,6) to (4,6) and calls the lane to the hero at (7,6). */
  const called = (more: HeroKind[] = [], at: At[] = []) => {
    const s = hall(["knight", ...more], [[7, 6], ...at], [2, 6], { phase: 2, special: "pull" });
    s.boss!.phase = 2;
    turn(s);
    expect(off([boss(s)])).toEqual(["4,6"]);
    return s;
  };

  it("marks the straight lane from the hero to him, up to 3 hexes, and drags the hero 2 along it, unhurt", () => {
    const s = called();
    const m = s.boss!.marks[0];
    expect(m).toMatchObject({ kind: "pull", target: 0, dir: 1 });
    expect(m.hexes).toEqual([cr(7, 6), cr(6, 6), cr(5, 6)]);
    const hp = s.units[0].hp;
    turn(s);
    expect(s.units[0]).toMatchObject({ ...cr(5, 6), hp });
    expect(of(s, "move").at(-1)).toMatchObject({ unit: 0, how: "pull" });
    expect(lashes(s)).toBe(0); // it caught someone: no lash
  });

  it("a hero who left the lane is left alone, and he may lash", () => {
    const s = called();
    Object.assign(s.units[0], cr(6, 5)); // two hexes off him, beside the lane
    turn(s);
    expect(s.units[0]).toMatchObject(cr(6, 5));
    expect(lashes(s)).toBe(1);
  });

  it("stops at a unit: one step short of a friend, or not at all behind one", () => {
    const s = called(["cleric"], [[9, 2]]);
    Object.assign(s.units[1], cr(5, 6));
    turn(s);
    expect(s.units[0]).toMatchObject(cr(6, 6));
    const t = called(["cleric"], [[9, 2]]);
    Object.assign(t.units[1], cr(6, 6));
    turn(t);
    expect(t.units[0]).toMatchObject(cr(7, 6));
    expect(lashes(t)).toBe(1); // it moved nobody
  });

  it("no lane over the pit, through a pillar, to a hero beside him, or past 3: he calls the tide instead", () => {
    const tries: [At, HeroKind[], At[]][] = [
      [[6, 3], ["knight"], [[4, 3]]], // the pit (5,3) between
      [[7, 5], ["cleric", "knight"], [[6, 5], [9, 5]]], // the pillar (8,5) between; the cleric holds him there
      [[6, 4], ["knight"], [[7, 4]]], // beside him
      [[5, 6], ["cleric", "knight"], [[4, 6], [9, 6]]], // 4 away
    ];
    for (const [him, kinds, at] of tries) {
      const s = hall(kinds, at, him, { phase: 2, special: "pull" });
      turn(s);
      expect(off([boss(s)]), `${him}`).toEqual([`${him}`]);
      expect(s.boss!.marks.map((m) => m.kind), `${him}`).toEqual(["tide"]);
    }
  });

  it("never aimed at a vanished hero", () => {
    const s = hall(["rogue"], [[7, 6]], [4, 6], { phase: 2, special: "pull", hide: true });
    turn(s);
    expect(s.boss!.marks.map((m) => m.kind)).toEqual(["tide"]);
  });

  it("pull and tide by turns, one mark at a time, never the two on one turn", () => {
    const s = hall(["knight", "cleric"], [[9, 6], [1, 1]], U, { phase: 2, special: "pull" });
    for (const u of s.units.slice(0, 2)) { u.maxHp = 900; u.hp = 900; }
    const kinds: string[] = [];
    for (let i = 0; i < 12; i++) {
      Object.assign(boss(s), cr(6, 6)); Object.assign(s.units[0], cr(9, 6)); Object.assign(s.units[1], cr(5, 6)); // the cleric holds him there
      const before = s.boss!.marks.map((m) => m.kind);
      turn(s, die(2));
      const after = s.boss!.marks.map((m) => m.kind);
      expect(before.length + after.length).toBeLessThanOrEqual(1);
      kinds.push(...after);
    }
    expect(kinds).toEqual(["pull", "tide", "pull", "tide", "pull", "tide"]);
  });
});

describe("phase 2: the Drowned Lantern", () => {
  it("planted at (4,3) as the phase begins; he heals 1 at the end of every turn, dry or wet, never 2", () => {
    const s = hall(["knight"], [[1, 1]], U, { hide: true, call: false });
    bossApi(s, die(10)).hurt(7); // 18 HP: 11
    expect(s.boss!.props).toBeUndefined();
    turn(s);
    expect(s.boss!.props).toEqual([{ key: "lantern", hex: LANTERN }]);
    expect(boss(s).hp).toBe(12);
    Object.assign(boss(s), cr(8, 4)); // dry
    turn(s);
    expect(boss(s).hp).toBe(13);
    expect(mends(s).map((e) => e.amount)).toEqual([-1, -1]);
  });

  it("while it burns the tide is the Lantern Tide: the same hexes, 4, and the flood a round longer", () => {
    const s = hall(["knight"], [[5, 6]], U, { phase: 2, special: "tide", lantern: true, hide: true });
    turn(s);
    const m = s.boss!.marks[0];
    expect(m.kind).toBe("lanterntide");
    expect(off(m.hexes)).toEqual(SOUTH);
    expect(arenaText(s, 1)).toContain("It does 4 without a roll.");
    const hp = s.units[0].hp;
    turn(s);
    expect(s.units[0].hp).toBe(hp - 4);
    Object.assign(s.units[0], cr(1, 1)); // the next tide goes north, and this shore is left to dry
    turn(s);
    expect(cost(s, [4, 6], [5, 6])).toBe(2);
    turn(s);
    expect(cost(s, [4, 6], [5, 6])).toBe(1);
  });

  it("he never stands on it, and steps off it if he is there when it is planted", () => {
    const s = hall(["knight"], [[2, 3]], [4, 3], { phase: 1, call: false });
    bossApi(s, die(10)).hurt(7);
    turn(s, die(2));
    expect(hexKey(boss(s))).not.toBe(hexKey(LANTERN));
    for (let seed = 1; seed <= 60; seed++) {
      const d = seeded(seed);
      const t = hall(["knight", "cleric"], [[2, 3], [3, 2]], [5, 4], { phase: 2, lantern: true });
      for (let i = 0; i < 6; i++) {
        const free = [[1, 3], [2, 2], [2, 3], [2, 4], [3, 2], [3, 1], [1, 4]] as At[];
        const a = d(free.length);
        t.units.slice(0, 2).forEach((u, k) => { u.hp = u.maxHp = 500; Object.assign(u, cr(...free[(a + k) % free.length])); });
        if (t.units.slice(0, 2).some((u) => hexKey(u) === hexKey(boss(t)))) break;
        turn(t, d);
        expect(hexKey(boss(t)), `seed ${seed}`).not.toBe(hexKey(LANTERN));
      }
    }
  });

  it("drowned: 4 to him, no more healing, his next special lost, the one after it plain", () => {
    const s = hall(["knight"], [[4, 3]], [8, 4], { phase: 2, special: "tide", lantern: true });
    boss(s).maxHp = 60; boss(s).hp = 40;
    expect(legalFor(s)!.use).toEqual({ key: "lantern", label: "Drown the lantern" });
    expect(actHero(s, 0, "use", undefined, die(2))).toBeNull(); // his turn follows at once: the tide he'd have called is lost
    expect(boss(s).hp).toBe(36);
    expect(s.units[0].dealt).toBe(4);
    expect(s.boss!.marks).toEqual([]);
    expect(of(s, "mark")).toHaveLength(0);
    expect(s.boss!.props).toEqual([{ key: "lantern", hex: LANTERN, spent: true }]);
    const called: string[] = [];
    for (let i = 0; i < 6; i++) { Object.assign(s.units[0], cr(1, 1)); turn(s, die(2)); called.push(...s.boss!.marks.map((m) => m.kind)); }
    expect(boss(s).hp).toBe(36);
    expect(mends(s)).toEqual([]);
    expect(called.length).toBeGreaterThan(1);
    expect(called).not.toContain("lanterntide");
  });

  it("drowned with a tide already called: it still lands as marked, at 4, and the next call is the one lost", () => {
    const s = hall(["knight", "cleric"], [[4, 3], [5, 6]], U, { phase: 2, special: "tide", lantern: true, hide: true });
    Object.assign(s.units[0], cr(9, 6));
    turn(s);
    expect(s.boss!.marks[0].kind).toBe("lanterntide");
    Object.assign(s.units[0], LANTERN);
    const hp = s.units[1].hp;
    actHero(s, 0, "use", undefined, die(10));
    expect(s.boss!.marks).toHaveLength(1);
    wait(s);
    expect(s.units[1].hp).toBe(hp - 4);
    turn(s);
    expect(s.boss!.marks).toEqual([]); // lost
    turn(s); turn(s);
    expect(s.boss!.marks).toHaveLength(1); // back to his rhythm
  });

  it("the blow can fell him", () => {
    const s = hall(["knight"], [[4, 3]], [8, 4], { phase: 2, lantern: true });
    boss(s).hp = 4;
    actHero(s, 0, "use", undefined, die(10));
    expect([s.status, s.boss!.status]).toEqual(["won", "down"]);
  });
});

describe("phase 3: the gate", () => {
  it("a round dry: every water hex costs 1, he is at defence 11, still, and then the water is back", () => {
    const s = hall(["knight"], [[8, 4]], U, { phase: 2, call: false, lantern: true });
    bossApi(s, die(10)).ground("flooded", [cr(5, 6), cr(5, 5)], 3); // an old flood runs out with the rest
    boss(s).hp = 5;
    bossApi(s, die(10)).hurt(1);
    expect(s.boss!.next).toBe(3);
    turn(s);
    expect(s.boss!.phase).toBe(3);
    expect(statsIn(s, s.boss!.unit!).defense).toBe(11);
    expect([lashes(s), off([boss(s)])[0], boss(s).hp]).toEqual([0, "6,4", 4]); // no lash, no step, no heal
    expect(s.boss!.props).toEqual([{ key: "lantern", hex: LANTERN, spent: true }]);
    for (const [from, to] of [[[3, 2], [4, 2]], [[6, 2], [5, 2]], [[2, 3], [3, 3]], [[3, 3], [4, 3]], [[7, 3], [6, 3]], [[3, 4], [4, 4]], [[4, 4], [5, 4]], [[4, 5], [5, 5]], [[4, 6], [5, 6]]] as [At, At][]) {
      expect(cost(s, from, to), `${to}`).toBe(1);
    }
    Object.assign(s.units[0], cr(4, 4)); // a hero of speed 4 crosses the pool dry
    expect(legalFor(s)!.moves.find((m) => hexKey(m) === hexKey(LANTERN))!.cost).toBe(1);
    Object.assign(s.units[0], cr(1, 1));
    turn(s, die(2));
    expect(s.boss!.ground).toBeUndefined();
    expect(statsIn(s, s.boss!.unit!).defense).toBe(13);
    expect(cost(s, [3, 2], [4, 2])).toBe(2);
  });

  it("once only; after it the plain tide and the pull by turns, and he never heals again", () => {
    const s = hall(["knight", "cleric"], [[9, 6], [5, 6]], [6, 6], { phase: 1, call: false });
    for (const u of s.units.slice(0, 2)) { u.maxHp = 900; u.hp = 900; }
    bossApi(s, die(10)).hurt(boss(s).hp - 4);
    const said: string[] = [];
    const kinds: string[] = [];
    let drained = 0;
    for (let i = 0; i < 12; i++) {
      Object.assign(boss(s), cr(6, 6)); Object.assign(s.units[0], cr(9, 6)); Object.assign(s.units[1], cr(5, 6));
      s.log = [];
      turn(s, die(2));
      if (s.boss!.ground?.some((g) => g.kind === "drained")) drained++;
      kinds.push(...s.boss!.marks.map((m) => m.kind));
      said.push(...of(s, "say").map((e) => e.text));
      expect(mends(s)).toEqual([]);
    }
    expect(drained).toBe(1);
    expect(said).toHaveLength(1);
    expect(new Set(kinds)).toEqual(new Set(["pull", "tide"]));
    kinds.slice(1).forEach((k, i) => expect(k).not.toBe(kinds[i]));
    expect(boss(s).hp).toBe(4);
  });

  it("a phase crossed with a mark pending: it lands as marked, nothing new that turn, then the lantern", () => {
    const s = hall(["knight", "cleric"], [[5, 6], [8, 6]], U, { hide: true });
    turn(s);
    const was = JSON.stringify(s.boss!.marks[0]);
    bossApi(s, die(10)).hurt(10); // 26 HP: 16
    expect([JSON.stringify(s.boss!.marks[0]), s.boss!.next]).toEqual([was, 2]);
    const hp = s.units[0].hp;
    turn(s);
    expect(s.units[0].hp).toBe(hp - 2);
    expect([s.boss!.phase, s.boss!.marks, s.boss!.props]).toEqual([1, [], undefined]);
    turn(s);
    expect([s.boss!.phase, s.boss!.props?.length]).toEqual([2, 1]);
    expect(s.boss!.marks).toHaveLength(1);
  });

  it("both phases in one blow: no lantern is planted, the gate opens", () => {
    const s = hall(["knight"], [[1, 1]], U, { hide: true });
    turn(s); // a tide is called
    bossApi(s, die(10)).hurt(14);
    expect(of(s, "phase").map((e) => e.phase)).toEqual([2, 3]);
    turn(s);
    expect(of(s, "land")).toHaveLength(1);
    turn(s);
    expect([s.boss!.phase, s.boss!.props, s.boss!.marks]).toEqual([3, undefined, []]);
    expect(s.boss!.ground!.map((g) => g.kind)).toEqual(POOL.map(() => "drained"));
  });

  it("drowned as he crosses into phase 3: the gate still opens, and the lost special is the one after it", () => {
    const s = hall(["knight"], [[4, 3]], [8, 4], { phase: 2, lantern: true });
    boss(s).hp = 8;
    actHero(s, 0, "use", undefined, die(2));
    expect([s.boss!.phase, statsIn(s, s.boss!.unit!).defense]).toEqual([3, 11]);
    Object.assign(s.units[0], cr(1, 1));
    turn(s, die(2));
    expect(s.boss!.marks).toEqual([]);
    expect(of(s, "mark")).toEqual([]);
  });
});

describe("over many seeded positions", () => {
  it("every hero in a mark can step out within 3 when it is called; tides are one shore, pulls are straight and open", () => {
    const seen: Record<string, number> = {};
    const open = MAP.rows.flatMap((line, r) => [...line].flatMap((ch, c) => (".~+".includes(ch) ? [[c, r] as At] : [])));
    for (let seed = 1; seed <= 600; seed++) {
      const draw = seeded(seed);
      const n = 1 + draw(5);
      const phase = (1 + draw(3)) as 1 | 2 | 3;
      const spots: At[] = [];
      while (spots.length < n + 1) { const p = open[draw(open.length)]; if (!spots.some((x) => x[0] === p[0] && x[1] === p[1])) spots.push(p); }
      const s = hall(Array.from({ length: n }, () => ARENA_HEROES[draw(ARENA_HEROES.length)]), spots.slice(1), spots[0],
        { phase, special: draw(2) ? "pull" : "tide", lantern: phase === 2 });
      for (const u of s.units.slice(0, n)) { u.maxHp = 500; u.hp = 500; }
      turn(s, draw);
      expect(s.boss!.marks.length, `seed ${seed}`).toBeLessThanOrEqual(1);
      const occ = new Set(s.units.filter((u) => !u.down).map(hexKey));
      for (const m of s.boss!.marks) {
        seen[m.kind] = (seen[m.kind] ?? 0) + 1;
        const all = new Set(m.hexes.map(hexKey));
        expect(all.has(hexKey(boss(s)))).toBe(false);
        for (const h of m.hexes) expect(["floor", "water", "door"]).toContain(tileAt(MAP, h));
        if (m.kind === "pull") {
          const t = s.units[m.target!];
          expect(m.hexes[0]).toEqual({ q: t.q, r: t.r });
          const d = HEX_DIRECTIONS[m.dir!];
          const end = [...m.hexes, { q: boss(s).q, r: boss(s).r }];
          end.slice(1).forEach((h, i) => expect(h).toEqual({ q: end[i].q + d.q, r: end[i].r + d.r }));
          expect(m.hexes.length).toBeGreaterThanOrEqual(2);
          expect(m.hexes.length).toBeLessThanOrEqual(3);
        } else {
          const mine = off([boss(s)])[0];
          const north = axialToOffset(m.hexes[0]).row <= 3;
          expect(off(m.hexes)).toEqual((north ? NORTH : [...SOUTH, "6,4"].sort()).filter((h) => h !== mine));
        }
        s.units.slice(0, n).forEach((u, i) => {
          if (!all.has(hexKey(u))) return;
          const out = [...pathCosts(s, i, 3).keys()].some((k) => !all.has(k) && !occ.has(k));
          expect(out, `seed ${seed}: hero ${i}`).toBe(true);
        });
      }
    }
    for (const k of ["tide", "lanterntide", "pull"]) expect(seen[k], k).toBeGreaterThan(20);
  }, 60_000);

  it("whole seeded bot games, 1 to 5 heroes, end; one heal a turn at most, none after the gate; every phase is seen", () => {
    const phases = new Set<number>();
    const ended = new Set<string>();
    let used = 0;
    for (let n = 1; n <= 5; n++) {
      for (let seed = 1; seed <= 12; seed++) {
        const draw = seeded(seed * 10 + n);
        const s = startArena(Array.from({ length: n }, (_, i) => ({ kind: ARENA_HEROES[(seed + i) % ARENA_HEROES.length], name: `H${i}` })), draw, "flooded-hall", { boss: true });
        let gate = false;
        for (let k = 0; k < 600 && s.status === "playing"; k++) {
          const from = s.seq;
          playBotTurn(s, draw);
          const fresh = s.log.filter((e) => e.n >= from);
          const healed = fresh.filter((e) => e.t === "harm" && e.cause === "mend");
          expect(healed.length, `${n} heroes, seed ${seed}`).toBeLessThanOrEqual(1);
          if (gate) expect(healed).toEqual([]);
          if (s.boss?.phase === 3) gate = true;
          used += fresh.filter((e) => e.t === "use").length;
          for (const e of fresh) expect(logWords(s, e)).not.toMatch(/undefined|NaN|lanterntide/);
          if (s.boss?.status === "up") phases.add(s.boss.phase);
          arenaText(s, 1);
        }
        expect(s.status, `${n} heroes, seed ${seed}`).not.toBe("playing");
        ended.add(s.status);
      }
    }
    expect([...phases].sort()).toEqual([1, 2, 3]);
    expect(used).toBeGreaterThan(0);
    expect([...ended].sort()).toEqual(["lost", "won"]);
  }, 120_000);
});

describe("his words", () => {
  it("the brief names the lantern, and no line has an em dash", () => {
    const r = BOSS_RULES.undertow;
    expect(r.brief).toContain("lantern");
    expect(r.specials.lanterntide).toMatchObject({ damage: 4 });
    expect(JSON.stringify(r)).not.toMatch(/—/);
    expect(hexDistance(LANTERN, cr(...U))).toBe(2);
  });
});
