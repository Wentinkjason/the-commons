// What: the review of the test-crew run-1 edge (core/edge.ts) against reality: a very wide JSON array, the Fastify
// deprecation warning on every start, a NUL in a path id, and the three framework answers that still had their own
// body shape (Node's client errors, GET /ws without an upgrade, a refused websocket handshake).
// Why: the 2026-12-01 review found findUnstorable spread each array onto its stack (`push(...v)`), so a body array of
// ~130,000 elements threw RangeError and answered 500 with no session needed; top-level maxParamLength printed
// FSTDEP022 on every buildApp; a NUL in a path id answered 400 while PHASE1-SPEC S2 says a malformed id in a path is
// 404 like an unknown one; and three error paths did not write the { error } shape the spec promises.
// Works when: every test here passes (in-memory PGlite; one ephemeral port for the raw-socket checks).
// Stale when: the body limit grows past what a loop walk handles quickly, Fastify 6 drops routerOptions' current
// shape, the spec changes the path-id rule, or @fastify/websocket / ws change how a non-upgrade or bad handshake is
// answered (their hooks are wsHandler + handler and the server's 'wsClientError' event).
import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { edgeServerOptions, findUnstorable, MAX_PARAM_LENGTH, ROUTER_PARAM_LIMIT } from "./edge.js";

// Registered before beforeAll builds the app, so a warning printed at Fastify() construction is caught.
const warnings: string[] = [];
process.on("warning", (w) => warnings.push(`${(w as { code?: string }).code ?? ""} ${w.message}`));

let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
beforeAll(async () => {
  const t = await testDb();
  close = t.close;
  app = buildApp({ db: t.db });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const H = { "x-commons": "1" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function expectErrorShape(body: unknown) {
  expect(body).toBeTypeOf("object");
  expect(Object.keys(body as object)).toEqual(["error"]);
  expect(typeof (body as { error: unknown }).error).toBe("string");
}

describe("a very wide JSON array is an ordinary answer, never 500", () => {
  it("findUnstorable walks a 200,000-element array without throwing and still finds a NUL at its end", () => {
    const wide = new Array(200_000).fill(0);
    expect(findUnstorable({ a: wide })).toBeNull();
    expect(findUnstorable(wide)).toBeNull();
    expect(findUnstorable({ a: [...new Array(200_000).fill("x"), "a\u0000"] })).toMatch(/NUL/);
  });

  it("no session: login with a top-level or nested 200,000-element array", async () => {
    const zeros = `[${new Array(200_000).fill(0).join(",")}]`;
    const bodies = [
      zeros,
      `{"email":"a@example.test","password":"whatever12","pad":${zeros}}`,
      `{"email":"a@example.test","password":"whatever12","pad":{"deeper":[${zeros}]}}`,
    ];
    for (const payload of bodies) {
      expect(payload.length).toBeLessThan(1024 * 1024); // under the body limit: it reaches the hook
      const res = await app.inject({
        method: "POST", url: "/api/v1/auth/login", headers: { ...H, "content-type": "application/json" }, payload,
      });
      expect(res.statusCode, payload.slice(0, 40)).toBeLessThan(500);
      expect([400, 401]).toContain(res.statusCode);
      expectErrorShape(res.json());
    }
  });

  it("signed in: mark-read with 150,000 ids is the schema's 400", async () => {
    const a = await person(app);
    const res = await a.req("POST", "notifications/read", { ids: new Array(150_000).fill("x") });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/500 items/);
  });
});

describe("Fastify options: maxParamLength goes through routerOptions", () => {
  it("no FSTDEP022 warning, and the 512-character segment limit still holds", async () => {
    const opts = edgeServerOptions() as Record<string, unknown>;
    expect(opts.maxParamLength).toBeUndefined();
    // Test crew run 2, bug 8: the router no longer enforces the 512 limit (it answered before the 401); the edge's
    // preValidation does, so the two answers below are unchanged.
    expect((opts.routerOptions as { maxParamLength?: number }).maxParamLength).toBe(ROUTER_PARAM_LIMIT);
    expect(MAX_PARAM_LENGTH).toBe(512);
    await sleep(20); // process warnings are emitted on the next tick
    expect(warnings.filter((w) => w.includes("FSTDEP022") || w.includes("maxParamLength"))).toEqual([]);
    // 300 chars reaches the route's own 404; 600 is the edge's 404.
    const mid = await app.inject({ method: "GET", url: `/api/v1/invites/${"a".repeat(300)}` });
    expect(mid.json()).toEqual({ error: "That invite doesn't exist" });
    const long = await app.inject({ method: "GET", url: `/api/v1/invites/${"a".repeat(600)}` });
    expect(long.statusCode).toBe(404);
    expect(long.json()).toEqual({ error: "Not found" });
  });
});

describe("a path id Postgres can't store is 404, like any unknown id (PHASE1-SPEC S2)", () => {
  it("NUL or a lone surrogate in a path segment: 404 { error }; in a query or body it stays 400", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "fine" })).json();
    expect((await app.inject({ method: "GET", url: "/api/v1/invites/%00" })).json()).toEqual({ error: "Not found" });
    const paths: [Parameters<typeof a.req>[0], string][] = [
      ["GET", "rooms/%00"],
      ["GET", "rooms/a%00b/messages"],
      ["POST", "invites/%00/accept"],
      ["PUT", `messages/${m.id}/reactions/%00`],
      ["DELETE", `messages/${m.id}/reactions/%00`],
      ["GET", "rooms/%ED%A0%80"], // a lone high surrogate, percent-encoded as CESU-8: decodes to U+FFFD or fails
    ];
    for (const [method, url] of paths) {
      const res = await a.req(method, url);
      expect(res.statusCode, `${method} ${url}`).toBeGreaterThanOrEqual(400);
      expect(res.statusCode, `${method} ${url}`).toBeLessThan(500);
      expectErrorShape(res.json());
      if (url.includes("%00")) expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
    expect((await a.req("GET", `rooms/${roomId}/messages?before=%00`)).statusCode).toBe(400);
    expect((await a.req("POST", `rooms/${roomId}/messages`, { body: "a\u0000b" })).statusCode).toBe(400);
  });
});

