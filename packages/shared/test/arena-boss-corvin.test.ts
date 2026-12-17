// What: Corvin the Arsonist's own rules (src/arena/bosses/corvin.ts; Ziggy's design, card #8): the rhythm of each phase,
// every special's exact hexes, the burn, a hex's life from marked to fire to ash to floor, Crossdraft's two gaps, the
// twin aisles, phases crossed with a mark pending and in one blow, the fairness rule with fire already on the floor, and
// whole bot games.
// How to tell it works: `npx vitest run test/arena-boss-corvin.test.ts` (in packages/shared). CORVIN_BALANCE=300 also
// plays that many seeded bot games a party size and prints the table (win rate, rounds after he arrives, the clock).
// What makes it stale: a change to the design doc, the Ashen Stacks' walls, or the contract.
import { describe, expect, it } from "vitest";
import {
  ARENA_HEROES, ARENA_MAPS, BOSS_RULES, actHero, axialToOffset, bossApi, currentUnit, groundAt, hexDistance, hexKey, logWords, moveHero,
  offsetToAxial as cr, pathCosts, playBotTurn, startArena, statsIn, statsOf, tileAt, type ArenaLogEntry, type ArenaState, type Draw, type HeroKind, type Hex,
} from "../src/index.js";

const MAP = ARENA_MAPS["ashen-stacks"];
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
const colRow = (h: Hex) => { const o = axialToOffset(h); return `${o.col},${o.row}`; };
const off = (hs: readonly Hex[]) => hs.map(colRow);
const aisle = (col: number, row: number) => [row, row + 1, row + 2].map((r) => cr(col, r));

type Spot = [number, number];
/**
 * He stands at `him`, the heroes where asked, the first to act. `still`: the heroes are hidden, so he neither walks nor
 * swings (his marks still find them), and a board stays as it was set.
 */
function stacks(kinds: HeroKind[], at: Spot[], him: Spot, o: { phase?: 1 | 2 | 3; call?: boolean; special?: string; still?: boolean; hp?: number } = {}): ArenaState {
  const s = startArena(kinds.map((kind, i) => ({ kind, name: `H${i}` })), die(10), "ashen-stacks", { boss: true });
  for (const u of s.units) if (u.side === "monster") { u.down = true; u.hp = 0; }
  kinds.forEach((_, i) => { const u = s.units[i]; delete u.down; delete u.effects; Object.assign(u, cr(1, 1 + i), { hp: statsOf(u).hp }); });
  s.order = [...s.units.keys()]; s.at = 0; s.moved = false; s.round = 1; s.status = "playing";
  kinds.forEach((_, i) => actHero(s, i, "wait", undefined, die(10)));
  expect(s.boss!.status).toBe("up");
  Object.assign(s.units[s.boss!.unit!], cr(...him));
  kinds.forEach((_, i) => {
    Object.assign(s.units[i], cr(...at[i]), o.hp ? { hp: o.hp, maxHp: o.hp } : {});
    if (o.still) s.units[i].effects = [{ kind: "hidden", by: i, turns: 99 }];
  });
  s.boss!.phase = o.phase ?? 1;
  s.boss!.memo = { ...(o.call ? { call: true } : {}), ...(o.special ? { special: o.special } : {}) };
  s.log = [];
  return s;
}
const corvin = (s: ArenaState) => s.units[s.boss!.unit!];
const round = (s: ArenaState, d: Draw = die(10)) => { const r = s.round; while (s.status === "playing" && s.round === r) actHero(s, currentUnit(s)!, "wait", undefined, d); };
const of = <K extends ArenaLogEntry["t"]>(s: ArenaState, t: K) => s.log.filter((e): e is Extract<ArenaLogEntry, { t: K }> => e.t === t);
const torches = (s: ArenaState) => of(s, "attack").filter((e) => e.action === "torch").length;
const burns = (s: ArenaState) => of(s, "harm").filter((e) => e.cause === "burning").map((e) => e.unit);
const marked = (s: ArenaState) => s.boss!.marks.map((m) => [m.kind, off(m.hexes)]);
/** The ground as words by hex: "burning", "ash". */
const floor = (s: ArenaState) => Object.fromEntries((s.boss!.ground ?? []).map((g) => [colRow(g.hex), g.kind]));
const all = (hexes: string[], kind: string) => Object.fromEntries(hexes.map((h) => [h, kind]));

