// What: decision 11 of 2026-12-04 (TG 37223; outside review M2): a session ends SESSION_MAX_DAYS (90) after the sign-in
// that made it, however much it is used. The 30-day slide stays but never reaches past the cap; a row past the cap is
// refused and deleted when presented (its expires_at notwithstanding: rows slid before this change), and the edge's
// second look (liveSessionUser) refuses it too; the cookie's max-age shrinks toward the cap; the sweep deletes ended rows
// (expired, or past the cap) and expired reset codes, and nothing live.
// Why: a stolen cookie used every day used to live for ever.
// How to tell it works: `npm test -w apps/api -- session-cap` (a fake app clock: no real waiting).
// What makes it stale: the numbers changing in packages/shared (account.ts), or sessions moving out of Postgres.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { passwordResets, sessions, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { LoginLimiter } from "./rate-limit.js";
import { liveSessionUser, resolveSession, sessionKey, SESSION_MAX_MS, SESSION_TTL_MS, sweepSessions } from "./sessions.js";
import { sweepResetCodes } from "./reset.js";

const DAY = 24 * 60 * 60 * 1000;
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.UTC(2027, 0, 1);
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000), sessionSweepMs: 0 });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
async function signup() {
  const res = await app.inject({
    method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
    payload: { email: `cap-${++n}@example.com`, password: "correct horse battery", displayName: `Cap ${n}` },
  });
  expect(res.statusCode, res.body).toBe(201);
  return { id: res.json().id as string, sid: res.cookies.find((c) => c.name === SESSION_COOKIE)!.value };
}
const me = (sid: string) => app.inject({ method: "GET", url: "/api/v1/me", cookies: { [SESSION_COOKIE]: sid } });

describe("the 90-day cap (decision 11)", () => {
  it("used every day, a session still ends 90 days after sign-in; the slide never passes the cap", async () => {
    const start = t;
    const p = await signup();
    let lastExpiry = 0;
    for (let day = 1; day < 90; day++) {
      t = start + day * DAY;
      const res = await me(p.sid);
      expect(res.statusCode, `day ${day}`).toBe(200);
      const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionKey(p.sid)));
      expect(row.expiresAt.getTime()).toBeLessThanOrEqual(start + SESSION_MAX_MS);
      lastExpiry = row.expiresAt.getTime();
      // The cookie (re-sent on a slide) never outlives the session.
      const c = res.cookies.find((x) => x.name === SESSION_COOKIE);
      if (c) expect(t + (c.maxAge ?? 0) * 1000).toBeLessThanOrEqual(start + SESSION_MAX_MS + 1000);
    }
    expect(lastExpiry).toBe(start + SESSION_MAX_MS); // slid up to the cap, and no further
    t = start + SESSION_MAX_MS;
    expect((await me(p.sid)).statusCode).toBe(401);
    expect(await db.select().from(sessions).where(eq(sessions.id, sessionKey(p.sid)))).toHaveLength(0); // deleted on sight
  });

  it("a row past the cap with a later expires_at (slid before this change) is refused and deleted; the edge's look refuses it", async () => {
    const p = await signup();
    const key = sessionKey(p.sid);
    await db.update(sessions).set({ createdAt: new Date(t - SESSION_MAX_MS - 1000), expiresAt: new Date(t + 20 * DAY) }).where(eq(sessions.id, key));
    expect(await liveSessionUser(db, key, new Date(t))).toBeNull();
    expect(await resolveSession(db, p.sid, new Date(t))).toBeNull();
    expect(await db.select().from(sessions).where(eq(sessions.id, key))).toHaveLength(0);
  });

  it("an ordinary session still slides 30 days and lapses after 30 days unused", async () => {
    const p = await signup();
    const t0 = t;
    t = t0 + 2 * DAY;
    expect((await me(p.sid)).statusCode).toBe(200);
    const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionKey(p.sid)));
    expect(row.expiresAt.getTime()).toBe(t + SESSION_TTL_MS);
    t += SESSION_TTL_MS;
    expect((await me(p.sid)).statusCode).toBe(401);
  });

  it("the sweep deletes expired rows, rows past the cap and expired reset codes, and nothing live", async () => {
    const live = await signup();
    const lapsed = await signup();
    const old = await signup();
    await db.update(sessions).set({ expiresAt: new Date(t - 1) }).where(eq(sessions.id, sessionKey(lapsed.sid)));
    await db.update(sessions).set({ createdAt: new Date(t - SESSION_MAX_MS), expiresAt: new Date(t + DAY) }).where(eq(sessions.id, sessionKey(old.sid)));
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, live.id));
    await db.insert(passwordResets).values([
      { userId: u.id, codeHash: "a".repeat(64), createdAt: new Date(t - 2 * DAY), expiresAt: new Date(t - DAY) },
      { userId: u.id, codeHash: "b".repeat(64), createdAt: new Date(t - 60_000), expiresAt: new Date(t + DAY) },
    ]);
    expect(await sweepSessions(db, new Date(t))).toBeGreaterThanOrEqual(2);
    const left = (await db.select({ id: sessions.id }).from(sessions)).map((r) => r.id);
    expect(left).toContain(sessionKey(live.sid));
    expect(left).not.toContain(sessionKey(lapsed.sid));
    expect(left).not.toContain(sessionKey(old.sid));
    expect(await sweepResetCodes(db, t)).toBe(1);
    expect((await db.select({ h: passwordResets.codeHash }).from(passwordResets)).map((r) => r.h)).toEqual(["b".repeat(64)]);
    expect((await me(live.sid)).statusCode).toBe(200);
  });

  it("the app sweeps at start (sessionSweepMs default): an ended row left by an earlier run is gone once the app is ready", async () => {
    const p = await signup();
    await db.update(sessions).set({ expiresAt: new Date(t - 1) }).where(eq(sessions.id, sessionKey(p.sid)));
    const second = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000) });
    await second.ready();
    try {
      expect(await db.select().from(sessions).where(eq(sessions.id, sessionKey(p.sid)))).toHaveLength(0);
    } finally {
      await second.close();
    }
  });
});
