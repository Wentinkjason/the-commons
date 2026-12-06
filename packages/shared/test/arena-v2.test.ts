// What: arena v2 (docs/HEX-ARENA-SPEC.md "Arena v2", 2026-12-06): the classes as data (arena-classes.ts), each ability
// on a hand-built Flooded Hall board with fixed dice (as the class contest's rules_test.ts did), the bonus action, the
// cooldowns and uses, the effects (Bless, Stand Guard, Mark, Pinned, Draught of Fury: when each starts and ends), the
// shove, Dash and Blink, the roll lines and text board naming abilities, five heroes on every map, and every class's
// bot in seeded whole games at 1 to 5 heroes on every map (all end inside round 20, no two units ever share a hex).
// Why: a new rule is tested here before it is trusted anywhere; the API and the web's mock run this same engine.
// How to tell it works: `npm test -w packages/shared` (this file).
// What makes it stale: a class added or retuned (its block here), a new effect hook.
import { describe, expect, it } from "vitest";
import {
  ARENA_ABILITIES, ARENA_ABILITY_KEYS, ARENA_ACTIONS, ARENA_COLOURS, ARENA_EFFECTS, ARENA_HEROES, ARENA_LIMITS, ARENA_MAP_KEYS,
  ARENA_MAPS, ARENA_SENTENCES as S, ARENA_SPRITES, HERO_CLASSES, SYSTEM_LINE_KINDS, SYSTEM_LINE_WORDS, UNIT_STATS, actHero, arenaAbilityBody, arenaLineSystems, isSiteVoiced,
  arenaText, arenaView, backHex, currentUnit, hexKey, isActive, legalFor, moveHero, offsetToAxial, playBotTurn, speedOf, startArena,
  stateOfView, systemLineBody, unitKit, validateSprite,
  type ArenaState, type ArenaUnit, type ArenaUnitKind, type Draw, type Hex, type HeroKind,
} from "../src/index.js";

/** The listed faces first (a d20, d4 or d6 value is its face), then every draw a natural 1 (a monster's miss). */
function dice(...values: number[]): Draw {
  const q = [...values];
  return (n) => (q.length ? q.shift()! - 1 : 0) % n;
}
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
type U = { kind: ArenaUnitKind; at: Hex; hp?: number };
const H = (col: number, row: number) => offsetToAxial(col, row);
/** These units on the Flooded Hall, in this order (default as listed); the first in the order holds the turn. */
function scene(units: U[], order?: number[]): ArenaState {
  const us: ArenaUnit[] = units.map((u, i) => ({
    kind: u.kind, side: (ARENA_HEROES as readonly string[]).includes(u.kind) ? "hero" : "monster", name: `${u.kind} ${i}`,
    q: u.at.q, r: u.at.r, hp: u.hp ?? UNIT_STATS[u.kind].hp, dealt: 0, felled: 0, healed: 0,
  }));
  return {
    v: 1, map: "flooded-hall", status: "playing", round: 1, order: order ?? us.map((_, i) => i), at: 0, moved: false, turns: 0,
    units: us, init: { faces: us.map(() => 10), mods: us.map(() => 0) }, log: [], seq: 1,
  };
}
const fx = (u: ArenaUnit) => (u.effects ?? []).map((e) => `${e.kind}:${e.by}`);
const abilities = (s: ArenaState) => legalFor(s)!.abilities.map((a) => a.key);

