// What: the Cairn-King's own rules (src/arena/bosses/cairnking.ts; Ren's design and its revisions, card #8): the rhythm of
// each phase, the lanes and where they stop, the charge, the crash and the daze, Stone Armour, one roll where twin lanes
// cross, no Maul on a turn his marks hit, and the fairness rule over many seeded positions.
// How to tell it works: `npx vitest run test/arena-boss-cairnking.test.ts` (in packages/shared).
// What makes it stale: a change to the design doc, the Cairn Field's walls, or the contract.
import { describe, expect, it } from "vitest";
import {
  ARENA_HEROES, ARENA_MAPS, BOSS_RULES, HEX_DIRECTIONS, UNIT_STATS, actHero, axialToOffset, bossApi, currentUnit, hexKey, legalFor, logWords, moveHero,
  offsetToAxial as cr, pathCosts, playBotTurn, startArena, statsIn, statsOf, tileAt, type ArenaLogEntry, type ArenaState, type Draw, type HeroKind, type Hex,
} from "../src/index.js";

const MAP = ARENA_MAPS["cairn-field"];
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
const ME = 0;

/** He stands at `king`, the heroes where asked with their full HP, round 2 begun, the first hero to act. */
function field(kinds: HeroKind[], at: [number, number][], king: [number, number], o: { phase?: 1 | 2 | 3; call?: boolean; special?: string } = {}): ArenaState {
  const s = startArena(kinds.map((kind, i) => ({ kind, name: `H${i}` })), die(10), "cairn-field", { boss: true });
  for (const u of s.units) if (u.side === "monster") { u.down = true; u.hp = 0; }
  kinds.forEach((_, i) => { const u = s.units[i]; delete u.down; delete u.effects; Object.assign(u, cr(1, 1 + 2 * i), { hp: statsOf(u).hp }); });
  s.order = [...s.units.keys()]; s.at = 0; s.moved = false; s.round = 1; s.status = "playing";
  kinds.forEach((_, i) => actHero(s, i, "wait", undefined, die(10)));
  expect(s.boss!.status).toBe("up");
  Object.assign(s.units[s.boss!.unit!], cr(...king));
  kinds.forEach((_, i) => Object.assign(s.units[i], cr(...at[i])));
  s.boss!.phase = o.phase ?? 1;
  s.boss!.memo = { ...(o.call ? { call: true } : {}), ...(o.special ? { special: o.special } : {}) };
  s.log = [];
  return s;
}
const king = (s: ArenaState) => s.units[s.boss!.unit!];
const wait = (s: ArenaState, d: Draw = die(10)) => actHero(s, currentUnit(s)!, "wait", undefined, d);
const turn = (s: ArenaState, d: Draw = die(10)) => { const r = s.round; while (s.status === "playing" && s.round === r) wait(s, d); };
const of = <K extends ArenaLogEntry["t"]>(s: ArenaState, t: K) => s.log.filter((e): e is Extract<ArenaLogEntry, { t: K }> => e.t === t);
const mauls = (s: ArenaState) => of(s, "attack").filter((e) => e.action === "maul").length;

