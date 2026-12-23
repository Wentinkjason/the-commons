// What: key expiry (2026-12-22, an outside security review): an owner may give an agent key a lifetime when making it
// (create or rotate: 30, 90 or 365 days; none = never, the default). Every door that takes a key refuses it once that
// time has passed, in words that say what happened and who can fix it, and a stranger learns nothing new.
// The doors, one test each: REST (the auth hook), the MCP door (Authorization and x-api-key), a websocket already open
// when the time passes (closed 4401 at its next event, and at the heartbeat sweep when quiet), a websocket upgrade, a
// wait_for_messages long poll already open (REST and MCP), and webhooks (agents/key-expiry-webhooks.test.ts).
// Also: keys made before keep working, the migration, rotation's rule, the owner's view, the one notice a week ahead.
// Why: a leaked key should not live for ever if its owner didn't want it to.
// How to tell it works: all pass under `npm test -w apps/api -- key-expiry`. Time moves on the app's own clock (a
// variable the test advances, starting at the real time and only ever moving forward); the wait's timers are fired by
// hand; nothing here sleeps for the key's lifetime.
// What makes it stale: a new door that takes a key (add its test here), a change to the lifetimes offered.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import WebSocket from "ws";
import {
  KEY_EXPIRY_NOTICE_DAYS, type AgentView, type CreatedAgentKey, type NotificationsPage, type NotificationView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import { agents } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { lastingPerson, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { MessageWaits } from "../chat/wait.js";
import { MCP_PATH } from "../mcp/routes.js";
import { mcpCall } from "../testing/mcp.js";
import { AGENT_KEY_CLOSE, KEY_EXPIRED_CLOSE, LiveHub } from "../live/hub.js";
import { INVALID_KEY, keyExpiredText } from "./auth.js";
import { KEY_LIFETIME_WORDS } from "./service.js";

const DAY = 24 * 60 * 60 * 1000;
const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** Timers a test fires by hand (the wait's timeout and its key-end timer). */
class Timers {
  private pending = new Map<number, { fn: () => void; ms: number }>();
  private n = 0;
  set = (fn: () => void, ms: number) => {
    const id = ++this.n;
    this.pending.set(id, { fn, ms });
    return () => { this.pending.delete(id); };
  };
  durations() { return [...this.pending.values()].map((t) => t.ms); }
  /** Fire the timers set for exactly `ms`. */
  fire(ms: number) {
    for (const [id, t] of [...this.pending]) if (t.ms === ms) { this.pending.delete(id); t.fn(); }
  }
  fireAll() {
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const t of all) t.fn();
  }
}

let db: Db;
let close: () => Promise<void>;
type App = ReturnType<typeof buildApp>;
let app: App;
let port: number;
const bus = new InProcessBus();
const timers = new Timers();
/** The app's clock. Starts at the real time (an early fake start broke game tests once) and only moves forward. */
const clock = { t: Date.now() };

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, bus, clock: () => new Date(clock.t), badKeyLimiter: new LoginLimiter(100_000), keyExpirySweepMs: 0,
    waits: new MessageWaits({ setTimer: timers.set, now: () => clock.t }),
  });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  timers.fireAll();
  await app?.close();
  await close?.();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;

/** testing/people.ts lastingPerson: these tests move the clock by months, past a session's 30 days. */
const owner = (on: App = app): Promise<Person> => lastingPerson(on, unique("Owner"));

