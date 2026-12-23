// What: the heroes' and monsters' numbers (moved verbatim from arena.ts in the 2026-12-07 split): the monster kinds,
// the unit stats (each hero's from its class in arena-classes.ts), and the arena's limits.
// Arena v2 (2026-12-06): the hero classes are data (arena-classes.ts: stats, token, abilities, bonus action, bot rule);
// the engine runs them. arena-classes.ts imports only types from the arena.
import { ARENA_HEROES, HERO_CLASSES, type HeroKind } from "../arena-classes.js";
import type { BossKind } from "./boss.js";

// ---------------------------------------------------------------- heroes and monsters

// The heroes (ARENA_HEROES, HeroKind) and their classes live in arena-classes.ts since arena v2 (2026-12-06).
// (index.ts exports them from arena-classes.ts.)
/** The monsters by role; 2026-12-05 the arena contest's three new kinds (each its map's): walker, hookman, cinder. */
export const ARENA_MONSTERS = ["goblin", "ogre", "archer", "walker", "hookman", "cinder"] as const;
export type MonsterKind = (typeof ARENA_MONSTERS)[number];
/**
 * 2026-12-09 (the Necromancer): the kinds a unit added mid-fight can be, never a seat's pick nor a roster's: Borrow
 * Bones' skeleton (its caster's turns drive it: since 12/11 it walks, then claws) and Raise Ally's risen skeleton (a fallen hero's player plays it).
 */
export const ARENA_SUMMONS = ["skeleton", "risen"] as const;
export type SummonKind = (typeof ARENA_SUMMONS)[number];
/** 2026-12-17: BossKind, the one boss a map (boss.ts): never a roster's; it arrives when the last regular falls. */
export type ArenaUnitKind = HeroKind | MonsterKind | SummonKind | BossKind;
export const isHeroKind = (v: unknown): v is HeroKind => typeof v === "string" && (ARENA_HEROES as readonly string[]).includes(v);

export interface UnitStats {
  /** The kind's name in words ("Knight", "Goblin"). */
  name: string;
  /** What it is for, in a few words (the hero cards, the text board). */
  role: string;
  hp: number;
  speed: number;
  defense: number;
  attack: number;
  damage: number;
  /** 1: next to it; more: that many hexes, with sight. */
  reach: number;
  /** Added to its initiative d20. */
  init: number;
  /** The cleric's HEAL: 1d`die` + `plus`, to itself or a hero next to it. */
  heal?: { die: number; plus: number };
  /**
   * The Rogue's Backstab (the owner, 12/6; it replaced v1's flank): extra damage when it attacks a monster from the hex
   * behind it (backHex: the hex opposite the way the monster faces).
   */
  backstab?: number;
  /**
   * 2026-12-09, a kind with no class entry (the summons): its basic attack's name and log id ("Claw", "claw"), and its
   * move's name ("Jump"); a hero's come from its class (HeroClass.attackName, attackAction).
   */
  attackName?: string;
  attackAction?: string;
  moveName?: string;
}

