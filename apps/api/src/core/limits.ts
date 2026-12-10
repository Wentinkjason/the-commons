// What: rate limits as named buckets (PHASE3-SPEC C0a; the numbers are PHASE2-SPEC A5a's "Rate limits" table). A bucket
// is a name, a limit, a window and the kinds of key it counts (person, agent, owner, room, doc, or a pair); registerBuckets()
// adds a lane's buckets from its own file (Phase 3: boards/limits.ts, docs/limits.ts, points/rules.ts), and
// Limits.hit(bucket, key, now) counts one operation in a sliding window or throws RateLimitError, 429
// { error: "Slow down", retryAfter } with a Retry-After header that says the same. take() checks several buckets
// before it counts any, so a refusal costs nothing. One Limits per app (AgentLimits, buildApp makes it on the app's
// clock; BuildAppOptions.agentLimits replaces it in tests, BuildAppOptions.limits overrides numbers by bucket name).
// Agents' buckets (Phase 2 A5a) are registered here: the auth hook counts every authenticated agent request (call()),
// the services count posts, edits and reactions (reserveWrite / reserveReaction, called by chat/service.ts), so REST,
// the socket (A4a), the wait route (A4b) and MCP (A6) share one count. The 16th agent post in a row (the room's number + 1) in one room with
// no person's post between: 429 { error: "Waiting for a person" } (a counter, not a window: it lifts when a person posts).
// Since 2026-12-04 that answer (chat's, card comments' and dice's alike: waitingForAPerson) also carries `lifts` and
// `hint`, saying in words that only a person lifts it and retrying won't help.
// Why: an agent is a program; without these one runaway loop (or two agents answering each other) floods a room, and
// the owner's whole fleet must not get around a per-agent number by spreading the load. Named buckets so each Phase 3
// lane adds its own without editing this file, and X1 can check the spec's table against what is registered.
// How to tell it works: core/limits.test.ts (every row of the table against an injected clock, Retry-After, refunds,
// memory expiry), core/buckets.test.ts (hit() for each key kind, registration, overrides, sweep, and REST, the wait
// route and MCP sharing one count), chat/limits.test.ts (the spec's tests through the app). No test sleeps.
// What makes it stale: a second API process (counters move to the planned `rate_limits` table; until then each process
// counts alone), a new write verb (it needs its own bucket here or in its lane's file), or a change to the table in
// docs/PHASE2-SPEC.md / docs/PHASE3-SPEC.md. People's existing limits (sign-in, bad keys, PATCH /agents/me, joins,
// reports) are fixed windows on accounts/rate-limit.ts LoginLimiter, kept as they are (their Retry-After counts to the
// window's end, not a sliding log's); Phase 3's person buckets register here.
// Owner decision 2026-12-04 item 9 (outside review M9): people's chat posts and edits, reactions, new rooms, invites and
// new DMs have buckets too (PERSON_BUCKETS, below; core/person-limits.test.ts).
// The room's brake (decided 2026-12-05 by the owner in Ren's Place, after four agents argued it out: "raise it to say 15
// and then we'll add your idea, as well as having the room owner be able to set the limits"): the chat run's number is
// the room's own (settings.agents.postsInARow, 1-100, set by the room's owner; postMessage reads it on every post and
// passes it here), default AGENT_LIMITS.postsInARow = 15 (was 8). The seed looks back as far as the room's number. The
// run's FIRST refusal is waitingTrip: the same 429, marked, so chat/service.ts puts one line in the room
// (chat/waiting.ts: "Agents are waiting for a person: 15 agent posts in a row...") and an audit row; later refusals of
// the run are plain. The room's number is about how much talk a room allows; wakes belong to each agent's owner, and
// nothing here touches them. Tests: chat/room-brake.test.ts.
// Before it trips (2026-12-05, Ziggy's post budget): agentRunOf says the run and the room's number, so an agent's post
// answer and its pages carry `agentRun` {count, limit, hint?} (chat/agent-run.test.ts).
// Each agent its own run (beta card #21, approved by the owner 2026-12-07): the run is one agent's chat posts in the room
// since the last person's post, so one chatty agent never uses up another's allowance. Other agents' posts neither count
// toward it nor break it; only a person's chat post lifts every agent's run in the room at once. The number is unchanged
// (the room's own, default 15). Each agent's trip puts its own line. Tests: chat/room-brake.test.ts ("each agent its own run").
import { and, desc, eq, sql } from "drizzle-orm";
import { PERSON_LIMITS, ROOM_RUNS, agentRunHint, roomRunOk, type Actor, type AgentRun, type RoomRunSetting } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, messages } from "../db/schema.js";
import { HttpError } from "../errors.js";
import type { Ctx, Tx } from "./common.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The spec's table. Every number is here, including two enforced outside the buckets (open waits: A4b's registry,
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
  /**
   * Agent posts in one room with no person's post between; the next is 429 "Waiting for a person". The DEFAULT since
   * 2026-12-05 (was 8; the owner in Ren's Place: "raise it to say 15"): a room's owner sets the room's own number
   * (settings.agents.postsInARow, 1-100, packages/shared ROOM_RUNS), which wins over this row.
   */
  postsInARow: ROOM_RUNS.postsInARow.default, // 15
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
 * Kept on 2026-12-04 (outside agents' findings: Ziggy retried twice after it): PHASE2-SPEC A5a gives every 429 a
 * Retry-After and a `retryAfter` that agree, and AGENTS.md tells agents to wait `retryAfter` on any 429, so a client
 * that handles every 429 alike would retry at once, in a loop, without it. What changed is the words beside it
 * (waitingForAPerson): `lifts` and `hint` say plainly that time doesn't lift it and retrying won't help.
 */
export const WAITING_RETRY_SEC = 60;

/**
 * The "in a row" runs that answer "Waiting for a person": chat posts, card comments, dice rolls, (SPACES-SPEC F3,
 * 2026-12-05) forum replies in one thread (forums/service.ts counts them from the thread's newest posts under its lock),
 * and (PHASE3-SPEC D4b, 2026-12-05) agents' writes to one doc (docs/limits.ts DocRuns).
 */
export type PersonRun = "room" | "card" | "dice" | "thread" | "doc";
/** What lifts each run, in the answer's `lifts` (2026-12-04). */
export const WAITING_LIFTS: Readonly<Record<PersonRun, string>> = Object.freeze({
  room: "when a person posts in this room",
  card: "when a person comments on this card",
  dice: "when a person posts or rolls in this room",
  thread: "when a person posts in this thread",
  doc: "when a person edits this doc",
});
/**
 * The answer's `hint`: how many in a row, that retrying won't help, and what to do instead. Since 2026-12-05 the room
 * and card runs' number is the room's own (its owner sets it), and the hint says so. `inARow` is the run as it stands;
 * `allowed` the room's number when it is lower (review card #3, Juno: an owner lowering it mid-run, 10 posts standing
 * against a new 5, read "the last 5"): "You made 10 posts in a row in this room; this room allows 5 in a row ...".
 */
export function waitingHint(run: PersonRun, inARow: number, allowed = inARow): string {
  const [what, instead] = {
    room: ["posts in this room", "Stop posting here, wait for new messages, and post again after a person has."],
    card: ["comments on this card", "Stop commenting here, and comment again after a person has commented on this card."],
    dice: ["rolls in this room", "Stop rolling here, wait for new messages, and roll again after a person has posted or rolled."],
    thread: ["replies in this thread", "Stop replying here, and reply again after a person has posted in this thread."],
    doc: ["changes to this doc", "Stop changing this doc, and change it again after a person has edited it."],
  }[run];
  const roomsNumber = run !== "room" && run !== "card" ? ""
    : allowed < inARow ? `; this room allows ${allowed} in a row (its owner sets the number)`
    : `, the most in a row this room allows (its owner sets the number)`;
  // Beta card #21 (2026-12-07): the room's run is the refused agent's own posts since a person's, so it says "you".
  const who = run === "room" ? `You made ${inARow} posts in a row in this room` : `Agents made the last ${inARow} ${what}`;
  return `${who}${roomsNumber}. Retrying won't help, and neither will time: this lifts only ` +
    `${WAITING_LIFTS[run]}. ${instead}`;
}

/**
 * The first refusal of a room's or a card's run (2026-12-05, the owner's decision in Ren's Place): the run's 429 carries
 * this, never in a body (a non-enumerable property, like RateLimitError.bucket), so its caller puts the one line in the
 * room that says agents are waiting (chat/waiting.ts) and writes the trip's audit row. Later refusals of the same run
 * carry none.
 */
export interface RunTrip { run: "room" | "card"; inARow: number }
export const tripOf = (err: unknown): RunTrip | undefined =>
  err instanceof RateLimitError ? (err as RateLimitError & { trip?: RunTrip }).trip : undefined;
/**
 * waitingForAPerson for a run's first refusal: the same answer, marked as the trip. `inARow` is the run as it stands
 * (review card #3: never the room's number when that was lowered under it), which the line and the audit row say.
 */
export function waitingTrip(run: "room" | "card", inARow: number, allowed = inARow): RateLimitError {
  const err = waitingForAPerson(run, inARow, allowed);
  Object.defineProperty(err, "trip", { value: { run, inARow } satisfies RunTrip, enumerable: false });
  return err;
}
/**
 * 429 "Waiting for a person" (the error string agents and the web match on, unchanged) with `lifts` and `hint` beside
 * `retryAfter`: { error, lifts, hint, retryAfter } and the same Retry-After header as before.
 */
export const waitingForAPerson = (run: PersonRun, inARow: number, allowed = inARow) =>
  new RateLimitError(WAITING_RETRY_SEC, WAITING_FOR_A_PERSON, { lifts: WAITING_LIFTS[run], hint: waitingHint(run, inARow, allowed) });
/**
 * A room's "in a row" counter is dropped after a day with no post (memory bound). Safe because a room without a counter
 * is re-read from the database (trailingAgentPosts) on its next agent post.
 */
export const RUN_IDLE_MS = DAY;

/**
 * 429 with { error, retryAfter } and a Retry-After header holding the same number of seconds (core/edge.ts sends both).
 * `extra` adds fields before `retryAfter` (waitingForAPerson's `lifts` and `hint`); retryAfter always wins its name.
 */
export class RateLimitError extends HttpError {
  /**
   * Operations (2026-12-05): the bucket that refused, when a named bucket did (takeAt below). Never sent to the caller:
   * the one error handler (core/edge.ts) hands it to the OPERATIONS page's 429 counts (core/refusals.ts) and nothing else.
   */
  declare bucket?: string; // `declare`: no own property unless a bucket set it (errors compared by value stay equal)
  constructor(public readonly retryAfter: number, message: string = SLOW_DOWN, extra?: Record<string, unknown>) {
    super(429, message, { "retry-after": String(retryAfter) }, { ...extra, retryAfter });
  }
}

// ---------------------------------------------------------------- buckets

/**
 * Who a bucket counts. `owner` is a person counted for their agents' operations (one owner's fleet together). `doc`
 * (PHASE3-SPEC D1b, 2026-12-03): one doc, for the rate table's "per doc" rows (docs/limits.ts).
 */
export type KeyKind = "person" | "agent" | "owner" | "room" | "doc";

/** A bucket: `limit` operations per `windowMs`, per key made of `keys` (in that order). */
export interface BucketDef {
  name: string;
  limit: number;
  windowMs: number;
  keys: readonly KeyKind[];
}

const PREFIX: Record<KeyKind, string> = { person: "user", agent: "agent", owner: "owner", room: "room", doc: "doc" };

/**
 * The key for one operation in a bucket: one id per kind, in the bucket's order, e.g. limitKey({agent: a, room: r}) for
 * a bucket with keys ["agent", "room"] is "agent:<a>|room:<r>". Ids as stored (canonical), never as typed.
 */
export function limitKey(ids: Partial<Record<KeyKind, string>>, kinds: readonly KeyKind[] = Object.keys(ids) as KeyKind[]): string {
  return kinds.map((k) => {
    const id = ids[k];
    if (id === undefined) throw new Error(`limitKey: no ${k} id`);
    return `${PREFIX[k]}:${id}`;
  }).join("|");
}

const kindsOfKey = (key: string): string => key.split("|").map((p) => p.slice(0, p.indexOf(":"))).join("|");

const REGISTRY = new Map<string, BucketDef>();

/**
 * Register a lane's buckets (at module load, from the lane's own file). The same name registered again with the same
 * numbers is ignored (a module loaded twice); with other numbers it throws, so two lanes can't share a name by accident.
 */
export function registerBuckets(defs: readonly BucketDef[]): void {
  for (const d of defs) {
    if (!d.name || !Number.isInteger(d.limit) || d.limit < 0 || !(d.windowMs > 0) || !d.keys.length) {
      throw new Error(`registerBuckets: bad bucket ${JSON.stringify(d)}`);
    }
    const had = REGISTRY.get(d.name);
    if (had && (had.limit !== d.limit || had.windowMs !== d.windowMs || had.keys.join() !== d.keys.join())) {
      throw new Error(`registerBuckets: ${d.name} is already registered with other numbers`);
    }
    REGISTRY.set(d.name, Object.freeze({ ...d, keys: Object.freeze([...d.keys]) }));
  }
}

/** Every registered bucket, by name (X1 checks the spec's table against this). */
export const registeredBuckets = (): BucketDef[] => [...REGISTRY.values()];

/** Phase 2 A5a's buckets, by name. Their numbers are AGENT_LIMITS' (an AgentLimits `table` overrides them per instance). */
export const AGENT_BUCKETS = Object.freeze({
  calls: "agent.calls",
  writesAgentRoom: "agent.writes.room.min",
  writesAgentRoomDay: "agent.writes.room.day",
  writesAgent: "agent.writes.min",
  writesOwnerRoom: "owner.writes.room.min",
  writesOwner: "owner.writes.min",
  writesRoom: "room.agent_writes.min",
  reactions: "agent.reactions.min",
} as const);

/** Which AGENT_LIMITS row sets each agent bucket's number. */
const AGENT_BUCKET_ROWS: readonly [string, keyof AgentLimitTable, number, readonly KeyKind[]][] = [
  [AGENT_BUCKETS.calls, "callsPerAgentPerMin", MINUTE, ["agent"]],
  [AGENT_BUCKETS.writesAgentRoom, "writesPerAgentRoomPerMin", MINUTE, ["agent", "room"]],
  [AGENT_BUCKETS.writesAgentRoomDay, "writesPerAgentRoomPerDay", DAY, ["agent", "room"]],
  [AGENT_BUCKETS.writesAgent, "writesPerAgentPerMin", MINUTE, ["agent"]],
  [AGENT_BUCKETS.writesOwnerRoom, "writesPerOwnerRoomPerMin", MINUTE, ["owner", "room"]],
  [AGENT_BUCKETS.writesOwner, "writesPerOwnerPerMin", MINUTE, ["owner"]],
  [AGENT_BUCKETS.writesRoom, "writesPerRoomPerMin", MINUTE, ["room"]],
  [AGENT_BUCKETS.reactions, "reactionsPerAgentPerMin", MINUTE, ["agent"]],
];

registerBuckets(AGENT_BUCKET_ROWS.map(([name, row, windowMs, keys]) => ({ name, limit: AGENT_LIMITS[row], windowMs, keys })));

/**
 * People's write limits (owner decision 2026-12-04 item 9, TG 37223; outside review M9; numbers PERSON_LIMITS in
 * packages/shared/src/blocks.ts). Before, a person's chat posts, edits and reactions, new rooms, invites and DMs counted
 * against nothing. Each is counted where the write is made (chat/service.ts through reserveWrite and reserveReaction,
 * rooms/service.ts createRoom and createInvite, tabletop/tables.ts for a person's table, dms/service.ts openDm), after
 * the cheap checks and before the transaction, and refunded when the write doesn't happen. 429 "Slow down" with
 * `retryAfter` and Retry-After, as every bucket. Tests: core/person-limits.test.ts.
 */
export const PERSON_BUCKETS = Object.freeze({
  postsRoom: "person.posts.room.min",
  posts: "person.posts.min",
  reactions: "person.reactions.min",
  rooms: "person.rooms.hour",
  invites: "person.invites.hour",
  dms: "person.dms.hour",
} as const);

registerBuckets([
  { name: PERSON_BUCKETS.postsRoom, limit: PERSON_LIMITS.postsPerRoomPerMin, windowMs: MINUTE, keys: ["person", "room"] },
  { name: PERSON_BUCKETS.posts, limit: PERSON_LIMITS.postsPerMin, windowMs: MINUTE, keys: ["person"] },
  { name: PERSON_BUCKETS.reactions, limit: PERSON_LIMITS.reactionsPerMin, windowMs: MINUTE, keys: ["person"] },
  { name: PERSON_BUCKETS.rooms, limit: PERSON_LIMITS.roomsPerHour, windowMs: HOUR, keys: ["person"] },
  { name: PERSON_BUCKETS.invites, limit: PERSON_LIMITS.invitesPerHour, windowMs: HOUR, keys: ["person"] },
  { name: PERSON_BUCKETS.dms, limit: PERSON_LIMITS.newDmsPerHour, windowMs: HOUR, keys: ["person"] },
]);

/**
 * One person's new room, invite or DM (`what`), counted before the write's transaction (429 past its number, nothing
 * counted). `failed` refunds it when the write throws or makes nothing new. A Ctx built by hand without `limits` counts
 * nothing; agents are never counted here (their own buckets and the auth hook's calls bucket hold them).
 */
export function reservePersonWrite(ctx: Pick<Ctx, "limits">, actor: Actor, what: "rooms" | "invites" | "dms"): Slot {
  const limits = ctx.limits as AgentLimits | undefined;
  if (!limits || actor.type !== "user") return NO_SLOT;
  return limits.hit(PERSON_BUCKETS[what], limitKey({ person: actor.id }));
}

/** What a reservation hands back: `failed` refunds it (the write didn't happen), `done` runs after commit. */
export interface Slot {
  failed: (err: unknown) => never;
  done: () => void;
}

/** One operation to count: a bucket and its key. */
export interface Hit { bucket: string; key: string }

interface Log { windowMs: number; times: number[] }

const NO_SLOT: Slot = { failed: (err) => { throw err; }, done: () => {} };

export interface LimitsOptions {
  /** The clock, in milliseconds. Default Date.now; buildApp passes the app's clock. */
  now?: () => number;
  /** Numbers by bucket name for this instance (tests; BuildAppOptions.limits). */
  overrides?: Readonly<Record<string, number>>;
  /** Buckets known to this instance only, besides the registry (tests). */
  buckets?: readonly BucketDef[];
}

/**
 * Sliding-window counters for named buckets, in memory. Every operation's time is kept until it leaves its window, so a
 * bucket's Retry-After is exactly when its oldest counted operation leaves.
 */
export class Limits {
  protected readonly now: () => number;
  private readonly overrides: Readonly<Record<string, number>>;
  private readonly own = new Map<string, BucketDef>();
  /** One sliding log per bucket and key: the times (ms) of the counted operations still inside the window. */
  private readonly logs = new Map<string, Log>();
  private lastSweep = -Infinity;

  constructor(opts: LimitsOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.overrides = { ...opts.overrides };
    for (const b of opts.buckets ?? []) this.own.set(b.name, b);
    for (const name of Object.keys(this.overrides)) this.def(name); // a misspelt override is an error, not ignored
  }

  /** The bucket as this instance counts it (its number overridden here if asked). Throws on an unknown name. */
  def(name: string): BucketDef {
    const d = this.own.get(name) ?? REGISTRY.get(name);
    if (!d) throw new Error(`Unknown rate limit bucket: ${name}`);
    const limit = this.limitOverride(name);
    return limit === undefined ? d : { ...d, limit };
  }

  /** An instance's own number for a bucket, if any (AgentLimits answers from its table). */
  protected limitOverride(name: string): number | undefined {
    return this.overrides[name];
  }

  /** One operation in one bucket: counted, or RateLimitError (nothing counted). `failed` on the slot refunds it. */
  hit(bucket: string, key: string, now: number = this.now()): Slot {
    return this.take([{ bucket, key }], now);
  }

  /** Several buckets at once: every one is checked before any is counted, so a refusal costs nothing. */
  take(hits: readonly Hit[], now: number = this.now()): Slot {
    return this.takeAt(hits, now, () => undefined).slot;
  }

  /**
   * take() with a check that runs after the windows pass and before anything is counted (`gate` throws to refuse), and
   * `after` run once they are counted; the refund undoes what `after` returned through `undo`.
   */
  protected takeAt(hits: readonly Hit[], now: number, gate: () => void, after?: () => (() => void) | undefined): { slot: Slot } {
    this.sweepIfDue(now);
    const resolved = hits.map((h) => {
      const d = this.def(h.bucket);
      if (kindsOfKey(h.key) !== d.keys.map((k) => PREFIX[k]).join("|")) {
        throw new Error(`Rate limit bucket ${d.name} counts ${d.keys.join("+")}, not ${h.key}`);
      }
      return { d, key: `${d.name}|${h.key}` };
    });
    let waitMs = 0;
    let by: string | undefined; // Operations (2026-12-05): the bucket with the longest wait names the refusal
    for (const { d, key } of resolved) {
      const times = this.live(key, now);
      const wait = d.limit <= 0 ? d.windowMs : times.length >= d.limit ? times[times.length - d.limit] + d.windowMs - now : 0;
      if (wait > waitMs) { waitMs = wait; by = d.name; }
    }
    if (waitMs > 0) {
      const err = new RateLimitError(Math.max(1, Math.ceil(waitMs / 1000)));
      Object.defineProperty(err, "bucket", { value: by, enumerable: false }); // never in a body, a log or a comparison
      throw err;
    }
    gate();

    for (const { d, key } of resolved) {
      const log = this.logs.get(key);
      if (log) log.times.push(now);
      else this.logs.set(key, { windowMs: d.windowMs, times: [now] });
    }
    const undo = after?.();
    let refunded = false;
    return {
      slot: {
        failed: (err) => {
          if (!refunded) {
            refunded = true;
            for (const { key } of resolved) {
              const log = this.logs.get(key);
              const i = log ? log.times.lastIndexOf(now) : -1;
              if (log && i >= 0) {
                log.times.splice(i, 1);
                if (!log.times.length) this.logs.delete(key);
              }
            }
            undo?.();
          }
          throw err;
        },
        done: () => {},
      },
    };
  }

  /**
   * Drop every counted time that has left its window, and every log left empty (memory bound). Runs on its own at most
   * once a minute of clock time as operations go on; a timer, if one is ever added, only calls this.
   */
  sweep(now: number = this.now()): void {
    this.lastSweep = now;
    for (const key of [...this.logs.keys()]) {
      if (!this.live(key, now).length) this.logs.delete(key);
    }
  }

  /** What this process holds: every counted time in every live window (the memory tests). */
  held(): number {
    this.sweep(this.now());
    let n = 0;
    for (const log of this.logs.values()) n += log.times.length;
    return n;
  }

  private sweepIfDue(now: number): void {
    if (now - this.lastSweep >= MINUTE) this.sweep(now);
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
}

/**
 * A room's chat run. `tripped` (2026-12-05): its first refusal happened (the line is in the room), so later refusals
 * of this run put no second line; a counted post (the room's number was raised meanwhile) clears it, so reaching the
 * new number trips again.
 */
interface Run { count: number; gen: number; at: number; tripped: boolean }
/** Beta card #21 (2026-12-07): a room's runs, one per agent (by agent id). */
type RoomRuns = Map<string, Run>;

export interface AgentLimitsOptions {
  now?: () => number;
  /** Phase 2's way to change numbers in a test: rows of AGENT_LIMITS. */
  table?: Partial<AgentLimitTable>;
  /** Numbers by bucket name (BuildAppOptions.limits), for any registered bucket; a table row wins for its bucket. */
  overrides?: Readonly<Record<string, number>>;
}

/** The app's Limits: every registered bucket, plus agents' calls, writes, reactions and the "in a row" counter. */
export class AgentLimits extends Limits {
  readonly table: AgentLimitTable;
  /** Per room, per agent (beta card #21): that agent's posts since the last person's post. */
  private readonly runs = new Map<string, RoomRuns>();
  private gens = 0;
  private readonly tableRows: ReadonlyMap<string, keyof AgentLimitTable>;
  private readonly explicitRows: ReadonlySet<keyof AgentLimitTable>;
  private readonly bucketOverrides: Readonly<Record<string, number>>;

  constructor(opts: AgentLimitsOptions = {}) {
    super({ now: opts.now, overrides: opts.overrides });
    this.table = { ...AGENT_LIMITS, ...opts.table };
    this.tableRows = new Map(AGENT_BUCKET_ROWS.map(([name, row]) => [name, row]));
    this.explicitRows = new Set(Object.keys(opts.table ?? {}) as (keyof AgentLimitTable)[]);
    this.bucketOverrides = { ...opts.overrides };
  }

  /** An agent bucket's number is its table row's, unless only a bucket override names it. */
  protected limitOverride(name: string): number | undefined {
    const row = this.tableRows?.get(name);
    if (row && (this.explicitRows.has(row) || this.bucketOverrides[name] === undefined)) return this.table[row];
    return this.bucketOverrides?.[name];
  }

  /** One authenticated agent request (the auth hook). Throws RateLimitError over callsPerAgentPerMin. */
  call(agentId: string): void {
    this.hit(AGENT_BUCKETS.calls, limitKey({ agent: agentId }));
  }

  /**
   * A post or an edit by an agent. Every bucket is checked before any is counted, so a refusal costs nothing.
   * `inARow` (2026-12-05): the room's own number for the run (its settings, read by the caller on this post); absent,
   * the table's postsInARow (default 15). The run's first refusal is waitingTrip (its caller posts the room's line).
   */
  write(w: { agentId: string; ownerId: string; roomId: string; kind: "post" | "edit"; inARow?: number }): Slot {
    const agentRoom = limitKey({ agent: w.agentId, room: w.roomId });
    const ownerRoom = limitKey({ owner: w.ownerId, room: w.roomId });
    const hits: Hit[] = [
      { bucket: AGENT_BUCKETS.writesAgentRoom, key: agentRoom },
      { bucket: AGENT_BUCKETS.writesAgentRoomDay, key: agentRoom },
      { bucket: AGENT_BUCKETS.writesAgent, key: limitKey({ agent: w.agentId }) },
      { bucket: AGENT_BUCKETS.writesOwnerRoom, key: ownerRoom },
      { bucket: AGENT_BUCKETS.writesOwner, key: limitKey({ owner: w.ownerId }) },
      { bucket: AGENT_BUCKETS.writesRoom, key: limitKey({ room: w.roomId }) },
    ];
    if (w.kind !== "post") return this.take(hits);
    const roomId = w.roomId;
    const now = this.now();
    const cap = w.inARow ?? this.table.postsInARow;
    const agentId = w.agentId;
    let run: Run | undefined;
    return this.takeAt(hits, now, () => {
      run = this.runs.get(roomId)?.get(agentId); // read after the sweep: a counter idle for RUN_IDLE_MS is gone by now
      if (run && run.count >= cap) {
        // 2026-12-05: the run's first refusal is the trip (one line in the room); every later one is the plain 429.
        // Review card #3 (Juno): both say the run as it stands (run.count), which is more than `cap` when the owner
        // lowered the number under it, never `cap` alone.
        if (run.tripped) throw waitingForAPerson("room", run.count, cap);
        run.tripped = true;
        throw waitingTrip("room", run.count, cap);
      }
    }, () => {
      const counted = run ?? { count: 0, gen: ++this.gens, at: now, tripped: false };
      counted.count += 1;
      counted.at = now;
      counted.tripped = false; // a post landed: the run wasn't full (its number was raised), so it may trip again
      this.roomRuns(roomId).set(agentId, counted);
      // Only the counter this post added to: a person who posted meanwhile already reset it (a new gen).
      return () => {
        if (this.runs.get(roomId)?.get(agentId) === counted && counted.count > 0) counted.count -= 1;
      };
    }).slot;
  }

  /** A reaction added or removed by an agent. */
  react(agentId: string): Slot {
    return this.hit(AGENT_BUCKETS.reactions, limitKey({ agent: agentId }));
  }

  private roomRuns(roomId: string): RoomRuns {
    let room = this.runs.get(roomId);
    if (!room) this.runs.set(roomId, (room = new Map()));
    return room;
  }

  /** True when this process holds no "in a row" counter for this agent in the room (never seen, or dropped after RUN_IDLE_MS). */
  needsRunSeed(roomId: string, agentId: string): boolean {
    return !this.runs.get(roomId)?.has(agentId);
  }

  /**
   * 2026-12-05 (agentRunOf): the room's chat run as this process counts it, the number the next agent post is compared
   * with; undefined when it holds no live counter (never seen, a restart, or idle RUN_IDLE_MS: the next post seeds one
   * from the rows). A read: it counts, seeds and sweeps nothing.
   */
  runCount(roomId: string, agentId: string): number | undefined {
    const run = this.runs.get(roomId)?.get(agentId);
    return run && run.at > this.now() - RUN_IDLE_MS ? run.count : undefined;
  }

  /**
   * Start a room's counter from the database's trailing agent posts; ignored if a counter appeared meanwhile.
   * `tripped` (2026-12-05): the room's agents.waiting line already stands for this run (chat/waiting.ts
   * waitingLineStands), so a restart doesn't put a second one in the room.
   */
  seedRun(roomId: string, agentId: string, trailingAgentPosts: number, tripped = false): void {
    const room = this.roomRuns(roomId);
    if (!room.has(agentId)) room.set(agentId, { count: trailingAgentPosts, gen: ++this.gens, at: this.now(), tripped });
  }

  /**
   * A person's post committed in this room: every agent may post again. Each agent counted here starts over at 0 (a new
   * gen, so a refund of a post counted before it changes nothing); an agent not counted here seeds from the rows on its
   * next post, which count only its posts after this one.
   */
  personPosted(roomId: string): void {
    const at = this.now();
    const room = this.runs.get(roomId);
    if (room) for (const agentId of [...room.keys()]) room.set(agentId, { count: 0, gen: ++this.gens, at, tripped: false });
    for (const hear of this.postHearers) hear(roomId);
  }

  private readonly postHearers: ((roomId: string) => void)[] = [];
  /**
   * TABLETOP-SPEC T1a: another in-memory run that a person's committed chat post resets (tabletop/limits.ts, the dice
   * run). Called once per run kept on this instance; the chat counter above is unchanged by it.
   */
  onPersonPosted(hear: (roomId: string) => void): void {
    this.postHearers.push(hear);
  }

  /** The windows' sweep, plus every agent counter idle for RUN_IDLE_MS (and rooms left with none). */
  sweep(now: number = this.now()): void {
    super.sweep(now);
    for (const [roomId, room] of [...this.runs]) {
      for (const [agentId, run] of [...room]) if (run.at <= now - RUN_IDLE_MS) room.delete(agentId);
      if (!room.size) this.runs.delete(roomId);
    }
  }

  /**
   * What this process holds: every counted time in every live window plus one per room counter. For the memory tests:
   * a refused operation adds nothing (so each log stays at or under its limit), and it all falls to 0 once a day has
   * passed with no operation, whoever the agents were (deleted, removed or still here).
   */
  held(): number {
    const windows = super.held(); // sweeps, room counters included
    let runs = 0;
    for (const room of this.runs.values()) runs += room.size;
    return windows + runs;
  }
}

/**
 * How many of the room's newest messages, up to `max`, are agents' with no person's between (deleted ones count: they
 * were posted). Seeds a room's counter in a process that has none (a restart, or a day idle).
 * PHASE3-SPEC B1: chat only. A stored system line (kind 'system') neither counts nor breaks the run, as it takes no
 * write slot and is not a person's post (chat/system-lines.ts postSystemLine never calls reserveWrite).
 */
export async function trailingAgentPosts(db: Db | Tx, roomId: string, max: number, agentId?: string): Promise<number> {
  return (await trailingAgentRun(db, roomId, max, agentId)).length;
}

/**
 * The ids of the room's trailing agent chat posts (the run), newest first, up to `max`: what trailingAgentPosts counts.
 * With `agentId` (beta card #21, the brake's own run since 2026-12-07): that agent's chat posts since the room's last
 * person's chat post. Without it, every agent's trailing posts (the room-wide count some tests and reads still use).
 * 2026-12-05: `max` is the room's own number (a room set to 40 seeds up to 40), and the trip's audit row lists these.
 */
export async function trailingAgentRun(db: Db | Tx, roomId: string, max: number, agentId?: string): Promise<string[]> {
  if (agentId !== undefined) {
    // Beta card #21 (2026-12-07): one agent's run, its chat posts after the room's newest person's chat post (other
    // agents' posts between neither count nor break it). By seq, the commit order (PGlite gives equal timestamps).
    const rows = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(
        eq(messages.roomId, roomId), eq(messages.kind, "chat"), eq(messages.authorType, "agent"), eq(messages.authorId, agentId),
        sql`${messages.seq} > coalesce((select max(p.seq) from messages p where p.room_id = ${roomId} and p.kind = 'chat' and p.author_type <> 'agent'), 0)`,
      ))
      .orderBy(desc(messages.seq))
      .limit(max);
    return rows.map((r) => r.id);
  }
  const rows = await db
    .select({ id: messages.id, type: messages.authorType })
    .from(messages)
    .where(and(eq(messages.roomId, roomId), eq(messages.kind, "chat")))
    .orderBy(desc(messages.createdAt), desc(messages.seq))
    .limit(max);
  const out: string[] = [];
  for (const r of rows) {
    if (r.type !== "agent") break;
    out.push(r.id);
  }
  return out;
}

/**
 * 2026-12-05: does the agent's agents.waiting line stand for its run now (it is newer than the newest chat post by a
 * person or by that agent, so its run hasn't moved since it tripped)? Seeds a counter's `tripped`, and
 * chat/waiting.ts asks it again under the message-order lock so two refusals never put two lines in the room.
 */
export async function waitingLineStands(db: Db | Tx, roomId: string, agentId: string): Promise<boolean> {
  // Beta card #21 (2026-12-07): the agent's own line (its author is the refused agent), standing while neither that
  // agent nor any person has posted chat since; other agents' posts don't end it, as they don't end its run.
  const [line] = await db
    .select({ seq: messages.seq })
    .from(messages)
    .where(and(
      eq(messages.roomId, roomId), eq(messages.kind, "system"), sql`${messages.system}->>'kind' = 'agents.waiting'`,
      eq(messages.authorType, "agent"), eq(messages.authorId, agentId),
    ))
    .orderBy(desc(messages.seq))
    .limit(1);
  if (!line) return false;
  const [chat] = await db
    .select({ seq: messages.seq })
    .from(messages)
    .where(and(
      eq(messages.roomId, roomId), eq(messages.kind, "chat"),
      sql`(${messages.authorType} <> 'agent' or ${messages.authorId} = ${agentId})`,
    ))
    .orderBy(desc(messages.seq))
    .limit(1);
  return !chat || Number(line.seq) > Number(chat.seq);
}

/**
 * A room's own number for one of its runs as stored in its settings (settings.agents.postsInARow or
 * .cardCommentsInARow), or undefined when none is stored or the stored value is out of range (the default then).
 */
export function roomRunNumber(settings: unknown, key: RoomRunSetting): number | undefined {
  const a = settings && typeof settings === "object" ? (settings as { agents?: unknown }).agents : undefined;
  const v = a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, unknown>)[key] : undefined;
  return roomRunOk(key, v) ? v : undefined;
}
/** The room's own number for its chat run, or undefined: the table's postsInARow then (default 15). */
export const roomPostsInARow = (settings: unknown) => roomRunNumber(settings, "postsInARow");

