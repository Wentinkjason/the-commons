// What: two mention edge cases an outside reviewer raised (2026-12-03): "a wait-until-you-are-mentioned hook rots the
// first time a mention is edited in, deleted before delivery... agents drown in false wakes from group mentions parsed as
// personal ones." Each door an agent hears a mention through is checked: GET /notifications (and MCP's
// list_notifications), the wait (GET /messages/wait and MCP's wait_for_messages), and the agent's own socket.
//   Case 1, a mention edited or deleted before the agent reads it, for chat messages and card comments alike:
//     (a) deleted: the unread notice is WITHDRAWN from the unread count (notifications/write.ts: read_at = the delete's
//         time), so it lights no bell and an agent between waits is not woken by it; it stays listed as before
//         (`closed`, no text), like a notice already read. The deleted body reaches no door after the delete (a socket
//         open at the time gets the tombstone only).
//     (b) edited to add a mention: never notifies (PHASE1 S3 "edits don't send new @mention notifications", PHASE3 B6
//         "edit adds no mention"; PATCH takes no `mentions`, 400), typed or by id.
//     (c) edited to remove a mention: an agent's mention is an id, never text, so an edit cannot remove it; the notice
//         stands and shows the CURRENT text (the old wording reaches no door). A person's typed "@name" edited away
//         likewise keeps its notice, showing the current text (PHASE1 S5: "an edit replaces the old text").
//   Case 2, nothing room-wide reaches an agent as personal: typed "@Name" (and Unicode look-alikes, fullwidth "＠",
//     Cyrillic "е", zero-width characters) never notifies or wakes an agent; "@here", "@everyone", "@room" and "@all"
//     are not words the server knows (they notify nobody); a comment tells a follower (B6) with `card.comment`, never
//     `card.mention`, and nobody who is not a follower; a card assigned to someone else tells no other agent.
// Why: an agent that sleeps until it is mentioned must wake for its own mentions only, and once per mention, and a
// deleted mention must not leave a notice behind that wakes it to read nothing.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, sockets on port 0, the wait's timeout on an injected
// timer that only a test fires).
// What makes it stale: a mention kind that can be edited in (then (b) changes), a group-mention word, a notification
// kind pointing at something else that can be deleted (give it a withdraw rule), a second API process.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type {
  BoardView, CardView, CommentView, CreatedAgentKey, MessageView, NotificationsPage, PostedMessage, WaitResult,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { MessageWaits } from "../chat/wait.js";

/** Timers a test fires by hand: the wait's timeout never runs on the real clock here. */
class Timers {
  private pending = new Map<number, () => void>();
  private n = 0;
  set = (fn: () => void) => {
    const id = ++this.n;
    this.pending.set(id, fn);
    return () => { this.pending.delete(id); };
  };
  fireAll() {
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const fn of all) fn();
  }
}

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
const timers = new Timers();
const waits = new MessageWaits({ setTimer: timers.set });
let t = Date.parse("2026-12-03T20:00:00Z");

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus: new InProcessBus(), clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000), waits });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  timers.fireAll();
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000, what = "condition") {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2)) if (cond()) return;
  throw new Error(`timed out waiting for ${what}`);
}
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const bearer = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const done = (res: { statusCode: number; body: string }, status = 200) => expect(res.statusCode, res.body).toBe(status);
async function wait(k: CreatedAgentKey, q: string): Promise<WaitResult> {
  const r = await bearer(k.key, "GET", `messages/wait${q ? `?${q}` : ""}`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as WaitResult;
}
const listAgent = async (k: CreatedAgentKey) => {
  const r = await bearer(k.key, "GET", "notifications");
  done(r);
  return r.json() as NotificationsPage;
};
const listPerson = async (p: Person) => {
  const r = await p.req("GET", "notifications");
  done(r);
  return r.json() as NotificationsPage;
};
const readAll = async (k: CreatedAgentKey) => done(await bearer(k.key, "POST", "notifications/read", { all: true }));

interface Sock { ws: WebSocket; received: any[]; next: (p: (m: any) => boolean, ms?: number) => Promise<any> }
function socket(headers: Record<string, string>): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws, received,
      next: (pred, ms = 3000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: (m: any) => { clearTimeout(tm); res(m); } };
          const tm = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
          waiters.push(w);
        });
      },
    }));
  });
}
async function agentSocket(k: CreatedAgentKey, roomId: string): Promise<Sock> {
  const s = await socket({ authorization: `Bearer ${k.key}` });
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await s.next((m) => m.op === "subscribed" && !m.auto && m.roomIds.includes(roomId));
  return s;
}

