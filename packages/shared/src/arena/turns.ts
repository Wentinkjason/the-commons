// What: a new arena and its turns (moved verbatim from arena.ts in the 2026-12-07 split): startArena (the units,
// initiative, round 1), win and lose, the turn passing (effects, cooldowns, rounds, the round limit), and the monster
// rule (monsterPlan), played by runMonsters.
import { ARENA_EFFECTS } from "../arena-classes.js";
import { hexDistance, hexKey } from "./hex.js";
import { ARENA_MAPS, DEFAULT_ARENA_MAP, isArenaMapKey, scaledMonsterHp, type ArenaMapKey, type PartySize } from "./maps.js";
import type { SeatMember } from "../play.js";
import { ARENA_LIMITS, UNIT_STATS, type MonsterKind, type SummonKind } from "./units.js";
import { isActive, isSurvivor, unitHex, type ArenaHeroInput, type ArenaReason, type ArenaState, type ArenaStatus, type ArenaUnit, type Draw } from "./state.js";
import { log } from "./events.js";
import { occupancy, pathCosts, pathTo, speedOf, type PathNode } from "./pathing.js";
import { actionId, burn, canStrike, crumble, strike, targetsFrom, walk } from "./combat.js";
import { BOSS_CLOCK } from "./boss.js";
import { burningAt, newBoss } from "./boss-state.js";
import { bossComing, bossFell, bossRise, bossTurn } from "./boss-engine.js";

/**
 * Monster names: a kind met once is plain ("Ogre"); met more than once, numbered ("Goblin 1"). Exported from this file
 * only (not arena/index.ts, whose names the golden test holds) for arena-map-grid.ts's roster (Beta card #50).
 */
export function monsterNames(roster: readonly MonsterKind[]): string[] {
  const seen = new Map<MonsterKind, number>();
  return roster.map((k) => {
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    return roster.filter((x) => x === k).length > 1 ? `${UNIT_STATS[k].name} ${n}` : UNIT_STATS[k].name;
  });
}

/**
 * A new arena on `mapKey` (default the Flooded Hall): the heroes (1 to 5, in seat order) on the map's hero spawns, the
 * map's own roster for their number on its monster spawns (their HP scaled by the heroes at the start, NPCs included:
 * maps.ts PARTY_SCALING, scaledMonsterHp), initiative rolled once for every unit (d20 + its
 * bonus: higher first; ties heroes first, then the lower unit number), round 1, and the monsters before the first hero
 * already played (runMonsters). Throws on a party size outside 1..5 or a map that isn't one (the caller checks first: a
 * programming error, never a member's).
 * 2026-12-17: `opts.boss`: the map's boss comes when the last regular falls (boss-engine.ts). Off unless asked for here:
 * the API and the mock ask. `opts.breather`: a trial, asked for by the balance sim alone (boss.ts ArenaBoss.breather).
 */
