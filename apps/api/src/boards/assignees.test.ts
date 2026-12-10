// What: PHASE3-SPEC B5, assignees over REST: every rule in its Tests list that doesn't need a socket (sockets, the wait
// route and MCP reads are in assignees-live.test.ts), each as its own named test. Assigning a person (one notification,
// one line, one history row; a repeat writes nothing), a self-assignment (no notification), an agent's read of a hidden
// card going 404, 200 and 404 again around its assignment, the collapse (ten unassign and reassign rounds in a minute:
// one line, one notification), who may assign whom and every refusal in its order, the 10-assignee cap, GET /cards/mine,
// a notification that carries no title once the card is out of reach, every way out of a room releasing the seat, and
// the rate buckets.
// Why: an assignment is the one board write that changes what an agent may READ. So the tests that matter most here
// are the ones about the door it opens: an agent can never open it for itself on a card it cannot see, never for
// another member at all, and the door closes again (reads, lists, notifications) when the assignment goes, by an
// unassign or by the member leaving the room.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, a fake app clock, no port).
// B6 (2026-12-03): what an assignee reads of comments, and its card.comment notification, are in boards/comments.test.ts.
// What makes it stale: M1 (removeMember becomes the one caller of releaseSeat), M8 (canNotify: an assigner the assignee blocked is the same
// 404 as a stranger), a number in the rate table (boards/limits.ts) or MAX_ASSIGNEES.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import {
  MAX_ASSIGNEES,
  type BoardView, type CardActivityPage, type CardSummary, type CardView, type CreatedAgentKey, type MessagePage,
  type NotificationsPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, boards, cardAssignees, cardEvents, cards, messages, notifications, unitMentions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { registeredBuckets } from "../core/limits.js";
import { CANT_WORK } from "../core/access.js";
import {
  BOARD_ASSIGN_PERSON, BOARD_ASSIGNS_PER_PERSON_ROOM_MIN, BOARD_WRITE_AGENT, BOARD_WRITE_OWNER, BOARD_WRITE_PERSON, BOARD_WRITE_ROOM,
} from "./limits.js";
import {
  AGENT_ASSIGNS_ITSELF, AGENT_UNASSIGNS_ITSELF, ASSIGN_COLLAPSE_MS, MY_CARDS_MAX, NO_SUCH_MEMBER, NOTIFIED_TITLE_MAX, TOO_MANY_ASSIGNEES,
} from "./assignees.js";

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
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const bearerOn = (a: ReturnType<typeof buildApp>) => (key: string, method: Method, url: string, payload?: object) =>
  a.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const as = (key: string, method: Method, url: string, payload?: object) => bearerOn(app)(key, method, url, payload);

const newBoard = async (p: Person, roomId: string, body: object = { name: unique("Board") }) =>
  ok<BoardView>(await p.req("POST", `rooms/${roomId}/boards`, body), 201);
const newCard = async (p: Person, boardId: string, body: object = { title: unique("Card") }) =>
  ok<CardView>(await p.req("POST", `boards/${boardId}/cards`, body), 201);
const revOf = async (boardId: string) => (await db.select({ rev: boards.rev }).from(boards).where(eq(boards.id, boardId)))[0].rev;
const who = (p: Person | CreatedAgentKey) => ("agent" in p ? `agent/${p.agent.id}` : `user/${p.id}`);
const assignees = (id: string, p: Person | CreatedAgentKey) => `cards/${id}/assignees/${who(p)}`;
const namesOn = (c: CardSummary) => c.assignees.map((a) => a.id).sort();
const bell = async (p: Person) => ok<NotificationsPage>(await p.req("GET", "notifications")).notifications;
const agentBell = async (k: CreatedAgentKey) => ok<NotificationsPage>(await as(k.key, "GET", "notifications")).notifications;
/** The room's stored system lines about one card, oldest first, as stored. */
const linesOf = async (roomId: string, cardId: string) =>
  (await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system"))).orderBy(asc(messages.seq)))
    .filter((l) => (l.system as any)?.cardId === cardId);
const eventsOf = async (cardId: string) =>
  (await db.select().from(cardEvents).where(eq(cardEvents.cardId, cardId)).orderBy(asc(cardEvents.id))).map((e) => ({ kind: e.kind, data: e.data as any, by: e.actorId }));

/** Owner O, mod M, members A and B, guest G, one room; agents may be brought by members. */
async function cast() {
  const [o, m, a, b, g] = await Promise.all(["Owner", "Mod", "Member", "Other", "Guest"].map((s) => person(app, unique(s))));
  const roomId = await roomWith(o, [m, a, b, g], unique("assign room"));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" }));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" }));
  ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
  return { o, m, a, b, g, roomId };
}

/** `owner` brings an agent; `mod` (the room owner, who may set any scope) sets its scope. */
async function agentIn(owner: Person, roomId: string, scope: "full" | "since_join" | "mentions", mod = owner): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Assign Bot") }), 201);
  ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  ok(await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  return made;
}

/**
 * The usual scene: the cast, a board, a card made BEFORE any agent joined (hidden from `mentions` and `since_join`),
 * then one agent per scope (two brought by the owner, the `full` one by the mod).
 */
async function scene() {
  const c = await cast();
  t += 1000;
  const board = await newBoard(c.o, c.roomId);
  const hidden = await newCard(c.o, board.board.id, { title: "HIDE-ME before the agents", body: "HIDE-ME body" });
  t += 1000;
  const ment = await agentIn(c.o, c.roomId, "mentions");
  const since = await agentIn(c.o, c.roomId, "since_join");
  const full = await agentIn(c.m, c.roomId, "full", c.o); // a person brings at most two agents into a room
  t += 1000;
  return { ...c, board, hidden, ment, since, full };
}

