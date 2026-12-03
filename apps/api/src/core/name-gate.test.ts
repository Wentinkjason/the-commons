// What: the startup name gate (integration with main, 2026-12-02, verifier finding). buildApp's name-key backfill
// (core/names.ts ensureNameKeys) is retried when the database is down at startup, so /health answers without it; until
// the backfill has succeeded once, every route that claims or changes a name (signup, PATCH /me with a new name, POST
// /agents, PATCH /agents/:id with a new name) is 503 "Starting up, try again in a moment" with Retry-After: 5, and
// everything else works.
// Why: before the gate, a person from before Phase 2 had no name_keys row until the backfill ran, so in the window
// between the database coming back and the next retry anyone could rename onto (or sign up as) their display name.
// How to tell it works: `npm test -w apps/api`. With the gate removed, "the legacy name cannot be taken" fails (the
// rename is 200). The retry timers are injected (BackfillTimers), so nothing here sleeps.
// What makes it stale: another route that claims a name (it must go through claimName, which reads the gate), or the
// backfill moving out of buildApp (A8's convert CLI must then run ensureNameKeys itself before it claims anything).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { nameKey, SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, nameKeys, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { createSession } from "../accounts/sessions.js";
import { BACKFILL_FIRST_MS, BACKFILL_MAX_MS, NAME_TAKEN, STARTING_UP, type BackfillTimers } from "./names.js";

let real: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db: real, close } = await testDb());
}, 60_000);
afterAll(async () => {
  await close?.();
});

/** The database as the app sees it: while `down`, every query method throws, the way a refused connection does. */
function flaky(db: Db) {
  const state = { down: true, failures: 0 };
  const proxy = new Proxy(db as object, {
    get(t, prop) {
      const v = Reflect.get(t, prop, t);
      if (state.down && typeof v === "function") {
        return () => {
          state.failures++;
          throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
        };
      }
      return typeof v === "function" ? v.bind(t) : v;
    },
  }) as Db;
  return { db: proxy, state };
}

/** Timers the test fires by hand: no real sleeping, and every delay asked for is recorded. */
function manualTimers() {
  const all: { fn: () => unknown; ms: number; cleared: boolean; fired: boolean }[] = [];
  const timers: BackfillTimers = {
    set(fn, ms) {
      const t = { fn, ms, cleared: false, fired: false };
      all.push(t);
      return t;
    },
    clear(handle) {
      if (handle) (handle as { cleared: boolean }).cleared = true;
    },
  };
  const pending = () => all.filter((t) => !t.cleared && !t.fired);
  /** Fire the one pending retry and wait for that backfill attempt to finish. */
  async function fire() {
    const p = pending();
    expect(p.length, "exactly one retry is pending").toBe(1);
    p[0].fired = true;
    await p[0].fn();
  }
  return { timers, all, pending, fire };
}

let n = 0;
const fresh = (s: string) => `${s} ${++n}-${Date.now()}`;

async function legacyPerson(name: string) {
  const [u] = await real.insert(users).values({ email: `${fresh("legacy").replace(/\W/g, "")}@example.com`, passwordHash: "x", displayName: name }).returning();
  return u;
}

const H = { "x-commons": "1" };