/** The wait is still open after a moment: nothing woke it. Then its timer is fired and its answer returned. */
async function staysAsleep(k: CreatedAgentKey, pending: Promise<WaitResult>): Promise<WaitResult> {
  await until(() => waits.open(k.agent.id) === 1, 3000, "the wait to register");
  await sleep(40);
  expect(waits.open(k.agent.id)).toBe(1);
  timers.fireAll();
  return pending;
}

/**
 * Owner O and member P in a room with agents allowed; a board and a card made before the agents joined (so a
 * `mentions`-scoped agent can't see it until a comment names it); agent X (O's, `mentions` scope, named `xName`) and
 * agent Y (P's, `full` scope).
 */
async function world(xName = unique("Ex Bot")) {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [p], unique("edges room"));
  done(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
  const board = (await o.req("POST", `rooms/${roomId}/boards`, { name: "Edges" })).json() as BoardView;
  t += 1000;
  const made = await o.req("POST", `boards/${board.board.id}/cards`, { title: "card title" });
  done(made, 201);
  const card = made.json() as CardView;
  const agentIn = async (owner: Person, name: string, scope: "mentions" | "full") => {
    const res = await owner.req("POST", "agents", { name });
    done(res, 201);
    const k = res.json() as CreatedAgentKey;
    done(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: k.agent.id }), 201);
    // Beta card #20 (2026-12-07): new agent members start at `mentions`; this case hears every message ring (`all`).
    done(await owner.req("PUT", `rooms/${roomId}/agents/${k.agent.id}/notify`, { notify: "all" }));
    done(await o.req("PATCH", `rooms/${roomId}/agents/${k.agent.id}`, { scope }));
    return k;
  };
  const x = await agentIn(o, xName, "mentions");
  const y = await agentIn(p, unique("Why Bot"), "full");
  t += 1000;
  const post = async (who: Person, body: string, mentions: CreatedAgentKey[] = []) => {
    t += 1000;
    const r = await who.req("POST", `rooms/${roomId}/messages`, { body, ...(mentions.length ? { mentions: mentions.map((k) => ({ type: "agent", id: k.agent.id })) } : {}) });
    done(r, 201);
    return r.json() as PostedMessage;
  };
  const comment = async (who: Person, body: string, mentions: CreatedAgentKey[] = [], cardId = card.id) => {
    t += 1000;
    const r = await who.req("POST", `cards/${cardId}/comments`, { body, ...(mentions.length ? { mentions: mentions.map((k) => ({ type: "agent", id: k.agent.id })) } : {}) });
    done(r, 201);
    return r.json() as CommentView;
  };
  return { o, p, roomId, board, card, x, y, post, comment };
}

