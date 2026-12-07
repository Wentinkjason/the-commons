// What: the reset-code CLI (review B-11, 2026-12-06): main() refuses while an API answers /health (opening nothing),
// refuses a bad argument and an unknown email, and makes a working code for any account, a site admin's included (the
// one door for an admin's code now /admin refuses another admin's): printed once, created_by NULL, no audit row, the
// person's bell line written, and the code resets the password through POST /auth/reset.
// Why: one admin can't take over another through /admin; the shell can still let a locked-out admin back in.
// How to tell it works: all pass under `npm test`.
// What makes it stale: a change to accounts/reset.ts makeResetCodeNoticed or cli/store.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, notifications, passwordResets, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { main, USAGE, type ResetCodeDeps } from "./reset-code.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus: new InProcessBus(), resetLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

function deps(over: Partial<ResetCodeDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  let opened = 0;
  const d: ResetCodeDeps = {
    open: async () => {
      opened++;
      return { db, describe: "PGlite (test)", close: async () => {}, migrate: async () => {} };
    },
    apiAnswers: async () => false,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    ...over,
  };
  return { d, out, err, opened: () => opened };
}

const emailOf = async (id: string) => (await db.select({ e: users.email }).from(users).where(eq(users.id, id)))[0].e;

describe("review B-11: reset-code", () => {
  it("refuses while an API answers, a bad argument and an unknown email, before changing anything", async () => {
    const busy = deps({ apiAnswers: async () => true });
    expect(await main(["a@example.com"], {}, busy.d)).toBe(1);
    expect(busy.opened()).toBe(0);
    expect(busy.err.join("\n")).toMatch(/Stop it first/);
    for (const argv of [[], ["a@example.com", "b@example.com"], ["not-an-email"]]) {
      const u = deps();
      expect(await main(argv, {}, u.d)).toBe(1);
      expect(u.err).toEqual([USAGE]);
      expect(u.opened()).toBe(0);
    }
    const unknown = deps();
    expect(await main(["nobody-cli@example.com"], {}, unknown.d)).toBe(1);
    expect(unknown.err).toEqual(["No person has that email in this store."]);
  });

  it("a site admin's code: printed once, created_by NULL, no audit row, their bell told, and it resets the password", async () => {
    const p = await person(app, "Ada Locked");
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, p.id));
    const email = await emailOf(p.id);
    const t = deps();
    expect(await main(["--", email.toUpperCase()], {}, t.d)).toBe(0);
    expect(t.out[0]).toBe("Store: PGlite (test)");
    const code = t.out[2];
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
    const rows = await db.select().from(passwordResets).where(eq(passwordResets.userId, p.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].createdBy).toBeNull();
    expect((await db.select().from(auditLog).where(eq(auditLog.target, `user:${p.id}`))).filter((a) => a.action === "auth.reset_code.create")).toEqual([]);
    expect((await db.select().from(notifications).where(eq(notifications.userId, p.id))).map((n) => n.kind)).toContain("account.reset_code");
    const used = await app.inject({
      method: "POST", url: "/api/v1/auth/reset", headers: { "x-commons": "1" }, payload: { email, code, newPassword: "a brand new passphrase" },
    });
    expect(used.statusCode, used.body).toBe(204);
  });
});