// ---------------------------------------------------------------- raw sockets: answers Node or ws write themselves

/** Send raw bytes, collect everything until the server closes (or 1.5 s). */
function raw(bytes: string | Buffer): Promise<{ status: number; headers: string; body: string }> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    const done = () => {
      const text = Buffer.concat(chunks).toString("latin1");
      const [head, ...rest] = text.split("\r\n\r\n");
      resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1] ?? 0), headers: head, body: rest.join("\r\n\r\n") });
    };
    const t = setTimeout(() => { sock.destroy(); done(); }, 1500);
    sock.on("data", (c) => {
      chunks.push(c);
      // A keep-alive answer doesn't close: stop once a Content-Length body is complete.
      const text = Buffer.concat(chunks).toString("latin1");
      const i = text.indexOf("\r\n\r\n");
      const len = /content-length: (\d+)/i.exec(text.slice(0, i))?.[1];
      if (i >= 0 && len !== undefined && Buffer.byteLength(text.slice(i + 4), "latin1") >= Number(len)) {
        clearTimeout(t);
        sock.destroy();
        done();
      }
    });
    sock.on("end", () => { clearTimeout(t); done(); });
    sock.on("close", () => { clearTimeout(t); done(); });
    sock.on("error", (e) => { clearTimeout(t); if (chunks.length) done(); else reject(e); });
    sock.write(bytes);
  });
}

describe("framework answers outside the router use { error } too", () => {
  it("Node's client errors (raw NUL in a header, space in the URL, garbage request line, huge header): { error }", async () => {
    const cases: [string, number][] = [
      ["GET /api/v1/health HTTP/1.1\r\nHost: x\r\nCookie: a=b\u0000c\r\n\r\n", 400],
      ["GET /api/v1/he alth HTTP/1.1\r\nHost: x\r\n\r\n", 400],
      ["HELLO THERE\r\n\r\n", 400],
      [`GET /api/v1/health HTTP/1.1\r\nHost: x\r\nX-Big: ${"a".repeat(20_000)}\r\n\r\n`, 431],
    ];
    for (const [req, status] of cases) {
      const res = await raw(Buffer.from(req, "latin1"));
      expect(res.status, JSON.stringify(req.slice(0, 40))).toBe(status);
      expect(res.headers.toLowerCase()).toContain("content-type: application/json");
      expectErrorShape(JSON.parse(res.body));
    }
  });

  it("GET /ws without an upgrade, signed in: 404 { error }", async () => {
    const a = await person(app);
    const res = await app.inject({ method: "GET", url: "/ws", cookies: { [SESSION_COOKIE]: a.sid } });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Not found" });
    // Signed out it is still the session check's 401 first.
    const anon = await app.inject({ method: "GET", url: "/ws" });
    expect(anon.statusCode).toBe(401);
    expectErrorShape(anon.json());
  });

  it("a refused websocket handshake (Sec-WebSocket-Version: 7): 400 { error }", async () => {
    const a = await person(app);
    const res = await raw(
      "GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 7\r\n" +
        `Cookie: ${SESSION_COOKIE}=${a.sid}\r\n\r\n`,
    );
    expect(res.status).toBe(400);
    expect(res.headers.toLowerCase()).toContain("content-type: application/json");
    expect(res.headers).toMatch(/Sec-WebSocket-Version: 13, 8/i);
    expectErrorShape(JSON.parse(res.body));
  });
});
