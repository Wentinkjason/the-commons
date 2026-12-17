// What: a hero's turn (moved verbatim from arena.ts in the 2026-12-07 split): whose hero, MOVE, the actions and
// abilities (a kit's cooldowns and uses, why one is refused), ACT, a hero leaving, and END.
import type { SeatMember } from "../play.js";
import { ARENA_ABILITIES, ARENA_ABILITY_KEYS, HERO_CLASSES } from "../arena-classes.js";
import { hexKey, type Hex } from "./hex.js";
import { isHeroKind } from "./units.js";
import { ARENA_SENTENCES } from "./sentences.js";
import { currentUnit, isActive, statsIn, type ArenaState, type ArenaUnit, type Draw } from "./state.js";
import { log } from "./events.js";
import { movesNow } from "./pathing.js";
import { canStrike, crumbleWith, heal, healTargets, strike, walk } from "./combat.js";
import { checkEnd, endOfTurn, finish, nextTurn, runMonsters } from "./turns.js";
import { engineApi } from "./engine-api.js";
import { usableProp } from "./boss-state.js";
import { useProp } from "./boss-engine.js";

// ---------------------------------------------------------------- a hero's turn

/** The unit number of a member's hero in this arena (active or not), or undefined. */
export function heroOf(s: ArenaState, who: SeatMember): number | undefined {
  const mine = (u: ArenaUnit) => u.side === "hero" && u.member?.type === who.type && u.member.id === who.id;
  // 2026-12-09: a fallen hero raised by Raise Ally is played as its risen skeleton, a second unit of the same member: the
  // one still standing is theirs to play.
  const live = s.units.findIndex((u) => mine(u) && isActive(u));
  const i = live >= 0 ? live : s.units.findIndex(mine);
  return i < 0 ? undefined : i;
}

/**
 * Move the hero whose turn it is to `to` (the cheapest path; within its speed; once a turn). Arena v2: a granted extra
 * move (Dash, Blink) is the next move, before the turn's own walk if that is still unused. A sentence, or null.
 * 2026-12-17: a walk through burning ground (a boss's) can fell the hero: the turn then passes and the monsters play
 * theirs, which takes `draw` (every caller that plays with a boss gives it).
 */
export function moveHero(s: ArenaState, unit: number, to: Hex, draw?: Draw): string | null {
  if (s.status !== "playing") return ARENA_SENTENCES.over;
  if (currentUnit(s) !== unit) return ARENA_SENTENCES.notYourTurn;
  if (s.moved && !s.extraMove) return ARENA_SENTENCES.moved;
  const node = movesNow(s, unit).get(hexKey(to));
  if (!node) return ARENA_SENTENCES.cantReach;
  if (s.extraMove) {
    const how = s.extraMove.how;
    delete s.extraMove;
    walk(s, unit, node, how);
  } else {
    walk(s, unit, node);
    s.moved = true;
  }
  if (!isActive(s.units[unit])) {
    if (!draw) throw new Error("arena: a move that can end the turn needs the dice");
    checkEnd(s);
    nextTurn(s, draw);
    runMonsters(s, draw);
  }
  return null;
}

/** The core actions every hero has (`use`, 2026-12-17: the prop under its feet, boss.ts); each class's abilities are actions too (arena-classes.ts), by their keys. */
export const ARENA_CORE_ACTIONS = ["attack", "heal", "wait", "use"] as const;
/** Every `action` arena_act takes: the core four, then every class's ability keys (zod's enum reads this list). */
export const ARENA_ACTIONS = Object.freeze([...ARENA_CORE_ACTIONS, ...ARENA_ABILITY_KEYS]) as unknown as readonly [string, ...string[]];
export type ArenaAction = string;

/** An ability's state for one unit: ready, turns left to wait, uses left (arena v2; the board, the web's menu). */
export interface ArenaAbilityState {
  key: string;
  name: string;
  kind: "action" | "bonus";
  words: string;
  /** Its own turns left before it is ready again (0: ready). */
  cooldown: number;
  /** Uses left this arena, when it has uses. */
  usesLeft?: number;
  ready: boolean;
}

/** A hero's kit as it stands: every ability of its class with its cooldown and uses (none for a monster). */
export function unitKit(u: Pick<ArenaUnit, "kind" | "cooldowns" | "used">): ArenaAbilityState[] {
  const cls = isHeroKind(u.kind) ? HERO_CLASSES[u.kind] : undefined;
  return (cls?.abilities ?? []).map((a) => {
    const cooldown = u.cooldowns?.[a.key] ?? 0;
    const usesLeft = a.uses !== undefined ? Math.max(0, a.uses - (u.used?.[a.key] ?? 0)) : undefined;
    return {
      key: a.key, name: a.name, kind: a.kind, words: a.words, cooldown, ...(usesLeft !== undefined ? { usesLeft } : {}),
      ready: cooldown === 0 && usesLeft !== 0,
    };
  });
}

