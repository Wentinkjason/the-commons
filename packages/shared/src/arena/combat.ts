// What: attacks, heals and the walk (moved verbatim from arena.ts in the 2026-12-07 split): who can strike whom, one
// attack roll (Backstab, Raise Shield, a guard, the crit), a heal, the action ids the log carries, and a unit's walk.
import { ARENA_ABILITIES, ARENA_EFFECTS, HERO_CLASSES, type StrikeOptions, type StrikeResult } from "../arena-classes.js";
import { HEX_DIRECTIONS, hexDistance, sameHex, type Hex } from "./hex.js";
import { lineOfSight } from "./maps.js";
import { isHeroKind } from "./units.js";
import { backHex, facingToward, isActive, mapOf, statsOf, unitHex, type ArenaState, type ArenaUnit, type Draw } from "./state.js";
import { log } from "./events.js";
import type { PathNode } from "./pathing.js";

// ---------------------------------------------------------------- attacks

/** Could `attacker`, standing on `from`, strike `target` (in reach; past 1 hex, with sight)? */
export function canStrike(s: ArenaState, attacker: number, target: number, from: Hex = unitHex(s.units[attacker])): boolean {
  const a = s.units[attacker];
  const t = s.units[target];
  if (!isActive(t) || a.side === t.side) return false;
  if (a.side === "monster" && (t.effects ?? []).some((e) => ARENA_EFFECTS[e.kind]?.untargetable)) return false; // Vanish
  const d = hexDistance(from, unitHex(t));
  const reach = statsOf(a).reach;
  if (d < 1 || d > reach) return false;
  return d === 1 || lineOfSight(mapOf(s), from, unitHex(t));
}

/** The units `attacker` could strike from `from`, by unit number. */
export function targetsFrom(s: ArenaState, attacker: number, from?: Hex): number[] {
  return s.units.flatMap((_, i) => (canStrike(s, attacker, i, from) ? [i] : []));
}

/** Heroes the cleric could heal now: itself or a hero next to it, each below its full HP. */
export function healTargets(s: ArenaState, healer: number): number[] {
  const h = s.units[healer];
  if (!statsOf(h).heal) return [];
  return s.units.flatMap((u, i) => (
    isActive(u) && u.side === h.side && hexDistance(unitHex(u), unitHex(h)) <= 1 && u.hp < statsOf(u).hp ? [i] : []
  ));
}

/** The sum of an effect hook over a unit's effects (arena v2). */
const effectSum = (u: ArenaUnit, hook: "toHitBy" | "toHitOn" | "damageBy"): number =>
  (u.effects ?? []).reduce((n, e) => n + (ARENA_EFFECTS[e.kind]?.[hook] ?? 0), 0);

/**
 * One attack roll: a d20 + the attacker's bonus (+ an ability's, + its effects': Elixir; + the target's for a hero's
 * attack: Mark) against the target's defence; a natural 1 misses, a natural 20 doubles the damage. The damage is the
 * attacker's own (or the ability's), + the Rogue's Backstab from behind, + any damage effect, doubled on a crit, never past
 * the target's HP. Arena v2: a monster's attack on a hero next to a hero standing guard lands on the guard instead
 * (`meant` in the log), and the tally counts only what a unit does to the other side.
 */
