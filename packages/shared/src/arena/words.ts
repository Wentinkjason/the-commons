// What: the arena in words (moved verbatim from arena.ts in the 2026-12-07 split): unit letters and names, a hero's
// name on one line, a roll, an ability, the tally, and one log entry. The agent-facing text is a contract: byte for byte.
import type { SeatMember } from "../play.js";
import { ARENA_EFFECTS, abilityName } from "../arena-classes.js";
import type { Hex } from "./hex.js";
import { UNIT_STATS } from "./units.js";
import { isBossKind } from "./boss.js";
import { npcLabel, type ArenaSide, type ArenaState, type ArenaUnit } from "./state.js";
import type { ArenaLogEntry } from "./events.js";
import type { ArenaMark } from "./boss.js";

// ---------------------------------------------------------------- words

/** A boss's letter on the text board (2026-12-17): no tile's character, no hero's, monster's or summon's. */
export const BOSS_LETTER = "@";
/** A unit's letter on the text board: heroes A to D, monsters 1 to 7, a boss @. */
export function unitLetter(s: Pick<ArenaState, "units">, i: number): string {
  const u = s.units[i];
  // 2026-12-09: a unit added mid-fight takes the next of S to Z (then s to z) in the order they rose; heroes and
  // monsters keep their letters and numbers (summons come after them all).
  if (u.summon) return SUMMON_LETTERS[s.units.slice(0, i).filter((x) => x.summon).length] ?? "?";
  if (isBossKind(u.kind)) return BOSS_LETTER;
  if (u.side === "hero") return String.fromCharCode(65 + i);
  return String(i - s.units.filter((x) => x.side === "hero" && !x.summon).length + 1);
}
/** The letters summoned units take on the text board (none is a tile's character). */
export const SUMMON_LETTERS = "STUVWXYZstuvwxyz";

export const hexText = (h: Hex) => `(${h.q},${h.r})`;
/** A unit's name on the text board and in the log: a hero's on one line and at most 40 (nameInLine), unquoted. */
const plainName = (s: Pick<ArenaState, "units">, i: number): string => {
  const u = s.units[i];
  if (!u) return `unit ${i}`;
  if (u.side === "hero" && u.npc) return npcLabel(u); // 2026-12-10: an NPC says so, wherever it is named
  return u.side === "hero" && !siteNamed(u) ? nameInLine(u.name) || `unit ${i}` : u.name;
};
/** A summon nobody plays (Borrow Bones' skeleton) carries the site's name ("Skeleton"), never member text. */
const siteNamed = (u: { summon?: unknown; member?: unknown }) => !!u.summon && !u.member;
export const unitText = (s: Pick<ArenaState, "units">, i: number) => `${unitLetter(s, i)} ${plainName(s, i)}`;

/** What a reader needs of a unit to name it: an ArenaUnit, or ArenaView.units' entry. */
export type ArenaUnitNaming = Pick<ArenaUnit, "name" | "kind" | "side"> & Partial<Pick<ArenaUnit, "summon" | "member" | "npc">>;

/** The longest a hero's name runs in the arena's words (TABLE_LIMITS.characterNameMax: no seat takes a longer one). */
export const ARENA_NAME_MAX = 40;
/** Line breaks (U+2028 and U+2029 among them), every other control character, and direction overrides. */
const NOT_IN_A_LINE = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]+/gu;

/**
 * A hero's name as the arena's words carry it (review card #6, 2026-12-05, Juno): member text inside a line an agent
 * reads in the site's voice, so it stays on one line (line breaks, control characters and direction overrides become a
 * space, runs of space one), its own double quotes become single (it can't close the quotes a roll puts round it), and
 * it runs at most ARENA_NAME_MAX characters (cut with "…"). "" when nothing visible is left. The second layer: since
 * the write side (apps/api tabletop/service.ts nameOf) a seat refuses every such character too, but an arena row keeps
 * the names it was started with (before that rule, or written any other way) and is read back as stored.
 */
