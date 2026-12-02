// What: the HTTP edge against test crew run 2's repros (docs/testlab/2026-12-02-run2.json): bodies that aren't UTF-8
// (bug 1), a write whose body arrives after its session ended, and a request that never finishes arriving (bug 2),
// an empty JSON body (bug 5), 401 before 400/404 for a signed-out caller (bug 8), the validator's wording (bugs 10 and
// 18, the generic half; the form rules are in accounts/run2.test.ts), and a Host-less HTTP/1.1 request (bug 19).
// Why: each answered wrongly on the shared test server: U+FFFD stored, a logged-out person's message posted, a 400 that
// left the session signed in, a 400 that described the schema to a stranger, an empty 400 body.
// How to tell it works: every test here passes on in-memory PGlite; the timeout and Host tests listen on an ephemeral
// port of 127.0.0.1 (port 0), nothing fixed. Stale when: a route takes a non-JSON body, the auth hook moves, or Node
// changes how requestTimeout / requireHostHeader behave.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import net from "node:net";
import { PassThrough } from "node:stream";
import WebSocket from "ws";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import { messages, rooms, users } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_UTF8, NOT_UTF8_CHARSET } from "./edge.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const H = { "x-commons": "1" };
let n = 0;
const unique = (s: string) => `${s} ${++n}`;

function expectError(res: { statusCode: number; json: () => unknown }, status: number, error?: string) {
  expect(res.statusCode).toBe(status);
  const body = res.json() as Record<string, unknown>;
  expect(Object.keys(body)).toEqual(["error"]);
  expect(typeof body.error).toBe("string");
  if (error !== undefined) expect(body.error).toBe(error);
}

/** {"body":"caf<0xE9>"}: Latin-1, the bytes from the report. */
const latin1Body = Buffer.from([0x7b, 0x22, 0x62, 0x6f, 0x64, 0x79, 0x22, 0x3a, 0x22, 0x63, 0x61, 0x66, 0xe9, 0x22, 0x7d]);

describe("bug 1: JSON that isn't UTF-8 is refused at the edge, never stored with U+FFFD", () => {
  it("invalid bytes are 400 on every JSON route; a declared non-UTF-8 charset is 415; nothing is stored", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const url = `/api/v1/rooms/${roomId}/messages`;
    const send = (payload: Buffer, contentType = "application/json") =>
      app.inject({ method: "POST", url, headers: { ...H, "content-type": contentType }, cookies: { [SESSION_COOKIE]: a.sid }, payload });
    expectError(await send(latin1Body), 400, NOT_UTF8);
    expectError(await send(latin1Body, "application/json; charset=iso-8859-1"), 415, NOT_UTF8_CHARSET);
    // Raw bytes of a UTF-16 surrogate (ED A0 BD) are not UTF-8 either: they were stored as three U+FFFD.
    expectError(await send(Buffer.concat([Buffer.from('{"body":"x'), Buffer.from([0xed, 0xa0, 0xbd]), Buffer.from('"}')])), 400, NOT_UTF8);
    // ASCII-only JSON declared as Latin-1 is still refused: the declaration is what we can't honour.
    expectError(await send(Buffer.from('{"body":"plain"}'), "application/json; charset=ISO-8859-1"), 415);
    expect(await db.select().from(messages).where(eq(messages.roomId, roomId))).toHaveLength(0);

    // Other JSON routes: sign-up (display name and password), room name, profile.
    const signup = await app.inject({
      method: "POST", url: "/api/v1/auth/signup", headers: { ...H, "content-type": "application/json" },
      payload: Buffer.concat([Buffer.from(`{"email":"l1-${Date.now()}@example.test","password":"p`), Buffer.from([0xe4]), Buffer.from('sswoerd-lang","displayName":"Zo"}')]),
    });
    expectError(signup, 400, NOT_UTF8);
    const roomName = await app.inject({
      method: "POST", url: "/api/v1/rooms", headers: { ...H, "content-type": "application/json" }, cookies: { [SESSION_COOKIE]: a.sid },
      payload: Buffer.concat([Buffer.from('{"name":"M'), Buffer.from([0xfc]), Buffer.from('ller","visibility":"private"}')]),
    });
    expectError(roomName, 400, NOT_UTF8);
    const profile = await app.inject({
      method: "PATCH", url: "/api/v1/me", headers: { ...H, "content-type": "application/json" }, cookies: { [SESSION_COOKIE]: a.sid },
      payload: Buffer.concat([Buffer.from('{"displayName":"Zo'), Buffer.from([0xeb]), Buffer.from('"}')]),
    });
    expectError(profile, 400, NOT_UTF8);
    const [me] = await db.select().from(users).where(eq(users.id, a.id));
    expect(me.displayName).toBe(a.name);
  });

  it("valid UTF-8 still works: charset=utf-8 (any case), a BOM, and a literal U+FFFD the client really sent", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const url = `/api/v1/rooms/${roomId}/messages`;
    const send = (payload: Buffer, contentType = "application/json") =>
      app.inject({ method: "POST", url, headers: { ...H, "content-type": contentType }, cookies: { [SESSION_COOKIE]: a.sid }, payload });
    const ok1 = await send(Buffer.from('{"body":"café"}', "utf8"), "application/json; charset=UTF-8");
    expect(ok1.statusCode).toBe(201);
    expect(ok1.json().body).toBe("café");
    const ok2 = await send(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"body":"bom"}')]), 'application/json;charset="utf8"');
    expect(ok2.statusCode).toBe(201);
    const ok3 = await send(Buffer.from('{"body":"a � b"}', "utf8"));
    expect(ok3.statusCode).toBe(201);
    expect(ok3.json().body).toBe("a � b");
    // Bad JSON is still Fastify's 400, in { error }.
    expectError(await send(Buffer.from("{nope")), 400);
  });
});

