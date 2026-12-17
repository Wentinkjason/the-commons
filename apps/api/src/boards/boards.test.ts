// What: PHASE3-SPEC B2a, boards and columns over REST: every rule in its Tests list that doesn't need a socket (those
// are in boards-live.test.ts; races forced between a service's checks and its transaction are in board-races.test.ts).
// Why: the board is the first thing the owner clicks in a shared workspace; each rule here is one a person or an agent
// would otherwise get round (a guest writing, an agent reading a description its scope closes, a 21st board, a column
// deleted out from under its cards, a rename that spends a rev and wakes every open board for nothing).
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, no port).
// What makes it stale: B3a's card routes (then the archived card here is made through them, not inserted), a cap or a
// bucket number changing (MAX_* in packages/shared, boards/limits.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  MAX_BOARDS_PER_ROOM, MAX_COLUMNS_PER_BOARD,
  type BoardColumn, type BoardSummary, type BoardView, type CreatedAgentKey,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, boards, cardEvents, cards, messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { NOT_TRUSTED } from "../core/access.js";
import { BOARD_WRITE_PERSON, BOARD_WRITES_PER_PERSON_ROOM_MIN } from "./limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-02T12:00:00Z");
const clock = () => new Date(t);
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000) });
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
const bearer = (key: string, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

const createBoard = async (p: Person, roomId: string, body: object = { name: unique("Board") }) =>
  ok<BoardView>(await p.req("POST", `rooms/${roomId}/boards`, body), 201);
const getBoard = async (p: Person, boardId: string) => ok<BoardView>(await p.req("GET", `boards/${boardId}`));
const revOf = async (boardId: string) => (await db.select({ rev: boards.rev }).from(boards).where(eq(boards.id, boardId)))[0].rev;
const auditCount = async (target: string) => (await db.select().from(auditLog).where(eq(auditLog.target, target))).length;

/** Owner O, mod M, members A (the board's creator) and B, guest G, one room. */
async function cast() {
  const [o, m, a, b, g] = await Promise.all(["Owner", "Mod", "Creator", "Member", "Guest"].map((s) => person(app, unique(s))));
  const roomId = await roomWith(o, [m, a, b, g], unique("board room"));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" }));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" }));
  return { o, m, a, b, g, roomId };
}

/** `owner` brings an agent; `mod` (the room owner, who may set any scope) sets its scope. */
async function agentIn(owner: Person, roomId: string, scope: "full" | "since_join" | "mentions", mod = owner): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Board Bot") }), 201);
  ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  ok(await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  return made;
}

