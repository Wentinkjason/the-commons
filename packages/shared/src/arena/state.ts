// What: the arena's state (moved verbatim from arena.ts in the 2026-12-07 split): its statuses, a unit and its facing,
// an effect, the state itself, the draw, and the small readers every other part uses (statsOf, unitHex, isActive,
// mapOf, currentUnit). The log entries' shape is in events.ts; startArena is in turns.ts.
import type { SeatMember } from "../play.js";
import type { HeroKind } from "../arena-classes.js";
import { HEX_DIRECTIONS, hexLine, sameHex, type Hex } from "./hex.js";
import { ARENA_MAPS, type ArenaMap, type ArenaMapKey } from "./maps.js";
import { UNIT_STATS, type ArenaUnitKind, type UnitStats } from "./units.js";
import type { ArenaLogEntry } from "./events.js";
import type { ArenaBoss } from "./boss.js";
import { ARENA_EFFECTS } from "../arena-classes.js";
import { BOSS_RULES } from "./bosses/index.js";

// ---------------------------------------------------------------- the state

export const ARENA_STATUSES = ["playing", "won", "lost", "ended"] as const;
export type ArenaStatus = (typeof ARENA_STATUSES)[number];
/** Why it ended: every monster down, every hero down or gone, round 20 over, or ended by hand. */
export type ArenaReason = "cleared" | "fallen" | "time" | "ended";
export type ArenaSide = "hero" | "monster";

export interface ArenaUnit {
  kind: ArenaUnitKind;
  side: ArenaSide;
  /** Heroes: the character's name (member text). Monsters: "Goblin 1", "Ogre" (ours). */
  name: string;
  /** Heroes: whose hero it is. */
  member?: SeatMember;
  q: number;
  r: number;
  hp: number;
  /**
   * 2026-12-11 (the party scaling, maps.ts PARTY_SCALING): a monster's max HP when it isn't its kind's (a party of 2 or
   * more scales it up). Absent: the kind's own (UNIT_STATS), as on every unit before. Read it through statsOf / maxHpOf.
   */
  maxHp?: number;
  /** HP 0: off the board. */
  down?: true;
  /** A hero whose player left the seat or the room: out of this arena. */
  out?: true;
  /** The tally for the summary: damage dealt, units felled, HP healed. */
  dealt: number;
  felled: number;
  healed: number;
  /**
   * Arena v2 (2026-12-06), every field optional and additive (absent on older arenas and on units that never used one):
   * `cooldowns`, an ability's key to the hero's own turns left before it is ready again (0 or absent: ready); `used`, an
   * ability's key to the uses spent this arena; `effects`, what is on this unit now (Raise Shield, Vanish, Pinned,
   * Chilled, Mark, Elixir: arena-classes.ts ARENA_EFFECTS), each with the unit number that gave it.
   */
  cooldowns?: Record<string, number>;
  used?: Record<string, number>;
  effects?: ArenaEffect[];
  /**
   * Arena v2 (the owner's Backstab, 12/6): the way the unit faces, an index into HEX_DIRECTIONS (0 east, 1 west, 2
   * north-west, 3 north-east, 4 south-west, 5 south-east). A unit faces the way it last stepped (the last step of its
   * walk) or, when it attacks, toward its target; a shove, a swap or a blink keeps it. Monsters start facing west (the
   * heroes' side on every map); a hero gets one once it moves or strikes. backHex(unit) is the hex behind it.
   */
  facing?: number;
  /**
   * 2026-12-09 (the Necromancer, ticket d-20261209-084536): a unit added mid-fight (summon in turns.ts), never one
   * startArena made. It is on its caster's side, so it passes and blocks as that side does and monsters target it as any
   * unit; it is never a survivor (the match ends when the last REAL hero is down), never a heal target, and never in the
   * end-of-game tally. Absent on every unit before.
   */
  summon?: ArenaSummon;
  /**
   * 2026-12-10 (the Warden's Resurrection, card #12): a fallen hero brought back as itself, by this unit number. A body
   * comes back once: a hero resurrected before is never raised as a skeleton nor resurrected again, and a hero a
   * Necromancer raised is never resurrected (arena-classes.ts raisedBefore). Absent on every unit before.
   */
  resurrected?: number;
  /**
   * Resurrected this round: standing (monsters target it, it blocks its hex), but its turns come back from the next
   * round (nextTurn skips it, and clears this when the round turns).
   */
  waking?: true;
  /**
   * 2026-12-10 (the owner: "At the very least you should be able to choose a party of NPCs to play with you"): a hero the
   * SERVER plays with its class's bot (npc.ts driveNpcs), never a person or an agent: no `member`, no seat, no key, no
   * notice. Labelled NPC wherever a unit is named (words.ts unitWords, the text board, the web). A risen skeleton raised
   * from an NPC is one too (turns.ts summon). Absent on every unit before.
   */
  npc?: true;
  /** 2026-12-17 (arena bosses): the last round burning ground hurt this unit (once a round). */
  burned?: number;
}

