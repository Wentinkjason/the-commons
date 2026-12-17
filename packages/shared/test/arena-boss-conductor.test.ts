// What: the Conductor's own rules (src/arena/bosses/conductor.ts; Scout's design, card #8): each special's exact hexes and
// what it does, the bridge switches, the carriage and the landing, the sweep that follows the party, shrinking a mark
// nobody could leave, the turn of rest between warnings, the walk and punch on a landing that hit nobody (12/17) and its
// edges (the carriage, dazed, slowed, a shield), phases crossed with a mark pending and both at once, and the
// fairness rule over many seeded positions and whole bot games.
// Why: his floor is the whole fight; a hex wrong, or a warning with no way out, is a hit nobody could have avoided.
// How to tell it works: `npx vitest run test/arena-boss-conductor.test.ts` (in packages/shared).
// What makes it stale: a change to the design doc, the Last Stop's tiles, or the contract.
import { describe, expect, it } from "vitest";
import {
  ARENA_HEROES, ARENA_MAPS, ARENA_SENTENCES, BOSS_EXIT, HEX_DIRECTIONS, actHero, arenaText, axialToOffset, bossApi, currentUnit, hexDistance, hexKey, legalFor,
  logWords, moveHero, offsetToAxial as cr, pathCosts, playBotTurn, startArena, statsIn, statsOf, tileAt, type ArenaLogEntry, type ArenaState, type Draw,
  type HeroKind, type Hex,
} from "../src/index.js";

const MAP = ARENA_MAPS["last-stop"];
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
const off = (hs: readonly Hex[]) => hs.map((h) => { const o = axialToOffset(h); return `${o.col},${o.row}`; });

type At = [number, number];
/** Each phase's own first call is behind him: from here the sweep rule holds. */
const REPEATS = { changed: true, final: true };
/** He stands at `boss`, the heroes where asked; `rested`: he has had his ordinary turn, so his next may be a warning. */
function station(kinds: HeroKind[], at: At[], boss: At, o: { phase?: 1 | 2 | 3; rested?: boolean; memo?: Record<string, boolean> } = {}): ArenaState {
  const s = startArena(kinds.map((kind, i) => ({ kind, name: `H${i}` })), die(10), "last-stop", { boss: true });
  for (const u of s.units) if (u.side === "monster") { u.down = true; u.hp = 0; }
  kinds.forEach((_, i) => { const u = s.units[i]; delete u.down; delete u.effects; Object.assign(u, cr(1, 1 + i), { hp: statsOf(u).hp }); });
  s.order = [...s.units.keys()]; s.at = 0; s.moved = false; s.round = 1; s.status = "playing";
  kinds.forEach((_, i) => actHero(s, i, "wait", undefined, die(10)));
  expect(s.boss!.status).toBe("up");
  Object.assign(s.units[s.boss!.unit!], cr(...boss));
  kinds.forEach((_, i) => Object.assign(s.units[i], cr(...at[i])));
  s.boss!.phase = o.phase ?? 1;
  s.boss!.memo = { ...s.boss!.memo, rested: o.rested ?? true, ...o.memo };
  s.log = [];
  return s;
}
const boss = (s: ArenaState) => s.units[s.boss!.unit!];
const wait = (s: ArenaState, d: Draw = die(10)) => actHero(s, currentUnit(s)!, "wait", undefined, d);
const turn = (s: ArenaState, d: Draw = die(10)) => { const r = s.round; while (s.status === "playing" && s.round === r) wait(s, d); };
const of = <K extends ArenaLogEntry["t"]>(s: ArenaState, t: K) => s.log.filter((e): e is Extract<ArenaLogEntry, { t: K }> => e.t === t);
const punches = (s: ArenaState) => of(s, "attack").filter((e) => e.unit === s.boss!.unit).length;
const marked = (s: ArenaState) => s.boss!.marks.map((m) => [m.kind, off(m.hexes)]);
const defence = (s: ArenaState) => statsIn(s, s.boss!.unit!).defense;
const says = (s: ArenaState) => of(s, "say").map((e) => e.text);
const put = (s: ArenaState, i: number, at: At) => Object.assign(s.units[i], cr(...at));

