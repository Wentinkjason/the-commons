// What: a roll asks `post` again inside its transaction. Each test commits a change to the roller's standing between
// rollDice's first checks (membership, assertCan "post") and its transaction (testing/race.ts racingCtx), then checks
// the answer and what was stored.
// Why: the first check runs before the transaction, so an agent muted (or held to no-post) a moment before the roll's
// transaction began used to roll anyway and get 201: a dice.rolled line in the feed from a member the room had just
// silenced. The transaction now reads the roller's member row under the room lock (chat/system-lines.ts lockLineParties
// with `may`) and asks assertCan on it, so the roll is refused with the first check's own 403 and its words.
// How to tell it works: `npm test -w apps/api`. With the `may` argument taken out of rollDice's lockLineParties call,
// the two refusals here fail (201); the control passes either way.
// What it can't show: PGlite runs one transaction at a time, so "between" means committed after the first check and
// before the transaction began. That a mute arriving while the roll's transaction is open waits for it (the mute takes
// the room FOR UPDATE, the roll holds it FOR KEY SHARE) is the lock order, pinned by core/lock-order.test.ts.
// What makes it stale: rollDice opening a second transaction (racingCtx fires before the first only), or assertCan
// gaining rules for people (then a person's mute belongs here too).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Actor, CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, tableWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { CANT_POST, MUTED } from "../core/access.js";
import type { Ctx } from "../core/common.js";
import { rollDice } from "./dice.js";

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
/** A service Ctx whose first transaction starts only after `meanwhile` has committed. */
const racing = (meanwhile: () => Promise<unknown>) =>
  ({ ...racingCtx(db, bus, meanwhile), names: { ready: true }, limits: new AgentLimits(), now: () => new Date() }) as unknown as Ctx;

/** A table owned by O with O's agent in it. */
async function table(): Promise<{ o: Person; roomId: string; bot: CreatedAgentKey; actor: Actor }> {
  const o = await person(app, unique("Table Owner"));
  const roomId = await tableWith(o, [], unique("race table"));
  const made = await o.req("POST", "agents", { name: unique("Dice Bot") });
  expect(made.statusCode, made.body).toBe(201);
  const bot = made.json() as CreatedAgentKey;
  const add = await o.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id });
  expect(add.statusCode, add.body).toBe(201);
  return { o, roomId, bot, actor: { type: "agent", id: bot.agent.id } };
}

/** The owner's PATCH of the agent's standing in the room, as the competing write. */
const patchAgent = (o: Person, roomId: string, agentId: string, body: Record<string, unknown>) => async () => {
  const res = await o.req("PATCH", `rooms/${roomId}/agents/${agentId}`, body);
  expect(res.statusCode, res.body).toBe(200);
};

async function rollsBy(roomId: string, agentId: string) {
  const lines = await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.authorId, agentId)));
  const audits = await db.select().from(auditLog).where(and(eq(auditLog.actorId, agentId), eq(auditLog.action, "dice.roll")));
  return { lines: lines.length, audits: audits.length };
}

describe("a roll and a change to the roller's standing that commits just before the roll's transaction", () => {
  it("muted meanwhile: 403 You are muted in this room, no line, no audit row, no event", async () => {
    const { o, roomId, bot, actor } = await table();
    const since = events.length;
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { muted: true }));
    await expect(rollDice(raced, actor, roomId, { dice: "1d20" }, {})).rejects.toMatchObject({ status: 403, message: MUTED });
    expect(await rollsBy(roomId, bot.agent.id)).toEqual({ lines: 0, audits: 0 });
    expect(events.slice(since).filter((e) => e.event === "message.created")).toEqual([]);
  });

  it("post taken away meanwhile: 403 You can't post in this room, nothing stored", async () => {
    const { o, roomId, bot, actor } = await table();
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { post: false }));
    await expect(rollDice(raced, actor, roomId, { dice: "2d6" }, {})).rejects.toMatchObject({ status: 403, message: CANT_POST });
    expect(await rollsBy(roomId, bot.agent.id)).toEqual({ lines: 0, audits: 0 });
  });

  it("control: a change that leaves post alone (the read scope) meanwhile: the roll lands", async () => {
    const { o, roomId, bot, actor } = await table();
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { scope: "mentions" }));
    const line = await rollDice(raced, actor, roomId, { dice: "1d20" }, {});
    expect(line.system).toMatchObject({ kind: "dice.rolled", dice: "1d20" });
    expect(await rollsBy(roomId, bot.agent.id)).toEqual({ lines: 1, audits: 1 });
  });
});