export function strike(s: ArenaState, attacker: number, target: number, draw: Draw, o: StrikeOptions = {}): StrikeResult {
  const a = s.units[attacker];
  // Vanish ends when its holder attacks (the attack itself goes ahead).
  if (a.effects?.some((e) => ARENA_EFFECTS[e.kind]?.breaksOnAttack)) {
    a.effects = a.effects.filter((e) => !ARENA_EFFECTS[e.kind]?.breaksOnAttack);
    if (!a.effects.length) delete a.effects;
  }
  let meant: number | undefined;
  if (a.side === "monster" && s.units[target].side === "hero") {
    const g = s.units.findIndex((u, i) => i !== target && isActive(u) && u.side === "hero"
      && (u.effects ?? []).some((e) => ARENA_EFFECTS[e.kind]?.guards) && hexDistance(unitHex(u), unitHex(s.units[target])) === 1);
    if (g >= 0) { meant = target; target = g; }
  }
  const t = s.units[target];
  const st = statsOf(a);
  // Backstab: from the hex behind the target (read before the attacker turns to face it).
  const back = backHex(t);
  const behind = !!st.backstab && t.side === "monster" && back !== undefined && sameHex(back, unitHex(a));
  const turn = facingToward(unitHex(a), unitHex(t));
  if (turn !== undefined) a.facing = turn;
  const face = draw(20) + 1;
  const versus = statsOf(t).defense;
  const mod = st.attack + (o.toHit ?? 0) + effectSum(a, "toHitBy") + (a.side === "hero" ? effectSum(t, "toHitOn") : 0);
  let outcome: "hit" | "miss" | "crit" | "blocked" = face === 1 ? "miss" : face === 20 ? "crit" : face + mod >= versus ? "hit" : "miss";
  // Raise Shield: a hit on its holder rolls one more server d20; at or over the effect's number the hit is blocked.
  const blockAt = (t.effects ?? []).reduce((b, e) => Math.min(b, ARENA_EFFECTS[e.kind]?.block ?? 99), 99);
  let block: number | undefined;
  if (outcome !== "miss" && blockAt <= 20) {
    block = draw(20) + 1;
    if (block >= blockAt) outcome = "blocked";
  }
  let amount = 0;
  let damage = 0;
  if (outcome === "hit" || outcome === "crit") {
    damage = ((o.damage ?? st.damage) + (o.plusDamage ?? 0) + (behind ? st.backstab! : 0) + effectSum(a, "damageBy")) * (outcome === "crit" ? 2 : 1);
    amount = Math.min(t.hp, damage); // the target takes no more than it has
  }
  t.hp -= amount;
  const foe = a.side !== t.side;
  if (foe) a.dealt += amount;
  log(s, {
    t: "attack", unit: attacker, target, face, mod, versus, outcome, amount, hp: t.hp, ...(outcome !== "miss" ? { damage } : {}),
    ...(o.ability ? { ability: o.ability } : {}), ...(meant !== undefined ? { meant } : {}),
    action: o.ability ? actionId(o.ability) : attackActionOf(a), ...(block !== undefined ? { block } : {}), ...(behind ? { behind: true } : {}),
  });
  const down = t.hp <= 0;
  if (down) {
    t.down = true;
    if (foe) a.felled += 1;
    log(s, { t: "down", unit: target });
    dropEffectsBy(s, target);
  }
  return { hit: outcome === "hit" || outcome === "crit", down, target };
}

/** Card #23: an action's id on its log entries: an ability's key, a bonus ability's with "bonus:" before it. */
export const actionId = (key: string): string => (ARENA_ABILITIES[key]?.kind === "bonus" ? `bonus:${key}` : key);
/** Card #23: a plain attack's id: its class's (the wizard's "firebolt"), else "attack" (every monster's too). */
export const attackActionOf = (u: Pick<ArenaUnit, "kind">): string => (isHeroKind(u.kind) ? HERO_CLASSES[u.kind].attackAction : undefined) ?? "attack";

/** A unit that went down takes its effects with it (Mark, Elixir, any it gave), and loses its own. */
function dropEffectsBy(s: ArenaState, unit: number): void {
  for (const [i, u] of s.units.entries()) {
    if (!u.effects) continue;
    u.effects = u.effects.filter((e) => e.by !== unit && i !== unit);
    if (!u.effects.length) delete u.effects;
  }
}

export function heal(s: ArenaState, healer: number, target: number, draw: Draw, die?: number, plus?: number, ability?: string): void {
  const h = s.units[healer];
  const t = s.units[target];
  const how = die !== undefined ? { die, plus: plus ?? 0 } : statsOf(h).heal!;
  const face = draw(how.die) + 1;
  const amount = Math.min(face + how.plus, statsOf(t).hp - t.hp);
  t.hp += amount;
  h.healed += amount;
  log(s, { t: "heal", unit: healer, target, face, mod: how.plus, amount, hp: t.hp, ...(ability ? { ability } : {}), action: ability ? actionId(ability) : "heal" });
}

export function walk(s: ArenaState, unit: number, to: PathNode, how?: string): void {
  const u = s.units[unit];
  const from = unitHex(u);
  // It faces the way of its walk's last step (a shove or a blink has no step: it keeps its facing).
  if (to.prev && how !== "shove" && how !== "blink") {
    const [pq, pr] = to.prev.split(",").map(Number);
    const i = HEX_DIRECTIONS.findIndex((d) => d.q === to.hex.q - pq && d.r === to.hex.r - pr);
    if (i >= 0) u.facing = i;
  }
  u.q = to.hex.q;
  u.r = to.hex.r;
  log(s, { t: "move", unit, from, to: to.hex, cost: to.cost, ...(how ? { how } : {}) });
}