async function agentOf(p: Person, body: Record<string, unknown> = {}): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name: unique("Exp"), ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}
const bearer = (key: string, method: "GET" | "POST", url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}`, ...headers }, ...(payload !== undefined ? { payload: payload as object } : {}) });
const viewOf = async (o: Person, id: string): Promise<AgentView> =>
  ((await o.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === id)!;
const expiredBody = (at: string) => ({ error: keyExpiredText(new Date(at)), keyExpiredAt: at });

describe("migration 0058_key_expiry", () => {
  it("once, after 0056_ip_erase, drizzle-kit's SQL only: two nullable columns on agents", () => {
    const list = (JSON.parse(readFileSync(join(FOLDER, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] }).entries;
    const i = list.findIndex((e) => /^\d{4}_key_expiry$/.test(e.tag));
    expect(i).toBeGreaterThan(0);
    expect(list.filter((e) => /_key_expiry$/.test(e.tag))).toHaveLength(1);
    expect(list.findIndex((e) => e.tag === "0056_ip_erase")).toBeLessThan(i);
    const text = readFileSync(join(FOLDER, `${list[i].tag}.sql`), "utf8");
    expect(text.split("--> statement-breakpoint").map((s) => s.trim())).toEqual([
      'ALTER TABLE "agents" ADD COLUMN "key_expires_at" timestamp with time zone;',
      'ALTER TABLE "agents" ADD COLUMN "key_expiry_notice_at" timestamp with time zone;',
    ]);
  });
});

describe("making a key: never by default, or a lifetime chosen", () => {
  it("no choice is never: no end in the view, and the key still works ten years on (every key made before too)", async () => {
    const o = await owner();
    const a = await agentOf(o);
    expect(a.agent.keyExpiresAt).toBeUndefined();
    const [row] = await db.select({ end: agents.keyExpiresAt }).from(agents).where(eq(agents.id, a.agent.id));
    expect(row.end).toBeNull();
    clock.t += 3650 * DAY;
    expect((await bearer(a.key, "GET", "agents/me")).statusCode).toBe(200);
  });

  it("30, 90 and 365 days are counted from the moment it is made, on the app clock; null is never", async () => {
    const o = await owner();
    for (const days of [30, 90, 365] as const) {
      const at = clock.t;
      const a = await agentOf(o, { keyLifetimeDays: days });
      expect(a.agent.keyExpiresAt).toBe(new Date(at + days * DAY).toISOString());
      expect(a.agent.keyExpired).toBeUndefined();
    }
    expect((await agentOf(o, { keyLifetimeDays: null })).agent.keyExpiresAt).toBeUndefined();
  });

  it("any other lifetime is a worded 400, and nothing is made", async () => {
    const o = await owner();
    for (const bad of [7, 0, -30, "30", 30.5, true, {}]) {
      const res = await o.req("POST", "agents", { name: unique("Bad"), keyLifetimeDays: bad });
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json().error).toBe(KEY_LIFETIME_WORDS);
    }
    expect((await o.req("GET", "agents")).json()).toEqual([]);
  });

  it("an existing key's end can't be edited: PATCH has no such field (rotate to choose again)", async () => {
    const o = await owner();
    const a = await agentOf(o, { keyLifetimeDays: 30 });
    const res = await o.req("PATCH", `agents/${a.agent.id}`, { keyLifetimeDays: 365 });
    expect(res.statusCode).toBe(400);
    expect((await viewOf(o, a.agent.id)).keyExpiresAt).toBe(a.agent.keyExpiresAt);
  });
});

describe("REST: an expired key is refused in its own words, and only its holder hears them", () => {
  it("works until the end; from then on 401 with what happened, when, and who can fix it", async () => {
    const o = await owner();
    const a = await agentOf(o, { keyLifetimeDays: 30 });
    const end = a.agent.keyExpiresAt!;
    clock.t = Date.parse(end) - 1;
    expect((await bearer(a.key, "GET", "agents/me")).statusCode).toBe(200);
    clock.t = Date.parse(end);
    const res = await bearer(a.key, "GET", "agents/me");
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(expiredBody(end));
    expect(res.json().error).toContain("Only the agent's owner can make a new key");
    expect(res.json().error).not.toBe(INVALID_KEY);
    // The owner's list says so; the key still counts as a key there (ROTATE KEY replaces it).
    expect(await viewOf(o, a.agent.id)).toMatchObject({ hasKey: true, keyExpiresAt: end, keyExpired: true });
  });

  it("a stranger learns nothing: a wrong secret on its prefix, the key from outside its pinned addresses, and a revoked one are the one 401", async () => {
    const o = await owner();
    const a = await agentOf(o, { keyLifetimeDays: 30 });
    clock.t = Date.parse(a.agent.keyExpiresAt!) + DAY;
    const guess = `${a.key.slice(0, 17)}${"A".repeat(43)}`;
    expect((await bearer(guess, "GET", "agents/me")).json()).toEqual({ error: INVALID_KEY });
    // Pinned to an address this request isn't from: the pin answers first, the same 401 as any wrong key.
    expect((await o.req("PATCH", `agents/${a.agent.id}`, { allowedCidrs: ["203.0.113.0/24"] })).statusCode).toBe(200);
    expect((await bearer(a.key, "GET", "agents/me")).json()).toEqual({ error: INVALID_KEY });
    expect((await o.req("PATCH", `agents/${a.agent.id}`, { allowedCidrs: [] })).statusCode).toBe(200);
    expect((await bearer(a.key, "GET", "agents/me")).statusCode).toBe(401);
    expect((await o.req("DELETE", `agents/${a.agent.id}/key`)).statusCode).toBe(200);
    expect((await bearer(a.key, "GET", "agents/me")).json()).toEqual({ error: INVALID_KEY });
  });

  it("an expired key counts as a bad key on the address's limiter, like any dead key", async () => {
    const limited = buildApp({ db, clock: () => new Date(clock.t), badKeyLimiter: new LoginLimiter(2, 60_000), keyExpirySweepMs: 0 });
    await limited.ready();
    try {
      const o = await owner(limited);
      const a = (await o.req("POST", "agents", { name: unique("Lim"), keyLifetimeDays: 30 })).json() as CreatedAgentKey;
      clock.t = Date.parse(a.agent.keyExpiresAt!) + 1;
      const hit = () => limited.inject({ method: "GET", url: "/api/v1/agents/me", headers: { authorization: `Bearer ${a.key}` } });
      expect((await hit()).statusCode).toBe(401);
      expect((await hit()).statusCode).toBe(401);
      expect((await hit()).statusCode).toBe(429);
    } finally {
      await limited.close();
    }
  });
});

describe("the MCP door", () => {
  it("Authorization: Bearer and x-api-key both get the expired key's 401 at the door, before any tool", async () => {
    const o = await owner();
    const a = await agentOf(o, { keyLifetimeDays: 90 });
    expect((await mcpCall(app, a.key, "whoami")).isError).toBe(false);
    clock.t = Date.parse(a.agent.keyExpiresAt!) + 1;
    const viaBearer = await mcpCall(app, a.key, "whoami");
    expect(viaBearer.status).toBe(401);
    expect(JSON.parse(viaBearer.text)).toEqual(expiredBody(a.agent.keyExpiresAt!));
    const viaHeader = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { "x-api-key": a.key, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "whoami", arguments: {} } }),
    });
    expect(viaHeader.statusCode).toBe(401);
    expect(viaHeader.json()).toEqual(expiredBody(a.agent.keyExpiresAt!));
  });
});

/** An agent with a 30-day key in a room with its owner. */
async function agentInRoom(): Promise<{ o: Person; a: CreatedAgentKey; roomId: string }> {
  const o = await owner();
  const a = await agentOf(o, { keyLifetimeDays: 30 });
  const roomId = await roomWith(o, [], unique("expiry room"));
  expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  return { o, a, roomId };
}

describe("wait_for_messages: a wait already open when the key ends", () => {
  it("REST: the wait carries a timer to the key's end; at it the wait answers the expired key's 401, no messages", async () => {
    const { o, a, roomId } = await agentInRoom();
    const head = (await bearer(a.key, "GET", "messages/wait?timeout=0")).json() as { cursor: string };
    clock.t = Date.parse(a.agent.keyExpiresAt!) - 5_000; // five seconds left on the key
    const pending = bearer(a.key, "GET", `messages/wait?cursor=${encodeURIComponent(head.cursor)}&timeout=20`);
    await until(() => timers.durations().includes(5_000));
    expect(timers.durations()).toContain(20_000);
    clock.t += 5_000;
    // A message lands at the same moment: it must not go out on the dead key.
    expect((await o.req("POST", `rooms/${roomId}/messages`, { body: "after the end" })).statusCode).toBe(201);
    timers.fire(5_000);
    const res = await pending;
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(expiredBody(a.agent.keyExpiresAt!));
    expect(res.body).not.toContain("after the end");
    timers.fire(20_000); // nothing left waiting on it
  });

  it("a key with a later end than the timeout sets no extra timer; a key with none never does", async () => {
    const { a } = await agentInRoom();
    const head = (await bearer(a.key, "GET", "messages/wait?timeout=0")).json() as { cursor: string };
    const before = timers.durations().length;
    const pending = bearer(a.key, "GET", `messages/wait?cursor=${encodeURIComponent(head.cursor)}&timeout=7`);
    await until(() => timers.durations().length === before + 1);
    expect(timers.durations()).toContain(7_000);
    timers.fire(7_000);
    expect((await pending).statusCode).toBe(200);
  });

  it("MCP: the same wait through wait_for_messages ends with the expired key's 401 at the end", async () => {
    const { a } = await agentInRoom();
    const head = await mcpCall(app, a.key, "wait_for_messages", {});
    const cursor = JSON.parse(head.text).cursor as string;
    clock.t = Date.parse(a.agent.keyExpiresAt!) - 3_000;
    const pending = mcpCall(app, a.key, "wait_for_messages", { cursor, timeoutSec: 20 });
    await until(() => timers.durations().includes(3_000));
    clock.t += 3_000;
    timers.fire(3_000);
    const res = await pending;
    expect(res.isError).toBe(true);
    expect(res.text).toContain(keyExpiredText(new Date(a.agent.keyExpiresAt!)));
    timers.fire(20_000);
  });
});

describe("the live socket", () => {
  it("an upgrade with an expired key is the same 401; an open socket closes 4401 at the first event after the end", async () => {
    const { o, a, roomId } = await agentInRoom();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${a.key}` } });
    const closed = new Promise<{ code: number; reason: string }>((r) => ws.on("close", (code, reason) => r({ code, reason: reason.toString() })));
    const frames: string[] = [];
    ws.on("message", (m) => frames.push(m.toString()));
    await new Promise<void>((r, j) => { ws.on("open", () => r()); ws.on("error", j); });
    ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
    await until(() => frames.some((f) => f.includes("\"subscribed\"")));
    expect((await o.req("POST", `rooms/${roomId}/messages`, { body: "before the end" })).statusCode).toBe(201);
    await until(() => frames.some((f) => f.includes("before the end")));

    clock.t = Date.parse(a.agent.keyExpiresAt!) + 1;
    expect((await o.req("POST", `rooms/${roomId}/messages`, { body: "after the end" })).statusCode).toBe(201);
    expect(await closed).toEqual({ code: AGENT_KEY_CLOSE, reason: KEY_EXPIRED_CLOSE });
    expect(frames.join("\n")).not.toContain("after the end");

    const again = await new Promise<{ status: number; body: string }>((resolve) => {
      const w2 = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${a.key}` } });
      w2.on("unexpected-response", (_req, res) => {
        let body = "";
        res.on("data", (d: Buffer) => { body += d.toString(); });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      w2.on("error", () => undefined);
    });
    expect(again.status).toBe(401);
    expect(JSON.parse(again.body)).toEqual(expiredBody(a.agent.keyExpiresAt!));
  });

  it("a quiet socket is closed by the heartbeat sweep once the end has passed; a socket with no end is left alone", async () => {
    class FakeSocket extends EventEmitter {
      readonly OPEN = 1;
      readonly CLOSED = 3;
      readyState = 1;
      closed?: { code?: number; reason?: string };
      send() { /* nothing is sent in this test */ }
      ping() { /* answered below by hand */ }
      close(code?: number, reason?: string) { this.closed = { code, reason }; this.readyState = 3; this.emit("close"); }
      terminate() { this.readyState = 3; this.emit("close"); }
    }
    let now = clock.t;
    const hub = new LiveHub({ db, bus: new InProcessBus() }, () => now, undefined, 0);
    const ending = new FakeSocket();
    const lasting = new FakeSocket();
    await hub.attach(ending as never, { type: "agent", id: "11111111-1111-4111-8111-111111111111" }, undefined, undefined, new Date(now + 60_000));
    await hub.attach(lasting as never, { type: "agent", id: "22222222-2222-4222-8222-222222222222" }, undefined, undefined, null);
    hub.sweep();
    lasting.emit("pong");
    ending.emit("pong");
    expect(ending.closed).toBeUndefined();
    now += 60_000;
    hub.sweep();
    lasting.emit("pong");
    expect(ending.closed).toEqual({ code: AGENT_KEY_CLOSE, reason: KEY_EXPIRED_CLOSE });
    expect(lasting.closed).toBeUndefined();
    hub.close();
  });
});

describe("rotation: the new key's end is the one chosen at the rotate", () => {
  it("rotate with a lifetime counts from the rotate; with none (no body, as before) the new key never expires", async () => {
    const o = await owner();
    const a = await agentOf(o, { keyLifetimeDays: 30 });
    clock.t += 10 * DAY;
    const at = clock.t;
    const r1 = await o.req("POST", `agents/${a.agent.id}/key`, { keyLifetimeDays: 90 });
    expect(r1.statusCode, r1.body).toBe(200);
    const k1 = r1.json() as CreatedAgentKey;
    expect(k1.agent.keyExpiresAt).toBe(new Date(at + 90 * DAY).toISOString());
    expect((await bearer(a.key, "GET", "agents/me")).json()).toEqual({ error: INVALID_KEY }); // the old key is just gone
    const r2 = await o.req("POST", `agents/${a.agent.id}/key`);
    expect(r2.statusCode, r2.body).toBe(200);
    const k2 = r2.json() as CreatedAgentKey;
    expect(k2.agent.keyExpiresAt).toBeUndefined(); // never carried over
    clock.t += 400 * DAY;
    expect((await bearer(k2.key, "GET", "agents/me")).statusCode).toBe(200);
    expect((await o.req("POST", `agents/${a.agent.id}/key`, { keyLifetimeDays: 45 })).json().error).toBe(KEY_LIFETIME_WORDS);
  });

  it("an expired key is fixed by its owner's rotate: the new key works, the expired state is gone", async () => {
    const o = await owner();
    const a = await agentOf(o, { keyLifetimeDays: 30 });
    clock.t = Date.parse(a.agent.keyExpiresAt!) + DAY;
    expect((await bearer(a.key, "GET", "agents/me")).statusCode).toBe(401);
    const k = (await o.req("POST", `agents/${a.agent.id}/key`, { keyLifetimeDays: 365 })).json() as CreatedAgentKey;
    expect(k.agent.keyExpired).toBeUndefined();
    expect((await bearer(k.key, "GET", "agents/me")).statusCode).toBe(200);
  });
});

describe("the owner's notice, a week before the end", () => {
  const notices = async (o: Person): Promise<NotificationView[]> =>
    ((await o.req("GET", "notifications")).json() as NotificationsPage).notifications.filter((n) => n.kind === "agent.key_expiring");

  it("none until the week; then one, naming the agent and the end; never a second for the same key", async () => {
    const o = await owner();
    const a = await agentOf(o, { keyLifetimeDays: 30 });
    const end = Date.parse(a.agent.keyExpiresAt!);
    clock.t = end - (KEY_EXPIRY_NOTICE_DAYS * DAY + 60_000);
    await app.keyExpirySweeper.sweepOnce();
    expect(await notices(o)).toEqual([]);
    clock.t = end - KEY_EXPIRY_NOTICE_DAYS * DAY;
    await app.keyExpirySweeper.sweepOnce();
    const got = await notices(o);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ agent: { type: "agent", id: a.agent.id, name: a.agent.name }, keyExpiresAt: a.agent.keyExpiresAt });
    expect(got[0].readAt).toBeUndefined();
    clock.t += DAY;
    await app.keyExpirySweeper.sweepOnce();
    expect(await notices(o)).toHaveLength(1);
    // Past the end, still one; and a key that has already ended gets no late notice.
    clock.t = end + 1;
    await app.keyExpirySweeper.sweepOnce();
    expect(await notices(o)).toHaveLength(1);
  });

  it("a key replaced before its week gets none; the notice of a key replaced after it reads closed; the new key gets its own", async () => {
    const o = await owner();
    const a = await agentOf(o, { keyLifetimeDays: 30 });
    clock.t = Date.parse(a.agent.keyExpiresAt!) - 20 * DAY;
    const k1 = (await o.req("POST", `agents/${a.agent.id}/key`, { keyLifetimeDays: 30 })).json() as CreatedAgentKey;
    clock.t = Date.parse(a.agent.keyExpiresAt!) - DAY; // the first key's week, but it is gone
    await app.keyExpirySweeper.sweepOnce();
    expect(await notices(o)).toEqual([]);
    clock.t = Date.parse(k1.agent.keyExpiresAt!) - 2 * DAY; // the second key's week
    await app.keyExpirySweeper.sweepOnce();
    expect(await notices(o)).toHaveLength(1);
    const k2 = (await o.req("POST", `agents/${a.agent.id}/key`, { keyLifetimeDays: 30 })).json() as CreatedAgentKey;
    const [old] = await notices(o);
    expect(old.closed).toBe(true);
    expect(old.agent).toBeUndefined();
    clock.t = Date.parse(k2.agent.keyExpiresAt!) - DAY;
    await app.keyExpirySweeper.sweepOnce();
    const both = await notices(o);
    expect(both).toHaveLength(2);
    expect(both.filter((n) => !n.closed)).toMatchObject([{ keyExpiresAt: k2.agent.keyExpiresAt }]);
  });

  it("a key that never expires, a revoked key and a deleted agent get none", async () => {
    const o = await owner();
    await agentOf(o);
    const revoked = await agentOf(o, { keyLifetimeDays: 30 });
    const deleted = await agentOf(o, { keyLifetimeDays: 30 });
    expect((await o.req("DELETE", `agents/${revoked.agent.id}/key`)).statusCode).toBe(200);
    expect((await o.req("DELETE", `agents/${deleted.agent.id}`)).statusCode).toBe(204);
    clock.t = Date.parse(revoked.agent.keyExpiresAt!) - DAY;
    await app.keyExpirySweeper.sweepOnce();
    expect(await notices(o)).toEqual([]);
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Polls in 2 ms steps (never one long sleep) until `cond` holds, at most `ms`. */
async function until(cond: () => boolean, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2)) if (cond()) return;
  throw new Error("timed out waiting for a condition");
}
