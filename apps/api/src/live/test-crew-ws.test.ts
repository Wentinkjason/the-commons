// Test crew run 1, websocket side (docs/testlab/2026-12-01-run1.json bugs 12, 13, 19, 20, 21, 22, 23), each from
// the report's own repro.
// WHY: the hub handled each frame as its own un-awaited async call, so a subscribe (which waits on a membership
// query) was overtaken by the unsubscribe or typing sent right after it; a logged-out socket that ignored the close
// frame could still relay typing for ~30 s; typing carried a name cached at connect; a new DM's opener never heard
// the other person's member.joined; a JSON `null` frame was "Internal error"; and the spec and code disagreed on
// whether message.deleted carries reactions.
// Works when: every test here passes (real `ws` clients on an ephemeral port; a raw TCP client for the one that
// must ignore the close frame, which the `ws` library always answers).
// Stale when: the socket protocol changes (new ops, acks or close codes), sessions stop being cookie rows, or the
// hub moves behind a multi-process bus (then frame order and the close grace need re-checking per process).
import net from "node:net";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";

let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
let wsUrl: string;
beforeAll(async () => {
  const t = await testDb();
  close = t.close;
  app = buildApp({ db: t.db });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
  wsUrl = `ws://127.0.0.1:${port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UP = (id: string) => id.toUpperCase();

interface Client {
  ws: WebSocket;
  received: any[];
  send: (o: unknown) => void;
  sendRaw: (s: string) => void;
  next: (p: (m: any) => boolean, ms?: number) => Promise<any>;
  close: () => void;
}

function connect(p: Person): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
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
        send: (o) => ws.send(JSON.stringify(o)),
        sendRaw: (s) => ws.send(s),
        next: (pred, ms = 1500) => {
          const hit = received.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const w = { pred, resolve: (m: any) => { clearTimeout(t); res(m); } };
            const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
            waiters.push(w);
          });
        },
        close: () => ws.close(),
      }),
    );
  });
}

/** Write several frames in ONE TCP write, the way the crew's repro did (socket cork). */
function burst(c: Client, frames: unknown[]) {
  const sock = (c.ws as unknown as { _socket: net.Socket })._socket;
  sock.cork();
  for (const f of frames) c.send(f);
  sock.uncork();
}

const isAck = (m: any) => typeof m.op === "string";

// ---------------------------------------------------------------- bug 12: frames take effect in the order sent

describe("bug 12: one socket's frames are handled strictly in order", () => {
  it("subscribe then unsubscribe in one write leaves the socket unsubscribed, with the acks in order", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const cb = await connect(b);
    try {
      burst(cb, [{ op: "subscribe", roomIds: [roomId] }, { op: "unsubscribe", roomIds: [roomId] }]);
      await cb.next((m) => m.op === "unsubscribed");
      await sleep(150);
      expect(cb.received.filter(isAck).map((m) => m.op)).toEqual(["subscribed", "unsubscribed"]);
      expect((await a.req("POST", `rooms/${roomId}/messages`, { body: "after unsubscribe" })).statusCode).toBe(201);
      await sleep(200);
      expect(cb.received.some((m) => m.event === "message.created")).toBe(false);
    } finally {
      cb.close();
    }
  });

  it("a burst of mixed ops: every ack in send order, and the final subscriptions are what the last ops said", async () => {
    const a = await person(app);
    const b = await person(app);
    const r1 = await roomWith(a, [b], "one");
    const r2 = await roomWith(a, [b], "two");
    const ca = await connect(a);
    const cb = await connect(b);
    try {
      ca.send({ op: "subscribe", roomIds: [r1, r2] });
      await ca.next((m) => m.op === "subscribed");
      burst(cb, [
        { op: "subscribe", roomIds: [r1] },
        { op: "unsubscribe", roomIds: [r1] },
        { op: "subscribe", roomIds: [r2] },
        { op: "typing", roomId: r2 }, // right after its subscribe: accepted, relayed, no ack
        { op: "subscribe", roomIds: [r1] },
        { op: "unsubscribe", roomIds: [r2] },
        { op: "typing", roomId: r2 }, // after the unsubscribe: refused
        { op: "nope" },
      ]);
      await cb.next((m) => m.op === "error" && m.error === "Unknown op");
      expect(cb.received.filter(isAck)).toEqual([
        { op: "subscribed", roomIds: [r1], refused: [] },
        { op: "unsubscribed", roomIds: [r1] },
        { op: "subscribed", roomIds: [r2], refused: [] },
        { op: "subscribed", roomIds: [r1], refused: [] },
        { op: "unsubscribed", roomIds: [r2] },
        { op: "error", error: "Subscribe to a room before typing in it" },
        { op: "error", error: "Unknown op" },
      ]);
      const typing = await ca.next((m) => m.event === "typing");
      expect(typing).toMatchObject({ roomId: r2, data: { actor: { id: b.id } } });

      // Final state: in r1, not in r2.
      await a.req("POST", `rooms/${r1}/messages`, { body: "in one" });
      await a.req("POST", `rooms/${r2}/messages`, { body: "in two" });
      await cb.next((m) => m.event === "message.created" && m.data.body === "in one");
      await sleep(200);
      expect(cb.received.filter((m) => m.event === "message.created").map((m) => m.roomId)).toEqual([r1]);
    } finally {
      ca.close();
      cb.close();
    }
  });
});

// ---------------------------------------------------------------- bug 13: room ids in any case

describe("bug 13: an UPPERCASE room id is the room everywhere on the socket", () => {
  it("subscribe, typing and unsubscribe answer once, with the id echoed in canonical form; a stranger is refused alike", async () => {
    const a = await person(app);
    const b = await person(app);
    const stranger = await person(app);
    const roomId = await roomWith(a, [b]);
    const ca = await connect(a);
    const cb = await connect(b);
    const cs = await connect(stranger);
    try {
      ca.send({ op: "subscribe", roomIds: [roomId] });
      await ca.next((m) => m.op === "subscribed");
      cb.send({ op: "subscribe", roomIds: [UP(roomId)] });
      cb.send({ op: "typing", roomId: UP(roomId) });
      cb.send({ op: "unsubscribe", roomIds: [UP(roomId)] });
      await cb.next((m) => m.op === "unsubscribed");
      expect(cb.received.filter(isAck)).toEqual([
        { op: "subscribed", roomIds: [roomId], refused: [] },
        { op: "unsubscribed", roomIds: [roomId] },
      ]);
      expect((await ca.next((m) => m.event === "typing")).roomId).toBe(roomId);
      await a.req("POST", `rooms/${roomId}/messages`, { body: "after the uppercase unsubscribe" });
      await ca.next((m) => m.event === "message.created");
      await sleep(150);
      expect(cb.received.some((m) => m.event === "message.created")).toBe(false);

      cs.send({ op: "subscribe", roomIds: [UP(roomId)] });
      cs.send({ op: "subscribe", roomIds: [roomId] });
      await sleep(150);
      expect(cs.received.filter(isAck)).toEqual([
        { op: "subscribed", roomIds: [], refused: [roomId] },
        { op: "subscribed", roomIds: [], refused: [roomId] },
      ]);
    } finally {
      ca.close();
      cb.close();
      cs.close();
    }
  });
});

// ---------------------------------------------------------------- bug 19: a logged-out socket that won't close

/** A websocket client on a bare TCP socket that never answers a close frame (the `ws` client always does). */
function rawClient(sid: string): Promise<{ texts: any[]; opcodes: number[]; send: (o: unknown) => void; ended: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const sock = net.connect(port, "127.0.0.1");
    const texts: any[] = [];
    const opcodes: number[] = [];
    let buf = Buffer.alloc(0);
    let upgraded = false;
    const ended = new Promise<number>((r) => sock.on("close", () => r(Date.now() - started)));
    const send = (o: unknown) => {
      const payload = Buffer.from(JSON.stringify(o));
      if (payload.length > 125) throw new Error("raw client sends short frames only");
      const mask = crypto.randomBytes(4);
      const masked = Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]));
      sock.write(Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked]));
    };
    sock.on("error", () => { /* the server terminating us is the point */ });
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const head = buf.subarray(0, end).toString();
        if (!head.startsWith("HTTP/1.1 101")) return reject(new Error(`upgrade refused: ${head}`));
        upgraded = true;
        buf = buf.subarray(end + 4);
        resolve({ texts, opcodes, send, ended });
      }
      // Server frames are unmasked: [fin|opcode][len] (+ 2-byte extended length).
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        }
        if (buf.length < off + len) return;
        const opcode = buf[0] & 0x0f;
        opcodes.push(opcode);
        if (opcode === 1) texts.push(JSON.parse(buf.subarray(off, off + len).toString()));
        buf = buf.subarray(off + len);
      }
    });
    sock.on("connect", () => {
      sock.write(
        [
          "GET /ws HTTP/1.1",
          `Host: 127.0.0.1:${port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString("base64")}`,
          "Sec-WebSocket-Version: 13",
          `Cookie: ${SESSION_COOKIE}=${sid}`,
          "",
          "",
        ].join("\r\n"),
      );
    });
  });
}

describe("bug 19: after logout the socket's frames have no effect, and it is cut off after a short grace", () => {
  it("typing sent on a logged-out socket that ignores the close frame reaches nobody; the server drops it within ~1 s", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const ca = await connect(a);
    try {
      ca.send({ op: "subscribe", roomIds: [roomId] });
      await ca.next((m) => m.op === "subscribed");
      const raw = await rawClient(b.sid);
      raw.send({ op: "subscribe", roomIds: [roomId] });
      for (let i = 0; i < 20 && !raw.texts.some((m) => m.op === "subscribed"); i++) await sleep(25);
      expect(raw.texts).toContainEqual({ op: "subscribed", roomIds: [roomId], refused: [] });

      const loggedOutAt = Date.now();
      expect((await b.req("POST", "auth/logout")).statusCode).toBe(204);
      for (let i = 0; i < 6; i++) {
        raw.send({ op: "typing", roomId }); // throttle-free: B never typed before, so the first one would relay
        raw.send({ op: "subscribe", roomIds: [roomId] });
        await sleep(100);
      }
      expect(ca.received.some((m) => m.event === "typing")).toBe(false);
      // Nothing answered after the close frame (opcode 8): no acks for the frames above.
      expect(raw.opcodes).toContain(8);
      expect(raw.texts.filter((m) => m.op === "subscribed")).toHaveLength(1);

      const cutAfter = await Promise.race([raw.ended, sleep(4000).then(() => -1)]);
      expect(cutAfter).toBeGreaterThan(0);
      expect(Date.now() - loggedOutAt).toBeLessThan(3000);
    } finally {
      ca.close();
    }
  }, 10_000);
});

// ---------------------------------------------------------------- bug 20: typing carries the current name

describe("bug 20: typing carries the typist's current name, whatever rooms they were in when they renamed", () => {
  it("renamed in no room, then joined by invite: typing says the new name", async () => {
    const a = await person(app);
    const s = await person(app, "OldName");
    const roomId = await roomWith(a);
    const cs = await connect(s);
    const ca = await connect(a);
    try {
      expect((await s.req("PATCH", "me", { displayName: "NewName" })).statusCode).toBe(200);
      const code = (await a.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
      ca.send({ op: "subscribe", roomIds: [roomId] });
      await ca.next((m) => m.op === "subscribed");
      expect((await s.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
      await cs.next((m) => m.event === "member.joined"); // own join subscribes the socket (S4)
      cs.send({ op: "typing", roomId });
      const typing = await ca.next((m) => m.event === "typing");
      expect(typing.data.actor).toMatchObject({ id: s.id, name: "NewName" });
    } finally {
      cs.close();
      ca.close();
    }
  });

  it("renamed in no room, then made a room (no member.joined of their own): typing says the new name", async () => {
    const a = await person(app);
    const s = await person(app, "Before");
    const cs = await connect(s);
    try {
      expect((await s.req("PATCH", "me", { displayName: "After" })).statusCode).toBe(200);
      const roomId = await roomWith(s, [a]);
      const ca = await connect(a);
      try {
        ca.send({ op: "subscribe", roomIds: [roomId] });
        cs.send({ op: "subscribe", roomIds: [roomId] });
        await ca.next((m) => m.op === "subscribed");
        await cs.next((m) => m.op === "subscribed");
        cs.send({ op: "typing", roomId });
        expect((await ca.next((m) => m.event === "typing")).data.actor).toMatchObject({ id: s.id, name: "After" });
      } finally {
        ca.close();
      }
    } finally {
      cs.close();
    }
  });
});

// ---------------------------------------------------------------- bug 21: opening a DM, both sides hear both joins

describe("bug 21: opening a DM sends both member.joined events to both members' sockets", () => {
  it("opener and other person each hear both joins once, under the stored ids (the opener typed the id UPPERCASE)", async () => {
    const a = await person(app);
    const b = await person(app);
    await roomWith(a, [b]);
    const ca = await connect(a);
    const cb = await connect(b);
    try {
      const res = await a.req("POST", "dms", { userId: UP(b.id) });
      expect(res.statusCode).toBe(201);
      const dmId = res.json().id as string;
      await ca.next((m) => m.event === "member.joined" && m.data.id === b.id);
      await cb.next((m) => m.event === "member.joined" && m.data.id === a.id);
      await sleep(200);
      for (const c of [ca, cb]) {
        const joins = c.received.filter((m) => m.event === "member.joined");
        expect(joins.map((m) => m.roomId)).toEqual([dmId, dmId]);
        expect(joins.map((m) => m.data.id).sort()).toEqual([a.id, b.id].sort());
        expect(joins.every((m) => !("joins" in m))).toBe(true); // the bus routing hint never reaches a client
      }
      // Both sockets now stream the DM.
      await b.req("POST", `rooms/${dmId}/messages`, { body: "hi in the dm" });
      await ca.next((m) => m.event === "message.created" && m.data.body === "hi in the dm");
    } finally {
      ca.close();
      cb.close();
    }
  });
});

// ---------------------------------------------------------------- bug 22: malformed frames

describe("bug 22: every malformed frame gets a clean answer, never Internal error", () => {
  const table: [frame: string, answer: unknown][] = [
    ["null", { op: "error", error: "Unknown op" }],
    ["42", { op: "error", error: "Unknown op" }],
    ['"x"', { op: "error", error: "Unknown op" }],
    ["true", { op: "error", error: "Unknown op" }],
    ["[1,2]", { op: "error", error: "Unknown op" }],
    ["[]", { op: "error", error: "Unknown op" }],
    ["{}", { op: "error", error: "Unknown op" }],
    ['{"op":null}', { op: "error", error: "Unknown op" }],
    ['{"op":["subscribe"]}', { op: "error", error: "Unknown op" }],
    ['{"__proto__":{"op":"subscribe","roomIds":[]}}', { op: "error", error: "Unknown op" }],
    ["garbage", { op: "error", error: "Not JSON" }],
    ["", { op: "error", error: "Not JSON" }],
    // Test crew run 2 (R2): a subscribe frame always gets its one `subscribed`; no per-frame limit on an unsubscribe.
    ['{"op":"subscribe"}', { op: "subscribed", roomIds: [], refused: [], error: "roomIds must be an array" }],
    ['{"op":"subscribe","roomIds":null}', { op: "subscribed", roomIds: [], refused: [], error: "roomIds must be an array" }],
    ['{"op":"unsubscribe","roomIds":"x"}', { op: "error", error: "roomIds must be an array" }],
    ['{"op":"subscribe","roomIds":[null,5,{},[]]}', { op: "subscribed", roomIds: [], refused: [] }],
    ['{"op":"subscribe","roomIds":["not-a-room","\\u0000"]}', { op: "subscribed", roomIds: [], refused: ["not-a-room", "\u0000"] }],
    ['{"op":"typing"}', { op: "error", error: "Subscribe to a room before typing in it" }],
    ['{"op":"typing","roomId":null}', { op: "error", error: "Subscribe to a room before typing in it" }],
    ['{"op":"typing","roomId":{"toLowerCase":1}}', { op: "error", error: "Subscribe to a room before typing in it" }],
    ['{"op":"typing","roomId":"\\ud800"}', { op: "error", error: "Subscribe to a room before typing in it" }],
  ];

  it("answers each frame of the table with its one expected reply, in order, and keeps the socket working", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const ca = await connect(a);
    try {
      for (const [frame] of table) ca.sendRaw(frame);
      ca.send({ op: "subscribe", roomIds: [roomId] }); // still works after all that
      await ca.next((m) => m.op === "subscribed" && m.roomIds.length === 1);
      expect(ca.received).toEqual([...table.map(([, answer]) => answer), { op: "subscribed", roomIds: [roomId], refused: [] }]);
      expect(JSON.stringify(ca.received)).not.toContain("Internal error");
    } finally {
      ca.close();
    }
  });
});

// ---------------------------------------------------------------- bug 23: edited omits reactions, deleted carries []

describe("bug 23: message.edited omits reactions; message.deleted carries reactions: []", () => {
  it("matches PHASE1-SPEC S3 (a deleted message's chips must clear in a client that merges the event)", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const cb = await connect(b);
    try {
      cb.send({ op: "subscribe", roomIds: [roomId] });
      await cb.next((m) => m.op === "subscribed");
      const msg = (await a.req("POST", `rooms/${roomId}/messages`, { body: "react to me" })).json();
      expect((await b.req("PUT", `messages/${msg.id}/reactions/${encodeURIComponent("👍")}`)).statusCode).toBe(200);
      expect((await a.req("PATCH", `messages/${msg.id}`, { body: "edited" })).statusCode).toBe(200);
      const edited = await cb.next((m) => m.event === "message.edited");
      expect("reactions" in edited.data).toBe(false);
      expect((await a.req("DELETE", `messages/${msg.id}`)).statusCode).toBe(204);
      const deleted = await cb.next((m) => m.event === "message.deleted");
      expect(deleted.data).toMatchObject({ id: msg.id, deleted: true, body: "", reactions: [] });
    } finally {
      cb.close();
    }
  });
});
