// What: TABLETOP-SPEC T2a's migration (tag `<n>_table_seats`) on a database at the migration before it (the games one)
// holding a person, a table room with TT1's table row, a member row and a message: every row survives as it was, and
// the table gains the play state's defaults (playing, round 0, turn 0, rev 1, no GM, players may add to the story, the
// rest null), which the service reads as a new table (lastPlayedAt its created time); the three new tables
// (table_seats, table_turns, table_recap_seen) exist and are empty; the CHECKs it adds are exactly the listed ones and
// each refuses a bad row; the roll-history index exists; the schema's lists equal packages/shared's; a second generate
// finds nothing and the migration holds no hand-written SQL.
// Why: the live store will be at the games migration (or the tables one, if G1 waits) and every TT1 table must come
// through as a table at rest, with nothing written by hand.
// How to tell it works: `npm test -w apps/api -- table-seats-migration` (a throwaway copy of the migrations folder, PGlite).
// What makes it stale: a migration after this one (cut the copy at `_table_seats`, as this test does), T3-T5 columns
// (they are here already: a later change to them is its own migration).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import { TABLE_STATUSES, TURN_ENTRY_KINDS } from "@commons/shared";
import * as schemaModule from "./schema.js";
import { schema } from "./index.js";
import { loadState, toTableView } from "../tabletop/view.js";

const kit = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const seatsIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_table_seats$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-111111111111";
const R1 = "33333333-3333-4333-8333-333333333331";
const T1 = "55555555-5555-4555-8555-555555555551";
const E1 = "66666666-6666-4666-8666-666666666661";
const MADE = "2026-12-01T08:00:00.000Z"; // a TT1 table made before this migration
const UNTOUCHED = ["users", "rooms", "room_members", "messages"];
const ADDED_CHECKS = [
  "table_recap_seen_version", "table_seats_character_name", "table_seats_sheet", "table_turns_kind", "table_turns_label",
  "table_turns_numbers", "table_turns_shape", "tables_gm", "tables_gm_brief", "tables_status", "tables_turn",
];

