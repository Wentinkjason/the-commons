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
  ARENA_MAPS, ARENA_SENTENCES as S, ARENA_SPRITES, BOSS_SPECIAL_KEYS, HERO_CLASSES, SYSTEM_LINE_KINDS, SYSTEM_LINE_WORDS, UNIT_STATS, actHero, arenaAbilityBody, arenaLineSystems, isSiteVoiced,
  arenaText, arenaView, backHex, currentUnit, hexKey, isActive, legalFor, moveHero, offsetToAxial, playBotTurn, speedOf, startArena,
  stateOfView, systemLineBody, unitKit, validateSprite, engineApi, exitHeroes, heroOf, healTargets, logWords, pathCosts,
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
  it("eight classes (the Necromancer 12/9, the Warden 12/10), one entry each: numbers, a valid token in its own ring colour, abilities with unique keys", () => {
    expect([...ARENA_HEROES]).toEqual(["knight", "rogue", "wizard", "cleric", "alchemist", "ranger", "necromancer", "warden"]);
    expect(Object.keys(HERO_CLASSES)).toEqual([...ARENA_HEROES]);
    const keys = ARENA_HEROES.flatMap((k) => HERO_CLASSES[k].abilities.map((a) => a.key));
    expect(new Set(keys).size).toBe(keys.length);
    expect([...ARENA_ABILITY_KEYS]).toEqual(keys);
    for (const k of keys) expect(k).toMatch(/^[a-z]+$/);
    expect([...ARENA_ACTIONS]).toEqual(["attack", "heal", "wait", "use", ...keys]);
    expect(SYSTEM_LINE_WORDS.ability).toEqual([...keys, ...BOSS_SPECIAL_KEYS]); // 2026-12-17: the bosses' specials roll too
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
    expect(nums("necromancer")).toEqual([12, 3, 12, 4, 4, 3, 0]); // the brief's (12/9), then Ren's balance passes: HP 10 -> 12, Grave Bolt 3 -> 4, defence 11 -> 12
    expect(HERO_CLASSES.necromancer).toMatchObject({ attackName: "Grave Bolt", attackAction: "gravebolt", colour: "f" });
    expect(HERO_CLASSES.necromancer.abilities.map((a) => [a.key, a.kind, a.uses])).toEqual([["bones", "action", undefined], ["raise", "action", 1], ["lifetap", "bonus", undefined]]); // Borrow Bones every turn (the owner, 12/11)
    // The Warden (12/10): Ren's class-contest numbers, its attack +3 -> +4 from the sims (solo 38% -> 41%, the class spread's middle).
    expect(nums("warden")).toEqual([16, 3, 14, 4, 4, 1, 0]);
    expect(HERO_CLASSES.warden).toMatchObject({ colour: "g" });
    expect(HERO_CLASSES.warden.abilities.map((a) => [a.key, a.kind, a.uses, a.cooldown])).toEqual([["resurrect", "action", 1, undefined], ["guard", "action", undefined, undefined], ["bubble", "bonus", undefined, undefined]]);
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
    expect(s.units[0].hp).toBe(15);
    expect(s.units[0].effects).toEqual([{ kind: "shield", by: 0, turns: 4 }]);
    // Card #24: its cooldown counts from the shield's EXPIRY: 4 rounds up + 6 = 10, one of its turns already begun.
    expect(s.units[0].cooldowns).toEqual({ shield: 9 });
    expect(HERO_CLASSES.knight.abilities.find((a) => a.key === "shield")).toMatchObject({ cooldown: 6, cooldownFrom: "expiry", nums: { turns: 4 } });
    // Card #24: the block shows in the room: the attack's own line carries the shield's die, deals 0, and says so.
    const line = arenaLineSystems("ABCDEFGH", "a1", s, [hit])[0];
    expect(line).toMatchObject({ kind: "arena.roll", faces: [15, 11], outcome: "blocked", amount: 0, hp: 15 });
    expect(systemLineBody(line)).toBe("unit 1 attacks unit 0: 15 + 3 = 18 vs 14, blocked by a raised shield (shield roll 11)");
    actHero(s, 0, "wait", undefined, dice(15, 10)); // 10: not blocked
    const second = s.log.filter((e) => e.t === "attack").at(-1)!;
    expect(second).toMatchObject({ outcome: "hit", amount: 2, block: 10 });
    expect(systemLineBody(arenaLineSystems("ABCDEFGH", "a1", s, [second])[0]))
      .toBe("unit 1 attacks unit 0: 15 + 3 = 18 vs 14, hit for 2 (shield roll 10: not blocked)");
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
    expect(s.units[3].hp).toBe(15);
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
    expect(s.units[3].hp).toBe(13);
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

// The Necromancer (2026-12-09, ticket d-20261209-084536): Borrow Bones, Raise Ally, Command Bones, and the engine's one
// hook for a unit added mid-fight (turns.ts summon). Row 6 of the Flooded Hall is open floor from column 1 to 9.
describe("Necromancer: a unit added mid-fight", () => {
  /** `scene`, with these unit numbers fallen (down, 0 HP) where they stand. */
  const fallen = (s: ArenaState, ...down: number[]) => { for (const i of down) { s.units[i].down = true; s.units[i].hp = 0; } return s; };
  const last = (s: ArenaState) => s.units.length - 1;

  // 2026-12-23 (the owner, BETA Testers: "the necromancer pets are still too weak. They get one-shotted as soon as
  // they're resurrected, almost 100% of the time"): the hardest single blow a regular monster lands (an Ogre's or a Lost
  // Walker's 4) never downs a pet fresh from its raise, and the risen takes two of them. Measured in the balance run
  // (ARENA_SEAT=necromancer, 60 games a cell): at 4 HP a third of the skeletons hit died to that first hit and a third
  // got their second claw; at 6, 3% and 57%. The risen got its second claw 24% of the time at 6 HP, 56% at 10.
  it("a pet survives the first hit: a fresh skeleton outlasts any regular monster's blow, the risen two of them", () => {
    const hardest = Math.max(...(["goblin", "ogre", "archer", "walker", "hookman", "cinder"] as const).map((k) => UNIT_STATS[k].damage));
    expect(hardest).toBe(4);
    expect(UNIT_STATS.skeleton.hp).toBeGreaterThan(hardest);
    expect(UNIT_STATS.risen.hp).toBeGreaterThan(2 * hardest);
  });

  it("Borrow Bones: a fallen monster within 3 in sight rises as a 6 HP skeleton on its hex and claws a foe next to it at once", () => {
    // 0 necromancer, 1 a dead goblin 2 hexes off, 2 a live goblin next to that corpse.
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "goblin", at: H(6, 6) }]), 1);
    expect(legalFor(s)!.abilities.find((a) => a.key === "bones")!.targets).toEqual([1]);
    expect(actHero(s, 0, "bones", 1, dice(15))).toBeNull();
    const k = last(s);
    expect(k).toBe(3);
    expect(s.units[k]).toMatchObject({ kind: "skeleton", side: "hero", name: "Skeleton", hp: 6, q: H(5, 6).q, r: H(5, 6).r, summon: { by: 0, of: 1, ability: "bones", control: "caster", acts: 1, withCaster: true } });
    expect(s.order).toEqual([0, 1, 2]); // a caster-driven summon has no slot
    expect(s.log[0]).toMatchObject({ t: "summon", unit: 3, by: 0, of: 1, ability: "bones", action: "bones" });
    // Its claw the same turn: +3 against the goblin's 12, 2 damage, the lowest HP foe next to it.
    expect(s.log[1]).toMatchObject({ t: "attack", unit: 3, target: 2, face: 15, mod: 3, versus: 12, outcome: "hit", amount: 2, action: "claw" });
    expect(s.units[0].used).toBeUndefined(); // no uses (the owner, 12/11): any turn a body is in reach
    // The line says it in the room (an ability line: the caster, the raise, the corpse), and the roll names the skeleton.
    const lines = arenaLineSystems("ABCDEFGH", "a1", s, s.log.slice(0, 2));
    expect(lines[0]).toEqual({ kind: "arena.ability", tableId: "ABCDEFGH", arenaId: "a1", unit: 0, ability: "bones", target: 1 });
    expect(arenaAbilityBody(lines[0], s.units)).toBe('"necromancer 0" (Necromancer) uses Borrow Bones on goblin 1');
    expect(systemLineBody(lines[1])).toBe("unit 3 attacks unit 2: 15 + 3 = 18 vs 12, hit for 2");
  });

  it("it acts once more at the end of the Necromancer's next turn, then crumbles; the monsters target it as any unit", () => {
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "goblin", at: H(6, 6) }]), 1);
    actHero(s, 0, "bones", 1, dice(15)); // then the goblin's turn: its target is the skeleton next to it (a natural 1: miss)
    const goblinsSwing = s.log.find((e) => e.t === "attack" && e.unit === 2);
    expect(goblinsSwing).toMatchObject({ target: 3, outcome: "miss" });
    expect(currentUnit(s)).toBe(0);
    expect(s.units[3].summon!.fresh).toBeUndefined(); // the raise turn's end didn't count
    expect(actHero(s, 0, "wait", undefined, dice(14))).toBeNull();
    const tail = s.log.filter((e) => e.unit === 3 && (e.t === "attack" || e.t === "down"));
    expect(tail.map((e) => e.t)).toEqual(["attack", "attack", "down"]);
    expect(tail[1]).toMatchObject({ face: 14, outcome: "hit", amount: 2 });
    expect(tail[2]).toMatchObject({ crumble: true });
    expect(s.units[2].hp).toBe(2);
    expect(isActive(s.units[3])).toBe(false);
    expect(logWords(s, tail[2])).toBe("Skeleton crumbled.");
  });

  it("with nobody next to it, it guards and the activation is spent", () => {
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "ogre", at: H(9, 1) }]), 1);
    actHero(s, 0, "bones", 1, dice()); // since 12/11 it walks toward the ogre first (too far to reach), then guards
    const guard = s.log.find((e) => e.unit === 3 && e.t === "wait")!;
    expect(guard).toMatchObject({ t: "wait", unit: 3, action: "guard" });
    expect(logWords(s, guard)).toBe("Skeleton guarded its hex.");
  });

  it("no eligible corpse: the action isn't offered and isn't spent (too far, a hex taken, a hero's corpse, none at all)", () => {
    const far = fallen(scene([{ kind: "necromancer", at: H(2, 6) }, { kind: "goblin", at: H(6, 6) }, { kind: "ogre", at: H(9, 1) }]), 1);
    expect(abilities(far)).not.toContain("bones");
    expect(actHero(far, 0, "bones", 1, dice())).toBe(S.abilityTarget);
    expect(far.units[0].used).toBeUndefined();
    expect(currentUnit(far)).toBe(0);
    // A goblin stands on the corpse's hex.
    const taken = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "goblin", at: H(5, 6) }]), 1);
    expect(abilities(taken)).not.toContain("bones");
    const none = scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "goblin", at: H(5, 6) }]);
    expect(abilities(none)).not.toContain("bones");
    expect(abilities(none)).not.toContain("raise");
    expect(abilities(none)).not.toContain("command");
  });

  it("allies pass through it but can't stop on it; monsters can't pass through it", () => {
    // The live goblin stands next to the corpse, so the skeleton (speed 5 since 12/11) has no need to walk: it stays.
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "goblin", at: H(4, 6) }, { kind: "ogre", at: H(9, 1) }, { kind: "goblin", at: H(5, 6) }]), 1);
    actHero(s, 0, "bones", 1, dice());
    expect(s.units[4]).toMatchObject(H(4, 6));
    const k = hexKey(H(4, 6));
    const mine = pathCosts(s, 0);
    expect(mine.get(k)?.cost).toBe(1); // through
    expect(legalFor(s)?.moves.some((m) => hexKey(m) === k) ?? false).toBe(false);
    expect(pathCosts(s, 2).has(k)).toBe(false); // the ogre can't enter its hex
  });

  it("it falls at 0 HP (6 HP: an ogre's crit takes it), and crumbles when its caster goes down", () => {
    // The ogre hits the skeleton (20: a crit, 8), then the necromancer at 1 HP falls to the goblin. (2026-12-23: a goblin's
    // crit, 4, took it at 4 HP; at 6 it stands.)
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6), hp: 1 }, { kind: "goblin", at: H(5, 6) }, { kind: "ogre", at: H(6, 6) }, { kind: "goblin", at: H(2, 6) }]), 1);
    actHero(s, 0, "bones", 1, dice(1, 20, 20));
    expect(s.log.filter((e) => e.t === "down").map((e) => [e.unit, e.t === "down" && !!e.crumble])).toEqual([[4, false], [0, false]]);
    expect(s.status).toBe("lost");
    // Caster down while it stands: it crumbles.
    const c = fallen(scene([{ kind: "necromancer", at: H(3, 6), hp: 1 }, { kind: "knight", at: H(1, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "goblin", at: H(2, 6) }, { kind: "ogre", at: H(9, 1) }], [0, 3, 1, 4, 2]), 2);
    actHero(c, 0, "bones", 2, dice(1, 20)); // the skeleton walks to a goblin and misses (12/11); goblin 3 crits the necromancer
    const downs = c.log.filter((e) => e.t === "down");
    expect(downs.map((e) => e.unit)).toEqual([0, 5]);
    expect(downs[1]).toMatchObject({ crumble: true });
  });

  it("Raise Ally: a fallen hero rises as a skeleton its own player plays; its slot still ahead, it acts now, once this round", () => {
    const mara = { type: "person" as const, id: "p-mara" };
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "knight", at: H(4, 6) }, { kind: "goblin", at: H(9, 1) }], [0, 2, 1]), 1);
    s.units[1].member = mara;
    s.units[1].name = "Mara";
    expect(legalFor(s)!.abilities.find((a) => a.key === "raise")!.targets).toEqual([1]);
    expect(actHero(s, 0, "raise", 1, dice())).toBeNull();
    const k = last(s);
    expect(s.units[k]).toMatchObject({ kind: "risen", side: "hero", name: "Mara", member: mara, hp: 10, summon: { by: 0, of: 1, control: "player", home: 2 } });
    expect(s.order).toEqual([0, k, 2]); // right after its caster this round
    expect(currentUnit(s)).toBe(k); // it acts now
    expect(heroOf(s, mara)).toBe(k); // its player plays it (the API's and MCP's own lookup)
    const l = legalFor(s)!;
    expect(l.abilities).toEqual([]);
    expect(l.heal).toEqual([]);
    expect(Math.max(...l.moves.map((m) => m.cost))).toBeLessThanOrEqual(3);
    const text = arenaText(s, 4, k);
    expect(text).toContain("Legal moves for S (Jump) (speed 3)");
    expect(text).toContain("S Mara: risen skeleton");
    expect(text).toContain("S-Z skeletons");
    expect(actHero(s, k, "wait", undefined, dice())).toBeNull();
    // The goblin plays, the round turns: its own slot is back, and the Necromancer leads round 2 (never twice a round).
    expect(s.round).toBe(2);
    expect(s.order).toEqual([0, 2, k]);
    expect(currentUnit(s)).toBe(0);
    expect(s.units[k].summon!.home).toBeUndefined();
  });

  it("Raise Ally with its slot already passed: it doesn't act now; it takes the slot from the next round", () => {
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "knight", at: H(4, 6) }, { kind: "goblin", at: H(9, 1) }], [1, 0, 2]), 1);
    s.at = 1;
    actHero(s, 0, "raise", 1, dice());
    const k = last(s);
    expect(s.order).toEqual([k, 0, 2]);
    expect(s.round).toBe(2);
    expect(currentUnit(s)).toBe(k);
    expect(s.units[k].summon!.home).toBeUndefined();
  });

  it("no skeleton slot (the owner, 12/11): Raise Ally leaves Borrow Bones skeletons standing; Borrow Bones works while a player's skeleton stands", () => {
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "knight", at: H(2, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "ogre", at: H(9, 1) }], [0, 1, 3]), 1, 2);
    actHero(s, 0, "bones", 2, dice());
    expect(isActive(s.units[4])).toBe(true);
    s.at = 0; s.moved = false;
    actHero(s, 0, "raise", 1, dice());
    expect(s.units[5]).toMatchObject({ kind: "risen", summon: { by: 0, of: 1, control: "player" } });
    // Raise Ally didn't crumble it: after the risen one's summon, the Borrow Bones skeleton still took its last activation
    // (at the end of this turn, its second), and only then crumbled, as it always does.
    const at = (f: (e: (typeof s.log)[number]) => boolean) => s.log.findLastIndex(f);
    const risen = at((e) => e.t === "summon" && e.unit === 5);
    const last = at((e) => e.unit === 4 && (e.t === "attack" || e.t === "wait"));
    const gone = at((e) => e.t === "down" && e.unit === 4);
    expect(risen).toBeGreaterThanOrEqual(0);
    expect(last).toBeGreaterThan(risen);
    expect(gone).toBeGreaterThan(last);
    // A Necromancer with a player's skeleton up: Borrow Bones still has its target.
    const t = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "knight", at: H(2, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "ogre", at: H(9, 1) }], [0, 3, 1]), 1, 2);
    actHero(t, 0, "raise", 1, dice());
    t.at = 0; t.moved = false;
    expect(abilities(t)).toContain("bones");
    expect(actHero(t, 0, "bones", 2, dice())).toBeNull();
    expect(t.units.filter((u) => u.summon && isActive(u)).map((u) => u.kind)).toEqual(["risen", "skeleton"]);
  });

  it("Borrow Bones every turn a body is in reach (the owner, 12/11): no once-a-fight limit, no cap on standing skeletons; each body once", () => {
    // 0 necromancer; 1, 2, 3 dead goblins within 3; 4 an ogre far off (so nothing ends the fight).
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "goblin", at: H(4, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "goblin", at: H(6, 6) }, { kind: "ogre", at: H(9, 1) }]), 1, 2, 3);
    expect(legalFor(s)!.abilities.find((a) => a.key === "bones")!.targets).toEqual([1, 2, 3]);
    expect(actHero(s, 0, "bones", 1, dice())).toBeNull();
    expect(currentUnit(s)).toBe(0); // the ogre played; the Necromancer's turn again
    // The first skeleton still stands (one activation left); the raised body is no target, the other two are.
    expect(isActive(s.units[5])).toBe(true);
    expect(legalFor(s)!.abilities.find((a) => a.key === "bones")!.targets).toEqual([2, 3]);
    s.moved = false;
    expect(actHero(s, 0, "bones", 2, dice())).toBeNull(); // a second raise, the turn after
    // The first one's last activation went at this turn's end (it crumbled); the second stands.
    expect(isActive(s.units[5])).toBe(false);
    expect(isActive(s.units[6])).toBe(true);
    s.moved = false;
    expect(actHero(s, 0, "bones", 3, dice())).toBeNull(); // and a third
    expect(isActive(s.units[7])).toBe(true);
    expect(s.units[0].used?.bones).toBeUndefined(); // nothing counts down
    // Every body has come back once: none is offered again, crumbled or standing.
    s.moved = false;
    expect(abilities(s)).not.toContain("bones");
    expect(actHero(s, 0, "bones", 1, dice())).toBe(S.abilityTarget);
  });

  it("two Borrow Bones skeletons stand at once and both claw at the end of the Necromancer's turn", () => {
    // 0 necromancer; 1, 2 dead goblins (the pillar at column 4 row 7 would hide the second from column 3); 3 a live goblin
    // next to both corpses; 4 an ogre far off.
    const s = fallen(scene([{ kind: "necromancer", at: H(4, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "goblin", at: H(5, 7) }, { kind: "goblin", at: H(6, 6), hp: 20 }, { kind: "ogre", at: H(9, 1) }], [0, 3, 4]), 1, 2);
    actHero(s, 0, "bones", 1, dice(15)); // skeleton 5 claws the goblin at once
    s.at = 0; s.moved = false;
    actHero(s, 0, "bones", 2, dice(15, 15)); // skeleton 6 claws at once; then skeleton 5's last claw at this turn's end
    const claws = s.log.filter((e) => e.t === "attack" && (e.unit === 5 || e.unit === 6)).map((e) => e.unit);
    expect(claws).toEqual([5, 6, 5]);
  });

  it("a skeleton raised with no foe next to it walks (speed 5, the Rogue's) to a foe 4 hexes off and claws on the raise", () => {
    // 0 necromancer; 1 a dead goblin 2 hexes off; 2 a Lost Walker 4 hexes past the corpse.
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "walker", at: H(9, 6) }]), 1);
    expect(UNIT_STATS.skeleton.speed).toBe(UNIT_STATS.rogue.speed);
    expect(actHero(s, 0, "bones", 1, dice(15))).toBeNull();
    const mine = s.log.filter((e) => e.unit === 3 && e.t !== "summon");
    expect(mine[0]).toMatchObject({ t: "move", from: H(5, 6), to: H(8, 6), cost: 3 });
    expect(mine[1]).toMatchObject({ t: "attack", target: 2, face: 15, mod: 3, versus: 10, outcome: "hit", amount: 2, action: "claw" });
  });

  it("the 12/11 game (unit 14 guarded: speed 0, nobody next to its corpse): now it walks up and claws on both activations", () => {
    // 0 necromancer; 1 a dead goblin 2 hexes off; 2 a Lost Walker 3 hexes past the corpse (nobody next to it). Before
    // the owner's 12/11 word the skeleton guarded here, and the walker walked up and downed it before its second turn.
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "walker", at: H(8, 6) }]), 1);
    expect(actHero(s, 0, "bones", 1, dice(15))).toBeNull(); // it claws on the raise; then the walker swings at it (a natural 1: miss)
    expect(s.log.find((e) => e.t === "attack" && e.unit === 2)).toMatchObject({ target: 3, outcome: "miss" });
    expect(actHero(s, 0, "wait", undefined, dice(14))).toBeNull(); // its second activation at the end of this turn
    const claws = s.log.filter((e) => e.t === "attack" && e.unit === 3);
    expect(claws.map((e) => e.t === "attack" && [e.target, e.outcome])).toEqual([[2, "hit"], [2, "hit"]]);
    expect(s.log.filter((e) => e.unit === 3 && e.t === "wait")).toHaveLength(0); // it never guarded
    expect(s.log.find((e) => e.t === "down" && e.unit === 3)).toMatchObject({ crumble: true }); // then crumbles
  });

  it("a foe out of its reach (more than 5 hexes of walking to stand next to it): it closes in and guards", () => {
    const s = fallen(scene([{ kind: "necromancer", at: H(1, 6) }, { kind: "goblin", at: H(2, 6) }, { kind: "ogre", at: H(9, 1) }]), 1);
    actHero(s, 0, "bones", 1, dice());
    const mine = s.log.filter((e) => e.unit === 3 && e.t !== "summon");
    expect(mine.map((e) => e.t)).toEqual(["move", "wait"]);
    expect(mine[1]).toMatchObject({ action: "guard" });
  });

  it("a skeleton is never a survivor, never healed, never in the tally; a raised hero can't be raised again", () => {
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6), hp: 1 }, { kind: "knight", at: H(4, 6) }, { kind: "cleric", at: H(5, 7) }, { kind: "goblin", at: H(2, 6) }], [0, 2, 3, 1]), 1);
    actHero(s, 0, "raise", 1, dice());
    const k = last(s);
    s.units[k].hp = 2; // hurt, next to the cleric
    expect(healTargets(s, 2)).toEqual([]); // the cleric isn't hurt; the skeleton is no target
    s.units[2].hp = 5;
    expect(healTargets(s, 2)).toEqual([2]);
    // A second Necromancer can't raise the same hero again.
    s.units.push({ ...s.units[0], hp: 10, used: undefined, name: "n2" });
    expect(ARENA_ABILITIES.raise.targets!(engineApiReadOnly(), s, s.units.length - 1, ARENA_ABILITIES.raise.nums)).toEqual([]);
    s.units.pop();
    // The cleric and the necromancer fall: the match is lost with the skeleton still standing.
    s.units[2].down = true; s.units[2].hp = 0;
    s.at = s.order.indexOf(2) - 1 >= 0 ? s.order.indexOf(3) : 0;
    s.units[0].hp = 1;
    s.at = s.order.indexOf(k);
    actHero(s, k, "wait", undefined, dice(20)); // goblin 3 crits the necromancer
    expect(s.units[0].down).toBe(true);
    expect(isActive(s.units[k])).toBe(true);
    expect(s.status).toBe("lost");
    const tally = arenaLineSystems("ABCDEFGH", "a1", s, s.log.filter((e) => e.t === "end")).find((l) => l.kind === "arena.tally")!;
    expect(tally.felled).toHaveLength(3); // the three heroes, not the skeleton
  });

  it("Life Tap (the bonus): another ally's next hit heals it a quarter of the damage, rounded up; then it is gone", () => {
    // 0 necromancer, 1 knight (hurt) next to 2 a goblin; the order: the necromancer, then the knight.
    const s = scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "knight", at: H(5, 6), hp: 10 }, { kind: "goblin", at: H(6, 6) }, { kind: "ogre", at: H(9, 1) }]);
    const tap = legalFor(s)!.abilities.find((a) => a.key === "lifetap")!;
    expect(tap).toMatchObject({ kind: "bonus", targets: [0, 1] }); // itself (the owner, 11:02) and the knight; the ogre isn't an ally
    expect(actHero(s, 0, "lifetap", 1, dice())).toBeNull();
    expect(currentUnit(s)).toBe(0); // a bonus: the turn goes on
    expect(s.units[1].effects).toEqual([{ kind: "lifetap", by: 0 }]);
    expect(s.log.at(-1)).toMatchObject({ t: "ability", unit: 0, ability: "lifetap", target: 1, action: "bonus:lifetap" });
    actHero(s, 0, "wait", undefined, dice());
    expect(currentUnit(s)).toBe(1);
    expect(actHero(s, 1, "attack", 2, dice(15))).toBeNull(); // 15 + 4 hits the goblin for 5: heals ceil(5 / 4) = 2
    const heal = s.log.find((e) => e.t === "heal")!;
    expect(heal).toMatchObject({ unit: 0, target: 1, face: 2, mod: 0, amount: 2, hp: 12, ability: "lifetap", action: "bonus:lifetap" });
    expect(s.units[0].healed).toBe(2);
    expect(s.units[1].effects).toBeUndefined(); // one hit uses it up
    const line = arenaLineSystems("ABCDEFGH", "a1", s, [heal])[0];
    expect(line).toMatchObject({ kind: "arena.roll", faces: [2], outcome: "heal", amount: 2, ability: "lifetap" });
    expect(logWords(s, heal)).toBe('"necromancer 0" (Necromancer) heals "knight 1" (Knight) with Life Tap: 2 from its hit, now 12 HP.');
  });

  it("Life Tap: nothing on a miss (it stays until a hit), rounds up, at most 3, never past full; it ends with the holder's next turn; never stacks", () => {
    expect([1, 3, 4, 5, 8, 10, 12, 20].map((d) => ARENA_EFFECTS.lifetap.healOnHit!(d))).toEqual([1, 1, 1, 2, 2, 3, 3, 3]);
    // A Fireburst: the first goblin missed (no heal, the tap stays), the second hit for 3: heals 1.
    const w = scene([{ kind: "necromancer", at: H(2, 6) }, { kind: "wizard", at: H(3, 6), hp: 5 }, { kind: "goblin", at: H(6, 6) }, { kind: "goblin", at: H(7, 6) }]);
    actHero(w, 0, "lifetap", 1, dice());
    actHero(w, 0, "lifetap", 1, dice()); // a bonus a turn
    expect(w.units[1].effects).toEqual([{ kind: "lifetap", by: 0 }]);
    actHero(w, 0, "wait", undefined, dice());
    expect(actHero(w, 1, "burst", 2, dice(2, 15))).toBeNull();
    const heals = w.log.filter((e) => e.t === "heal");
    expect(heals).toHaveLength(1);
    expect(heals[0]).toMatchObject({ target: 1, face: 1, amount: 1, hp: 6 });
    // Never past full: a knight at 14 of 15 hits for 5: the rule gives 2, it takes 1.
    const k = scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "knight", at: H(5, 6), hp: 14 }, { kind: "ogre", at: H(6, 6) }]);
    actHero(k, 0, "lifetap", 1, dice());
    actHero(k, 0, "wait", undefined, dice());
    actHero(k, 1, "attack", 2, dice(15));
    expect(k.log.find((e) => e.t === "heal")).toMatchObject({ face: 2, amount: 1, hp: 15 });
    // The expiry: a miss on its next turn, and the turn ends: gone; a later hit heals nothing.
    const x = scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "knight", at: H(5, 6), hp: 10 }, { kind: "ogre", at: H(6, 6) }]);
    actHero(x, 0, "lifetap", 1, dice());
    actHero(x, 0, "wait", undefined, dice());
    actHero(x, 1, "attack", 2, dice(2));
    expect(x.units[1].effects).toBeUndefined();
    actHero(x, 0, "wait", undefined, dice());
    actHero(x, 1, "attack", 2, dice(15));
    expect(x.log.filter((e) => e.t === "heal")).toHaveLength(0);
  });

  it("Life Tap on himself (the owner, 11:02): it pays on his own next hit, even a turn later after a miss; it refreshes, never stacks", () => {
    // 0 necromancer (hurt) 3 hexes from 1 an ogre.
    const s = scene([{ kind: "necromancer", at: H(3, 6), hp: 6 }, { kind: "ogre", at: H(6, 6) }]);
    expect(actHero(s, 0, "lifetap", 0, dice())).toBeNull();
    expect(s.units[0].effects).toEqual([{ kind: "lifetap", by: 0, fresh: true }]);
    actHero(s, 0, "attack", 1, dice(2)); // Grave Bolt misses: nothing paid, the tap stays through his next turn
    expect(s.log.filter((e) => e.t === "heal")).toHaveLength(0);
    expect(s.units[0].effects).toEqual([{ kind: "lifetap", by: 0 }]);
    s.at = 0; s.moved = false; delete s.bonus;
    expect(actHero(s, 0, "lifetap", 0, dice())).toBeNull(); // a new tap refreshes it
    expect(s.units[0].effects!.filter((e) => e.kind === "lifetap")).toHaveLength(1);
    actHero(s, 0, "attack", 1, dice(15)); // 15 + 4 hits for 4: heals ceil(4 / 4) = 1
    expect(s.log.find((e) => e.t === "heal")).toMatchObject({ unit: 0, target: 0, face: 1, amount: 1, ability: "lifetap" });
    expect(s.units[0].effects).toBeUndefined();
  });

  it("Life Tap reaches either skeleton (the owner named minions), and a skeleton's claw heals it; every other heal still can't", () => {
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "goblin", at: H(6, 6) }, { kind: "ogre", at: H(9, 1) }], [0, 2, 3]), 1);
    actHero(s, 0, "bones", 1, dice(2)); // its first claw misses
    s.at = 0; s.moved = false;
    expect(legalFor(s)!.abilities.find((a) => a.key === "lifetap")!.targets).toEqual([0, 4]);
    actHero(s, 0, "lifetap", 4, dice());
    expect(actHero(s, 0, "wait", undefined, dice(15))).toBeNull(); // its last claw hits for 2: heals 1, capped at its 1 HP
    expect(s.log.find((e) => e.t === "heal")).toMatchObject({ target: 4, face: 1, amount: 0 });
  });
});

