// What: attacks, heals and the walk (moved verbatim from arena.ts in the 2026-12-07 split): who can strike whom, one
// attack roll (Backstab, Raise Shield, a guard, the crit), a heal, the action ids the log carries, and a unit's walk.
import { ARENA_ABILITIES, ARENA_EFFECTS, HERO_CLASSES, type StrikeOptions, type StrikeResult } from "../arena-classes.js";
import { HEX_DIRECTIONS, hexDistance, sameHex, type Hex } from "./hex.js";
import { lineOfSight } from "./maps.js";
import { isHeroKind } from "./units.js";
import { backHex, facingToward, isActive, mapOf, statsIn, statsOf, unitHex, type ArenaState, type ArenaUnit, type Draw } from "./state.js";
import { log } from "./events.js";
import type { PathNode } from "./pathing.js";
import { BURN_DAMAGE, armoured, burningAt, checkPhase } from "./boss-state.js";

// ---------------------------------------------------------------- attacks

/** Could `attacker`, standing on `from`, strike `target` (in reach; past 1 hex, with sight)? */
export function canStrike(s: ArenaState, attacker: number, target: number, from: Hex = unitHex(s.units[attacker])): boolean {
  const a = s.units[attacker];
  const t = s.units[target];
  if (!a || !t) return false; // a unit number past either end refuses, never throws (d-20261207-110917)
  if (!isActive(t) || a.side === t.side) return false;
  if (a.side === "monster" && (t.effects ?? []).some((e) => ARENA_EFFECTS[e.kind]?.untargetable)) return false; // Vanish
  const d = hexDistance(from, unitHex(t));
  const reach = statsIn(s, attacker).reach;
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
    isActive(u) && u.side === h.side && !u.summon && hexDistance(unitHex(u), unitHex(h)) <= 1 && u.hp < statsOf(u).hp ? [i] : []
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
  let t = s.units[target];
  const st = statsIn(s, attacker);
  // Backstab: from the hex behind the target (read before the attacker turns to face it).
  const back = backHex(t);
  const behind = !!st.backstab && t.side === "monster" && back !== undefined && sameHex(back, unitHex(a));
  const turn = facingToward(unitHex(a), unitHex(t));
  if (turn !== undefined) a.facing = turn;
  const face = draw(20) + 1;
  const versus = statsIn(s, target).defense;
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
  let absorbed = 0;
  if (outcome === "hit" || outcome === "crit") {
    damage = ((o.damage ?? st.damage) + (o.plusDamage ?? 0) + (behind ? st.backstab! : 0) + effectSum(a, "damageBy")) * (outcome === "crit" ? 2 : 1);
    // 2026-12-10, the Warden's Guard: the first hit from the other side on a guarded hero lands on its guard instead (the
    // roll was against the guarded hero; the damage, the bubble and the down are the guard's). One hit, then it is gone.
    if (a.side !== t.side) {
      const g = (t.effects ?? []).find((e) => ARENA_EFFECTS[e.kind]?.takesHitFor && e.by !== target && isActive(s.units[e.by]));
      if (g) {
        t.effects = (t.effects ?? []).filter((e) => e !== g);
        if (!t.effects.length) delete t.effects;
        meant = target;
        target = g.by;
        t = s.units[target];
      }
    }
    // 2026-12-17: a boss's armour (the Cairn-King's Stone Armour) takes its part first: `damage` is what got past it.
    damage = armoured(s, target, damage);
    // 2026-12-10, the Warden's Bubble: an absorbing effect on the target takes the damage first, from its pool.
    const bubble = (t.effects ?? []).find((e) => ARENA_EFFECTS[e.kind]?.absorbs && (e.pool ?? 0) > 0);
    if (bubble) {
      absorbed = Math.min(bubble.pool!, damage);
      bubble.pool! -= absorbed;
      if (bubble.pool! <= 0) {
        t.effects = (t.effects ?? []).filter((e) => e !== bubble);
        if (!t.effects.length) delete t.effects;
      }
    }
    amount = Math.min(t.hp, damage - absorbed); // the target takes no more than it has
  }
  t.hp -= amount;
  const foe = a.side !== t.side;
  // 2026-12-09: a summon's blows count for itself and for the hero it belongs to (creditOf), so the tally holds them.
  const credit = creditOf(s, attacker);
  if (foe) { a.dealt += amount; if (credit !== attacker) s.units[credit].dealt += amount; }
  log(s, {
    // 2026-12-09 (the 500s, ticket d-20261209-074631): `damage` only on a hit or a crit. A `blocked` hit landed nothing, and
    // its `damage: 0` reached the room's line, which systemLineOf refuses (damage only on a hit, at least 1): the act 500'd.
    t: "attack", unit: attacker, target, face, mod, versus, outcome, amount, hp: t.hp, ...(outcome === "hit" || outcome === "crit" ? { damage } : {}),
    ...(o.ability ? { ability: o.ability } : {}), ...(meant !== undefined ? { meant } : {}),
    action: o.ability ? actionId(o.ability) : attackActionOf(a), ...(block !== undefined ? { block } : {}), ...(behind ? { behind: true } : {}),
    ...(absorbed ? { absorbed } : {}),
  });
  const down = t.hp <= 0;
  if (down) {
    if (foe) { a.felled += 1; if (credit !== attacker) s.units[credit].felled += 1; }
    putDown(s, target);
  } else checkPhase(s, target);
  if (amount > 0 && foe) healOnHit(s, attacker, amount);
  return { hit: outcome === "hit" || outcome === "crit", down, target };
}

