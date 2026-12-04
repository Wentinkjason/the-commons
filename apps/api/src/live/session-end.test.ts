// A websocket lives no longer than the session that opened it.
// WHY: the hub authenticates once, at the upgrade. Before this repair a socket kept streaming room events and the
// S5 user channel (mention excerpts, room names) after POST /auth/logout and past the session's expiry, e.g. a tab
// left open on a shared machine after signing out in another tab. Now each socket remembers its session: logout
// closes that session's sockets (through the bus, so every API process hears it), and a socket whose session has
// expired is closed instead of being sent anything (it reconnects and re-authenticates if the session slid).
// Works when: these tests pass (real ws client for logout; a fake socket and clock for expiry).
// Stale when: sessions stop being cookie rows with a fixed expires_at (e.g. revocable tokens checked per event),
// or agents connect here with keys (Phase 2) and need their own end-of-credential rule.
import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { SESSION_COOKIE, type ServerEvent } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { createSession, sessionKey } from "../accounts/sessions.js";
import { InProcessBus } from "./bus.js";
import { CLOSE_GRACE_MS, LiveHub } from "./hub.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let wsUrl: string;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a socket ends with its session", () => {
  it("POST /auth/logout closes that session's sockets, and nothing more reaches them", async () => {
    const ann = await person(app, "Ann Poster");
    const bob = await person(app, "Bob Leaving");
    const roomId = await roomWith(ann, [bob]);

    const open = (sid: string) =>
      new Promise<{ ws: WebSocket; got: any[]; closed: Promise<number> }>((resolve, reject) => {
        const ws = new WebSocket(wsUrl, { headers: { cookie: `${SESSION_COOKIE}=${sid}` } });
        const got: any[] = [];
        const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
        ws.on("message", (raw) => got.push(JSON.parse(raw.toString())));
        ws.on("error", reject);
        ws.on("open", () => resolve({ ws, got, closed }));
      });
    const b1 = await open(bob.sid);
    b1.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
    await sleep(100);
    expect(b1.got.some((m) => m.op === "subscribed" && m.roomIds.includes(roomId))).toBe(true);

    const out = await bob.req("POST", "auth/logout");
    expect(out.statusCode).toBe(204);
    expect((await bob.req("GET", "me")).statusCode).toBe(401);

    const code = await Promise.race([b1.closed, sleep(1000).then(() => -1)]);
    expect(code).toBe(4001);

    const before = b1.got.length;
    expect((await ann.req("POST", `rooms/${roomId}/messages`, { body: "@Bob Leaving secret after you logged out" })).statusCode).toBe(201);
    await sleep(200);
    expect(b1.got.slice(before)).toEqual([]);
    expect(JSON.stringify(b1.got)).not.toContain("secret after you logged out");
  });
});

// ---------------------------------------------------------------- expiry (unit: fake socket, fake clock)

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  readyState = 1;
  sent: any[] = [];
  closedWith?: number;
  terminated = false;
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close(code?: number) { this.closedWith = code; this.readyState = 3; this.emit("close"); }
  terminate() { this.terminated = true; this.readyState = 3; this.emit("close"); }
}