describe("phase 1: Cairnfall", () => {
  it("he swings, then calls (cracked), then it lands and he may swing, then calls", () => {
    const s = field(["knight", "cleric"], [[1, 1], [1, 2]], [9, 4]);
    turn(s);
    expect(s.boss!.marks).toEqual([]);
    turn(s);
    expect(s.boss!.marks.map((m) => m.kind)).toEqual(["cairnfall"]);
    expect(king(s).effects?.map((e) => e.kind)).toEqual(["cracked"]);
    const id = s.boss!.marks[0].id;
    turn(s);
    expect(of(s, "land").map((e) => e.id)).toEqual([id]);
    expect(s.boss!.marks).toEqual([]);
    expect(king(s).effects).toBeUndefined();
    turn(s);
    expect(s.boss!.marks).toHaveLength(1);
  });

  it("the design's own lane: row 3 from the rim to the cairn at (8,3), through the stream", () => {
    const s = field(["rogue", "cleric", "wizard"], [[3, 3], [7, 3], [4, 3]], [9, 5], { call: true });
    for (const i of [0, 1, 2]) s.units[i].effects = [{ kind: "hidden", by: i, turns: 9 }]; // he doesn't walk: nobody to go for
    turn(s);
    const m = s.boss!.marks[0];
    expect(off(m.hexes)).toEqual(["1,3", "2,3", "3,3", "4,3", "5,3", "6,3", "7,3"]);
    expect(off([m.stop!])).toEqual(["8,3"]);
    expect(m.dir).toBe(0);
    expect(of(s, "mark").map((e) => logWords(s, e))[0]).toBe(
      `Cairnfall marked: ${m.hexes.map((h) => `(${h.q},${h.r})`).join(" ")}; stops at (${m.stop!.q},${m.stop!.r}); lands at the start of The Cairn-King's next turn.`);
  });

  it("a hit does 4 at +6 and shoves the way it rolls; a wall stops the shove; he doesn't swing that turn", () => {
    const s = field(["cleric", "cleric"], [[7, 3], [4, 3]], [8, 4]);
    bossApi(s, die(10)).call("cairnfall", [1, 2, 3, 4, 5, 6, 7].map((c) => cr(c, 3)), { dir: 0, stop: cr(8, 3) });
    turn(s); // 10 + 6 = 16 vs 14
    expect(of(s, "attack").map((e) => [e.target, e.mod, e.damage])).toEqual([[0, 6, 4], [1, 6, 4]]);
    expect(s.units[0]).toMatchObject(cr(7, 3)); // the cairn
    expect(s.units[1]).toMatchObject(cr(5, 3));
    expect(mauls(s)).toBe(0);
    const t = field(["cleric"], [[7, 3]], [8, 4]);
    bossApi(t, die(10)).call("cairnfall", [cr(7, 3)], { dir: 0 });
    turn(t, die(7)); // 13 vs 14 misses, then the maul: 12 vs 14 misses
    expect(mauls(t)).toBe(1);
  });
});