describe("he stands up", () => {
  it("20 HP and 8 for each hero more, a switch on each bridge, and an ordinary turn first", () => {
    for (let n = 1; n <= 5; n++) {
      const s = station(ARENA_HEROES.slice(0, n), ([[1, 1], [1, 2], [1, 3], [1, 4], [1, 5]] as At[]).slice(0, n), [7, 4], { rested: false });
      expect([boss(s).hp, statsOf(boss(s)).hp]).toEqual([20 + 8 * (n - 1), 20 + 8 * (n - 1)]);
      expect(s.roundLimit).toBe(30);
      expect(s.boss!.props).toEqual([{ key: "switch", hex: cr(6, 3) }, { key: "switch", hex: cr(6, 5) }]);
      turn(s);
      expect(s.boss!.marks).toEqual([]);
      turn(s);
      expect(s.boss!.marks).toHaveLength(1);
    }
  });
});

describe("Ticket Check", () => {
  it("marks (5,4) (6,4) (7,4) on the walkway, his own hex left out; he neither walks nor swings on the warning", () => {
    const s = station(["knight"], [[6, 3]], [8, 4]);
    turn(s);
    expect(marked(s)).toEqual([["ticket", ["5,4", "6,4", "7,4"]]]);
    const t = station(["knight"], [[6, 3]], [7, 4]); // beside him
    turn(t);
    expect(marked(t)).toEqual([["ticket", ["5,4", "6,4"]]]);
    expect(boss(t)).toMatchObject(cr(7, 4));
    expect([punches(t), of(t, "move").length]).toEqual([0, 0]);
  });

  it("lands for 2 on those hexes only, without a swing; then an ordinary turn, then a fresh warning", () => {
    const s = station(["knight", "cleric", "warden"], [[6, 4], [6, 3], [5, 4]], [7, 4]);
    const hp = s.units.map((u) => u.hp);
    turn(s);
    expect(moveHero(s, 0, cr(6, 5))).toBeNull(); // the knight steps out, the warden stays
    turn(s);
    expect(s.units.slice(0, 3).map((u, i) => hp[i] - u.hp)).toEqual([0, 0, 2]);
    expect(of(s, "land").map((e) => e.hit)).toEqual([[2]]);
    expect([punches(s), of(s, "move").filter((e) => e.unit === s.boss!.unit).length]).toEqual([0, 0]);
    expect(s.boss!.marks).toEqual([]);
    turn(s);
    expect(punches(s)).toBe(1);
    expect(s.boss!.marks).toEqual([]);
    turn(s);
    expect(s.boss!.marks).toHaveLength(1);
    expect(punches(s)).toBe(1);
  });
});

