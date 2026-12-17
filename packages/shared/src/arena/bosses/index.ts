// What: the five arena bosses by kind (2026-12-17, card #8), the boss of a map, and the specials' keys and names.
// Why: the engine, the text board, the stored lines' validator and the web all find a boss's rule here.
// How to tell it works: test/arena-boss.test.ts ("the registry": one a map, its numbers agree with UNIT_STATS, every
// special's key is its own).
// What makes it stale: a second boss on a map. Imported by arena-classes.ts, under the engine: a boss's file may import
// types, and hex.ts's math, and nothing else from the arena at run time (its hands are the BossApi it is given).
import type { ArenaMapKey } from "../maps.js";
import type { BossBeat, BossKind, BossRule } from "../boss.js";
import { CAIRNKING } from "./cairnking.js";
import { UNDERTOW } from "./undertow.js";
import { CONDUCTOR } from "./conductor.js";
import { BELLFOUNDER } from "./bellfounder.js";
import { CORVIN } from "./corvin.js";

export const BOSS_RULES: Readonly<Record<BossKind, BossRule>> = Object.freeze({
  cairnking: CAIRNKING, undertow: UNDERTOW, conductor: CONDUCTOR, bellfounder: BELLFOUNDER, corvin: CORVIN,
});

/** The boss of a map (every map has one). */
export const bossOfMap = (map: ArenaMapKey): BossRule => Object.values(BOSS_RULES).find((r) => r.map === map)!;

/** A boss's own line for one of its moments (the stored `arena.boss` line keeps the two words; every reader gets this). */
export function bossBeatWords(kind: BossKind, beat: BossBeat): string {
  const r = BOSS_RULES[kind];
  return beat === "coming" ? r.entrance[0] : beat === "rise" ? r.entrance[1] : beat === "phase2" ? r.phases[0] : beat === "phase3" ? r.phases[1] : r.fall;
}

/** Every special's key, across the five (each its own: a stored roll names it by key alone). */
export const BOSS_SPECIAL_KEYS: readonly string[] = Object.freeze(Object.values(BOSS_RULES).flatMap((r) => Object.keys(r.specials)));
/** A special's name ("Cairnfall"), or undefined when no boss has it. */
export const bossSpecialName = (key: string): string | undefined =>
  (key === "entrance" ? "the entrance" : Object.values(BOSS_RULES).map((r) => r.specials[key]?.name).find((n) => n !== undefined));
