// What: the Bellfounder's own rules (src/arena/bosses/bellfounder.ts; Sunny's design, card #8): the two notes' exact hexes,
// the order he calls them in, the loud repeat past 66%, the Clapper Swing's fan and shove, the helm, Ringing's window, the
// two plates, a phase crossed with a mark pending, and the way-out rule over every hex and many seeded positions.
// Why the hexes are typed out: they are the design doc's own lists, so a change to the floor or to the distance shows here.
// How to tell it works: `npx vitest run test/arena-boss-bellfounder.test.ts` (in packages/shared).
// What makes it stale: a change to the design doc, the Bellfounder's Floor, or the contract (boss.ts).
import { describe, expect, it } from "vitest";
import {
  ARENA_HEROES, ARENA_MAPS, ARENA_SENTENCES, BOSS_RULES, actHero, axialToOffset, bossApi, currentUnit, hexDistance, hexKey, legalFor, logWords, moveHero,
  offsetToAxial as cr, pathCosts, playBotTurn, startArena, statsIn, statsOf, type ArenaLogEntry, type ArenaState, type Draw, type HeroKind, type Hex,
} from "../src/index.js";

const MAP = ARENA_MAPS["bellfounders-floor"];
const RIM = "4,1 5,1 6,1 7,1 8,1 4,2 8,2 3,3 4,3 8,3 9,3 4,4 8,4 9,4 4,5 5,5 6,5 7,5 8,5 5,6 6,6 7,6 8,6".split(" ");
const HALL = ("2,1 3,1 9,1 10,1 2,2 10,2 11,2 1,3 2,3 10,3 11,3 2,4 3,4 10,4 11,4 2,5 3,5 9,5 10,5 4,6 10,6 3,7 4,7 5,7 6,7 7,7 8,7 9,7").split(" ");
const QUIET = "1,1 11,1 1,2 0,4 1,4 12,4 1,5 11,5 1,6 2,6 11,6 1,7 2,7 10,7 11,7".split(" ");
const OPEN = MAP.rows.flatMap((line, r) => [...line].flatMap((ch, c) => (".~+".includes(ch) && !(c === 6 && r === 3) ? [[c, r] as [number, number]] : [])));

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
const sorted = (xs: readonly string[]) => [...xs].sort();

interface Setup { phase?: 1 | 2 | 3; due?: string; last?: string; hp?: number; still?: boolean }
/** He stands at `boss`, the heroes where asked with full HP, round 2 begun, the first hero to act. `still`: the heroes are hidden, so he doesn't walk. */
function floor(kinds: HeroKind[], at: [number, number][], boss: [number, number], o: Setup = {}): ArenaState {
  const s = startArena(kinds.map((kind, i) => ({ kind, name: `H${i}` })), die(10), "bellfounders-floor", { boss: true });
  for (const u of s.units) if (u.side === "monster") { u.down = true; u.hp = 0; }
  kinds.forEach((_, i) => { const u = s.units[i]; delete u.down; delete u.effects; Object.assign(u, cr(1, 1 + i), { hp: statsOf(u).hp }); });
  s.order = [...s.units.keys()]; s.at = 0; s.moved = false; s.round = 1; s.status = "playing";
  kinds.forEach((_, i) => actHero(s, i, "wait", undefined, die(10)));
  expect(s.boss!.status).toBe("up");
  Object.assign(s.units[s.boss!.unit!], cr(...boss));
  kinds.forEach((_, i) => {
    Object.assign(s.units[i], cr(...at[i]));
    if (o.hp) { s.units[i].maxHp = o.hp; s.units[i].hp = o.hp; }
    if (o.still) s.units[i].effects = [{ kind: "hidden", by: i, turns: 99 }];
  });
  s.boss!.phase = o.phase ?? 1;
  s.boss!.memo = { ...(o.due ? { due: o.due } : {}), ...(o.last ? { last: o.last } : {}) };
  s.log = [];
  return s;
}
const him = (s: ArenaState) => s.units[s.boss!.unit!];
const def = (s: ArenaState) => statsIn(s, s.boss!.unit!).defense;
const wait = (s: ArenaState, d: Draw = die(10)) => actHero(s, currentUnit(s)!, "wait", undefined, d);
const turn = (s: ArenaState, d: Draw = die(10)) => { const r = s.round; while (s.status === "playing" && s.round === r) wait(s, d); };
const of = <K extends ArenaLogEntry["t"]>(s: ArenaState, t: K) => s.log.filter((e): e is Extract<ArenaLogEntry, { t: K }> => e.t === t);
const said = (s: ArenaState) => of(s, "say").map((e) => e.text);
const hammers = (s: ArenaState) => of(s, "attack").filter((e) => e.action === "hammer").length;
const kinds = (s: ArenaState) => s.boss!.marks.map((m) => m.kind);