export function startArena(heroes: readonly ArenaHeroInput[], draw: Draw, mapKey: ArenaMapKey = DEFAULT_ARENA_MAP, opts: { boss?: boolean; breather?: boolean } = {}): ArenaState {
  if (heroes.length < ARENA_LIMITS.heroesMin || heroes.length > ARENA_LIMITS.heroesMax) throw new Error(`arena: 1 to ${ARENA_LIMITS.heroesMax} heroes`);
  if (!isArenaMapKey(mapKey)) throw new Error("arena: no such map");
  const map = ARENA_MAPS[mapKey];
  const roster = map.roster[heroes.length as PartySize];
  const names = monsterNames(roster);
  const tally = { dealt: 0, felled: 0, healed: 0 };
  const units: ArenaUnit[] = [
    ...heroes.map((h, i): ArenaUnit => ({
      kind: h.kind, side: "hero", name: h.name,
      // 2026-12-10: an NPC has no member, ever (it is never a person's or an agent's).
      ...(h.npc ? { npc: true as const } : h.member ? { member: { type: h.member.type, id: h.member.id } } : {}),
      ...map.heroSpawns[i], hp: UNIT_STATS[h.kind].hp, ...tally,
    })),
    // 2026-12-11: the monsters' HP scales with the party (maps.ts PARTY_SCALING); `maxHp` only when it differs.
    ...roster.map((k, i): ArenaUnit => {
      const hp = scaledMonsterHp(UNIT_STATS[k].hp, heroes.length as PartySize);
      return { kind: k, side: "monster", name: names[i], ...map.monsterSpawns[i], hp, ...(hp !== UNIT_STATS[k].hp ? { maxHp: hp } : {}), ...tally, facing: 1 };
    }),
  ];
  const faces = units.map(() => draw(20) + 1);
  const mods = units.map((u) => UNIT_STATS[u.kind].init);
  const order = units.map((_, i) => i).sort((a, b) =>
    (faces[b] + mods[b]) - (faces[a] + mods[a])
    || (units[a].side === units[b].side ? 0 : units[a].side === "hero" ? -1 : 1)
    || a - b);
  const s: ArenaState = {
    v: 1, map: mapKey, status: "playing", round: 1, order, at: 0, moved: false, turns: 0, units,
    init: { faces, mods }, log: [], seq: 1, ...(opts.boss ? { boss: newBoss(mapKey, opts.breather) } : {}),
  };
  log(s, { t: "start" });
  runMonsters(s, draw);
  return s;
}

// ---------------------------------------------------------------- turns

/** Win or lose by who is still standing. */
export function checkEnd(s: ArenaState): void {
  if (s.status !== "playing") return;
  const clear = s.units.every((u) => u.side !== "monster" || !isActive(u));
  // 2026-12-17: with a boss still to come, the last regular's fall is its cue, never the win.
  const boss = s.boss && (s.boss.status === "waiting" || s.boss.status === "coming");
  if (clear && !boss) { bossFell(s); finish(s, "won", "cleared"); }
  // 2026-12-09: a summoned unit is never a survivor: the match ends when the last REAL hero is down, skeletons or not.
  else if (!s.units.some(isSurvivor)) finish(s, "lost", "fallen");
  else if (clear && s.boss?.status === "waiting") bossComing(s);
}

// ---------------------------------------------------------------- a unit added mid-fight (2026-12-09)

/** What a summoning rule asks the engine for (arena-classes.ts calls it through ArenaApi.summon). */
export interface SummonSpec {
  kind: SummonKind;
  /** Its caster (the unit whose turn it is). */
  by: number;
  /** The fallen unit it rises from: it stands on that unit's hex. */
  of: number;
  ability: string;
  control: "caster" | "player";
  /** Its name; absent: its kind's ("Skeleton"; "Skeleton 2" for a second of that kind). */
  name?: string;
  /** `player` control: the member who plays it. */
  member?: SeatMember;
  /** `caster` control: activations left at the end of its caster's turns. */
  acts?: number;
  withCaster?: boolean;
}

/**
 * THE hook for a unit added mid-fight (the spec's "a unit added mid-fight, as the Necromancer's skeleton would"): a new
 * unit on its caster's side, on the fallen `of`'s hex, appended to `units` (so every unit number before it stays), and
 * one `summon` log entry. Who drives it (ArenaSummon): `caster`, no slot (activate, and endOfTurn at its caster's turn's
 * end); `player`, it takes `of`'s slot in the order, moved up to right after its caster for this round when that slot
 * is still ahead (so it acts now, never twice a round), the slot put back when the round turns (nextTurn).
 * Returns its unit number.
 */
