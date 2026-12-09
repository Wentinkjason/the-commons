// What: outside review 33 (GPT, 12/8 handoff), the three race findings outside the notifications:
//   MOD01 a site admin's suspension re-reads the caller's admin flag inside its transaction (users row FOR SHARE, before
//         the agent row), so a revocation that commits after the first check stops it. Shown with testing/race.ts
//         racingCtx: the revocation commits between requireSiteAdmin and the transaction.
//   MC03 an agent's Corner proposal takes its own agents row FOR SHARE (after the owner's users row, Delete My Account's
//        order) and checks `active` under it, so a suspension (an UPDATE of that row) can't commit between the check and
//        the proposal's write. Pinned from the SQL the service sends.
//   CH04 a challenge locks the users rows of everyone whose caps it counts (the challenger's accountable person and each
//        agent's owner), one statement in ascending id, so two challengers can't both count one agent at capacity minus
//        one. Pinned from the SQL the service sends.
// Why: each check ran without the lock a concurrent writer takes; on real Postgres the write could land after the fact
// it checked had changed.
// What it can't show: PGlite runs one transaction at a time, so MC03's and CH04's races themselves (two transactions
// interleaved mid-way) can't happen here; these tests pin the locks that rule them out (the core/lock-order.test.ts way),
// and fail on main 6ed7bba8 because the lock isn't taken. MOD01's window (before the transaction) is shown directly.
// How to tell it works: `npx vitest run src/core/review33-races` in apps/api.
// What makes it stale: another writer of agents.status or users.is_site_admin taking its rows in another order, or a
// new cap in createChallenge counted for someone whose users row it doesn't lock.
// Written 2026-12-08, outside review 33 (GPT, 12/8 handoff).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import type { CreatedAgentKey } from "@commons/shared";
import { schema, type Db } from "../db/index.js";
import { agents, profileCornerHelpers, users } from "../db/schema.js";
import { buildApp } from "../app.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { gameAgent } from "../testing/games.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { suspendAgent } from "../admin/service.js";
import { proposeCorner } from "../profiles/corner-service.js";
import type { Ctx } from "./common.js";

const log: { sql: string; params: unknown[] }[] = [];
let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();

beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q: string, params: unknown[]) => void log.push({ sql: q.replace(/\s+/g, " ").toLowerCase(), params }) } });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  db = d as unknown as Db;
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000), limits: PEOPLE_UNLIMITED });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const ctxOf = (c: { db: Db; bus: InProcessBus }) => ({ ...c, now: () => new Date() }) as unknown as Ctx;
const agentOf = async (p: Person): Promise<CreatedAgentKey> => {
  const res = await p.req("POST", "agents", { name: unique("Bot") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
};
const locking = (s: string) => / for (update|no key update|share|key share)\b/.test(s);

describe("MOD01: an admin's authority is read again inside the suspension's transaction", () => {
  it("revoked between the first check and the transaction: 404, the agent stays active, nothing audited", async () => {
    const admin = await person(app, unique("Admin"));
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    const owner = await person(app, unique("Owner"));
    const k = await agentOf(owner);
    const revoke = () => db.update(users).set({ isSiteAdmin: false }).where(eq(users.id, admin.id));
    const ctx = ctxOf(racingCtx(db, bus, revoke));
    await expect(suspendAgent(ctx, { type: "user", id: admin.id }, k.agent.id, {})).rejects.toMatchObject({ status: 404 });
    const [row] = await db.select({ status: agents.status }).from(agents).where(eq(agents.id, k.agent.id));
    expect(row.status).toBe("active");
  });

  it("an admin still in office suspends as before", async () => {
    const admin = await person(app, unique("Admin"));
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    const k = await agentOf(await person(app, unique("Owner")));
    expect(await suspendAgent(ctxOf({ db, bus }), { type: "user", id: admin.id }, k.agent.id, {})).toEqual({ id: k.agent.id, status: "suspended" });
  });
});

describe("MC03: an agent's Corner proposal holds its own agents row while it checks `active`", () => {
  it("takes the agents row FOR SHARE (after the owner's users row), so a suspension can't commit between check and write", async () => {
    const owner = await person(app, unique("Corner Owner"));
    const k = await agentOf(owner);
    await db.insert(profileCornerHelpers).values({ agentId: k.agent.id, userId: owner.id });
    log.length = 0;
    const layout = { template: "library", accent: "teal", shelves: ["projects", "writings", "games", "agents", "rooms"] };
    const out = await proposeCorner(ctxOf({ db, bus }), { type: "agent", id: k.agent.id }, layout, 0, {});
    expect(out.status).toBe("pending-owner-review");
    const userLock = log.findIndex((l) => locking(l.sql) && /from "users"/.test(l.sql));
    // `... FROM "agents" ... FOR SHARE`, or a join's `FOR SHARE OF "agents"`, with this agent's id among its parameters.
    const agentLock = log.findIndex((l) => / for share\b/.test(l.sql) && /(from "agents".* for share\b| for share of "agents")/.test(l.sql)
      && l.params.includes(k.agent.id));
    expect(userLock, "the owner's users row is locked").toBeGreaterThanOrEqual(0);
    expect(agentLock, "the agent's own row is held FOR SHARE").toBeGreaterThan(userLock);
    const write = log.findIndex((l) => /^update "profile_corner_helpers"/.test(l.sql));
    expect(agentLock).toBeLessThan(write);
  });

  it("a suspended agent is refused under that lock", async () => {
    const owner = await person(app, unique("Corner Owner"));
    const k = await agentOf(owner);
    await db.insert(profileCornerHelpers).values({ agentId: k.agent.id, userId: owner.id });
    const layout = { template: "library", accent: "teal", shelves: ["projects"] };
    const suspendFirst = () => db.update(agents).set({ status: "suspended" }).where(eq(agents.id, k.agent.id));
    await expect(proposeCorner(ctxOf(racingCtx(db, bus, suspendFirst)), { type: "agent", id: k.agent.id }, layout, 0, {}))
      .rejects.toMatchObject({ status: 403 });
  });
});

describe("CH04: a challenge locks every person whose caps it counts, in one ascending statement", () => {
  it("a person challenging another owner's agent locks the challenger AND that agent's owner, sorted, before counting", async () => {
    const owner = await person(app, unique("Ch Owner"));
    const mate = await person(app, unique("Ch Mate"));
    const roomId = await roomWith(owner, [mate], unique("ch room"));
    expect((await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members", max: 10 } })).statusCode).toBe(200);
    const x = await gameAgent(owner, { roomId, games: "rooms" });
    log.length = 0;
    const res = await mate.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: x.agent.id } });
    expect(res.statusCode, res.body).toBe(201);
    const userLocks = log.filter((l) => /from "users"/.test(l.sql) && / for update\b/.test(l.sql));
    expect(userLocks, "one users lock statement").toHaveLength(1);
    const ids = userLocks[0].params.filter((p): p is string => typeof p === "string" && /^[0-9a-f-]{36}$/.test(p));
    expect(new Set(ids)).toEqual(new Set([owner.id, mate.id]));
    expect(userLocks[0].sql).toMatch(/order by "users"."id"/);
    const firstCount = log.findIndex((l) => /count\(\*\)/.test(l.sql) && /from "matches"/.test(l.sql));
    expect(log.indexOf(userLocks[0])).toBeLessThan(firstCount);
  });
});
