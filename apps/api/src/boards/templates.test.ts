// What: TEMPLATES-SPEC T1, site templates on the board create over REST: every rule in T1's Tests list that doesn't need
// a socket (those are in templates-live.test.ts). The board, its columns and its starter cards in one transaction (a
// forced failure of the card insert leaves nothing), numbers 1..n and next_number n+1, rev 1, version 1, the caller as
// maker; card_events and audit rows; one board line and no card line; the refusals in the order they really answer;
// the new board.template.person bucket beside board.write.person.
// Why: a template lays down several rows in one write; any rule skipped here is a half-made board, a card numbered
// twice, a room flooded with lines, or a create, archive, create loop that lays hundreds of cards a minute.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, no port).
// What makes it stale: the owner changing a template's columns or card count (the plan-a-build numbers below), a cap or
// a bucket number changing (MAX_* in packages/shared, boards/limits.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import {
  MAX_BOARDS_PER_ROOM, UNKNOWN_TEMPLATE, siteTemplate,
  type BoardView, type CardView, type CreatedAgentKey,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, boardColumns, boards, cardEvents, cards, messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_TRUSTED } from "../core/access.js";
import { BOARD_TEMPLATES_PER_PERSON_ROOM_MIN, BOARD_WRITES_PER_PERSON_ROOM_MIN } from "./limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-03T12:00:00Z");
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
const bearer = (key: string, method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

const make = async (p: Person, roomId: string, body: object) => ok<BoardView>(await p.req("POST", `rooms/${roomId}/boards`, body), 201);
const build = (p: Person, roomId: string, name = unique("Build")) => make(p, roomId, { name, template: "plan-a-build" });

/** Owner O, mod M, members A and B, guest G, one room. Each cast starts a fresh minute so no test's buckets carry over. */
async function cast() {
  t += 61_000;
  const [o, m, a, b, g] = await Promise.all(["Owner", "Mod", "Maker", "Member", "Guest"].map((s) => person(app, unique(s))));
  const roomId = await roomWith(o, [m, a, b, g], unique("template room"));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" }));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" }));
  return { o, m, a, b, g, roomId };
}

/** Rows of every table a create writes, for one room: boards, their columns, cards, card_events, audit. */
async function rowsIn(roomId: string) {
  const ids = (await db.select({ id: boards.id }).from(boards).where(eq(boards.roomId, roomId))).map((r) => r.id);
  const num = async (q: Promise<{ n: number }[]>) => Number((await q)[0].n);
  return {
    boards: ids.length,
    columns: ids.length ? await num(db.select({ n: count() }).from(boardColumns).where(inArray(boardColumns.boardId, ids))) : 0,
    cards: await num(db.select({ n: count() }).from(cards).where(eq(cards.roomId, roomId))),
    events: await num(db.select({ n: count() }).from(cardEvents).where(eq(cardEvents.roomId, roomId))),
    audits: await num(db.select({ n: count() }).from(auditLog).where(and(eq(auditLog.roomId, roomId), inArray(auditLog.action, ["board.create", "card.create"])))),
  };
}