describe("his HP (the owner, 2026-12-17)", () => {
  it("12 against one hero alone; a party still builds from 20, 8 for each hero more; no other boss has a solo number", () => {
    const at = [[1, 1], [2, 2], [1, 2]] as const;
    const hp = (n: number) => { const s = floor(Array<"knight">(n).fill("knight"), at.slice(0, n) as never, [11, 7]); return [him(s).hp, statsOf(him(s)).hp]; };
    expect([hp(1), hp(2), hp(3)]).toEqual([[12, 12], [28, 28], [36, 36]]);
    expect(Object.values(BOSS_RULES).filter((r) => r.soloHp !== undefined).map((r) => r.kind)).toEqual(["bellfounder"]);
  });
});

describe("phase 1: the two notes", () => {
  it("the bands are the design's own lists: 23, 28, and 15 never marked", () => {
    expect([RIM.length, HALL.length, QUIET.length]).toEqual([23, 28, 15]);
    const s = floor(["knight"], [[1, 1]], [11, 7], { still: true });
    turn(s);
    expect(kinds(s)).toEqual(["lownote"]);
    expect(sorted(off(s.boss!.marks[0].hexes))).toEqual(sorted(RIM));
    turn(s);
    turn(s);
    expect(kinds(s)).toEqual(["highnote"]);
    expect(sorted(off(s.boss!.marks[0].hexes))).toEqual(sorted(HALL));
    expect(sorted([...RIM, ...HALL, ...QUIET])).toEqual(sorted(OPEN.map((p) => p.join(","))));
  });

  it("a Toll first, then hammer and Toll by turns; Low, High, Low; each rings in its own line", () => {
    const s = floor(["knight"], [[10, 7]], [11, 7], { hp: 400 });
    const seen: [string[], number][] = [];
    for (let i = 0; i < 6; i++) { s.log = []; turn(s); seen.push([kinds(s), hammers(s)]); }
    expect(seen).toEqual([[["lownote"], 0], [[], 1], [["highnote"], 0], [[], 1], [["lownote"], 0], [[], 1]]);
    const t = floor(["knight"], [[1, 1]], [11, 7], { still: true });
    for (let i = 0; i < 4; i++) turn(t);
    expect(said(t)).toEqual(["A low note rolls across the rim.", "A high note rings off the walls."]);
  });

  it("a note rolls +6 for 3 on whoever stands in it, and a mark that hit is his blow for the turn", () => {
    const s = floor(["cleric", "knight"], [[10, 6], [11, 5]], [11, 6], { last: "lownote", hp: 400 });
    turn(s);
    expect(kinds(s)).toEqual(["highnote"]);
    s.log = [];
    turn(s); // 10 + 6 = 16 vs 14
    expect(of(s, "attack").map((e) => [e.target, e.ability, e.mod, e.damage])).toEqual([[0, "highnote", 6, 3]]);
    const t = floor(["cleric"], [[10, 6]], [11, 6], { last: "lownote", hp: 400 });
    turn(t);
    t.log = [];
    turn(t, die(7)); // 13 vs 14 misses: then the hammer
    expect(hammers(t)).toBe(1);
  });
});

