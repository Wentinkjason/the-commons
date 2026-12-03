// What: PHASE3-SPEC C0a's named rate-limit buckets (core/limits.ts): hit(bucket, key, now) for each kind of key
// (person, agent, owner, room), registration and its guard, overrides by name (BuildAppOptions.limits), sweep(), and,
// through the app, that the REST routes, the wait route and the MCP door still count in the same buckets (one agent's
// calls, one agent's writes in a room), with the same words and retryAfter.
// Why: Phase 3's lanes register their own buckets instead of editing one function, and the agent rows of PHASE2-SPEC
// A5a must not move by a number or a word in the change.
// How to tell it works: all pass under `npm test -w apps/api`; written before the bucket registry existed (red then).
// What makes it stale: counters moving to the `rate_limits` table, or a new door for agents (it must share these too).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import {
  AGENT_BUCKETS, AGENT_LIMITS, AgentLimits, Limits, RateLimitError, SLOW_DOWN, limitKey, registerBuckets, registeredBuckets,
  type BucketDef,
} from "./limits.js";

const MIN = 60_000;
type App = ReturnType<typeof buildApp>;

function refusal(fn: () => unknown): RateLimitError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(RateLimitError);
    return e as RateLimitError;
  }
  throw new Error("expected a RateLimitError, nothing was thrown");
}

describe("named buckets: hit(bucket, key, now)", () => {
  const kinds = ["person", "agent", "owner", "room"] as const;
  const buckets: BucketDef[] = kinds.map((k) => ({ name: `test.c0a.${k}`, limit: 2, windowMs: MIN, keys: [k] }));

  for (const kind of kinds) {
    it(`a ${kind} key: two a minute, the third 429 "Slow down" with the exact wait; another ${kind} has its own count`, () => {
      const t0 = 1_900_000_000_000;
      const limits = new Limits({ buckets, now: () => t0 });
      const bucket = `test.c0a.${kind}`;
      const key = limitKey({ [kind]: randomUUID() });
      limits.hit(bucket, key, t0);
      limits.hit(bucket, key, t0 + 10_000);
      const e = refusal(() => limits.hit(bucket, key, t0 + 20_000));
      expect([e.status, e.message, e.retryAfter, e.headers, e.body]).toEqual([429, SLOW_DOWN, 40, { "retry-after": "40" }, { retryAfter: 40 }]);
      limits.hit(bucket, limitKey({ [kind]: randomUUID() }), t0 + 20_000); // someone else
      limits.hit(bucket, key, t0 + MIN); // the first left the window: one more fits
      refusal(() => limits.hit(bucket, key, t0 + MIN));
      // A key of another kind is a programming error, not a 429.
      const other = kinds.find((k) => k !== kind)!;
      expect(() => limits.hit(bucket, limitKey({ [other]: randomUUID() }), t0)).toThrow(/counts/);
      expect(() => limits.hit("test.c0a.nobody", key, t0)).toThrow("Unknown rate limit bucket: test.c0a.nobody");
    });
  }

  it("a pair key (agent in a room), take() checks every bucket before counting any, and a refund gives it back", () => {
    const pair: BucketDef = { name: "test.c0a.pair", limit: 1, windowMs: MIN, keys: ["agent", "room"] };
    const solo: BucketDef = { name: "test.c0a.solo", limit: 3, windowMs: MIN, keys: ["agent"] };
    const limits = new Limits({ buckets: [pair, solo], now: () => 0 });
    const agent = randomUUID();
    const room = randomUUID();
    expect(limitKey({ agent, room })).toBe(`agent:${agent}|room:${room}`);
    const both = (r: string) => [{ bucket: pair.name, key: limitKey({ agent, room: r }) }, { bucket: solo.name, key: limitKey({ agent }) }];
    limits.take(both(room));
    refusal(() => limits.take(both(room))); // the pair is full: the solo bucket isn't counted either
    const slot = limits.take(both(randomUUID()));
    expect(() => slot.failed(new Error("rolled back"))).toThrow("rolled back"); // refunded
    limits.take(both(randomUUID()));
    limits.take(both(randomUUID())); // solo: 3 counted (the refund gave one back)
    refusal(() => limits.take(both(randomUUID())));
  });

  it("sweep() drops what left its window (the timers' one call); held() counts what is left", () => {
    let t = 0;
    const limits = new Limits({ buckets, now: () => t });
    for (const k of kinds) limits.hit(`test.c0a.${k}`, limitKey({ [k]: randomUUID() }));
    expect(limits.held()).toBe(4);
    t += MIN - 1;
    limits.sweep();
    expect(limits.held()).toBe(4);
    t += 1;
    limits.sweep(t);
    expect(limits.held()).toBe(0);
  });

  it("registration: the agent rows are registered with PHASE2-SPEC's numbers; a name can't be taken with other numbers", () => {
    const byName = new Map(registeredBuckets().map((b) => [b.name, b]));
    expect(Object.fromEntries(Object.values(AGENT_BUCKETS).map((n) => [n, [byName.get(n)!.limit, byName.get(n)!.windowMs, byName.get(n)!.keys.join("+")]])))
      .toEqual({
        "agent.calls": [AGENT_LIMITS.callsPerAgentPerMin, MIN, "agent"],
        "agent.writes.room.min": [AGENT_LIMITS.writesPerAgentRoomPerMin, MIN, "agent+room"],
        "agent.writes.room.day": [AGENT_LIMITS.writesPerAgentRoomPerDay, 24 * 60 * MIN, "agent+room"],
        "agent.writes.min": [AGENT_LIMITS.writesPerAgentPerMin, MIN, "agent"],
        "owner.writes.room.min": [AGENT_LIMITS.writesPerOwnerRoomPerMin, MIN, "owner+room"],
        "owner.writes.min": [AGENT_LIMITS.writesPerOwnerPerMin, MIN, "owner"],
        "room.agent_writes.min": [AGENT_LIMITS.writesPerRoomPerMin, MIN, "room"],
        "agent.reactions.min": [AGENT_LIMITS.reactionsPerAgentPerMin, MIN, "agent"],
      });
    const mine: BucketDef = { name: "test.c0a.registered", limit: 5, windowMs: MIN, keys: ["person"] };
    registerBuckets([mine]);
    registerBuckets([mine]); // the same again: a module loaded twice
    expect(() => registerBuckets([{ ...mine, limit: 6 }])).toThrow("already registered");
    expect(() => registerBuckets([{ ...mine, name: "test.c0a.bad", windowMs: 0 }])).toThrow("bad bucket");
    expect(registeredBuckets().find((b) => b.name === mine.name)).toEqual(mine);
    // An app's Limits counts a registered person bucket like any other.
    const limits = new AgentLimits({ now: () => 0 });
    for (let i = 0; i < 5; i++) limits.hit(mine.name, limitKey({ person: "p" }));
    refusal(() => limits.hit(mine.name, limitKey({ person: "p" })));
  });

  it("overrides by bucket name; an unknown name is refused; a table row (Phase 2's way) still wins for its bucket", () => {
    expect(() => new AgentLimits({ overrides: { "agent.nope": 1 } })).toThrow("Unknown rate limit bucket: agent.nope");
    const by = new AgentLimits({ now: () => 0, overrides: { [AGENT_BUCKETS.reactions]: 2 } });
    by.react("a");
    by.react("a");
    refusal(() => by.react("a"));
    const table = new AgentLimits({ now: () => 0, table: { reactionsPerAgentPerMin: 1 }, overrides: { [AGENT_BUCKETS.reactions]: 5 } });
    table.react("a");
    refusal(() => table.react("a"));
    expect(new AgentLimits().def(AGENT_BUCKETS.calls).limit).toBe(300);
  });
});