/** Why the hero whose turn it is can't use `key` now (a sentence), or null. Targets are checked apart. */
export function abilityRefusal(s: ArenaState, unit: number, key: string): string | null {
  const a = ARENA_ABILITIES[key];
  if (!a || a.cls !== s.units[unit].kind) return ARENA_SENTENCES.notYours;
  const st = unitKit(s.units[unit]).find((x) => x.key === key)!;
  if (st.usesLeft === 0) return ARENA_SENTENCES.noUses;
  if (st.cooldown > 0) return ARENA_SENTENCES.notReady;
  if (a.kind === "bonus" && s.bonus) return ARENA_SENTENCES.bonusUsed;
  if (a.beforeMove && s.moved) return ARENA_SENTENCES.beforeMove;
  return null;
}

/**
 * The hero whose turn it is acts: ATTACK a target in reach, HEAL (a cleric: itself or a hero next to it who is hurt),
 * WAIT, USE the prop it stands on (2026-12-17, a boss's), or (arena v2) one of its class's abilities by key. An action ends the turn: the turn passes and the monsters
 * play theirs until a hero's turn or the end. A BONUS ability doesn't: the hero may still move (if it hasn't) and act.
 * A sentence, or null.
 */
export function actHero(s: ArenaState, unit: number, action: ArenaAction, target: number | undefined, draw: Draw): string | null {
  if (s.status !== "playing") return ARENA_SENTENCES.over;
  if (currentUnit(s) !== unit) return ARENA_SENTENCES.notYourTurn;
  if (ARENA_ABILITIES[action]) {
    const a = ARENA_ABILITIES[action];
    const no = abilityRefusal(s, unit, action);
    if (no) return no;
    if (a.targets) {
      if (target === undefined) return ARENA_SENTENCES.needTarget;
      if (!a.targets(engineApi(draw), s, unit, a.nums).includes(target)) return ARENA_SENTENCES.abilityTarget;
    }
    a.run(engineApi(draw), s, unit, a.targets ? target : undefined, a.nums);
    const u = s.units[unit];
    // Card #24: a cooldown from expiry starts when the effect it put up ends (`nums.turns` later).
    if (a.cooldown) u.cooldowns = { ...u.cooldowns, [a.key]: a.cooldown + (a.cooldownFrom === "expiry" ? (a.nums.turns ?? 0) : 0) };
    if (a.uses) u.used = { ...u.used, [a.key]: (u.used?.[a.key] ?? 0) + 1 };
    if (a.kind === "bonus") {
      s.bonus = true;
      checkEnd(s);
      if (s.status === "playing" && !isActive(u)) { nextTurn(s, draw); runMonsters(s, draw); } // never: no bonus hurts its user
      return null;
    }
  } else if (action === "attack") {
    if (target === undefined) return ARENA_SENTENCES.needTarget;
    if (!canStrike(s, unit, target)) return ARENA_SENTENCES.notInReach;
    strike(s, unit, target, draw);
  } else if (action === "heal") {
    if (!statsIn(s, unit).heal) return ARENA_SENTENCES.clericOnly;
    if (target === undefined) return ARENA_SENTENCES.needTarget;
    if (!healTargets(s, unit).includes(target)) return ARENA_SENTENCES.healWho;
    heal(s, unit, target, draw);
  } else if (action === "wait") {
    log(s, { t: "wait", unit, action: "wait" });
  } else if (action === "use") {
    if (!usableProp(s, s.units[unit])) return ARENA_SENTENCES.nothingToUse;
    useProp(s, unit, draw);
  } else return ARENA_SENTENCES.actionWord;
  endOfTurn(s, unit, draw); // 2026-12-09: its caster-driven summons act as its turn ends
  checkEnd(s);
  nextTurn(s, draw);
  runMonsters(s, draw);
  return null;
}

/**
 * Heroes whose players left the seat or the room: out of this arena (their turns are skipped). If one held the turn,
 * the turn passes and the monsters play. True when anything changed.
 */
export function exitHeroes(s: ArenaState, who: readonly SeatMember[], draw: Draw): boolean {
  if (s.status !== "playing") return false;
  const theirs = (u: ArenaUnit) => u.side === "hero" && !!u.member && who.some((w) => w.type === u.member!.type && w.id === u.member!.id);
  // 2026-12-10 (the Warden's Resurrection): a FALLEN hero whose player leaves is marked out too, silently (no entry: it
  // was already off the board), so nobody can bring back a hero no one is there to play (Resurrection, Raise Ally).
  let marked = false;
  for (const u of s.units) if (u.down && !u.out && !u.summon && theirs(u)) { u.out = true; marked = true; }
  const gone = s.units.flatMap((u, i) => (theirs(u) && isActive(u) ? [i] : []));
  if (!gone.length) return marked;
  const holder = currentUnit(s);
  for (const i of gone) {
    s.units[i].out = true;
    log(s, { t: "out", unit: i });
    crumbleWith(s, i); // 2026-12-09: its caster gone, a summon that goes with it crumbles
  }
  checkEnd(s);
  if (holder !== undefined && gone.includes(holder)) {
    nextTurn(s, draw);
    runMonsters(s, draw);
  }
  return true;
}

/** END THE ARENA by hand. */
export function endArena(s: ArenaState): boolean {
  if (s.status !== "playing") return false;
  finish(s, "ended", "ended");
  return true;
}
