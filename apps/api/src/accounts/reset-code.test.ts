// What: decision 11 of 2026-12-04 (TG 37223; outside review M2), the reset by an admin-made code (accounts/reset.ts,
// accounts/reset-routes.ts):
//   - a site admin makes a code for a named person (201: the code once, its expiry 24 hours on, the person); the store
//     holds only its hash; making and using are audited (ids only); a member, a signed-out caller and an agent key get
//     the admin gate's 404; an unknown email is the admin's 404 in words;
//   - the person sets a new password with it: every session of theirs ends (sockets told), the old password is refused
//     and the new one works; the code can't be used twice; an expired code, someone else's code, a code made before a
//     newer one, and an unknown email all get the ONE refusal; argon2 runs only for a code that matched;
//   - refusals are counted per address before any lookup: the 11th refused try in 15 minutes is 429 (a good code
//     too); a burst of 40 at once makes at most RESETS_AT_ONCE lookups; an IPv6 /64 is one address.
// Why: there is no email service, so a forgotten password needed someone with the database.
// How to tell it works: `npm test -w apps/api -- reset-code` (PGlite in memory, a fake app clock for the expiry).
// What makes it stale: an email service, or a reset that signs the person in.
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { ACCOUNT_SENTENCES, RESET_CODE_HOURS, SESSION_COOKIE, normalizeInviteCode, type ResetCodeList } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { auditLog, passwordResets, sessions, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "./rate-limit.js";
import { PasswordWork } from "./password.js";
import { hashInviteCode } from "../beta/site-invites.js";
import { RESETS_AT_ONCE, RESET_TRIES } from "./reset-routes.js";

class CountingWork extends PasswordWork {
  runs = 0;
  /** Card #20: run once before the next argon2, i.e. after a use's lookup matched and before its UPDATE. */
  before?: () => Promise<void>;
  override async run<T>(job: () => Promise<T>): Promise<T> {
    this.runs++;
    const before = this.before;
    this.before = undefined;
    if (before) await before();
    return super.run(job);
  }
}

const HOUR = 60 * 60 * 1000;
const PASSWORD = "correct horse battery";
let db: Db;
let close: () => Promise<void>;
let t = Date.UTC(2027, 1, 1);
const clock = () => new Date(t);
const bus = new InProcessBus();
const endedSessions: string[] = [];
const work = new CountingWork();
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  bus.subscribeSessionEnded((id) => endedSessions.push(id));
  app = buildApp({
    db, bus, clock, passwordWork: work, badKeyLimiter: new LoginLimiter(100_000), loginLimiter: new LoginLimiter(100_000),
    resetLimiter: new LoginLimiter(100_000), sessionSweepMs: 0,
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
async function account(admin = false) {
  const email = `reset-${++n}@example.com`;
  const res = await app.inject({
    method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" }, payload: { email, password: PASSWORD, displayName: `Reset ${n}` },
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  if (admin) await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, id));
  const sid = res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  const req = (method: "GET" | "POST", url: string, payload?: object) => app.inject({
    method, url: `/api/v1/${url}`, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: sid }, ...(payload ? { payload } : {}),
  });
  return { id, email, sid, req };
}
const reset = (payload: object, ip = "10.0.0.1", a = app) =>
  a.inject({ method: "POST", url: "/api/v1/auth/reset", headers: { "x-commons": "1" }, payload, remoteAddress: ip });
const login = (email: string, password: string) =>
  app.inject({ method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1" }, payload: { email, password } });
const audits = async (action: string, target: string) =>
  (await db.select().from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.target, target))));

let admin: Awaited<ReturnType<typeof account>>;
beforeAll(async () => { admin = await account(true); });

async function codeFor(email: string): Promise<string> {
  const res = await admin.req("POST", "admin/password-resets", { email });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().code as string;
}

describe("making a reset code (site admins)", () => {
  it("201: the code once, 24 hours, the person; only a hash is stored; audited by the admin", async () => {
    const p = await account();
    const res = await admin.req("POST", "admin/password-resets", { email: `  ${p.email.toUpperCase()} ` });
    expect(res.statusCode, res.body).toBe(201);
    const made = res.json();
    expect(made.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
    expect(new Date(made.expiresAt).getTime()).toBe(t + RESET_CODE_HOURS * HOUR);
    expect(made.user).toEqual({ id: p.id, name: `Reset ${n}`, email: p.email });
    const rows = await db.select().from(passwordResets).where(eq(passwordResets.userId, p.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].codeHash).toBe(hashInviteCode(normalizeInviteCode(made.code)));
    expect(JSON.stringify(rows)).not.toContain(normalizeInviteCode(made.code));
    const a = await audits("auth.reset_code.create", `user:${p.id}`);
    expect(a).toHaveLength(1);
    expect(a[0].actorId).toBe(admin.id);
    expect(JSON.stringify(a)).not.toContain(normalizeInviteCode(made.code));
  });

  it("an unknown email is the admin's 404 in words; a member, a signed-out caller and an agent key get the gate's 404", async () => {
    const unknown = await admin.req("POST", "admin/password-resets", { email: "nobody-here@example.com" });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error).toBe(ACCOUNT_SENTENCES.noAccount);
    const m = await account();
    const member = await m.req("POST", "admin/password-resets", { email: admin.email });
    expect(member.statusCode).toBe(404);
    expect(member.json().error).not.toBe(ACCOUNT_SENTENCES.noAccount);
    const out = await app.inject({ method: "POST", url: "/api/v1/admin/password-resets", headers: { "x-commons": "1" }, payload: { email: admin.email } });
    expect(out.statusCode).toBe(404);
    const made = await m.req("POST", "agents", { name: `Reset Bot ${n}` });
    const agent = await app.inject({
      method: "POST", url: "/api/v1/admin/password-resets", headers: { authorization: `Bearer ${made.json().key}` }, payload: { email: admin.email },
    });
    expect(agent.statusCode).toBe(404);
    expect(await db.select().from(passwordResets).where(eq(passwordResets.userId, admin.id))).toHaveLength(0);
  });

  // Review B-11 (2026-12-06): an admin's reset is never silent, and one admin can't take over another's account.
  it("review B-11: the person's bell says a site admin made a code for their account (a kind no block stops)", async () => {
    const p = await account();
    await codeFor(p.email);
    const page = (await p.req("GET", "notifications")).json() as { notifications: { kind: string; readAt?: string | null }[] };
    const lines = page.notifications.filter((x) => x.kind === "account.reset_code");
    expect(lines).toHaveLength(1);
    expect(lines[0].readAt ?? null).toBeNull();
    // A second code is a second line (each make is something the person should hear of).
    await codeFor(p.email);
    const again = (await p.req("GET", "notifications")).json() as { notifications: { kind: string }[] };
    expect(again.notifications.filter((x) => x.kind === "account.reset_code")).toHaveLength(2);
  });

  it("review B-11: a site admin can't make a code for another site admin (403 in words; nothing stored); their own is the shell's", async () => {
    const other = await account(true);
    const res = await admin.req("POST", "admin/password-resets", { email: other.email });
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error).toBe(ACCOUNT_SENTENCES.resetCodeAdmin);
    expect(await db.select().from(passwordResets).where(eq(passwordResets.userId, other.id))).toHaveLength(0);
    expect(await audits("auth.reset_code.create", `user:${other.id}`)).toHaveLength(0);
  });
});