describe("phase 1: Shelf Fire", () => {
  it("he swings one turn and calls the next, for as long as it lasts", () => {
    const s = stacks(["knight"], [[9, 3]], [10, 4], { hp: 400 });
    const rhythm: string[] = [];
    for (let i = 0; i < 6; i++) {
      const n = torches(s);
      round(s, die(2)); // every roll misses
      rhythm.push(`${torches(s) > n ? "torch" : "-"} ${s.boss!.marks.length}`);
    }
    expect(rhythm).toEqual(["torch 0", "- 1", "torch 0", "- 1", "torch 0", "- 1"]);
  });

  it("the design's own line: (7,3), (7,4), (7,5), the one that catches both heroes", () => {
    const s = stacks(["knight", "wizard", "cleric"], [[9, 1], [7, 3], [7, 5]], [10, 4], { call: true, still: true });
    round(s);
    expect(marked(s)).toEqual([["shelffire", ["7,3", "7,4", "7,5"]]]);
    const m = s.boss!.marks[0];
    expect(of(s, "mark").map((e) => logWords(s, e))[0]).toBe(
      `Shelf Fire marked: ${m.hexes.map((h) => `(${h.q},${h.r})`).join(" ")}; lands at the start of Corvin the Arsonist's next turn.`);
  });

  it("ties go to the line nearest a stack", () => {
    // (7,4) is in rows 2-4, 3-5 and 4-6, each with one hex a step off the shelves; (5,4) in three that all touch them.
    const s = stacks(["knight"], [[5, 7]], [10, 4], { call: true, still: true });
    round(s);
    expect(marked(s)[0][1]).toEqual(["5,5", "5,6", "5,7"]);
    const t = stacks(["knight"], [[7, 2]], [10, 4], { call: true, still: true });
    round(t);
    expect(marked(t)[0][1]).toEqual(["7,1", "7,2", "7,3"]); // rows 2-4 has (7,4), two from the nearest shelf
  });

  it("nobody in an aisle: he calls all the same, the one nearest a hero; his own hex is never in a line", () => {
    const s = stacks(["knight"], [[11, 4]], [10, 4], { call: true, still: true });
    round(s);
    expect(marked(s)).toEqual([["shelffire", ["9,3", "9,4", "9,5"]]]);
    const t = stacks(["knight"], [[9, 3]], [9, 4], { call: true, still: true });
    round(t);
    expect(marked(t)).toEqual([["shelffire", ["9,1", "9,2", "9,3"]]]);
  });

  it("3 damage at +6; a hit and he doesn't swing the torch, a miss and he does", () => {
    const set = () => {
      const s = stacks(["cleric"], [[9, 4]], [10, 4]);
      bossApi(s, die(10)).call("shelffire", aisle(9, 3));
      return s;
    };
    const s = set();
    const hp = s.units[0].hp;
    actHero(s, 0, "wait", undefined, die(8)); // 8 + 6 = 14 vs 14
    expect(of(s, "attack").map((e) => [e.ability, e.mod, e.damage])).toEqual([["shelffire", 6, 3]]);
    expect(s.units[0].hp).toBe(hp - 3);
    const t = set();
    actHero(t, 0, "wait", undefined, die(7));
    expect(of(t, "attack").map((e) => e.action)).toEqual(["shelffire", "torch"]);
  });

  it("no fair line, no call: he swings", () => {
    const s = stacks(["knight"], [[9, 4]], [10, 4], { call: true });
    BOSS_RULES.corvin.turn({ ...bossApi(s, die(2)), fair: () => false }, s, false);
    expect(s.boss!.marks).toEqual([]);
    expect(torches(s)).toBe(1);
    expect(s.boss!.memo!.call).toBe(true); // and tries again next turn
  });
});

