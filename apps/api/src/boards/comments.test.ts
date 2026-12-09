// What: PHASE3-SPEC B6, card comments and explicit mentions over REST: every test in its Tests line that needs no
// socket (sockets and the wait route are in comments-live.test.ts and chat/wait-notifications.test.ts), each as its own
// named test, and the rules around them: every refusal in its order, who may edit and delete, the history, the
// notification's view, the comment count on the card, and the rate buckets.
// Why: a comment's `mentions` is the one thing in a comment that changes what an agent may READ. So the tests that
// matter most are the ones about that door: only an id from a person who is not a guest opens it; a guest's or an
// agent's mention, a typed name and an edit never do; and removing the comment closes it again, on the card, its
// comments and its notifications alike.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, a fake app clock, no port).
// X1 (2026-12-03): the same rows through MCP are checked in mcp/boards.test.ts.
// Followers (2026-12-03, approved by the owner): a comment also tells the card's maker and everyone with a comment on
// it that is not removed, beside its assignees; "B6 followers" holds those tests, and three older lines that said the
// maker hears nothing were changed to say it now hears card.comment (each marked where it is).
// What makes it stale: M8 (canNotify),
// M2b (a muted person's comment is refused), a number in the rate table (boards/limits.ts) or COMMENT_BODY_MAX.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import {
  COMMENT_BODY_MAX, MAX_COMMENT_MENTIONS, MAX_MENTIONS,
  type BoardView, type CardView, type CommentView, type CommentsPage, type CreatedAgentKey, type MentionRef,
  type NotificationView, type NotificationsPage, type UnitHistory,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, boards, cardComments, cards, notifications, unitMentions, unitRevisions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AGENT_BUCKETS, registeredBuckets, WAITING_FOR_A_PERSON, WAITING_RETRY_SEC } from "../core/limits.js";
import { CANT_COMMENT, CANT_WORK } from "../core/access.js";
import { KEY_IN_TEXT } from "../core/text.js";
import { TOO_MANY_MENTIONS, notInRoom, wrongMentionType } from "../chat/service.js";
import { BOARD_COMMENT_PERSON, BOARD_COMMENTS_PER_PERSON_ROOM_MIN } from "./limits.js";
import { BOARD_ARCHIVED } from "./service.js";
import { CARD_ARCHIVED, CARD_NOT_FOUND } from "./cards.js";
import {
  CANT_MENTION_SELF, CANT_SEE_CARD, COMMENT_DELETED, COMMENT_EMPTY, COMMENT_EMPTY_EDIT, COMMENT_EXCERPT_MAX,
  COMMENT_HISTORY_MODS_ONLY, COMMENT_LONG, COMMENT_NOT_FOUND, DELETE_RIGHTS, GUESTS_MENTION, LOOP_GUARD, ONLY_YOUR_COMMENTS,
} from "./comments.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-03T15:00:00Z");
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
/** Text shaped like an agent key (never a real one): "cmn_", 12 hex digits, "_", 43 characters. */
const KEY_SHAPED = `cmn_${"0".repeat(12)}_${"a".repeat(43)}`;
type Res = { statusCode: number; body: string; json: () => any; headers: Record<string, unknown> };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const refused = (res: Res, status: number, error?: string | RegExp) => {
  expect(res.statusCode, res.body).toBe(status);
  if (typeof error === "string") expect(res.json().error).toBe(error);
  else if (error) expect(res.json().error).toMatch(error);
};
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const bearerOn = (a: ReturnType<typeof buildApp>) => (key: string, method: Method, url: string, payload?: object) =>
  a.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) }) as unknown as Promise<Res>;
const as = (key: string, method: Method, url: string, payload?: object) => bearerOn(app)(key, method, url, payload);
const req = (p: Person, method: Method, url: string, payload?: object) => p.req(method, url, payload) as unknown as Promise<Res>;

const newBoard = async (p: Person, roomId: string) => ok<BoardView>(await req(p, "POST", `rooms/${roomId}/boards`, { name: unique("Board") }), 201);
const newCard = async (p: Person, boardId: string, body: object = { title: unique("Card") }) =>
  ok<CardView>(await req(p, "POST", `boards/${boardId}/cards`, body), 201);
const revOf = async (boardId: string) => (await db.select({ rev: boards.rev }).from(boards).where(eq(boards.id, boardId)))[0].rev;
const ref = (p: Person | CreatedAgentKey): MentionRef => ("agent" in p ? { type: "agent", id: p.agent.id } : { type: "user", id: p.id });
const say = (p: Person, cardId: string, body: string, mentions?: MentionRef[]) =>
  req(p, "POST", `cards/${cardId}/comments`, { body, ...(mentions ? { mentions } : {}) });
const botSay = (k: CreatedAgentKey, cardId: string, body: string, mentions?: MentionRef[]) =>
  as(k.key, "POST", `cards/${cardId}/comments`, { body, ...(mentions ? { mentions } : {}) });
const thread = async (p: Person, cardId: string, q = "") => ok<CommentsPage>(await req(p, "GET", `cards/${cardId}/comments${q}`));
/** A member's notifications of the two comment kinds, newest first. */
const told = (page: NotificationsPage) => page.notifications.filter((x) => x.kind === "card.mention" || x.kind === "card.comment");
const bell = async (p: Person) => told(ok<NotificationsPage>(await req(p, "GET", "notifications")));
const botBell = async (k: CreatedAgentKey) => told(ok<NotificationsPage>(await as(k.key, "GET", "notifications")));
const rowsFor = (cardId: string) =>
  db.select().from(unitMentions).where(and(eq(unitMentions.unitType, "card"), eq(unitMentions.unitId, cardId))).orderBy(asc(unitMentions.id));
const assign = async (by: Person, cardId: string, who: Person | CreatedAgentKey) =>
  ok(await req(by, "PUT", `cards/${cardId}/assignees/${"agent" in who ? `agent/${who.agent.id}` : `user/${who.id}`}`));

