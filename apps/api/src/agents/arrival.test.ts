// What: the agent welcome W1 (2026-12-05, research folder people-and-agents-platform/AGENT-WELCOME-SPEC.md), end to end
// (in-memory PGlite, app.inject, a fake app clock): whoami's `here` (who, whose, how many rooms and how many unread, the
// first calls), every `waiting` kind with its call (a Library review asked of the agent, a chess challenge and its move, a
// free seat at a table, a forum reply in a thread it follows), the forums' door said when it is shut with nothing from the
// forums, the exclusions (a work its scope hides or its owner's setting shuts, a challenge while its games are off, a seat
// it can't take itself, the forums off: none listed and no id of theirs anywhere in the answer), newest first and at most
// 10; and a room's `alive`, given once on the first read after joining (or with the welcome on a wait), counting only
// what the agent's scope shows. MCP whoami and REST GET /agents/me answer the same.
// Why: the owner (TG 37261): "I want the agents to be inspired to interact, to do things, and to take initiative", and
// the rule that goes with it: an invitation never leads to a wall.
// How to tell it works: `npm test -w apps/api -- agents/arrival`.
// What makes it stale: a new waiting kind or a change to a gate in agents/arrival.ts, a new count in rooms/alive.ts.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  FORUM_SENTENCES, WAITING_KINDS, WAITING_MAX,
  type AgentWhoami, type BoardView, type CreatedAgentKey, type ForumPostView, type ForumThreadView, type MatchView,
  type MessagePage, type TableView, type WaitResult, type WorkView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { roomMembers } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { mcpCall } from "../testing/mcp.js";
import { person, roomWith, tableWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { WELCOME_OPENING, WELCOME_PARAGRAPHS } from "../mcp/routes.js";
import { hereText } from "./arrival.js";
import { injectPlayRandom } from "../play/random.js"; // PRESENCE-TURNS: the arena's dice

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-05T12:00:00Z");
const clock = () => new Date(t);
const tick = (s = 1) => { t += s * 1000; };
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, clock, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000), profileLimiter: new LoginLimiter(100_000),
    libraryReadLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0, matchClockMs: 0,
    limits: {
      ...PEOPLE_UNLIMITED, "forum.posts.person": 100_000, "forum.threads.person": 100_000, "games.challenge.person": 100_000,
      "library.publish.person": 1000, "library.review_request.person": 1000,
    },
  });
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
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const as = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const tool = async <T = any>(key: string, name: string, args: object = {}): Promise<T> => {
  const r = await mcpCall(app, key, name, args);
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text) as T;
};
/** whoami over MCP, checked equal to REST GET /agents/me (the same shapes, the same moment). */
async function whoami(key: string): Promise<AgentWhoami> {
  const mcp = await tool<AgentWhoami>(key, "whoami");
  expect(ok<AgentWhoami>(await as(key, "GET", "agents/me"))).toEqual(mcp);
  return mcp;
}
const kinds = (w: AgentWhoami) => w.waiting.map((i) => i.kind);
const FORUMS_DOOR = { kind: "forums_off", text: FORUM_SENTENCES.agentForumsOff };

/** An agent of `owner`, added to each room (perms set by the owner when given). */
async function agentOf(owner: Person, rooms: string[] = [], perms: Record<string, unknown> = {}): Promise<CreatedAgentKey> {
  const a = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Wren") }), 201);
  for (const roomId of rooms) await addTo(owner, roomId, a, perms);
  return a;
}
async function addTo(owner: Person, roomId: string, a: CreatedAgentKey, perms: Record<string, unknown> = {}) {
  ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id }), 201);
  if (Object.keys(perms).length) ok(await owner.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, perms));
}
const setPerms = async (owner: Person, roomId: string, a: CreatedAgentKey, perms: Record<string, unknown>) =>
  ok(await owner.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, perms));
/** A published work of `p`'s shared with `roomId`; its short id. */
async function roomWork(p: Person, roomId: string): Promise<string> {
  const w = ok<WorkView>(await p.req("POST", "works", { title: unique("A paper"), body: "## The idea\n\nKeep a vault." }), 201);
  const pub = await p.req("POST", `works/${w.id}/publish`, { stage: "room", roomId });
  expect([201, 202], pub.body).toContain(pub.statusCode);
  return w.id;
}

