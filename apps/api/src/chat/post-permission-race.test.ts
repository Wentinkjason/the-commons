// What: a post asks `post` (and membership) again inside its transaction. Each test commits a change to the poster's
// standing between postMessage's first checks (requireMember, assertCan "post") and its transaction (testing/race.ts
// racingCtx), then checks the answer and what was stored.
// Why: the first checks run before the transaction, so an agent muted or held to no-post a moment before the post's
// transaction began used to post anyway (201), and a member who left in that moment still put a message in a room they
// were no longer in. postMessage now reads the poster's member row again under the room lock and asks assertCan on it,
// answering exactly as the first checks would: 404 Room not found, or assertCan's 403 and its words.
// How to tell it works: `npm test -w apps/api`. With the re-read in postMessage's transaction taken out, the three
// refusals here fail (201); the control passes either way.
// What it can't show: PGlite runs one transaction at a time, so "between" means committed after the first checks and
// before the transaction began. That a mute or a leave arriving while the post's transaction is open waits for it (they
// take the room FOR UPDATE, the post holds it FOR KEY SHARE) is the lock order, pinned by core/lock-order.test.ts.
// What makes it stale: postMessage opening a second transaction (racingCtx fires before the first only), or assertCan
// gaining rules for people (then a person's mute belongs here too).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Actor, CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { CANT_POST, MUTED } from "../core/access.js";
import { ROOM_NOT_FOUND, type Ctx } from "../core/common.js";
import { postMessage } from "./service.js";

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

/** A room owned by O, with member P and O's agent in it. */
async function room(): Promise<{ o: Person; p: Person; roomId: string; bot: CreatedAgentKey; agent: Actor }> {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [p], unique("race room"));
  const made = await o.req("POST", "agents", { name: unique("Chat Bot") });
  expect(made.statusCode, made.body).toBe(201);
  const bot = made.json() as CreatedAgentKey;
  const add = await o.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id });
  expect(add.statusCode, add.body).toBe(201);
  return { o, p, roomId, bot, agent: { type: "agent", id: bot.agent.id } };
}

/** The owner's PATCH of the agent's standing in the room, as the competing write. */
const patchAgent = (o: Person, roomId: string, agentId: string, body: Record<string, unknown>) => async () => {
  const res = await o.req("PATCH", `rooms/${roomId}/agents/${agentId}`, body);
  expect(res.statusCode, res.body).toBe(200);
};

async function postsBy(roomId: string, authorId: string) {
  const rows = await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.authorId, authorId)));
  const audits = await db.select().from(auditLog).where(and(eq(auditLog.actorId, authorId), eq(auditLog.action, "message.post")));
  return { messages: rows.length, audits: audits.length };
}

describe("a post and a change to the poster's standing that commits just before the post's transaction", () => {
  it("an agent muted meanwhile: 403 You are muted in this room, no message, no audit row, no event", async () => {
    const { o, roomId, bot, agent } = await room();
    const since = events.length;
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { muted: true }));
    await expect(postMessage(raced, agent, roomId, { body: "still talking" }, {})).rejects.toMatchObject({ status: 403, message: MUTED });
    expect(await postsBy(roomId, bot.agent.id)).toEqual({ messages: 0, audits: 0 });
    expect(events.slice(since).filter((e) => e.event === "message.created")).toEqual([]);
  });

  it("an agent's post taken away meanwhile: 403 You can't post in this room, nothing stored", async () => {
    const { o, roomId, bot, agent } = await room();
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { post: false }));
    await expect(postMessage(raced, agent, roomId, { body: "one more" }, {})).rejects.toMatchObject({ status: 403, message: CANT_POST });
    expect(await postsBy(roomId, bot.agent.id)).toEqual({ messages: 0, audits: 0 });
  });

  it("a person who left meanwhile: 404 Room not found (the first check's answer), nothing stored", async () => {
    const { p, roomId } = await room();
    const raced = racing(async () => {
      const left = await p.req("DELETE", `rooms/${roomId}/members/me`);
      expect(left.statusCode, left.body).toBe(204);
    });
    await expect(postMessage(raced, { type: "user", id: p.id }, roomId, { body: "bye?" }, {}))
      .rejects.toMatchObject({ status: 404, message: ROOM_NOT_FOUND });
    expect(await postsBy(roomId, p.id)).toEqual({ messages: 0, audits: 0 });
  });

  it("control: a change that leaves post alone (the read scope) meanwhile: the post lands", async () => {
    const { o, roomId, bot, agent } = await room();
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { scope: "mentions" }));
    const posted = await postMessage(raced, agent, roomId, { body: "here" }, {});
    expect(posted.body).toBe("here");
    expect(await postsBy(roomId, bot.agent.id)).toEqual({ messages: 1, audits: 1 });
  });
});
