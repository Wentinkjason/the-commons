// What: ticket d-20261222-191902. DELETE MY ACCOUNT by the site's only admin is refused: 409 with
// TERMS_SENTENCES.lastSiteAdmin (what to do: make someone else a site admin first, with the shell command), nothing of
// theirs touched (still signed in, agents and rooms as they were), and one audit row `account.delete.last_admin`
// (by them, target user:<id>). The count is admin/site-admin.ts's: every site admin's row locked in id order
// (lockSiteAdmins), taken before anything is deleted and again in the last transaction, so two admins deleting at once
// leave one admin, never none. An ordinary member's delete is untouched, with one admin or none on the site.
// Why: with no site admin, nobody can open the admin pages (invites, reset codes, suspensions) until someone with shell
// access runs make-admin; revoke-admin already refused this (cli/revoke-admin.ts), deleting the account did not.
// How to tell it works: `npm test -w apps/api -- delete-last-admin`. Red on 80ef4a1d: the only admin's delete was 204.
// What makes it stale: a site-admin role with more than one level, or making admins from the web (then say so in the
// sentence instead of the shell command).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { DELETE_CONFIRM_WORD, TERMS_SENTENCES, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, auditLog, roomMembers, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => { await app?.close(); await close?.(); });

const del = (p: Person) => p.req("POST", "me/delete", { confirm: DELETE_CONFIRM_WORD });
const makeAdmin = (p: Person) => db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, p.id));
const clearAdmins = () => db.update(users).set({ isSiteAdmin: false }).where(eq(users.isSiteAdmin, true));
const adminCount = async () => (await db.select({ id: users.id }).from(users).where(eq(users.isSiteAdmin, true))).length;
const refusedRows = (p: Person) => db.select().from(auditLog).where(and(eq(auditLog.action, "account.delete.last_admin"), eq(auditLog.actorId, p.id)));

describe("DELETE MY ACCOUNT and the last site admin (d-20261222-191902)", () => {
  it("the only admin is refused in words, keeps everything, and leaves an audit row", async () => {
    await clearAdmins();
    const ada = await person(app, "Only Admin");
    const bea = await person(app);
    await makeAdmin(ada);
    const bot = (await ada.req("POST", "agents", { name: "Only Admin Bot" })).json() as CreatedAgentKey;
    const roomId = await roomWith(ada, [bea], "the admin's room");

    const res = await del(ada);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toEqual({ error: TERMS_SENTENCES.lastSiteAdmin });
    expect(TERMS_SENTENCES.lastSiteAdmin).toContain("npm run make-admin -w apps/api -- <their email>");

    expect((await ada.req("GET", "me")).statusCode).toBe(200);
    const [row] = await db.select().from(users).where(eq(users.id, ada.id));
    expect(row).toMatchObject({ isSiteAdmin: true, deletedAt: null, displayName: "Only Admin" });
    expect((await db.select().from(agents).where(eq(agents.id, bot.agent.id)))[0].status).toBe("active");
    const [seat] = await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, ada.id)));
    expect(seat?.role).toBe("owner");

    const rows = await refusedRows(ada);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "user", target: `user:${ada.id}` });
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "account.delete"), eq(auditLog.actorId, ada.id)))).toHaveLength(0);
  });

  it("with two admins one may go; then the other is the last and is refused", async () => {
    await clearAdmins();
    const a = await person(app);
    const b = await person(app);
    await makeAdmin(a);
    await makeAdmin(b);
    expect((await del(a)).statusCode).toBe(204);
    expect(await adminCount()).toBe(1);
    const res = await del(b);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe(TERMS_SENTENCES.lastSiteAdmin);
    expect(await adminCount()).toBe(1);
  });

  it("an ordinary member deletes as before, with one admin on the site or none", async () => {
    await clearAdmins();
    const admin = await person(app);
    await makeAdmin(admin);
    expect((await del(await person(app))).statusCode).toBe(204);
    await clearAdmins();
    expect((await del(await person(app))).statusCode).toBe(204);
  });

  it("the two last admins delete at once: one goes, one is refused, one admin is left", async () => {
    await clearAdmins();
    const a = await person(app);
    const b = await person(app);
    await makeAdmin(a);
    await makeAdmin(b);
    const codes = (await Promise.all([del(a), del(b)])).map((r) => r.statusCode).sort();
    expect(codes).toEqual([204, 409]);
    expect(await adminCount()).toBe(1);
    expect((await refusedRows(a)).length + (await refusedRows(b)).length).toBe(1);
  });
});