describe("phase 2: the Bell cracks", () => {
  it("a special every turn, Toll and Clapper Swing by turns, the Toll first, and the hammer when no mark hit", () => {
    const s = floor(["knight"], [[10, 7]], [11, 7], { hp: 400 });
    bossApi(s, die(10)).hurt(7); // 20: 13
    expect(of(s, "phase").map((e) => e.text)).toEqual(["The Bellfounder raps the Bell with his hammer. The note is wrong."]);
    const seen: [string, number][] = [];
    for (let i = 0; i < 4; i++) { s.log = []; turn(s, die(2)); seen.push([kinds(s).join(), hammers(s)]); } // a 2 never hits
    expect(seen.map((x) => x[0] === "swing")).toEqual([false, true, false, true]);
    expect(seen.map((x) => x[1])).toEqual([1, 1, 1, 1]);
  });

  it("the Toll is the note that catches more heroes, said loudly, the same one twice if it must", () => {
    const at: [number, number][] = [[4, 2], [4, 3], [2, 3]];
    const call = (o: Setup, spots = at) => { const s = floor(["knight", "cleric", "rogue"], spots, [11, 7], { phase: 2, due: "toll", still: true, ...o }); turn(s); return s; };
    const again = call({ last: "lownote" });
    expect([kinds(again), said(again)]).toEqual([["lownote"], ["The Bell is out of time. LOW again."]]);
    const fresh = call({ last: "highnote" });
    expect([kinds(fresh), said(fresh)]).toEqual([["lownote"], ["The Bell is out of time. LOW."]]);
    const high = call({ last: "highnote" }, [[2, 2], [2, 3], [4, 3]]);
    expect([kinds(high), said(high)]).toEqual([["highnote"], ["The Bell is out of time. HIGH again."]]);
    // A tie: the note he didn't call last.
    for (const [last, next] of [["lownote", "highnote"], ["highnote", "lownote"]]) expect(kinds(call({ last }, [[4, 3], [2, 3], [1, 1]]))).toEqual([next]);
  });

  it("the design's own fan: (10,2) (9,3) (10,4); the one who stays takes 4 and is shoved out to (9,5); he stood still", () => {
    const s = floor(["knight", "cleric", "wizard"], [[9, 3], [10, 4], [8, 1]], [10, 3], { phase: 2, due: "swing" });
    s.units[0].hp = 5; // as near as the cleric, and lower
    turn(s, die(2));
    expect(kinds(s)).toEqual(["swing"]);
    expect(sorted(off(s.boss!.marks[0].hexes))).toEqual(["10,2", "10,4", "9,3"]);
    s.log = [];
    expect(moveHero(s, 0, cr(8, 3))).toBeNull();
    const hp = s.units[1].hp;
    while (currentUnit(s) !== 2) wait(s);
    expect(him(s)).toMatchObject(cr(10, 3));
    wait(s);
    expect(of(s, "attack").map((e) => [e.target, e.ability, e.mod, e.damage])).toEqual([[1, "swing", 6, 4]]);
    expect(s.units[1]).toMatchObject({ ...cr(9, 5), hp: hp - 4 });
    expect(s.units[0]).toMatchObject(cr(8, 3));
    const seq = s.log.filter((e) => e.t === "land" || (e.t === "move" && e.unit === s.boss!.unit)).map((e) => e.t);
    expect(seq[0]).toBe("land"); // nothing of his own between the mark and the swing
  });

  it("a wall or a pit isn't marked and stops the shove", () => {
    const s = floor(["cleric"], [[4, 3]], [3, 3], { phase: 2, due: "swing", hp: 400 });
    turn(s, die(2));
    for (const h of off(s.boss!.marks[0].hexes)) expect(OPEN.map((p) => p.join(","))).toContain(h);
    turn(s); // east of (4,3) is the pit
    expect(of(s, "attack").at(-1)).toMatchObject({ ability: "swing", damage: 4 });
    expect(s.units[0]).toMatchObject(cr(4, 3));
  });

  it("no floor beside him (the hero across the pit from (4,3)), or nobody he can see: a Toll, with the Swing still owed", () => {
    const s = floor(["knight"], [[8, 3]], [4, 3], { phase: 2, due: "swing", last: "highnote", hp: 400 });
    const api = { ...bossApi(s, die(10)), walk: () => {} };
    BOSS_RULES.bellfounder.turn(api, s, true);
    expect(kinds(s)).toEqual(["lownote"]);
    expect(s.boss!.memo).toMatchObject({ due: "swing" });
    const t = floor(["knight"], [[4, 3]], [8, 3], { phase: 2, due: "swing", last: "highnote", still: true });
    turn(t);
    expect(kinds(t)).toEqual(["lownote"]);
    expect(t.boss!.memo).toMatchObject({ due: "swing" });
  });
});