describe("a landing that hit nobody (Scout, 12/17: he walks and punches on it)", () => {
  const bossMoves = (s: ArenaState) => of(s, "move").filter((e) => e.unit === s.boss!.unit).length;

  it("he walks and punches on the landing turn; the warning stays swing-free; the beat is unchanged", () => {
    const s = station(["knight"], [[6, 3]], [8, 4]); // off the walkway, two from him
    turn(s);
    expect(marked(s)[0][0]).toBe("ticket");
    expect([punches(s), bossMoves(s)]).toEqual([0, 0]); // the warning
    turn(s);
    expect(of(s, "land").map((e) => e.hit)).toEqual([[]]);
    expect([punches(s), bossMoves(s)]).toEqual([1, 1]); // the landing: walked up to the knight and punched
    turn(s); // the ordinary turn still comes before the next warning
    expect([punches(s), s.boss!.marks.length]).toEqual([2, 0]);
    turn(s);
    expect([punches(s), s.boss!.marks.length]).toEqual([2, 1]);
  });

  it("a landing that hit anyone is his whole turn, even when another hero stands beside him", () => {
    const s = station(["knight", "cleric"], [[6, 4], [8, 3]], [7, 4]);
    turn(s);
    turn(s); // the knight stays in it
    expect(of(s, "land").map((e) => e.hit)).toEqual([[0]]);
    expect([punches(s), bossMoves(s)]).toEqual([0, 0]);
  });

  it("a shield that blocks the whole mark: it hit nobody, so he punches", () => {
    const s = station(["knight"], [[6, 4]], [7, 4]);
    turn(s);
    s.units[0].effects = [{ kind: "shield", by: 0, turns: 2 }];
    turn(s, die(20)); // a 20 on the shield's die blocks the sweep
    expect(of(s, "harm").filter((e) => e.cause === "ticket").map((e) => e.amount)).toEqual([0]);
    expect(punches(s)).toBe(1);
  });

  it("dazed on the landing turn: nothing more; the next turn is an ordinary one, not lost", () => {
    const s = station(["knight"], [[6, 3]], [8, 4]);
    turn(s);
    bossApi(s, die(10)).effect("dazed", 1);
    turn(s);
    expect(of(s, "dazed")).toHaveLength(1);
    expect([punches(s), bossMoves(s)]).toEqual([0, 0]);
    turn(s);
    expect([punches(s), s.boss!.marks.length]).toEqual([1, 0]); // he walks and punches, and calls nothing
    turn(s);
    expect(s.boss!.marks).toHaveLength(1);
  });

  it("slowed on the landing turn: he walks only as far as he can, and punches only who is in reach", () => {
    const s = station(["knight"], [[4, 3]], [8, 4]);
    turn(s);
    bossApi(s, die(10)).effect("pinned", 1);
    turn(s);
    expect([punches(s), bossMoves(s)]).toEqual([0, 0]);
    expect(boss(s)).toMatchObject(cr(8, 4));
  });

  it("a phase crossed with the mark pending: the empty landing still punches, and the new phase waits a turn as before", () => {
    const s = station(["knight"], [[6, 3]], [8, 4]);
    turn(s);
    bossApi(s, die(10)).hurt(7);
    turn(s);
    expect([s.boss!.phase, punches(s)]).toEqual([1, 1]);
    turn(s);
    expect([s.boss!.phase, s.boss!.marks.length]).toEqual([2, 0]);
    turn(s);
    expect(marked(s)[0][0]).toBe("platform");
  });

  it("Final Call on nobody: open, and he punches on it", () => {
    const s = station(["knight"], [[10, 7]], [10, 5], { phase: 3, memo: { changed: true } });
    turn(s);
    expect(marked(s)[0][0]).toBe("finalcall");
    turn(s);
    expect([defence(s), punches(s)]).toEqual([10, 1]);
  });

  it("a warning skipped for want of a way out is an ordinary turn, as before (one punch, no second)", () => {
    const s = station(["knight", "cleric"], [[5, 4], [4, 4]], [6, 4], { phase: 2, memo: REPEATS });
    turn(s);
    expect([s.boss!.marks.length, punches(s)]).toEqual([0, 1]);
  });
});

describe("the bridge switches", () => {
  it("one payout a warning: 2 defence off until his next ordinary turn, and the sweep still lands", () => {
    const s = station(["knight", "cleric", "warden"], [[6, 3], [6, 5], [5, 4]], [7, 4]);
    expect(actHero(s, 0, "use", undefined, die(10))).toBe(ARENA_SENTENCES.nothingToUse); // no warning, nothing to throw
    turn(s);
    const hp = s.units[2].hp;
    expect(legalFor(s)!.use).toMatchObject({ key: "switch" });
    expect(actHero(s, 0, "use", undefined, die(10))).toBeNull();
    expect(currentUnit(s)).toBe(1); // it was the knight's action
    expect(defence(s)).toBe(10);
    expect(of(s, "use").map((e) => logWords(s, e))[0]).toMatch(/^H0.*|^"H0".* used the switch/);
    expect(legalFor(s)!.use).toBeUndefined();
    expect(actHero(s, 1, "use", undefined, die(10))).toBe(ARENA_SENTENCES.nothingToUse); // the other bridge pays nothing more
    turn(s);
    expect(s.units[2].hp).toBe(hp - 2);
    expect(defence(s)).toBe(10); // the heroes' whole next round
    turn(s); // the ordinary turn
    expect(defence(s)).toBe(12);
    turn(s); // a fresh warning pays again
    put(s, 0, [6, 3]);
    expect(marked(s)[0][0]).toBe("ticket");
    expect(actHero(s, 0, "use", undefined, die(10))).toBeNull();
    expect(defence(s)).toBe(10);
  });

  it("no use against Platform Change or Final Call", () => {
    for (const kind of ["platform", "finalcall"]) {
      const s = station(["knight"], [[6, 3]], [7, 4]);
      bossApi(s, die(10)).call(kind, [cr(1, 1)]);
      expect(legalFor(s)!.use, kind).toBeUndefined();
    }
  });
});