describe("B2a: boards", () => {
  it("a new board has the three default columns, Done last and done; it lists oldest first; the line is posted", async () => {
    const { o, a, roomId } = await cast();
    const first = await createBoard(a, roomId, { name: "  Sprint  ", description: " the plan " });
    expect(first.board).toMatchObject({ name: "Sprint", description: "the plan", roomId, rev: 1, createdBy: { id: a.id } });
    expect(first.columns.map((c) => [c.name, c.done])).toEqual([["To do", false], ["Doing", false], ["Done", true]]);
    expect(first.columns.map((c) => c.position)).toEqual([...first.columns.map((c) => c.position)].sort());
    expect(first.cards).toEqual([]);
    t += 1000;
    const second = await createBoard(o, roomId);
    const list = ok<BoardSummary[]>(await o.req("GET", `rooms/${roomId}/boards`));
    expect(list.map((x) => x.id)).toEqual([first.board.id, second.board.id]);
    expect(await getBoard(o, first.board.id)).toEqual(first);
    // B1's line: ids and fixed words only, never the board's name.
    const lines = await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")));
    expect(lines.map((l) => l.system)).toEqual([
      { kind: "board.created", boardId: first.board.id }, { kind: "board.created", boardId: second.board.id },
    ]);
    expect(lines.every((l) => l.body === "board created")).toBe(true);
    expect(await auditCount(`board:${first.board.id}`)).toBe(1);
    const events = await db.select().from(cardEvents).where(eq(cardEvents.boardId, first.board.id));
    expect(events.map((e) => [e.kind, e.data])).toEqual([["board.created", {}]]);
  });

  it("400 on a blank, too long, key-shaped or NUL name and a long description; nothing written", async () => {
    const { o, roomId } = await cast();
    for (const name of ["", "   ", "​", "x".repeat(81), "a\u0000b", "line\nbreak"]) {
      refused(await o.req("POST", `rooms/${roomId}/boards`, { name }), 400);
    }
    refused(await o.req("POST", `rooms/${roomId}/boards`, { name: "ok", description: "d".repeat(501) }), 400);
    refused(await o.req("POST", `rooms/${roomId}/boards`, { name: "ok", colour: "red" }), 400, "Unknown field: colour");
    expect(ok<BoardSummary[]>(await o.req("GET", `rooms/${roomId}/boards`))).toEqual([]);
  });

  it("the role matrix: create (any non-guest), PATCH board (owner, mod, creator), columns (any non-guest)", async () => {
    const { o, m, a, b, g, roomId } = await cast();
    const view = await createBoard(a, roomId);
    const id = view.board.id;
    refused(await g.req("POST", `rooms/${roomId}/boards`, { name: "guest board" }), 403);
    for (const who of [o, m, b]) await createBoard(who, roomId);
    // PATCH /boards/:id: the owner, a mod and the creator; another member and a guest 403.
    for (const [who, status] of [[o, 200], [m, 200], [a, 200], [b, 403], [g, 403]] as const) {
      const res = await who.req("PATCH", `boards/${id}`, { name: unique(`by ${who.name}`) });
      expect(res.statusCode, `${who.name}: ${res.body}`).toBe(status);
    }
    // Columns: any member who may work; a guest 403 on each.
    for (const who of [o, m, a, b]) ok(await who.req("POST", `boards/${id}/columns`, { name: unique("Col") }), 201);
    const col = view.columns[0];
    refused(await g.req("POST", `boards/${id}/columns`, { name: "nope" }), 403);
    refused(await g.req("PATCH", `columns/${col.id}`, { name: "nope" }), 403);
    refused(await g.req("POST", `columns/${col.id}/move`, { after: view.columns[2].id }), 403);
    refused(await g.req("DELETE", `columns/${col.id}`), 403);
    ok(await b.req("PATCH", `columns/${col.id}`, { name: "Backlog" }));
    // The guest reads.
    expect((await getBoard(g, id)).columns.map((c) => c.name)).toContain("Backlog");
  });

  it("non-member 404 on every route; a board of a room I left is gone too", async () => {
    const { o, b, roomId } = await cast();
    const view = await createBoard(o, roomId);
    const stranger = await person(app, unique("Stranger"));
    const col = view.columns[0].id;
    const calls: [string, string, object?][] = [
      ["GET", `rooms/${roomId}/boards`], ["POST", `rooms/${roomId}/boards`, { name: "x" }],
      ["GET", `boards/${view.board.id}`], ["PATCH", `boards/${view.board.id}`, { name: "x" }],
      ["POST", `boards/${view.board.id}/columns`, { name: "x" }], ["PATCH", `columns/${col}`, { name: "x" }],
      ["POST", `columns/${col}/move`, { after: view.columns[1].id }], ["DELETE", `columns/${col}`],
    ];
    ok(await b.req("DELETE", `rooms/${roomId}/members/me`), 204);
    for (const who of [stranger, b]) {
      for (const [method, url, body] of calls) {
        const res = await who.req(method as "GET", url, body);
        expect(res.statusCode, `${who.name} ${method} ${url}: ${res.body}`).toBe(404);
        expect(res.json().error).toMatch(/^(Room|Board|Column) not found$/);
      }
    }
    // Unknown and malformed ids: 404 too, not 400 or 500.
    refused(await o.req("GET", "boards/00000000-0000-4000-8000-000000000000"), 404, "Board not found");
    refused(await o.req("GET", "boards/not-an-id"), 404, "Board not found");
    refused(await o.req("PATCH", "columns/not-an-id", { name: "x" }), 404, "Column not found");
  });

  it("a DM has no boards: 403 with the spec's words", async () => {
    const o = await person(app, unique("Dm A"));
    const p = await person(app, unique("Dm B"));
    await roomWith(o, [p], unique("shared"));
    const dm = ok(await o.req("POST", "dms", { userId: p.id }), 201);
    refused(await o.req("POST", `rooms/${dm.id}/boards`, { name: "ours" }), 403, "A direct message has no boards");
  });

  it("20 live boards a room: the 21st is 409; an archived one frees a place; un-archiving past 20 is 409", async () => {
    const { o, roomId } = await cast();
    const made: string[] = [];
    for (let i = 0; i < MAX_BOARDS_PER_ROOM; i++) made.push((await createBoard(o, roomId)).board.id);
    refused(await o.req("POST", `rooms/${roomId}/boards`, { name: "one too many" }), 409, /20 live boards/);
    ok(await o.req("PATCH", `boards/${made[0]}`, { archived: true }));
    const extra = await createBoard(o, roomId);
    refused(await o.req("PATCH", `boards/${made[0]}`, { archived: false }), 409, /20 live boards/);
    // Lists: live by default; ?archived=1 adds the archived ones (still oldest first).
    const live = ok<BoardSummary[]>(await o.req("GET", `rooms/${roomId}/boards`));
    expect(live.map((x) => x.id)).toEqual([...made.slice(1), extra.board.id]);
    const all = ok<BoardSummary[]>(await o.req("GET", `rooms/${roomId}/boards?archived=1`));
    expect(all.map((x) => x.id)).toEqual([...made, extra.board.id]);
    expect(all[0].archived).toBe(true);
    refused(await o.req("GET", `rooms/${roomId}/boards?sort=new`), 400);
  });

  it("an archived board is read-only: every write 409 but un-archiving, which may rename in the same call", async () => {
    const { o, roomId } = await cast();
    const view = await createBoard(o, roomId);
    const id = view.board.id;
    const col = view.columns[0].id;
    ok(await o.req("PATCH", `boards/${id}`, { archived: true }));
    const rev = await revOf(id);
    refused(await o.req("PATCH", `boards/${id}`, { name: "renamed" }), 409, "This board is archived");
    refused(await o.req("POST", `boards/${id}/columns`, { name: "x" }), 409, "This board is archived");
    refused(await o.req("PATCH", `columns/${col}`, { name: "x" }), 409, "This board is archived");
    refused(await o.req("POST", `columns/${col}/move`, { after: view.columns[2].id }), 409, "This board is archived");
    refused(await o.req("DELETE", `columns/${col}`), 409, "This board is archived");
    expect(await revOf(id)).toBe(rev);
    expect((await getBoard(o, id)).board.archived).toBe(true); // still readable
    const back = ok<BoardSummary>(await o.req("PATCH", `boards/${id}`, { archived: false, name: "Back again" }));
    expect(back).toMatchObject({ name: "Back again", rev: rev + 1 });
    expect(back.archived).toBeUndefined();
    const kinds = (await db.select().from(cardEvents).where(eq(cardEvents.boardId, id))).map((e) => e.kind);
    expect(kinds).toEqual(["board.created", "board.archived", "board.restored", "board.renamed"]);
  });

  it("a same-value write spends no rev and writes no audit row or event row: rename, description, archive, column", async () => {
    const { o, roomId } = await cast();
    const view = await createBoard(o, roomId, { name: "Same", description: "Same words" });
    const id = view.board.id;
    const before = await revOf(id);
    const audits = await auditCount(`board:${id}`);
    const rows = (await db.select().from(cardEvents).where(eq(cardEvents.boardId, id))).length;
    expect(ok<BoardSummary>(await o.req("PATCH", `boards/${id}`, { name: "Same" })).rev).toBe(before);
    ok(await o.req("PATCH", `boards/${id}`, { name: " Same ", description: "Same words", archived: false }));
    ok(await o.req("PATCH", `columns/${view.columns[0].id}`, { name: "To do", done: false }));
    // A column move that lands where it already is.
    ok(await o.req("POST", `columns/${view.columns[1].id}/move`, { after: view.columns[0].id }));
    ok(await o.req("POST", `columns/${view.columns[1].id}/move`, { before: view.columns[2].id }));
    expect(await revOf(id)).toBe(before);
    expect(await auditCount(`board:${id}`)).toBe(audits);
    expect((await db.select().from(cardEvents).where(eq(cardEvents.boardId, id))).length).toBe(rows);
    // And a real change spends exactly one.
    expect(ok<BoardSummary>(await o.req("PATCH", `boards/${id}`, { name: "Different" })).rev).toBe(before + 1);
  });

  it("an empty PATCH is 400 Nothing to update; a description of \"\" clears it", async () => {
    const { o, roomId } = await cast();
    const view = await createBoard(o, roomId, { name: "Desc", description: "words" });
    refused(await o.req("PATCH", `boards/${view.board.id}`, {}), 400, "Nothing to update");
    refused(await o.req("PATCH", `columns/${view.columns[0].id}`, {}), 400, "Nothing to update");
    const cleared = ok<BoardSummary>(await o.req("PATCH", `boards/${view.board.id}`, { description: "" }));
    expect(cleared.description).toBeUndefined();
  });
});

