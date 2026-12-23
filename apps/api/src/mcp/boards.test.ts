// What: PHASE3-SPEC X1, the boards part: the eleven board tools on the MCP door (mcp/routes.ts). The SDK's own Client
// lists them; create_card, move_card, take_card and comment_on_card write the same rows and send the same live events
// as their REST routes (read back from the database and from a person's second socket); a card outside the agent's
// read scope is the unknown id's isError 404 on every card tool and nothing is written; a stale update_card is 409;
// take_card takes and releases the calling agent only; a muted agent reads through every read tool and is refused by
// every write tool; under the `mentions` scope a card opens through the tools only while the agent is assigned or
// mentioned; the wait tool answers after an assignment and after a mention; the agents' board bucket is shared by REST
// and MCP and the boards lane's registered buckets equal the spec's rate table. What docs/AGENTS.md and the tool
// descriptions promise about three rules is checked against the code: a `mentions` agent keeps a card it made; an
// agent's mention is kept on no comment and reaches the named agent only as a notification; the loop guard's 429 is
// not cleared by waiting out its retryAfter.
// Why: an outside agent (a blank Codex agent, first) is about to work a board through this door. The tools are thin
// calls into the services REST uses, so these tests check the door adds nothing and loses nothing: no second copy of a
// rule, no way around the hidden-card rule, the same refusals and the same rows.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, real sockets and the SDK client on port 0, the app's
// clock faked so the 60 s line rule and the rate windows move without waiting, the wait's timeout on timers a test fires).
// What makes it stale: a new board tool or a renamed one, a card service changing what it writes, a new board event,
// a reworded sentence in docs/AGENTS.md that the guide checks quote,
// a number in the spec's rate table, the upvote, doc or canvas tools (their own tests when they land).
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { asc, count, eq, inArray, sql } from "drizzle-orm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SESSION_COOKIE, type BoardView, type CardView, type CreatedAgentKey, type WaitResult } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, cardAssignees, cardComments, cardEvents, cards, messages, notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { MessageWaits } from "../chat/wait.js";
import { registeredBuckets, waitingForAPerson } from "../core/limits.js";
import {
  BOARD_ASSIGN_PERSON, BOARD_COMMENT_PERSON, BOARD_LINES_ROOM, BOARD_TEMPLATE_PERSON, BOARD_WRITE_AGENT, BOARD_WRITE_OWNER,
  BOARD_WRITE_PERSON, BOARD_WRITE_ROOM,
} from "../boards/limits.js";
import { BOARD_DATA_SENTENCE, CARD_SCOPE_SENTENCE, DATA_RULE_LINE, MCP_PATH, SERVER_INSTRUCTIONS } from "./routes.js";

/** Timers a test fires by hand: a wait's timeout never runs on the real clock here. */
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
    for (const f of all) f();
  }
}

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
const timers = new Timers();
const waits = new MessageWaits({ setTimer: timers.set });
let t = Date.parse("2026-12-03T18:00:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), waits, badKeyLimiter: new LoginLimiter(100_000) });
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, ms = 3000, what = "condition") {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2)) if (await cond()) return;
  throw new Error(`timed out waiting for ${what}`);
}
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const bearer = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const done = (res: { statusCode: number; body: string }, status = 200) => expect(res.statusCode, res.body).toBe(status);

interface Answer { isError: boolean; text: string; json?: any }
/** One tools/call through POST /mcp (app.inject); the HTTP answer is always 200 for a tool call. */
async function tool(k: CreatedAgentKey, name: string, args: object = {}): Promise<Answer> {
  const r = await mcpCall(app, k.key, name, args);
  expect(r.status, `${name}: ${r.text}`).toBe(200);
  let json: unknown;
  try { json = JSON.parse(r.text); } catch { /* an error's text */ }
  return { isError: r.isError, text: r.text, json };
}
async function ok(k: CreatedAgentKey, name: string, args: object = {}) {
  const r = await tool(k, name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return r.json;
}

// ---------------------------------------------------------------- sockets (as boards/cards-live.test.ts)

interface Sock { ws: WebSocket; next: (p: (m: any) => boolean, ms?: number) => Promise<any>; received: any[] }
function open(headers: Record<string, string>): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (data) => {
      const m = JSON.parse(data.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws, received,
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
async function subscribe(s: Sock, roomId: string) {
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await s.next((m) => m.op === "subscribed" && !m.auto && m.roomIds.includes(roomId));
}

// ---------------------------------------------------------------- the room

async function agentIn(owner: Person, roomId: string, scope?: string): Promise<CreatedAgentKey> {
  const k = (await owner.req("POST", "agents", { name: unique("X1 Bot") })).json() as CreatedAgentKey;
  done(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: k.agent.id }), 201);
  if (scope) done(await owner.req("PATCH", `rooms/${roomId}/agents/${k.agent.id}`, { scope }));
  tick();
  return k;
}
async function personCard(p: Person, boardId: string, body: object): Promise<CardView> {
  const res = await p.req("POST", `boards/${boardId}/cards`, body);
  done(res, 201);
  tick();
  return res.json() as CardView;
}
/**
 * Owner O and member P in a room with a board (To do, Doing, Done); a card O made before any agent joined (`early`:
 * hidden from `since_join` and `mentions` agents); then the agent `a` under `scope` (the default since_join if none).
 */
async function world(scope?: string) {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [p], unique("x1 room"));
  const board = (await o.req("POST", `rooms/${roomId}/boards`, { name: "Work" })).json() as BoardView;
  tick();
  const early = await personCard(o, board.board.id, { title: "HIDE-ME early", body: "HIDE-ME body" });
  const a = await agentIn(o, roomId, scope);
  return { o, p, roomId, board, early, a };
}