describe("listing the codes that still work (site admins; the Admin home, ticket d-20261205-233802)", () => {
  const listed = async () => {
    const res = await admin.req("GET", "admin/password-resets");
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as ResetCodeList;
  };

  it("newest first, with whose it is and who made it; never the code or its hash", async () => {
    const p = await account();
    const q = await account();
    const pCode = await codeFor(p.email);
    t += 1000;
    const qCode = await codeFor(q.email);
    const res = await admin.req("GET", "admin/password-resets");
    const body = res.json() as ResetCodeList;
    const mine = body.codes.filter((c) => c.user.id === p.id || c.user.id === q.id);
    expect(mine.map((c) => c.user.id)).toEqual([q.id, p.id]);
    expect(mine[0]).toEqual({
      id: expect.any(String), user: { id: q.id, name: expect.stringMatching(/^Reset \d+$/), email: q.email },
      createdBy: { id: admin.id, name: expect.stringMatching(/^Reset \d+$/) },
      createdAt: new Date(t).toISOString(), expiresAt: new Date(t + RESET_CODE_HOURS * HOUR).toISOString(),
    });
    for (const code of [pCode, qCode]) {
      expect(res.body).not.toContain(code);
      expect(res.body).not.toContain(normalizeInviteCode(code));
      expect(res.body).not.toContain(hashInviteCode(normalizeInviteCode(code)));
    }
    expect(res.body).not.toMatch(/codeHash|code_hash|"code"/);
  });

  it("a used code, an expired code and a code replaced by a newer one are not listed", async () => {
    const used = await account();
    const usedCode = await codeFor(used.email);
    expect((await reset({ email: used.email, code: usedCode, newPassword: "a brand new password" })).statusCode).toBe(204);
    const twice = await account();
    await codeFor(twice.email);
    await codeFor(twice.email); // the first is deleted by the second
    const old = await account();
    await codeFor(old.email);
    let ids = (await listed()).codes.map((c) => c.user.id);
    expect(ids).not.toContain(used.id);
    expect(ids.filter((id) => id === twice.id)).toHaveLength(1);
    expect(ids).toContain(old.id);
    t += RESET_CODE_HOURS * HOUR; // every code made so far has passed its last moment
    ids = (await listed()).codes.map((c) => c.user.id);
    expect(ids).not.toContain(old.id);
    expect(ids).not.toContain(twice.id);
  });

  it("a member, a signed-out caller and an agent key get the gate's 404; nothing is listed for them", async () => {
    const p = await account();
    await codeFor(p.email);
    const m = await account();
    const member = await m.req("GET", "admin/password-resets");
    expect(member.statusCode).toBe(404);
    expect(member.json()).toEqual({ error: "Not found" });
    const out = await app.inject({ method: "GET", url: "/api/v1/admin/password-resets" });
    expect(out.statusCode).toBe(404);
    expect(out.json()).toEqual({ error: "Not found" });
    const made = await m.req("POST", "agents", { name: `Reset Lister ${n}` });
    const agent = await app.inject({ method: "GET", url: "/api/v1/admin/password-resets", headers: { authorization: `Bearer ${made.json().key}` } });
    expect(agent.statusCode).toBe(404);
    expect(agent.body).not.toContain(p.email);
  });
});