describe("phase 3: the Great Bell comes down", () => {
  it("the chain snaps at the start of his next turn: defence 15 (11 Ringing), speed 3, hammer 5, the second look", () => {
    const s = floor(["knight"], [[1, 1]], [11, 7], { phase: 2, hp: 400 });
    him(s).hp = 4; // phase 3 begins at 3 of his solo 12
    bossApi(s, die(10)).hurt(1);
    expect(of(s, "phase").map((e) => e.text)).toEqual(["The chain groans. The Bellfounder grips it."]);
    expect([def(s), BOSS_RULES.bellfounder.look(s, s.boss!)]).toEqual([13, "base"]);
    turn(s);
    expect(said(s)[0]).toBe("The chain snaps. The Great Bell comes down, and he catches it on his shoulders and puts it on like a helm.");
    expect(BOSS_RULES.bellfounder.look(s, s.boss!)).toBe("phase3");
    expect(statsIn(s, s.boss!.unit!)).toMatchObject({ speed: 3, damage: 5, defense: 11 });
    delete him(s).effects;
    expect(def(s)).toBe(15);
  });

  it("the notes come from him: Near 1 to 2, Far 3 to 4, by turns with the Swing between, each with its line", () => {
    const s = floor(["knight"], [[1, 1]], [8, 5], { phase: 3, due: "toll", still: true });
    const near = "8,3 9,3 8,4 9,4 10,4 6,5 7,5 9,5 10,5 7,6 8,6 10,6 7,7 8,7 9,7".split(" "); // the design's two drawings
    const far = "6,1 7,1 8,1 9,1 10,1 8,2 10,2 11,2 10,3 11,3 11,4 12,4 4,5 5,5 11,5 5,6 6,6 11,6 5,7 6,7 10,7 11,7".split(" ");
    turn(s);
    expect(kinds(s)).toEqual(["near"]);
    expect(sorted(off(s.boss!.marks[0].hexes))).toEqual(sorted(near));
    for (const h of s.boss!.marks[0].hexes) expect([1, 2]).toContain(hexDistance(h, cr(8, 5)));
    turn(s); // everyone is hidden: no fan to aim, so the Toll goes on
    expect(kinds(s)).toEqual(["far"]);
    expect(sorted(off(s.boss!.marks[0].hexes))).toEqual(sorted(far));
    turn(s);
    expect(said(s)).toEqual(["The Bell on his shoulders hums, close and heavy.", "The Bell on his shoulders throws its voice across the floor."]);
    const t = floor(["knight"], [[10, 7]], [11, 7], { phase: 3, due: "toll", hp: 400 });
    const order: string[] = [];
    for (let i = 0; i < 5; i++) { turn(t, die(2)); order.push(...kinds(t)); }
    expect(order).toEqual(["near", "swing", "far", "swing", "near"]);
  });

  it("Ringing: from the turn he calls a Toll to the end of his next, and not a turn more", () => {
    const s = floor(["knight", "cleric"], [[10, 7], [1, 1]], [11, 7], { phase: 3, due: "toll", hp: 400 });
    expect(def(s)).toBe(15);
    turn(s, die(2));
    expect([kinds(s), def(s)]).toEqual([["near"], 11]);
    wait(s, die(2));
    expect(def(s)).toBe(11); // between two heroes
    wait(s, die(2));
    expect([kinds(s), def(s)]).toEqual([["swing"], 15]);
    turn(s, die(2));
    expect([kinds(s), def(s)]).toEqual([["far"], 11]);
    // Never before the helm.
    const t = floor(["knight"], [[10, 7]], [11, 7], { phase: 2, due: "toll", hp: 400 });
    turn(t, die(2));
    expect(def(t)).toBe(13);
  });
});

describe("the damper plates", () => {
  const onPlate = (o: Setup = {}, plate: [number, number] = [6, 1]) => floor(["knight", "cleric"], [plate, [10, 7]], [11, 7], { last: "lownote", hp: 400, ...o });
  it("two, at (6,1) and (6,5), laid as he rises", () => {
    const s = onPlate();
    expect(s.boss!.props!.map((p) => [p.key, ...off([p.hex])])).toEqual([["plate", "6,1"], ["plate", "6,5"]]);
  });

  it("USE silences the pending Toll and leaves him Rattled to the end of his next turn; each plate once", () => {
    const s = onPlate();
    expect(actHero(s, 0, "use", undefined, die(10))).toBe(ARENA_SENTENCES.nothingToUse); // nothing to damp yet
    turn(s);
    expect(kinds(s)).toEqual(["highnote"]);
    expect(legalFor(s)!.use).toEqual({ key: "plate", label: "Damp the Toll" });
    expect(def(s)).toBe(13);
    s.log = [];
    expect(actHero(s, 0, "use", undefined, die(10))).toBeNull();
    expect(currentUnit(s)).toBe(1); // it was the action
    expect(kinds(s)).toEqual([]);
    expect(of(s, "cancel")).toMatchObject([{ kind: "highnote", by: 0 }]);
    expect(def(s)).toBe(11);
    wait(s);
    expect(def(s)).toBe(13);
    expect(said(s)).toEqual([]); // it never rang
    expect(of(s, "attack").filter((e) => e.ability)).toEqual([]);
    turn(s);
    expect(kinds(s)).toEqual(["lownote"]);
    expect(actHero(s, 0, "use", undefined, die(10))).toBe(ARENA_SENTENCES.nothingToUse); // spent
    Object.assign(s.units[0], cr(6, 5));
    expect(actHero(s, 0, "use", undefined, die(10))).toBeNull(); // the other still works
    expect(s.boss!.props!.map((p) => p.spent)).toEqual([true, true]);
  });

  it("never a Swing; in phase 3 a Near or Far, and Rattled lies on top of Ringing", () => {
    const s = onPlate({ phase: 2, due: "swing" });
    turn(s, die(2));
    expect(kinds(s)).toEqual(["swing"]);
    expect(actHero(s, 0, "use", undefined, die(10))).toBe(ARENA_SENTENCES.nothingToUse);
    const t = onPlate({ phase: 3, due: "toll" }, [6, 5]);
    turn(t, die(2));
    expect(kinds(t)).toEqual(["near"]);
    expect(actHero(t, 0, "use", undefined, die(10))).toBeNull();
    expect([kinds(t), def(t)]).toEqual([[], 9]);
    wait(t, die(2));
    expect(def(t)).toBe(15);
  });
});

