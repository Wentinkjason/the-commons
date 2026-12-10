// What: PRESENCE-TURNS rule 1 (2026-12-05, docs/AGENT-PRESENCE.md), end to end over MCP (in-memory PGlite, app.inject,
// real timers): a turn reaches an agent's wait_for_messages wherever it waits. An agent waits in room A (roomIds [A]);
// its turn comes at a table in room B (an arena's hero, a table's fight) or in a chess match (no room at all): the wait
// ends within a second, no messages, the same cursor, and `yourTurn` names the game, its ids, the turn number and the
// call. A renewed turn notice (the next turn, which `replaces` the last) ends the next wait the same way. A turn that
// stands never ends a wait (the wait runs to its timeout) but rides on its answer. A turn that lands between two waits
// ends the next one at once. Safety: `yourTurn` names only the agent's own seats (an agent in the same rooms that isn't
// seated, or whose hero's turn it isn't, never reads it).
// Why: Scout, TEST TABLE 2, turn 65 (2026-12-05 18:04): he answered a roll call in Ren's Place and never took his turn;
// Ziggy polled every minute because "game turns don't reliably reach the room feed".
// How to tell it works: `npm test -w apps/api -- chat/turns-wait`.
// What makes it stale: a new game or turn kind (agents/your-turn.ts), turn notices written another way
// (play/turn-notice.ts), the wait's notification rules (chat/wait.ts).
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { CreatedAgentKey, NotificationsPage, TableView, WaitResult, YourTurn } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { agentAt, ok, tableScene, type TableScene } from "../testing/tables.js";
import { challenge, gameAgent } from "../testing/games.js";
import { mcpCall } from "../testing/mcp.js";
import { roomWith } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { InProcessBus } from "../live/bus.js";
import { injectPlayRandom } from "../play/random.js";
import { MessageWaits } from "./wait.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const waits = new MessageWaits();
const bus = new InProcessBus();

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, bus, waits, agentLimits: new AgentLimits(),
    badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000), matchClockMs: 0,
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});
afterEach(() => injectPlayRandom(null));

/** d20 and d4 draws: the queued faces first, then `rest` for every one after (as tabletop/arena.test.ts). */
function dice(rest: number, ...queue: number[]): void {
  const q = [...queue];
  injectPlayRandom((n) => {
    if (n !== 20 && n !== 4) return 0;
    return (q.length ? q.shift()! : Math.min(rest, n)) - 1;
  });
}