// Card #20 (2026-12-06): the list handler's own SQL. The answer carrying no hash (above) could also hold because a later
// map dropped it; this pins that the hash never leaves the database for the list at all.
describe("card #20: the list never selects code_hash", () => {
  it("GET /admin/password-resets runs no statement that reads password_resets.code_hash; the answer has no code or hash", async () => {
    const client = new PGlite();
    const statements: string[] = [];
    const logged = drizzle(client, { schema, logger: { logQuery: (q) => { statements.push(q); } } });
    await migrate(logged, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
    const a2 = buildApp({ db: logged as unknown as Db, clock, badKeyLimiter: new LoginLimiter(100_000), sessionSweepMs: 0 });
    try {
      await a2.ready();
      const up = async (email: string) => {
        const res = await a2.inject({
          method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" }, payload: { email, password: PASSWORD, displayName: email.split("@")[0] },
        });
        expect(res.statusCode, res.body).toBe(201);
        return { id: res.json().id as string, sid: res.cookies.find((c) => c.name === SESSION_COOKIE)!.value };
      };
      const boss = await up("list-boss@example.com");
      await up("list-person@example.com");
      await logged.update(users).set({ isSiteAdmin: true }).where(eq(users.id, boss.id));
      const as = (method: "GET" | "POST", url: string, payload?: object) => a2.inject({
        method, url: `/api/v1/${url}`, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: boss.sid }, ...(payload ? { payload } : {}),
      });
      const made = await as("POST", "admin/password-resets", { email: "list-person@example.com" });
      expect(made.statusCode, made.body).toBe(201);
      const code = normalizeInviteCode(made.json().code);
      statements.length = 0;
      const res = await as("GET", "admin/password-resets");
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as ResetCodeList).codes).toHaveLength(1);
      const reads = statements.filter((s) => s.includes("password_resets"));
      expect(reads.length, statements.join("\n")).toBeGreaterThan(0);
      for (const s of reads) expect(s, s).not.toMatch(/code_hash/);
      expect(res.body).not.toContain(code);
      expect(res.body).not.toContain(hashInviteCode(code));
      expect(res.body).not.toMatch(/codeHash|code_hash|"code"/);
    } finally {
      await a2.close();
      await client.close();
    }
  }, 60_000);
});

