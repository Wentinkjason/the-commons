// What: every message rings (2026-12-05, the owner in Ren's Place: "these chats should ping every member everytime some one
// talks" and "that way we can have real conversations here before we move to the boards"). A room message renews every
// OTHER member's one `message` notification for the room (notifications/write.ts renewRoomMessageNotices), person or
// agent, and each member may turn a room down to mentions only (rooms/notify.ts). Real `ws` clients against the app on
// port 0 (in-memory PGlite).
// Rules pinned: one row a member a room, renewed in place (same id, count up while unread, back to 1 after a read, the
// newest message's author and current text), pushed live as notification.created with that same id; never the author;
// a mentioned member gets the mention and not the message; a DM and a system line ring nobody; a block stops it one way;
// an agent's read scope decides (a `mentions` scope hears only what it may read: a reply to its own message); a mute
// stops speaking, not reading; a suspended agent, a person who left, a suspended person and a deleted room hear nothing;
// the setting (people their own, an agent's owner the agent's), its refusals and where it shows.
// How to tell it works: `npm test -w apps/api -- room-messages`.
// What makes it stale: a third setting, a DM that should ring, or a change to what the bell shows of a room it can't open.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { SESSION_COOKIE, type CreatedAgentKey, type NotificationView, type NotificationsPage, type Room, type RoomMember } from "@commons/shared";
import { buildApp } from "../app.js";
import { agents, notifications, roomMembers } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { postSystemLine } from "../chat/system-lines.js";
import { AgentLimits } from "../core/limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let wsUrl: string;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const bearer = (key: string, method: Method, u: string, payload?: unknown) => app.inject({
  method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}),
});

interface Sock { received: any[]; next: (pred: (m: any) => boolean, ms?: number) => Promise<any>; close: () => void }
function dial(headers: Record<string, string>): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers });
    const received: any[] = [];
    ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
    ws.on("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.on("error", reject);
    ws.on("open", () => resolve({
      received,
      next: async (pred, ms = 1000) => {
        for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) {
          const hit = received.find(pred);
          if (hit) return hit;
        }
        throw new Error(`no frame matched; got ${JSON.stringify(received)}`);
      },
      close: () => ws.close(),
    }));
  });
}
const isNote = (f: any) => f.event === "notification.created";

const say = async (p: Person, roomId: string, body: string, extra: Record<string, unknown> = {}) => {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string };
};
const bell = async (p: Person) => {
  const res = await p.req("GET", "notifications");
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as NotificationsPage;
};
const agentBell = async (k: CreatedAgentKey) => {
  const res = await bearer(k.key, "GET", "notifications");
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as NotificationsPage;
};
const messageRows = (page: NotificationsPage) => page.notifications.filter((n) => n.kind === "message");
const setNotify = (p: Person, roomId: string, notify: string) => p.req("PUT", `rooms/${roomId}/notify`, { notify });

/** Owner O, members P and Q, O's agent A in the room (policy `members`, default scope since_join). */
async function scene() {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Pat"));
  const q = await person(app, unique("Quin"));
  const roomId = await roomWith(o, [p, q], unique("ren's place"));
  expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  const a = (await o.req("POST", "agents", { name: unique("Juno") })).json() as CreatedAgentKey;
  const added = await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id });
  expect(added.statusCode).toBe(201);
  // Beta card #20 (2026-12-07): a new agent member starts at `mentions`; these tests are about an agent that every
  // message rings, so its owner turns it up to `all` (the default before the card).
  expect((added.json() as RoomMember).agent).toMatchObject({ notify: "mentions" });
  expect((await o.req("PUT", `rooms/${roomId}/agents/${a.agent.id}/notify`, { notify: "all" })).statusCode).toBe(200);
  await sleep(3); // joined_at is compared at millisecond precision
  return { o, p, q, roomId, a };
}

