// What: PHASE3-SPEC C0b's seams, each a place a later slice registers into instead of editing one function:
//   - the per-kind notification view registry (notifications/service.ts registerNotificationView, read by toViews);
//   - the hub's registerOps(prefix, handler) (people's sockets only: an agent socket gets an error) and its per-event-
//     prefix visibility hook for agent sockets (registerVisibility), in live/hub.ts;
//   - postMessage's hooks (validate, in-transaction, after-commit) and deleteMessage's in-transaction hook (chat/hooks.ts);
//   - unreadSql's kind filter (rooms/service.ts): a stored system line never counts as unread chat.
// canNotify has its own file (notifications/can-notify.test.ts: it replaces the module).
// Why: three lanes build side by side after C0b; each seam lets a lane add a file and register, so no two lanes edit the
// same function. Each test registers, proves the call reaches it, and unregisters (no registration leaks between tests).
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, fake sockets and app.inject; no port).
// B5 (2026-12-03): the registry test's example kind was `moderation` (it was `card.assigned`, which boards/
// assignees.ts registers for real since B5; one builder a kind). MOD-CONTROLS-SPEC (2026-12-04) registers `moderation`
// for real, and every kind in NOTIFICATION_KINDS now has a builder, so the example is a made-up kind (EXAMPLE).
// What makes it stale: a lane needing a hook point none of these gives (add it here, with its test, before the lane).
import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { MessageView, NotificationKind, NotificationView, Room, ServerEvent } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, messages, notifications, roomMembers, rooms, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { LiveHub } from "../live/hub.js";
import { AgentLimits } from "./limits.js";
import type { Ctx } from "./common.js";
import { HttpError } from "../errors.js";
import { registerNotificationView, toViews, type NotificationRow } from "../notifications/service.js";
import { registerDeleteMessageHook, registerPostMessageHook } from "../chat/hooks.js";
import { unreadSql } from "../rooms/service.js";

/** A kind no builder is registered for (the registry is keyed by any string; every real kind has one since MC). */
const EXAMPLE = "seams.example" as NotificationKind;

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(pred: () => boolean, ms = 2000) {
  for (let i = 0; i < ms / 10 && !pred(); i++) await sleep(10);
}

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  readyState = 1;
  sent: any[] = [];
  send(s: string) { this.sent.push(JSON.parse(s)); }
  ping() { this.emit("pong"); }
  close() { this.readyState = 3; this.emit("close"); }
  terminate() { this.readyState = 3; this.emit("close"); }
  frame(o: unknown) { this.emit("message", Buffer.from(JSON.stringify(o))); }
}

let uniq = 0;
async function roomWithAgent(scope: string) {
  const [u] = await db.insert(users).values({ email: `seam-${++uniq}@example.com`, passwordHash: "x", displayName: `Seam ${uniq}` }).returning();
  const [r] = await db.insert(rooms).values({ name: "seams", createdBy: u.id }).returning();
  const [a] = await db.insert(agents).values({ ownerUserId: u.id, name: `Seam Bot ${uniq}` }).returning();
  await db.insert(roomMembers).values([
    { roomId: r.id, memberType: "user", memberId: u.id, role: "owner" },
    { roomId: r.id, memberType: "agent", memberId: a.id, permissions: { post: true, react: true, work: true, scope, muted: false } },
  ]);
  return { userId: u.id, roomId: r.id, agentId: a.id };
}

describe("notification view registry (toViews)", () => {
  it("hands each kind's rows to its builder, keeps the order, and gives an unknown kind only {id, kind, createdAt, readAt}", async () => {
    const { userId } = await roomWithAgent("full");
    const t = new Date(Date.UTC(2031, 0, 1));
    const rows = await db.insert(notifications).values([
      { userId, kind: EXAMPLE, payload: { cardId: "c1" }, createdAt: t },
      { userId, kind: "mention", payload: {}, createdAt: t },
      { userId, kind: EXAMPLE, payload: { cardId: "c2" }, createdAt: t },
      { userId, kind: "no.such.kind", payload: { secret: "never shown" }, createdAt: t, readAt: t },
    ]).returning();
    const seen: NotificationRow[][] = [];
    const off = registerNotificationView(EXAMPLE, async (_db, rs) => {
      seen.push(rs);
      return rs.map((r) => ({ id: r.id, kind: EXAMPLE, createdAt: r.createdAt.toISOString(), cardId: (r.payload as { cardId: string }).cardId }));
    });
    try {
      const views = await toViews(db, rows, { files: false });
      expect(seen).toHaveLength(1); // one call for the kind's rows, batched
      expect(seen[0].map((r) => r.id)).toEqual([rows[0].id, rows[2].id]);
      expect(views.map((v) => v.id)).toEqual(rows.map((r) => r.id));
      expect(views[0]).toMatchObject({ kind: EXAMPLE, cardId: "c1" });
      expect(views[2]).toMatchObject({ kind: EXAMPLE, cardId: "c2" });
      // The mention builder: nothing to open, which main's test crew run 3 (UX 35) says with `closed` (joined 2026-12-02).
      expect(views[1]).toEqual({ id: rows[1].id, kind: "mention", createdAt: t.toISOString(), closed: true });
      expect(views[3]).toEqual({ id: rows[3].id, kind: "no.such.kind", createdAt: t.toISOString(), readAt: t.toISOString() });
      expect(() => registerNotificationView(EXAMPLE, async () => [])).toThrow(); // one builder per kind
      expect(() => registerNotificationView("mention", async () => [])).toThrow();
    } finally {
      off();
    }
    const after = await toViews(db, [rows[0]], { files: false });
    expect(after[0]).toEqual({ id: rows[0].id, kind: EXAMPLE, createdAt: t.toISOString() } satisfies NotificationView);
  });
});

