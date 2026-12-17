// What: HEX-ARENA-SPEC (docs/HEX-ARENA-SPEC.md), the web's arena calls: a seat at the table with its hero (POST
// /tables/:tid/seats, PATCH /tables/:tid/seats/me), the arena read (GET /tables/:tid/arena), START, MOVE, ACT and END
// (apps/api/src/tabletop/arena.ts). CommonsApi extends ArenaApi; httpArena is the real half, api/mock-arena.ts the mock's.
// Why: one interface for both halves, as every slice does (client.ts). Every write answers the TableView (which carries
// the arena), as T2a's table writes do, so the page takes one shape from a write and from `game.state`.
// How to tell it works: api/arena.test.ts (paths and bodies); e2e/arena.mjs against the real API and in mock mode.
// 2026-12-05 (the arena contest): START's body carries the map picked (`map`, one of ARENA_MAP_KEYS).
// What makes it stale: an editor or a level shelf, campaigns, T2b's own seat controls (they share these two calls).
import type {
  ArenaActRequest, ArenaMoveRequest, ArenaRead, ArenaStartRequest, RenameSeatRequest, TableView, TakeSeatRequest,
} from "@commons/shared";

export interface ArenaApi {
  /** POST /tables/:tid/seats: sit down (with a hero, optionally). */
  takeSeat(tid: string, req: TakeSeatRequest): Promise<TableView>;
  /** PATCH /tables/:tid/seats/me: rename my character or pick my hero. */
  updateMySeat(tid: string, req: RenameSeatRequest): Promise<TableView>;
  /** GET /tables/:tid/arena: the newest arena, its text board, the legal options, my hero. */
  getArena(tid: string): Promise<ArenaRead>;
  /** POST /tables/:tid/arena {map?}: START (people only), on the map picked (2026-12-05; left out, the Flooded Hall). */
  startArena(tid: string, req?: ArenaStartRequest): Promise<TableView>;
  arenaMove(tid: string, req: ArenaMoveRequest): Promise<TableView>;
  arenaAct(tid: string, req: ArenaActRequest): Promise<TableView>;
  /** POST /tables/:tid/arena/end: END (the GM, the owner, a mod or who started it). */
  endArena(tid: string): Promise<TableView>;
}

type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;
const enc = encodeURIComponent;

/** The real half; `request` is client.ts's. */
export function httpArena(request: Requester): ArenaApi {
  return {
    takeSeat: (tid, req) => request("POST", `/tables/${enc(tid)}/seats`, req),
    updateMySeat: (tid, req) => request("PATCH", `/tables/${enc(tid)}/seats/me`, req),
    getArena: (tid) => request("GET", `/tables/${enc(tid)}/arena`),
    // 2026-12-10: and `npcs` when given (the START seat picker's NPCs; left out, the API keeps the last arena's).
    startArena: (tid, req) => request("POST", `/tables/${enc(tid)}/arena`, {
      ...(req?.map ? { map: req.map } : {}), ...(req?.npcs !== undefined ? { npcs: req.npcs } : {}),
      ...(req?.boss !== undefined ? { boss: req.boss } : {}), // 2026-12-17: left out, the map's boss comes
    }),
    arenaMove: (tid, req) => request("POST", `/tables/${enc(tid)}/arena/move`, req),
    arenaAct: (tid, req) => request("POST", `/tables/${enc(tid)}/arena/act`, req),
    endArena: (tid) => request("POST", `/tables/${enc(tid)}/arena/end`, {}),
  };
}