describe("a hex's life, in his turns", () => {
  it("marked, fire until his next turn, ash for two of his turns, then floor", () => {
    const s = stacks(["knight"], [[1, 7]], [10, 1], { still: true });
    bossApi(s, die(10)).call("shelffire", aisle(5, 3));
    const line = ["5,3", "5,4", "5,5"];
    const cost = () => pathCosts(s, 0).get(hexKey(cr(5, 4)))!.cost;
    const clean = cost();
    const lives: Record<string, string>[] = [];
    for (let i = 0; i < 4; i++) { s.boss!.memo = {}; round(s); lives.push(floor(s)); }
    expect(lives).toEqual([all(line, "burning"), all(line, "ash"), all(line, "ash"), {}]);
    expect(cost()).toBe(clean);
  });

  it("ash costs 2 to enter, and never slows him", () => {
    const s = stacks(["knight"], [[4, 4]], [6, 4]);
    const cost = (unit: number, h: Hex) => pathCosts(s, unit).get(hexKey(h))!.cost;
    expect(cost(0, cr(5, 4))).toBe(1);
    bossApi(s, die(10)).ground("ash", [cr(5, 4)], 2);
    expect(cost(0, cr(5, 4))).toBe(2);
    expect(cost(s.boss!.unit!, cr(5, 4))).toBe(1);
  });

  it("ash marked again burns again, and its cooling starts over", () => {
    const s = stacks(["knight"], [[1, 7]], [10, 1], { still: true });
    const call = () => bossApi(s, die(10)).call("shelffire", aisle(5, 3));
    const line = ["5,3", "5,4", "5,5"];
    const lives: Record<string, string>[] = [];
    call();
    for (let i = 0; i < 6; i++) { s.boss!.memo = {}; if (i === 2) call(); round(s); lives.push(floor(s)); }
    expect(lives).toEqual([all(line, "burning"), all(line, "ash"), all(line, "burning"), all(line, "ash"), all(line, "ash"), {}]);
  });
});

describe("the burn", () => {
  const lit = (kinds: HeroKind[], at: Spot[], hp?: number) => {
    const s = stacks(kinds, at, [10, 1], { still: true });
    bossApi(s, die(10)).ground("burning", aisle(5, 3), 1);
    if (hp) s.units.slice(0, kinds.length).forEach((u) => { u.hp = hp; });
    return s;
  };

  it("2 on entering, no roll, once a round; leaving is free; standing in it burns at the turn's end", () => {
    const s = lit(["knight"], [[6, 4]]);
    const hp = s.units[0].hp;
    expect(moveHero(s, 0, cr(5, 4), die(10))).toBeNull();
    expect(s.units[0].hp).toBe(hp - 2);
    actHero(s, 0, "wait", undefined, die(10)); // ends on it too: the same round
    expect(burns(s)).toEqual([0]);
    const out = lit(["knight"], [[5, 4]]);
    moveHero(out, 0, cr(6, 4), die(10));
    actHero(out, 0, "wait", undefined, die(10));
    expect(burns(out)).toEqual([]);
    const stay = lit(["knight"], [[5, 4]]);
    actHero(stay, 0, "wait", undefined, die(10));
    expect(burns(stay)).toEqual([0]);
  });

  it("a hero who stays in a line takes the roll and then the burn at its turn's end", () => {
    const s = stacks(["cleric"], [[5, 4]], [10, 1], { still: true });
    const hp = s.units[0].hp;
    bossApi(s, die(10)).call("shelffire", aisle(5, 3));
    round(s);
    expect(s.units[0].hp).toBe(hp - 3);
    s.boss!.memo = {};
    round(s);
    expect(s.units[0].hp).toBe(hp - 5);
    expect(floor(s)).toEqual(all(["5,3", "5,4", "5,5"], "ash"));
  });

  it("a burn that downs the last hero loses the arena, entering or standing; with a friend up it goes on", () => {
    const s = lit(["knight"], [[6, 4]], 2);
    moveHero(s, 0, cr(5, 4), die(10));
    expect([s.status, s.reason]).toEqual(["lost", "fallen"]);
    expect(of(s, "end")).toHaveLength(1);
    const t = lit(["knight"], [[5, 4]], 2);
    actHero(t, 0, "wait", undefined, die(10));
    expect([t.status, t.reason, of(t, "end").length]).toEqual(["lost", "fallen", 1]);
    const two = lit(["knight", "cleric"], [[6, 4], [1, 1]], 2);
    moveHero(two, 0, cr(5, 4), die(10));
    expect([two.status, currentUnit(two)]).toEqual(["playing", 1]);
  });

  it("he walks through his own fire unhurt", () => {
    const s = stacks(["knight"], [[4, 4]], [7, 4]);
    bossApi(s, die(2)).ground("burning", [...aisle(5, 3), ...aisle(6, 3)], 1);
    const hp = corvin(s).hp;
    const api = bossApi(s, die(2));
    api.walk();
    expect(off([corvin(s)])).toEqual(["5,4"]);
    expect(corvin(s).hp).toBe(hp);
  });
});