describe("a phase crossed", () => {
  it("with a mark pending: it rings exactly as marked, nothing new that turn, the new rhythm on the next", () => {
    const s = floor(["knight"], [[10, 7]], [11, 7], { hp: 400 });
    turn(s, die(2));
    const was = JSON.stringify(s.boss!.marks[0]);
    bossApi(s, die(2)).hurt(7);
    expect(JSON.stringify(s.boss!.marks[0])).toBe(was);
    s.log = [];
    turn(s, die(2));
    expect(off(of(s, "land")[0].hexes)).toHaveLength(23);
    expect([kinds(s), s.boss!.phase, hammers(s)]).toEqual([[], 1, 1]);
    turn(s, die(2));
    expect([s.boss!.phase, kinds(s).length, said(s).at(-1)!.startsWith("The Bell is out of time.")]).toEqual([2, 1, true]);
  });

  it("both in one blow: both said, the old mark lands, then straight to the helm and a Near note", () => {
    const s = floor(["knight"], [[10, 7]], [11, 7], { hp: 400 });
    turn(s, die(2));
    bossApi(s, die(2)).hurt(9);
    expect(of(s, "phase").map((e) => e.phase)).toEqual([2, 3]);
    turn(s, die(2));
    expect([kinds(s), s.boss!.phase]).toEqual([[], 1]);
    turn(s, die(2));
    expect([kinds(s), s.boss!.phase, def(s)]).toEqual([["near"], 3, 11]);
    expect(said(s).filter((x) => x.startsWith("The Bell is out of time"))).toEqual([]);
  });

  it("the pending mark damped: the new phase begins on the very next turn", () => {
    const s = floor(["knight"], [[6, 1]], [11, 7], { hp: 400, last: "lownote" });
    turn(s, die(2));
    bossApi(s, die(2)).hurt(7);
    actHero(s, 0, "use", undefined, die(2));
    expect([s.boss!.phase, kinds(s).length]).toEqual([2, 1]);
  });
});