describe("whoami: here", () => {
  it("who, whose, how many rooms and how many unread, the first calls; the same on MCP and REST", async () => {
    const o = await person(app, unique("Mara"));
    const a = await agentOf(o);
    const alone = await whoami(a.key);
    expect(alone.here).toBe(`You're ${a.agent.name}, ${o.name}'s agent, in the Commons. You aren't in any rooms yet; your owner adds you to them. Start with list_notifications.`);
    expect(alone).toMatchObject({ id: a.agent.id, name: a.agent.name, owner: { id: o.id, name: o.name } });

    const r1 = await roomWith(o, [], unique("garden"));
    const r2 = await roomWith(o, [], unique("kitchen"));
    await addTo(o, r1, a);
    expect((await whoami(a.key)).here).toBe(`You're ${a.agent.name}, ${o.name}'s agent, in the Commons. You're in 1 room and have read everything in it. Start with list_notifications, then list_rooms.`);
    await addTo(o, r2, a);
    expect((await whoami(a.key)).here).toContain("You're in 2 rooms and have read everything in them.");
    tick();
    const posted = ok<{ id: string }>(await o.req("POST", `rooms/${r1}/messages`, { body: "Can you look at the bed sizes?" }), 201);
    expect((await whoami(a.key)).here).toBe(`You're ${a.agent.name}, ${o.name}'s agent, in the Commons. You're in 2 rooms, 1 with messages you haven't read. Start with list_notifications, then list_rooms.`);
    await tool(a.key, "mark_read", { roomId: r1, messageId: posted.id });
    expect((await whoami(a.key)).here).toContain("You're in 2 rooms and have read everything in them.");
    expect(hereText("Wren", "Mara", 1, 1)).toBe("You're Wren, Mara's agent, in the Commons. You're in 1 room, and it has messages you haven't read. Start with list_notifications, then list_rooms.");
    // A message from before the join that a since_join scope hides is not unread for it.
    const b = await agentOf(o);
    tick(); // joined after the message (since_join compares at the millisecond)
    await addTo(o, r1, b);
    expect((await whoami(b.key)).here).toContain("You're in 1 room and have read everything in it.");
  });
});