describe("Platform Change", () => {
  const LANDING = ["10,4", "11,4", "10,5", "11,5"];
  it("marks the east landing; the first time it lands the carriage comes and he steps off at (10,4); never again", () => {
    const s = station(["knight"], [[10, 3]], [7, 4], { phase: 2 });
    turn(s);
    expect(marked(s)).toEqual([["platform", LANDING]]);
    const hp = s.units[0].hp;
    turn(s);
    expect(boss(s)).toMatchObject(cr(10, 4));
    expect(of(s, "move").at(-1)).toMatchObject({ how: "carriage" });
    expect(s.units[0]).toMatchObject(cr(10, 3));
    expect(of(s, "harm").filter((e) => e.cause === "platform")).toEqual([]); // the landing itself missed him
    expect(s.units[0].hp).toBe(hp - of(s, "attack").find((e) => e.unit === s.boss!.unit)!.amount);
    expect(says(s).filter((t) => /carriage/i.test(t))).toHaveLength(1);
    expect(punches(s)).toBe(1); // the landing hit nobody: he punches the knight beside him, from where the carriage put him
    expect(of(s, "move").filter((e) => e.unit === s.boss!.unit).map((e) => e.how)).toEqual(["carriage"]); // the carriage was his walk
    const t = station(["knight"], [[10, 3]], [7, 4], { phase: 2, memo: { changed: true, carriage: true } });
    turn(t);
    expect(marked(t)).toEqual([["platform", LANDING]]);
    turn(t);
    expect(of(t, "move").filter((e) => e.unit === t.boss!.unit).map((e) => e.how)).not.toContain("carriage"); // he walks on his own feet
    expect(says(t)).toEqual([]);
  });

  it("the first one marks the landing wherever the party is; his next call, after one ordinary turn, is a sweep at the party", () => {
    for (const at of [[2, 2], [10, 2]] as At[]) { // far from the landing, and beside it: the sweep follows either way
      const s = station(["knight"], [at], [7, 4], { phase: 2 });
      turn(s);
      expect(marked(s)).toEqual([["platform", LANDING]]);
      turn(s);
      expect(boss(s)).toMatchObject(cr(10, 4));
      turn(s);
      expect(s.boss!.marks).toEqual([]);
      put(s, 0, at[0] === 2 ? at : [11, 3]);
      turn(s);
      expect(marked(s)[0][0]).toBe("ticket");
      expect(marked(s)[0][1]).toContain(off([s.units[0]])[0]);
    }
  });

  it("the line at 66% says where to look", () => {
    const s = station(["knight"], [[2, 2]], [7, 4]);
    bossApi(s, die(10)).hurt(7);
    expect(of(s, "phase")[0].text).toMatch(/east/);
  });

  it("(10,4) taken: 2 damage, nobody is moved, and he steps off on the first free marked hex", () => {
    const s = station(["knight", "cleric"], [[10, 4], [10, 5]], [7, 4], { phase: 2 });
    const hp = s.units.map((u) => u.hp);
    turn(s);
    turn(s);
    expect(boss(s)).toMatchObject(cr(11, 4));
    expect(s.units[0]).toMatchObject({ ...cr(10, 4), hp: hp[0] - 2 });
    expect(s.units[1]).toMatchObject({ ...cr(10, 5), hp: hp[1] - 2 });
  });

  it("the landing full: he stays where he is; already on (10,4): he stays there", () => {
    const s = station(["knight", "cleric", "warden", "rogue"], [[10, 4], [11, 4], [10, 5], [11, 5]], [7, 4], { phase: 2 });
    turn(s);
    turn(s);
    expect(boss(s)).toMatchObject(cr(7, 4));
    expect(says(s).filter((t) => /carriage/i.test(t))).toHaveLength(1);
    const t = station(["knight"], [[10, 3]], [10, 4], { phase: 2 });
    turn(t);
    expect(marked(t)).toEqual([["platform", LANDING.slice(1)]]);
    turn(t);
    expect(boss(t)).toMatchObject(cr(10, 4));
  });

  it("nobody left standing when it lands: no carriage, and nothing stays marked", () => {
    const s = station(["wizard"], [[10, 4]], [7, 4], { phase: 2 });
    s.units[0].hp = 2;
    turn(s);
    turn(s);
    expect([s.status, s.boss!.marks.length, says(s).length]).toEqual(["lost", 0, 0]);
    expect(boss(s)).toMatchObject(cr(7, 4));
  });
});

