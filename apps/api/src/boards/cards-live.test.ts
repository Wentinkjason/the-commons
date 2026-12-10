// What: PHASE3-SPEC B3a's hidden-card doors on real sockets and through every other way an agent reads: a card an
// agent may not see never reaches its socket (card.created, card.updated, an archive), its wait route, its notifications
// or its MCP reads, and a re-added agent's socket hears nothing of its first stay's card. People's sockets get every
// card event; no frame on any socket carries `meta`. Each door is its own `it`, named for the door it walks through.
// Why: B3a is where agents start writing, and the hub's card. hook (boards/live.ts) is the one thing between a card
// event and an agent socket. A title is member text: it must never travel to an agent that can't open the card,
// through any route, and naming an agent in a card's text must not address or notify it (explicit mentions are B6).
// How to tell it works: `npm test -w apps/api` (real sockets on port 0, in-memory PGlite).
// B4a (2026-12-03): a move's card.updated stays inside the same doors, and board.reset after a rewrite carries ids only.
// B5 (2026-12-03): assignment events, notifications and lines walk the same doors in boards/assignees-live.test.ts.
// B6 (2026-12-03): comments, card.mention and card.comment walk the same doors in boards/comments-live.test.ts.
// X1 (2026-12-03): MCP's card tools walk the same doors in mcp/boards.test.ts (the hidden-card 404 on every card tool).
// What makes it stale: a new card event.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  SESSION_COOKIE, type BoardView, type CardView, type CreatedAgentKey, type NotificationsPage, type WaitResult,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { inArray } from "drizzle-orm";
import { cardAssignees, cards } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
let t = Date.parse("2026-12-03T10:00:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000) });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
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
const bearer = (key: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

async function agentIn(owner: Person, roomId: string, scope: string, mod = owner): Promise<CreatedAgentKey> {
  const made = (await owner.req("POST", "agents", { name: unique("Door Bot") })).json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id })).statusCode).toBe(201);
  expect((await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope })).statusCode).toBe(200);
  return made;
}
const created = async (p: Person, boardId: string, body: object) => {
  const res = await p.req("POST", `boards/${boardId}/cards`, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as CardView;
};

/**
 * The room: owner O and member P; a board; a HIDDEN card made before any agent joined (title and body carry the marker
 * HIDE-ME), then three agents (mentions, since_join, full) on open sockets and a person's socket.
 */
async function world() {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [p], unique("door room"));
  expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  const board = (await o.req("POST", `rooms/${roomId}/boards`, { name: "Doors" })).json() as BoardView;
  tick();
  const hidden = await created(o, board.board.id, { title: "HIDE-ME title", body: "HIDE-ME body" });
  tick();
  const ment = await agentIn(o, roomId, "mentions");
  const since = await agentIn(o, roomId, "since_join");
  const full = await agentIn(p, roomId, "full", o);
  tick();
  const socks = { ment: await agentSock(ment), since: await agentSock(since), full: await agentSock(full), person: await personSock(p) };
  for (const s of Object.values(socks)) await subscribe(s, roomId);
  return { o, p, roomId, board, hidden, ment, since, full, socks };
}

/** A column rename: board.updated reaches every socket under every scope, so once it arrives every earlier frame has. */
async function marker(o: Person, w: { board: BoardView; socks: Record<string, Sock> }) {
  const name = unique("Marker");
  expect((await o.req("PATCH", `columns/${w.board.columns[2].id}`, { name })).statusCode).toBe(200);
  for (const s of Object.values(w.socks)) await s.next((m) => m.event === "board.updated" && m.data.columns.some((c: any) => c.name === name));
}
const cardEvents = (s: Sock, cardId: string) => s.received.filter((m) => m.event?.startsWith("card.") && m.data.id === cardId).map((m) => m.event);

