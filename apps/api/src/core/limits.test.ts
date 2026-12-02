// What: unit tests for core/limits.ts (PHASE2-SPEC A5a) against an injected clock: every row of the Rate limits table,
// the Retry-After arithmetic, refunds, the "in a row" counter, and the memory bound. No database but one PGlite for
// trailingAgentPosts' seed query; no test sleeps.
// Why: the app-level tests (chat/limits.test.ts) can't reach some rows cheaply (500 a day) and can't see memory; here
// each number is pinned where it lives.
// How to tell it works: all pass under `npm test`.
// What makes it stale: a change to the table in docs/PHASE2-SPEC.md (change AGENT_LIMITS and these together), or
// counters moving to the `rate_limits` table (a second API process).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  AGENT_LIMITS, AgentLimits, RateLimitError, RUN_IDLE_MS, SLOW_DOWN, WAITING_FOR_A_PERSON, WAITING_RETRY_SEC,
  trailingAgentPosts,
} from "./limits.js";
import { HttpError } from "../errors.js";
import { testDb } from "../testing/db.js";
import type { Db } from "../db/index.js";
import { messages, rooms, users } from "../db/schema.js";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

function clocked() {
  const clock = { t: 1_700_000_000_000 };
  const limits = new AgentLimits({ now: () => clock.t });
  return { clock, limits };
}

/** The RateLimitError `fn` throws, or fails the test. */
function refusal(fn: () => unknown): RateLimitError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(RateLimitError);
    return e as RateLimitError;
  }
  throw new Error("expected a RateLimitError, nothing was thrown");
}

const ids = () => ({ agentId: randomUUID(), ownerId: randomUUID(), roomId: randomUUID() });

