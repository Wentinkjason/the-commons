// What: outside review 2026-12-02, H3: the socket cap and frame budget agents had, now for people too, plus one cap on
// every socket of the process. A person may hold SOCKETS_PER_PERSON open sockets (the newest past it is closed
// PERSON_LIMIT_CLOSE with a reason; the open ones are untouched); the process holds at most MAX_SOCKETS (the newest
// past it is closed HUB_FULL_CLOSE); a person's frames, summed over all their sockets, are at most PERSON_FRAMES_MAX in
// PERSON_FRAMES_WINDOW_MS (the socket that sends one more is ended PERSON_LIMIT_CLOSE).
// Why: one signed-in person could open unlimited /ws connections and stream subscribe frames (each a database query
// of up to 200 rooms) on all of them at once, enough to hold the whole pool of 10 connections and starve the API.
// How to tell it works: every test here passes (fake sockets and a fake clock against the hub; real `ws` clients on an
// ephemeral port for the app's wiring). The cap and budget tests failed on deb4e9d (no such limits).
// Stale when: the web client starts sending more frames per click or per reconnect (re-measure the budget's headroom,
// hub.ts PERSON_FRAMES_MAX), or several API processes run (the counts are per process).
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "./bus.js";
import {
  HUB_FULL, HUB_FULL_CLOSE, LiveHub, MAX_SOCKETS, PERSON_FLOOD, PERSON_FRAMES_MAX, PERSON_FRAMES_WINDOW_MS,
  PERSON_LIMIT_CLOSE, SOCKETS_PER_PERSON, tooManyPersonSockets, type LiveLimits,
} from "./hub.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 1;
  sent: any[] = [];
  closedWith?: { code?: number; reason?: string };
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close(code?: number, reason?: string) { this.closedWith = { code, reason }; this.readyState = 3; this.emit("close"); }
  terminate() { this.readyState = 3; this.emit("close"); }
  ping() { /* the heartbeat is off in these hubs */ }
  frame(o: unknown) { this.emit("message", Buffer.from(JSON.stringify(o))); }
}

const user = (n: number) => ({ type: "user" as const, id: `11111111-1111-4111-8111-${String(n).padStart(12, "0")}` });
const agent = (n: number) => ({ type: "agent" as const, id: `33333333-3333-4333-8333-${String(n).padStart(12, "0")}` });
/** No database: every frame these tests send is an unsubscribe, which never queries. */
function hubWith(limits: Partial<LiveLimits>, now: () => number = Date.now) {
  return new LiveHub({ db: {} as never, bus: new InProcessBus() } as never, now, undefined, 0, limits);
}
function open(hub: LiveHub, actor: { type: "user" | "agent"; id: string }) {
  const s = new FakeSocket();
  hub.attach(s as never, actor);
  return s;
}
const unsub = { op: "unsubscribe", roomIds: [] };

describe("H3: the defaults", () => {
  it("12 sockets per person, 2000 per process, and a frame budget far above what the web client sends", () => {
    expect(SOCKETS_PER_PERSON).toBe(12);
    expect(MAX_SOCKETS).toBe(2000);
    // Measured from apps/web/src/api/client.ts LiveSocket (see hub.ts PERSON_FRAMES_MAX): a room click in a person's
    // 1000 rooms is at most 2 * ceil(1000 / 200) + 4 = 14 frames; 3 clicks a second for the whole window is 420.
    expect(PERSON_FRAMES_MAX / (PERSON_FRAMES_WINDOW_MS / 1000)).toBeGreaterThanOrEqual(100);
    expect(PERSON_FRAMES_MAX).toBeGreaterThan(420 * 2);
  });
});

describe("H3: sockets per person", () => {
  it("the newest past the cap is closed with the code and why; the open ones and other people are untouched", async () => {
    const hub = hubWith({ socketsPerPerson: 2 });
    const a1 = open(hub, user(1));
    const a2 = open(hub, user(1));
    const a3 = open(hub, user(1));
    expect(a3.closedWith).toEqual({ code: PERSON_LIMIT_CLOSE, reason: tooManyPersonSockets(2) });
    expect(a1.closedWith).toBeUndefined();
    expect(a2.closedWith).toBeUndefined();
    expect(hub.connectionCount).toBe(2);
    // The two open ones still work.
    a1.frame(unsub);
    a2.frame(unsub);
    await sleep(5);
    expect(a1.sent).toEqual([{ op: "unsubscribed", roomIds: [] }]);
    expect(a2.sent).toEqual([{ op: "unsubscribed", roomIds: [] }]);
    // Somebody else is not counted against Alice; nor are agents (they have their own cap).
    expect(open(hub, user(2)).closedWith).toBeUndefined();
    expect(open(hub, agent(1)).closedWith).toBeUndefined();
    // One of Alice's closes: a new one opens.
    a1.close();
    expect(open(hub, user(1)).closedWith).toBeUndefined();
    hub.close();
  });
});

