// What: PHASE3-SPEC B6's live half, on real sockets: comment.created, comment.edited and comment.deleted (a
// CommentView) reach people and, through the card's meta, only the agent sockets that may see the card; the
// card.updated that carries the new comment count; the notification on the mentioned member's own sockets; and what
// an agent that just lost its only address still hears (the tombstone) and what it never hears again.
// Why: a comment's text is member text on a card an agent's scope may hide. It travels three ways at once (the comment
// event, the card event, the notification), and the hidden-card rule must hold on each: an agent hears a comment only
// on a card it may see, reads of its `mentions` only its own id, and no frame anywhere carries `meta`.
// How to tell it works: `npm test -w apps/api` (real sockets on port 0, in-memory PGlite).
// X1 (2026-12-03): comment_on_card's rows and events against REST's are in mcp/boards.test.ts.
// Followers (2026-12-03): an agent that commented on a card hears later comments on it only while it may still see the
// card; when its view has closed it gets no row, no frame and its wait does not wake (the wait's timer is fired by
// hand here, as in chat/wait-notifications.test.ts, so nothing waits on the real clock).
// 2026-12-04: a follower's unread card.comment that becomes a card.mention goes out again (same id) to its sockets and
// wakes an agent's wait.
// What makes it stale: a new comment event, a new way a comment is announced.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SESSION_COOKIE, type BoardView, type CardView, type CommentView, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { MessageWaits } from "../chat/wait.js";
import { notifications } from "../db/schema.js";
import { eq } from "drizzle-orm";

/** Timers a test fires by hand: the wait's timeout never runs on the real clock here (as chat/wait-notifications.test.ts). */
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
let t = Date.parse("2026-12-03T17:00:00Z");
const timers = new Timers();
const waits = new MessageWaits({ setTimer: timers.set });
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000), waits });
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
const tick = (ms = 1000) => { t += ms; };

interface Sock { ws: WebSocket; next: (p: (m: any) => boolean, ms?: number) => Promise<any>; received: any[]; raw: string[] }

