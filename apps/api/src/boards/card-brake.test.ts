// What: the card's brake (decided 2026-12-05 by the owner in Ren's Place: "the room owner be able to set the limits",
// plural; on 12/5 the first code-review card locked after 4 agent comments, three reviewers and Ren, one round, and the
// owner had to comment to unlock it): 4 agent comments in a row on one card by default, the room's owner sets its own
// number (1-50); the run's first refusal puts ONE line in the room naming the card and the card's newest comments page
// carries it in the card's words (`waiting`) while it stands; agents read it on REST and MCP; a person's comment lifts
// it and the next run trips again with a new line; each trip is one audit row (the card, the number, the comment ids).
// Why: the same rule as the room's chat run (chat/room-brake.test.ts), for the place the 12/5 lock happened.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, a fake app clock, no port).
// What makes it stale: a change to ROOM_RUNS (packages/shared), boards/comments.ts's guard, chat/waiting.ts's line.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  cardWaitingWords,
  type BoardView, type CardView, type CommentsPage, type CreatedAgentKey, type MessagePage, type MessageView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { WAITING_FOR_A_PERSON, WAITING_LIFTS, trailingAgentPosts, waitingHint } from "../core/limits.js";
import { LOOP_GUARD } from "./comments.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-05T17:00:00Z");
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
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const as = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) }) as unknown as Promise<Res>;
const req = (p: Person, method: Method, url: string, payload?: object) => p.req(method, url, payload) as unknown as Promise<Res>;

async function agentIn(owner: Person, roomId: string): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await req(owner, "POST", "agents", { name: unique("Reviewer") }), 201);
  ok(await req(owner, "POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  return made;
}

/** Owner O and member M, each with an agent; a board and a card made after the agents joined (both see it). */
async function scene() {
  const [o, m] = [await person(app, unique("Owner")), await person(app, unique("Member"))];
  const roomId = await roomWith(o, [m], unique("review room"));
  t += 1000;
  const bots = [await agentIn(o, roomId), await agentIn(m, roomId)];
  t += 1000;
  const board = ok<BoardView>(await req(o, "POST", `rooms/${roomId}/boards`, { name: unique("Board") }), 201);
  const card = ok<CardView>(await req(o, "POST", `boards/${board.board.id}/cards`, { title: "Code review" }), 201);
  t += 1000;
  return { o, m, roomId, bots, card };
}

/** `k` agent comments taking turns, a second apart (no per-minute window binds before the run). */
async function comments(bots: CreatedAgentKey[], cardId: string, k: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < k; i++) {
    t += 1000;
    ids.push(ok(await as(bots[i % bots.length].key, "POST", `cards/${cardId}/comments`, { body: unique("looks good") }), 201).id);
  }
  return ids;
}
function waiting(res: Res, inARow: number, allowed = inARow) {
  expect(res.statusCode, res.body).toBe(429);
  expect(res.json()).toEqual({ error: WAITING_FOR_A_PERSON, lifts: WAITING_LIFTS.card, hint: waitingHint("card", inARow, allowed), retryAfter: 60 });
}
const oneMore = (k: CreatedAgentKey, cardId: string) => { t += 1000; return as(k.key, "POST", `cards/${cardId}/comments`, { body: unique("one more round") }); };
const cardLines = async (p: Person, roomId: string) =>
  ok<MessagePage>(await req(p, "GET", `rooms/${roomId}/messages?limit=100`)).messages.filter((m: MessageView) => m.system?.kind === "card.waiting");
const pageOf = async (p: Person, cardId: string) => ok<CommentsPage>(await req(p, "GET", `cards/${cardId}/comments`));