describe("phase 2: Barrow Charge", () => {
  it("crossing 66% is announced at once; his next turn calls the charge, to the first cairn, rim, pit or door", () => {
    const s = field(["knight", "cleric"], [[9, 5], [1, 1]], [5, 5]);
    bossApi(s, die(10)).hurt(8); // 22 HP: 14
    expect(of(s, "phase").map((e) => e.text)).toEqual(["The Cairn-King roars. The field shakes."]);
    s.units[0].effects = [{ kind: "hidden", by: 0, turns: 9 }];
    s.units[1].effects = [{ kind: "hidden", by: 1, turns: 9 }];
    turn(s);
    const m = s.boss!.marks[0];
    expect(m).toMatchObject({ kind: "charge", dir: 0, crash: true });
    expect(off(m.hexes)).toEqual(["6,5", "7,5", "8,5", "9,5"]);
    expect(off([m.stop!])).toEqual(["10,5"]);
  });

  it("nobody in the way: he crashes, takes 2, loses his next turn, then calls Cairnfall", () => {
    const s = field(["knight", "cleric"], [[9, 5], [1, 1]], [5, 5], { phase: 2, call: true, special: "charge" });
    s.units.slice(0, 2).forEach((u, i) => { u.effects = [{ kind: "hidden", by: i, turns: 9 }]; });
    king(s).hp = 14;
    turn(s);
    expect(moveHero(s, 0, cr(9, 6))).toBeNull();
    turn(s);
    expect(king(s)).toMatchObject({ ...cr(9, 5), hp: 12 });
    expect(of(s, "move").at(-1)).toMatchObject({ how: "charge" });
    expect(s.log.map((e) => logWords(s, e))).toContain("The Cairn-King staggers out of the cairn, dazed.");
    expect(BOSS_RULES.cairnking.look(s, s.boss!)).toBe("dazed");
    expect(mauls(s)).toBe(0);
    for (const u of s.units.slice(0, 2)) delete u.effects; // he sees the knight beside him, and still loses the turn
    turn(s);
    expect(of(s, "dazed")).toHaveLength(1);
    expect(mauls(s)).toBe(0);
    expect(BOSS_RULES.cairnking.look(s, s.boss!)).toBe("base");
    turn(s);
    expect(s.boss!.marks.map((m) => m.kind)).toEqual(["cairnfall"]);
  });

  it("a unit in the way stops him: 5 at +6 and a shove onward, no maul; a miss, and he swings at it", () => {
    const set = () => {
      const s = field(["cleric"], [[8, 5]], [5, 5], { phase: 2 });
      bossApi(s, die(10)).call("charge", [6, 7, 8, 9].map((c) => cr(c, 5)), { dir: 0, stop: cr(10, 5), crash: true });
      return s;
    };
    const s = set();
    turn(s);
    expect(king(s)).toMatchObject(cr(7, 5));
    expect(s.units[ME]).toMatchObject({ ...cr(9, 5), hp: 14 - 5 });
    expect(king(s).effects).toBeUndefined();
    expect(mauls(s)).toBe(0);
    const t = set();
    turn(t, die(7));
    expect(t.units[ME]).toMatchObject(cr(8, 5));
    expect(mauls(t)).toBe(1);
  });

  it("a pit or a door at the end just stops him; the rim is a crash", () => {
    const s = field(["cleric"], [[4, 6]], [1, 6], { phase: 2 });
    const call = (from: [number, number], hero: [number, number]) => {
      s.boss!.marks = [];
      s.boss!.memo = { call: true, special: "charge" };
      Object.assign(king(s), cr(...from));
      Object.assign(s.units[ME], cr(...hero));
      s.units[ME].effects = [{ kind: "hidden", by: 0, turns: 99 }];
      turn(s);
      return s.boss!.marks[0];
    };
    expect(call([1, 6], [4, 6])).toMatchObject({ kind: "charge", stop: cr(5, 6) });
    expect(s.boss!.marks[0].crash).toBeUndefined(); // the sinkhole (5,6)
    expect(call([4, 4], [2, 4])).toMatchObject({ stop: cr(0, 4) });
    expect(s.boss!.marks[0].crash).toBeUndefined(); // the west door
    expect(call([5, 6 - 2], [9, 4]).kind).toBe("charge");
    expect(call([6, 6], [9, 6])).toMatchObject({ stop: cr(12, 6), crash: true });
  });
});

describe("the charge's own fairness", () => {
  it("he never charges down a line someone in it can't leave: he takes the next way, though it catches fewer", () => {
    const s = field(["cleric", "cleric", "cleric", "cleric", "cleric"], [[11, 1], [10, 1], [10, 2], [11, 2], [7, 4]], [12, 4], { phase: 2, call: true, special: "charge" });
    s.units.slice(0, 5).forEach((u, i) => { u.effects = [{ kind: "hidden", by: i, turns: 9 }]; });
    // From (12,4), the door: north-west runs (11,3), (11,2), (10,1). Three stand in it or at its side; fire shuts the rest.
    const api = bossApi(s, die(10));
    const lane = [[11, 3], [11, 2], [10, 1]].map(([c, r]) => cr(c, r));
    expect(api.fair(lane)).toBe(true);
    const shut = api.hexes().filter((h) => !lane.some((l) => hexKey(l) === hexKey(h)) && h.r <= 4 && axialToOffset(h).col >= 9 && axialToOffset(h).col < 12);
    api.ground("burning", shut, 3);
    expect(api.fair(lane)).toBe(false);
    turn(s);
    expect(of(s, "mark").map((e) => [e.mark.kind, e.mark.dir])).not.toContainEqual(["charge", 2]);
    const charge = of(s, "mark").find((e) => e.mark.kind === "charge");
    if (charge) expect(off(charge.mark.hexes)).toContain("7,4");
    // The same board without the fire: that line, the one that catches the most, is the one he takes.
    const t = field(["cleric", "cleric", "cleric", "cleric", "cleric"], [[11, 1], [10, 1], [10, 2], [11, 2], [7, 4]], [12, 4], { phase: 2, call: true, special: "charge" });
    t.units.slice(0, 5).forEach((u, i) => { u.effects = [{ kind: "hidden", by: i, turns: 9 }]; });
    turn(t);
    expect(of(t, "mark").map((e) => [e.mark.kind, e.mark.dir])).toEqual([["charge", 2]]);
  });
});

