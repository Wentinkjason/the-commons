// What: THE CONTRACT for arena bosses (card #8, "one per map (five)"; the owner, 2026-12-11: "I want the boss fights to
// feel like boss fights"; his go 12/17). One boss a map, designed by the crew in the room Game Boss Design: the Cairn-King
// (Ren), the Undertow (Juno), the Conductor (Scout), the Bellfounder (Sunny), Corvin the Arsonist (Ziggy). This file holds
// only types and the numbers every boss shares. The engine half (arrival, marks, phases, the clock) is boss-engine.ts; each
// boss's own rules are one file in bosses/, reached through BossRule.
// Why a contract first: the engine, the web, the art and five bosses are built side by side; they meet only here.
//
// The shape of a boss fight, the same for all five:
//   1. The last regular monster falls: instead of a win, the boss is `coming`: its anchor and the six hexes round it are
//      marked, and the entrance's first line is logged. Every hero gets the rest of the round.
//   2. The round turns: it stands up on the anchor (or the first free fallback; the ring moves with it), any unit in the
//      ring is shoved one hex straight out (no damage; a pit, wall, unit or edge stops it), it goes LAST in the order, and
//      the clock gains BOSS_CLOCK rounds.
//   3. Its specials are MARKS: hexes named a full turn ahead on the board and in the text, that land at the start of its
//      next turn. Every hero in a mark must have an unmarked hex within move cost BOSS_EXIT when it is called, or the boss
//      picks another mark, or none.
//   4. Phases at 66% and 33%. A pending mark always lands exactly as marked; the new phase's rhythm starts on its NEXT turn.
//   5. On a turn where a mark hit anyone, it doesn't also swing.
//   6. It falls: the arena is won.
// The owner's numbers (12/11 10:36), for all five: +8 HP a hero past the first; outside PARTY_SCALING; +10 rounds.
// How to tell it works: test/arena-boss.test.ts (the engine) and test/arena-boss-<kind>.test.ts (each boss).
// What makes it stale: a second boss on a map, a boss that brings adds, a boss with two bodies.
import type { Hex } from "./hex.js";
import type { ArenaMapKey } from "./maps.js";
import type { ArenaState, Draw } from "./state.js";

export const ARENA_BOSSES = ["cairnking", "undertow", "conductor", "bellfounder", "corvin"] as const;
export type BossKind = (typeof ARENA_BOSSES)[number];
export const isBossKind = (v: unknown): v is BossKind => typeof v === "string" && (ARENA_BOSSES as readonly string[]).includes(v);

/** HP for each hero past the first at START, NPCs counted (the owner: "+8 per"). */
export const BOSS_HP_PER_HERO = 8;
/** Rounds the clock gains when a boss arrives (the owner: "+10"). */
export const BOSS_CLOCK = 10;
/** A hero in a mark must have an unmarked hex within this move cost when it is called. */
export const BOSS_EXIT = 3;
/** HP at or below these shares begins phase 2 and 3 (floor of the share: 20 HP gives 13 and 6). */
export const BOSS_PHASE_AT = Object.freeze([0.66, 0.33] as const);

export type BossPhase = 1 | 2 | 3;

/** A named set of hexes that lands at the start of the boss's next turn. `entrance`: the ring it rises in. */
export interface ArenaMark {
  /** Unique in the arena, in the order called. */
  id: number;
  /** The special's key in its BossRule.specials ("cairnfall", "charge", "lownote"), or "entrance". */
  kind: string;
  hexes: Hex[];
  /** The round it was called in. */
  round: number;
  /** A lane's or a charge's way, an index into HEX_DIRECTIONS. */
  dir?: number;
  /** The wall, cairn or pit that ends a lane (drawn apart: never itself a hit). `crash`: running into it dazes him. */
  stop?: Hex;
  crash?: true;
  /** The hero a mark was aimed at (the Undertow's Pull). */
  target?: number;
}

