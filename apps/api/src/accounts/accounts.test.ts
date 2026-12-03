// PHASE1-SPEC S1 tests: signup->me; duplicate email 409; bad login 401; logout kills session;
// missing CSRF header 403; rate limit trips at 11. Plus the audit rows and cookie flags the spec names.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import { auditLog, sessions, users } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => close?.());

const H = { "x-commons": "1" };
let n = 0;
const freshEmail = () => `person${++n}-${Date.now()}@example.com`;
const PASSWORD = "correct horse battery";

function sessionFrom(res: { cookies: { name: string; value: string }[] }) {
  return res.cookies.find((c) => c.name === SESSION_COOKIE)?.value;
}

// Phase 2 A1a: display names are unique site-wide (name_keys), so every signup here gets its own.
let names = 0;
async function signup(app: ReturnType<typeof buildApp>, email = freshEmail()) {
  const displayName = `Test Person ${++names}`;
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/signup",
    headers: H,
    payload: { email, password: PASSWORD, displayName },
  });
  return { res, email, displayName, sid: sessionFrom(res) };
}

describe("S1 accounts", () => {
  it("signup -> me", async () => {
    const app = buildApp({ db });
    const { res, email, displayName, sid } = await signup(app);
    expect(res.statusCode).toBe(201);
    expect(sid).toBeTruthy();

    const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE)!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("Lax");
    expect(cookie.secure).toBeFalsy(); // Secure only when NODE_ENV=production
    expect(cookie.maxAge).toBe(30 * 24 * 60 * 60);

    const me = await app.inject({ method: "GET", url: "/api/v1/me", cookies: { [SESSION_COOKIE]: sid! } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ email, displayName, avatar: null, bio: null });
    expect(me.json().passwordHash).toBeUndefined();

    const [row] = await db.select().from(users).where(eq(users.email, email));
    expect(row.passwordHash.startsWith("$argon2id$")).toBe(true);
    const audit = await db.select().from(auditLog).where(eq(auditLog.actorId, row.id));
    expect(audit.map((a) => a.action)).toEqual(["auth.signup"]);
    expect(audit[0].actorType).toBe("user");
  });

  it("GET /me without a session is 401", async () => {
    const app = buildApp({ db });
    const res = await app.inject({ method: "GET", url: "/api/v1/me" });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a password under 10 chars", async () => {
    const app = buildApp({ db });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: H,
      payload: { email: freshEmail(), password: "short", displayName: "X" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("duplicate email is 409 (case-insensitive)", async () => {
    const app = buildApp({ db });
    const { email } = await signup(app);
    const again = await signup(app, email.toUpperCase());
    expect(again.res.statusCode).toBe(409);
  });

  it("bad login is 401 with the same message for unknown email and wrong password", async () => {
    const app = buildApp({ db });
    const { email } = await signup(app);
    const wrong = await app.inject({
      method: "POST", url: "/api/v1/auth/login", headers: H, payload: { email, password: "not the password" },
    });
    const unknown = await app.inject({
      method: "POST", url: "/api/v1/auth/login", headers: H, payload: { email: freshEmail(), password: PASSWORD },
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());

    const ok = await app.inject({
      method: "POST", url: "/api/v1/auth/login", headers: H, payload: { email, password: PASSWORD },
    });
    expect(ok.statusCode).toBe(200);
    expect(sessionFrom(ok)).toBeTruthy();
    const [u] = await db.select().from(users).where(eq(users.email, email));
    const actions = (await db.select().from(auditLog).where(eq(auditLog.actorId, u.id))).map((a) => a.action);
    expect(actions).toContain("auth.login");
  });

  it("logout kills the session", async () => {
    const app = buildApp({ db });
    const { email, sid } = await signup(app);
    const out = await app.inject({
      method: "POST", url: "/api/v1/auth/logout", headers: H, cookies: { [SESSION_COOKIE]: sid! },
    });
    expect(out.statusCode).toBe(204);
    expect(await db.select().from(sessions).where(eq(sessions.id, sid!))).toHaveLength(0);
    const me = await app.inject({ method: "GET", url: "/api/v1/me", cookies: { [SESSION_COOKIE]: sid! } });
    expect(me.statusCode).toBe(401);

    const [u] = await db.select().from(users).where(eq(users.email, email));
    const actions = (await db.select().from(auditLog).where(eq(auditLog.actorId, u.id))).map((a) => a.action);
    expect(actions).toContain("auth.logout");
  });

  it("missing CSRF header is 403 on every mutating route", async () => {
    const app = buildApp({ db });
    const { sid } = await signup(app);
    const cases = [
      { method: "POST", url: "/api/v1/auth/signup", payload: { email: freshEmail(), password: PASSWORD, displayName: "X" } },
      { method: "POST", url: "/api/v1/auth/login", payload: { email: freshEmail(), password: PASSWORD } },
      { method: "POST", url: "/api/v1/auth/logout" },
      { method: "PATCH", url: "/api/v1/me", payload: { bio: "hi" } },
    ] as const;
    for (const c of cases) {
      const res = await app.inject({ ...c, cookies: { [SESSION_COOKIE]: sid! } });
      expect(res.statusCode, `${c.method} ${c.url}`).toBe(403);
    }
    // wrong value is refused too
    const bad = await app.inject({
      method: "PATCH", url: "/api/v1/me", headers: { "x-commons": "yes" }, cookies: { [SESSION_COOKIE]: sid! },
      payload: { bio: "hi" },
    });
    expect(bad.statusCode).toBe(403);
    // and the session survived the refused logout
    const me = await app.inject({ method: "GET", url: "/api/v1/me", cookies: { [SESSION_COOKIE]: sid! } });
    expect(me.statusCode).toBe(200);
  });

  it("rate limit trips at the 11th try", async () => {
    const app = buildApp({ db });
    const { email } = await signup(app);
    const attempt = (password: string, ip = "10.0.0.1") =>
      app.inject({ method: "POST", url: "/api/v1/auth/login", headers: H, remoteAddress: ip, payload: { email, password } });
    for (let i = 1; i <= 10; i++) expect((await attempt("wrong password!")).statusCode, `try ${i}`).toBe(401);
    const eleventh = await attempt(PASSWORD); // even the right password is refused now
    expect(eleventh.statusCode).toBe(429);
    expect(Number(eleventh.headers["retry-after"])).toBeGreaterThan(0);
    // keyed by IP+email: another IP is unaffected
    expect((await attempt(PASSWORD, "10.0.0.2")).statusCode).toBe(200);
  });

  it("PATCH /me updates name/avatar/bio and audits it", async () => {
    const app = buildApp({ db });
    const { sid } = await signup(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/v1/me", headers: H, cookies: { [SESSION_COOKIE]: sid! },
      payload: { displayName: "  Renamed  ", avatar: { kind: "sprite", rows: Array.from({ length: 16 }, () => "k".repeat(16)) }, bio: "builder" }, // run 3: no photos
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ displayName: "Renamed", avatar: { kind: "sprite", rows: Array.from({ length: 16 }, () => "k".repeat(16)) }, bio: "builder" });
    const cleared = await app.inject({
      method: "PATCH", url: "/api/v1/me", headers: H, cookies: { [SESSION_COOKIE]: sid! }, payload: { bio: null },
    });
    expect(cleared.json().bio).toBeNull();
    const unknownField = await app.inject({
      method: "PATCH", url: "/api/v1/me", headers: H, cookies: { [SESSION_COOKIE]: sid! }, payload: { email: "x@y.z" },
    });
    expect(unknownField.statusCode).toBe(400);
    const id = res.json().id as string;
    const actions = (await db.select().from(auditLog).where(eq(auditLog.actorId, id))).map((a) => a.action);
    expect(actions.filter((a) => a === "me.update")).toHaveLength(2);
  });

  it("PATCH /me without a session is 401", async () => {
    const app = buildApp({ db });
    const res = await app.inject({ method: "PATCH", url: "/api/v1/me", headers: H, payload: { bio: "x" } });
    expect(res.statusCode).toBe(401);
  });
});
