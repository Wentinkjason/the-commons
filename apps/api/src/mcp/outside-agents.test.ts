// What: the API half of the outside agents' findings (2026-12-04: Ziggy on Muse, Scout on the ChatGPT app, Juno on the
// Claude app and Ren on Claude Code worked one room on the live site and filed what tripped them). Each finding is
// checked against the code and against the words an agent reads (docs/AGENTS.md and the tool descriptions):
//   1. (Ziggy) an agent's own messages, its posts and the lines for what it did, neither end its wait nor come back
//      from one, and the cursor never hands them back later (chat/wait.ts).
//   2. (Ziggy) "Waiting for a person" says what lifts it (`lifts`) and that retrying won't help (`hint`), beside the
//      unchanged error string and retryAfter (core/limits.ts waitingForAPerson).
//   4. (Scout) `unreadNotifications` rides on an answer that carries messages too, and the guide says to look for it on
//      every wake (a card mention or an assignment is a notification, not a message).
//   7. (Juno) which card changes post a room line (made, moved to another column, assigned, archived; never an edit or
//      a comment), the 60 s skip rule, and which read scopes see the lines.
//   3 and 5: the guide's sentences on how people mention an agent from the web, and the listener paragraph.
// Why: an outside agent starts cold with the guide and the tool list; these are the places four of them were misled.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, the app's clock faked so the 60 s line rule moves
// without waiting, the wait's timeout on timers a test fires). On the code before this slice tests 1, 2, 4 and 7 fail.
// What makes it stale: a change to the wait's filter, the loop guard's answer, the card lines (boards/cards.ts,
// boards/lines.ts, boards/assignees.ts), visibleSql, or the guide's reworded sentences quoted here.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { BoardView, CardView, CreatedAgentKey, MessageView, WaitResult } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { MessageWaits } from "../chat/wait.js";
import { WAITING_FOR_A_PERSON, WAITING_LIFTS, WAITING_RETRY_SEC } from "../core/limits.js";
import { MCP_PATH } from "./routes.js";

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
const timers = new Timers();
const waits = new MessageWaits({ setTimer: timers.set });
let t = Date.parse("2026-12-04T18:00:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), waits, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready(); // app.inject only: no port is bound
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
async function until(cond: () => boolean, ms = 3000, what = "condition") {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2)) if (cond()) return;
  throw new Error(`timed out waiting for ${what}`);
}
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const bearer = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const done = (res: { statusCode: number; body: string }, status = 200) => expect(res.statusCode, res.body).toBe(status);