describe("B2a: columns", () => {
  it("add at the end, before or after another; 12 a board; a bad neighbour 400; the board's rev rises once each", async () => {
    const { o, roomId } = await cast();
    const view = await createBoard(o, roomId);
    const id = view.board.id;
    const [todo, doing, done] = view.columns;
    const end = ok<BoardColumn>(await o.req("POST", `boards/${id}/columns`, { name: "Archive" }), 201);
    const front = ok<BoardColumn>(await o.req("POST", `boards/${id}/columns`, { name: "Ideas", before: todo.id }), 201);
    const mid = ok<BoardColumn>(await o.req("POST", `boards/${id}/columns`, { name: "Review", after: doing.id, done: false }), 201);
    const both = ok<BoardColumn>(await o.req("POST", `boards/${id}/columns`, { name: "Testing", after: mid.id, before: done.id }), 201);
    const order = (await getBoard(o, id)).columns.map((c) => c.name);
    expect(order).toEqual(["Ideas", "To do", "Doing", "Review", "Testing", "Done", "Archive"]);
    expect(end.boardId).toBe(id);
    expect(front.done).toBe(false);
    expect(both.position > mid.position && both.position < done.position).toBe(true);
    expect(await revOf(id)).toBe(1 + 4);
    const other = await createBoard(o, roomId);
    refused(await o.req("POST", `boards/${id}/columns`, { name: "x", before: other.columns[0].id }), 400);
    refused(await o.req("POST", `boards/${id}/columns`, { name: "x", after: done.id, before: todo.id }), 400);
    refused(await o.req("POST", `boards/${id}/columns`, { name: "x".repeat(41) }), 400);
    refused(await o.req("POST", `boards/${id}/columns`, { name: " " }), 400);
    for (let i = 7; i < MAX_COLUMNS_PER_BOARD; i++) ok(await o.req("POST", `boards/${id}/columns`, { name: `C${i}` }), 201);
    refused(await o.req("POST", `boards/${id}/columns`, { name: "thirteenth" }), 409, /12 columns/);
  });

  it("rename and done; move answers the whole order; moving needs a place", async () => {
    const { o, roomId } = await cast();
    const view = await createBoard(o, roomId);
    const [todo, doing, done] = view.columns;
    const renamed = ok<BoardColumn>(await o.req("PATCH", `columns/${doing.id}`, { name: "In progress", done: true }));
    expect(renamed).toMatchObject({ id: doing.id, name: "In progress", done: true });
    const order = ok<BoardColumn[]>(await o.req("POST", `columns/${todo.id}/move`, { after: done.id }));
    expect(order.map((c) => c.id)).toEqual([doing.id, done.id, todo.id]);
    refused(await o.req("POST", `columns/${todo.id}/move`, {}), 400);
    refused(await o.req("POST", `columns/${todo.id}/move`, { after: todo.id }), 400);
    const kinds = (await db.select().from(cardEvents).where(eq(cardEvents.boardId, view.board.id))).map((e) => [e.kind, e.data]);
    expect(kinds).toEqual([
      ["board.created", {}],
      ["column.renamed", { columnId: doing.id, name: true, done: true }],
      ["column.moved", { columnId: todo.id }],
    ]);
  });

  it("delete: the last column 409; a column holding an archived card 409 without moveTo; moveTo carries every card", async () => {
    const { o, roomId } = await cast();
    const view = await createBoard(o, roomId);
    const id = view.board.id;
    const [todo, doing, done] = view.columns;
    // No card routes until B3a: an archived card and a live one, written as B3a will write them.
    const at = new Date(t);
    const base = { boardId: id, roomId, rev: 1, createdByType: "user" as const, createdById: o.id, createdAt: at, updatedAt: at };
    await db.insert(cards).values([
      { ...base, columnId: doing.id, number: 1, title: "archived one", position: "V", archivedAt: at },
      { ...base, columnId: doing.id, number: 2, title: "live one", position: "k" },
      { ...base, columnId: done.id, number: 3, title: "already done", position: "V" },
    ]);
    refused(await o.req("DELETE", `columns/${doing.id}`), 409, /holds cards/);
    refused(await o.req("DELETE", `columns/${doing.id}?moveTo=${doing.id}`), 400);
    refused(await o.req("DELETE", `columns/${doing.id}?moveTo=00000000-0000-4000-8000-000000000000`), 400);
    refused(await o.req("DELETE", `columns/${doing.id}?moveTo=nonsense`), 400);
    const rev = await revOf(id);
    ok(await o.req("DELETE", `columns/${doing.id}?moveTo=${done.id}`), 204);
    expect(await revOf(id)).toBe(rev + 1);
    const moved = await db.select().from(cards).where(eq(cards.boardId, id));
    expect(moved.every((c) => c.columnId === done.id)).toBe(true);
    // Review fix 2026-12-03 (boards/card-keys.ts): an archived card holds no place. The live card goes after what was
    // there; the archived one changes column and keeps the key it had (here "V", the key the live #3 also holds), so
    // the order is told on live cards only. Before, all three were sorted by key and expected as [3, 1, 2].
    const inDone = moved.filter((c) => !c.archivedAt).sort((x, y) => (x.position < y.position ? -1 : 1)).map((c) => c.number);
    expect(inDone).toEqual([3, 2]);
    expect(moved.find((c) => c.number === 1)!.position).toBe("V");
    expect(moved.filter((c) => c.number !== 3).every((c) => c.rev === rev + 1)).toBe(true);
    const ev = await db.select().from(cardEvents).where(and(eq(cardEvents.boardId, id), eq(cardEvents.kind, "card.moved")));
    expect(ev.map((e) => e.data)).toEqual([
      { fromColumnId: doing.id, toColumnId: done.id }, { fromColumnId: doing.id, toColumnId: done.id },
    ]);
    // An empty column goes without moveTo; the last one never does.
    ok(await o.req("DELETE", `columns/${todo.id}`), 204);
    refused(await o.req("DELETE", `columns/${done.id}`), 409, /at least one column/);
    refused(await o.req("DELETE", `columns/${todo.id}`), 404, "Column not found");
  });

  it("two simultaneous column moves end in one of the two serial orders, with consecutive revs", async () => {
    const { o, a, roomId } = await cast();
    // PGlite runs one transaction at a time, so this shows the serial outcome and the revs; that two open transactions
    // on PostgreSQL queue on the board row is the board lock's job (core/lock-order.test.ts pins that it is taken).
    for (let round = 0; round < 5; round++) {
      const view = await createBoard(o, roomId);
      const [x, y, z] = view.columns;
      const start = await revOf(view.board.id);
      const [r1, r2] = await Promise.all([
        o.req("POST", `columns/${x.id}/move`, { after: z.id }), // x to the end
        a.req("POST", `columns/${y.id}/move`, { before: x.id }), // y just before x
      ]);
      expect(r1.statusCode, r1.body).toBe(200);
      expect(r2.statusCode, r2.body).toBe(200);
      const final = (await getBoard(o, view.board.id)).columns.map((c) => c.id);
      // x's move first: [y, z, x], then y before x: [z, y, x]. y's first: [y, x, z], then x after z: [y, z, x].
      const serial = [[z.id, y.id, x.id], [y.id, z.id, x.id]];
      expect(serial).toContainEqual(final);
      // Each answer is the whole order as its own write left it: the second one's is the final order.
      const answers = [r1.json() as BoardColumn[], r2.json() as BoardColumn[]].map((cols) => cols.map((c) => c.id));
      expect(answers).toContainEqual(final);
      // Both moved something, so the revs are start+1 and start+2: consecutive, none skipped, none shared.
      expect(await revOf(view.board.id)).toBe(start + 2);
      expect(await auditCount(`column:${x.id}`)).toBe(1);
      expect(await auditCount(`column:${y.id}`)).toBe(1);
    }
  });
});

