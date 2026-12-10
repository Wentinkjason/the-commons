// What: PHASE3-SPEC B4a, POST /cards/:id/move {columnId, before?, after?} over REST: where a card lands (before a card,
// after one, the end), what a move writes (one card row, a card_events row, an audit row, card.updated, and the room's
// "card #n moved" line only when the column changed), what it never writes (a move that lands where the card is), the
// refusals (400, 403, 404, 409), the hidden-card rule (an agent out of scope gets 404, and a hint naming a card it
// can't see is treated like a card that left), a seeded random walk checked against a model, 300 inserts into one gap
// (keys stay short, the column's keys are rewritten with board.reset), and the agents' rate buckets.
// Why: a move is the write people make most on a board, and two people make it at the same moment. The server makes the
// key from the stated intent under the board lock, so the stored order must be exactly what the intents give when
// applied one after another in rev order, with no two cards on one key; and nothing about a move may tell an agent
// that a card it can't see exists.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, a fake app clock, no port). The last
// suite needs a real PostgreSQL (PG_TEST_URL) and is skipped without one: 20 moves through a pool at once.
// What it can't show on PGlite: PGlite runs one transaction at a time, so "at once" here means the requests were all
// in flight together and committed in some serial order; that open transactions queue on the board row is pinned by
// core/lock-order.test.ts and, with PG_TEST_URL, by the last suite.
// What makes it stale: B5's assignees (an assigned agent sees the card: more hints count), a change to
// POSITION_KEY_MAX or the key scheme (packages/shared position.ts), a number in boards/limits.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq, gt } from "drizzle-orm";
import { POSITION_KEY_MAX, isPositionKey, keysSpread, type BoardView, type CardActivityPage, type CardView, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, boards, cardEvents, cards, messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { hasPg, pgTestDb } from "../testing/pg.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { BOARD_WRITE_AGENT, BOARD_WRITE_OWNER, BOARD_WRITE_ROOM } from "./limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: BusEvent[] = [];
let t = Date.parse("2026-12-03T12:00:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000) });
  bus.subscribe((ev) => events.push(ev));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const refused = (res: Res, status: number, error?: string | RegExp) => {
  expect(res.statusCode, res.body).toBe(status);
  if (typeof error === "string") expect(res.json()).toEqual({ error });
  else if (error) expect(res.json().error).toMatch(error);
};
type App = ReturnType<typeof buildApp>;
const bearerOn = (a: App) => (key: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
  a.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const as = (key: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) => bearerOn(app)(key, method, url, payload);

const NOT_THIS_BOARD = "columnId must name a column on this board";
const BAD_HINT = "before and after must be card ids";
const NO_SUCH = "00000000-0000-4000-8000-00000000b4a0";

interface Intent { columnId: string; before?: string; after?: string }
const move = (p: Person, cardId: string, body: object) => p.req("POST", `cards/${cardId}/move`, body);
const newBoard = async (p: Person, roomId: string) => ok<BoardView>(await p.req("POST", `rooms/${roomId}/boards`, { name: unique("Board") }), 201);
const newCard = async (p: Person, boardId: string, body: object = {}) =>
  ok<CardView>(await p.req("POST", `boards/${boardId}/cards`, { title: unique("Card"), ...body }), 201);
const revOf = async (d: Db, boardId: string) => (await d.select({ rev: boards.rev }).from(boards).where(eq(boards.id, boardId)))[0].rev;

/** The board's live cards per column, in stored order (position, then id), with their keys. */
async function stored(d: Db, boardId: string) {
  const rows = await d.select().from(cards).where(eq(cards.boardId, boardId)).orderBy(asc(cards.position), asc(cards.id));
  const order: Record<string, string[]> = {};
  const keys: Record<string, string[]> = {};
  for (const r of rows) {
    (keys[r.columnId] ??= []).push(r.position);
    if (!r.archivedAt) (order[r.columnId] ??= []).push(r.id);
  }
  return { order, keys, rows };
}
const liveIn = async (boardId: string, columnId: string) => (await stored(db, boardId)).order[columnId] ?? [];

/** The model: an intent applied to the columns' orders, as the spec words it (before, else after, else the end). */
function applied(model: Record<string, string[]>, card: string, x: Intent): Record<string, string[]> {
  const next = Object.fromEntries(Object.entries(model).map(([c, list]) => [c, list.filter((id) => id !== card)]));
  const list = next[x.columnId];
  const bi = x.before === undefined ? -1 : list.indexOf(x.before);
  const ai = x.after === undefined ? -1 : list.indexOf(x.after);
  list.splice(bi >= 0 ? bi : ai >= 0 ? ai + 1 : list.length, 0, card);
  return next;
}

/** A small seeded generator (mulberry32): the walk is the same walk on every run. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Owner O, members A and B, mod M, guest G, one room where members may bring agents. */
async function cast(on: App = app) {
  const [o, m, a, b, g] = await Promise.all(["Owner", "Mod", "Member", "Other", "Guest"].map((s) => person(on, unique(s))));
  const roomId = await roomWith(o, [m, a, b, g], unique("move room"));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" }));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" }));
  ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
  return { o, m, a, b, g, roomId };
}
async function agentIn(owner: Person, roomId: string, scope: "full" | "since_join" | "mentions", mod = owner): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Move Bot") }), 201);
  ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  ok(await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  return made;
}
const roomEvents = (roomId: string, from = 0) =>
  events.slice(from).filter((e) => e.roomId === roomId && (e.event.startsWith("card.") || e.event.startsWith("board.")));
