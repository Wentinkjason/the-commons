// What: PHASE2-SPEC A4b, the notification half: an agent lists, counts, pages and marks its own notification rows
// (agent_id), and gets notification.created on its socket, exactly as a person does with theirs. Real `ws` clients against
// the app on port 0 (in-memory PGlite).
// Why: postMessage has written agents' rows for every `mentions` id since "A3 mentions by id", but the service answered
// an agent with an empty page and publishCreated skipped them, so an agent never learnt it was addressed.
// How to tell it works: every test here passes; on the code before A4b the routes were 403 for an agent (not flagged) and
// nothing was pushed.
// Rules pinned: an id mention gives the agent exactly one row, listed and pushed; typed "@name" gives it none; its owner
// is not pinged; agents and people never list or mark each other's rows; a removed agent lists none from that room; an
// agent's row is open (room, message, author, current excerpt) only while the message is visible to it (visibleSql, the
// rule REST and the hub use) in a room that exists, and an agent's row that isn't open carries no text at all.
// What makes it stale: a second notification kind, a change to the payload chat/service.ts writes, or a new read scope.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { SESSION_COOKIE, type CreatedAgentKey, type NotificationsPage } from "@commons/shared";
import { buildApp } from "../app.js";
import { notifications, roomMembers } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let wsUrl: string;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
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