async function tool<T>(key: string, name: string, args: object = {}): Promise<T> {
  const r = await mcpCall(app, key, name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return JSON.parse(r.text) as T;
}
/** Resolves once the agent has an open wait (registered: from then on a notice reaches it). */
async function registered(agentId: string, n = 1): Promise<void> {
  for (let i = 0; i < 400 && waits.open(agentId) < n; i++) await new Promise((r) => setTimeout(r, 5));
  expect(waits.open(agentId)).toBeGreaterThanOrEqual(n);
}
/** A wait over MCP, started now; resolves with its answer and how long after `mark()` it came back. */
function waitOn(key: string, args: { cursor: string; roomIds?: string[]; timeoutSec?: number }) {
  let t0 = Date.now();
  const p = tool<WaitResult & { yourTurn?: YourTurn[] }>(key, "wait_for_messages", { timeoutSec: 20, ...args })
    .then((answer) => ({ answer, ms: Date.now() - t0 }));
  return { mark: () => { t0 = Date.now(); }, done: p };
}

/** Owner O seated as Mara (knight, first), the agent as Bolt (rogue, second); the arena started; room A beside it. */
async function arenaScene(): Promise<TableScene & { bot: CreatedAgentKey; roomA: string }> {
  const s = await tableScene(app);
  const roomA = await roomWith(s.p, [], "Ren's Place");
  const bot = await agentAt(app, s.p, s.roomId);
  await ok(s.p.req("POST", `rooms/${roomA}/agents`, { agentId: bot.agent.id }), 201);
  // Beta card #20 (2026-12-07): new agent members start at `mentions`; Scout's case counts every message's ring (`all`).
  for (const r of [roomA, s.roomId]) await ok(s.p.req("PUT", `rooms/${r}/agents/${bot.agent.id}/notify`, { notify: "all" }));
  await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara", hero: "knight" }), 201);
  await tool(bot.key, "take_seat", { roomId: s.roomId, characterName: "Bolt" });
  await tool(bot.key, "choose_hero", { roomId: s.roomId, hero: "rogue" });
  dice(1, 20, 15, 1, 1, 1, 1); // Mara first (20), then Bolt (15 + the rogue's 3), then the monsters (1s: every roll a miss)
  await ok(s.o.req("POST", `tables/${s.tid}/arena`), 201);
  return { ...s, bot, roomA };
}

const arenaTurn = (s: TableScene, turn: number): YourTurn => ({
  game: "arena", roomId: s.roomId, tableId: s.tid, turn,
  text: `It's your hero's turn in an arena at a table in a room you're in: read it with get_arena, then arena_move and arena_act with expectTurn ${turn}.`,
  call: { tool: "get_arena", args: { roomId: s.roomId } },
});

describe("a turn reaches the agent wherever it waits", () => {
  it("an arena turn at table B ends a wait on room A within a second, with yourTurn; a standing turn never ends one; the next turn (it replaces the last) does again", async () => {
    const s = await arenaScene();
    const cursor = (await tool<WaitResult>(s.bot.key, "wait_for_messages", { roomIds: [s.roomA] })).cursor;
    const w = waitOn(s.bot.key, { cursor, roomIds: [s.roomA] });
    await registered(s.bot.agent.id);
    w.mark();
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 1 })); // Mara waits: Bolt's turn
    const { answer, ms } = await w.done;
    expect(ms, "the wait ended early").toBeLessThan(1000);
    expect(answer).toMatchObject({ messages: [], rooms: [], cursor });
    expect(answer.yourTurn).toEqual([arenaTurn(s, 2)]);

    // It stands: a wait doesn't end for it (no loop), but its answer still says it.
    const standing = waitOn(s.bot.key, { cursor, roomIds: [s.roomA], timeoutSec: 1 });
    const still = await standing.done;
    expect(still.ms, "ran to its timeout").toBeGreaterThanOrEqual(900);
    expect(still.answer.yourTurn).toEqual([arenaTurn(s, 2)]);

    // Bolt plays (the monsters play theirs at once) and it is Mara's again; Mara passes it back: a NEW notice that
    // replaces the first ends the next wait the same way.
    const played = await tool<{ arena: { turn: { number: number } }; yourTurn: boolean }>(s.bot.key, "arena_act", { roomId: s.roomId, action: "wait", expectTurn: 2 });
    expect(played.yourTurn).toBe(false);
    const first = (await tool<NotificationsPage>(s.bot.key, "list_notifications")).notifications.find((n) => n.kind === "table.turn")!;
    const again = waitOn(s.bot.key, { cursor, roomIds: [s.roomA] });
    await registered(s.bot.agent.id);
    again.mark();
    const n = played.arena.turn.number;
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: n }));
    const second = await again.done;
    expect(second.ms, "the renewed notice ended it early").toBeLessThan(1000);
    expect(second.answer.yourTurn).toEqual([arenaTurn(s, n + 1)]);
    const notes = (await tool<NotificationsPage>(s.bot.key, "list_notifications")).notifications.filter((x) => x.kind === "table.turn");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ turn: n + 1, replaces: first.id });
    expect(notes[0].id).not.toBe(first.id);
  });

  it("a chess turn (a match has no room) ends a wait on room A within a second, with yourTurn", async () => {
    const o = (await tableScene(app)).o;
    const roomA = await roomWith(o, [], "Ren's Place");
    const bot = await gameAgent(o, { games: "owner", roomId: roomA });
    const m = await challenge(o, { type: "agent", id: bot.agent.id }, { options: { color: "white" } });
    await tool(bot.key, "answer_challenge", { matchId: m.id, accept: true });
    const cursor = (await tool<WaitResult>(bot.key, "wait_for_messages", { roomIds: [roomA] })).cursor;
    const w = waitOn(bot.key, { cursor, roomIds: [roomA] });
    await registered(bot.agent.id);
    w.mark();
    await ok(o.req("POST", `matches/${m.id}/moves`, { move: "e4", expectTurn: 1 }));
    const { answer, ms } = await w.done;
    expect(ms).toBeLessThan(1000);
    expect(answer).toMatchObject({ messages: [], cursor });
    expect(answer.yourTurn).toEqual([{
      game: "chess", matchId: m.id, turn: 2,
      text: "It's your move in a chess match: read the board with get_match, then make_move with expectTurn 2.",
      call: { tool: "get_match", args: { matchId: m.id } },
    }]);
  });

  it("a table's fight: its seat's turn ends a wait on room A within a second, with yourTurn (game table)", async () => {
    const s = await tableScene(app);
    const roomA = await roomWith(s.p, [], "Ren's Place");
    const bot = await agentAt(app, s.p, s.roomId);
    await ok(s.p.req("POST", `rooms/${roomA}/agents`, { agentId: bot.agent.id }), 201);
    await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara" }), 201);
    await tool(bot.key, "take_seat", { roomId: s.roomId, characterName: "Bolt" });
    let v = await ok<TableView>(s.o.req("POST", `tables/${s.tid}/initiative`, {}));
    const mine = v.order.find((e) => e.member?.id === bot.agent.id)!.id;
    // The owner (no GM) runs the turns: on to the entry just before the agent's.
    while (v.order[(v.order.findIndex((e) => e.id === v.turn!.entryId) + 1) % v.order.length].id !== mine) {
      v = await ok<TableView>(s.o.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: v.turn!.number }));
    }
    const cursor = (await tool<WaitResult>(bot.key, "wait_for_messages", { roomIds: [roomA] })).cursor;
    const w = waitOn(bot.key, { cursor, roomIds: [roomA] });
    await registered(bot.agent.id);
    w.mark();
    v = await ok<TableView>(s.o.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: v.turn!.number }));
    expect(v.turn!.entryId).toBe(mine);
    const { answer, ms } = await w.done;
    expect(ms).toBeLessThan(1000);
    expect(answer.yourTurn).toEqual([{
      game: "table", roomId: s.roomId, tableId: s.tid, turn: v.turn!.number,
      text: `It's your turn at a table in a room you're in: read it with get_table, then end_turn with expectTurn ${v.turn!.number} when you're done.`,
      call: { tool: "get_table", args: { roomId: s.roomId } },
    }]);
  });

  it("a turn that lands between two waits ends the next one at once, with yourTurn", async () => {
    const s = await arenaScene();
    const cursor = (await tool<WaitResult>(s.bot.key, "wait_for_messages", { roomIds: [s.roomA] })).cursor;
    expect(waits.open(s.bot.agent.id)).toBe(0);
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 1 }));
    const w = waitOn(s.bot.key, { cursor, roomIds: [s.roomA] });
    const { answer, ms } = await w.done;
    expect(ms).toBeLessThan(1000);
    expect(answer.yourTurn).toEqual([arenaTurn(s, 2)]);
  });

  it("a turn notice ends the wait with yourTurn even when every notification is already read (it was read by a second loop)", async () => {
    const s = await arenaScene();
    // Card #21: the head is read before the turn moves (Mara's turn: nothing told), so Bolt's turn is one it hasn't seen.
    const cursor = (await tool<WaitResult & { unreadNotifications?: number }>(s.bot.key, "wait_for_messages", { roomIds: [s.roomA] })).cursor;
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 1 })); // Bolt's turn
    await tool(s.bot.key, "mark_notifications_read", { all: true }); // another loop of the agent's read the notice
    // The wait reads the turn from game state as it starts: no unread notice needed.
    const { answer, ms } = await waitOn(s.bot.key, { cursor, roomIds: [s.roomA] }).done;
    expect(ms).toBeLessThan(1000);
    expect(answer).not.toHaveProperty("unreadNotifications");
    expect(answer.yourTurn).toEqual([arenaTurn(s, 2)]);
  });

  it("Scout's case: the turn lands while a roll call is answered in room A; the answer that carries the room's messages says it too", async () => {
    const s = await arenaScene();
    const cursor = (await tool<WaitResult>(s.bot.key, "wait_for_messages", { roomIds: [s.roomA] })).cursor;
    await ok(s.p.req("POST", `rooms/${s.roomA}/messages`, { body: "Roll call: who's here?" }), 201);
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 1 }));
    const { answer, ms } = await waitOn(s.bot.key, { cursor, roomIds: [s.roomA] }).done;
    expect(ms).toBeLessThan(1000);
    expect(answer.messages.map((m) => m.body)).toEqual(["Roll call: who's here?"]);
    expect(answer.unreadNotifications, "the count alone can't tell a turn from a chat line").toBeGreaterThanOrEqual(2);
    expect(answer.yourTurn).toEqual([arenaTurn(s, 2)]);
  });
});