// Card #20 (2026-12-06): a site admin revokes a reset code (POST /admin/password-resets/:id/revoke), mirroring the
// invites' revoke: one conditional UPDATE plus an audit row (`auth.reset_code.revoke`). A revoked code never resets.
describe("card #20: revoking a reset code (site admins)", () => {
  const idOf = async (userId: string) => {
    const [row] = await db.select({ id: passwordResets.id }).from(passwordResets).where(eq(passwordResets.userId, userId));
    return row.id;
  };
  const revoke = (id: string, who = admin) => who.req("POST", `admin/password-resets/${id}/revoke`);

  it("200 with the code's view and revokedAt; stored in revoked_at (not used_at); audited; gone from the list; it no longer resets", async () => {
    const p = await account();
    const code = await codeFor(p.email);
    const id = await idOf(p.id);
    const res = await revoke(id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      id, user: { id: p.id, name: expect.stringMatching(/^Reset \d+$/), email: p.email },
      createdBy: { id: admin.id, name: expect.stringMatching(/^Reset \d+$/) },
      createdAt: new Date(t).toISOString(), expiresAt: new Date(t + RESET_CODE_HOURS * HOUR).toISOString(), revokedAt: new Date(t).toISOString(),
    });
    expect(res.body).not.toContain(normalizeInviteCode(code));
    expect(res.body).not.toContain(hashInviteCode(normalizeInviteCode(code)));
    const [row] = await db.select().from(passwordResets).where(eq(passwordResets.id, id));
    expect(row.revokedAt?.getTime()).toBe(t);
    expect(row.usedAt).toBeNull();
    const a = await audits("auth.reset_code.revoke", `password_reset:${id}`);
    expect(a).toHaveLength(1);
    expect(a[0].actorId).toBe(admin.id);
    const listed = (await admin.req("GET", "admin/password-resets")).json() as ResetCodeList;
    expect(listed.codes.map((c) => c.id)).not.toContain(id);
    const runs = work.runs;
    const used = await reset({ email: p.email, code, newPassword: "a brand new password" });
    expect(used.statusCode).toBe(400);
    expect(used.json()).toEqual({ error: ACCOUNT_SENTENCES.resetRefused });
    expect(work.runs).toBe(runs); // refused at the lookup: no argon2
    expect((await login(p.email, PASSWORD)).statusCode).toBe(200);
    expect((await login(p.email, "a brand new password")).statusCode).toBe(401);
    expect(await audits("auth.reset_code.use", `user:${p.id}`)).toHaveLength(0);
  });

  it("again: the same answer and the first revokedAt, no second audit row; an unknown or malformed id 404 in words; a used code 409", async () => {
    const p = await account();
    await codeFor(p.email);
    const id = await idOf(p.id);
    const first = await revoke(id);
    t += 1000;
    const again = await revoke(id);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect(await audits("auth.reset_code.revoke", `password_reset:${id}`)).toHaveLength(1);
    for (const bad of ["00000000-0000-4000-8000-000000000000", "not-an-id"]) {
      const res = await revoke(bad);
      expect(res.statusCode, bad).toBe(404);
      expect(res.json(), bad).toEqual({ error: ACCOUNT_SENTENCES.resetCodeNotFound });
    }
    const q = await account();
    const qCode = await codeFor(q.email);
    const qId = await idOf(q.id);
    expect((await reset({ email: q.email, code: qCode, newPassword: "a brand new password" })).statusCode).toBe(204);
    const late = await revoke(qId);
    expect(late.statusCode).toBe(409);
    expect(late.json()).toEqual({ error: ACCOUNT_SENTENCES.resetCodeUsed });
    const [row] = await db.select().from(passwordResets).where(eq(passwordResets.id, qId));
    expect(row.revokedAt).toBeNull();
    expect(await audits("auth.reset_code.revoke", `password_reset:${qId}`)).toHaveLength(0);
  });

  it("a member and a signed-out caller get the gate's 404, an agent key the hook's 403 (people only); nothing is revoked", async () => {
    const p = await account();
    const code = await codeFor(p.email);
    const id = await idOf(p.id);
    const m = await account();
    const member = await revoke(id, m);
    expect(member.statusCode).toBe(404);
    expect(member.json()).toEqual({ error: "Not found" });
    const out = await app.inject({ method: "POST", url: `/api/v1/admin/password-resets/${id}/revoke`, headers: { "x-commons": "1" } });
    expect(out.statusCode).toBe(404);
    expect(out.json()).toEqual({ error: "Not found" });
    const made = await m.req("POST", "agents", { name: `Reset Revoker ${n}` });
    const agent = await app.inject({ method: "POST", url: `/api/v1/admin/password-resets/${id}/revoke`, headers: { authorization: `Bearer ${made.json().key}` } });
    expect(agent.statusCode).toBe(403);
    const [row] = await db.select().from(passwordResets).where(eq(passwordResets.id, id));
    expect(row.revokedAt).toBeNull();
    expect(await audits("auth.reset_code.revoke", `password_reset:${id}`)).toHaveLength(0);
    expect((await reset({ email: p.email, code, newPassword: "a brand new password" })).statusCode).toBe(204);
  });

  it("a use racing a revoke fails cleanly: the revoke lands after the use's lookup, before its UPDATE; 400, nothing changed", async () => {
    const p = await account();
    expect((await login(p.email, PASSWORD)).statusCode).toBe(200);
    const code = await codeFor(p.email);
    const id = await idOf(p.id);
    let revoked: Awaited<ReturnType<typeof revoke>> | undefined;
    work.before = async () => { revoked = await revoke(id); }; // the lookup matched; argon2 is next, then the UPDATE
    const runs = work.runs;
    const used = await reset({ email: p.email, code, newPassword: "a brand new password" });
    expect(work.runs).toBe(runs + 1); // the lookup did match: the revoke came between it and the UPDATE
    expect(revoked?.statusCode, revoked?.body).toBe(200);
    expect(used.statusCode, used.body).toBe(400);
    expect(used.json()).toEqual({ error: ACCOUNT_SENTENCES.resetRefused });
    const [row] = await db.select().from(passwordResets).where(eq(passwordResets.id, id));
    expect(row.usedAt).toBeNull();
    expect(row.revokedAt).not.toBeNull();
    expect((await login(p.email, PASSWORD)).statusCode).toBe(200); // the old password still works
    expect((await login(p.email, "a brand new password")).statusCode).toBe(401);
    expect(await db.select().from(sessions).where(eq(sessions.userId, p.id))).not.toHaveLength(0); // no session ended
    expect(await audits("auth.reset_code.use", `user:${p.id}`)).toHaveLength(0);
  });

  it("a use and a revoke sent together: exactly one wins, and the loser's answer says so (never both)", async () => {
    for (let i = 0; i < 4; i++) {
      const p = await account();
      const code = await codeFor(p.email);
      const id = await idOf(p.id);
      const [used, rev] = await Promise.all([reset({ email: p.email, code, newPassword: "a brand new password" }), revoke(id)]);
      const [row] = await db.select().from(passwordResets).where(eq(passwordResets.id, id));
      if (used.statusCode === 204) {
        expect(rev.statusCode, rev.body).toBe(409);
        expect(rev.json()).toEqual({ error: ACCOUNT_SENTENCES.resetCodeUsed });
        expect(row.usedAt).not.toBeNull();
        expect(row.revokedAt).toBeNull();
        expect((await login(p.email, "a brand new password")).statusCode).toBe(200);
      } else {
        expect(used.statusCode, used.body).toBe(400);
        expect(used.json()).toEqual({ error: ACCOUNT_SENTENCES.resetRefused });
        expect(rev.statusCode, rev.body).toBe(200);
        expect(row.usedAt).toBeNull();
        expect(row.revokedAt).not.toBeNull();
        expect((await login(p.email, PASSWORD)).statusCode).toBe(200);
      }
    }
  });
});

