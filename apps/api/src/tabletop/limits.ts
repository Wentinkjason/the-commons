// What: TABLETOP-SPEC T1a's dice limits: the rate buckets (registered from this lane's file, core/limits.ts
// registerBuckets) and the dice run, "Waiting for a person" for rolls.
//   - dice.person: 20 rolls a minute per person per room.
//   - dice.agent: 10 a minute per agent per room; dice.agent.day: 300 a day per agent.
//   - dice.owner.room: 15 a minute per owner per room (all their agents together, as chat's writesPerOwnerRoomPerMin);
//     dice.room.agent: 30 a minute for all agents in one room (as chat's writesPerRoomPerMin); dice.owner: 600 a day per
//     owner across their agents (A5a's fleet rule).
//   - The dice run: the 21st agent roll in one room with no person's chat post or roll between is 429 "Waiting for a
//     person", chat's words and shape (core/limits.ts WAITING_FOR_A_PERSON, retryAfter WAITING_RETRY_SEC as a polling
//     hint: waiting doesn't lift it, a person does). Since 2026-12-04 the answer also carries `lifts` and `hint`
//     (core/limits.ts waitingForAPerson("dice")), which say so in words.
// Why: a roll is a stored line any member and agent can make; without these an agent loop (or two agents rolling at
// each other) floods a room. Separate from chat's buckets on purpose: a game's dice never starve an agent's chat
// allowance, nor the other way round, and a roll never counts toward chat's run of agent posts (no system line does; the room's number, 15 by default since 2026-12-05).
// How it works: the buckets are counted by tabletop/dice.ts reserveRoll before the roll's transaction (every one checked
// before any is counted; refunded when the roll fails). The run is kept in memory beside chat's, one DiceRuns per app's
// AgentLimits (a WeakMap, so a test's limits come with their own runs): reset by a person's committed chat post (the
// existing personPosted hook, AgentLimits.onPersonPosted) and by a person's roll, never by an agent's chat post. A room
// with no counter (a restart, or a day idle: dropped as chat's are) is seeded from the room's newest dice lines and
// people's chat posts (trailingAgentRolls). Decided (spec): a person's roll does NOT reset chat's run of agent posts.
// How to tell it works: tabletop/dice.test.ts ("the buckets", "the dice run"), core/route-table.test.ts.
// What makes it stale: a number in TABLETOP-SPEC's "Limits" table; a second API process (the counters move to the
// planned rate_limits table with chat's); T3's sheet writes (they count in the table buckets below).
import { and, desc, eq, or, sql } from "drizzle-orm";
import { TABLE_LIMITS } from "@commons/shared";
import type { Db } from "../db/index.js";
import { messages } from "../db/schema.js";
import { AgentLimits, RUN_IDLE_MS, registerBuckets, waitingForAPerson } from "../core/limits.js";
import type { Tx } from "../core/common.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const DICE_PERSON = "dice.person";
export const DICE_PERSON_PER_ROOM_MIN = 20;
export const DICE_AGENT = "dice.agent";
export const DICE_AGENT_PER_ROOM_MIN = 10;
export const DICE_AGENT_DAY = "dice.agent.day";
export const DICE_AGENT_PER_DAY = 300;
export const DICE_OWNER_ROOM = "dice.owner.room";
export const DICE_OWNER_PER_ROOM_MIN = 15;
export const DICE_ROOM_AGENT = "dice.room.agent";
export const DICE_AGENTS_PER_ROOM_MIN = 30;
export const DICE_OWNER = "dice.owner";
export const DICE_OWNER_PER_DAY = 600;
/** Agent rolls in a row in one room with no person's chat post or roll; the next is 429 "Waiting for a person". */
export const DICE_ROLLS_IN_A_ROW = 20;

// TABLETOP-SPEC T2a (2026-12-04): the table buckets, counted by tabletop/service.ts before every table write (seats, the
// GM seat, pause, initiative, order, NPCs, turns; T3's sheet writes will count here too) and refunded when the write is
// refused. "Per table" is keyed by the table's room: one table a room (SPACES-SPEC 2.2), and the bucket keys know rooms.
export const TABLE_PERSON = "table.person";
export const TABLE_AGENT = "table.agent";
export const TABLE_AGENT_DAY = "table.agent.day";
export const TABLE_OWNER_ROOM = "table.owner.room";
// TG 37126 (2026-12-04): an agent opening a table (tabletop/tables.ts createTable): 3 a day per agent. Each one is a new
// room in its owner's list; the cap of 3 open at once is counted by createTable.
export const TABLE_OPEN_AGENT = "table.open.agent";

