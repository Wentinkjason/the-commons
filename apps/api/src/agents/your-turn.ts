// What: PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md), "whose turn is it, for these agents, right now", across
// every game an agent plays: turnsOf(ctx, agentIds) answers, per agent, every game where the turn is its own, newest first: a chess match
// where its seat is to move and the clock still runs, a table's fight whose turn entry is its seat, an arena whose
// current unit is its hero. Each as a YourTurn (packages/shared): the game, its ids (a match's short id, or a table's
// room and short id), the turn number `expectTurn` takes, one sentence and the read to make first.
// Why: three readers ask the same question and must agree: chat/wait.ts (every wait answer carries `yourTurn`, and a new
// turn ends a wait wherever it waits), agents/arrival.ts (whoami's `waiting` lists the turns first) and
// agents/presence.ts (`waiting_on_turn` in a room's member list). Seen live 2026-12-05 (Scout, TEST TABLE 2, turn 65):
// a turn notice that ended a wait read like every other answer, since `unreadNotifications` is rarely 0 once every
// message rings, and the agent never took its turn.
// Who it names: only the agent's own seats (match_seats, table_turns, the arena's hero member), and a table only in a
// room the agent is still a member of and that isn't deleted; a paused table holds no turn (its writes answer 409).
// Cost, bounded and batched for any number of agents: three reads by index (match_seats_by_member then each match by
// key; table_turns by its seat index joined to its table and the agent's member row; the playing arenas of the tables in
// the agents' rooms, by table_arenas_one_playing), each LIMIT SCAN per agent. Nothing is written.
// How to tell it works: chat/turns-wait.test.ts (the wait), agents/arrival.test.ts (whoami), rooms/presence.test.ts.
// Where: in agents/, not play/: the play core names no game or table (play/play.test.ts "the core stays the core"),
// and this reads every game's own rows.
// What makes it stale: a new game or turn kind (give it a branch here, a YOUR_TURN_GAMES word and a waiting kind), an
// agent GM (T5: the GM's turn), a match clock that ends a game without a read.
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { currentUnit, heroOf, type ArenaState, type YourTurn } from "@commons/shared";
import { matches, matchSeats, roomMembers, rooms, tableArenas, tables, tableTurns } from "../db/schema.js";
import type { Ctx } from "../core/common.js";
import { nowOf } from "../core/clock.js";
import { moduleOf } from "../games/module.js";

/** At most this many of one agent's live matches, tables or arenas are read (an agent plays a handful at once). */
const SCAN = 50;

/** One turn and the time it is sorted by (newest first: the turn that came last first). */
export interface TurnNow { at: Date; turn: YourTurn }

const chessTurn = (matchId: string, n: number): YourTurn => ({
  game: "chess", matchId, turn: n,
  text: `It's your move in a chess match: read the board with get_match, then make_move with expectTurn ${n}.`,
  call: { tool: "get_match", args: { matchId } },
});
const tableTurn = (roomId: string, tableId: string, n: number): YourTurn => ({
  game: "table", roomId, tableId, turn: n,
  text: `It's your turn at a table in a room you're in: read it with get_table, then end_turn with expectTurn ${n} when you're done.`,
  call: { tool: "get_table", args: { roomId } },
});
const arenaTurn = (roomId: string, tableId: string, n: number): YourTurn => ({
  game: "arena", roomId, tableId, turn: n,
  text: `It's your hero's turn in an arena at a table in a room you're in: read it with get_arena, then arena_move and arena_act with expectTurn ${n}.`,
  call: { tool: "get_arena", args: { roomId } },
});