describe("H3: sockets per process", () => {
  it("past MAX_SOCKETS the newest socket of anyone (person or agent) is closed HUB_FULL_CLOSE", () => {
    const hub = hubWith({ maxSockets: 2 });
    const s1 = open(hub, user(1));
    const s2 = open(hub, user(2));
    const s3 = open(hub, user(3));
    const s4 = open(hub, agent(1));
    expect(s3.closedWith).toEqual({ code: HUB_FULL_CLOSE, reason: HUB_FULL });
    expect(s4.closedWith).toEqual({ code: HUB_FULL_CLOSE, reason: HUB_FULL });
    expect(s1.closedWith).toBeUndefined();
    expect(s2.closedWith).toBeUndefined();
    expect(hub.connectionCount).toBe(2);
    s1.close();
    expect(open(hub, user(3)).closedWith).toBeUndefined();
    hub.close();
  });
});

describe("H3: a person's frame budget, summed over their sockets", () => {
  it("one frame past it ends the socket that sent it; the window passing lets them send again", async () => {
    let now = 1_000;
    const hub = hubWith({ personFramesMax: 5, personFramesWindowMs: 1_000 }, () => now);
    const a1 = open(hub, user(1));
    const a2 = open(hub, user(1));
    const b = open(hub, user(2));
    for (let i = 0; i < 3; i++) a1.frame(unsub);
    for (let i = 0; i < 2; i++) a2.frame(unsub); // 5: the budget, all answered
    for (let i = 0; i < 5; i++) b.frame(unsub); // Bob's budget is his own
    await sleep(5);
    expect(a1.sent).toHaveLength(3);
    expect(a2.sent).toHaveLength(2);
    expect(b.sent).toHaveLength(5);
    a1.frame(unsub); // the 6th in the window
    expect(a1.closedWith).toEqual({ code: PERSON_LIMIT_CLOSE, reason: PERSON_FLOOD });
    expect(a2.closedWith).toBeUndefined(); // the other socket stays open
    expect(b.closedWith).toBeUndefined();
    now += 1_000; // a new window
    a2.frame(unsub);
    await sleep(5);
    expect(a2.sent).toHaveLength(3);
    expect(a2.closedWith).toBeUndefined();
    hub.close();
  });

  it("an honest worst case stays inside the default budget: 12 tabs reconnect in 1000 rooms, then 30 room clicks", async () => {
    let now = 1_000;
    const hub = hubWith({}, () => now);
    const tabs = Array.from({ length: SOCKETS_PER_PERSON }, () => open(hub, user(1)));
    for (const t of tabs) for (let i = 0; i < 5; i++) t.frame(unsub); // ceil(1000 / 200) subscribe chunks each
    for (let click = 0; click < 30; click++) {
      for (let i = 0; i < 14; i++) tabs[0]!.frame(unsub);
      await sleep(1); // clicks are apart in time (all 420 at once would trip MAX_QUEUED_FRAMES, a different rule)
    }
    await sleep(20);
    expect(tabs[0]!.sent).toHaveLength(5 + 30 * 14);
    expect(tabs.every((t) => t.closedWith === undefined)).toBe(true);
    hub.close();
  });
});

// ---------------------------------------------------------------- the app's wiring (real sockets)

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, liveLimits: { socketsPerPerson: 2 } });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

interface Client { ws: WebSocket; received: any[]; closed: Promise<{ code: number; reason: string }> }
function connect(p: Person): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
    const received: any[] = [];
    const closed = new Promise<{ code: number; reason: string }>((r) => ws.on("close", (code, reason) => r({ code, reason: reason.toString() })));
    ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
    ws.on("error", reject);
    ws.on("open", () => resolve({ ws, received, closed }));
  });
}
async function waitFor(pred: () => boolean, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (pred()) return true;
  return pred();
}

describe("H3 through the app: buildApp's liveLimits reach the hub", () => {
  it("a person's third socket (cap 2) is closed PERSON_LIMIT_CLOSE with the reason; the first two keep streaming", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const c1 = await connect(a);
    const c2 = await connect(a);
    const c3 = await connect(a);
    expect(await c3.closed).toEqual({ code: PERSON_LIMIT_CLOSE, reason: tooManyPersonSockets(2) });
    for (const c of [c1, c2]) c.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
    expect(await waitFor(() => [c1, c2].every((c) => c.received.some((m) => m.op === "subscribed" && m.roomIds[0] === roomId)))).toBe(true);
    expect((await a.req("POST", `rooms/${roomId}/messages`, { body: "still live" })).statusCode).toBe(201);
    expect(await waitFor(() => [c1, c2].every((c) => c.received.some((m) => m.data?.body === "still live")))).toBe(true);
    c1.ws.close();
    c2.ws.close();
  });
});