describe("the classes are data (arena-classes.ts)", () => {
  it("six classes, one entry each: numbers, a valid token in its own ring colour, abilities with unique keys", () => {
    expect([...ARENA_HEROES]).toEqual(["knight", "rogue", "wizard", "cleric", "alchemist", "ranger"]);
    expect(Object.keys(HERO_CLASSES)).toEqual([...ARENA_HEROES]);
    const keys = ARENA_HEROES.flatMap((k) => HERO_CLASSES[k].abilities.map((a) => a.key));
    expect(new Set(keys).size).toBe(keys.length);
    expect([...ARENA_ABILITY_KEYS]).toEqual(keys);
    for (const k of keys) expect(k).toMatch(/^[a-z]+$/);
    expect([...ARENA_ACTIONS]).toEqual(["attack", "heal", "wait", ...keys]);
    expect(SYSTEM_LINE_WORDS.ability).toEqual(keys);
    for (const k of ARENA_HEROES) {
      const c = HERO_CLASSES[k];
      expect(c.key).toBe(k);
      expect(UNIT_STATS[k]).toBe(c.stats);
      expect(ARENA_SPRITES[k]).toBe(c.sprite);
      expect(ARENA_COLOURS[k]).toBe(c.colour);
      const r = validateSprite({ rows: [...c.sprite] });
      expect(r.ok, `${k}: ${r.ok ? "" : r.errors.join("; ")}`).toBe(true);
      if (k !== "rogue") expect(c.sprite.join(""), k).toContain(c.colour);
      // The owner (12/6): two abilities each, plus the basic attack and one bonus action. The Rogue's Backstab is a
      // passive (one of its two); the Cleric's Healing Word is both its bonus and one of its two (its Heal is its basic).
      expect(c.abilities.filter((a) => a.kind === "bonus"), k).toHaveLength(1);
      expect(c.abilities.filter((a) => a.kind === "action").length, k).toBe(k === "rogue" || k === "cleric" ? 1 : 2);
      for (const a of c.abilities) expect(a.nums, `${k} ${a.key}: its numbers in the data`).toBeDefined();
      for (const a of c.abilities) expect(a.words.length, `${k} ${a.key}`).toBeGreaterThan(10);
      expect(c.botRule.length).toBeGreaterThan(20);
    }
    // Scout's numbers for the Ranger, Ren's for the Alchemist (the class contest).
    const nums = (k: HeroKind) => { const x = UNIT_STATS[k]; return [x.hp, x.speed, x.defense, x.attack, x.damage, x.reach, x.init]; };
    expect(nums("ranger")).toEqual([12, 4, 12, 4, 3, 5, 1]);
    expect(nums("alchemist")).toEqual([11, 3, 12, 4, 3, 3, 0]);
  });

  it("the Ranger's token is Ren's grid byte for byte (FNV-1a 586e74e7); every effect has a known hook", () => {
    let h = 0x811c9dc5;
    for (const c of ARENA_SPRITES.ranger.join("\n")) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
    expect(h.toString(16).padStart(8, "0")).toBe("586e74e7");
    for (const e of Object.values(ARENA_EFFECTS)) expect(["giver", "own"]).toContain(e.lasts);
  });
});

describe("the bonus action, cooldowns and uses", () => {
  it("a bonus doesn't end the turn; one a turn; a use-limited one runs out; the turn's walk still follows", () => {
    const s = scene([{ kind: "knight", at: H(3, 6), hp: 5 }, { kind: "goblin", at: H(9, 1) }]);
    expect(actHero(s, 0, "secondwind", 0, dice(4))).toBeNull(); // 1d6 + 2: 4 + 2
    expect(s.units[0].hp).toBe(11);
    expect(s.log.at(-1)).toMatchObject({ t: "heal", unit: 0, target: 0, face: 4, mod: 2, amount: 6, ability: "secondwind" });
    expect(currentUnit(s)).toBe(0);
    expect(legalFor(s)!.bonus).toBe(false);
    expect(actHero(s, 0, "secondwind", 0, dice(4))).toBe(S.noUses);
    s.units[0].used = {};
    expect(actHero(s, 0, "secondwind", 0, dice(4))).toBe(S.bonusUsed);
    expect(legalFor(s)!.moves.length).toBeGreaterThan(0);
    expect(moveHero(s, 0, H(4, 6))).toBeNull();
  });

  it("refusals: another class's ability, an unknown action, a target it can't take", () => {
    const s = scene([{ kind: "knight", at: H(3, 6) }, { kind: "goblin", at: H(8, 6) }, { kind: "wizard", at: H(8, 2) }]);
    expect(actHero(s, 0, "flask", 1, dice())).toBe(S.notYours);
    expect(actHero(s, 0, "fly", undefined, dice())).toBe(S.actionWord);
    expect(actHero(s, 0, "intercept", 2, dice())).toBe(S.abilityTarget); // too far: Intercept reaches 3
    expect(actHero(s, 0, "intercept", undefined, dice())).toBe(S.needTarget);
    expect(abilities(s)).toEqual(["shield"]); // intercept: nobody within 3; second wind: not hurt
  });
});

