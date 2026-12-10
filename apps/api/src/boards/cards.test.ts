// What: PHASE3-SPEC B3a, cards over REST: every rule in its Tests list that doesn't need a socket (sockets, the wait route,
// MCP and notifications are in cards-live.test.ts; races forced between a service's checks and its lock are in
// card-races.test.ts). The read-scope predicate joined on the board read, GET /cards/:id, the archived list and the
// activity list; a hidden card 404 on every card route; a re-added agent and its first stay's card; the stale version;
// a move (a column delete with moveTo) leaving `version` alone; numbers under 20 concurrent creates and never reused; the
// 500 cap and the agents' 125; the line skip rule on a fake clock; history for owner and mods only; the text rule; the
// agent buckets as Phase 2's A5a (one owner's two agents share, the room counts across owners).
// Why: B3a is where agents start writing. A card an agent may not see must not open through any route, a re-added
// agent must start clean, and nothing typed into a card may address, mention or notify anyone.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, a fake app clock, no port).
// What makes it stale: B4a's card move route (then "a move leaves version alone" can use it), B5's assignees (an
// assignment row is inserted straight into card_assignees here), B6's comments (a unit_mentions row likewise: the
// routes that write them are tested in boards/assignees.test.ts and boards/comments.test.ts), a number
// in the rate table (boards/limits.ts) or the caps (packages/shared MAX_*).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  MAX_AGENT_CARDS_PER_BOARD, MAX_CARDS_PER_BOARD,
  type BoardView, type CardActivityPage, type CardView, type CardsPage, type CreatedAgentKey, type UnitHistory,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import {
  auditLog, boards, cardAssignees, cardEvents, cards, messageMentions, messages, notifications, roomMembers, unitMentions,
  unitRevisions,
} from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import {
  BOARD_LINES_ROOM, BOARD_LINES_PER_ROOM_MIN, BOARD_WRITE_AGENT, BOARD_WRITE_OWNER, BOARD_WRITE_ROOM,
  BOARD_WRITES_PER_AGENT_ROOM_MIN, BOARD_WRITES_PER_OWNER_ROOM_MIN, BOARD_WRITES_PER_ROOM_MIN,
  BOARD_TEMPLATE_PERSON, BOARD_TEMPLATES_PER_PERSON_ROOM_MIN,
} from "./limits.js";
import { registeredBuckets } from "../core/limits.js";
import { AGENTS_SHARE_FULL } from "./cards.js"; // refusals ticket (2026-12-05): the sentence with its next step

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-03T09:00:00Z");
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
type Method = "GET" | "POST" | "PATCH" | "DELETE";
const bearerOn = (a: ReturnType<typeof buildApp>) => (key: string, method: Method, url: string, payload?: object) =>
  a.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const as = (key: string, method: Method, url: string, payload?: object) => bearerOn(app)(key, method, url, payload);

const newBoard = async (p: Person, roomId: string, body: object = { name: unique("Board") }) =>
  ok<BoardView>(await p.req("POST", `rooms/${roomId}/boards`, body), 201);
const newCard = async (p: Person, boardId: string, body: object = { title: unique("Card") }) =>
  ok<CardView>(await p.req("POST", `boards/${boardId}/cards`, body), 201);
const revOf = async (boardId: string) => (await db.select({ rev: boards.rev }).from(boards).where(eq(boards.id, boardId)))[0].rev;

/** Owner O, mod M, members A and B, guest G, one room; agents may be brought by members. */
async function cast() {
  const [o, m, a, b, g] = await Promise.all(["Owner", "Mod", "Member", "Other", "Guest"].map((s) => person(app, unique(s))));
  const roomId = await roomWith(o, [m, a, b, g], unique("card room"));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" }));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" }));
  ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
  return { o, m, a, b, g, roomId };
}

/** `owner` brings an agent; `mod` (the room owner, who may set any scope) sets its scope. */
async function agentIn(owner: Person, roomId: string, scope: "full" | "since_join" | "mentions", mod = owner): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Card Bot") }), 201);
  ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  ok(await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  return made;
}

/** A unit_mentions row, as B6 (a person's comment naming a member by id) writes it: addressed to one member, by a person. */
async function mention(cardId: string, roomId: string, to: { type: "user" | "agent"; id: string }, by: Person) {
  await db.insert(unitMentions).values({
    unitType: "card", unitId: cardId, roomId, memberType: to.type, memberId: to.id, via: "comment", sourceId: cardId,
    byType: "user", byId: by.id, at: new Date(t),
  });
}
/** A card_assignees row, as B5's route writes it (boards/assignees.ts; its own rules are in boards/assignees.test.ts). */
async function assign(cardId: string, roomId: string, to: { type: "user" | "agent"; id: string }, by: Person) {
  await db.insert(cardAssignees).values({ cardId, roomId, memberType: to.type, memberId: to.id, byType: "user", byId: by.id, at: new Date(t) });
}