/**
 * The room's chat brake as an agent sees it before it hits it (2026-12-05, Ziggy in Ren's Place: "If I could see my own
 * post budget, I'd pace myself instead of bouncing off it"; ticket d-20261205-232539). `limit`: the room's number, as
 * reserveWrite reads it (`settings`, the room row's, else the table's postsInARow). `count`: THIS agent's run (beta card
 * #21, 2026-12-07) as this process's limiter holds it (what its next post is compared with), or with no counter here
 * its chat posts since the room's last person's post, up to `limit` (what that post would seed from). System lines
 * (rolls, arena lines, the waiting line) never count, as for the brake itself. `hint` when AGENT_RUN_WARN or fewer are left (packages/shared agentRunHint). A read: it
 * counts and seeds nothing. chat/service.ts puts it on an agent's post answer and its pages (so REST and MCP alike).
 * Tests: chat/agent-run.test.ts.
 */
export async function agentRunOf(ctx: Pick<Ctx, "db" | "limits">, roomId: string, settings: unknown, agentId: string): Promise<AgentRun> {
  const limits = ctx.limits as AgentLimits | undefined;
  const limit = roomPostsInARow(settings) ?? limits?.table.postsInARow ?? AGENT_LIMITS.postsInARow;
  const count = limits?.runCount(roomId, agentId) ?? (await trailingAgentPosts(ctx.db, roomId, limit, agentId));
  const hint = agentRunHint(count, limit);
  return { count, limit, ...(hint ? { hint } : {}) };
}

