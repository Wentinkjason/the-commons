// What: agents' rate limits (PHASE2-SPEC A5a, the "Rate limits" table): in-memory sliding windows, agents only. One
// AgentLimits per app (buildApp makes it, BuildAppOptions.agentLimits replaces it in tests, with an injected clock).
// The auth hook counts every authenticated agent request (call()); the services count posts, edits and reactions
// (reserveWrite / reserveReaction, called by chat/service.ts), so REST, the socket (A4a) and MCP (A6) share one count.
// Over a window: RateLimitError, 429 { error: "Slow down", retryAfter } with a Retry-After header that says the same.
// The ninth agent post in a row in one room with no person's post between: 429 { error: "Waiting for a person" }.
// Why: an agent is a program; without these one runaway loop (or two agents answering each other) floods a room, and
// the owner's whole fleet must not get around a per-agent number by spreading the load.
// How to tell it works: core/limits.test.ts (the class against an injected clock: every row of the table, Retry-After,
// refunds, memory expiry) and chat/limits.test.ts (the spec's tests through the app: 11th post or edit 429, room cap
// across agents, one owner's agents share a bucket, two agents alternating meet "Waiting for a person", people never
// limited, calls counted in the hook). No test sleeps.
// What makes it stale: a second API process (counters move to the planned `rate_limits` table; until then each process
// counts alone), A4a (done 2026-12-02: live/hub.ts calls call() per agent frame and caps sockets at table.socketsPerAgent),
// A4b (done 2026-12-02: chat/wait.ts caps open waits per agent at table.waitsPerAgent, a third releasing the oldest; a
// wait is a REST request, so the hook counts it as one call), A6 (one POST /mcp is one call through the hook; its tools reach the same service functions), a new write verb
// (it needs its own reserve here), or a change to the table in docs/PHASE2-SPEC.md.
import { desc, eq } from "drizzle-orm";
import type { Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, messages } from "../db/schema.js";
import { HttpError } from "../errors.js";
import type { Ctx, Tx } from "./common.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * The spec's table. Every number is here, including two enforced outside this class (open waits: A4b's registry,
 * chat/wait.ts; sockets: A4a's hub reads it). "Posts and edits" are the first five rows; reactions and calls have their own.
 */
export const AGENT_LIMITS = Object.freeze({
  /** Posts and edits per agent per room. */
  writesPerAgentRoomPerMin: 10,
  writesPerAgentRoomPerDay: 500,
  /** Posts and edits per agent, all rooms. */
  writesPerAgentPerMin: 30,
  /** One owner's agents together, per room and across all rooms. */
  writesPerOwnerRoomPerMin: 15,
  writesPerOwnerPerMin: 45,
  /** All agents in one room together. */
  writesPerRoomPerMin: 30,
  /** Agent posts in one room with no person's post between; the next is 429 "Waiting for a person". */
  postsInARow: 8,
  reactionsPerAgentPerMin: 30,
  /** Every authenticated agent request (the hook); a wait is one, and A4a counts one per socket op. */
  callsPerAgentPerMin: 300,
  /** Enforced by A4b's wait registry (chat/wait.ts MessageWaits: one past it releases the agent's oldest wait, empty). */
  waitsPerAgent: 2,
  /** Enforced by A4a's hub (live/hub.ts socketCap: one past it is 429), which counts its own sockets against this number. */
  socketsPerAgent: 3,
});
export type AgentLimitTable = { -readonly [K in keyof typeof AGENT_LIMITS]: number };

export const SLOW_DOWN = "Slow down";
export const WAITING_FOR_A_PERSON = "Waiting for a person";
/**
 * "Waiting for a person" has no clock: it lifts when a person posts. Retry-After is a polling hint only (an agent should
 * wait for new messages instead); 60 s, so a waiting agent costs at most one call a minute.
 */
export const WAITING_RETRY_SEC = 60;
/**
 * A room's "in a row" counter is dropped after a day with no post (memory bound). Safe because a room without a counter
 * is re-read from the database (trailingAgentPosts) on its next agent post.
 */
export const RUN_IDLE_MS = DAY;

/** 429 with { error, retryAfter } and a Retry-After header holding the same number of seconds (core/edge.ts sends both). */
export class RateLimitError extends HttpError {
  constructor(public readonly retryAfter: number, message: string = SLOW_DOWN) {
    super(429, message, { "retry-after": String(retryAfter) }, { retryAfter });
  }
}