describe("B5: assigning", () => {
  it("assign a person: one notification with the card's fields, one line, one history row, one audit row; a repeat writes nothing", async () => {
    const { o, a, b, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const long = `Long ${"x".repeat(190)}`;
    const card = await newCard(o, board.board.id, { title: long });
    t += 5000;
    const rev = await revOf(board.board.id);
    const got = ok<CardView>(await o.req("PUT", assignees(card.id, a)));
    expect(namesOn(got)).toEqual([a.id]);
    expect(got.assignees[0]).toMatchObject({ type: "user", id: a.id, name: a.name, isAgent: false });
    expect(got.rev).toBe(rev + 1); // one board rev, and the card takes it
    expect(await revOf(board.board.id)).toBe(rev + 1);
    expect(got.version).toBe(card.version); // the text's version is left alone
    expect(Date.parse(got.updatedAt)).toBe(t);
    expect(got.body).toBe("");
    // One notification, for the assignee only: the room, the board, the card (title cut to 140), who assigned.
    const mine = await bell(a);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toEqual({
      id: mine[0].id, kind: "card.assigned", createdAt: new Date(t).toISOString(),
      roomId, roomName: expect.any(String), boardId: board.board.id, cardId: card.id, cardNumber: card.number,
      cardTitle: `${long.slice(0, NOTIFIED_TITLE_MAX - 1)}…`,
      by: expect.objectContaining({ type: "user", id: o.id, name: o.name }),
    });
    expect(mine[0].cardTitle!.length).toBe(NOTIFIED_TITLE_MAX);
    for (const other of [o, b]) expect(await bell(other)).toEqual([]);
    // The stored payload holds ids only.
    const [stored] = await db.select().from(notifications).where(eq(notifications.userId, a.id));
    expect(stored.payload).toEqual({ roomId, boardId: board.board.id, cardId: card.id, by: { type: "user", id: o.id } });
    // One line in the room: ids and fixed words, the assignee named.
    const lines = (await linesOf(roomId, card.id)).filter((l) => (l.system as any).kind === "card.assigned");
    expect(lines).toHaveLength(1);
    expect(lines[0].body).toBe(`card #${card.number} assigned`);
    expect(lines[0].system).toEqual({
      kind: "card.assigned", boardId: board.board.id, cardId: card.id, cardNumber: card.number, assignee: { type: "user", id: a.id },
    });
    expect(lines[0].authorId).toBe(o.id);
    // The history row and the audit row.
    expect((await eventsOf(card.id)).at(-1)).toEqual({
      kind: "card.assigned", data: { memberType: "user", memberId: a.id, line: true, notified: true }, by: o.id,
    });
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.action, "card.assign"), eq(auditLog.target, `card:${card.id}`)));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "user", actorId: o.id, roomId });
    // The card reads show the assignee: the card, the board, the activity.
    expect(namesOn(ok<CardView>(await b.req("GET", `cards/${card.id}`)))).toEqual([a.id]);
    expect(namesOn(ok<BoardView>(await b.req("GET", `boards/${board.board.id}`)).cards[0])).toEqual([a.id]);
    expect(ok<CardActivityPage>(await b.req("GET", `cards/${card.id}/activity`)).events[0]).toMatchObject({
      kind: "card.assigned", data: { memberType: "user", memberId: a.id }, actor: expect.objectContaining({ id: o.id }),
    });
    // A repeat: 200, and nothing at all is written.
    t += 1000;
    const again = ok<CardView>(await b.req("PUT", assignees(card.id, a)));
    expect(again.rev).toBe(rev + 1);
    expect(again.updatedAt).toBe(got.updatedAt);
    expect(await revOf(board.board.id)).toBe(rev + 1);
    expect(await bell(a)).toHaveLength(1);
    expect((await linesOf(roomId, card.id)).filter((l) => (l.system as any).kind === "card.assigned")).toHaveLength(1);
    expect((await eventsOf(card.id)).filter((e) => e.kind === "card.assigned")).toHaveLength(1);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "card.assign"), eq(auditLog.target, `card:${card.id}`)))).toHaveLength(1);
  });

  it("none for self-assign: no notification row at all, the line and the history row still written", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const card = await newCard(o, board.board.id);
    expect(namesOn(ok<CardView>(await a.req("PUT", assignees(card.id, a))))).toEqual([a.id]);
    expect(await bell(a)).toEqual([]);
    expect(await db.select().from(notifications).where(eq(notifications.userId, a.id))).toEqual([]);
    expect((await eventsOf(card.id)).at(-1)).toEqual({
      kind: "card.assigned", data: { memberType: "user", memberId: a.id, line: true, notified: false }, by: a.id,
    });
    const lines = (await linesOf(roomId, card.id)).filter((l) => (l.system as any).kind === "card.assigned");
    expect(lines.map((l) => [l.authorId, (l.system as any).assignee])).toEqual([[a.id, { type: "user", id: a.id }]]);
    // Someone else assigning them later, inside the window: the first notification they are owed is still written.
    ok(await a.req("DELETE", assignees(card.id, a)));
    ok(await o.req("PUT", assignees(card.id, a)));
    expect(await bell(a)).toHaveLength(1);
    expect((await linesOf(roomId, card.id)).filter((l) => (l.system as any).kind === "card.assigned")).toHaveLength(1); // the line is collapsed
  });

  it("uppercase ids in the URL reach the same card and member", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const card = await newCard(o, board.board.id);
    const up = `cards/${card.id.toUpperCase()}/assignees/user/${a.id.toUpperCase()}`;
    expect(namesOn(ok<CardView>(await o.req("PUT", up)))).toEqual([a.id]);
    expect(await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, card.id))).toHaveLength(1);
    expect(namesOn(ok<CardView>(await o.req("DELETE", up)))).toEqual([]);
    // The type is a fixed word, not an id: any other spelling names no member.
    refused(await o.req("PUT", `cards/${card.id}/assignees/USER/${a.id}`), 404, NO_SUCH_MEMBER);
  });
});

