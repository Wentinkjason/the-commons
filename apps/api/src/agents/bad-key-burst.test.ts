// What: a parallel burst of agent keys from one address (outside review 2026-12-02, M4). Bad keys: at most
// KEY_LOOKUPS_AT_ONCE reach the database (401), the rest are 429 "retry in 1 s" before any lookup, and once those fail
// the bad-key window refuses the next one as before. Good keys: a burst under that cap all pass, and nothing of theirs
// is counted as bad. The URL-key path (revokeLeakedKeys) takes the same reservation.
// Why: the bad-key limiter was peeked before the lookup and hit after a failure, so every request of a burst passed the
// peek before any had failed and every one queried Postgres.
// How to tell it works: `npm test -w apps/api`; on the code before, all 80 bad keys of the burst are looked up (80 401s).
// What makes it stale: BAD_KEY_MAX / KEY_LOOKUPS_AT_ONCE changing (the test reads both), or the auth hook moving.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { BAD_KEY_MAX, KEY_LOOKUPS_AT_ONCE, newBadKeyLimiter, revokeLeakedKeys } from "./auth.js";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

/** A well-formed key (cmn_ + 12 hex + _ + 43) that belongs to nobody: each one is looked up. */
const badKey = (i: number) => `cmn_${(0xabc000000000 + i).toString(16)}_${"x".repeat(37)}${String(i).padStart(6, "0")}`;
const get = (app: ReturnType<typeof buildApp>, key: string) =>
  app.inject({ method: "GET", url: "/api/v1/agents/me", headers: { authorization: `Bearer ${key}` } });

describe("M4: a burst of agent keys from one address", () => {
  it("80 bad keys at once: at most KEY_LOOKUPS_AT_ONCE are looked up (401), the rest 429 retry 1 s; then the window is closed", async () => {
    const app = buildApp({ db });
    await app.ready();
    try {
      const all = await Promise.all(Array.from({ length: 80 }, (_, i) => get(app, badKey(i))));
      const looked = all.filter((r) => r.statusCode === 401).length;
      const held = all.filter((r) => r.statusCode === 429);
      expect(looked).toBeGreaterThan(0);
      expect(looked).toBeLessThanOrEqual(KEY_LOOKUPS_AT_ONCE);
      expect(looked + held.length).toBe(80);
      expect(held.every((r) => r.headers["retry-after"] === "1")).toBe(true);
      // Those that were looked up failed, so the window (BAD_KEY_MAX) now refuses, with its own wait.
      expect(looked).toBeGreaterThanOrEqual(BAD_KEY_MAX);
      const next = await get(app, badKey(999));
      expect(next.statusCode).toBe(429);
      expect(Number(next.headers["retry-after"])).toBeGreaterThan(1);
    } finally {
      await app.close();
    }
  });

  it("a burst of good keys under the cap all pass, and none is counted as a bad key", async () => {
    const app = buildApp({ db });
    await app.ready();
    try {
      const o = await person(app, "Burst Owner");
      const made = await o.req("POST", "agents", { name: "Burst Bot" });
      expect(made.statusCode, made.body).toBe(201);
      const { key } = made.json() as CreatedAgentKey;
      const all = await Promise.all(Array.from({ length: KEY_LOOKUPS_AT_ONCE }, () => get(app, key)));
      expect(all.map((r) => r.statusCode)).toEqual(Array(KEY_LOOKUPS_AT_ONCE).fill(200));
      // Still BAD_KEY_MAX bad tries left for this address.
      for (let i = 0; i < BAD_KEY_MAX; i++) expect((await get(app, badKey(2000 + i))).statusCode).toBe(401);
      expect((await get(app, badKey(3000))).statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });

  it("the URL-key path: a burst of probes looks up at most KEY_LOOKUPS_AT_ONCE at once", async () => {
    const limiter = newBadKeyLimiter();
    let lookups = 0;
    const counting = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "select") lookups++;
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    await Promise.all(Array.from({ length: 80 }, (_, i) => revokeLeakedKeys(counting, [badKey(5000 + i)], "203.0.113.9", undefined, limiter)));
    expect(lookups).toBeGreaterThan(0);
    expect(lookups).toBeLessThanOrEqual(KEY_LOOKUPS_AT_ONCE);
  });
});