describe("the hub's registerOps and per-prefix visibility hook", () => {
  function hubOf() {
    const bus = new InProcessBus();
    const ctx = { db, bus, names: { ready: true }, limits: new AgentLimits(), now: () => new Date() } as unknown as Ctx;
    return { bus, hub: new LiveHub(ctx, undefined, undefined, 0) };
  }

  it("routes a registered prefix's frames to its handler, on people's sockets, in frame order; agents get the error", async () => {
    const { hub } = hubOf();
    const { userId, roomId, agentId } = await roomWithAgent("full");
    const got: { op: string; actor: string; n: unknown }[] = [];
    hub.registerOps("doc.", async (sock, frame) => {
      if (frame.n === 1) await sleep(30); // a slow first frame must not be overtaken
      got.push({ op: frame.op, actor: sock.key, n: frame.n });
      sock.send({ op: "doc.ack", n: frame.n });
    }, { agentError: "Agents edit docs over REST or MCP" });
    expect(() => hub.registerOps("doc.", async () => undefined)).toThrow(); // one handler a prefix
    expect(() => hub.registerOps("subscribe", async () => undefined)).toThrow(); // never a built-in op
    expect(() => hub.registerOps("typ", async () => undefined)).toThrow(); // a prefix ends with "."
    try {
      const p = new FakeSocket();
      hub.attach(p as never, { type: "user", id: userId });
      p.frame({ op: "doc.open", n: 1 });
      p.frame({ op: "doc.update", n: 2 });
      p.frame({ op: "canvas.put", n: 3 });
      await until(() => p.sent.length >= 3);
      expect(got).toEqual([
        { op: "doc.open", actor: `user:${userId}`, n: 1 },
        { op: "doc.update", actor: `user:${userId}`, n: 2 },
      ]);
      expect(p.sent).toEqual([{ op: "doc.ack", n: 1 }, { op: "doc.ack", n: 2 }, { op: "error", error: "Unknown op" }]);

      const a = new FakeSocket();
      hub.attach(a as never, { type: "agent", id: agentId });
      a.frame({ op: "doc.open", n: 9 });
      await until(() => a.sent.length >= 1);
      expect(a.sent).toEqual([{ op: "error", error: "Agents edit docs over REST or MCP" }]);
      expect(got).toHaveLength(2);
      void roomId;
    } finally {
      hub.close();
    }
  });

  it("a Phase 3 room event reaches people always, and an agent socket only as its prefix's hook decides (default deny)", async () => {
    const { bus, hub } = hubOf();
    const { userId, roomId, agentId } = await roomWithAgent("mentions");
    try {
      const p = new FakeSocket();
      const a = new FakeSocket();
      hub.attach(p as never, { type: "user", id: userId });
      hub.attach(a as never, { type: "agent", id: agentId });
      p.frame({ op: "subscribe", roomIds: [roomId] });
      a.frame({ op: "subscribe", roomIds: [roomId] });
      await until(() => p.sent.length >= 1 && a.sent.length >= 1);
      expect(a.sent[0]).toMatchObject({ op: "subscribed", roomIds: [roomId] });
      const ev = (id: string): ServerEvent => ({ event: "card.created", roomId, data: { id }, at: new Date().toISOString() });
      const meta = { createdAt: new Date(), creatorKey: `user:${userId}`, addressed: [`agent:${agentId}`] };

      await bus.publish(ev("before-hook"), meta);
      const calls: unknown[] = [];
      const off = hub.registerVisibility("card.", (e, m, viewer) => {
        calls.push({ m, viewer });
        return (m as typeof meta).addressed.includes(`agent:${viewer.memberId}`) ? e : null;
      });
      expect(() => hub.registerVisibility("message.", () => null)).toThrow(); // Phase 2's events keep their own rules
      await bus.publish(ev("addressed"), meta);
      await bus.publish(ev("not-addressed"), { ...meta, addressed: [] });
      off();
      await bus.publish(ev("after-off"), meta);
      await sleep(20);

      const cards = (s: FakeSocket) => s.sent.filter((m) => m.event === "card.created").map((m) => m.data.id);
      expect(cards(p)).toEqual(["before-hook", "addressed", "not-addressed", "after-off"]);
      expect(cards(a)).toEqual(["addressed"]);
      expect(calls[0]).toMatchObject({ viewer: { memberType: "agent", memberId: agentId, permissions: { scope: "mentions" } } });
      for (const f of [...p.sent, ...a.sent]) expect(JSON.stringify(f)).not.toContain("addressed\":["); // meta never rides
    } finally {
      hub.close();
    }
  });
});