/** A unit at 0 HP goes down: logged, its effects gone, and the summons that go with it. */
function putDown(s: ArenaState, unit: number): void {
  s.units[unit].down = true;
  log(s, { t: "down", unit });
  dropEffectsBy(s, unit);
  crumbleWith(s, unit);
}

/**
 * 2026-12-17 (the bosses): damage with no roll (the crash, burning ground, a special that doesn't roll), one `harm`
 * entry; never past the unit's HP; it can fell the unit, and on a boss it can cross a phase. `by`: whose it is (the tally).
 */
export function harm(s: ArenaState, unit: number, amount: number, cause: string, by?: number, more: { block?: number; absorbed?: number; meant?: number } = {}): void {
  const u = s.units[unit];
  if (!isActive(u)) return;
  const took = Math.max(0, Math.min(u.hp, amount));
  u.hp -= took;
  const foe = by !== undefined && s.units[by].side !== u.side;
  const tally = foe ? [...new Set([by, creditOf(s, by)])] : [];
  for (const i of tally) s.units[i].dealt += took;
  log(s, { t: "harm", unit, amount: took, hp: u.hp, cause, ...(by !== undefined ? { by } : {}), ...more });
  if (u.hp <= 0) {
    for (const i of tally) s.units[i].felled += 1;
    putDown(s, unit);
  } else checkPhase(s, unit);
}

/** Burning ground hurts a hero-side unit that enters it or ends its turn on it, once a round (never the boss; nor once the boss is beaten: its fire goes out with it). */
export function burn(s: ArenaState, unit: number): void {
  const u = s.units[unit];
  if (u.side !== "hero" || !isActive(u) || u.burned === s.round) return;
  if (s.boss?.unit !== undefined && !isActive(s.units[s.boss.unit])) return;
  u.burned = s.round;
  harm(s, unit, BURN_DAMAGE, "burning");
}

/**
 * A boss's special that doesn't roll, landing on a unit: a raised shield's d20 may block it, the Warden's Guard takes it
 * and a Bubble absorbs, as for a hit. True when it landed.
 */
export function flatHit(s: ArenaState, by: number, target: number, damage: number, cause: string, draw: Draw): boolean {
  let t = s.units[target];
  if (!isActive(t) || damage <= 0) return isActive(t);
  const more: { block?: number; absorbed?: number; meant?: number } = {};
  const blockAt = (t.effects ?? []).reduce((b, e) => Math.min(b, ARENA_EFFECTS[e.kind]?.block ?? 99), 99);
  if (blockAt <= 20) {
    more.block = draw(20) + 1;
    if (more.block >= blockAt) { harm(s, target, 0, cause, by, more); return false; }
  }
  const drop = (e: unknown) => {
    t.effects = (t.effects ?? []).filter((x) => x !== e);
    if (!t.effects.length) delete t.effects;
  };
  const g = (t.effects ?? []).find((e) => ARENA_EFFECTS[e.kind]?.takesHitFor && e.by !== target && isActive(s.units[e.by]));
  if (g) { drop(g); more.meant = target; target = g.by; t = s.units[target]; }
  const bubble = (t.effects ?? []).find((e) => ARENA_EFFECTS[e.kind]?.absorbs && (e.pool ?? 0) > 0);
  if (bubble) {
    more.absorbed = Math.min(bubble.pool!, damage);
    bubble.pool! -= more.absorbed;
    if (bubble.pool! <= 0) drop(bubble);
  }
  harm(s, target, damage - (more.absorbed ?? 0), cause, by, more);
  return true;
}