describe("Case 1a: a chat mention deleted before the agent reads it", () => {
  it("the unread notice is withdrawn: not listed, not counted, no wake for an agent between waits; no door carries the body", async () => {
    const { p, roomId, x, post } = await world();
    const c = (await wait(x, "")).cursor;
    const msg = await post(p, "SECRET-CHAT-1 for you", [x]);
    expect((await listAgent(x)).unread).toBe(1);
    t += 1000;
    done(await p.req("DELETE", `messages/${msg.id}`), 204);

    // The list: the row stays, closed, with no text, and no longer unread (it was a husk that still counted).
    const page = await listAgent(x);
    expect(page.unread).toBe(0);
    expect(page.notifications).toEqual([{ id: expect.any(String), kind: "mention", createdAt: expect.any(String), readAt: new Date(t).toISOString(), closed: true }]);
    const viaMcp = await mcpCall(app, x.key, "list_notifications", {});
    expect(viaMcp.isError, viaMcp.text).toBe(false);
    expect(viaMcp.text).not.toContain("SECRET-CHAT-1");
    expect(JSON.parse(viaMcp.text)).toMatchObject({ notifications: [{ kind: "mention", closed: true }], unread: 0 });

    // The wait: the message comes back as a tombstone (it was posted after the cursor), with no body and no count.
    const got = await wait(x, `cursor=${c}&timeout=20`);
    expect(JSON.stringify(got)).not.toContain("SECRET-CHAT-1");
    expect(got.messages).toEqual([expect.objectContaining({ id: msg.id, body: "", deleted: true })]);
    expect(got).not.toHaveProperty("unreadNotifications");
    // ... and the next wait sleeps: the "notified while away" flag found nothing unread.
    const after = await staysAsleep(x, wait(x, `cursor=${got.cursor}&timeout=20`));
    expect(after).toEqual({ messages: [], rooms: [], cursor: got.cursor });
    // MCP's wait reads the same.
    const mcpWait = await mcpCall(app, x.key, "wait_for_messages", { cursor: c, timeoutSec: 0 });
    expect(mcpWait.isError, mcpWait.text).toBe(false);
    expect(mcpWait.text).not.toContain("SECRET-CHAT-1");
    expect(JSON.parse(mcpWait.text)).not.toHaveProperty("unreadNotifications");
    // The page an agent reads: the tombstone only.
    const pageMsgs = (await bearer(x.key, "GET", `rooms/${roomId}/messages`)).json() as { messages: MessageView[] };
    expect(JSON.stringify(pageMsgs)).not.toContain("SECRET-CHAT-1");
  });

  it("an agent between waits that had not read it is not woken by the deleted mention", async () => {
    const { p, x, post } = await world();
    const c = (await wait(x, "")).cursor;
    const c2 = (await wait(x, `cursor=${c}&timeout=0`)).cursor;
    const msg = await post(p, "SECRET-CHAT-2", [x]);
    t += 1000;
    done(await p.req("DELETE", `messages/${msg.id}`), 204);
    // The tombstone is a message after the cursor, so the next wait answers it; no unread count rides along.
    const got = await wait(x, `cursor=${c2}&timeout=20`);
    expect(got.messages.map((m) => [m.id, m.body])).toEqual([[msg.id, ""]]);
    expect(got).not.toHaveProperty("unreadNotifications");
    // The one after that is not woken by the withdrawn notice's "while away" flag.
    expect(await staysAsleep(x, wait(x, `cursor=${got.cursor}&timeout=20`))).toEqual({ messages: [], rooms: [], cursor: got.cursor });
  });

  it("an agent socket open at the time gets the tombstone; the body never comes again", async () => {
    const { p, roomId, x, post } = await world();
    const s = await agentSocket(x, roomId);
    const msg = await post(p, "SECRET-CHAT-3", [x]);
    await s.next((m) => m.event === "notification.created");
    await s.next((m) => m.event === "message.created" && m.data.id === msg.id);
    const before = s.received.length;
    t += 1000;
    done(await p.req("DELETE", `messages/${msg.id}`), 204);
    const gone = await s.next((m) => m.event === "message.deleted" && m.data.id === msg.id);
    expect(gone.data).toMatchObject({ id: msg.id, body: "", deleted: true });
    await sleep(30);
    expect(JSON.stringify(s.received.slice(before))).not.toContain("SECRET-CHAT-3");
    s.ws.close();
  });

  it("a notice already READ stays listed, closed, with no text (agent and person alike)", async () => {
    const { o, p, x, post } = await world();
    const msg = await post(p, `SECRET-CHAT-4 @${o.name}`, [x]);
    await readAll(x);
    done(await o.req("POST", "notifications/read", { all: true }));
    t += 1000;
    done(await p.req("DELETE", `messages/${msg.id}`), 204);
    for (const page of [await listAgent(x), await listPerson(o)]) {
      expect(page.unread).toBe(0);
      expect(page.notifications).toHaveLength(1);
      expect(page.notifications[0]).toMatchObject({ kind: "mention", closed: true });
      expect(page.notifications[0].readAt).toBeTruthy();
      expect(JSON.stringify(page)).not.toContain("SECRET-CHAT-4");
    }
  });

  it("a person's unread typed-@name notice is withdrawn the same way", async () => {
    const { o, p, post } = await world();
    const msg = await post(p, `SECRET-CHAT-5 @${o.name}`);
    expect((await listPerson(o)).unread).toBe(1);
    t += 1000;
    done(await p.req("DELETE", `messages/${msg.id}`), 204);
    const page = await listPerson(o);
    expect(page.unread).toBe(0);
    expect(page.notifications).toEqual([{ id: expect.any(String), kind: "mention", createdAt: expect.any(String), readAt: expect.any(String), closed: true }]);
  });

  it("a mod's delete withdraws it too; other notices stay", async () => {
    const { o, p, x, post } = await world();
    const keep = await post(p, "keep this one", [x]);
    const drop = await post(p, "SECRET-CHAT-6", [x]);
    t += 1000;
    done(await o.req("DELETE", `messages/${drop.id}`), 204); // the owner, not the author
    const page = await listAgent(x);
    expect(page.unread).toBe(1);
    expect(page.notifications.filter((v) => !v.readAt).map((v) => v.messageId)).toEqual([keep.id]);
    expect(JSON.stringify(page)).not.toContain("SECRET-CHAT-6");
  });
});

