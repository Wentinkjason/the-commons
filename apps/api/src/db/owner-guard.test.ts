// What: migration `<n>_accounts_owner_guard` (owner decisions 2026-12-04 items 11 and 15, TG 37223), found by its name:
//   - it exists once; a second generate finds nothing; everything above its hand-written marker is drizzle-kit's, and
//     below it there is only the guard's function and its two constraint triggers;
//   - on a database at the migration before it, with people, rooms, members, sessions and a room that already had no
//     owner, every row survives, `password_resets` is empty, the four indexes exist, and the ownerless room keeps
//     working (someone joins and leaves it: the guard fires only when an owner row goes, or a deleted room comes back);
//   - decision 15 on PGlite, in plain SQL: a second owner is refused at its statement (the unique partial index); a
//     transaction that leaves a live room with no owner fails AT COMMIT (the deferred constraint trigger), the room as
//     it was; a hand-off that steps the owner down before it raises the new one commits; a soft delete (rows parked), a
//     hard delete (the purge's cascade), a DM's rows and a non-owner's row leave freely; a restore without the owner
//     fails at commit;
//   - every path through the app that moves owners or rows still works: create, hand-off, leave, delete, restore, purge,
//     a DM, a table, an agent's delete.
// Why: the hand-off's own count (rooms/service.ts assertOneOwner) guards one path; the database now guards every writer,
// a future one or a hand edit included.
// How to tell it works: `npm test -w apps/api -- owner-guard` (PGlite in memory, a throwaway copy of the migrations).
// What makes it stale: a room kind with no owner besides DMs (add it to the trigger's exemption), ban (MOD-CONTROLS,
// not on main: a ban of the owner must hand off first), or the guard moved to another migration.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schemaModule from "./schema.js";
import { schema, type Db } from "./index.js";
import { buildApp } from "../app.js";
import { person, roomWith, tableWith } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { purgeDeletedRooms } from "../rooms/delete.js";

const kit = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const guardIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_accounts_owner_guard$/.test(e.tag));
const migrationText = () => readFileSync(join(FOLDER, `${journalOf(FOLDER).entries[guardIndex()].tag}.sql`), "utf8");
const MARK = "-- Written by hand below this line";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "11111111-1111-4111-8111-111111111112";
const U3 = "11111111-1111-4111-8111-111111111113";
const R1 = "33333333-3333-4333-8333-333333333331"; // a room: U1 owns it, U2 is a member
const R2 = "33333333-3333-4333-8333-333333333332"; // a room that already had no owner before the guard (U2 a member)
const DM = "33333333-3333-4333-8333-333333333333"; // a DM: two members, no owner (by design)
const UNTOUCHED = ["users", "rooms", "room_members", "sessions", "messages", "audit_log"];

const seed = `
  insert into users (id, email, password_hash, display_name) values ('${U1}', 'one@example.com', 'x', 'One');
  insert into users (id, email, password_hash, display_name) values ('${U2}', 'two@example.com', 'x', 'Two');
  insert into users (id, email, password_hash, display_name) values ('${U3}', 'three@example.com', 'x', 'Three');
  insert into rooms (id, name, visibility, created_by, settings) values ('${R1}', 'owned', 'private', '${U1}', '{}');
  insert into rooms (id, name, visibility, created_by, settings) values ('${R2}', 'ownerless', 'private', '${U1}', '{}');
  insert into rooms (id, name, visibility, created_by, settings, dm_key) values ('${DM}', 'dm', 'private', '${U1}', '{"dm":true}', 'user:${U1}|user:${U2}');
  insert into room_members (room_id, member_type, member_id, role, permissions) values ('${R1}', 'user', '${U1}', 'owner', '{}');
  insert into room_members (room_id, member_type, member_id, role, permissions) values ('${R1}', 'user', '${U2}', 'member', '{}');
  insert into room_members (room_id, member_type, member_id, role, permissions) values ('${R2}', 'user', '${U2}', 'member', '{}');
  insert into room_members (room_id, member_type, member_id, role, permissions) values ('${DM}', 'user', '${U1}', 'member', '{}');
  insert into room_members (room_id, member_type, member_id, role, permissions) values ('${DM}', 'user', '${U2}', 'member', '{}');
  insert into sessions (id, user_id, expires_at) values ('${"a".repeat(64)}', '${U1}', now() + interval '1 day');
  insert into messages (room_id, author_type, author_id, body) values ('${R1}', 'user', '${U1}', 'said before the guard');
  insert into audit_log (actor_type, actor_id, action) values ('user', '${U1}', 'room.create');
`;

