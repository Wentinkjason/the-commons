// What: B3a's card writes re-read what they check under the board lock (B2a's pattern, board-races.test.ts). Each test
// puts a competing write between a card service's own checks and its transaction (testing/race.ts racingCtx) and checks
// the write answers as its checks would on the state it meets and leaves nothing behind: no rev, no card_events row, no
// audit row, no live event.
// Why: a card write that trusted its first read would let an agent whose `work` was switched off meanwhile still
// write, an agent whose scope was narrowed meanwhile edit a card it can no longer see, an edit land on a version someone
// else replaced, a card be edited or made on a board archived meanwhile, a 126th agent card or a 501st card be made, or
// two creates take one number.
// How to tell it works: `npm test -w apps/api`; with the re-reads under the lock removed these fail.
// What it can't show: PGlite runs one transaction at a time, so "between" means committed after the service's first
// reads and before its transaction began; that two open transactions queue on the board row on PostgreSQL is pinned by
// core/lock-order.test.ts.
// What makes it stale: a card service that opens more than one transaction (racingCtx fires before the first only).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { MAX_AGENT_CARDS_PER_BOARD, type Actor, type BoardView, type CardView, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, boards, cardEvents, cards } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import type { Ctx } from "../core/common.js";
import { archiveCard, createCard, restoreCard, updateCard } from "./cards.js";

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
const bot = (k: CreatedAgentKey): Actor => ({ type: "agent", id: k.agent.id });
const racing = (meanwhile: () => Promise<unknown>) => racingCtx(db, bus, meanwhile) as unknown as Ctx;
const bearer = (key: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

async function cast() {
  const o = await person(app, unique("Owner"));
  const a = await person(app, unique("Member"));
  const roomId = await roomWith(o, [a], unique("race room"));
  const view = (await o.req("POST", `rooms/${roomId}/boards`, { name: unique("Board") })).json() as BoardView;
  expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  const agent = (await a.req("POST", "agents", { name: unique("Race Bot") })).json() as CreatedAgentKey;
  expect((await a.req("POST", `rooms/${roomId}/agents`, { agentId: agent.agent.id })).statusCode).toBe(201);
  expect((await o.req("PATCH", `rooms/${roomId}/agents/${agent.agent.id}`, { scope: "full" })).statusCode).toBe(200);
  const card = (await o.req("POST", `boards/${view.board.id}/cards`, { title: "the card" })).json() as CardView;
  return { o, a, roomId, view, boardId: view.board.id, agent, card };
}

const revOf = async (boardId: string) => (await db.select({ rev: boards.rev }).from(boards).where(eq(boards.id, boardId)))[0].rev;
/** Nothing the refused write would have left: the rev as it was, no new card_events or audit row, no card event. */
async function untouched(boardId: string, rev: number, since: number, eventRows: number, actor: string) {
  expect(await revOf(boardId)).toBe(rev);
  expect((await db.select().from(cardEvents).where(eq(cardEvents.boardId, boardId))).length).toBe(eventRows);
  expect((await db.select().from(auditLog).where(and(eq(auditLog.actorId, actor))))
    .filter((r) => r.action.startsWith("card."))).toEqual([]);
  expect(events.slice(since).filter((e) => e.event.startsWith("card."))).toEqual([]);
}
const eventRowsOf = async (boardId: string) => (await db.select().from(cardEvents).where(eq(cardEvents.boardId, boardId))).length;

describe("B3a races: every card rule re-read under the board lock", () => {
  it("an agent's work switched off between the check and the lock: 403 on create, edit and archive", async () => {
    const { o, roomId, boardId, agent, card } = await cast();
    for (const call of [
      (ctx: Ctx) => createCard(ctx, bot(agent), boardId, { title: "late" }, {}),
      (ctx: Ctx) => updateCard(ctx, bot(agent), card.id, { version: 1, title: "late" }, {}),
      (ctx: Ctx) => archiveCard(ctx, bot(agent), card.id, {}),
    ]) {
      const rev = await revOf(boardId);
      const rows = await eventRowsOf(boardId);
      const since = events.length;
      const raced = racing(() => o.req("PATCH", `rooms/${roomId}/agents/${agent.agent.id}`, { work: false }));
      await expect(call(raced)).rejects.toMatchObject({ status: 403 });
      await untouched(boardId, rev, since, rows, agent.agent.id);
      expect((await o.req("PATCH", `rooms/${roomId}/agents/${agent.agent.id}`, { work: true })).statusCode).toBe(200);
    }
  });

  it("an agent's scope narrowed between the check and the lock: the card it could see is 404 on its edit", async () => {
    const { o, boardId, roomId, agent, card } = await cast();
    const rev = await revOf(boardId);
    const rows = await eventRowsOf(boardId);
    const since = events.length;
    const raced = racing(() => o.req("PATCH", `rooms/${roomId}/agents/${agent.agent.id}`, { scope: "mentions" }));
    await expect(updateCard(raced, bot(agent), card.id, { version: 1, body: "late" }, {})).rejects.toMatchObject({ status: 404, message: "Card not found" });
    await untouched(boardId, rev, since, rows, agent.agent.id);
  });

  it("an edit committed between the check and the lock: the stale version is 409 This card changed, reload it", async () => {
    const { o, a, boardId, card } = await cast();
    const raced = racing(() => o.req("PATCH", `cards/${card.id}`, { version: 1, title: "first in" }));
    await expect(updateCard(raced, me(a), card.id, { version: 1, title: "second" }, {}))
      .rejects.toMatchObject({ status: 409, message: "This card changed, reload it" });
    const [row] = await db.select().from(cards).where(eq(cards.id, card.id));
    expect([row.title, row.version]).toEqual(["first in", 2]);
    void boardId;
  });

  it("an archive committed between the check and the lock: the edit is 409; a second archive writes nothing", async () => {
    const { o, a, boardId, card } = await cast();
    let raced = racing(() => o.req("POST", `cards/${card.id}/archive`));
    await expect(updateCard(raced, me(a), card.id, { version: 1, title: "late" }, {})).rejects.toMatchObject({ status: 409, message: "This card is archived" });
    const rev = await revOf(boardId);
    raced = racing(() => Promise.resolve());
    const again = await archiveCard(raced, me(a), card.id, {});
    expect([again.archived, await revOf(boardId)]).toEqual([true, rev]);
    // And restore raced with another restore: one rev only.
    raced = racing(() => o.req("POST", `cards/${card.id}/restore`));
    const back = await restoreCard(raced, me(a), card.id, {});
    expect(back.archived).toBeUndefined();
    expect(await revOf(boardId)).toBe(rev + 1);
  });

  it("a board archived between the check and the lock: 409 on create and edit", async () => {
    const { o, a, boardId, card } = await cast();
    const raced = racing(() => o.req("PATCH", `boards/${boardId}`, { archived: true }));
    await expect(createCard(raced, me(a), boardId, { title: "late" }, {})).rejects.toMatchObject({ status: 409, message: "This board is archived" });
    await expect(updateCard(racing(() => Promise.resolve()), me(a), card.id, { version: 1, title: "late" }, {}))
      .rejects.toMatchObject({ status: 409, message: "This board is archived" });
  });

  it("the 125th agent card made between the check and the lock: the agent's create is 409; numbers stay unique", async () => {
    const { o, roomId, boardId, view, agent } = await cast();
    const at = new Date();
    await db.insert(cards).values(Array.from({ length: MAX_AGENT_CARDS_PER_BOARD - 1 }, (_, i) => ({
      boardId, roomId, columnId: view.columns[0].id, number: i + 2, title: `filler ${i}`, position: `b${String(i).padStart(4, "0")}`,
      rev: 1, createdByType: "agent" as const, createdById: agent.agent.id, createdAt: at, updatedAt: at,
    })));
    await db.update(boards).set({ nextNumber: MAX_AGENT_CARDS_PER_BOARD + 1 }).where(eq(boards.id, boardId));
    const raced = racing(() => bearer(agent.key, "POST", `boards/${boardId}/cards`, { title: "the 125th" }));
    await expect(createCard(raced, bot(agent), boardId, { title: "the 126th" }, {}))
      .rejects.toMatchObject({ status: 409, message: "Agents have filled their share of this board" });
    // A person's create raced with another person's: both land, on the next two numbers.
    const raced2 = racing(() => o.req("POST", `boards/${boardId}/cards`, { title: "first" }));
    const mine = await createCard(raced2, me(o), boardId, { title: "second" }, {});
    const numbers = (await db.select({ n: cards.number }).from(cards).where(eq(cards.boardId, boardId))).map((r) => r.n).sort((x, y) => x - y);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(mine.number).toBe(Math.max(...numbers));
  });
});