export function summon(s: ArenaState, spec: SummonSpec): number {
  const caster = s.units[spec.by];
  const from = s.units[spec.of];
  const i = s.units.length;
  const same = s.units.filter((u) => u.kind === spec.kind).length;
  const st = UNIT_STATS[spec.kind];
  const unit: ArenaUnit = {
    kind: spec.kind, side: caster.side, name: spec.name ?? (same ? `${st.name} ${same + 1}` : st.name),
    ...(spec.member ? { member: { type: spec.member.type, id: spec.member.id } } : {}),
    // 2026-12-10: a fallen NPC's risen skeleton is the server's to play too (npc.ts driveNpcs).
    ...(from.npc && spec.control === "player" && !spec.member ? { npc: true as const } : {}),
    q: from.q, r: from.r, hp: st.hp, dealt: 0, felled: 0, healed: 0,
    ...(from.facing !== undefined ? { facing: from.facing } : {}),
    summon: {
      by: spec.by, ability: spec.ability, of: spec.of, control: spec.control,
      ...(spec.acts !== undefined ? { acts: spec.acts } : {}), ...(spec.control === "caster" ? { fresh: true as const } : {}),
      ...(spec.withCaster ? { withCaster: true as const } : {}),
    },
  };
  s.units.push(unit);
  if (spec.control === "player") {
    const pos = s.order.indexOf(spec.of);
    if (pos >= 0) {
      s.order[pos] = i;
      if (pos > s.at) { // its slot is still ahead this round: it goes right after its caster now, its slot skipped
        s.order.splice(pos, 1);
        s.order.splice(s.at + 1, 0, i);
        unit.summon!.home = pos;
      }
    } else s.order.push(i); // never with a hero (every unit startArena made is in the order); kept total
  }
  log(s, { t: "summon", unit: i, by: spec.by, of: spec.of, at: { q: from.q, r: from.r }, ability: spec.ability, action: actionId(spec.ability) });
  return i;
}

/**
 * A turn that ends by an action (2026-12-09): each caster-driven summon of that unit acts once (activate) and spends one
 * of its `acts`, crumbling at 0; the turn it was raised on doesn't count (`fresh`).
 */
export function endOfTurn(s: ArenaState, unit: number, draw: Draw): void {
  s.units.forEach((u, i) => {
    const m = u.summon;
    if (!m || m.control !== "caster" || m.by !== unit || !isActive(u)) return;
    if (m.fresh) { delete m.fresh; return; }
    activate(s, i, draw);
    m.acts = (m.acts ?? 1) - 1;
    if (m.acts <= 0) crumble(s, i);
  });
  if (burningAt(s, s.units[unit])) burn(s, unit); // 2026-12-17: its turn ended in the fire
}

export function finish(s: ArenaState, result: Exclude<ArenaStatus, "playing">, reason: ArenaReason): void {
  s.status = result;
  s.reason = reason;
  if (s.boss) s.boss.marks = []; // 2026-12-17: nothing lands after the end
  log(s, { t: "end", result, reason });
}

/**
 * The turn passes to the next active unit in the order (past the last: round + 1, a boss that was coming rises; past the
 * last round, 20 or 30 with a boss up: lost on time). Every
 * pass is one turn (s.turns), so the table's turn number moves and a stale move or action is refused.
 */