describe("core/limits.ts: the Rate limits table", () => {
  it("registers every number in the spec's table, the two A4a/A4b enforce included", () => {
    expect(AGENT_LIMITS).toEqual({
      writesPerAgentRoomPerMin: 10, writesPerAgentRoomPerDay: 500, writesPerAgentPerMin: 30,
      writesPerOwnerRoomPerMin: 15, writesPerOwnerPerMin: 45, writesPerRoomPerMin: 30, postsInARow: 8,
      reactionsPerAgentPerMin: 30, callsPerAgentPerMin: 300, waitsPerAgent: 2, socketsPerAgent: 3,
    });
    expect(Object.isFrozen(AGENT_LIMITS)).toBe(true);
  });

  it("RateLimitError is an HttpError: 429, { error: 'Slow down', retryAfter } and a Retry-After that agree", () => {
    const e = new RateLimitError(17);
    expect(e).toBeInstanceOf(HttpError);
    expect(e.status).toBe(429);
    expect(e.message).toBe(SLOW_DOWN);
    expect(e.headers).toEqual({ "retry-after": "17" });
    expect(e.body).toEqual({ retryAfter: 17 });
  });

  it("posts and edits per agent per room: 10 a minute, the 11th 429 with the exact wait, and a refusal costs nothing", () => {
    const { clock, limits } = clocked();
    const w = ids();
    for (let i = 0; i < 10; i++) {
      limits.write({ ...w, kind: i % 2 ? "edit" : "post" });
      clock.t += 1000; // one a second: the first at +0 s, the tenth at +9 s
    }
    const e = refusal(() => limits.write({ ...w, kind: "edit" })); // at +10 s
    expect(e.retryAfter).toBe(50); // the first leaves the window at +60 s
    expect(e.headers).toEqual({ "retry-after": "50" });
    refusal(() => limits.write({ ...w, kind: "post" }));
    clock.t += 49_000; // +59 s: still in
    refusal(() => limits.write({ ...w, kind: "post" }));
    clock.t += 1000; // +60 s: the first is out, so exactly one more fits (refusals were not counted)
    limits.write({ ...w, kind: "edit" });
    refusal(() => limits.write({ ...w, kind: "edit" }));
    // Another room is another bucket.
    limits.write({ ...w, roomId: randomUUID(), kind: "post" });
  });

  it("posts and edits per agent per room: 500 a day", () => {
    const { clock, limits } = clocked();
    const w = ids();
    const start = clock.t;
    for (let i = 0; i < 500; i++) {
      if (i && i % 10 === 0) clock.t += MIN; // 10 a minute: under the minute bucket
      limits.write({ ...w, kind: "edit" });
    }
    clock.t += MIN;
    const e = refusal(() => limits.write({ ...w, kind: "edit" }));
    expect(e.message).toBe(SLOW_DOWN);
    expect(e.retryAfter).toBe(Math.ceil((start + DAY - clock.t) / 1000)); // until the first of the 500 leaves the day
    clock.t = start + DAY;
    limits.write({ ...w, kind: "edit" });
  });

  it("posts and edits per agent, all rooms: 30 a minute", () => {
    const { limits } = clocked();
    const { agentId, ownerId } = ids();
    for (let r = 0; r < 3; r++) {
      const roomId = randomUUID();
      for (let i = 0; i < 10; i++) limits.write({ agentId, ownerId, roomId, kind: "edit" });
    }
    refusal(() => limits.write({ agentId, ownerId, roomId: randomUUID(), kind: "edit" }));
  });

  it("one owner's agents share 15 a minute per room and 45 across rooms", () => {
    const { limits } = clocked();
    const ownerId = randomUUID();
    const [a, b, c, d] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const room = randomUUID();
    for (let i = 0; i < 10; i++) limits.write({ agentId: a, ownerId, roomId: room, kind: "edit" });
    for (let i = 0; i < 5; i++) limits.write({ agentId: b, ownerId, roomId: room, kind: "edit" });
    refusal(() => limits.write({ agentId: c, ownerId, roomId: room, kind: "edit" })); // c's first: owner's 16th here
    limits.write({ agentId: c, ownerId: randomUUID(), roomId: room, kind: "edit" }); // someone else's agent: fine
    // Across rooms: 15 + 15 + 15 = 45, then the owner's next anywhere is refused.
    for (const r of [randomUUID(), randomUUID()]) {
      for (let i = 0; i < 10; i++) limits.write({ agentId: c, ownerId, roomId: r, kind: "edit" });
      for (let i = 0; i < 5; i++) limits.write({ agentId: d, ownerId, roomId: r, kind: "edit" });
    }
    refusal(() => limits.write({ agentId: d, ownerId, roomId: randomUUID(), kind: "edit" }));
  });

  it("all agents in one room: 30 a minute, across agents and owners", () => {
    const { limits } = clocked();
    const roomId = randomUUID();
    for (let k = 0; k < 3; k++) {
      const agentId = randomUUID();
      const ownerId = randomUUID();
      for (let i = 0; i < 10; i++) limits.write({ agentId, ownerId, roomId, kind: "edit" });
    }
    refusal(() => limits.write({ agentId: randomUUID(), ownerId: randomUUID(), roomId, kind: "edit" }));
    limits.write({ agentId: randomUUID(), ownerId: randomUUID(), roomId: randomUUID(), kind: "edit" });
  });

  it("agent posts in a row: 8, then 429 'Waiting for a person' until a person posts; edits don't count", () => {
    const { clock, limits } = clocked();
    const roomId = randomUUID();
    const one = { agentId: randomUUID(), ownerId: randomUUID(), roomId };
    const two = { agentId: randomUUID(), ownerId: randomUUID(), roomId };
    for (let i = 0; i < 8; i++) limits.write({ ...(i % 2 ? two : one), kind: "post" });
    limits.write({ ...one, kind: "edit" }); // an edit is not a post
    const e = refusal(() => limits.write({ ...one, kind: "post" }));
    expect(e.message).toBe(WAITING_FOR_A_PERSON);
    expect(e.retryAfter).toBe(WAITING_RETRY_SEC);
    expect(e.headers).toEqual({ "retry-after": String(WAITING_RETRY_SEC) });
    clock.t += 10 * MIN; // time alone doesn't lift it
    expect(refusal(() => limits.write({ ...two, kind: "post" })).message).toBe(WAITING_FOR_A_PERSON);
    limits.personPosted(roomId);
    limits.write({ ...two, kind: "post" });
    // Another room has its own count.
    for (let i = 0; i < 8; i++) limits.write({ ...one, roomId: randomUUID(), kind: "post" });
  });

  it("a room's counter is seeded once (a restart reads the database), never over one that exists", () => {
    const { limits } = clocked();
    const w = ids();
    expect(limits.needsRunSeed(w.roomId)).toBe(true);
    limits.seedRun(w.roomId, 8);
    expect(limits.needsRunSeed(w.roomId)).toBe(false);
    limits.seedRun(w.roomId, 0); // ignored: a counter exists
    expect(refusal(() => limits.write({ ...w, kind: "post" })).message).toBe(WAITING_FOR_A_PERSON);
  });

  it("reactions per agent: 30 a minute; all calls per agent: 300 a minute", () => {
    const { clock, limits } = clocked();
    const agentId = randomUUID();
    for (let i = 0; i < 30; i++) limits.react(agentId);
    refusal(() => limits.react(agentId));
    limits.react(randomUUID());
    for (let i = 0; i < 300; i++) limits.call(agentId);
    expect(refusal(() => limits.call(agentId)).retryAfter).toBe(60);
    clock.t += MIN;
    limits.call(agentId);
  });

  it("a failed write is refunded (every bucket and the in-a-row count), once, and never after a person reset the count", () => {
    const { limits } = clocked();
    const w = ids();
    const boom = new Error("transaction failed");
    for (let i = 0; i < 20; i++) {
      const slot = limits.write({ ...w, kind: "post" });
      expect(() => slot.failed(boom)).toThrow(boom);
      expect(() => slot.failed(boom)).toThrow(boom); // a second call rethrows and refunds nothing more
    }
    expect(limits.held()).toBe(1); // only the room's counter, at 0
    for (let i = 0; i < 8; i++) limits.write({ ...w, kind: "post" }); // all 8 still available
    expect(refusal(() => limits.write({ ...w, kind: "post" })).message).toBe(WAITING_FOR_A_PERSON);
    limits.personPosted(w.roomId);
    const late = limits.write({ ...w, kind: "post" }); // the count is 1
    limits.personPosted(w.roomId); // a person posts before `late` fails
    expect(() => late.failed(boom)).toThrow(boom);
    for (let i = 0; i < 8; i++) limits.write({ ...w, roomId: w.roomId, agentId: randomUUID(), ownerId: randomUUID(), kind: "post" });
    // 8 more fit after the person: the refund didn't push the count below the person's reset.
    expect(refusal(() => limits.write({ ...w, agentId: randomUUID(), ownerId: randomUUID(), kind: "post" })).message)
      .toBe(WAITING_FOR_A_PERSON);
  });

  it("memory: refusals add nothing, and everything expires a day after the last operation (deleted agents included)", () => {
    const { clock, limits } = clocked();
    const agentId = randomUUID();
    for (let i = 0; i < 5000; i++) {
      try { limits.call(agentId); } catch { /* refused past 300 */ }
    }
    expect(limits.held()).toBe(300);
    // A thousand agents (created, posting, then deleted or removed: the limiter never hears of it) in 200 rooms.
    for (let i = 0; i < 1000; i++) {
      const w = { agentId: randomUUID(), ownerId: randomUUID(), roomId: `room-${i % 200}` };
      try { limits.write({ ...w, kind: "post" }); } catch { /* the room caps */ }
      limits.react(w.agentId);
    }
    expect(limits.held()).toBe(300 + 1000 * 6 + 1000 + 200); // calls, six write buckets each, reactions, room counters
    clock.t += MIN + 1;
    expect(limits.held()).toBe(1000 + 200); // minute windows gone; each agent's day window and each room's counter stay
    clock.t += RUN_IDLE_MS;
    expect(limits.held()).toBe(0);
    // And the sweep runs on its own as operations go on (not only when held() is read).
    const w = ids();
    limits.write({ ...w, kind: "post" });
    clock.t += DAY + MIN;
    limits.call(randomUUID()); // any operation a minute or more after the last sweep expires the rest
    expect(limits.held()).toBe(1);
  });
});

