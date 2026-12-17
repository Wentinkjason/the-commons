// What: what the arena emits (moved verbatim from arena.ts in the 2026-12-07 split): the log entries' shapes, the one
// writer of the log (log: numbered, capped at ARENA_LIMITS.logMax), and the stored lines a write's new entries become
// (arenaLineSystems).
import type { StoredSystemLine } from "../index.js"; // type only: index re-exports the arena
import type { Hex } from "./hex.js";
import { ARENA_LIMITS } from "./units.js";
import type { ArenaReason, ArenaState, ArenaStatus } from "./state.js";
import type { BossLogEntry } from "./boss.js";

export type ArenaLogEntry =
  // 2026-12-17: what a boss fight adds (boss.ts).
  | BossLogEntry
  | { n: number; t: "start"; round: number }
  | { n: number; t: "round"; round: number }
  // Arena v2: `how` for a move that isn't the turn's walk: a `shove` (the engine's shove; no class uses it now), a `dash`, a `blink`.
  | { n: number; t: "move"; round: number; unit: number; from: Hex; to: Hex; cost: number; how?: string }
  // `amount` is what the target took (never past its HP); `damage` (a hit or a crit, states from 2026-12-05 on) is what
  // the hit carried before that cap, so a natural 20 on a goblin with 2 HP left reads "critical hit for 8 (it had 2)".
  // Arena v2: `ability`, the ability the roll was (absent: a plain attack or heal); `meant`, the hero a monster's attack
  // was meant for when a guarding effect took it (the engine's hook; no class uses it now).
  // Card #23 (2026-12-06, for the animations): `action` on every entry an action makes (attack, heal, ability, area,
  // wait), the id the client picks its effect by: a plain attack its class's ("attack"; the wizard's "firebolt", the
  // ranger's "shot", the alchemist's "vial"; every monster's "attack"), a heal "heal", an ability its key ("bash",
  // "flask", "aimed"), a bonus ability "bonus:" and its key ("bonus:secondwind", "bonus:dash"), a wait "wait". Absent on
  // entries from before.
  // `block`: the target's Raise Shield die (a d20, 11+ blocks), rolled when the attack would have hit; outcome `blocked`.
  // 2026-12-10 (the Warden): `absorbed`, the part of a hit's damage a Bubble took (`amount` is what got through); `meant`
  // is also set when a Guard took the hit: the roll was against the guarded hero, the damage landed on its Warden.
  | { n: number; t: "attack"; round: number; unit: number; target: number; face: number; mod: number; versus: number; outcome: "hit" | "miss" | "crit" | "blocked"; amount: number; hp: number; damage?: number; ability?: string; meant?: number; action?: string; block?: number; behind?: true; absorbed?: number }
  | { n: number; t: "heal"; round: number; unit: number; target: number; face: number; mod: number; amount: number; hp: number; ability?: string; action?: string }
  // Arena v2: an ability that rolls nothing (Raise Shield, Vanish, Dash, Blink, Mark).
  | { n: number; t: "ability"; round: number; unit: number; ability: string; target?: number; action?: string }
  // Card #23: an area effect (Fireburst, Fire Flask), logged before its rolls: its centre hex, its radius in hexes, and
  // every unit it caught (`hit`, unit numbers; each then has its own attack entry).
  // Arena v2 (the owner's Intercept): two units traded hexes: `unit` went `from` its hex `to` the `other`'s, the other the
  // reverse.
  | { n: number; t: "swap"; round: number; unit: number; other: number; from: Hex; to: Hex; ability: string; action: string }
  | { n: number; t: "area"; round: number; unit: number; ability: string; action: string; center: Hex; radius: number; hit: number[] }
  | { n: number; t: "wait"; round: number; unit: number; action?: string }
  // 2026-12-09 (the Necromancer): a unit added mid-fight. `unit` the new unit, `by` its caster, `of` the fallen it rose
  // from, `at` its hex (the fallen's), `ability` the raise. `crumble` on a down: a summon that fell apart (its time
  // up, its caster down or gone, or replaced), not felled by a blow.
  | { n: number; t: "summon"; round: number; unit: number; by: number; of: number; at: Hex; ability: string; action: string }
  // 2026-12-10 (the Warden's Resurrection): a fallen hero stands again as itself: `unit` the hero, `by` who brought it
  // back, `hp` what it rose with; its turns come back from the next round.
  | { n: number; t: "rise"; round: number; unit: number; by: number; ability: string; action: string; hp: number }
  | { n: number; t: "down"; round: number; unit: number; crumble?: true }
  | { n: number; t: "out"; round: number; unit: number }
  | { n: number; t: "end"; round: number; result: Exclude<ArenaStatus, "playing">; reason: ArenaReason };

