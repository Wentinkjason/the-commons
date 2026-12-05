// PHASE1-SPEC S3 tests: two clients subscribed, one posts, the other receives message.created within 500 ms;
// non-member subscribe refused; edit/delete events arrive; delete by non-author non-mod 403; pagination returns
// no duplicates across pages. Plus: unread counts + read marker, @mention notification rows, reactions, typing.
// Websocket tests use a real listening server on an ephemeral port (0) and real `ws` clients.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { SESSION_COOKIE, type MessageView } from "@commons/shared";
import { buildApp } from "../app.js";
import { auditLog, messages, notifications } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let wsUrl: string;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, limits: PEOPLE_UNLIMITED }); // 2026-12-05: 70 posts by one person in a room (decision 9)
  await app.listen({ port: 0, host: "127.0.0.1" });
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

// ---------------------------------------------------------------- websocket client helper

interface Client {
  ws: WebSocket;
  received: any[];
  send: (obj: unknown) => void;
  next: (pred: (m: any) => boolean, timeoutMs?: number) => Promise<any>;
  close: () => void;
}

function connect(p: Person | null, headers: Record<string, string> = {}): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { ...(p ? { cookie: `${SESSION_COOKIE}=${p.sid}` } : {}), ...headers } });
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
        ws,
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

async function subscribed(c: Client, roomIds: string[]) {
  c.send({ op: "subscribe", roomIds });
  return c.next((m) => m.op === "subscribed");
}

const post = async (p: Person, roomId: string, body: string, replyTo?: string) => {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body, ...(replyTo ? { replyTo } : {}) });
  if (res.statusCode !== 201) throw new Error(`post failed ${res.statusCode} ${res.body}`);
  return res.json() as MessageView;
};

// ---------------------------------------------------------------- REST