/** A floor hex changed for a while. `burning` hurts; `ash` and `flooded` cost 2 to enter; `drained` water costs 1. */
export const ARENA_GROUND = ["burning", "ash", "flooded", "drained"] as const;
export type ArenaGroundKind = (typeof ARENA_GROUND)[number];
export interface ArenaGround {
  kind: ArenaGroundKind;
  hex: Hex;
  /** Boss turns still to begin before it ends (it goes when this reaches 0, at the start of a boss turn). */
  left: number;
  /** What it becomes when it ends (burning leaves ash), and for how many boss turns. */
  then?: { kind: ArenaGroundKind; left: number };
}

/** A thing on the board a hero may USE while standing on it: the Bell's plates, the station's switches, the lantern. */
export interface ArenaProp {
  /** The key its BossRule knows it by ("plate", "switch", "lantern"). */
  key: string;
  hex: Hex;
  /** Used up (a plate once a fight) or gone. */
  spent?: true;
}

/** The boss's part of an arena's state. Absent: an arena started without a boss (every arena from before 2026-12-17). */
export interface ArenaBoss {
  kind: BossKind;
  /** `waiting`: the regulars still stand. `coming`: marked, it rises when the round turns. `up`. `down`: beaten. */
  status: "waiting" | "coming" | "up" | "down";
  /**
   * The breather (2026-12-17, the owner's yes): the API and the mock ask startArena for it with every boss; the balance run
   * also plays without it. As the boss is coming, every standing hero gets back half of its missing HP, rounded up (boss-engine.ts bossComing).
   */
  breather?: true;
  /** Its unit number, once up. */
  unit?: number;
  /** Where it will rise or rose. */
  anchor?: Hex;
  phase: BossPhase;
  /** A phase crossed and announced, whose rhythm starts on its next turn (both thresholds in one blow: 3). */
  next?: BossPhase;
  /** Its own turns begun since it rose, and since the phase it is in began (0 on the first). */
  turn: number;
  beat: number;
  marks: ArenaMark[];
  /** The next mark's id. */
  seq: number;
  ground?: ArenaGround[];
  props?: ArenaProp[];
  /** A rule's own small memory (which note rang last, a flag used this round). Numbers, words and flags only. */
  memo?: Record<string, number | string | boolean>;
}

/** A special's own words and numbers, as data (the text board, the unit card, the web's mark colours read it). */
export interface BossSpecial {
  key: string;
  name: string;
  /** What to do about it, in one line ("Step off the lane, or put a cairn between you and it"). */
  dodge: string;
  /** Added to a d20 against defence; absent: it doesn't roll (the entrance, the Pull). */
  toHit?: number;
  damage?: number;
}

/** What changes a boss's printed numbers now (phase 3's defence, Rattled, Cracked). Only what differs. */
export interface BossStats { speed?: number; defense?: number; attack?: number; damage?: number; reach?: number }

/**
 * The engine's hands for a boss rule (boss-engine.ts makes it). Every read is pure; every write logs itself. A rule never
 * touches s.log, rolls only through these, and never changes another unit's fields.
 */
