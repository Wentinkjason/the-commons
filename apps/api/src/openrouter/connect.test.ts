import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp, type BuildAppOptions } from "../app.js";
import type { Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";

let db: Db;
let dispose: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let roomId: string;
let owner: Person;
let stranger: Person;
let otherSession: string;
let logs = "";
const origin = "https://commons.example.test";
const root = "/api/v1/me/openrouter";
const key = "synthetic-openrouter-credential-never-log-00000000";
const code = "synthetic_approval_code_8620";
let t = Date.parse("2026-12-07T17:00:00Z");
const clock = () => new Date(t);
let exchanged = 0;
let limit: number | null = 1;
let expiry: string | null;
let fail = false;
let blockExchange: (() => Promise<void>) | undefined;
const fakeFetch: typeof fetch = async (input, init) => {
  const target = String(input);
  if (target === "https://openrouter.ai/api/v1/auth/keys") {
    exchanged++;
    const body = JSON.parse(String(init?.body));
    expect(body.code).toBe(code);
    expect(body.code_challenge_method).toBe("S256");
    expect(typeof body.code_verifier).toBe("string");
    if (blockExchange) await blockExchange();
    if (fail) throw new Error("outbound request failed with " + key);
    return new Response(JSON.stringify({ key }), { status: 200 });
  }
  expect(target).toBe("https://openrouter.ai/api/v1/key");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + key);
  return new Response(JSON.stringify({ data: {
    limit, limit_reset: null, limit_remaining: 1, expires_at: expiry,
    is_management_key: false, is_provisioning_key: false,
  } }), { status: 200 });
};
const newApp = async (enabled: boolean) => {
  const opts = { db, clock, publicOrigin: origin, logger: { level: "info", stream: { write(s: string) { logs += s; } } },
    ...(enabled ? { openRouterPilot: { roomId, fetch: fakeFetch } } : {}) } as BuildAppOptions;
  const a = buildApp(opts);
  await a.ready();
  return a;
};
beforeAll(async () => {
  ({ db, close: dispose } = await testDb());
  const seed = await newApp(false);
  try {
    owner = await person(seed, "Pilot owner");
    stranger = await person(seed, "Other room member");
    roomId = await roomWith(owner, [stranger], "Synthetic trial room");
    const [row] = await db.select({ email: users.email }).from(users).where(eq(users.id, owner.id));
    const login = await seed.inject({
      method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1" },
      payload: { email: row.email, password: "correct horse battery" },
    });
    expect(login.statusCode, login.body).toBe(200);
    otherSession = login.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  } finally { await seed.close(); }
  app = await newApp(true);
}, 60_000);
afterAll(async () => { await app?.close(); await dispose?.(); });

const send = (a: ReturnType<typeof buildApp>, sid: string, method: "GET" | "POST" | "DELETE", path: string, payload?: object) =>
  a.inject({ method, url: root + path, cookies: { [SESSION_COOKIE]: sid }, headers: { "x-commons": "1" }, ...(payload ? { payload } : {}) });