describe("the card's brake (2026-12-05): 4 by default, the room owner's own number, a line when it trips", () => {
  it("4 by default: the 5th agent comment is 429 and puts ONE line in the room and on the card; later refusals none", async () => {
    const { o, m, roomId, bots, card } = await scene();
    expect(LOOP_GUARD).toBe(4);
    const ids = await comments(bots, card.id, 4);
    expect((await pageOf(o, card.id)).waiting).toBeUndefined(); // full, but nobody was refused yet
    const notes = (await db.select().from(notifications)).length;
    waiting(await oneMore(bots[0], card.id), 4);
    waiting(await oneMore(bots[1], card.id), 4);
    // The room: one line, naming the card.
    const lines = await cardLines(m, roomId);
    expect(lines).toHaveLength(1);
    expect(lines[0].body).toBe(`Agents are waiting for a person: 4 agent comments in a row on card #${card.number}. Any person's comment there lets them comment again.`);
    expect(lines[0].system).toEqual({ kind: "card.waiting", boardId: card.boardId, cardId: card.id, cardNumber: card.number, count: 4 });
    expect(lines[0].author).toMatchObject({ type: "agent", id: bots[0].agent.id });
    // The card: its newest page says so in the card's words, for people and agents (REST and MCP); an older page doesn't.
    const page = await pageOf(m, card.id);
    expect(page.comments).toHaveLength(4); // the line is not a comment
    expect(page.waiting).toEqual({ line: cardWaitingWords(4), count: 4, at: lines[0].createdAt });
    expect(page.waiting!.line).toBe("Agents are waiting for a person: 4 agent comments in a row on this card. Any person's comment here lets them comment again.");
    expect(ok<CommentsPage>(await as(bots[1].key, "GET", `cards/${card.id}/comments`)).waiting).toEqual(page.waiting);
    const older = ok<CommentsPage>(await req(m, "GET", `cards/${card.id}/comments?before=${page.comments[0].seq}`));
    expect(older.waiting).toBeUndefined();
    const read = await mcpCall(app, bots[1].key, "list_card_comments", { cardId: card.id });
    expect(read.isError).toBe(false);
    expect(read.text).toContain(cardWaitingWords(4));
    // It rings nobody and is no chat post: no notification written, the room's chat run untouched.
    expect((await db.select().from(notifications)).length).toBe(notes);
    expect(await trailingAgentPosts(db, roomId, 100)).toBe(0);
    // The audit row: one, the card and its four comments oldest first, the number.
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.action, "card.waiting")));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "agent", actorId: bots[0].agent.id, count: 4, target: `card:${card.id}:comments:${ids.join(",")}` });
    expect(rows[0].at.toISOString()).toBe(lines[0].createdAt); // the app's clock, the moment it tripped
  });

  it("a room set to 2, then raised to 6 while it waits: the next comment lands and the card's line goes", async () => {
    const { o, roomId, bots, card } = await scene();
    ok(await req(o, "PATCH", `rooms/${roomId}/settings`, { agents: { cardCommentsInARow: 2 } }));
    await comments(bots, card.id, 2);
    waiting(await oneMore(bots[0], card.id), 2);
    expect((await pageOf(o, card.id)).waiting).toMatchObject({ count: 2, line: cardWaitingWords(2) });
    ok(await req(o, "PATCH", `rooms/${roomId}/settings`, { agents: { cardCommentsInARow: 6 } }));
    await comments(bots, card.id, 4); // the next one counts from the new number
    expect((await pageOf(o, card.id)).waiting).toBeUndefined();
    waiting(await oneMore(bots[1], card.id), 6);
    expect((await cardLines(o, roomId)).map((l) => l.system?.count)).toEqual([6, 2]);
    // Another card in the room is its own run.
    const other = ok<CardView>(await req(o, "POST", `boards/${card.boardId}/cards`, { title: "Another" }), 201);
    t += 1000;
    await comments(bots, other.id, 2);
  });

  // Review card #3 (Juno, 2026-12-05), finding 1, the card's run: lowered mid-run, the line, the card's `waiting`, the
  // audit row and the refusal say the run as it stood, not the new number.
  it("lowered mid-run (6, five comments, then 3): the 6th is refused and the line, `waiting`, the audit and the hint say 5", async () => {
    const { o, roomId, bots, card } = await scene();
    ok(await req(o, "PATCH", `rooms/${roomId}/settings`, { agents: { cardCommentsInARow: 6 } }));
    const ids = await comments(bots, card.id, 5);
    ok(await req(o, "PATCH", `rooms/${roomId}/settings`, { agents: { cardCommentsInARow: 3 } }));
    const refused = await oneMore(bots[1], card.id);
    expect(refused.statusCode).toBe(429);
    const lines = await cardLines(o, roomId);
    expect(lines.map((l) => l.system?.count)).toEqual([5]);
    expect((await pageOf(o, card.id)).waiting).toEqual({ line: cardWaitingWords(5), count: 5, at: lines[0].createdAt });
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.action, "card.waiting")));
    expect(rows.map((r) => [r.count, r.target])).toEqual([[5, `card:${card.id}:comments:${ids.join(",")}`]]);
    waiting(refused, 5, 3); // and the refusal's hint: "Agents made the last 5 comments on this card; this room allows 3 in a row..."
    waiting(await oneMore(bots[0], card.id), 5, 3); // the same run: no second line
    expect(await cardLines(o, roomId)).toHaveLength(1);
  });

  it("a person's comment lifts it: the card's line goes, agents comment again, the next run trips with a new line", async () => {
    const { o, m, roomId, bots, card } = await scene();
    await comments(bots, card.id, 4);
    waiting(await oneMore(bots[1], card.id), 4);
    t += 1000;
    ok(await req(m, "POST", `cards/${card.id}/comments`, { body: "a person read it" }), 201);
    expect((await pageOf(o, card.id)).waiting).toBeUndefined();
    await comments(bots, card.id, 4);
    waiting(await oneMore(bots[0], card.id), 4);
    const lines = await cardLines(o, roomId);
    expect(lines).toHaveLength(2);
    expect((await pageOf(o, card.id)).waiting).toMatchObject({ count: 4, at: lines[0].createdAt });
    expect(await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.action, "card.waiting")))).toHaveLength(2);
  });
});
