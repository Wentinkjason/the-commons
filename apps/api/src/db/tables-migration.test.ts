// What: the tables migration (SPACES-SPEC TT1, tag `<n>_tables`) on a database at the migration before it (the library
// one) holding people, a private room, a public room, a DM, a deleted room, members and a message: every row survives as
// it was and every room gains `kind = 'workspace'`; the new `tables` table exists and is empty; the CHECKs it adds are
// exactly rooms_kind, rooms_kind_dm and tables_short_id_form, and each refuses a bad row; a table's short id and its room
// are unique; and, through the services on that same database, THE DEFAULT KEEPS EVERY EXISTING ROOM VISIBLE WHERE IT
// WAS: the WORK list (GET /rooms?kind=workspace), the unfiltered list, BROWSE (GET /rooms/public), a profile's ROOMS,
// and the admin numbers show the same rooms after the migration as the same queries with no kind did before it; the
// TABLETOP lists are empty. A second generate finds nothing; no hand-written SQL.
// Why: the live store is at the library migration and must come through untouched, with nothing vanishing from WORK.
// How to tell it works: `npm test -w apps/api -- tables-migration` (a throwaway copy of the migrations folder, PGlite).
// What makes it stale: a migration after this one (cut the copy at `_tables`, as the library test now does), T2a's
// columns on `tables` (its own migration).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schemaModule from "./schema.js";
import { schema, type Db } from "./index.js";
import { listMyRooms } from "../rooms/service.js";
import { listPublicRooms } from "../rooms/public.js";
import { personProfile } from "../profiles/service.js";
import { countSiteNumbers } from "../beta/numbers.js";
import type { Ctx } from "../core/common.js";
import type { Presence } from "../live/presence.js";

const kit = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const tablesIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_tables$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "11111111-1111-4111-8111-111111111112";
const R1 = "33333333-3333-4333-8333-333333333331"; // private
const R2 = "33333333-3333-4333-8333-333333333332"; // public
const RDM = "33333333-3333-4333-8333-333333333333"; // a DM
const RGONE = "33333333-3333-4333-8333-333333333334"; // deleted
const UNTOUCHED = ["users", "room_members", "messages", "parked_room_members"];
const ADDED_CHECKS = ["rooms_kind", "rooms_kind_dm", "tables_short_id_form"];

const presence = { online: () => [], isOnline: () => false } as unknown as Presence;

