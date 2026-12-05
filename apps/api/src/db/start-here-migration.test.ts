// What: migration `<n>_start_here` (2026-12-04, the start-here for new members: rooms/about.ts; written as 0017, renumbered
// 0020 at its merge after 0017_agent_webhooks, 0018_doc_meta_rev and 0019_library_notes) on a database at the migration
// before it holding a person, a room, a member and a parked member: every row survives as it was, `rooms.welcome` and
// both `welcome_seen_at` columns read null on the old rows, and the migration is the three added columns and nothing
// else (no hand-written SQL, nothing written to a row).
// Why: the live store's rooms and members must come through untouched. NULL welcome_seen_at on an old member is right:
// no room has a welcome yet, and setting one marks everyone already in the room.
// How to tell it works: `npm test -w apps/api -- start-here-migration` (a throwaway copy of the migrations folder, PGlite).
// What makes it stale: nothing a later migration does (the test finds this one by its name, not its number, and cuts
// the copies at it).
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
const hereIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_start_here$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-111111111113";
const U2 = "22222222-2222-4222-8222-222222222223";
const R1 = "33333333-3333-4333-8333-333333333333";
const R2 = "44444444-4444-4444-8444-444444444443";

describe("the start-here migration (2026-12-04)", () => {
  it("exists once, after match_events and the migrations merged before it; three added columns and nothing else", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_start_here$/.test(e.tag))).toHaveLength(1);
    expect(hereIndex()).toBeGreaterThan(0);
    for (const before of ["match_events", "agent_webhooks", "doc_meta_rev", "library_notes"]) {
      expect(entries.findIndex((e) => e.tag.endsWith(`_${before}`)), before).toBeLessThan(hereIndex());
    }
    const text = readFileSync(join(FOLDER, `${entries[hereIndex()].tag}.sql`), "utf8");
    const statements = text.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean).sort();
    expect(statements).toEqual([
      `ALTER TABLE "parked_room_members" ADD COLUMN "welcome_seen_at" timestamp with time zone;`,
      `ALTER TABLE "room_members" ADD COLUMN "welcome_seen_at" timestamp with time zone;`,
      `ALTER TABLE "rooms" ADD COLUMN "welcome" text;`,
    ]);
  });

  it("applies on a database at the migration before it: rooms and members kept, the new columns null", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-here-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-here-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, hereIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, hereIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'o@example.com', 'x', 'Owner');
        insert into users (id, email, password_hash, display_name) values ('${U2}', 'm@example.com', 'x', 'Member');
        insert into rooms (id, name, description, visibility, created_by) values ('${R1}', 'Old Room', 'what it is for', 'private', '${U1}');
        insert into room_members (room_id, member_type, member_id, role) values ('${R1}', 'user', '${U1}', 'owner');
        insert into room_members (room_id, member_type, member_id, role) values ('${R1}', 'user', '${U2}', 'member');
        insert into rooms (id, name, visibility, created_by, deleted_at, deleted_by) values ('${R2}', 'Deleted Room', 'private', '${U1}', now(), '${U1}');
        insert into parked_room_members (room_id, member_type, member_id, role, permissions, joined_at) values ('${R2}', 'user', '${U1}', 'owner', '{}', now());
      `);
      const dump = async (tbl: string) => (await client.query(`select * from ${tbl} order by 1, 2, 3`)).rows as Record<string, unknown>[];
      const before = { rooms: await dump("rooms"), room_members: await dump("room_members"), parked: await dump("parked_room_members") };

      await migrate(drz, { migrationsFolder: upTo });

      expect(await dump("rooms")).toEqual(before.rooms.map((r) => ({ ...r, welcome: null })));
      expect(await dump("room_members")).toEqual(before.room_members.map((r) => ({ ...r, welcome_seen_at: null })));
      expect(await dump("parked_room_members")).toEqual(before.parked.map((r) => ({ ...r, welcome_seen_at: null })));
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  }, 120_000);
});