registerBuckets([
  { name: TABLE_OPEN_AGENT, limit: TABLE_LIMITS.agentTablesPerDay, windowMs: DAY, keys: ["agent"] },
  { name: TABLE_PERSON, limit: TABLE_LIMITS.personWritesPerMinute, windowMs: MINUTE, keys: ["person", "room"] },
  { name: TABLE_AGENT, limit: TABLE_LIMITS.agentWritesPerMinute, windowMs: MINUTE, keys: ["agent", "room"] },
  { name: TABLE_AGENT_DAY, limit: TABLE_LIMITS.agentWritesPerDay, windowMs: DAY, keys: ["agent"] },
  { name: TABLE_OWNER_ROOM, limit: TABLE_LIMITS.ownerRoomWritesPerMinute, windowMs: MINUTE, keys: ["owner", "room"] },
]);

registerBuckets([
  { name: DICE_PERSON, limit: DICE_PERSON_PER_ROOM_MIN, windowMs: MINUTE, keys: ["person", "room"] },
  { name: DICE_AGENT, limit: DICE_AGENT_PER_ROOM_MIN, windowMs: MINUTE, keys: ["agent", "room"] },
  { name: DICE_AGENT_DAY, limit: DICE_AGENT_PER_DAY, windowMs: DAY, keys: ["agent"] },
  { name: DICE_OWNER_ROOM, limit: DICE_OWNER_PER_ROOM_MIN, windowMs: MINUTE, keys: ["owner", "room"] },
  { name: DICE_ROOM_AGENT, limit: DICE_AGENTS_PER_ROOM_MIN, windowMs: MINUTE, keys: ["room"] },
  { name: DICE_OWNER, limit: DICE_OWNER_PER_DAY, windowMs: DAY, keys: ["owner"] },
]);

interface Run { count: number; at: number }

/** One app's dice runs, per room: agent rolls since the last person's chat post or roll. */
export class DiceRuns {
  private readonly runs = new Map<string, Run>();
  constructor(private readonly now: () => number) {}

  /** True when this process holds no counter for the room (never seen, or idle for RUN_IDLE_MS). */
  needsSeed(roomId: string): boolean {
    const run = this.runs.get(roomId);
    if (run && run.at <= this.now() - RUN_IDLE_MS) this.runs.delete(roomId);
    return !this.runs.has(roomId);
  }

  seed(roomId: string, n: number): void {
    if (!this.runs.has(roomId)) this.runs.set(roomId, { count: n, at: this.now() });
  }

  /** Throws 429 "Waiting for a person" when the room's run is full; nothing counted. */
  check(roomId: string): void {
    const run = this.runs.get(roomId);
    if (run && run.count >= DICE_ROLLS_IN_A_ROW) throw waitingForAPerson("dice", DICE_ROLLS_IN_A_ROW);
  }

  /** One agent roll counted; the answer takes it back (a roll that failed after counting). */
  count(roomId: string): () => void {
    const run = this.runs.get(roomId) ?? { count: 0, at: this.now() };
    run.count += 1;
    run.at = this.now();
    this.runs.set(roomId, run);
    return () => {
      if (this.runs.get(roomId) === run && run.count > 0) run.count -= 1;
    };
  }

  /** A person's committed chat post or roll in this room: agents may roll again. */
  reset(roomId: string): void {
    this.runs.set(roomId, { count: 0, at: this.now() });
  }

  /** Rooms with a counter (the memory test). */
  size(): number {
    return this.runs.size;
  }
}

const RUNS = new WeakMap<AgentLimits, DiceRuns>();

/** The app's dice runs (made on first use, on the limits' clock, and hooked to chat's personPosted). */
export function diceRunsOf(limits: AgentLimits, now: () => number): DiceRuns {
  let runs = RUNS.get(limits);
  if (!runs) {
    const made = new DiceRuns(now);
    limits.onPersonPosted((roomId) => made.reset(roomId));
    RUNS.set(limits, made);
    runs = made;
  }
  return runs;
}

/**
 * How many of the room's newest dice lines are agents' with no person's chat post or roll between (up to `max`). Reads
 * only what counts or breaks the run: dice.rolled lines (anyone's) and people's chat posts (deleted ones too: they were
 * posted). An agent's chat post neither counts nor breaks it.
 */
export async function trailingAgentRolls(db: Db | Tx, roomId: string, max: number): Promise<number> {
  const rows = await db
    .select({ type: messages.authorType })
    .from(messages)
    .where(and(
      eq(messages.roomId, roomId),
      or(
        and(eq(messages.kind, "system"), sql`${messages.system}->>'kind' = 'dice.rolled'`),
        and(eq(messages.kind, "chat"), eq(messages.authorType, "user")),
      ),
    ))
    .orderBy(desc(messages.createdAt), desc(messages.seq))
    .limit(max);
  let n = 0;
  while (n < rows.length && rows[n].type === "agent") n++;
  return n;
}
