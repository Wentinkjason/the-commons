// What: outside review 2026-12-02, H7. A URL holding key-shaped tokens is still refused (400 KEY_IN_URL) exactly as
// before, but the database lookup behind it is bounded: at most URL_KEYS_LOOKED_UP distinct tokens per request, a
// request whose tokens matched no live key counts against the bad-key limiter for its IP (the bearer path's), and once
// that limiter has tripped the lookup is skipped. Both entry points: the auth hook (accounts/routes.ts, /health
// included) and the router's error path (app.ts frameworkErrors).
// Why: before this, any unauthenticated request (even /api/v1/health) could pack a 16 KB URL with synthetic tokens and
// make the server run an IN (...) query over all of them, as often as it liked.
// How to tell it works: all pass under `npm test` (PGlite, app.inject with `remoteAddress` for separate callers).
// What makes it stale: a second API process (the bad-key limiter is in memory per process).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SESSION_COOKIE, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { KEY_IN_URL, TOO_MANY_BAD_KEYS, URL_KEYS_LOOKED_UP } from "./auth.js";
import { findAgentByKey } from "./keys.js";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => close?.());

type App = ReturnType<typeof buildApp>;
let uniq = 0;
/** A well-formed key no agent holds (its own prefix, so no lookup can match it). */
const fake = () => `cmn_${(++uniq).toString(16).padStart(12, "0")}_${"Z".repeat(43)}`;

async function liveKey(app: App): Promise<string> {
  const p = await person(app);
  const res = await p.req("POST", "agents", { name: `Probe Bot ${++uniq}` });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as CreatedAgentKey).key;
}
const get = (app: App, url: string, remoteAddress = "127.0.0.1", headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, remoteAddress, headers });
const bearerMe = (app: App, key: string, remoteAddress = "127.0.0.1") =>
  get(app, "/api/v1/agents/me", remoteAddress, { authorization: `Bearer ${key}` });

describe("H7 key-shaped tokens in a URL", () => {
  it("URL_KEYS_LOOKED_UP is a small named bound", () => {
    expect(URL_KEYS_LOOKED_UP).toBe(8);
  });

  it("a URL packed with tokens is still 400 KEY_IN_URL; only the first URL_KEYS_LOOKED_UP distinct tokens are looked up", async () => {
    const app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
    // A live key among the first eight is revoked, however many tokens follow it.
    const first = await liveKey(app);
    const tail = Array.from({ length: 200 }, fake).map((k, i) => `t${i}=${k}`).join("&");
    const res = await get(app, `/api/v1/health?a=${first}&${tail}`);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: KEY_IN_URL });
    expect(await findAgentByKey(db, first)).toBeNull();

    // A live key behind eight others is past the bound: the request is refused all the same, the key is not looked up.
    const late = await liveKey(app);
    const ahead = Array.from({ length: URL_KEYS_LOOKED_UP }, fake).map((k, i) => `f${i}=${k}`).join("&");
    const res2 = await get(app, `/api/v1/rooms?${ahead}&late=${late}`);
    expect(res2.statusCode).toBe(400);
    expect(res2.json()).toEqual({ error: KEY_IN_URL });
    expect(await findAgentByKey(db, late)).not.toBeNull();
    // A repeated token counts once toward the bound: eight copies of one fake, then the live key, is two distinct.
    const dup = fake();
    const res3 = await get(app, `/api/v1/rooms?${Array(8).fill(`d=${dup}`).join("&")}&late=${late}`);
    expect(res3.statusCode).toBe(400);
    expect(await findAgentByKey(db, late)).toBeNull();
    await app.close();
  });

  it("a probe that matches no live key counts against the bad-key limiter; once tripped, no lookup, still 400", async () => {
    const app = buildApp({ db, badKeyLimiter: new LoginLimiter(2) });
    const key = await liveKey(app);
    const ip = "198.51.100.70";
    for (let i = 0; i < 2; i++) {
      const r = await get(app, `/api/v1/health?k=${fake()}`, ip);
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: KEY_IN_URL });
    }
    // The same limiter the bearer path reads: this IP's bearers are 429 now, a good key included.
    const limited = await bearerMe(app, key, ip);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: TOO_MANY_BAD_KEYS });

    // Tripped: the URL is refused as before, but nothing is looked up, so a live key in it is not revoked from here.
    const r = await get(app, `/api/v1/health?k=${key}`, ip);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: KEY_IN_URL });
    expect(await findAgentByKey(db, key)).not.toBeNull();
    // Another address is untouched: its URL lookup runs and revokes.
    expect((await get(app, `/api/v1/health?k=${key}`, "198.51.100.71")).statusCode).toBe(400);
    expect(await findAgentByKey(db, key)).toBeNull();
    await app.close();
  });

  it("a URL whose token matched a live key does not count as a bad key", async () => {
    const app = buildApp({ db, badKeyLimiter: new LoginLimiter(1) });
    const ip = "127.0.0.1"; // loopback, so the good bearer below isn't told to use HTTPS
    for (let i = 0; i < 3; i++) {
      const leaked = await liveKey(app);
      expect((await get(app, `/api/v1/rooms?k=${leaked}`, ip)).statusCode).toBe(400);
      expect(await findAgentByKey(db, leaked)).toBeNull();
    }
    expect((await bearerMe(app, await liveKey(app), ip)).statusCode).toBe(200);
    await app.close();
  });

  it("the router's error path (a malformed URL) obeys the same bound and the same limiter", async () => {
    const app = buildApp({ db, badKeyLimiter: new LoginLimiter(1) });
    const key = await liveKey(app);
    const ip = "198.51.100.73";
    const probe = await get(app, `/api/v1/%zz?k=${fake()}`, ip);
    expect(probe.statusCode).toBe(400);
    expect(probe.json()).toEqual({ error: KEY_IN_URL });
    expect((await bearerMe(app, key, ip)).statusCode).toBe(429); // counted on the shared limiter
    const skipped = await get(app, `/api/v1/%zz?k=${key}`, ip);
    expect(skipped.statusCode).toBe(400);
    expect(skipped.json()).toEqual({ error: KEY_IN_URL });
    expect(await findAgentByKey(db, key)).not.toBeNull(); // tripped: no lookup

    // From a fresh address the error path still revokes, and only the first eight distinct tokens are looked up.
    const late = await liveKey(app);
    const ahead = Array.from({ length: URL_KEYS_LOOKED_UP }, fake).map((k, i) => `f${i}=${k}`).join("&");
    expect((await get(app, `/api/v1/%zz?${ahead}&late=${late}`, "198.51.100.74")).statusCode).toBe(400);
    expect(await findAgentByKey(db, late)).not.toBeNull();
    expect((await get(app, `/api/v1/%zz?k=${key}`, "198.51.100.75")).statusCode).toBe(400);
    expect(await findAgentByKey(db, key)).toBeNull();
    await app.close();
  });

  it("a person's cookie doesn't change any of it (the hook refuses before it reads a session)", async () => {
    const app = buildApp({ db, badKeyLimiter: new LoginLimiter(1) });
    const p = await person(app);
    const ip = "198.51.100.76";
    const res = await app.inject({ method: "GET", url: `/api/v1/me?k=${fake()}`, remoteAddress: ip, cookies: { [SESSION_COOKIE]: p.sid } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: KEY_IN_URL });
    expect((await bearerMe(app, await liveKey(app), ip)).statusCode).toBe(429);
    await app.close();
  });
});