/**
 * 2026-12-09, the effect hook for damage DEALT (EffectDef.healOnHit, the Necromancer's Life Tap): after a hit that dealt
 * damage, each such effect on the attacker heals it (never past full), logged as a heal by the effect's giver with the
 * effect's key as its ability (no die: the heal's `face` is the amount the rule gave); `endsOnHit` takes the effect off.
 */
function healOnHit(s: ArenaState, attacker: number, dealt: number): void {
  const a = s.units[attacker];
  for (const e of [...(a.effects ?? [])]) {
    const def = ARENA_EFFECTS[e.kind];
    if (!def?.healOnHit || !isActive(a)) continue;
    const give = def.healOnHit(dealt);
    const amount = Math.max(0, Math.min(give, statsOf(a).hp - a.hp));
    a.hp += amount;
    if (s.units[e.by]) s.units[e.by].healed += amount;
    log(s, { t: "heal", unit: e.by, target: attacker, face: give, mod: 0, amount, hp: a.hp, ability: e.kind, action: actionId(e.kind) });
    if (def.endsOnHit) {
      a.effects = (a.effects ?? []).filter((x) => x !== e);
      if (!a.effects.length) delete a.effects;
    }
  }
}

/** Whose tally a unit's blows count for: its own, or a summon's hero (a caster-driven summon's caster, a player's its fallen hero). */
export function creditOf(s: ArenaState, unit: number): number {
  const m = s.units[unit].summon;
  if (!m) return unit;
  return m.control === "player" ? m.of : m.by;
}

/**
 * 2026-12-10, the Warden's Resurrection (card #12): a fallen hero stands again as itself on its own hex with `hp`. Its
 * cooldowns and spent uses stay as they were; it is marked `resurrected` (a body comes back once) and `waking` (its turns
 * come back from the next round: nextTurn). One `rise` entry. The ability's rule checks the target first.
 */
export function resurrect(s: ArenaState, unit: number, by: number, ability: string, hp: number): void {
  const u = s.units[unit];
  delete u.down;
  u.hp = Math.max(1, Math.min(hp, statsOf(u).hp));
  u.resurrected = by;
  u.waking = true;
  log(s, { t: "rise", unit, by, ability, action: actionId(ability), hp: u.hp });
}

/** A summon falls apart (2026-12-09): down without a blow, logged as a crumble. */
export function crumble(s: ArenaState, unit: number): void {
  const u = s.units[unit];
  if (!isActive(u)) return;
  u.down = true;
  u.hp = 0;
  log(s, { t: "down", unit, crumble: true });
  dropEffectsBy(s, unit);
}

/** Every summon that goes with `caster` (withCaster) crumbles: its caster is down or gone. */
export function crumbleWith(s: ArenaState, caster: number): void {
  s.units.forEach((u, i) => { if (u.summon?.withCaster && u.summon.by === caster) crumble(s, i); });
}

/** Card #23: an action's id on its log entries: an ability's key, a bonus ability's with "bonus:" before it. */
export const actionId = (key: string): string => (ARENA_ABILITIES[key]?.kind === "bonus" ? `bonus:${key}` : key);
/** Card #23: a plain attack's id: its class's (the wizard's "firebolt"), else "attack" (every monster's too). */
export const attackActionOf = (u: Pick<ArenaUnit, "kind">): string =>
  (isHeroKind(u.kind) ? HERO_CLASSES[u.kind].attackAction : statsOf(u).attackAction) ?? "attack";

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
  if (to.burn || burningAt(s, to.hex)) burn(s, unit); // 2026-12-17: it entered the fire (walked, jumped or was shoved)
}