/** Runs `sql` in one transaction; the error it ends with (at a statement or at COMMIT), or null when it committed. */
async function txError(client: PGlite, sql: string): Promise<string | null> {
  try {
    await client.exec(`begin; ${sql}; commit;`);
    return null;
  } catch (e) {
    await client.exec("rollback").catch(() => undefined);
    return (e as Error).message;
  }
}
const owners = async (client: PGlite, room: string) =>
  (await client.query<{ id: string }>(`select member_id as id from room_members where room_id = '${room}' and role = 'owner' order by 1`)).rows.map((r) => r.id);

describe("the accounts and owner-guard migration (decisions 11 and 15)", () => {
  it("exists once (found by its `_accounts_owner_guard` suffix), after `_blocks`", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_accounts_owner_guard$/.test(e.tag))).toHaveLength(1);
    expect(guardIndex()).toBeGreaterThan(entries.findIndex((e) => /_blocks$/.test(e.tag)));
  });

  it("drizzle-kit's output above the marker (a second generate finds nothing); below it only the guard", async () => {
    const snaps = journalOf(FOLDER).entries.map((e) => e.tag.slice(0, 4));
    const prev = JSON.parse(readFileSync(join(FOLDER, "meta", `${snaps.at(-1)}_snapshot.json`), "utf8"));
    const cur = kit.generateDrizzleJson(schemaModule as Record<string, unknown>, prev.id);
    expect(await kit.generateMigration(prev, cur)).toEqual([]);
    const text = migrationText();
    const [generated, byHand] = text.split(MARK);
    expect(byHand).toBeDefined();
    expect(generated).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(generated).not.toMatch(/FUNCTION|TRIGGER/);
    const created = [...generated.matchAll(/CREATE TABLE IF NOT EXISTS "([a-z_]+)"/g)].map((m) => m[1]);
    expect(created).toEqual(["password_resets"]);
    const indexes = [...generated.matchAll(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(indexes).toEqual(["password_resets_code_hash", "password_resets_expires", "password_resets_user", "room_members_one_owner", "sessions_expires", "sessions_user"]);
    expect(generated).toContain(`ON "room_members" USING btree ("room_id") WHERE "room_members"."role" = 'owner'`);
    // By hand: one function and two constraint triggers, both deferred, and no row written.
    expect(byHand).not.toMatch(/^\s*(update|delete|insert) /im);
    expect([...byHand.matchAll(/CREATE OR REPLACE FUNCTION "([a-z_]+)"/g)].map((m) => m[1])).toEqual(["room_owner_kept"]);
    expect([...byHand.matchAll(/CREATE CONSTRAINT TRIGGER "([a-z_]+)"/g)].map((m) => m[1])).toEqual(["room_members_owner_kept", "rooms_owner_kept"]);
    expect(byHand.match(/DEFERRABLE INITIALLY DEFERRED/g)).toHaveLength(2);
  });

  describe("on a database at the migration before it", () => {
    let client: PGlite;
    let dirs: string[] = [];
    beforeAll(async () => {
      const old = mkdtempSync(join(tmpdir(), "commons-mig-guard-"));
      const upTo = mkdtempSync(join(tmpdir(), "commons-mig-guard-to-"));
      dirs = [old, upTo];
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, guardIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, guardIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      client = new PGlite();
      const db = drizzle(client, { schema });
      await migrate(db, { migrationsFolder: old });
      await client.exec(seed);
      const dump = async (tbl: string) => (await client.query(`select * from ${tbl} order by 1, 2`)).rows;
      const before: Record<string, unknown> = {};
      for (const tbl of UNTOUCHED) before[tbl] = await dump(tbl);
      await migrate(db, { migrationsFolder: upTo });
      for (const tbl of UNTOUCHED) expect(await dump(tbl), tbl).toEqual(before[tbl]);
    }, 60_000);
    afterAll(async () => {
      await client?.close();
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    });

    it("keeps every row; password_resets is empty; the indexes exist", async () => {
      expect((await client.query("select count(*)::int as c from password_resets")).rows).toEqual([{ c: 0 }]);
      const idx = (await client.query<{ indexname: string }>(
        "select indexname from pg_indexes where indexname in ('sessions_user', 'sessions_expires', 'room_members_one_owner') order by 1",
      )).rows.map((r) => r.indexname);
      expect(idx).toEqual(["room_members_one_owner", "sessions_expires", "sessions_user"]);
    });

    it("a room that had no owner before keeps working: someone joins, someone leaves", async () => {
      expect(await txError(client, `insert into room_members (room_id, member_type, member_id, role, permissions) values ('${R2}', 'user', '${U3}', 'member', '{}')`)).toBeNull();
      expect(await txError(client, `delete from room_members where room_id = '${R2}' and member_id = '${U3}'`)).toBeNull();
      expect(await txError(client, `update room_members set last_read_message_id = null where room_id = '${R2}'`)).toBeNull();
    });

    it("a second owner is refused at its statement (the unique partial index)", async () => {
      const err = await txError(client, `update room_members set role = 'owner' where room_id = '${R1}' and member_id = '${U2}'`);
      expect(err).toMatch(/room_members_one_owner/);
      expect(await owners(client, R1)).toEqual([U1]);
      const ins = await txError(client, `insert into room_members (room_id, member_type, member_id, role, permissions) values ('${R1}', 'user', '${U3}', 'owner', '{}')`);
      expect(ins).toMatch(/room_members_one_owner/);
    });

    it("no owner left in a live room fails at COMMIT, not at the statement; the room stays as it was", async () => {
      await client.exec("begin");
      // The statement itself goes through (the check is deferred)...
      await client.exec(`update room_members set role = 'mod' where room_id = '${R1}' and member_id = '${U1}'`);
      expect(await owners(client, R1)).toEqual([]);
      // ...and the commit is refused.
      await expect(client.exec("commit")).rejects.toThrow(/would be left without an owner/);
      await client.exec("rollback").catch(() => undefined);
      expect(await owners(client, R1)).toEqual([U1]);
      // The owner's row deleted, and the owner moved to another room, likewise.
      expect(await txError(client, `delete from room_members where room_id = '${R1}' and member_id = '${U1}'`)).toMatch(/without an owner/);
      expect(await txError(client, `update room_members set room_id = '${R2}' where room_id = '${R1}' and member_id = '${U1}'`)).toMatch(/without an owner/);
      expect(await owners(client, R1)).toEqual([U1]);
    });

    it("a hand-off that steps the owner down first, then raises the new one, commits", async () => {
      expect(await txError(client, `
        update room_members set role = 'mod' where room_id = '${R1}' and member_id = '${U1}';
        update room_members set role = 'owner' where room_id = '${R1}' and member_id = '${U2}'`)).toBeNull();
      expect(await owners(client, R1)).toEqual([U2]);
      expect(await txError(client, `
        update room_members set role = 'mod' where room_id = '${R1}' and member_id = '${U2}';
        update room_members set role = 'owner' where room_id = '${R1}' and member_id = '${U1}'`)).toBeNull();
      expect(await owners(client, R1)).toEqual([U1]);
    });

    it("a DM's rows and a non-owner's row leave freely", async () => {
      expect(await txError(client, `delete from room_members where room_id = '${DM}'`)).toBeNull();
      expect(await txError(client, `delete from room_members where room_id = '${R1}' and member_id = '${U2}'`)).toBeNull();
    });

    it("a soft delete (rows parked, deleted_at set) commits; a restore without the owner fails at commit; with it, commits", async () => {
      expect(await txError(client, `
        insert into parked_room_members select room_id, member_type, member_id, role, permissions, last_read_message_id, joined_at, welcome_seen_at
          from room_members where room_id = '${R1}';
        delete from room_members where room_id = '${R1}';
        update rooms set deleted_at = now(), deleted_by = '${U1}' where id = '${R1}'`)).toBeNull();
      expect(await txError(client, `update rooms set deleted_at = null, deleted_by = null where id = '${R1}'`)).toMatch(/without an owner/);
      expect(await txError(client, `
        insert into room_members select room_id, member_type, member_id, role, permissions, last_read_message_id, joined_at, welcome_seen_at
          from parked_room_members where room_id = '${R1}';
        delete from parked_room_members where room_id = '${R1}';
        update rooms set deleted_at = null, deleted_by = null where id = '${R1}'`)).toBeNull();
      expect(await owners(client, R1)).toEqual([U1]);
    });

    it("a hard delete of a live room (its rows cascade) commits", async () => {
      expect(await txError(client, `delete from messages where room_id = '${R1}'; delete from rooms where id = '${R1}'`)).toBeNull();
      expect((await client.query(`select count(*)::int as c from room_members where room_id = '${R1}'`)).rows).toEqual([{ c: 0 }]);
    });
  });
});

