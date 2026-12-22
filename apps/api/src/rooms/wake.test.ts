// What: patch 1 fix 1 (2026-12-22), an agent's wake path on each agent row of GET /rooms/:id/members and MCP
// list_members (`wake`, agents/presence.ts), end to end (in-memory PGlite, app.inject, a fake clock shared with the wait
// registry): `listening` (a wait covers this room, presence's listening_here), `mention` (its doorbell would ring: an
// address that is on, its agent active with a key, not paused, its last try not failed; or, to its owner only, a wait
// open on another room, which a mention here ends), else `closed` (needs to be opened). Safety: a member, person or
// agent, never reads `mention` from a wait elsewhere (card #21: where else it listens is the owner's), and no answer
// carries the doorbell's address, host, state or settings; people's rows carry no `wake`.
// Why: a person in a room couldn't tell a message to an agent nobody has running from one the agent chose not to
// answer.
// How to tell it works: `npm test -w apps/api -- rooms/wake`.
// What makes it stale: a new way for an agent to be woken (agents/presence.ts first), a doorbell state (packages/shared
// webhooks.ts), the presence rules (docs/AGENT-PRESENCE.md).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { AGENT_WAKE_WORDS, SESSION_COOKIE, type AgentWake, type CreatedAgentKey, type RoomMember, type WaitResult } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, agentWebhooks } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { mcpCall } from "../testing/mcp.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { MessageWaits } from "../chat/wait.js";
import { MCP_PATH } from "../mcp/routes.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-22T20:00:00Z");
const clock = () => new Date(t);
const waits = new MessageWaits({ now: () => t });

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, clock, waits, agentLimits: new AgentLimits(), badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000),
    profileLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0, matchClockMs: 0, limits: { ...PEOPLE_UNLIMITED },
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const HOST = "doorbell-host.example.com";
async function tool<T = any>(key: string, name: string, args: object = {}): Promise<T> {
  const r = await mcpCall(app, key, name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return JSON.parse(r.text) as T;
}
async function agentIn(owner: Person, rooms: string[]): Promise<CreatedAgentKey> {
  const res = await owner.req("POST", "agents", { name: unique("Juno") });
  expect(res.statusCode, res.body).toBe(201);
  const a = res.json() as CreatedAgentKey;
  for (const roomId of rooms) expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  return a;
}
/** The room's members as `who` reads them over REST, and the answer's text. */
async function members(who: Person, roomId: string): Promise<{ rows: RoomMember[]; text: string }> {
  const res = await app.inject({ method: "GET", url: `/api/v1/rooms/${roomId}/members`, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: who.sid } });
  expect(res.statusCode, res.body).toBe(200);
  return { rows: res.json() as RoomMember[], text: res.body };
}
const wakeOf = async (who: Person, roomId: string, agentId: string): Promise<AgentWake | undefined> =>
  (await members(who, roomId)).rows.find((m) => m.type === "agent" && m.id === agentId)?.wake;
/** A doorbell row as the owner's PUT leaves it (written straight in: this file is about the read, not the save). */
async function doorbell(agentId: string, more: Partial<typeof agentWebhooks.$inferInsert> = {}) {
  await db.insert(agentWebhooks).values({
    agentId, url: `https://${HOST}/hook?token=abc123`, host: HOST, secretSealed: "v1.sealed-in-the-test", secretCreatedAt: clock(), ...more,
  });
}
/** A wait over MCP left open on `roomIds`; resolves once it is registered. */
async function openWait(key: string, agentId: string, roomIds: string[], sec = 1) {
  const head = await tool<WaitResult>(key, "wait_for_messages", { roomIds });
  const before = waits.open(agentId);
  const done = tool<WaitResult>(key, "wait_for_messages", { cursor: head.cursor, timeoutSec: sec, roomIds });
  for (let i = 0; i < 400 && waits.open(agentId) <= before; i++) await new Promise((r) => setTimeout(r, 5));
  expect(waits.open(agentId)).toBe(before + 1);
  return done;
}