// 2026-12-04: attach reads a person's session again once the socket is in the set (live/attach-after-logout.test.ts),
// so these sockets carry real sessions (a sign-up's, its stored key) and each test waits for attach before publishing.
// The hub's clock here is fake and early; the sessions' rows expire 30 days from the real now, so they read as live,
// and the expiry these tests move past is the one handed to attach.
describe("an expired session's socket gets nothing and is closed", () => {
  it("room events and user-channel events stop at expiresAt", async () => {
    const bus = new InProcessBus();
    let now = 1_000;
    const hub = new LiveHub({ db: db, bus }, () => now);
    const sock = new FakeSocket();
    const p = await person(app, "Expiring");
    const me = { type: "user" as const, id: p.id };
    await hub.attach(sock as never, me, { id: sessionKey(p.sid), expiresAt: new Date(2_000) });
    const roomId = "22222222-2222-4222-8222-222222222222";
    const ev = (event: ServerEvent["event"], data: unknown): ServerEvent => ({ event, roomId, data, at: new Date(now).toISOString() });

    bus.publish(ev("member.joined", { ...me })); // own member.joined subscribes the socket (S4), no DB needed
    bus.publish(ev("message.created", { body: "before expiry" }));
    bus.publishToUser(me.id, ev("notification.created", { excerpt: "before expiry" }));
    // Test crew run 2 (R4): the hub says it subscribed the socket ({op:"subscribed", auto:true}) before the event.
    expect(sock.sent.map((m) => m.event ?? m.op)).toEqual(["subscribed", "member.joined", "message.created", "notification.created"]);

    now = 2_000;
    bus.publish(ev("message.created", { body: "after expiry" }));
    bus.publishToUser(me.id, ev("notification.created", { excerpt: "after expiry" }));
    expect(sock.sent).toHaveLength(4);
    expect(sock.closedWith).toBe(4001);
    expect(hub.connectionCount).toBe(0);
    hub.close();
  });

  it("dropSession closes only that session's sockets", async () => {
    const bus = new InProcessBus();
    const hub = new LiveHub({ db: db, bus }, () => 0);
    const p = await person(app, "Two Tabs");
    const me = { type: "user" as const, id: p.id };
    const second = await createSession(db, p.id); // a second sign-in of the same person
    const a = new FakeSocket();
    const b = new FakeSocket();
    await hub.attach(a as never, me, { id: sessionKey(p.sid), expiresAt: new Date(10_000) });
    await hub.attach(b as never, me, { id: second.key, expiresAt: new Date(10_000) });
    bus.publishSessionEnded(sessionKey(p.sid));
    expect(a.closedWith).toBe(4001);
    expect(b.closedWith).toBeUndefined();
    bus.publishToUser(me.id, { event: "notification.created", roomId: "", data: {}, at: "" });
    expect(a.sent).toHaveLength(0);
    expect(b.sent).toHaveLength(1);
    hub.close();
  });

  // Test crew run 1, bug 19: a client that ignores the close frame used to keep a working socket until the ws
  // library's own 30 s close timer. Real-socket version: live/test-crew-ws.test.ts.
  it("an ended socket's frames are ignored at once, and one that won't close is cut off after CLOSE_GRACE_MS", async () => {
    class StubbornSocket extends FakeSocket {
      close(code?: number) { this.closedWith = code; } // never closes
    }
    const bus = new InProcessBus();
    const published: ServerEvent[] = [];
    bus.subscribe((e) => published.push(e));
    const hub = new LiveHub({ db: db, bus }, () => 0);
    const p = await person(app, "Stubborn");
    const me = { type: "user" as const, id: p.id };
    const roomId = "55555555-5555-4555-8555-555555555555";
    const sock = new StubbornSocket();
    await hub.attach(sock as never, me, { id: sessionKey(p.sid), expiresAt: new Date(10_000) });
    bus.publish({ event: "member.joined", roomId, data: { ...me }, at: "" }); // subscribes the socket (S4)
    expect(sock.sent).toHaveLength(2); // run 2 (R4): the auto `subscribed`, then the event

    bus.publishSessionEnded(sessionKey(p.sid));
    expect(sock.closedWith).toBe(4001);
    expect(sock.readyState).toBe(1); // still open: it ignored the close
    sock.emit("message", Buffer.from(JSON.stringify({ op: "typing", roomId })));
    sock.emit("message", Buffer.from(JSON.stringify({ op: "subscribe", roomIds: [roomId] })));
    await sleep(100);
    expect(published.filter((e) => e.event === "typing")).toEqual([]);
    expect(sock.sent).toHaveLength(2); // no ack, no error, nothing more

    await sleep(CLOSE_GRACE_MS + 100);
    expect(sock.terminated).toBe(true);
    hub.close();
  });
});