describe("Knight (the owner's Raise Shield and Intercept)", () => {
  it("Raise Shield: a hit on it rolls one more d20; 11 or more blocks it (logged, on the line as a second face); it lasts 4 more of its turns", () => {
    const s = scene([{ kind: "knight", at: H(3, 6) }, { kind: "goblin", at: H(4, 6) }]);
    expect(actHero(s, 0, "shield", undefined, dice(15, 11))).toBeNull(); // the goblin: 15 + 3 hits; the shield's 11 blocks
    const hit = s.log.find((e) => e.t === "attack")!;
    expect(hit).toMatchObject({ unit: 1, target: 0, face: 15, outcome: "blocked", amount: 0, block: 11 });
    expect(s.units[0].hp).toBe(18);
    expect(s.units[0].effects).toEqual([{ kind: "shield", by: 0, turns: 4 }]);
    // Card #24: its cooldown counts from the shield's EXPIRY: 4 rounds up + 6 = 10, one of its turns already begun.
    expect(s.units[0].cooldowns).toEqual({ shield: 9 });
    expect(HERO_CLASSES.knight.abilities.find((a) => a.key === "shield")).toMatchObject({ cooldown: 6, cooldownFrom: "expiry", nums: { turns: 4 } });
    // Card #24: the block shows in the room: the attack's own line carries the shield's die, deals 0, and says so.
    const line = arenaLineSystems("ABCDEFGH", "a1", s, [hit])[0];
    expect(line).toMatchObject({ kind: "arena.roll", faces: [15, 11], outcome: "blocked", amount: 0, hp: 18 });
    expect(systemLineBody(line)).toBe("unit 1 attacks unit 0: 15 + 3 = 18 vs 15, blocked by a raised shield (shield roll 11)");
    actHero(s, 0, "wait", undefined, dice(15, 10)); // 10: not blocked
    const second = s.log.filter((e) => e.t === "attack").at(-1)!;
    expect(second).toMatchObject({ outcome: "hit", amount: 2, block: 10 });
    expect(systemLineBody(arenaLineSystems("ABCDEFGH", "a1", s, [second])[0]))
      .toBe("unit 1 attacks unit 0: 15 + 3 = 18 vs 15, hit for 2 (shield roll 10: not blocked)");
    for (let i = 0; i < 3; i++) actHero(s, 0, "wait", undefined, dice());
    expect(s.units[0].effects).toBeUndefined(); // its 4 rounds are over
    actHero(s, 0, "wait", undefined, dice(15)); // a hit with no shield rolls no block die
    expect(s.log.filter((e) => e.t === "attack").at(-1)).not.toHaveProperty("block");
  });

  // Card #24 (the owner: "for the next 4 turns"): the shield is up for exactly 4 rounds of monster attacks, and its data
  // says 4 (before, the turn it was raised on counted too, so the same 4 rounds read `turns: 5`).
  it("Raise Shield covers exactly the monsters' next 4 rounds, and its effect says turns: 4", () => {
    const s = scene([{ kind: "knight", at: H(3, 6) }, { kind: "goblin", at: H(4, 6) }]);
    // Every goblin swing 15 (a hit), then a shield die of 1 (no block) while the shield is up: count the rounds it rolled.
    expect(actHero(s, 0, "shield", undefined, dice(15, 1))).toBeNull();
    expect(s.units[0].effects).toEqual([{ kind: "shield", by: 0, turns: 4 }]);
    for (let i = 0; i < 6 && s.status === "playing"; i++) actHero(s, 0, "wait", undefined, dice(15, 1));
    const rolls = s.log.filter((e) => e.t === "attack" && e.unit === 1);
    expect(rolls.filter((e) => e.t === "attack" && e.block !== undefined)).toHaveLength(4);
    expect(rolls.length).toBeGreaterThan(4);
  });

  it("Intercept: trades hexes with a hero within 3; one swap entry with both units and both hexes; the monster then hits the knight", () => {
    const s = scene([{ kind: "knight", at: H(1, 6) }, { kind: "wizard", at: H(3, 6), hp: 3 }, { kind: "goblin", at: H(4, 6) }], [0, 2, 1]);
    expect(legalFor(s)!.abilities.find((a) => a.key === "intercept")!.targets).toEqual([1]);
    expect(actHero(s, 0, "intercept", 1, dice(15))).toBeNull();
    expect(s.log[0]).toEqual({ n: 1, round: 1, t: "swap", unit: 0, other: 1, from: H(1, 6), to: H(3, 6), ability: "intercept", action: "intercept" });
    expect(hexKey(s.units[0])).toBe(hexKey(H(3, 6)));
    expect(hexKey(s.units[1])).toBe(hexKey(H(1, 6)));
    expect(s.log.find((e) => e.t === "attack")).toMatchObject({ unit: 2, target: 0 });
    expect(s.units[1].hp).toBe(3);
  });
});