describe("B2a: agents, ids, the person bucket", () => {
  it("an agent reads (names always, the description only under full) and gets 403 on every write", async () => {
    const { o, a, b, roomId } = await cast();
    // A person brings at most two agents into a room: three owners, one agent each.
    ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
    const owners = { mentions: o, since_join: a, full: b };
    const view = await createBoard(o, roomId, { name: "Agent Board", description: "SECRET-PLAN" });
    const id = view.board.id;
    const col = view.columns[0].id;
    for (const scope of ["mentions", "since_join", "full"] as const) {
      const bot = await agentIn(owners[scope], roomId, scope, o);
      // Beta card #49 (2026-12-17): the room owner's own agent starts trusted; taken away here, so all three are untrusted.
      if (owners[scope] === o) ok(await o.req("DELETE", `rooms/${roomId}/agents/${bot.agent.id}/trusted`));
      const list = ok<BoardSummary[]>(await bearer(bot.key, "GET", `rooms/${roomId}/boards`));
      const got = ok<BoardView>(await bearer(bot.key, "GET", `boards/${id}`));
      expect(list[0].name).toBe("Agent Board");
      expect(got.columns.map((c) => c.name)).toEqual(["To do", "Doing", "Done"]);
      if (scope === "full") {
        expect(got.board.description).toBe("SECRET-PLAN");
        expect(list[0].description).toBe("SECRET-PLAN");
      } else {
        expect(JSON.stringify(got)).not.toContain("SECRET-PLAN");
        expect(JSON.stringify(list)).not.toContain("SECRET-PLAN");
      }
      // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the five board-structure writes reach agents now and ask `arrange`, so an
      // agent the room hasn't trusted is the service's 403 (rooms/trusted.test.ts has the trusted ones); a column's delete
      // stays people only (the hook's 403).
      for (const [method, url, body] of [
        ["POST", `rooms/${roomId}/boards`, { name: "bot board" }], ["PATCH", `boards/${id}`, { name: "x" }],
        ["POST", `boards/${id}/columns`, { name: "x" }], ["PATCH", `columns/${col}`, { name: "x" }],
        ["POST", `columns/${col}/move`, { after: view.columns[1].id }],
      ] as const) {
        refused(await bearer(bot.key, method, url, body), 403, NOT_TRUSTED);
      }
      refused(await bearer(bot.key, "DELETE", `columns/${col}`), 403, NOT_FOR_AGENTS);
    }
    expect(await revOf(id)).toBe(1);
  });

  it("uppercase ids are the same ids on every route (path, before/after, moveTo)", async () => {
    const { o, roomId } = await cast();
    const U = (s: string) => s.toUpperCase();
    const view = await createBoard(o, U(roomId));
    expect(view.board.roomId).toBe(roomId);
    const id = view.board.id;
    const [todo, doing, done] = view.columns;
    expect(ok<BoardSummary[]>(await o.req("GET", `rooms/${U(roomId)}/boards`))).toHaveLength(1);
    expect((await getBoard(o, U(id))).board.id).toBe(id);
    ok(await o.req("PATCH", `boards/${U(id)}`, { name: "Upper" }));
    const col = ok<BoardColumn>(await o.req("POST", `boards/${U(id)}/columns`, { name: "Up", before: U(todo.id) }), 201);
    expect((await getBoard(o, id)).columns[0].id).toBe(col.id);
    ok(await o.req("PATCH", `columns/${U(col.id)}`, { name: "Up again" }));
    const order = ok<BoardColumn[]>(await o.req("POST", `columns/${U(col.id)}/move`, { after: U(done.id) }));
    expect(order.at(-1)!.id).toBe(col.id);
    ok(await o.req("DELETE", `columns/${U(doing.id)}?moveTo=${U(done.id)}`), 204);
  });

  it(`the person bucket ${BOARD_WRITE_PERSON}: the ${BOARD_WRITES_PER_PERSON_ROOM_MIN + 1}st write in a minute is 429; another room is its own`, async () => {
    const { o, roomId } = await cast();
    const view = await createBoard(o, roomId); // write 1
    const col = view.columns[0].id;
    for (let i = 2; i <= BOARD_WRITES_PER_PERSON_ROOM_MIN; i++) {
      ok(await o.req("PATCH", `columns/${col}`, { name: `Name ${i}` }));
    }
    const res = await o.req("PATCH", `columns/${col}`, { name: "one too many" });
    refused(res, 429, /^Slow down$/);
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    // Another room has its own count.
    const other = await roomWith(o, [], unique("other"));
    await createBoard(o, other);
    t += 61_000; // the window slides on the app clock
    ok(await o.req("PATCH", `columns/${col}`, { name: "after a minute" }));
  }, 60_000); // 121 writes through the app: past 5 s under a full suite's load (2026-12-03, L1a gate run)
});