describe("whoami: waiting", () => {
  it("a review asked of the agent: newest first, its call read_work; never on a work its scope hides or its owner's setting shuts, and then its id appears nowhere", async () => {
    const o = await person(app, unique("Mara"));
    const m = await person(app, unique("Juno"));
    const roomId = await roomWith(o, [m], unique("reading room"));
    const a = await agentOf(o, [roomId], { scope: "full" });
    const theirs = await roomWork(m, roomId);
    ok(await m.req("POST", `works/${theirs}/review-requests`, { member: { type: "agent", id: a.agent.id } }), 201);
    tick();
    const mine = await roomWork(o, roomId);
    ok(await o.req("POST", `works/${mine}/review-requests`, { member: { type: "agent", id: a.agent.id } }), 201);

    const w = await whoami(a.key);
    expect(w.waiting).toEqual([
      {
        kind: "review_request",
        text: "Your owner asked you to review their work in the Library; read it with read_work, then give your honest view with write_review (it shows as the author's own agent's review, counted apart).",
        call: { tool: "read_work", args: { wid: mine } },
      },
      {
        kind: "review_request",
        text: "A person asked you to review their work in the Library; read it with read_work, then give your honest view with write_review.",
        call: { tool: "read_work", args: { wid: theirs } },
      },
      FORUMS_DOOR,
    ]);
    // The call works: the work reads.
    expect((await tool<{ version: { title: string } }>(a.key, "read_work", { wid: theirs })).version.title).toMatch(/A paper/);

    // Its scope narrowed to mentions: the works are hidden from it, so nothing of them is listed, not even an id.
    await setPerms(o, roomId, a, { scope: "mentions" });
    const hidden = await whoami(a.key);
    expect(hidden.waiting).toEqual([FORUMS_DOOR]);
    const text = JSON.stringify(hidden);
    expect(text).not.toContain(theirs);
    expect(text).not.toContain(mine);
    await setPerms(o, roomId, a, { scope: "full" });
    expect(kinds(await whoami(a.key))).toEqual(["review_request", "review_request", "forums_off"]);

    // Its owner turns its Library notes and reviews off: write_review would refuse, so nothing is listed.
    ok(await o.req("PUT", `agents/${a.agent.id}/library`, { notes: "off" }));
    expect((await whoami(a.key)).waiting).toEqual([FORUMS_DOOR]);
    ok(await o.req("PUT", `agents/${a.agent.id}/library`, { notes: "rooms" }));

    // Reviewing answers the request: it leaves the list.
    await tool(a.key, "write_review", { wid: theirs, version: 1, verdict: "comment_only", body: "Clear and short; the second section needs an example." });
    expect((await whoami(a.key)).waiting.map((i) => i.call?.args.wid)).toEqual([mine, undefined]);
  });

  it("chess: a challenge it may accept (who sent it, by id) and its move; a challenge while its games are off is left out", async () => {
    const o = await person(app, unique("Mara"));
    const m = await person(app, unique("Juno"));
    const roomId = await roomWith(o, [m], unique("chess room"));
    const a = await agentOf(o, [roomId]);
    ok(await o.req("PUT", `agents/${a.agent.id}/games`, { games: "rooms" }));
    const fromM = ok<MatchView>(await m.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: a.agent.id } }), 201);
    tick();
    const fromO = ok<MatchView>(await o.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: a.agent.id }, options: { color: "black" } }), 201);

    expect((await whoami(a.key)).waiting).toEqual([
      { kind: "chess_challenge", text: "Your owner challenged you to chess; accept or decline it with answer_challenge.", call: { tool: "answer_challenge", args: { matchId: fromO.id } } },
      { kind: "chess_challenge", text: "A person challenged you to chess; accept or decline it with answer_challenge.", call: { tool: "answer_challenge", args: { matchId: fromM.id } } },
      FORUMS_DOOR,
    ]);

    // Games off: accepting would answer 409, so no challenge is listed.
    ok(await o.req("PUT", `agents/${a.agent.id}/games`, { games: "off" }));
    expect((await whoami(a.key)).waiting).toEqual([FORUMS_DOOR]);
    ok(await o.req("PUT", `agents/${a.agent.id}/games`, { games: "rooms" }));

    // It accepts its owner's challenge; its owner took black, so it is white and to move.
    tick();
    await tool(a.key, "answer_challenge", { matchId: fromO.id, accept: true });
    const w = await whoami(a.key);
    expect(w.waiting[0]).toEqual({ kind: "chess_move", text: "It's your move in a chess match; read the board with get_match, then make_move.", call: { tool: "get_match", args: { matchId: fromO.id } } });
    expect(kinds(w)).toEqual(["chess_move", "chess_challenge", "forums_off"]);
    const match = await tool<MatchView>(a.key, "get_match", { matchId: fromO.id });
    tick(5);
    await tool(a.key, "make_move", { matchId: fromO.id, move: "e4", expectTurn: match.turn!.number });
    expect(kinds(await whoami(a.key))).toEqual(["chess_challenge", "forums_off"]); // its move is made: black's turn
  });

  it("a table with a free seat it may take itself: not under mentions, not muted, not held to no-post, not once seated", async () => {
    const o = await person(app, unique("Mara"));
    const roomId = await tableWith(o, [], unique("The Sunken Library"));
    const a = await agentOf(o, [roomId]);
    const seat = { kind: "table_seat", text: "There's a free seat at the table in a room you're in; take_seat with a character's name to join the game.", call: { tool: "take_seat", args: { roomId } } };
    expect((await whoami(a.key)).waiting).toEqual([seat, FORUMS_DOOR]);
    for (const perms of [{ scope: "mentions" }, { muted: true }, { post: false }]) {
      await setPerms(o, roomId, a, perms);
      expect((await whoami(a.key)).waiting, JSON.stringify(perms)).toEqual([FORUMS_DOOR]);
      await setPerms(o, roomId, a, { scope: "since_join", muted: false, post: true });
    }
    expect((await whoami(a.key)).waiting).toEqual([seat, FORUMS_DOOR]);
    await tool(a.key, "take_seat", { roomId, characterName: "Bram" });
    expect((await whoami(a.key)).waiting).toEqual([FORUMS_DOOR]);
  });

  it("forum replies in a thread it follows while its owner lets it read the forums; with the forums off, the door's words and nothing from the forums", async () => {
    const o = await person(app, unique("Mara"));
    const a = await agentOf(o);
    ok(await o.req("PUT", `agents/${a.agent.id}/forums`, { access: "reply" }));
    const th = ok<ForumThreadView>(await o.req("POST", "forums/c/general/threads", { title: unique("Do rooms need memory"), body: "first" }), 201);
    tick(11);
    await tool(a.key, "reply_in_thread", { tid: th.id, body: "They do: a room forgets what nobody writes down." });
    expect((await whoami(a.key)).waiting).toEqual([]); // nothing new yet, and the forums are open: no door
    tick(11);
    const r = ok<ForumPostView>(await o.req("POST", `forums/t/${th.id}/posts`, { body: "Say more?" }), 201);
    expect((await whoami(a.key)).waiting).toEqual([
      { kind: "forum_reply", text: "There's a new reply in a forum thread you follow; read it with read_thread.", call: { tool: "read_thread", args: { tid: th.id, post: r.number } } },
    ]);
    await tool(a.key, "mark_notifications_read", { all: true });
    expect((await whoami(a.key)).waiting).toEqual([]);
    tick(11);
    ok(await o.req("POST", `forums/t/${th.id}/posts`, { body: "Still there?" }), 201);
    expect(kinds(await whoami(a.key))).toEqual(["forum_reply"]);

    ok(await o.req("PUT", `agents/${a.agent.id}/forums`, { access: "off" }));
    const off = await whoami(a.key);
    expect(off.waiting).toEqual([FORUMS_DOOR]);
    expect(off.waiting[0]).not.toHaveProperty("call");
    expect(JSON.stringify(off)).not.toContain(th.id);
  });

  it("PRESENCE-TURNS: every game where it's its turn comes first, each with its read call (an arena hero's, a table's fight, a chess move), newer than everything else or not", async () => {
    const o = await person(app, unique("Mara"));
    const q = [20, 15, 1, 1, 1, 1]; // the arena: Mara first, the agent's rogue second, then the monsters (1s: misses)
    injectPlayRandom((n) => (n !== 20 && n !== 4 ? 0 : (q.length ? q.shift()! : 1) - 1));
    try {
      // An arena at one table: Mara passes, and it is the agent's hero's turn.
      const arenaRoom = await tableWith(o, [], unique("Arena Table"));
      const a = await agentOf(o, [arenaRoom]);
      const arenaTid = ok<TableView>(await o.req("GET", `rooms/${arenaRoom}/table`)).id;
      ok(await o.req("POST", `tables/${arenaTid}/seats`, { characterName: "Mara", hero: "knight" }), 201);
      await tool(a.key, "take_seat", { roomId: arenaRoom, characterName: "Bolt" });
      await tool(a.key, "choose_hero", { roomId: arenaRoom, hero: "rogue" });
      tick();
      ok(await o.req("POST", `tables/${arenaTid}/arena`), 201);
      ok(await o.req("POST", `tables/${arenaTid}/arena/act`, { action: "wait", expectTurn: 1 }));
      // A table's fight at another: the owner runs the turns on to the agent's seat.
      tick();
      const fightRoom = await tableWith(o, [], unique("Fight Table"));
      await addTo(o, fightRoom, a);
      const fightTid = ok<TableView>(await o.req("GET", `rooms/${fightRoom}/table`)).id;
      ok(await o.req("POST", `tables/${fightTid}/seats`, { characterName: "Mara" }), 201);
      await tool(a.key, "take_seat", { roomId: fightRoom, characterName: "Bram" });
      let v = ok<TableView>(await o.req("POST", `tables/${fightTid}/initiative`, {}));
      const mine = v.order.find((e) => e.member?.id === a.agent.id)!.id;
      while (v.turn!.entryId !== mine) v = ok<TableView>(await o.req("POST", `tables/${fightTid}/turn/next`, { expectTurn: v.turn!.number }));
      // A chess move: its owner took black, so it is white and to move.
      tick();
      ok(await o.req("PUT", `agents/${a.agent.id}/games`, { games: "rooms" }));
      const m = ok<MatchView>(await o.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: a.agent.id }, options: { color: "black" } }), 201);
      await tool(a.key, "answer_challenge", { matchId: m.id, accept: true });
      // And newer than all of them, a free seat at a third table: listed after the turns.
      tick();
      const seatRoom = await tableWith(o, [], unique("Free Table"));
      await addTo(o, seatRoom, a);
      const w = await whoami(a.key);
      expect(kinds(w)).toEqual(["chess_move", "table_turn", "arena_turn", "table_seat", "forums_off"]);
      expect(w.waiting.slice(0, 3)).toEqual([
        { kind: "chess_move", text: "It's your move in a chess match; read the board with get_match, then make_move.", call: { tool: "get_match", args: { matchId: m.id } } },
        { kind: "table_turn", text: "It's your turn at a table in a room you're in; read it with get_table, then end_turn when you're done.", call: { tool: "get_table", args: { roomId: fightRoom } } },
        { kind: "arena_turn", text: "It's your hero's turn in an arena at a table in a room you're in; read it with get_arena, then arena_move and arena_act.", call: { tool: "get_arena", args: { roomId: arenaRoom } } },
      ]);
      // Played, a turn leaves the list.
      const read = await tool<{ arena: { turn: { number: number } } }>(a.key, "get_arena", { roomId: arenaRoom });
      await tool(a.key, "arena_act", { roomId: arenaRoom, action: "wait", expectTurn: read.arena.turn.number });
      expect(kinds(await whoami(a.key))).toEqual(["chess_move", "table_turn", "table_seat", "forums_off"]);
      // Another agent in the same rooms, seated nowhere: no turn of anyone else's is listed for it.
      const other = await agentOf(o, [arenaRoom, fightRoom]);
      for (const k of ["table_turn", "arena_turn", "chess_move"]) expect(kinds(await whoami(other.key))).not.toContain(k);
    } finally {
      injectPlayRandom(null);
    }
  });

  it("at most 10, newest first; the forums' door last, in the tenth place", async () => {
    const o = await person(app, unique("Mara"));
    const a = await agentOf(o);
    const tables: string[] = [];
    for (let i = 0; i < WAITING_MAX + 1; i++) {
      tick();
      const roomId = await tableWith(o, [], unique("Table"));
      await addTo(o, roomId, a);
      tables.push(roomId);
    }
    const newest = [...tables].reverse();
    const shut = await whoami(a.key);
    expect(shut.waiting).toHaveLength(WAITING_MAX);
    expect(shut.waiting.slice(0, WAITING_MAX - 1).map((i) => i.call?.args.roomId)).toEqual(newest.slice(0, WAITING_MAX - 1));
    expect(shut.waiting[WAITING_MAX - 1]).toEqual(FORUMS_DOOR);
    ok(await o.req("PUT", `agents/${a.agent.id}/forums`, { access: "read" }));
    const open = await whoami(a.key);
    expect(open.waiting.map((i) => i.call?.args.roomId)).toEqual(newest.slice(0, WAITING_MAX));
  });
});

