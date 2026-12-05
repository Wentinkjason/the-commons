// What: the websocket side of test crew run 2 (docs/testlab/2026-12-02-run2.json bugs 4, 7, 9, 15) and the reconnect
// recheck's server items (R2: one `subscribed` per subscribe frame; R4: the hub says when a room stops and starts
// streaming on a socket because I left or joined), each from the report's own repro where it has one.
// Why: a person in more than 200 rooms got no live events (one frame of 201 ids was refused whole); a room created on
// one device never reached the creator's other sockets; GET routes other than /ws completed a websocket handshake (the
// public invite preview included, with no session and a cross-site Origin); "Too many frames" answers overtook the
// acks of earlier frames; a subscribe whose membership query failed got a bare {op:"error"} the client could not count
// off; and nothing told a client that a leave had dropped its room, so it kept calling the room live across the gap.
// How to tell it works: every test here passes (real `ws` clients and raw TCP on an ephemeral port, PGlite in memory;
// a fake socket for the failing-query case). Stale when: the socket protocol changes (acks, limits, close codes), room
// creation stops being people-only, or a second websocket route is added.
import net from "node:net";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SESSION_COOKIE, SUBSCRIBE_MAX_ROOMS, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { InProcessBus } from "./bus.js";
import { LiveHub, MAX_QUEUED_FRAMES, MAX_REFUSED_FRAMES, SUBSCRIBE_FAILED, TOO_MANY_FRAMES, TOO_MANY_ROOMS } from "./hub.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, limits: PEOPLE_UNLIMITED }); // 2026-12-05: a person in more than 200 rooms (decision 9)
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Client {
  ws: WebSocket;
  received: any[];
  send: (o: unknown) => void;
  next: (p: (m: any) => boolean, ms?: number) => Promise<any>;
  closed: Promise<number>;
}

function connect(p: Person): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () =>
      resolve({
        ws,
        received,
        closed,
        send: (o) => ws.send(JSON.stringify(o)),
        next: (pred, ms = 3000) => {
          const hit = received.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const w = { pred, resolve: (m: any) => { clearTimeout(t); res(m); } };
            const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
            waiters.push(w);
          });
        },
      }),
    );
  });
}

/** Raw TCP: send `head` and collect everything until the server closes or `ms` pass. */
function rawExchange(head: string, ms = 3000): Promise<{ text: string; closedByServer: boolean; elapsed: number }> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const s = net.connect(port, "127.0.0.1", () => s.write(head));
    let text = "";
    let done = false;
    const finish = (closedByServer: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      s.destroy();
      resolve({ text, closedByServer, elapsed: Date.now() - t0 });
    };
    s.on("data", (d) => { text += d.toString("latin1"); });
    s.on("end", () => finish(true));
    s.on("close", () => finish(true));
    s.on("error", () => finish(true));
    const timer = setTimeout(() => finish(false), ms);
  });
}

function upgradeHead(path: string, headers: Record<string, string> = {}): string {
  const lines = [
    `GET ${path} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString("base64")}`,
    "Sec-WebSocket-Version: 13",
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
  ];
  return `${lines.join("\r\n")}\r\n\r\n`;
}