/** Owner O, mod M, members A and B, guest G, one room; agents may be brought by members. */
async function cast() {
  const [o, m, a, b, g] = await Promise.all(["Owner", "Mod", "Member", "Other", "Guest"].map((s) => person(app, unique(s))));
  const roomId = await roomWith(o, [m, a, b, g], unique("comment room"));
  ok(await req(o, "PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" }));
  ok(await req(o, "PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" }));
  ok(await req(o, "PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
  return { o, m, a, b, g, roomId };
}

async function agentIn(owner: Person, roomId: string, scope: "full" | "since_join" | "mentions", mod = owner): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await req(owner, "POST", "agents", { name: unique("Comment Bot") }), 201);
  ok(await req(owner, "POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  ok(await req(mod, "PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  return made;
}

/**
 * The usual scene: the cast, a board, a card made BEFORE any agent joined (hidden from `mentions` and `since_join`),
 * then one agent per scope (two brought by the owner, the `full` one by the mod), then a card made after they joined
 * (`open`: since_join and full see it, mentions does not).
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
  const open = await newCard(c.o, board.board.id, { title: "Made after the agents joined" });
  t += 1000;
  return { ...c, board, hidden, open, ment, since, full };
}

describe("B6: explicit mentions, the only way a comment addresses an agent", () => {
  it("explicit agent mention from a member: one row, one card.mention, the card opens under mentions", async () => {
    const { a, b, roomId, board, hidden, ment, since } = await scene();
    refused(await as(ment.key, "GET", `cards/${hidden.id}`), 404, CARD_NOT_FOUND);
    refused(await as(ment.key, "GET", `cards/${hidden.id}/comments`), 404, CARD_NOT_FOUND);
    const rev = await revOf(board.board.id);
    const made = ok<CommentView>(await say(a, hidden.id, "  Please look at this one  ", [ref(ment)]), 201);
    expect(made).toEqual({
      id: made.id, cardId: hidden.id, roomId, seq: expect.any(Number), body: "Please look at this one",
      author: expect.objectContaining({ type: "user", id: a.id, name: a.name }),
      mentions: [{ type: "agent", id: ment.agent.id }], createdAt: new Date(t).toISOString(),
    });
    // One unit_mentions row: the card, the agent, via this comment, by the member.
    const rows = await rowsFor(hidden.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      unitType: "card", unitId: hidden.id, roomId, memberType: "agent", memberId: ment.agent.id, via: "comment", sourceId: made.id,
      byType: "user", byId: a.id,
    });
    expect(rows[0].at.getTime()).toBe(t);
    // One card.mention for the agent, open: the card it may now see, the comment and who wrote it.
    const mine = await botBell(ment);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toEqual({
      id: mine[0].id, kind: "card.mention", createdAt: new Date(t).toISOString(),
      roomId, roomName: expect.any(String), boardId: board.board.id, cardId: hidden.id, cardNumber: hidden.number,
      cardTitle: "HIDE-ME before the agents", commentId: made.id, excerpt: "Please look at this one",
      by: expect.objectContaining({ type: "user", id: a.id }),
    });
    // The stored payload holds ids only: no text.
    const [stored] = await db.select().from(notifications).where(eq(notifications.agentId, ment.agent.id));
    expect(stored.payload).toEqual({ roomId, boardId: board.board.id, cardId: hidden.id, commentId: made.id, by: { type: "user", id: a.id } });
    // The card opens under `mentions`: the card, its comments, the board read.
    expect(ok<CardView>(await as(ment.key, "GET", `cards/${hidden.id}`)).title).toBe("HIDE-ME before the agents");
    const seen = ok<CommentsPage>(await as(ment.key, "GET", `cards/${hidden.id}/comments`));
    expect(seen.comments.map((c) => [c.id, c.body, c.mentions])).toEqual([[made.id, "Please look at this one", [{ type: "agent", id: ment.agent.id }]]]);
    expect(ok<BoardView>(await as(ment.key, "GET", `boards/${board.board.id}`)).cards.map((c) => c.id)).toEqual([hidden.id]);
    // Nobody else's reach changed, and nobody else was told.
    refused(await as(since.key, "GET", `cards/${hidden.id}`), 404, CARD_NOT_FOUND);
    refused(await as(since.key, "GET", `cards/${hidden.id}/comments`), 404, CARD_NOT_FOUND);
    expect(await botBell(since)).toEqual([]);
    for (const p of [a, b]) expect(await bell(p)).toEqual([]);
    // One board rev, which the card takes; its text version and updated_at are left alone; the count shows.
    expect(await revOf(board.board.id)).toBe(rev + 1);
    const card = ok<CardView>(await req(b, "GET", `cards/${hidden.id}`));
    expect([card.rev, card.version, card.updatedAt, card.commentCount]).toEqual([rev + 1, hidden.version, hidden.updatedAt, 1]);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.action, "comment.create"), eq(auditLog.target, `comment:${made.id}`)));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "user", actorId: a.id, roomId });
  });

  it("the same from a guest or an agent: 400 when the target cannot see the card, a notice and no row when it can", async () => {
    const { o, a, g, roomId, board, hidden, ment, full } = await scene();
    // An agent (it sees the card under `full`) names an agent that cannot see it: refused, and nothing is written.
    refused(await botSay(full, hidden.id, "over to you", [ref(ment)]), 400, CANT_SEE_CARD);
    expect(await rowsFor(hidden.id)).toEqual([]);
    expect(await botBell(ment)).toEqual([]);
    expect((await thread(a, hidden.id)).comments).toEqual([]);
    refused(await as(ment.key, "GET", `cards/${hidden.id}`), 404, CARD_NOT_FOUND);
    // A guest names the card's creator, an agent whose scope hides the card it made in an earlier stay: the same 400.
    const maker = await agentIn(a, roomId, "mentions", o);
    const theirs = ok<CardView>(await as(maker.key, "POST", `boards/${board.board.id}/cards`, { title: "Made in a first stay" }), 201);
    ok(await req(a, "DELETE", `rooms/${roomId}/agents/${maker.agent.id}`), 204);
    t += 1000;
    ok(await req(a, "POST", `rooms/${roomId}/agents`, { agentId: maker.agent.id }), 201);
    ok(await req(o, "PATCH", `rooms/${roomId}/agents/${maker.agent.id}`, { scope: "mentions" }));
    refused(await as(maker.key, "GET", `cards/${theirs.id}`), 404, CARD_NOT_FOUND);
    refused(await say(g, theirs.id, "is this yours?", [ref(maker)]), 400, CANT_SEE_CARD);
    expect(await rowsFor(theirs.id)).toEqual([]);
    expect(await botBell(maker)).toEqual([]);
    // When the target can already see the card: a notice, and no row. First the agent author.
    await assign(o, hidden.id, ment); // the assignment is what shows it the card
    const fromBot = ok<CommentView>(await botSay(full, hidden.id, "over to you now", [ref(ment)]), 201);
    expect(fromBot).not.toHaveProperty("mentions"); // nothing is kept, so no read shows a mention
    expect(await rowsFor(hidden.id)).toEqual([]);
    expect((await botBell(ment)).map((x) => [x.kind, x.commentId, x.by?.id])).toEqual([["card.mention", fromBot.id, full.agent.id]]);
    // Then the guest, naming an assignee (a person) and the agent that is one.
    await assign(o, hidden.id, a);
    ok(await as(ment.key, "POST", "notifications/read", { all: true }));
    const fromGuest = ok<CommentView>(await say(g, hidden.id, "a guest asks", [ref(a), ref(ment)]), 201);
    expect(fromGuest).not.toHaveProperty("mentions");
    expect(await rowsFor(hidden.id)).toEqual([]);
    expect((await bell(a)).map((x) => [x.kind, x.commentId])).toEqual([["card.mention", fromGuest.id]]);
    expect((await botBell(ment)).filter((x) => !x.readAt).map((x) => [x.kind, x.commentId])).toEqual([["card.mention", fromGuest.id]]);
    // Because no row was written, taking the agent off the card hides it again: those mentions gave it nothing.
    ok(await req(o, "DELETE", `cards/${hidden.id}/assignees/agent/${ment.agent.id}`));
    refused(await as(ment.key, "GET", `cards/${hidden.id}`), 404, CARD_NOT_FOUND);
    refused(await as(ment.key, "GET", `cards/${hidden.id}/comments`), 404, CARD_NOT_FOUND);
    for (const x of await botBell(ment)) expect(x).toEqual({ id: x.id, kind: x.kind, createdAt: x.createdAt, ...(x.readAt ? { readAt: x.readAt } : {}), closed: true });
  });

  it("a guest mentioning a non-assignee 400", async () => {
    const { o, a, b, g, board } = await scene();
    const card = await newCard(a, board.board.id); // A is the creator
    await assign(o, card.id, b);
    refused(await say(g, card.id, "hello owner", [ref(o)]), 400, GUESTS_MENTION);
    refused(await say(g, card.id, "hello both", [ref(b), ref(o)]), 400, GUESTS_MENTION);
    expect((await thread(a, card.id)).comments).toEqual([]);
    expect(await bell(o)).toEqual([]);
    // The assignee and the creator are the two a guest may name.
    ok(await say(g, card.id, "hello assignee", [ref(b)]), 201);
    ok(await req(b, "POST", "notifications/read", { all: true }));
    // Since 2026-12-03 the card's maker follows it, so A was told of that comment: read, so the mention below is new.
    ok(await req(a, "POST", "notifications/read", { all: true }));
    ok(await say(g, card.id, "hello creator", [ref(a)]), 201);
    expect((await bell(a)).filter((x) => !x.readAt).map((x) => x.kind)).toEqual(["card.mention"]);
    // A guest's typed name reaches only those two as well: the owner's name is just text.
    ok(await req(a, "POST", "notifications/read", { all: true }));
    ok(await say(g, card.id, `@${o.name} and @${a.name}, see above`), 201);
    expect(await bell(o)).toEqual([]);
    expect((await bell(a)).filter((x) => !x.readAt).map((x) => x.kind)).toEqual(["card.mention"]);
    expect(await rowsFor(card.id)).toEqual([]);
  });

  it("the agent's name typed with no ids: no row, no notification, still 404", async () => {
    const { a, hidden, ment } = await scene();
    const made = ok<CommentView>(await say(a, hidden.id, `@${ment.agent.name} please take this`), 201);
    expect(made).not.toHaveProperty("mentions");
    expect(await rowsFor(hidden.id)).toEqual([]);
    expect(await db.select().from(notifications).where(eq(notifications.agentId, ment.agent.id))).toEqual([]);
    refused(await as(ment.key, "GET", `cards/${hidden.id}`), 404, CARD_NOT_FOUND);
    refused(await as(ment.key, "GET", `cards/${hidden.id}/comments`), 404, CARD_NOT_FOUND);
  });

  it("a typed @person notifies that person once", async () => {
    const { a, b, m, board } = await scene();
    const card = await newCard(a, board.board.id);
    // Named twice in the text and once by id: one notification. Typed only (the mod): one as well.
    const made = ok<CommentView>(await say(a, card.id, `@${b.name} and again @${b.name}; also @${m.name}`, [ref(b)]), 201);
    expect((await bell(b)).map((x) => [x.kind, x.commentId])).toEqual([["card.mention", made.id]]);
    expect((await bell(m)).map((x) => [x.kind, x.commentId])).toEqual([["card.mention", made.id]]);
    expect(await bell(a)).toEqual([]); // never the author, though the text could name them
    // Only the id became a row (people see every card; the row is what an agent would need).
    expect((await rowsFor(card.id)).map((r) => [r.memberType, r.memberId])).toEqual([["user", b.id]]);
    // An agent's typed @person reaches the person too (typed text reaches people only, whoever types it).
    const { full, open, a: a2 } = await scene();
    ok(await botSay(full, open.id, `@${a2.name} this one is ready`), 201);
    expect((await bell(a2)).map((x) => [x.kind, x.by?.id])).toEqual([["card.mention", full.agent.id]]);
  });

  it("who reads `mentions`: a person every id, an agent its own id only, the author all of its own", async () => {
    const { a, b, hidden, ment, since } = await scene();
    const made = ok<CommentView>(await say(a, hidden.id, "three of you", [ref(ment), ref(since), ref(b)]), 201);
    const all = [ref(ment), ref(since), ref(b)];
    expect(made.mentions).toEqual(all);
    expect((await thread(b, hidden.id)).comments[0].mentions).toEqual(all);
    for (const k of [ment, since]) {
      const got = ok<CommentsPage>(await as(k.key, "GET", `cards/${hidden.id}/comments`)).comments[0];
      expect(got.mentions).toEqual([ref(k)]);
    }
    expect(await rowsFor(hidden.id)).toHaveLength(3);
  });
});

describe("B6: who is notified", () => {
  it("assignee gets card.comment, author does not, a mentioned assignee gets one notification", async () => {
    const { o, a, b, m, board } = await scene();
    const card = await newCard(o, board.board.id);
    for (const p of [a, b, m]) await assign(o, card.id, p);
    const made = ok<CommentView>(await say(a, card.id, "status: halfway", [ref(m)]), 201);
    expect((await bell(b)).map((x) => [x.kind, x.commentId, x.excerpt, x.by?.id])).toEqual([["card.comment", made.id, "status: halfway", a.id]]);
    expect(await bell(a)).toEqual([]); // the author, though an assignee
    expect((await bell(m)).map((x) => x.kind)).toEqual(["card.mention"]); // mentioned AND assigned: one, the mention
    // Neither assigned nor named, but O made the card: since 2026-12-03 the maker follows it (this line said [] before).
    expect((await bell(o)).map((x) => [x.kind, x.commentId])).toEqual([["card.comment", made.id]]);
    // An assigned agent hears a comment the same way, and reads it because the assignment shows it the card.
    const { o: o2, a: a2, hidden, ment } = await scene();
    await assign(o2, hidden.id, ment);
    const said = ok<CommentView>(await say(a2, hidden.id, "for whoever holds this"), 201);
    expect((await botBell(ment)).map((x) => [x.kind, x.commentId, x.cardTitle])).toEqual([["card.comment", said.id, "HIDE-ME before the agents"]]);
  });

  it("five comments while unread give one notification, which points at the newest; read, the next comment writes a new one", async () => {
    const { o, a, b, board } = await scene();
    const card = await newCard(o, board.board.id);
    await assign(o, card.id, b);
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) {
      ids.push(ok<CommentView>(await say(a, card.id, `note ${i}`), 201).id);
      t += 1000;
    }
    let mine = await bell(b);
    expect(mine).toHaveLength(1);
    expect([mine[0].kind, mine[0].commentId, mine[0].excerpt]).toEqual(["card.comment", ids[4], "note 5"]);
    expect(await db.select().from(notifications).where(and(eq(notifications.userId, b.id), eq(notifications.kind, "card.comment")))).toHaveLength(1);
    // The reader's own comment is never what its notification points at.
    ok(await say(b, card.id, "my own reply"), 201);
    expect((await bell(b))[0].commentId).toBe(ids[4]);
    // Once read it points at the comment it was written for, and the next comment writes a new row.
    ok(await req(b, "POST", "notifications/read", { all: true }));
    mine = await bell(b);
    expect(mine.map((x) => [x.commentId, x.excerpt, !!x.readAt])).toEqual([[ids[0], "note 1", true]]);
    const sixth = ok<CommentView>(await say(a, card.id, "note 6"), 201);
    expect((await bell(b)).map((x) => [x.commentId, !!x.readAt])).toEqual([[sixth.id, false], [ids[0], true]]);
    // An explicit mention while that one is unread writes no second row either: the unread row becomes the mention
    // (review 2026-12-03; before, it stayed a card.comment and the mention never showed as one).
    const seventh = ok<CommentView>(await say(a, card.id, "note 7, for you", [ref(b)]), 201);
    expect((await bell(b)).map((x) => [x.kind, x.commentId, !!x.readAt])).toEqual([["card.mention", seventh.id, false], ["card.comment", ids[0], true]]);
  });

  it("an unread card.mention names who mentioned you, never the author of a later plain comment; a newer mention moves it; a removed one points nowhere", async () => {
    // Review 2026-12-03: the unread row followed the card's newest comment, so "Eve mentioned you: lunch?" showed when
    // Eve had only asked about lunch, and after a delete the row pointed at an older, unrelated comment.
    const { o, a, b, m, board } = await scene();
    const card = await newCard(o, board.board.id);
    const first = ok<CommentView>(await say(a, card.id, "Carol, can you check the hinge?", [ref(b)]), 201);
    t += 1000;
    ok(await say(m, card.id, "lunch?"), 201);
    t += 1000;
    let mine = await bell(b);
    expect(mine.map((x) => [x.kind, x.commentId, x.excerpt, x.by?.id])).toEqual([["card.mention", first.id, "Carol, can you check the hinge?", a.id]]);
    // Named again by someone else while that one is unread: still one row, now for the newest mention.
    const again = ok<CommentView>(await say(o, card.id, "Carol, also the latch", [ref(b)]), 201);
    t += 1000;
    ok(await say(m, card.id, "and dessert?"), 201);
    mine = await bell(b);
    expect(mine.map((x) => [x.kind, x.commentId, x.excerpt, x.by?.id])).toEqual([["card.mention", again.id, "Carol, also the latch", o.id]]);
    expect(await db.select().from(notifications).where(and(eq(notifications.userId, b.id), eq(notifications.kind, "card.mention")))).toHaveLength(1);
    // The mention removed: no text, no comment id, and still the member who mentioned, not an older or newer comment.
    ok(await req(o, "DELETE", `card-comments/${again.id}`), 204);
    mine = await bell(b);
    expect(mine).toHaveLength(1);
    expect(mine[0]).not.toHaveProperty("commentId");
    expect(mine[0]).not.toHaveProperty("excerpt");
    expect(mine[0].by?.id).toBe(o.id);
  });

  it("an unread card.comment never points at a comment older than the one it was written for", async () => {
    const { o, a, b, board } = await scene();
    const card = await newCard(o, board.board.id);
    await assign(o, card.id, b);
    const older = ok<CommentView>(await say(o, card.id, "yesterday's note"), 201);
    t += 1000;
    ok(await req(b, "POST", "notifications/read", { all: true }));
    const fresh = ok<CommentView>(await say(a, card.id, "today's note"), 201);
    t += 1000;
    let [mine] = (await bell(b)).filter((x) => !x.readAt);
    expect([mine.commentId, mine.by?.id]).toEqual([fresh.id, a.id]);
    const rowId = mine.id;
    ok(await req(a, "DELETE", `card-comments/${fresh.id}`), 204);
    // Mention edges (2026-12-03): nothing it could point at is left, so it no longer counts as unread
    // (notifications/write.ts withdrawCommentNotices); listed still, pointing nowhere.
    expect((await bell(b)).filter((x) => !x.readAt)).toEqual([]);
    mine = (await bell(b)).find((x) => x.id === rowId)!;
    expect(mine.readAt).toBeDefined();
    expect(mine.commentId).toBeUndefined();
    expect(mine.excerpt).toBeUndefined();
    expect(mine.by?.id).toBe(a.id);
    expect(JSON.stringify(mine)).not.toContain(older.id);
  });

  it("a notification shows the comment as it is now: an edit replaces the excerpt, a long one is cut, a removed one shows no text", async () => {
    const { o, a, b, board } = await scene();
    const card = await newCard(o, board.board.id);
    await assign(o, card.id, b);
    const long = `Long ${"y".repeat(300)}`;
    const made = ok<CommentView>(await say(a, card.id, long), 201);
    let [mine] = await bell(b);
    expect(mine.excerpt).toBe(`${long.slice(0, COMMENT_EXCERPT_MAX - 1)}…`);
    ok(await req(a, "PATCH", `card-comments/${made.id}`, { body: "shorter now" }));
    [mine] = await bell(b);
    expect([mine.commentId, mine.excerpt]).toEqual([made.id, "shorter now"]);
    ok(await req(a, "DELETE", `card-comments/${made.id}`), 204);
    [mine] = await bell(b);
    expect(mine).toEqual({
      id: mine.id, kind: "card.comment", createdAt: mine.createdAt,
      readAt: expect.any(String), // mention edges (2026-12-03): nothing left to point at, so no longer unread
      roomId: card.roomId, roomName: expect.any(String), boardId: card.boardId, cardId: card.id, cardNumber: card.number, cardTitle: card.title,
      by: expect.objectContaining({ id: a.id }),
    }); // still open (the card is there), with no comment id and no text
    expect(JSON.stringify(mine)).not.toContain("shorter now");
  });

  it("a notification for a card out of reach is closed: the reader left the room, or the room was deleted", async () => {
    const { o, a, b, roomId, board } = await scene();
    const card = await newCard(o, board.board.id, { title: "SECRET-TITLE" });
    await assign(o, card.id, b);
    ok(await say(a, card.id, "SECRET-TEXT for the assignee", [ref(o)]), 201);
    const closed = (x: NotificationView) => expect(x).toEqual({ id: x.id, kind: x.kind, createdAt: x.createdAt, closed: true });
    ok(await req(b, "DELETE", `rooms/${roomId}/members/me`), 204);
    const gone = await bell(b);
    expect(gone.map((x) => x.kind)).toEqual(["card.comment"]);
    closed(gone[0]);
    expect((await bell(o))[0]).toMatchObject({ kind: "card.mention", cardTitle: "SECRET-TITLE", excerpt: "SECRET-TEXT for the assignee" });
    const name = ok(await req(o, "GET", `rooms/${roomId}`)).name;
    ok(await req(o, "DELETE", `rooms/${roomId}`, { confirmName: name }), 204);
    const after = await bell(o);
    expect(after.map((x) => x.kind)).toEqual(["card.mention"]);
    closed(after[0]);
  });
});

describe("B6 followers (changed 2026-12-03): the card's maker, its earlier commenters and its assignees are told", () => {
  /** A member's unread comment notifications on one card. */
  const unreadOn = async (p: Person, cardId: string) => (await bell(p)).filter((x) => !x.readAt && x.cardId === cardId);
  /** A person's stored card.mention and card.comment rows for one card, read or not. */
  const rowsOf = async (userId: string, cardId: string) =>
    (await db.select().from(notifications).where(eq(notifications.userId, userId)))
      .filter((r) => (r.payload as { cardId?: string }).cardId === cardId && (r.kind === "card.mention" || r.kind === "card.comment"));

  it("the card's creator is told of a first comment by someone else", async () => {
    const { o, a, m, board, since } = await scene();
    const card = await newCard(o, board.board.id);
    const made = ok<CommentView>(await say(a, card.id, "first word on it"), 201);
    expect((await bell(o)).map((x) => [x.kind, x.cardId, x.commentId, x.excerpt, x.by?.id])).toEqual([["card.comment", card.id, made.id, "first word on it", a.id]]);
    expect(await bell(m)).toEqual([]); // not the maker, not assigned, never commented
    // An agent that made a card is its maker too, and hears of a person's comment on it.
    const theirs = ok<CardView>(await as(since.key, "POST", `boards/${board.board.id}/cards`, { title: "An agent's card" }), 201);
    const onIt = ok<CommentView>(await say(a, theirs.id, "thanks for writing this up"), 201);
    expect((await botBell(since)).map((x) => [x.kind, x.cardId, x.commentId])).toEqual([["card.comment", theirs.id, onIt.id]]);
  });

  it("an earlier commenter is told of a later comment", async () => {
    const { o, a, b, m, board } = await scene();
    const card = await newCard(o, board.board.id);
    ok(await say(b, card.id, "I had a look"), 201);
    ok(await req(o, "POST", "notifications/read", { all: true }));
    t += 1000;
    const later = ok<CommentView>(await say(a, card.id, "and I fixed it"), 201);
    expect((await unreadOn(b, card.id)).map((x) => [x.kind, x.commentId, x.excerpt, x.by?.id])).toEqual([["card.comment", later.id, "and I fixed it", a.id]]);
    expect((await unreadOn(o, card.id)).map((x) => [x.kind, x.commentId])).toEqual([["card.comment", later.id]]);
    expect(await bell(m)).toEqual([]);
  });

  it("the author is not told of their own", async () => {
    const { o, a, board } = await scene();
    const card = await newCard(o, board.board.id);
    ok(await say(o, card.id, "the maker writes first"), 201); // the maker, commenting: nobody else follows yet
    expect(await bell(o)).toEqual([]);
    expect(await bell(a)).toEqual([]);
    ok(await say(a, card.id, "a reply"), 201);
    ok(await req(o, "POST", "notifications/read", { all: true }));
    ok(await say(a, card.id, "and another, from the same member"), 201);
    expect(await bell(a)).toEqual([]); // an earlier commenter, but this one is theirs
    expect((await unreadOn(o, card.id)).map((x) => x.excerpt)).toEqual(["and another, from the same member"]);
  });

  it("a follower who is also mentioned gets one notification (the mention)", async () => {
    const { o, a, b, board } = await scene();
    const card = await newCard(o, board.board.id);
    ok(await say(b, card.id, "I'm on this card"), 201);
    ok(await req(o, "POST", "notifications/read", { all: true }));
    const made = ok<CommentView>(await say(a, card.id, "both of you, please", [ref(b), ref(o)]), 201);
    for (const p of [b, o]) {
      expect((await unreadOn(p, card.id)).map((x) => [x.kind, x.commentId])).toEqual([["card.mention", made.id]]);
    }
    expect((await rowsOf(b.id, card.id)).map((r) => r.kind)).toEqual(["card.mention"]);
  });

  it("a follower holding an unread card.comment who is then mentioned holds one row, and it is now the mention", async () => {
    // Review 2026-12-03: the unread card.comment used to stay as it was, so the mention never showed as one, and an
    // agent told to answer only a card.mention could not tell it had been asked.
    const { o, a, b, m, board, open, full, since } = await scene();
    const card = await newCard(o, board.board.id);
    ok(await say(a, card.id, "first look"), 201); // the maker now holds an unread card.comment
    t += 1000;
    expect((await rowsOf(o.id, card.id)).map((r) => r.kind)).toEqual(["card.comment"]);
    const asked = ok<CommentView>(await say(b, card.id, "Owner, your call?", [ref(o)]), 201);
    t += 1000;
    expect((await rowsOf(o.id, card.id)).map((r) => r.kind)).toEqual(["card.mention"]);
    expect((await unreadOn(o, card.id)).map((x) => [x.kind, x.commentId, x.excerpt, x.by?.id])).toEqual([["card.mention", asked.id, "Owner, your call?", b.id]]);
    // A later plain comment does not take the mention's place.
    ok(await say(m, card.id, "unrelated"), 201);
    expect((await unreadOn(o, card.id)).map((x) => [x.kind, x.commentId, x.by?.id])).toEqual([["card.mention", asked.id, b.id]]);
    // An agent the same way: it commented, a person answered (an unread card.comment), then another agent names it.
    ok(await botSay(full, open.id, "I'll take a look"), 201);
    t += 1000;
    ok(await say(a, open.id, "thanks"), 201);
    t += 1000;
    expect((await botBell(full)).map((x) => x.kind)).toEqual(["card.comment"]);
    const fromBot = ok<CommentView>(await botSay(since, open.id, "can you check the latch too?", [ref(full)]), 201);
    expect((await botBell(full)).map((x) => [x.kind, x.commentId, x.by?.id])).toEqual([["card.mention", fromBot.id, since.agent.id]]);
    expect(await db.select().from(notifications).where(eq(notifications.agentId, full.agent.id))).toHaveLength(1);
  });

  it("five comments while unread give one row, which points at the newest (a follower who is not assigned)", async () => {
    const { o, a, b, board } = await scene();
    const card = await newCard(o, board.board.id);
    ok(await say(b, card.id, "watching this one"), 201);
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) {
      t += 1000;
      ids.push(ok<CommentView>(await say(a, card.id, `update ${i}`), 201).id);
    }
    expect((await rowsOf(b.id, card.id)).map((r) => r.kind)).toEqual(["card.comment"]);
    expect((await bell(b)).map((x) => [x.kind, x.commentId, x.excerpt])).toEqual([["card.comment", ids[4], "update 5"]]);
    // The maker, told of b's comment first, still holds one row too, pointing at the newest.
    expect((await rowsOf(o.id, card.id)).map((r) => r.kind)).toEqual(["card.comment"]);
    expect((await bell(o))[0].commentId).toBe(ids[4]);
  });

  it("a deleted comment no longer makes its author a follower (unless they are creator or assignee)", async () => {
    const { o, a, b, m, board } = await scene();
    const card = await newCard(o, board.board.id);
    await assign(o, card.id, m);
    const said = [
      ok<CommentView>(await say(b, card.id, "b: a plain commenter"), 201),
      ok<CommentView>(await say(m, card.id, "m: the assignee"), 201),
      ok<CommentView>(await say(o, card.id, "o: the maker"), 201),
    ];
    for (const p of [o, b, m]) ok(await req(p, "POST", "notifications/read", { all: true }));
    for (const [p, c] of [[b, said[0]], [m, said[1]], [o, said[2]]] as const) ok(await req(p, "DELETE", `card-comments/${c.id}`), 204);
    const after = ok<CommentView>(await say(a, card.id, "anyone still here?"), 201);
    expect(await unreadOn(b, card.id)).toEqual([]); // only their removed comment made them a follower
    for (const p of [m, o]) expect((await unreadOn(p, card.id)).map((x) => [x.kind, x.commentId])).toEqual([["card.comment", after.id]]);
  });

  it("a follower who left the room gets nothing", async () => {
    const { o, a, b, roomId, board } = await scene();
    const card = await newCard(o, board.board.id);
    ok(await say(b, card.id, "I said something here once"), 201);
    ok(await req(b, "DELETE", `rooms/${roomId}/members/me`), 204);
    ok(await say(a, card.id, "after b left"), 201);
    expect(await rowsOf(b.id, card.id)).toEqual([]);
    expect(await bell(b)).toEqual([]);
    // The maker, who stayed, is told.
    expect((await unreadOn(o, card.id)).map((x) => x.excerpt)).toEqual(["after b left"]);
  });

  it("a muted agent follower is still told (reading is allowed)", async () => {
    const { o, a, roomId, open, full } = await scene();
    ok(await botSay(full, open.id, "an agent's note on the card"), 201);
    ok(await req(o, "PATCH", `rooms/${roomId}/agents/${full.agent.id}`, { muted: true }));
    const made = ok<CommentView>(await say(a, open.id, "a person answers the agent"), 201);
    expect((await botBell(full)).map((x) => [x.kind, x.commentId])).toEqual([["card.comment", made.id]]);
  });
});