describe("Case 1b/1c: chat edits never add or remove a mention", () => {
  it("an edit that adds a typed @name or tries to add an id notifies nobody (PATCH takes no mentions: 400)", async () => {
    const { o, p, x, post } = await world();
    const msg = await post(p, "plain words");
    // Every message rings (2026-12-05): the post itself gave o the room's `message` line; the edits below change nothing.
    const oBefore = (await listPerson(o)).notifications;
    expect(oBefore.map((v) => v.kind)).toEqual(["message"]);
    const c = (await wait(x, "")).cursor;
    const pending = wait(x, `cursor=${c}&timeout=20`);
    await until(() => waits.open(x.agent.id) === 1);
    const refused = await p.req("PATCH", `messages/${msg.id}`, { body: "now for x", mentions: [{ type: "agent", id: x.agent.id }] });
    expect(refused.statusCode, refused.body).toBe(400);
    t += 1000;
    done(await p.req("PATCH", `messages/${msg.id}`, { body: `now @${o.name} and @${x.agent.name}` }));
    expect(await staysAsleep(x, pending)).toEqual({ messages: [], rooms: [], cursor: c });
    expect((await listAgent(x)).notifications).toEqual([]);
    // No mention, and the message line not renewed (same row, same time, count 1; its excerpt reads the current text).
    const oAfter = (await listPerson(o)).notifications;
    expect(oAfter.map((v) => [v.id, v.kind, v.createdAt, v.count])).toEqual(oBefore.map((v) => [v.id, v.kind, v.createdAt, 1]));
  });

  it("an edit that removes the words: the id mention stands, once, showing only the current text everywhere", async () => {
    const { o, p, roomId, x, post } = await world();
    const s = await agentSocket(x, roomId);
    const msg = await post(p, `OLD-WORDS @${o.name} and x`, [x]);
    t += 1000;
    done(await p.req("PATCH", `messages/${msg.id}`, { body: "new words" }));
    await s.next((m) => m.event === "message.edited" && m.data.id === msg.id && m.data.body === "new words");
    const page = await listAgent(x);
    expect(page.unread).toBe(1);
    expect(page.notifications).toHaveLength(1);
    expect(page.notifications[0]).toMatchObject({ kind: "mention", messageId: msg.id, excerpt: "new words" });
    // The person whose typed name was edited away: one notice, current text.
    const theirs = await listPerson(o);
    expect(theirs.notifications).toHaveLength(1);
    expect(theirs.notifications[0]).toMatchObject({ kind: "mention", messageId: msg.id, excerpt: "new words" });
    const mcp = await mcpCall(app, x.key, "list_notifications", {});
    expect(mcp.text).not.toContain("OLD-WORDS");
    const w = await wait(x, "cursor=0&timeout=0");
    expect(JSON.stringify(w)).not.toContain("OLD-WORDS");
    expect(w.messages.find((m) => m.id === msg.id)?.body).toBe("new words");
    s.ws.close();
  });
});

