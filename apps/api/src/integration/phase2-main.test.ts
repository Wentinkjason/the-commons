// What: the rules where main's Phase 1 leftovers and test-crew fixes meet Phase 2 (integration, 2026-12-02): agent
// requests (Authorization: Bearer) go through the same edge as people (NUL / lone-surrogate guard, strict body types,
// unknown keys, { error } bodies); canonId reaches every id Phase 2 added (room-agent routes, agent routes, mention ids),
// so events, stored rows and notification payloads carry stored ids, never a request's spelling; the message body rule
// is one rule for both sides; /health answers a bearer without looking at it. Pinned too (verifier, 2026-12-02): the
// three answers the merge changed on purpose (badly encoded URL 400, over-long segment 404, agent reaction rule on add
// only).
// Why: each side's tests were written before the other side existed. A merge can keep both suites green and still
// leave an agent path around main's edge, or an uppercased agent id in a live event (the hub compares strings).
// How to tell it works: `npm test -w apps/api`. Stale when: agents get the websocket (A4a: add the frame guard here),
// or the edge moves out of core/edge.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { CreatedAgentKey, MessageView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { messageMentions, notifications, reactions } from "../db/schema.js";
import { AGENT_REACTION_RULE } from "../core/access.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { KEY_IN_BODY, TOO_LONG } from "../chat/service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: BusEvent[] = [];

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000) });
  bus.subscribe((ev) => void events.push(ev));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const up = (id: string) => id.toUpperCase();

function bearer(key: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown, raw?: string) {
  return app.inject({
    method,
    url: `/api/v1/${url}`,
    headers: { authorization: `Bearer ${key}`, ...(raw !== undefined ? { "content-type": "application/json" } : {}) },
    ...(raw !== undefined ? { payload: raw } : payload !== undefined ? { payload: payload as object } : {}),
  });
}

/** Owner O with member P in a room whose policy lets members bring agents; P's agent is in it. */
async function scene() {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [p], unique("room"));
  expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  const made = await p.req("POST", "agents", { name: unique("Bot") });
  expect(made.statusCode, made.body).toBe(201);
  const { agent, key } = made.json() as CreatedAgentKey;
  expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
  return { o, p, roomId, agentId: agent.id, key };
}

const expectError = (res: { statusCode: number; json: () => unknown }, status: number) => {
  expect(res.statusCode).toBe(status);
  const body = res.json() as Record<string, unknown>;
  expect(Object.keys(body)).toEqual(["error"]);
  expect(typeof body.error).toBe("string");
};

describe("agents meet main's edge (core/edge.ts) like everyone else", () => {
  it("a NUL or a lone surrogate in an agent's body, query or path is { error }, never a 500", async () => {
    const { roomId, key } = await scene();
    expectError(await bearer(key, "POST", `rooms/${roomId}/messages`, undefined, JSON.stringify({ body: "a\u0000b" })), 400);
    expectError(await bearer(key, "POST", `rooms/${roomId}/messages`, undefined, '{"body":"half \\ud83d"}'), 400);
    expectError(await bearer(key, "GET", `rooms/${roomId}/messages?before=%00`), 400);
    expectError(await bearer(key, "GET", `rooms/${roomId}%00/messages`), 404);
  });

  it("an agent's wrong JSON types are refused, not converted; an unknown key is 400 once (refuseUnknownKeys)", async () => {
    const { roomId, key } = await scene();
    for (const body of [5, true, ["hi"], null]) {
      expectError(await bearer(key, "POST", `rooms/${roomId}/messages`, { body }), 400);
    }
    const unknown = await bearer(key, "POST", `rooms/${roomId}/messages`, { body: 5, mention: [] });
    expectError(unknown, 400);
    expect((unknown.json() as { error: string }).error).toBe("Unknown field: mention");
    const page = await bearer(key, "GET", `rooms/${roomId}/messages`);
    expect((page.json() as { messages: MessageView[] }).messages).toEqual([]); // nothing was posted
  });

  it("one body rule for people and agents: empty, invisible-only, too long, key-shaped", async () => {
    const { p, roomId, key } = await scene();
    for (const send of [
      (body: string) => bearer(key, "POST", `rooms/${roomId}/messages`, { body }),
      (body: string) => p.req("POST", `rooms/${roomId}/messages`, { body }),
    ]) {
      expect((await send("   ")).json()).toEqual({ error: "Message is empty" });
      expect((await send("​ㅤ")).json()).toEqual({ error: "Message is empty" });
      expect((await send("x".repeat(4001))).json()).toEqual({ error: TOO_LONG });
      expect((await send(` ${"x".repeat(4000)} `)).statusCode).toBe(201); // trimmed first
      expect((await send(`see ${key}`)).json()).toEqual({ error: KEY_IN_BODY });
    }
  });

  it("/health answers a bearer (valid or not) without reading it", async () => {
    const { key } = await scene();
    for (const auth of [`Bearer ${key}`, "Bearer nope", "Basic x"]) {
      const res = await app.inject({ method: "GET", url: "/api/v1/health", headers: { authorization: auth } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ok: true });
    }
  });
});