export function log(s: ArenaState, e: Record<string, unknown>): void {
  s.log.push({ n: s.seq++, round: s.round, ...e } as ArenaLogEntry);
  if (s.log.length > ARENA_LIMITS.logMax) s.log.splice(0, s.log.length - ARENA_LIMITS.logMax);
}

// ---------------------------------------------------------------- the stored lines

/**
 * The stored lines (StoredSystemLine's `system`) for the log entries a write added: the start (every initiative d20 and
 * bonus), every roll (an attack's d20 and `versus`, a heal's d4), the end, and (2026-12-05) right after the end its
 * tally (`arena.tally`: each hero's felled, dealt and healed). 2026-12-17: a boss's moments (`arena.boss`: it is coming, it
 * rose, each phase, its fall). Moves and waits post none. The API's one
 * writer (tabletop/arena.ts) and the web's mock both build them here, so they are the same lines.
 */
export function arenaLineSystems(tableId: string, arenaId: string, s: ArenaState, added: readonly ArenaLogEntry[]): StoredSystemLine[] {
  const out: StoredSystemLine[] = [];
  for (const e of added) {
    if (e.t === "start") out.push({ kind: "arena.started", tableId, arenaId, count: s.units.length, faces: [...s.init.faces], mods: [...s.init.mods] });
    else if (e.t === "attack") {
      out.push({
        // Raise Shield's die, when one was rolled, is the line's second face (outcome `blocked` when it blocked).
        kind: "arena.roll", tableId, arenaId, unit: e.unit, target: e.target, faces: e.block !== undefined ? [e.face, e.block] : [e.face], mods: [e.mod], outcome: e.outcome, amount: e.amount, hp: e.hp, versus: e.versus,
        // 2026-12-05: the hit before the cap; only on a hit or a crit (2026-12-09: a `blocked` entry carried `damage: 0`, in
        // states saved before the engine's fix too, and its line was refused: systemLineOf, the act a 500, its dice re-rolled).
        ...((e.outcome === "hit" || e.outcome === "crit") && e.damage !== undefined ? { damage: e.damage } : {}),
        ...(e.ability ? { ability: e.ability } : {}), // arena v2: the ability the roll was
      });
    } else if (e.t === "heal") {
      out.push({
        kind: "arena.roll", tableId, arenaId, unit: e.unit, target: e.target, faces: [e.face], mods: [e.mod], outcome: "heal", amount: e.amount, hp: e.hp,
        ...(e.ability ? { ability: e.ability } : {}),
      });
    } else if (e.t === "ability") {
      // Card #24: an ability that rolls nothing says so in the room.
      out.push({ kind: "arena.ability", tableId, arenaId, unit: e.unit, ability: e.ability, ...(e.target !== undefined ? { target: e.target } : {}) });
    } else if (e.t === "summon") {
      // 2026-12-09: a raise rolls nothing, so it says so as an ability line: the caster, the raise, the fallen it raised.
      out.push({ kind: "arena.ability", tableId, arenaId, unit: e.by, ability: e.ability, target: e.of });
    } else if (e.t === "rise") {
      // 2026-12-10: a resurrection rolls nothing: an ability line (the Warden, Resurrection, the hero it brought back).
      out.push({ kind: "arena.ability", tableId, arenaId, unit: e.by, ability: e.ability, target: e.unit });
    } else if (e.t === "swap") {
      out.push({ kind: "arena.ability", tableId, arenaId, unit: e.unit, ability: e.ability, target: e.other });
    } else if (e.t === "boss") {
      out.push({ kind: "arena.boss", tableId, arenaId, boss: e.boss, beat: e.beat, count: e.round });
    } else if (e.t === "phase") {
      out.push({ kind: "arena.boss", tableId, arenaId, boss: e.boss, beat: e.phase === 3 ? "phase3" : "phase2", count: e.round });
    } else if (e.t === "end") {
      out.push({ kind: "arena.ended", tableId, arenaId, result: e.result, count: e.round });
      // 2026-12-05 (Juno in Ren's Place, ticket d-20261205-232539): one end-of-game line right after it, each hero's
      // tally by unit number (the heroes are units 0 to n - 1: startArena puts them first), numbers only.
      // A summoned unit (2026-12-09) is never in it: it is appended after the monsters, and what it does is credited to
      // the hero it belongs to (combat.ts strike).
      const heroes = s.units.filter((u) => u.side === "hero" && !u.summon);
      out.push({
        kind: "arena.tally", tableId, arenaId, count: e.round,
        felled: heroes.map((u) => u.felled), dealt: heroes.map((u) => u.dealt), healed: heroes.map((u) => u.healed),
      });
    }
  }
  return out;
}
