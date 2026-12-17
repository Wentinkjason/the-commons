// What: what the turn allows (moved verbatim from arena.ts in the 2026-12-07 split): the hero's legal moves, attacks,
// heals and abilities now, in a fixed order (the text board and the web light these).
import { ARENA_ABILITIES } from "../arena-classes.js";
import { sameHex, type Hex } from "./hex.js";
import { backHex, currentUnit, isActive, statsOf, unitHex, type ArenaState } from "./state.js";
import { movesNow } from "./pathing.js";
import { isMarked, usableProp } from "./boss-state.js";
import { healTargets, targetsFrom } from "./combat.js";
import { abilityRefusal, unitKit } from "./hero-turn.js";
import { engineApi } from "./engine-api.js";

// ---------------------------------------------------------------- what the turn allows

export interface ArenaMoveOption {
  q: number; r: number; cost: number;
  /** Units in reach from there. */
  targets: number[];
  /** Arena v2, a hero with Backstab: the monsters whose back hex this is (attack them from here for the bonus). */
  behind?: number[];
  /** 2026-12-17: the hex is in a boss's pending mark; and the way there enters burning ground (2 damage, once a round). */
  marked?: true;
  burns?: true;
}
/** An ability the hero may use now (arena v2): its key (arena_act's `action`), name, kind, and its targets. */
export interface ArenaAbilityOption {
  key: string;
  name: string;
  kind: "action" | "bonus";
  /** Unit numbers it may take as `target` now; empty for an ability with no target (Raise Shield, Vanish, Dash). */
  targets: number[];
  /**
   * Card #24, an area ability (Fireburst, Volley, Fire Flask, Healing Circle): its radius, and for each target (the
   * centre) every unit it would catch, by unit number (Fire Flask's include heroes: it hits them too).
   */
  radius?: number;
  preview?: Record<number, number[]>;
}
export interface ArenaLegal {
  /** The unit whose turn it is. */
  unit: number;
  /** Where it may move (empty once it moved), each with what it could attack from there. */
  moves: ArenaMoveOption[];
  /** Whom it may attack from where it stands. */
  attack: number[];
  /** Whom it may heal (a cleric). */
  heal: number[];
  wait: true;
  /**
   * Arena v2 (2026-12-06), additive: what the lit moves are (`move` the turn's walk, `dash` or `blink` a granted extra
   * move); every ability usable now with its targets (one that needs a target and has none now is left out); and whether
   * the bonus action is still open this turn.
   */
  moveKind?: string;
  abilities: ArenaAbilityOption[];
  bonus: boolean;
  /** 2026-12-17: the prop under the hero's feet it may USE now (arena_act `use`, its action; boss.ts ArenaProp). */
  use?: { key: string; label: string };
  /** A hero with Backstab: the monsters it stands behind now (attacking one of them backstabs). */
  behindNow?: number[];
}

/** The active monsters whose back hex is `h`. */
function behindAt(s: ArenaState, h: Hex): number[] {
  return s.units.flatMap((u, i) => { const b = backHex(u); return u.side === "monster" && isActive(u) && b && sameHex(b, h) ? [i] : []; });
}

/** The hero's options while it is a hero's turn (monsters never wait for anyone), in a fixed order. */
export function legalFor(s: ArenaState): ArenaLegal | undefined {
  const unit = currentUnit(s);
  if (unit === undefined || s.units[unit].side !== "hero") return undefined;
  const moves: ArenaMoveOption[] = [...movesNow(s, unit).values()]
    .sort((a, b) => a.hex.r - b.hex.r || a.hex.q - b.hex.q)
    .map((n) => {
      const behind = statsOf(s.units[unit]).backstab ? behindAt(s, n.hex) : [];
      return { q: n.hex.q, r: n.hex.r, cost: n.cost, targets: targetsFrom(s, unit, n.hex), ...(behind.length ? { behind } : {}),
        ...(isMarked(s, n.hex) ? { marked: true as const } : {}), ...(n.burn ? { burns: true as const } : {}) };
    });
  const api = engineApi(() => 0); // reading only: no die is thrown here
  const abilities: ArenaAbilityOption[] = [];
  for (const k of unitKit(s.units[unit])) {
    if (abilityRefusal(s, unit, k.key)) continue;
    const a = ARENA_ABILITIES[k.key];
    const targets = a.targets ? a.targets(api, s, unit, a.nums) : [];
    if (a.targets && !targets.length) continue;
    const preview = a.area ? Object.fromEntries(targets.map((t) => [t, a.area!(api, s, unit, t, a.nums)])) : undefined;
    abilities.push({ key: a.key, name: a.name, kind: a.kind, targets, ...(preview ? { radius: a.nums.radius ?? 0, preview } : {}) });
  }
  const use = usableProp(s, s.units[unit]);
  return {
    unit, moves, ...(moves.length ? { moveKind: s.extraMove?.how ?? "move" } : {}),
    attack: targetsFrom(s, unit), heal: healTargets(s, unit), wait: true, abilities, bonus: !s.bonus,
    ...(statsOf(s.units[unit]).backstab ? { behindNow: behindAt(s, unitHex(s.units[unit])) } : {}),
    ...(use ? { use: { key: use.prop.key, label: use.label } } : {}),
  };
}