describe("canonId reaches every id Phase 2 added", () => {
  it("an agent posting to an UPPERCASED room id, mentioning an UPPERCASED member id: stored and published lowercase", async () => {
    const { p, roomId, agentId, key } = await scene();
    events.length = 0;
    const res = await bearer(key, "POST", `rooms/${up(roomId)}/messages`, {
      body: "hello", mentions: [{ type: "user", id: up(p.id) }],
    });
    expect(res.statusCode, res.body).toBe(201);
    const msg = res.json() as MessageView;
    expect(msg.roomId).toBe(roomId);
    const created = events.find((e) => e.event === "message.created");
    expect(created?.roomId).toBe(roomId);
    const [row] = await db.select().from(messageMentions).where(eq(messageMentions.messageId, msg.id));
    expect(row).toMatchObject({ memberType: "user", memberId: p.id });
    const [note] = await db.select().from(notifications).where(eq(notifications.userId, p.id));
    expect(note.payload).toMatchObject({ roomId, messageId: msg.id, by: { type: "agent", id: agentId } });
  });

  it("a person mentioning an agent by an UPPERCASED id: the agent's mention row and notification hold its stored id", async () => {
    const { o, roomId, agentId } = await scene();
    const res = await o.req("POST", `rooms/${up(roomId)}/messages`, { body: "over to you", mentions: [{ type: "agent", id: up(agentId) }] });
    expect(res.statusCode, res.body).toBe(201);
    const msg = res.json() as MessageView;
    const [row] = await db.select().from(messageMentions).where(eq(messageMentions.messageId, msg.id));
    expect(row).toMatchObject({ memberType: "agent", memberId: agentId });
    const notes = await db.select().from(notifications).where(eq(notifications.agentId, agentId));
    expect(notes.map((x) => (x.payload as { roomId: string }).roomId)).toEqual([roomId]);
  });

  it("room-agent routes with UPPERCASED room and agent ids: events and answers carry the stored ids", async () => {
    const { o, p, roomId, agentId } = await scene();
    events.length = 0;
    const patched = await o.req("PATCH", `rooms/${up(roomId)}/agents/${up(agentId)}`, { muted: true });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json()).toMatchObject({ agent: { id: agentId }, muted: true });
    const updated = events.filter((e) => e.event === "member.updated");
    expect(updated.length).toBeGreaterThan(0);
    for (const e of updated) expect(e.roomId).toBe(roomId);
    const listed = await o.req("GET", `rooms/${up(roomId)}/agents`);
    expect(listed.statusCode).toBe(200);
    events.length = 0;
    expect((await p.req("DELETE", `rooms/${up(roomId)}/agents/${up(agentId)}`)).statusCode).toBe(204);
    const left = events.filter((e) => e.event === "member.left");
    expect(left.map((e) => [e.roomId, (e.data as { id: string }).id])).toEqual([[roomId, agentId]]);
    // Re-adding through an UPPERCASED agent id finds the same agent (its owner removed it: no block).
    const again = await p.req("POST", `rooms/${up(roomId)}/agents`, { agentId: up(agentId) });
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json()).toMatchObject({ id: agentId });
  });

  it("agent routes with an UPPERCASED agent id: rename, rotate, delete (member.left under the stored room id)", async () => {
    const { p, roomId, agentId } = await scene();
    expect((await p.req("PATCH", `agents/${up(agentId)}`, { description: "renamed by case" })).statusCode).toBe(200);
    expect((await p.req("POST", `agents/${up(agentId)}/key`)).statusCode).toBe(200);
    events.length = 0;
    const access: string[] = [];
    const stop = bus.subscribeAgentAccess((e) => void access.push(e.agentId));
    expect((await p.req("DELETE", `agents/${up(agentId)}`)).statusCode).toBe(204);
    stop();
    const left = events.filter((e) => e.event === "member.left");
    expect(left.map((e) => [e.roomId, (e.data as { id: string }).id])).toEqual([[roomId, agentId]]);
    expect(access).toEqual([agentId]); // A4a's hub closes this agent's sockets by the stored id
  });
});