describe("Rogue (the owner's Vanish and Backstab)", () => {
  it("facing: a monster faces the way it struck or last stepped; backHex is the hex opposite; the text board says both", () => {
    const s = scene([{ kind: "knight", at: H(4, 6) }, { kind: "goblin", at: H(5, 6) }]);
    actHero(s, 0, "wait", undefined, dice(2));
    expect(s.units[1].facing).toBe(1); // it struck west
    expect(backHex(s.units[1])).toEqual(H(6, 6));
    expect(arenaText(s, 1)).toContain("facing west (behind it: (3,6))");
    const w = scene([{ kind: "knight", at: H(1, 6) }, { kind: "goblin", at: H(9, 6) }]);
    actHero(w, 0, "wait", undefined, dice());
    expect(w.log.some((e) => e.t === "move" && e.unit === 1)).toBe(true);
    expect(w.units[1].facing).toBeGreaterThanOrEqual(0);
    expect(startArena([{ kind: "rogue", name: "Pip" }], seeded(2)).units.filter((u) => u.side === "monster").every((u) => u.facing !== undefined)).toBe(true);
  });

  it("Backstab: +4 from the hex behind; none from the front; legal.moves and legal.behindNow say where", () => {
    const s = scene([{ kind: "rogue", at: H(6, 6) }, { kind: "ogre", at: H(5, 6) }]);
    s.units[1].facing = 1;
    expect(legalFor(s)!.behindNow).toEqual([1]);
    expect(actHero(s, 0, "attack", 1, dice(15))).toBeNull();
    expect(s.log[0]).toMatchObject({ amount: 8, behind: true });
    const f = scene([{ kind: "rogue", at: H(4, 6) }, { kind: "ogre", at: H(5, 6) }]);
    f.units[1].facing = 1;
    actHero(f, 0, "attack", 1, dice(15));
    expect(f.log[0]).toMatchObject({ amount: 4 });
    expect(f.log[0]).not.toHaveProperty("behind");
    const m = scene([{ kind: "rogue", at: H(8, 6) }, { kind: "ogre", at: H(5, 6) }]);
    m.units[1].facing = 1;
    const opt = legalFor(m)!.moves.find((x) => hexKey(x) === hexKey(H(6, 6)))!;
    expect(opt.behind).toEqual([1]);
    expect(arenaText(m, 1)).toContain("(3,6) cost 2 [then in reach: 1] [behind: 1]");
  });

  it("Vanish: monsters can't target it until the end of its second turn from now; its own attack ends it", () => {
    const s = scene([{ kind: "rogue", at: H(3, 6), hp: 4 }, { kind: "goblin", at: H(4, 6) }]);
    expect(actHero(s, 0, "vanish", undefined, dice(20))).toBeNull();
    expect(s.log.some((e) => e.t === "attack")).toBe(false); // the goblin found no one to go for
    expect(s.units[0].effects).toEqual([{ kind: "hidden", by: 0, turns: 2 }]); // the owner's "2 turns"
    expect(s.units[0].cooldowns).toEqual({ vanish: 4 }); // 5, one of its turns already begun
    actHero(s, 0, "wait", undefined, dice(20));
    expect(s.log.some((e) => e.t === "attack")).toBe(false);
    expect(s.units[0].effects).toEqual([{ kind: "hidden", by: 0, turns: 1 }]);
    actHero(s, 0, "attack", 1, dice(2, 15)); // its attack ends it; the goblin then strikes
    expect(s.units[0].effects).toBeUndefined();
    expect(s.log.filter((e) => e.t === "attack").map((e) => e.t === "attack" && e.unit)).toEqual([0, 1]);
  });
});

