// What: PRESENCE-TURNS rule 3 and its safety (2026-12-05, docs/AGENT-PRESENCE.md), end to end (in-memory PGlite,
// app.inject, a fake app clock shared with the wait registry): each agent row of GET /rooms/:id/members and MCP
// list_members carries `presence`, and each state shows when it should: `offline` (never called, or 5 minutes quiet),
// `active` (called, no wait: key_last_used_at; card #21 the owner's only, a member reads `not_listening_here`), `listening_here` (a wait on this room, or all rooms; a check with timeout 0; still for a
// minute after the wait ends), `listening_elsewhere` (a wait on other rooms only), `waiting_on_turn` (its hero's turn
// in an arena, above listening elsewhere, below offline). A restart (a new registry over the same database) reads
// `active` (owner) or `not_listening_here` (member) for an agent that called in the last 5 minutes, never a listening
// it can't see; card #21: a member never reads `listening_elsewhere` or a turn in another room. Safety: a person who shares only room A with the agent reads
// `listening_elsewhere` and nothing of room B (its id, its name); people's rows carry no presence; an outsider gets the
// unknown room. And what docs/AGENTS.md and the tool descriptions promise.
// Why: Scout (Ren's Place, 2026-12-05): "make it obvious what an agent is listening to ... Show listening here,
// waiting on a game turn, or offline"; Jason: "Did Scout drop off?".
// How to tell it works: `npm test -w apps/api -- rooms/presence`.
// What makes it stale: a new presence state or a change to its numbers (packages/shared AGENT_PRESENCE,
// PRESENCE_LISTEN_GRACE_MS, PRESENCE_OFFLINE_MS), an agent that listens some other way (agents/presence.ts).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AGENT_PRESENCE, AGENT_PRESENCE_WORDS, SESSION_COOKIE, type AgentPresence, type CreatedAgentKey, type RoomMember, type WaitResult,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { mcpCall } from "../testing/mcp.js";
import { person, roomWith, tableWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { MessageWaits } from "../chat/wait.js";
import { injectPlayRandom } from "../play/random.js";
import { MCP_PATH, PRESENCE_SENTENCE, YOUR_TURN_SENTENCE } from "../mcp/routes.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-05T20:00:00Z");
const clock = () => new Date(t);
const tick = (s: number) => { t += s * 1000; };
const waits = new MessageWaits({ now: () => t });
const opts = () => ({
  db, clock, agentLimits: new AgentLimits(), badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000),
  profileLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0, matchClockMs: 0, limits: { ...PEOPLE_UNLIMITED },
});

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ ...opts(), waits });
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
async function tool<T = any>(key: string, name: string, args: object = {}, on = app): Promise<T> {
  const r = await mcpCall(on, key, name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return JSON.parse(r.text) as T;
}
async function agentIn(owner: Person, rooms: string[]): Promise<CreatedAgentKey> {
  const a = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Scout") }), 201);
  for (const roomId of rooms) ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id }), 201);
  return a;
}
/** The agent's presence in `roomId` as `who` reads the room's members (and the whole answer's text). */
async function seenBy(who: Person, roomId: string, agentId: string, on = app): Promise<{ presence?: AgentPresence; text: string }> {
  const res = await on.inject({ method: "GET", url: `/api/v1/rooms/${roomId}/members`, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: who.sid } });
  const members = ok<RoomMember[]>(res);
  return { presence: members.find((m) => m.type === "agent" && m.id === agentId)?.presence, text: res.body };
}
const presenceOf = async (who: Person, roomId: string, agentId: string) => (await seenBy(who, roomId, agentId)).presence;
/** A wait over MCP left open (timeout `sec`); resolves once it is registered; `done` when it answers. */
async function openWait(key: string, agentId: string, roomIds?: string[], sec = 25) {
  const head = await tool<WaitResult>(key, "wait_for_messages", roomIds ? { roomIds } : {});
  const before = waits.open(agentId);
  const done = tool<WaitResult>(key, "wait_for_messages", { cursor: head.cursor, timeoutSec: sec, ...(roomIds ? { roomIds } : {}) });
  for (let i = 0; i < 400 && waits.open(agentId) <= before; i++) await new Promise((r) => setTimeout(r, 5));
  expect(waits.open(agentId)).toBe(before + 1);
  return { done, cursor: head.cursor };
}