describe("the way out", () => {
  it("the west door, Juno's corner: with him at (1,4) or (2,4) a hero in the doorway can't leave Near: he calls Far, and no Swing", () => {
    for (const boss of [[1, 4], [2, 4]] as [number, number][]) {
      const s = floor(["knight"], [[0, 4]], boss, { phase: 3, due: "toll", still: true });
      turn(s);
      expect(him(s)).toMatchObject(cr(...boss));
      expect(kinds(s)).toEqual(["far"]);
    }
    const t = floor(["knight"], [[0, 4]], [1, 4], { phase: 2, due: "swing", hp: 400 });
    turn(t, die(2));
    expect(kinds(t)).toHaveLength(1);
    expect(kinds(t)).not.toContain("swing");
    // The east doorway opens three ways: no corner there.
    const e = floor(["knight"], [[12, 4]], [11, 4], { phase: 3, due: "toll", hp: 400 });
    turn(e, die(2));
    expect(kinds(e)).toEqual(["near"]);
  });

  it("one hero, every hex of hers by every hex of his: the only Near or Far with no way out are the west door's two", () => {
    const stuck: string[] = [];
    const s = floor(["knight"], [[1, 1]], [11, 7], { phase: 3 });
    for (const b of OPEN) for (const h of OPEN) {
      if (b === h) continue;
      Object.assign(him(s), cr(...b));
      Object.assign(s.units[0], cr(...h));
      const api = bossApi(s, die(2));
      for (const [note, from, to] of [["near", 1, 2], ["far", 3, 4]] as const) {
        const d = hexDistance(cr(...b), cr(...h));
        if (d < from || d > to) continue;
        if (!api.fair(api.hexes().filter((x) => { const n = hexDistance(cr(...b), x); return n >= from && n <= to; }))) stuck.push(`${note} ${b.join()} ${h.join()}`);
      }
    }
    expect(stuck).toEqual(["near 1,4 0,4", "near 2,4 0,4"]);
  });

  it("a crowd in the exits: the other note; neither fair: his hammer, and the Toll stays due", () => {
    // (6,1) leaves the rim only at (3,1) and (9,1), and friends stand on both.
    const s = floor(["knight", "cleric", "rogue"], [[6, 1], [3, 1], [9, 1]], [11, 7], { still: true });
    turn(s);
    expect(kinds(s)).toEqual(["highnote"]);
    const t = floor(["knight", "cleric"], [[8, 3], [10, 7 - 2]], [9, 4], { hp: 400 });
    const api = bossApi(t, die(2));
    api.ground("burning", api.hexes().filter((h) => t.units.slice(0, 2).every((u) => hexDistance(h, u) > 0)), 9);
    turn(t, die(2));
    expect([kinds(t), hammers(t)]).toEqual([[], 1]);
    delete t.boss!.ground;
    turn(t, die(2));
    expect(kinds(t)).toEqual(["lownote"]);
  });

  it("600 seeded positions: everyone in a mark can step out within 3, and his own hex is never in it", () => {
    const seen: Record<string, number> = {};
    for (let seed = 1; seed <= 600; seed++) {
      const draw = seeded(seed);
      const n = 1 + draw(5);
      const phase = (1 + draw(3)) as 1 | 2 | 3;
      const spots: [number, number][] = [];
      while (spots.length < n + 1) { const p = OPEN[draw(OPEN.length)]; if (!spots.includes(p)) spots.push(p); }
      const s = floor(Array.from({ length: n }, () => ARENA_HEROES[draw(ARENA_HEROES.length)]), spots.slice(1), spots[0],
        { phase, due: phase > 1 && draw(2) ? "swing" : "toll", last: ["lownote", "highnote", "near", "far"][draw(4)], hp: 500 });
      turn(s, draw);
      const occ = new Set(s.units.filter((u) => !u.down).map(hexKey));
      expect(s.boss!.marks.length).toBeLessThanOrEqual(1);
      for (const m of s.boss!.marks) {
        seen[m.kind] = (seen[m.kind] ?? 0) + 1;
        const on = new Set(m.hexes.map(hexKey));
        expect(on.has(hexKey(him(s)))).toBe(false);
        s.units.slice(0, n).forEach((u, i) => {
          if (on.has(hexKey(u))) expect([...pathCosts(s, i, 3).keys()].some((k) => !on.has(k) && !occ.has(k)), `seed ${seed}: hero ${i}`).toBe(true);
        });
      }
    }
    for (const k of ["lownote", "highnote", "near", "far", "swing"]) expect(seen[k], k).toBeGreaterThan(20);
  }, 60_000);
});

describe("whole games", () => {
  it("1 to 5 bots: every one ends, nothing throws, every phase is seen, every line is in words", () => {
    const phases = new Set<number>();
    let won = 0;
    for (let n = 1; n <= 5; n++) {
      for (let seed = 1; seed <= 12; seed++) {
        const draw = seeded(seed * 10 + n);
        const s = startArena(Array.from({ length: n }, (_, i) => ({ kind: ARENA_HEROES[draw(ARENA_HEROES.length)], name: `H${i}` })), draw, "bellfounders-floor", { boss: true });
        for (let k = 0; k < 400 && s.status === "playing"; k++) {
          playBotTurn(s, draw);
          if (s.boss?.status === "up") phases.add(s.boss.phase);
          for (const e of s.log) expect(logWords(s, e)).not.toMatch(/undefined|NaN|lownote|highnote/);
        }
        expect(s.status, `${n} heroes, seed ${seed}`).not.toBe("playing");
        if (s.status === "won") won++;
      }
    }
    expect([...phases].sort()).toEqual([1, 2, 3]);
    expect(won).toBeGreaterThan(0);
  }, 60_000);
});