/**
 * Who raised a summoned unit, from what, and who drives it (the one hook for a unit added mid-fight):
 * - `control: "caster"`: no slot in the order; the engine acts it (activate) when its caster's rule says, and at the end
 *   of each of its caster's turns while `acts` is left (the turn it was raised on doesn't count: `fresh`); at 0 it crumbles.
 * - `control: "player"`: it takes the slot of the unit it was raised from (`of`), and its `member` plays it as a hero.
 *   Raised while that slot is still ahead this round, it moves up to right after its caster for this round only
 *   (`home`: its slot, put back when the round turns), so it acts at once and never twice in a round.
 */
export interface ArenaSummon {
  /** The unit that raised it. */
  by: number;
  /** The ability that raised it (its key). */
  ability: string;
  /** The fallen unit it was raised from (on whose hex it rose). */
  of: number;
  control: "caster" | "player";
  /** `caster` control: activations left at the end of its caster's turns. */
  acts?: number;
  /** Raised during its caster's current turn: that turn's end doesn't count. */
  fresh?: true;
  /** It crumbles when its caster goes down or leaves. */
  withCaster?: true;
  /** `player` control, moved up this round: its own slot in the order, put back when the round turns. */
  home?: number;
}

/** The direction words for `facing` (HEX_DIRECTIONS' order). */
export const FACING_WORDS = Object.freeze(["east", "west", "north-west", "north-east", "south-west", "south-east"]);
/** The hex directly behind a unit (opposite its facing), or undefined while it faces no way. */
export function backHex(u: Pick<ArenaUnit, "q" | "r" | "facing">): Hex | undefined {
  if (u.facing === undefined) return undefined;
  const d = HEX_DIRECTIONS[u.facing];
  return { q: u.q - d.q, r: u.r - d.r };
}
/** The facing (HEX_DIRECTIONS index) of the first step on the line from `a` toward `b`; undefined when they are one hex. */
export function facingToward(a: Hex, b: Hex): number | undefined {
  if (sameHex(a, b)) return undefined;
  const step = hexLine(a, b)[1];
  const i = HEX_DIRECTIONS.findIndex((d) => d.q === step.q - a.q && d.r === step.r - a.r);
  return i < 0 ? undefined : i;
}

/** An effect on a unit (arena v2): its kind (ARENA_EFFECTS) and who gave it (a unit number). */
export interface ArenaEffect {
  kind: string;
  by: number;
  /** An effect that lasts its holder's turns (Raise Shield, Vanish): how many of the holder's next turns are left. */
  turns?: number;
  /** Card #24: put on its holder during the holder's own turn, which doesn't count (gone once that turn ends). */
  fresh?: true;
  /** 2026-12-10, an effect that absorbs damage (the Warden's Bubble): the damage it can still take; gone at 0. */
  pool?: number;
}

