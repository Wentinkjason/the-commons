// What: migration `0016_match_events` (Jason, TG 37158 and TG 37126, 2026-12-04) on a database at the migration before
// it (table_seats) holding a person, a table and a match: every row survives as it was, `tables.opened_by_agent` reads
// null on the old table (a person's), `match_events` exists empty, the CHECKs it adds are exactly the listed three and
// each refuses a bad row, the schema's line kinds equal packages/shared's, and the migration holds no hand-written SQL.
// Why: the live store is at table_seats; its tables and matches must come through untouched, with nothing written by hand.
// How to tell it works: `npm test -w apps/api -- match-events-migration` (a throwaway copy of the migrations folder, PGlite).
// What makes it stale: a migration after this one (the copy is cut at `_match_events`, as this test does).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { MATCH_LINE_KINDS } from "@commons/shared";
import * as schemaModule from "./schema.js";
import { schema } from "./index.js";

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const eventsIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_match_events$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-111111111112";
const R1 = "33333333-3333-4333-8333-333333333332";
const T1 = "55555555-5555-4555-8555-555555555552";
const M1 = "77777777-7777-4777-8777-777777777772";
const KEPT = ["users", "rooms", "room_members", "matches", "match_seats"];

describe("the match events migration (TG 37158 / 37126)", () => {
  it("exists once, right after the table seats migration; its line kinds are packages/shared's; no hand-written SQL", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_match_events$/.test(e.tag))).toHaveLength(1);
    expect(entries[eventsIndex() - 1].tag).toMatch(/^\d{4}_table_seats$/);
    expect(schemaModule.MATCH_EVENT_KIND_LIST).toEqual(MATCH_LINE_KINDS);
    const text = readFileSync(join(FOLDER, `${entries[eventsIndex()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE FUNCTION|TRIGGER)/);
    expect(text).toContain(`ALTER TABLE "tables" ADD COLUMN "opened_by_agent" uuid;`);
  });

  it("applies on a database at table_seats: rows kept, the old table a person's, match_events empty, its CHECKs", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-events-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-events-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, eventsIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, eventsIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      const checksBefore = new Set((await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows.map((r) => r.conname));
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'p@example.com', 'x', 'Player');
        insert into rooms (id, name, visibility, created_by, kind) values ('${R1}', 'Old Table', 'private', '${U1}', 'table');
        insert into room_members (room_id, member_type, member_id, role) values ('${R1}', 'user', '${U1}', 'owner');
        insert into tables (id, short_id, room_id, created_by, created_at) values ('${T1}', '7KQ2M9AC', '${R1}', '${U1}', now());
        insert into matches (id, short_id, game, state, created_by_type, created_by_id, created_at)
          values ('${M1}', 'ABCDEFGH', 'chess', '{"fen":"x","moves":[]}', 'user', '${U1}', now());
        insert into match_seats (match_id, seat, member_type, member_id, accepted_at) values ('${M1}', 0, 'user', '${U1}', now());
      `);
      const dump = async (tbl: string) => (await client.query(`select * from ${tbl} order by 1`)).rows;
      const before: Record<string, unknown> = {};
      for (const t of KEPT) before[t] = await dump(t);
      const tablesBefore = await dump("tables");

      await migrate(drz, { migrationsFolder: upTo });

      for (const t of KEPT) expect(await dump(t), t).toEqual(before[t]);
      expect(await dump("tables")).toEqual((tablesBefore as Record<string, unknown>[]).map((r) => ({ ...r, opened_by_agent: null })));
      expect((await client.query("select count(*)::int as c from match_events")).rows).toEqual([{ c: 0 }]);
      const added = (await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows
        .map((r) => r.conname).filter((c) => !checksBefore.has(c)).sort();
      expect(added).toEqual(["match_events_kind", "match_events_n", "match_events_value"]);
      const line = (n: number, kind: string, value: string) =>
        `insert into match_events (match_id, n, kind, actor_type, actor_id, value, at) values ('${M1}', ${n}, '${kind}', 'user', '${U1}', '${value}', now())`;
      const bad = (statement: string, check: string) => expect(client.exec(statement), check).rejects.toThrow(new RegExp(`"${check}"`));
      await bad(line(0, "visibility", "public"), "match_events_n");
      await bad(line(1, "rename", "public"), "match_events_kind");
      await bad(line(1, "visibility", "everyone"), "match_events_value");
      await client.exec(line(1, "visibility", "public"));
      await expect(client.exec(line(1, "visibility", "players"))).rejects.toThrow(/match_events_match_id_n_pk/); // one line a number
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  }, 120_000);
});