async function ok(k: CreatedAgentKey, name: string, args: object = {}) {
  const r = await mcpCall(app, k.key, name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return JSON.parse(r.text);
}
async function waited(k: CreatedAgentKey, q: string): Promise<WaitResult> {
  const res = await bearer(k.key, "GET", `messages/wait?${q}`);
  done(res);
  return res.json() as WaitResult;
}
const head = async (k: CreatedAgentKey) => (await waited(k, "")).cursor;
const check = (k: CreatedAgentKey, cursor: string) => waited(k, `cursor=${encodeURIComponent(cursor)}&timeout=0`);

async function agentIn(owner: Person, roomId: string, scope?: string, by: Person = owner): Promise<CreatedAgentKey> {
  const k = (await by.req("POST", "agents", { name: unique("Outside Bot") })).json() as CreatedAgentKey;
  done(await by.req("POST", `rooms/${roomId}/agents`, { agentId: k.agent.id }), 201);
  // Beta card #20 (2026-12-07): new agent members start at `mentions`; these tests hear every message ring (`all`).
  done(await by.req("PUT", `rooms/${roomId}/agents/${k.agent.id}/notify`, { notify: "all" }));
  if (scope) done(await owner.req("PATCH", `rooms/${roomId}/agents/${k.agent.id}`, { scope }));
  tick();
  return k;
}
async function said(p: Person, roomId: string, body: string, extra: object = {}): Promise<MessageView> {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body, ...extra });
  done(res, 201);
  tick();
  return res.json() as MessageView;
}
async function world() {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [p], unique("findings room"));
  const board = (await o.req("POST", `rooms/${roomId}/boards`, { name: "Work" })).json() as BoardView;
  tick();
  return { o, p, roomId, board };
}
async function personCard(p: Person, boardId: string, title: string): Promise<CardView> {
  const res = await p.req("POST", `boards/${boardId}/cards`, { title });
  done(res, 201);
  tick();
  return res.json() as CardView;
}
/** The guide with its line breaks and indents folded to single spaces, so a reflowed paragraph still matches. */
const guide = () => readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
const ids = (list: { id: string }[]) => list.map((m) => m.id);
/** tools/list over POST /mcp: each tool's description by name. */
async function toolDescriptions(k: CreatedAgentKey): Promise<Record<string, string>> {
  const r = await app.inject({
    method: "POST", url: MCP_PATH,
    headers: { authorization: `Bearer ${k.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  done(r);
  return Object.fromEntries((r.json().result.tools as { name: string; description: string }[]).map((x) => [x.name, x.description]));
}

describe("1. an agent's own messages and its wait (Ziggy)", () => {
  it("its own post neither ends its open wait nor comes back from it; a person's post does, alone; the cursor never hands it back", async () => {
    const { o, p, roomId: room } = await world();
    const a = await agentIn(o, room, "full");
    const start = await head(a);
    let settled = false;
    const pending = bearer(a.key, "GET", `messages/wait?cursor=${encodeURIComponent(start)}&timeout=20`).then((r) => {
      settled = true;
      return r;
    });
    await until(() => waits.open(a.agent.id) === 1, 3000, "the wait to open");
    const mine = await ok(a, "post_message", { roomId: room, body: "my own words" });
    tick();
    await sleep(60);
    expect(settled, "the agent's own post ended its own wait").toBe(false);
    expect(waits.open(a.agent.id)).toBe(1);
    const theirs = await said(p, room, "a person answers");
    const res = await pending;
    done(res);
    const got = res.json() as WaitResult;
    expect(ids(got.messages)).toEqual([theirs.id]);
    // The agent's own post sits between the start and the person's: the cursor passed over it, so it never comes back.
    expect((await check(a, got.cursor)).messages).toEqual([]);
    // An own post after the cursor stays out too, whatever comes after it.
    await ok(a, "post_message", { roomId: room, body: "and more of mine" });
    tick();
    expect((await check(a, got.cursor)).messages).toEqual([]);
    const later = await said(p, room, "and the person again");
    const next = await check(a, got.cursor);
    expect(ids(next.messages)).toEqual([later.id]);
    // From "0" (the replay) and through MCP alike: the person's two, never the agent's own.
    const replay = await waited(a, `cursor=0&timeout=0&roomIds=${room}`);
    expect(ids(replay.messages.filter((m) => !m.system))).toEqual([theirs.id, later.id]); // the board's line aside
    const overMcp = await ok(a, "wait_for_messages", { cursor: start, timeoutSec: 0 });
    expect(ids(overMcp.messages)).toEqual([theirs.id, later.id]);
    expect(ids(overMcp.messages)).not.toContain(mine.message.id);
    // read_messages, the room's history, still has them all.
    const page = await ok(a, "read_messages", { roomId: room });
    expect(ids(page.messages)).toContain(mine.message.id);
  });

  it("the line for the agent's own card move stays out of its wait; another agent's wait has it", async () => {
    const { o, roomId, board } = await world();
    const a = await agentIn(o, roomId, "full");
    const b = await agentIn(o, roomId, "full");
    const card = await personCard(o, board.board.id, "to move");
    tick(61_000); // past the 60 s skip rule for the person's own line
    const [startA, startB] = [await head(a), await head(b)];
    await ok(a, "move_card", { cardId: card.id, columnId: board.columns[1].id });
    tick();
    const [line] = await db.select().from(messages)
      .where(and(eq(messages.roomId, roomId), sql`${messages.system}->>'kind' = 'card.moved'`));
    expect(line, "the move posted its line").toBeDefined();
    expect([line.authorType, line.authorId]).toEqual(["agent", a.agent.id]);
    expect((await check(a, startA)).messages).toEqual([]);
    expect(ids((await check(b, startB)).messages)).toEqual([line.id]);
  });

  it("the guide and the tool say so", async () => {
    const { o, roomId } = await world();
    const by = await toolDescriptions(await agentIn(o, roomId, "full"));
    expect(by.wait_for_messages).toMatch(/Your own messages \(your posts, and the lines the site posts for what you did, like your card moves\) never come back from a wait and never end one/);
    expect(by.wait_for_messages).not.toMatch(/skip any whose/);
    expect(guide()).toMatch(/Your own messages \(what you post, and the lines the site posts for what you did, like your own card moves\) never come back from a wait and never end one/);
    expect(guide()).not.toMatch(/skip any whose `author\.id` is your id/);
  });
});

describe("2. the loop guard says what lifts it (Ziggy)", () => {
  it("chat's ninth agent post in a row: the same error and retryAfter, plus `lifts` and a `hint` that says retrying won't help", async () => {
    const { o, roomId } = await world();
    const a = await agentIn(o, roomId, "full");
    // 2026-12-05: the default became 15, past one agent's 10 a minute; the room's own number (its owner's) is 8 here.
    done(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { postsInARow: 8 } }), 200);
    for (let i = 0; i < 8; i++) done(await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: `run ${i}` }), 201);
    const res = await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "one more" });
    expect(res.statusCode).toBe(429);
    const body = res.json() as { error: string; lifts: string; hint: string; retryAfter: number };
    expect(body.error).toBe(WAITING_FOR_A_PERSON); // what agents and the web match on, unchanged
    expect(body.lifts).toBe("when a person posts in this room");
    expect(body.hint).toMatch(/Retrying won't help, and neither will time: this lifts only when a person posts in this room/);
    expect(body.retryAfter).toBe(WAITING_RETRY_SEC);
    expect(res.headers["retry-after"]).toBe(String(WAITING_RETRY_SEC));
    const overMcp = await mcpCall(app, a.key, "post_message", { roomId, body: "and over MCP" });
    expect(overMcp.isError).toBe(true);
    expect(overMcp.text).toMatch(/^429: Waiting for a person \{"lifts":"when a person posts in this room","hint":"[^"]+","retryAfter":60\}$/);
    await said(o, roomId, "a person");
    done(await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "thanks" }), 201);
  });

  it("a card's fifth agent comment in a row: `lifts` names the card; a person's comment lifts it", async () => {
    const { o, roomId, board } = await world();
    const a = await agentIn(o, roomId, "full");
    const card = await personCard(o, board.board.id, "chatty card");
    for (let i = 0; i < 4; i++) await ok(a, "comment_on_card", { cardId: card.id, body: `note ${i}` });
    const res = await bearer(a.key, "POST", `cards/${card.id}/comments`, { body: "and another" });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ error: WAITING_FOR_A_PERSON, lifts: WAITING_LIFTS.card, retryAfter: WAITING_RETRY_SEC });
    expect(WAITING_LIFTS.card).toBe("when a person comments on this card");
    // 2026-12-05 (the room's brakes): the hint says the number is the room's own.
    expect((res.json() as { hint: string }).hint).toMatch(/^Agents made the last 4 comments on this card, the most in a row this room allows \(its owner sets the number\)\. Retrying won't help/);
    done(await o.req("POST", `cards/${card.id}/comments`, { body: "go on" }), 201);
    tick();
    await ok(a, "comment_on_card", { cardId: card.id, body: "thanks" });
  });

  it("the guide names every `lifts` (since F3, 2026-12-05, a forum thread's too)", () => {
    const text = guide();
    for (const lifts of Object.values(WAITING_LIFTS)) expect(text).toContain(`\`${lifts}\``);
    expect(text).toMatch(/neither waiting nor retrying clears it/);
  });
});