async function begin() {
  const wanted = await send(app, owner.sid, "POST", "/connect", { roomId, consent: true });
  expect(wanted.statusCode, wanted.body).toBe(200);
  const auth = new URL(wanted.json().authorizationUrl);
  expect(auth.origin).toBe("https://openrouter.ai");
  expect(auth.pathname).toBe("/auth");
  expect(auth.searchParams.get("callback_url")).toBe(origin + root + "/callback");
  expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
  expect(auth.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(auth.searchParams.get("limit")).toBe("1");
  expect(auth.searchParams.get("expiration")).toBe("1-hour");
  expect(auth.searchParams.has("code_verifier")).toBe(false);
  return "/callback?" + new URLSearchParams({ code, state: auth.searchParams.get("state")! });
}
const goodExpiry = () => new Date(t + 3_500_000).toISOString();

it("is off by default; an opted-in owner of only the configured room can begin", async () => {
  const off = await newApp(false);
  try {
    expect((await send(off, owner.sid, "POST", "/connect", { roomId, consent: true })).statusCode).toBe(404);
  } finally { await off.close(); }
  expect((await send(app, stranger.sid, "POST", "/connect", { roomId, consent: true })).statusCode).toBe(404);
  expect((await send(app, owner.sid, "POST", "/connect", { roomId, consent: false })).statusCode).toBe(400);
  const junk = await send(app, owner.sid, "POST", "/connect", { roomId, consent: true, zzJunk: 1 });
  expect(junk.statusCode).toBe(400);
  expect(junk.json().error).toBe("Unknown field: zzJunk");
  const other = await app.inject({
    method: "POST", url: "/api/v1/rooms", headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: owner.sid },
    payload: { name: "Not the pilot room", visibility: "private" },
  });
  expect(other.statusCode, other.body).toBe(201);
  expect((await send(app, owner.sid, "POST", "/connect", { roomId: other.json().id, consent: true })).statusCode).toBe(404);
});
it("binds PKCE state to the same login, consumes it once, and keeps the key only in memory", async () => {
  limit = 1; expiry = goodExpiry();
  const initial = exchanged;
  const path = await begin();
  const wrong = await send(app, otherSession, "GET", path);
  expect(wrong.headers.location).toBe("/agents?openrouter=invalid");
  expect(exchanged).toBe(initial);
  const connected = await send(app, owner.sid, "GET", path);
  expect(connected.headers.location).toBe("/agents?openrouter=connected");
  expect(connected.headers["referrer-policy"]).toBe("no-referrer");
  expect(exchanged).toBe(initial + 1);
  expect((await send(app, owner.sid, "GET", path)).headers.location).toBe("/agents?openrouter=invalid");
  expect(exchanged).toBe(initial + 1);
  const status = await send(app, owner.sid, "GET", "");
  expect(status.json()).toMatchObject({ connected: true, roomId, limit: 1,
    manageUrl: "https://openrouter.ai/keys/" + createHash("sha256").update(key).digest("hex"),
  });
  expect(status.body).not.toContain(key);
  const restored = await newApp(true);
  try { expect((await send(restored, owner.sid, "GET", "")).json().connected).toBe(false); }
  finally { await restored.close(); }
  expect((await send(app, owner.sid, "DELETE", "")).statusCode).toBe(204);
  expect((await send(app, owner.sid, "GET", "")).json().connected).toBe(false);
  expect(logs).not.toContain(code);
  expect(logs).not.toContain(key);
});
it("declines unlimited, excessive, unverified and expired keys without exposing upstream errors", async () => {
  for (const bad of [{ limit: null, expiry: goodExpiry() }, { limit: 2, expiry: goodExpiry() },
    { limit: 1, expiry: null }, { limit: 1, expiry: new Date(t - 10).toISOString() }]) {
    limit = bad.limit; expiry = bad.expiry;
    expect((await send(app, owner.sid, "GET", await begin())).headers.location).toBe("/agents?openrouter=unsuitable");
    expect((await send(app, owner.sid, "GET", "")).json().connected).toBe(false);
  }
  fail = true;
  const error = await send(app, owner.sid, "GET", await begin());
  fail = false;
  expect(error.headers.location).toBe("/agents?openrouter=failed");
  expect(logs).not.toContain(key);
  expect(logs).not.toContain(code);
  const stale = await begin();
  t += 11 * 60_000;
  expect((await send(app, owner.sid, "GET", stale)).headers.location).toBe("/agents?openrouter=invalid");
});

it("disconnect wins over an in-flight exchange, and no HEAD request consumes an authorization", async () => {
  limit = 1; expiry = goodExpiry();
  const path = await begin();
  const initial = exchanged;
  const head = await app.inject({ method: "HEAD", url: root + path, cookies: { [SESSION_COOKIE]: owner.sid } });
  expect(head.statusCode).toBe(404);
  expect(exchanged).toBe(initial);
  let entered!: () => void, release!: () => void;
  const enteredExchange = new Promise<void>((resolve) => { entered = resolve; });
  const finished = new Promise<void>((resolve) => { release = resolve; });
  blockExchange = async () => { entered(); await finished; };
  const callback = send(app, owner.sid, "GET", path);
  await enteredExchange;
  try {
    expect((await send(app, owner.sid, "DELETE", "")).statusCode).toBe(204);
  } finally { blockExchange = undefined; release(); }
  expect((await callback).headers.location).toBe("/agents?openrouter=cancelled");
  expect((await send(app, owner.sid, "GET", "")).json().connected).toBe(false);
});
