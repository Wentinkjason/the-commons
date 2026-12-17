// What: the arena bosses' engine (card #8, 2026-12-17): each promise in src/arena/boss.ts's header, on boards built by
// hand. The Undertow's rule is swapped here for a small test rule (its map is the Flooded Hall), so every hook of the
// contract is exercised whatever the five real bosses do; each boss's own rules have their own file.
// Why: five bosses are built on this engine side by side; a promise that breaks here breaks all of them.
// How to tell it works: `npx vitest run test/arena-boss.test.ts` (in packages/shared).
// What makes it stale: a change to the contract (boss.ts).
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArenaMark, BossApi, BossRule } from "../src/index.js";

const T = vi.hoisted(() => ({
  land: undefined as undefined | ((api: BossApi, m: ArenaMark) => boolean),
  turn: undefined as undefined | ((api: BossApi, landed: boolean) => void),
  phase: undefined as undefined | ((api: BossApi, p: number) => void),
  worth: true,
}));
vi.mock("../src/arena/bosses/undertow.js", () => {
  const UNDERTOW: BossRule = {
    kind: "undertow", map: "flooded-hall", author: "Juno", hp: 18,
    anchors: [[7, 4], [7, 5]],
    entrance: ["IT COMES.", "IT STANDS."], phases: ["PHASE TWO.", "PHASE THREE."], fall: "IT FALLS.",
    specials: {
      tide: { key: "tide", name: "Rising Tide", dodge: "Stand on the other shore", damage: 2 },
      pull: { key: "pull", name: "Undertow Pull", dodge: "Leave the lane", toHit: 6, damage: 4 },
    },
    brief: "Read the marks.",
    land: (api, _s, m) => (T.land ? T.land(api, m) : api.caught(m.hexes).map((i) => api.hit(i, m.kind)).some(Boolean)),
    turn: (api, _s, landed) => { T.turn?.(api, landed); },
    phase: (api, _s, p) => { T.phase?.(api, p); },
    stats: (_s, b) => (b.phase === 3 ? { speed: 6 } : {}),
    use: {
      label: (_s, _b, p) => (p.key === "lantern" ? "Drown the lantern" : undefined),
      run: (api, _s, _h, p) => { api.spend(p.key, p.hex); for (const m of [...api.boss.marks]) api.cancel(m.id); api.hurt(4); },
      worth: () => T.worth,
    },
    look: () => "base",
  };
  return { UNDERTOW };
});

import {
  ARENA_BOSSES, ARENA_HEROES, ARENA_MAPS, ARENA_MAP_KEYS, ARENA_MONSTERS, ARENA_SENTENCES, ARENA_ABILITY_KEYS, BOSS_RULES, BOSS_SPECIAL_KEYS, UNIT_STATS,
  actHero, arenaText, arenaView, bossApi, bossOfMap, cloneArena, currentUnit, exitHeroes, hexDistance, hexKey, legalFor, logWords, moveHero, offsetToAxial,
  playBotTurn, startArena, stateOfView, statsIn, statsOf, tileAt, type ArenaState, type Draw, type HeroKind, type Hex,
} from "../src/index.js";

const cr = offsetToAxial;
/** Every d20 shows `face`; any other die its lowest. */
const die = (face: number): Draw => (n) => (n === 20 ? face - 1 : 0);
const keys = (hs: readonly Hex[]) => hs.map(hexKey).sort();
const ME = { type: "user" as const, id: "u1" };

/** An arena with a boss whose regulars are already off the board, the heroes where asked, the first hero to act. */
function cleared(kinds: HeroKind[], at: [number, number][], boss = true): ArenaState {
  const s = startArena(kinds.map((kind, i) => ({ kind, name: `H${i}`, ...(i === 0 ? { member: ME } : {}) })), die(10), "flooded-hall", { boss });
  for (const u of s.units) if (u.side === "monster") { u.down = true; u.hp = 0; }
  s.status = "playing";
  s.units.slice(0, kinds.length).forEach((u, i) => { delete u.down; Object.assign(u, cr(...at[i]), { hp: statsOf(u).hp }); delete u.effects; });
  s.order = [...s.units.keys()];
  s.at = 0; s.moved = false; s.round = 1; s.log = [];
  return s;
}
/** Every hero waits until the boss stands (its own first turn still to come). */
function risen(kinds: HeroKind[], at: [number, number][]): ArenaState {
  const s = cleared(kinds, at);
  for (let i = 0; i < kinds.length; i++) expect(actHero(s, i, "wait", undefined, die(10))).toBeNull();
  expect(s.boss!.status).toBe("up");
  return s;
}
/** Every hero waits: the boss takes its turn. */
const round = (s: ArenaState, d: Draw = die(10)) => { const r = s.round; while (s.status === "playing" && s.round === r) actHero(s, currentUnit(s)!, "wait", undefined, d); };
const bossUnit = (s: ArenaState) => s.units[s.boss!.unit!];
const logged = (s: ArenaState, t: string) => s.log.filter((e) => e.t === t);

