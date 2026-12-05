// What: migration `<n>_room_notify` (2026-12-05, every message rings: the owner in Ren's Place, "these chats should ping
// every member everytime some one talks"; written as 0027 after main's 0026_hex_arena, regenerated as 0029 at ship 35's
// merge after int-35's 0027_site_operator and 0028_hide_reason, the SQL the same): one column on room_members and on
// parked_room_members, `notify` text NOT NULL DEFAULT 'all', and
// a CHECK on room_members that it is 'all' or 'mentions'. drizzle-kit's own output; no row written, no table but those two.
// Why: every member already in a room must come through untouched and read 'all', the owner's default ("Every
// message"), and a parked member (a deleted room's) must come back with the same column.
// How to tell it works: `npm test -w apps/api -- room-notify-migration` (a throwaway copy of the migrations folder, PGlite).
// What makes it stale: nothing a later migration does (the test finds this one by its name, not its number).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema } from "./index.js";

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const notifyIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_room_notify$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-1111111111b1";
const U2 = "22222222-2222-4222-8222-2222222222b2";
const R1 = "33333333-3333-4333-8333-3333333333b3";
const R2 = "44444444-4444-4444-8444-4444444444b4";

describe("the room notify migration (2026-12-05)", () => {
  it("exists once, after hex_arena and hide_reason; generated SQL only: the two columns and the CHECK", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_room_notify$/.test(e.tag))).toHaveLength(1);
    expect(notifyIndex()).toBeGreaterThan(0);
    expect(entries.findIndex((e) => /^\d{4}_hex_arena$/.test(e.tag))).toBeLessThan(notifyIndex());
    expect(entries.findIndex((e) => /^\d{4}_hide_reason$/.test(e.tag))).toBeLessThan(notifyIndex());
    const text = readFileSync(join(FOLDER, `${entries[notifyIndex()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    const statements = text.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean).sort();
    expect(statements).toEqual([
      `ALTER TABLE "parked_room_members" ADD COLUMN "notify" text DEFAULT 'all' NOT NULL;`,
      `ALTER TABLE "room_members" ADD COLUMN "notify" text DEFAULT 'all' NOT NULL;`,
      `ALTER TABLE "room_members" ADD CONSTRAINT "room_members_notify" CHECK ("room_members"."notify" in ('all', 'mentions'));`,
    ]);
  });

  it("applies on a database at the migration before it: members kept as they were, every one reading 'all'", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-notify-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-notify-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, notifyIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, notifyIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'a@example.com', 'x', 'Avery');
        insert into users (id, email, password_hash, display_name) values ('${U2}', 'b@example.com', 'x', 'Blake');
        insert into rooms (id, name, created_by) values ('${R1}', 'shop', '${U1}');
        insert into rooms (id, name, created_by, deleted_at, deleted_by) values ('${R2}', 'gone', '${U1}', now(), '${U1}');
        insert into room_members (room_id, member_type, member_id, role) values ('${R1}', 'user', '${U1}', 'owner');
        insert into room_members (room_id, member_type, member_id, role) values ('${R1}', 'user', '${U2}', 'member');
        insert into parked_room_members (room_id, member_type, member_id, role, permissions, joined_at)
          values ('${R2}', 'user', '${U1}', 'owner', '{}', now());
      `);
      const dump = async (table: string) => (await client.query(`select * from ${table} order by room_id, member_id`)).rows as Record<string, unknown>[];
      const members = await dump("room_members");
      const parked = await dump("parked_room_members");
      expect(members).toHaveLength(2);
      expect(parked).toHaveLength(1);

      await migrate(drz, { migrationsFolder: upTo });

      expect(await dump("room_members")).toEqual(members.map((r) => ({ ...r, notify: "all" })));
      expect(await dump("parked_room_members")).toEqual(parked.map((r) => ({ ...r, notify: "all" })));
      await client.exec(`update room_members set notify = 'mentions' where member_id = '${U2}'`);
      let refused = false;
      try { await client.exec(`update room_members set notify = 'never' where member_id = '${U1}'`); } catch { refused = true; }
      expect(refused, "the CHECK: only 'all' or 'mentions'").toBe(true);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  });
});