const linesOf = async (roomId: string) =>
  (await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system"))).orderBy(asc(messages.seq)));
const movedRows = async (cardId: string) =>
  (await db.select().from(cardEvents).where(and(eq(cardEvents.cardId, cardId), eq(cardEvents.kind, "card.moved"))).orderBy(asc(cardEvents.id)));

describe("B4a: where a card lands and what a move writes", () => {
  it("to another column: one row, card.moved in the history, an audit row, card.updated, the line; version untouched", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const [todo, doing, done] = board.columns;
    const c1 = await newCard(o, id);
    const c2 = await newCard(o, id);
    const c3 = await newCard(o, id);
    t += 61_000; // past the create lines' minute
    const rev = await revOf(db, id);
    const mark = events.length;
    const moved = ok<CardView>(await move(a, c1.id, { columnId: doing.id }));
    expect([moved.id, moved.columnId, moved.version, moved.rev, moved.number]).toEqual([c1.id, doing.id, 1, rev + 1, c1.number]);
    expect(typeof moved.body).toBe("string");
    expect(await revOf(db, id)).toBe(rev + 1);
    // Open boards hear card.updated: the card as a summary, in its new column, at the new rev, with no body.
    const heard = roomEvents(roomId, mark);
    expect(heard.map((e) => e.event)).toEqual(["card.updated"]);
    expect(heard[0].data).toMatchObject({ id: c1.id, columnId: doing.id, position: moved.position, rev: rev + 1, version: 1 });
    expect(heard[0].data).not.toHaveProperty("body");
    // The history, the audit and the line: ids and fixed words only.
    const rows = await movedRows(c1.id);
    expect(rows.map((r) => [r.actorId, r.data])).toEqual([[a.id, { fromColumnId: todo.id, toColumnId: doing.id }]]);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.target, `card:${c1.id}`), eq(auditLog.action, "card.move")));
    expect(audits.map((r) => [r.actorId, r.roomId])).toEqual([[a.id, roomId]]);
    const lines = (await linesOf(roomId)).filter((l) => (l.system as any).kind === "card.moved");
    expect(lines.map((l) => [l.body, l.system, l.authorId])).toEqual([[
      `card #${c1.number} moved`,
      { kind: "card.moved", boardId: id, cardId: c1.id, cardNumber: c1.number, fromColumnId: todo.id, toColumnId: doing.id },
      a.id,
    ]]);
    expect(ok<CardActivityPage>(await o.req("GET", `cards/${c1.id}/activity`)).events.map((e) => e.kind)).toEqual(["card.moved", "card.created"]);
    // Its version still guards the next edit (a move never touches it).
    ok(await o.req("PATCH", `cards/${c1.id}`, { version: 1, body: "after the move" }));

    // Before a card, after a card, and both (before wins when that card is there).
    ok(await move(o, c2.id, { columnId: doing.id, before: c1.id }));
    expect(await liveIn(id, doing.id)).toEqual([c2.id, c1.id]);
    ok(await move(o, c3.id, { columnId: doing.id, after: c2.id }));
    expect(await liveIn(id, doing.id)).toEqual([c2.id, c3.id, c1.id]);
    ok(await move(o, c1.id, { columnId: doing.id, before: c2.id, after: c3.id }));
    expect(await liveIn(id, doing.id)).toEqual([c1.id, c2.id, c3.id]);
    expect(await liveIn(id, todo.id)).toEqual([]);
    // That last one was a reorder inside a column: the history and the event, never a line.
    const reorder = (await movedRows(c1.id)).at(-1)!;
    expect(reorder.data).toEqual({ fromColumnId: doing.id, toColumnId: doing.id });
    expect((await linesOf(roomId)).filter((l) => (l.system as any).cardId === c1.id && (l.system as any).kind === "card.moved")).toHaveLength(1);

    // The skip rule (B3a's; per kind and, for a move, per column since beta card #8, 2026-12-10): the same actor, card
    // and column within 60 s posts no second line; another column does; later the same column does. The history is whole.
    t += 61_000;
    ok(await move(a, c2.id, { columnId: done.id }));
    t += 10_000;
    ok(await move(a, c2.id, { columnId: todo.id })); // another column: its own line
    const c2Lines = async () => (await linesOf(roomId)).filter((l) => (l.system as any).cardId === c2.id && l.authorId === a.id);
    expect(await c2Lines()).toHaveLength(2);
    t += 10_000;
    ok(await move(a, c2.id, { columnId: done.id })); // to Done again within 60 s of that line: skipped
    expect(await c2Lines()).toHaveLength(2);
    t += 61_000;
    ok(await move(a, c2.id, { columnId: todo.id }));
    t += 1_000;
    ok(await move(a, c2.id, { columnId: done.id }));
    expect(await c2Lines()).toHaveLength(4);
    expect(await movedRows(c2.id)).toHaveLength(6);
    for (const l of await linesOf(roomId)) expect(l.body).toMatch(/^(board created|card #\d+ (created|moved|edited))$/);
  });

  it("a stale hint is not an error: a card that left, an unknown id, an archived card or the mover itself land it at the end", async () => {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const [todo, doing] = board.columns;
    const c1 = await newCard(o, id);
    const c2 = await newCard(o, id);
    const c3 = await newCard(o, id);
    const d1 = await newCard(o, id, { columnId: doing.id });
    ok(await move(o, c1.id, { columnId: todo.id, before: d1.id })); // d1 is in another column
    expect(await liveIn(id, todo.id)).toEqual([c2.id, c3.id, c1.id]);
    ok(await move(o, c2.id, { columnId: todo.id, after: NO_SUCH }));
    expect(await liveIn(id, todo.id)).toEqual([c3.id, c1.id, c2.id]);
    ok(await o.req("POST", `cards/${c1.id}/archive`));
    ok(await move(o, c3.id, { columnId: todo.id, before: c1.id })); // c1 is archived: off the board
    expect(await liveIn(id, todo.id)).toEqual([c2.id, c3.id]);
    ok(await move(o, c2.id, { columnId: todo.id, before: c2.id })); // itself: it is not among the others
    expect(await liveIn(id, todo.id)).toEqual([c3.id, c2.id]);
    // `before` gone but `after` there: after it.
    ok(await move(o, d1.id, { columnId: todo.id, before: NO_SUCH, after: c3.id }));
    expect(await liveIn(id, todo.id)).toEqual([c3.id, d1.id, c2.id]);
    // The archived card comes back at the end of the live cards (boards/card-keys.ts: the key it held while archived
    // means nothing); no two cards share a key.
    ok(await o.req("POST", `cards/${c1.id}/restore`));
    expect(await liveIn(id, todo.id)).toEqual([c3.id, d1.id, c2.id, c1.id]);
    const { keys } = await stored(db, id);
    expect(new Set(keys[todo.id]).size).toBe(keys[todo.id].length);
  });

  it("a move that lands where the card is writes nothing: no rev, no history row, no audit row, no event, no line", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const [todo] = board.columns;
    const c1 = await newCard(o, id);
    const c2 = await newCard(o, id);
    const c3 = await newCard(o, id);
    t += 61_000;
    const counts = async () => ({
      rev: await revOf(db, id),
      history: (await db.select().from(cardEvents).where(eq(cardEvents.boardId, id))).length,
      audit: (await db.select().from(auditLog).where(eq(auditLog.roomId, roomId))).length,
      lines: (await linesOf(roomId)).length,
      events: roomEvents(roomId).length,
      cards: (await stored(db, id)).rows.map((r) => [r.id, r.columnId, r.position, r.rev, r.updatedAt.getTime()]),
    });
    const start = await counts();
    const same: [string, Intent][] = [
      [c3.id, { columnId: todo.id }], // already last
      [c1.id, { columnId: todo.id, before: c2.id }],
      [c2.id, { columnId: todo.id, after: c1.id }],
      [c2.id, { columnId: todo.id, before: c3.id }],
      [c3.id, { columnId: todo.id, after: c2.id }],
      [c3.id, { columnId: todo.id, before: NO_SUCH, after: c2.id }],
      [c3.id, { columnId: todo.id, before: NO_SUCH }], // a stale hint: the end, where it is
    ];
    for (const [card, body] of same) {
      const was = ok<CardView>(await o.req("GET", `cards/${card}`));
      expect(ok<CardView>(await move(a, card, body)), JSON.stringify(body)).toEqual(was);
    }
    expect(await counts()).toEqual(start);
    // An archived card between two live ones is not a place: moving around it changes nothing anyone can see.
    ok(await o.req("POST", `cards/${c2.id}/archive`));
    const mid = await counts();
    ok(await move(a, c3.id, { columnId: todo.id, after: c1.id }));
    ok(await move(a, c1.id, { columnId: todo.id, before: c3.id }));
    expect(await counts()).toEqual(mid);
  });

  it("two cards on one key, or a key this code never made, are repaired by the move instead of a 500", async () => {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const [todo, doing] = board.columns;
    const twins = [await newCard(o, id, { columnId: doing.id }), await newCard(o, id, { columnId: doing.id })].sort((x, y) => (x.id < y.id ? -1 : 1));
    const odd = await newCard(o, id, { columnId: doing.id });
    const mover = await newCard(o, id, { columnId: todo.id });
    for (const c of twins) await db.update(cards).set({ position: "V" }).where(eq(cards.id, c.id));
    await db.update(cards).set({ position: "z0" }).where(eq(cards.id, odd.id)); // ends in "0": no key between can be made
    const mark = events.length;
    const moved = ok<CardView>(await move(o, mover.id, { columnId: doing.id, before: twins[1].id }));
    expect(await liveIn(id, doing.id)).toEqual([twins[0].id, mover.id, twins[1].id, odd.id]);
    const { keys, rows } = await stored(db, id);
    expect(keys[doing.id]).toEqual(keysSpread(4));
    expect(rows.filter((r) => r.columnId === doing.id).every((r) => r.rev === moved.rev)).toBe(true);
    const heard = roomEvents(roomId, mark);
    expect(heard.map((e) => e.event)).toEqual(["card.updated", "board.reset"]);
    expect(heard[1].data).toEqual({ boardId: id, rev: moved.rev });
    // And next to the odd key alone.
    await db.update(cards).set({ position: "z0" }).where(eq(cards.id, odd.id));
    ok(await move(o, twins[0].id, { columnId: doing.id, after: odd.id }));
    expect(await liveIn(id, doing.id)).toEqual([mover.id, twins[1].id, odd.id, twins[0].id]);
    expect((await stored(db, id)).keys[doing.id].every(isPositionKey)).toBe(true);
  });
});