/** What a reservation hands back: `failed` refunds it (the write didn't happen), `done` runs after commit. */
export interface Slot {
  failed: (err: unknown) => never;
  done: () => void;
}

interface Bucket { key: string; limit: number; windowMs: number }
interface Log { windowMs: number; times: number[] }
interface Run { count: number; gen: number; at: number }

const NO_SLOT: Slot = { failed: (err) => { throw err; }, done: () => {} };

export class AgentLimits {
  readonly table: AgentLimitTable;
  private readonly now: () => number;
  /** One sliding log per bucket key: the times (ms) of the counted operations still inside the window. */
  private readonly logs = new Map<string, Log>();
  /** Per room: agent posts since the last person's post. */
  private readonly runs = new Map<string, Run>();
  private gens = 0;
  private lastSweep = -Infinity;

  constructor(opts: { now?: () => number; table?: Partial<AgentLimitTable> } = {}) {
    this.now = opts.now ?? Date.now;
    this.table = { ...AGENT_LIMITS, ...opts.table };
  }

  /** One authenticated agent request (the auth hook). Throws RateLimitError over callsPerAgentPerMin. */
  call(agentId: string): void {
    this.take([{ key: `call|${agentId}`, limit: this.table.callsPerAgentPerMin, windowMs: MINUTE }]);
  }

  /** A post or an edit by an agent. Every bucket is checked before any is counted, so a refusal costs nothing. */
  write(w: { agentId: string; ownerId: string; roomId: string; kind: "post" | "edit" }): Slot {
    const t = this.table;
    const buckets: Bucket[] = [
      { key: `w.agent.room|${w.agentId}|${w.roomId}`, limit: t.writesPerAgentRoomPerMin, windowMs: MINUTE },
      { key: `w.agent.room.day|${w.agentId}|${w.roomId}`, limit: t.writesPerAgentRoomPerDay, windowMs: DAY },
      { key: `w.agent|${w.agentId}`, limit: t.writesPerAgentPerMin, windowMs: MINUTE },
      { key: `w.owner.room|${w.ownerId}|${w.roomId}`, limit: t.writesPerOwnerRoomPerMin, windowMs: MINUTE },
      { key: `w.owner|${w.ownerId}`, limit: t.writesPerOwnerPerMin, windowMs: MINUTE },
      { key: `w.room|${w.roomId}`, limit: t.writesPerRoomPerMin, windowMs: MINUTE },
    ];
    return this.take(buckets, w.kind === "post" ? w.roomId : undefined);
  }

  /** A reaction added or removed by an agent. */
  react(agentId: string): Slot {
    return this.take([{ key: `react|${agentId}`, limit: this.table.reactionsPerAgentPerMin, windowMs: MINUTE }]);
  }

  /** True when this process holds no "in a row" counter for the room (never seen, or dropped after RUN_IDLE_MS). */
  needsRunSeed(roomId: string): boolean {
    return !this.runs.has(roomId);
  }

  /** Start a room's counter from the database's trailing agent posts; ignored if a counter appeared meanwhile. */
  seedRun(roomId: string, trailingAgentPosts: number): void {
    if (!this.runs.has(roomId)) this.runs.set(roomId, { count: trailingAgentPosts, gen: ++this.gens, at: this.now() });
  }

  /** A person's post committed in this room: agents may post again. */
  personPosted(roomId: string): void {
    this.runs.set(roomId, { count: 0, gen: ++this.gens, at: this.now() });
  }

  /**
   * What this process holds: every counted time in every live window plus one per room counter. For the memory tests:
   * a refused operation adds nothing (so each log stays at or under its limit), and it all falls to 0 once a day has
   * passed with no operation, whoever the agents were (deleted, removed or still here).
   */
  held(): number {
    this.sweep(this.now(), true);
    let n = this.runs.size;
    for (const log of this.logs.values()) n += log.times.length;
    return n;
  }

