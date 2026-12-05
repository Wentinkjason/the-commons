// PHASE1-SPEC S5 tests: an @mention makes exactly one notification for the mentioned user and none for the author;
// the mentioned user's socket gets notification.created within 500 ms with NO room subscriptions, and nobody else's
// does; GET /notifications is mine only, newest first, pages without duplicates; POST /notifications/read {ids}
// lowers unread, {all:true} zeroes it, other people's ids are ignored; neither/both is 400; no session is 401.
// Plus the privacy shape (left room / deleted message), DM flag, current author names, and no audit row on read.
// WHY its own file: S5 is built beside S4/S7 in parallel; keeping its tests here keeps chat.test.ts merge-free.
// Works when: `npm test` is green. Stale when: the S5 contract in packages/shared changes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { SESSION_COOKIE, type NotificationView, type NotificationsPage } from "@commons/shared";
import { buildApp } from "../app.js";
import { auditLog, notifications, rooms } from "../db/schema.js";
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
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

// ---------------------------------------------------------------- helpers

interface Client {
  received: any[];
  send: (obj: unknown) => void;
  next: (pred: (m: any) => boolean, timeoutMs?: number) => Promise<any>;
  close: () => void;
}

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
    ws.on("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.on("error", reject);
    ws.on("open", () =>
      resolve({
        received,
        send: (obj) => ws.send(JSON.stringify(obj)),
        next: (pred, timeoutMs = 1000) => {
          const hit = received.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const w = { pred, resolve: (m: any) => { clearTimeout(t); res(m); } };
            const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, timeoutMs);
            waiters.push(w);
          });
        },
        close: () => ws.close(),
      }),
    );
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const post = async (p: Person, roomId: string, body: string) => {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body });
  if (res.statusCode !== 201) throw new Error(`post failed ${res.statusCode} ${res.body}`);
  return res.json() as { id: string };
};

const list = async (p: Person, qs = "") => {
  const res = await p.req("GET", `notifications${qs}`);
  if (res.statusCode !== 200) throw new Error(`list failed ${res.statusCode} ${res.body}`);
  return res.json() as NotificationsPage;
};

const isNotification = (m: any) => m.event === "notification.created";

// ---------------------------------------------------------------- REST

