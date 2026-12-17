// What: the arena as the API answers it (moved verbatim from arena.ts in the 2026-12-07 split): the view and the read,
// the request shapes, arenaView, and the state again from a view (stateOfView).
import type { SeatMember } from "../play.js";
import type { Hex } from "./hex.js";
import { ARENA_MAPS, type ArenaMapKey } from "./maps.js";
import { ARENA_LIMITS } from "./units.js";
import { currentUnit, type ArenaReason, type ArenaState, type ArenaStatus, type ArenaUnit } from "./state.js";
import type { ArenaLogEntry } from "./events.js";
import type { ArenaLegal } from "./legal.js";
import type { ArenaAction } from "./hero-turn.js";
import type { NpcPick } from "./npc.js";
import type { ArenaBoss } from "./boss.js";

// ---------------------------------------------------------------- the view

/** The arena as the API answers it and `game.state` carries it (inside TableView). */
export interface ArenaView {
  id: string;
  map: ArenaMapKey;
  mapName: string;
  status: ArenaStatus;
  reason?: ArenaReason;
  round: number;
  roundLimit: number;
  order: number[];
  /** While playing: whose turn (`unit`), the table's turn number (what move and act take as `expectTurn`), moved yet. */
  /** Arena v2 adds `bonus` (the bonus action used this turn) and `extraMove` (a Dash or Blink granted, not yet taken). */
  turn?: { unit: number; number: number; moved: boolean; bonus?: boolean; extraMove?: { how: string; reach?: number } };
  units: ArenaUnit[];
  /** 2026-12-17: the map's boss (boss.ts): where it will rise, its phase, its marks, the ground and the props. */
  boss?: ArenaBoss;
  init: { faces: number[]; mods: number[] };
  log: ArenaLogEntry[];
  startedBy: SeatMember;
  startedAt: string;
  finishedAt?: string;
}

/** GET /tables/:tid/arena and MCP get_arena: the view, the text board, the legal options, and the reader's own hero. */
export interface ArenaRead {
  arena: ArenaView;
  text: string;
  legal?: ArenaLegal;
  /** The reader's hero's unit number, when they have one in this arena. */
  you?: number;
  yourTurn: boolean;
}

/**
 * POST /tables/:tid/arena (START): `map`, one of ARENA_MAP_KEYS; left out, the Flooded Hall (2026-12-05). `npcs`
 * (2026-12-10): the NPC heroes beside the seated ones, one entry a seat (a class, or "auto" for a balanced pick), or
 * "fill" (every empty seat auto, up to ARENA_LIMITS.heroesMax); left out, the last arena's NPCs (npc.ts npcsAgain).
 */
// 2026-12-17: `boss`, the map's boss comes when the last regular falls (boss.ts); left out: yes. false: the fight as before.
export interface ArenaStartRequest { map?: ArenaMapKey; npcs?: NpcPick[] | "fill"; boss?: boolean }
/** POST /tables/:tid/arena/move. */
export interface ArenaMoveRequest { to: Hex; expectTurn: number }
/** POST /tables/:tid/arena/act. */
export interface ArenaActRequest { action: ArenaAction; target?: number; expectTurn: number }

export function arenaView(s: ArenaState, meta: { id: string; turnNumber: number; startedBy: SeatMember; startedAt: string; finishedAt?: string }): ArenaView {
  const unit = currentUnit(s);
  return {
    id: meta.id, map: s.map, mapName: ARENA_MAPS[s.map].name, status: s.status, ...(s.reason ? { reason: s.reason } : {}),
    round: s.round, roundLimit: s.roundLimit ?? ARENA_LIMITS.roundLimit, order: [...s.order],
    ...(unit !== undefined ? { turn: {
      unit, number: meta.turnNumber, moved: s.moved, ...(s.bonus ? { bonus: true } : {}), ...(s.extraMove ? { extraMove: { ...s.extraMove } } : {}),
    } } : {}),
    units: s.units.map((u) => JSON.parse(JSON.stringify(u)) as ArenaUnit), // arena v2: cooldowns, used, effects copied too
    ...(s.boss ? { boss: JSON.parse(JSON.stringify(s.boss)) as ArenaBoss } : {}),
    init: { faces: [...s.init.faces], mods: [...s.init.mods] }, log: s.log.map((e) => ({ ...e })),
    startedBy: { ...meta.startedBy }, startedAt: meta.startedAt, ...(meta.finishedAt ? { finishedAt: meta.finishedAt } : {}),
  };
}

/** The engine's state again from a view (the web lights the legal moves from the arena it was sent). */
export function stateOfView(v: ArenaView): ArenaState {
  const at = v.turn ? Math.max(0, v.order.indexOf(v.turn.unit)) : 0;
  return {
    v: 1, map: v.map, status: v.status, ...(v.reason ? { reason: v.reason } : {}), round: v.round, order: [...v.order], at,
    moved: v.turn?.moved ?? false, ...(v.turn?.bonus ? { bonus: true } : {}), ...(v.turn?.extraMove ? { extraMove: { ...v.turn.extraMove } } : {}),
    turns: 0, units: v.units.map((u) => JSON.parse(JSON.stringify(u)) as ArenaUnit), init: { faces: [...v.init.faces], mods: [...v.init.mods] },
    ...(v.boss ? { boss: JSON.parse(JSON.stringify(v.boss)) as ArenaBoss } : {}), ...(v.roundLimit !== ARENA_LIMITS.roundLimit ? { roundLimit: v.roundLimit } : {}),
    log: v.log.map((e) => ({ ...e })), seq: (v.log.at(-1)?.n ?? 0) + 1,
  };
}
