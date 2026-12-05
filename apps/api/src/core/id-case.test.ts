// What: an id from a request in any letter case means the same thing as its lowercase form, on every path that
// compares it to an actor, member, room or message id (rooms/, chat/, dms/, notifications/, the websocket hub).
// Why: Postgres matches uuids in any case, but our own string compares (keyOf, Map keys, hub room sets) don't.
// Found 2026-12-01: an owner PATCHing their own member id UPPERCASED to "mod" passed the "is this me" check
// (case-sensitive) and demoted themselves, leaving the room with no owner. Fixed by canonId (core/common.ts) at
// each service's edge, the way dms/service.ts already lowercased its target id.
// Works when: every test here passes. Stale when: ids stop being uuids, or a new route takes an id and forgets canonId.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { SESSION_COOKIE, type MessageView } from "@commons/shared";
import { buildApp } from "../app.js";
import { notifications, roomMembers } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let wsUrl: string;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.listen({ port: 0, host: "127.0.0.1" });
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const UP = (id: string) => id.toUpperCase();

async function owners(roomId: string) {
  const rows = await db.select().from(roomMembers).where(eq(roomMembers.roomId, roomId));
  return rows.filter((r) => r.role === "owner").map((r) => r.memberId);
}

interface Client { received: any[]; send: (o: unknown) => void; next: (p: (m: any) => boolean, ms?: number) => Promise<any>; close: () => void }

function connect(p: Person): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () =>
      resolve({
        received,
        send: (o) => ws.send(JSON.stringify(o)),
        next: (pred, ms = 1000) => {
          const hit = received.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const w = { pred, resolve: (m: any) => { clearTimeout(t); res(m); } };
            const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
            waiters.push(w);
          });
        },
        close: () => ws.close(),
      }),
    );
  });
}

