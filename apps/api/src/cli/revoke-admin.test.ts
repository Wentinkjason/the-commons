// What: the revoke-admin CLI (outside review, approved 2026-12-07): main() refuses while an API answers /health (and
// opens nothing), takes users.is_site_admin away from the email given, writes `site_admin.revoke.shell` (actor and
// target the person, no room, no address), is a no-op for someone who isn't one, refuses the last site admin in plain
// words unless --last, and lets only one of two revokes at once leave the site with none. The person's power is gone on
// their very next request, on the session they already hold (every admin gate reads the flag from the database).
// Why: before, taking the flag away was an UPDATE by hand with no record.
// How to tell it works: all pass under `npm test`. Concurrency is on PGlite, which runs one transaction at a time
// (QUALITY W1): the two-at-once case shows the rule holds when they queue, not a true race on Postgres.
// What makes it stale: a web route that revokes, a second admin level, a cache of the flag anywhere in the API.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { revokeSiteAdmin } from "../admin/site-admin.js";
import { main as makeAdmin } from "./make-admin.js";
import { main, USAGE } from "./revoke-admin.js";
import type { SiteAdminDeps } from "./site-admin.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus: new InProcessBus() });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});
// Each case decides who the site admins are.
beforeEach(async () => {
  await db.update(users).set({ isSiteAdmin: false });
});

function deps(over: Partial<SiteAdminDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  let opened = 0;
  const d: SiteAdminDeps = {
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

const emailOf = async (p: Person) => (await db.select({ e: users.email }).from(users).where(eq(users.id, p.id)))[0].e;
const isAdmin = async (p: Person) => (await db.select({ a: users.isSiteAdmin }).from(users).where(eq(users.id, p.id)))[0].a;
const rowsFor = (p: Person) => db.select().from(auditLog).where(and(eq(auditLog.target, `user:${p.id}`), like(auditLog.action, "site_admin.%")));
async function admin(name?: string): Promise<Person> {
  const p = await person(app, name);
  expect(await makeAdmin([await emailOf(p)], {}, deps().d)).toBe(0);
  return p;
}

describe("revoke-admin", () => {
  it("refuses while an API answers /health, before opening anything; and a bad argument", async () => {
    const a = await admin();
    await admin();
    const t = deps({ apiAnswers: async () => true });
    expect(await main([await emailOf(a)], {}, t.d)).toBe(1);
    expect(t.opened()).toBe(0);
    expect(t.err.join("\n")).toMatch(/Stop it first/);
    expect(await isAdmin(a)).toBe(true);
    for (const argv of [[], ["a@example.com", "b@example.com"], ["not-an-email"], ["a@example.com", "--force"], ["a@example.com", "--last", "--last"]]) {
      const u = deps();
      expect(await main(argv, {}, u.d)).toBe(1);
      expect(u.err).toEqual([USAGE]);
      expect(u.opened()).toBe(0);
    }
    const none = deps();
    expect(await main(["nobody@example.com"], {}, none.d)).toBe(1);
    expect(none.err).toEqual(["No person has that email in this store."]);
  });

  it("takes the flag away, writes the audit row, and the power is gone on the same session's very next request", async () => {
    const ada = await admin("Ada Revoked");
    await admin(); // not the last one
    const owner = await person(app);
    const a = (await owner.req("POST", "agents", { name: "Flagged" })).json();
    // Signed in and an admin: the admin routes answer her, and /me says so.
    expect((await ada.req("POST", `admin/agents/${a.agent.id}/suspend`)).statusCode).toBe(200);
    expect((await ada.req("GET", "me")).json().isSiteAdmin).toBe(true);

    const t = deps();
    expect(await main(["--", ` ${(await emailOf(ada)).toUpperCase()} `], {}, t.d)).toBe(0);
    expect(t.out[0]).toBe("Store: PGlite (test)");
    expect(t.out[1]).toMatch(new RegExp(`^Ada Revoked \\(${ada.id}\\) is no longer a site admin\\. Their next request to an admin route is refused`));
    expect(await isAdmin(ada)).toBe(false);

    // The same session, no sign-out: every admin door is now the 404 a member meets, and /me drops the flag.
    expect((await ada.req("POST", `admin/agents/${a.agent.id}/unsuspend`)).statusCode).toBe(404);
    expect((await ada.req("GET", "admin/numbers")).statusCode).toBe(404);
    expect((await ada.req("GET", "admin/password-resets")).statusCode).toBe(404);
    const me = await ada.req("GET", "me");
    expect(me.statusCode).toBe(200); // still signed in, as an ordinary member
    expect(me.json().isSiteAdmin).toBeUndefined();

    // Both changes are on the record: grant then revoke, each with her as actor and target, no room, no address.
    const rows = (await rowsFor(ada)).sort((x, y) => x.at.getTime() - y.at.getTime());
    expect(rows).toMatchObject([
      { actorType: "user", actorId: ada.id, action: "site_admin.grant.shell", roomId: null, ip: null },
      { actorType: "user", actorId: ada.id, action: "site_admin.revoke.shell", roomId: null, ip: null },
    ]);

    // Again: nothing to take, exit 0, nothing written.
    const again = deps();
    expect(await main([await emailOf(ada)], {}, again.d)).toBe(0);
    expect(again.out[1]).toBe(`Ada Revoked (${ada.id}) is not a site admin. Nothing was changed.`);
    expect(await rowsFor(ada)).toHaveLength(2);
  });

  it("refuses the last site admin in plain words, and takes it with --last", async () => {
    const solo = await admin("Solo Admin");
    const t = deps();
    expect(await main([await emailOf(solo)], {}, t.d)).toBe(1);
    expect(t.err).toEqual([
      `Solo Admin (${solo.id}) is the last site admin. Without one, nobody can open the admin pages until make-admin is run here again. Nothing was changed. To take it away anyway, add --last.`,
    ]);
    expect(await isAdmin(solo)).toBe(true);
    expect((await rowsFor(solo)).map((r) => r.action)).toEqual(["site_admin.grant.shell"]);

    const forced = deps();
    expect(await main([await emailOf(solo), "--last"], {}, forced.d)).toBe(0);
    expect(forced.out[1]).toMatch(/is no longer a site admin/);
    expect(forced.out[2]).toBe("There is now no site admin. make-admin gives the flag to someone again.");
    expect(await isAdmin(solo)).toBe(false);
    expect((await rowsFor(solo)).map((r) => r.action).sort()).toEqual(["site_admin.grant.shell", "site_admin.revoke.shell"]);
  });

  it("two revokes at once, of the only two site admins: one goes, the other is refused as the last", async () => {
    const [a, b] = [await admin(), await admin()];
    const results = await Promise.all([revokeSiteAdmin(db, await emailOf(a)), revokeSiteAdmin(db, await emailOf(b))]);
    expect(results.map((r) => r.result).sort()).toEqual(["last", "taken"]);
    expect([await isAdmin(a), await isAdmin(b)].filter(Boolean)).toHaveLength(1);
  });
});