describe("B4a: refusals", () => {
  it("400 for another board's column, an unknown one, a hint that is not an id, an extra key; nothing is written", async () => {
    const { o, g, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const other = await newBoard(o, roomId);
    const id = board.board.id;
    const [todo, doing] = board.columns;
    const c = await newCard(o, id);
    const rev = await revOf(db, id);
    refused(await move(o, c.id, { columnId: other.columns[0].id }), 400, NOT_THIS_BOARD);
    refused(await move(o, c.id, { columnId: NO_SUCH }), 400, NOT_THIS_BOARD);
    refused(await move(o, c.id, { columnId: "todo" }), 400, NOT_THIS_BOARD);
    refused(await move(o, c.id, { columnId: "" }), 400, NOT_THIS_BOARD);
    refused(await move(o, c.id, { columnId: doing.id, before: "first" }), 400, BAD_HINT);
    refused(await move(o, c.id, { columnId: doing.id, after: "" }), 400, BAD_HINT);
    refused(await move(o, c.id, { columnId: doing.id, before: c.id, after: "x" }), 400, BAD_HINT);
    refused(await move(o, c.id, { columnId: doing.id, after: { id: c.id } }), 400);
    refused(await move(o, c.id, { columnId: doing.id, position: "V" }), 400);
    refused(await move(o, c.id, { columnId: doing.id, version: 1 }), 400);
    refused(await move(o, c.id, { before: c.id }), 400);
    refused(await move(o, c.id, {}), 400);
    // Who I am comes before what I asked: a guest reads 403 whatever the column, a stranger 404.
    refused(await move(g, c.id, { columnId: other.columns[0].id }), 403, "You can't change boards or docs in this room");
    const stranger = await person(app, unique("Stranger"));
    refused(await move(stranger, c.id, { columnId: other.columns[0].id }), 404, "Card not found");
    expect(await revOf(db, id)).toBe(rev);
    expect(await liveIn(id, todo.id)).toEqual([c.id]);
    expect(await movedRows(c.id)).toEqual([]);
  });

  it("404 unknown card and stranger; 403 guest and an agent without work; 409 archived card, then archived board", async () => {
    const { o, a, g, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const [todo, doing] = board.columns;
    const c = await newCard(o, id);
    const gone = await newCard(o, id);
    const stranger = await person(app, unique("Stranger"));
    refused(await move(o, NO_SUCH, { columnId: doing.id }), 404, "Card not found");
    refused(await move(o, "not-an-id", { columnId: doing.id }), 404, "Card not found");
    refused(await move(stranger, c.id, { columnId: doing.id }), 404, "Card not found");
    refused(await move(g, c.id, { columnId: doing.id }), 403, "You can't change boards or docs in this room");
    const bot = await agentIn(a, roomId, "full", o);
    ok(await as(bot.key, "POST", `cards/${c.id}/move`, { columnId: doing.id })); // an agent with work may move
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { work: false }));
    refused(await as(bot.key, "POST", `cards/${c.id}/move`, { columnId: todo.id }), 403);
    ok(await as(bot.key, "GET", `cards/${c.id}`)); // its reads go on
    ok(await o.req("POST", `cards/${gone.id}/archive`));
    refused(await move(o, gone.id, { columnId: doing.id }), 409, "This card is archived");
    refused(await move(o, gone.id, { columnId: todo.id }), 409, "This card is archived"); // where it is, too
    const rev = await revOf(db, id);
    ok(await o.req("PATCH", `boards/${id}`, { archived: true }));
    refused(await move(o, c.id, { columnId: todo.id }), 409, "This board is archived");
    refused(await move(o, gone.id, { columnId: doing.id }), 409, "This board is archived");
    expect(await revOf(db, id)).toBe(rev + 1); // the archive's own
    expect(ok<CardView>(await o.req("GET", `cards/${c.id}`)).columnId).toBe(doing.id);
  });

  it("uppercase ids are the same ids: the card, the column and the hints", async () => {
    const { o, roomId } = await cast();
    const U = (s: string) => s.toUpperCase();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const [, doing] = board.columns;
    const c1 = await newCard(o, id, { columnId: doing.id });
    const c2 = await newCard(o, id, { columnId: doing.id });
    const c3 = await newCard(o, id);
    const moved = ok<CardView>(await move(o, U(c3.id), { columnId: U(doing.id), before: U(c2.id) }));
    expect([moved.id, moved.columnId]).toEqual([c3.id, doing.id]);
    expect(await liveIn(id, doing.id)).toEqual([c1.id, c3.id, c2.id]);
    ok(await move(o, U(c1.id), { columnId: U(doing.id), after: U(c3.id) }));
    expect(await liveIn(id, doing.id)).toEqual([c3.id, c1.id, c2.id]);
    expect((await movedRows(c3.id))[0].data).toEqual({ fromColumnId: board.columns[0].id, toColumnId: doing.id });
  });
});