describe("S3 messages (REST)", () => {
  it("post returns a MessageView with author.isAgent; GET returns it; audit row written", async () => {
    const a = await person(app, "Writer");
    const roomId = await roomWith(a);
    const m = await post(a, roomId, "  hello room  ");
    expect(m).toMatchObject({ roomId, body: "hello room", author: { type: "user", id: a.id, name: "Writer", isAgent: false }, reactions: [] });
    expect(m.editedAt).toBeUndefined();
    const page = (await a.req("GET", `rooms/${roomId}/messages`)).json();
    // Test crew run 3 (UX 18): the post's answer alone carries notified; the page shows the message as it was.
    const { notified, ...asListed } = m as typeof m & { notified?: unknown };
    expect(notified).toEqual([]);
    expect(page).toEqual({ messages: [asListed], hasMore: false });
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.action, "message.post")));
    expect(audit).toHaveLength(1);
    expect(audit[0].target).toBe(`message:${m.id}`);
  });

  it("body over 4000 chars is 400; empty is 400; replyTo must be in the same room", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const other = await roomWith(a);
    expect((await a.req("POST", `rooms/${roomId}/messages`, { body: "x".repeat(4001) })).statusCode).toBe(400);
    expect((await a.req("POST", `rooms/${roomId}/messages`, { body: "x".repeat(4000) })).statusCode).toBe(201);
    expect((await a.req("POST", `rooms/${roomId}/messages`, { body: "   " })).statusCode).toBe(400);
    const elsewhere = await post(a, other, "over here");
    expect((await a.req("POST", `rooms/${roomId}/messages`, { body: "re", replyTo: elsewhere.id })).statusCode).toBe(400);
    const here = await post(a, roomId, "first");
    const reply = await post(a, roomId, "second", here.id);
    expect(reply.replyTo).toBe(here.id);
  });

  it("pagination returns no duplicates across pages (including identical timestamps)", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    for (let i = 0; i < 70; i++) await post(a, roomId, `m${i}`);
    // 40 more rows sharing one created_at: only the id tie-break keeps pages apart.
    const tied = new Date();
    await db.insert(messages).values(
      Array.from({ length: 40 }, (_, i) => ({ roomId, authorType: "user" as const, authorId: a.id, body: `tied${i}`, createdAt: tied })),
    );
    const seen: string[] = [];
    const pages: number[] = [];
    let before: string | undefined;
    for (;;) {
      const res = await a.req("GET", `rooms/${roomId}/messages?limit=50${before ? `&before=${before}` : ""}`);
      expect(res.statusCode).toBe(200);
      const page = res.json() as { messages: MessageView[]; hasMore: boolean };
      pages.push(page.messages.length);
      seen.push(...page.messages.map((m) => m.id));
      if (!page.hasMore) break;
      before = page.messages[page.messages.length - 1].id;
    }
    expect(pages).toEqual([50, 50, 10]);
    expect(new Set(seen).size).toBe(110);
    // Newest-first: the first page starts with the tied batch (newest timestamp), the last page ends with m0.
    const all = (await db.select().from(messages).where(eq(messages.roomId, roomId)));
    expect(all).toHaveLength(110);
    const last = await a.req("GET", `rooms/${roomId}/messages?limit=1&before=${seen[108]}`);
    expect(last.json().messages[0].body).toBe("m0");
    expect(last.json().hasMore).toBe(false);
    expect((await a.req("GET", `rooms/${roomId}/messages?before=not-an-id`)).statusCode).toBe(400);
  });

  it("edit: author only, sets editedAt; delete by non-author non-mod 403; mod/owner can delete; body blanked in reads", async () => {
    const owner = await person(app);
    const author = await person(app);
    const bystander = await person(app);
    const roomId = await roomWith(owner, [author, bystander]);
    const m = await post(author, roomId, "original");

    expect((await bystander.req("PATCH", `messages/${m.id}`, { body: "hijack" })).statusCode).toBe(403);
    const edited = await author.req("PATCH", `messages/${m.id}`, { body: "fixed" });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().body).toBe("fixed");
    expect(typeof edited.json().editedAt).toBe("string");

    expect((await bystander.req("DELETE", `messages/${m.id}`)).statusCode).toBe(403);
    const stranger = await person(app);
    expect((await stranger.req("DELETE", `messages/${m.id}`)).statusCode).toBe(404);

    expect((await owner.req("DELETE", `messages/${m.id}`)).statusCode).toBe(204);
    expect((await owner.req("DELETE", `messages/${m.id}`)).statusCode).toBe(204); // idempotent
    const page = (await bystander.req("GET", `rooms/${roomId}/messages`)).json();
    expect(page.messages[0]).toMatchObject({ id: m.id, body: "", deleted: true, reactions: [] });
    expect(page.messages[0].editedAt).toBeUndefined();
    expect((await author.req("PATCH", `messages/${m.id}`, { body: "again" })).statusCode).toBe(409);

    const own = await post(author, roomId, "mine to delete");
    expect((await author.req("DELETE", `messages/${own.id}`)).statusCode).toBe(204);
    const [row] = await db.select().from(messages).where(eq(messages.id, own.id));
    expect(row.deletedAt).not.toBeNull();
    expect(row.body).toBe("mine to delete"); // soft delete: kept for audit/mod review, blanked only in reads
  });

  it("reactions: PUT adds, PUT again is a no-op, DELETE removes; mine is per viewer", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const m = await post(a, roomId, "react to me");
    const thumbs = encodeURIComponent("👍");
    expect((await a.req("PUT", `messages/${m.id}/reactions/${thumbs}`)).json()).toEqual([{ emoji: "👍", count: 1, mine: true }]);
    expect((await a.req("PUT", `messages/${m.id}/reactions/${thumbs}`)).json()).toEqual([{ emoji: "👍", count: 1, mine: true }]);
    expect((await b.req("PUT", `messages/${m.id}/reactions/${thumbs}`)).json()).toEqual([{ emoji: "👍", count: 2, mine: true }]);
    await b.req("PUT", `messages/${m.id}/reactions/%2B1`);
    const page = (await a.req("GET", `rooms/${roomId}/messages`)).json();
    expect(page.messages[0].reactions).toEqual([{ emoji: "👍", count: 2, mine: true }, { emoji: "+1", count: 1, mine: false }]);
    expect((await a.req("DELETE", `messages/${m.id}/reactions/${thumbs}`)).json()).toEqual([
      { emoji: "👍", count: 1, mine: false },
      { emoji: "+1", count: 1, mine: false },
    ]);
    const outsider = await person(app);
    expect((await outsider.req("PUT", `messages/${m.id}/reactions/${thumbs}`)).statusCode).toBe(404);
  });

  it("unread counts: others' messages after my marker; POST /read moves it forward only", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const m1 = await post(a, roomId, "one");
    await post(a, roomId, "two");
    const m3 = await post(a, roomId, "three");
    await post(b, roomId, "my own doesn't count");
    const unread = async () => (await b.req("GET", "rooms")).json().find((r: { id: string }) => r.id === roomId);
    expect((await unread()).unread).toBe(3);
    expect((await b.req("GET", `rooms/${roomId}`)).json().unread).toBe(3);

    expect((await b.req("POST", `rooms/${roomId}/read`, { messageId: m3.id })).statusCode).toBe(204);
    expect(await unread()).toMatchObject({ unread: 0, lastReadMessageId: m3.id });
    // stale tab: ignored, and still a 204 (this compare 500'd once a marker existed; found by the browser smoke)
    expect((await b.req("POST", `rooms/${roomId}/read`, { messageId: m1.id })).statusCode).toBe(204);
    expect(await unread()).toMatchObject({ unread: 0, lastReadMessageId: m3.id });

    const m5 = await post(a, roomId, "five");
    expect((await unread()).unread).toBe(1);
    await a.req("DELETE", `messages/${m5.id}`);
    expect((await unread()).unread).toBe(0);

    // moving forward from an existing marker
    const m6 = await post(a, roomId, "six");
    expect((await unread()).unread).toBe(1);
    expect((await b.req("POST", `rooms/${roomId}/read`, { messageId: m6.id })).statusCode).toBe(204);
    expect(await unread()).toMatchObject({ unread: 0, lastReadMessageId: m6.id });

    const other = await roomWith(a);
    const foreign = await post(a, other, "elsewhere");
    expect((await b.req("POST", `rooms/${roomId}/read`, { messageId: foreign.id })).statusCode).toBe(400);
  });

  it("@mention creates one notification row for the mentioned person, none for the author", async () => {
    const a = await person(app, "Jason Writer");
    const b = await person(app, "Ren");
    const c = await person(app, "Renee");
    const roomId = await roomWith(a, [b, c]);
    const m = await post(a, roomId, "hey @ren, and @Ren again, and me @Jason Writer; mail me@Renee.com");
    const rows = await db.select().from(notifications).where(eq(notifications.kind, "mention"));
    const forMsg = rows.filter((r) => (r.payload as { messageId: string }).messageId === m.id);
    expect(forMsg.map((r) => r.userId)).toEqual([b.id]);
    expect(forMsg[0].payload).toMatchObject({ roomId, messageId: m.id, by: { id: a.id, name: "Jason Writer" } });

    const m2 = await post(b, roomId, "@Renee @Jason Writer look");
    const rows2 = (await db.select().from(notifications)).filter((r) => (r.payload as { messageId: string }).messageId === m2.id);
    expect(rows2.map((r) => r.userId).sort()).toEqual([a.id, c.id].sort());
  });
});

