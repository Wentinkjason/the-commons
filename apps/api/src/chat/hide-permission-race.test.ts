// What: a hide asks `moderate` (and membership) again inside its transaction. Each test commits a change to the hider's
// standing between hideMessage's first checks (messageForMember, assertCan "moderate") and its transaction
// (testing/race.ts racingCtx), then checks the answer and what was stored.
// Why: the first checks run before the transaction, so a mod made a plain member a moment before the hide's
// transaction began still hid a line (200), and a mod who left in that moment hid one in a room they were no longer in.
// hideMessage now reads the line and the hider's member row again under the room lock (chat/service.ts
// messageWriterNow) and asks assertCan on that row, answering exactly as the first checks would: 404 Message not found,
// or assertCan's 403 and its words.
// How to tell it works: `npm test -w apps/api`. With the re-check taken out of hideMessage's transaction, the two
// refusals here fail (200); the control passes either way.
// What it can't show: PGlite runs one transaction at a time, so "between" means committed after the first checks and
// before the transaction began. That a role change or a leave arriving while the hide's transaction is open waits for
// it (they take the room FOR UPDATE, the hide holds it FOR KEY SHARE) is the lock order, pinned by
// core/lock-order.test.ts.
// What makes it stale: hideMessage opening a second transaction (racingCtx fires before the first only), or `moderate`
// gaining a rule beyond the role (then that rule's change belongs here too).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { CANT_MODERATE } from "../core/access.js";
import type { Ctx } from "../core/common.js";
import { hideMessage, postSystemLine } from "./system-lines.js";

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
const B = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";

/** Owner O, mod M, member P, and a card line of O's in the room. */
async function room() {
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Mod"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [m, p], unique("hide race room"));
  const role = await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" });
  expect(role.statusCode, role.body).toBe(200);
  const line = await postSystemLine(plain(), {
    roomId, actor: { type: "user", id: o.id }, system: { kind: "card.created", boardId: B, cardId: C, cardNumber: 3 },
  });
  expect(line).not.toBeNull();
  return { o, m, p, roomId, lineId: line!.id };
}

/** The owner sets a member's role, as the competing write. */
const setRole = (o: Person, roomId: string, userId: string, role: string) => async () => {
  const res = await o.req("PATCH", `rooms/${roomId}/members/user/${userId}`, { role });
  expect(res.statusCode, res.body).toBe(200);
};

async function hidden(lineId: string) {
  const [row] = await db.select().from(messages).where(eq(messages.id, lineId));
  const audits = await db.select().from(auditLog).where(and(eq(auditLog.action, "message.hide"), eq(auditLog.target, `message:${lineId}`)));
  return { hidden: row.hiddenAt !== null, audits: audits.length };
}

describe("a hide and a change to the hider's standing that commits just before the hide's transaction", () => {
  it("a mod made a plain member meanwhile: 403 Only the room owner or a mod can do that, the line shown, no audit row, no event", async () => {
    const { o, m, roomId, lineId } = await room();
    const since = events.length;
    const raced = racing(setRole(o, roomId, m.id, "member"));
    await expect(hideMessage(raced, { type: "user", id: m.id }, lineId, { reason: "not needed" }, {}))
      .rejects.toMatchObject({ status: 403, message: CANT_MODERATE });
    expect(await hidden(lineId)).toEqual({ hidden: false, audits: 0 });
    expect(events.slice(since).filter((e) => e.event === "message.edited")).toEqual([]);
  });

  it("a mod who left meanwhile: 404 Message not found (the first check's answer), the line shown", async () => {
    const { m, roomId, lineId } = await room();
    const raced = racing(async () => {
      const left = await m.req("DELETE", `rooms/${roomId}/members/me`);
      expect(left.statusCode, left.body).toBe(204);
    });
    await expect(hideMessage(raced, { type: "user", id: m.id }, lineId, { reason: "not needed" }, {}))
      .rejects.toMatchObject({ status: 404, message: "Message not found" });
    expect(await hidden(lineId)).toEqual({ hidden: false, audits: 0 });
  });

  it("control: another member's role changed meanwhile: the hide lands", async () => {
    const { o, m, p, roomId, lineId } = await room();
    const raced = racing(setRole(o, roomId, p.id, "mod"));
    const view = await hideMessage(raced, { type: "user", id: m.id }, lineId, { reason: "not needed" }, {});
    expect(view.hidden).toBe(true);
    expect(await hidden(lineId)).toEqual({ hidden: true, audits: 1 });
  });
});