describe("T1: a board from a site template", () => {
  it("plan-a-build: five columns in order, done only on the last, six cards #1..#6 in their columns, rev 1, made by me", async () => {
    const { a, b, roomId } = await cast();
    const view = await build(a, roomId, "Our build");
    const tpl = siteTemplate("plan-a-build")!;
    expect(view.board).toMatchObject({ name: "Our build", rev: 1, createdBy: { id: a.id } });
    expect(view.columns.map((c) => [c.name, c.done])).toEqual([
      ["Ideas", false], ["Planned", false], ["Building", false], ["Testing", false], ["Done", true],
    ]);
    const colName = (id: string) => view.columns.find((c) => c.id === id)!.name;
    // Column by column, in board order (a column's cards by position): Ideas holds #6, Planned #1..#5 in the order given.
    const byColumn = view.columns.flatMap((col) => view.cards.filter((c) => c.columnId === col.id)
      .sort((x, y) => (x.position < y.position ? -1 : 1)).map((c) => [c.number, colName(c.columnId), c.title]));
    expect(byColumn).toEqual([
      [6, "Ideas", tpl.cards[5].title],
      ...tpl.cards.slice(0, 5).map((k, i) => [i + 1, "Planned", k.title]),
    ]);
    for (const c of view.cards) {
      expect(c).toMatchObject({ rev: 1, version: 1, createdBy: { id: a.id }, assignees: [] });
      expect(c.commentCount).toBeUndefined();
    }
    // A read afterwards answers the same; card #2's body is the checklist as written.
    expect(ok<BoardView>(await b.req("GET", `boards/${view.board.id}`))).toEqual(view);
    const two = ok<CardView>(await b.req("GET", `cards/${view.cards.find((c) => c.number === 2)!.id}`));
    expect(two.body).toBe("- [ ] parts\n- [ ] tools we already have\n- [ ] what we need to buy, and where");
    // next_number is 7: the next card made by hand is #7 (and spends rev 2).
    expect((await db.select({ next: boards.nextNumber }).from(boards).where(eq(boards.id, view.board.id)))[0].next).toBe(7);
    const seventh = ok<CardView>(await b.req("POST", `boards/${view.board.id}/cards`, { title: "by hand" }), 201);
    expect(seventh).toMatchObject({ number: 7, rev: 2 });
  });

  it("card_events: board.created {template} then six card.created; audit: one board.create, six card.create; one line, no card line", async () => {
    const { a, roomId } = await cast();
    const view = await build(a, roomId);
    const ev = await db.select().from(cardEvents).where(eq(cardEvents.boardId, view.board.id)).orderBy(cardEvents.id);
    expect(ev.map((e) => [e.kind, e.data])).toEqual([
      ["board.created", { template: "plan-a-build" }],
      ...[...view.cards].sort((x, y) => x.number - y.number).map((c) => ["card.created", { columnId: c.columnId }]),
    ]);
    expect(ev.slice(1).map((e) => e.cardId)).toEqual([...view.cards].sort((x, y) => x.number - y.number).map((c) => c.id));
    const audits = await db.select().from(auditLog).where(eq(auditLog.roomId, roomId));
    expect(audits.filter((r) => r.action === "board.create").map((r) => r.target)).toEqual([`board:${view.board.id}`]);
    expect(audits.filter((r) => r.action === "card.create").map((r) => r.target).sort()).toEqual(view.cards.map((c) => `card:${c.id}`).sort());
    const lines = await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")));
    expect(lines.map((l) => l.system)).toEqual([{ kind: "board.created", boardId: view.board.id }]);
  });

  it('"blank" and no template both give To do, Doing, Done and no cards; card_events {} as before', async () => {
    const { a, roomId } = await cast();
    for (const body of [{ name: unique("Plain") }, { name: unique("Blank"), template: "blank" }]) {
      const view = await make(a, roomId, body);
      expect(view.columns.map((c) => [c.name, c.done])).toEqual([["To do", false], ["Doing", false], ["Done", true]]);
      expect(view.cards).toEqual([]);
      const ev = await db.select().from(cardEvents).where(eq(cardEvents.boardId, view.board.id));
      expect(ev.map((e) => [e.kind, e.data])).toEqual([["board.created", {}]]);
      expect((await db.select({ next: boards.nextNumber }).from(boards).where(eq(boards.id, view.board.id)))[0].next).toBe(1);
    }
  });

  it("every site template lays down its own columns and cards", async () => {
    const { o, roomId } = await cast();
    for (const key of ["run-a-campaign", "plan-a-print"]) {
      const tpl = siteTemplate(key)!;
      const view = await make(o, roomId, { name: unique(tpl.name), template: key });
      expect(view.columns.map((c) => c.name)).toEqual(tpl.columns.map((c) => c.name));
      expect([...view.cards].sort((x, y) => x.number - y.number).map((c) => c.title)).toEqual(tpl.cards.map((k) => k.title));
      expect(view.cards.every((c) => c.columnId === view.columns[0].id)).toBe(true);
    }
  });

  it("an unknown key is 400 with the one sentence (unknown, empty, mis-cased, padded); a number is the schema's 400", async () => {
    // No site template is retired yet: the create asks siteTemplate, whose retired rule packages/shared/test/templates.test.ts
    // pins on a list with a retired one in it, so a retired key gets this same answer.
    const { o, roomId } = await cast();
    for (const template of ["nope", "", "Plan-A-Build", " plan-a-build"]) {
      refused(await o.req("POST", `rooms/${roomId}/boards`, { name: "x", template }), 400, UNKNOWN_TEMPLATE);
    }
    const num = await o.req("POST", `rooms/${roomId}/boards`, { name: "x", template: 5 });
    refused(num, 400);
    expect(num.json().error).not.toBe(UNKNOWN_TEMPLATE);
    expect(await rowsIn(roomId)).toEqual({ boards: 0, columns: 0, cards: 0, events: 0, audits: 0 });
  });

  it("who: a guest 403, an agent key 403, a DM 403, a non-member 404", async () => {
    const { o, g, roomId } = await cast();
    refused(await g.req("POST", `rooms/${roomId}/boards`, { name: "x", template: "plan-a-build" }), 403, "You can't change boards or docs in this room");
    ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
    const bot = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Template Bot") }), 201);
    ok(await o.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
    // Beta card #49 (2026-12-17): the room owner's own agent starts trusted; taken away, it is an untrusted agent again.
    ok(await o.req("DELETE", `rooms/${roomId}/agents/${bot.agent.id}/trusted`));
    // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the route reaches agents now; one the room hasn't trusted is the service's 403.
    refused(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "x", template: "plan-a-build" }), 403, NOT_TRUSTED);
    const stranger = await person(app, unique("Stranger"));
    refused(await stranger.req("POST", `rooms/${roomId}/boards`, { name: "x", template: "plan-a-build" }), 404, "Room not found");
    const p = await person(app, unique("Dm"));
    await roomWith(o, [p], unique("shared"));
    const dm = ok(await o.req("POST", "dms", { userId: p.id }), 201);
    refused(await o.req("POST", `rooms/${dm.id}/boards`, { name: "ours", template: "plan-a-build" }), 403, "A direct message has no boards");
    expect((await rowsIn(roomId)).boards).toBe(0);
  });

  it("the refusal order where two could both apply", async () => {
    const { o, g, roomId } = await cast();
    ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
    const bot = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Order Bot") }), 201);
    ok(await o.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
    // Beta card #49 (2026-12-17): the room owner's own agent starts trusted; taken away, it is an untrusted agent again.
    ok(await o.req("DELETE", `rooms/${roomId}/agents/${bot.agent.id}/trusted`));
    // An agent key with an unknown field: since P1 (2026-12-05) the route reaches agents, so the body schema answers
    // before the service's trust check (it was the auth hook's 403 while the route was people only).
    refused(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "x", colour: "red" }), 400);
    refused(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "x", template: "nope" }), 403, NOT_TRUSTED);
    // A guest with an unknown template: the work refusal comes before the template.
    refused(await g.req("POST", `rooms/${roomId}/boards`, { name: "x", template: "nope" }), 403, "You can't change boards or docs in this room");
    // A non-member with a bad name: the room's 404 first.
    const stranger = await person(app, unique("Stranger"));
    refused(await stranger.req("POST", `rooms/${roomId}/boards`, { name: " ", template: "plan-a-build" }), 404, "Room not found");
    // A member with a bad name and an unknown template: the name's 400.
    refused(await o.req("POST", `rooms/${roomId}/boards`, { name: " ", template: "nope" }), 400, "Board name can't be empty");
    // An unknown field beside a good template: the schema's 400.
    refused(await o.req("POST", `rooms/${roomId}/boards`, { name: "x", template: "plan-a-build", colour: "red" }), 400, "Unknown field: colour");
  });

  it("the 21st live board with a template is 409 and writes no columns or cards", async () => {
    const { o, roomId } = await cast();
    for (let i = 0; i < MAX_BOARDS_PER_ROOM; i++) await make(o, roomId, { name: unique("Fill") });
    const before = await rowsIn(roomId);
    refused(await o.req("POST", `rooms/${roomId}/boards`, { name: "one too many", template: "plan-a-build" }), 409, /20 live boards/);
    expect(await rowsIn(roomId)).toEqual(before);
  });

  it("a template board whose card insert fails leaves no board, no columns, no card_events and no audit row", async () => {
    const { o, roomId } = await cast();
    // A test-only trigger in this file's own database (no production hook): every card insert fails.
    await db.execute(sql.raw(`create function t1_refuse_cards() returns trigger language plpgsql as $$
      begin raise exception 't1 forced card insert failure'; end $$`));
    await db.execute(sql.raw("create trigger t1_refuse_cards before insert on cards for each row execute function t1_refuse_cards()"));
    try {
      const res = await o.req("POST", `rooms/${roomId}/boards`, { name: "Doomed", template: "plan-a-build" });
      expect(res.statusCode, res.body).toBe(500);
      expect(await rowsIn(roomId)).toEqual({ boards: 0, columns: 0, cards: 0, events: 0, audits: 0 });
      const lines = await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")));
      expect(lines).toEqual([]);
      // A Blank create lays no card, so the trigger never fires and it lands.
      await make(o, roomId, { name: "Blank still works" });
    } finally {
      await db.execute(sql.raw("drop trigger t1_refuse_cards on cards"));
      await db.execute(sql.raw("drop function t1_refuse_cards()"));
    }
    await build(o, roomId); // and with the trigger gone, the template lands
  });
});