describe("phase 3: the crown splits", () => {
  it("speed 4, the maul 5, and a special called every turn, stones and charge by turns", () => {
    const s = field(["knight", "knight"], [[1, 1], [11, 7]], [6, 4]);
    s.units.slice(0, 2).forEach((u) => { u.maxHp = 400; u.hp = 400; });
    bossApi(s, die(2)).hurt(16);
    expect(of(s, "phase").map((e) => e.phase)).toEqual([2, 3]);
    expect(BOSS_RULES.cairnking.look(s, s.boss!)).toBe("phase3"); // the crown goes with the line
    turn(s, die(2));
    expect(statsIn(s, s.boss!.unit!)).toMatchObject({ speed: 4, damage: 5 });
    const called: string[][] = [s.boss!.marks.map((m) => m.kind)];
    for (let i = 0; i < 4; i++) {
      turn(s, die(2));
      delete king(s).effects;
      king(s).hp = 6;
      called.push(s.boss!.marks.map((m) => m.kind));
    }
    expect(called[0]).toEqual(["twinfall", "twinfall"]);
    expect(called.filter((c) => c.length).length).toBeGreaterThanOrEqual(4);
    expect(called.some((c) => c[0] === "charge")).toBe(true);
  });

  it("where the twin lanes cross: one roll, for 6; a unit shoved from one into the other isn't rolled twice", () => {
    const s = field(["cleric", "cleric"], [[3, 4], [2, 3]], [11, 1], { phase: 3 });
    const api = bossApi(s, die(10));
    const x = cr(3, 4);
    api.call("twinfall", [{ q: x.q - 1, r: x.r }, x, { q: x.q + 1, r: x.r }], { dir: 0 });
    api.call("twinfall", [x, { q: x.q + 1, r: x.r }, { q: x.q + 1, r: x.r - 1 }], { dir: 3 });
    turn(s);
    const on = of(s, "attack").filter((e) => e.ability === "twinfall");
    expect(on.map((e) => [e.target, e.damage])).toEqual([[0, 6]]);
    expect(s.units[0]).toMatchObject({ q: x.q + 1, r: x.r });
    expect(s.boss!.memo!.struck).toBeUndefined();
  });
});

describe("Stone Armour", () => {
  const blow = (s: ArenaState) => { // a hit for 5 from a knight beside him
    const at = { q: king(s).q - 1, r: king(s).r };
    Object.assign(s.units[currentUnit(s)!], at);
    actHero(s, currentUnit(s)!, "attack", s.boss!.unit, die(15));
    Object.assign(s.units.find((u) => u.q === at.q && u.r === at.r)!, cr(1, 7));
    return of(s, "attack").filter((e) => e.target === s.boss!.unit).at(-1)!.damage;
  };
  it("takes 2 off the round's first hit with two heroes, not the second, not when cracked or dazed, not solo, not in phase 3", () => {
    const two = () => field(["knight", "knight"], [[1, 1], [1, 2]], [9, 4]);
    const s = two();
    expect([blow(s), blow(s)]).toEqual([3, 5]);
    for (const fx of ["cracked", "dazed"]) { const c = two(); bossApi(c, die(1)).effect(fx, 1); expect(blow(c), fx).toBe(5); }
    expect(blow(field(["knight"], [[1, 1]], [9, 4]))).toBe(5);
    expect(blow(field(["knight", "knight"], [[1, 1], [1, 2]], [9, 4], { phase: 3 }))).toBe(5);
  });
});