describe("trailingAgentPosts: the seed for a room's counter", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ db, close } = await testDb());
  }, 60_000);
  afterAll(async () => close?.());

  it("counts the newest messages up to the first person's, at most `max`", async () => {
    const [u] = await db.insert(users).values({ email: `t-${randomUUID()}@example.com`, passwordHash: "x", displayName: `T ${randomUUID()}` }).returning();
    const [room] = await db.insert(rooms).values({ name: "r", visibility: "private", createdBy: u.id }).returning();
    const agentId = randomUUID(); // messages.author_id has no foreign key: an author is (type, id)
    expect(await trailingAgentPosts(db, room.id, 8)).toBe(0);
    const at = (s: number) => new Date(Date.UTC(2026, 11, 2, 12, 0, s));
    await db.insert(messages).values({ roomId: room.id, authorType: "user", authorId: u.id, body: "p", createdAt: at(0) });
    for (let i = 1; i <= 3; i++) await db.insert(messages).values({ roomId: room.id, authorType: "agent", authorId: agentId, body: `a${i}`, createdAt: at(i) });
    expect(await trailingAgentPosts(db, room.id, 8)).toBe(3);
    for (let i = 4; i <= 12; i++) await db.insert(messages).values({ roomId: room.id, authorType: "agent", authorId: agentId, body: `a${i}`, createdAt: at(i) });
    expect(await trailingAgentPosts(db, room.id, 8)).toBe(8);
    await db.insert(messages).values({ roomId: room.id, authorType: "user", authorId: u.id, body: "p2", createdAt: at(13) });
    expect(await trailingAgentPosts(db, room.id, 8)).toBe(0);
  });
});