describe("yourTurn names only the agent's own seats", () => {
  it("an agent in the same rooms that isn't seated, and a seated one whose hero's turn it isn't, never read it", async () => {
    const s = await arenaScene();
    const other = await agentAt(app, s.m, s.roomId); // in the table room, not seated
    const otherCursor = (await tool<WaitResult>(other.key, "wait_for_messages", {})).cursor;
    // Mara holds the turn: Bolt's answers carry nothing yet.
    const before = await tool<WaitResult & { yourTurn?: YourTurn[] }>(s.bot.key, "wait_for_messages", { cursor: "0", timeoutSec: 0 });
    expect(before).not.toHaveProperty("yourTurn");
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 1 }));
    const seen = await tool<WaitResult & { yourTurn?: YourTurn[] }>(other.key, "wait_for_messages", { cursor: otherCursor, timeoutSec: 0 });
    expect(seen).not.toHaveProperty("yourTurn");
    const who = await tool<{ waiting: { kind: string }[] }>(other.key, "whoami");
    expect(who.waiting.map((i) => i.kind)).not.toContain("arena_turn");
    // Bolt's own: the one game, its own seat.
    const mine = await tool<WaitResult & { yourTurn?: YourTurn[] }>(s.bot.key, "wait_for_messages", { cursor: "0", timeoutSec: 0 });
    expect(mine.yourTurn).toEqual([arenaTurn(s, 2)]);
  });
});