describe("B5: who may assign whom, and every refusal in its order", () => {
  it("non-member target and unknown id the same 404; a bad type or id too", async () => {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const card = await newCard(o, board.board.id);
    const stranger = await person(app, unique("Stranger"));
    const outside = ok<CreatedAgentKey>(await stranger.req("POST", "agents", { name: unique("Outside Bot") }), 201);
    const answers = [
      await o.req("PUT", assignees(card.id, stranger)), // a real person who is not in the room
      await o.req("PUT", `cards/${card.id}/assignees/user/00000000-0000-4000-8000-000000000000`), // nobody
      await o.req("PUT", assignees(card.id, outside)), // a real agent that is not in the room
      await o.req("PUT", `cards/${card.id}/assignees/agent/00000000-0000-4000-8000-000000000000`),
      await o.req("PUT", `cards/${card.id}/assignees/agent/${o.id}`), // a person's id under the wrong type
      await o.req("PUT", `cards/${card.id}/assignees/robot/${o.id}`),
      await o.req("PUT", `cards/${card.id}/assignees/user/not-an-id`),
      await o.req("DELETE", assignees(card.id, stranger)),
      await o.req("DELETE", `cards/${card.id}/assignees/user/00000000-0000-4000-8000-000000000000`),
      await o.req("DELETE", `cards/${card.id}/assignees/robot/${o.id}`),
    ];
    for (const res of answers) refused(res, 404, NO_SUCH_MEMBER);
    expect(new Set(answers.map((r) => r.body)).size).toBe(1); // byte for byte the same answer
    expect(await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, card.id))).toEqual([]);
    expect(await eventsOf(card.id)).toHaveLength(1); // only card.created
    // A card that doesn't exist, or of a room I'm not in, is the card's 404, whatever the member.
    refused(await o.req("PUT", `cards/00000000-0000-4000-8000-000000000000/assignees/user/${o.id}`), 404, "Card not found");
    refused(await stranger.req("PUT", assignees(card.id, stranger)), 404, "Card not found");
    refused(await stranger.req("DELETE", assignees(card.id, o)), 404, "Card not found");
  });

  it("agent assigning another 403, itself on a visible card 200, on a hidden card 404", async () => {
    const s = await scene();
    const { o, a, ment, since, full, hidden, board, roomId } = s;
    const visible = await newCard(o, board.board.id, { title: "made after the agents" }); // since_join and full see it
    // Another member, a person or an agent, on a card it can see: never.
    for (const target of [a, since, ment]) refused(await as(full.key, "PUT", assignees(hidden.id, target)), 403, AGENT_ASSIGNS_ITSELF);
    for (const target of [a, full, ment]) refused(await as(since.key, "PUT", assignees(visible.id, target)), 403, AGENT_ASSIGNS_ITSELF);
    expect(await db.select().from(cardAssignees).where(eq(cardAssignees.roomId, roomId))).toEqual([]);
    // Itself on a card it can see: 200, with no notification.
    expect(namesOn(ok<CardView>(await as(since.key, "PUT", assignees(visible.id, since))))).toEqual([since.agent.id]);
    expect(namesOn(ok<CardView>(await as(full.key, "PUT", assignees(hidden.id, full))))).toEqual([full.agent.id]);
    expect(await agentBell(since)).toEqual([]);
    expect(await agentBell(full)).toEqual([]);
    // Itself on a card its scope hides: the card's 404, exactly what an unknown id gets, and nothing is written.
    const unknown = await as(ment.key, "PUT", `cards/00000000-0000-4000-8000-000000000000/assignees/agent/${ment.agent.id}`);
    for (const k of [ment, since]) {
      const self = await as(k.key, "PUT", assignees(hidden.id, k));
      refused(self, 404, "Card not found");
      expect(self.body).toBe(unknown.body);
      // The same answer whoever it names and whatever the verb: a hidden card is 404 before anything about the member.
      for (const res of [
        await as(k.key, "PUT", assignees(hidden.id, a)),
        await as(k.key, "PUT", `cards/${hidden.id}/assignees/robot/nobody`),
        await as(k.key, "DELETE", assignees(hidden.id, k)),
        await as(k.key, "DELETE", assignees(hidden.id, full)),
      ]) {
        refused(res, 404, "Card not found");
        expect(res.body).toBe(unknown.body);
      }
      refused(await as(k.key, "GET", `cards/${hidden.id}`), 404, "Card not found"); // and it did not open
    }
    expect((await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, hidden.id))).map((r) => r.memberId)).toEqual([full.agent.id]);
    // An agent removes only itself, too.
    ok(await o.req("PUT", assignees(visible.id, a)));
    refused(await as(since.key, "DELETE", assignees(visible.id, a)), 403, AGENT_UNASSIGNS_ITSELF);
    refused(await as(full.key, "DELETE", assignees(visible.id, since)), 403, AGENT_UNASSIGNS_ITSELF);
    expect(namesOn(ok<CardView>(await as(since.key, "DELETE", assignees(visible.id, since))))).toEqual([a.id]);
    // An agent's take and release: history and audit rows carry the agent as the actor.
    expect((await eventsOf(visible.id)).filter((e) => e.by === since.agent.id).map((e) => e.kind)).toEqual(["card.assigned", "card.unassigned"]);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.target, `card:${visible.id}`), eq(auditLog.actorId, since.agent.id)));
    expect(audits.map((r) => r.action).sort()).toEqual(["card.assign", "card.unassign"]);
  });

  it("the order: the card's 404, the member's 404, 403 without work, 403 for an agent naming another, then 409s under the lock", async () => {
    const { o, a, b, g, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const card = await newCard(o, board.board.id);
    const stranger = await person(app, unique("Stranger"));
    const bot = await agentIn(a, roomId, "full", o);
    // A guest (no `work`): a member who doesn't exist is still the 404; a real one is the 403.
    refused(await g.req("PUT", assignees(card.id, stranger)), 404, NO_SUCH_MEMBER);
    refused(await g.req("PUT", assignees(card.id, a)), 403, CANT_WORK);
    refused(await g.req("PUT", assignees(card.id, g)), 403, CANT_WORK); // not even themselves
    refused(await g.req("DELETE", assignees(card.id, a)), 403, CANT_WORK);
    // A guest can BE assigned by someone who may work.
    expect(namesOn(ok<CardView>(await a.req("PUT", assignees(card.id, g))))).toEqual([g.id]);
    // An agent whose `work` is off: 403 for itself; naming another member, the work 403 comes first.
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { work: false }));
    refused(await as(bot.key, "PUT", assignees(card.id, bot)), 403, CANT_WORK);
    refused(await as(bot.key, "PUT", assignees(card.id, b)), 403, CANT_WORK);
    refused(await as(bot.key, "PUT", assignees(card.id, stranger)), 404, NO_SUCH_MEMBER);
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { work: true }));
    refused(await as(bot.key, "PUT", assignees(card.id, b)), 403, AGENT_ASSIGNS_ITSELF);
    // An archived card: 409 for assign and unassign; nothing changes.
    ok(await o.req("POST", `cards/${card.id}/archive`));
    refused(await o.req("PUT", assignees(card.id, a)), 409, "This card is archived");
    refused(await o.req("DELETE", assignees(card.id, g)), 409, "This card is archived");
    refused(await o.req("PUT", assignees(card.id, stranger)), 404, NO_SUCH_MEMBER); // the 404 still first
    ok(await o.req("POST", `cards/${card.id}/restore`));
    // An archived board: 409, said before the card's own state.
    ok(await o.req("PATCH", `boards/${board.board.id}`, { archived: true }));
    refused(await o.req("PUT", assignees(card.id, a)), 409, "This board is archived");
    refused(await o.req("DELETE", assignees(card.id, g)), 409, "This board is archived");
    expect((await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, card.id))).map((r) => r.memberId)).toEqual([g.id]);
  });

  it("11th assignee 409; one already on the card still answers 200", async () => {
    const { o, m, a, b, g, roomId } = await cast();
    const more = await Promise.all(Array.from({ length: MAX_ASSIGNEES - 4 }, () => person(app, unique("Crowd"))));
    const code = ok(await o.req("POST", `rooms/${roomId}/invites`, {}), 201).code as string;
    for (const p of more) ok(await p.req("POST", `invites/${code}/accept`));
    const board = await newBoard(o, roomId);
    const card = await newCard(o, board.board.id);
    const ten = [o, m, a, b, ...more];
    expect(ten).toHaveLength(MAX_ASSIGNEES);
    for (const p of ten) ok(await o.req("PUT", assignees(card.id, p)));
    const rev = await revOf(board.board.id);
    refused(await o.req("PUT", assignees(card.id, g)), 409, TOO_MANY_ASSIGNEES);
    expect(TOO_MANY_ASSIGNEES).toBe("A card holds at most 10 assignees");
    expect(await revOf(board.board.id)).toBe(rev);
    expect(await bell(g)).toEqual([]);
    expect(namesOn(ok<CardView>(await o.req("PUT", assignees(card.id, a))))).toEqual(ten.map((p) => p.id).sort()); // a repeat, at the cap
    // One leaves the card and the 11th fits.
    ok(await o.req("DELETE", assignees(card.id, m)));
    expect(namesOn(ok<CardView>(await o.req("PUT", assignees(card.id, g))))).toContain(g.id);
    // Assignees come back in the order they were assigned.
    const order = ok<CardView>(await o.req("GET", `cards/${card.id}`)).assignees.map((x) => x.id);
    expect(order).toEqual([o, a, b, ...more, g].map((p) => p.id));
  });
});

