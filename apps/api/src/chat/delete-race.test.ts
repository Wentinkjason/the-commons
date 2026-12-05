// What: the message-by-id writes and a delete that commits just before their transaction (outside review 2026-12-02,
// M11). A delete asks author-or-mod and membership again under the room lock and takes only a message not yet deleted;
// an edit or a reaction reads the message again there and refuses a tombstone with the first check's 409. Each test
// commits the competing change between the service's first checks and its transaction (testing/race.ts racingCtx).
// Why: deleteMessage checked only before its transaction and its update had no `deleted_at IS NULL`, so two deletes at
// once both wrote `message.delete` and both told the room, and a mod demoted (or a person who left) a moment before still
// deleted; setReaction re-read the message under the lock but never looked at deleted_at again, so a reaction landed on
// a deleted message. (An edit was already refused there by saveRevision; its test pins that.)
// How to tell it works: `npm test -w apps/api`; on the code before, the two-deletes, demoted-mod, author-left and
// reaction tests fail; the edit test and the control pass on both.
// What it can't show: PGlite runs one transaction at a time, so "at once" means committed after the first checks and
// before the transaction began (the lock order that serialises real ones is pinned by core/lock-order.test.ts).
// What makes it stale: the delete, edit or react services opening a second transaction (racingCtx fires before the
// first only).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Actor } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, messages, reactions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import type { Ctx } from "../core/common.js";
import { deleteMessage, editMessage, postMessage, setReaction } from "./service.js";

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

/** A room owned by O with members M (made a mod) and P; P's message is posted. */
async function room() {
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Mod"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [m, p], unique("delete race room"));
  const promote = await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" });
  expect(promote.statusCode, promote.body).toBe(200);
  const pUser: Actor = { type: "user", id: p.id };
  const msg = await postMessage(plain(), pUser, roomId, { body: "my words" }, {});
  return { o, m, p, pUser, roomId, msg };
}

async function stored(messageId: string) {
  const [row] = await db.select().from(messages).where(eq(messages.id, messageId));
  const deletes = await db.select().from(auditLog).where(and(eq(auditLog.action, "message.delete"), eq(auditLog.target, `message:${messageId}`)));
  const reacts = await db.select().from(reactions).where(eq(reactions.messageId, messageId));
  return { body: row.body, deleted: row.deletedAt !== null, edited: row.editedAt !== null, deletes: deletes.length, reactions: reacts.length };
}
const deletedEvents = (since: number, id: string) =>
  events.slice(since).filter((e) => e.event === "message.deleted" && (e.data as { id: string }).id === id).length;

describe("M11: a delete and a change that commits just before its transaction", () => {
  it("two deletes at once: one audit row and one message.deleted event, and both answer as done", async () => {
    const { p, pUser, msg } = await room();
    const since = events.length;
    const raced = racing(async () => {
      const first = await p.req("DELETE", `messages/${msg.id}`);
      expect(first.statusCode, first.body).toBe(204);
    });
    await expect(deleteMessage(raced, pUser, msg.id, {})).resolves.toBeUndefined();
    expect(await stored(msg.id)).toMatchObject({ deleted: true, deletes: 1 });
    expect(deletedEvents(since, msg.id)).toBe(1);
  });

  it("a mod demoted meanwhile: 403, and someone else's message stays", async () => {
    const { o, m, roomId, msg } = await room();
    const raced = racing(async () => {
      const demote = await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "member" });
      expect(demote.statusCode, demote.body).toBe(200);
    });
    await expect(deleteMessage(raced, { type: "user", id: m.id }, msg.id, {}))
      .rejects.toMatchObject({ status: 403, message: "Only the author or a mod can delete this" });
    expect(await stored(msg.id)).toMatchObject({ deleted: false, deletes: 0 });
  });

  it("the author left meanwhile: 404 Message not found, the message stays", async () => {
    const { p, pUser, roomId, msg } = await room();
    const raced = racing(async () => {
      const left = await p.req("DELETE", `rooms/${roomId}/members/me`);
      expect(left.statusCode, left.body).toBe(204);
    });
    await expect(deleteMessage(raced, pUser, msg.id, {})).rejects.toMatchObject({ status: 404, message: "Message not found" });
    expect(await stored(msg.id)).toMatchObject({ deleted: false, deletes: 0 });
  });

  it("control: a change that leaves the deleter's standing alone meanwhile: the delete lands once", async () => {
    const { o, pUser, roomId, msg } = await room();
    const raced = racing(() => o.req("POST", `rooms/${roomId}/messages`, { body: "someone else talks" }));
    await deleteMessage(raced, pUser, msg.id, {});
    expect(await stored(msg.id)).toMatchObject({ deleted: true, deletes: 1 });
  });
});

describe("M11: an edit or a reaction and a delete that commits just before its transaction", () => {
  const deleteBy = (who: { req: (m: "DELETE", u: string) => Promise<{ statusCode: number; body: string }> }, id: string) => async () => {
    const res = await who.req("DELETE", `messages/${id}`);
    expect(res.statusCode, res.body).toBe(204);
  };

  // Pinned, not new: an edit was already refused here by audit/service.ts saveRevision (it reads deleted_at under the
  // row's lock), so this passes on the code before too.
  it("an edit: 409 That message was deleted, the kept body unchanged and not marked edited", async () => {
    const { o, pUser, msg } = await room();
    await expect(editMessage(racing(deleteBy(o, msg.id)), pUser, msg.id, { body: "rewritten" }, {}))
      .rejects.toMatchObject({ status: 409, message: "That message was deleted" });
    expect(await stored(msg.id)).toMatchObject({ body: "my words", deleted: true, edited: false });
  });

  it("a reaction: 409 That message was deleted, no reaction stored", async () => {
    const { o, pUser, msg } = await room();
    await expect(setReaction(racing(deleteBy(o, msg.id)), pUser, msg.id, "👍", true, {}))
      .rejects.toMatchObject({ status: 409, message: "That message was deleted" });
    expect(await stored(msg.id)).toMatchObject({ deleted: true, reactions: 0 });
  });
});