describe("phase 2: Crossdraft", () => {
  const corridor = [3, 4, 5, 6, 7, 8, 9].map((c) => `${c},4`);

  it("crossing 66% is said at once; his next turn calls the corridor, and the specials take turns after", () => {
    const s = stacks(["knight"], [[11, 7]], [10, 1], { still: true, hp: 900 });
    bossApi(s, die(10)).hurt(7); // 18: 11
    expect(of(s, "phase").map((e) => e.text)).toEqual(["The corridor breathes in."]);
    const called: string[] = [];
    for (let i = 0; i < 6; i++) { round(s, die(2)); called.push(s.boss!.marks.map((m) => m.kind).join() || "-"); }
    expect(called).toEqual(["crossdraft", "-", "shelffire", "-", "crossdraft", "-"]);
    expect(off(of(s, "mark")[0].mark.hexes)).toEqual(corridor);
  });

  it("4 damage at +6; the gaps burn a round, the rest is ash at once; then it all cools", () => {
    const s = stacks(["cleric", "cleric"], [[4, 4], [6, 4]], [10, 1], { phase: 2, still: true });
    const hp = s.units[0].hp;
    bossApi(s, die(10)).call("crossdraft", corridor.map((k) => cr(...(k.split(",").map(Number) as Spot))));
    round(s);
    expect(s.units.slice(0, 2).map((u) => hp - u.hp)).toEqual([4, 4]);
    expect(of(s, "attack").map((e) => e.mod)).toEqual([6, 6]);
    const rest = corridor.filter((k) => k !== "4,4" && k !== "8,4");
    const lives = [floor(s)];
    for (let i = 0; i < 3; i++) { s.boss!.memo = {}; round(s); lives.push(floor(s)); }
    expect(lives).toEqual([
      { ...all(rest, "ash"), "4,4": "burning", "8,4": "burning" },
      all(corridor, "ash"),
      { "4,4": "ash", "8,4": "ash" },
      {},
    ]);
    expect(burns(s)).toEqual([0]); // the one in the gap; the one on ash isn't hurt
  });

  it("he stands in the corridor himself: his hex is left out", () => {
    const s = stacks(["knight"], [[1, 1]], [8, 4], { phase: 2, call: true, special: "crossdraft", still: true });
    round(s);
    expect(marked(s)).toEqual([["crossdraft", corridor.filter((k) => k !== "8,4")]]);
  });

  it("a corridor that isn't fair: Shelf Fire instead, and the corridor is next", () => {
    const s = stacks(["knight"], [[6, 4]], [10, 1], { phase: 2, call: true, special: "crossdraft", still: true });
    const api = bossApi(s, die(10));
    api.ground("burning", api.hexes().filter((h) => h.r === 3 || h.r === 5), 9); // nowhere to step
    round(s);
    expect(s.boss!.marks.map((m) => m.kind)).toEqual(["shelffire"]);
    expect(s.boss!.memo!.special).toBe("crossdraft");
  });
});

describe("phase 3: Twin Shelf Fire", () => {
  const chamber = (h: Hex) => { const c = axialToOffset(h).col; return c < 4 ? "west" : c < 8 ? "middle" : "east"; };

  it("defence 10, torch 5, speed 4; every turn he walks, swings and calls two aisles in two chambers", () => {
    const s = stacks(["knight", "knight"], [[3, 4], [9, 4]], [10, 4], { phase: 3, hp: 400 });
    expect(statsIn(s, s.boss!.unit!)).toMatchObject({ defense: 10, damage: 5, speed: 4 });
    for (let i = 0; i < 5; i++) {
      s.log = []; // the log keeps only its last entries
      round(s, die(2)); // nothing hits
      expect(torches(s), `turn ${i}`).toBe(1);
      expect(s.boss!.marks.map((m) => m.kind)).toEqual(["shelffire", "shelffire"]);
      const [a, b] = s.boss!.marks.map((m) => m.hexes);
      expect([a.length, b.length]).toEqual([3, 3]);
      expect(chamber(a[0])).not.toBe(chamber(b[0]));
    }
  });

  it("the design's own pair: the west aisle and the east, each with a hero in it", () => {
    const s = stacks(["knight", "cleric"], [[3, 4], [9, 4]], [11, 4], { phase: 3, still: true });
    round(s);
    expect(s.boss!.marks.map((m) => off(m.hexes)).sort()).toEqual([["3,3", "3,4", "3,5"], ["9,3", "9,4", "9,5"]]);
  });

  it("each line does its 3; one hit in either and no torch; both burn", () => {
    const s = stacks(["cleric", "cleric"], [[3, 4], [9, 4]], [10, 4], { phase: 3 });
    const hp = s.units[0].hp;
    const api = bossApi(s, die(10));
    api.call("shelffire", aisle(3, 3));
    api.call("shelffire", aisle(9, 3));
    actHero(s, 0, "wait", undefined, die(10));
    actHero(s, 1, "wait", undefined, die(10));
    expect(s.units.slice(0, 2).map((u) => hp - u.hp)).toEqual([3, 3]);
    expect(torches(s)).toBe(0);
    expect(floor(s)).toEqual(all(["3,3", "3,4", "3,5", "9,3", "9,4", "9,5"], "burning"));
    expect(s.boss!.marks).toHaveLength(2); // and he calls again
  });
});