async function invite(owner: Person, roomId: string): Promise<string> {
  return (await owner.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
}

// ---------------------------------------------------------------- bug 4 / R3

describe("bug 4: a person in more than 200 rooms", () => {
  it("one frame of 201 ids: the first 200 are subscribed, the last is refused with retry, and events flow", async () => {
    const a = await person(app);
    const ids: string[] = [];
    for (let i = 0; i <= SUBSCRIBE_MAX_ROOMS; i++) {
      const r = await a.req("POST", "rooms", { name: `many ${i}`, visibility: "private" });
      ids.push(r.json().id);
    }
    const ca = await connect(a);
    try {
      ca.send({ op: "subscribe", roomIds: ids });
      const ack = await ca.next((m) => m.op === "subscribed" && !m.auto);
      expect(ack).toEqual({
        op: "subscribed", roomIds: ids.slice(0, SUBSCRIBE_MAX_ROOMS), refused: [ids[SUBSCRIBE_MAX_ROOMS]],
        retry: [ids[SUBSCRIBE_MAX_ROOMS]], error: TOO_MANY_ROOMS,
      });
      expect((await a.req("POST", `rooms/${ids[0]}/messages`, { body: "live?" })).statusCode).toBe(201);
      await ca.next((m) => m.event === "message.created" && m.data.body === "live?");
      // The client asks again for what it was told to retry: that works.
      ca.send({ op: "subscribe", roomIds: [ids[SUBSCRIBE_MAX_ROOMS]] });
      await ca.next((m) => m.op === "subscribed" && m.roomIds.length === 1 && m.roomIds[0] === ids[SUBSCRIBE_MAX_ROOMS]);
      // 201 copies of one id are one room (deduplicated before the limit); an unsubscribe of 201 ids is answered whole.
      ca.send({ op: "subscribe", roomIds: Array(201).fill(ids[0]) });
      await ca.next((m) => m.op === "subscribed" && m.roomIds.length === 1 && m.roomIds[0] === ids[0] && m.refused.length === 0);
      ca.send({ op: "unsubscribe", roomIds: ids });
      const un = await ca.next((m) => m.op === "unsubscribed");
      expect(un.roomIds).toHaveLength(ids.length);
      expect(ca.received.some((m) => m.op === "error")).toBe(false);
    } finally {
      ca.ws.close();
    }
  }, 60_000);
});

// ---------------------------------------------------------------- bug 7

describe("bug 7: a room created on one device reaches the creator's other sockets", () => {
  it("the other socket is subscribed (auto ack + member.joined), then hears the invitee's join and both messages", async () => {
    const a = await person(app);
    const b = await person(app);
    const other = await connect(a); // A's second device, sends nothing
    try {
      const created = await a.req("POST", "rooms", { name: "made on device one", visibility: "private" });
      expect(created.statusCode).toBe(201);
      const rn = created.json().id as string;
      await other.next((m) => m.op === "subscribed" && m.auto === true && m.roomIds[0] === rn);
      const joined = await other.next((m) => m.event === "member.joined" && m.roomId === rn);
      expect(joined.data).toMatchObject({ type: "user", id: a.id, role: "owner" });
      expect((await b.req("POST", `invites/${await invite(a, rn)}/accept`)).statusCode).toBe(200);
      await b.req("POST", `rooms/${rn}/messages`, { body: "from B" });
      await a.req("POST", `rooms/${rn}/messages`, { body: "from A" });
      await other.next((m) => m.event === "member.joined" && m.roomId === rn && m.data.id === b.id);
      await other.next((m) => m.event === "message.created" && m.data.body === "from B");
      await other.next((m) => m.event === "message.created" && m.data.body === "from A");
      // Auto ack first, then the event: a client learns the room streams before its first event arrives.
      const i = other.received.findIndex((m) => m.op === "subscribed" && m.roomIds[0] === rn);
      const j = other.received.findIndex((m) => m.event === "member.joined" && m.roomId === rn);
      expect(i).toBeLessThan(j);
    } finally {
      other.ws.close();
    }
  });
});

// ---------------------------------------------------------------- bug 9

describe("bug 9: only /ws upgrades", () => {
  it("the public invite preview, no session: 404 { error }, no 101, the connection closed at once", async () => {
    const out = await rawExchange(upgradeHead("/api/v1/invites/nosuchcode00"));
    expect(out.text).not.toContain("101 Switching Protocols");
    expect(out.text.startsWith("HTTP/1.1 404")).toBe(true);
    expect(out.text.slice(out.text.indexOf("\r\n\r\n") + 4)).toBe(JSON.stringify({ error: "Not found" }));
    expect(out.closedByServer).toBe(true);
    expect(out.elapsed).toBeLessThan(2000);
  });

  it("signed-in routes with a cross-site Origin, and an agent's key on an agent route: 404 { error }, never 101", async () => {
    const a = await person(app);
    const cookie = `${SESSION_COOKIE}=${a.sid}`;
    for (const path of ["/api/v1/me", "/api/v1/rooms", "/api/v1/notifications", "/api/v1/health"]) {
      const out = await rawExchange(upgradeHead(path, { Cookie: cookie, Origin: "http://evil.example" }));
      expect(out.text, path).not.toContain("101 Switching Protocols");
      expect(out.text.startsWith("HTTP/1.1 404"), path).toBe(true);
      expect(out.closedByServer, path).toBe(true);
    }
    const { key } = (await a.req("POST", "agents", { name: `Upgrade Bot ${Date.now()}` })).json() as CreatedAgentKey;
    const agentOut = await rawExchange(upgradeHead("/api/v1/rooms", { Authorization: `Bearer ${key}` }));
    expect(agentOut.text.startsWith("HTTP/1.1 404")).toBe(true);
    expect(agentOut.text).toContain(JSON.stringify({ error: "Not found" }));
    // Controls: /ws still upgrades for a person; a cross-site Origin there is still 403.
    expect((await rawExchange(upgradeHead("/ws", { Cookie: cookie }), 500)).text.startsWith("HTTP/1.1 101")).toBe(true);
    expect((await rawExchange(upgradeHead("/ws", { Cookie: cookie, Origin: "http://evil.example" }))).text.startsWith("HTTP/1.1 403")).toBe(true);
  });
});

// ---------------------------------------------------------------- bug 15

describe("bug 15: more than MAX_QUEUED_FRAMES frames in one burst", () => {
  it("70 subscribes in one write: 70 answers, all `subscribed`, in send order; the last 6 refused with retry", async () => {
    const owner = await person(app);
    const b = await person(app);
    const roomId = await roomWith(owner, [b]);
    const cb = await connect(b);
    try {
      const sock = (cb.ws as unknown as { _socket: net.Socket })._socket;
      sock.cork();
      for (let i = 0; i < 70; i++) cb.send({ op: "subscribe", roomIds: [roomId] });
      sock.uncork();
      for (let tries = 0; tries < 60 && cb.received.length < 70; tries++) await sleep(50);
      expect(cb.received).toHaveLength(70);
      expect(cb.received.every((m) => m.op === "subscribed")).toBe(true);
      const accepted = cb.received.slice(0, 70 - 6);
      const refused = cb.received.slice(70 - 6);
      expect(accepted.length).toBe(MAX_QUEUED_FRAMES);
      for (const m of accepted) expect(m).toEqual({ op: "subscribed", roomIds: [roomId], refused: [] });
      for (const m of refused) expect(m).toEqual({ op: "subscribed", roomIds: [], refused: [roomId], retry: [roomId], error: TOO_MANY_FRAMES });
      // The socket works normally afterwards.
      await owner.req("POST", `rooms/${roomId}/messages`, { body: "after the burst" });
      await cb.next((m) => m.event === "message.created" && m.data.body === "after the burst");
    } finally {
      cb.ws.close();
    }
  });

  it("other ops past the limit are answered { op: error } at their turn; a flood past both limits is closed 1008", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const ca = await connect(a);
    const sock = (ca.ws as unknown as { _socket: net.Socket })._socket;
    sock.cork();
    for (let i = 0; i < MAX_QUEUED_FRAMES; i++) ca.send({ op: "subscribe", roomIds: [roomId] });
    ca.send({ op: "unsubscribe", roomIds: [roomId] }); // past the limit: refused, in its place
    sock.uncork();
    for (let tries = 0; tries < 60 && ca.received.length < MAX_QUEUED_FRAMES + 1; tries++) await sleep(50);
    expect(ca.received.at(-1)).toEqual({ op: "error", error: TOO_MANY_FRAMES });
    expect(ca.received.slice(0, -1).every((m) => m.op === "subscribed" && m.roomIds[0] === roomId)).toBe(true);

    sock.cork();
    for (let i = 0; i < MAX_QUEUED_FRAMES + MAX_REFUSED_FRAMES + 5; i++) ca.send({ op: "subscribe", roomIds: [roomId] });
    sock.uncork();
    expect(await ca.closed).toBe(1008);
  });
});