export function nextTurn(s: ArenaState, draw: Draw): void {
  if (s.status !== "playing") return;
  // Arena v2: the turn that ends takes its own-turn effects with it (Pinned), and its bonus and extra move.
  const ending = s.units[s.order[s.at]];
  if (ending?.effects) {
    ending.effects = ending.effects.flatMap((e) => {
      if (ARENA_EFFECTS[e.kind]?.lasts !== "own") return [e];
      if (e.fresh) { const { fresh: _f, ...rest } = e; return [rest]; } // put on this turn: this end doesn't count
      const left = (e.turns ?? 1) - 1;
      return left > 0 ? [{ ...e, turns: left }] : [];
    });
    if (!ending.effects.length) delete ending.effects;
  }
  delete s.bonus;
  delete s.extraMove;
  for (let tries = 0; tries <= s.order.length; tries++) {
    s.at += 1;
    if (s.at >= s.order.length) {
      s.at = 0;
      s.round += 1;
      // 2026-12-09: a player's summon moved up last round goes back to its own slot.
      s.units.forEach((u, i) => {
        if (u.summon?.home === undefined) return;
        const home = u.summon.home;
        delete u.summon.home;
        const k = s.order.indexOf(i);
        if (k < 0) return;
        s.order.splice(k, 1);
        s.order.splice(home, 0, i);
      });
      // 2026-12-10: a hero resurrected last round has its turns back from this one.
      for (const u of s.units) delete u.waking;
      // 2026-12-17: a boss that was coming rises now, and the clock gains its rounds first (so it comes even after the last).
      const rising = s.boss?.status === "coming";
      if (rising) s.roundLimit = (s.roundLimit ?? ARENA_LIMITS.roundLimit) + BOSS_CLOCK;
      const limit = s.roundLimit ?? ARENA_LIMITS.roundLimit;
      if (s.round > limit) {
        s.round = limit;
        finish(s, "lost", "time");
        s.turns += 1;
        return;
      }
      log(s, { t: "round" });
      if (rising) bossRise(s, draw);
    }
    const u = s.units[s.order[s.at]];
    if (isActive(u) && !u.waking) break; // a hero resurrected this round waits for the next
  }
  s.moved = false;
  s.turns += 1;
  beginTurn(s, s.order[s.at]);
}

/**
 * Arena v2: a unit's turn begins: its cooldowns count down one, and the effects it gave that last "until the giver's
 * next turn" (Mark, Elixir) end, on every unit.
 */
function beginTurn(s: ArenaState, unit: number): void {
  const u = s.units[unit];
  if (!u || !isActive(u)) return;
  if (u.cooldowns) {
    for (const k of Object.keys(u.cooldowns)) if (--u.cooldowns[k] <= 0) delete u.cooldowns[k];
    if (!Object.keys(u.cooldowns).length) delete u.cooldowns;
  }
  for (const x of s.units) {
    if (!x.effects) continue;
    x.effects = x.effects.filter((e) => !(e.by === unit && ARENA_EFFECTS[e.kind]?.lasts === "giver"));
    if (!x.effects.length) delete x.effects;
  }
}

/** While it is a monster's turn (or a gone unit's), play it and pass on, until a hero's turn or the end. */
export function runMonsters(s: ArenaState, draw: Draw): void {
  for (let guard = 0; s.status === "playing" && guard < 10_000; guard++) {
    const u = s.order[s.at];
    if (!isActive(s.units[u])) { nextTurn(s, draw); continue; }
    if (s.units[u].side === "hero") return;
    if (s.boss?.unit === u) bossTurn(s, draw);
    else monsterTurn(s, u, draw);
    checkEnd(s);
    nextTurn(s, draw);
  }
}

/**
 * What a monster will do (the monster rule, without dice): its target, and where it walks first (null: it stays).
 * Exported for the tests and the text board; monsterTurn carries it out. `avoid` (2026-12-17): hexes it neither enters nor
 * stays on (a boss must not stand on the prop the heroes need).
 */