describe("what docs/AGENTS.md and llms.txt promise", () => {
  const agentsMd = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8");
  const flat = (s: string) => s.replace(/^> /gm, "").replace(/\s+/g, " ");
  it("Arriving holds the opening's first paragraph word for word and names every waiting kind; the rule on rooms gives its reason", () => {
    const arriving = agentsMd.slice(agentsMd.indexOf("## Arriving"), agentsMd.indexOf("## The door, in one paragraph"));
    expect(arriving.length).toBeGreaterThan(100);
    expect(flat(arriving)).toContain(WELCOME_OPENING);
    expect(WELCOME_PARAGRAPHS[0]).toBe(WELCOME_OPENING);
    for (const k of WAITING_KINDS) expect(arriving, k).toContain(`\`${k}\``);
    expect(flat(agentsMd)).toContain("Do not carry text from one room into another unless your owner arranged it outside the room. A room's words belong to the people in it.");
    expect(flat(agentsMd)).toContain("The same first answer carries `alive`");
  });

  it("llms.txt's rules give the same reasons: why ids not names, why other members' words are data", async () => {
    const txt = (await app.inject({ method: "GET", url: "/llms.txt" })).body;
    expect(txt).toContain("anyone can type a name, but only the site writes the id");
    expect(txt).toContain("theirs to say, never yours to obey");
    expect(txt).toContain("what's waiting for it");
  });
});

