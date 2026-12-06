// What: migration `<n>_arena_maps` (2026-12-05, the arena contest in Ren's Place: the four entries joined the Flooded
// Hall on the owner's word, "No I meant yes on adding them"): `table_arenas_map`'s CHECK widened from the Flooded Hall
// alone to the five map keys (packages/shared ARENA_MAP_KEYS). drizzle-kit's own output: the CHECK dropped and added
// again, no row written, no other table touched.
// Why: START takes a map now (POST /tables/:tid/arena {map}); the row keeps its map key and the database refuses one that
// isn't a map. An arena already played on the Flooded Hall must come through untouched.
// How to tell it works: `npm test -w apps/api -- arena-maps-migration` (a throwaway copy of the migrations folder, PGlite).
// What makes it stale: nothing a later migration does (the test finds this one by its name, not its number); a sixth map
// (a new migration widens the CHECK again; db/hex-arena-migration.test.ts holds the list to packages/shared's).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { ARENA_MAP_KEYS } from "@commons/shared";
import { schema } from "./index.js";

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const mapsIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_arena_maps$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-1111111111c1";
const R1 = "33333333-3333-4333-8333-3333333333c3";
const T1 = "55555555-5555-4555-8555-5555555555c5";
const A1 = "66666666-6666-4666-8666-6666666666c6";

describe("the arena maps migration (2026-12-05)", () => {
  it("exists once, after hex_arena; generated SQL only: table_arenas_map's CHECK dropped and added with the five keys", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_arena_maps$/.test(e.tag))).toHaveLength(1);
    expect(mapsIndex()).toBeGreaterThan(0);
    expect(entries.findIndex((e) => /^\d{4}_hex_arena$/.test(e.tag))).toBeLessThan(mapsIndex());
    const text = readFileSync(join(FOLDER, `${entries[mapsIndex()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    const statements = text.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
    expect(statements).toEqual([
      `ALTER TABLE "table_arenas" DROP CONSTRAINT "table_arenas_map";`,
      `ALTER TABLE "table_arenas" ADD CONSTRAINT "table_arenas_map" CHECK ("table_arenas"."map" in (${ARENA_MAP_KEYS.map((k) => `'${k}'`).join(", ")}));`,
    ]);
  });

  it("applies on a database at the migration before it: a Flooded Hall arena kept as it was; every map key taken, any other refused", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-maps-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-maps-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, mapsIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, mapsIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'a@example.com', 'x', 'Avery');
        insert into rooms (id, name, created_by, kind) values ('${R1}', 'hall', '${U1}', 'table');
        insert into tables (id, short_id, room_id, created_by, created_at) values ('${T1}', 'MAPS2345', '${R1}', '${U1}', now());
        insert into table_arenas (id, table_id, map, status, state, started_by_type, started_by_id, created_at, finished_at)
          values ('${A1}', '${T1}', 'flooded-hall', 'won', '{"v":1}', 'user', '${U1}', now(), now());
      `);
      const fails = async (sql: string) => { try { await client.exec(sql); return false; } catch { return true; } };
      const insert = (map: string, id: string) => `insert into table_arenas (id, table_id, map, status, state, started_by_type, started_by_id, created_at, finished_at)
        values ('${id}', '${T1}', '${map}', 'ended', '{"v":1}', 'user', '${U1}', now(), now())`;
      expect(await fails(insert("cairn-field", "77777777-7777-4777-8777-7777777777c7")), "before: the Flooded Hall only").toBe(true);
      const dump = async () => (await client.query(`select * from table_arenas order by id`)).rows as Record<string, unknown>[];
      const before = await dump();
      expect(before).toHaveLength(1);

      await migrate(drz, { migrationsFolder: upTo });

      expect(await dump()).toEqual(before);
      for (const [i, k] of ARENA_MAP_KEYS.entries()) {
        expect(await fails(insert(k, `88888888-8888-4888-8888-88888888880${i}`)), k).toBe(false);
      }
      expect(await fails(insert("elsewhere", "99999999-9999-4999-8999-9999999999c9")), "a word that isn't a map").toBe(true);
      expect(await fails(insert("Cairn-Field", "99999999-9999-4999-8999-9999999999ca")), "keys are lower case").toBe(true);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  });
});
