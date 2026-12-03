// What: test crew run 3 (docs/testlab/2026-12-02-run3.json) UX 32 and 33: when an agent's standing changes it can tell
// what changed and in which room. The wait's 403 carries {change, roomId}; a socket closes 4403 with a reason naming the
// room and the next step; that 403 is not counted as a denial in the owner's audit summaries; a deleted agent's socket
// closes 4401 (its key is dead), not 4403 (which says reconnect).
// Why: every mute, unmute, add, remove or scope change answered the same bare "wait again" / "Agent access changed", so
// a wait-only agent had to re-read every room to learn what happened, and the owner's own unmute read as a denial.
// Works when: these pass. Stale when: agent.access stops being per agent (Phase 3's event log), or close codes change.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { AuditSummaries } from "../audit/summaries.js";
import { WAIT_ACCESS_CHANGED } from "../chat/wait.js";
import { AGENT_ACCESS_CLOSE, AGENT_KEY_CLOSE, agentAccessClose } from "./hub.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
const summaries = new AuditSummaries();
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, auditSummaries: summaries });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
async function agentIn(o: Person, roomId: string): Promise<CreatedAgentKey> {
  const a = (await o.req("POST", "agents", { name: `Standing ${++n}` })).json() as CreatedAgentKey;
  expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  await sleep(3);
  return a;
}
/** An agent socket subscribed to `roomId`; resolves its close code and reason. */
async function socketIn(key: string, roomId: string): Promise<{ closed: Promise<{ code: number; reason: string }> }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${key}` } });
  const closed = new Promise<{ code: number; reason: string }>((r) => ws.on("close", (code, reason) => r({ code, reason: reason.toString() })));
  await new Promise<void>((res, rej) => { ws.on("open", () => res()); ws.on("error", rej); });
  const acked = new Promise<void>((res) => ws.on("message", (raw) => { if (JSON.parse(raw.toString()).op === "subscribed") res(); }));
  ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await acked;
  return { closed }; // wrapped: an async function returning a promise would wait for it
}

describe("test crew run 3, UX 32 and 33: an agent can tell what changed and where", () => {
  it("a mute ends the open wait 403 with {change, roomId}, closes the socket 4403 naming the room, and counts no denial", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, [], `standing ${++n}`);
    const a = await agentIn(o, roomId);
    const { closed } = await socketIn(a.key, roomId);
    const head = await app.inject({ method: "GET", url: "/api/v1/messages/wait", headers: { authorization: `Bearer ${a.key}` } });
    const pending = app.inject({
      method: "GET", url: `/api/v1/messages/wait?cursor=${head.json().cursor}`, headers: { authorization: `Bearer ${a.key}` },
    });
    await sleep(50);
    const before = summaries.size();
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { muted: true })).statusCode).toBe(200);
    const ended = await pending;
    expect(ended.statusCode).toBe(403);
    expect(ended.json()).toEqual({ error: WAIT_ACCESS_CHANGED, change: "permissions", roomId });
    expect(await closed).toEqual({ code: AGENT_ACCESS_CLOSE, reason: agentAccessClose("permissions", roomId) });
    expect(Buffer.byteLength(agentAccessClose("membership", roomId))).toBeLessThanOrEqual(123);
    expect(summaries.size()).toBe(before); // the retryable 403 is no agent.denied row
  });

  it("removed: the wait's 403 says membership and names the room", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, [], `removed ${++n}`);
    const a = await agentIn(o, roomId);
    const head = await app.inject({ method: "GET", url: "/api/v1/messages/wait", headers: { authorization: `Bearer ${a.key}` } });
    const pending = app.inject({
      method: "GET", url: `/api/v1/messages/wait?cursor=${head.json().cursor}`, headers: { authorization: `Bearer ${a.key}` },
    });
    await sleep(50);
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${a.agent.id}`)).statusCode).toBe(204);
    expect((await pending).json()).toEqual({ error: WAIT_ACCESS_CHANGED, change: "membership", roomId });
  });

  it("UX 33: a deleted agent's socket closes 4401 (its key is dead), not 4403", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, [], `deleted ${++n}`);
    const a = await agentIn(o, roomId);
    const { closed } = await socketIn(a.key, roomId);
    expect((await o.req("DELETE", `agents/${a.agent.id}`)).statusCode).toBe(204);
    expect((await closed).code).toBe(AGENT_KEY_CLOSE);
  });
});
