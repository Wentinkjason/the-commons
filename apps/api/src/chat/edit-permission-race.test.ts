// What: an edit asks `edit` (and membership) again inside its transaction. Each test commits a change to the editor's
// standing between editMessage's first checks (messageForMember, assertCan "edit") and its transaction
// (testing/race.ts racingCtx), then checks the answer and what was stored.
// Why: the first checks run before the transaction, so an agent muted or held to no-post a moment before the edit's
// transaction began used to rewrite its message anyway (200), and a person who left in that moment still changed a
// message in a room they were no longer in. editMessage now reads the message and the editor's member row again under
// the room lock (chat/service.ts messageWriterNow) and asks assertCan on that row, answering exactly as the first checks
// would: 404 Message not found, or assertCan's 403 and its words.
// How to tell it works: `npm test -w apps/api`. With the re-check taken out of editMessage's transaction, the three
// refusals here fail (200); the control passes either way.
// What it can't show: PGlite runs one transaction at a time, so "between" means committed after the first checks and
// before the transaction began. That a mute or a leave arriving while the edit's transaction is open waits for it (they
// take the room FOR UPDATE, the edit holds it FOR KEY SHARE) is the lock order, pinned by core/lock-order.test.ts.
// What makes it stale: editMessage opening a second transaction (racingCtx fires before the first only), or assertCan
// gaining rules for people (then a person's mute belongs here too).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Actor, CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, messageRevisions, messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { CANT_POST, MUTED } from "../core/access.js";
import type { Ctx } from "../core/common.js";
import { editMessage, postMessage } from "./service.js";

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

/** A room owned by O, with member P and O's agent in it; the agent's message and P's are already posted. */
async function room() {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [p], unique("edit race room"));
  const made = await o.req("POST", "agents", { name: unique("Edit Bot") });
  expect(made.statusCode, made.body).toBe(201);
  const bot = made.json() as CreatedAgentKey;
  const add = await o.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id });
  expect(add.statusCode, add.body).toBe(201);
  const agent: Actor = { type: "agent", id: bot.agent.id };
  const botMsg = await postMessage(plain(), agent, roomId, { body: "first words" }, {});
  const pMsg = await postMessage(plain(), { type: "user", id: p.id }, roomId, { body: "my words" }, {});
  return { o, p, roomId, bot, agent, botMsg, pMsg };
}

/** The owner's PATCH of the agent's standing in the room, as the competing write. */
const patchAgent = (o: Person, roomId: string, agentId: string, body: Record<string, unknown>) => async () => {
  const res = await o.req("PATCH", `rooms/${roomId}/agents/${agentId}`, body);
  expect(res.statusCode, res.body).toBe(200);
};

/** The message as stored, with its edit audit rows and saved revisions. */
async function stored(messageId: string) {
  const [row] = await db.select().from(messages).where(eq(messages.id, messageId));
  const audits = await db.select().from(auditLog).where(and(eq(auditLog.action, "message.edit"), eq(auditLog.target, `message:${messageId}`)));
  const revisions = await db.select().from(messageRevisions).where(eq(messageRevisions.messageId, messageId));
  return { body: row.body, edited: row.editedAt !== null, audits: audits.length, revisions: revisions.length };
}

describe("an edit and a change to the editor's standing that commits just before the edit's transaction", () => {
  it("an agent muted meanwhile: 403 You are muted in this room, the message unchanged, no audit row, no event", async () => {
    const { o, roomId, bot, agent, botMsg } = await room();
    const since = events.length;
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { muted: true }));
    await expect(editMessage(raced, agent, botMsg.id, { body: "rewritten" }, {})).rejects.toMatchObject({ status: 403, message: MUTED });
    expect(await stored(botMsg.id)).toEqual({ body: "first words", edited: false, audits: 0, revisions: 0 });
    expect(events.slice(since).filter((e) => e.event === "message.edited")).toEqual([]);
  });

  it("an agent's post taken away meanwhile: 403 You can't post in this room, the message unchanged", async () => {
    const { o, roomId, bot, agent, botMsg } = await room();
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { post: false }));
    await expect(editMessage(raced, agent, botMsg.id, { body: "rewritten" }, {})).rejects.toMatchObject({ status: 403, message: CANT_POST });
    expect(await stored(botMsg.id)).toEqual({ body: "first words", edited: false, audits: 0, revisions: 0 });
  });

  it("a person who left meanwhile: 404 Message not found (the first check's answer), the message unchanged", async () => {
    const { p, roomId, pMsg } = await room();
    const raced = racing(async () => {
      const left = await p.req("DELETE", `rooms/${roomId}/members/me`);
      expect(left.statusCode, left.body).toBe(204);
    });
    await expect(editMessage(raced, { type: "user", id: p.id }, pMsg.id, { body: "rewritten" }, {}))
      .rejects.toMatchObject({ status: 404, message: "Message not found" });
    expect(await stored(pMsg.id)).toEqual({ body: "my words", edited: false, audits: 0, revisions: 0 });
  });

  it("control: a change that leaves post alone (react taken away) meanwhile: the edit lands", async () => {
    const { o, roomId, bot, agent, botMsg } = await room();
    const raced = racing(patchAgent(o, roomId, bot.agent.id, { react: false }));
    const view = await editMessage(raced, agent, botMsg.id, { body: "rewritten" }, {});
    expect(view.body).toBe("rewritten");
    expect(await stored(botMsg.id)).toEqual({ body: "rewritten", edited: true, audits: 1, revisions: 1 });
  });
});
