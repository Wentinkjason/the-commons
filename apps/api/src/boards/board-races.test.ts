// What: B2a's writes re-read what they check under the board lock (the pattern of rooms/service.ts changeRole after
// outside review 2026-12-02, H5). Each test puts a competing write between a service's own checks and its transaction
// (testing/race.ts racingCtx) and then checks that the write answers as its checks would on the state it meets, spends
// no rev, and leaves no audit row, no card_events row and no live event.
// Why: a board write that trusted its first read would let a member demoted to guest meanwhile still change a board,
// write into a board archived meanwhile, move a column deleted meanwhile, push a room past 20 live boards, or delete a
// column a card landed in meanwhile (the card's column_id is RESTRICT: a 500).
// How to tell it works: `npm test -w apps/api`; with the re-reads under the lock removed these fail.
// What it can't show: PGlite runs one transaction at a time, so "between" means committed after the service's first
// reads and before its transaction began; that two open transactions queue on the board row (FOR UPDATE) on PostgreSQL
// is pinned by core/lock-order.test.ts, not run here.
// What makes it stale: a board service that opens more than one transaction (racingCtx fires before the first only).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Actor, BoardView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, boards, cardEvents, cards } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import type { Ctx } from "../core/common.js";
import { createBoard, createColumn, deleteColumn, moveColumn, updateBoard, updateColumn } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: BusEvent[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000) });
  bus.subscribe((ev) => events.push(ev));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const me = (p: Person): Actor => ({ type: "user", id: p.id });
const plain = () => ({ db, bus }) as unknown as Ctx;
const racing = (meanwhile: () => Promise<unknown>) => racingCtx(db, bus, meanwhile) as unknown as Ctx;

async function cast() {
  const o = await person(app, unique("Owner"));
  const a = await person(app, unique("Member"));
  const roomId = await roomWith(o, [a], unique("race room"));
  const view = (await o.req("POST", `rooms/${roomId}/boards`, { name: unique("Board") })).json() as BoardView;
  return { o, a, roomId, view, boardId: view.board.id };
}

/** Nothing the refused write would have left: the rev as it was, no audit row, no card_events row, no event. */
async function untouched(boardId: string, rev: number, since: number) {
  expect((await db.select({ rev: boards.rev }).from(boards).where(eq(boards.id, boardId)))[0].rev).toBe(rev);
  const kinds = (await db.select().from(cardEvents).where(eq(cardEvents.boardId, boardId))).map((e) => e.kind);
  expect(kinds.filter((k) => k.startsWith("column.") || k === "board.renamed")).toEqual([]);
  expect(events.slice(since).filter((e) => e.event.startsWith("board.") && (e.data as any)?.board?.id === boardId)).toEqual([]);
}

describe("B2a races: every rule re-read under the board lock", () => {
  it("a member demoted to guest between the check and the lock: 403, nothing written", async () => {
    const { o, a, roomId, boardId } = await cast();
    const since = events.length;
    const raced = racing(() => o.req("PATCH", `rooms/${roomId}/members/user/${a.id}`, { role: "guest" }));
    await expect(createColumn(raced, me(a), boardId, { name: "late" }, {})).rejects.toMatchObject({ status: 403 });
    await untouched(boardId, 1, since);
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "column.add")))
      .filter((r) => r.actorId === a.id)).toEqual([]);
  });

  it("a creator who left between the check and the lock: 404 on their board's PATCH", async () => {
    const o = await person(app, unique("Owner"));
    const a = await person(app, unique("Creator"));
    const roomId = await roomWith(o, [a], unique("race room"));
    const view = (await a.req("POST", `rooms/${roomId}/boards`, { name: "Mine" })).json() as BoardView;
    const since = events.length;
    const raced = racing(() => a.req("DELETE", `rooms/${roomId}/members/me`));
    await expect(updateBoard(raced, me(a), view.board.id, { name: "Still mine?" }, {})).rejects.toMatchObject({ status: 404 });
    await untouched(view.board.id, 1, since);
  });

  it("a board archived between the check and the lock: 409 on a column write", async () => {
    const { o, a, view, boardId } = await cast();
    const raced = racing(() => o.req("PATCH", `boards/${boardId}`, { archived: true }));
    await expect(updateColumn(raced, me(a), view.columns[0].id, { name: "late" }, {}))
      .rejects.toMatchObject({ status: 409, message: "This board is archived" });
    expect((await db.select().from(cardEvents).where(eq(cardEvents.boardId, boardId))).map((e) => e.kind))
      .toEqual(["board.created", "board.archived"]);
  });

  it("a column deleted between the check and the lock: 404 on its move; a neighbour deleted meanwhile: 400", async () => {
    const { o, a, view, boardId } = await cast();
    const [todo, doing, done] = view.columns;
    const since = events.length;
    let raced = racing(() => o.req("DELETE", `columns/${todo.id}`));
    await expect(moveColumn(raced, me(a), todo.id, { after: done.id }, {})).rejects.toMatchObject({ status: 404 });
    raced = racing(() => o.req("DELETE", `columns/${done.id}`));
    await expect(moveColumn(raced, me(a), doing.id, { after: done.id }, {})).rejects.toMatchObject({ status: 400 });
    expect(events.slice(since).filter((e) => e.event === "board.updated")).toHaveLength(2); // the two deletes only
  });

  it("the 20th live board made between the check and the lock: the next create is 409", async () => {
    const { o, roomId } = await cast();
    for (let i = 0; i < 18; i++) await o.req("POST", `rooms/${roomId}/boards`, { name: unique("Fill") });
    const raced = racing(() => o.req("POST", `rooms/${roomId}/boards`, { name: "the twentieth" }));
    await expect(createBoard(raced, me(o), roomId, { name: "the twenty-first" }, {})).rejects.toMatchObject({ status: 409 });
    expect((await db.select().from(boards).where(eq(boards.roomId, roomId)))).toHaveLength(20);
  });

  it("a card put in a column between the check and the lock: the delete without moveTo is 409, not a 500", async () => {
    const { o, roomId, view, boardId } = await cast();
    const col = view.columns[1];
    const at = new Date();
    const raced = racing(() => db.insert(cards).values({
      boardId, roomId, columnId: col.id, number: 1, title: "landed", position: "V", rev: 1,
      createdByType: "user", createdById: o.id, createdAt: at, updatedAt: at,
    }));
    await expect(deleteColumn(raced, me(o), col.id, {}, {})).rejects.toMatchObject({ status: 409 });
    expect((await db.select().from(cards).where(eq(cards.columnId, col.id)))).toHaveLength(1);
    // And the plain service, with moveTo, carries it.
    await deleteColumn(plain(), me(o), col.id, { moveTo: view.columns[0].id }, {});
    expect((await db.select().from(cards).where(eq(cards.boardId, boardId)))[0].columnId).toBe(view.columns[0].id);
  });
});