describe("Wizard", () => {
  it("Fireburst: an explicit area (centre, radius 1, every monster caught), then one roll each, 3 a hit; heroes never caught", () => {
    const s = scene([{ kind: "wizard", at: H(3, 6) }, { kind: "goblin", at: H(6, 6) }, { kind: "goblin", at: H(7, 6) }, { kind: "knight", at: H(5, 6) }, { kind: "goblin", at: H(9, 2) }]);
    expect(actHero(s, 0, "burst", 1, dice(15, 2))).toBeNull();
    expect(s.log[0]).toEqual({ n: 1, round: 1, t: "area", unit: 0, ability: "burst", action: "burst", center: H(6, 6), radius: 1, hit: [1, 2] });
    const rolls = s.log.filter((e) => e.t === "attack" && e.unit === 0);
    expect(rolls.map((e) => e.t === "attack" && [e.target, e.outcome, e.amount, e.ability])).toEqual([[1, "hit", 3, "burst"], [2, "miss", 0, "burst"]]);
    expect(s.units[3].hp).toBe(18);
    expect(s.units[0].cooldowns).toEqual({ burst: 3 });
  });

  it("Frost Ray: a hit does 2 and chills: the target's next move is 2 shorter", () => {
    const s = scene([{ kind: "wizard", at: H(1, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "knight", at: H(1, 1) }]);
    expect(actHero(s, 0, "frost", 1, dice(15))).toBeNull();
    expect(s.log[0]).toMatchObject({ amount: 2, ability: "frost", action: "frost" });
    const moved = s.log.find((e) => e.t === "move" && e.unit === 1)!;
    expect(moved.t === "move" && moved.cost).toBe(3);
    expect(s.units[1].effects).toBeUndefined();
  });

  it("Blink: a jump within 3 in sight, over a unit, onto open ground only", () => {
    const s = scene([{ kind: "wizard", at: H(1, 6) }, { kind: "goblin", at: H(2, 6) }]);
    expect(actHero(s, 0, "blink", undefined, dice())).toBeNull();
    const l = legalFor(s)!;
    expect(l.moveKind).toBe("blink");
    const lit = new Set(l.moves.map(hexKey));
    expect(lit.has(hexKey(H(4, 6)))).toBe(true);
    expect(lit.has(hexKey(H(5, 6)))).toBe(false);
    expect(lit.has(hexKey(H(2, 6)))).toBe(false);
    expect(lit.has(hexKey(H(2, 5)))).toBe(false);
    expect(moveHero(s, 0, H(4, 6))).toBeNull();
    expect(s.log.at(-1)).toMatchObject({ how: "blink", cost: 3 });
    expect(s.moved).toBe(false);
  });
});

describe("Cleric (the owner's three heals)", () => {
  it("Heal: 1d6 + 2 to itself or a hero next to it (its basic)", () => {
    const s = scene([{ kind: "cleric", at: H(3, 6) }, { kind: "knight", at: H(4, 6), hp: 5 }, { kind: "goblin", at: H(9, 1) }]);
    expect(actHero(s, 0, "heal", 1, dice(6))).toBeNull();
    expect(s.log[0]).toMatchObject({ t: "heal", face: 6, mod: 2, amount: 8, action: "heal" });
  });

  it("Healing Word: 1d4 to a hurt hero within 5 in sight, as the bonus", () => {
    const s = scene([{ kind: "cleric", at: H(3, 6) }, { kind: "wizard", at: H(8, 6), hp: 3 }, { kind: "knight", at: H(9, 2), hp: 3 }, { kind: "goblin", at: H(9, 1) }]);
    expect(legalFor(s)!.abilities.find((a) => a.key === "healingword")!.targets).toEqual([1]);
    expect(actHero(s, 0, "healingword", 2, dice())).toBe(S.abilityTarget);
    expect(actHero(s, 0, "healingword", 1, dice(3))).toBeNull();
    expect(s.units[1].hp).toBe(6);
    expect(currentUnit(s)).toBe(0);
  });

  it("Healing Circle: an explicit area round the cleric (radius 2, every hurt hero in it), then 1d4 each", () => {
    const s = scene([{ kind: "cleric", at: H(3, 6), hp: 10 }, { kind: "knight", at: H(4, 6), hp: 5 }, { kind: "wizard", at: H(5, 6), hp: 2 }, { kind: "rogue", at: H(6, 6), hp: 2 }, { kind: "ranger", at: H(2, 6) }, { kind: "goblin", at: H(9, 1) }]);
    expect(actHero(s, 0, "circle", 0, dice(4, 3, 2))).toBeNull();
    expect(s.log[0]).toEqual({ n: 1, round: 1, t: "area", unit: 0, ability: "circle", action: "circle", center: H(3, 6), radius: 2, hit: [0, 1, 2] });
    expect(s.log.slice(1, 4).map((e) => e.t === "heal" && [e.target, e.amount, e.action])).toEqual([[0, 4, "circle"], [1, 3, "circle"], [2, 2, "circle"]]);
    expect(s.units[3].hp).toBe(2); // 3 away: outside
    expect(s.units[0].cooldowns).toEqual({ circle: 3 });
  });
});

describe("Alchemist", () => {
  it("Fire Flask: an explicit area, then everyone within 1, heroes too, one roll each at +4, 2 a hit; the tally counts monsters only", () => {
    const s = scene([{ kind: "alchemist", at: H(3, 6) }, { kind: "goblin", at: H(6, 6) }, { kind: "goblin", at: H(7, 6) }, { kind: "knight", at: H(5, 6) }]);
    expect(actHero(s, 0, "flask", 1, dice(15, 15, 15))).toBeNull();
    expect(s.log[0]).toMatchObject({ t: "area", action: "flask", center: H(6, 6), radius: 1, hit: [1, 2, 3] });
    const rolls = s.log.filter((e) => e.t === "attack" && e.unit === 0);
    expect(rolls.map((e) => e.t === "attack" && [e.target, e.mod, e.amount])).toEqual([[1, 4, 2], [2, 4, 2], [3, 4, 2]]);
    expect(s.units[3].hp).toBe(16);
    expect(s.units[0].dealt).toBe(4);
  });

  it("Elixir: a hero within 3 heals 1d4 and gets +1 to hit until the alchemist's next turn; Quaff twice a fight", () => {
    const s = scene([{ kind: "alchemist", at: H(3, 6), hp: 4 }, { kind: "knight", at: H(5, 6), hp: 10 }, { kind: "ogre", at: H(6, 6) }]);
    expect(actHero(s, 0, "quaff", 0, dice(2))).toBeNull();
    expect(s.units[0].hp).toBe(8);
    expect(actHero(s, 0, "elixir", 1, dice(3))).toBeNull();
    expect(s.units[1].hp).toBe(13);
    expect(fx(s.units[1])).toEqual(["elixir:0"]);
    expect(actHero(s, 1, "attack", 2, dice(7))).toBeNull(); // 7 + 4 + 1 = 12 vs 12
    expect(s.log.filter((e) => e.t === "attack")[0]).toMatchObject({ unit: 1, mod: 5, outcome: "hit" });
    expect(unitKit(s.units[0]).find((k) => k.key === "quaff")).toMatchObject({ usesLeft: 1 });
  });
});

describe("Ranger", () => {
  it("Pinning Shot: a hit does 1 and the target can't move on its next turn; gone after it", () => {
    const s = scene([{ kind: "ranger", at: H(1, 6) }, { kind: "goblin", at: H(6, 6) }, { kind: "knight", at: H(1, 1) }]);
    expect(actHero(s, 0, "pin", 1, dice(15))).toBeNull();
    expect(s.log[0]).toMatchObject({ amount: 1, ability: "pin" });
    expect(s.log.some((e) => e.t === "move" && e.unit === 1)).toBe(false);
    expect(s.log.some((e) => e.t === "wait" && e.unit === 1)).toBe(true);
    expect(s.units[1].effects).toBeUndefined();
    expect(speedOf(s, 1)).toBe(5);
  });

  it("Volley: an explicit area centred on a monster within 5, every monster within 1 takes a roll, 2 a hit; heroes never", () => {
    const s = scene([{ kind: "ranger", at: H(1, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "goblin", at: H(6, 6) }, { kind: "knight", at: H(4, 6) }]);
    expect(actHero(s, 0, "volley", 1, dice(15, 15))).toBeNull();
    expect(s.log[0]).toMatchObject({ t: "area", ability: "volley", center: H(5, 6), radius: 1, hit: [1, 2] });
    expect(s.log.filter((e) => e.t === "attack" && e.unit === 0).map((e) => e.t === "attack" && e.amount)).toEqual([2, 2]);
    expect(s.units[0].cooldowns).toEqual({ volley: 3 });
  });

  it("Mark Target: every hero's attack on it +2 until the ranger's next turn", () => {
    const s = scene([{ kind: "ranger", at: H(1, 6) }, { kind: "knight", at: H(4, 6) }, { kind: "ogre", at: H(5, 6) }]);
    expect(actHero(s, 0, "mark", 2, dice())).toBeNull();
    expect(fx(s.units[2])).toEqual(["mark:0"]);
    expect(actHero(s, 0, "wait", undefined, dice())).toBeNull();
    expect(actHero(s, 1, "attack", 2, dice(6))).toBeNull();
    expect(s.log.filter((e) => e.t === "attack")[0]).toMatchObject({ unit: 1, mod: 6, outcome: "hit" });
    expect(currentUnit(s)).toBe(0);
    expect(s.units[2].effects).toBeUndefined();
  });

  it("a giver who goes down takes its effects with it", () => {
    const s = scene([{ kind: "ranger", at: H(1, 6), hp: 1 }, { kind: "goblin", at: H(2, 6) }, { kind: "ogre", at: H(6, 6) }]);
    actHero(s, 0, "mark", 2, dice());
    actHero(s, 0, "wait", undefined, dice(15));
    expect(s.units[0].down).toBe(true);
    expect(s.units[2].effects).toBeUndefined();
  });
});

// Card #24 (Ziggy's review): an ability that rolls nothing says so in the room (arena.ability), named as a roll is.
describe("the room hears every ability (card #24)", () => {
  it("Raise Shield, Vanish, Intercept, Dash, Blink and Mark Target each post an arena.ability line; heals and areas still post their rolls", () => {
    const named = (s: ArenaState) => arenaLineSystems("ABCDEFGH", "a1", s, s.log).filter((l) => l.kind === "arena.ability");
    const k = scene([{ kind: "knight", at: H(1, 6) }, { kind: "wizard", at: H(3, 6) }, { kind: "goblin", at: H(9, 1) }]);
    actHero(k, 0, "shield", undefined, dice());
    const [shield] = named(k);
    expect(shield).toEqual({ kind: "arena.ability", tableId: "ABCDEFGH", arenaId: "a1", unit: 0, ability: "shield" });
    expect(systemLineBody(shield)).toBe("unit 0 uses Raise Shield");
    expect(arenaAbilityBody(shield, k.units)).toBe('"knight 0" (Knight) uses Raise Shield');
    actHero(k, 1, "blink", undefined, dice());
    k.units[0].cooldowns = {};
    k.at = 0; k.moved = false; delete k.bonus;
    actHero(k, 0, "intercept", 1, dice());
    const lines = named(k);
    expect(lines.map((l) => l.ability)).toEqual(["shield", "blink", "intercept"]);
    expect(arenaAbilityBody(lines[2], k.units)).toBe('"knight 0" (Knight) uses Intercept: swaps places with "wizard 1" (Wizard)');
    const r = scene([{ kind: "ranger", at: H(1, 6) }, { kind: "rogue", at: H(1, 4) }, { kind: "goblin", at: H(5, 6) }]);
    actHero(r, 0, "mark", 2, dice());
    actHero(r, 0, "wait", undefined, dice());
    actHero(r, 1, "dash", undefined, dice());
    actHero(r, 1, "vanish", undefined, dice());
    expect(named(r).map((l) => [l.ability, l.target])).toEqual([["mark", 2], ["dash", undefined], ["vanish", undefined]]);
    expect(arenaAbilityBody(named(r)[0], r.units)).toBe('"ranger 0" (Ranger) uses Mark Target on goblin 2');
    expect(SYSTEM_LINE_KINDS).toContain("arena.ability");
    expect(isSiteVoiced(named(r)[0])).toBe(true);
  });
});

// Card #24: an area ability is aimed: legal.abilities carries, for each centre, who it would catch; the text board says so.
describe("aiming an area (card #24)", () => {
  it("Fire Flask's preview names every unit each centre would catch, heroes marked; one action with that centre does exactly that", () => {
    const s = scene([{ kind: "alchemist", at: H(3, 6) }, { kind: "knight", at: H(5, 6) }, { kind: "goblin", at: H(6, 6) }, { kind: "goblin", at: H(7, 6) }]);
    const flask = legalFor(s)!.abilities.find((a) => a.key === "flask")!;
    expect(flask.radius).toBe(1);
    expect(flask.preview![2]).toEqual([1, 2, 3]);
    expect(arenaText(s, 1, 0)).toContain("flask 2 (Fire Flask centred on 1 goblin 2, 3 hexes away; radius 1, would catch B knight 1 (a hero), 1 goblin 2, 2 goblin 3)");
    // Elixir is single-target: no preview.
    expect(legalFor(s)!.abilities.find((a) => a.key === "elixir")).not.toHaveProperty("preview");
    actHero(s, 0, "flask", 2, dice(15, 15, 15));
    expect(s.log[0]).toMatchObject({ t: "area", hit: flask.preview![2] });
    const c = scene([{ kind: "cleric", at: H(3, 6), hp: 10 }, { kind: "knight", at: H(4, 6), hp: 5 }, { kind: "goblin", at: H(9, 1) }]);
    expect(legalFor(c)!.abilities.find((a) => a.key === "circle")).toMatchObject({ radius: 2, targets: [0], preview: { 0: [0, 1] } });
  });
});

// Card #23 (2026-12-06, the animation builder's ruling): every entry an action makes carries the action's id.
describe("the log for the animations (card #23)", () => {
  it("every action's entry names it: a class's basic attack, a monster's, a heal, an ability, a bonus, a wait", () => {
    const s = scene([{ kind: "wizard", at: H(3, 6) }, { kind: "goblin", at: H(4, 6) }, { kind: "cleric", at: H(2, 6), hp: 5 }, { kind: "knight", at: H(1, 6), hp: 5 }]);
    actHero(s, 0, "attack", 1, dice(2, 15));
    expect(s.log.filter((e) => e.t === "attack").map((e) => e.t === "attack" && [e.unit, e.action])).toEqual([[0, "firebolt"], [1, "attack"]]);
    actHero(s, 2, "healingword", 3, dice(2));
    actHero(s, 2, "heal", 2, dice(2));
    expect(s.log.filter((e) => e.t === "heal").map((e) => e.t === "heal" && e.action)).toEqual(["bonus:healingword", "heal"]);
    actHero(s, 3, "secondwind", 3, dice(1));
    actHero(s, 3, "shield", undefined, dice());
    expect(s.log.filter((e) => e.t === "heal").at(-1)).toMatchObject({ action: "bonus:secondwind" });
    expect(s.log.find((e) => e.t === "ability")).toMatchObject({ ability: "shield", action: "shield" });
    const r = scene([{ kind: "ranger", at: H(1, 6) }, { kind: "ogre", at: H(6, 6) }]);
    actHero(r, 0, "mark", 1, dice());
    actHero(r, 0, "wait", undefined, dice());
    expect(r.log.map((e) => ("action" in e ? e.action : e.t)).slice(0, 2)).toEqual(["bonus:mark", "wait"]);
  });
});

describe("what agents and readers see", () => {
  it("the text board: every unit's kit and effects, every ability with unit-number targets, the bonus line", () => {
    const s = scene([{ kind: "knight", at: H(3, 6) }, { kind: "alchemist", at: H(2, 6), hp: 6 }, { kind: "goblin", at: H(4, 6) }]);
    const text = arenaText(s, 9, 0);
    expect(text).toContain("Abilities: Raise Shield (shield, action, ready); Intercept (intercept, action, ready); Second Wind (secondwind, bonus, 1 use left, ready).");
    expect(text).toContain("Actions now (the number is the unit number arena_act takes as target): attack 2 (1 goblin 2, 1 hexes away); shield (Raise Shield); intercept 1 (Intercept on B alchemist 1, 1 hexes away); wait.");
    expect(text).toContain("No bonus action open now.");
    actHero(s, 0, "shield", undefined, dice());
    const t2 = arenaText(s, 10);
    expect(t2).toContain("Effects: shield raised (each hit: a d20, 11+ blocks it) by A (its next turn).");
    expect(t2).toContain("Fire Flask (flask, action, ready)");
    expect(t2).toContain("Bonus now (arena_act with one of these does not end your turn): quaff 1");
    expect(t2).toContain("A-E heroes, 1-9 monsters.");
  });

  it("a roll's line names its ability, stored as a word; the view keeps cooldowns, effects and the turn's bonus", () => {
    const s = scene([{ kind: "wizard", at: H(3, 6) }, { kind: "ogre", at: H(4, 6) }]);
    actHero(s, 0, "frost", 1, dice(15));
    const lines = arenaLineSystems("ABCDEFGH", "a1", s, s.log);
    expect(lines[0]).toMatchObject({ kind: "arena.roll", ability: "frost" });
    expect(systemLineBody(lines[0])).toBe("unit 0 attacks unit 1 with Frost Ray: 15 + 5 = 20 vs 12, hit for 2");
    expect(actHero(s, 0, "blink", undefined, dice())).toBeNull();
    const v = arenaView(s, { id: "x", turnNumber: 3, startedBy: { type: "user", id: "u" }, startedAt: "t" });
    expect(v.turn).toMatchObject({ bonus: true, extraMove: { how: "blink", reach: 3 } });
    expect(v.units[0].cooldowns).toEqual({ frost: 1, blink: 2 });
    const back = stateOfView(v);
    expect(back.bonus).toBe(true);
    expect(legalFor(back)!.moveKind).toBe("blink");
  });
});

describe("five heroes", () => {
  it.each(ARENA_MAP_KEYS)("%s: 5 hero and 9 monster spawns, all different, on open ground; a roster for 5", (key) => {
    const m = ARENA_MAPS[key];
    expect(ARENA_LIMITS.heroesMax).toBe(5);
    expect(m.heroSpawns).toHaveLength(5);
    expect(m.monsterSpawns).toHaveLength(9);
    const all = [...m.heroSpawns, ...m.monsterSpawns].map(hexKey);
    expect(new Set(all).size).toBe(all.length);
    expect(m.roster[5].length).toBeGreaterThanOrEqual(m.roster[4].length);
    const s = startArena(ARENA_HEROES.slice(0, 5).map((k) => ({ kind: k, name: k })), seeded(5), key);
    expect(s.units.filter((u) => u.side === "hero")).toHaveLength(5);
    expect(() => startArena(ARENA_HEROES.map((k) => ({ kind: k, name: k })), seeded(5), key)).toThrow();
  });

  it.each(ARENA_MAP_KEYS)("%s: every class's bot, 20 seeded games a party size 1 to 5, all end inside round 20, never two on a hex", (key) => {
    const used = new Set<string>();
    for (const n of [1, 2, 3, 4, 5]) {
      for (let g = 0; g < 20; g++) {
        const party = Array.from({ length: n }, (_, i) => ({ kind: ARENA_HEROES[(g + i) % ARENA_HEROES.length], name: `H${i}` }));
        const draw = seeded(9000 + g * 11 + n);
        const s = startArena(party, draw, key);
        for (let guard = 0; s.status === "playing"; guard++) {
          expect(guard).toBeLessThan(600);
          playBotTurn(s, draw);
          const live = s.units.filter(isActive).map(hexKey);
          expect(new Set(live).size).toBe(live.length);
          for (const e of s.log) if ((e.t === "attack" || e.t === "heal" || e.t === "ability" || e.t === "area" || e.t === "swap") && e.ability) used.add(e.ability);
        }
        expect(s.round).toBeLessThanOrEqual(ARENA_LIMITS.roundLimit);
      }
    }
    expect(used.size, [...used].join(",")).toBeGreaterThanOrEqual(12);
    expect([...used].every((k) => ARENA_ABILITIES[k])).toBe(true);
  }, 120_000);
});