describe("every path through the app still works under the guard (decision 15)", () => {
  let client: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  beforeAll(async () => {
    client = new PGlite();
    const d = drizzle(client, { schema });
    await migrate(d, { migrationsFolder: FOLDER });
    db = d as unknown as Db;
    app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), limits: PEOPLE_UNLIMITED });
    await app.ready();
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await client?.close();
  });

  it("create, hand-off, leave, delete, restore, purge; a DM; a table; an agent's delete", async () => {
    const a = await person(app, "Guard Owner");
    const b = await person(app, "Guard Heir");
    const c = await person(app, "Guard Member");
    const roomId = await roomWith(a, [b, c], "guarded");
    // A DM (two members, no owner), opened while A and C share the room.
    expect([200, 201]).toContain((await a.req("POST", "dms", { userId: c.id })).statusCode);
    // Hand-off: A makes B owner (A steps down to mod in the same transaction).
    expect((await a.req("PATCH", `rooms/${roomId}/members/user/${b.id}`, { role: "owner" })).statusCode).toBe(200);
    expect(await owners(client, roomId)).toEqual([b.id]);
    // The old owner (now a mod) leaves; a member leaves.
    expect((await a.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    expect((await c.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    // The owner still can't leave (the app's 409, before the guard is ever asked).
    expect((await b.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(409);
    // Delete (rows parked), restore (rows back), delete again, purge (the cascade).
    expect((await b.req("DELETE", `rooms/${roomId}`, { confirmName: "guarded" })).statusCode).toBe(204);
    expect((await b.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(200);
    expect(await owners(client, roomId)).toEqual([b.id]);
    expect((await b.req("DELETE", `rooms/${roomId}`, { confirmName: "guarded" })).statusCode).toBe(204);
    expect(await purgeDeletedRooms(db, new Date(Date.now() + 31 * 24 * 60 * 60 * 1000))).toBeGreaterThanOrEqual(1);
    expect((await client.query(`select count(*)::int as c from rooms where id = '${roomId}'`)).rows).toEqual([{ c: 0 }]);
    // A table (its maker the owner).
    const tableRoom = await tableWith(a, [c], "guarded table");
    expect(await owners(client, tableRoom)).toEqual([a.id]);
    // An agent joins a room and is deleted (its member row goes; the owner's stays).
    const own = await roomWith(c, [], "with an agent");
    const made = await c.req("POST", "agents", { name: "Guard Bot" });
    expect(made.statusCode).toBe(201);
    const agentId = made.json().agent.id as string;
    expect((await c.req("POST", `rooms/${own}/agents`, { agentId })).statusCode).toBe(201);
    expect((await c.req("DELETE", `agents/${agentId}`)).statusCode).toBe(204);
    expect(await owners(client, own)).toEqual([c.id]);
  });

  it("a write that skips the app's checks can't leave a room ownerless or with two owners", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    await expect(db.transaction(async (tx) => {
      await tx.update(schema.roomMembers).set({ role: "member" }).where(eqOwner(roomId));
    })).rejects.toThrow(/without an owner/);
    await expect(db.update(schema.roomMembers).set({ role: "owner" })
      .where(eqMember(roomId, b.id))).rejects.toThrow(/room_members_one_owner/);
    expect(await owners(client, roomId)).toEqual([a.id]);
  });
});

const eqOwner = (roomId: string) => and(eq(schema.roomMembers.roomId, roomId), eq(schema.roomMembers.role, "owner"));
const eqMember = (roomId: string, id: string) => and(eq(schema.roomMembers.roomId, roomId), eq(schema.roomMembers.memberId, id));