/**
 * A post or edit in `roomId` (chat/service.ts, before its transaction; `failed` refunds when it throws). An agent is
 * counted and may be refused (RateLimitError); since decision 9 (2026-12-04) a person is too (PERSON_BUCKETS), and their
 * committed post (`done`) resets the room's "in a row" counter. `ownerId` when the caller has it (postMessage's author),
 * else read here.
 * A Ctx built by hand without `limits` (some service-level tests) counts nothing; buildApp's always has one.
 */
export async function reserveWrite(
  ctx: Pick<Ctx, "db" | "limits">, actor: Actor, ownerId: string | undefined, roomId: string, kind: "post" | "edit",
  inARow?: number,
): Promise<Slot> {
  const limits = ctx.limits as AgentLimits | undefined;
  if (!limits) return NO_SLOT;
  if (actor.type !== "agent") {
    // Decision 9 (2026-12-04): a person's posts and edits count too, in one room and across rooms (both checked before
    // either is counted); a refusal is 429 "Slow down" and costs nothing.
    const slot = limits.take([
      { bucket: PERSON_BUCKETS.postsRoom, key: limitKey({ person: actor.id, room: roomId }) },
      { bucket: PERSON_BUCKETS.posts, key: limitKey({ person: actor.id }) },
    ]);
    return kind === "post" ? { ...slot, done: () => limits.personPosted(roomId) } : slot;
  }
  if (ownerId === undefined) {
    const [row] = await ctx.db.select({ ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, actor.id)).limit(1);
    ownerId = row?.ownerId ?? actor.id; // a missing row can't post (membership), but never share a bucket by accident
  }
  // 2026-12-05: the room's own number (postMessage reads the room's settings on every post); the seed looks back as far
  // as it, so a restart can't hand agents a fresh run in a room set above the default either.
  const cap = inARow ?? limits.table.postsInARow;
  if (kind === "post" && limits.needsRunSeed(roomId, actor.id)) {
    const n = await trailingAgentPosts(ctx.db, roomId, cap, actor.id);
    limits.seedRun(roomId, actor.id, n, n >= cap && (await waitingLineStands(ctx.db, roomId, actor.id)));
  }
  return limits.write({ agentId: actor.id, ownerId, roomId, kind, inARow: cap });
}

/**
 * A reaction added or removed (setReaction, before its transaction). Since decision 9 (2026-12-04) a person's count too,
 * PERSON_LIMITS.reactionsPerMin a minute.
 */
export function reserveReaction(ctx: Pick<Ctx, "limits">, actor: Actor): Slot {
  const limits = ctx.limits as AgentLimits | undefined;
  if (!limits) return NO_SLOT;
  if (actor.type !== "agent") return limits.hit(PERSON_BUCKETS.reactions, limitKey({ person: actor.id }));
  return limits.react(actor.id);
}