// ---------------------------------------------------------------- R4 (server half)

describe("R4: the hub says when a leave drops my room and when my rejoin subscribes it", () => {
  it("member.left, then unsubscribed {left}; nothing while out; on rejoin subscribed {auto} before member.joined", async () => {
    const owner = await person(app);
    const b = await person(app);
    const roomId = await roomWith(owner, [b]);
    const cb = await connect(b);
    try {
      cb.send({ op: "subscribe", roomIds: [roomId] });
      await cb.next((m) => m.op === "subscribed" && m.roomIds[0] === roomId);
      expect((await b.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
      await cb.next((m) => m.op === "unsubscribed" && m.left === true);
      await owner.req("POST", `rooms/${roomId}/messages`, { body: "while B was out" });
      expect((await b.req("POST", `invites/${await invite(owner, roomId)}/accept`)).statusCode).toBe(200);
      await cb.next((m) => m.event === "member.joined" && m.data.id === b.id);
      await owner.req("POST", `rooms/${roomId}/messages`, { body: "after B came back" });
      await cb.next((m) => m.event === "message.created" && m.data.body === "after B came back");
      // Every message rings (2026-12-05): B's own room line arrives on its member channel for the message after it came
      // back (and none for the one while it was out); the room events' shape is read without it.
      await cb.next((m) => m.event === "notification.created" && m.data.excerpt === "after B came back");
      const shape = cb.received.slice(1).filter((m) => m.event !== "notification.created")
        .map((m) => m.op ? `${m.op}${m.left ? ":left" : ""}${m.auto ? ":auto" : ""}` : m.event);
      expect(shape).toEqual(["member.left", "unsubscribed:left", "subscribed:auto", "member.joined", "message.created"]);
      expect(cb.received.filter((m) => m.event === "notification.created").map((m) => [m.data.kind, m.data.count])).toEqual([["message", 1]]);
      expect(JSON.stringify(cb.received)).not.toContain("while B was out");
    } finally {
      cb.ws.close();
    }
  });
});

// ---------------------------------------------------------------- R2

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  readyState = 1;
  sent: any[] = [];
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; this.emit("close"); }
  terminate() { this.close(); }
}

describe("R2: every subscribe frame gets exactly one `subscribed`", () => {
  it("the membership query fails: the rooms come back refused with retry and why, never a bare error", async () => {
    let fail = true;
    class FlakyHub extends LiveHub {
      protected override membership(actor: Parameters<LiveHub["membership"]>[0], ids: string[]) {
        return fail ? Promise.reject(new Error("connection reset")) : super.membership(actor, ids);
      }
    }
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const hub = new FlakyHub({ db, bus: new InProcessBus() }, () => 0);
    const sock = new FakeSocket();
    hub.attach(sock as never, { type: "user", id: owner.id });
    const frame = (o: unknown) => sock.emit("message", Buffer.from(JSON.stringify(o)));
    frame({ op: "subscribe", roomIds: [roomId, "not-a-room"] });
    await sleep(100);
    expect(sock.sent).toEqual([{ op: "subscribed", roomIds: [], refused: [roomId, "not-a-room"], retry: [roomId], error: SUBSCRIBE_FAILED }]);
    fail = false;
    frame({ op: "subscribe", roomIds: [roomId] });
    await sleep(100);
    expect(sock.sent[1]).toEqual({ op: "subscribed", roomIds: [roomId], refused: [] });
    hub.close();
  });
});