describe("S5 notifications (REST)", () => {
  it("an @mention creates exactly one notification for the mentioned user and none for the author", async () => {
    const a = await person(app, "Nora Author");
    const b = await person(app, "Bea Mentioned");
    const c = await person(app, "Cal Bystander");
    const roomId = await roomWith(a, [b, c], "mention-room");
    const m = await post(a, roomId, "@Bea Mentioned hi, and again @bea mentioned; me too @Nora Author");

    const pb = await list(b);
    expect(pb.notifications).toHaveLength(1);
    expect(pb.unread).toBe(1);
    expect(pb.hasMore).toBe(false);
    const n = pb.notifications[0];
    expect(n).toMatchObject({
      kind: "mention", roomId, roomName: "mention-room", messageId: m.id,
      by: { type: "user", id: a.id, name: "Nora Author", isAgent: false },
      excerpt: "@Bea Mentioned hi, and again @bea mentioned; me too @Nora Author",
    });
    expect(n.readAt).toBeUndefined();
    expect(n.dm).toBeUndefined();
    expect(new Date(n.createdAt).toString()).not.toBe("Invalid Date");

    expect((await list(a)).notifications).toEqual([]);
    expect((await list(a)).unread).toBe(0);
    // Every message rings (2026-12-05): the bystander has no mention, only the room's `message` line.
    expect((await list(c)).notifications.map((x) => x.kind)).toEqual(["message"]);
  });

  it("GET returns only mine, newest first, and pages without duplicates (identical timestamps included)", async () => {
    const a = await person(app, "Pager");
    const b = await person(app, "Paged Person");
    const c = await person(app, "Other Person");
    const roomId = await roomWith(a, [b, c]);
    // Every message rings (2026-12-05): b and c hear only mentions here, so b's list is the mentions this test pages.
    for (const p of [b, c]) expect((await p.req("PUT", `rooms/${roomId}/notify`, { notify: "mentions" })).statusCode).toBe(200);
    for (let i = 0; i < 7; i++) await post(a, roomId, `@Paged Person n${i}`);
    for (let i = 0; i < 3; i++) await post(a, roomId, `@Other Person o${i}`);
    // 5 more for b sharing one created_at: only the id tie-break keeps the pages apart.
    await sleep(5); // the DB keeps microseconds, a JS Date only ms: make sure "tied" is strictly newest
    const tied = new Date();
    await db.insert(notifications).values(
      Array.from({ length: 5 }, (_, i) => ({
        userId: b.id, kind: "mention", createdAt: tied,
        payload: { roomId, messageId: "00000000-0000-4000-8000-000000000000", by: { type: "user", id: a.id, name: "Pager", isAgent: false }, excerpt: `tied${i}` },
      })),
    );

    const seen: NotificationView[] = [];
    const sizes: number[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await list(b, `?limit=5${before ? `&before=${before}` : ""}`);
      expect(page.unread).toBe(12);
      sizes.push(page.notifications.length);
      seen.push(...page.notifications);
      if (!page.hasMore) break;
      before = page.notifications[page.notifications.length - 1].id;
    }
    expect(sizes).toEqual([5, 5, 2]);
    expect(new Set(seen.map((n) => n.id)).size).toBe(12);
    // Newest first: the tied batch first, then n6..n0.
    expect(seen.slice(5).map((n) => n.excerpt)).toEqual(["@Paged Person n6", "@Paged Person n5", "@Paged Person n4", "@Paged Person n3", "@Paged Person n2", "@Paged Person n1", "@Paged Person n0"]);
    for (let i = 1; i < seen.length; i++) expect(seen[i - 1].createdAt >= seen[i].createdAt).toBe(true);
    // Rows pointing at a message that doesn't exist show the bare shape, without the stored text.
    expect(Object.keys(seen[0]).sort()).toEqual(["closed", "createdAt", "id", "kind"]); // run 3, UX 35: closed: true
    // Nobody else's rows leak in.
    expect(seen.every((n) => !n.excerpt?.startsWith("@Other Person"))).toBe(true);

    // Default page size is 30; limit is bounded.
    expect((await list(b)).notifications).toHaveLength(12);
    expect((await b.req("GET", "notifications?limit=0")).statusCode).toBe(400);
    expect((await b.req("GET", "notifications?limit=101")).statusCode).toBe(400);
  });

  it("before must be one of MY notifications (someone else's or junk is 400)", async () => {
    const a = await person(app, "Cursor A");
    const b = await person(app, "Cursor B");
    const roomId = await roomWith(a, [b]);
    await post(b, roomId, "@Cursor A hello");
    const theirs = (await list(a)).notifications[0].id;
    expect((await b.req("GET", `notifications?before=${theirs}`)).statusCode).toBe(400);
    expect((await b.req("GET", "notifications?before=nope")).statusCode).toBe(400);
    expect((await b.req("GET", "notifications?before=00000000-0000-4000-8000-000000000000")).statusCode).toBe(400);
    expect((await a.req("GET", `notifications?before=${theirs}`)).statusCode).toBe(200);
  });

  it("read {ids} lowers unread, {all:true} zeroes it; already-read rows keep their first readAt", async () => {
    const a = await person(app, "Reader A");
    const b = await person(app, "Reader B");
    const roomId = await roomWith(a, [b]);
    for (let i = 0; i < 4; i++) await post(a, roomId, `@Reader B r${i}`);
    const page = await list(b);
    expect(page.unread).toBe(4);
    const [n0, n1] = page.notifications;

    const r1 = await b.req("POST", "notifications/read", { ids: [n0.id, n1.id] });
    expect(r1.statusCode).toBe(200);
    expect(r1.json()).toEqual({ unread: 2 });
    const after = await list(b);
    expect(after.unread).toBe(2);
    const firstReadAt = after.notifications.find((n) => n.id === n0.id)!.readAt;
    expect(firstReadAt).toBeTruthy();
    expect(after.notifications.find((n) => n.id === after.notifications[3].id)!.readAt).toBeUndefined();

    await sleep(5);
    const r2 = await b.req("POST", "notifications/read", { all: true });
    expect(r2.json()).toEqual({ unread: 0 });
    const done = await list(b);
    expect(done.unread).toBe(0);
    expect(done.notifications.every((n) => n.readAt)).toBe(true);
    expect(done.notifications.find((n) => n.id === n0.id)!.readAt).toBe(firstReadAt);
    // Repeating is harmless.
    expect((await b.req("POST", "notifications/read", { ids: [n0.id] })).json()).toEqual({ unread: 0 });
  });

  it("ids that belong to someone else are ignored and their rows stay unread", async () => {
    const a = await person(app, "Owner A");
    const b = await person(app, "Owner B");
    const roomId = await roomWith(a, [b]);
    await post(b, roomId, "@Owner A yours");
    await post(a, roomId, "@Owner B mine");
    const aId = (await list(a)).notifications[0].id;
    const bId = (await list(b)).notifications[0].id;

    const res = await b.req("POST", "notifications/read", { ids: [aId, "not-an-id", bId] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ unread: 0 });
    const [row] = await db.select().from(notifications).where(eq(notifications.id, aId));
    expect(row.readAt).toBeNull();
    expect((await list(a)).unread).toBe(1);
    // {all:true} is scoped to me as well.
    await b.req("POST", "notifications/read", { all: true });
    expect((await list(a)).unread).toBe(1);
  });

  it("neither or both of ids and all is 400; all:false is 400; no body is 400", async () => {
    const a = await person(app);
    expect((await a.req("POST", "notifications/read", {})).statusCode).toBe(400);
    expect((await a.req("POST", "notifications/read", { ids: [], all: true })).statusCode).toBe(400);
    expect((await a.req("POST", "notifications/read", { all: false })).statusCode).toBe(400);
    expect((await a.req("POST", "notifications/read")).statusCode).toBe(400);
    expect((await a.req("POST", "notifications/read", { ids: [] })).json()).toEqual({ unread: 0 });
  });

  it("no session is 401 (GET and POST); POST without the CSRF header is 403", async () => {
    expect((await app.inject({ method: "GET", url: "/api/v1/notifications" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/v1/notifications/read", headers: { "x-commons": "1" }, payload: { all: true } })).statusCode).toBe(401);
    const a = await person(app);
    const noCsrf = await app.inject({ method: "POST", url: "/api/v1/notifications/read", cookies: { [SESSION_COOKIE]: a.sid }, payload: { all: true } });
    expect(noCsrf.statusCode).toBe(403);
  });

  it("marking read writes no audit row", async () => {
    const a = await person(app, "Audit A");
    const b = await person(app, "Audit B");
    const roomId = await roomWith(a, [b]);
    await post(a, roomId, "@Audit B ping");
    const before = await db.select().from(auditLog).where(and(eq(auditLog.actorId, b.id)));
    await b.req("POST", "notifications/read", { all: true });
    await b.req("POST", "notifications/read", { ids: [(await list(b)).notifications[0].id] });
    const after = await db.select().from(auditLog).where(and(eq(auditLog.actorId, b.id)));
    expect(after.length).toBe(before.length);
  });

  it("after I leave the room the row shows only the excerpt; after the message is deleted, not even that", async () => {
    const a = await person(app, "Keeper");
    const b = await person(app, "Leaver");
    const roomId = await roomWith(a, [b], "secret-room");
    await post(a, roomId, "@Leaver first");
    const m2 = await post(a, roomId, "@Leaver second");
    const open = await list(b);
    expect(open.notifications.every((n) => n.roomId === roomId && n.by?.id === a.id)).toBe(true);
    const secondId = open.notifications.find((n) => n.messageId === m2.id)!.id;

    // Message deleted (by its author): that one row goes bare WITHOUT its text (S3: a deleted body is blanked in
    // every read; the reader may never have seen it if they had no socket open), the other stays open.
    expect((await a.req("DELETE", `messages/${m2.id}`)).statusCode).toBe(204);
    const afterDelete = await list(b);
    const bare = afterDelete.notifications.find((n) => n.id === secondId)!;
    // Mention edges (2026-12-03): and it no longer counts as unread (read_at = the delete's time), so it lights no
    // bell and wakes no wait for nothing (notifications/write.ts withdrawMessageNotices).
    expect(Object.keys(bare).sort()).toEqual(["closed", "createdAt", "id", "kind", "readAt"]); // run 3, UX 35: closed: true
    expect(afterDelete.unread).toBe(1);
    expect(JSON.stringify(afterDelete)).not.toContain("second");
    expect(afterDelete.notifications.find((n) => n.excerpt === "@Leaver first")!.roomName).toBe("secret-room");

    // Left the room: everything from it goes bare, unread still counts the live one.
    expect((await b.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    const gone = await list(b);
    expect(gone.unread).toBe(1);
    for (const n of gone.notifications) {
      expect(n.roomId).toBeUndefined();
      expect(n.roomName).toBeUndefined();
      expect(n.messageId).toBeUndefined();
      expect(n.by).toBeUndefined();
    }
    // The live message keeps the excerpt I was shown; the deleted one still has none.
    expect(gone.notifications.map((n) => n.excerpt ?? null).sort()).toEqual(["@Leaver first", null].sort());
  });

  it("an open notification's excerpt follows the message's edits (the pre-edit text is not kept readable)", async () => {
    const a = await person(app, "Editor A");
    const b = await person(app, "Editor B");
    const roomId = await roomWith(a, [b]);
    const m = await post(a, roomId, "@Editor B the code is 4412");
    expect((await a.req("PATCH", `messages/${m.id}`, { body: "@Editor B call me" })).statusCode).toBe(200);
    const [n] = (await list(b)).notifications;
    expect(n.excerpt).toBe("@Editor B call me");
  });

  it("by is the mentioner's CURRENT name; DM rooms carry dm: true", async () => {
    const a = await person(app, "Old Name");
    const b = await person(app, "Dm Friend");
    const roomId = await roomWith(a, [b]);
    await db.update(rooms).set({ settings: { dm: true } }).where(eq(rooms.id, roomId)); // S4 marks DMs this way
    await post(a, roomId, "@Dm Friend psst");
    expect((await a.req("PATCH", "me", { displayName: "New Name" })).statusCode).toBe(200);
    const [n] = (await list(b)).notifications;
    expect(n.by?.name).toBe("New Name");
    expect(n.dm).toBe(true);
  });
});

// ---------------------------------------------------------------- live

describe("S5 notification.created (websocket user channel)", () => {
  it("reaches every socket of the mentioned user within 500 ms with no room subscriptions; nobody else gets it", async () => {
    const a = await person(app, "Live Author");
    const b = await person(app, "Live Target");
    const c = await person(app, "Live Watcher");
    const roomId = await roomWith(a, [b, c], "live-room");

    const b1 = await connect(b); // never subscribes to anything
    const b2 = await connect(b); // a second tab, also unsubscribed
    const cs = await connect(c); // subscribed to the room: sees the message, must not see b's notification
    const as = await connect(a);
    for (const cl of [cs, as]) {
      cl.send({ op: "subscribe", roomIds: [roomId] });
      expect((await cl.next((x) => x.op === "subscribed")).roomIds).toEqual([roomId]);
    }

    const t0 = Date.now();
    const m = await post(a, roomId, "@Live Target are you there?");
    const [e1, e2] = await Promise.all([b1.next(isNotification, 500), b2.next(isNotification, 500)]);
    expect(Date.now() - t0).toBeLessThan(500);
    for (const ev of [e1, e2]) {
      expect(ev.roomId).toBe(roomId);
      expect(ev.data).toMatchObject({
        kind: "mention", roomId, roomName: "live-room", messageId: m.id,
        by: { id: a.id, name: "Live Author" }, excerpt: "@Live Target are you there?",
      });
      expect(ev.data.readAt).toBeUndefined();
    }
    // Same id the REST list returns.
    expect((await list(b)).notifications[0].id).toBe(e1.data.id);

    // The room subscribers did get the room event, so silence below is the user channel's doing, not a dead socket.
    await cs.next((x) => x.event === "message.created" && x.data.id === m.id, 500);
    await as.next((x) => x.event === "message.created" && x.data.id === m.id, 500);
    await sleep(150);
    // Every message rings (2026-12-05): the watcher gets its OWN `message` notice for the room, never b's mention.
    expect(cs.received.filter(isNotification).map((x) => x.data.kind)).toEqual(["message"]);
    expect(cs.received.filter(isNotification).some((x) => x.data.id === e1.data.id)).toBe(false);
    expect(as.received.filter(isNotification)).toEqual([]);
    // b's sockets got nothing room-scoped (they subscribed to no rooms), and exactly one notification each.
    expect(b1.received.filter((x) => x.event === "message.created")).toEqual([]);
    expect(b1.received.filter(isNotification)).toHaveLength(1);
    expect(b2.received.filter(isNotification)).toHaveLength(1);
    [b1, b2, cs, as].forEach((cl) => cl.close());
  });

  it("a mentioned user subscribed to the room gets both message.created and one notification.created", async () => {
    const a = await person(app, "Room Path A");
    const b = await person(app, "Room Path B");
    const roomId = await roomWith(a, [b]);
    const bs = await connect(b);
    bs.send({ op: "subscribe", roomIds: [roomId] });
    await bs.next((x) => x.op === "subscribed");
    const m = await post(a, roomId, "@Room Path B both");
    await bs.next((x) => x.event === "message.created" && x.data.id === m.id, 500);
    await bs.next(isNotification, 500);
    await sleep(100);
    expect(bs.received.filter(isNotification)).toHaveLength(1);
    bs.close();
  });

  it("a post with no mentions sends no mention; once the room is at mentions only, no notification.created at all", async () => {
    const a = await person(app, "Quiet A");
    const b = await person(app, "Quiet B");
    const roomId = await roomWith(a, [b]);
    const bs = await connect(b);
    // Every message rings (2026-12-05): b's room `message` line, live, and no mention.
    await post(a, roomId, "nobody in particular, Quiet B");
    const ev = await bs.next(isNotification, 500);
    expect(ev.data).toMatchObject({ kind: "message", roomId, count: 1 });
    expect((await list(b)).notifications.map((x) => x.kind)).toEqual(["message"]);
    // b turns the room down to mentions only: the next plain post rings nothing.
    expect((await b.req("PUT", `rooms/${roomId}/notify`, { notify: "mentions" })).statusCode).toBe(200);
    await post(a, roomId, "still nobody in particular");
    await sleep(150);
    expect(bs.received.filter(isNotification)).toHaveLength(1);
    bs.close();
  });
});