describe("ids from a request are case-insensitive (S2 roles)", () => {
  it("an owner can't demote themselves through their own id uppercased: 409, and the room keeps its one owner", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    for (const role of ["mod", "member", "guest"]) {
      const res = await a.req("PATCH", `rooms/${roomId}/members/user/${UP(a.id)}`, { role });
      expect(res.statusCode, role).toBe(409);
    }
    const mixed = a.id.replace(/[a-f]/, (c) => c.toUpperCase());
    expect((await a.req("PATCH", `rooms/${roomId}/members/user/${mixed}`, { role: "member" })).statusCode).toBe(409);
    // "Make myself owner" in another case is a no-op on the one owner, never a second owner or a self-hand-off.
    expect((await a.req("PATCH", `rooms/${UP(roomId)}/members/user/${UP(a.id)}`, { role: "owner" })).statusCode).toBe(409);
    expect(await owners(roomId)).toEqual([a.id]);
  });

  it("handing off to someone's id uppercased still leaves exactly one owner, and the reply carries canonical ids", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const res = await a.req("PATCH", `rooms/${UP(roomId)}/members/user/${UP(b.id)}`, { role: "owner" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: b.id, role: "owner" });
    expect(await owners(roomId)).toEqual([b.id]);
    // The new owner can't step down via their own id uppercased either.
    expect((await b.req("PATCH", `rooms/${roomId}/members/user/${UP(b.id)}`, { role: "mod" })).statusCode).toBe(409);
    expect(await owners(roomId)).toEqual([b.id]);
  });

  it("GET /rooms/:id with the id uppercased answers with the canonical id", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const res = await a.req("GET", `rooms/${UP(roomId)}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(roomId);
  });
});

describe("ids from a request are case-insensitive (S3 chat, live)", () => {
  it("a post to the room id uppercased reaches subscribers live, under the canonical room id", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const cb = await connect(b);
    try {
      cb.send({ op: "subscribe", roomIds: [roomId] });
      await cb.next((m) => m.op === "subscribed");
      const res = await a.req("POST", `rooms/${UP(roomId)}/messages`, { body: "shouted id" });
      expect(res.statusCode).toBe(201);
      expect(res.json().roomId).toBe(roomId);
      const ev = await cb.next((m) => m.event === "message.created");
      expect(ev.roomId).toBe(roomId);
      expect(ev.data.body).toBe("shouted id");
    } finally {
      cb.close();
    }
  });

  it("reacting through the message id uppercased returns the tallies and the live event names the canonical id", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "react to me" })).json() as MessageView;
    const cb = await connect(b);
    try {
      cb.send({ op: "subscribe", roomIds: [roomId] });
      await cb.next((x) => x.op === "subscribed");
      const res = await a.req("PUT", `messages/${UP(m.id)}/reactions/+1`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([{ emoji: "+1", count: 1, mine: true }]);
      const ev = await cb.next((x) => x.event === "reaction.added");
      expect(ev.data.messageId).toBe(m.id);
      expect(ev.data.reactions).toEqual([{ emoji: "+1", count: 1, mine: false }]);
    } finally {
      cb.close();
    }
  });

  it("leaving through the room id uppercased sends member.left to the room", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const ca = await connect(a);
    try {
      ca.send({ op: "subscribe", roomIds: [roomId] });
      await ca.next((x) => x.op === "subscribed");
      expect((await b.req("DELETE", `rooms/${UP(roomId)}/members/me`)).statusCode).toBe(204);
      const ev = await ca.next((x) => x.event === "member.left");
      expect(ev.roomId).toBe(roomId);
      expect(ev.data.id).toBe(b.id);
    } finally {
      ca.close();
    }
  });

  it("the websocket accepts a room id in any case for subscribe, typing and unsubscribe", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const ca = await connect(a);
    const cb = await connect(b);
    try {
      ca.send({ op: "subscribe", roomIds: [UP(roomId)] });
      const ack = await ca.next((x) => x.op === "subscribed");
      expect(ack).toMatchObject({ roomIds: [roomId], refused: [] });
      cb.send({ op: "subscribe", roomIds: [roomId] });
      await cb.next((x) => x.op === "subscribed");
      ca.send({ op: "typing", roomId: UP(roomId) });
      const typing = await cb.next((x) => x.event === "typing");
      expect(typing.roomId).toBe(roomId);
      expect(ca.received.some((x) => x.op === "error")).toBe(false);
      ca.send({ op: "unsubscribe", roomIds: [UP(roomId)] });
      await ca.next((x) => x.op === "unsubscribed");
      await a.req("POST", `rooms/${roomId}/messages`, { body: "after unsubscribe" });
      await cb.next((x) => x.event === "message.created" && x.data.body === "after unsubscribe");
      expect(ca.received.some((x) => x.event === "message.created")).toBe(false);
    } finally {
      ca.close();
      cb.close();
    }
  });

  it("paging and read markers take ids in any case", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const m1 = (await a.req("POST", `rooms/${roomId}/messages`, { body: "one" })).json() as MessageView;
    const m2 = (await a.req("POST", `rooms/${roomId}/messages`, { body: "two" })).json() as MessageView;
    const page = await b.req("GET", `rooms/${UP(roomId)}/messages?before=${UP(m2.id)}`);
    expect(page.statusCode).toBe(200);
    expect(page.json().messages.map((m: MessageView) => m.id)).toEqual([m1.id]);
    expect((await b.req("POST", `rooms/${UP(roomId)}/read`, { messageId: UP(m2.id) })).statusCode).toBe(204);
    const mine = (await b.req("GET", "rooms")).json().find((r: { id: string }) => r.id === roomId);
    expect(mine).toMatchObject({ unread: 0, lastReadMessageId: m2.id });
  });
});

// Test crew run 1 (docs/testlab/2026-12-01-run1.json bugs 1-4), each repro exactly as reported. The base already
// canonicalised ids; these pin the parts the tests above didn't reach (the leaver's own socket, the author's socket,
// a DM, reaction tallies with other people's reactions on the message, DELETE).
describe("test crew run 1: uppercase-id repros (bugs 1-4)", () => {
  it("bug 1: after leaving through the room id UPPERCASED, the leaver's open socket gets nothing more and can't type", async () => {
    const a = await person(app);
    const c = await person(app);
    const roomId = await roomWith(a, [c]);
    const ca = await connect(a);
    const cc = await connect(c);
    try {
      for (const k of [ca, cc]) {
        k.send({ op: "subscribe", roomIds: [roomId] });
        await k.next((x) => x.op === "subscribed");
      }
      expect((await c.req("DELETE", `rooms/${UP(roomId)}/members/me`)).statusCode).toBe(204);
      // Every subscribed socket, the leaver's included, gets member.left once, under the stored id.
      for (const k of [ca, cc]) expect((await k.next((x) => x.event === "member.left")).roomId).toBe(roomId);
      await a.req("POST", `rooms/${roomId}/messages`, { body: "secret after C left" });
      await ca.next((x) => x.event === "message.created" && x.data.body === "secret after C left");
      cc.send({ op: "typing", roomId });
      const refused = await cc.next((x) => x.op === "error");
      expect(refused.error).toMatch(/subscribe/i);
      await new Promise((r) => setTimeout(r, 150));
      expect(cc.received.filter((x) => x.event === "member.left")).toHaveLength(1);
      expect(cc.received.some((x) => x.event === "message.created")).toBe(false);
      expect(ca.received.some((x) => x.event === "typing")).toBe(false);
    } finally {
      ca.close();
      cc.close();
    }
  });

  it("bug 2: a post through the room id UPPERCASED reaches the author's socket too, and in a DM its mention opens", async () => {
    const a = await person(app, "Upper Author");
    const b = await person(app, "Upper Reader");
    const shared = await roomWith(a, [b]);
    const ca = await connect(a);
    const cb = await connect(b);
    try {
      ca.send({ op: "subscribe", roomIds: [shared] });
      await ca.next((x) => x.op === "subscribed");
      const res = await a.req("POST", `rooms/${UP(shared)}/messages`, { body: "author hears it" });
      expect(res.statusCode).toBe(201);
      expect((await ca.next((x) => x.event === "message.created")).roomId).toBe(shared);
      // Every message rings (2026-12-05): B's room line carries the stored (lower-case) room id too.
      const line = await cb.next((x) => x.event === "notification.created" && x.data.kind === "message");
      expect([line.roomId, line.data.roomId]).toEqual([shared, shared]);

      const dm = await a.req("POST", "dms", { userId: b.id });
      const dmId = dm.json().id as string;
      const post = await a.req("POST", `rooms/${UP(dmId)}/messages`, { body: "hello @Upper Reader" });
      expect(post.statusCode).toBe(201);
      const bell = await cb.next((x) => x.event === "notification.created" && x.data.kind === "mention");
      expect(bell.roomId).toBe(dmId);
      expect(bell.data).toMatchObject({ roomId: dmId, messageId: post.json().id, by: { id: a.id }, excerpt: "hello @Upper Reader", dm: true });
      const list = (await b.req("GET", "notifications")).json();
      expect(list.notifications[0]).toMatchObject({ roomId: dmId, messageId: post.json().id, roomName: "Upper Author" });
    } finally {
      ca.close();
      cb.close();
    }
  });

  it("bug 3: owner self-demotion with their own id UPPERCASED is 409 for every role, one owner stays", async () => {
    const o = await person(app);
    const roomId = await roomWith(o);
    for (const role of ["member", "mod", "guest"]) {
      const res = await o.req("PATCH", `rooms/${roomId}/members/user/${UP(o.id)}`, { role });
      expect(res.statusCode, role).toBe(409);
      expect(res.json()).toEqual({ error: "Make someone else owner to step down" });
    }
    expect(await owners(roomId)).toEqual([o.id]);
    expect((await o.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(409);
  });

  it("bug 4: PUT and DELETE through the message id UPPERCASED return and broadcast the real tallies, lowercase id", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "solo" })).json() as MessageView;
    expect((await b.req("PUT", `messages/${m.id}/reactions/%F0%9F%91%8D`)).statusCode).toBe(200); // someone else's 👍 first
    const cb = await connect(b);
    try {
      cb.send({ op: "subscribe", roomIds: [roomId] });
      await cb.next((x) => x.op === "subscribed");
      const put = await a.req("PUT", `messages/${UP(m.id)}/reactions/%F0%9F%8E%89`);
      expect(put.statusCode).toBe(200);
      expect(put.json()).toEqual([{ emoji: "👍", count: 1, mine: false }, { emoji: "🎉", count: 1, mine: true }]);
      const added = await cb.next((x) => x.event === "reaction.added");
      expect(added.data.messageId).toBe(m.id);
      expect(added.data.reactions).toEqual([{ emoji: "👍", count: 1, mine: true }, { emoji: "🎉", count: 1, mine: false }]);

      const del = await a.req("DELETE", `messages/${UP(m.id)}/reactions/%F0%9F%8E%89`);
      expect(del.json()).toEqual([{ emoji: "👍", count: 1, mine: false }]);
      const removed = await cb.next((x) => x.event === "reaction.removed");
      expect(removed.data.messageId).toBe(m.id);
      expect(removed.data.reactions).toEqual([{ emoji: "👍", count: 1, mine: true }]);
    } finally {
      cb.close();
    }
  });
});

describe("ids from a request are case-insensitive (S5 notifications)", () => {
  it("a mention posted through the room id uppercased is an OPEN notification (roomId, messageId, by) live and in the list", async () => {
    const a = await person(app, "Caser Alpha");
    const b = await person(app, "Caser Bravo");
    const roomId = await roomWith(a, [b]);
    const cb = await connect(b);
    try {
      const res = await a.req("POST", `rooms/${UP(roomId)}/messages`, { body: "hey @Caser Bravo", replyTo: undefined });
      expect(res.statusCode).toBe(201);
      const live = await cb.next((x) => x.event === "notification.created");
      expect(live.roomId).toBe(roomId);
      expect(live.data).toMatchObject({ roomId, messageId: res.json().id, by: { id: a.id } });
      const list = (await b.req("GET", "notifications")).json();
      expect(list.notifications[0]).toMatchObject({ roomId, messageId: res.json().id });
      // Rows are stored with the canonical room id.
      const [row] = await db.select().from(notifications).where(eq(notifications.userId, b.id));
      expect((row.payload as { roomId: string }).roomId).toBe(roomId);
    } finally {
      cb.close();
    }
  });

  it("marking read and paging accept notification ids in any case", async () => {
    const a = await person(app, "Caser Charlie");
    const b = await person(app, "Caser Delta");
    const roomId = await roomWith(a, [b]);
    await a.req("POST", `rooms/${roomId}/messages`, { body: "@Caser Delta one" });
    await a.req("POST", `rooms/${roomId}/messages`, { body: "@Caser Delta two" });
    const list = (await b.req("GET", "notifications")).json();
    expect(list.unread).toBe(2);
    const [newest, older] = list.notifications;
    const page = await b.req("GET", `notifications?before=${UP(newest.id)}`);
    expect(page.statusCode).toBe(200);
    expect(page.json().notifications.map((n: { id: string }) => n.id)).toEqual([older.id]);
    const read = await b.req("POST", "notifications/read", { ids: [UP(newest.id), UP(newest.id), newest.id] });
    expect(read.json()).toEqual({ unread: 1 });
  });
});