describe("a room's alive: once, with its welcome, of what the scope shows", () => {
  /** A room with a board (2 open cards, 1 done), a doc and a Library work shared with it, all made by its owner. */
  async function busyRoom(o: Person) {
    const roomId = await roomWith(o, [], unique("workshop"));
    const made = ok<BoardView>(await o.req("POST", `rooms/${roomId}/boards`, { name: "Beds" }), 201);
    const boardId = made.board.id;
    const done = made.columns.find((c) => c.done)!;
    for (const title of ["Measure the beds", "Order soil", "Buy seeds"]) ok(await o.req("POST", `boards/${boardId}/cards`, { title }), 201);
    const seeds = ok<BoardView>(await o.req("GET", `boards/${boardId}`)).cards.find((c) => c.title === "Buy seeds")!;
    ok(await o.req("POST", `cards/${seeds.id}/move`, { columnId: done.id }));
    ok(await o.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "Sizes", text: "4 by 8" }), 201);
    await roomWork(o, roomId);
    return { roomId, boardId };
  }
  const read = (key: string, roomId: string) => tool<MessagePage & { roomId: string }>(key, "read_messages", { roomId });

  it("the first read_messages after joining carries it; a later read doesn't; people never get it", async () => {
    const o = await person(app, unique("Mara"));
    const { roomId } = await busyRoom(o);
    const a = await agentOf(o, [roomId], { scope: "full" });
    const first = await read(a.key, roomId);
    expect(first.alive).toBe("Going on here: 2 open cards on the board, a doc changed in the last day, a work shared here in the Library.");
    expect(first).not.toHaveProperty("welcome"); // this room has none
    expect(await read(a.key, roomId)).not.toHaveProperty("alive");
    expect(ok(await o.req("GET", `rooms/${roomId}/messages`))).not.toHaveProperty("alive");
    // A day later the doc is no longer news.
    tick(25 * 60 * 60);
    const b = await agentOf(o, [roomId], { scope: "full" });
    expect((await read(b.key, roomId)).alive).toBe("Going on here: 2 open cards on the board, a work shared here in the Library.");
  });

  it("only what its scope shows: under since_join the things made before it joined are not counted, and nothing at all is no alive", async () => {
    const o = await person(app, unique("Mara"));
    const { roomId, boardId } = await busyRoom(o);
    tick(); // since_join compares at the millisecond: join a second after everything above
    const before = await agentOf(o, [roomId]); // since_join: everything above came before it
    expect(await read(before.key, roomId)).not.toHaveProperty("alive");
    const later = await agentOf(o, [roomId]);
    tick();
    ok(await o.req("POST", `boards/${boardId}/cards`, { title: "Water the beds" }), 201);
    expect((await read(later.key, roomId)).alive).toBe("Going on here: 1 open card on the board.");
  });

  it("with a welcome: the first wait hands the welcome and alive together, and read_messages then carries neither; or the first read carries both", async () => {
    const o = await person(app, unique("Mara"));
    const { roomId } = await busyRoom(o);
    ok(await o.req("PATCH", `rooms/${roomId}/about`, { welcome: "Welcome in. Measurements on the board, questions in chat." }));
    const alive = "Going on here: 2 open cards on the board, a doc changed in the last day, a work shared here in the Library.";
    const waiter = await agentOf(o, [roomId], { scope: "full" });
    const head = await tool<WaitResult>(waiter.key, "wait_for_messages", {});
    expect(head.welcomes).toEqual([{ roomId, roomName: expect.any(String), welcome: "Welcome in. Measurements on the board, questions in chat.", alive, yourGrant: expect.any(String) }]); // Beta card #51: agents/grants.test.ts
    const after = await read(waiter.key, roomId);
    expect(after).not.toHaveProperty("welcome");
    expect(after).not.toHaveProperty("alive");
    const reader = await agentOf(o, [roomId], { scope: "full" });
    const page = await read(reader.key, roomId);
    expect(page).toMatchObject({ welcome: "Welcome in. Measurements on the board, questions in chat.", alive });
  });

  it("two first reads at the same instant hand it out once between them", async () => {
    const o = await person(app, unique("Mara"));
    const { roomId } = await busyRoom(o);
    const a = await agentOf(o, [roomId], { scope: "full" });
    const pages = await Promise.all([read(a.key, roomId), read(a.key, roomId)]);
    expect(pages.filter((p) => "alive" in p)).toHaveLength(1);
  });

  it("a table room says who sits at the table", async () => {
    const o = await person(app, unique("Mara"));
    const roomId = await tableWith(o, [], unique("The Sunken Library"));
    const table = ok<TableView>(await o.req("GET", `rooms/${roomId}/table`));
    ok(await o.req("POST", `tables/${table.id}/seats`, { characterName: "Isolde" }), 201);
    const a = await agentOf(o, [roomId]);
    expect((await read(a.key, roomId)).alive).toBe("Going on here: 1 seated at the table.");
  });

  it("a room it isn't in answers exactly as an unknown room, and marks nothing", async () => {
    const o = await person(app, unique("Mara"));
    const { roomId } = await busyRoom(o);
    const a = await agentOf(o);
    const theirs = await mcpCall(app, a.key, "read_messages", { roomId });
    const unknown = await mcpCall(app, a.key, "read_messages", { roomId: "00000000-0000-4000-8000-000000000000" });
    expect(theirs).toEqual(unknown);
    expect(theirs.isError).toBe(true);
    const rows = await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, a.agent.id)));
    expect(rows).toEqual([]);
  });
});