describe("a phase crossed", () => {
  it("with a mark pending: it lands as marked, he calls nothing that turn, and the new phase starts on the next", () => {
    for (const [hurt, kinds] of [[7, ["crossdraft"]], [13, ["shelffire", "shelffire"]]] as const) {
      const s = stacks(["knight"], [[5, 4]], [10, 1], { call: true, still: true });
      round(s);
      const was = off(s.boss!.marks[0].hexes);
      bossApi(s, die(10)).hurt(hurt);
      expect(off(s.boss!.marks[0].hexes)).toEqual(was);
      round(s, die(2));
      expect(of(s, "land").map((e) => off(e.hexes))).toEqual([was]);
      expect(floor(s)).toEqual(all(was, "burning"));
      expect([s.boss!.phase, s.boss!.marks.length]).toEqual([1, 0]);
      round(s, die(2));
      expect(s.boss!.marks.map((m) => m.kind)).toEqual(kinds);
    }
  });

  it("both in one blow: both said, in order, and it goes straight to the third", () => {
    const s = stacks(["knight"], [[1, 1]], [10, 4], { still: true });
    bossApi(s, die(10)).hurt(13);
    expect(of(s, "phase").map((e) => e.text)).toEqual(["The corridor breathes in.", "His coat catches. He laughs."]);
    expect(BOSS_RULES.corvin.look(s, s.boss!)).toBe("phase3"); // the coat goes up with the line
    round(s);
    expect(s.boss!.phase).toBe(3);
    expect(s.boss!.marks).toHaveLength(2);
  });
});