describe("the tables migration (SPACES-SPEC TT1)", () => {
  it("exists once, right after the library migration", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_tables$/.test(e.tag))).toHaveLength(1);
    expect(entries[tablesIndex() - 1].tag).toMatch(/^\d{4}_library$/);
  });

  it("a second generate finds nothing; the migration holds no hand-written SQL (no UPDATE, DELETE or INSERT)", async () => {
    const snaps = journalOf(FOLDER).entries.map((e) => e.tag.slice(0, 4));
    const prev = JSON.parse(readFileSync(join(FOLDER, "meta", `${snaps.at(-1)}_snapshot.json`), "utf8"));
    const cur = kit.generateDrizzleJson(schemaModule as Record<string, unknown>, prev.id);
    expect(await kit.generateMigration(prev, cur)).toEqual([]);
    const text = readFileSync(join(FOLDER, `${journalOf(FOLDER).entries[tablesIndex()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).toContain(`ALTER TABLE "rooms" ADD COLUMN "kind" text DEFAULT 'workspace' NOT NULL`);
  }, 30_000);

  it("applies on a database at the library migration: rows kept, every room workspace, the default keeps every room visible where it was", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-tables-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-tables-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, tablesIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, tablesIndex());
      expect(journal.entries.at(-1)!.tag).toMatch(/_library$/);
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      const checksBefore = new Set((await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows.map((r) => r.conname));
      await client.exec(`
        insert into users (id, email, password_hash, display_name, profile_visibility) values
          ('${U1}', 'owner@example.com', 'x', 'Owner', 'everyone'), ('${U2}', 'friend@example.com', 'x', 'Friend', 'rooms');
        insert into rooms (id, name, visibility, created_by, settings, dm_key) values
          ('${R1}', 'old private room', 'private', '${U1}', '{}', null),
          ('${R2}', 'old public room', 'public', '${U1}', '{}', null),
          ('${RDM}', 'dm', 'private', '${U1}', '{"dm": true}', 'user:${U1}|user:${U2}'),
          ('${RGONE}', 'deleted room', 'private', '${U1}', '{}', null);
        update rooms set deleted_at = now(), deleted_by = '${U1}' where id = '${RGONE}';
        insert into room_members (room_id, member_type, member_id, role, permissions) values
          ('${R1}', 'user', '${U1}', 'owner', '{}'), ('${R1}', 'user', '${U2}', 'member', '{}'),
          ('${R2}', 'user', '${U1}', 'owner', '{}'),
          ('${RDM}', 'user', '${U1}', 'member', '{}'), ('${RDM}', 'user', '${U2}', 'member', '{}');
        insert into parked_room_members (room_id, member_type, member_id, role, permissions, joined_at) values
          ('${RGONE}', 'user', '${U1}', 'owner', '{}', now());
        insert into messages (room_id, author_type, author_id, body) values ('${R1}', 'user', '${U2}', 'said before tables');
      `);
      const dump = async (tbl: string) => (await client.query(`select * from ${tbl} order by 1, 2`)).rows;
      const before: Record<string, unknown> = {};
      for (const t of UNTOUCHED) before[t] = await dump(t);
      const roomsBefore = await dump("rooms");
      const ctx = { db: drz as unknown as Db, now: () => new Date() } as unknown as Ctx;
      // What each list shows on the old schema's data, read with the new code once migrated (the code is the only code we
      // have): the old rule was "everything", so "before" is every row the old queries would return, by id.
      const expectWork = { [U1]: [R1, R2, RDM], [U2]: [R1, RDM] };

      await migrate(drz, { migrationsFolder: upTo });

      for (const t of UNTOUCHED) expect(await dump(t), t).toEqual(before[t]);
      expect(await dump("rooms")).toEqual((roomsBefore as Record<string, unknown>[]).map((r) => ({ ...r, kind: "workspace" })));
      expect((await client.query("select count(*)::int as c from tables")).rows).toEqual([{ c: 0 }]);
      const added = (await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows
        .map((r) => r.conname).filter((c) => !checksBefore.has(c)).sort();
      expect(added).toEqual(ADDED_CHECKS);

      // The lists below are read with today's code, which selects today's columns (<n>_start_here added rooms.welcome
      // and room_members.welcome_seen_at): the migrations after this one are applied first. None of them moves a room
      // between kinds, so what the lists show is still this migration's doing.
      await migrate(drz, { migrationsFolder: FOLDER });
      // The default keeps every existing room where it was.
      for (const [uid, want] of Object.entries(expectWork)) {
        const actor = { type: "user" as const, id: uid };
        const work = await listMyRooms(ctx, actor, "workspace");
        expect(work.map((r) => r.id).sort(), `WORK for ${uid}`).toEqual([...want].sort());
        expect(work.every((r) => r.kind === "workspace")).toBe(true);
        expect((await listMyRooms(ctx, actor)).map((r) => r.id).sort(), `unfiltered for ${uid}`).toEqual([...want].sort());
        expect(await listMyRooms(ctx, actor, "table"), `TABLETOP for ${uid}`).toEqual([]);
        const browse = await listPublicRooms(ctx, actor, { limit: 100 });
        expect(browse.rooms.map((r) => r.id), "BROWSE").toEqual([R2]);
        expect((await listPublicRooms(ctx, actor, { limit: 100, sort: "new" })).rooms.map((r) => r.id), "NEW ROOMS").toEqual([R2]);
        expect((await listPublicRooms(ctx, actor, { limit: 100, kind: "table" })).rooms, "PUBLIC TABLES").toEqual([]);
      }
      const profile = await personProfile(ctx, { type: "user", id: U2 }, U1);
      expect(profile.rooms.map((r) => r.id).sort(), "a profile's ROOMS").toEqual([R1, R2].sort());
      const numbers = await countSiteNumbers(drz as unknown as Db, presence, Date.now());
      expect(numbers.rooms).toMatchObject({ live: 2, public: 1, private: 1, deletedRestorable: 1 });
      expect(numbers.tables).toMatchObject({ live: 0, public: 0, private: 0, deletedRestorable: 0 });
      expect(numbers.dms.total).toBe(1);

      // Each new CHECK refuses a bad row.
      await expect(client.exec(`update rooms set kind = 'forum' where id = '${R1}'`)).rejects.toThrow(/"rooms_kind"/);
      await expect(client.exec(`update rooms set kind = 'table' where id = '${RDM}'`)).rejects.toThrow(/"rooms_kind_dm"/);
      await expect(client.exec(`insert into tables (short_id, room_id, created_by, created_at) values ('7kq2m9ab', '${R1}', '${U1}', now())`))
        .rejects.toThrow(/"tables_short_id_form"/);
      await expect(client.exec(`insert into tables (short_id, room_id, created_by, created_at) values ('UUUUUUUU', '${R1}', '${U1}', now())`))
        .rejects.toThrow(/"tables_short_id_form"/);
      // A good table row; its short id and its room are each unique; deleting the room takes its table.
      await client.exec(`update rooms set kind = 'table' where id = '${R1}'`);
      await client.exec(`insert into tables (short_id, room_id, created_by, created_at) values ('7KQ2M9AB', '${R1}', '${U1}', now())`);
      await expect(client.exec(`insert into tables (short_id, room_id, created_by, created_at) values ('7KQ2M9AB', '${R2}', '${U1}', now())`)).rejects.toThrow(/tables_short_id/);
      await expect(client.exec(`insert into tables (short_id, room_id, created_by, created_at) values ('ABCDEFGH', '${R1}', '${U1}', now())`)).rejects.toThrow(/tables_room/);
      await client.exec(`delete from rooms where id = '${R1}'`);
      expect((await client.query("select count(*)::int as c from tables")).rows).toEqual([{ c: 0 }]);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  }, 120_000);
});