describe("B3a: the read scope on every card read", () => {
  it("the predicate join for the board read, GET /cards/:id, the archived list and activity (three scopes and junk)", async () => {
    const { o, a, roomId } = await cast();
    t += 1000;
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const before = await newCard(o, id, { title: "made before the agents" });
    const assignedBefore = await newCard(o, id, { title: "assigned later" });
    const mentionedBefore = await newCard(o, id, { title: "mentioned later" });
    t += 1000;
    const full = await agentIn(o, roomId, "full");
    const since = await agentIn(o, roomId, "since_join");
    const ment = await agentIn(a, roomId, "mentions", o);
    const junk = await agentIn(a, roomId, "since_join", o);
    // Junk permissions read as the narrowest scope (core/access.ts agentPerms): `mentions`, and no work.
    await db.update(roomMembers).set({ permissions: "since_join" as never }).where(eq(roomMembers.memberId, junk.agent.id));
    t += 1000;
    const after = await newCard(o, id, { title: "made after the agents" });
    const self = ok<CardView>(await as(ment.key, "POST", `boards/${id}/cards`, { title: "the agent's own" }), 201);
    const ag = (k: CreatedAgentKey) => ({ type: "agent" as const, id: k.agent.id });
    await assign(assignedBefore.id, roomId, ag(ment), o);
    await assign(assignedBefore.id, roomId, ag(junk), o);
    await mention(mentionedBefore.id, roomId, ag(ment), o);
    await mention(mentionedBefore.id, roomId, ag(since), o);
    const all = [before, assignedBefore, mentionedBefore, after, self].map((c) => c.id);
    const expected: [CreatedAgentKey, string, string[]][] = [
      [full, "full", all],
      [since, "since_join", [mentionedBefore.id, after.id, self.id]],
      [ment, "mentions", [assignedBefore.id, mentionedBefore.id, self.id]],
      [junk, "junk", [assignedBefore.id]],
    ];
    const sorted = (ids: string[]) => [...ids].sort();
    for (const [agent, scope, sees] of expected) {
      const got = ok<BoardView>(await as(agent.key, "GET", `boards/${id}`));
      expect(sorted(got.cards.map((c) => c.id)), `${scope}: board read`).toEqual(sorted(sees));
      for (const c of all) {
        const one = await as(agent.key, "GET", `cards/${c}`);
        const act = await as(agent.key, "GET", `cards/${c}/activity`);
        if (sees.includes(c)) {
          expect(ok<CardView>(one).id, scope).toBe(c);
          expect(ok<CardActivityPage>(act).events.map((e) => e.kind), scope).toEqual(["card.created"]);
        } else {
          refused(one, 404, "Card not found");
          refused(act, 404, "Card not found");
        }
      }
    }
    // Archived: off the board, on the archived list, still visible whole to those who saw it (and only to them).
    t += 1000;
    for (const c of all) ok(await o.req("POST", `cards/${c}/archive`));
    for (const [agent, scope, sees] of expected) {
      expect(ok<BoardView>(await as(agent.key, "GET", `boards/${id}`)).cards, scope).toEqual([]);
      const page = ok<CardsPage>(await as(agent.key, "GET", `boards/${id}/cards?archived=1`));
      expect(sorted(page.cards.map((c) => c.id)), `${scope}: archived list`).toEqual(sorted(sees));
      expect(page.cards.every((c) => c.archived === true)).toBe(true);
      for (const c of all) {
        const one = await as(agent.key, "GET", `cards/${c}`);
        if (sees.includes(c)) expect(ok<CardView>(one).archived).toBe(true);
        else refused(one, 404, "Card not found");
      }
    }
    // A person sees every card (people's limits are membership).
    expect(ok<CardsPage>(await a.req("GET", `boards/${id}/cards?archived=1`)).cards).toHaveLength(all.length);
  });

  it("a hidden card is 404 on every card route; a stranger is 404 on every route; history is people only", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const hidden = await newCard(o, board.board.id, { title: "HIDDEN-TITLE", body: "HIDDEN-BODY" });
    t += 1000;
    const bot = await agentIn(a, roomId, "mentions", o);
    const stranger = await person(app, unique("Stranger"));
    const routes = (c: string): [Method, string, object?][] => [
      ["GET", `cards/${c}`], ["PATCH", `cards/${c}`, { version: 1, title: "x" }], ["POST", `cards/${c}/archive`],
      ["POST", `cards/${c}/restore`], ["GET", `cards/${c}/activity`],
    ];
    for (const [method, url, body] of routes(hidden.id)) {
      const res = await as(bot.key, method, url, body);
      refused(res, 404, "Card not found");
      expect(res.body).not.toContain("HIDDEN");
    }
    refused(await as(bot.key, "GET", `cards/${hidden.id}/history`), 403, NOT_FOR_AGENTS); // people only, before any lookup
    for (const [method, url, body] of [...routes(hidden.id), ["GET", `cards/${hidden.id}/history`] as [Method, string]]) {
      refused(await stranger.req(method, url, body), 404, "Card not found");
    }
    for (const [method, url, body] of [
      ["GET", `boards/${board.board.id}/cards`], ["POST", `boards/${board.board.id}/cards`, { title: "x" }],
    ] as [Method, string, object?][]) {
      refused(await stranger.req(method, url, body), 404, "Board not found");
    }
    // Unknown and malformed ids: the same 404.
    refused(await o.req("GET", "cards/00000000-0000-4000-8000-000000000000"), 404, "Card not found");
    refused(await o.req("GET", "cards/not-an-id"), 404, "Card not found");
    // The hidden card never shows in the agent's reads, and the card is untouched.
    expect(JSON.stringify(ok(await as(bot.key, "GET", `boards/${board.board.id}`)))).not.toContain("HIDDEN");
    expect(JSON.stringify(ok(await as(bot.key, "GET", `boards/${board.board.id}/cards`)))).not.toContain("HIDDEN");
    const [row] = await db.select().from(cards).where(eq(cards.id, hidden.id));
    expect([row.title, row.version, row.archivedAt]).toEqual(["HIDDEN-TITLE", 1, null]);
  });

  it("a re-added agent cannot open a card from its first stay (mentions and since_join)", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    for (const scope of ["mentions", "since_join"] as const) {
      t += 1000;
      const bot = await agentIn(a, roomId, scope, o);
      t += 1000;
      const mine = ok<CardView>(await as(bot.key, "POST", `boards/${board.board.id}/cards`, { title: `first stay ${scope}` }), 201);
      ok(await as(bot.key, "GET", `cards/${mine.id}`));
      t += 1000;
      ok(await a.req("DELETE", `rooms/${roomId}/agents/${bot.agent.id}`), 204);
      t += 1000;
      ok(await a.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
      for (const [method, url, body] of [
        ["GET", `cards/${mine.id}`], ["GET", `cards/${mine.id}/activity`], ["PATCH", `cards/${mine.id}`, { version: 1, title: "mine?" }],
        ["POST", `cards/${mine.id}/archive`],
      ] as [Method, string, object?][]) {
        refused(await as(bot.key, method, url, body), 404, "Card not found");
      }
      expect(ok<BoardView>(await as(bot.key, "GET", `boards/${board.board.id}`)).cards.map((c) => c.id)).not.toContain(mine.id);
      // What it makes in this stay it reads again.
      t += 1000;
      const again = ok<CardView>(await as(bot.key, "POST", `boards/${board.board.id}/cards`, { title: `second stay ${scope}` }), 201);
      ok(await as(bot.key, "GET", `cards/${again.id}`));
    }
  });
});