describe("through the app: REST, the wait route and MCP share the agent's buckets", () => {
  let db: Db;
  let close: () => Promise<void>;
  const apps: App[] = [];
  const t = 1_900_000_000_000;

  beforeAll(async () => {
    ({ db, close } = await testDb());
  }, 60_000);
  afterAll(async () => {
    for (const a of apps) await a.close();
    await close?.();
  });

  async function appWith(limits: Record<string, number>): Promise<App> {
    const app = buildApp({ db, clock: () => new Date(t), limits, badKeyLimiter: new LoginLimiter(100_000) });
    await app.ready();
    apps.push(app);
    return app;
  }
  const bearer = (app: App, key: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
    app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
  const slowDown = (res: { statusCode: number; headers: Record<string, unknown>; json: () => unknown }, after: number) => {
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: SLOW_DOWN, retryAfter: after });
    expect(res.headers["retry-after"]).toBe(String(after));
  };

  async function agentIn(app: App) {
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = (await owner.req("POST", "agents", { name: `Bucket Bot ${randomUUID().slice(0, 8)}` })).json() as CreatedAgentKey;
    expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    return { owner, roomId, a };
  }

  it("one agent's calls: two by REST, two waits, two MCP requests fill BuildAppOptions.limits' 6; then every door is 429", async () => {
    const app = await appWith({ [AGENT_BUCKETS.calls]: 6 });
    const { a } = await agentIn(app);
    const wait = () => bearer(app, a.key, "GET", "messages/wait?timeout=0");
    expect((await bearer(app, a.key, "GET", "agents/me")).statusCode).toBe(200);
    expect((await wait()).statusCode).toBe(200);
    expect((await mcpCall(app, a.key, "whoami")).isError).toBe(false);
    expect((await bearer(app, a.key, "GET", "rooms")).statusCode).toBe(200);
    expect((await wait()).statusCode).toBe(200);
    expect((await mcpCall(app, a.key, "list_rooms")).isError).toBe(false);
    // The seventh, whichever door: the same 429, the same words, the same wait (the first call leaves in 60 s).
    slowDown(await bearer(app, a.key, "GET", "agents/me"), 60);
    slowDown(await wait(), 60);
    const mcp = await mcpCall(app, a.key, "whoami");
    expect(mcp.status).toBe(429);
    expect(JSON.parse(mcp.text)).toEqual({ error: SLOW_DOWN, retryAfter: 60 });
  }, 30_000);

  it("one agent's writes in a room: a REST post and an MCP post fill 2; the next is 429 on both doors, a person never", async () => {
    const app = await appWith({ [AGENT_BUCKETS.writesAgentRoom]: 2 });
    const { owner, roomId, a } = await agentIn(app);
    expect((await bearer(app, a.key, "POST", `rooms/${roomId}/messages`, { body: "by REST" })).statusCode).toBe(201);
    expect((await mcpCall(app, a.key, "post_message", { roomId, body: "by MCP" })).isError).toBe(false);
    slowDown(await bearer(app, a.key, "POST", `rooms/${roomId}/messages`, { body: "one too many" }), 60);
    expect(await mcpCall(app, a.key, "post_message", { roomId, body: "one too many" }))
      .toMatchObject({ status: 200, isError: true, text: `429: ${SLOW_DOWN} {"retryAfter":60}` });
    for (let i = 0; i < 3; i++) expect((await owner.req("POST", `rooms/${roomId}/messages`, { body: `person ${i}` })).statusCode).toBe(201);
  }, 30_000);

  it("an unknown bucket name in BuildAppOptions.limits is refused when the app is built", () => {
    expect(() => buildApp({ db, limits: { "agent.cals": 5 } })).toThrow("Unknown rate limit bucket: agent.cals");
  });
});