describe("bug 5: Content-Type: application/json with no body is no body", () => {
  it("logout signs out; invites, accept, reactions, delete and leave work", async () => {
    const o = await person(app);
    const u = await person(app);
    const roomId = await roomWith(o);
    const empty = (sid: string, method: "POST" | "PUT" | "DELETE", url: string) =>
      app.inject({ method, url: `/api/v1/${url}`, headers: { ...H, "content-type": "application/json" }, cookies: { [SESSION_COOKIE]: sid } });
    const inv = await empty(o.sid, "POST", `rooms/${roomId}/invites`);
    expect(inv.statusCode, inv.body).toBe(201);
    expect((await empty(u.sid, "POST", `invites/${inv.json().code}/accept`)).statusCode).toBe(200);
    const m = (await o.req("POST", `rooms/${roomId}/messages`, { body: "react to me" })).json();
    expect((await empty(u.sid, "PUT", `messages/${m.id}/reactions/${encodeURIComponent("👍")}`)).statusCode).toBe(200);
    expect((await empty(u.sid, "DELETE", `messages/${m.id}/reactions/${encodeURIComponent("👍")}`)).statusCode).toBe(200);
    expect((await empty(o.sid, "DELETE", `messages/${m.id}`)).statusCode).toBe(204);
    expect((await empty(u.sid, "DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);

    const out = await empty(u.sid, "POST", "auth/logout");
    expect(out.statusCode).toBe(204);
    expect(out.cookies.find((c) => c.name === SESSION_COOKIE)?.value).toBe("");
    expect((await u.req("GET", "me")).statusCode).toBe(401);
    // A route that needs a body still says so, in words.
    expectError(await empty(o.sid, "POST", "rooms"), 400, "The request body must be an object");
  });
});

describe("bug 2: a write whose body arrives after the session ended is refused", () => {
  /** Starts a request whose head goes now and whose body waits for `release`. */
  function parked(sendHead: (stream: PassThrough) => ReturnType<typeof app.inject>) {
    const stream = new PassThrough();
    const pending = sendHead(stream);
    return { pending, release: (json: string) => stream.end(json) };
  }
  const tick = () => new Promise((r) => setTimeout(r, 50));

  it("a person: logout between head and body is 401 for a post, a profile save and a room create; nothing changes", async () => {
    const o = await person(app);
    const u = await person(app);
    const roomId = await roomWith(o, [u]);
    const body = JSON.stringify({ body: "sent after logout" });
    const head = (method: "POST" | "PATCH", url: string, len: number) => (stream: PassThrough) =>
      app.inject({
        method, url: `/api/v1/${url}`, cookies: { [SESSION_COOKIE]: u.sid },
        headers: { ...H, "content-type": "application/json", "content-length": String(len) }, payload: stream,
      });
    const rename = JSON.stringify({ displayName: unique("After Logout") });
    const create = JSON.stringify({ name: "after logout", visibility: "private" });
    const post = parked(head("POST", `rooms/${roomId}/messages`, Buffer.byteLength(body)));
    const patch = parked(head("PATCH", "me", Buffer.byteLength(rename)));
    const made = parked(head("POST", "rooms", Buffer.byteLength(create)));
    await tick();
    expect((await u.req("POST", "auth/logout")).statusCode).toBe(204);
    post.release(body);
    patch.release(rename);
    made.release(create);
    expectError(await post.pending, 401, "Not signed in");
    expectError(await patch.pending, 401, "Not signed in");
    expectError(await made.pending, 401, "Not signed in");
    expect(await db.select().from(messages).where(eq(messages.roomId, roomId))).toHaveLength(0);
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row.displayName).toBe(u.name);
    expect(await db.select().from(rooms).where(eq(rooms.createdBy, u.id))).toHaveLength(0);
  });

  it("a person still signed in is unaffected (the second look passes)", async () => {
    const o = await person(app);
    const roomId = await roomWith(o);
    const body = JSON.stringify({ body: "slow but fine" });
    const p = parked((stream) => app.inject({
      method: "POST", url: `/api/v1/rooms/${roomId}/messages`, cookies: { [SESSION_COOKIE]: o.sid },
      headers: { ...H, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }, payload: stream,
    }));
    await tick();
    p.release(body);
    expect((await p.pending).statusCode).toBe(201);
  });

  it("an agent: a key revoked between head and body is 401, and nothing is posted", async () => {
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("room"));
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const { agent, key } = (await p.req("POST", "agents", { name: unique("Bot") })).json() as CreatedAgentKey;
    expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
    const body = JSON.stringify({ body: "agent, after revoke" });
    const post = parked((stream) => app.inject({
      method: "POST", url: `/api/v1/rooms/${roomId}/messages`,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
      payload: stream,
    }));
    await tick();
    expect((await p.req("DELETE", `agents/${agent.id}/key`)).statusCode).toBe(200);
    post.release(body);
    expectError(await post.pending, 401, "Invalid agent key");
    expect(await db.select().from(messages).where(eq(messages.roomId, roomId))).toHaveLength(0);
  });

  it("an agent: bugs 1 and 5 hold on its key too (Latin-1 body 400, empty JSON body is no body)", async () => {
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("room"));
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const { agent, key } = (await p.req("POST", "agents", { name: unique("Bot") })).json() as CreatedAgentKey;
    expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
    const auth = { authorization: `Bearer ${key}`, "content-type": "application/json" };
    expectError(await app.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/messages`, headers: auth, payload: latin1Body }), 400, NOT_UTF8);
    const m = (await o.req("POST", `rooms/${roomId}/messages`, { body: "for the agent" })).json();
    const put = await app.inject({ method: "PUT", url: `/api/v1/messages/${m.id}/reactions/${encodeURIComponent("👍")}`, headers: auth });
    expect(put.statusCode, put.body).toBe(200);
    const leave = await app.inject({ method: "DELETE", url: `/api/v1/rooms/${roomId}/members/me`, headers: auth });
    expect(leave.statusCode, leave.body).toBe(204);
  });

  it("a request that never finishes arriving is answered 408 { error } and closed (request timeout)", async () => {
    const short = buildApp({ db, timeouts: { requestTimeoutMs: 400, checkEveryMs: 100 } });
    try {
      await short.listen({ port: 0, host: "127.0.0.1" });
      const port = (short.server.address() as net.AddressInfo).port;
      const answer = await new Promise<string>((resolve, reject) => {
        const s = net.connect(port, "127.0.0.1", () => {
          s.write(`POST /api/v1/auth/login HTTP/1.1\r\nHost: 127.0.0.1\r\nx-commons: 1\r\ncontent-type: application/json\r\ncontent-length: 50\r\n\r\n{"email":`);
        });
        let got = "";
        s.on("data", (d) => (got += d.toString("utf8")));
        s.on("close", () => resolve(got));
        s.on("error", reject);
        setTimeout(() => { s.destroy(); resolve(`no answer: ${got}`); }, 5000);
      });
      expect(answer).toMatch(/^HTTP\/1\.1 408 /);
      expect(JSON.parse(answer.slice(answer.indexOf("\r\n\r\n") + 4))).toEqual({ error: "The request took too long" });

      // The time limit is for a request arriving, not for a connection: an open websocket outlives it.
      const p = await person(short);
      const roomId = await roomWith(p);
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
      await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
      await new Promise((r) => setTimeout(r, 1000));
      const ack = new Promise<string>((resolve) => ws.once("message", (d) => resolve(d.toString())));
      ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
      expect(JSON.parse(await ack)).toMatchObject({ op: "subscribed", roomIds: [roomId] });
      ws.close();
    } finally {
      await short.close();
    }
  }, 15_000);
});

describe("bug 8: a signed-out caller gets 401 before any body or path check", () => {
  it("bad bodies, bad queries and malformed path ids on session routes are 401 without a session", async () => {
    const noSession = (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: unknown) =>
      app.inject({ method, url: `/api/v1/${url}`, headers: H, ...(payload !== undefined ? { payload: payload as object } : {}) });
    const cases: [Parameters<typeof noSession>[0], string, unknown?][] = [
      ["PATCH", "me", { displayName: 5 }],
      ["POST", "rooms", {}],
      ["GET", "notifications?limit=0"],
      ["GET", "rooms/%00"],
      ["GET", `rooms/${"a".repeat(600)}`],
      ["POST", "dms", { userId: 5 }],
      ["POST", "notifications/read", { all: "yes" }],
      ["PUT", `messages/${"b".repeat(36)}/reactions/%00`],
    ];
    for (const [method, url, payload] of cases) expectError(await noSession(method, url, payload), 401, "Not signed in");
    // A dead cookie is the same.
    const gone = await person(app);
    await gone.req("POST", "auth/logout");
    expectError(await gone.req("PATCH", "me", { displayName: 5 }), 401, "Not signed in");
    // Public routes keep their own answers: a malformed invite code is still 404, a bad login body still 400.
    expectError(await noSession("GET", "invites/%00"), 404);
    expectError(await noSession("GET", `invites/${"c".repeat(600)}`), 404);
    expectError(await noSession("POST", "auth/login", { email: 5, password: "x" }), 400);
  });
});

describe("bugs 10 and 18: no answer carries the validator's raw wording", () => {
  it("type, enum, range, list and unknown-key refusals are the app's sentences", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const cases: [Parameters<typeof a.req>[0], string, unknown, string][] = [
      ["POST", "rooms", { name: "x", visibility: "secret" }, "visibility must be one of: private, public"],
      ["POST", "rooms", { name: 5, visibility: "private" }, "name must be text"],
      ["POST", `rooms/${roomId}/invites`, { maxUses: 0 }, "maxUses must be at least 1"],
      ["POST", `rooms/${roomId}/invites`, { maxUses: "5" }, "maxUses must be a whole number"],
      ["PATCH", `rooms/${roomId}/members/user/${b.id}`, { role: "king" }, "role must be one of: owner, mod, member, guest"],
      ["PATCH", "me", {}, "Nothing to update"],
      ["POST", "notifications/read", { all: "true" }, "all must be true or false"],
      ["GET", "notifications?limit=0", undefined, "limit must be at least 1"],
      ["POST", `rooms/${roomId}/messages`, { replyTo: "x" }, "body is required"],
    ];
    for (const [method, url, payload, error] of cases) {
      const res = await a.req(method, url, payload);
      expectError(res, 400, error);
      expect(res.json().error, `${method} ${url}`).not.toMatch(/body\/|querystring\/|must NOT|must match|fewer than/);
    }
  });

  it("POST /dms: an over-long or malformed userId is the spec's one 404; an empty one is a worded 400", async () => {
    const a = await person(app);
    expectError(await a.req("POST", "dms", { userId: "a".repeat(65) }), 404, "There's no one with that id you can message");
    expectError(await a.req("POST", "dms", { userId: "a".repeat(64) }), 404, "There's no one with that id you can message");
    expectError(await a.req("POST", "dms", { userId: `${"0".repeat(36)}x` }), 404, "There's no one with that id you can message");
    const empty = await a.req("POST", "dms", { userId: "" });
    expectError(empty, 400);
    expect(empty.json().error).not.toMatch(/body\/|must NOT/);
  });

  it("over-long ids in bodies and queries get the service's own answer, not a length error", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const long = "d".repeat(80);
    expectError(await a.req("POST", `rooms/${roomId}/messages`, { body: "x", replyTo: long }), 400, "replyTo is not a message in this room");
    expectError(await a.req("POST", `rooms/${roomId}/read`, { messageId: long }), 400, "messageId is not a message in this room");
    expectError(await a.req("GET", `rooms/${roomId}/messages?before=${long}`), 400);
    expect((await a.req("GET", `rooms/${roomId}/messages?before=${long}`)).json().error).not.toMatch(/must NOT/);
    expectError(await a.req("GET", `notifications?before=${long}`), 400, "before is not one of your notifications");
    expect((await a.req("POST", "notifications/read", { ids: [long] })).statusCode).toBe(200); // ignored, as the spec says
  });
});

describe("bug 19: an HTTP/1.1 request with no Host header gets a { error } body", () => {
  it("400 { error }; HTTP/1.0 without Host still works", async () => {
    const live = buildApp({ db });
    try {
      await live.listen({ port: 0, host: "127.0.0.1" });
      const port = (live.server.address() as net.AddressInfo).port;
      const raw = (text: string) =>
        new Promise<string>((resolve, reject) => {
          const s = net.connect(port, "127.0.0.1", () => s.write(text));
          let got = "";
          s.on("data", (d) => {
            got += d.toString("utf8");
            if (/\r\n\r\n/.test(got) && /content-length: (\d+)/i.test(got)) {
              const len = Number(/content-length: (\d+)/i.exec(got)![1]);
              if (Buffer.byteLength(got.slice(got.indexOf("\r\n\r\n") + 4)) >= len) s.end();
            }
          });
          s.on("close", () => resolve(got));
          s.on("error", reject);
          setTimeout(() => { s.destroy(); resolve(got); }, 3000);
        });
      const hostless = await raw("GET /api/v1/health HTTP/1.1\r\n\r\n");
      expect(hostless).toMatch(/^HTTP\/1\.1 400 /);
      expect(JSON.parse(hostless.slice(hostless.indexOf("\r\n\r\n") + 4))).toEqual({ error: "That request couldn't be read" });
      const old = await raw("GET /api/v1/health HTTP/1.0\r\n\r\n");
      expect(old).toMatch(/^HTTP\/1\.[01] 200 /);
    } finally {
      await live.close();
    }
  });
});
