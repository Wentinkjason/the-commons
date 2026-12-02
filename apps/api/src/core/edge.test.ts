// What: the app's edge (core/edge.ts + the session hook in accounts/routes.ts) against the test crew's run-1 repros:
// NUL anywhere (bug 6), a NUL session cookie and /health's raw database error (bug 7), JSON types silently converted
// and lone surrogates in bodies (bug 14), and framework errors in their own body shape (bug 24).
// Why: each of these answered 500 or a non-{ error } body on the 2026-12-01 throwaway (docs/testlab/2026-12-01-run1.json).
// Works when: every test here passes on in-memory PGlite (no ports). Stale when: a route starts taking a non-JSON body,
// a querystring gains a boolean/array field, or the session id format (sessions.ts createSession) changes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import { rooms, users } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const H = { "x-commons": "1" };
/** The app's one failure shape: exactly { error: string }, nothing from Fastify or the driver. */
function expectErrorShape(res: { json: () => unknown }) {
  const body = res.json() as Record<string, unknown>;
  expect(Object.keys(body)).toEqual(["error"]);
  expect(typeof body.error).toBe("string");
}

describe("bug 6: a NUL (U+0000) anywhere in a request is refused (400; 404 in a path id), never 500", () => {
  it("no session needed: invite preview and login", async () => {
    // In a path id it is 404, the answer for any malformed id (PHASE1-SPEC S2; review, edge-review.test.ts).
    const preview = await app.inject({ method: "GET", url: "/api/v1/invites/%00" });
    expect(preview.statusCode).toBe(404);
    expectErrorShape(preview);
    expect((await app.inject({ method: "GET", url: "/api/v1/invites/nosuchcode" })).statusCode).toBe(404);
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", headers: H, payload: { email: "a\u0000@example.test", password: "whatever12" } });
    expect(login.statusCode).toBe(400);
    expectErrorShape(login);
    const signup = await app.inject({
      method: "POST", url: "/api/v1/auth/signup", headers: H,
      payload: { email: "nul@example.test", password: "correct horse battery", displayName: "a\u0000b" },
    });
    expect(signup.statusCode).toBe(400);
  });

  it("every free-text field, path id and query value of a signed-in person", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "fine" })).json();
    const inv = (await a.req("POST", `rooms/${roomId}/invites`, {})).json();
    const cases: [Parameters<typeof a.req>[0], string, unknown?][] = [
      ["PATCH", "me", { displayName: "a\u0000b" }],
      ["PATCH", "me", { bio: "a\u0000b" }],
      ["POST", "rooms", { name: "a\u0000b", visibility: "private" }],
      ["POST", "rooms", { name: "ok", description: "a\u0000b", visibility: "private" }],
      ["POST", `rooms/${roomId}/messages`, { body: "a\u0000b" }],
      ["PATCH", `messages/${m.id}`, { body: "a\u0000b" }],
      ["GET", `rooms/${roomId}/messages?before=%00`],
      ["GET", "notifications?before=a%00b"],
      ["POST", "notifications/read", { ids: ["a\u0000"] }],
      ["POST", "dms", { userId: "a\u0000" }],
      ["POST", `rooms/${roomId}/messages`, { body: "key", ["re\u0000plyTo"]: "x" }],
    ];
    for (const [method, url, payload] of cases) {
      const res = await a.req(method, url, payload);
      expect(res.statusCode, `${method} ${url}`).toBe(400);
      expectErrorShape(res);
    }
    // Path ids: 404 like any malformed id (PHASE1-SPEC S2), never a 500.
    for (const [method, url] of [
      ["PUT", `messages/${m.id}/reactions/%00`],
      ["DELETE", `messages/${m.id}/reactions/%00`],
      ["POST", "invites/%00/accept"],
      ["POST", `invites/${inv.code}%00/accept`],
    ] as const) {
      const res = await a.req(method, url);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
      expectErrorShape(res);
    }
    // Nothing was written: the room is still named as created and the profile unchanged.
    const [room] = await db.select().from(rooms).where(eq(rooms.id, roomId));
    expect(room.name).toBe("test room");
    const [me] = await db.select().from(users).where(eq(users.id, a.id));
    expect(me.displayName).toBe(a.name);
  });
});