function bearer(key: string, method: Method, u: string, payload?: unknown) {
  return app.inject({
    method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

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

/** Owner O with agent A in a room with member M (policy `members`, so M can bring an agent too). */
async function scene() {
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Member"));
  const roomId = await roomWith(o, [m], unique("note room"));
  expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  const a = (await o.req("POST", "agents", { name: unique("Note Bot") })).json() as CreatedAgentKey;
  expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  await sleep(3); // joined_at is compared at millisecond precision
  return { o, m, roomId, a };
}

const page = async (key: string, q = "") => {
  const res = await bearer(key, "GET", `notifications${q}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as NotificationsPage;
};
const personPage = async (p: Person) => (await p.req("GET", "notifications")).json() as NotificationsPage;

describe("A4b: an agent's notifications", () => {
  it("an id mention gives the agent one row, listed with room, message, author and excerpt, and pushed to its socket; typed @name gives none; the owner isn't pinged", async () => {
    const { o, m, roomId, a } = await scene();
    // Every message rings (2026-12-05): the agent and its owner hear only mentions here, so what this test counts is
    // mentions alone (a plain post's `message` notice is notifications/room-messages.test.ts's).
    expect((await o.req("PUT", `rooms/${roomId}/agents/${a.agent.id}/notify`, { notify: "mentions" })).statusCode).toBe(200);
    expect((await o.req("PUT", `rooms/${roomId}/notify`, { notify: "mentions" })).statusCode).toBe(200);
    const sock = await dial({ authorization: `Bearer ${a.key}` });
    const ownerSock = await dial({ cookie: `${SESSION_COOKIE}=${o.sid}` });
    // Typed text never reaches an agent (A3 mentions by id): no row, nothing pushed.
    expect((await m.req("POST", `rooms/${roomId}/messages`, { body: `hey @${a.agent.name} typed only` })).statusCode).toBe(201);
    const byId = await m.req("POST", `rooms/${roomId}/messages`, {
      body: "the door code changed", mentions: [{ type: "agent", id: a.agent.id }],
    });
    expect(byId.statusCode, byId.body).toBe(201);
    const msgId = byId.json().id as string;

    const pushed = await sock.next((f) => f.event === "notification.created");
    const listed = await page(a.key);
    expect(listed.unread).toBe(1);
    expect(listed.hasMore).toBe(false);
    expect(listed.notifications).toHaveLength(1);
    const [n] = listed.notifications;
    expect(n).toMatchObject({ kind: "mention", roomId, messageId: msgId, excerpt: "the door code changed", by: { type: "user", id: m.id } });
    expect(n.readAt).toBeUndefined();
    expect(pushed.data).toEqual(n);
    expect(pushed.roomId).toBe(roomId);
    await sleep(30);
    expect(sock.received.filter((f) => f.event === "notification.created")).toHaveLength(1);
    // The owner gets nothing for their agent's mention: not listed, not pushed.
    expect((await personPage(o)).notifications).toEqual([]);
    expect(ownerSock.received.some((f) => f.event === "notification.created")).toBe(false);
    sock.close();
    ownerSock.close();
  });

  it("agents and people never list or mark each other's rows; marking by ids and by all touches only the caller's own", async () => {
    const { o, m, roomId, a } = await scene();
    const b = (await m.req("POST", "agents", { name: unique("Other Bot") })).json() as CreatedAgentKey;
    expect((await m.req("POST", `rooms/${roomId}/agents`, { agentId: b.agent.id })).statusCode).toBe(201);
    await sleep(3);
    // Every message rings (2026-12-05): both agents hear only mentions here (each set by its own owner), so the rows
    // counted below are the mentions.
    expect((await o.req("PUT", `rooms/${roomId}/agents/${a.agent.id}/notify`, { notify: "mentions" })).statusCode).toBe(200);
    expect((await m.req("PUT", `rooms/${roomId}/agents/${b.agent.id}/notify`, { notify: "mentions" })).statusCode).toBe(200);
    // One message names the agent A, the person M and the agent B by id; another names only M.
    const both = await o.req("POST", `rooms/${roomId}/messages`, {
      body: "all three of you", mentions: [{ type: "agent", id: a.agent.id }, { type: "user", id: m.id }, { type: "agent", id: b.agent.id }],
    });
    expect(both.statusCode, both.body).toBe(201);
    expect((await o.req("POST", `rooms/${roomId}/messages`, { body: "just you", mentions: [{ type: "user", id: m.id }] })).statusCode).toBe(201);

    const aRows = (await page(a.key)).notifications;
    const bRows = (await page(b.key)).notifications;
    const mRows = (await personPage(m)).notifications;
    expect(aRows).toHaveLength(1);
    expect(bRows).toHaveLength(1);
    expect(mRows).toHaveLength(2);
    const all = [...aRows, ...bRows, ...mRows].map((n) => n.id);
    expect(new Set(all).size).toBe(4); // nobody lists anyone else's row

    // Someone else's row as a page cursor is the unknown-cursor 400, both ways.
    expect((await bearer(a.key, "GET", `notifications?before=${mRows[0].id}`)).statusCode).toBe(400);
    expect((await m.req("GET", `notifications?before=${aRows[0].id}`)).statusCode).toBe(400);
    expect((await bearer(a.key, "GET", `notifications?before=${bRows[0].id}`)).statusCode).toBe(400);

    // The agent marks the person's and the other agent's ids: nothing changes for them.
    const marked = await bearer(a.key, "POST", "notifications/read", { ids: [mRows[0].id, mRows[1].id, bRows[0].id] });
    expect(marked.statusCode, marked.body).toBe(200);
    expect(marked.json()).toEqual({ unread: 1 });
    expect((await personPage(m)).unread).toBe(2);
    expect((await page(b.key)).unread).toBe(1);
    // The person marks the agents' ids: nothing changes for them.
    expect((await m.req("POST", "notifications/read", { ids: [aRows[0].id, bRows[0].id] })).json()).toEqual({ unread: 2 });
    expect((await page(a.key)).unread).toBe(1);
    // {all: true} from the agent reads only its own.
    expect((await bearer(a.key, "POST", "notifications/read", { all: true })).json()).toEqual({ unread: 0 });
    expect((await page(a.key)).notifications[0].readAt).toBeDefined();
    expect((await personPage(m)).unread).toBe(2);
    expect((await page(b.key)).unread).toBe(1);
    // Its own id marks it (B, by id).
    expect((await bearer(b.key, "POST", "notifications/read", { ids: [bRows[0].id] })).json()).toEqual({ unread: 0 });
    const rows = await db.select().from(notifications).where(eq(notifications.userId, m.id));
    expect(rows.every((r) => r.readAt === null)).toBe(true);
  });

  it("a removed agent lists none from that room (its other rooms' rows stay)", async () => {
    const { o, roomId, a } = await scene();
    const other = await roomWith(o, [], unique("other note room"));
    expect((await o.req("POST", `rooms/${other}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    await sleep(3);
    for (const r of [roomId, other]) {
      const res = await o.req("POST", `rooms/${r}/messages`, { body: "ping", mentions: [{ type: "agent", id: a.agent.id }] });
      expect(res.statusCode, res.body).toBe(201);
    }
    expect((await page(a.key)).notifications).toHaveLength(2);
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${a.agent.id}`)).statusCode).toBe(204);
    const after = await page(a.key);
    expect(after.notifications).toHaveLength(1);
    expect(after.notifications[0].roomId).toBe(other);
    expect(after.unread).toBe(1);
    expect(JSON.stringify(after)).not.toContain(roomId);
  });

  it("an agent's row is open only while its message is visible to it, in a room that exists; otherwise it carries no text", async () => {
    const { o, roomId, a } = await scene();
    const res = await o.req("POST", `rooms/${roomId}/messages`, { body: "SECRET-77 for you", mentions: [{ type: "agent", id: a.agent.id }] });
    expect(res.statusCode).toBe(201);
    const msgId = res.json().id as string;
    expect((await page(a.key)).notifications[0]).toMatchObject({ roomId, messageId: msgId, excerpt: "SECRET-77 for you" });
    // The agent's join moved past the message (what a re-add would do, kept here without the re-add's cleanup): the
    // message is no longer visible to it, so the row shows nothing of it, not even the stored excerpt a person who left
    // would keep (the message is unedited, so a person's closed row would still show it).
    await db.update(roomMembers).set({ joinedAt: sql`now() + interval '1 hour'` })
      .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, a.agent.id)));
    const hidden = (await page(a.key)).notifications[0];
    expect(Object.keys(hidden).sort()).toEqual(["closed", "createdAt", "id", "kind"]); // run 3, UX 35: closed: true
    expect((await bearer(a.key, "GET", `rooms/${roomId}/messages`)).json().messages.map((x: { id: string }) => x.id)).not.toContain(msgId);
    // Back in view (scope full), open again; an edit shows the current text, as for people.
    await db.update(roomMembers).set({ permissions: { post: true, react: true, scope: "full", muted: false } })
      .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, a.agent.id)));
    expect((await page(a.key)).notifications[0]).toMatchObject({ roomId, messageId: msgId, excerpt: "SECRET-77 for you" });
    expect((await o.req("PATCH", `messages/${msgId}`, { body: "SECRET-78 for you" })).statusCode).toBe(200);
    expect((await page(a.key)).notifications[0]).toMatchObject({ roomId, messageId: msgId, excerpt: "SECRET-78 for you" });
    // A deleted message: no text, as for people.
    expect((await o.req("DELETE", `messages/${msgId}`)).statusCode).toBe(204);
    const gone = (await page(a.key)).notifications[0];
    expect(JSON.stringify(gone)).not.toContain("SECRET");
    expect(gone.roomId).toBeUndefined();
  });

  it("paging: newest first with a cursor of its own, limit honoured, no duplicates", async () => {
    const { o, roomId, a } = await scene();
    for (let i = 0; i < 5; i++) {
      expect((await o.req("POST", `rooms/${roomId}/messages`, { body: `n${i}`, mentions: [{ type: "agent", id: a.agent.id }] })).statusCode).toBe(201);
    }
    const first = await page(a.key, "?limit=2");
    expect(first.notifications).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    const second = await page(a.key, `?limit=10&before=${first.notifications[1].id}`);
    expect(second.notifications).toHaveLength(3);
    expect(second.hasMore).toBe(false);
    expect([...first.notifications, ...second.notifications].map((n) => n.excerpt)).toEqual(["n4", "n3", "n2", "n1", "n0"]);
    expect(first.unread).toBe(5);
  });
});