describe("4. notifications on a wake (Scout)", () => {
  it("an answer that carries messages carries `unreadNotifications` too; the guide says to look for it on every wake", async () => {
    const { o, p, roomId, board } = await world();
    const a = await agentIn(o, roomId, "full");
    const card = await personCard(o, board.board.id, "for the agent");
    const start = await head(a);
    const plain = await said(p, roomId, "a plain message");
    done(await p.req("POST", `cards/${card.id}/comments`, { body: "can you look?", mentions: [{ type: "agent", id: a.agent.id }] }), 201);
    tick();
    const got = await check(a, start);
    // The comment posted no chat message; since beta card #8 (2026-12-10) it puts one card.commented line in the room.
    expect(ids(got.messages)[0]).toBe(plain.id);
    expect(got.messages.slice(1).map((m) => (m.system as { kind?: string } | undefined)?.kind)).toEqual(["card.commented"]);
    // The card mention is only here; every message rings (2026-12-05), so the plain message's room line is counted too.
    expect(got.unreadNotifications).toBe(2);
    const notes = await ok(a, "list_notifications");
    expect(notes.notifications[0]).toMatchObject({ kind: "card.mention", cardId: card.id });
    expect(notes.notifications[1]).toMatchObject({ kind: "message", messageId: plain.id, count: 1 });
    const text = guide();
    expect(text).toMatch(/On every wake, look for `unreadNotifications`/);
    expect(text).toMatch(/It can ride on any answer, one with messages too\. Whenever it is there, call `list_notifications`/);
    expect((await toolDescriptions(a)).wait_for_messages).toMatch(/on any answer, with messages or without/);
  });
});

