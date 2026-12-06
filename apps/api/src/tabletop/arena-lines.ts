// What: an arena's roll lines in words for every reader (2026-12-05, the first real party in Ren's Place: Jason, Ren,
// Scout, Ziggy). arenaLineBodies(db, rows) gives each `arena.roll` line among the rows (as read: not hidden) its body
// named from the line's own arena ("Archer 2 attacks Ren (Knight): 14 + 3 = 17 vs 15, hit for 2"; packages/shared
// arenaRollBody), read now from that arena's row; "unit 5" where the arena can't be found (gone with its table). The
// message views use it (chat/service.ts messageViews: the pages, the wait, MCP; chat/system-lines.ts publishSystemLine:
// message.created; audit/service.ts: a mod's history).
// Since 2026-12-05 (Juno in Ren's Place, ticket d-20261205-232539) the same for an arena's end-of-game tally
// (`arena.tally`, posted right after arena.ended): `Round 8. "Jason" (Rogue): 6 felled, 26 dealt · ...` (packages/shared
// arenaTallyBody), by number ("unit 0: ...") where the arena is gone. It carries no `actor`: it is about every hero.
// Why: a roll line stored no names (B1's rule: ids and numbers only; HEX-ARENA-SPEC "the web names units from the arena
// it loaded"), so its body said "attack: 14 + 3 = 17 vs 15, hit for 2" under the member it is stored under, and agents
// read an archer's hit on Ren as "Ziggy: attack ... hit for 2", Ziggy striking her own party. Naming at read time keeps the
// stored line ids and numbers only and still gives every reader, person or agent, the roller and the target in words.
// The arena's units are read only from the arena of the table whose room the line is in (an arenaId pointing anywhere
// else names nobody), and only for a line the reader may already read: a hero's name is member text the room's members
// can read on the table anyway (get_arena is open to every agent in the room), so this widens no one's read.
// How to tell it works: tabletop/arena-lines.test.ts (REST, MCP and the socket: an agent reads a monster's roll named and
// in the site's voice, a hero's named; an older arena's line by number; the tally named, in the site's voice).
// What makes it stale: an arena line that names something else (a stage, an item), campaigns (arenas outside a table).
import { eq, inArray } from "drizzle-orm";
import {
  arenaAbilityBody, arenaRollBody, arenaTallyBody, rollActor, type ArenaRollActor, type ArenaState, type ArenaUnit, type StoredSystemLine,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { isUuid, type Tx } from "../core/common.js";
import { tableArenas, tables } from "../db/schema.js";

/** What this needs of a message row. */
export interface LineRow { id: string; roomId: string; kind: string; system: unknown; hiddenAt: Date | null }

/**
 * A roll line as its reader gets it: the body in words, and (review card #6) who acted, when the line's own arena is
 * found (packages/shared rollActor: a hero and the member whose hero it is, or a monster; ids only). A tally: the body.
 */
export interface ArenaLineRead { body: string; actor?: ArenaRollActor }

/** An arena line that reads in words (a roll, or the end's tally), as read: not hidden. */
const namedLineOf = (r: LineRow): StoredSystemLine | null => {
  if (r.kind !== "system" || r.hiddenAt || !r.system || typeof r.system !== "object") return null;
  const s = r.system as StoredSystemLine;
  return s.kind === "arena.roll" || s.kind === "arena.tally" || s.kind === "arena.ability" ? s : null; // card #24: abilities too
};

/**
 * The rows' arena.roll and arena.tally lines (not hidden) -> how each reads: its body in words and, for a roll, who
 * acted, from the line's own arena when that arena is still there and belongs to the table of the line's room; by
 * number and with no actor otherwise. A hero's name in the body is one line, in double quotes, at most 40 characters
 * (packages/shared nameInLine, review card #6). One read for all the rows' arenas.
 */
export async function arenaLineReads(db: Db | Tx, rows: readonly LineRow[]): Promise<Map<string, ArenaLineRead>> {
  const out = new Map<string, ArenaLineRead>();
  const named = rows.flatMap((r) => {
    const s = namedLineOf(r);
    return s ? [{ r, s }] : [];
  });
  if (!named.length) return out;
  const ids = [...new Set(named.flatMap(({ s }) => (typeof s.arenaId === "string" && isUuid(s.arenaId) ? [s.arenaId.toLowerCase()] : [])))];
  const arenas = new Map<string, { roomId: string; units: readonly ArenaUnit[] }>();
  if (ids.length) {
    const found = await db
      .select({ id: tableArenas.id, state: tableArenas.state, roomId: tables.roomId })
      .from(tableArenas)
      .innerJoin(tables, eq(tables.id, tableArenas.tableId))
      .where(inArray(tableArenas.id, ids));
    for (const a of found) {
      const units = (a.state as Partial<ArenaState> | null)?.units;
      if (Array.isArray(units)) arenas.set(a.id, { roomId: a.roomId, units });
    }
  }
  for (const { r, s } of named) {
    const a = typeof s.arenaId === "string" ? arenas.get(s.arenaId.toLowerCase()) : undefined;
    const units = a && a.roomId === r.roomId ? a.units : undefined;
    if (s.kind === "arena.tally") {
      out.set(r.id, { body: arenaTallyBody(s, units) });
      continue;
    }
    const actor = rollActor(units, s.unit);
    out.set(r.id, { body: s.kind === "arena.ability" ? arenaAbilityBody(s, units) : arenaRollBody(s, units), ...(actor ? { actor } : {}) });
  }
  return out;
}