function open(headers: Record<string, string>): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: any[] = [];
    const raw: string[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (data) => {
      raw.push(data.toString());
      const m = JSON.parse(data.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws, received, raw,
      next: (pred, ms = 5000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: (m: any) => { clearTimeout(timer); res(m); } };
          const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
          waiters.push(w);
        });
      },
    }));
  });
}
const personSock = (p: Person) => open({ cookie: `${SESSION_COOKIE}=${p.sid}` });
const agentSock = (k: CreatedAgentKey) => open({ authorization: `Bearer ${k.key}` });
async function subscribe(s: Sock, roomId: string) {
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await s.next((m) => m.op === "subscribed" && !m.auto && m.roomIds.includes(roomId));
}
const bearer = (key: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const done = (res: { statusCode: number; body: string }, status = 200) => expect(res.statusCode, res.body).toBe(status);

async function agentIn(owner: Person, roomId: string, scope: string, mod = owner): Promise<CreatedAgentKey> {
  const made = (await owner.req("POST", "agents", { name: unique("Talk Bot") })).json() as CreatedAgentKey;
  done(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  done(await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  return made;
}

/**
 * The room: owner O and members P and Q; a board; a HIDDEN card made before any agent joined (title and body carry the
 * marker HIDE-ME); then four agents: `ment` and `other` under mentions, `since` under since_join, `full`; each on an
 * open socket, with O's and Q's sockets beside them (Q is the "second session" that watches).
 */
async function world() {
  const [o, p, q] = [await person(app, unique("Owner")), await person(app, unique("Member")), await person(app, unique("Third"))];
  const roomId = await roomWith(o, [p, q], unique("talk room"));
  done(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
  const board = (await o.req("POST", `rooms/${roomId}/boards`, { name: "Talk" })).json() as BoardView;
  tick();
  const made = await o.req("POST", `boards/${board.board.id}/cards`, { title: "HIDE-ME title", body: "HIDE-ME body" });
  done(made, 201);
  const hidden = made.json() as CardView;
  tick();
  const ment = await agentIn(o, roomId, "mentions");
  const since = await agentIn(o, roomId, "since_join");
  const other = await agentIn(p, roomId, "mentions", o);
  const full = await agentIn(p, roomId, "full", o);
  tick();
  const socks = {
    ment: await agentSock(ment), other: await agentSock(other), since: await agentSock(since), full: await agentSock(full),
    owner: await personSock(o), second: await personSock(q),
  };
  for (const s of Object.values(socks)) await subscribe(s, roomId);
  return { o, p, q, roomId, board, hidden, ment, since, other, full, socks };
}
type World = Awaited<ReturnType<typeof world>>;

/** A column rename: board.updated reaches every socket under every scope, so once it arrives every earlier frame has. */
async function marker(w: World) {
  const name = unique("Marker");
  done(await w.o.req("PATCH", `columns/${w.board.columns[2].id}`, { name }));
  for (const s of Object.values(w.socks)) await s.next((m) => m.event === "board.updated" && m.data.columns.some((c: any) => c.name === name));
}
const commentFrames = (s: Sock) => s.received.filter((m) => m.event?.startsWith("comment."));
const cardFrames = (s: Sock, cardId: string) => s.received.filter((m) => m.event?.startsWith("card.") && m.data.id === cardId);
const notices = (s: Sock) => s.received.filter((m) => m.event === "notification.created");
const shut = (w: World) => { for (const s of Object.values(w.socks)) s.ws.close(); };
const noMeta = (w: World) => { for (const s of Object.values(w.socks)) for (const f of s.raw) expect(f).not.toMatch(/"meta"/); };

describe("B6 live", () => {
  it("a comment arrives on a second session with no reload, with the card's new count; an agent hears it only on a card it may see, and reads only its own id in mentions", async () => {
    const w = await world();
    const { p, q, socks, hidden, ment } = w;
    const refs = [{ type: "agent", id: ment.agent.id }, { type: "user", id: q.id }];
    const res = await p.req("POST", `cards/${hidden.id}/comments`, { body: "HIDE-ME: who can take this?", mentions: refs });
    done(res, 201);
    const made = res.json() as CommentView;
    await marker(w);
    // People (the second session and the owner): the comment as posted, every mention, then the card with its count.
    for (const s of [socks.second, socks.owner]) {
      expect(commentFrames(s).map((f) => [f.event, f.roomId])).toEqual([["comment.created", w.roomId]]);
      expect(commentFrames(s)[0].data).toEqual(made);
      expect(made.mentions).toEqual(refs);
      const cards = cardFrames(s, hidden.id);
      expect(cards.map((f) => [f.event, f.data.commentCount])).toEqual([["card.updated", 1]]);
      expect(cards[0].data.rev).toBeGreaterThan(hidden.rev);
      expect(cards[0].data).not.toHaveProperty("body");
      // Order on the wire: the comment, then the card.
      expect(s.received.indexOf(commentFrames(s)[0])).toBeLessThan(s.received.indexOf(cards[0]));
    }
    // The mentioned person's own sockets get the notification; the owner, who made the card, gets card.comment (since
    // 2026-12-03 the card's maker follows it; this line expected nothing before).
    expect(notices(socks.second).map((f) => [f.data.kind, f.data.commentId, f.data.excerpt])).toEqual([["card.mention", made.id, "HIDE-ME: who can take this?"]]);
    expect(notices(socks.owner).map((f) => [f.data.kind, f.data.commentId])).toEqual([["card.comment", made.id]]);
    // The mentioned agent: the card is open to it now. The comment with ITS id only, the card, its notification.
    expect(commentFrames(socks.ment).map((f) => [f.event, f.data.id, f.data.body, f.data.mentions])).toEqual([
      ["comment.created", made.id, "HIDE-ME: who can take this?", [{ type: "agent", id: ment.agent.id }]],
    ]);
    expect(cardFrames(socks.ment, hidden.id).map((f) => f.data.commentCount)).toEqual([1]);
    expect(notices(socks.ment).map((f) => [f.data.kind, f.data.cardTitle, f.data.commentId])).toEqual([["card.mention", "HIDE-ME title", made.id]]);
    // `full` sees every card: the comment, with no mentions at all (none is its own).
    expect(commentFrames(socks.full).map((f) => f.data.id)).toEqual([made.id]);
    expect(commentFrames(socks.full)[0].data).not.toHaveProperty("mentions");
    // The two agents whose scope hides the card hear nothing of it: no comment, no card, no notification, no text.
    for (const s of [socks.other, socks.since]) {
      expect(commentFrames(s)).toEqual([]);
      expect(cardFrames(s, hidden.id)).toEqual([]);
      expect(notices(s)).toEqual([]);
      for (const f of s.raw) expect(f).not.toContain("HIDE-ME");
    }
    noMeta(w);
    shut(w);
  });

  it("an edit and a delete travel the same doors; an agent that just lost its only address gets the tombstone, and nothing of the card after it", async () => {
    const w = await world();
    const { o, p, socks, hidden, ment, other } = w;
    const res = await p.req("POST", `cards/${hidden.id}/comments`, { body: "HIDE-ME first text", mentions: [{ type: "agent", id: ment.agent.id }] });
    done(res, 201);
    const made = res.json() as CommentView;
    tick();
    done(await p.req("PATCH", `card-comments/${made.id}`, { body: "HIDE-ME second text" }));
    await marker(w);
    for (const s of [socks.second, socks.owner, socks.ment, socks.full]) {
      const edited = commentFrames(s).filter((f) => f.event === "comment.edited");
      expect(edited.map((f) => [f.data.id, f.data.body, !!f.data.editedAt])).toEqual([[made.id, "HIDE-ME second text", true]]);
    }
    expect(commentFrames(socks.ment).find((f) => f.event === "comment.edited")!.data.mentions).toEqual([{ type: "agent", id: ment.agent.id }]);
    // An edit moves no count and spends no rev: no second card.updated.
    expect(cardFrames(socks.second, hidden.id)).toHaveLength(1);
    // The owner removes it. Everyone who could see it gets the tombstone, the agent it addressed included.
    tick();
    done(await o.req("DELETE", `card-comments/${made.id}`), 204);
    await marker(w);
    for (const s of [socks.second, socks.owner, socks.ment, socks.full]) {
      const gone = commentFrames(s).filter((f) => f.event === "comment.deleted");
      expect(gone).toHaveLength(1);
      expect(gone[0].data).toEqual({
        id: made.id, cardId: hidden.id, roomId: w.roomId, seq: made.seq, author: made.author, body: "", createdAt: made.createdAt, deleted: true,
      });
    }
    // People see the count drop (the field is gone at 0); the agent, whose view of the card ended with the comment,
    // gets no card event for it, and its reads are 404 again.
    const counts = cardFrames(socks.second, hidden.id).map((f) => f.data.commentCount);
    expect(counts).toEqual([1, undefined]);
    expect(cardFrames(socks.ment, hidden.id)).toHaveLength(1); // only the one from when it was mentioned
    done(await bearer(ment.key, "GET", `cards/${hidden.id}`), 404);
    done(await bearer(ment.key, "GET", `cards/${hidden.id}/comments`), 404);
    // Whatever is said on the card from here on, the agent hears none of it.
    const before = socks.ment.received.length;
    done(await p.req("POST", `cards/${hidden.id}/comments`, { body: "HIDE-ME after the delete" }), 201);
    await marker(w);
    expect(socks.ment.received.slice(before).filter((m) => m.event?.startsWith("comment.") || m.event?.startsWith("card.") || m.event === "notification.created")).toEqual([]);
    for (const f of socks.ment.raw) expect(f).not.toContain("HIDE-ME after the delete");
    // The agent that never saw the card heard nothing through all of it.
    expect(commentFrames(socks.other)).toEqual([]);
    for (const f of [...socks.other.raw, ...socks.since.raw]) expect(f).not.toContain("HIDE-ME");
    void other;
    noMeta(w);
    shut(w);
  });

  it("an assigned agent hears a comment on its card and gets card.comment on its own sockets; a guest's or an agent's mention opens nothing live either", async () => {
    const w = await world();
    const { o, p, socks, hidden, ment, other, full } = w;
    done(await o.req("PUT", `cards/${hidden.id}/assignees/agent/${ment.agent.id}`));
    await marker(w);
    const base = { ment: socks.ment.received.length, other: socks.other.received.length };
    const res = await p.req("POST", `cards/${hidden.id}/comments`, { body: "HIDE-ME: assignee, a question" });
    done(res, 201);
    const made = res.json() as CommentView;
    await marker(w);
    const mine = socks.ment.received.slice(base.ment);
    expect(mine.filter((m) => m.event === "comment.created").map((m) => m.data.id)).toEqual([made.id]);
    expect(mine.filter((m) => m.event === "notification.created").map((m) => [m.data.kind, m.data.commentId])).toEqual([["card.comment", made.id]]);
    // An agent that sees the card names one that does not: refused, and that agent's socket stays silent.
    const refusedRes = await bearer(full.key, "POST", `cards/${hidden.id}/comments`, { body: "HIDE-ME: you too", mentions: [{ type: "agent", id: other.agent.id }] });
    done(refusedRes, 400);
    await marker(w);
    expect(socks.other.received.slice(base.other).filter((m) => m.event?.startsWith("comment.") || m.event?.startsWith("card.") || m.event === "notification.created")).toEqual([]);
    for (const f of socks.other.raw) expect(f).not.toContain("HIDE-ME");
    noMeta(w);
    shut(w);
  });
});

/** An agent's GET /messages/wait, as the answer's JSON (status 200 checked). */
const waitOf = async (k: CreatedAgentKey, q: string) => {
  const res = await bearer(k.key, "GET", `messages/wait${q ? `?${q}` : ""}`);
  done(res);
  return res.json() as { cursor: string; unreadNotifications?: number };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Polls in 2 ms steps until `cond` holds, at most `ms`. */
async function until(cond: () => boolean, ms = 3000, what = "condition") {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2)) if (cond()) return;
  throw new Error(`timed out waiting for ${what}`);
}
const agentRows = (k: CreatedAgentKey) => db.select().from(notifications).where(eq(notifications.agentId, k.agent.id));
const aboutCards = (frames: any[]) =>
  frames.filter((m) => m.event?.startsWith("comment.") || m.event?.startsWith("card.") || m.event === "notification.created");

describe("B6 followers live (changed 2026-12-03): an agent that commented hears later comments only while it may see the card", () => {
  it("an agent follower whose view of the card closed gets no row, no socket frame and its wait does not wake", async () => {
    const w = await world();
    const { p, q, socks, hidden, ment } = w;
    // A person mentions the `mentions` agent on the hidden card (that opens the card to it) and the agent answers there:
    // now it has a comment on the card, so it follows it.
    const opened = await p.req("POST", `cards/${hidden.id}/comments`, { body: "HIDE-ME: a look, please?", mentions: [{ type: "agent", id: ment.agent.id }] });
    done(opened, 201);
    tick();
    done(await bearer(ment.key, "POST", `cards/${hidden.id}/comments`, { body: "HIDE-ME: looked, it is fine" }), 201);
    // The mention is removed: the agent's view of the card closes, though its own comment stays on the card.
    tick();
    done(await p.req("DELETE", `card-comments/${(opened.json() as CommentView).id}`), 204);
    done(await bearer(ment.key, "GET", `cards/${hidden.id}`), 404);
    done(await bearer(ment.key, "POST", "notifications/read", { all: true }));
    done(await w.o.req("POST", "notifications/read", { all: true }));
    await marker(w);
    const rows = (await agentRows(ment)).length;
    const head = await waitOf(ment, "");
    const pending = waitOf(ment, `cursor=${head.cursor}&timeout=20`);
    await until(() => waits.open(ment.agent.id) === 1, 3000, "the agent's wait to open");
    const base = socks.ment.received.length;
    tick();
    done(await q.req("POST", `cards/${hidden.id}/comments`, { body: "HIDE-ME: a later comment" }), 201);
    // The wait did not wake (the answer above came after every notification of the comment had gone out).
    await sleep(30);
    expect(waits.open(ment.agent.id)).toBe(1);
    await marker(w);
    // No row, no frame about the card, no text.
    expect(await agentRows(ment)).toHaveLength(rows);
    expect(aboutCards(socks.ment.received.slice(base))).toEqual([]);
    for (const f of socks.ment.raw) expect(f).not.toContain("a later comment");
    // The card's maker (the owner), who may see it, was told on its own socket.
    await socks.owner.next((f) => f.event === "notification.created" && f.data.kind === "card.comment" && f.data.excerpt === "HIDE-ME: a later comment");
    timers.fireAll();
    expect((await pending).unreadNotifications).toBeUndefined();
    noMeta(w);
    shut(w);
  });

  it("an agent follower that can still see the card gets card.comment and its wait wakes", async () => {
    const w = await world();
    const { o, p, socks, board, since } = w;
    // A card made after the agents joined: `since_join` sees it. The agent comments on it, so it follows it.
    const made = await o.req("POST", `boards/${board.board.id}/cards`, { title: "Open to since_join" });
    done(made, 201);
    const card = made.json() as CardView;
    tick();
    done(await bearer(since.key, "POST", `cards/${card.id}/comments`, { body: "noted, will check" }), 201);
    done(await bearer(since.key, "POST", "notifications/read", { all: true }));
    await marker(w);
    const head = await waitOf(since, "");
    const pending = waitOf(since, `cursor=${head.cursor}&timeout=20`);
    await until(() => waits.open(since.agent.id) === 1, 3000, "the agent's wait to open");
    tick();
    const res = await p.req("POST", `cards/${card.id}/comments`, { body: "did you check?" });
    done(res, 201);
    const said = res.json() as CommentView;
    // The wait wakes with the count; the socket gets the notification; one row.
    expect((await pending).unreadNotifications).toBe(1);
    const notice = await socks.since.next((m) => m.event === "notification.created" && m.data.commentId === said.id);
    expect([notice.data.kind, notice.data.cardId, notice.data.excerpt]).toEqual(["card.comment", card.id, "did you check?"]);
    expect((await agentRows(since)).filter((r) => r.kind === "card.comment" && !r.readAt)).toHaveLength(1);
    noMeta(w);
    shut(w);
  });
});

describe("B6 a follower named while its card.comment is unread: the one row becomes a card.mention, and that is news", () => {
  it("the moved row reaches the member's sockets again (same id, now card.mention) and wakes an agent's wait", async () => {
    const w = await world();
    const { o, p, q, socks, board, since } = w;
    // An agent follower: `since` sees a card made after it joined, and its comment there makes it follow the card.
    const made = await o.req("POST", `boards/${board.board.id}/cards`, { title: "Followed by since_join" });
    done(made, 201);
    const card = made.json() as CardView;
    tick();
    done(await bearer(since.key, "POST", `cards/${card.id}/comments`, { body: "on it" }), 201);
    done(await bearer(since.key, "POST", "notifications/read", { all: true }));
    // A person follower: Q makes a card, so Q follows it.
    const qMade = await q.req("POST", `boards/${board.board.id}/cards`, { title: "Q's card" });
    done(qMade, 201);
    const qCard = qMade.json() as CardView;
    tick();
    // A plain comment on each: one unread card.comment for the agent, one for Q.
    done(await p.req("POST", `cards/${card.id}/comments`, { body: "a plain remark" }), 201);
    done(await o.req("POST", `cards/${qCard.id}/comments`, { body: "a plain remark for Q" }), 201);
    const agentFirst = await socks.since.next((m) => m.event === "notification.created" && m.data.cardId === card.id);
    const qFirst = await socks.second.next((m) => m.event === "notification.created" && m.data.cardId === qCard.id);
    expect([agentFirst.data.kind, qFirst.data.kind]).toEqual(["card.comment", "card.comment"]);
    // The agent's wait: the first call answers at once (it was told while away), the second stays open.
    const head = await waitOf(since, "");
    const pending = waitOf(since, `cursor=${head.cursor}&timeout=20`);
    await until(() => waits.open(since.agent.id) === 1, 3000, "the agent's wait to open");
    tick();
    // Now each is named while that row is unread: no second row, the same row is moved to the mention.
    const asked = await p.req("POST", `cards/${card.id}/comments`, { body: "can you take this one?", mentions: [{ type: "agent", id: since.agent.id }] });
    done(asked, 201);
    const askedQ = await o.req("POST", `cards/${qCard.id}/comments`, { body: `@${q.name} can you look?`, mentions: [{ type: "user", id: q.id }] });
    done(askedQ, 201);
    const agentMoved = await socks.since.next((m) => m.event === "notification.created" && m.data.commentId === (asked.json() as CommentView).id);
    expect([agentMoved.data.id, agentMoved.data.kind, agentMoved.data.excerpt]).toEqual([agentFirst.data.id, "card.mention", "can you take this one?"]);
    const qMoved = await socks.second.next((m) => m.event === "notification.created" && m.data.commentId === (askedQ.json() as CommentView).id);
    expect([qMoved.data.id, qMoved.data.kind]).toEqual([qFirst.data.id, "card.mention"]);
    // The wait wakes on it, with the one unread row; still one row per member and card, now a card.mention.
    expect((await pending).unreadNotifications).toBe(1);
    const rows = (await agentRows(since)).filter((r) => (r.payload as { cardId?: string }).cardId === card.id && !r.readAt);
    expect(rows.map((r) => [r.id, r.kind])).toEqual([[agentFirst.data.id, "card.mention"]]);
    const bell = (await q.req("GET", "notifications")).json() as { notifications: { id: string; kind: string }[] };
    expect(bell.notifications.filter((x) => x.id === qFirst.data.id).map((x) => x.kind)).toEqual(["card.mention"]);
    noMeta(w);
    shut(w);
  });
});