describe("T1: the buckets", () => {
  it(`the ${BOARD_WRITES_PER_PERSON_ROOM_MIN + 1}st person board write in a minute is 429; a template create counts as one there`, async () => {
    const { o, roomId } = await cast();
    const view = await build(o, roomId); // write 1, however many cards it lays
    const col = view.columns[0].id;
    for (let i = 2; i <= BOARD_WRITES_PER_PERSON_ROOM_MIN; i++) ok(await o.req("PATCH", `columns/${col}`, { name: `Name ${i}` }));
    refused(await o.req("PATCH", `columns/${col}`, { name: "one too many" }), 429, /^Slow down$/);
  }, 30_000); // 121 requests: about 3 s alone, past vitest's 5 s when the whole suite runs at once

  it(`the ${BOARD_TEMPLATES_PER_PERSON_ROOM_MIN + 1}th templated create in a minute is 429 while Blank creates still pass; nothing of it is written`, async () => {
    const { o, a, roomId } = await cast();
    for (let i = 0; i < BOARD_TEMPLATES_PER_PERSON_ROOM_MIN; i++) await build(o, roomId);
    const before = await rowsIn(roomId);
    refused(await o.req("POST", `rooms/${roomId}/boards`, { name: "fifth", template: "plan-a-print" }), 429, /^Slow down$/);
    expect(await rowsIn(roomId)).toEqual(before);
    await make(o, roomId, { name: unique("Blank") });
    await make(o, roomId, { name: unique("Blank"), template: "blank" });
    // Another person in the same room has their own count.
    await build(a, roomId);
    // A refused templated create cost nothing in board.write.person either: the take is one.
    t += 61_000;
    await build(o, roomId);
  });

  it("a create, archive, create loop hits the 429 on its 5th templated create, with no 5th board's rows written", async () => {
    const { o, roomId } = await cast();
    for (let i = 0; i < BOARD_TEMPLATES_PER_PERSON_ROOM_MIN; i++) {
      const view = await build(o, roomId);
      ok(await o.req("PATCH", `boards/${view.board.id}`, { archived: true }));
    }
    const before = await rowsIn(roomId);
    expect(before.boards).toBe(4);
    expect(before.cards).toBe(24);
    refused(await o.req("POST", `rooms/${roomId}/boards`, { name: "loop", template: "plan-a-build" }), 429, /^Slow down$/);
    expect(await rowsIn(roomId)).toEqual(before);
  });
});