describe("postMessage and deleteMessage hooks (chat/hooks.ts)", () => {
  it("validate runs before anything is stored (its 400 stores nothing); in-transaction sees the row and can roll it back; after-commit gets the view", async () => {
    const owner = await person(app, "Hook Owner");
    const roomId = await roomWith(owner);
    const order: string[] = [];
    let seenView: MessageView | undefined;
    const off = registerPostMessageHook({
      name: "test",
      validate: (_ctx, p) => {
        order.push(`validate:${p.input.body}`);
        if (p.input.body === "refuse me") throw new HttpError(400, "refused by a hook");
        p.bag.n = 1;
      },
      inTransaction: async (tx, _ctx, p) => {
        const [row] = await tx.select().from(messages).where(eq(messages.id, p.message.id));
        order.push(`tx:${row.body}:${p.bag.n}`);
        if (p.input.body === "roll back") throw new HttpError(409, "rolled back by a hook");
      },
      afterCommit: async (_ctx, p) => {
        order.push(`after:${p.view.body}`);
        seenView = p.view;
        throw new Error("an after-commit failure never fails the post");
      },
    });
    try {
      const count = async () => (await db.select().from(messages).where(eq(messages.roomId, roomId))).length;
      const refused = await owner.req("POST", `rooms/${roomId}/messages`, { body: "refuse me" });
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toEqual({ error: "refused by a hook" });
      expect(await count()).toBe(0);
      const rolled = await owner.req("POST", `rooms/${roomId}/messages`, { body: "roll back" });
      expect(rolled.statusCode).toBe(409);
      expect(await count()).toBe(0);
      const ok = await owner.req("POST", `rooms/${roomId}/messages`, { body: "fine" });
      expect(ok.statusCode, ok.body).toBe(201);
      expect(await count()).toBe(1);
      expect(seenView?.id).toBe(ok.json().id);
      expect(order).toEqual(["validate:refuse me", "validate:roll back", "tx:roll back:1", "validate:fine", "tx:fine:1", "after:fine"]);
      expect(() => registerPostMessageHook({ name: "test" })).toThrow(); // one hook a name
    } finally {
      off();
    }
    const plain = await owner.req("POST", `rooms/${roomId}/messages`, { body: "no hook now" });
    expect(plain.statusCode).toBe(201);
    expect(order).toHaveLength(6);
  });

  it("deleteMessage's in-transaction hook sees the message and can roll the delete back", async () => {
    const owner = await person(app, "Delete Hook Owner");
    const roomId = await roomWith(owner);
    const m1 = (await owner.req("POST", `rooms/${roomId}/messages`, { body: "keep me" })).json() as MessageView;
    const m2 = (await owner.req("POST", `rooms/${roomId}/messages`, { body: "delete me" })).json() as MessageView;
    const seen: string[] = [];
    const off = registerDeleteMessageHook({
      name: "test",
      inTransaction: async (_tx, _ctx, p) => {
        seen.push(`${p.message.id}:${p.actor.id}`);
        if (p.message.id === m1.id) throw new HttpError(409, "kept by a hook");
      },
    });
    try {
      expect((await owner.req("DELETE", `messages/${m1.id}`)).statusCode).toBe(409);
      expect((await owner.req("DELETE", `messages/${m2.id}`)).statusCode).toBe(204);
      const rows = await db.select().from(messages).where(eq(messages.roomId, roomId));
      expect(rows.find((r) => r.id === m1.id)?.deletedAt).toBeNull();
      expect(rows.find((r) => r.id === m2.id)?.deletedAt).not.toBeNull();
      expect(seen).toEqual([`${m1.id}:${owner.id}`, `${m2.id}:${owner.id}`]);
    } finally {
      off();
    }
  });
});

describe("unreadSql's kind filter", () => {
  it("a stored system line is not unread chat; the next chat message is; asked for both, both count", async () => {
    const owner = await person(app, "Unread Owner");
    const friend = await person(app, "Unread Friend");
    const roomId = await roomWith(owner, [friend]);
    const unread = async () => ((await friend.req("GET", `rooms/${roomId}`)).json() as Room).unread;
    expect(await unread()).toBe(0);
    await db.insert(messages).values({
      roomId, authorType: "user", authorId: owner.id, body: "a board was made", kind: "system", system: { kind: "board.created", boardId: roomId },
      createdAt: new Date(),
    });
    expect(await unread()).toBe(0);
    expect((await owner.req("POST", `rooms/${roomId}/messages`, { body: "hello" })).statusCode).toBe(201);
    expect(await unread()).toBe(1);
    const [both] = await db.select({ n: unreadSql(["chat", "system"]) }).from(roomMembers)
      .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, friend.id)));
    expect(both.n).toBe(2);
    expect(() => unreadSql([])).toThrow();
    void sql;
  });
});
