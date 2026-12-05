// What: migration `<n>_tours` (2026-12-05, the first-time tour: accounts/tours.ts; written as 0025 after main's
// 0024_forum_access): one column on users, `tours` jsonb NOT NULL DEFAULT '{}', and a CHECK that it is a JSON object.
// It exists once, after the forum access migration, holds no hand-written SQL (drizzle-kit's output from db/schema.ts),
// touches no table but users and writes no row: on a database at the migration before it holding people, every row
// survives as it was and reads `tours: {}` after it (the backfill for existing accounts is a separate, reversible
// command: cli/tours-backfill.ts, run by hand at the deploy).
// Why: the live store's people must come through untouched, and the migration must not decide for them.
// How to tell it works: `npm test -w apps/api -- tours-migration` (a throwaway copy of the migrations folder, PGlite).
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
const toursIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_tours$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-1111111111a1";
const U2 = "22222222-2222-4222-8222-2222222222a2";

describe("the tours migration (2026-12-05)", () => {
  it("exists once, after forum_access; generated SQL only: the users column and its CHECK", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_tours$/.test(e.tag))).toHaveLength(1);
    expect(toursIndex()).toBeGreaterThan(0);
    expect(entries.findIndex((e) => /^\d{4}_forum_access$/.test(e.tag))).toBeLessThan(toursIndex());
    const text = readFileSync(join(FOLDER, `${entries[toursIndex()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    const statements = text.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean).sort();
    expect(statements).toEqual([
      `ALTER TABLE "users" ADD COLUMN "tours" jsonb DEFAULT '{}'::jsonb NOT NULL;`,
      `ALTER TABLE "users" ADD CONSTRAINT "users_tours_object" CHECK (jsonb_typeof("users"."tours") = 'object');`,
    ]);
  });

  it("applies on a database at the migration before it: people kept as they were, every one reading tours {}", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-tours-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-tours-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, toursIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, toursIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      await client.exec(`
        insert into users (id, email, password_hash, display_name, bio, links) values ('${U1}', 'a@example.com', 'x', 'Avery', 'hello', '[]');
        insert into users (id, email, password_hash, display_name, is_site_admin) values ('${U2}', 'b@example.com', 'x', 'Blake', true);
      `);
      const dump = async () => (await client.query(`select * from users order by id`)).rows as Record<string, unknown>[];
      const before = await dump();
      expect(before).toHaveLength(2);

      await migrate(drz, { migrationsFolder: upTo });

      expect(await dump()).toEqual(before.map((r) => ({ ...r, tours: {} })));
      let refused = false;
      try { await client.exec(`update users set tours = '[]'::jsonb where id = '${U1}'`); } catch { refused = true; }
      expect(refused, "the CHECK: an array is not a tours object").toBe(true);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  });
});