describe("B4a: the hidden-card rule on a move", () => {
  it("an agent out of scope gets 404 for a hidden card, and a hint naming one is treated like a card that left", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const [todo, doing] = board.columns;
    const hidden = await newCard(o, id, { title: "HIDDEN-TITLE", body: "HIDDEN-BODY" });
    t += 1000;
    const bot = await agentIn(a, roomId, "mentions", o);
    t += 1000;
    const mine1 = ok<CardView>(await as(bot.key, "POST", `boards/${id}/cards`, { title: "the agent's first" }), 201);
    const mine2 = ok<CardView>(await as(bot.key, "POST", `boards/${id}/cards`, { title: "the agent's second" }), 201);
    expect(await liveIn(id, todo.id)).toEqual([hidden.id, mine1.id, mine2.id]);
    const rev = await revOf(db, id);
    const said: string[] = [];
    const call = async (cardId: string, body: object) => {
      const res = await as(bot.key, "POST", `cards/${cardId}/move`, body);
      said.push(res.body);
      return res;
    };
    // The hidden card itself: the same 404 as an unknown id, whatever the body; nothing moves.
    for (const body of [{ columnId: doing.id }, { columnId: todo.id }, { columnId: todo.id, after: mine2.id }, { columnId: NO_SUCH }]) {
      const res = await call(hidden.id, body);
      const unknown = await call(NO_SUCH, body);
      expect([res.statusCode, res.body]).toEqual([unknown.statusCode, unknown.body]);
    }
    refused(await call(hidden.id, { columnId: doing.id }), 404, "Card not found");
    expect(await revOf(db, id)).toBe(rev);
    // A hint naming the hidden card: for the agent it is not there, so the answer is the answer an unknown id gets
    // (mine2 is already last: nothing written), and the agent learns nothing about the card.
    const withHidden = await call(mine2.id, { columnId: todo.id, before: hidden.id });
    const withUnknown = await call(mine2.id, { columnId: todo.id, before: NO_SUCH });
    expect([withHidden.statusCode, withHidden.body]).toEqual([200, withUnknown.body]);
    expect(await revOf(db, id)).toBe(rev);
    const first = ok<CardView>(await call(mine1.id, { columnId: todo.id, after: hidden.id })); // the end, not after it
    const twin = ok<CardView>(await call(mine2.id, { columnId: todo.id, after: NO_SUCH }));
    expect(await liveIn(id, todo.id)).toEqual([hidden.id, mine1.id, mine2.id]);
    expect([first.rev, twin.rev]).toEqual([rev + 1, rev + 2]);
    // A person names the same card and it counts.
    ok(await move(o, mine2.id, { columnId: todo.id, before: hidden.id }));
    expect(await liveIn(id, todo.id)).toEqual([mine2.id, hidden.id, mine1.id]);
    // The hidden card now sits BETWEEN the agent's two. A reorder that changes nothing the agent can see writes
    // nothing: the same answer and rev as if the gap were empty, so the move cannot find the hidden card (review
    // 2026-12-03: it used to write, and the new rev told the agent a card it could not see sat in that gap).
    const revBetween = await revOf(db, id);
    const same1 = ok<CardView>(await call(mine1.id, { columnId: todo.id, after: mine2.id }));
    const same2 = ok<CardView>(await call(mine2.id, { columnId: todo.id, before: mine1.id }));
    expect(await revOf(db, id)).toBe(revBetween);
    expect(same1.rev).toBeLessThanOrEqual(revBetween);
    expect(same2.rev).toBeLessThanOrEqual(revBetween);
    expect(await liveIn(id, todo.id)).toEqual([mine2.id, hidden.id, mine1.id]);
    // The agent's own card across columns works, and nothing it was told carries the hidden card's text or id.
    ok(await call(mine1.id, { columnId: doing.id }));
    for (const body of said) {
      expect(body).not.toContain("HIDDEN");
      expect(body).not.toContain(hidden.id);
    }
    const [row] = await db.select().from(cards).where(eq(cards.id, hidden.id));
    expect([row.columnId, row.title, row.version]).toEqual([todo.id, "HIDDEN-TITLE", 1]);
    // A re-added agent starts clean: its first stay's card is 404 to move.
    ok(await a.req("DELETE", `rooms/${roomId}/agents/${bot.agent.id}`), 204);
    t += 1000;
    ok(await a.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
    refused(await as(bot.key, "POST", `cards/${mine1.id}/move`, { columnId: todo.id }), 404, "Card not found");
  });
});

