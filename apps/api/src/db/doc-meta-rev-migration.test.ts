// What: the docs metadata revision's migration (tag `<n>_doc_meta_rev`): it exists once, is drizzle-kit's own output
// for schema.ts (a second generate finds nothing; no UPDATE, DELETE, INSERT or trigger), adds exactly one column
// (docs.meta_rev, integer, NOT NULL, default 0), and on a database at the migration before it every doc row, live or
// archived, survives as it was with meta_rev 0.
// Why: a list of documents orders a late doc event against its row by (version, metaRev); a doc made before this
// migration must read as revision 0, never null, so the first rename, archive or restore after it counts from there.
// How to tell it works: `npm test -w apps/api -- doc-meta-rev-migration` (a throwaway copy of the migrations folder,
// PGlite).
// What makes it stale: another change to docs.meta_rev (its own migration and test), the docs table's required columns
// (the insert below names them).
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
import { schema } from "./index.js";

const kit = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const revIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_doc_meta_rev$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-111111111111";
const R1 = "33333333-3333-4333-8333-333333333331";
const D1 = "0d0c0000-0000-4000-8000-000000000001";
const D2 = "0d0c0000-0000-4000-8000-000000000002";

describe("the docs metadata revision migration", () => {
  it("exists once, and isn't the first", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_doc_meta_rev$/.test(e.tag))).toHaveLength(1);
    expect(revIndex()).toBeGreaterThan(0);
  });

  it("is drizzle-kit's output: a second generate finds nothing, and it only adds docs.meta_rev", async () => {
    const snaps = journalOf(FOLDER).entries.map((e) => e.tag.slice(0, 4));
    const prev = JSON.parse(readFileSync(join(FOLDER, "meta", `${snaps.at(-1)}_snapshot.json`), "utf8"));
    const cur = kit.generateDrizzleJson(schemaModule as Record<string, unknown>, prev.id);
    expect(await kit.generateMigration(prev, cur)).toEqual([]);
    const text = readFileSync(join(FOLDER, `${journalOf(FOLDER).entries[revIndex()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE FUNCTION|TRIGGER)/);
    expect(text.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean)).toEqual([
      `ALTER TABLE "docs" ADD COLUMN "meta_rev" integer DEFAULT 0 NOT NULL;`,
    ]);
  }, 30_000);

  it("applies on a database at the migration before it: every doc kept as it was, at revision 0", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-metarev-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, revIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      const made = "2026-12-03T08:00:00.000Z";
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'owner@example.com', 'x', 'Owner');
        insert into rooms (id, name, visibility, created_by) values ('${R1}', 'planning', 'private', '${U1}');
        insert into docs (id, room_id, kind, title, created_by_type, created_by_id, created_at, updated_by_type, updated_by_id, updated_at, seq)
          values ('${D1}', '${R1}', 'markdown', 'Live', 'user', '${U1}', '${made}', 'user', '${U1}', '${made}', 4);
        insert into docs (id, room_id, kind, title, created_by_type, created_by_id, created_at, updated_by_type, updated_by_id, updated_at, seq,
            deleted_at, deleted_by_type, deleted_by_id)
          values ('${D2}', '${R1}', 'markdown', 'Archived', 'user', '${U1}', '${made}', 'user', '${U1}', '${made}', 2, '${made}', 'user', '${U1}');
      `);
      const dump = async () => (await client.query<Record<string, unknown>>("select * from docs order by id")).rows;
      const before = await dump();
      expect(before).toHaveLength(2);

      await migrate(drz, { migrationsFolder: FOLDER });

      expect(await dump()).toEqual(before.map((r) => ({ ...r, meta_rev: 0 })));
      // It counts from there (the service's rename: meta_rev + 1), and null is refused.
      await client.exec(`update docs set title = 'Live, renamed', meta_rev = meta_rev + 1 where id = '${D1}'`);
      expect((await client.query("select id, meta_rev from docs order by id")).rows).toEqual([{ id: D1, meta_rev: 1 }, { id: D2, meta_rev: 0 }]);
      await expect(client.exec(`update docs set meta_rev = null where id = '${D2}'`)).rejects.toThrow(/null/i);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
    }
  }, 60_000);
});