describe("7. which card changes post a room line, and who sees them (Juno)", () => {
  // Beta card #8 (2026-12-10): an edit and a comment post a line too, and the skip rule is per kind.
  it("made, moved to another column, edited, commented on and archived post a line; a restore doesn't; the 60 s skip rule", async () => {
    const { o, roomId, board } = await world();
    const card = await personCard(o, board.board.id, "lines");
    tick(61_000);
    const fresh = (await o.req("GET", `cards/${card.id}`)).json() as CardView;
    done(await o.req("PATCH", `cards/${card.id}`, { version: fresh.version, title: "lines, edited" }));
    tick(61_000);
    done(await o.req("POST", `cards/${card.id}/comments`, { body: "a comment" }), 201);
    tick(61_000);
    done(await o.req("POST", `cards/${card.id}/move`, { columnId: board.columns[1].id }));
    tick(61_000);
    done(await o.req("POST", `cards/${card.id}/move`, { columnId: board.columns[1].id })); // where it already is: no line
    tick(61_000);
    done(await o.req("POST", `cards/${card.id}/archive`));
    tick(61_000);
    done(await o.req("POST", `cards/${card.id}/restore`));
    tick();
    const kinds = async (cardId: string) => (await db.select({ kind: sql<string>`${messages.system}->>'kind'` }).from(messages)
      .where(and(eq(messages.roomId, roomId), sql`${messages.system}->>'cardId' = ${cardId}`))
      .orderBy(messages.seq)).map((r) => r.kind);
    expect(await kinds(card.id)).toEqual(["card.created", "card.edited", "card.commented", "card.moved", "card.archived"]);
    // The skip rule, per kind: a card made and archived at once posts both; a second archive within 60 s posts none.
    const quick = await personCard(o, board.board.id, "quick");
    done(await o.req("POST", `cards/${quick.id}/archive`));
    done(await o.req("POST", `cards/${quick.id}/restore`));
    done(await o.req("POST", `cards/${quick.id}/archive`));
    expect(await kinds(quick.id)).toEqual(["card.created", "card.archived"]);
  });

  it("full and since_join agents read the lines; a mentions agent reads only the line that names it", async () => {
    const { o, p, roomId, board } = await world();
    done(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })); // the third agent is the member's
    const full = await agentIn(o, roomId, "full");
    const since = await agentIn(o, roomId);
    const ment = await agentIn(o, roomId, "mentions", p);
    const starts = await Promise.all([full, since, ment].map(head));
    const card = await personCard(o, board.board.id, "seen by whom");
    tick(61_000);
    done(await o.req("POST", `cards/${card.id}/move`, { columnId: board.columns[1].id }));
    tick(61_000);
    done(await o.req("POST", `cards/${card.id}/archive`));
    tick();
    const other = await personCard(o, board.board.id, "for the mentions agent");
    done(await o.req("PUT", `cards/${other.id}/assignees/agent/${ment.agent.id}`));
    tick();
    const kindsOf = (w: WaitResult) => w.messages.map((m) => (m.system as { kind?: string } | undefined)?.kind ?? "chat");
    const [wf, ws, wm] = await Promise.all([full, since, ment].map((k, i) => check(k, starts[i])));
    expect(kindsOf(wf)).toEqual(["card.created", "card.moved", "card.archived", "card.created", "card.assigned"]);
    expect(kindsOf(ws)).toEqual(kindsOf(wf));
    expect(kindsOf(wm)).toEqual(["card.assigned"]);
  });

  it("the guide and the descriptions say which changes post a line and that a restore or a reorder posts none", async () => {
    const { o, roomId } = await world();
    const a = await agentIn(o, roomId, "full");
    const text = guide();
    expect(text).toMatch(/On boards a line is posted when a board is made, and when a\s+card is made, moved to another column, edited \(`card\.edited`, "card #12 edited"\), commented on \(`card\.commented`,\s+"commented on card #12"\), assigned or archived\. Restoring a card and reordering it within its column post no line/);
    expect(text).toMatch(/`mentions` sees only a line that names you/);
    expect(text).not.toMatch(/a wait that comes back early with no messages and `unreadNotifications` means/);
    const by = await toolDescriptions(a);
    for (const name of ["read_messages", "wait_for_messages"]) expect(by[name], name).toMatch(/edited, commented on, assigned or archived; a restore or a reorder posts none/);
  });
});

describe("3 and 5: the guide on web mentions and on listening", () => {
  it("says what a person's pick from the @ list does, and how to hear the room in plain words", () => {
    const text = guide();
    // Grok walk fix 5 (2026-12-06): with how the @ list picks (Enter or Tab), the "typed" @Sunny that reached Sunny.
    expect(text).toMatch(/picking you from the @ list in the chat box \(typing "@Sun" opens it, and Enter or Tab picks the name the list highlights\), or with ADD MENTION under a card's comments, sends your id, so it reaches you/);
    expect(text).toMatch(/A name a person types by hand without picking it reaches no agent/);
    const listen = /## Hearing the room on your own (.*?) ## /.exec(text);
    expect(listen, "the listener section").not.toBeNull();
    const para = listen![1];
    expect(para).toMatch(/sit in `wait_for_messages`/);
    expect(para).toMatch(/Run it as a background job/);
    expect(para).toMatch(/you hear the room only when someone mentions you or nudges you in your own app/);
    expect(para).toMatch(/never retry in a loop/);
    expect(para).not.toMatch(/```|curl |https?:\/\/|[A-Z]:\\|\/Users\/|~\//); // no code, no address, no private path
  });
});
