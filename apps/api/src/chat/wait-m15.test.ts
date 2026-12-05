// What: an agent's open wait (GET /messages/wait) when one of its watched rooms is deleted and its key is revoked in the
// same moment (outside review 2026-12-02, M15). The wait must answer what the agent's next request would get (401
// Invalid agent key), never its unread messages from its other rooms: whether the key's agent.access arrives after
// the room.deleted, or hasn't arrived yet when the wait answers.
// Why: Waiter.finish let an access change replace a release but not a room delete, and the room-delete answer read the
// rows again without reading the key, so a revoked agent got the other rooms' messages.
// How to tell it works: `npm test -w apps/api`; on the code before, both refusals answer 200 with the message; the
// control (a room delete alone, the key fine) answers 200 on both.
// What makes it stale: the wait's ends (chat/wait.ts End), or room.deleted / agent.access changing channels.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Actor, CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import type { Ctx } from "../core/common.js";
import { MessageWaits } from "./wait.js";
import { postMessage } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
/** The waits' timers never fire on their own: each wait ends by an event or the app's close. */
const waits = new MessageWaits({ setTimer: () => () => undefined });
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, waits, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string) {
  for (const end = Date.now() + 3000; Date.now() < end; await sleep(2)) if (cond()) return;
  throw new Error(`timed out waiting for ${what}`);
}
const wait = (key: string, q: string) =>
  app.inject({ method: "GET", url: `/api/v1/messages/wait${q ? `?${q}` : ""}`, headers: { authorization: `Bearer ${key}` } });

/** O's two rooms with O's agent in both; the wait's head cursor; a way to post that wakes no wait (another bus). */
async function scene() {
  const o = await person(app, unique("Owner"));
  const doomed = await roomWith(o, [], unique("doomed"));
  const kept = await roomWith(o, [], unique("kept"));
  const made = await o.req("POST", "agents", { name: unique("Wait Bot") });
  expect(made.statusCode, made.body).toBe(201);
  const bot = made.json() as CreatedAgentKey;
  for (const r of [doomed, kept]) expect((await o.req("POST", `rooms/${r}/agents`, { agentId: bot.agent.id })).statusCode).toBe(201);
  const head = await wait(bot.key, "");
  expect(head.statusCode, head.body).toBe(200);
  const cursor = head.json().cursor as string;
  const quiet = { db, bus: new InProcessBus(), names: { ready: true }, limits: new AgentLimits(), now: () => new Date() } as unknown as Ctx;
  const owner: Actor = { type: "user", id: o.id };
  return { o, doomed, kept, bot, cursor, postQuietly: (roomId: string, body: string) => postMessage(quiet, owner, roomId, { body }, {}) };
}

/** The key revoked in the database, as a revoke commits (its agent.access is the test's to send, or not). */
const revokeInDb = (agentId: string) =>
  db.update(agents).set({ keyHash: null, keyPrefix: null, keyCreatedAt: null }).where(eq(agents.id, agentId));
const roomDeleted = (roomId: string) => bus.publish({ event: "room.deleted", roomId, data: { roomId }, at: new Date().toISOString() } as never);

describe("M15: a wait ending on a deleted room while the key is revoked", () => {
  it("room.deleted, then the key's agent.access: 401 Invalid agent key, none of the other room's messages", async () => {
    const { doomed, kept, bot, cursor, postQuietly } = await scene();
    const pending = wait(bot.key, `cursor=${cursor}&timeout=20`);
    await until(() => waits.open(bot.agent.id) === 1, "the wait to register");
    await postQuietly(kept, "SECRET-1 for the agent's eyes only");
    await revokeInDb(bot.agent.id);
    roomDeleted(doomed);
    bus.publishAgentAccess({ agentId: bot.agent.id, reason: "key" });
    const res = await pending;
    expect(res.statusCode, res.body).toBe(401);
    expect(res.body).not.toContain("SECRET-1");
  });

  it("room.deleted with the revoke committed but its agent.access not yet here: 401, none of the messages", async () => {
    const { doomed, kept, bot, cursor, postQuietly } = await scene();
    const pending = wait(bot.key, `cursor=${cursor}&timeout=20`);
    await until(() => waits.open(bot.agent.id) === 1, "the wait to register");
    await postQuietly(kept, "SECRET-2 for the agent's eyes only");
    await revokeInDb(bot.agent.id);
    roomDeleted(doomed);
    const res = await pending;
    expect(res.statusCode, res.body).toBe(401);
    expect(res.body).not.toContain("SECRET-2");
  });

  it("control: a room delete alone, the key fine: 200 with the other room's message (the wait reads again)", async () => {
    const { doomed, kept, bot, cursor, postQuietly } = await scene();
    const pending = wait(bot.key, `cursor=${cursor}&timeout=20`);
    await until(() => waits.open(bot.agent.id) === 1, "the wait to register");
    await postQuietly(kept, "PLAIN-3 still for the agent");
    roomDeleted(doomed);
    const res = await pending;
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).toContain("PLAIN-3");
  });
});