describe("B5: an assignment opens the card to an agent, and unassigning closes it", () => {
  it("assign an agent under mentions: its GET card goes 404 to 200, with the board read, the list and the activity", async () => {
    const { o, ment, since, hidden, board } = await scene();
    for (const k of [ment, since]) refused(await as(k.key, "GET", `cards/${hidden.id}`), 404, "Card not found");
    expect(ok<BoardView>(await as(ment.key, "GET", `boards/${board.board.id}`)).cards).toEqual([]);
    ok(await o.req("PUT", assignees(hidden.id, ment)));
    const read = ok<CardView>(await as(ment.key, "GET", `cards/${hidden.id}`));
    expect(read).toMatchObject({ title: "HIDE-ME before the agents", body: "HIDE-ME body" });
    expect(namesOn(read)).toEqual([ment.agent.id]);
    expect(ok<BoardView>(await as(ment.key, "GET", `boards/${board.board.id}`)).cards.map((c) => c.id)).toEqual([hidden.id]);
    expect(ok<CardActivityPage>(await as(ment.key, "GET", `cards/${hidden.id}/activity`)).events.map((e) => e.kind)).toEqual(["card.assigned", "card.created"]);
    expect(ok<CardSummary[]>(await as(ment.key, "GET", "cards/mine")).map((c) => c.id)).toEqual([hidden.id]);
    // With `work` it may now write the card it was handed.
    ok(await as(ment.key, "PATCH", `cards/${hidden.id}`, { version: 1, body: "working on it" }));
    // Its notification is open: it names the card it was handed.
    expect(await agentBell(ment)).toEqual([expect.objectContaining({
      kind: "card.assigned", cardId: hidden.id, cardNumber: hidden.number, cardTitle: "HIDE-ME before the agents",
      by: expect.objectContaining({ id: o.id }),
    })]);
    // Nobody else's scope changed: the other narrow agent still reads 404 and has no notification.
    refused(await as(since.key, "GET", `cards/${hidden.id}`), 404, "Card not found");
    expect(await agentBell(since)).toEqual([]);
  });

  it("unassign: 404 again; the line and the notification stay listed, the notification closed", async () => {
    const { o, ment, hidden, roomId } = await scene();
    ok(await o.req("PUT", assignees(hidden.id, ment)));
    ok<CardView>(await as(ment.key, "GET", `cards/${hidden.id}`));
    t += 1000;
    const rev = ok<CardView>(await o.req("GET", `cards/${hidden.id}`)).rev;
    const after = ok<CardView>(await o.req("DELETE", assignees(hidden.id, ment)));
    expect(namesOn(after)).toEqual([]);
    expect(after.rev).toBe(rev + 1);
    expect((await eventsOf(hidden.id)).at(-1)).toEqual({ kind: "card.unassigned", data: { memberType: "agent", memberId: ment.agent.id }, by: o.id });
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "card.unassign"), eq(auditLog.target, `card:${hidden.id}`)))).toHaveLength(1);
    // Every card door is shut again, with the unknown-id answer.
    for (const [method, url, body] of [
      ["GET", `cards/${hidden.id}`], ["GET", `cards/${hidden.id}/activity`], ["PATCH", `cards/${hidden.id}`, { version: 2, body: "x" }],
      ["POST", `cards/${hidden.id}/archive`], ["PUT", assignees(hidden.id, ment)], ["DELETE", assignees(hidden.id, ment)],
    ] as [Method, string, object?][]) {
      refused(await as(ment.key, method, url, body), 404, "Card not found");
    }
    expect(ok<CardSummary[]>(await as(ment.key, "GET", "cards/mine"))).toEqual([]);
    // The notification is still listed, closed: nothing of the card, the board or the room.
    const closed = await agentBell(ment);
    expect(closed).toEqual([{ id: closed[0].id, kind: "card.assigned", createdAt: closed[0].createdAt, closed: true }]);
    // The line names a card it may no longer see, so since beta card #8 (2026-12-10, core/access.ts cardLine) it is out
    // of its feed (before, it stayed: ids and fixed words).
    const feed = ok<MessagePage>(await as(ment.key, "GET", `rooms/${roomId}/messages`)).messages.filter((m) => m.system);
    expect(feed.map((m) => m.body)).toEqual([]);
    expect(JSON.stringify(feed)).not.toContain("HIDE-ME");
    // A repeat of the unassign by a person: 200, nothing written.
    expect(ok<CardView>(await o.req("DELETE", assignees(hidden.id, ment))).rev).toBe(rev + 1);
    expect((await eventsOf(hidden.id)).filter((e) => e.kind === "card.unassigned")).toHaveLength(1);
  });

  it("a notification for a card no longer visible carries no title", async () => {
    const { o, a, b, ment, hidden, board, roomId } = await scene();
    const TITLE = "HIDE-ME before the agents";
    // The agent, unassigned: closed. Assigned again after the window: a new open row; the old one opens with it.
    ok(await o.req("PUT", assignees(hidden.id, ment)));
    expect(JSON.stringify(await agentBell(ment))).toContain(TITLE);
    ok(await o.req("DELETE", assignees(hidden.id, ment)));
    const shut = await as(ment.key, "GET", "notifications");
    expect(shut.body).not.toContain("HIDE-ME");
    for (const secret of [hidden.id, board.board.id, roomId, o.id]) expect(shut.body).not.toContain(secret);
    expect(ok<NotificationsPage>(shut).notifications[0]).not.toHaveProperty("cardTitle");
    // A person who leaves the room: their row closes the same way, and it opens again if they come back.
    ok(await o.req("PUT", assignees(hidden.id, a)));
    expect((await bell(a))[0]).toMatchObject({ cardTitle: TITLE, roomId });
    ok(await a.req("DELETE", `rooms/${roomId}/members/me`), 204);
    const left = await a.req("GET", "notifications");
    expect(left.body).not.toContain("HIDE-ME");
    expect(ok<NotificationsPage>(left).notifications).toEqual([expect.objectContaining({ kind: "card.assigned", closed: true })]);
    expect(ok<NotificationsPage>(left).notifications[0]).not.toHaveProperty("cardTitle");
    // The title is read from the card as it is now, never from the stored row: a retitle shows, cut to 140.
    ok(await o.req("PUT", assignees(hidden.id, b)));
    ok(await o.req("PATCH", `cards/${hidden.id}`, { version: 1, title: "renamed since" }));
    expect((await bell(b))[0]).toMatchObject({ cardTitle: "renamed since" });
    // A deleted room closes every row.
    const name = ok(await o.req("GET", `rooms/${roomId}`)).name as string;
    ok(await o.req("DELETE", `rooms/${roomId}`, { confirmName: name }), 204);
    const gone = await b.req("GET", "notifications");
    expect(gone.body).not.toContain("renamed since");
    expect(ok<NotificationsPage>(gone).notifications).toEqual([expect.objectContaining({ kind: "card.assigned", closed: true })]);
  });

  it("an agent's scope narrowed after it took a card keeps the card it was assigned, and only that", async () => {
    const { o, full, hidden, board, roomId } = await scene();
    const other = await newCard(o, board.board.id, { title: "HIDE-ME other" });
    ok(await as(full.key, "PUT", assignees(hidden.id, full))); // it could see everything, and took this one
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${full.agent.id}`, { scope: "mentions" }));
    ok(await as(full.key, "GET", `cards/${hidden.id}`));
    refused(await as(full.key, "GET", `cards/${other.id}`), 404, "Card not found");
    refused(await as(full.key, "PUT", assignees(other.id, full)), 404, "Card not found"); // it can't pull the other one in
    ok(await as(full.key, "DELETE", assignees(hidden.id, full))); // it lets go: the answer is its last look
    refused(await as(full.key, "GET", `cards/${hidden.id}`), 404, "Card not found");
    refused(await as(full.key, "PUT", assignees(hidden.id, full)), 404, "Card not found"); // and it can't take it back
  });
});

describe("B5: the collapse", () => {
  it("unassign and reassign ten times in a minute: one line, one notification; card_events holds every one", async () => {
    const { o, a, ment, hidden, roomId } = await scene();
    for (const target of [a, ment]) {
      const start = t;
      for (let i = 0; i < 10; i++) {
        ok(await o.req("PUT", assignees(hidden.id, target)));
        t += 3000;
        ok(await o.req("DELETE", assignees(hidden.id, target)));
        t += 3000;
      }
      expect(t - start).toBe(60_000);
      ok(await o.req("PUT", assignees(hidden.id, target))); // the eleventh, and it stays
      const id = "agent" in target ? target.agent.id : target.id;
      const mine = (await linesOf(roomId, hidden.id)).filter((l) => (l.system as any).assignee?.id === id);
      expect(mine, "one line").toHaveLength(1);
      const rows = await db.select().from(notifications).where("agent" in target ? eq(notifications.agentId, id) : eq(notifications.userId, id));
      expect(rows, "one notification").toHaveLength(1);
      const events = (await eventsOf(hidden.id)).filter((e) => e.data.memberId === id);
      expect(events.filter((e) => e.kind === "card.assigned")).toHaveLength(11);
      expect(events.filter((e) => e.kind === "card.unassigned")).toHaveLength(10);
      expect(events.filter((e) => e.data.line === true || e.data.notified === true)).toHaveLength(1); // only the first told anyone
      // Past the window (10 minutes after the line), the next assignment tells again.
      ok(await o.req("DELETE", assignees(hidden.id, target)));
      t = start + ASSIGN_COLLAPSE_MS - 1000;
      ok(await o.req("PUT", assignees(hidden.id, target)));
      ok(await o.req("DELETE", assignees(hidden.id, target)));
      expect((await linesOf(roomId, hidden.id)).filter((l) => (l.system as any).assignee?.id === id)).toHaveLength(1);
      t = start + ASSIGN_COLLAPSE_MS + 1000;
      ok(await o.req("PUT", assignees(hidden.id, target)));
      expect((await linesOf(roomId, hidden.id)).filter((l) => (l.system as any).assignee?.id === id)).toHaveLength(2);
      expect(await db.select().from(notifications).where("agent" in target ? eq(notifications.agentId, id) : eq(notifications.userId, id))).toHaveLength(2);
      t += 1000;
    }
    expect(ASSIGN_COLLAPSE_MS).toBe(600_000);
  });

  it("assignment lines are outside the 60 s skip rule and the room's 10 board lines a minute", async () => {
    const { o, m, a, b, g, roomId } = await cast();
    t += 120_000; // a fresh minute for this room's line window
    const board = await newBoard(o, roomId); // board line 1
    const cardsMade: CardView[] = [];
    for (let i = 0; i < 9; i++) cardsMade.push(await newCard(o, board.board.id)); // board lines 2..10: the window is full
    const dropped = await newCard(o, board.board.id);
    expect(await linesOf(roomId, dropped.id)).toEqual([]); // the 11th board line was dropped
    // Five assignments by one actor on one card, seconds after that actor's card.created line for it: all five post.
    const card = cardsMade[0];
    for (const p of [o, m, a, b, g]) ok(await o.req("PUT", assignees(card.id, p)));
    expect((await linesOf(roomId, card.id)).map((l) => (l.system as any).kind)).toEqual([
      "card.created", "card.assigned", "card.assigned", "card.assigned", "card.assigned", "card.assigned",
    ]);
    // And an assignment line never holds off the actor's next board line for the card (the skip rule doesn't count it).
    t += 61_000;
    ok(await m.req("PUT", assignees(dropped.id, a)));
    t += 1000;
    ok(await m.req("POST", `cards/${dropped.id}/archive`));
    expect((await linesOf(roomId, dropped.id)).map((l) => (l.system as any).kind)).toEqual(["card.assigned", "card.archived"]);
    for (const l of await linesOf(roomId, card.id)) expect(l.body).toMatch(/^card #\d+ (created|assigned)$/);
  });
});

describe("B5: GET /cards/mine", () => {
  it("/cards/mine skips hidden, archived and archived-board cards; newest change first; one room on request", async () => {
    const { o, a, b, roomId } = await cast();
    const bot = await agentIn(a, roomId, "mentions", o);
    const board = await newBoard(o, roomId);
    const shelved = await newBoard(o, roomId);
    const [first, second, archived] = [await newCard(o, board.board.id), await newCard(o, board.board.id), await newCard(o, board.board.id)];
    const onShelved = await newCard(o, shelved.board.id);
    const notMine = await newCard(o, board.board.id);
    // A second room they are both in, and a room they will leave.
    const other = await roomWith(o, [a], unique("second room"));
    ok(await o.req("PATCH", `rooms/${other}/settings`, { agents: { policy: "members" } }));
    ok(await a.req("POST", `rooms/${other}/agents`, { agentId: bot.agent.id }), 201);
    const elsewhere = await newCard(o, (await newBoard(o, other)).board.id);
    const leaving = await roomWith(o, [a], unique("left room"));
    ok(await o.req("PATCH", `rooms/${leaving}/settings`, { agents: { policy: "members" } }));
    ok(await a.req("POST", `rooms/${leaving}/agents`, { agentId: bot.agent.id }), 201);
    const leftBehind = await newCard(o, (await newBoard(o, leaving)).board.id);
    const doomed = await roomWith(o, [a], unique("doomed room"));
    const inDoomed = await newCard(o, (await newBoard(o, doomed)).board.id);
    for (const target of [a, bot]) {
      for (const c of [first, second, archived, onShelved, elsewhere, leftBehind]) {
        t += 1000;
        ok(await o.req("PUT", assignees(c.id, target)));
      }
    }
    ok(await o.req("PUT", assignees(inDoomed.id, a)));
    ok(await o.req("PUT", assignees(notMine.id, b)));
    t += 1000;
    ok(await o.req("POST", `cards/${archived.id}/archive`));
    ok(await o.req("PATCH", `boards/${shelved.board.id}`, { archived: true }));
    ok(await o.req("DELETE", `rooms/${doomed}`, { confirmName: ok(await o.req("GET", `rooms/${doomed}`)).name }), 204);
    // They leave the third room (the agent with its owner). Then a row is put back by hand, as data from before
    // releaseSeat existed would look: assigned in a room they are not in. It must not be listed.
    ok(await a.req("DELETE", `rooms/${leaving}/members/me`), 204);
    expect(await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, leftBehind.id))).toEqual([]);
    await db.insert(cardAssignees).values([
      { cardId: leftBehind.id, roomId: leaving, memberType: "user", memberId: a.id, byType: "user", byId: o.id, at: new Date(t) },
      { cardId: leftBehind.id, roomId: leaving, memberType: "agent", memberId: bot.agent.id, byType: "user", byId: o.id, at: new Date(t) },
    ]);
    t += 1000;
    ok(await o.req("PATCH", `cards/${first.id}`, { version: 1, body: "touched last" })); // the newest change
    for (const get of [(u: string) => a.req("GET", u), (u: string) => as(bot.key, "GET", u)]) {
      const mine = ok<CardSummary[]>(await get("cards/mine"));
      expect(mine.map((c) => c.id)).toEqual([first.id, elsewhere.id, second.id]);
      expect(mine[0]).not.toHaveProperty("body");
      expect(mine[0]).toMatchObject({ boardId: board.board.id, roomId, number: first.number, title: first.title });
      expect(ok<CardSummary[]>(await get(`cards/mine?roomId=${roomId}`)).map((c) => c.id)).toEqual([first.id, second.id]);
      expect(ok<CardSummary[]>(await get(`cards/mine?roomId=${other.toUpperCase()}`)).map((c) => c.id)).toEqual([elsewhere.id]);
      // A room I'm not in (left, deleted, unknown, not an id): the unknown-room 404.
      for (const id of [leaving, doomed, "00000000-0000-4000-8000-000000000000", "nope"]) {
        refused(await get(`cards/mine?roomId=${id}`), 404, "Room not found");
      }
      refused(await get("cards/mine?room=x"), 400); // a closed query: a misspelt name is not silently everything
    }
    expect(ok<CardSummary[]>(await b.req("GET", "cards/mine")).map((c) => c.id)).toEqual([notMine.id]);
    expect(ok<CardSummary[]>(await o.req("GET", "cards/mine"))).toEqual([]);
    expect(MY_CARDS_MAX).toBe(200);
  });
});

describe("B5: leaving a room releases the seat", () => {
  it("an assignee leaves: the assignment goes with a higher rev, a history row says so, and coming back starts clean", async () => {
    const { o, a, b, roomId } = await cast();
    const [board, second] = [await newBoard(o, roomId), await newBoard(o, roomId)];
    const [c1, c2] = [await newCard(o, board.board.id), await newCard(o, board.board.id)];
    const c3 = await newCard(o, second.board.id);
    const untouched = await newCard(o, board.board.id);
    for (const c of [c1, c2, c3]) ok(await o.req("PUT", assignees(c.id, a)));
    ok(await o.req("PUT", assignees(c1.id, b)));
    ok(await o.req("PUT", assignees(untouched.id, b)));
    const revs = [await revOf(board.board.id), await revOf(second.board.id)];
    const was = ok<CardView>(await o.req("GET", `cards/${untouched.id}`));
    t += 1000;
    ok(await a.req("DELETE", `rooms/${roomId}/members/me`), 204);
    // One rev per board that held one, however many of its cards they were on; each such card takes it.
    expect([await revOf(board.board.id), await revOf(second.board.id)]).toEqual([revs[0] + 1, revs[1] + 1]);
    const [r1, r2, r3] = await Promise.all([c1, c2, c3].map(async (c) => ok<CardView>(await o.req("GET", `cards/${c.id}`))));
    expect(namesOn(r1)).toEqual([b.id]);
    expect(namesOn(r2)).toEqual([]);
    expect(namesOn(r3)).toEqual([]);
    expect([r1.rev, r2.rev, r3.rev]).toEqual([revs[0] + 1, revs[0] + 1, revs[1] + 1]);
    expect(Date.parse(r1.updatedAt)).toBe(t);
    expect(ok<CardView>(await o.req("GET", `cards/${untouched.id}`))).toEqual(was); // a card they were not on is not touched
    for (const c of [c1, c2, c3]) {
      expect((await eventsOf(c.id)).at(-1)).toEqual({
        kind: "card.unassigned", data: { memberType: "user", memberId: a.id, cause: "release" }, by: a.id,
      });
    }
    // Back through a new invite: not assigned to anything.
    const code = ok(await o.req("POST", `rooms/${roomId}/invites`, {}), 201).code as string;
    ok(await a.req("POST", `invites/${code}/accept`));
    expect(ok<CardSummary[]>(await a.req("GET", "cards/mine"))).toEqual([]);
  });

  it("every way out of a room releases the seat: leave, a person leaving with their agent, removal, a block, policy off, agent delete", async () => {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const hidden = await newCard(o, board.board.id, { title: "HIDE-ME seat" });
    const code = ok(await o.req("POST", `rooms/${roomId}/invites`, {}), 201).code as string;
    t += 1000;
    /**
     * A new member and their agent under `mentions`, the agent assigned to the hidden card and mentioned on it (as B6
     * will write it). A new owner each time: a blocked or removed agent would hold its owner's next one out.
     */
    const seated = async () => {
      const owner = await person(app, unique("Seat Owner"));
      ok(await owner.req("POST", `invites/${code}/accept`));
      const bot = await agentIn(owner, roomId, "mentions", o);
      ok(await o.req("PUT", assignees(hidden.id, bot)));
      await db.insert(unitMentions).values({
        unitType: "card", unitId: hidden.id, roomId, memberType: "agent", memberId: bot.agent.id, via: "comment", sourceId: hidden.id,
        byType: "user", byId: o.id, at: new Date(t),
      });
      ok(await as(bot.key, "GET", `cards/${hidden.id}`));
      return { owner, bot };
    };
    const ways: [string, (bot: CreatedAgentKey, owner: Person) => Promise<unknown>, boolean][] = [
      ["the agent leaves", async (bot) => ok(await as(bot.key, "DELETE", `rooms/${roomId}/members/me`), 204), true],
      ["its owner removes it", async (bot, owner) => ok(await owner.req("DELETE", `rooms/${roomId}/agents/${bot.agent.id}`), 204), true],
      ["the room owner removes it", async (bot) => ok(await o.req("DELETE", `rooms/${roomId}/agents/${bot.agent.id}`), 204), false],
      ["a mod blocks it", async (bot) => ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { blocked: true })), false],
      ["its owner leaves the room", async (_bot, owner) => ok(await owner.req("DELETE", `rooms/${roomId}/members/me`), 204), false],
      ["its owner deletes it", async (bot, owner) => ok(await owner.req("DELETE", `agents/${bot.agent.id}`), 204), false],
      ["the room turns agents off", async () => ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "off" } })), false],
    ];
    for (const [name, leave, readd] of ways) {
      const { owner, bot } = await seated();
      const rev = await revOf(board.board.id);
      t += 1000;
      await leave(bot, owner);
      expect(await db.select().from(cardAssignees).where(eq(cardAssignees.memberId, bot.agent.id)), name).toEqual([]);
      expect(await db.select().from(unitMentions).where(eq(unitMentions.memberId, bot.agent.id)), name).toEqual([]);
      expect(await revOf(board.board.id), name).toBe(rev + 1);
      const card = ok<CardView>(await o.req("GET", `cards/${hidden.id}`));
      expect(card.assignees.map((x) => x.id), name).not.toContain(bot.agent.id);
      expect(card.rev, name).toBe(rev + 1);
      expect((await eventsOf(hidden.id)).at(-1), name).toMatchObject({
        kind: "card.unassigned", data: { memberType: "agent", memberId: bot.agent.id, cause: "release" },
      });
      if (readd) {
        // Brought back: it starts clean. The card it was handed in its first stay is unknown to it.
        t += 1000;
        ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
        refused(await as(bot.key, "GET", `cards/${hidden.id}`), 404, "Card not found");
        expect(ok<CardSummary[]>(await as(bot.key, "GET", "cards/mine")), name).toEqual([]);
        expect(ok<BoardView>(await as(bot.key, "GET", `boards/${board.board.id}`)).cards, name).toEqual([]);
        refused(await as(bot.key, "PUT", assignees(hidden.id, bot)), 404, "Card not found");
        // Its old notification for the card went with it (a removal deletes an agent's notifications for the room).
        expect(await agentBell(bot), name).toEqual([]);
      }
    }
    // A member with nothing assigned leaving spends no board rev.
    const idle = await person(app, unique("Idle"));
    ok(await idle.req("POST", `invites/${code}/accept`));
    const rev = await revOf(board.board.id);
    ok(await idle.req("DELETE", `rooms/${roomId}/members/me`), 204);
    expect(await revOf(board.board.id)).toBe(rev);
  });

  it("an agent deleted while its room was deleted holds no card once the room is restored", async () => {
    const { o, a, roomId } = await cast();
    const name = ok<{ name: string }>(await o.req("GET", `rooms/${roomId}`)).name;
    const board = await newBoard(o, roomId);
    const card = await newCard(o, board.board.id, { title: "HIDE-ME parked" });
    const bot = await agentIn(a, roomId, "mentions", o);
    ok(await o.req("PUT", assignees(card.id, bot)));
    await db.insert(unitMentions).values({
      unitType: "card", unitId: card.id, roomId, memberType: "agent", memberId: bot.agent.id, via: "comment", sourceId: card.id,
      byType: "user", byId: o.id, at: new Date(t),
    });
    const rev = await revOf(board.board.id);
    t += 1000;
    // The room is deleted (its members parked), then the agent is deleted while it is parked, then the room comes back.
    ok(await o.req("DELETE", `rooms/${roomId}`, { confirmName: name }), 204);
    ok(await a.req("DELETE", `agents/${bot.agent.id}`), 204);
    t += 1000;
    ok(await o.req("POST", `rooms/${roomId}/restore`));
    // The restore leaves the deleted agent out of the room, and lets go of its seat as any other way out does.
    expect(ok<{ id: string }[]>(await o.req("GET", `rooms/${roomId}/members`)).map((m) => m.id)).not.toContain(bot.agent.id);
    expect(await db.select().from(cardAssignees).where(eq(cardAssignees.memberId, bot.agent.id))).toEqual([]);
    expect(await db.select().from(unitMentions).where(eq(unitMentions.memberId, bot.agent.id))).toEqual([]);
    const back = ok<CardView>(await o.req("GET", `cards/${card.id}`));
    expect(back.assignees.map((x) => x.id)).not.toContain(bot.agent.id);
    expect(back.rev).toBe(rev + 1);
    expect(await revOf(board.board.id)).toBe(rev + 1);
    expect((await eventsOf(card.id)).at(-1)).toEqual({
      kind: "card.unassigned", data: { memberType: "agent", memberId: bot.agent.id, cause: "release" }, by: o.id,
    });
    // A restore with nobody left out spends no board rev.
    const kept = await newCard(o, board.board.id);
    ok(await o.req("PUT", assignees(kept.id, a)));
    const before = await revOf(board.board.id);
    ok(await o.req("DELETE", `rooms/${roomId}`, { confirmName: name }), 204);
    ok(await o.req("POST", `rooms/${roomId}/restore`));
    expect(await revOf(board.board.id)).toBe(before);
    expect(namesOn(ok<CardView>(await o.req("GET", `cards/${kept.id}`)))).toEqual([a.id]);
  });

  it("someone still on a card after leaving (an old row) can be taken off it; nobody unknown can", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const card = await newCard(o, board.board.id);
    ok(await a.req("DELETE", `rooms/${roomId}/members/me`), 204);
    await db.insert(cardAssignees).values({ cardId: card.id, roomId, memberType: "user", memberId: a.id, byType: "user", byId: o.id, at: new Date(t) });
    refused(await o.req("PUT", assignees(card.id, a)), 404, NO_SUCH_MEMBER); // not a member: can't be assigned
    expect(namesOn(ok<CardView>(await o.req("DELETE", assignees(card.id, a))))).toEqual([]);
    refused(await o.req("DELETE", assignees(card.id, a)), 404, NO_SUCH_MEMBER); // now neither a member nor on the card
  });
});

describe("B5: rate", () => {
  it("the bucket is registered with the spec's number", () => {
    const byName = new Map(registeredBuckets().map((b) => [b.name, b]));
    expect(byName.get(BOARD_ASSIGN_PERSON)).toMatchObject({ limit: 30, windowMs: 60_000, keys: ["person", "room"] });
    expect(BOARD_ASSIGNS_PER_PERSON_ROOM_MIN).toBe(30);
  });

  it("the 31st person assignment in a minute 429; a refused one costs nothing; an agent's take counts with its card writes", async () => {
    const { o, a, b, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const card = await newCard(o, board.board.id);
    const stranger = await person(app, unique("Stranger"));
    t += 61_000;
    for (let i = 0; i < 15; i++) {
      ok(await o.req("PUT", assignees(card.id, a)));
      refused(await o.req("PUT", assignees(card.id, stranger)), 404, NO_SUCH_MEMBER); // refused: refunded
      ok(await o.req("DELETE", assignees(card.id, a)));
      t += 1000;
    }
    const over = await o.req("PUT", assignees(card.id, a)); // the 31st
    refused(over, 429, /^Slow down$/);
    expect(Number(over.headers["retry-after"])).toBeGreaterThan(0);
    refused(await o.req("DELETE", assignees(card.id, a)), 429, /^Slow down$/);
    // It is its own bucket: the same person's card writes, and another person's assignments, still pass.
    ok(await o.req("PATCH", `cards/${card.id}`, { version: 1, body: "still editing" }));
    ok(await b.req("PUT", assignees(card.id, a)));
    // Per room: the same person in another room is not held.
    const other = await roomWith(o, [], unique("other room"));
    const elsewhere = await newCard(o, (await newBoard(o, other)).board.id);
    ok(await o.req("PUT", assignees(elsewhere.id, o)));
    t += 61_000;
    ok(await o.req("PUT", assignees(card.id, o)));
    // An agent's take and release count where its card writes count, not in the person bucket.
    let tt = Date.parse("2026-12-03T18:00:00Z");
    const small = buildApp({
      db, clock: () => new Date(tt), badKeyLimiter: new LoginLimiter(100_000),
      limits: { [BOARD_WRITE_AGENT]: 3, [BOARD_WRITE_OWNER]: 30, [BOARD_WRITE_ROOM]: 60, [BOARD_WRITE_PERSON]: 120, [BOARD_ASSIGN_PERSON]: 2 },
    });
    await small.ready();
    try {
      const call = bearerOn(small);
      const bot = await agentIn(o, roomId, "full");
      ok(await call(bot.key, "PUT", assignees(card.id, bot)));
      ok(await call(bot.key, "DELETE", assignees(card.id, bot)));
      ok(await call(bot.key, "PUT", assignees(card.id, bot)));
      refused(await call(bot.key, "DELETE", assignees(card.id, bot)), 429, /^Slow down$/); // its 4th card write
      refused(await call(bot.key, "POST", `boards/${board.board.id}/cards`, { title: "also held" }), 429, /^Slow down$/);
      tt += 61_000;
      ok(await call(bot.key, "DELETE", assignees(card.id, bot)));
    } finally {
      await small.close();
    }
  });
});