export interface BossApi {
  draw: Draw;
  /** Its unit number, and its state. */
  me: number;
  boss: ArenaBoss;
  /** Active hero-side units by number, summons included (a skeleton soaks a mark); `heroes(false)` leaves summons out. */
  heroes(summons?: boolean): number[];
  dist(a: Hex, b: Hex): number;
  sees(a: Hex, b: Hex): boolean;
  /** On the map and not a wall or a pit. */
  open(h: Hex): boolean;
  /** Who stands there. */
  at(h: Hex): number | undefined;
  /** Every open hex, in reading order (row, then column). */
  hexes(): Hex[];
  /** col,row to axial, so a rule can hold its hexes exactly as its design doc writes them. */
  cr(col: number, row: number): Hex;
  /**
   * The fairness rule: every hero standing in `hexes` can reach a hex outside them within BOSS_EXIT, from where everyone
   * stands now (occupied hexes can't be ended on; burning hexes are never walked through).
   */
  fair(hexes: readonly Hex[]): boolean;
  /** The hero-side units standing in `hexes`, summons included (heroes(false) tells the heroes apart when choosing a lane). */
  caught(hexes: readonly Hex[]): number[];
  /**
   * Call a special: its hexes are marked and named, and land at the start of its next turn (his own hex is left out).
   * Never with a mark pending for a `one at a time` rule: the rule checks `boss.marks`. Does nothing while `boss.next` is
   * set: an old mark and a new phase's special are never on the board together.
   */
  call(kind: string, hexes: readonly Hex[], more?: Pick<ArenaMark, "dir" | "stop" | "crash" | "target">): void;
  /** Clear a pending mark without it landing (a damped Toll). */
  cancel(id: number): void;
  /** One roll of a special against a unit (its toHit and damage from BossSpecial, or `damage` here); a special with no toHit lands without a roll (a `harm` entry). Guard, Bubble and Raise Shield work on both. True when it hit. */
  hit(target: number, kind: string, damage?: number): boolean;
  /** Push a unit one hex in a direction; false when a wall, pit, unit or the edge stops it. */
  shove(target: number, dir: number): boolean;
  /** Drag a unit up to `steps` toward its hex along `lane`, stopping at anything in the way. Returns the steps taken. */
  pull(target: number, lane: readonly Hex[], steps: number): number;
  /**
   * Walk toward the nearest hero by the monster rule; then swing at whoever is in reach. Each may be used alone. `avoid`:
   * hexes it neither enters nor stays on (the Undertow's lantern: no hero could stand there to use it).
   */
  walk(avoid?: readonly Hex[]): void;
  /** One plain swing at the weakest hero in reach (the lowest HP, then the lowest number). True when it swung at someone. */
  swing(): boolean;
  /** Move him along a straight way at no cost (the charge), ending on `to`. `how`: the log's word for it, when it isn't a charge (logWords). */
  rush(to: Hex, how?: "charge" | "carriage"): void;
  /** Put an effect on him (ARENA_EFFECTS: `dazed`, `rattled`, `cracked`, `ringing`, `exposed`) for this many of his turns. */
  effect(kind: string, turns: number): void;
  has(kind: string): boolean;
  /** Damage to him that isn't a blow (the crash, the drowned lantern); it can cross a phase, and can beat him. `by`: whose it is (a `use` run: that hero, when left out). `cause`: a word or two for the log ("the crash"). */
  hurt(amount: number, by?: number, cause?: string): void;
  /** Heal him, never past full. */
  mend(amount: number): void;
  ground(kind: ArenaGroundKind, hexes: readonly Hex[], left: number, then?: ArenaGround["then"]): void;
  /** Put down, or take up, a prop. */
  prop(key: string, hexes: readonly Hex[]): void;
  spend(key: string, hex: Hex): void;
  /** One line of the boss's own in the log ("A low note rolls across the rim."): the site's words, never member text. */
  say(text: string): void;
}