export function monsterPlan(s: ArenaState, m: number, avoid?: ReadonlySet<string>): { target?: number; to: PathNode | null } {
  const me = s.units[m];
  // Arena v2: a vanished hero isn't a monster's to go for (the owner's Vanish). 2026-12-11: the same rule walks a Borrow
  // Bones skeleton (a hero-side unit) toward the monsters (activate), so "heroes" here is the other side.
  const heroes = s.units.flatMap((u, i) => (u.side !== me.side && isActive(u)
    && !(me.side === "monster" && (u.effects ?? []).some((e) => ARENA_EFFECTS[e.kind]?.untargetable)) ? [i] : []));
  if (!heroes.length) return { to: null };
  const costs = pathCosts(s, m, Infinity, false, avoid);
  const occ = occupancy(s);
  const endable = (k: string) => !avoid?.has(k) && (!occ.has(k) || occ.get(k) === m);
  // The cheapest attack position for each hero (a hex it may stand on, from which that hero is in its reach).
  let best: { target: number; node: PathNode } | undefined;
  for (const h of heroes) {
    let mine: PathNode | undefined;
    for (const [k, node] of costs) {
      if (!endable(k) || !canStrike(s, m, h, node.hex)) continue;
      if (!mine || node.cost < mine.cost || (node.cost === mine.cost && hexKey(node.hex) < hexKey(mine.hex))) mine = node;
    }
    if (!mine) continue;
    const better = !best || mine.cost < best.node.cost
      || (mine.cost === best.node.cost && (s.units[h].hp < s.units[best.target].hp || (s.units[h].hp === s.units[best.target].hp && h < best.target)));
    if (better) best = { target: h, node: mine };
  }
  const speed = speedOf(s, m); // arena v2: a pinned monster walks 2 hexes less
  if (best) {
    if (best.node.cost === 0) return { target: best.target, to: null };
    // Walk the path toward it as far as the speed allows, ending on a hex nobody stands on.
    const path = pathTo(costs, hexKey(best.node.hex));
    let stop: PathNode | null = null;
    for (const n of path) if (n.cost > 0 && n.cost <= speed && endable(hexKey(n.hex))) stop = n;
    return { target: best.target, to: stop };
  }
  // No attack position anywhere: close in on the nearest hero (by hexes; ties lower HP, then lower number).
  const near = heroes.slice().sort((a, b) =>
    hexDistance(unitHex(me), unitHex(s.units[a])) - hexDistance(unitHex(me), unitHex(s.units[b]))
    || s.units[a].hp - s.units[b].hp || a - b)[0];
  const goal = unitHex(s.units[near]);
  let stop: PathNode | null = null;
  let bestD = hexDistance(unitHex(me), goal);
  for (const [k, node] of costs) {
    if (node.cost === 0 || node.cost > speed || !endable(k)) continue;
    const d = hexDistance(node.hex, goal);
    const tie = stop !== null && d === bestD && (node.cost < stop.cost || (node.cost === stop.cost && k < hexKey(stop.hex)));
    if (d < bestD || tie) { bestD = d; stop = node; }
  }
  return { to: stop };
}

/**
 * One activation of a caster-driven summon (2026-12-09, Borrow Bones' skeleton). Since the owner's word 12/11 ("the
 * skeletons should have regular movement range like everything else... the same mobility as essentially a rogue") it
 * first walks by the monster rule's plan (monsterPlan, its foes the monsters): toward the cheapest foe to reach, up to
 * its speed (5, the Rogue's); then it strikes a foe it can reach (the lowest HP, then the lowest unit number), or with
 * none it guards and the activation is spent all the same.
 */
export function activate(s: ArenaState, unit: number, draw: Draw): void {
  if (s.status !== "playing" || !isActive(s.units[unit])) return;
  const plan = monsterPlan(s, unit);
  if (plan.to) walk(s, unit, plan.to);
  if (!isActive(s.units[unit])) return; // 2026-12-17: the fire it walked through felled it
  const foes = targetsFrom(s, unit).sort((a, b) => s.units[a].hp - s.units[b].hp || a - b);
  if (foes.length) strike(s, unit, foes[0], draw);
  else log(s, { t: "wait", unit, action: "guard" });
  if (burningAt(s, s.units[unit])) burn(s, unit); // 2026-12-17: its activation is its turn, and it ended in the fire
}

function monsterTurn(s: ArenaState, m: number, draw: Draw): void {
  const plan = monsterPlan(s, m);
  if (plan.to) walk(s, m, plan.to);
  if (plan.target !== undefined && canStrike(s, m, plan.target)) strike(s, m, plan.target, draw);
  else if (!plan.to) log(s, { t: "wait", unit: m, action: "wait" });
}