describe("over many seeded games and boards", () => {
  it("fair with fire and ash on the floor: whoever is in a mark can step out within 3 and not through fire", () => {
    const STACKS = MAP.rows.flatMap((line, r) => [...line].flatMap((ch, c) => (ch === "#" && r > 0 && r < 8 && c > 0 && c < 12 ? [cr(c, r)] : [])));
    const open = MAP.rows.flatMap((line, r) => [...line].flatMap((ch, c) => (".+".includes(ch) ? [[c, r] as Spot] : [])));
    const seen: Record<string, number> = {};
    let inMark = 0;
    let onFire = 0;
    for (let seed = 1; seed <= 500; seed++) {
      const draw = seeded(seed);
      const n = 1 + draw(5);
      const phase = (1 + draw(3)) as 1 | 2 | 3;
      const spots: Spot[] = [];
      while (spots.length < n + 1) { const p = open[draw(open.length)]; if (!spots.some((x) => x[0] === p[0] && x[1] === p[1])) spots.push(p); }
      const s = stacks(Array.from({ length: n }, () => ARENA_HEROES[draw(ARENA_HEROES.length)]), spots.slice(1), spots[0],
        { phase, call: true, special: draw(2) ? "crossdraft" : "shelffire", hp: 900 });
      const api = bossApi(s, draw);
      for (const kind of ["ash", "burning"] as const) for (let k = draw(4); k > 0; k--) api.ground(kind, aisle([3, 5, 7, 9][draw(4)], 1 + draw(5)), 2 + draw(2));
      round(s, draw);
      const marks = s.boss!.marks;
      const on = new Set(marks.flatMap((m) => m.hexes.map(hexKey)));
      expect(on.size).toBe(marks.reduce((k, m) => k + m.hexes.length, 0)); // never one hex twice
      expect(on.has(hexKey(corvin(s)))).toBe(false);
      for (const m of marks) {
        seen[`${phase} ${m.kind}`] = (seen[`${phase} ${m.kind}`] ?? 0) + 1;
        for (const h of m.hexes) expect(["floor", "door"]).toContain(tileAt(MAP, h));
        if (m.kind !== "shelffire") continue;
        const o = m.hexes.map(axialToOffset);
        expect(o.map((x) => x.row - o[0].row)).toEqual([0, 1, 2]);
        expect(new Set(o.map((x) => x.col)).size).toBe(1);
        expect([3, 5, 7, 9]).toContain(o[0].col);
        expect(m.hexes.some((h) => STACKS.some((w) => hexDistance(h, w) === 1))).toBe(true);
      }
      const occ = new Set(s.units.filter((u) => !u.down).map(hexKey));
      s.units.slice(0, n).forEach((u, i) => {
        if (!on.has(hexKey(u))) return;
        inMark++;
        if (groundAt(s, u)?.kind === "burning") onFire++;
        const out = [...pathCosts(s, i, 3, true)].some(([k, node]) => !on.has(k) && !occ.has(k) && groundAt(s, node.hex)?.kind !== "burning");
        expect(out, `seed ${seed}: hero ${i}`).toBe(true);
      });
    }
    for (const k of ["1 shelffire", "2 shelffire", "2 crossdraft", "3 shelffire"]) expect(seen[k], k).toBeGreaterThan(40);
    expect(inMark).toBeGreaterThan(200);
    expect(onFire).toBeGreaterThan(5);
  }, 60_000);

  it("whole bot games, 1 to 5 heroes: they end, nothing throws, every phase is seen and every line reads", () => {
    const phases = new Set<number>();
    const ended = new Set<string>();
    for (let n = 1; n <= 5; n++) {
      for (let seed = 1; seed <= 12; seed++) {
        const draw = seeded(seed * 100 + n);
        const s = startArena(Array.from({ length: n }, (_, i) => ({ kind: ARENA_HEROES[(seed + i) % ARENA_HEROES.length], name: `H${i}` })), draw, "ashen-stacks", { boss: true });
        for (let k = 0; k < 600 && s.status === "playing"; k++) {
          playBotTurn(s, draw);
          if (s.boss?.status === "up") phases.add(s.boss.phase);
          for (const e of s.log.slice(-25)) expect(logWords(s, e)).not.toMatch(/undefined|NaN|shelffire|crossdraft/);
        }
        expect(s.status, `${n} heroes, seed ${seed}`).not.toBe("playing");
        ended.add(s.status);
      }
    }
    expect([...phases].sort()).toEqual([1, 2, 3]);
    expect([...ended].sort()).toEqual(["lost", "won"]);
  }, 60_000);
});

const GAMES = Number(process.env.CORVIN_BALANCE ?? 0);
describe.skipIf(!GAMES)("balance (CORVIN_BALANCE games a party size)", () => {
  it("the table", () => {
    const rows: string[] = ["heroes | won | met him | won once met | his rounds, won games | his rounds, all | clock ran out, all games | clock ran out on him | phase 3 seen once met"];
    for (let n = 1; n <= 5; n++) {
      let won = 0, met = 0, clock = 0, late = 0, rounds = 0, wonRounds = 0, third = 0;
      for (let seed = 1; seed <= GAMES; seed++) {
        const draw = seeded(seed * 7919 + n);
        const s = startArena(Array.from({ length: n }, (_, i) => ({ kind: ARENA_HEROES[(seed + i * (1 + (seed % 3))) % ARENA_HEROES.length], name: `H${i}` })), draw, "ashen-stacks", { boss: true });
        let arrived = 0;
        for (let k = 0; k < 2000 && s.status === "playing"; k++) {
          playBotTurn(s, draw);
          if (!arrived && s.boss!.unit !== undefined) arrived = s.log.find((e) => e.t === "boss" && e.beat === "rise")?.round ?? s.round;
        }
        expect(s.status).not.toBe("playing");
        if (s.reason === "time") clock++;
        if (s.status === "won") won++;
        if (!arrived) continue;
        met++;
        if (s.reason === "time") late++;
        if (s.boss!.phase === 3) third++;
        const took = s.round - arrived + 1;
        rounds += took;
        if (s.status === "won") wonRounds += took;
      }
      const pct = (a: number, b: number) => `${((100 * a) / Math.max(1, b)).toFixed(1)}%`;
      rows.push([n, pct(won, GAMES), pct(met, GAMES), pct(won, met), (wonRounds / Math.max(1, won)).toFixed(1), (rounds / Math.max(1, met)).toFixed(1), pct(clock, GAMES), pct(late, met), pct(third, met)].join(" | "));
    }
    console.log(rows.join("\n"));
  }, 600_000);
});
