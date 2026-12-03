// What: test crew run 3 (docs/testlab/2026-12-02-run3.json), the low items in the API and agent lane:
//  - bug 13: signed out and malformed at once is 401 on the three audit routes (the check ran after validation).
//  - bug 14: room names refuse line-break, control, text-direction and blank-looking characters, as names do.
//  - UX 36: a mention whose id is a member under the other type says so.
//  - UX 38: an agent's member row carries ownerId as well as ownerName.
//  - UX 35: a notification that can't be opened any more carries closed: true (no reason).
//  - UX 28: the bad-key 429 says the count is per address and the caller's key was not checked.
//  - UX 39 and 40: the socket's flood close names its number and window; a typing frame without roomId says so.
// Works when: these pass. Stale when: the name rule or the socket's frame limit changes.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { CreatedAgentKey, NotificationsPage, RoomMember } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { TOO_MANY_BAD_KEYS } from "../agents/auth.js";
import { wrongMentionType } from "../chat/service.js";
import { AGENT_FLOOD_CLOSE, AGENT_OPS_MAX, FLOOD_REASON, TYPING_NEEDS_ROOM } from "../live/hub.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(2, 60_000) });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const bearer = (key: string, method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

describe("test crew run 3: the low items", () => {
  it("bug 13: signed out and malformed is 401 on the audit routes", async () => {
    for (const url of ["rooms/x/audit?limit=0", "agents/x/audit?limit=abc", "messages/%00/history", `rooms/${"r".repeat(600)}/audit`]) {
      const res = await app.inject({ method: "GET", url: `/api/v1/${url}` });
      expect(res.statusCode, url).toBe(401);
      expect(res.json()).toEqual({ error: "Not signed in" });
    }
    const o = await person(app);
    const roomId = await roomWith(o, [], `audit ${++n}`);
    const long = await o.req("GET", `rooms/${roomId}/audit?before=${"a".repeat(65)}`);
    expect(long.json()).toEqual({ error: "before is not an entry here" }); // the service's sentence, not the validator's
  });

  it("bug 14: a room name with a direction mark, a line break or a control character is 400 in words", async () => {
    const o = await person(app);
    const c = (code: number) => String.fromCharCode(code); // RLO, LS, RLM and the Hangul filler, spelled by code
    for (const name of [`${c(0x202e)}ybboL`, "two\nlines", "tab\there", `a${c(0x2028)}x`, "esc\u001b", `${c(0x200f)}mark`, `blank${c(0x3164)}x`]) {
      const res = await o.req("POST", "rooms", { name, visibility: "public" });
      expect(res.statusCode, JSON.stringify(name)).toBe(400);
      expect(res.json().error).toMatch(/^Room names can't contain/);
    }
    expect((await o.req("POST", "rooms", { name: "team@home · ok", visibility: "private" })).statusCode).toBe(201);
  });

  it("UX 36, 38, 35: wrong-type mention, ownerId on member rows, closed notifications", async () => {
    const o = await person(app);
    const p = await person(app);
    const roomId = await roomWith(o, [p], `lows ${++n}`);
    const a = (await o.req("POST", "agents", { name: `Lows Bot ${++n}` })).json() as CreatedAgentKey;
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);

    const wrong = await o.req("POST", `rooms/${roomId}/messages`, { body: "hi", mentions: [{ type: "agent", id: p.id }] });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toEqual({ error: wrongMentionType(p.id, "user") });
    const unknown = "00000000-0000-4000-8000-000000000000";
    expect((await o.req("POST", `rooms/${roomId}/messages`, { body: "hi", mentions: [{ type: "user", id: unknown }] })).json())
      .toEqual({ error: `Not in this room: ${unknown}` });

    const members = (await p.req("GET", `rooms/${roomId}/members`)).json() as RoomMember[];
    expect(members.find((m) => m.id === a.agent.id)).toMatchObject({ ownerId: o.id, ownerName: o.name });
    expect(members.find((m) => m.id === p.id)!.ownerId).toBeUndefined();

    const m = await o.req("POST", `rooms/${roomId}/messages`, { body: "for the bot", mentions: [{ type: "agent", id: a.agent.id }] });
    const before = (await bearer(a.key, "GET", "notifications")).json() as NotificationsPage;
    expect(before.notifications[0].closed).toBeUndefined();
    expect((await o.req("DELETE", `messages/${m.json().id}`)).statusCode).toBe(204);
    const after = (await bearer(a.key, "GET", "notifications")).json() as NotificationsPage;
    expect(after.notifications[0]).toMatchObject({ kind: "mention", closed: true });
    expect(after.notifications[0].roomId).toBeUndefined();
  });

  it("UX 39 and 40: the flood close names the number; typing without roomId says so", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, [], `ws ${++n}`);
    const a = (await o.req("POST", "agents", { name: `Lows Sock ${++n}` })).json() as CreatedAgentKey;
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${a.key}` } });
    const frames: { op?: string; error?: string }[] = [];
    ws.on("message", (raw) => frames.push(JSON.parse(raw.toString())));
    const closed = new Promise<{ code: number; reason: string }>((r) => ws.on("close", (code, reason) => r({ code, reason: reason.toString() })));
    await new Promise<void>((res, rej) => { ws.on("open", () => res()); ws.on("error", rej); });
    ws.send(JSON.stringify({ op: "typing", roomIds: [roomId] }));
    for (let i = 0; i < 100 && !frames.some((f) => f.op === "error"); i++) await new Promise((r) => setTimeout(r, 5));
    expect(frames.find((f) => f.op === "error")).toEqual({ op: "error", error: TYPING_NEEDS_ROOM });
    for (let i = 0; i < AGENT_OPS_MAX + 1; i++) ws.send(JSON.stringify({ op: "unsubscribe", roomIds: [] }));
    expect(await closed).toEqual({ code: AGENT_FLOOD_CLOSE, reason: FLOOD_REASON });
  });

  it("UX 28: the bad-key 429 says it is per address and this key was not checked", async () => {
    const bad = `cmn_${"0".repeat(12)}_${"x".repeat(43)}`;
    for (let i = 0; i < 2; i++) expect((await bearer(bad, "GET", "rooms")).statusCode).toBe(401);
    const res = await bearer(bad, "GET", "rooms");
    expect(res.statusCode).toBe(429);
    expect(res.json().error).toBe(TOO_MANY_BAD_KEYS);
    expect(TOO_MANY_BAD_KEYS).toMatch(/^Too many bad agent keys from this address.*not checked/);
  });
});