describe("the startup name gate: names wait for the backfill, nothing else does", () => {
  it("database down at start: /health 200 throughout, renames 503 until the backfill succeeds, the legacy name never taken", async () => {
    // Before Phase 2's rule: two people and an agent with no name_keys rows; one agent that already has its row.
    const legacy = await legacyPerson(fresh("Legacy Lane"));
    const me = await legacyPerson(fresh("Renamer"));
    const sid = (await createSession(real, me.id)).id;
    const [bot] = await real.insert(agents).values({ ownerUserId: me.id, name: fresh("Old Bot") }).returning();
    const [keyed] = await real.insert(agents).values({ ownerUserId: me.id, name: fresh("Keyed Bot") }).returning();
    await real.insert(nameKeys).values({ key: nameKey(keyed.name), kind: "agent", id: keyed.id });

    const { db, state } = flaky(real);
    const t = manualTimers();
    const app = buildApp({ db, backfillTimers: t.timers });
    const as = (method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
      app.inject({ method, url: `/api/v1/${url}`, headers: H, cookies: { [SESSION_COOKIE]: sid }, ...(payload ? { payload } : {}) });
    const signup = (displayName: string) =>
      app.inject({ method: "POST", url: "/api/v1/auth/signup", headers: H, payload: { email: `${fresh("s").replace(/\W/g, "")}@example.com`, password: "correct horse battery", displayName } });
    const health = async () => {
      const res = await app.inject({ method: "GET", url: "/api/v1/health" });
      expect(res.statusCode).toBe(200);
    };
    const keyOwner = async (name: string) =>
      (await real.select().from(nameKeys).where(eq(nameKeys.key, nameKey(name))))[0];
    const expect503 = (res: Awaited<ReturnType<typeof signup>>) => {
      expect(res.statusCode, res.body).toBe(503);
      expect(res.json()).toEqual({ error: STARTING_UP });
      expect(res.headers["retry-after"]).toBe("5");
    };

    try {
      await app.ready(); // the first attempt fails and is logged; startup itself does not fail
      expect(state.failures).toBeGreaterThan(0);
      await health();

      // While the database is down: every retry fails, the delay doubles to its cap, /health answers, and nothing
      // claims the legacy name (the routes fail like any route without a database).
      const delays = [t.pending()[0].ms];
      for (let i = 0; i < 6; i++) {
        await t.fire();
        await health();
        expect((await signup(legacy.displayName)).statusCode).toBe(500);
        delays.push(t.pending()[0].ms);
      }
      expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
      expect(BACKFILL_FIRST_MS).toBe(1000);
      expect(BACKFILL_MAX_MS).toBe(30_000);

      // The database is back, the next retry hasn't run: the gap the verifier reproduced.
      state.down = false;
      await health();
      expect503(await as("PATCH", "me", { displayName: legacy.displayName }));
      expect503(await as("PATCH", "me", { displayName: fresh("Anything") })); // every claim waits, not only clashes
      expect503(await signup(legacy.displayName));
      expect503(await signup(fresh("Newcomer")));
      expect503(await as("POST", "agents", { name: legacy.displayName }));
      expect503(await as("PATCH", `agents/${bot.id}`, { name: legacy.displayName }));
      expect(await keyOwner(legacy.displayName)).toBeUndefined();
      // Everything that claims no name works.
      expect((await as("GET", "me")).statusCode).toBe(200);
      expect((await as("PATCH", "me", { bio: "still here" })).statusCode).toBe(200);
      expect((await as("PATCH", "me", { displayName: me.displayName })).statusCode).toBe(200); // unchanged name: no claim
      expect((await as("PATCH", `agents/${bot.id}`, { description: "unchanged name" })).statusCode).toBe(200);
      // A case-only rename onto the key the agent already holds claims nothing new.
      expect((await as("PATCH", `agents/${keyed.id}`, { name: keyed.name.toUpperCase() })).statusCode).toBe(200);
      expect((await as("GET", "agents")).statusCode).toBe(200);

      // The retry succeeds: the legacy person now holds their name, and claims are open again.
      await t.fire();
      expect(t.pending()).toEqual([]);
      expect(await keyOwner(legacy.displayName)).toMatchObject({ kind: "user", id: legacy.id });
      const taken = await as("PATCH", "me", { displayName: legacy.displayName });
      expect(taken.statusCode).toBe(409);
      expect(taken.json()).toEqual({ error: NAME_TAKEN });
      expect((await signup(legacy.displayName.toUpperCase())).statusCode).toBe(409);
      expect((await as("POST", "agents", { name: legacy.displayName })).statusCode).toBe(409);
      expect((await as("PATCH", `agents/${bot.id}`, { name: legacy.displayName })).statusCode).toBe(409);
      const next = fresh("Renamed");
      expect((await as("PATCH", "me", { displayName: next })).statusCode).toBe(200);
      expect(await keyOwner(next)).toMatchObject({ kind: "user", id: me.id });
      expect((await signup(fresh("Newcomer"))).statusCode).toBe(201);
      await health();
    } finally {
      await app.close();
    }
    // Repair (2026-12-02, verifier): 20 s, not vitest's 5 s. Two sign-ups (argon2) and a legacy backfill on PGlite took
    // 5067 ms on a loaded machine; the test waits on no clock of its own (manual timers), so a longer bound hides nothing.
  }, 20_000);

  it("a database that is up at start: the first attempt opens the gate, no retry is scheduled", async () => {
    const t = manualTimers();
    const app = buildApp({ db: real, backfillTimers: t.timers });
    try {
      await app.ready();
      expect(t.all).toEqual([]);
      const res = await app.inject({
        method: "POST", url: "/api/v1/auth/signup", headers: H,
        payload: { email: `${fresh("up").replace(/\W/g, "")}@example.com`, password: "correct horse battery", displayName: fresh("Up") },
      });
      expect(res.statusCode, res.body).toBe(201);
    } finally {
      await app.close();
    }
  });

  it("app.close() clears the pending retry, and a retry already running schedules no other", async () => {
    const { db, state } = flaky(real);
    const t = manualTimers();
    const app = buildApp({ db, backfillTimers: t.timers });
    await app.ready();
    expect(t.pending().length).toBe(1);
    const stale = t.pending()[0];
    await app.close();
    expect(stale.cleared).toBe(true);
    expect(t.pending()).toEqual([]);
    // Had the timer fired anyway (it raced the close), its failing attempt schedules nothing.
    const before = state.failures;
    await stale.fn();
    expect(state.failures).toBeGreaterThanOrEqual(before);
    expect(t.pending()).toEqual([]);
    expect(t.all.length).toBe(1);
  });
});