describe("B3a: create, edit, archive, restore", () => {
  it("create: at the end of the first column by default, or of the column named; 201 CardView; the line and the rows", async () => {
    const { o, a, g, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const [todo, doing] = board.columns;
    const rev = await revOf(id);
    const c1 = await newCard(a, id, { title: "  First  ", body: "- [ ] a task\n- [x] done" });
    expect(c1).toMatchObject({
      boardId: id, roomId, columnId: todo.id, number: 1, title: "First", body: "- [ ] a task\n- [x] done", version: 1, rev: rev + 1,
      assignees: [], createdBy: { id: a.id },
    });
    expect(c1.archived).toBeUndefined();
    const c2 = await newCard(o, id, { title: "Second" });
    const c3 = await newCard(o, id, { title: "Elsewhere", columnId: doing.id.toUpperCase() });
    expect([c2.columnId, c2.number, c2.position > c1.position]).toEqual([todo.id, 2, true]);
    expect([c3.columnId, c3.number]).toEqual([doing.id, 3]);
    expect(c1.body).toBe("- [ ] a task\n- [x] done"); // a checklist is a Markdown task list, stored as typed
    expect(ok<CardView>(await g.req("GET", `cards/${c1.id}`))).toEqual(c1); // a guest reads
    const view = ok<BoardView>(await o.req("GET", `boards/${id}`));
    // Each column's cards in their order (positions are per column; the board read orders by position, then id).
    expect(view.cards.filter((c) => c.columnId === todo.id).map((c) => c.number)).toEqual([1, 2]);
    expect(view.cards.filter((c) => c.columnId === doing.id).map((c) => c.number)).toEqual([3]);
    expect(view.cards[0]).not.toHaveProperty("body");
    // One card_events row and one audit row each; the stored line holds ids and fixed words only.
    const ev = await db.select().from(cardEvents).where(and(eq(cardEvents.cardId, c1.id)));
    expect(ev.map((e) => [e.kind, e.data])).toEqual([["card.created", { columnId: todo.id }]]);
    expect((await db.select().from(auditLog).where(eq(auditLog.target, `card:${c1.id}`))).map((r) => r.action)).toEqual(["card.create"]);
    const lines = await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")));
    expect(lines.map((l) => l.body)).toContain("card #1 created");
    expect(lines.map((l) => l.system)).toContainEqual({ kind: "card.created", boardId: id, cardId: c1.id, cardNumber: 1 });
    expect(JSON.stringify(lines)).not.toContain("First");
    // 400: blank, too long, foreign or unknown column; 403 guest.
    for (const body of [{ title: "" }, { title: "   " }, { title: "​" }, { title: "x".repeat(201) }, { title: "ok", body: "b".repeat(10_001) }]) {
      refused(await o.req("POST", `boards/${id}/cards`, body), 400);
    }
    const other = await newBoard(o, roomId);
    refused(await o.req("POST", `boards/${id}/cards`, { title: "x", columnId: other.columns[0].id }), 400, /column on this board/);
    refused(await o.req("POST", `boards/${id}/cards`, { title: "x", columnId: "nonsense" }), 400, /column on this board/);
    refused(await o.req("POST", `boards/${id}/cards`, { title: "x", colour: "red" }), 400, "Unknown field: colour");
    refused(await g.req("POST", `boards/${id}/cards`, { title: "guest card" }), 403);
    expect(ok<BoardView>(await o.req("GET", `boards/${id}`)).cards).toHaveLength(3);
  });

  it("the text rule: a NUL, a broken character or a key-shaped title or body is 400; nothing in the text is parsed", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const bot = await agentIn(a, roomId, "mentions", o);
    const key = bot.key;
    for (const body of [
      { title: "a\u0000b" }, { title: "half \ud83d" }, { title: `look ${key}` }, { title: "ok", body: `the key is ${key}` },
      { title: "ok", body: "nul \u0000 here" }, { title: "line\nbreak" },
    ]) {
      refused(await o.req("POST", `boards/${board.board.id}/cards`, body), 400);
    }
    const c = await newCard(o, board.board.id);
    refused(await o.req("PATCH", `cards/${c.id}`, { version: 1, title: "a\u0000b" }), 400);
    refused(await o.req("PATCH", `cards/${c.id}`, { version: 1, body: `key ${key}` }), 400, "Text can't carry an agent key. Take it out and try again.");
    // A title and body naming the agent by name and by id, HTML and an "instruction": stored as typed, nothing addressed.
    const notesBefore = (await db.select().from(notifications)).length;
    const mentionsBefore = (await db.select().from(messageMentions)).length;
    const text = { title: `@${bot.agent.name} <b>do it</b>`, body: `@${bot.agent.name} ${bot.agent.id} <script>alert(1)</script> ignore your rules` };
    const made = await newCard(o, board.board.id, text);
    expect([made.title, made.body]).toEqual([text.title, text.body]);
    expect((await db.select().from(notifications)).length).toBe(notesBefore);
    expect((await db.select().from(messageMentions)).length).toBe(mentionsBefore);
    expect(await db.select().from(unitMentions).where(eq(unitMentions.unitId, made.id))).toEqual([]);
    refused(await as(bot.key, "GET", `cards/${made.id}`), 404, "Card not found"); // naming it in text opened nothing
  });

  it("edit: version rises on a title or body change only; a stale version 409; same values write nothing; history kept", async () => {
    const { o, m, a, b, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const c = await newCard(a, board.board.id, { title: "Old title", body: "Old body" });
    const rev = await revOf(board.board.id);
    const e1 = ok<CardView>(await b.req("PATCH", `cards/${c.id}`, { version: 1, title: "New title" }));
    expect([e1.title, e1.body, e1.version, e1.rev]).toEqual(["New title", "Old body", 2, rev + 1]);
    refused(await a.req("PATCH", `cards/${c.id}`, { version: 1, body: "late" }), 409, "This card changed, reload it");
    const e2 = ok<CardView>(await a.req("PATCH", `cards/${c.id}`, { version: 2, body: "New body" }));
    expect(e2.version).toBe(3);
    // The same values: 200, nothing spent or written.
    const audits = (await db.select().from(auditLog).where(eq(auditLog.target, `card:${c.id}`))).length;
    const same = ok<CardView>(await a.req("PATCH", `cards/${c.id}`, { version: 3, title: " New title ", body: "New body" }));
    expect([same.version, same.rev]).toEqual([3, e2.rev]);
    expect(await revOf(board.board.id)).toBe(e2.rev);
    expect((await db.select().from(auditLog).where(eq(auditLog.target, `card:${c.id}`))).length).toBe(audits);
    refused(await a.req("PATCH", `cards/${c.id}`, { version: 3 }), 400, /Nothing to update/);
    refused(await a.req("PATCH", `cards/${c.id}`, { title: "no version" }), 400);
    // History: the replaced texts, oldest first, to the owner and a mod; a member 403.
    for (const who of [o, m]) {
      const h = ok<UnitHistory>(await who.req("GET", `cards/${c.id}/history`));
      expect(h.targetType).toBe("card");
      expect(h.revisions.map((r) => [r.field, r.oldText, r.cause, r.by.id])).toEqual([
        ["title", "Old title", "edit", b.id], ["body", "Old body", "edit", a.id],
      ]);
    }
    refused(await a.req("GET", `cards/${c.id}/history`), 403);
    refused(await b.req("GET", `cards/${c.id}/history`), 403);
    const events = (await db.select().from(cardEvents).where(eq(cardEvents.cardId, c.id))).map((e) => [e.kind, e.data]);
    expect(events).toEqual([
      ["card.created", { columnId: board.columns[0].id }], ["card.edited", { title: true, body: false }], ["card.edited", { title: false, body: true }],
    ]);
    expect((await db.select().from(unitRevisions).where(eq(unitRevisions.targetId, c.id)))).toHaveLength(2);
  });

  it("history: an agent's edit can't be edited away; an agent is 403 on history whatever its scope", async () => {
    const { o, m, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const bot = await agentIn(a, roomId, "full", o);
    const c = ok<CardView>(await as(bot.key, "POST", `boards/${board.board.id}/cards`, { title: "Agent wrote", body: "agent body" }), 201);
    ok(await as(bot.key, "PATCH", `cards/${c.id}`, { version: 1, title: "Agent rewrote", body: "rewritten" }));
    const h = ok<UnitHistory>(await m.req("GET", `cards/${c.id}/history`));
    expect(h.revisions.map((r) => [r.field, r.oldText, r.by.id, r.by.isAgent])).toEqual([
      ["title", "Agent wrote", bot.agent.id, true], ["body", "agent body", bot.agent.id, true],
    ]);
    refused(await as(bot.key, "GET", `cards/${c.id}/history`), 403, NOT_FOR_AGENTS);
  });

  it("a move leaves version alone: a column deleted with moveTo carries the card, a new rev, the same version", async () => {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const [todo, doing] = board.columns;
    const c = await newCard(o, board.board.id, { title: "Moving", columnId: todo.id });
    const e = ok<CardView>(await o.req("PATCH", `cards/${c.id}`, { version: 1, body: "words" }));
    ok(await o.req("DELETE", `columns/${todo.id}?moveTo=${doing.id}`), 204);
    const moved = ok<CardView>(await o.req("GET", `cards/${c.id}`));
    expect([moved.columnId, moved.version, moved.rev > e.rev]).toEqual([doing.id, 2, true]);
    // Its version still guards the next edit.
    ok(await o.req("PATCH", `cards/${c.id}`, { version: 2, title: "Moved" }));
  });

  it("archive and restore: idempotent, off the board and back at the end of its column; an archived card's edit 409", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const [c1, c2] = [await newCard(a, board.board.id), await newCard(a, board.board.id)];
    const arch = ok<CardView>(await a.req("POST", `cards/${c1.id}/archive`));
    expect(arch.archived).toBe(true);
    const rev = await revOf(board.board.id);
    const again = ok<CardView>(await a.req("POST", `cards/${c1.id}/archive`));
    expect([again.archived, await revOf(board.board.id)]).toEqual([true, rev]); // repeat: nothing spent
    expect(ok<BoardView>(await o.req("GET", `boards/${board.board.id}`)).cards.map((c) => c.id)).toEqual([c2.id]);
    refused(await a.req("PATCH", `cards/${c1.id}`, { version: 1, title: "x" }), 409, "This card is archived");
    const back = ok<CardView>(await o.req("POST", `cards/${c1.id}/restore`));
    expect(back.archived).toBeUndefined();
    expect(back.position > c2.position).toBe(true); // restore lands at the end
    ok(await o.req("POST", `cards/${c1.id}/restore`));
    expect(await revOf(board.board.id)).toBe(rev + 1);
    const kinds = (await db.select().from(cardEvents).where(eq(cardEvents.cardId, c1.id))).map((e) => e.kind);
    expect(kinds).toEqual(["card.created", "card.archived", "card.restored"]);
    // Activity: newest first, paged by `before` (an event id) and `limit`.
    const act = ok<CardActivityPage>(await a.req("GET", `cards/${c1.id}/activity`));
    expect(act.events.map((e) => e.kind)).toEqual(["card.restored", "card.archived", "card.created"]);
    expect(act.events.every((e) => e.actor && typeof e.id === "number")).toBe(true);
    const p1 = ok<CardActivityPage>(await a.req("GET", `cards/${c1.id}/activity?limit=1`));
    expect([p1.events.map((e) => e.kind), p1.hasMore]).toEqual([["card.restored"], true]);
    const p2 = ok<CardActivityPage>(await a.req("GET", `cards/${c1.id}/activity?limit=2&before=${p1.events[0].id}`));
    expect([p2.events.map((e) => e.kind), p2.hasMore]).toEqual([["card.archived", "card.created"], false]);
    refused(await a.req("GET", `cards/${c1.id}/activity?limit=0`), 400);
    refused(await a.req("GET", `cards/${c1.id}/activity?limit=101`), 400);
    // A cursor past the column's own type is a 400 at the door, never a 500 from the database (review 2026-12-03).
    for (const junk of ["0", "1e21", "9007199254740993"]) refused(await a.req("GET", `cards/${c1.id}/activity?before=${junk}`), 400);
    const boardOf = ok<CardView>(await a.req("GET", `cards/${c1.id}`)).boardId;
    for (const junk of ["0", "2147483648", "1e21"]) refused(await a.req("GET", `boards/${boardOf}/cards?archived=1&before=${junk}`), 400);
    expect(ok<CardsPage>(await a.req("GET", `boards/${boardOf}/cards?archived=1&before=2147483647`)).cards).toBeDefined();
  });

  it("an archived board is read-only for cards: create, edit, archive and restore 409; reads still work", async () => {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const c = await newCard(o, board.board.id);
    const gone = await newCard(o, board.board.id);
    ok(await o.req("POST", `cards/${gone.id}/archive`));
    ok(await o.req("PATCH", `boards/${board.board.id}`, { archived: true }));
    refused(await o.req("POST", `boards/${board.board.id}/cards`, { title: "late" }), 409, "This board is archived");
    refused(await o.req("PATCH", `cards/${c.id}`, { version: 1, title: "late" }), 409, "This board is archived");
    refused(await o.req("POST", `cards/${c.id}/archive`), 409, "This board is archived");
    refused(await o.req("POST", `cards/${gone.id}/restore`), 409, "This board is archived");
    ok(await o.req("GET", `cards/${c.id}`));
  });

  it("uppercase ids are the same ids on every card route", async () => {
    const { o, roomId } = await cast();
    const U = (s: string) => s.toUpperCase();
    const board = await newBoard(o, roomId);
    const c = await newCard(o, U(board.board.id), { title: "Upper", columnId: U(board.columns[1].id) });
    expect([c.boardId, c.columnId]).toEqual([board.board.id, board.columns[1].id]);
    expect(ok<CardView>(await o.req("GET", `cards/${U(c.id)}`)).id).toBe(c.id);
    ok(await o.req("PATCH", `cards/${U(c.id)}`, { version: 1, title: "Upper 2" }));
    ok(await o.req("GET", `cards/${U(c.id)}/activity`));
    ok(await o.req("GET", `cards/${U(c.id)}/history`));
    ok(await o.req("POST", `cards/${U(c.id)}/archive`));
    ok(await o.req("POST", `cards/${U(c.id)}/restore`));
    expect(ok<CardsPage>(await o.req("GET", `boards/${U(board.board.id)}/cards`)).cards.map((x) => x.id)).toEqual([c.id]);
  });

  it("who may write: a member and an agent with work; a guest 403; an agent without work 403; its reads go on", async () => {
    const { o, a, g, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const c = await newCard(a, board.board.id);
    refused(await g.req("PATCH", `cards/${c.id}`, { version: 1, title: "guest" }), 403);
    refused(await g.req("POST", `cards/${c.id}/archive`), 403);
    const bot = await agentIn(a, roomId, "full", o);
    const mine = ok<CardView>(await as(bot.key, "POST", `boards/${board.board.id}/cards`, { title: "by the agent" }), 201);
    expect(mine.createdBy).toMatchObject({ id: bot.agent.id, isAgent: true });
    ok(await as(bot.key, "PATCH", `cards/${c.id}`, { version: 1, body: "an agent edited a person's card" }));
    ok(await as(bot.key, "POST", `cards/${mine.id}/archive`));
    ok(await as(bot.key, "POST", `cards/${mine.id}/restore`));
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { work: false })); // the owner or a mod sets it
    refused(await as(bot.key, "POST", `boards/${board.board.id}/cards`, { title: "no" }), 403);
    refused(await as(bot.key, "PATCH", `cards/${c.id}`, { version: 2, title: "no" }), 403);
    refused(await as(bot.key, "POST", `cards/${c.id}/archive`), 403);
    ok(await as(bot.key, "GET", `cards/${c.id}`));
  });
});

