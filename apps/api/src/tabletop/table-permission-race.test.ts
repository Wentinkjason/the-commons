// What: a table write asks its route's verb again inside its transaction. Each test commits a change to the caller's
// standing between writeTable's first check (assertCan with the route's verb) and its transaction (testing/race.ts
// racingCtx), then checks the answer and what was stored.
// Why: the first check runs before the transaction, so an agent held to no-post a moment before took a seat anyway, a
// muted agent renamed its character, and a GM made a guest still paused the table (each 200, with its audit row). The
// transaction now asks the verb again on the caller's member row lockLineParties reads under the room lock
// (tabletop/service.ts runLocked passes `may`; chat/system-lines.ts), before the table row is taken and before any seat
// rule, so the answer is the first check's: assertCan's 403 and its words.
// How to tell it works: `npm test -w apps/api`. With the `may` argument taken out of runLocked's lockLineParties call,
// the three refusals here fail (200); the control passes either way.
// What it can't show: PGlite runs one transaction at a time, so "between" means committed after the first check and
// before the transaction began. That a mute or a role change arriving while the table write's transaction is open waits
// for it (they take the room FOR UPDATE, the write holds it FOR KEY SHARE) is the lock order, pinned by
// core/lock-order.test.ts.
// What makes it stale: runLocked's retry for an agent to lock (it asks again on every attempt, which is right; a
// change to the retry must keep it), or assertCan gaining rules for people (then a person's mute belongs here too).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Actor, CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, tables, tableSeats } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, tableWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { CANT_POST, CANT_WORK, MUTED } from "../core/access.js";
import type { Ctx } from "../core/common.js";
import { readTable, renameSeat, setGm, takeSeat, updateTable } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: BusEvent[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000) });
  bus.subscribe((ev) => events.push(ev));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const plain = () => ({ db, bus, names: { ready: true }, limits: new AgentLimits(), now: () => new Date() }) as unknown as Ctx;
/** A service Ctx whose first transaction starts only after `meanwhile` has committed. */
const racing = (meanwhile: () => Promise<unknown>) =>
  ({ ...racingCtx(db, bus, meanwhile), names: { ready: true }, limits: new AgentLimits(), now: () => new Date() }) as unknown as Ctx;

/** A table owned by O with member G and O's agent in it. */
async function table(): Promise<{ o: Person; g: Person; roomId: string; bot: CreatedAgentKey; agent: Actor }> {
  const o = await person(app, unique("Table Owner"));
  const g = await person(app, unique("Game Master"));
  const roomId = await tableWith(o, [g], unique("race table"));
  const made = await o.req("POST", "agents", { name: unique("Seat Bot") });
  expect(made.statusCode, made.body).toBe(201);
  const bot = made.json() as CreatedAgentKey;
  const add = await o.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id });
  expect(add.statusCode, add.body).toBe(201);
  return { o, g, roomId, bot, agent: { type: "agent", id: bot.agent.id } };
}

/** The owner's PATCH of the agent's standing in the room, as the competing write. */
const patchAgent = (o: Person, roomId: string, agentId: string, body: Record<string, unknown>) => async () => {
  const res = await o.req("PATCH", `rooms/${roomId}/agents/${agentId}`, body);
  expect(res.statusCode, res.body).toBe(200);
};

/** The table row, the member's seat (its character's name) and the table audit rows by that member. */
async function state(roomId: string, who: Actor) {
  const [t] = await db.select().from(tables).where(eq(tables.roomId, roomId));
  const [seat] = await db.select().from(tableSeats).where(and(
    eq(tableSeats.tableId, t.id), eq(tableSeats.memberType, who.type), eq(tableSeats.memberId, who.id),
  ));
  const audits = await db.select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.actorId, who.id)));
  return { status: t.status, rev: t.rev, seat: seat?.characterName ?? null, audits: audits.map((a) => a.action).sort() };
}

describe("a table write and a change to the caller's standing that commits just before the write's transaction", () => {
  it("an agent's post taken away meanwhile: taking a seat is 403 You can't post in this room, no seat, no audit row, no event", async () => {
    const { o, roomId, bot, agent } = await table();
    const before = await state(roomId, agent);
    const since = events.length;
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { post: false }));
    await expect(takeSeat(raced, agent, { roomId }, { characterName: "Bolt" }, {})).rejects.toMatchObject({ status: 403, message: CANT_POST });
    expect(await state(roomId, agent)).toEqual({ ...before, seat: null, audits: [] });
    expect(events.slice(since).filter((e) => e.event === "game.state" || e.event === "message.created")).toEqual([]);
  });

  it("a seated agent muted meanwhile: renaming its character is 403 You are muted in this room, the name unchanged", async () => {
    const { o, roomId, bot, agent } = await table();
    await takeSeat(plain(), agent, { roomId }, { characterName: "Bolt" }, {});
    const before = await state(roomId, agent);
    expect(before.seat).toBe("Bolt");
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { muted: true }));
    await expect(renameSeat(raced, agent, { roomId }, { characterName: "Nut" }, {})).rejects.toMatchObject({ status: 403, message: MUTED });
    expect(await state(roomId, agent)).toEqual(before);
  });

  it("a GM made a guest meanwhile: pausing is 403 You can't change boards or docs in this room (the first check's `work`), still playing", async () => {
    const { o, g, roomId } = await table();
    const gm: Actor = { type: "user", id: g.id };
    await setGm(plain(), gm, { roomId }, {}, {});
    const { rev } = await readTable(plain(), gm, { roomId });
    const before = await state(roomId, gm);
    expect(before.status).toBe("playing");
    const raced = racing(async () => {
      const res = await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" });
      expect(res.statusCode, res.body).toBe(200);
    });
    await expect(updateTable(raced, gm, { roomId }, { status: "paused", expectRev: rev }, {}))
      .rejects.toMatchObject({ status: 403, message: CANT_WORK });
    expect(await state(roomId, gm)).toEqual(before);
  });

  it("control: a change that leaves post alone (react taken away) meanwhile: the seat is taken", async () => {
    const { o, roomId, bot, agent } = await table();
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { react: false }));
    const view = await takeSeat(raced, agent, { roomId }, { characterName: "Bolt" }, {});
    expect(view.seats.some((s) => s.member.type === "agent" && s.member.id === bot.agent.id)).toBe(true);
    expect(await state(roomId, agent)).toMatchObject({ seat: "Bolt", audits: ["table.seat"] });
  });
});