describe("B3a hidden-card doors", () => {
  it("socket: card.created and card.updated reach an agent only when it may see the card; people get all; no meta", async () => {
    const w = await world();
    const { o, socks } = w;
    // Visible to since_join and full only (made after they joined, by a person).
    const fresh = await created(o, w.board.board.id, { title: "fresh card" });
    // The mentions agent's own card.
    const own = (await bearer(w.ment.key, "POST", `boards/${w.board.board.id}/cards`, { title: "mine" })).json() as CardView;
    // An edit and an archive of the hidden card: only full and the person.
    tick();
    expect((await o.req("PATCH", `cards/${w.hidden.id}`, { version: 1, title: "HIDE-ME again" })).statusCode).toBe(200);
    expect((await o.req("POST", `cards/${w.hidden.id}/archive`)).statusCode).toBe(200);
    await marker(o, w);
    expect(cardEvents(socks.person, w.hidden.id)).toEqual(["card.updated", "card.updated"]);
    expect(cardEvents(socks.full, w.hidden.id)).toEqual(["card.updated", "card.updated"]);
    expect(cardEvents(socks.since, w.hidden.id)).toEqual([]);
    expect(cardEvents(socks.ment, w.hidden.id)).toEqual([]);
    expect(cardEvents(socks.person, fresh.id)).toEqual(["card.created"]);
    expect(cardEvents(socks.full, fresh.id)).toEqual(["card.created"]);
    expect(cardEvents(socks.since, fresh.id)).toEqual(["card.created"]);
    expect(cardEvents(socks.ment, fresh.id)).toEqual([]);
    expect(cardEvents(socks.ment, own.id)).toEqual(["card.created"]);
    // The archive's event says so; a card event carries no body.
    const archived = socks.full.received.filter((m) => m.event === "card.updated" && m.data.id === w.hidden.id).at(-1);
    expect(archived.data.archived).toBe(true);
    expect(archived.data).not.toHaveProperty("body");
    for (const s of [socks.ment, socks.since]) for (const f of s.raw) expect(f).not.toContain("HIDE-ME");
    for (const s of Object.values(socks)) {
      for (const f of s.raw) expect(f).not.toMatch(/"meta"/);
      s.ws.close();
    }
  });

  it("socket: an assignment opens the card to a mentions agent (meta's addressed list), from the next event on", async () => {
    const w = await world();
    await db.insert(cardAssignees).values({
      cardId: w.hidden.id, roomId: w.roomId, memberType: "agent", memberId: w.ment.agent.id, byType: "user", byId: w.o.id, at: new Date(t),
    });
    expect((await w.o.req("PATCH", `cards/${w.hidden.id}`, { version: 1, body: "now it's yours" })).statusCode).toBe(200);
    await marker(w.o, w);
    expect(cardEvents(w.socks.ment, w.hidden.id)).toEqual(["card.updated"]);
    expect(cardEvents(w.socks.since, w.hidden.id)).toEqual([]);
    for (const s of Object.values(w.socks)) s.ws.close();
  });

  it("socket (B4a): a hidden card's move reaches only those who may see it; a rewrite's board.reset reaches all, ids only", async () => {
    const w = await world();
    const { o, socks } = w;
    const [todo, doing] = w.board.columns;
    tick(61_000); // past the hidden card's created line, so the move posts its own line
    expect((await o.req("POST", `cards/${w.hidden.id}/move`, { columnId: doing.id })).statusCode).toBe(200);
    await marker(o, w);
    for (const s of [socks.person, socks.full]) {
      expect(cardEvents(s, w.hidden.id)).toEqual(["card.updated"]);
      const got = s.received.find((m) => m.event === "card.updated" && m.data.id === w.hidden.id);
      expect(got.data.columnId).toBe(doing.id);
      expect(got.data).not.toHaveProperty("body");
    }
    expect(cardEvents(socks.since, w.hidden.id)).toEqual([]);
    expect(cardEvents(socks.ment, w.hidden.id)).toEqual([]);
    // The room's line is a fixed sentence with ids: a person and the full agent read it; since beta card #8
    // (2026-12-10) an agent whose scope hides the card reads no line naming it (core/access.ts cardLine), so neither
    // the since_join agent nor the mentions agent hears of it at all.
    const line = await socks.full.next((m) => m.event === "message.created" && m.data.system?.kind === "card.moved");
    expect(line.data.body).toMatch(/^card #\d+ moved$/);
    expect(line.data.system).toEqual({
      kind: "card.moved", boardId: w.board.board.id, cardId: w.hidden.id, cardNumber: w.hidden.number, fromColumnId: todo.id, toColumnId: doing.id,
    });
    await socks.person.next((m) => m.event === "message.created" && m.data.system?.kind === "card.moved");
    expect(socks.since.received.filter((m) => m.event === "message.created")).toEqual([]);
    expect(socks.ment.received.filter((m) => m.event === "message.created")).toEqual([]);
    // A rewrite of the column's keys (here: two cards found on one key) tells every open board to read again, with
    // the board's id and rev and nothing else; the hidden card, whose key changed, is in no agent's frames.
    const twin = await created(o, w.board.board.id, { title: "HIDE-ME twin", columnId: doing.id });
    const mover = await created(o, w.board.board.id, { title: "HIDE-ME mover" });
    await db.update(cards).set({ position: "V" }).where(inArray(cards.id, [w.hidden.id, twin.id]));
    const second = [w.hidden.id, twin.id].sort()[1];
    const moved = await o.req("POST", `cards/${mover.id}/move`, { columnId: doing.id, before: second });
    expect(moved.statusCode, moved.body).toBe(200);
    for (const s of Object.values(socks)) {
      const reset = await s.next((m) => m.event === "board.reset");
      expect(reset.data).toEqual({ boardId: w.board.board.id, rev: (moved.json() as CardView).rev });
    }
    await marker(o, w);
    expect(cardEvents(socks.ment, w.hidden.id)).toEqual([]);
    expect(cardEvents(socks.since, w.hidden.id)).toEqual([]);
    expect(cardEvents(socks.ment, mover.id)).toEqual([]);
    expect(cardEvents(socks.since, mover.id)).toEqual(["card.created", "card.updated"]); // made after it joined
    for (const f of socks.ment.raw) expect(f).not.toContain("HIDE-ME");
    for (const f of socks.since.raw) expect(f).not.toContain("HIDE-ME title");
    for (const s of Object.values(socks)) {
      for (const f of s.raw) expect(f).not.toMatch(/"meta"/);
      s.ws.close();
    }
  });

  it("socket: a re-added agent's new socket hears nothing of its first stay's card", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("re-add room"));
    const board = (await o.req("POST", `rooms/${roomId}/boards`, { name: "Stays" })).json() as BoardView;
    tick();
    const bot = await agentIn(o, roomId, "mentions");
    tick();
    const first = (await bearer(bot.key, "POST", `boards/${board.board.id}/cards`, { title: "FIRST-STAY" })).json() as CardView;
    tick();
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${bot.agent.id}`)).statusCode).toBe(204);
    tick();
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id })).statusCode).toBe(201);
    tick();
    const s = await agentSock(bot);
    await subscribe(s, roomId);
    expect((await o.req("PATCH", `cards/${first.id}`, { version: 1, body: "FIRST-STAY edited" })).statusCode).toBe(200);
    const name = unique("Marker");
    expect((await o.req("PATCH", `columns/${board.columns[0].id}`, { name })).statusCode).toBe(200);
    await s.next((m) => m.event === "board.updated");
    expect(cardEvents(s, first.id)).toEqual([]);
    for (const f of s.raw) expect(f).not.toContain("FIRST-STAY");
    s.ws.close();
  });

  it("wait route and MCP reads: no hidden card's text, whatever the lines say; lines carry ids and fixed words", async () => {
    const w = await world();
    for (const s of Object.values(w.socks)) s.ws.close();
    const heads: Record<string, string> = {};
    for (const k of [w.ment, w.since]) {
      heads[k.key] = ((await bearer(k.key, "GET", `messages/wait?roomIds=${w.roomId}`)).json() as WaitResult).cursor;
    }
    tick(61_000); // past the skip window for the hidden card's created line
    expect((await w.o.req("POST", `cards/${w.hidden.id}/archive`)).statusCode).toBe(200); // a card.archived line
    await created(w.o, w.board.board.id, { title: "visible to since" });
    for (const k of [w.ment, w.since]) {
      const waited = await bearer(k.key, "GET", `messages/wait?cursor=${encodeURIComponent(heads[k.key])}&timeout=0&roomIds=${w.roomId}`);
      expect(waited.statusCode, waited.body).toBe(200);
      expect(waited.body).not.toContain("HIDE-ME");
      const read = await mcpCall(app, k.key, "read_messages", { roomId: w.roomId, limit: 50 });
      expect(read.isError, read.text).toBe(false);
      expect(read.text).not.toContain("HIDE-ME");
      const mw = await mcpCall(app, k.key, "wait_for_messages", { cursor: heads[k.key], timeoutSec: 0, roomIds: [w.roomId] });
      expect(mw.isError, mw.text).toBe(false);
      expect(mw.text).not.toContain("HIDE-ME");
      // Every system line an agent reads is a fixed sentence.
      for (const m of (waited.json() as WaitResult).messages) if (m.system) expect(m.body).toMatch(/^(board created|card #\d+ (created|archived))$/);
    }
    // The mentions agent: no card line names it, so its wait holds none of them.
    const mentWait = (await bearer(w.ment.key, "GET", `messages/wait?cursor=${encodeURIComponent(heads[w.ment.key])}&timeout=0&roomIds=${w.roomId}`)).json() as WaitResult;
    expect(mentWait.messages).toEqual([]);
  });

  it("notifications: a card's title and body that name agents and people notify nobody", async () => {
    const w = await world();
    for (const s of Object.values(w.socks)) s.ws.close();
    const text = `@${w.ment.agent.name} @${w.p.name} ${w.ment.agent.id} please look`;
    const c = await created(w.o, w.board.board.id, { title: text, body: text });
    expect((await w.o.req("PATCH", `cards/${c.id}`, { version: 1, body: `${text} again` })).statusCode).toBe(200);
    for (const k of [w.ment, w.since, w.full]) {
      const page = (await bearer(k.key, "GET", "notifications")).json() as NotificationsPage;
      expect(page.notifications, k.agent.name).toEqual([]);
    }
    expect(((await w.p.req("GET", "notifications")).json() as NotificationsPage).notifications).toEqual([]);
    expect((await bearer(w.ment.key, "GET", `cards/${c.id}`)).statusCode).toBe(404); // naming it opened nothing
  });
});