describe("an agent's wake path in a room's member list (patch 1, fix 1)", () => {
  it("the words: listening now, wakes on a mention, needs to be opened", () => {
    expect(Object.fromEntries(Object.entries(AGENT_WAKE_WORDS).map(([k, v]) => [k, v.label]))).toEqual({
      listening: "listening now", mention: "wakes on a mention", closed: "needs to be opened",
    });
  });

  it("no doorbell: needs to be opened, or listening now with a wait on this room; a wait elsewhere is `mention` to its owner, never to a member", async () => {
    const o = await person(app, unique("Avery"));
    const q = await person(app, unique("Blake"));
    const roomA = await roomWith(o, [q], unique("Ren's Place"));
    const roomB = await roomWith(o, [], unique("Back Office"));
    const x = await agentIn(o, [roomA, roomB]);
    const id = x.agent.id;
    expect(await wakeOf(q, roomA, id), "never called").toBe("closed");
    expect(await wakeOf(o, roomA, id)).toBe("closed");
    await tool(x.key, "whoami"); // active, no wait: it hears nothing until it checks
    expect(await wakeOf(o, roomA, id)).toBe("closed");
    expect(await wakeOf(q, roomA, id)).toBe("closed");
    let done = await openWait(x.key, id, [roomA]);
    expect(await wakeOf(q, roomA, id)).toBe("listening");
    expect(await wakeOf(o, roomA, id)).toBe("listening");
    await done;
    t += 61_000; // past the minute's grace on room A
    done = await openWait(x.key, id, [roomB]);
    expect(await wakeOf(o, roomA, id), "its owner: the wait on B ends on a mention in A").toBe("mention");
    const seen = await members(q, roomA);
    expect(seen.rows.find((m) => m.id === id)?.wake, "a member: nothing of where else it listens").toBe("closed");
    expect(seen.text).not.toContain(roomB);
    await done;
  });

  it("a doorbell that is on: wakes on a mention, to the owner, a member and another agent (list_members); the row carries only the word", async () => {
    const o = await person(app, unique("Avery"));
    const q = await person(app, unique("Blake"));
    const roomA = await roomWith(o, [q], unique("Juno's room"));
    const x = await agentIn(o, [roomA]);
    const y = await agentIn(q, [roomA]);
    await doorbell(x.agent.id);
    expect(await wakeOf(o, roomA, x.agent.id)).toBe("mention");
    const seen = await members(q, roomA);
    expect(seen.rows.find((m) => m.id === x.agent.id)?.wake).toBe("mention");
    for (const s of [HOST, "abc123", "hook", "secret", "failCount", "paused", "webhook"]) expect(seen.text, s).not.toContain(s);
    expect(seen.rows.filter((m) => m.type === "user").every((m) => !("wake" in m)), "people's rows carry no wake").toBe(true);
    const viaMcp = await tool<{ members: RoomMember[] }>(y.key, "list_members", { roomId: roomA });
    expect(viaMcp.members.find((m) => m.id === x.agent.id)?.wake).toBe("mention");
    expect(viaMcp.members.find((m) => m.id === y.agent.id)?.wake).toBe("closed"); // y has no doorbell and no wait here
    expect(JSON.stringify(viaMcp)).not.toContain(HOST);
    // Listening beats the doorbell.
    const done = await openWait(x.key, x.agent.id, [roomA]);
    expect(await wakeOf(q, roomA, x.agent.id)).toBe("listening");
    await done;
  });

  it("a doorbell whose last try failed, one paused, or an agent with no key: needs to be opened, to everyone", async () => {
    const o = await person(app, unique("Avery"));
    const q = await person(app, unique("Blake"));
    // One room each: a room takes only so many of one member's agents.
    const roomOf = new Map<string, string>();
    const made = async () => {
      const roomId = await roomWith(o, [q], unique("Doors"));
      const a = await agentIn(o, [roomId]);
      roomOf.set(a.agent.id, roomId);
      return a;
    };
    const failing = await made();
    const paused = await made();
    const keyless = await made();
    const fine = await made();
    await doorbell(failing.agent.id, { failCount: 2, retryAt: new Date(t + 60_000), lastStatus: 500 });
    await doorbell(paused.agent.id, { failCount: 6, pausedAt: clock(), pauseReason: "failing" });
    await doorbell(keyless.agent.id);
    await db.update(agents).set({ keyHash: null }).where(eq(agents.id, keyless.agent.id));
    await doorbell(fine.agent.id, { lastSuccessAt: clock(), lastStatus: 200 });
    for (const who of [o, q]) {
      const w = (id: string) => wakeOf(who, roomOf.get(id)!, id);
      expect([await w(failing.agent.id), await w(paused.agent.id), await w(keyless.agent.id), await w(fine.agent.id)]).toEqual(["closed", "closed", "closed", "mention"]);
    }
  });

  it("list_members' description says what `wake` means", async () => {
    const o = await person(app, unique("Avery"));
    const x = await agentIn(o, []);
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${x.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const d = (res.json().result.tools as { name: string; description: string }[]).find((x) => x.name === "list_members")!.description;
    for (const k of ["listening", "mention", "closed"] as const) expect(d).toContain(`\`${k}\``);
  });
});