describe("using a reset code (anyone, no session)", () => {
  it("sets the password, ends every session of the person (sockets told), works once; audited by the person", async () => {
    const p = await account();
    expect((await login(p.email, PASSWORD)).statusCode).toBe(200); // a second session
    const code = await codeFor(p.email);
    endedSessions.length = 0;
    const runs = work.runs;
    const res = await reset({ email: p.email, code: code.toLowerCase().replace(/-/g, " "), newPassword: "a brand new password" });
    expect(res.statusCode, res.body).toBe(204);
    expect(work.runs).toBe(runs + 1); // the new hash
    expect(await db.select().from(sessions).where(eq(sessions.userId, p.id))).toHaveLength(0);
    expect(endedSessions).toHaveLength(2);
    expect((await p.req("GET", "me")).statusCode).toBe(401);
    expect((await login(p.email, PASSWORD)).statusCode).toBe(401);
    expect((await login(p.email, "a brand new password")).statusCode).toBe(200);
    const again = await reset({ email: p.email, code, newPassword: "yet another password" });
    expect(again.statusCode).toBe(400);
    expect(again.json().error).toBe(ACCOUNT_SENTENCES.resetRefused);
    expect((await login(p.email, "a brand new password")).statusCode).toBe(200);
    const a = await audits("auth.reset_code.use", `user:${p.id}`);
    expect(a).toHaveLength(1);
    expect(a[0].actorId).toBe(p.id);
  });

  it("the one refusal, with no argon2: unknown email, wrong code, expired, someone else's, replaced by a newer one", async () => {
    const p = await account();
    const q = await account();
    const qCode = await codeFor(q.email);
    const first = await codeFor(p.email);
    const second = await codeFor(p.email); // the first is gone now
    const runs = work.runs;
    const tries: Record<string, object> = {
      "unknown email": { email: "nobody-at-all@example.com", code: second, newPassword: "a brand new password" },
      "wrong code": { email: p.email, code: "AAAAA-AAAAA-AAAAA-AAAAA", newPassword: "a brand new password" },
      "not a code": { email: p.email, code: "hello", newPassword: "a brand new password" },
      "someone else's": { email: p.email, code: qCode, newPassword: "a brand new password" },
      "replaced": { email: p.email, code: first, newPassword: "a brand new password" },
    };
    for (const [what, body] of Object.entries(tries)) {
      const res = await reset(body);
      expect(res.statusCode, what).toBe(400);
      expect(res.json(), what).toEqual({ error: ACCOUNT_SENTENCES.resetRefused });
    }
    t += RESET_CODE_HOURS * HOUR; // the second code's last moment has passed
    const expired = await reset({ email: p.email, code: second, newPassword: "a brand new password" });
    expect(expired.statusCode).toBe(400);
    expect(expired.json()).toEqual({ error: ACCOUNT_SENTENCES.resetRefused });
    expect(work.runs).toBe(runs);
    expect((await login(p.email, PASSWORD)).statusCode).toBe(200);
    expect((await login(q.email, PASSWORD)).statusCode).toBe(200);
  });

  it("a short new password is refused before the lookup, in words, and the code stays good", async () => {
    const p = await account();
    const code = await codeFor(p.email);
    const res = await reset({ email: p.email, code, newPassword: "short" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/at least/);
    expect((await reset({ email: p.email, code, newPassword: "long enough now" })).statusCode).toBe(204);
  });
});

describe("the reset's limit per address (counted before any lookup)", () => {
  it("the 11th refused try in 15 minutes is 429, a good code included; another address is not held; an IPv6 /64 is one", async () => {
    const limited = buildApp({ db, clock, passwordWork: work, badKeyLimiter: new LoginLimiter(100_000), sessionSweepMs: 0 });
    await limited.ready();
    try {
      const p = await account();
      const code = await codeFor(p.email);
      for (let i = 0; i < RESET_TRIES; i++) {
        expect((await reset({ email: p.email, code: "AAAAA-AAAAA-AAAAA-AAAAA", newPassword: "a brand new password" }, `2001:db8:1:2::${i + 1}`, limited)).statusCode).toBe(400);
      }
      const held = await reset({ email: p.email, code, newPassword: "a brand new password" }, "2001:db8:1:2::ffff", limited);
      expect(held.statusCode).toBe(429);
      expect(held.json().error).toBe(ACCOUNT_SENTENCES.resetTooFast);
      expect(Number(held.headers["retry-after"])).toBeGreaterThan(0);
      expect((await reset({ email: p.email, code, newPassword: "a brand new password" }, "10.9.9.9", limited)).statusCode).toBe(204);
    } finally {
      await limited.close();
    }
  });

  it("a burst of 40 at once from one address: at most RESETS_AT_ONCE under way, none once RESET_TRIES failed", async () => {
    let lookups = 0;
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    const { fileURLToPath } = await import("node:url");
    const { schema } = await import("../db/index.js");
    const client = new PGlite();
    const d = drizzle(client, { schema, logger: { logQuery: (q) => { if (q.includes("password_resets where code_hash >=")) lookups++; } } });
    await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
    const burstApp = buildApp({ db: d as unknown as Db, badKeyLimiter: new LoginLimiter(100_000), sessionSweepMs: 0 });
    await burstApp.ready();
    try {
      const answers = await Promise.all(Array.from({ length: 40 }, (_, i) =>
        reset({ email: `x${i}@example.com`, code: "AAAAA-AAAAA-AAAAA-AAAAA", newPassword: "a brand new password" }, "10.7.7.7", burstApp)));
      const codes = answers.map((r) => r.statusCode);
      // At most RESETS_AT_ONCE under way at a time, and none starts once RESET_TRIES have failed: without the reserve
      // every one of the 40 reached the lookup.
      expect(lookups).toBeLessThanOrEqual(RESETS_AT_ONCE + RESET_TRIES);
      expect(lookups).toBe(codes.filter((c) => c === 400).length);
      expect(codes.filter((c) => c === 429).length).toBeGreaterThanOrEqual(40 - RESETS_AT_ONCE - RESET_TRIES);
      console.log(`[reset burst] 40 at once: ${lookups} lookups, ${codes.filter((c) => c === 429).length} answered 429`);
    } finally {
      await burstApp.close();
      await client.close();
    }
  });
});
