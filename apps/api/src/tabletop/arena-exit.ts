// What: HEX-ARENA-SPEC rule 8, "a hero whose player leaves the seat or the room is out of that arena": arenaExit runs
// packages/shared exitHeroes on the table's playing arena for the members leaving, in the caller's transaction, and
// writes the arena row back. If one of them held the turn, the turn passes and the monsters play theirs until a hero's
// turn or the end (the same engine as a hero's action). Called by tabletop/service.ts leaveSeat (LEAVE MY SEAT, an
// unseat) and tabletop/seats.ts dropMember (the five room exits), each holding the table's row FOR UPDATE already.
// Why: a hero nobody plays would hold the turn forever; a player gone from the room must not keep acting through it.
// No line is posted for what the monsters roll here: a line's author must be a member of the room and a room exit's
// leaver no longer is (T2a's own rule for a turn an exit moved); the rolls are in the arena's log, which every reader
// of the table sees (the view and get_arena's text), and the turn notice and `game.state` tell the table.
// Returns null when nothing changed; else the turn changes to add to the table's turn number (`delta`, 0 when the turn
// didn't move) and the member whose hero now holds the turn (`turnTo`: null when the arena ended; absent when the turn
// didn't move). Monsters never hold the turn between writes: they play at once.
// How to tell it works: tabletop/arena.test.ts ("a player who leaves").
// What makes it stale: M1's removeMember and M3's suspend and ban (they reach here through dropMember).
import { eq } from "drizzle-orm";
import { cloneArena, currentUnit, driveNpcs, exitHeroes, type ArenaState, type SeatMember } from "@commons/shared";
import { tableArenas } from "../db/schema.js";
import type { Ctx, Tx } from "../core/common.js";
import { stamp } from "../core/clock.js";
import { playRandomInt } from "../play/random.js";
import type { ArenaRow, TableRow } from "./view.js";

/** The member whose hero holds the turn now (while playing), or null. */
export function turnHolder(s: ArenaState): SeatMember | null {
  const u = currentUnit(s);
  const m = u === undefined ? undefined : s.units[u].member;
  return m ? { type: m.type, id: m.id } : null;
}

/** Write an arena's state back (its status, and when it finished). */
export async function saveArena(tx: Tx, ctx: Pick<Ctx, "now">, row: ArenaRow, s: ArenaState): Promise<void> {
  await tx.update(tableArenas).set({
    state: s, status: s.status, ...(s.status !== "playing" && !row.finishedAt ? { finishedAt: stamp(ctx) } : {}),
  }).where(eq(tableArenas.id, row.id));
}

export async function arenaExit(
  tx: Tx, ctx: Pick<Ctx, "now">, table: Pick<TableRow, "id">, arena: ArenaRow | null, leaving: readonly SeatMember[],
): Promise<{ delta: number; turnTo?: SeatMember | null } | null> {
  if (!arena || arena.status !== "playing" || arena.tableId !== table.id) return null;
  const before = arena.state as ArenaState;
  const s = cloneArena(before);
  if (!exitHeroes(s, leaving, playRandomInt)) return null;
  // 2026-12-10: the NPCs whose turns come up next play them now (tabletop/arena.ts driveOn; no lines here, as above).
  driveNpcs(s, playRandomInt);
  await saveArena(tx, ctx, arena, s);
  // An arena that ended here moves the turn pointer once more, so its last turn notices are settled.
  const ended = s.status !== "playing";
  const delta = s.turns - before.turns + (ended ? 1 : 0);
  return delta ? { delta, turnTo: ended ? null : turnHolder(s) } : { delta: 0 };
}
