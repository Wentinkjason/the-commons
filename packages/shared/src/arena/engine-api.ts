// What: the engine's hands for the classes (moved verbatim from arena.ts in the 2026-12-07 split): the ArenaApi every
// class rule and bot in arena-classes.ts gets, and one bot turn.
import { ARENA_EFFECTS, HERO_CLASSES, type ArenaApi, type HeroKind } from "../arena-classes.js";
import { hexDistance, hexKey, type Hex } from "./hex.js";
import { TILE_COST, lineOfSight, tileAt } from "./maps.js";
import { currentUnit, isActive, mapOf, statsOf, unitHex, type ArenaState, type Draw } from "./state.js";
import { isHeroKind } from "./units.js";
import { log } from "./events.js";
import { occupancy } from "./pathing.js";
import { actionId, burn, canStrike, crumble, heal, resurrect, strike, targetsFrom, walk } from "./combat.js";
import { activate, summon } from "./turns.js";
import { actHero, moveHero } from "./hero-turn.js";
import { legalFor } from "./legal.js";
import { burningAt } from "./boss-state.js";
import { bossBotTurn } from "./boss-bots.js";

// ---------------------------------------------------------------- the engine's hands for the classes (arena v2)

/** One open hex straight past `t` from `from` (a shove), or undefined. */
function shoveTo(s: ArenaState, from: number, t: number): Hex | undefined {
  const a = unitHex(s.units[from]);
  const b = unitHex(s.units[t]);
  if (hexDistance(a, b) !== 1) return undefined;
  const to = { q: b.q + (b.q - a.q), r: b.r + (b.r - a.r) };
  const tile = tileAt(mapOf(s), to);
  if (tile === undefined || TILE_COST[tile] === null || occupancy(s).has(hexKey(to))) return undefined;
  return to;
}

/** The simple hero's move (the bots' base): only when nothing is in reach; to the first lit hex with a target, else nearer the nearest monster. */
export function simpleMove(s: ArenaState, me: number, legal = legalFor(s), draw?: Draw): void {
  if (!legal || legal.attack.length || !legal.moves.length) return;
  const withTarget = legal.moves.find((m) => m.targets.length);
  const monsters = s.units.flatMap((u, i) => (u.side === "monster" && isActive(u) ? [i] : []));
  if (!monsters.length) return;
  const near = (h: Hex) => Math.min(...monsters.map((m) => hexDistance(h, s.units[m])));
  const to = withTarget ?? legal.moves.slice().sort((a, b) => near(a) - near(b) || a.cost - b.cost)[0];
  if (withTarget || near(to) < near(s.units[me])) {
    const no = moveHero(s, me, to, draw);
    if (no) throw new Error(`bot move: ${no}`);
  }
}

/** The ArenaApi the classes' rules and bots get (arena-classes.ts): the engine's own functions, with this draw. */
export function engineApi(draw: Draw): ArenaApi {
  const api: ArenaApi = {
    draw,
    dist: hexDistance,
    sees: (s, a, b) => lineOfSight(mapOf(s), a, b),
    open: (s, h) => { const t = tileAt(mapOf(s), h); return t !== undefined && TILE_COST[t] !== null; },
    at: (s, h) => occupancy(s).get(hexKey(h)),
    active: isActive,
    stats: statsOf,
    // 2026-12-09: summoned units are left out: no class heals, swaps with or counts one as a hero.
    side: (s, side) => s.units.flatMap((u, i) => (u.side === side && isActive(u) && !u.summon ? [i] : [])),
    canStrike,
    targetsFrom,
    strike: (s, a, t, o) => strike(s, a, t, draw, o),
    heal: (s, h, t, die, plus, ability) => heal(s, h, t, draw, die, plus, ability),
    addEffect(s, holder, kind, by, turns, pool) {
      const u = s.units[holder];
      // Card #24: an own-turn effect put on its holder during the holder's own turn is `fresh`: the end of that turn
      // doesn't count, so `turns` is the holder's NEXT turns (Raise Shield 4: the monsters' next 4 rounds).
      const fresh = ARENA_EFFECTS[kind]?.lasts === "own" && currentUnit(s) === holder;
      u.effects = [...(u.effects ?? []).filter((e) => e.kind !== kind), {
        kind, by, ...(turns !== undefined ? { turns } : {}), ...(fresh ? { fresh: true } : {}), ...(pool !== undefined ? { pool } : {}),
      }];
    },
    resurrect: (s, unit, by, ability, hp) => resurrect(s, unit, by, ability, hp),
    shove(s, from, t) {
      const to = shoveTo(s, from, t);
      if (to) walk(s, t, { hex: to, cost: 0 }, "shove");
    },
    swap(s, a, b, ability) {
      const ua = s.units[a], ub = s.units[b];
      const from = unitHex(ua), to = unitHex(ub);
      ua.q = to.q; ua.r = to.r; ub.q = from.q; ub.r = from.r;
      log(s, { t: "swap", unit: a, other: b, from, to, ability, action: actionId(ability) });
      for (const i of [a, b]) if (burningAt(s, s.units[i])) burn(s, i); // 2026-12-17: swapped into the fire
    },
    grantMove(s, how, reach) { s.extraMove = { how, ...(reach !== undefined ? { reach } : {}) }; },
    note(s, unit, ability, target) { log(s, { t: "ability", unit, ability, ...(target !== undefined ? { target } : {}), action: actionId(ability) }); },
    area(s, unit, ability, centre, radius, hit) {
      log(s, { t: "area", unit, ability, action: actionId(ability), center: { q: centre.q, r: centre.r }, radius, hit: [...hit] });
    },
    summon: (s, spec) => summon(s, spec),
    activate: (s, unit) => activate(s, unit, draw),
    crumble,
    legal: (s) => legalFor(s)!,
    move(s, me, to) { const no = moveHero(s, me, to, draw); if (no) throw new Error(`bot move: ${no}`); },
    act(s, me, action, target) { const no = actHero(s, me, action, target, draw); if (no) throw new Error(`bot ${action}: ${no}`); },
    simpleMove: (s, me) => simpleMove(s, me, legalFor(s), draw),
    weakest: (s, ts) => ts.slice().sort((a, b) => s.units[a].hp - s.units[b].hp || a - b)[0],
  };
  return api;
}

/** One hero turn played by its class's bot (arena v2: the balance runs, the tests' whole games, the mock's agents). */
export function playBotTurn(s: ArenaState, draw: Draw): void {
  const me = currentUnit(s);
  if (me === undefined || s.units[me].side !== "hero") return;
  const api = engineApi(draw);
  // 2026-12-17: with a boss on the board (coming or up) the turn goes through one wrapper first (boss-bots.ts).
  if (s.boss && (s.boss.status === "coming" || s.boss.status === "up")) return bossBotTurn(api, s, me, (a) => classTurn(a, s, me));
  classTurn(api, s, me);
}

/** The class's own bot, or the simple hero for a kind with no class. */
function classTurn(api: ArenaApi, s: ArenaState, me: number): void {
  const cls = isHeroKind(s.units[me].kind) ? HERO_CLASSES[s.units[me].kind as HeroKind] : undefined;
  if (cls) return cls.bot(api, s, me);
  // 2026-12-09: a unit with no class (a risen skeleton) plays the simple hero: move if nothing is in reach, then strike
  // the weakest in reach, else wait.
  api.simpleMove(s, me);
  const now = api.legal(s).attack;
  api.act(s, me, now.length ? "attack" : "wait", now.length ? api.weakest(s, now) : undefined);
}