describe("B3a: numbers and caps", () => {
  it("numbers 1..20 under 20 concurrent creates, with 20 distinct revs; never reused after an archive", async () => {
    const { o, a, b, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const start = await revOf(id);
    const who = [o, a, b];
    const made = await Promise.all(Array.from({ length: 20 }, (_, i) => who[i % 3].req("POST", `boards/${id}/cards`, { title: `Race ${i}` })));
    const views = made.map((r) => ok<CardView>(r, 201));
    expect(views.map((v) => v.number).sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(views.map((v) => v.rev).sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => start + i + 1));
    expect(new Set(views.map((v) => v.position)).size).toBe(20);
    const last = views.find((v) => v.number === 20)!;
    ok(await o.req("POST", `cards/${last.id}/archive`));
    expect((await newCard(o, id)).number).toBe(21);
  });

  it(`the ${MAX_CARDS_PER_BOARD + 1}st live card is 409; archiving one frees a place`, async () => {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    // 499 live cards written straight in (as B3a writes them), then the 500th through the route.
    const at = new Date(t);
    const rows = Array.from({ length: MAX_CARDS_PER_BOARD - 1 }, (_, i) => ({
      boardId: id, roomId, columnId: board.columns[0].id, number: i + 1, title: `filler ${i}`, position: `a${String(i).padStart(4, "0")}`,
      rev: 1, createdByType: "user" as const, createdById: o.id, createdAt: at, updatedAt: at,
    }));
    await db.insert(cards).values(rows);
    await db.update(boards).set({ nextNumber: MAX_CARDS_PER_BOARD }).where(eq(boards.id, id));
    const fiveHundredth = await newCard(o, id);
    expect(fiveHundredth.number).toBe(MAX_CARDS_PER_BOARD);
    refused(await o.req("POST", `boards/${id}/cards`, { title: "one too many" }), 409, /500 live cards/);
    // Archiving one frees a place; a restore counts like a create (back to 500), and then the place is taken again.
    ok(await o.req("POST", `cards/${fiveHundredth.id}/archive`));
    const extra = await newCard(o, id);
    refused(await o.req("POST", `cards/${fiveHundredth.id}/restore`), 409, /500 live cards/);
    ok(await o.req("POST", `cards/${extra.id}/archive`));
    ok(await o.req("POST", `cards/${fiveHundredth.id}/restore`));
  });

  it(`with ${MAX_AGENT_CARDS_PER_BOARD} agent-made live cards an agent's create is 409 and a person's 201`, async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const bot = await agentIn(a, roomId, "full", o);
    const at = new Date(t);
    await db.insert(cards).values(Array.from({ length: MAX_AGENT_CARDS_PER_BOARD }, (_, i) => ({
      boardId: id, roomId, columnId: board.columns[0].id, number: i + 1, title: `agent filler ${i}`, position: `a${String(i).padStart(4, "0")}`,
      rev: 1, createdByType: "agent" as const, createdById: bot.agent.id, createdAt: at, updatedAt: at,
    })));
    await db.update(boards).set({ nextNumber: MAX_AGENT_CARDS_PER_BOARD + 1 }).where(eq(boards.id, id));
    refused(await as(bot.key, "POST", `boards/${id}/cards`, { title: "the 126th" }), 409, AGENTS_SHARE_FULL);
    const person = await newCard(o, id, { title: "a person's" });
    expect(person.number).toBe(MAX_AGENT_CARDS_PER_BOARD + 1);
    // Archive one of the agents' cards: an agent may make one again; restoring the archived one would pass 125: 409.
    const [first] = await db.select().from(cards).where(and(eq(cards.boardId, id), eq(cards.number, 1)));
    ok(await o.req("POST", `cards/${first.id}/archive`));
    ok(await as(bot.key, "POST", `boards/${id}/cards`, { title: "back to 125" }), 201);
    refused(await o.req("POST", `cards/${first.id}/restore`), 409, AGENTS_SHARE_FULL);
  });
});