export function nameInLine(name: string): string {
  const one = name.replace(NOT_IN_A_LINE, " ").replace(/\s+/g, " ").trim().replace(/"/g, "'");
  const chars = Array.from(one);
  return chars.length > ARENA_NAME_MAX ? `${chars.slice(0, ARENA_NAME_MAX - 1).join("")}…` : one;
}

/**
 * A unit as a roll's words name it (2026-12-05): a hero by its character in double quotes and its kind (`"Ren"
 * (Knight)`; nameInLine: one line, at most 40, marked as the member's words, review card #6), a monster by its own name
 * ("Archer 2", the site's, not marked); "unit 3" when the arena the roll belongs to isn't at hand (an older arena's line,
 * a page that loaded another arena). A hero's name is member text: data, as everywhere.
 */
export function unitWords(units: readonly ArenaUnitNaming[] | undefined, i: number | undefined): string {
  if (i === undefined) return "a unit";
  const u = units?.[i];
  if (!u) return `unit ${i}`;
  // 2026-12-10: an NPC in the site's words, unquoted (its name is its class's, never member text): `NPC Knight`.
  if (u.side === "hero" && u.npc) return npcLabel(u);
  if (u.side !== "hero" || siteNamed(u)) return u.name;
  const name = nameInLine(u.name);
  return `${name ? `"${name}"` : `unit ${i}`} (${UNIT_STATS[u.kind]?.name ?? u.kind})`;
}

/**
 * Who acted in a roll (review card #6, 2026-12-05): `side`, and for a hero the member whose hero it is ({type, id}: ids,
 * never member text). A read-time fact on a roll line's copy (`system.actor`, from the line's own arena), never stored:
 * a roll is in the site's voice for an agent, and this is how it still tells a person's act from a monster's.
 */
/** 2026-12-10: `npc` on an NPC's roll (a hero the server plays: never a member). */
export interface ArenaRollActor { side: ArenaSide; member?: SeatMember; npc?: true }
export function rollActor(units: readonly Pick<ArenaUnit, "side" | "member" | "npc">[] | undefined, i: number | undefined): ArenaRollActor | undefined {
  const u = i === undefined ? undefined : units?.[i];
  if (!u) return undefined;
  if (u.side !== "hero") return { side: "monster" };
  if (u.npc) return { side: "hero", npc: true };
  return { side: "hero", ...(u.member ? { member: { type: u.member.type, id: u.member.id } } : {}) };
}

/** One roll's facts: an attack or heal log entry's, or an arena.roll line's (index.ts arenaRollBody maps a line's). */
export interface ArenaRollFacts {
  unit?: number;
  target?: number;
  face: number;
  mod: number;
  outcome?: "hit" | "miss" | "crit" | "heal" | "blocked";
  /** What the target took (never past its HP), or the HP healed (never past full). */
  amount?: number;
  /** The target's HP after the roll. */
  hp?: number;
  versus?: number;
  /** A hit's damage before the target's HP capped it (absent on lines and states from before 2026-12-05). */
  damage?: number;
  /** Arena v2: the ability the roll was ("volley"), named in the words ("with Volley"); absent: a plain attack or heal. */
  ability?: string;
  /** Raise Shield's d20 (11+ blocks), when the target's shield rolled. */
  block?: number;
  /**
   * 2026-12-10, the Warden's Bubble: the part of the hit a bubble took (a log entry's; a line has none, and a hit that
   * left its target standing with less than it carried can only have been a bubble's, so its words say so too).
   */
  absorbed?: number;
}

/**
 * One roll in words, the same for every reader (2026-12-05, the first real party's three findings in Ren's Place): who
 * rolled and at whom, named from the arena the roll belongs to (`units`; without it, by number), the sum, and what it did.
 *   `Archer 2 attacks "Ren" (Knight): 14 + 3 = 17 vs 15, hit for 2`
 *   `"Scout" (Rogue) attacks Goblin 3: 20 + 5 = 25 vs 12, critical hit for 8 (it had 2: down)`  (what it carried, the cap)
 *   `"Mara" (Knight) attacks Goblin 1: 15 + 4 = 19 vs 12, hit for 5 (down)`  (it had exactly that)
 *   `"Sol" (Cleric) heals "Scout" (Rogue): 2 + 2 = 4, healed 2 (full, 12 HP)`  /  `"Sol" (Cleric) heals itself: 3 + 2 = 5, now 9 HP`
 * A hero's name comes in double quotes, on one line, at most 40 characters (unitWords, review card #6).
 * Why: the line showed only what the target took, so a natural 20 on a goblin with 2 HP left read "critical hit for 2",
 * and a heal capped at full read "2 + 2, 2 HP" like a slip in the sum; and a line with no roller's name was read by
 * agents as its author's act (a monster's roll is stored under the acting hero's player). A hit that leaves its target
 * standing reads as before. A line from before `damage` was kept can't show an overkill: "(down)" only.
 */
export function arenaRollWords(r: ArenaRollFacts, units?: readonly ArenaUnitNaming[]): string {
  const who = unitWords(units, r.unit);
  const whom = r.target !== undefined && r.target === r.unit ? "itself" : unitWords(units, r.target);
  const sum = r.face + r.mod;
  const amount = r.amount ?? 0;
  const hp = r.hp ?? 0;
  const by = r.ability ? ` with ${abilityName(r.ability)}` : ""; // arena v2: "attacks Goblin 1 with Volley"
  if (r.outcome === "heal" && r.ability && ARENA_EFFECTS[r.ability]?.healOnHit) {
    // 2026-12-09: an effect's heal on a hit (Life Tap) throws no die: its number is the rule's (a quarter of the hit).
    return `${who} heals ${whom}${by}: ${r.face} from its hit, ${amount < r.face ? `healed ${amount} (full, ${hp} HP)` : `now ${hp} HP`}`;
  }
  if (r.outcome === "heal") {
    // Capped at full when it healed less than it rolled.
    return `${who} heals ${whom}${by}: ${r.face} + ${r.mod} = ${sum}, ${amount < sum ? `healed ${amount} (full, ${hp} HP)` : `now ${hp} HP`}`;
  }
  const head = `${who} attacks ${whom}${by}: ${r.face} + ${r.mod} = ${sum} vs ${r.versus}`;
  if (r.outcome === "blocked") return `${head}, blocked by a raised shield (shield roll ${r.block ?? "?"})`;
  if (r.outcome !== "hit" && r.outcome !== "crit") return `${head}, miss`;
  const word = r.outcome === "crit" ? "critical hit" : "hit";
  const shield = r.block !== undefined ? ` (shield roll ${r.block}: not blocked)` : "";
  const damage = r.damage ?? amount;
  const bubbled = r.absorbed ?? (hp > 0 && damage > amount ? damage - amount : 0);
  if (bubbled > 0) return `${head}, ${word} for ${damage}${shield}, the bubble took ${bubbled}${hp > 0 ? `, ${amount} got through` : ` (down)`}`;
  if (hp > 0) return `${head}, ${word} for ${amount}${shield}`;
  return damage > amount ? `${head}, ${word} for ${damage} (it had ${amount}: down)` : `${head}, ${word} for ${amount} (down)`;
}

/**
 * Card #24: an ability that rolls nothing, in words, the same for every reader: `"Mara" (Knight) uses Raise Shield`,
 * `"Pip" (Ranger) uses Mark Target on Goblin 2`, `"Mara" (Knight) uses Intercept: swaps places with "Bo" (Wizard)`.
 */
export function arenaAbilityWords(r: { unit?: number; ability: string; target?: number }, units?: readonly ArenaUnitNaming[]): string {
  const who = unitWords(units, r.unit);
  const name = abilityName(r.ability);
  if (r.target === undefined) return `${who} uses ${name}`;
  const whom = r.target === r.unit ? "itself" : unitWords(units, r.target);
  return r.ability === "intercept" ? `${who} uses ${name}: swaps places with ${whom}` : `${who} uses ${name} on ${whom}`;
}

/** An arena's end-of-game tally: its last round and each hero's felled, dealt and healed, by unit number (heroes first). */
export interface ArenaTallyFacts {
  round: number;
  felled: readonly number[];
  dealt: readonly number[];
  healed: readonly number[];
}

/**
 * The end-of-game line in words (2026-12-05, Juno in Ren's Place: "a short end-of-game line from the site (kills, damage,
 * heals) would save Ren doing the math by hand every time"; ticket d-20261205-232539), the same for every reader:
 *   `Round 8. "Jason" (Rogue): 6 felled, 26 dealt · "Juno" (Knight): 1 felled, 15 dealt · "Ziggy" (Wizard): 16 dealt · "Ren" (Cleric): 3 dealt, 24 healed`
 * Every hero in unit order, a hero down or gone at the end too; a zero is left out ("0 dealt" when all three are zero,
 * so no hero reads empty). A hero is named as a roll names it (unitWords: its character's name, which a member wrote, in
 * double quotes, on one line, at most 40, and its class), and by number ("unit 2") where the arena isn't at hand. The
 * names are the line's only member text.
 */
export function arenaTallyWords(t: ArenaTallyFacts, units?: readonly ArenaUnitNaming[]): string {
  const heroes = t.felled.map((_, i) => {
    const parts = [
      t.felled[i] ? `${t.felled[i]} felled` : "",
      t.dealt[i] ? `${t.dealt[i]} dealt` : "",
      t.healed[i] ? `${t.healed[i]} healed` : "",
    ].filter(Boolean);
    return `${unitWords(units, i)}: ${parts.length ? parts.join(", ") : "0 dealt"}`;
  });
  return `Round ${t.round}. ${heroes.join(" · ")}`;
}

/** A mark in words: its special, its hexes, what ends its lane, when it lands. */
export function markWords(m: ArenaMark, boss: string): string {
  return `${abilityName(m.kind)} marked: ${m.hexes.map(hexText).join(" ")}${m.stop ? `; stops at ${hexText(m.stop)}${m.crash ? " (nobody in the way: it crashes there)" : ""}` : ""}; lands at the start of ${boss}'s next turn`;
}

/** Damage or healing without a roll, in words: the boss's crash, its healing, burning ground, a special that doesn't roll. */
function harmWords(s: Pick<ArenaState, "units">, e: Extract<ArenaLogEntry, { t: "harm" }>): string {
  const who = plainName(s, e.unit);
  if (e.amount < 0) return `${who} healed ${-e.amount}: ${e.hp} HP.`;
  const cause = abilityName(e.cause);
  if (!e.amount && e.block !== undefined) return `${cause} on ${who}: blocked by a raised shield (shield roll ${e.block}).`;
  const how = `${e.block !== undefined ? ` (shield roll ${e.block}: not blocked)` : ""}${e.absorbed ? ` (a bubble took ${e.absorbed})` : ""}${e.meant !== undefined ? ` (meant for ${plainName(s, e.meant)}: guarded)` : ""}`;
  return `${who} took ${e.amount} from ${cause}${how}: ${e.hp} HP left.`;
}

/** One log entry in words (the text board's "Recent", the web's last rolls). A roll reads as its line does (arenaRollWords). */
export function logWords(s: Pick<ArenaState, "units">, e: ArenaLogEntry): string {
  const name = (i: number) => plainName(s, i);
  switch (e.t) {
    case "start": return "The arena began.";
    case "round": return `Round ${e.round} began.`;
    case "move": return e.how === "shove" ? `${name(e.unit)} was shoved ${hexText(e.from)} to ${hexText(e.to)}.`
      : `${name(e.unit)} ${e.how === "charge" ? "charged" : e.how === "carriage" ? "stepped off the carriage," : e.how === "pull" ? "was dragged" : e.how === "dash" ? "dashed" : e.how === "blink" ? "blinked" : s.units[e.unit]?.kind === "risen" ? "jumped" : "moved"} ${hexText(e.from)} to ${hexText(e.to)}.`;
    case "summon": return `${name(e.by)} used ${abilityName(e.ability)} on ${name(e.of)}: ${name(e.unit)} rises at ${hexText(e.at)}.`;
    case "rise": return `${name(e.by)} used ${abilityName(e.ability)} on ${name(e.unit)}: it stands again with ${e.hp} HP (its turns from the next round).`;
    case "attack": return `${arenaRollWords(e, s.units)}${e.meant !== undefined ? ` (meant for ${name(e.meant)}: guarded)` : ""}.`;
    case "swap": return `${name(e.unit)} used ${abilityName(e.ability)}: swapped places with ${name(e.other)} (${hexText(e.from)} and ${hexText(e.to)}).`;
    case "ability": return `${name(e.unit)} used ${abilityName(e.ability)}${e.target !== undefined ? ` on ${name(e.target)}` : ""}.`;
    case "area": return `${name(e.unit)} used ${abilityName(e.ability)} on ${hexText(e.center)} (radius ${e.radius}): ${e.hit.length ? e.hit.map(name).join(", ") : "nobody"} caught.`;
    case "heal": return `${arenaRollWords({ ...e, outcome: "heal" }, s.units)}.`;
    case "wait": return e.action === "guard" ? `${name(e.unit)} guarded its hex.` : `${name(e.unit)} waited.`;
    case "down": return e.crumble ? `${name(e.unit)} crumbled.` : `${name(e.unit)} is down.`;
    case "out": return `${name(e.unit)} left the arena.`;
    // 2026-12-17: a boss fight's own entries (boss.ts). The boss's lines are the site's words, never member text.
    case "boss": case "phase": case "say": return e.text;
    case "mark": return `${markWords(e.mark, name(e.unit))}.`;
    case "land": return `${abilityName(e.kind)} landed: ${e.hit.length ? e.hit.map(name).join(", ") : "nobody"} caught.`;
    case "cancel": return `${abilityName(e.kind)} was stopped${e.by !== undefined ? ` by ${name(e.by)}` : ""}.`;
    case "harm": return harmWords(s, e);
    case "use": return `${name(e.unit)} used the ${e.prop} at ${hexText(e.at)}: ${e.label}.`;
    case "dazed": return `${name(e.unit)} is dazed and loses its turn.`;
    case "end": return e.result === "won" ? "The heroes won: every monster is down."
      : e.result === "ended" ? "The arena was ended."
        : e.reason === "time" ? `The heroes lost: round ${e.round} ended with monsters standing.` : "The heroes lost: every hero is down or gone.";
  }
}