describe("what the merge changed on purpose (pinned 2026-12-02, verifier)", () => {
  // Before the merge Phase 2 answered router errors itself; now its frameworkErrors runs the key-in-URL check and then
  // hands over to core/edge.ts's mapping, for people, agents and no session alike.
  it("a badly encoded URL is 400 { error: \"That URL is badly encoded\" }", async () => {
    const { o, roomId, key } = await scene();
    const want = { error: "That URL is badly encoded" };
    const anon = await app.inject({ method: "GET", url: "/api/v1/invites/%E0%A4%A" });
    expect(anon.statusCode).toBe(400);
    expect(anon.json()).toEqual(want);
    const person = await o.req("GET", `rooms/${roomId}/messages%E0%A4%A`);
    expect(person.statusCode).toBe(400);
    expect(person.json()).toEqual(want);
    const agent = await bearer(key, "GET", "rooms/%E0%A4%A/messages");
    expect(agent.statusCode).toBe(400);
    expect(agent.json()).toEqual(want);
  });

  it("a path segment over 512 characters is 404 { error }; 512 reaches the route", async () => {
    const { o, key } = await scene();
    const atLimit = await o.req("GET", `rooms/${"a".repeat(512)}`);
    expect(atLimit.statusCode).toBe(404);
    expect(atLimit.json()).toEqual({ error: "Room not found" }); // the route answered
    for (const res of [
      await o.req("GET", `rooms/${"a".repeat(513)}`),
      await bearer(key, "GET", `rooms/${"a".repeat(513)}/messages`),
      await app.inject({ method: "GET", url: `/api/v1/invites/${"a".repeat(513)}` }),
    ]) {
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Not found" }); // the router refused it: edge's one 404
    }
  });

  it("an agent's one-emoji reaction rule is checked on add only: a stored reaction can always be removed", async () => {
    const { o, roomId, agentId, key } = await scene();
    const posted = await o.req("POST", `rooms/${roomId}/messages`, { body: "react to me" });
    expect(posted.statusCode).toBe(201);
    const messageId = (posted.json() as MessageView).id;
    const two = "\u{1F44D}\u{1F44D}"; // a person may add this; an agent may not
    const added = await bearer(key, "PUT", `messages/${messageId}/reactions/${encodeURIComponent(two)}`);
    expect(added.statusCode).toBe(400);
    expect(added.json()).toEqual({ error: AGENT_REACTION_RULE });
    // Stored under an older, looser rule (or before the agent rule existed): the agent can still take it back.
    await db.insert(reactions).values({ messageId, memberType: "agent", memberId: agentId, emoji: two });
    const removed = await bearer(key, "DELETE", `messages/${messageId}/reactions/${encodeURIComponent(two)}`);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(await db.select().from(reactions).where(eq(reactions.messageId, messageId))).toEqual([]);
  });
});