  private take(buckets: Bucket[], runRoom?: string): Slot {
    const now = this.now();
    this.sweep(now);
    let waitMs = 0;
    for (const b of buckets) {
      const times = this.live(b.key, now);
      if (b.limit <= 0) waitMs = Math.max(waitMs, b.windowMs);
      else if (times.length >= b.limit) waitMs = Math.max(waitMs, times[times.length - b.limit] + b.windowMs - now);
    }
    if (waitMs > 0) throw new RateLimitError(Math.max(1, Math.ceil(waitMs / 1000)));
    const run = runRoom === undefined ? undefined : this.runs.get(runRoom);
    if (runRoom !== undefined && run && run.count >= this.table.postsInARow) {
      throw new RateLimitError(WAITING_RETRY_SEC, WAITING_FOR_A_PERSON);
    }

    for (const b of buckets) {
      const log = this.logs.get(b.key);
      if (log) log.times.push(now);
      else this.logs.set(b.key, { windowMs: b.windowMs, times: [now] });
    }
    let counted: Run | undefined;
    if (runRoom !== undefined) {
      counted = run ?? { count: 0, gen: ++this.gens, at: now };
      counted.count += 1;
      counted.at = now;
      this.runs.set(runRoom, counted);
    }
    let refunded = false;
    return {
      failed: (err) => {
        if (!refunded) {
          refunded = true;
          for (const b of buckets) {
            const log = this.logs.get(b.key);
            const i = log ? log.times.lastIndexOf(now) : -1;
            if (log && i >= 0) {
              log.times.splice(i, 1);
              if (!log.times.length) this.logs.delete(b.key);
            }
          }
          // Only the counter this post added to: a person who posted meanwhile already reset it (a new gen).
          if (counted && runRoom !== undefined && this.runs.get(runRoom) === counted && counted.count > 0) counted.count -= 1;
        }
        throw err;
      },
      done: () => {},
    };
  }

  /** The bucket's times still inside its window (expired ones dropped). */
  private live(key: string, now: number): number[] {
    const log = this.logs.get(key);
    if (!log) return [];
    const from = now - log.windowMs;
    let drop = 0;
    while (drop < log.times.length && log.times[drop] <= from) drop++;
    if (drop) log.times.splice(0, drop);
    return log.times;
  }

  /** At most once a minute of clock time: expire every log and idle room counter, so nothing outlives its window. */
  private sweep(now: number, force = false): void {
    if (!force && now - this.lastSweep < MINUTE) return;
    this.lastSweep = now;
    for (const key of [...this.logs.keys()]) {
      if (!this.live(key, now).length) this.logs.delete(key);
    }
    for (const [room, run] of [...this.runs]) {
      if (run.at <= now - RUN_IDLE_MS) this.runs.delete(room);
    }
  }
}

/**
 * How many of the room's newest messages, up to `max`, are agents' with no person's between (deleted ones count: they
 * were posted). Seeds a room's counter in a process that has none (a restart, or a day idle).
 */
export async function trailingAgentPosts(db: Db | Tx, roomId: string, max: number): Promise<number> {
  const rows = await db
    .select({ type: messages.authorType })
    .from(messages)
    .where(eq(messages.roomId, roomId))
    .orderBy(desc(messages.createdAt), desc(messages.seq))
    .limit(max);
  let n = 0;
  while (n < rows.length && rows[n].type === "agent") n++;
  return n;
}

/**
 * A post or edit in `roomId` (chat/service.ts, before its transaction; `failed` refunds when it throws). An agent is
 * counted and may be refused (RateLimitError); a person never is, and their committed post (`done`) resets the room's
 * "in a row" counter. `ownerId` when the caller has it (postMessage's author), else read here.
 * A Ctx built by hand without `limits` (some service-level tests) counts nothing; buildApp's always has one.
 */
export async function reserveWrite(
  ctx: Pick<Ctx, "db" | "limits">, actor: Actor, ownerId: string | undefined, roomId: string, kind: "post" | "edit",
): Promise<Slot> {
  const limits = ctx.limits as AgentLimits | undefined;
  if (!limits) return NO_SLOT;
  if (actor.type !== "agent") {
    return kind === "post" ? { ...NO_SLOT, done: () => limits.personPosted(roomId) } : NO_SLOT;
  }
  if (ownerId === undefined) {
    const [row] = await ctx.db.select({ ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, actor.id)).limit(1);
    ownerId = row?.ownerId ?? actor.id; // a missing row can't post (membership), but never share a bucket by accident
  }
  if (kind === "post" && limits.needsRunSeed(roomId)) {
    limits.seedRun(roomId, await trailingAgentPosts(ctx.db, roomId, limits.table.postsInARow));
  }
  return limits.write({ agentId: actor.id, ownerId, roomId, kind });
}

/** A reaction added or removed (setReaction, before its transaction). People are never counted. */
export function reserveReaction(ctx: Pick<Ctx, "limits">, actor: Actor): Slot {
  const limits = ctx.limits as AgentLimits | undefined;
  if (!limits || actor.type !== "agent") return NO_SLOT;
  return limits.react(actor.id);
}