describe("B6: every refusal, in its order", () => {
  it("post: the card's 404, 403 without comment, 400 for the text and the mentions, then 409 archived and the member 400s under the lock", async () => {
    const { o, a, b, roomId, board, hidden, open, ment, full } = await scene();
    const stranger = await person(app, unique("Stranger"));
    // 404 before anything about the request, for an unknown id, a non-member and a card my scope hides.
    refused(await say(a, "00000000-0000-4000-8000-000000000000", ""), 404, CARD_NOT_FOUND);
    refused(await say(a, "not-an-id", "words"), 404, CARD_NOT_FOUND);
    refused(await say(stranger, hidden.id, "words"), 404, CARD_NOT_FOUND);
    refused(await botSay(ment, hidden.id, ""), 404, CARD_NOT_FOUND);
    // 403 without the verb: an agent needs work and post, and not to be muted. Before the body is judged.
    for (const off of [{ post: false }, { work: false }]) {
      ok(await req(o, "PATCH", `rooms/${roomId}/agents/${full.agent.id}`, off));
      refused(await botSay(full, open.id, ""), 403, CANT_COMMENT);
      ok(await req(o, "PATCH", `rooms/${roomId}/agents/${full.agent.id}`, { post: true, work: true }));
    }
    ok(await req(o, "PATCH", `rooms/${roomId}/agents/${full.agent.id}`, { muted: true }));
    refused(await botSay(full, open.id, "words"), 403);
    ok(await req(o, "PATCH", `rooms/${roomId}/agents/${full.agent.id}`, { muted: false }));
    // 400: the message rule in a comment's words.
    for (const empty of ["", "   ", "​​"]) refused(await say(a, open.id, empty), 400, COMMENT_EMPTY);
    refused(await say(a, open.id, "x".repeat(COMMENT_BODY_MAX + 1)), 400, COMMENT_LONG);
    expect(COMMENT_LONG).toBe("Comments max out at 4000 characters");
    ok(await say(a, open.id, `  ${"x".repeat(COMMENT_BODY_MAX)}  `), 201); // trimmed, then counted
    refused(await say(a, open.id, `here is a key ${KEY_SHAPED}`), 400, KEY_IN_TEXT);
    refused(await req(a, "POST", `cards/${open.id}/comments`, { body: "words", mention: [] }), 400, /mention/);
    refused(await req(a, "POST", `cards/${open.id}/comments`, {}), 400);
    // 400: mentions. Its shape, more than 20, the author's own id.
    expect(MAX_COMMENT_MENTIONS).toBe(MAX_MENTIONS);
    refused(await req(a, "POST", `cards/${open.id}/comments`, { body: "words", mentions: "everyone" }), 400, /^mentions: a list/);
    refused(await say(a, open.id, "words", [{ type: "user", id: "nope" }]), 400, /^mentions: a list/);
    const many = Array.from({ length: MAX_COMMENT_MENTIONS + 1 }, (_, i) => ({ type: "user" as const, id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}` }));
    refused(await say(a, open.id, "words", many), 400, TOO_MANY_MENTIONS);
    refused(await say(a, open.id, "words", [ref(a)]), 400, CANT_MENTION_SELF);
    // 400: not a current member; an id that is here under the other type says so.
    refused(await say(a, open.id, "words", [ref(stranger)]), 400, notInRoom(stranger.id));
    refused(await say(a, open.id, "words", [{ type: "agent", id: b.id }]), 400, wrongMentionType(b.id, "user"));
    // 409: an archived card, then an archived board, before the members are looked at.
    const done = await newCard(o, board.board.id);
    ok(await req(o, "POST", `cards/${done.id}/archive`));
    refused(await say(a, done.id, "too late", [ref(stranger)]), 409, CARD_ARCHIVED);
    ok(await req(o, "PATCH", `boards/${board.board.id}`, { archived: true }));
    refused(await say(a, open.id, "too late", [ref(stranger)]), 409, BOARD_ARCHIVED);
    // Nothing was written by any refusal: one comment in all (the 4000-character one).
    expect(await db.select().from(cardComments).where(eq(cardComments.roomId, roomId))).toHaveLength(1);
  });

  it("uppercase ids reach the same card, comment and member", async () => {
    const { a, b, hidden } = await scene();
    const made = ok<CommentView>(await say(a, hidden.id.toUpperCase(), "caps", [{ type: "user", id: b.id.toUpperCase() }]), 201);
    expect(made.mentions).toEqual([{ type: "user", id: b.id }]);
    expect((await rowsFor(hidden.id)).map((r) => r.memberId)).toEqual([b.id]);
    expect(ok<CommentView>(await req(a, "PATCH", `card-comments/${made.id.toUpperCase()}`, { body: "caps, edited" })).body).toBe("caps, edited");
    ok(await req(a, "DELETE", `card-comments/${made.id.toUpperCase()}`), 204);
  });
});

describe("B6: edit, history and delete", () => {
  it("edit adds no mention", async () => {
    const { a, b, hidden, ment } = await scene();
    const made = ok<CommentView>(await say(a, hidden.id, "a plain comment"), 201);
    t += 5000;
    // An edit takes the text only: `mentions` is an unknown field.
    refused(await req(a, "PATCH", `card-comments/${made.id}`, { body: "now with ids", mentions: [ref(ment)] }), 400, /mentions/);
    const edited = ok<CommentView>(await req(a, "PATCH", `card-comments/${made.id}`, { body: `@${b.name} and @${ment.agent.name}: now with names` }));
    expect(edited).toEqual({ ...made, body: `@${b.name} and @${ment.agent.name}: now with names`, editedAt: new Date(t).toISOString() });
    expect(await rowsFor(hidden.id)).toEqual([]);
    expect(await bell(b)).toEqual([]);
    expect(await botBell(ment)).toEqual([]);
    refused(await as(ment.key, "GET", `cards/${hidden.id}`), 404, CARD_NOT_FOUND);
    // The replaced text is kept, and the audit row written.
    const revs = await db.select().from(unitRevisions).where(and(eq(unitRevisions.targetType, "comment"), eq(unitRevisions.targetId, made.id)));
    expect(revs.map((r) => [r.field, r.oldText, r.cause, r.byId, r.at.getTime()])).toEqual([["body", "a plain comment", "edit", a.id, t]]);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "comment.edit"), eq(auditLog.target, `comment:${made.id}`)))).toHaveLength(1);
    // The same text (re-padded): nothing written, no second revision, the same editedAt.
    t += 5000;
    const same = ok<CommentView>(await req(a, "PATCH", `card-comments/${made.id}`, { body: `  ${edited.body} ` }));
    expect(same).toEqual(edited);
    expect(await db.select().from(unitRevisions).where(eq(unitRevisions.targetId, made.id))).toHaveLength(1);
    // An edit keeps the mentions the comment was posted with, and spends no board rev.
    const withIds = ok<CommentView>(await say(a, hidden.id, "posted with an id", [ref(b)]), 201);
    const rev = await revOf(hidden.boardId);
    expect(ok<CommentView>(await req(a, "PATCH", `card-comments/${withIds.id}`, { body: "edited, the id stays" })).mentions).toEqual([ref(b)]);
    expect(await revOf(hidden.boardId)).toBe(rev);
  });

  it("edit: the author only, never a removed comment, never on an archived card; the text rule again; a hidden card is 404", async () => {
    const { o, m, a, hidden, open, ment, since } = await scene();
    const made = ok<CommentView>(await say(a, open.id, "mine to edit"), 201);
    for (const other of [o, m]) refused(await req(other, "PATCH", `card-comments/${made.id}`, { body: "not mine" }), 403, ONLY_YOUR_COMMENTS);
    refused(await as(since.key, "PATCH", `card-comments/${made.id}`, { body: "not mine" }), 403, ONLY_YOUR_COMMENTS);
    refused(await req(a, "PATCH", `card-comments/${made.id}`, { body: "  " }), 400, COMMENT_EMPTY_EDIT);
    refused(await req(a, "PATCH", `card-comments/${made.id}`, { body: "x".repeat(COMMENT_BODY_MAX + 1) }), 400, COMMENT_LONG);
    refused(await req(a, "PATCH", `card-comments/${made.id}`, {}), 400);
    refused(await req(a, "PATCH", "card-comments/not-an-id", { body: "x" }), 404, COMMENT_NOT_FOUND);
    // A comment on a card the caller's scope hides is the unknown comment, for every comment route.
    const onHidden = ok<CommentView>(await say(a, hidden.id, "HIDE-ME comment"), 201);
    refused(await as(ment.key, "PATCH", `card-comments/${onHidden.id}`, { body: "x" }), 404, COMMENT_NOT_FOUND);
    refused(await as(ment.key, "DELETE", `card-comments/${onHidden.id}`), 404, COMMENT_NOT_FOUND);
    // An agent edits its own.
    const bots = ok<CommentView>(await botSay(since, open.id, "a bot's words"), 201);
    expect(ok<CommentView>(await as(since.key, "PATCH", `card-comments/${bots.id}`, { body: "a bot's better words" })).body).toBe("a bot's better words");
    // Archived: 409, then restored and removed: 409 for a removed comment.
    ok(await req(o, "POST", `cards/${open.id}/archive`));
    refused(await req(a, "PATCH", `card-comments/${made.id}`, { body: "after the archive" }), 409, CARD_ARCHIVED);
    ok(await req(o, "POST", `cards/${open.id}/restore`));
    ok(await req(a, "DELETE", `card-comments/${made.id}`), 204);
    refused(await req(a, "PATCH", `card-comments/${made.id}`, { body: "after the delete" }), 409, COMMENT_DELETED);
  });

  it("history returns an agent comment's pre-edit text to a mod", async () => {
    const { o, m, a, open, full } = await scene();
    const made = ok<CommentView>(await botSay(full, open.id, "first words"), 201);
    t += 1000;
    ok(await as(full.key, "PATCH", `card-comments/${made.id}`, { body: "second words" }));
    for (const reader of [m, o]) {
      const h = ok<UnitHistory>(await req(reader, "GET", `card-comments/${made.id}/history`));
      expect(h).toEqual({
        targetType: "comment", targetId: made.id,
        revisions: [{ id: expect.any(Number), field: "body", oldText: "first words", cause: "edit", by: expect.objectContaining({ type: "agent", id: full.agent.id }), at: new Date(t).toISOString() }],
      });
    }
    // A member is refused; an agent key never reaches the route (people only), not even the author's.
    refused(await req(a, "GET", `card-comments/${made.id}/history`), 403, COMMENT_HISTORY_MODS_ONLY);
    refused(await as(full.key, "GET", `card-comments/${made.id}/history`), 403);
    refused(await req(m, "GET", "card-comments/00000000-0000-4000-8000-000000000000/history"), 404, COMMENT_NOT_FOUND);
    // A delete saves the text it removes too, and who removed it.
    t += 1000;
    ok(await req(m, "DELETE", `card-comments/${made.id}`), 204);
    const h = ok<UnitHistory>(await req(o, "GET", `card-comments/${made.id}/history`));
    expect(h.revisions.map((r) => [r.oldText, r.cause, r.by.id])).toEqual([["first words", "edit", full.agent.id], ["second words", "delete", m.id]]);
  });

  it("delete removes the agent's view if that was its only address", async () => {
    const { a, b, board, hidden, ment } = await scene();
    const first = ok<CommentView>(await say(a, hidden.id, "HIDE-ME one for you", [ref(ment)]), 201);
    const second = ok<CommentView>(await say(a, hidden.id, "HIDE-ME two for you", [ref(ment)]), 201);
    expect(await rowsFor(hidden.id)).toHaveLength(2);
    // Two comments address it: removing one leaves the other, and the card stays open.
    ok(await req(a, "DELETE", `card-comments/${first.id}`), 204);
    expect((await rowsFor(hidden.id)).map((r) => r.sourceId)).toEqual([second.id]);
    ok(await as(ment.key, "GET", `cards/${hidden.id}`));
    // The agent sees the tombstone: who and when, no text.
    const seen = ok<CommentsPage>(await as(ment.key, "GET", `cards/${hidden.id}/comments`)).comments;
    expect(seen.map((c) => [c.id, c.body, c.deleted, c.mentions])).toEqual([[second.id, "HIDE-ME two for you", undefined, [ref(ment)]], [first.id, "", true, undefined]]);
    // Removing the last one: no row, and the card, its comments and its board entry are gone for the agent.
    const rev = await revOf(board.board.id);
    t += 1000;
    ok(await req(a, "DELETE", `card-comments/${second.id}`), 204);
    expect(await rowsFor(hidden.id)).toEqual([]);
    refused(await as(ment.key, "GET", `cards/${hidden.id}`), 404, CARD_NOT_FOUND);
    refused(await as(ment.key, "GET", `cards/${hidden.id}/comments`), 404, CARD_NOT_FOUND);
    expect(ok<BoardView>(await as(ment.key, "GET", `boards/${board.board.id}`)).cards).toEqual([]);
    // Its notification stays listed, closed: no title, no text, no id of anything. Mention edges (2026-12-03): and no
    // longer unread, so it wakes no wait for nothing (notifications/write.ts withdrawCommentNotices).
    const mine = await botBell(ment);
    expect(mine).toHaveLength(1);
    // Outside review 33 (2026-12-08, NT01): the row was moved to the second mention in place, so it is generation 2 (a
    // count, nothing of the card).
    expect(mine[0]).toEqual({ id: mine[0].id, kind: "card.mention", createdAt: mine[0].createdAt, readAt: new Date(t).toISOString(), closed: true, generation: 2 });
    expect(JSON.stringify(ok(await as(ment.key, "GET", "notifications")))).not.toContain("HIDE-ME");
    // People still see the thread as tombstones; the text is out of the row and in the history; the count dropped.
    expect((await thread(b, hidden.id)).comments.map((c) => [c.body, c.deleted])).toEqual([["", true], ["", true]]);
    const rows = await db.select().from(cardComments).where(eq(cardComments.cardId, hidden.id)).orderBy(asc(cardComments.seq));
    expect(rows.map((r) => [r.body, r.deletedAt?.getTime()])).toEqual([["", t - 1000], ["", t]]);
    const card = ok<CardView>(await req(b, "GET", `cards/${hidden.id}`));
    expect(card).not.toHaveProperty("commentCount");
    expect([card.rev, await revOf(board.board.id)]).toEqual([rev + 1, rev + 1]);
    // A repeat is 204 and writes nothing.
    ok(await req(a, "DELETE", `card-comments/${second.id}`), 204);
    expect(await revOf(board.board.id)).toBe(rev + 1);
    expect(await db.select().from(unitRevisions).where(eq(unitRevisions.targetId, second.id))).toHaveLength(1);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "comment.delete"), eq(auditLog.target, `comment:${second.id}`)))).toHaveLength(1);
  });

  it("delete: the author, the owner or a mod; allowed on an archived card; a member or an agent can't remove another's", async () => {
    const { o, m, a, b, g, open, since, full } = await scene();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push(ok<CommentView>(await say(a, open.id, `comment ${i}`), 201).id);
    const bots = ok<CommentView>(await botSay(since, open.id, "a bot's comment"), 201);
    for (const other of [b, g]) refused(await req(other, "DELETE", `card-comments/${ids[0]}`), 403, DELETE_RIGHTS);
    refused(await as(full.key, "DELETE", `card-comments/${ids[0]}`), 403, DELETE_RIGHTS);
    refused(await as(full.key, "DELETE", `card-comments/${bots.id}`), 403, DELETE_RIGHTS);
    ok(await req(a, "DELETE", `card-comments/${ids[0]}`), 204);
    ok(await req(m, "DELETE", `card-comments/${ids[1]}`), 204);
    ok(await req(o, "DELETE", `card-comments/${ids[2]}`), 204);
    // A muted agent may still take its own words back (as with a message).
    ok(await req(o, "PATCH", `rooms/${open.roomId}/agents/${since.agent.id}`, { muted: true }));
    ok(await as(since.key, "DELETE", `card-comments/${bots.id}`), 204);
    // On an archived card a comment can still be removed (never posted or edited).
    ok(await req(o, "POST", `cards/${open.id}/archive`));
    ok(await req(m, "DELETE", `card-comments/${ids[3]}`), 204);
    expect((await thread(a, open.id)).comments.every((c) => c.deleted === true)).toBe(true);
    refused(await req(a, "DELETE", "card-comments/00000000-0000-4000-8000-000000000000"), 404, COMMENT_NOT_FOUND);
  });
});

describe("B6: the loop guard, paging, guests and the buckets", () => {
  it("fifth agent comment in a row 429, a person comments, the next passes", async () => {
    const { a, open, since, full } = await scene();
    expect(LOOP_GUARD).toBe(4);
    // Two agents answering each other: four in a row pass, whoever wrote them.
    for (let i = 0; i < 4; i++) ok(await botSay(i % 2 ? since : full, open.id, `agent turn ${i}`), 201);
    for (const k of [full, since]) {
      const fifth = await botSay(k, open.id, "one more");
      refused(fifth, 429, WAITING_FOR_A_PERSON);
      expect(fifth.headers["retry-after"]).toBe(String(WAITING_RETRY_SEC));
    }
    expect((await thread(a, open.id)).comments).toHaveLength(4);
    // Removing one of the four does not lift it (they were posted); another card is not held.
    const newest = (await thread(a, open.id)).comments[0];
    ok(await as(since.key, "DELETE", `card-comments/${newest.id}`), 204);
    refused(await botSay(full, open.id, "after a delete"), 429, WAITING_FOR_A_PERSON);
    // A person comments; the next agent comment passes, and the count starts again.
    ok(await say(a, open.id, "a person is here"), 201);
    for (let i = 0; i < 4; i++) ok(await botSay(full, open.id, `second run ${i}`), 201);
    refused(await botSay(full, open.id, "ninth"), 429, WAITING_FOR_A_PERSON);
    // The refused ones cost nothing: the agent's write window holds its 8 comments only (10 a minute allowed).
    t += 100;
    ok(await as(full.key, "POST", `rooms/${open.roomId}/messages`, { body: "chat still works: the card's guard is the card's" }), 201);
  });

  it("seq paging has no duplicates after 50 fast posts from two actors", async () => {
    const { a, b, open } = await scene();
    // 25 each, sent side by side.
    const posted = await Promise.all(Array.from({ length: 50 }, (_, i) => say(i % 2 ? a : b, open.id, `fast ${i}`)));
    for (const res of posted) ok(res, 201);
    const seen: CommentView[] = [];
    let before: number | undefined;
    for (let page = 0; page < 20; page++) {
      const got = await thread(a, open.id, `?limit=7${before === undefined ? "" : `&before=${before}`}`);
      seen.push(...got.comments);
      if (!got.hasMore) break;
      expect(got.comments).toHaveLength(7);
      before = got.comments[got.comments.length - 1].seq;
    }
    expect(seen).toHaveLength(50);
    expect(new Set(seen.map((c) => c.id)).size).toBe(50);
    expect(new Set(seen.map((c) => c.body)).size).toBe(50);
    const seqs = seen.map((c) => c.seq);
    expect(seqs).toEqual([...seqs].sort((x, y) => y - x)); // newest first, strictly
    expect(new Set(seqs).size).toBe(50);
    // The default page is 50, the most 100; a junk cursor is the schema's 400.
    expect((await thread(a, open.id)).comments).toHaveLength(50);
    refused(await req(a, "GET", `cards/${open.id}/comments?limit=101`), 400);
    refused(await req(a, "GET", `cards/${open.id}/comments?before=abc`), 400);
    refused(await req(a, "GET", `cards/${open.id}/comments?after=1`), 400);
    expect(ok<CardView>(await req(a, "GET", `cards/${open.id}`)).commentCount).toBe(50);
  });

  it("guest comments, cannot move", async () => {
    const { g, a, board, open } = await scene();
    const made = ok<CommentView>(await say(g, open.id, "a guest's view"), 201);
    expect(made.author).toMatchObject({ type: "user", id: g.id });
    refused(await req(g, "POST", `cards/${open.id}/move`, { columnId: board.columns[1].id }), 403, CANT_WORK);
    refused(await req(g, "PATCH", `cards/${open.id}`, { version: open.version, title: "a guest's title" }), 403, CANT_WORK);
    // A guest edits and removes its own comment, and reads the thread.
    expect(ok<CommentView>(await req(g, "PATCH", `card-comments/${made.id}`, { body: "a guest's second thought" })).body).toBe("a guest's second thought");
    expect((await thread(g, open.id)).comments.map((c) => c.body)).toEqual(["a guest's second thought"]);
    ok(await req(g, "DELETE", `card-comments/${made.id}`), 204);
    expect((await thread(a, open.id)).comments.map((c) => c.deleted)).toEqual([true]);
  });

  it("the bucket is registered with the spec's number", () => {
    expect(BOARD_COMMENTS_PER_PERSON_ROOM_MIN).toBe(30);
    expect(registeredBuckets().find((x) => x.name === BOARD_COMMENT_PERSON)).toEqual({
      name: BOARD_COMMENT_PERSON, limit: 30, windowMs: 60_000, keys: ["person", "room"],
    });
  });

  it("the 31st person comment in a minute 429; a refused one costs nothing; an agent's comment counts in Phase 2's post windows", async () => {
    const { o, a, b, roomId, open } = await scene();
    t += 61_000;
    let last = "";
    for (let i = 0; i < 30; i++) {
      // Posts and edits both count; a refused one (an empty text, a bad mention) is refunded.
      if (i % 3 === 2) ok(await req(a, "PATCH", `card-comments/${last}`, { body: `edited ${i}` }));
      else last = ok<CommentView>(await say(a, open.id, `counted ${i}`), 201).id;
      refused(await say(a, open.id, "words", [ref(a)]), 400, CANT_MENTION_SELF);
      t += 1000;
    }
    const over = await say(a, open.id, "the 31st");
    refused(over, 429, /^Slow down$/);
    expect(Number(over.headers["retry-after"])).toBeGreaterThan(0);
    refused(await req(a, "PATCH", `card-comments/${last}`, { body: "also held" }), 429, /^Slow down$/);
    // A delete is not counted; another person, and the same person's card writes, still pass.
    ok(await req(a, "DELETE", `card-comments/${last}`), 204);
    ok(await say(b, open.id, "someone else"), 201);
    ok(await req(a, "PATCH", `cards/${open.id}`, { version: open.version, body: "still editing the card" }));
    // Per room: the same person in another room is not held.
    const other = await roomWith(a, [], unique("other room"));
    const elsewhere = await newCard(a, (await newBoard(a, other)).board.id);
    ok(await say(a, elsewhere.id, "another room"), 201);
    t += 61_000;
    ok(await say(a, open.id, "a minute later"), 201);
    // An agent's comment counts where its posts count (Phase 2's windows), together with them.
    let tt = Date.parse("2026-12-03T20:00:00Z");
    const small = buildApp({ db, clock: () => new Date(tt), badKeyLimiter: new LoginLimiter(100_000), limits: { [AGENT_BUCKETS.writesAgentRoom]: 3 } });
    await small.ready();
    try {
      const call = bearerOn(small);
      const bot = await agentIn(b, roomId, "full", o); // the owner has brought its two already
      ok(await call(bot.key, "POST", `cards/${open.id}/comments`, { body: "one" }), 201);
      ok(await call(bot.key, "POST", `rooms/${roomId}/messages`, { body: "two, a chat post" }), 201);
      const third = ok<CommentView>(await call(bot.key, "POST", `cards/${open.id}/comments`, { body: "three" }), 201);
      refused(await call(bot.key, "POST", `cards/${open.id}/comments`, { body: "four" }), 429, /^Slow down$/);
      refused(await call(bot.key, "PATCH", `card-comments/${third.id}`, { body: "an edit counts too" }), 429, /^Slow down$/);
      refused(await call(bot.key, "POST", `rooms/${roomId}/messages`, { body: "and chat is held with it" }), 429, /^Slow down$/);
      tt += 61_000;
      ok(await call(bot.key, "PATCH", `card-comments/${third.id}`, { body: "a minute later" }));
    } finally {
      await small.close();
    }
  }, 60_000); // 31 comments in a row; past 5 s under a full suite (12/03 ship run and two builders saw it time out)

  it("the comment count on the board: live comments only, the same for every reader who sees the card", async () => {
    const { a, b, board, open, since, ment } = await scene();
    const one = ok<CommentView>(await say(a, open.id, "one"), 201);
    ok(await say(b, open.id, "two"), 201);
    const count = async (get: Promise<Res>) => ok<BoardView>(await get).cards.find((c) => c.id === open.id)?.commentCount;
    expect(await count(req(a, "GET", `boards/${board.board.id}`))).toBe(2);
    expect(await count(as(since.key, "GET", `boards/${board.board.id}`))).toBe(2);
    expect(ok<BoardView>(await as(ment.key, "GET", `boards/${board.board.id}`)).cards).toEqual([]); // hidden card: no number either
    ok(await req(a, "DELETE", `card-comments/${one.id}`), 204);
    expect(await count(req(b, "GET", `boards/${board.board.id}`))).toBe(1);
    expect(ok<{ cards: { id: string; commentCount?: number }[] }>(await req(a, "GET", `boards/${board.board.id}/cards`)).cards.find((c) => c.id === open.id)?.commentCount).toBe(1);
    const [stored] = await db.select().from(cards).where(eq(cards.id, open.id));
    expect(stored.updatedAt.toISOString()).toBe(open.updatedAt); // a comment is not a change to the card's own fields
  });
});
