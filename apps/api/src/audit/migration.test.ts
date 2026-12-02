// What: migration 0004 (A5b: audit_log.count, audit_log.status, index audit_log_target_time) on a database that already
// ran 0000-0003 and holds audit rows: the rows survive with count and status NULL, and the index exists.
// Why: 0003 has run on the real database; 0004 is the first migration after it, so it must apply cleanly on top.
// How to tell it works: passes under `npm test` (a throwaway copy of the migrations folder in the OS temp folder).
// What makes it stale: a migration after 0004 (filter it out like 0004 here, or test it on its own).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema } from "../db/index.js";

describe("A5b migration 0004", () => {
  it("applies on a database that ran 0000-0003, keeps its audit rows (count, status NULL) and adds the target index", async () => {
    const full = fileURLToPath(new URL("../../drizzle", import.meta.url));
    const old = mkdtempSync(join(tmpdir(), "commons-mig4-"));
    const client = new PGlite();
    try {
      cpSync(full, old, { recursive: true });
      const journal = JSON.parse(readFileSync(join(old, "meta", "_journal.json"), "utf8"));
      journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 4);
      expect(journal.entries.map((e: { tag: string }) => e.tag)).toEqual(["0000_init", "0001_great_rafael_vega", "0002_dm_key", "0003_agents"]);
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      await migrate(drizzle(client, { schema }), { migrationsFolder: old });
      await client.exec(`insert into audit_log (actor_type, actor_id, action, target, ip)
        values ('user', '11111111-1111-4111-8111-111111111111', 'agent.create', 'agent:22222222-2222-4222-8222-222222222222', '10.0.0.1')`);

      await migrate(drizzle(client, { schema }), { migrationsFolder: full });
      const rows = (await client.query<{ action: string; count: number | null; status: number | null; ip: string }>(
        "select action, count, status, ip from audit_log")).rows;
      expect(rows).toEqual([{ action: "agent.create", count: null, status: null, ip: "10.0.0.1" }]);
      const idx = (await client.query<{ indexdef: string }>("select indexdef from pg_indexes where indexname = 'audit_log_target_time'")).rows;
      expect(idx).toHaveLength(1);
      expect(idx[0].indexdef).toMatch(/\(target, at\)/);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
    }
  });
});