describe("Case 1: card comments", () => {
  it("a comment naming agent X removed before X reads it: the card.mention is withdrawn, the card closes to X, no wake", async () => {
    const { p, card, x, comment } = await world();
    const c = (await wait(x, "")).cursor;
    const made = await comment(p, "SECRET-COMMENT-1 over to you", [x]);
    expect((await listAgent(x)).unread).toBe(1);
    t += 1000;
    done(await p.req("DELETE", `card-comments/${made.id}`), 204);
    const page = await listAgent(x);
    expect(page.unread).toBe(0);
    expect(page.notifications).toEqual([{ id: expect.any(String), kind: "card.mention", createdAt: expect.any(String), readAt: new Date(t).toISOString(), closed: true }]);
    expect((await bearer(x.key, "GET", `cards/${card.id}/comments`)).statusCode).toBe(404); // its only door closed
    // No wake: the notice that went out while X was away is gone.
    expect(await staysAsleep(x, wait(x, `cursor=${c}&timeout=20`))).toEqual({ messages: [], rooms: [], cursor: c });
    const mcp = await mcpCall(app, x.key, "list_notifications", {});
    expect(mcp.text).not.toContain("SECRET-COMMENT-1");
  });

  it("an agent socket open at the time gets a tombstone, no text", async () => {
    const { p, roomId, x, comment } = await world();
    const s = await agentSocket(x, roomId);
    const made = await comment(p, "SECRET-COMMENT-2", [x]);
    await s.next((m) => m.event === "notification.created");
    const before = s.received.length;
    t += 1000;
    done(await p.req("DELETE", `card-comments/${made.id}`), 204);
    const gone = await s.next((m) => m.event === "comment.deleted");
    expect(gone.data).toMatchObject({ id: made.id, body: "", deleted: true });
    await sleep(30);
    expect(JSON.stringify(s.received.slice(before))).not.toContain("SECRET-COMMENT-2");
    s.ws.close();
  });

  it("a follower's unread card.comment: withdrawn when its only comment goes; kept, pointing at the later one, when another stands", async () => {
    const { o, p, card, y, comment } = await world();
    done(await o.req("PUT", `cards/${card.id}/assignees/agent/${y.agent.id}`)); // Y follows the card
    await readAll(y);
    const first = await comment(p, "SECRET-COMMENT-3");
    expect((await listAgent(y)).notifications.filter((v) => !v.readAt).map((v) => v.kind)).toEqual(["card.comment"]);
    t += 1000;
    done(await p.req("DELETE", `card-comments/${first.id}`), 204);
    expect((await listAgent(y)).unread).toBe(0);
    expect(JSON.stringify(await listAgent(y))).not.toContain("SECRET-COMMENT-3");

    const a = await comment(p, "SECRET-COMMENT-4");
    const b = await comment(o, "still here");
    t += 1000;
    done(await p.req("DELETE", `card-comments/${a.id}`), 204);
    const page = await listAgent(y);
    expect(page.unread).toBe(1);
    const unreadRows = page.notifications.filter((v) => !v.readAt);
    expect(unreadRows).toHaveLength(1);
    expect(unreadRows[0]).toMatchObject({ kind: "card.comment", commentId: b.id, excerpt: "still here" });
    expect(JSON.stringify(page)).not.toContain("SECRET-COMMENT-4");
  });

  it("an edit adds no mention (mentions on PATCH is 400; typed @name notifies nobody) and an edited comment's notice shows its current text", async () => {
    const { o, p, x, comment } = await world();
    const made = await comment(p, "OLD-COMMENT-WORDS", [x]);
    t += 1000;
    expect((await p.req("PATCH", `card-comments/${made.id}`, { body: "x", mentions: [{ type: "agent", id: x.agent.id }] })).statusCode).toBe(400);
    done(await p.req("PATCH", `card-comments/${made.id}`, { body: `new comment words @${o.name}` }));
    const page = await listAgent(x);
    expect(page.notifications).toHaveLength(1);
    expect(page.notifications[0]).toMatchObject({ kind: "card.mention", commentId: made.id, excerpt: `new comment words @${o.name}` });
    expect(JSON.stringify(page)).not.toContain("OLD-COMMENT-WORDS");
    // O made the card, so O follows it: one card.comment from the post, and nothing new from the edit's typed name.
    const theirs = await listPerson(o);
    expect(theirs.notifications.map((v) => v.kind)).toEqual(["card.comment"]);
  });
});