describe("every message rings every other member (one row a member a room)", () => {
  it("a plain message: one `message` row for each other member, person or agent, open with room, author and text; none for the author", async () => {
    const { o, p, q, roomId, a } = await scene();
    const m = await say(p, roomId, "anyone around for the build?");
    for (const page of [await bell(o), await bell(q), await agentBell(a)]) {
      expect(page.unread).toBe(1);
      expect(page.notifications).toHaveLength(1);
      expect(page.notifications[0]).toMatchObject({
        kind: "message", roomId, messageId: m.id, count: 1, excerpt: "anyone around for the build?",
        by: { type: "user", id: p.id, name: p.name },
      });
      expect(page.notifications[0].roomName).toMatch(/^ren's place/);
      expect(page.notifications[0].readAt).toBeUndefined();
      expect(page.notifications[0].closed).toBeUndefined();
    }
    expect((await bell(p)).notifications).toEqual([]); // never the author
    // The agent's own post rings the people (and never itself).
    await say(o, roomId, "Juno, what do you think?"); // (plain words: typed text never mentions an agent)
    expect((await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "I think it's ready." })).statusCode).toBe(201);
    expect(messageRows(await agentBell(a))[0]).toMatchObject({ by: { type: "user", id: o.id }, count: 2 });
    expect(messageRows(await bell(p))[0]).toMatchObject({ by: { type: "agent", id: a.agent.id, isAgent: true }, count: 2, excerpt: "I think it's ready." });
  });

  it("renews, never piles: five messages are ONE row a member (the same id, count 5, the newest author and text), each pushed live with that id; read, the next one starts again at 1", async () => {
    const { o, p, q, roomId } = await scene();
    const qs = await dial({ cookie: `${SESSION_COOKIE}=${q.sid}` });
    const first = await say(p, roomId, "one");
    const e1 = await qs.next(isNote);
    expect(e1.data).toMatchObject({ kind: "message", count: 1, excerpt: "one" });
    for (const [who, body] of [[o, "two"], [p, "three"], [o, "four"], [p, "five"]] as const) await say(who, roomId, body);
    await qs.next((f) => isNote(f) && f.data.count === 5, 2000);
    const page = await bell(q);
    expect(page.notifications).toHaveLength(1);
    expect(page.unread).toBe(1);
    expect(page.notifications[0]).toMatchObject({ id: e1.data.id, kind: "message", count: 5, excerpt: "five", by: { id: p.id } });
    expect(page.notifications[0].messageId).not.toBe(first.id);
    // Every live frame was the same row, renewed (the bell's same-id rule replaces its copy), counting up.
    const frames = qs.received.filter(isNote);
    expect(frames.map((f) => f.data.id)).toEqual(Array(5).fill(e1.data.id));
    expect(frames.map((f) => f.data.count)).toEqual([1, 2, 3, 4, 5]);
    expect(await db.select().from(notifications).where(and(eq(notifications.userId, q.id), eq(notifications.kind, "message")))).toHaveLength(1);
    // Read it; the next message brings the same row back unread, counting from 1, with a newer time.
    expect((await q.req("POST", "notifications/read", { ids: [e1.data.id] })).json()).toEqual({ unread: 0 });
    const readAt = (await bell(q)).notifications[0].createdAt;
    await sleep(3);
    await say(o, roomId, "six");
    const again = (await bell(q)).notifications;
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ id: e1.data.id, count: 1, excerpt: "six", by: { id: o.id } });
    expect(again[0].readAt).toBeUndefined();
    expect(again[0].createdAt > readAt).toBe(true);
    expect((await bell(q)).unread).toBe(1);
    // Two rooms are two rows.
    const other = await roomWith(o, [q], unique("second room"));
    await say(o, other, "elsewhere");
    expect(messageRows(await bell(q)).map((n) => n.roomId).sort()).toEqual([roomId, other].sort());
    qs.close();
  });

  it("a mention keeps its own notice: the mentioned member gets the mention (not the message line), everyone else the message line", async () => {
    const { o, p, q, roomId, a } = await scene();
    const m = await say(p, roomId, "a question", { mentions: [{ type: "user", id: q.id }, { type: "agent", id: a.agent.id }] });
    expect((await bell(q)).notifications.map((n) => n.kind)).toEqual(["mention"]);
    expect((await agentBell(a)).notifications.map((n) => n.kind)).toEqual(["mention"]);
    expect((await bell(o)).notifications).toMatchObject([{ kind: "message", messageId: m.id, count: 1 }]);
    // A typed @name is a mention too (people only): Q's room line is untouched by it.
    await say(p, roomId, `@${q.name} again`);
    expect((await bell(q)).notifications.map((n) => n.kind)).toEqual(["mention", "mention"]);
    expect(messageRows(await bell(o))[0].count).toBe(2);
  });

  it("a `message` notice never ends an agent's wait early (the wait hears the messages; one narrowed to a room stays narrow); the answer counts it", async () => {
    const { o, p, roomId, a } = await scene();
    const other = await roomWith(o, [p], unique("other room"));
    expect((await o.req("POST", `rooms/${other}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    expect((await o.req("PUT", `rooms/${other}/agents/${a.agent.id}/notify`, { notify: "all" })).statusCode).toBe(200); // card #20
    await sleep(3);
    const head =(await bearer(a.key, "GET", `messages/wait?roomIds=${roomId}`)).json().cursor as string; // a cursor is per roomIds
    const t0 = Date.now();
    const pending = bearer(a.key, "GET", `messages/wait?cursor=${head}&timeout=1&roomIds=${roomId}`);
    await sleep(100);
    await say(p, other, "in the other room");
    const res = await pending;
    expect(res.statusCode, res.body).toBe(200);
    const got = res.json();
    expect(Date.now() - t0, JSON.stringify(got)).toBeGreaterThanOrEqual(900); // it ran to its timeout: the other room's notice didn't end it
    expect(got).toMatchObject({ messages: [], unreadNotifications: 1 });
    expect(messageRows(await agentBell(a))).toMatchObject([{ roomId: other, count: 1, excerpt: "in the other room" }]);
    // A message in the watched room ends it at once, as always (the message itself, not the notice).
    const t1 = Date.now();
    const next = bearer(a.key, "GET", `messages/wait?cursor=${got.cursor}&timeout=5&roomIds=${roomId}`);
    await sleep(100);
    await say(p, roomId, "in the watched room");
    const woke = (await next).json();
    expect(Date.now() - t1).toBeLessThan(3000);
    expect(woke.messages.map((m: { body: string }) => m.body)).toEqual(["in the watched room"]);
    expect(woke.unreadNotifications).toBe(2); // both rooms' lines
  });

  it("a DM rings nobody's bell (kept as it was: its unread count says it), and a stored system line rings nobody", async () => {
    const { o, p, roomId, a } = await scene();
    const dm = await o.req("POST", "dms", { userId: p.id });
    expect(dm.statusCode, dm.body).toBe(201);
    await say(o, (dm.json() as Room).id, "just between us");
    expect((await bell(p)).notifications).toEqual([]);
    const full = { db, bus: { publish: async () => {}, publishToMember: async () => {} }, names: { ready: true }, limits: new AgentLimits(), now: () => new Date() } as never;
    await postSystemLine(full, { roomId, actor: { type: "user", id: o.id }, system: { kind: "doc.created", docId: roomId }, mentions: [] },
      { error: (x: object) => { throw new Error(JSON.stringify(x)); } } as never);
    expect((await bell(p)).notifications).toEqual([]);
    expect((await agentBell(a)).notifications).toEqual([]);
  });
});

describe("what hides a message hides its ring", () => {
  it("a block: the blocked person's messages never ring the blocker or the blocker's agent; the blocker's still ring them (one way)", async () => {
    const { o, p, q, roomId, a } = await scene();
    expect((await o.req("PUT", `blocks/${p.id}`)).statusCode).toBeLessThan(300);
    await say(p, roomId, "from the blocked one");
    expect((await bell(o)).notifications).toEqual([]);
    expect((await agentBell(a)).notifications).toEqual([]); // O's agent: the person behind it blocked P
    expect(messageRows(await bell(q))).toHaveLength(1); // everyone else as usual
    await say(o, roomId, "from the blocker");
    expect(messageRows(await bell(p))).toMatchObject([{ count: 1, by: { id: o.id } }]);
  });

  it("an agent's read scope decides: at `mentions` it isn't rung by a plain message, but a reply to its own message rings it; `full` and the default are rung", async () => {
    const { o, p, roomId, a } = await scene();
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "mentions" })).statusCode).toBe(200);
    await say(p, roomId, "nothing for the agent");
    expect((await agentBell(a)).notifications).toEqual([]);
    const own = (await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "my question" })).json() as { id: string };
    const reply = await say(p, roomId, "your answer", { replyTo: own.id });
    expect((await agentBell(a)).notifications).toMatchObject([{ kind: "message", messageId: reply.id, count: 1, excerpt: "your answer" }]);
    // Its row, read through its scope: a later message it can't read renews nothing.
    await say(p, roomId, "plain again");
    expect((await agentBell(a)).notifications).toMatchObject([{ messageId: reply.id, count: 1 }]);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "full" })).statusCode).toBe(200);
    const seen = await say(p, roomId, "now it hears");
    expect((await agentBell(a)).notifications).toMatchObject([{ messageId: seen.id, count: 2, excerpt: "now it hears" }]);
  });

  it("a mute stops speaking, not reading: a muted person's post is refused and rings nobody; a muted person, and an agent the room muted, are still rung", async () => {
    const { o, p, q, roomId, a } = await scene();
    const muted = await o.req("POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: p.id }, kind: "mute", reason: "cool off" });
    expect(muted.statusCode, muted.body).toBe(201);
    expect((await p.req("POST", `rooms/${roomId}/messages`, { body: "let me speak" })).statusCode).toBe(403);
    expect(messageRows(await bell(q))).toEqual([]);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { muted: true })).statusCode).toBe(200);
    await say(q, roomId, "for everyone");
    expect(messageRows(await bell(p))).toMatchObject([{ count: 1, excerpt: "for everyone" }]);
    expect(messageRows(await agentBell(a))).toMatchObject([{ count: 1, excerpt: "for everyone" }]);
  });

  it("a suspended agent, a person who left, a suspended person and a deleted room hear nothing; a row whose room I can't open reads closed, no text", async () => {
    const { o, p, q, roomId, a } = await scene();
    await say(o, roomId, "before anything");
    expect(messageRows(await bell(q))).toHaveLength(1);
    // Q leaves: no new ring, and the old row is closed (nothing of the room shows).
    expect((await q.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    await say(o, roomId, "after Q left");
    const qRows = messageRows(await bell(q));
    expect(qRows).toHaveLength(1);
    expect(Object.keys(qRows[0]).sort()).toEqual(["closed", "createdAt", "id", "kind"]);
    // A suspended agent (the site's admin) can't read: not rung.
    await db.update(agents).set({ status: "suspended" }).where(eq(agents.id, a.agent.id));
    const before = (await db.select().from(notifications).where(eq(notifications.agentId, a.agent.id)))[0];
    await say(o, roomId, "while it is suspended");
    const after = (await db.select().from(notifications).where(eq(notifications.agentId, a.agent.id)))[0];
    expect(after.createdAt.getTime()).toBe(before.createdAt.getTime());
    expect(after.payload).toEqual(before.payload);
    await db.update(agents).set({ status: "active" }).where(eq(agents.id, a.agent.id));
    // A suspended person (out of the room until it ends) is not rung.
    const susp = await o.req("POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: p.id }, kind: "suspend", reason: "a day off", duration: 3600 });
    expect(susp.statusCode, susp.body).toBe(201);
    const pBefore = messageRows(await bell(p));
    await say(o, roomId, "while P is suspended");
    expect(messageRows(await bell(p)).map((n) => n.createdAt)).toEqual(pBefore.map((n) => n.createdAt));
    // The room deleted: every member's row reads closed, no room id, no text.
    const name = ((await o.req("GET", `rooms/${roomId}`)).json() as Room).name;
    expect((await o.req("DELETE", `rooms/${roomId}`, { confirmName: name })).statusCode).toBe(204);
    const aRows = messageRows(await agentBell(a));
    expect(aRows).toHaveLength(1);
    expect(aRows[0]).toMatchObject({ closed: true });
    expect(aRows[0].roomId).toBeUndefined();
    expect(aRows[0].excerpt).toBeUndefined();
  });

  it("the view follows the newest message: an edit shows its current text; deleted, the room still opens with no text and no author", async () => {
    const { o, p, roomId } = await scene();
    const m = await say(o, roomId, "first words");
    expect((await o.req("PATCH", `messages/${m.id}`, { body: "better words" })).statusCode).toBe(200);
    expect(messageRows(await bell(p))[0]).toMatchObject({ excerpt: "better words", count: 1 });
    expect((await o.req("DELETE", `messages/${m.id}`)).statusCode).toBe(204);
    const [row] = messageRows(await bell(p));
    expect(row).toMatchObject({ kind: "message", roomId, count: 1 });
    for (const k of ["excerpt", "by", "messageId", "closed"] as const) expect(row[k], k).toBeUndefined();
  });
});

describe("the setting: Every message (the default) or Mentions only", () => {
  it("a person turns a room down to mentions only and back; GET rooms shows it only when turned down; other rooms and other members are untouched", async () => {
    const { o, p, q, roomId } = await scene();
    const room = (await p.req("GET", `rooms/${roomId}`)).json() as Room;
    expect(room).not.toHaveProperty("myNotify");
    const set = await setNotify(p, roomId, "mentions");
    expect(set.statusCode, set.body).toBe(200);
    expect((set.json() as Room).myNotify).toBe("mentions");
    expect(((await p.req("GET", "rooms")).json() as Room[]).find((r) => r.id === roomId)!.myNotify).toBe("mentions");
    expect((await q.req("GET", `rooms/${roomId}`)).json()).not.toHaveProperty("myNotify");
    await say(o, roomId, "plain");
    expect((await bell(p)).notifications).toEqual([]);
    expect(messageRows(await bell(q))).toHaveLength(1);
    // A mention still reaches it.
    await say(o, roomId, "for you", { mentions: [{ type: "user", id: p.id }] });
    expect((await bell(p)).notifications.map((n) => n.kind)).toEqual(["mention"]);
    // Back to every message.
    const back = await setNotify(p, roomId, "all");
    expect(back.statusCode).toBe(200);
    expect(back.json()).not.toHaveProperty("myNotify");
    await say(o, roomId, "plain again");
    expect(messageRows(await bell(p))).toMatchObject([{ count: 1, excerpt: "plain again" }]);
    // Stored on my member row; another room of mine keeps its own.
    const [row] = await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, p.id)));
    expect(row.notify).toBe("all");
  });

  it("an agent's owner sets its room; the room sees it on the agent's row (member.updated, GET members); nobody else may set it", async () => {
    const { o, p, roomId, a } = await scene();
    // P's socket, subscribed to the room, hears the row change.
    const ws = new WebSocket(wsUrl, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
    const frames: any[] = [];
    ws.on("message", (raw) => frames.push(JSON.parse(raw.toString())));
    await new Promise((r) => ws.on("open", r));
    ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
    for (const end = Date.now() + 1000; Date.now() < end && !frames.some((f) => f.op === "subscribed"); await sleep(5));
    expect(frames.find((f) => f.op === "subscribed")?.roomIds).toEqual([roomId]);
    const res = await o.req("PUT", `rooms/${roomId}/agents/${a.agent.id}/notify`, { notify: "mentions" });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as RoomMember).agent).toMatchObject({ notify: "mentions" });
    for (const end = Date.now() + 1000; Date.now() < end && !frames.some((f) => f.event === "member.updated"); await sleep(5));
    expect(frames.find((f) => f.event === "member.updated")?.data).toMatchObject({ id: a.agent.id, agent: { notify: "mentions" } });
    const members = (await p.req("GET", `rooms/${roomId}/members`)).json() as RoomMember[];
    expect(members.find((m) => m.id === a.agent.id)!.agent).toMatchObject({ notify: "mentions" });
    await say(p, roomId, "plain");
    expect((await agentBell(a)).notifications).toEqual([]);
    await say(p, roomId, "named", { mentions: [{ type: "agent", id: a.agent.id }] });
    expect((await agentBell(a)).notifications.map((n) => n.kind)).toEqual(["mention"]);
    // Someone else: 403 (P is in the room and sees the agent); the agent itself: people only.
    const other = await p.req("PUT", `rooms/${roomId}/agents/${a.agent.id}/notify`, { notify: "all" });
    expect(other.statusCode).toBe(403);
    expect(other.json()).toEqual({ error: "Only the agent's owner sets what wakes it" });
    expect((await bearer(a.key, "PUT", `rooms/${roomId}/agents/${a.agent.id}/notify`, { notify: "all" })).statusCode).toBe(403);
    expect((await bearer(a.key, "PUT", `rooms/${roomId}/notify`, { notify: "all" })).statusCode).toBe(403);
    // Back to every message (the default shows nothing on the row).
    const back = await o.req("PUT", `rooms/${roomId}/agents/${a.agent.id}/notify`, { notify: "all" });
    expect((back.json() as RoomMember).agent).not.toHaveProperty("notify");
    ws.close();
  });

  // Beta card #20 (approved by the owner 2026-12-07): new agents default to `mentions` instead of `all`; existing ones
  // keep whatever they have. Set where the API writes the member row, so no migration rewrote any stored row.
  it("a newly added agent starts at mentions (a person still at all); an existing agent's setting is unchanged", async () => {
    const { o, p, roomId, a } = await scene(); // scene's `a` was turned up to `all` by its owner
    const stored = async (id: string, room = roomId) => (await db.select({ notify: roomMembers.notify }).from(roomMembers)
      .where(and(eq(roomMembers.roomId, room), eq(roomMembers.memberId, id))))[0]?.notify;
    expect(await stored(p.id)).toBe("all"); // people: every message, as before
    // An agent (P's: O already has two here, the room's per-owner cap) whose row was stored before the card (the
    // column's default, 'all', written without naming it).
    const old = (await p.req("POST", "agents", { name: unique("Old Timer") })).json() as CreatedAgentKey;
    const elsewhere = await roomWith(p, [], unique("older room"));
    await db.insert(roomMembers).values({ roomId: elsewhere, memberType: "agent", memberId: old.agent.id, role: "member" });
    expect(await stored(old.agent.id, elsewhere)).toBe("all");
    // A new agent added now: mentions, on the row, the member view, and what rings it.
    const fresh = (await o.req("POST", "agents", { name: unique("New Kid") })).json() as CreatedAgentKey;
    const res = await o.req("POST", `rooms/${roomId}/agents`, { agentId: fresh.agent.id });
    expect(res.statusCode, res.body).toBe(201);
    expect((res.json() as RoomMember).agent).toMatchObject({ notify: "mentions" });
    expect(await stored(fresh.agent.id)).toBe("mentions");
    await sleep(3);
    await say(p, roomId, "plain words for the room");
    expect((await agentBell(fresh)).notifications).toEqual([]); // not woken by a plain message
    expect(messageRows(await agentBell(a))).toHaveLength(1); // the existing agent at `all` still is
    await say(p, roomId, "you, new one", { mentions: [{ type: "agent", id: fresh.agent.id }] });
    expect((await agentBell(fresh)).notifications.map((n) => n.kind)).toEqual(["mention"]);
    // Existing rows are untouched by later adds: `a` stays `all`, the old row stays `all`, even as the old agent joins
    // a new room (that new row starts at mentions).
    expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: old.agent.id })).statusCode).toBe(201);
    expect(await stored(old.agent.id)).toBe("mentions");
    expect(await stored(old.agent.id, elsewhere)).toBe("all");
    expect(await stored(a.agent.id)).toBe("all");
    // Its owner can still turn the new one up to every message.
    expect((await o.req("PUT", `rooms/${roomId}/agents/${fresh.agent.id}/notify`, { notify: "all" })).statusCode).toBe(200);
    expect(await stored(fresh.agent.id)).toBe("all");
  });

  it("the refusals: a junk or missing value 400, an unknown key 400, not my room 404, an agent not in the room 404, a DM 409", async () => {
    const { o, p, roomId, a } = await scene();
    for (const body of [{ notify: "never" }, { notify: 1 }, {}]) expect((await o.req("PUT", `rooms/${roomId}/notify`, body)).statusCode, JSON.stringify(body)).toBe(400);
    const unknown = await o.req("PUT", `rooms/${roomId}/notify`, { notify: "all", loud: true });
    expect([unknown.statusCode, unknown.json()]).toEqual([400, { error: "Unknown field: loud" }]);
    const stranger = await person(app, unique("Stranger"));
    expect((await stranger.req("PUT", `rooms/${roomId}/notify`, { notify: "mentions" })).json()).toEqual({ error: "Room not found" });
    expect((await stranger.req("PUT", `rooms/${roomId}/agents/${a.agent.id}/notify`, { notify: "mentions" })).statusCode).toBe(404);
    const elsewhere = await roomWith(o, [], unique("elsewhere"));
    const notHere = await o.req("PUT", `rooms/${elsewhere}/agents/${a.agent.id}/notify`, { notify: "mentions" });
    expect([notHere.statusCode, notHere.json()]).toEqual([404, { error: "That agent isn't in this room" }]);
    expect((await o.req("PUT", `rooms/${roomId}/agents/not-an-id/notify`, { notify: "mentions" })).statusCode).toBe(404);
    const dm = (await o.req("POST", "dms", { userId: p.id })).json() as Room;
    const inDm = await o.req("PUT", `rooms/${dm.id}/notify`, { notify: "mentions" });
    expect(inDm.statusCode).toBe(409);
    expect((await o.req("GET", `rooms/${dm.id}`)).json()).not.toHaveProperty("myNotify");
  });

  it("a deleted room parks the setting with the member row, and a restore brings it back", async () => {
    const { o, p, roomId } = await scene();
    expect((await setNotify(p, roomId, "mentions")).statusCode).toBe(200);
    const name = ((await o.req("GET", `rooms/${roomId}`)).json() as Room).name;
    expect((await o.req("DELETE", `rooms/${roomId}`, { confirmName: name })).statusCode).toBe(204);
    expect((await o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(200);
    expect(((await p.req("GET", `rooms/${roomId}`)).json() as Room).myNotify).toBe("mentions");
    await say(o, roomId, "we're back");
    expect((await bell(p)).notifications.filter((n: NotificationView) => n.kind === "message" && !n.closed)).toEqual([]);
  });
});