describe("bug 7: a session cookie carrying a NUL is no session; /health never shows a database error", () => {
  const junk = { cookie: `${SESSION_COOKIE}=abc%00def` };

  it("health 200, /me 401 and the cookie cleared, login and logout still work", async () => {
    const health = await app.inject({ method: "GET", url: "/api/v1/health", headers: junk });
    expect(health.statusCode).toBe(200);
    expect(health.json().ok).toBe(true);

    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: junk });
    expect(me.statusCode).toBe(401);
    expect(me.cookies.find((c) => c.name === SESSION_COOKIE)?.value).toBe("");

    const p = await person(app);
    const email = (await db.select().from(users).where(eq(users.id, p.id)))[0].email;
    const login = await app.inject({
      method: "POST", url: "/api/v1/auth/login", headers: { ...H, ...junk }, payload: { email, password: "correct horse battery" },
    });
    expect(login.statusCode).toBe(200);
    expect(login.cookies.find((c) => c.name === SESSION_COOKIE)?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);

    expect((await app.inject({ method: "POST", url: "/api/v1/auth/logout", headers: { ...H, ...junk } })).statusCode).toBe(204);
    for (const url of ["/", "/ws", "/api/v1/nothing-here"]) {
      const res = await app.inject({ method: "GET", url, headers: junk });
      expect(res.statusCode, url).toBeLessThan(500);
    }
  });

  it("a database failure is { error: \"Internal error\" } on every route, and /health answers without the database", async () => {
    const driverError = Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00'), { code: "22021" });
    // Every query method throws the way postgres-js does for a NUL; nothing else about the object is usable.
    const broken = new Proxy({}, {
      get: (_t, prop) => (typeof prop === "string" && prop !== "then" ? () => { throw driverError; } : undefined),
    }) as unknown as Db;
    const b = buildApp({ db: broken });
    try {
      const cookie = { cookie: `${SESSION_COOKIE}=${"a".repeat(43)}` };
      const health = await b.inject({ method: "GET", url: "/api/v1/health", headers: cookie });
      expect(health.statusCode).toBe(200);
      const me = await b.inject({ method: "GET", url: "/api/v1/me", headers: cookie });
      expect(me.statusCode).toBe(500);
      expect(me.json()).toEqual({ error: "Internal error" });
    } finally {
      await b.close();
    }
  });

  it("without a database, /health's failures use the same shape", async () => {
    const bare = buildApp();
    try {
      const res = await bare.inject({ method: "GET", url: "/api/v1/nope" });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Not found" });
    } finally {
      await bare.close();
    }
  });
});