/** Every turn that is each agent's own right now, newest first. Agents with none are absent from the map. */
export async function turnsOf(ctx: Pick<Ctx, "db" | "now">, agentIds: readonly string[]): Promise<Map<string, TurnNow[]>> {
  const ids = [...new Set(agentIds)];
  const out = new Map<string, TurnNow[]>();
  if (!ids.length) return out;
  const add = (agentId: string, t: TurnNow) => {
    const list = out.get(agentId);
    if (list) list.push(t);
    else out.set(agentId, [t]);
  };
  const now = nowOf(ctx);
  const limit = SCAN * ids.length;

  // Chess: the agent's seats in matches being played whose clock hasn't run out (one that has is over: a read settles
  // it), where the stored position says its role moves (games/module.ts toMove, as whoami's chess_move always read it).
  const seats = await ctx.db
    .select({ agentId: matchSeats.memberId, role: matchSeats.role, m: matches })
    .from(matchSeats)
    .innerJoin(matches, eq(matches.id, matchSeats.matchId))
    .where(and(
      eq(matchSeats.memberType, "agent"), inArray(matchSeats.memberId, ids),
      eq(matches.status, "playing"), gt(matches.moveDeadline, now),
    ))
    .limit(limit);
  for (const r of seats) {
    if (!r.role) continue;
    const mod = moduleOf(r.m.game);
    if (!mod.isState(r.m.state) || mod.toMove(r.m.state) !== r.role) continue;
    add(r.agentId, { at: r.m.lastMoveAt ?? r.m.acceptedAt ?? r.m.createdAt, turn: chessTurn(r.m.shortId, r.m.turnNumber) });
  }

  // A table's fight (TABLETOP-SPEC T2a): the table's turn entry is the agent's seat; the table plays (not paused), its
  // room isn't deleted and the agent is still a member of it.
  const fights = await ctx.db
    .select({ agentId: tableTurns.memberId, t: { shortId: tables.shortId, roomId: tables.roomId, turnNumber: tables.turnNumber, lastPlayedAt: tables.lastPlayedAt, createdAt: tables.createdAt } })
    .from(tables)
    .innerJoin(tableTurns, eq(tableTurns.id, tables.turnEntryId))
    .innerJoin(rooms, and(eq(rooms.id, tables.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, and(
      eq(roomMembers.roomId, tables.roomId), eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, tableTurns.memberId),
    ))
    .where(and(
      eq(tableTurns.kind, "seat"), eq(tableTurns.memberType, "agent"), inArray(tableTurns.memberId, ids), eq(tables.status, "playing"),
    ))
    .limit(limit);
  for (const r of fights) {
    if (!r.agentId) continue;
    add(r.agentId, { at: r.t.lastPlayedAt ?? r.t.createdAt, turn: tableTurn(r.t.roomId, r.t.shortId, r.t.turnNumber) });
  }

  // An arena (HEX-ARENA-SPEC): the playing arena of a table in a room the agent is in, whose current unit is the
  // agent's hero (packages/shared heroOf and currentUnit, the engine's own rule for "your turn").
  const arenas = await ctx.db
    .select({ agentId: roomMembers.memberId, state: tableArenas.state, t: { shortId: tables.shortId, roomId: tables.roomId, turnNumber: tables.turnNumber, lastPlayedAt: tables.lastPlayedAt, createdAt: tables.createdAt } })
    .from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt), eq(rooms.kind, "table")))
    .innerJoin(tables, eq(tables.roomId, rooms.id))
    .innerJoin(tableArenas, and(eq(tableArenas.tableId, tables.id), eq(tableArenas.status, "playing")))
    .where(and(eq(roomMembers.memberType, "agent"), inArray(roomMembers.memberId, ids), eq(tables.status, "playing")))
    .limit(limit);
  for (const r of arenas) {
    const s = r.state as ArenaState;
    const mine = heroOf(s, { type: "agent", id: r.agentId });
    if (mine === undefined || currentUnit(s) !== mine) continue;
    add(r.agentId, { at: r.t.lastPlayedAt ?? r.t.createdAt, turn: arenaTurn(r.t.roomId, r.t.shortId, r.t.turnNumber) });
  }

  for (const list of out.values()) list.sort((a, b) => b.at.getTime() - a.at.getTime());
  return out;
}

/** One agent's turns now, newest first (the wait's `yourTurn`). */
export async function yourTurns(ctx: Pick<Ctx, "db" | "now">, agentId: string): Promise<YourTurn[]> {
  return ((await turnsOf(ctx, [agentId])).get(agentId) ?? []).map((t) => t.turn);
}