beforeEach(() => { T.land = T.turn = T.phase = undefined; T.worth = true; });

describe("the registry", () => {
  it("one boss a map, its numbers the unit's own, every special's key only its own", () => {
    expect(Object.keys(BOSS_RULES).sort()).toEqual([...ARENA_BOSSES].sort());
    for (const key of ARENA_MAP_KEYS) expect(bossOfMap(key).map, key).toBe(key);
    for (const k of ARENA_BOSSES) {
      const r = BOSS_RULES[k];
      expect(r.kind).toBe(k);
      expect(r.hp, k).toBe(UNIT_STATS[k].hp);
      for (const [c, row] of r.anchors) expect(["floor", "water", "door"], `${k} ${c},${row}`).toContain(tileAt(ARENA_MAPS[r.map], cr(c, row)));
      for (const [key, sp] of Object.entries(r.specials)) expect(sp.key).toBe(key);
      for (const w of [...r.entrance, ...r.phases, r.fall, r.brief, ...Object.values(r.specials).flatMap((x) => [x.name, x.dodge])]) expect(w).not.toMatch(/—/);
    }
    const all = [...BOSS_SPECIAL_KEYS, ...ARENA_ABILITY_KEYS, ...ARENA_MONSTERS, "attack", "heal", "wait", "use", "burning", "entrance"];
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("it comes", () => {
  it("an arena started without one has none, and is won when the last regular falls", () => {
    const s = cleared(["knight"], [[1, 3]], false);
    expect("boss" in s).toBe(false);
    actHero(s, 0, "wait", undefined, die(10));
    expect(s.status).toBe("won");
    expect(arenaView(s, { id: "a", turnNumber: 1, startedBy: ME, startedAt: "" })).not.toHaveProperty("boss");
  });

  it("the last regular's fall is its cue: marked, said, and the heroes keep the rest of the round", () => {
    const s = cleared(["knight", "cleric"], [[1, 3], [1, 2]]);
    expect(s.boss).toMatchObject({ kind: "undertow", status: "waiting", phase: 1 });
    actHero(s, 0, "wait", undefined, die(10));
    expect(s.status).toBe("playing");
    expect(currentUnit(s)).toBe(1);
    expect(s.boss).toMatchObject({ status: "coming", anchor: cr(7, 4) });
    expect(s.boss!.marks).toHaveLength(1);
    expect(s.boss!.marks[0]).toMatchObject({ kind: "entrance", round: 1 });
    expect(s.boss!.marks[0].hexes[0]).toEqual(cr(7, 4));
    expect(s.boss!.marks[0].hexes).toHaveLength(7);
    expect(logged(s, "boss").map((e) => logWords(s, e))).toEqual(["IT COMES."]);
  });

  it("at the round's turn it stands, last in the order, with +8 HP a hero past the first, and the clock gains 10", () => {
    const spots: [number, number][] = [[1, 3], [1, 2], [1, 4], [2, 3], [2, 2]];
    for (let n = 1; n <= 5; n++) {
      const s = risen(ARENA_HEROES.slice(0, n), spots.slice(0, n));
      const u = bossUnit(s);
      expect([s.round, s.roundLimit, s.order.at(-1)]).toEqual([2, 30, s.boss!.unit]);
      expect([u.hp, statsOf(u).hp]).toEqual([18 + 8 * (n - 1), 18 + 8 * (n - 1)]);
      expect(u.side).toBe("monster");
      expect(s.boss!.marks).toEqual([]);
      expect(logged(s, "boss").map((e) => logWords(s, e))).toEqual(["IT COMES.", "IT STANDS."]);
    }
  });

  it("the ring is shoved one hex straight out, unhurt; a wall or a unit stops it", () => {
    // (8,4) east of the anchor goes to (9,4). (8,5) is a pillar; (7,5)'s hero can't go south-west... it goes to (6,6).
    const s = risen(["knight", "cleric"], [[8, 4], [7, 5]]);
    expect(s.units[0]).toMatchObject({ ...cr(9, 4), hp: statsOf(s.units[0]).hp });
    expect(hexDistance(s.units[1], cr(7, 4))).toBe(2);
    expect(logged(s, "move").every((e) => e.t === "move" && e.how === "shove")).toBe(true);
    const t = risen(["knight", "cleric"], [[8, 4], [9, 4]]); // the cleric is in the way
    expect(t.units[0]).toMatchObject(cr(8, 4));
  });

  it("a taken anchor: the first free fallback, then the nearest dry floor, and the ring moves with it", () => {
    const s = risen(["knight"], [[7, 4]]);
    expect(s.boss!.anchor).toEqual(cr(7, 5));
    expect(bossUnit(s)).toMatchObject(cr(7, 5));
    const t = risen(["knight", "cleric"], [[7, 4], [7, 5]]);
    expect(hexDistance(t.boss!.anchor!, cr(7, 4))).toBe(1);
    expect(tileAt(ARENA_MAPS["flooded-hall"], t.boss!.anchor!)).toBe("floor");
    // Taken after it was marked: it moves when it rises.
    const v = cleared(["rogue", "cleric"], [[1, 3], [5, 6]]);
    actHero(v, 0, "wait", undefined, die(10));
    expect(v.boss!.anchor).toEqual(cr(7, 4));
    Object.assign(v.units[1], cr(7, 4));
    actHero(v, 1, "wait", undefined, die(10));
    expect(bossUnit(v)).toMatchObject(cr(7, 5));
  });

  it("the last regular fell in the last round: it still comes, and time runs out at round 30 in words", () => {
    const s = cleared(["knight"], [[1, 3]]);
    s.round = 20;
    actHero(s, 0, "wait", undefined, die(10));
    expect([s.status, s.round, s.roundLimit, s.boss!.status]).toEqual(["playing", 21, 30, "up"]);
    while (s.status === "playing") actHero(s, 0, "wait", undefined, die(10));
    expect([s.status, s.reason, s.round]).toEqual(["lost", "time", 30]);
    expect(logWords(s, s.log.at(-1)!)).toContain("round 30 ended");
    expect(arenaText(s, 1)).toContain("Round 30 of 30.");
  });

  it("the heroes all down while it is coming: lost", () => {
    const s = cleared(["knight", "cleric"], [[1, 3], [1, 2]]);
    actHero(s, 0, "wait", undefined, die(10));
    expect(s.boss!.status).toBe("coming");
    Object.assign(s.units[1], { hp: 0, down: true });
    exitHeroes(s, [ME], die(10));
    expect([s.status, s.reason]).toEqual(["lost", "fallen"]);
    expect(arenaText(s, 1)).not.toContain("Boss:"); // it never came
  });
});

describe("the breather (the API asks for it with every boss; off here unless asked for)", () => {
  const hurtParty = (breather: boolean) => {
    const s = startArena([{ kind: "knight", name: "A" }, { kind: "cleric", name: "B" }, { kind: "rogue", name: "C" }], die(10), "flooded-hall", { boss: true, breather });
    for (const u of s.units) if (u.side === "monster") { u.down = true; u.hp = 0; }
    s.order = [...s.units.keys()]; s.at = 0; s.moved = false; s.log = [];
    s.units.slice(0, 3).forEach((u, i) => { delete u.down; delete u.effects; Object.assign(u, cr(1, 2 + i)); });
    s.units[0].hp = 4; s.units[1].hp = statsOf(s.units[1]).hp; Object.assign(s.units[2], { hp: 0, down: true });
    actHero(s, 0, "wait", undefined, die(10));
    return s;
  };
  it("as it is coming every standing hero gets back half its missing HP, rounded up, on one line; the fallen stay down", () => {
    const full = statsOf({ kind: "knight" }).hp;
    const s = hurtParty(true);
    expect(s.units.slice(0, 3).map((u) => u.hp)).toEqual([4 + Math.ceil((full - 4) / 2), statsOf(s.units[1]).hp, 0]);
    expect(s.log.map((e) => e.t)).toEqual(["wait", "boss", "say"]);
    const off = hurtParty(false);
    expect(off.units[0].hp).toBe(4);
    expect(off.boss).not.toHaveProperty("breather");
    expect(off.log.map((e) => e.t)).toEqual(["wait", "boss"]);
  });
});

describe("marks", () => {
  it("land at the start of its next turn, as marked, after every hero has had one; its own hex is left out", () => {
    const s = risen(["knight", "cleric"], [[1, 3], [1, 2]]);
    T.turn = (api, landed) => { if (!landed && !api.boss.marks.length) api.call("tide", [cr(1, 3), cr(1, 2), cr(1, 2), s.units[api.me], cr(0, 0)]); };
    round(s);
    expect(s.boss!.marks).toHaveLength(1);
    expect(keys(s.boss!.marks[0].hexes)).toEqual(keys([cr(1, 3), cr(1, 2)]));
    const hp = s.units.map((u) => u.hp);
    moveHero(s, 0, cr(2, 3));
    actHero(s, 0, "wait", undefined, die(10));
    expect(s.units.map((u) => u.hp)).toEqual(hp);
    actHero(s, 1, "wait", undefined, die(10));
    expect(s.units[0].hp).toBe(hp[0]);
    expect(s.units[1].hp).toBe(hp[1] - 2); // no toHit: 2 without a roll
    expect(logged(s, "land").at(-1)).toMatchObject({ kind: "tide", hit: [1] });
    expect(logWords(s, logged(s, "harm").at(-1)!)).toBe(`H1 took 2 from Rising Tide: ${hp[1] - 2} HP left.`);
  });

  it("a special rolls its own to-hit; a raised shield, a bubble and a guard work on both kinds", () => {
    const s = risen(["knight", "warden"], [[1, 3], [1, 2]]);
    const api = bossApi(s, die(7));
    const hp = s.units[0].hp;
    expect(api.hit(0, "pull")).toBe(false); // 7 + 6 = 13 vs 14
    expect(logged(s, "attack").at(-1)).toMatchObject({ mod: 6, versus: 14, ability: "pull", action: "pull" });
    expect(bossApi(s, die(8)).hit(0, "pull")).toBe(true);
    expect(s.units[0].hp).toBe(hp - 4);
    expect(logWords(s, logged(s, "attack").at(-1)!)).toContain("with Undertow Pull");
    for (const kind of ["pull", "tide"]) {
      s.units[0].hp = hp;
      s.units[0].effects = [{ kind: "shield", by: 0, turns: 3 }];
      expect(bossApi(s, die(15)).hit(0, kind), kind).toBe(false);
      expect(s.units[0].hp).toBe(hp);
      s.units[0].effects = [{ kind: "bubble", by: 1, pool: 1 }];
      expect(bossApi(s, die(15)).hit(0, kind), kind).toBe(true);
      expect(s.units[0].hp).toBe(hp - (kind === "pull" ? 3 : 1));
      s.units[0].hp = hp;
      const w = s.units[1].hp;
      s.units[0].effects = [{ kind: "guarded", by: 1 }];
      expect(bossApi(s, die(15)).hit(0, kind), kind).toBe(true);
      expect([s.units[0].hp, s.units[1].hp]).toEqual([hp, w - (kind === "pull" ? 4 : 2)]);
    }
  });

  it("fair: everyone in it can step out within 3, never onto another unit nor through fire", () => {
    const s = risen(["knight", "cleric"], [[1, 1], [9, 7]]);
    const api = bossApi(s, die(10));
    const near = (h: Hex, n: number) => api.hexes().filter((x) => hexDistance(x, h) <= n);
    expect(api.fair(near(cr(1, 1), 1))).toBe(true);
    expect(api.fair(near(cr(1, 1), 3))).toBe(false);
    expect(api.fair(near(cr(5, 6), 1))).toBe(true); // nobody in it
    const one = cr(3, 1); // the only way out, and then a friend stands on it
    const allBut = api.hexes().filter((h) => hexKey(h) !== hexKey(one) && hexKey(h) !== hexKey(cr(9, 7)));
    expect(api.fair(allBut)).toBe(true);
    Object.assign(s.units[1], one);
    expect(api.fair(allBut)).toBe(false);
    Object.assign(s.units[1], cr(9, 7));
    api.ground("burning", near(cr(1, 1), 2).filter((h) => hexDistance(h, cr(1, 1)) === 2), 2);
    expect(api.fair(near(cr(1, 1), 1))).toBe(false); // out only through the fire
  });

  it("walk keeps off the hexes it is told to avoid: never through one, never staying on one", () => {
    const go = (from: [number, number], avoid?: Hex[]) => {
      const s = risen(["knight"], [[3, 6]]);
      Object.assign(bossUnit(s), cr(...from));
      bossApi(s, die(10)).walk(avoid);
      return hexKey(bossUnit(s));
    };
    const west = hexKey(cr(5, 6)); // from (6,6), one step puts the knight in reach 2; from (5,6) he is in reach already
    expect(go([6, 6])).toBe(west);
    expect(go([6, 6], [cr(5, 6)])).not.toBe(west);
    expect(go([5, 6])).toBe(west);
    expect(go([5, 6], [cr(5, 6)])).not.toBe(west);
  });

  it("shove, pull and cancel", () => {
    const s = risen(["knight"], [[2, 4]]);
    const api = bossApi(s, die(10));
    const from = { ...cr(2, 4) };
    expect(api.shove(0, 0)).toBe(true);
    expect(s.units[0]).toMatchObject({ q: from.q + 1, r: from.r });
    expect(api.pull(0, [1, 2, 3].map((i) => ({ q: from.q + 1 + i, r: from.r })), 2)).toBe(2);
    expect(s.units[0]).toMatchObject({ q: from.q + 3, r: from.r });
    expect(logged(s, "move").slice(-2).map((e) => e.t === "move" && e.how)).toEqual(["shove", "pull"]);
    api.call("tide", [cr(1, 1)]);
    api.cancel(s.boss!.marks[0].id);
    expect(s.boss!.marks).toEqual([]);
    expect(logWords(s, s.log.at(-1)!)).toBe("Rising Tide was stopped.");
  });

  it("rush says he charged, or the word it is given", () => {
    const s = risen(["knight"], [[1, 3]]);
    const api = bossApi(s, die(10));
    api.rush(cr(8, 4));
    expect(s.log.at(-1)).toMatchObject({ t: "move", how: "charge" });
    expect(logWords(s, s.log.at(-1)!)).toMatch(/ charged /);
    api.rush(cr(7, 4), "carriage");
    expect(bossUnit(s)).toMatchObject(cr(7, 4));
    expect(s.log.at(-1)).toMatchObject({ t: "move", how: "carriage" });
    expect(logWords(s, s.log.at(-1)!)).toMatch(/ stepped off the carriage, \(6,4\) to \(5,4\)\.$/);
  });
});

describe("phases", () => {
  it("begin at the floor of 66% and 33%, announced at once, the rhythm on its next turn", () => {
    const s = risen(["knight"], [[1, 3]]); // 18 HP: 11 and 5
    const began: number[] = [];
    T.phase = (_api, p) => began.push(p);
    const api = bossApi(s, die(10));
    api.hurt(6);
    expect(s.boss).toMatchObject({ phase: 1 });
    expect(s.boss!.next).toBeUndefined();
    api.hurt(1);
    expect(s.boss).toMatchObject({ phase: 1, next: 2 });
    expect(logged(s, "phase").map((e) => logWords(s, e))).toEqual(["PHASE TWO."]);
    api.mend(5); // healing never takes it back
    expect(s.boss!.next).toBe(2);
    round(s);
    expect(began).toEqual([2]);
    expect(s.boss!.phase).toBe(2);
    expect(s.boss!.next).toBeUndefined();
    expect(s.boss!.beat).toBe(1);
  });

  it("both thresholds in one blow: both said, and it goes to 3", () => {
    const s = risen(["knight"], [[1, 3]]);
    const began: number[] = [];
    T.phase = (_api, p) => began.push(p);
    bossApi(s, die(10)).hurt(13);
    expect(s.boss!.next).toBe(3);
    expect(logged(s, "phase").map((e) => logWords(s, e))).toEqual(["PHASE TWO.", "PHASE THREE."]);
    round(s);
    expect(began).toEqual([3]);
    expect(statsIn(s, s.boss!.unit!).speed).toBe(6);
  });

  it("a mark pending as it crosses lands as marked, and the new special waits for the turn after", () => {
    const s = risen(["knight"], [[1, 3]]);
    const began: number[] = [];
    T.phase = (_api, p) => began.push(p);
    T.turn = (api) => { if (!api.boss.marks.length) api.call(api.boss.phase === 1 ? "tide" : "pull", [cr(1, 3)]); };
    round(s);
    const was = JSON.stringify(s.boss!.marks[0].hexes);
    bossApi(s, die(10)).hurt(8);
    expect(JSON.stringify(s.boss!.marks[0].hexes)).toBe(was);
    round(s); // lands; nothing new is called
    expect(logged(s, "land")).toHaveLength(1);
    expect(began).toEqual([]);
    expect(s.boss!.marks).toEqual([]);
    round(s); // the new phase
    expect(began).toEqual([2]);
    expect(s.boss!.marks.map((m) => m.kind)).toEqual(["pull"]);
  });
});

describe("effects on it", () => {
  it("dazed: its next turn goes by, heroes have +2 to hit it until that turn ends", () => {
    const s = risen(["knight"], [[1, 3]]);
    let turns = 0;
    T.turn = (api) => { turns++; if (turns === 1) api.effect("dazed", 1); };
    round(s);
    expect(bossUnit(s).effects).toEqual([expect.objectContaining({ kind: "dazed" })]);
    expect(arenaText(s, 1)).toContain("DAZED (loses its next turn");
    Object.assign(s.units[0], { q: bossUnit(s).q - 1, r: bossUnit(s).r });
    actHero(s, 0, "attack", s.boss!.unit, die(7)); // 7 + 4 + 2 = 13
    expect(logged(s, "attack").at(-1)).toMatchObject({ mod: 6, outcome: "hit" });
    expect(turns).toBe(1);
    expect(logged(s, "dazed")).toHaveLength(1);
    expect(bossUnit(s).effects).toBeUndefined();
    round(s);
    expect(turns).toBe(2);
  });

  it("rattled, ringing and exposed change its defence, in the roll and on the board", () => {
    const s = risen(["knight"], [[1, 3]]);
    const me = s.boss!.unit!;
    const api = bossApi(s, die(10));
    for (const [kind, by] of [["rattled", 2], ["ringing", 4], ["exposed", 2]] as const) {
      delete bossUnit(s).effects;
      api.effect(kind, 1);
      expect(statsIn(s, me).defense).toBe(13 - by);
      expect(arenaText(s, 1)).toContain(`defence ${13 - by}, attack +4`);
    }
  });
});

describe("the ground", () => {
  it("burning hurts 2 on entering or ending a turn on it, once a round, then leaves ash, then nothing", () => {
    const s = risen(["rogue"], [[1, 6]]);
    const api = bossApi(s, die(10));
    api.ground("burning", [cr(2, 6)], 2, { kind: "ash", left: 1 });
    const hp = s.units[0].hp;
    const l = legalFor(s)!;
    expect(l.moves.find((m) => hexKey(m) === hexKey(cr(2, 6)))!.burns).toBe(true);
    expect(l.moves.find((m) => hexKey(m) === hexKey(cr(3, 6)))!.burns).toBeUndefined(); // it walks round
    expect(moveHero(s, 0, cr(2, 6), die(10))).toBeNull();
    expect(s.units[0].hp).toBe(hp - 2);
    actHero(s, 0, "wait", undefined, die(10)); // the same round: no second burn
    expect(s.units[0].hp).toBe(hp - 2);
    round(s); // a new round, still on it
    expect(s.units[0].hp).toBe(hp - 4);
    expect(s.boss!.ground).toEqual([{ kind: "ash", hex: cr(2, 6), left: 1 }]);
    round(s);
    expect(s.boss!.ground).toBeUndefined();
  });

  it("ash and flooded cost 2, drained water 1; a burn can fell the last hero and the turn passes", () => {
    const s = risen(["rogue"], [[1, 6]]);
    const api = bossApi(s, die(10));
    const cost = (h: Hex) => legalFor(s)!.moves.find((m) => hexKey(m) === hexKey(h))?.cost;
    expect(cost(cr(2, 6))).toBe(1);
    api.ground("ash", [cr(2, 6)], 3);
    expect(cost(cr(2, 6))).toBe(2);
    api.ground("flooded", [cr(2, 6)], 3);
    expect(cost(cr(2, 6))).toBe(2);
    Object.assign(s.units[0], cr(4, 5));
    expect(cost(cr(5, 5))).toBe(2);
    api.ground("drained", [cr(5, 5)], 1);
    expect(cost(cr(5, 5))).toBe(1);
    s.units[0].hp = 1;
    api.ground("burning", [cr(5, 5)], 1);
    moveHero(s, 0, cr(5, 5), die(10));
    expect([s.status, s.reason]).toEqual(["lost", "fallen"]);
  });
});

describe("props", () => {
  it("USE takes the action on a prop underfoot, with its refusal elsewhere and when it is spent", () => {
    const s = risen(["knight", "cleric"], [[1, 3], [1, 2]]);
    const api = bossApi(s, die(10));
    api.prop("lantern", [cr(1, 3)]);
    api.call("tide", [cr(9, 6)]);
    expect(legalFor(s)!.use).toEqual({ key: "lantern", label: "Drown the lantern" });
    expect(arenaText(s, 1)).toContain("use (the lantern you stand on: Drown the lantern)");
    const hp = bossUnit(s).hp;
    expect(actHero(s, 0, "use", undefined, die(10))).toBeNull();
    expect(currentUnit(s)).toBe(1); // it was the action
    expect(bossUnit(s).hp).toBe(hp - 4);
    expect(s.units[0].dealt).toBe(4); // the hero's own work
    expect(logged(s, "cancel").at(-1)).toMatchObject({ by: 0 });
    expect(logged(s, "use").map((e) => logWords(s, e))).toEqual([`H0 used the lantern at (${cr(1, 3).q},3): Drown the lantern.`]);
    expect(legalFor(s)!.use).toBeUndefined();
    expect(actHero(s, 1, "use", undefined, die(10))).toBe(ARENA_SENTENCES.nothingToUse);
    Object.assign(s.units[1], cr(1, 3));
    Object.assign(s.units[0], cr(2, 3));
    expect(actHero(s, 1, "use", undefined, die(10))).toBe(ARENA_SENTENCES.nothingToUse); // spent
  });
});

describe("it falls: won, once, whatever brought it down", () => {
  const ends = (s: ArenaState) => {
    expect([s.status, s.reason, s.boss!.status]).toEqual(["won", "cleared", "down"]);
    expect(logged(s, "end")).toHaveLength(1);
    const tail = s.log.map((e) => (e.t === "boss" ? e.beat : e.t)).filter((t) => ["down", "fall", "end"].includes(t));
    expect(tail.slice(-3)).toEqual(["down", "fall", "end"]);
    expect(s.boss!.marks).toEqual([]);
  };
  const low = (kinds: HeroKind[], at: [number, number][]) => { const s = risen(kinds, at); bossUnit(s).hp = 1; return s; };

  it("a blow", () => {
    const s = low(["knight"], [[1, 3]]);
    Object.assign(s.units[0], { q: bossUnit(s).q - 1, r: bossUnit(s).r });
    bossApi(s, die(10)).call("tide", [cr(1, 1)]);
    actHero(s, 0, "attack", s.boss!.unit, die(20));
    ends(s);
  });
  it("its own crash, on its turn", () => {
    const s = low(["knight"], [[1, 3]]);
    let after = 0;
    T.land = (api) => { api.hurt(2, undefined, "the crash"); return false; };
    T.turn = () => { after++; };
    bossApi(s, die(10)).call("tide", [cr(1, 1)]);
    round(s);
    ends(s);
    expect(after).toBe(0);
  });
  it("a prop", () => {
    const s = low(["knight"], [[1, 3]]);
    bossApi(s, die(10)).prop("lantern", [cr(1, 3)]);
    actHero(s, 0, "use", undefined, die(10));
    ends(s);
  });
  it("a Borrow Bones skeleton, at the end of its raiser's turn", () => {
    const s = low(["necromancer"], [[4, 6]]);
    const corpse = 1;
    Object.assign(s.units[corpse], { q: bossUnit(s).q - 1, r: bossUnit(s).r });
    Object.assign(s.units[0], { q: bossUnit(s).q - 3, r: bossUnit(s).r });
    expect(actHero(s, 0, "bones", corpse, die(20))).toBeNull();
    ends(s);
  });
});

describe("read back", () => {
  it("the view and its state carry it whole", () => {
    const s = risen(["knight", "cleric"], [[1, 3], [1, 2]]);
    const api = bossApi(s, die(10));
    api.call("pull", [cr(1, 3)], { dir: 1, stop: cr(0, 4), target: 0 });
    api.ground("burning", [cr(2, 6)], 1, { kind: "ash", left: 2 });
    api.prop("lantern", [cr(4, 3)]);
    const v = JSON.parse(JSON.stringify(arenaView(s, { id: "a", turnNumber: 3, startedBy: ME, startedAt: "" })));
    expect(v.roundLimit).toBe(30);
    expect(v.boss).toEqual(s.boss);
    const back = stateOfView(v);
    expect(back.boss).toEqual(s.boss);
    expect(back.roundLimit).toBe(30);
    expect(legalFor(back)).toEqual(legalFor(s));
    expect(arenaText(back, 3, 0)).toBe(arenaText(s, 3, 0));
    expect(cloneArena(s)).toEqual(s);
  });

  it("the text says who it is, what each mark is, where, when, how to dodge, the ground and the props", () => {
    const s = risen(["knight", "cleric"], [[1, 3], [1, 2]]);
    const h = cr(1, 3);
    const api = bossApi(s, die(10));
    api.call("pull", [h, cr(2, 3)]);
    api.ground("burning", [cr(2, 6)], 1);
    api.prop("lantern", [cr(4, 3)]);
    const text = arenaText(s, 3, 0);
    expect(text).toContain("Boss: The Undertow (@), phase 1 of 3, HP 26/26. It acts last each round. Read the marks.");
    expect(text).toContain(`Undertow Pull marked: (${h.q},3) (${h.q + 1},3); lands at the start of The Undertow's next turn. It rolls +6 against defence for 4. Standing in it now: A H0. To dodge: Leave the lane.`);
    expect(text).toContain(`burning (2 damage to enter or to end your turn on, once a round): (${cr(2, 6).q},6).`);
    expect(text).toContain(`lantern (${cr(4, 3).q},3) (Drown the lantern)`);
    expect(text).toContain("[MARKED: something lands there]");
    expect(text).toContain("@ the boss");
  });

  it("before it comes the text says the fight isn't over with the regulars, and while it comes, where", () => {
    const s = cleared(["knight", "cleric"], [[1, 3], [1, 2]]);
    expect(arenaText(s, 1)).toContain("Boss: this map has one.");
    actHero(s, 0, "wait", undefined, die(10));
    expect(arenaText(s, 1)).toContain(`Boss: The Undertow is coming: it rises at (${cr(7, 4).q},4) when this round ends, with 26 HP`);
  });
});

describe("the bots", () => {
  it("step out of a mark, onto no mark, whatever the class", () => {
    for (const kind of ARENA_HEROES) {
      const s = risen([kind], [[4, 6]]);
      const api = bossApi(s, die(10));
      api.call("pull", api.hexes().filter((h) => hexDistance(h, cr(4, 6)) <= 1));
      const marked = new Set(s.boss!.marks[0].hexes.map(hexKey));
      T.land = () => false;
      playBotTurn(s, die(10));
      const m = logged(s, "move").filter((e) => e.t === "move" && e.unit === 0).at(-1);
      expect(m && m.t === "move" && marked.has(hexKey(m.to)), kind).toBe(false);
      expect(marked.has(hexKey(s.units[0])), kind).toBe(false);
    }
  });
  it("leave burning ground, and use a prop worth an action", () => {
    const s = risen(["knight"], [[4, 6]]);
    bossApi(s, die(10)).ground("burning", [cr(4, 6)], 3);
    playBotTurn(s, die(10));
    expect(hexKey(s.units[0])).not.toBe(hexKey(cr(4, 6)));
    const ring = risen(["knight"], [[4, 6]]); // fire all round: it walks out through it
    const api = bossApi(ring, die(10));
    api.ground("burning", api.hexes().filter((h) => hexDistance(h, cr(4, 6)) <= 1), 3);
    playBotTurn(ring, die(10));
    expect(hexDistance(ring.units[0], cr(4, 6))).toBeGreaterThan(1);
    expect(ring.units[0].hp).toBe(statsOf(ring.units[0]).hp - 2);
    const t = risen(["knight"], [[2, 6]]);
    bossApi(t, die(10)).prop("lantern", [cr(3, 6)]);
    playBotTurn(t, die(10));
    expect(logged(t, "use")).toHaveLength(1);
  });
});