export interface ArenaState {
  v: 1;
  map: ArenaMapKey;
  status: ArenaStatus;
  reason?: ArenaReason;
  round: number;
  /** Unit numbers in initiative order: the order of every round. */
  order: number[];
  /** Where in `order` the turn is. */
  at: number;
  /** The unit whose turn it is has moved. */
  moved: boolean;
  /** Turn changes so far (the API adds them to the table's turn number). */
  turns: number;
  /** Arena v2: the unit whose turn it is has used its bonus action. */
  bonus?: boolean;
  /** Arena v2: one more move granted this turn (Dash: a walk at its speed; Blink: a jump within `reach`, in sight). */
  extraMove?: { how: string; reach?: number };
  units: ArenaUnit[];
  /** 2026-12-17: the map's boss (boss.ts). Absent: an arena started without one, and every arena from before. */
  boss?: ArenaBoss;
  /** 2026-12-17: the last round, when it isn't ARENA_LIMITS.roundLimit (a boss's arrival adds BOSS_CLOCK). */
  roundLimit?: number;
  /** The initiative roll, by unit number: each d20 and each bonus. */
  init: { faces: number[]; mods: number[] };
  /** The last ARENA_LIMITS.logMax entries, oldest first. */
  log: ArenaLogEntry[];
  /** The next log entry's number. */
  seq: number;
}

/** A whole number from 0 to n - 1. */
export type Draw = (n: number) => number;

/** A hero for startArena: a seat's (with its member), or (2026-12-10) an NPC the server plays (`npc`, no member). */
export interface ArenaHeroInput { kind: HeroKind; name: string; member?: SeatMember; npc?: boolean }

export const cloneArena = (s: ArenaState): ArenaState => JSON.parse(JSON.stringify(s)) as ArenaState;
/** A unit's numbers: its kind's, with its own max HP when the party scaling gave it one (2026-12-11, `maxHp`). */
export const statsOf = (u: Pick<ArenaUnit, "kind"> & { maxHp?: number }): UnitStats =>
  u.maxHp === undefined ? UNIT_STATS[u.kind] : { ...UNIT_STATS[u.kind], hp: u.maxHp };
/**
 * 2026-12-17 (the bosses): a unit's numbers as they stand in this arena now: statsOf, with what a boss's phase
 * (BossRule.stats) and the effects on it (EffectDef.defense) change. Read it, not statsOf, wherever a fight's number is
 * used. For every unit without such a change it is statsOf's own answer.
 */
export function statsIn(s: ArenaState, unit: number): UnitStats {
  const u = s.units[unit];
  let st = statsOf(u);
  if (s.boss && s.boss.unit === unit) st = { ...st, ...BOSS_RULES[s.boss.kind].stats?.(s, s.boss) };
  for (const e of u.effects ?? []) {
    const d = ARENA_EFFECTS[e.kind]?.defense;
    if (d) st = { ...st, defense: st.defense + d };
  }
  return st;
}
/** A unit's max HP (the health bars): its own `maxHp`, else its kind's; undefined for a kind nobody knows. */
export const maxHpOf = (u: Pick<ArenaUnit, "kind"> & { maxHp?: number }): number | undefined =>
  u.maxHp ?? (UNIT_STATS as Record<string, UnitStats | undefined>)[u.kind]?.hp;
export const unitHex = (u: Pick<ArenaUnit, "q" | "r">): Hex => ({ q: u.q, r: u.r });
/** On the board and playing: not down, not out. */
export const isActive = (u: ArenaUnit): boolean => !u.down && !u.out;
/** A real hero still standing (2026-12-09): active, on the heroes' side, and not a summoned unit. Keeps the match alive. */
export const isSurvivor = (u: ArenaUnit): boolean => u.side === "hero" && !u.summon && isActive(u);
export const mapOf = (s: Pick<ArenaState, "map">): ArenaMap => ARENA_MAPS[s.map];
/** 2026-12-10: a hero the server plays (an NPC; npc.ts driveNpcs). */
export const isNpc = (u: Pick<ArenaUnit, "side" | "npc"> | undefined): boolean => !!u && u.side === "hero" && !!u.npc;
/**
 * An NPC's name wherever a unit is named (the lines, the text board, the web): "NPC Knight", "NPC Knight 2"; a fallen
 * NPC's risen skeleton "NPC Knight's skeleton". The name is the site's (the class's), never member text.
 */
export const npcLabel = (u: Pick<ArenaUnit, "name" | "summon">): string => `NPC ${u.name}${u.summon ? "'s skeleton" : ""}`;
/** The unit whose turn it is (while playing). */
export const currentUnit = (s: ArenaState): number | undefined => (s.status === "playing" ? s.order[s.at] : undefined);