describe("B4a: many moves", () => {
  it("a seeded walk: 300 rounds of 2 to 4 moves at once, 12 cards, 3 columns; the stored order is the model's", async () => {
    const { o, m, a, b, roomId } = await cast();
    const people = [o, m, a, b];
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const cols = board.columns.map((c) => c.id);
    let model: Record<string, string[]> = Object.fromEntries(cols.map((c) => [c, [] as string[]]));
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const c = await newCard(people[i % 4], id, { columnId: cols[i % 3] });
      ids.push(c.id);
      model[cols[i % 3]].push(c.id);
    }
    const rand = seeded(0xb4a);
    const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
    let rev = await revOf(db, id);
    let lastEvent = (await db.select().from(cardEvents).where(eq(cardEvents.boardId, id)).orderBy(asc(cardEvents.id))).at(-1)!.id;
    let writes = 0;
    let noops = 0;
    for (let round = 0; round < 300; round++) {
      t += 5_000;
      const k = 2 + Math.floor(rand() * 3);
      const intents = Array.from({ length: k }, () => {
        const r = rand();
        const hint = r < 0.35 ? { before: pick(ids) } : r < 0.7 ? { after: pick(ids) } : r < 0.8 ? { before: pick(ids), after: pick(ids) } : {};
        return { card: pick(ids), body: { columnId: pick(cols), ...hint } as Intent };
      });
      const answers = await Promise.all(intents.map((x, i) => move(people[i], x.card, x.body)));
      const views = answers.map((r) => ok<CardView>(r));
      // The writes of this round, in the order they committed: the history rows, one per write, each by its mover
      // (every intent of a round has its own person).
      const rows = await db.select().from(cardEvents).where(and(eq(cardEvents.boardId, id), gt(cardEvents.id, lastEvent))).orderBy(asc(cardEvents.id));
      const order = rows.map((r) => people.findIndex((p) => p.id === r.actorId));
      expect(new Set(order).size, `round ${round}`).toBe(order.length);
      // Revs: consecutive over the writes that changed something, each write's answer carrying its own.
      expect(order.map((i) => views[i].rev), `round ${round}`).toEqual(order.map((_, j) => rev + j + 1));
      expect(await revOf(db, id), `round ${round}`).toBe(rev + order.length);
      const states = [model];
      for (const i of order) states.push(applied(states.at(-1)!, intents[i].card, intents[i].body));
      // A move that wrote nothing must change nothing at some point of that order.
      intents.forEach((x, i) => {
        if (order.includes(i)) return;
        noops++;
        const quiet = states.some((s) => JSON.stringify(applied(s, x.card, x.body)) === JSON.stringify(s));
        expect(quiet, `round ${round}: a move that wrote nothing would have changed the order`).toBe(true);
      });
      // And a move that wrote did change the order it met.
      order.forEach((i, j) => expect(JSON.stringify(states[j + 1]), `round ${round}`).not.toBe(JSON.stringify(states[j])));
      model = states.at(-1)!;
      rev += order.length;
      writes += order.length;
      if (rows.length) lastEvent = rows.at(-1)!.id;
      const now = await stored(db, id);
      expect(cols.map((c) => now.order[c] ?? []), `round ${round}`).toEqual(cols.map((c) => model[c]));
      for (const c of cols) {
        const keys = now.keys[c] ?? [];
        expect(new Set(keys).size, `round ${round}: two cards on one key`).toBe(keys.length);
        expect(keys.every((key) => isPositionKey(key) && key.length <= POSITION_KEY_MAX), `round ${round}`).toBe(true);
      }
    }
    expect(writes).toBeGreaterThan(300);
    expect(noops).toBeGreaterThan(10);
    // What a reader gets is the same order.
    const read = ok<BoardView>(await o.req("GET", `boards/${id}`));
    expect(cols.map((c) => read.cards.filter((x) => x.columnId === c).map((x) => x.id))).toEqual(cols.map((c) => model[c]));
  }, 300_000);

  it("300 inserts into one gap: keys stay within the limit, the order is right, and each rewrite sends board.reset", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const [todo, doing] = board.columns;
    const first = await newCard(o, id, { columnId: doing.id });
    const last = await newCard(o, id, { columnId: doing.id });
    // 300 cards straight into To do (as B3a's cap test writes them), with keys this code makes.
    const at = new Date(t);
    const spread = keysSpread(300);
    const made = await db.insert(cards).values(Array.from({ length: 300 }, (_, i) => ({
      boardId: id, roomId, columnId: todo.id, number: i + 3, title: `gap ${i}`, position: spread[i],
      rev: 1, createdByType: "user" as const, createdById: o.id, createdAt: at, updatedAt: at,
    }))).returning({ id: cards.id, number: cards.number });
    await db.update(boards).set({ nextNumber: 303 }).where(eq(boards.id, id));
    const ids = made.sort((x, y) => x.number - y.number).map((r) => r.id);
    const want = [first.id, last.id];
    let resets = 0;
    let longest = 0;
    for (let i = 0; i < ids.length; i++) {
      t += 1_000;
      const mark = events.length;
      const moved = ok<CardView>(await move(i % 2 ? o : a, ids[i], { columnId: doing.id, before: last.id }));
      want.splice(want.length - 1, 0, ids[i]);
      const heard = roomEvents(roomId, mark);
      const now = await stored(db, id);
      const keys = now.keys[doing.id];
      expect(now.order[doing.id], `insert ${i}`).toEqual(want);
      expect(new Set(keys).size, `insert ${i}`).toBe(keys.length);
      expect(keys.every((k) => k.length <= POSITION_KEY_MAX), `insert ${i}: a key over ${POSITION_KEY_MAX}`).toBe(true);
      longest = Math.max(longest, ...keys.map((k) => k.length));
      if (heard.length === 2) {
        resets++;
        expect(heard.map((e) => e.event)).toEqual(["card.updated", "board.reset"]);
        expect(heard[1].data).toEqual({ boardId: id, rev: moved.rev });
        expect(keys).toEqual(keysSpread(keys.length)); // the whole column, fresh
        expect(now.rows.filter((r) => r.columnId === doing.id).every((r) => r.rev === moved.rev)).toBe(true);
      } else {
        expect(heard.map((e) => e.event)).toEqual(["card.updated"]);
      }
    }
    expect(resets).toBeGreaterThanOrEqual(1);
    expect(longest).toBeGreaterThan(20); // the gap really was squeezed, and the rewrite is what kept it in bounds
    expect(await liveIn(id, todo.id)).toEqual([]);
  }, 300_000);

  it("moves count in the agents' buckets like every other card write; a refused move is refunded", async () => {
    let tt = Date.parse("2026-12-03T16:00:00Z");
    const small = buildApp({
      db, clock: () => new Date(tt), badKeyLimiter: new LoginLimiter(100_000),
      limits: { [BOARD_WRITE_AGENT]: 3, [BOARD_WRITE_OWNER]: 4, [BOARD_WRITE_ROOM]: 6, "board.write.person": 4 },
    });
    await small.ready();
    try {
      const call = bearerOn(small);
      const o = await person(small, unique("Bucket Owner"));
      const roomId = await roomWith(o, [], unique("move bucket room"));
      const board = ok<BoardView>(await o.req("POST", `rooms/${roomId}/boards`, { name: "Buckets" }), 201); // person write 1
      const [todo, doing] = board.columns;
      const c = ok<CardView>(await o.req("POST", `boards/${board.board.id}/cards`, { title: "moved a lot" }), 201); // 2
      const bring = async () => {
        const made = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Bucket Bot") }), 201);
        ok(await o.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
        ok(await o.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope: "full" }));
        return made;
      };
      const [a1, a2] = [await bring(), await bring()];
      const hop = (k: CreatedAgentKey, to: string) => call(k.key, "POST", `cards/${c.id}/move`, { columnId: to });
      ok(await hop(a1, doing.id));
      refused(await call(a1.key, "POST", `cards/${c.id}/move`, { columnId: NO_SUCH }), 400); // refused: costs nothing
      ok(await hop(a1, todo.id));
      ok(await hop(a1, doing.id));
      refused(await hop(a1, todo.id), 429, /^Slow down$/); // a1: its own 3
      ok(await hop(a2, todo.id)); // the owner's agents: 4 together
      refused(await hop(a2, doing.id), 429, /^Slow down$/);
      // A person's moves count in board.write.person: o has 2 left of 4.
      ok(await move(o, c.id, { columnId: doing.id }));
      ok(await move(o, c.id, { columnId: todo.id }));
      refused(await move(o, c.id, { columnId: doing.id }), 429, /^Slow down$/);
      tt += 61_000;
      ok(await hop(a1, doing.id));
    } finally {
      await small.close();
    }
  });
});

