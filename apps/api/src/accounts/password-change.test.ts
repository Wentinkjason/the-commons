// What: decision 11 of 2026-12-04 (TG 37223; outside review M2), the signed-in half:
//   - CHANGE PASSWORD (POST /me/password): the old password stops working and the new one works; the person's OTHER
//     sessions end (their rows go and their sockets are told: bus session.ended) while the one making the change stays;
//     an audit row; a wrong current password is 400 in words and counted (the 11th try in 15 minutes is 429, a right
//     password included); the same password twice, a short one and a missing field cost no argon2 run; an agent key 403;
//   - SIGN OUT EVERYWHERE (POST /auth/logout-all): every session of the person ends, this one included (the cookie is
//     cleared and /me is 401 for every browser), another person's sessions stay; an audit row;
//   - a login (and a sign-up) deletes the session its browser already had.
// Why: there was no way to change a password, no way to end a stolen session, and every login added a session that
// lived on beside the old one.
// How to tell it works: `npm test -w apps/api -- password-change` (PGlite in memory).
// What makes it stale: an email service (a change could then mail the person), or agents getting passwords.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { ACCOUNT_SENTENCES, SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, sessions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "./rate-limit.js";
import { PasswordWork } from "./password.js";

class CountingWork extends PasswordWork {
  runs = 0;
  override async run<T>(job: () => Promise<T>): Promise<T> {
    this.runs++;
    return super.run(job);
  }
}

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const endedSessions: string[] = [];
const work = new CountingWork();
beforeAll(async () => {
  ({ db, close } = await testDb());
  bus.subscribeSessionEnded((id) => endedSessions.push(id));
  app = buildApp({ db, bus, passwordWork: work, badKeyLimiter: new LoginLimiter(100_000), loginLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const PASSWORD = "correct horse battery";
let n = 0;

interface Browser { sid: string; req: (method: string, url: string, payload?: object) => ReturnType<typeof app.inject> }
const browser = (sid: string): Browser => ({
  sid,
  req: (method, url, payload) => app.inject({
    method: method as "GET", url: `/api/v1/${url}`, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: sid },
    ...(payload !== undefined ? { payload } : {}),
  }),
});
const cookieOf = (res: { cookies: { name: string; value: string }[] }) => res.cookies.find((c) => c.name === SESSION_COOKIE)?.value;

async function account(): Promise<{ id: string; email: string; first: Browser }> {
  const email = `pw-${++n}-${Date.now()}@example.com`;
  const res = await app.inject({
    method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" }, payload: { email, password: PASSWORD, displayName: `Pw Person ${n}` },
  });
  expect(res.statusCode, res.body).toBe(201);
  return { id: res.json().id, email, first: browser(cookieOf(res)!) };
}
const login = (email: string, password: string, sid?: string) => app.inject({
  method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1" }, payload: { email, password },
  ...(sid ? { cookies: { [SESSION_COOKIE]: sid } } : {}),
});
async function signedIn(email: string, password = PASSWORD): Promise<Browser> {
  const res = await login(email, password);
  expect(res.statusCode, res.body).toBe(200);
  return browser(cookieOf(res)!);
}
const sessionCount = async (userId: string) => (await db.select().from(sessions).where(eq(sessions.userId, userId))).length;
const auditCount = async (userId: string, action: string) =>
  (await db.select().from(auditLog).where(and(eq(auditLog.actorId, userId), eq(auditLog.action, action)))).length;

describe("CHANGE PASSWORD (decision 11)", () => {
  it("the new password works, the old is refused; other sessions end, this one stays; sockets told; audited", async () => {
    const a = await account();
    const phone = await signedIn(a.email);
    const laptop = await signedIn(a.email);
    const other = await account(); // someone else: untouched
    expect(await sessionCount(a.id)).toBe(3);
    endedSessions.length = 0;
    const res = await a.first.req("POST", "me/password", { currentPassword: PASSWORD, newPassword: "a new horse battery" });
    expect(res.statusCode, res.body).toBe(204);
    expect(await sessionCount(a.id)).toBe(1);
    expect((await a.first.req("GET", "me")).statusCode).toBe(200);
    expect((await phone.req("GET", "me")).statusCode).toBe(401);
    expect((await laptop.req("GET", "me")).statusCode).toBe(401);
    expect(endedSessions).toHaveLength(2);
    expect((await other.first.req("GET", "me")).statusCode).toBe(200);
    expect((await login(a.email, PASSWORD)).statusCode).toBe(401);
    expect((await login(a.email, "a new horse battery")).statusCode).toBe(200);
    expect(await auditCount(a.id, "auth.password_change")).toBe(1);
  });

  it("a wrong current password is 400 in words; the 11th try in 15 minutes is 429, the right password too", async () => {
    const a = await account();
    for (let i = 0; i < 10; i++) {
      const res = await a.first.req("POST", "me/password", { currentPassword: `not it ${i} at all`, newPassword: "a new horse battery" });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe(ACCOUNT_SENTENCES.currentWrong);
    }
    const late = await a.first.req("POST", "me/password", { currentPassword: PASSWORD, newPassword: "a new horse battery" });
    expect(late.statusCode).toBe(429);
    expect(late.json().error).toBe(ACCOUNT_SENTENCES.changeTooFast);
    expect(Number(late.headers["retry-after"])).toBeGreaterThan(0);
    expect((await login(a.email, PASSWORD)).statusCode).toBe(200); // nothing changed
  });

  it("cheap refusals cost no argon2: the same password twice, a short one, a missing field", async () => {
    const a = await account();
    const before = work.runs;
    const same = await a.first.req("POST", "me/password", { currentPassword: PASSWORD, newPassword: PASSWORD });
    expect(same.statusCode).toBe(400);
    expect(same.json().error).toBe(ACCOUNT_SENTENCES.samePassword);
    expect((await a.first.req("POST", "me/password", { currentPassword: PASSWORD, newPassword: "short" })).statusCode).toBe(400);
    expect((await a.first.req("POST", "me/password", { currentPassword: PASSWORD })).statusCode).toBe(400);
    expect((await a.first.req("POST", "me/password", { currentPassword: "x".repeat(2000), newPassword: "a new horse battery" })).statusCode).toBe(400);
    expect(work.runs).toBe(before);
    // Signed out: 401 before anything.
    const out = await app.inject({ method: "POST", url: "/api/v1/me/password", headers: { "x-commons": "1" }, payload: { currentPassword: PASSWORD, newPassword: "a new horse battery" } });
    expect(out.statusCode).toBe(401);
    expect(work.runs).toBe(before);
  });

  it("an agent key can't (the hook's 403)", async () => {
    const a = await account();
    const made = await a.first.req("POST", "agents", { name: `Pw Bot ${n}` });
    expect(made.statusCode).toBe(201);
    const res = await app.inject({
      method: "POST", url: "/api/v1/me/password", headers: { authorization: `Bearer ${made.json().key}` },
      payload: { currentPassword: PASSWORD, newPassword: "a new horse battery" },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("SIGN OUT EVERYWHERE (decision 11)", () => {
  it("every session of the person ends, this one included; the cookie is cleared; others untouched; audited", async () => {
    const a = await account();
    const phone = await signedIn(a.email);
    const other = await account();
    endedSessions.length = 0;
    const res = await phone.req("POST", "auth/logout-all");
    expect(res.statusCode).toBe(204);
    const cleared = res.cookies.find((c) => c.name === SESSION_COOKIE);
    expect(cleared?.value).toBe("");
    expect(await sessionCount(a.id)).toBe(0);
    expect(endedSessions).toHaveLength(2);
    expect((await phone.req("GET", "me")).statusCode).toBe(401);
    expect((await a.first.req("GET", "me")).statusCode).toBe(401);
    expect((await other.first.req("GET", "me")).statusCode).toBe(200);
    expect(await auditCount(a.id, "auth.logout_all")).toBe(1);
    // Signed out now: 401, nothing written.
    expect((await phone.req("POST", "auth/logout-all")).statusCode).toBe(401);
    expect(await auditCount(a.id, "auth.logout_all")).toBe(1);
  });
});

describe("a login deletes the session its browser already had (decision 11)", () => {
  it("the same person signing in again in the same browser: one session, the old cookie dead, its socket told", async () => {
    const a = await account();
    endedSessions.length = 0;
    const again = await login(a.email, PASSWORD, a.first.sid);
    expect(again.statusCode).toBe(200);
    expect(await sessionCount(a.id)).toBe(1);
    expect((await a.first.req("GET", "me")).statusCode).toBe(401);
    expect((await browser(cookieOf(again)!).req("GET", "me")).statusCode).toBe(200);
    expect(endedSessions).toHaveLength(1);
  });

  it("someone else signing in in that browser ends the first person's session there; a failed login ends nothing", async () => {
    const a = await account();
    const b = await account();
    expect((await login(b.email, "wrong password!!", a.first.sid)).statusCode).toBe(401);
    expect((await a.first.req("GET", "me")).statusCode).toBe(200);
    const res = await login(b.email, PASSWORD, a.first.sid);
    expect(res.statusCode).toBe(200);
    expect(await sessionCount(a.id)).toBe(0);
    expect(await sessionCount(b.id)).toBe(2);
  });

  it("a sign-up in a signed-in browser ends that browser's old session too", async () => {
    const a = await account();
    const res = await app.inject({
      method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: a.first.sid },
      payload: { email: `pw-new-${Date.now()}@example.com`, password: PASSWORD, displayName: `Pw New ${++n}` },
    });
    expect(res.statusCode).toBe(201);
    expect(await sessionCount(a.id)).toBe(0);
  });
});
