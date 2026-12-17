// What: the small readers of a boss fight's state (2026-12-17, card #8; the contract is boss.ts): a new boss waiting, the
// ground at a hex, whether a hex is marked, the prop a hero may use, a boss's armour, and the phase check after any
// damage. The engine half that plays its turn is boss-engine.ts.
// Why apart: pathing, combat and legal read these, and they stand under the engine; here nothing imports them back.
// How to tell it works: test/arena-boss.test.ts.
// What makes it stale: two bosses in one arena; a ground that stacks (a hex holds one kind at a time).
import { sameHex, type Hex } from "./hex.js";
import type { ArenaMapKey } from "./maps.js";
import { isActive, statsOf, type ArenaState } from "./state.js";
import { log } from "./events.js";
import { BOSS_PHASE_AT, type ArenaBoss, type ArenaGround, type ArenaProp, type BossPhase } from "./boss.js";
import { BOSS_RULES, bossOfMap } from "./bosses/index.js";

/** What burning ground does to a hero that enters it or ends its turn on it (once a round). */
export const BURN_DAMAGE = 2;

/** The map's boss at the start of an arena: waiting for the last regular to fall. */
export const newBoss = (map: ArenaMapKey, breather = false): ArenaBoss =>
  ({ kind: bossOfMap(map).kind, status: "waiting", phase: 1, turn: 0, beat: 0, marks: [], seq: 1, ...(breather ? { breather: true as const } : {}) });

/** What a boss laid on this hex, if anything. */
export const groundAt = (s: Pick<ArenaState, "boss">, h: Hex): ArenaGround | undefined => s.boss?.ground?.find((g) => sameHex(g.hex, h));
export const burningAt = (s: Pick<ArenaState, "boss">, h: Hex): boolean => groundAt(s, h)?.kind === "burning";
/** The hex is in a mark that hasn't landed (the entrance's ring too). */
export const isMarked = (s: Pick<ArenaState, "boss">, h: Hex): boolean => !!s.boss?.marks.some((m) => m.hexes.some((x) => sameHex(x, h)));

/** The prop on this hex a hero may USE now, with what it does in words; undefined: none, spent, or not usable now. */
export function usableProp(s: ArenaState, h: Hex): { prop: ArenaProp; label: string } | undefined {
  const b = s.boss;
  if (!b || b.status !== "up") return undefined;
  for (const prop of b.props ?? []) {
    if (prop.spent || !sameHex(prop.hex, h)) continue;
    const label = BOSS_RULES[b.kind].use?.label(s, b, prop);
    if (label !== undefined) return { prop, label };
  }
  return undefined;
}

/** A blow's damage past the target's armour (BossRule.armour; at least 1). Anyone but the boss: as it was. */
export function armoured(s: ArenaState, target: number, damage: number): number {
  const b = s.boss;
  if (!b || b.unit !== target || damage < 1) return damage;
  return Math.max(1, BOSS_RULES[b.kind].armour?.(s, b, damage) ?? damage);
}

/**
 * After any damage to the boss that left it standing: a phase it crossed is announced at once (both, in order, when one
 * blow crossed both) and kept as `next`; its rhythm starts on a later turn of its own (boss-engine.ts bossTurn). Healing
 * never takes a phase back.
 */
export function checkPhase(s: ArenaState, unit: number): void {
  const b = s.boss;
  if (!b || b.unit !== unit || b.status !== "up" || !isActive(s.units[unit])) return;
  const u = s.units[unit];
  const max = statsOf(u).hp;
  const under = (share: number) => u.hp <= Math.floor(max * share + 1e-9);
  const to: BossPhase = under(BOSS_PHASE_AT[1]) ? 3 : under(BOSS_PHASE_AT[0]) ? 2 : 1;
  for (let p = (b.next ?? b.phase) + 1; p <= to; p++) {
    b.next = p as BossPhase;
    log(s, { t: "phase", boss: b.kind, unit, phase: p, text: BOSS_RULES[b.kind].phases[p - 2] });
  }
}