describe("bug 14: wrong JSON types are refused (400), not converted; correct clients are unchanged", () => {
  it("numbers, booleans, one-element arrays, \"\" and null in place of the declared type", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const cases: [Parameters<typeof a.req>[0], string, unknown][] = [
      ["POST", `rooms/${roomId}/messages`, { body: 5 }],
      ["POST", `rooms/${roomId}/messages`, { body: ["a"] }],
      ["POST", `rooms/${roomId}/messages`, { body: true }],
      ["POST", `rooms/${roomId}/messages`, { body: null }],
      ["POST", "rooms", { name: 5, visibility: "private" }],
      ["POST", `rooms/${roomId}/invites`, { maxUses: "5" }],
      ["POST", `rooms/${roomId}/invites`, { maxUses: true }],
      ["PATCH", `rooms/${roomId}/members/user/${b.id}`, { role: ["mod"] }],
      ["PATCH", "me", { avatar: "" }],
      ["PATCH", "me", { avatar: 0 }],
      ["PATCH", "me", { avatar: false }],
      ["POST", "notifications/read", { all: "true" }],
    ];
    for (const [method, url, payload] of cases) {
      const res = await a.req(method, url, payload);
      expect(res.statusCode, `${method} ${url} ${JSON.stringify(payload)}`).toBe(400);
      expectErrorShape(res);
    }
    const signup = await app.inject({
      method: "POST", url: "/api/v1/auth/signup", headers: H,
      payload: { email: "types@example.test", password: 1234567890, displayName: false },
    });
    expect(signup.statusCode).toBe(400);
    // Nothing changed: b is still a member, no message was posted.
    const members = (await a.req("GET", `rooms/${roomId}/members`)).json();
    expect(members.find((m: { id: string }) => m.id === b.id).role).toBe("member");
    expect((await a.req("GET", `rooms/${roomId}/messages`)).json().messages).toHaveLength(0);
  });

  it("a lone surrogate in a body is 400 (it was stored as U+FFFD)", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const raw = '{"body":"a\\ud83db"}';
    const res = await app.inject({
      method: "POST", url: `/api/v1/rooms/${roomId}/messages`,
      headers: { ...H, "content-type": "application/json" }, cookies: { [SESSION_COOKIE]: a.sid }, payload: raw,
    });
    expect(res.statusCode).toBe(400);
    expectErrorShape(res);
    expect((await a.req("PATCH", "me", { bio: "x\udc00y" })).statusCode).toBe(400);
    // A whole surrogate pair is fine.
    expect((await a.req("POST", `rooms/${roomId}/messages`, { body: "a😀b" })).json().body).toBe("a😀b");
  });

  it("what the web client sends still works: query numbers, {} and empty invite bodies, null avatar", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    expect((await a.req("GET", `rooms/${roomId}/messages?limit=5`)).statusCode).toBe(200);
    expect((await a.req("GET", "notifications?limit=7")).statusCode).toBe(200);
    expect((await a.req("POST", `rooms/${roomId}/invites`, {})).statusCode).toBe(201);
    expect((await a.req("POST", `rooms/${roomId}/invites`)).statusCode).toBe(201);
    expect((await a.req("POST", `rooms/${roomId}/invites`, { maxUses: 5, expiresIn: 3600 })).json()).toMatchObject({ maxUses: 5 });
    expect((await a.req("PATCH", "me", { avatar: null, bio: null })).statusCode).toBe(200);
    expect((await a.req("GET", `rooms/${roomId}/messages?limit=0`)).statusCode).toBe(400);
  });
});

describe("bug 24: framework-raised errors use { error }; long or badly encoded path ids answer consistently", () => {
  it("unknown route 404, bad encoding 400, over-long segment 404, all { error }", async () => {
    const unknown = await app.inject({ method: "GET", url: "/api/v1/users" });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toEqual({ error: "Not found" });

    const badEnc = await app.inject({ method: "GET", url: "/api/v1/invites/%E0%A4%A" });
    expect(badEnc.statusCode).toBe(400);
    expectErrorShape(badEnc);

    const long = await app.inject({ method: "GET", url: `/api/v1/invites/${"a".repeat(101)}` });
    expect(long.statusCode).toBe(404);
    expect(long.json()).toEqual({ error: "That invite doesn't exist" });
    const huge = await app.inject({ method: "GET", url: `/api/v1/invites/${"a".repeat(5000)}` });
    expect(huge.statusCode).toBe(404);
    expectErrorShape(huge);

    const a = await person(app);
    const longRoom = await a.req("GET", `rooms/${"a".repeat(101)}`);
    expect(longRoom.statusCode).toBe(404);
    expect(longRoom.json()).toEqual({ error: "Room not found" });
  });

  it("bad JSON 400, wrong content type 415, payload too large 413, validation 400: all { error }", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const url = `/api/v1/rooms/${roomId}/messages`;
    const base = { method: "POST" as const, url, cookies: { [SESSION_COOKIE]: a.sid } };
    const badJson = await app.inject({ ...base, headers: { ...H, "content-type": "application/json" }, payload: "{nope" });
    expect(badJson.statusCode).toBe(400);
    expectErrorShape(badJson);
    const text = await app.inject({ ...base, headers: { ...H, "content-type": "application/xml" }, payload: "<hello/>" });
    expect(text.statusCode).toBe(415);
    expectErrorShape(text);
    const big = await app.inject({ ...base, headers: { ...H, "content-type": "application/json" }, payload: JSON.stringify({ body: "x".repeat(1_100_000) }) });
    expect(big.statusCode).toBe(413);
    expectErrorShape(big);
    const missing = await a.req("POST", `rooms/${roomId}/messages`, {});
    expect(missing.statusCode).toBe(400);
    expectErrorShape(missing);
  });
});