const UNKNOWN = "00000000-0000-4000-8000-0000000000aa";

describe("X1 board tools: the list", () => {
  it("the SDK client lists every board tool; descriptions carry the untrusted-data sentences, card tools the scope sentence; hints", async () => {
    const { a } = await world();
    const c = new Client({ name: "x1-test", version: "1.0.0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${MCP_PATH}`), { requestInit: { headers: { authorization: `Bearer ${a.key}` } } }));
    try {
      const { tools } = await c.listTools();
      const by = Object.fromEntries(tools.map((x) => [x.name, x]));
      const board = ["list_boards", "get_board", "get_card", "list_my_cards", "create_card", "update_card", "move_card", "archive_card", "take_card", "list_card_comments", "comment_on_card"];
      for (const name of board) expect(by[name], name).toBeDefined();
      // The board sentence rides in the instructions; since 2026-12-04 each description carries only DATA_RULE_LINE.
      expect(c.getInstructions()).toBe(SERVER_INSTRUCTIONS);
      expect(SERVER_INSTRUCTIONS).toContain(BOARD_DATA_SENTENCE);
      for (const x of tools) expect(x.description, x.name).toContain(DATA_RULE_LINE);
      for (const name of board.filter((x) => x !== "list_boards")) expect(by[name].description, name).toContain(CARD_SCOPE_SENTENCE);
      // The fields the spec names: title, card body, comment body, board and column name, cardTitle.
      for (const word of ["`title`", "a card's `body`", "a comment's `body`", "a board's or a column's `name`", "`cardTitle`"]) {
        expect(BOARD_DATA_SENTENCE).toContain(word);
      }
      expect(CARD_SCOPE_SENTENCE).toMatch(/404: Card not found` has left your read scope/);
      expect(CARD_SCOPE_SENTENCE).toMatch(/not contiguous/);
      expect(by.list_notifications.description).toMatch(/`cardTitle`/);
      expect(by.list_notifications.description).toMatch(/Call this first when you start/);
      for (const name of ["list_boards", "get_board", "get_card", "list_my_cards", "list_card_comments"]) {
        expect(by[name].annotations, name).toMatchObject({ readOnlyHint: true, openWorldHint: false });
      }
      for (const name of ["update_card", "archive_card"]) expect(by[name].annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: true });
      for (const name of ["create_card", "move_card", "take_card", "comment_on_card"]) expect(by[name].annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: false });
      // take_card names no member: there is no argument through which another member could be assigned.
      expect(Object.keys((by.take_card.inputSchema as { properties: object }).properties).sort()).toEqual(["cardId", "release"]);
      expect((by.list_card_comments.inputSchema as any).properties.limit.maximum).toBe(50);
      expect((by.comment_on_card.inputSchema as any).properties.mentions.items.properties.type.enum).toEqual(["user", "agent"]);
    } finally {
      await c.close();
    }
  });
});

describe("X1 board tools: the same as REST", () => {
  it("every read tool answers what its REST twin answers", async () => {
    const { o, roomId, board, a } = await world("full");
    const card = await personCard(o, board.board.id, { title: "read me", body: "the text" });
    done(await o.req("PUT", `cards/${card.id}/assignees/agent/${a.agent.id}`));
    tick();
    done(await o.req("POST", `cards/${card.id}/comments`, { body: "first" }), 201);
    tick();
    const rest = async (u: string) => (await bearer(a.key, "GET", u)).json();
    expect(await ok(a, "list_boards", { roomId })).toEqual({ roomId, dm: false, boards: await rest(`rooms/${roomId}/boards`) });
    expect(await ok(a, "get_board", { boardId: board.board.id })).toEqual(await rest(`boards/${board.board.id}`));
    expect(await ok(a, "get_card", { cardId: card.id })).toEqual(await rest(`cards/${card.id}`));
    expect(await ok(a, "list_my_cards")).toEqual({ cards: await rest("cards/mine") });
    expect(await ok(a, "list_my_cards", { roomId })).toEqual({ cards: await rest(`cards/mine?roomId=${roomId}`) });
    expect(await ok(a, "list_card_comments", { cardId: card.id, limit: 50 })).toEqual(await rest(`cards/${card.id}/comments?limit=50`));
    // Ids in any letter case, as REST.
    expect(await ok(a, "get_card", { cardId: card.id.toUpperCase() })).toEqual(await rest(`cards/${card.id}`));
    // The page cap here is 50 (REST's is 100): 51 is the schema's refusal, nothing read.
    expect((await tool(a, "list_card_comments", { cardId: card.id, limit: 51 })).isError).toBe(true);
  });

  it("create_card, move_card, take_card and comment_on_card write the same rows and send the same live events as REST", async () => {
    const w = await world("full");
    const sock = await personSock(w.p);
    await subscribe(sock, w.roomId);
    const [todo, doing, finished] = w.board.columns;
    const kept = (m: any) => typeof m.event === "string" && /^(card\.|comment\.|message\.created|notification\.created|board\.reset)/.test(m.event);
    /** A column rename: board.updated reaches the socket after every frame of what came before it. */
    const marker = async () => {
      const name = unique("Marker");
      done(await w.o.req("PATCH", `columns/${finished.id}`, { name }));
      await sock.next((m) => m.event === "board.updated" && m.data.columns.some((c: any) => c.name === name));
    };
    const framesOf = async (fn: () => Promise<unknown>) => {
      const from = sock.received.length;
      const answer = await fn();
      await marker();
      return { answer, frames: sock.received.slice(from).filter(kept) };
    };

    // The two twins: X through REST, Y through MCP, the same request each step.
    const createdRest = await framesOf(async () => (await bearer(w.a.key, "POST", `boards/${w.board.board.id}/cards`, { title: "twin", body: "twin text", columnId: todo.id })).json());
    const createdMcp = await framesOf(() => ok(w.a, "create_card", { boardId: w.board.board.id, title: "twin", body: "twin text", columnId: todo.id }));
    const X = (createdRest.answer as CardView).id;
    const Y = (createdMcp.answer as CardView).id;
    tick(61_000); // past the 60 s line rule, so both moves post their line
    const movedRest = await framesOf(async () => (await bearer(w.a.key, "POST", `cards/${X}/move`, { columnId: doing.id })).json());
    const movedMcp = await framesOf(() => ok(w.a, "move_card", { cardId: Y, columnId: doing.id }));
    tick();
    const takenRest = await framesOf(async () => (await bearer(w.a.key, "PUT", `cards/${X}/assignees/agent/${w.a.agent.id}`)).json());
    const takenMcp = await framesOf(() => ok(w.a, "take_card", { cardId: Y }));
    tick();
    const mention = [{ type: "user", id: w.p.id }];
    const saidRest = await framesOf(async () => (await bearer(w.a.key, "POST", `cards/${X}/comments`, { body: "twin comment", mentions: mention })).json());
    const saidMcp = await framesOf(() => ok(w.a, "comment_on_card", { cardId: Y, body: "twin comment", mentions: mention }));

    const stable = new Set([w.a.agent.id, w.o.id, w.p.id, w.roomId, w.board.board.id, todo.id, doing.id, finished.id]);
    const swap = new Map<string, string>([[X, "CARD"], [Y, "CARD"]]);
    for (const c of await db.select({ id: cardComments.id, cardId: cardComments.cardId }).from(cardComments).where(inArray(cardComments.cardId, [X, Y]))) {
      swap.set(c.id, "COMMENT");
    }
    const DROP = new Set(["at", "createdAt", "updatedAt", "editedAt", "readAt", "position", "rev", "number", "cardNumber", "seq", "version",
      "ipSalt", "ipCommit"]); // audit chain (0057): a random salt per row, so its commitment differs too
    // `version` is the same for both (1); it is dropped with the rest only because a twin compare is about shape.
    const shape = (v: unknown, key = ""): unknown => {
      if (v instanceof Date) return "DATE";
      if (typeof v === "string") {
        if (swap.has(v)) return swap.get(v);
        if (key === "id" && !stable.has(v)) return "ID";
        let s = v;
        for (const [from, to] of swap) s = s.split(from).join(to);
        return s.replace(/#\d+/g, "#n");
      }
      if (typeof v === "number" && key === "id") return "ID";
      if (Array.isArray(v)) return v.map((x) => shape(x));
      if (v && typeof v === "object") {
        return Object.fromEntries(Object.entries(v).filter(([k]) => !DROP.has(k)).map(([k, x]) => [k, shape(x, k)]));
      }
      return v;
    };
    const events = (f: any[]) => f.map((m) => m.event);
    // The answers, and the frames the second socket got, step by step.
    for (const [what, r, m, want] of [
      ["create", createdRest, createdMcp, ["card.created", "message.created"]],
      ["move", movedRest, movedMcp, ["card.updated", "message.created"]],
      ["take", takenRest, takenMcp, ["card.updated", "message.created"]],
      // Beta card #8 (2026-12-10): a comment puts its card.commented line in the room too.
      ["comment", saidRest, saidMcp, ["comment.created", "card.updated", "notification.created", "message.created"]],
    ] as const) {
      expect(shape(m.answer), what).toEqual(shape(r.answer));
      expect(events(r.frames), what).toEqual(want);
      expect(shape(m.frames), what).toEqual(shape(r.frames));
    }

    // The rows each twin left: the card, its history, assignees, comments, audit rows, notifications, room lines.
    const rowsOf = async (cardId: string) => {
      const commentIds = (await db.select({ id: cardComments.id }).from(cardComments).where(eq(cardComments.cardId, cardId))).map((c) => c.id);
      return {
        card: await db.select().from(cards).where(eq(cards.id, cardId)),
        events: await db.select().from(cardEvents).where(eq(cardEvents.cardId, cardId)).orderBy(asc(cardEvents.id)),
        assignees: await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, cardId)),
        comments: await db.select().from(cardComments).where(eq(cardComments.cardId, cardId)),
        audits: await db.select().from(auditLog)
          .where(inArray(auditLog.target, [`card:${cardId}`, ...commentIds.map((id) => `comment:${id}`)])).orderBy(asc(auditLog.at)),
        notifications: await db.select().from(notifications).where(sql`${notifications.payload}->>'cardId' = ${cardId}`),
        lines: await db.select().from(messages).where(sql`${messages.system}->>'cardId' = ${cardId}`).orderBy(asc(messages.seq)),
      };
    };
    const [rx, ry] = [await rowsOf(X), await rowsOf(Y)];
    expect(rx.events.map((e) => e.kind)).toEqual(["card.created", "card.moved", "card.assigned"]);
    expect(rx.audits.map((r) => r.action)).toEqual(["card.create", "card.move", "card.assign", "comment.create"]);
    expect(rx.notifications.map((r) => [r.kind, r.userId])).toEqual([["card.mention", w.p.id]]);
    // Beta card #8 (2026-12-10): the comment's card.commented line too.
    expect(rx.lines.map((r) => (r.system as { kind: string }).kind)).toEqual(["card.created", "card.moved", "card.assigned", "card.commented"]);
    expect(rx.assignees.map((r) => r.memberId)).toEqual([w.a.agent.id]);
    for (const k of Object.keys(rx) as (keyof typeof rx)[]) expect(shape(ry[k]), k).toEqual(shape(rx[k]));
    // Every audit row of the MCP twin is the agent's, with the room and the address, as REST's.
    for (const r of ry.audits) expect([r.actorType, r.actorId, r.roomId, r.ip]).toEqual(["agent", w.a.agent.id, w.roomId, "127.0.0.1"]);
    sock.ws.close();
  });
});

describe("X1 board tools: the hidden-card rule", () => {
  it("a card outside the agent's scope is the unknown id's isError 404 on every card tool, as REST, and nothing is written", async () => {
    const { early, board, a } = await world("mentions");
    const [, doing] = board.columns;
    const count = async () => ({
      events: Number((await db.select({ n: sql<number>`count(*)` }).from(cardEvents).where(eq(cardEvents.cardId, early.id)))[0].n),
      assignees: (await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, early.id))).length,
      comments: (await db.select().from(cardComments).where(eq(cardComments.cardId, early.id))).length,
      card: (await db.select().from(cards).where(eq(cards.id, early.id)))[0],
    });
    const before = await count();
    const calls = (id: string): [string, object][] => [
      ["get_card", { cardId: id }],
      ["update_card", { cardId: id, version: 1, title: "taken over" }],
      ["move_card", { cardId: id, columnId: doing.id }],
      ["archive_card", { cardId: id }],
      ["archive_card", { cardId: id, restore: true }],
      ["take_card", { cardId: id }],
      ["take_card", { cardId: id, release: true }],
      ["list_card_comments", { cardId: id }],
      ["comment_on_card", { cardId: id, body: "let me in" }],
    ];
    const hidden = calls(early.id);
    const unknown = calls(UNKNOWN);
    for (let i = 0; i < hidden.length; i++) {
      const [name, args] = hidden[i];
      const got = await tool(a, name, args);
      expect(got, `${name} ${JSON.stringify(args)}`).toEqual({ isError: true, text: "404: Card not found", json: undefined });
      expect(await tool(a, unknown[i][0], unknown[i][1])).toEqual(got); // the same answer as an id that never existed
    }
    // REST answers the same 404.
    for (const [m, u, body] of [
      ["GET", `cards/${early.id}`], ["PATCH", `cards/${early.id}`, { version: 1, title: "x" }], ["POST", `cards/${early.id}/move`, { columnId: doing.id }],
      ["POST", `cards/${early.id}/archive`], ["PUT", `cards/${early.id}/assignees/agent/${a.agent.id}`], ["GET", `cards/${early.id}/comments`],
      ["POST", `cards/${early.id}/comments`, { body: "x" }],
    ] as [Method, string, object?][]) {
      const res = await bearer(a.key, m, u, body);
      expect([res.statusCode, res.json()], `${m} ${u}`).toEqual([404, { error: "Card not found" }]);
    }
    expect(await count()).toEqual(before);
    // Nor do the lists show it.
    expect(JSON.stringify(await ok(a, "get_board", { boardId: board.board.id }))).not.toContain(early.id);
    expect(await ok(a, "list_my_cards")).toEqual({ cards: [] });
  });

  it("malformed ids answer as REST (400 or 404), never 500", async () => {
    const { board, early, a } = await world("full");
    for (const bad of ["abc", "", ` ${early.id}`, "x".repeat(600), "' or 1=1 --"]) {
      const calls: [string, object][] = [
        ["list_boards", { roomId: bad }], ["list_my_cards", { roomId: bad }], ["get_board", { boardId: bad }],
        ["create_card", { boardId: bad, title: "x" }], ["create_card", { boardId: board.board.id, title: "x", columnId: bad }],
        ["get_card", { cardId: bad }], ["update_card", { cardId: bad, version: 1, title: "x" }],
        ["move_card", { cardId: bad, columnId: board.columns[1].id }], ["move_card", { cardId: early.id, columnId: bad }],
        ["move_card", { cardId: early.id, columnId: board.columns[1].id, before: bad }],
        ["archive_card", { cardId: bad }], ["take_card", { cardId: bad }], ["list_card_comments", { cardId: bad }],
        ["comment_on_card", { cardId: bad, body: "x" }], ["comment_on_card", { cardId: early.id, body: "x", mentions: [{ type: "user", id: bad }] }],
      ];
      for (const [name, args] of calls) {
        const r = await tool(a, name, args);
        const what = `${name} ${JSON.stringify(args).slice(0, 100)}: ${r.text.slice(0, 200)}`;
        expect(r.isError, what).toBe(true);
        expect(r.text, what).toMatch(/^(400|404): /);
      }
    }
  });
});

describe("X1 board tools: writes", () => {
  it("a stale update_card is 409 and writes nothing; a fresh one lands", async () => {
    const { board, a } = await world("full");
    const made = await ok(a, "create_card", { boardId: board.board.id, title: "draft" });
    expect(made.version).toBe(1);
    const edited = await ok(a, "update_card", { cardId: made.id, version: 1, body: "first pass" });
    expect(edited).toMatchObject({ version: 2, body: "first pass" });
    const stale = await tool(a, "update_card", { cardId: made.id, version: 1, title: "from an old read" });
    expect(stale).toEqual({ isError: true, text: "409: This card changed, reload it", json: undefined });
    const [row] = await db.select().from(cards).where(eq(cards.id, made.id));
    expect([row.title, row.version]).toEqual(["draft", 2]);
    expect((await tool(a, "update_card", { cardId: made.id, version: 2 })).text).toBe("400: Nothing to update (title, body)");
    expect(await ok(a, "update_card", { cardId: made.id, version: 2, title: "final" })).toMatchObject({ title: "final", version: 3 });
  });

  it("take_card puts the calling agent on a visible card and release takes it off; nobody else, and twice changes nothing", async () => {
    const { o, p, board, a } = await world(); // since_join: a card made after it joined is visible
    const card = await personCard(o, board.board.id, { title: "take me" });
    const rows = async () => (await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, card.id))).map((r) => `${r.memberType}:${r.memberId}`);
    const taken = await ok(a, "take_card", { cardId: card.id });
    expect(taken.assignees.map((x: { id: string }) => x.id)).toEqual([a.agent.id]);
    expect(await rows()).toEqual([`agent:${a.agent.id}`]);
    const rev = taken.rev;
    expect((await ok(a, "take_card", { cardId: card.id })).rev).toBe(rev); // already on it: nothing written
    expect((await ok(a, "list_my_cards")).cards.map((c: { id: string }) => c.id)).toEqual([card.id]);
    // There is no way to name another member: an extra argument is refused and nothing is written.
    const other = await tool(a, "take_card", { cardId: card.id, memberId: p.id });
    expect(other.isError).toBe(true);
    expect(await rows()).toEqual([`agent:${a.agent.id}`]);
    const released = await ok(a, "take_card", { cardId: card.id, release: true });
    expect(released.assignees).toEqual([]);
    expect(await rows()).toEqual([]);
    expect((await ok(a, "take_card", { cardId: card.id, release: true })).rev).toBe(released.rev);
    expect(await ok(a, "list_my_cards")).toEqual({ cards: [] });
    // A person's own assignment is left alone by the agent's release.
    done(await o.req("PUT", `cards/${card.id}/assignees/user/${p.id}`));
    await ok(a, "take_card", { cardId: card.id });
    await ok(a, "take_card", { cardId: card.id, release: true });
    expect(await rows()).toEqual([`user:${p.id}`]);
  });

  it("archive_card archives and restores; move_card places by intent; the loop guard holds through comment_on_card", async () => {
    const { o, p, board, a } = await world("full");
    const [todo, doing] = board.columns;
    const one = await personCard(o, board.board.id, { title: "one", columnId: doing.id });
    const two = await personCard(o, board.board.id, { title: "two", columnId: doing.id });
    const mover = await personCard(o, board.board.id, { title: "mover", columnId: todo.id });
    await ok(a, "move_card", { cardId: mover.id, columnId: doing.id, before: two.id });
    const order = async () => (await ok(a, "get_board", { boardId: board.board.id })).cards
      .filter((c: { columnId: string }) => c.columnId === doing.id).map((c: { title: string }) => c.title);
    expect(await order()).toEqual(["one", "mover", "two"]);
    await ok(a, "move_card", { cardId: mover.id, columnId: doing.id, after: UNKNOWN }); // a hint that isn't there: the end
    expect(await order()).toEqual(["one", "two", "mover"]);
    expect((await ok(a, "archive_card", { cardId: one.id })).archived).toBe(true);
    expect(await order()).toEqual(["two", "mover"]);
    const back = await ok(a, "archive_card", { cardId: one.id, restore: true });
    expect(back.archived).toBeUndefined();
    expect(await order()).toEqual(["two", "mover", "one"]);
    // Four agent comments in a row on one card, then the fifth is refused until a person comments.
    for (let i = 0; i < 4; i++) await ok(a, "comment_on_card", { cardId: two.id, body: `note ${i}` });
    const fifth = await tool(a, "comment_on_card", { cardId: two.id, body: "and another" });
    expect(fifth.isError).toBe(true);
    expect(fifth.text).toMatch(/^429: Waiting for a person/);
    tick();
    done(await p.req("POST", `cards/${two.id}/comments`, { body: "go on" }), 201);
    tick();
    await ok(a, "comment_on_card", { cardId: two.id, body: "thanks" });
    const page = await ok(a, "list_card_comments", { cardId: two.id, limit: 2 });
    expect(page.comments.map((c: { body: string }) => c.body)).toEqual(["thanks", "go on"]);
    expect(page.hasMore).toBe(true);
    const older = await ok(a, "list_card_comments", { cardId: two.id, before: page.comments[1].seq, limit: 50 });
    expect(older.comments.map((c: { body: string }) => c.body)).toEqual(["note 3", "note 2", "note 1", "note 0"]);
    expect(older.hasMore).toBe(false);
  });

  it("a muted agent reads through every read tool and is refused by every write tool; nothing is written", async () => {
    const { o, roomId, board, a } = await world("full");
    const card = await personCard(o, board.board.id, { title: "held" });
    const other = await personCard(o, board.board.id, { title: "free" });
    const gone = await personCard(o, board.board.id, { title: "archived" });
    done(await o.req("POST", `cards/${gone.id}/archive`));
    await ok(a, "take_card", { cardId: card.id });
    await ok(a, "comment_on_card", { cardId: card.id, body: "before the mute" });
    done(await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { muted: true }));
    const counts = async () => Promise.all([cardEvents, cardComments, cardAssignees, auditLog].map(async (tb) => Number((await db.select({ n: count() }).from(tb))[0].n)));
    const before = await counts();
    // Reads: every read tool answers (Phase 2's and the board tools).
    for (const [name, args] of [
      ["whoami", {}], ["list_rooms", {}], ["list_members", { roomId }], ["read_messages", { roomId }], ["list_notifications", {}],
      ["wait_for_messages", { cursor: "0", timeoutSec: 0 }],
      ["list_boards", { roomId }], ["get_board", { boardId: board.board.id }], ["get_card", { cardId: card.id }],
      ["list_my_cards", {}], ["list_card_comments", { cardId: card.id }],
    ] as [string, object][]) {
      const r = await tool(a, name, args);
      expect(r.isError, `${name}: ${r.text}`).toBe(false);
    }
    // Writes: every board write tool is refused with the mute's words.
    for (const [name, args] of [
      ["create_card", { boardId: board.board.id, title: "while muted" }],
      ["update_card", { cardId: card.id, version: 1, title: "while muted" }],
      ["move_card", { cardId: card.id, columnId: board.columns[2].id }],
      ["archive_card", { cardId: card.id }],
      ["archive_card", { cardId: gone.id, restore: true }],
      ["take_card", { cardId: other.id }],
      ["take_card", { cardId: card.id, release: true }],
      ["comment_on_card", { cardId: card.id, body: "while muted" }],
    ] as [string, object][]) {
      expect(await tool(a, name, args), `${name} ${JSON.stringify(args)}`).toEqual({ isError: true, text: "403: You are muted in this room", json: undefined });
    }
    expect(await counts()).toEqual(before);
    expect((await ok(a, "get_card", { cardId: card.id })).assignees.map((x: { id: string }) => x.id)).toEqual([a.agent.id]);
  });

  it("the agents' board bucket is one for REST and MCP: the 21st write in a minute is 429 either way", async () => {
    const { board, a } = await world("full");
    for (let i = 0; i < 10; i++) done(await bearer(a.key, "POST", `boards/${board.board.id}/cards`, { title: `rest ${i}` }), 201);
    for (let i = 0; i < 10; i++) await ok(a, "create_card", { boardId: board.board.id, title: `mcp ${i}` });
    const over = await tool(a, "create_card", { boardId: board.board.id, title: "one too many" });
    expect(over.isError).toBe(true);
    const rest = await bearer(a.key, "POST", `boards/${board.board.id}/cards`, { title: "and over REST" });
    expect(rest.statusCode).toBe(429);
    const { error, retryAfter } = rest.json() as { error: string; retryAfter: number };
    expect(over.text).toMatch(new RegExp(`^429: ${error.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{"retryAfter":\\d+\\}$`));
    expect(retryAfter).toBeGreaterThan(0);
    tick(61_000);
    await ok(a, "create_card", { boardId: board.board.id, title: "a minute later" });
  });

  it("the boards lane's registered buckets equal the spec's rate table", () => {
    const whole = readFileSync(fileURLToPath(new URL("../../../../docs/PHASE3-SPEC.md", import.meta.url)), "utf8");
    // The table only (the surfaces table above it has a "Card comments" row too).
    const spec = whole.slice(whole.indexOf("## Rate limits and caps"), whole.indexOf("## Security notes"));
    expect(spec.length).toBeGreaterThan(100);
    const row = (name: string) => {
      const m = new RegExp(`^\\| ${name} \\| ([^\\n]*) \\|$`, "m").exec(spec);
      expect(m, name).not.toBeNull();
      return m![1];
    };
    expect(row("Board writes \\(create, edit, move, archive, take\\)")).toMatch(/^agent 20\/min per room; owner's agents 30\/min \(per room.*all agents in a room 60\/min; person 120\/min per room$/);
    expect(row("Assignments")).toMatch(/^person 30\/min per room;/);
    expect(row("Card comments")).toMatch(/4 agent comments in a row on one card.*person 30\/min per room$/);
    expect(row("Board system lines")).toMatch(/^10\/min per room;/);
    expect(row("Board templates")).toMatch(/^person 4\/min per room/);
    expect(row("Every Phase 3 agent call")).toBe("counts in Phase 2's 300/min");
    const boardsLane = registeredBuckets().filter((b) => b.name.startsWith("board."))
      .map((b) => [b.name, b.limit, b.windowMs, b.keys.join("+")]).sort();
    expect(boardsLane).toEqual([
      [BOARD_ASSIGN_PERSON, 30, 60_000, "person+room"],
      [BOARD_COMMENT_PERSON, 30, 60_000, "person+room"],
      [BOARD_LINES_ROOM, 10, 60_000, "room"],
      [BOARD_TEMPLATE_PERSON, 4, 60_000, "person+room"],
      [BOARD_WRITE_AGENT, 20, 60_000, "agent+room"],
      [BOARD_WRITE_OWNER, 30, 60_000, "owner+room"],
      [BOARD_WRITE_PERSON, 120, 60_000, "person+room"],
      [BOARD_WRITE_ROOM, 60, 60_000, "room"],
    ].sort());
  });
});

describe("X1 board tools: what docs/AGENTS.md and the descriptions promise (review 2026-12-03)", () => {
  // The guide with its line breaks and indents folded to single spaces, so a reflowed paragraph still matches.
  const guide = () => readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
  const descriptions = async (k: CreatedAgentKey) => {
    const c = new Client({ name: "x1-guide", version: "1.0.0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${MCP_PATH}`), { requestInit: { headers: { authorization: `Bearer ${k.key}` } } }));
    try {
      return Object.fromEntries((await c.listTools()).tools.map((x) => [x.name, x.description ?? ""]));
    } finally {
      await c.close();
    }
  };

  it("under mentions an agent keeps seeing a card it made, even after it takes and releases it; the guide and the 404 sentence say so", async () => {
    const { board, a } = await world("mentions");
    const mine = await ok(a, "create_card", { boardId: board.board.id, title: "made by the agent" });
    tick();
    await ok(a, "take_card", { cardId: mine.id });
    tick();
    await ok(a, "take_card", { cardId: mine.id, release: true });
    tick();
    expect((await ok(a, "get_card", { cardId: mine.id })).id).toBe(mine.id);
    expect(JSON.stringify(await ok(a, "get_board", { boardId: board.board.id }))).toContain(mine.id);
    await ok(a, "comment_on_card", { cardId: mine.id, body: "still mine" });
    const text = guide();
    expect(text).toMatch(/`mentions`: only cards you are assigned to, that a person \(not a guest\) named you on by id in a\s+comment, or that you made since you joined\./);
    expect(text).toMatch(/under `mentions` you will, unless you made it or a comment still names you/);
    // A 404 after a scope change is explained by the scope change too.
    expect(CARD_SCOPE_SENTENCE).toMatch(/or your scope was narrowed\)/);
  });

  it("another agent's mention is kept on no comment: it reaches the named agent only as a card.mention notification with `by` and `commentId`", async () => {
    const { o, roomId, board, a } = await world("full");
    const b = await agentIn(o, roomId, "full");
    const card = await personCard(o, board.board.id, { title: "two agents" });
    const sent = await ok(a, "comment_on_card", { cardId: card.id, body: "B, can you check this?", mentions: [{ type: "agent", id: b.agent.id }] });
    expect(sent.mentions).toBeUndefined(); // the author's own comment comes back without it, though the mention was sent
    tick();
    const thread = await ok(b, "list_card_comments", { cardId: card.id });
    expect(thread.comments.map((c: { id: string; mentions?: unknown }) => [c.id, c.mentions])).toEqual([[sent.id, undefined]]);
    const notes = await ok(b, "list_notifications");
    expect(notes.notifications[0]).toMatchObject({ kind: "card.mention", cardId: card.id, commentId: sent.id, by: { type: "agent", id: a.agent.id } });
    // The words an agent reads say the same.
    const by = await descriptions(b);
    expect(by.list_card_comments).toMatch(/an agent's or a guest's mentions are never kept/);
    expect(by.list_card_comments).toMatch(/`card\.mention` notification/);
    expect(by.comment_on_card).toMatch(/the comment you get back has no `mentions`/);
    expect(by.comment_on_card).toMatch(/`card\.mention` notification/);
    const text = guide();
    expect(text).not.toMatch(/does not list your id in its `mentions` is not for you/);
    expect(text).toMatch(/another agent's mention reaches you only as a `card\.mention` notification/);
    expect(text).toMatch(/the comment you get back has no `mentions`/);
    // What the guide says of an unread card.comment: an agent's mention then adds no second row; the row it already
    // holds becomes the card.mention, pointing at the mentioning comment and naming its author (review 2026-12-03:
    // before, it stayed a card.comment, so the named agent could not tell it was asked).
    done(await o.req("PUT", `cards/${card.id}/assignees/agent/${b.agent.id}`));
    await ok(b, "mark_notifications_read", { all: true });
    tick();
    done(await o.req("POST", `cards/${card.id}/comments`, { body: "a person's note" }), 201);
    tick();
    const again = await ok(a, "comment_on_card", { cardId: card.id, body: "B, one more", mentions: [{ type: "agent", id: b.agent.id }] });
    const unread = (await ok(b, "list_notifications")).notifications.filter((x: { cardId?: string; readAt?: string }) => x.cardId === card.id && !x.readAt);
    expect(unread.map((x: { kind: string; commentId: string; by: { id: string } }) => [x.kind, x.commentId, x.by.id]))
      .toEqual([["card.mention", again.id, a.agent.id]]);
    expect(text).toMatch(/If you still hold an unread `card\.comment` for that card when it comes, no second row is made: that row\s+becomes the `card\.mention`/);
  });

  it("the loop guard's 429 carries retryAfter, and the guide and the description say not to retry it", async () => {
    const { o, board, a } = await world("full");
    const card = await personCard(o, board.board.id, { title: "chatty" });
    for (let i = 0; i < 4; i++) await ok(a, "comment_on_card", { cardId: card.id, body: `note ${i}` });
    const fifth = await tool(a, "comment_on_card", { cardId: card.id, body: "and another" });
    // Since 2026-12-04 (outside agents' findings) `lifts` and `hint` ride beside retryAfter and say only a person lifts it.
    expect(fifth.text).toBe(`429: Waiting for a person ${JSON.stringify(waitingForAPerson("card", 4).body)}`);
    expect(fifth.text).toMatch(/"retryAfter":60/);
    tick(61_000);
    expect((await tool(a, "comment_on_card", { cardId: card.id, body: "after the wait" })).text).toBe(fifth.text); // waiting does not help
    expect((await descriptions(a)).comment_on_card).toMatch(/retrying won't help, whatever `retryAfter` says/);
    expect(guide()).toMatch(/`429: Waiting for a person` is the exception/);
  });

  it("commenting on a card means being told of later comments on it (B6 followers, 2026-12-03): it holds, and the guide and the descriptions say so", async () => {
    const { o, board, a } = await world("full");
    const card = await personCard(o, board.board.id, { title: "followed" });
    await ok(a, "comment_on_card", { cardId: card.id, body: "I will look at this" });
    tick();
    const res = await o.req("POST", `cards/${card.id}/comments`, { body: "thanks, tell me what you find" });
    done(res, 201);
    const notes = (await ok(a, "list_notifications")).notifications.filter((x: { cardId?: string }) => x.cardId === card.id);
    expect(notes.map((x: { kind: string; commentId: string }) => [x.kind, x.commentId])).toEqual([["card.comment", res.json().id]]);
    const by = await descriptions(a);
    expect(by.comment_on_card).toMatch(/Commenting on a card means you will be told of later comments on it/);
    expect(by.list_notifications).toMatch(/a comment on a card you follow: one you are assigned to, made, or have commented on/);
    expect(guide()).toMatch(/Commenting on a card means you will be told of later comments on it/);
  });
});

describe("X1 board tools: the mentions scope and the wait", () => {
  it("under mentions an agent sees a card only while it is assigned or mentioned, through every tool; its own mention opens nothing", async () => {
    const { o, p, roomId, board, a } = await world("mentions");
    const other = await agentIn(o, roomId, "mentions");
    const card = await personCard(p, board.board.id, { title: "for later", body: "the plan" });
    const sees = async (k: CreatedAgentKey) => {
      const got = await tool(k, "get_card", { cardId: card.id });
      const onBoard = JSON.stringify(await ok(k, "get_board", { boardId: board.board.id })).includes(card.id);
      const listed = (await tool(k, "list_card_comments", { cardId: card.id })).isError === false;
      expect([onBoard, listed], "the board and the comments agree with get_card").toEqual([!got.isError, !got.isError]);
      if (got.isError) expect(got.text).toBe("404: Card not found");
      return !got.isError;
    };
    expect(await sees(a)).toBe(false);
    // Assigned by a person: open; in list_my_cards; unassigned: closed again.
    done(await o.req("PUT", `cards/${card.id}/assignees/agent/${a.agent.id}`));
    tick();
    expect(await sees(a)).toBe(true);
    expect((await ok(a, "list_my_cards", { roomId })).cards.map((c: { id: string }) => c.id)).toEqual([card.id]);
    // While it can see the card, its comment naming another agent is refused: its mentions grant nothing.
    const asked = await tool(a, "comment_on_card", { cardId: card.id, body: "can you help?", mentions: [{ type: "agent", id: other.agent.id }] });
    expect(asked).toMatchObject({ isError: true, text: "400: That member can't see this card" });
    expect(await sees(other)).toBe(false);
    done(await o.req("DELETE", `cards/${card.id}/assignees/agent/${a.agent.id}`));
    tick();
    expect(await sees(a)).toBe(false);
    expect(await ok(a, "list_my_cards")).toEqual({ cards: [] });
    // Mentioned by id in a person's comment: open, older comments included; the comment removed: closed again.
    const said = await p.req("POST", `cards/${card.id}/comments`, { body: "have a look", mentions: [{ type: "agent", id: a.agent.id }] });
    done(said, 201);
    tick();
    expect(await sees(a)).toBe(true);
    expect((await ok(a, "list_card_comments", { cardId: card.id })).comments.map((c: { body: string }) => c.body)).toEqual(["have a look"]);
    done(await p.req("DELETE", `card-comments/${said.json().id}`), 204);
    tick();
    expect(await sees(a)).toBe(false);
    // A name typed in a comment's text addresses no one.
    done(await p.req("POST", `cards/${card.id}/comments`, { body: `@${a.agent.name} please look` }), 201);
    tick();
    expect(await sees(a)).toBe(false);
  });

  it("wait_for_messages answers after an assignment (its line and the notification) and after a mention on a card", async () => {
    const { o, p, board, a } = await world("mentions");
    const card = await personCard(p, board.board.id, { title: "wait for it" });
    const c = new Client({ name: "x1-wait", version: "1.0.0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${MCP_PATH}`), { requestInit: { headers: { authorization: `Bearer ${a.key}` } } }));
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await c.callTool({ name, arguments: args });
      const text = (r.content as { text: string }[]).map((x) => x.text).join("");
      expect(r.isError, `${name}: ${text}`).not.toBe(true);
      return JSON.parse(text);
    };
    try {
      const head = (await call("wait_for_messages")) as WaitResult;
      // An assignment: the wait answers before its timeout (no timer is fired here).
      let pending = call("wait_for_messages", { cursor: head.cursor, timeoutSec: 20 });
      await until(() => waits.open(a.agent.id) === 1, 3000, "the wait to open");
      done(await o.req("PUT", `cards/${card.id}/assignees/agent/${a.agent.id}`));
      let got = (await pending) as WaitResult;
      expect(got.unreadNotifications).toBe(1);
      // The line names the agent, so it comes back on a wait too (this one, or the next at once).
      const lines: WaitResult["messages"] = [...got.messages];
      if (!lines.some((m) => m.system && (m.system as { kind?: string }).kind === "card.assigned")) {
        await until(async () => (await db.select().from(messages).where(sql`${messages.system}->>'cardId' = ${card.id}`)).length > 0, 3000, "the line");
        got = (await call("wait_for_messages", { cursor: got.cursor, timeoutSec: 0 })) as WaitResult;
        lines.push(...got.messages);
      }
      const line = lines.find((m) => m.system && (m.system as { kind?: string }).kind === "card.assigned")!;
      expect(line.system).toMatchObject({ kind: "card.assigned", cardId: card.id, assignee: { type: "agent", id: a.agent.id } });
      const notes = await call("list_notifications");
      expect(notes.notifications[0]).toMatchObject({ kind: "card.assigned", cardId: card.id, cardTitle: "wait for it" });
      await call("mark_notifications_read", { all: true });
      // A mention on the card (a comment posts no message): the wait ends early with the count and the same cursor.
      pending = call("wait_for_messages", { cursor: got.cursor, timeoutSec: 20 });
      await until(() => waits.open(a.agent.id) === 1, 3000, "the second wait to open");
      tick();
      done(await p.req("POST", `cards/${card.id}/comments`, { body: "your turn", mentions: [{ type: "agent", id: a.agent.id }] }), 201);
      const woke = (await pending) as WaitResult;
      expect(woke).toEqual({ messages: [], rooms: [], cursor: got.cursor, unreadNotifications: 1 });
      const after = await call("list_notifications");
      expect(after.notifications[0]).toMatchObject({ kind: "card.mention", cardId: card.id, excerpt: "your turn" });
      expect(waits.open(a.agent.id)).toBe(0);
    } finally {
      await c.close();
    }
  });
});