/** The engine's hands for reading only (no die is thrown). */
function engineApiReadOnly() { return engineApi(() => 0); }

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

// The Warden (2026-12-10, card #12, the owner's design): Resurrection, Bubble and Guard. Row 6 of the Flooded Hall is
// open floor from column 1 to 9. `dice()` after its listed faces throws natural 1s: every later monster swing misses.
describe("Warden (the owner's Resurrection, Bubble and Guard)", () => {
  const fallen = (s: ArenaState, ...down: number[]) => { for (const i of down) { s.units[i].down = true; s.units[i].hp = 0; } return s; };
  const rezTargets = (s: ArenaState, me: number) => ARENA_ABILITIES.resurrect.targets!(engineApiReadOnly(), s, me, ARENA_ABILITIES.resurrect.nums);

  it("Resurrection: a fallen hero within 3 stands again as itself with a quarter of its HP (rounded up), its cooldowns and uses as they were", () => {
    const s = fallen(scene([{ kind: "warden", at: H(3, 6) }, { kind: "knight", at: H(5, 6) }, { kind: "goblin", at: H(9, 1) }]), 1);
    s.units[1].cooldowns = { shield: 3 };
    s.units[1].used = { secondwind: 1 };
    expect(legalFor(s)!.abilities.find((a) => a.key === "resurrect")!.targets).toEqual([1]);
    expect(actHero(s, 0, "resurrect", 1, dice())).toBeNull();
    const k = s.units[1];
    expect(k).toMatchObject({ hp: Math.ceil(UNIT_STATS.knight.hp / 4), resurrected: 0, cooldowns: { shield: 3 }, used: { secondwind: 1 } });
    expect(k.down).toBeUndefined();
    expect(isActive(k)).toBe(true);
    const rise = s.log.find((e) => e.t === "rise")!;
    expect(rise).toMatchObject({ unit: 1, by: 0, ability: "resurrect", action: "resurrect", hp: k.hp });
    expect(logWords(s, rise)).toBe(`warden 0 used Resurrection on knight 1: it stands again with ${k.hp} HP (its turns from the next round).`);
    const line = arenaLineSystems("ABCDEFGH", "a1", s, [rise])[0];
    expect(line).toEqual({ kind: "arena.ability", tableId: "ABCDEFGH", arenaId: "a1", unit: 0, ability: "resurrect", target: 1 });
    expect(arenaAbilityBody(line, s.units)).toBe('"warden 0" (Warden) uses Resurrection on "knight 1" (Knight)');
    expect(s.units[0].used).toEqual({ resurrect: 1 });
    expect(ARENA_ABILITIES.resurrect).toMatchObject({ kind: "action", uses: 1, nums: { range: 3, pct: 25 } });
    // A quarter, rounded up, of each class's max HP.
    for (const [kind, hp] of [["wizard", 3], ["cleric", 4], ["rogue", 3]] as const) {
      const w = fallen(scene([{ kind: "warden", at: H(3, 6) }, { kind, at: H(4, 6) }, { kind: "goblin", at: H(9, 1) }]), 1);
      actHero(w, 0, "resurrect", 1, dice());
      expect(w.units[1].hp, kind).toBe(hp);
    }
  });

  it("a resurrected hero's turns come back from the next round, its slot ahead this round or already passed", () => {
    // Its slot still ahead this round: skipped now, its turn in round 2 (after the Warden's).
    const s = fallen(scene([{ kind: "warden", at: H(3, 6) }, { kind: "knight", at: H(5, 6) }, { kind: "goblin", at: H(9, 1) }]), 1);
    s.units[1].cooldowns = { shield: 3 };
    actHero(s, 0, "resurrect", 1, dice());
    expect(s.round).toBe(2);
    expect(currentUnit(s)).toBe(0);
    expect(s.units[1].waking).toBeUndefined();
    actHero(s, 0, "wait", undefined, dice());
    expect(currentUnit(s)).toBe(1);
    expect(s.units[1].cooldowns).toEqual({ shield: 2 }); // its own turns count again
    // Its slot already passed: its next turn is the next round's.
    const t = fallen(scene([{ kind: "warden", at: H(3, 6) }, { kind: "knight", at: H(5, 6) }, { kind: "goblin", at: H(9, 1) }], [1, 0, 2]), 1);
    t.at = 1;
    actHero(t, 0, "resurrect", 1, dice());
    expect(t.round).toBe(2);
    expect(currentUnit(t)).toBe(1);
    // Before then it stands (monsters target it), and the text board says when it acts.
    const u = fallen(scene([{ kind: "warden", at: H(3, 6) }, { kind: "knight", at: H(5, 6) }, { kind: "goblin", at: H(9, 1) }]), 1);
    ARENA_ABILITIES.resurrect.run(engineApi(dice()), u, 0, 1, ARENA_ABILITIES.resurrect.nums);
    expect(arenaText(u, 3)).toContain(`B knight 1: hero (knight); at (${H(5, 6).q},${H(5, 6).r}), HP ${u.units[1].hp}/${UNIT_STATS.knight.hp}, resurrected by A: its turns come back next round;`);
  });

  it("Resurrection is refused on a living hero, an unseated one, a monster's corpse, a body out of reach or under a unit; once a fight", () => {
    const live = scene([{ kind: "warden", at: H(3, 6) }, { kind: "knight", at: H(4, 6) }, { kind: "goblin", at: H(9, 1) }]);
    expect(abilities(live)).not.toContain("resurrect");
    expect(actHero(live, 0, "resurrect", 1, dice())).toBe(S.abilityTarget);
    expect(actHero(live, 0, "resurrect", undefined, dice())).toBe(S.needTarget);
    expect(live.units[0].used).toBeUndefined();
    // Unseated: its player left the seat after it fell (exitHeroes marks a fallen hero out too, with no entry).
    const mara = { type: "person" as const, id: "p-mara" };
    const gone = fallen(scene([{ kind: "warden", at: H(3, 6) }, { kind: "knight", at: H(4, 6) }, { kind: "goblin", at: H(9, 1) }]), 1);
    gone.units[1].member = mara;
    expect(rezTargets(gone, 0)).toEqual([1]);
    const n = gone.log.length;
    expect(exitHeroes(gone, [mara], dice())).toBe(true);
    expect(gone.units[1].out).toBe(true);
    expect(gone.log.length).toBe(n);
    expect(rezTargets(gone, 0)).toEqual([]);
    expect(actHero(gone, 0, "resurrect", 1, dice())).toBe(S.abilityTarget);
    // A monster's corpse, a body 4 hexes off, a body a goblin stands on, a summon's remains.
    const corpse = fallen(scene([{ kind: "warden", at: H(3, 6) }, { kind: "goblin", at: H(4, 6) }, { kind: "goblin", at: H(9, 1) }]), 1);
    expect(rezTargets(corpse, 0)).toEqual([]);
    const far = fallen(scene([{ kind: "warden", at: H(2, 6) }, { kind: "knight", at: H(6, 6) }, { kind: "goblin", at: H(9, 1) }]), 1);
    expect(rezTargets(far, 0)).toEqual([]);
    const under = fallen(scene([{ kind: "warden", at: H(3, 6) }, { kind: "knight", at: H(5, 6) }, { kind: "goblin", at: H(5, 6) }]), 1);
    expect(rezTargets(under, 0)).toEqual([]);
    // Once a fight.
    const twice = fallen(scene([{ kind: "warden", at: H(3, 6) }, { kind: "knight", at: H(4, 6) }, { kind: "cleric", at: H(2, 6) }, { kind: "goblin", at: H(9, 1) }], [0, 3, 1, 2]), 1, 2);
    actHero(twice, 0, "resurrect", 1, dice());
    twice.at = 0;
    twice.moved = false;
    expect(abilities(twice)).not.toContain("resurrect");
    expect(actHero(twice, 0, "resurrect", 2, dice())).toBe(S.noUses);
  });

  it("Raise Ally and Resurrection never both take one body: a body comes back once", () => {
    // A hero raised as a skeleton is never resurrected: not while its skeleton stands, nor after it falls.
    const s = fallen(scene([{ kind: "necromancer", at: H(3, 6) }, { kind: "knight", at: H(4, 6) }, { kind: "warden", at: H(2, 6) }, { kind: "goblin", at: H(9, 1) }], [0, 2, 3]), 1);
    actHero(s, 0, "raise", 1, dice());
    const k = s.units.length - 1;
    expect(rezTargets(s, 2)).toEqual([]);
    s.units[k].down = true; s.units[k].hp = 0;
    expect(rezTargets(s, 2)).toEqual([]);
    // A hero resurrected once and fallen again: never raised, never resurrected again (by a second Warden either).
    const t = fallen(scene([{ kind: "warden", at: H(3, 6) }, { kind: "knight", at: H(4, 6) }, { kind: "necromancer", at: H(2, 6) }, { kind: "warden", at: H(5, 6) }, { kind: "goblin", at: H(9, 1) }]), 1);
    actHero(t, 0, "resurrect", 1, dice());
    fallen(t, 1);
    expect(ARENA_ABILITIES.raise.targets!(engineApiReadOnly(), t, 2, ARENA_ABILITIES.raise.nums)).toEqual([]);
    expect(rezTargets(t, 3)).toEqual([]);
    // The plain case still works both ways: the same scene without the resurrection.
    const u = fallen(scene([{ kind: "warden", at: H(3, 6) }, { kind: "knight", at: H(4, 6) }, { kind: "necromancer", at: H(2, 6) }, { kind: "goblin", at: H(9, 1) }]), 1);
    expect(ARENA_ABILITIES.raise.targets!(engineApiReadOnly(), u, 2, ARENA_ABILITIES.raise.nums)).toEqual([1]);
    expect(rezTargets(u, 0)).toEqual([1]);
  });

  it("Bubble (the bonus): a hero within 2 in sight, never itself; it takes damage first, up to a quarter of that hero's max HP", () => {
    // 0 warden, 1 wizard (10 HP: a bubble of 3) two hexes off, 2 an ogre next to the wizard.
    const s = scene([{ kind: "warden", at: H(3, 6) }, { kind: "wizard", at: H(5, 6) }, { kind: "ogre", at: H(6, 6) }]);
    expect(legalFor(s)!.abilities.find((a) => a.key === "bubble")).toMatchObject({ kind: "bonus", targets: [1] });
    expect(actHero(s, 0, "bubble", 1, dice())).toBeNull();
    expect(currentUnit(s)).toBe(0); // a bonus: the turn goes on
    expect(s.units[1].effects).toEqual([{ kind: "bubble", by: 0, pool: 3 }]);
    expect(s.log.at(-1)).toMatchObject({ t: "ability", unit: 0, ability: "bubble", target: 1, action: "bonus:bubble" });
    actHero(s, 0, "wait", undefined, dice());
    // The ogre hits the wizard for 4: the bubble takes 3 and is gone, 1 gets through.
    actHero(s, 1, "wait", undefined, dice(15));
    const hit = s.log.find((e) => e.t === "attack" && e.unit === 2)!;
    expect(hit).toMatchObject({ target: 1, outcome: "hit", damage: 4, absorbed: 3, amount: 1, hp: 9 });
    expect(s.units[1].effects).toBeUndefined();
    expect(logWords(s, hit)).toBe('ogre 2 attacks "wizard 1" (Wizard): 15 + 4 = 19 vs 11, hit for 4, the bubble took 3, 1 got through.');
    // The room's line carries no `absorbed`; its words still say what the bubble took.
    const line = arenaLineSystems("ABCDEFGH", "a1", s, [hit])[0];
    expect(line).toMatchObject({ kind: "arena.roll", damage: 4, amount: 1, hp: 9 });
    expect(systemLineBody(line)).toBe("unit 2 attacks unit 1: 15 + 4 = 19 vs 11, hit for 4, the bubble took 3, 1 got through");
    // A smaller hit leaves the rest in it; nothing gets through.
    const g = scene([{ kind: "warden", at: H(3, 6) }, { kind: "cleric", at: H(4, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "rogue", at: H(1, 6) }]); // the rogue holds the turn after the goblin
    actHero(g, 0, "bubble", 1, dice());
    expect(g.units[1].effects).toEqual([{ kind: "bubble", by: 0, pool: 4 }]); // 14 / 4: 4
    actHero(g, 0, "wait", undefined, dice());
    actHero(g, 1, "wait", undefined, dice(15)); // 15 + 3 vs the cleric's 14: hit for 2
    expect(g.log.find((e) => e.t === "attack" && e.unit === 2)).toMatchObject({ target: 1, damage: 2, absorbed: 2, amount: 0, hp: 14 });
    expect(g.units[1].effects).toEqual([{ kind: "bubble", by: 0, pool: 2 }]);
    expect(arenaText(g, 3)).toContain("bubbled (the bubble takes damage first) by A, 2 damage left in it (until A's turn)");
    // Its range: 2, in sight; never the Warden itself.
    const far = scene([{ kind: "warden", at: H(2, 6) }, { kind: "wizard", at: H(5, 6) }, { kind: "ogre", at: H(9, 1) }]);
    expect(abilities(far)).not.toContain("bubble");
    expect(actHero(far, 0, "bubble", 0, dice())).toBe(S.abilityTarget);
  });

  it("Bubble ends at the Warden's next turn, used or not; a new one replaces the old, never stacks", () => {
    const s = scene([{ kind: "warden", at: H(3, 6) }, { kind: "wizard", at: H(4, 6) }, { kind: "ogre", at: H(9, 1) }]);
    actHero(s, 0, "bubble", 1, dice());
    actHero(s, 0, "wait", undefined, dice());
    expect(s.units[1].effects).toEqual([{ kind: "bubble", by: 0, pool: 3 }]);
    actHero(s, 1, "wait", undefined, dice()); // the ogre walks (or misses); the round turns: the Warden's turn
    expect(currentUnit(s)).toBe(0);
    expect(s.units[1].effects).toBeUndefined();
    actHero(s, 0, "bubble", 1, dice());
    delete s.bonus;
    s.units[1].effects![0].pool = 1;
    s.units[0].cooldowns = undefined;
    actHero(s, 0, "bubble", 1, dice());
    expect(s.units[1].effects).toEqual([{ kind: "bubble", by: 0, pool: 3 }]);
  });

  it("Guard: the next hit on the hero next to it lands on the Warden instead; a miss doesn't use it; exactly one hit; nobody moves", () => {
    // 0 warden, 1 wizard next to it, 2 a goblin next to the wizard, 3 an archer down the row (both go for the wizard).
    const s = scene([{ kind: "warden", at: H(3, 6) }, { kind: "wizard", at: H(4, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "archer", at: H(8, 6) }]);
    expect(legalFor(s)!.abilities.find((a) => a.key === "guard")).toMatchObject({ kind: "action", targets: [1] });
    expect(actHero(s, 0, "guard", 1, dice())).toBeNull(); // an action: the turn passes to the wizard
    expect(s.units[1].effects).toEqual([{ kind: "guarded", by: 0 }]);
    expect(s.log.at(-1)).toMatchObject({ t: "ability", unit: 0, ability: "guard", target: 1, action: "guard" });
    // The goblin misses the wizard (2 + 3 vs 11): the guard stays. The archer hits (15 + 3): the Warden takes it.
    actHero(s, 1, "wait", undefined, dice(2, 15));
    const swings = s.log.filter((e) => e.t === "attack");
    expect(swings[0]).toMatchObject({ unit: 2, target: 1, outcome: "miss" });
    expect(swings[1]).toMatchObject({ unit: 3, target: 0, meant: 1, versus: 11, outcome: "hit", amount: 2, hp: UNIT_STATS.warden.hp - 2 });
    expect(logWords(s, swings[1])).toBe('archer 3 attacks "warden 0" (Warden): 15 + 3 = 18 vs 11, hit for 2 (meant for wizard 1: guarded).');
    expect(s.units[1].hp).toBe(10);
    expect(s.units[1].effects).toBeUndefined();
    expect([s.units[0].q, s.units[0].r, s.units[1].q, s.units[1].r]).toEqual([H(3, 6).q, H(3, 6).r, H(4, 6).q, H(4, 6).r]);
    // Exactly one: two hits in a row, the second lands on the wizard.
    const t = scene([{ kind: "warden", at: H(3, 6) }, { kind: "wizard", at: H(4, 6) }, { kind: "goblin", at: H(5, 6) }, { kind: "archer", at: H(8, 6) }]);
    actHero(t, 0, "guard", 1, dice());
    actHero(t, 1, "wait", undefined, dice(15, 15));
    expect(t.log.filter((e) => e.t === "attack").map((e) => e.t === "attack" && [e.unit, e.target, e.meant])).toEqual([[2, 0, 1], [3, 1, undefined]]);
    expect([t.units[0].hp, t.units[1].hp]).toEqual([UNIT_STATS.warden.hp - 2, 8]);
  });

  it("Guard reaches only a hero next to it and ends at the Warden's next turn", () => {
    const far = scene([{ kind: "warden", at: H(3, 6) }, { kind: "wizard", at: H(5, 6) }, { kind: "ogre", at: H(9, 1) }]);
    expect(abilities(far)).not.toContain("guard");
    const s = scene([{ kind: "warden", at: H(3, 6) }, { kind: "wizard", at: H(4, 6) }, { kind: "ogre", at: H(9, 1) }]);
    actHero(s, 0, "guard", 1, dice());
    expect(s.units[1].effects).toEqual([{ kind: "guarded", by: 0 }]);
    actHero(s, 1, "wait", undefined, dice());
    expect(currentUnit(s)).toBe(0);
    expect(s.units[1].effects).toBeUndefined();
  });

  it("the Warden's bot plays whole games: it resurrects, bubbles and guards", () => {
    const seen = new Set<string>();
    for (let g = 0; g < 60; g++) {
      const party = (["warden", "wizard", "rogue", "ranger"] as const).map((kind, i) => ({ kind, name: `H${i}` }));
      const draw = seeded(777 + g);
      const s = startArena(party, draw, ARENA_MAP_KEYS[g % ARENA_MAP_KEYS.length]);
      let at = 0;
      for (let guard = 0; s.status === "playing" && guard < 1000; guard++) {
        playBotTurn(s, draw);
        for (const e of s.log) {
          if (e.n <= at) continue;
          at = e.n;
          if (e.t === "rise") seen.add("rise");
          if (e.t === "ability" && s.units[e.unit].kind === "warden") seen.add(e.ability);
          if (e.t === "attack" && e.absorbed) seen.add("absorbed");
          if (e.t === "attack" && e.meant !== undefined) seen.add("guarded");
        }
      }
      expect(s.status).not.toBe("playing");
    }
    expect([...seen].sort()).toEqual(["absorbed", "bubble", "guard", "guarded", "rise"]);
  });
});

describe("refusals are returned, never thrown (d-20261207-110917)", () => {
  it("an attack on a unit number past the last unit refuses in words; nothing changes", () => {
    const s = scene([{ kind: "knight", at: H(3, 6) }, { kind: "goblin", at: H(4, 6) }]);
    const before = JSON.stringify(s);
    expect(actHero(s, 0, "attack", 99, dice(20))).toBe(S.notInReach);
    expect(actHero(s, 0, "attack", -1, dice(20))).toBe(S.notInReach);
    expect(JSON.stringify(s)).toBe(before);
  });
});