describe("Final Call", () => {
  it("marks (6,6) to (9,6), does 3, and leaves him 2 defence down until his next ordinary turn", () => {
    const s = station(["knight", "cleric"], [[8, 6], [6, 5]], [10, 4], { phase: 3, memo: { changed: true } });
    const hp = s.units.map((u) => u.hp);
    turn(s);
    expect(marked(s)).toEqual([["finalcall", ["6,6", "7,6", "8,6", "9,6"]]]);
    expect(defence(s)).toBe(12);
    turn(s);
    expect([hp[0] - s.units[0].hp, hp[1] - s.units[1].hp]).toEqual([3, 0]);
    expect(defence(s)).toBe(10);
    expect(punches(s)).toBe(0);
    turn(s);
    expect(defence(s)).toBe(12);
  });
});

describe("Final Call comes first at the crossing", () => {
  it("the first one marks the crossing wherever the party is; the next goes to the party", () => {
    const s = station(["knight"], [[2, 2]], [10, 4], { phase: 3, memo: { changed: true } });
    turn(s);
    expect(marked(s)).toEqual([["finalcall", ["6,6", "7,6", "8,6", "9,6"]]]);
    turn(s); turn(s);
    put(s, 0, [2, 2]);
    turn(s);
    expect(marked(s)).toEqual([["ticket", ["1,2", "2,2", "3,2"]]]);
  });

  it("33% crossed before the sweep that follows the carriage: Final Call comes first", () => {
    const s = station(["knight"], [[2, 2]], [10, 4], { phase: 3, memo: { changed: true, carriage: true, aim: true } });
    turn(s);
    expect(marked(s)[0][0]).toBe("finalcall");
  });
});

describe("nobody near the fixed hexes: the sweep goes to the party", () => {
  it("three hexes in a straight line centred on the hero nearest him, 2 damage, in every phase", () => {
    for (const phase of [1, 2, 3] as const) {
      const s = station(["knight", "cleric"], [[2, 2], [1, 7]], [7, 4], { phase, memo: REPEATS });
      const hp = s.units[0].hp;
      turn(s);
      expect(marked(s), `phase ${phase}`).toEqual([["ticket", ["1,2", "2,2", "3,2"]]]);
      turn(s);
      expect(s.units[0].hp).toBe(hp - 2);
      expect(boss(s)).toMatchObject(cr(7, 4));
    }
  });

  it("takes the line that catches the most heroes", () => {
    const s = station(["knight", "cleric"], [[2, 2], [1, 1]], [7, 4]); // (1,1) is north-west of (2,2), the hero nearer him
    turn(s);
    expect(marked(s)).toEqual([["ticket", ["1,1", "2,2", "2,3"]]]);
  });

  it("a hero next to the fixed hexes is enough for the fixed mark", () => {
    const s = station(["knight"], [[10, 6]], [7, 4], { phase: 3, memo: REPEATS });
    turn(s);
    expect(marked(s)[0][0]).toBe("finalcall");
  });
});

describe("no way out", () => {
  it("shrinks the mark round a hero who couldn't leave it", () => {
    // He stands on (6,4); the knight on (5,4) has only (4,4) to go to, and the cleric is on it.
    const s = station(["knight", "cleric"], [[5, 4], [4, 4]], [6, 4]);
    turn(s);
    expect(marked(s)).toEqual([["ticket", ["7,4"]]]);
  });

  it("skips the sweep when no line is fair, and takes an ordinary turn instead", () => {
    const s = station(["knight", "cleric"], [[5, 4], [4, 4]], [6, 4], { phase: 2, memo: REPEATS });
    turn(s);
    expect(s.boss!.marks).toEqual([]);
    expect(punches(s)).toBe(1);
    put(s, 1, [1, 1]); // the way out opens: he calls on the very next turn
    turn(s);
    expect(s.boss!.marks).toHaveLength(1);
  });
});