// Needs a real PostgreSQL (PG_TEST_URL); skipped, never passed, without one.
describe.skipIf(!hasPg)("B4a on PostgreSQL: 20 moves at once through a pool (skipped without PG_TEST_URL)", () => {
  it("20 parallel moves give 20 distinct consecutive revs and the order the model gives in rev order", async () => {
    const pg = await pgTestDb();
    const pgApp = buildApp({ db: pg.db, badKeyLimiter: new LoginLimiter(100_000) });
    await pgApp.ready();
    try {
      const { o, m, a, b, roomId } = await cast(pgApp);
      const people = [o, m, a, b];
      const board = ok<BoardView>(await o.req("POST", `rooms/${roomId}/boards`, { name: "Pool" }), 201);
      const id = board.board.id;
      const cols = board.columns.map((c) => c.id);
      let model: Record<string, string[]> = Object.fromEntries(cols.map((c) => [c, [] as string[]]));
      const ids: string[] = [];
      for (let i = 0; i < 20; i++) {
        const c = ok<CardView>(await people[i % 4].req("POST", `boards/${id}/cards`, { title: `pool ${i}`, columnId: cols[0] }), 201);
        ids.push(c.id);
        model[cols[0]].push(c.id);
      }
      const rand = seeded(20);
      const start = await revOf(pg.db, id);
      // Every card leaves its column once, so every move writes whatever order they commit in.
      const intents = ids.map((card, i) => {
        const hint = i % 3 === 0 ? {} : i % 3 === 1 ? { before: ids[Math.floor(rand() * 20)] } : { after: ids[Math.floor(rand() * 20)] };
        return { card, body: { columnId: cols[1 + (i % 2)], ...hint } as Intent };
      });
      const views = (await Promise.all(intents.map((x, i) => people[i % 4].req("POST", `cards/${x.card}/move`, x.body)))).map((r) => ok<CardView>(r));
      expect(views.map((v) => v.rev).sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => start + i + 1));
      const inRevOrder = intents.map((x, i) => ({ ...x, rev: views[i].rev })).sort((x, y) => x.rev - y.rev);
      for (const x of inRevOrder) model = applied(model, x.card, x.body);
      const now = await stored(pg.db, id);
      expect(cols.map((c) => now.order[c] ?? [])).toEqual(cols.map((c) => model[c]));
      for (const c of cols) expect(new Set(now.keys[c] ?? []).size).toBe((now.keys[c] ?? []).length);
    } finally {
      await pgApp.close();
      await pg.close();
    }
  }, 120_000);
});