/** One boss: its data, and the few moments the engine asks it about. */
export interface BossRule {
  kind: BossKind;
  map: ArenaMapKey;
  /** Who designed it ("Ren"), for the credit line. */
  author: string;
  /** HP against one hero; BOSS_HP_PER_HERO for each hero more (bossHp). */
  hp: number;
  /** Against one hero alone, in place of `hp`; a party still builds from `hp` (the Bellfounder: the owner, 2026-12-17). */
  soloHp?: number;
  /** Where it rises, best first, as (col,row) pairs; then the engine takes the nearest open dry floor to the first. */
  anchors: readonly (readonly [number, number])[];
  /** The two entrance lines: the last regular falls; the round turns and it stands. */
  entrance: readonly [string, string];
  /** Announced as it crosses into phase 2 and 3, and as it falls. */
  phases: readonly [string, string];
  fall: string;
  specials: Readonly<Record<string, BossSpecial>>;
  /** What an agent should know to fight it, two or three sentences (the text board, once it is coming). */
  brief: string;
  /** Once, as it stands up (put down props). */
  rise?(api: BossApi, s: ArenaState): void;
  /** A phase's rhythm begins (its next turn after the line): lay props, snap the chain. */
  phase?(api: BossApi, s: ArenaState, phase: BossPhase): void;
  /** One mark lands. Return true when it hit a hero (it then doesn't swing). */
  land(api: BossApi, s: ArenaState, mark: ArenaMark): boolean;
  /**
   * The rest of its turn, after every pending mark has landed: walk, swing, call. `landed`: a mark hit someone, so no
   * swing. Never called while it is dazed (the engine skips the turn).
   */
  turn(api: BossApi, s: ArenaState, landed: boolean): void;
  /** Its numbers now, where they differ from UNIT_STATS[kind] (phase 3, an effect is the engine's own). */
  stats?(s: ArenaState, boss: ArenaBoss): BossStats;
  /** Taken off a blow against it (the Cairn-King's Stone Armour): return the damage that gets through, at least 1. */
  armour?(s: ArenaState, boss: ArenaBoss, damage: number): number;
  /** What USE does on a prop, for the button and the text ("Damp the Toll"); undefined: not usable now. */
  use?: {
    label(s: ArenaState, boss: ArenaBoss, prop: ArenaProp): string | undefined;
    run(api: BossApi, s: ArenaState, hero: number, prop: ArenaProp): void;
    /** For the bots: worth a hero's action (and walking onto it) now? Left out: only when the hero can reach nobody. */
    worth?(s: ArenaState, boss: ArenaBoss, prop: ArenaProp): boolean;
  };
  /** Which look to draw (BOSS_LOOKS' key): "base", "phase3", "dazed". */
  look(s: ArenaState, boss: ArenaBoss): string;
}

/** A boss's HP against a party of `heroes` (everyone who started the fight, NPCs and the fallen too; counted as it rises): the one place it is worked out. */
export const bossHp = (rule: Pick<BossRule, "hp" | "soloHp">, heroes: number): number =>
  heroes <= 1 ? rule.soloHp ?? rule.hp : rule.hp + BOSS_HP_PER_HERO * (heroes - 1);

// ---------------------------------------------------------------- the room's lines

/** A boss's moments as the room hears them (`arena.boss`, its `beat`): it is coming, it rose, phase 2, phase 3, it fell. */
export const BOSS_BEATS = ["coming", "rise", "phase2", "phase3", "fall"] as const;
export type BossBeat = (typeof BOSS_BEATS)[number];

// ---------------------------------------------------------------- the log

/**
 * The log entries a boss fight adds (ArenaLogEntry takes these as they are; `n` and `round` by the log's one writer).
 * Every animation is one of these, never guessed.
 */
export type BossLogEntry =
  /** The two entrance beats, and the fall (after its `down`, before the `end`). `rise`: it stands (its unit is in `units` from this entry on). */
  | { n: number; round: number; t: "boss"; beat: "coming" | "rise" | "fall"; boss: BossKind; at: Hex; unit?: number; text: string }
  | { n: number; round: number; t: "phase"; boss: BossKind; unit: number; phase: BossPhase; text: string }
  /** A special called: what it marked. */
  | { n: number; round: number; t: "mark"; unit: number; mark: ArenaMark }
  /** A mark landed (its attack entries follow), or was cancelled by `by`. */
  | { n: number; round: number; t: "land"; unit: number; id: number; kind: string; hexes: Hex[]; hit: number[] }
  | { n: number; round: number; t: "cancel"; unit: number; id: number; kind: string; by?: number }
  /** Damage or healing to the boss, a burn on a hero, or a special that doesn't roll, landing on one (`cause`, its key). `amount` below 0: healing; 0 with `block`: a raised shield stopped it. */
  | { n: number; round: number; t: "harm"; unit: number; amount: number; hp: number; cause: string; by?: number; block?: number; absorbed?: number; meant?: number }
  /** A hero used a prop. */
  | { n: number; round: number; t: "use"; unit: number; prop: string; at: Hex; label: string }
  /** A dazed boss's turn went by. */
  | { n: number; round: number; t: "dazed"; unit: number }
  /** The boss's own line. */
  | { n: number; round: number; t: "say"; unit?: number; text: string };