// ---------------------------------------------------------------- websocket

describe("S3 live (websocket /ws)", () => {
  it("rejects a connection without a session (401) and a cross-origin browser (403)", async () => {
    await expect(connect(null)).rejects.toThrow("HTTP 401");
    const a = await person(app);
    await expect(connect(a, { origin: "https://evil.example" })).rejects.toThrow("HTTP 403");
    const ok = await connect(a, { origin: new URL(wsUrl.replace("ws:", "http:")).origin });
    ok.close();
  });

  it("two clients subscribed, one posts, the other receives message.created within 500 ms", async () => {
    const a = await person(app, "Poster");
    const b = await person(app, "Listener");
    const roomId = await roomWith(a, [b]);
    const ca = await connect(a);
    const cb = await connect(b);
    expect((await subscribed(ca, [roomId])).roomIds).toEqual([roomId]);
    expect((await subscribed(cb, [roomId])).roomIds).toEqual([roomId]);

    const t0 = Date.now();
    const sent = await post(a, roomId, "live hello");
    const ev = await cb.next((m) => m.event === "message.created", 500);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(ev).toMatchObject({ event: "message.created", roomId, data: { id: sent.id, body: "live hello", author: { id: a.id, isAgent: false } } });
    expect(typeof ev.at).toBe("string");
    await ca.next((m) => m.event === "message.created"); // the poster's other tabs hear it too
    ca.close();
    cb.close();
  });

  it("non-member subscribe refused, and they get nothing from that room", async () => {
    const a = await person(app);
    const stranger = await person(app);
    const roomId = await roomWith(a);
    const cs = await connect(stranger);
    const ack = await subscribed(cs, [roomId, "not-a-uuid"]);
    expect(ack.roomIds).toEqual([]);
    expect(ack.refused).toEqual([roomId, "not-a-uuid"]);
    cs.send({ op: "typing", roomId });
    expect((await cs.next((m) => m.op === "error")).error).toMatch(/Subscribe/);
    await post(a, roomId, "secret");
    await new Promise((r) => setTimeout(r, 100));
    expect(cs.received.filter((m) => m.event)).toEqual([]);
    cs.close();
  });

  it("edit and delete events arrive", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const m = await post(a, roomId, "draft");
    const cb = await connect(b);
    await subscribed(cb, [roomId]);
    await a.req("PATCH", `messages/${m.id}`, { body: "final" });
    const edited = await cb.next((x) => x.event === "message.edited", 500);
    expect(edited.data).toMatchObject({ id: m.id, body: "final" });
    expect(typeof edited.data.editedAt).toBe("string");
    expect(edited.data.reactions).toBeUndefined(); // so the client keeps its own reaction state

    await a.req("DELETE", `messages/${m.id}`);
    const deleted = await cb.next((x) => x.event === "message.deleted", 500);
    expect(deleted.data).toMatchObject({ id: m.id, body: "", deleted: true });
    cb.close();
  });

  it("reaction events carry per-viewer `mine`", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const m = await post(a, roomId, "emoji please");
    const ca = await connect(a);
    const cb = await connect(b);
    await subscribed(ca, [roomId]);
    await subscribed(cb, [roomId]);
    await b.req("PUT", `messages/${m.id}/reactions/${encodeURIComponent("🎉")}`);
    const forA = await ca.next((x) => x.event === "reaction.added", 500);
    const forB = await cb.next((x) => x.event === "reaction.added", 500);
    expect(forA.data).toMatchObject({ messageId: m.id, emoji: "🎉", actor: { id: b.id }, reactions: [{ emoji: "🎉", count: 1, mine: false }] });
    expect(forB.data.reactions).toEqual([{ emoji: "🎉", count: 1, mine: true }]);
    expect(forA.data.tallies).toBeUndefined();
    await b.req("DELETE", `messages/${m.id}/reactions/${encodeURIComponent("🎉")}`);
    expect((await ca.next((x) => x.event === "reaction.removed", 500)).data.reactions).toEqual([]);
    ca.close();
    cb.close();
  });

  it("typing is relayed to others (not the typist), throttled to 1 per 3 s per member per room", async () => {
    const a = await person(app, "Typist");
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const ca = await connect(a);
    const cb = await connect(b);
    await subscribed(ca, [roomId]);
    await subscribed(cb, [roomId]);
    for (let i = 0; i < 5; i++) ca.send({ op: "typing", roomId });
    const ev = await cb.next((m) => m.event === "typing", 500);
    expect(ev.data).toEqual({ roomId, actor: { type: "user", id: a.id, name: "Typist", isAgent: false } });
    await new Promise((r) => setTimeout(r, 200));
    expect(cb.received.filter((m) => m.event === "typing")).toHaveLength(1);
    expect(ca.received.filter((m) => m.event === "typing")).toHaveLength(0);
    ca.close();
    cb.close();
  });

  it("member.joined reaches the room; leaving drops the leaver's subscription", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a);
    const ca = await connect(a);
    await subscribed(ca, [roomId]);
    const { code } = (await a.req("POST", `rooms/${roomId}/invites`, {})).json();
    await b.req("POST", `invites/${code}/accept`);
    const joined = await ca.next((m) => m.event === "member.joined", 500);
    expect(joined.data).toMatchObject({ type: "user", id: b.id, role: "member", isAgent: false });

    const cb = await connect(b);
    await subscribed(cb, [roomId]);
    await b.req("DELETE", `rooms/${roomId}/members/me`);
    await cb.next((m) => m.event === "member.left", 500); // the leaver sees their own leave...
    await ca.next((m) => m.event === "member.left", 500);
    await post(a, roomId, "after you left");
    await ca.next((m) => m.event === "message.created", 500);
    expect(cb.received.filter((m) => m.event === "message.created")).toEqual([]); // ...and nothing after
    ca.close();
    cb.close();
  });
});
