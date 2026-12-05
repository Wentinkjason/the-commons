// What: a reaction asks `react` (and membership, and the read scope) again inside its transaction. Each test commits a
// change to the reactor's standing between setReaction's first checks (messageForMember, assertCan "react") and its
// transaction (testing/race.ts racingCtx), then checks the answer and what was stored.
// Why: the first checks run before the transaction, so an agent muted or with react taken away a moment before the
// reaction's transaction began used to add (or take back) a reaction anyway, an agent whose read scope had just been
// narrowed reacted to a message it could no longer see, and a person who left in that moment still reacted in a room
// they were no longer in. setReaction now reads the message and the reactor's member row again under the room lock
// (chat/service.ts messageWriterNow) and asks assertCan on that row, answering exactly as the first checks would: 404
// Message not found (gone from the room, or the message now outside the agent's scope), or assertCan's 403 and its words.
// How to tell it works: `npm test -w apps/api`. With the re-check taken out of setReaction's transaction, the five
// refusals here fail (they answer the tallies); the control passes either way.
// What it can't show: PGlite runs one transaction at a time, so "between" means committed after the first checks and
// before the transaction began. That a mute, a scope change or a leave arriving while the reaction's transaction is
// open waits for it (they take the room FOR UPDATE, the reaction holds it FOR KEY SHARE) is the lock order, pinned by
// core/lock-order.test.ts.
// What makes it stale: setReaction opening a second transaction (racingCtx fires before the first only), or assertCan
// gaining rules for people (then a person's mute belongs here too).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import type { Actor, CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, reactions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { CANT_REACT, MUTED } from "../core/access.js";
import type { Ctx } from "../core/common.js";
import { postMessage, setReaction } from "./service.js";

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
const THUMB = "👍";

/** A room owned by O, with member P and O's agent in it (scope since_join), and a message of P's posted after both. */
async function room() {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [p], unique("reaction race room"));
  const made = await o.req("POST", "agents", { name: unique("React Bot") });
  expect(made.statusCode, made.body).toBe(201);
  const bot = made.json() as CreatedAgentKey;
  const add = await o.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id });
  expect(add.statusCode, add.body).toBe(201);
  const agent: Actor = { type: "agent", id: bot.agent.id };
  const msg = await postMessage(plain(), { type: "user", id: p.id }, roomId, { body: "react to this" }, {});
  return { o, p, roomId, bot, agent, msg };
}

/** The owner's PATCH of the agent's standing in the room, as the competing write. */
const patchAgent = (o: Person, roomId: string, agentId: string, body: Record<string, unknown>) => async () => {
  const res = await o.req("PATCH", `rooms/${roomId}/agents/${agentId}`, body);
  expect(res.statusCode, res.body).toBe(200);
};

/** The member's reaction rows on the message, and their reaction audit rows. */
async function reactionsBy(messageId: string, who: Actor) {
  const rows = await db.select().from(reactions).where(and(
    eq(reactions.messageId, messageId), eq(reactions.memberType, who.type), eq(reactions.memberId, who.id),
  ));
  const audits = await db.select().from(auditLog).where(and(
    eq(auditLog.actorId, who.id), inArray(auditLog.action, ["reaction.add", "reaction.remove"]),
  ));
  return { rows: rows.length, audits: audits.length };
}

const reactionEvents = (since: number) => events.slice(since).filter((e) => e.event === "reaction.added" || e.event === "reaction.removed");

describe("a reaction and a change to the reactor's standing that commits just before the reaction's transaction", () => {
  it("an agent muted meanwhile: 403 You are muted in this room, no reaction, no audit row, no event", async () => {
    const { o, roomId, bot, agent, msg } = await room();
    const since = events.length;
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { muted: true }));
    await expect(setReaction(raced, agent, msg.id, THUMB, true, {})).rejects.toMatchObject({ status: 403, message: MUTED });
    expect(await reactionsBy(msg.id, agent)).toEqual({ rows: 0, audits: 0 });
    expect(reactionEvents(since)).toEqual([]);
  });

  it("an agent's react taken away meanwhile: 403 You can't react in this room, nothing stored", async () => {
    const { o, roomId, bot, agent, msg } = await room();
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { react: false }));
    await expect(setReaction(raced, agent, msg.id, THUMB, true, {})).rejects.toMatchObject({ status: 403, message: CANT_REACT });
    expect(await reactionsBy(msg.id, agent)).toEqual({ rows: 0, audits: 0 });
  });

  it("taking one back after react was taken away meanwhile: the same 403, the reaction stays", async () => {
    const { o, roomId, bot, agent, msg } = await room();
    await setReaction(plain(), agent, msg.id, THUMB, true, {});
    expect(await reactionsBy(msg.id, agent)).toEqual({ rows: 1, audits: 1 });
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { react: false }));
    await expect(setReaction(raced, agent, msg.id, THUMB, false, {})).rejects.toMatchObject({ status: 403, message: CANT_REACT });
    expect(await reactionsBy(msg.id, agent)).toEqual({ rows: 1, audits: 1 });
  });

  it("an agent whose scope was narrowed meanwhile, so the message is out of its sight: 404 Message not found", async () => {
    const { o, roomId, bot, agent, msg } = await room();
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { scope: "mentions" }));
    await expect(setReaction(raced, agent, msg.id, THUMB, true, {})).rejects.toMatchObject({ status: 404, message: "Message not found" });
    expect(await reactionsBy(msg.id, agent)).toEqual({ rows: 0, audits: 0 });
  });

  it("a person who left meanwhile: 404 Message not found (the first check's answer), nothing stored", async () => {
    const { p, roomId, msg } = await room();
    const raced = racing(async () => {
      const left = await p.req("DELETE", `rooms/${roomId}/members/me`);
      expect(left.statusCode, left.body).toBe(204);
    });
    const me: Actor = { type: "user", id: p.id };
    await expect(setReaction(raced, me, msg.id, THUMB, true, {})).rejects.toMatchObject({ status: 404, message: "Message not found" });
    expect(await reactionsBy(msg.id, me)).toEqual({ rows: 0, audits: 0 });
  });

  it("control: a change that leaves react alone (post taken away) meanwhile: the reaction lands", async () => {
    const { o, roomId, bot, agent, msg } = await room();
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { post: false }));
    const tallies = await setReaction(raced, agent, msg.id, THUMB, true, {});
    expect(tallies).toEqual([expect.objectContaining({ emoji: THUMB, count: 1 })]);
    expect(await reactionsBy(msg.id, agent)).toEqual({ rows: 1, audits: 1 });
  });
});