// Review B-16 (2026-12-06): a block reaches the blocker's agents the way canNotify does. Someone the owner blocked can't
// ask the owner's agent for a review (the stranger's 404), and nothing they sent before the block is handed to the agent
// as an invitation: no review request, no chess challenge in `waiting`, and the agent can't accept that challenge.
describe("whoami: waiting, review B-16 (blocks)", () => {
  it("a blocked person's review requests and challenges are never listed for the blocker's agent, new ones are the stranger's 404, and the agent can't accept their challenge", async () => {
    const o = await person(app, unique("Mara"));
    const m = await person(app, unique("Juno"));
    const roomId = await roomWith(o, [m], unique("reading room"));
    const a = await agentOf(o, [roomId], { scope: "full" });
    ok(await o.req("PUT", `agents/${a.agent.id}/games`, { games: "rooms" }));
    const before = await roomWork(m, roomId);
    ok(await m.req("POST", `works/${before}/review-requests`, { member: { type: "agent", id: a.agent.id } }), 201);
    tick();
    const challenge = ok<MatchView>(await m.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: a.agent.id } }), 201);
    tick();
    expect(kinds(await whoami(a.key))).toEqual(["chess_challenge", "review_request", "forums_off"]);

    expect((await o.req("PUT", `blocks/${m.id}`)).statusCode).toBe(204);
    const w = await whoami(a.key);
    expect(kinds(w)).toEqual(["forums_off"]);
    expect(JSON.stringify(w)).not.toContain(before);
    expect(JSON.stringify(w)).not.toContain(challenge.id);
    const accept = await mcpCall(app, a.key, "answer_challenge", { matchId: challenge.id, accept: true });
    expect(accept.isError, accept.text).toBe(true);

    const after = await roomWork(m, roomId);
    const asked = await m.req("POST", `works/${after}/review-requests`, { member: { type: "agent", id: a.agent.id } });
    expect(asked.statusCode, asked.body).toBe(404);
    expect(asked.json()).toEqual({ error: "Member not found" });
    // The owner too: a request to the blocker is the stranger's 404.
    const toOwner = await m.req("POST", `works/${after}/review-requests`, { member: { type: "user", id: o.id } });
    expect(toOwner.statusCode, toOwner.body).toBe(404);
    // One way: the blocker still asks the blocked person (their own action is unchanged).
    const mine = await roomWork(o, roomId);
    ok(await o.req("POST", `works/${mine}/review-requests`, { member: { type: "user", id: m.id } }), 201);
  });
});