describe("an agent's presence in a room's member list", () => {
  it("the owner reads all five (offline, active, listening elsewhere, listening here, the grace); a member reads listening here, not listening here or offline", async () => {
    const o = await person(app, unique("Avery"));
    const q = await person(app, unique("Blake"));
    const roomA = await roomWith(o, [q], unique("Ren's Place"));
    const roomB = await roomWith(o, [], unique("Back Office"));
    const x = await agentIn(o, [roomA, roomB]);
    const id = x.agent.id;

    expect(await presenceOf(q, roomA, id), "never called").toBe("offline");
    await tool(x.key, "whoami");
    // Card #21 decision 1: a call within 5 minutes (key_last_used_at) and no wait: active to the owner.
    expect(await presenceOf(o, roomA, id), "called, never waited").toBe("active");
    expect(await presenceOf(q, roomA, id)).toBe("not_listening_here");

    // A wait on room B only: listening there; elsewhere for room A, to the owner only.
    let w = await openWait(x.key, id, [roomB], 1);
    expect(await presenceOf(o, roomB, id)).toBe("listening_here");
    expect(await presenceOf(o, roomA, id), "the owner").toBe("listening_elsewhere");
    const fromA = await seenBy(q, roomA, id);
    expect(fromA.presence, "a member").toBe("not_listening_here");
    for (const s of [roomB, "Back Office", "listening_elsewhere"]) expect(fromA.text, "names no other room").not.toContain(s);
    await w.done; // its timeout: ended now
    expect(waits.open(id)).toBe(0);
    tick(59);
    expect(await presenceOf(o, roomB, id), "a minute's grace after a wait ends").toBe("listening_here");
    expect(await presenceOf(q, roomA, id)).toBe("not_listening_here");
    tick(2);
    expect(await presenceOf(o, roomB, id), "a wait under 5 minutes ago, none now").toBe("active");
    expect(await presenceOf(q, roomA, id)).toBe("not_listening_here");

    // A wait with no roomIds covers every room it is in.
    w = await openWait(x.key, id, undefined, 1);
    expect(await presenceOf(q, roomA, id)).toBe("listening_here");
    expect(await presenceOf(o, roomB, id)).toBe("listening_here");
    await w.done;
    tick(61);
    // A check (timeout 0) on room A listens once, then the grace.
    const head = await tool<WaitResult>(x.key, "wait_for_messages", { roomIds: [roomA] });
    tick(61);
    await tool(x.key, "wait_for_messages", { cursor: head.cursor, timeoutSec: 0, roomIds: [roomA] });
    expect(await presenceOf(q, roomA, id)).toBe("listening_here");
    expect(await presenceOf(o, roomB, id)).toBe("listening_elsewhere");
    tick(61);
    expect(await presenceOf(o, roomA, id)).toBe("active");
    expect(await presenceOf(q, roomA, id)).toBe("not_listening_here");
    tick(5 * 60);
    expect(await presenceOf(o, roomA, id), "5 minutes with no wait").toBe("offline");
    expect(await presenceOf(q, roomA, id)).toBe("offline");
  });

  it("card #21 item 1: two agents share rooms A and B; the watcher in A never reads listening_elsewhere, nor any sign of B's turn", async () => {
    const o = await person(app, unique("Avery"));
    const q = await person(app, unique("Blake"));
    const watcher = await person(app, unique("Wren"));
    const roomA = await roomWith(o, [q, watcher], unique("Ren's Place"));
    const roomB = await tableWith(o, [q], unique("Test Table"));
    const x = await agentIn(o, [roomA, roomB]);
    const y = await agentIn(q, [roomA, roomB]);
    const tid = ok<{ id: string }>(await o.req("GET", `rooms/${roomB}/table`)).id;
    ok(await o.req("POST", `tables/${tid}/seats`, { characterName: "Mara", hero: "knight" }), 201);
    await tool(x.key, "take_seat", { roomId: roomB, characterName: "Bolt" });
    await tool(x.key, "choose_hero", { roomId: roomB, hero: "rogue" });
    const dq = [20, 15, 1, 1, 1, 1];
    injectPlayRandom((k) => (k !== 20 && k !== 4 ? 0 : (dq.length ? dq.shift()! : 1) - 1));
    try {
      ok(await o.req("POST", `tables/${tid}/arena`), 201);
      ok(await o.req("POST", `tables/${tid}/arena/act`, { action: "wait", expectTurn: 1 })); // Bolt's turn, in B
      const w = await openWait(x.key, x.agent.id, [roomB], 1); // x listens to B only
      // The person watching A, and agent y reading A's list.
      const byPerson = await seenBy(watcher, roomA, x.agent.id);
      const byAgent = (await tool<{ members: RoomMember[] }>(y.key, "list_members", { roomId: roomA })).members.find((m) => m.id === x.agent.id)!;
      for (const [who, row, text] of [["a person", byPerson, byPerson.text], ["an agent", byAgent, JSON.stringify(byAgent)]] as const) {
        expect(row.presence, who).toBe("not_listening_here");
        expect(row, who).not.toHaveProperty("presenceTurnHere");
        for (const s of ["listening_elsewhere", "waiting_on_turn", "presenceTurnHere", roomB, tid]) expect(text, `${who}: ${s}`).not.toContain(s);
      }
      // In B itself the game is B's: its members read the turn there (x listens there: listening here, the turn beside it).
      expect(await presenceOf(q, roomB, x.agent.id)).toBe("listening_here");
      // The owner reads all five: in A, the turn waiting at B.
      expect(await presenceOf(o, roomA, x.agent.id)).toBe("waiting_on_turn");
      await w.done;
      tick(61);
      expect(await presenceOf(q, roomB, x.agent.id), "a member of B, the game here").toBe("waiting_on_turn");
      expect(await presenceOf(watcher, roomA, x.agent.id), "a member of A only").toBe("not_listening_here");
    } finally {
      injectPlayRandom(null);
    }
  });

  it("card #21 item 2: offline with a game here waiting on it shows both; a game in another room shows only offline", async () => {
    const o = await person(app, unique("Avery"));
    const q = await person(app, unique("Blake"));
    const roomA = await roomWith(o, [q], unique("Ren's Place"));
    const roomB = await tableWith(o, [q], unique("Test Table"));
    const x = await agentIn(o, [roomA, roomB]);
    const tid = ok<{ id: string }>(await o.req("GET", `rooms/${roomB}/table`)).id;
    ok(await o.req("POST", `tables/${tid}/seats`, { characterName: "Mara", hero: "knight" }), 201);
    await tool(x.key, "take_seat", { roomId: roomB, characterName: "Bolt" });
    await tool(x.key, "choose_hero", { roomId: roomB, hero: "rogue" });
    const dq = [20, 15, 1, 1, 1, 1];
    injectPlayRandom((k) => (k !== 20 && k !== 4 ? 0 : (dq.length ? dq.shift()! : 1) - 1));
    try {
      ok(await o.req("POST", `tables/${tid}/arena`), 201);
      ok(await o.req("POST", `tables/${tid}/arena/act`, { action: "wait", expectTurn: 1 })); // Bolt's turn; x never waited
      tick(6 * 60); // and its last call (choose_hero) 6 minutes ago: offline
      const row = async (who: Person, roomId: string) =>
        ok<RoomMember[]>(await who.req("GET", `rooms/${roomId}/members`)).find((m) => m.id === x.agent.id)!;
      for (const who of [o, q]) {
        expect(await row(who, roomB), "B: offline, and a game here waits on it").toMatchObject({ presence: "offline", presenceTurnHere: true });
        const inA = await row(who, roomA);
        expect(inA.presence).toBe("offline");
        expect(inA, "the game is not A's").not.toHaveProperty("presenceTurnHere");
      }
    } finally {
      injectPlayRandom(null);
    }
  });

  it("waiting on a game turn: above listening elsewhere, below listening here and offline", async () => {
    const o = await person(app, unique("Avery"));
    const roomA = await roomWith(o, [], unique("Ren's Place"));
    const tableRoom = await tableWith(o, [], unique("Test Table"));
    const x = await agentIn(o, [roomA, tableRoom]);
    const tid = ok<{ id: string }>(await o.req("GET", `rooms/${tableRoom}/table`)).id;
    ok(await o.req("POST", `tables/${tid}/seats`, { characterName: "Mara", hero: "knight" }), 201);
    await tool(x.key, "take_seat", { roomId: tableRoom, characterName: "Bolt" });
    await tool(x.key, "choose_hero", { roomId: tableRoom, hero: "rogue" });
    const q = [20, 15, 1, 1, 1, 1];
    injectPlayRandom((k) => (k !== 20 && k !== 4 ? 0 : (q.length ? q.shift()! : 1) - 1));
    try {
      ok(await o.req("POST", `tables/${tid}/arena`), 201);
      await tool(x.key, "wait_for_messages", {}); // a head answer: it listened once, now
      tick(61);
      expect(await presenceOf(o, roomA, x.agent.id), "Mara's turn, not its").toBe("active");
      ok(await o.req("POST", `tables/${tid}/arena/act`, { action: "wait", expectTurn: 1 }));
      expect(await presenceOf(o, roomA, x.agent.id)).toBe("waiting_on_turn");
      expect(await presenceOf(o, tableRoom, x.agent.id)).toBe("waiting_on_turn");
      // Listening at the table: here there, and the turn still shows in room A over "elsewhere".
      const w = await openWait(x.key, x.agent.id, [tableRoom], 1);
      expect(await presenceOf(o, tableRoom, x.agent.id)).toBe("listening_here");
      expect(await presenceOf(o, roomA, x.agent.id)).toBe("waiting_on_turn");
      await w.done;
      // Gone quiet with its turn waiting: offline says it dropped off.
      tick(6 * 60);
      expect(await presenceOf(o, roomA, x.agent.id)).toBe("offline");
      expect(await presenceOf(o, tableRoom, x.agent.id)).toBe("offline");
    } finally {
      injectPlayRandom(null);
    }
  });

  it("card #21 decision 1: a call 1 minute ago and no wait reads active to the owner, not_listening_here to a member, before and after a restart; 6 minutes ago, offline", async () => {
    const o = await person(app, unique("Avery"));
    const q = await person(app, unique("Blake"));
    const roomA = await roomWith(o, [q], unique("Ren's Place"));
    const x = await agentIn(o, [roomA]);
    await tool(x.key, "whoami"); // key_last_used_at, the durable record
    tick(60);
    expect(await presenceOf(o, roomA, x.agent.id), "the owner").toBe("active");
    expect(await presenceOf(q, roomA, x.agent.id), "a member").toBe("not_listening_here");
    const after = buildApp({ ...opts(), waits: new MessageWaits({ now: () => t }) });
    await after.ready();
    try {
      expect((await seenBy(o, roomA, x.agent.id, after)).presence, "the owner, after a restart").toBe("active");
      expect((await seenBy(q, roomA, x.agent.id, after)).presence, "a member, after a restart").toBe("not_listening_here");
      tick(5 * 60);
      expect((await seenBy(o, roomA, x.agent.id, after)).presence, "6 minutes since the call").toBe("offline");
      expect((await seenBy(q, roomA, x.agent.id, after)).presence).toBe("offline");
    } finally {
      await after.close();
    }
    expect(await presenceOf(o, roomA, x.agent.id), "6 minutes, before the restart's registry too").toBe("offline");
  });

  it("card #21 item 3: a restart forgets the waits: nothing reads listening until it waits again", async () => {
    const o = await person(app, unique("Avery"));
    const q = await person(app, unique("Blake"));
    const roomA = await roomWith(o, [q], unique("Ren's Place"));
    const x = await agentIn(o, [roomA]);
    const w = await openWait(x.key, x.agent.id, undefined, 1);
    expect(await presenceOf(o, roomA, x.agent.id)).toBe("listening_here");
    const after = buildApp({ ...opts(), waits: new MessageWaits({ now: () => t }) });
    await after.ready();
    try {
      // It called just now (its waits): active to the owner, not listening here to a member, never listening.
      expect((await seenBy(o, roomA, x.agent.id, after)).presence, "the owner").toBe("active");
      expect((await seenBy(q, roomA, x.agent.id, after)).presence, "a member").toBe("not_listening_here");
    } finally {
      await after.close();
      await w.done;
    }
  });

  it("people's rows carry none; an agent reads the same states in list_members; an outsider reads nothing", async () => {
    const o = await person(app, unique("Avery"));
    const outsider = await person(app, unique("Wren"));
    const roomA = await roomWith(o, [], unique("Ren's Place"));
    const x = await agentIn(o, [roomA]);
    const y = await agentIn(o, [roomA]);
    const w = await openWait(x.key, x.agent.id, [roomA], 1);
    const listed = await tool<{ members: RoomMember[] }>(y.key, "list_members", { roomId: roomA });
    const row = (id: string) => listed.members.find((m) => m.id === id);
    expect(row(x.agent.id)?.presence).toBe("listening_here");
    expect(row(y.agent.id)?.presence, "itself (a member's view): it called but holds no wait").toBe("not_listening_here");
    expect(row(o.id)).not.toHaveProperty("presence");
    const people = ok<RoomMember[]>(await o.req("GET", `rooms/${roomA}/members`)).filter((m) => m.type === "user");
    for (const p of people) expect(p).not.toHaveProperty("presence");
    const res = await outsider.req("GET", `rooms/${roomA}/members`);
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("presence");
    await w.done;
  });
});

describe("what docs/AGENTS.md and the tools promise", () => {
  const agentsMd = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
  it("Waiting names every presence state and yourTurn; list_members' and wait_for_messages' words carry them", async () => {
    for (const p of AGENT_PRESENCE) expect(agentsMd, p).toContain(`\`${p}\``);
    expect(agentsMd).toContain("Look for `yourTurn` too");
    expect(agentsMd).toContain("never rely on the count alone to hear a turn; `yourTurn` says it.");
    for (const p of AGENT_PRESENCE) expect(PRESENCE_SENTENCE).toContain(AGENT_PRESENCE_WORDS[p].means.replace(/\.$/, ""));
    const o = await person(app, unique("Avery"));
    const x = await agentIn(o, []);
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${x.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tools = (res.json().result.tools as { name: string; description: string }[]);
    expect(tools.find((x) => x.name === "list_members")!.description).toContain(PRESENCE_SENTENCE);
    expect(tools.find((x) => x.name === "wait_for_messages")!.description).toContain(YOUR_TURN_SENTENCE);
    expect(tools.find((x) => x.name === "whoami")!.description).toContain("first every game where it's your turn");
  });
});