describe("fairness, over many seeded positions", () => {
  it("every hero in a mark can step out within 3 when it is called; lanes are straight, open and never his hex", () => {
    const seen: Record<string, number> = {};
    for (let seed = 1; seed <= 400; seed++) {
      const draw = seeded(seed);
      const n = 1 + draw(5);
      const phase = (1 + draw(3)) as 1 | 2 | 3;
      const open = MAP.rows.flatMap((line, r) => [...line].flatMap((ch, c) => (".~+".includes(ch) ? [[c, r] as [number, number]] : [])));
      const spots: [number, number][] = [];
      while (spots.length < n + 1) { const p = open[draw(open.length)]; if (!spots.some((x) => x[0] === p[0] && x[1] === p[1])) spots.push(p); }
      const s = field(Array.from({ length: n }, () => ARENA_HEROES[draw(ARENA_HEROES.length)]), spots.slice(1), spots[0],
        { phase, call: true, special: draw(2) ? "charge" : "stones" });
      for (const u of s.units.slice(0, n)) { u.maxHp = 500; u.hp = 500; }
      while (currentUnit(s) !== n - 1) wait(s, draw);
      wait(s, draw);
      const all = new Set(s.boss!.marks.flatMap((m) => m.hexes.map(hexKey)));
      const occ = new Set(s.units.filter((u) => !u.down).map(hexKey));
      for (const m of s.boss!.marks) {
        seen[m.kind] = (seen[m.kind] ?? 0) + 1;
        expect(m.hexes.map(hexKey)).not.toContain(hexKey(king(s)));
        for (const h of m.hexes) expect(["floor", "water", "door"]).toContain(tileAt(MAP, h));
        const d = HEX_DIRECTIONS[m.dir!];
        m.hexes.slice(1).forEach((h, i) => {
          const gap = Math.max(Math.abs(h.q - m.hexes[i].q), Math.abs(h.r - m.hexes[i].r));
          expect([h.q - m.hexes[i].q, h.r - m.hexes[i].r].map((v) => v + 0)).toEqual([d.q * gap, d.r * gap].map((v) => v + 0));
          expect(gap).toBeLessThanOrEqual(2); // 2: his own hex, passed over
        });
      }
      s.units.slice(0, n).forEach((u, i) => {
        if (!all.has(hexKey(u))) return;
        const out = [...pathCosts(s, i, 3).keys()].some((k) => !all.has(k) && !occ.has(k));
        expect(out, `seed ${seed}: hero ${i}`).toBe(true);
      });
    }
    for (const k of ["cairnfall", "charge", "twinfall"]) expect(seen[k], k).toBeGreaterThan(20);
  }, 60_000);

  it("whole seeded bot games end, with every phase seen and every roll's words naming its special", () => {
    const phases = new Set<number>();
    let won = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const draw = seeded(seed);
      const s = startArena(ARENA_HEROES.slice(seed % 4, (seed % 4) + 4).map((kind, i) => ({ kind, name: `H${i}` })), draw, "cairn-field", { boss: true });
      for (let k = 0; k < 400 && s.status === "playing"; k++) {
        playBotTurn(s, draw);
        if (s.boss?.status === "up") phases.add(s.boss.phase);
        for (const e of s.log) expect(logWords(s, e)).not.toMatch(/undefined|NaN|cairnfall|twinfall/);
        legalFor(s);
      }
      expect(s.status, `seed ${seed}`).not.toBe("playing");
      if (s.status === "won") won++;
    }
    expect([...phases].sort()).toEqual([1, 2, 3]);
    expect(won).toBeGreaterThan(0);
    expect(UNIT_STATS.cairnking.hp).toBe(14);
  }, 60_000);
});