export const UNIT_STATS: Readonly<Record<ArenaUnitKind, UnitStats>> = Object.freeze({
  // The heroes: each class's own numbers (arena-classes.ts HERO_CLASSES).
  ...(Object.fromEntries(ARENA_HEROES.map((k) => [k, HERO_CLASSES[k].stats])) as Record<HeroKind, UnitStats>),
  goblin: { name: "Goblin", role: "fast, weak chaser", hp: 6, speed: 5, defense: 12, attack: 3, damage: 2, reach: 1, init: 2 },
  ogre: { name: "Ogre", role: "slow, hard bruiser", hp: 14, speed: 2, defense: 12, attack: 4, damage: 4, reach: 1, init: -2 },
  archer: { name: "Archer", role: "shoots from 5 hexes away with sight", hp: 6, speed: 3, defense: 11, attack: 3, damage: 2, reach: 5, init: 0 },
  // The arena contest's kinds (2026-12-05), their authors' numbers as entered (not retuned here), each playing by the one
  // monster rule: Ren's Lost Walker (the Cairn Field), Juno's Hookman (the Bellfounder's Floor), Ziggy's Cinder (the
  // Ashen Stacks; her corrected initiative, -1).
  walker: { name: "Lost Walker", role: "no armour, hits hard, never stops walking", hp: 11, speed: 3, defense: 10, attack: 4, damage: 4, reach: 1, init: -1 },
  hookman: { name: "Hookman", role: "a crane hook on a pole: reaches 2 hexes with sight, over a pit's lip", hp: 8, speed: 3, defense: 11, attack: 3, damage: 3, reach: 2, init: 1 },
  cinder: { name: "Cinder", role: "a small fire elemental: slow, hits hard", hp: 10, speed: 2, defense: 12, attack: 4, damage: 3, reach: 1, init: -1 },
  // The Necromancer's summons (2026-12-09; Scout's design, the owner's Raise Ally). Borrow Bones' skeleton speed 5, the
  // Rogue's (0 until the owner's word 12/11, "the same mobility as essentially a rogue"): it walks on each activation.
  // The risen skeleton's HP 6 (the brief's 4): Ren's balance pass, 12/9 (it lasted about one turn at 4).
  // Borrow Bones' skeleton HP 4 (1 in Scout's design): the owner's word after the Necro test game, 12/9 14:50 ("Yah").
  // 2026-12-23 (the owner, BETA Testers: "the necromancer pets are still too weak. They get one-shotted as soon as they're
  // resurrected, almost 100% of the time"): the skeleton 6 and the risen 10, nothing else changed. The balance run
  // (ARENA_SEAT=necromancer, 60 games a cell, same seeds): skeletons dying to the first hit they took 35% -> 3%, getting
  // their second claw 34% -> 57%; the risen's second claw 24% -> 56%; the Necromancer's seat never more than 1 point over
  // the best other class at any size, and solo 43% to the Knight's 66%. How to tell: test/arena-v2.test.ts "a pet survives
  // the first hit". Stale when a monster hits harder than 4, or the skeleton's two activations change.
  // It goes down at 0 HP like any unit (no longer to the first blow), after its two claws, or with its caster.
  skeleton: { name: "Skeleton", role: "raised bones: on its raiser's turns it walks up to 5 hexes to a foe and claws it, then crumbles", hp: 6, speed: 5, defense: 11, attack: 3, damage: 2, reach: 1, init: 0, attackName: "Claw", attackAction: "claw" },
  risen: { name: "Risen Skeleton", role: "a fallen hero's bones, its own player's to play: Jump and Claw only", hp: 10, speed: 3, defense: 11, attack: 3, damage: 2, reach: 1, init: 0, attackName: "Claw", attackAction: "claw", moveName: "Jump" },
  // The bosses (2026-12-17, boss.ts; the crew's designs in Game Boss Design, HP for one hero, unless its rule has
  // a soloHp (the Bellfounder), and BOSS_HP_PER_HERO for each hero more: boss.ts bossHp). A phase's or an effect's change is BossRule.stats, read through statsIn. They act last: init is never rolled.
  cairnking: { name: "The Cairn-King", role: "the boss of the Cairn Field: lanes of falling stone, and a charge the cairns can stop", hp: 14, speed: 3, defense: 13, attack: 5, damage: 4, reach: 1, init: 0, attackName: "Maul", attackAction: "maul" },
  undertow: { name: "The Undertow", role: "the boss of the Flooded Hall: the tide on one shore, and a pull toward the water", hp: 18, speed: 2, defense: 13, attack: 4, damage: 3, reach: 2, init: 0, attackName: "Kelp Lash", attackAction: "lash" },
  conductor: { name: "The Conductor", role: "the boss of the Last Stop: sweeps of the headlamp, marked a turn ahead", hp: 20, speed: 2, defense: 12, attack: 4, damage: 3, reach: 1, init: 0, attackName: "Ticket Punch", attackAction: "punch" },
  bellfounder: { name: "The Bellfounder", role: "the boss of the Bellfounder's Floor: two notes, the rim and the hall", hp: 20, speed: 2, defense: 13, attack: 5, damage: 4, reach: 1, init: 0, attackName: "Hammer", attackAction: "hammer" },
  corvin: { name: "Corvin the Arsonist", role: "the boss of the Ashen Stacks: fire down the aisles, ash after it", hp: 18, speed: 3, defense: 12, attack: 5, damage: 4, reach: 1, init: 0, attackName: "Torch", attackAction: "torch" },
});

/** Arena v2 (2026-12-06, the owner: "I need to expand it to five players"): 5 heroes, so up to 9 monsters. */
export const ARENA_LIMITS = Object.freeze({ heroesMin: 1, heroesMax: 5, monstersMax: 9, roundLimit: 20, logMax: 40 });