describe("phases", () => {
  it("crossed with a mark pending: it lands as marked, he rests a turn, and then comes the new special", () => {
    const s = station(["knight"], [[6, 3]], [7, 4]);
    turn(s);
    const was = marked(s);
    bossApi(s, die(10)).hurt(7); // 20 to 13
    expect(of(s, "phase").map((e) => e.phase)).toEqual([2]);
    expect(marked(s)).toEqual(was);
    put(s, 0, [10, 3]);
    turn(s);
    expect(of(s, "land").map((e) => e.kind)).toEqual(["ticket"]);
    expect(s.boss!.marks).toEqual([]);
    turn(s);
    expect([s.boss!.phase, s.boss!.marks.length]).toEqual([2, 0]);
    turn(s);
    expect(marked(s)[0][0]).toBe("platform");
  });

  it("both in one blow: both are said, and the specials come in order, Platform Change and then Final Call", () => {
    const s = station(["knight"], [[10, 3]], [7, 4]);
    s.units[0].maxHp = 99; s.units[0].hp = 99;
    bossApi(s, die(10)).hurt(14); // 20 to 6
    expect(of(s, "phase").map((e) => e.phase)).toEqual([2, 3]);
    turn(s);
    expect(marked(s)[0][0]).toBe("platform");
    turn(s);
    expect(boss(s)).toMatchObject(cr(10, 4));
    put(s, 0, [10, 6]);
    turn(s);
    expect(s.boss!.marks).toEqual([]);
    turn(s);
    expect(marked(s)[0][0]).toBe("finalcall");
  });
});

/** Every threatened hero gets a way out of its own: distinct unmarked free hexes within BOSS_EXIT (and within its speed). */
function everyoneOut(s: ArenaState): boolean {
  const hot = new Set(s.boss!.marks.flatMap((m) => m.hexes.map(hexKey)));
  const occ = new Set(s.units.filter((u) => !u.down && !u.out).map(hexKey));
  const ways = s.units.flatMap((u, i) => (u.side === "hero" && !u.down && !u.out && u.summon?.control !== "caster" && hot.has(hexKey(u))
    ? [[...pathCosts(s, i, Math.min(BOSS_EXIT, statsOf(u).speed)).keys()].filter((k) => !hot.has(k) && !occ.has(k))] : []));
  const taken = new Map<string, number>();
  const seat = (i: number, seen: Set<string>): boolean => ways[i].some((k) => {
    if (seen.has(k)) return false;
    seen.add(k);
    const had = taken.get(k);
    if (had !== undefined && !seat(had, seen)) return false;
    taken.set(k, i);
    return true;
  });
  return ways.every((_, i) => seat(i, new Set()));
}