describe("the table seats migration (TABLETOP-SPEC T2a)", () => {
  it("exists once, right after the games migration", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_table_seats$/.test(e.tag))).toHaveLength(1);
    expect(entries[seatsIndex() - 1].tag).toMatch(/^\d{4}_games$/);
  });

  it("the schema's lists are packages/shared's (drizzle-kit reads schema.ts alone, so they are copies)", () => {
    expect(schemaModule.TABLE_STATUS_LIST).toEqual(TABLE_STATUSES);
    expect(schemaModule.TURN_ENTRY_KIND_LIST).toEqual(TURN_ENTRY_KINDS);
  });

  it("a second generate finds nothing; the migration holds no hand-written SQL (no UPDATE, DELETE, INSERT or trigger)", async () => {
    const snaps = journalOf(FOLDER).entries.map((e) => e.tag.slice(0, 4));
    const prev = JSON.parse(readFileSync(join(FOLDER, "meta", `${snaps.at(-1)}_snapshot.json`), "utf8"));
    const cur = kit.generateDrizzleJson(schemaModule as Record<string, unknown>, prev.id);
    expect(await kit.generateMigration(prev, cur)).toEqual([]);
    const text = readFileSync(join(FOLDER, `${journalOf(FOLDER).entries[seatsIndex()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE FUNCTION|TRIGGER)/);
    expect(text).toContain(`ALTER TABLE "tables" ADD COLUMN "status" text DEFAULT 'playing' NOT NULL`);
    expect(text).toContain(`CREATE INDEX IF NOT EXISTS "messages_table_rolls" ON "messages" USING btree ("room_id","seq") WHERE "messages"."system"->>'kind' = 'dice.rolled'`);
  }, 30_000);

  it("applies on a database at the games migration: rows kept, a TT1 table at rest, the new tables empty, the CHECKs", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-seats-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-seats-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, seatsIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, seatsIndex());
      expect(journal.entries.at(-1)!.tag).toMatch(/_games$/);
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      const checksBefore = new Set((await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows.map((r) => r.conname));
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'owner@example.com', 'x', 'Owner');
        insert into rooms (id, name, visibility, created_by, kind) values ('${R1}', 'The Old Table', 'private', '${U1}', 'table');
        insert into room_members (room_id, member_type, member_id, role) values ('${R1}', 'user', '${U1}', 'owner');
        insert into tables (id, short_id, room_id, created_by, created_at) values ('${T1}', '7KQ2M9AB', '${R1}', '${U1}', '${MADE}');
        insert into messages (room_id, author_type, author_id, body) values ('${R1}', 'user', '${U1}', 'said before seats');
      `);
      const dump = async (tbl: string) => (await client.query(`select * from ${tbl} order by 1`)).rows;
      const before: Record<string, unknown> = {};
      for (const t of UNTOUCHED) before[t] = await dump(t);
      const tablesBefore = await dump("tables");

      await migrate(drz, { migrationsFolder: upTo });

      for (const t of UNTOUCHED) expect(await dump(t), t).toEqual(before[t]);
      expect(await dump("tables")).toEqual((tablesBefore as Record<string, unknown>[]).map((r) => ({
        ...r, status: "playing", gm_type: null, gm_id: null, gm_addressed: false, round: 0, turn_entry_id: null, turn_number: 0,
        rev: 1, gm_brief: null, scene_doc_id: null, recap_doc_id: null, notes_doc_id: null, players_add_story: true,
        updated_at: null, last_played_at: null,
      })));
      for (const t of ["table_seats", "table_turns", "table_recap_seen"]) {
        expect((await client.query(`select count(*)::int as c from ${t}`)).rows, t).toEqual([{ c: 0 }]);
      }
      const indexes = (await client.query<{ indexname: string }>("select indexname from pg_indexes where tablename = 'messages'")).rows.map((r) => r.indexname);
      expect(indexes).toContain("messages_table_rolls");
      const added = (await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows
        .map((r) => r.conname).filter((c) => !checksBefore.has(c)).sort();
      expect(added).toEqual(ADDED_CHECKS);

      // The later migrations too (0016_match_events adds tables.opened_by_agent), so today's schema can read the rows.
      await migrate(drz, { migrationsFolder: FOLDER });

      // The service reads the old table as a table at rest.
      const db = drz as unknown as Parameters<typeof loadState>[0];
      const state = await loadState(db, T1);
      expect(toTableView(state!)).toEqual({
        id: "7KQ2M9AB", roomId: R1, name: "The Old Table", visibility: "private", createdAt: MADE,
        status: "playing", seats: [], order: [], round: 0, rev: 1, lastPlayedAt: MADE,
      });

      // Each CHECK refuses a bad row.
      const bad = async (statement: string, check: string) => expect(client.exec(statement), check).rejects.toThrow(new RegExp(`"${check}"`));
      await bad(`update tables set status = 'asleep' where id = '${T1}'`, "tables_status");
      await bad(`update tables set gm_type = 'user' where id = '${T1}'`, "tables_gm");
      await bad(`update tables set gm_addressed = true where id = '${T1}'`, "tables_gm");
      await bad(`update tables set turn_entry_id = '${E1}' where id = '${T1}'`, "tables_turn"); // a turn needs round 1
      await bad(`update tables set rev = 0 where id = '${T1}'`, "tables_turn");
      await bad(`update tables set gm_brief = repeat('x', 4001) where id = '${T1}'`, "tables_gm_brief");
      const seat = (name: string, extra = "", values = "") =>
        `insert into table_seats (table_id, member_type, member_id, character_name, joined_at, seated_by_type, seated_by_id, sheet_created_at${extra}) values ('${T1}', 'user', '${U1}', '${name}', now(), 'user', '${U1}', now()${values})`;
      await bad(seat(""), "table_seats_character_name");
      await bad(seat("x".repeat(41)), "table_seats_character_name");
      await bad(seat("Mara", ", sheet", ", '[]'"), "table_seats_sheet");
      await bad(seat("Mara", ", sheet_rev", ", 0"), "table_seats_sheet");
      await client.exec(seat("Mara"));
      const turn = (cols: string, values: string) => `insert into table_turns (table_id, position${cols}) values ('${T1}', 0${values})`;
      await bad(turn(", kind, label", ", 'pc', 'Orc'"), "table_turns_kind");
      await bad(turn(", kind", ", 'npc'"), "table_turns_shape"); // an NPC needs its label
      await bad(turn(", kind, label, member_type, member_id", `, 'npc', 'Orc', 'user', '${U1}'`), "table_turns_shape");
      await bad(turn(", kind, member_id", `, 'seat', '${U1}'`), "table_turns_shape"); // a member needs its type
      await bad(turn(", kind, label", ", 'npc', ''"), "table_turns_label");
      await bad(turn(", kind, label, modifier", ", 'npc', 'Orc', 11"), "table_turns_numbers");
      await bad(turn(", kind, label, roll", ", 'npc', 'Orc', 7"), "table_turns_numbers"); // a roll needs its total
      await bad(turn(", kind, label, roll, initiative", ", 'npc', 'Orc', 21, 21"), "table_turns_numbers");
      await bad(turn(", kind, label, roll, initiative, modifier", ", 'npc', 'Orc', 7, 9, 1"), "table_turns_numbers"); // 7 + 1 isn't 9
      await client.exec(turn(", kind, label, roll, initiative, modifier", ", 'npc', 'Orc', 7, 8, 1"));
      await client.exec(turn(", kind, member_type, member_id", `, 'seat', 'user', '${U1}'`));
      await expect(client.exec(turn(", kind, member_type, member_id", `, 'seat', 'user', '${U1}'`))).rejects.toThrow(/table_turns_seat/); // one entry a seat
      await bad(`insert into table_recap_seen (table_id, member_type, member_id, doc_version, seen_at) values ('${T1}', 'user', '${U1}', 0, now())`, "table_recap_seen_version");
      // The room's purge takes its table, and the table its rows.
      await client.exec(`delete from rooms where id = '${R1}'`);
      for (const t of ["tables", "table_seats", "table_turns"]) {
        expect((await client.query(`select count(*)::int as c from ${t}`)).rows, t).toEqual([{ c: 0 }]);
      }
      expect(await drz.select().from(schemaModule.tables).where(eq(schemaModule.tables.id, T1))).toEqual([]);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  }, 120_000);
});