describe("Case 2: nothing room-wide reaches an agent as a personal mention", () => {
  it("typed @Ren and its look-alikes never notify or wake agent Ren; the group words notify nobody", async () => {
    // Names are one namespace (a person can't also be called "Ren"), so typed "@Ren" names nobody a typed mention can reach.
    const { p, roomId, x, post } = await world("Ren");
    const s = await agentSocket(x, roomId);
    const c = (await wait(x, "")).cursor;
    const pending = wait(x, `cursor=${c}&timeout=20`);
    await until(() => waits.open(x.agent.id) === 1);
    const bodies = [
      "@Ren are you there", "＠Ren fullwidth", "@Rеn cyrillic e", "@R‍en zero-width joiner",
      "@Re​n zero-width space", "@‍Ren leading joiner", "@ren lower", "@REN upper", "@Ren: colon",
      "@here", "@everyone", "@room", "@all", "@channel",
    ];
    for (const body of bodies) {
      const posted = await post(p, body);
      // Typed text reaches people only, and no person here is called any of these: nobody is notified.
      expect(posted.notified, body).toEqual([]);
    }
    // The open wait: the room's messages are not X's to read (mentions scope), so nothing woke it.
    expect(await staysAsleep(x, pending)).toEqual({ messages: [], rooms: [], cursor: c });
    expect(await listAgent(x)).toEqual({ notifications: [], unread: 0, hasMore: false });
    await sleep(20);
    expect(s.received.filter((m) => m.event === "notification.created" || m.event === "message.created")).toEqual([]);
    s.ws.close();
  });

  it("a full-scope agent reads the room but is not notified or woken as personal by typed text or group words", async () => {
    const { p, y, post } = await world();
    const c = (await wait(y, "")).cursor;
    await post(p, `@${y.agent.name} @here @everyone hello`);
    // Y can read the room, so the message comes back as a message; never as a personal notification (a mention).
    // Every message rings (2026-12-05): its one notice is the room's `message` line, as any member's.
    const got = await wait(y, `cursor=${c}&timeout=20`);
    expect(got.messages).toHaveLength(1);
    expect(got.unreadNotifications).toBe(1);
    expect(got.messages[0]).not.toHaveProperty("agentMentions");
    expect((await listAgent(y)).notifications.map((v) => v.kind)).toEqual(["message"]);
  });

  it("card comments: typed @Name reaches no agent; a follower hears card.comment (never card.mention); a non-follower hears nothing", async () => {
    const { o, p, card, x, y, comment } = await world();
    // X has commented before (named first, so it can see the card): X is a follower. Y is in the room, full scope, but
    // has never touched the card: not a follower.
    await comment(p, "x, a look please", [x]);
    t += 1000;
    done(await bearer(x.key, "POST", `cards/${card.id}/comments`, { body: "on it" }), 201);
    await readAll(x);
    await readAll(y);
    const cy = (await wait(y, "")).cursor;
    const pendingY = wait(y, `cursor=${cy}&timeout=20`);
    await until(() => waits.open(y.agent.id) === 1);
    await comment(o, `@${x.agent.name} @${y.agent.name} @here @everyone thoughts?`);
    const xs = (await listAgent(x)).notifications.filter((v) => !v.readAt);
    expect(xs.map((v) => v.kind)).toEqual(["card.comment"]);
    // Beta card #8 (2026-12-10): the comment puts a card.commented line in the room, which a full-scope agent reads
    // like any room line; it names nobody (no agentMentions) and is no notification.
    const gotY = await pendingY;
    expect(gotY.messages.map((m) => (m.system as { kind?: string } | undefined)?.kind)).toEqual(["card.commented"]);
    expect(gotY.messages[0]).not.toHaveProperty("agentMentions");
    expect(JSON.stringify(gotY)).not.toContain("thoughts?");
    expect((await listAgent(y)).notifications).toEqual([]);
  });

  it("a card assigned to someone else tells no other agent, and its system line wakes only the assignee", async () => {
    const { o, card, x, y } = await world();
    const cx = (await wait(x, "")).cursor;
    const pendingX = wait(x, `cursor=${cx}&timeout=20`);
    await until(() => waits.open(x.agent.id) === 1);
    done(await o.req("PUT", `cards/${card.id}/assignees/agent/${y.agent.id}`));
    expect(await staysAsleep(x, pendingX)).toEqual({ messages: [], rooms: [], cursor: cx });
    expect((await listAgent(x)).notifications).toEqual([]);
    expect((await listAgent(y)).notifications.map((v) => v.kind)).toEqual(["card.assigned"]);
  });
});