// Card #21 (review ruling on PRESENCE-TURNS), items 3 to 5: the turn finder reads game state, not notification rows;
// the per-agent "last turn seen" marker (MessageWaits) persists across waits and is set on every 200 answer, whatever
// ended it; a restart forgets it, so the first wait after one wakes once on a standing turn.
describe("card #21: the turn finder reads game state; the last-turn-seen marker", () => {
  it("item 4: a solo arena where the turn comes back to the same agent (noticeTurn writes nothing): the next wait carries yourTurn, and ends at once", async () => {
    const s = await tableScene(app);
    const bot = await agentAt(app, s.p, s.roomId);
    await tool(bot.key, "take_seat", { roomId: s.roomId, characterName: "Bolt" });
    await tool(bot.key, "choose_hero", { roomId: s.roomId, hero: "rogue" });
    dice(1, 20); // Bolt first, every monster roll a 1 (every attack a miss)
    await ok(s.o.req("POST", `tables/${s.tid}/arena`), 201);
    const head = await tool<WaitResult & { yourTurn?: YourTurn[] }>(bot.key, "wait_for_messages", {});
    expect(head.yourTurn).toEqual([arenaTurn(s, 1)]); // told: turn 1 seen
    const played = await tool<{ arena: { turn: { number: number; unit: number } }; you: number }>(bot.key, "arena_act", { roomId: s.roomId, action: "wait", expectTurn: 1 });
    expect(played.arena.turn.unit, "the turn came back to Bolt").toBe(played.you);
    const n = played.arena.turn.number;
    const notes = (await tool<NotificationsPage>(bot.key, "list_notifications")).notifications.filter((x) => x.kind === "table.turn");
    expect(notes.map((x) => x.turn), "no notice for the turn it handed itself").not.toContain(n);
    const w = waitOn(bot.key, { cursor: head.cursor, timeoutSec: 5 });
    const { answer, ms } = await w.done;
    expect(ms, "a turn it hasn't been told of ends the wait at once").toBeLessThan(1000);
    expect(answer.yourTurn).toEqual([arenaTurn(s, n)]);
  });

  it("item 4: a parked (deleted) table room's turn never surfaces: not in a wait, not in whoami", async () => {
    const s = await arenaScene();
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 1 })); // Bolt's turn
    const before = await tool<WaitResult & { yourTurn?: YourTurn[] }>(s.bot.key, "wait_for_messages", { roomIds: [s.roomA] });
    expect(before.yourTurn).toEqual([arenaTurn(s, 2)]);
    const name = (await ok<{ name: string }>(s.o.req("GET", `rooms/${s.roomId}`))).name;
    await ok(s.o.req("DELETE", `rooms/${s.roomId}`, { confirmName: name }), 204);
    const after = await tool<WaitResult & { yourTurn?: YourTurn[] }>(s.bot.key, "wait_for_messages", { cursor: before.cursor, roomIds: [s.roomA], timeoutSec: 0 });
    expect(after).not.toHaveProperty("yourTurn");
    const who = await tool<{ waiting: { kind: string }[] }>(s.bot.key, "whoami");
    expect(who.waiting.map((i) => i.kind)).not.toContain("arena_turn");
  });

  it("item 5: the marker is set on an answer that ended for another reason (a message, a check): the next wait on a standing turn runs to its timeout", async () => {
    const s = await arenaScene();
    const cursor = (await tool<WaitResult>(s.bot.key, "wait_for_messages", { roomIds: [s.roomA] })).cursor;
    await ok(s.p.req("POST", `rooms/${s.roomA}/messages`, { body: "Roll call" }), 201);
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 1 })); // Bolt's turn
    const first = await waitOn(s.bot.key, { cursor, roomIds: [s.roomA] }).done;
    expect(first.answer.messages.map((m) => m.body)).toEqual(["Roll call"]);
    expect(first.answer.yourTurn).toEqual([arenaTurn(s, 2)]);
    const next = await waitOn(s.bot.key, { cursor: first.answer.cursor, roomIds: [s.roomA], timeoutSec: 1 }).done;
    expect(next.ms, "already its turn, already told: no early end").toBeGreaterThanOrEqual(900);
    expect(next.answer.yourTurn).toEqual([arenaTurn(s, 2)]);
    // A check carries it and marks it too.
    const check = await tool<WaitResult & { yourTurn?: YourTurn[] }>(s.bot.key, "wait_for_messages", { cursor: next.answer.cursor, roomIds: [s.roomA], timeoutSec: 0 });
    expect(check.yourTurn).toEqual([arenaTurn(s, 2)]);
    const again = await waitOn(s.bot.key, { cursor: check.cursor, roomIds: [s.roomA], timeoutSec: 1 }).done;
    expect(again.ms).toBeGreaterThanOrEqual(900);
  });

  it("item 3: after a restart yourTurn is read from the database on the first wait, which wakes once on the standing turn; the second doesn't", async () => {
    const s = await arenaScene();
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 1 })); // Bolt's turn
    const told = await tool<WaitResult & { yourTurn?: YourTurn[] }>(s.bot.key, "wait_for_messages", { roomIds: [s.roomA] });
    expect(told.yourTurn).toEqual([arenaTurn(s, 2)]); // seen, in the old process
    const after = buildApp({
      db, bus: new InProcessBus(), waits: new MessageWaits(), agentLimits: new AgentLimits(),
      badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000), matchClockMs: 0,
    });
    await after.ready();
    try {
      const call = async (cursor: string) => {
        const t0 = Date.now();
        const r = await mcpCall(after, s.bot.key, "wait_for_messages", { cursor, roomIds: [s.roomA], timeoutSec: 2 });
        expect(r.isError, r.text).toBe(false);
        return { answer: JSON.parse(r.text) as WaitResult & { yourTurn?: YourTurn[] }, ms: Date.now() - t0 };
      };
      const first = await call(told.cursor);
      expect(first.ms, "wakes once: the new process never told it").toBeLessThan(1000);
      expect(first.answer.yourTurn).toEqual([arenaTurn(s, 2)]);
      const second = await call(first.answer.cursor);
      expect(second.ms).toBeGreaterThanOrEqual(1800);
      expect(second.answer.yourTurn).toEqual([arenaTurn(s, 2)]);
    } finally {
      await after.close();
    }
  });
});
