// What: migration `<n>_polls` (2026-12-05, POLLS: written as 0031 after int-35's 0030_webhook_styles; the merge may
// renumber it, the test finds it by name): three new tables, polls, poll_options and poll_votes, their CHECKs, keys and
// indexes. drizzle-kit's own output; no row written, no table but those three touched.
// Why: a migration that changed an existing table or wrote rows would be a risk the feature doesn't need; and the
// database's own rules must hold beside the API's: one answer per member per poll (poll_votes_one, the single-choice
// seam), 'single' the only choice so far, at most 10 options in positions 0..9, a closer named with a close time, and a
// room's purge taking its polls with it.
// How to tell it works: `npm test -w apps/api -- polls-migration` (a throwaway copy of the migrations folder, PGlite).
// What makes it stale: multiple choice (drops poll_votes_one and widens polls_choice: a new migration and its own test).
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
const pollsIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_polls$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-1111111111c1";
const R1 = "33333333-3333-4333-8333-3333333333c3";
const P1 = "55555555-5555-4555-8555-5555555555c5";
const O1 = "66666666-6666-4666-8666-6666666666c6";
const O2 = "77777777-7777-4777-8777-7777777777c7";

describe("the polls migration (2026-12-05)", () => {
  it("exists once, after webhook_styles; generated SQL only: three new tables and nothing else", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_polls$/.test(e.tag))).toHaveLength(1);
    expect(entries.findIndex((e) => /^\d{4}_webhook_styles$/.test(e.tag))).toBeLessThan(pollsIndex());
    const text = readFileSync(join(FOLDER, `${entries[pollsIndex()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    const tables = [...text.matchAll(/(?:CREATE TABLE IF NOT EXISTS|ALTER TABLE|ON) "([a-z_]+)"/g)].map((m) => m[1]);
    expect([...new Set(tables)].sort()).toEqual(["poll_options", "poll_votes", "polls"]);
  });

  it("applies on a database at the migration before it; its rules hold", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-polls-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-polls-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, pollsIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, pollsIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'a@example.com', 'x', 'Avery');
        insert into rooms (id, name, created_by) values ('${R1}', 'shop', '${U1}');
      `);
      await migrate(drz, { migrationsFolder: upTo });
      await client.exec(`
        insert into polls (id, room_id, question, created_by_type, created_by_id, created_at) values ('${P1}', '${R1}', 'Tea?', 'user', '${U1}', now());
        insert into poll_options (id, poll_id, position, label) values ('${O1}', '${P1}', 0, 'Yes'), ('${O2}', '${P1}', 1, 'No');
        insert into poll_votes (poll_id, option_id, room_id, voter_type, voter_id, at) values ('${P1}', '${O1}', '${R1}', 'user', '${U1}', now());
      `);
      const refuses = async (q: string) => {
        try { await client.exec(q); } catch { return true; }
        return false;
      };
      // One answer per member per poll (the single-choice seam), even for another option.
      expect(await refuses(`insert into poll_votes (poll_id, option_id, room_id, voter_type, voter_id, at) values ('${P1}', '${O2}', '${R1}', 'user', '${U1}', now())`)).toBe(true);
      expect(await refuses(`insert into polls (room_id, question, choice, created_by_type, created_by_id, created_at) values ('${R1}', 'Q', 'multiple', 'user', '${U1}', now())`)).toBe(true);
      expect(await refuses(`insert into polls (room_id, question, created_by_type, created_by_id, created_at) values ('${R1}', '   ', 'user', '${U1}', now())`)).toBe(true);
      expect(await refuses(`insert into poll_options (poll_id, position, label) values ('${P1}', 10, 'Eleventh')`)).toBe(true);
      expect(await refuses(`insert into poll_options (poll_id, position, label) values ('${P1}', 1, 'Same place')`)).toBe(true);
      expect(await refuses(`update polls set closed_by_type = 'user', closed_by_id = '${U1}' where id = '${P1}'`)).toBe(true); // no closed_at
      await client.exec(`update polls set closed_at = now(), closed_by_type = 'user', closed_by_id = '${U1}' where id = '${P1}'`);
      // A room's purge takes its polls, options and votes with it.
      await client.exec(`delete from rooms where id = '${R1}'`);
      for (const table of ["polls", "poll_options", "poll_votes"]) {
        expect((await client.query(`select count(*)::int as n from ${table}`)).rows, table).toEqual([{ n: 0 }]);
      }
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  });
});