describe("fairness, over many seeded positions", () => {
  it("everyone in a mark has a way out of his own; marks are open hexes, never his, and a sweep is straight", () => {
    const open = MAP.rows.flatMap((line, r) => [...line].flatMap((ch, c) => (".~+".includes(ch) ? [[c, r] as At] : [])));
    // Half the boards crowd into the walkway and the bridges, where the ways out are fewest.
    const tight: At[] = [[4, 4], [5, 4], [6, 4], [7, 4], [8, 4], [6, 3], [6, 5], [7, 2], [7, 6]];
    const seen: Record<string, number> = {};
    for (let seed = 1; seed <= 800; seed++) {
      const draw = seeded(seed);
      const n = 1 + draw(5);
      const pool = seed % 2 ? open : tight;
      const spots: At[] = [];
      while (spots.length < n + 1) { const p = pool[draw(pool.length)]; if (!spots.includes(p)) spots.push(p); }
      const s = station(Array.from({ length: n }, () => ARENA_HEROES[draw(ARENA_HEROES.length)]), spots.slice(1), spots[0], { phase: (1 + draw(3)) as 1 | 2 | 3, memo: { changed: draw(2) === 1, final: draw(2) === 1, aim: draw(4) === 0 } });
      for (const u of s.units.slice(0, n)) { u.maxHp = 500; u.hp = 500; }
      turn(s, draw);
      expect(s.boss!.marks.length).toBeLessThanOrEqual(1);
      const m = s.boss!.marks[0];
      seen[m?.kind ?? "skipped"] = (seen[m?.kind ?? "skipped"] ?? 0) + 1;
      if (!m) continue;
      expect(off(m.hexes)).not.toContain(off([boss(s)])[0]);
      for (const h of m.hexes) expect(["floor", "water", "door"]).toContain(tileAt(MAP, h));
      if (m.kind === "ticket") {
        const [a, b] = [m.hexes[0], m.hexes.at(-1)!];
        const d = hexDistance(a, b);
        expect(d).toBeLessThanOrEqual(2);
        if (d) expect(HEX_DIRECTIONS.some((x) => x.q * d === b.q - a.q && x.r * d === b.r - a.r), `seed ${seed}`).toBe(true);
      }
      expect(everyoneOut(s), `seed ${seed}: ${JSON.stringify([spots, m.kind, off(m.hexes)])}`).toBe(true);
    }
    for (const k of ["ticket", "platform", "finalcall"]) expect(seen[k], k).toBeGreaterThan(20);
  }, 60_000);
});

describe("whole bot games", () => {
  it("1 to 5 heroes: they end, every mark can be left, no swing on a warning or a landing that hit, a rest between, words in full", () => {
    const SPECIALS = ["ticket", "platform", "finalcall"];
    const phases = new Set<number>();
    const kinds = new Set<string>();
    let met = 0, won = 0, landSwings = 0;
    for (let n = 1; n <= 5; n++) {
      for (let g = 0; g < 16; g++) {
        const draw = seeded(5000 + 31 * g + n);
        const s = startArena(Array.from({ length: n }, (_, i) => ({ kind: ARENA_HEROES[(g + i) % ARENA_HEROES.length], name: `H${i}` })), draw, "last-stop", { boss: true });
        const name = `${n} heroes, game ${g}`;
        let seen = 0, warned = -9, landed = -9, struck = -9;
        for (let k = 0; k < 1000 && s.status === "playing"; k++) {
          const before = s.boss!.seq;
          playBotTurn(s, draw);
          if (s.boss!.status === "up") { phases.add(s.boss!.phase); if (s.boss!.seq !== before) expect(everyoneOut(s), name).toBe(true); }
          arenaText(s, 1);
          for (const e of s.log) {
            if (e.n <= seen) continue;
            seen = e.n;
            expect(logWords(s, e), name).not.toMatch(/undefined|NaN|finalcall/);
            if (e.t === "boss" && e.beat === "rise") met++;
            if (e.t === "land") { expect(e.round, name).toBe(warned + 1); landed = e.round; }
            if (e.t === "mark") { expect(e.round - landed, name).toBeGreaterThanOrEqual(2); warned = e.round; kinds.add(e.mark.kind); }
            // A mark that hit someone: damage got through, or a bubble or a guard took it (a blocked one hit nobody).
            if (e.t === "harm" && e.by === s.boss!.unit && SPECIALS.includes(e.cause) && (e.amount > 0 || e.absorbed || e.meant !== undefined)) struck = e.round;
            if (e.t === "attack" && e.unit === s.boss!.unit) { expect([warned, struck], name).not.toContain(e.round); if (e.round === landed) landSwings++; }
          }
        }
        expect(s.status, name).not.toBe("playing");
        expect(s.boss!.marks).toEqual([]);
        if (s.status === "won") won++;
      }
    }
    expect([...phases].sort()).toEqual([1, 2, 3]);
    expect([...kinds].sort()).toEqual(["finalcall", "platform", "ticket"]);
    expect(met).toBeGreaterThan(20);
    expect(won).toBeGreaterThan(0);
    expect(landSwings).toBeGreaterThan(10); // he does punch on empty landings
  }, 60_000);
});