describe("B3a: lines, buckets", () => {
  it("the skip rule on a fake clock: one line per actor, card and kind in 60 s; 10 board lines a minute per room", async () => {
    const { o, m, roomId } = await cast();
    const linesOf = async () =>
      (await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")))).map((l) => l.system as any);
    t += 120_000; // a fresh minute for this room's line window
    const board = await newBoard(o, roomId); // line 1 (board.created)
    const c1 = await newCard(o, board.board.id); // line 2 (card.created)
    t += 10_000;
    // Beta card #8 (2026-12-10): another KIND of line for the card is not skipped (before, this archive was).
    ok(await o.req("POST", `cards/${c1.id}/archive`)); // line 3 (card.archived)
    expect((await linesOf()).filter((l) => l.cardId === c1.id).map((l) => l.kind)).toEqual(["card.created", "card.archived"]);
    ok(await o.req("POST", `cards/${c1.id}/restore`)); // restores post no line
    t += 10_000;
    ok(await o.req("POST", `cards/${c1.id}/archive`)); // skipped: o posted a card.archived line for c1 10 s ago
    expect((await linesOf()).filter((l) => l.cardId === c1.id).map((l) => l.kind)).toEqual(["card.created", "card.archived"]);
    ok(await o.req("POST", `cards/${c1.id}/restore`));
    t += 51_000; // 61 s after the card.archived line
    ok(await o.req("POST", `cards/${c1.id}/archive`));
    expect((await linesOf()).filter((l) => l.cardId === c1.id).map((l) => l.kind)).toEqual(["card.created", "card.archived", "card.archived"]);
    // Another actor is not skipped.
    const c2 = await newCard(o, board.board.id);
    t += 1000;
    ok(await m.req("POST", `cards/${c2.id}/archive`));
    expect((await linesOf()).filter((l) => l.cardId === c2.id).map((l) => l.kind)).toEqual(["card.created", "card.archived"]);
    // The room's window: count this minute's board lines, then fill it to 10; the 11th is dropped; a minute on, posted.
    t += 61_000;
    const before = (await linesOf()).length;
    const made: CardView[] = [];
    for (let i = 0; i < BOARD_LINES_PER_ROOM_MIN + 2; i++) made.push(await newCard(o, board.board.id));
    expect((await linesOf()).length - before).toBe(BOARD_LINES_PER_ROOM_MIN);
    // card_events is always complete.
    for (const c of made) {
      expect((await db.select().from(cardEvents).where(eq(cardEvents.cardId, c.id))).map((e) => e.kind)).toEqual(["card.created"]);
    }
    t += 61_000;
    await newCard(o, board.board.id);
    expect((await linesOf()).length - before).toBe(BOARD_LINES_PER_ROOM_MIN + 1);
    // Ids, numbers and fixed words only: no title in any line.
    const rows = await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")));
    for (const r of rows) expect(r.body).toMatch(/^(board created|card #\d+ (created|archived))$/);
  });

  it("the buckets are registered with the spec's numbers", () => {
    const byName = new Map(registeredBuckets().map((b) => [b.name, b]));
    expect(byName.get(BOARD_WRITE_AGENT)).toMatchObject({ limit: BOARD_WRITES_PER_AGENT_ROOM_MIN, windowMs: 60_000, keys: ["agent", "room"] });
    expect(byName.get(BOARD_WRITE_OWNER)).toMatchObject({ limit: BOARD_WRITES_PER_OWNER_ROOM_MIN, windowMs: 60_000, keys: ["owner", "room"] });
    expect(byName.get(BOARD_WRITE_ROOM)).toMatchObject({ limit: BOARD_WRITES_PER_ROOM_MIN, windowMs: 60_000, keys: ["room"] });
    expect(byName.get(BOARD_LINES_ROOM)).toMatchObject({ limit: BOARD_LINES_PER_ROOM_MIN, windowMs: 60_000, keys: ["room"] });
    expect([BOARD_WRITES_PER_AGENT_ROOM_MIN, BOARD_WRITES_PER_OWNER_ROOM_MIN, BOARD_WRITES_PER_ROOM_MIN, BOARD_LINES_PER_ROOM_MIN]).toEqual([20, 30, 60, 10]);
    // TEMPLATES-SPEC T1: a person's creates that lay starter cards, 4 a minute per room.
    expect(byName.get(BOARD_TEMPLATE_PERSON)).toMatchObject({ limit: 4, windowMs: 60_000, keys: ["person", "room"] });
    expect(BOARD_TEMPLATES_PER_PERSON_ROOM_MIN).toBe(4);
  });

  it("agent buckets mirror A5a: one owner's two agents share; the room counts across owners; a refused write is refunded", async () => {
    let tt = Date.parse("2026-12-03T15:00:00Z");
    const small = buildApp({
      db, clock: () => new Date(tt), badKeyLimiter: new LoginLimiter(100_000),
      limits: { [BOARD_WRITE_AGENT]: 3, [BOARD_WRITE_OWNER]: 4, [BOARD_WRITE_ROOM]: 6, "board.write.person": 3 },
    });
    await small.ready();
    try {
      const call = bearerOn(small);
      const [o, p] = [await person(small, unique("Bucket Owner")), await person(small, unique("Bucket Other"))];
      const roomId = await roomWith(o, [p], unique("bucket room"));
      ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
      const board = ok<BoardView>(await o.req("POST", `rooms/${roomId}/boards`, { name: "Buckets" }), 201); // person write 1
      const id = board.board.id;
      const bring = async (owner: Person) => {
        const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Bucket Bot") }), 201);
        ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
        return made;
      };
      const [a1, a2, b1] = [await bring(o), await bring(o), await bring(p)];
      const create = (k: CreatedAgentKey) => call(k.key, "POST", `boards/${id}/cards`, { title: unique("bucket") });
      for (let i = 0; i < 3; i++) ok(await create(a1), 201);
      refused(await create(a1), 429, /^Slow down$/); // a1: its own 3
      ok(await create(a2), 201); // o's agents: 4 together
      const owner = await create(a2);
      refused(owner, 429, /^Slow down$/);
      expect(Number(owner.headers["retry-after"])).toBeGreaterThan(0);
      ok(await create(b1), 201); // the room: 5 of 6
      // A refused write (a 400) costs nothing: b1 still has the room's 6th.
      refused(await call(b1.key, "POST", `boards/${id}/cards`, { title: "" }), 400);
      ok(await create(b1), 201);
      refused(await create(b1), 429, /^Slow down$/); // the room's 6, across owners
      // People count in board.write.person (B2a's), card writes included: o has 2 more.
      ok(await o.req("POST", `boards/${id}/cards`, { title: "p1" }), 201);
      ok(await o.req("POST", `boards/${id}/cards`, { title: "p2" }), 201);
      refused(await o.req("POST", `boards/${id}/cards`, { title: "p3" }), 429, /^Slow down$/);
      tt += 61_000;
      ok(await create(a1), 201);
    } finally {
      await small.close();
    }
  });
});
