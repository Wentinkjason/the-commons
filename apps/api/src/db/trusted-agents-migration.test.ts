// What: migration `<n>_trusted_agents` (AGENT-PERMISSIONS-SPEC P1, 2026-12-05, the trusted agent per room; Jason's yes in
// Ren's Place 16:03). Written as 0030 on int-35 (a22081d); K1 took 0030 (0030_webhook_styles) and the map picker 0031
// (0031_arena_maps) and polls 0032 (0032_polls), so at the merge of int-35 (056c2a5) it was regenerated after them with
// drizzle-kit as 0033_trusted_agents (`npx drizzle-kit generate --name trusted_agents` in apps/api; its snapshot follows
// 0032's), the
// SQL the same three statements (this test says so). One column on
// room_members and on parked_room_members, `trusted` boolean NOT NULL DEFAULT false, and a CHECK on room_members that
// only an agent's row is ever trusted. drizzle-kit's own output; no row written, no table but those two.
// Why: every member already in a room must come through untouched and read untrusted (nobody is trusted until the
// room's owner or a mod says so), a parked member must come back with the same column, and a person's row can never
// carry the flag.
// How to tell it works: `npm test -w apps/api -- trusted-agents-migration` (a throwaway copy of the migrations folder, PGlite).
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
const trustedIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_trusted_agents$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-1111111111c1";
const U2 = "22222222-2222-4222-8222-2222222222c2";
const R1 = "33333333-3333-4333-8333-3333333333c3";
const R2 = "44444444-4444-4444-8444-4444444444c4";
const A1 = "55555555-5555-4555-8555-5555555555c5";

describe("the trusted agents migration (AGENT-PERMISSIONS-SPEC P1)", () => {
  it("exists once, after room_notify; generated SQL only: the two columns and the CHECK", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_trusted_agents$/.test(e.tag))).toHaveLength(1);
    expect(trustedIndex()).toBeGreaterThan(0);
    expect(entries.findIndex((e) => /^\d{4}_room_notify$/.test(e.tag))).toBeLessThan(trustedIndex());
    const text = readFileSync(join(FOLDER, `${entries[trustedIndex()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    const statements = text.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean).sort();
    expect(statements).toEqual([
      `ALTER TABLE "parked_room_members" ADD COLUMN "trusted" boolean DEFAULT false NOT NULL;`,
      `ALTER TABLE "room_members" ADD COLUMN "trusted" boolean DEFAULT false NOT NULL;`,
      `ALTER TABLE "room_members" ADD CONSTRAINT "room_members_trusted_agent" CHECK ("room_members"."member_type" = 'agent' or not "room_members"."trusted");`,
    ]);
  });

  it("applies on a database at the migration before it: members kept as they were, every one untrusted; a person can't be", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-trusted-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-trusted-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, trustedIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, trustedIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'a@example.com', 'x', 'Avery');
        insert into users (id, email, password_hash, display_name) values ('${U2}', 'b@example.com', 'x', 'Blake');
        insert into agents (id, owner_user_id, name) values ('${A1}', '${U2}', 'Bolt');
        insert into rooms (id, name, created_by) values ('${R1}', 'shop', '${U1}');
        insert into rooms (id, name, created_by, deleted_at, deleted_by) values ('${R2}', 'gone', '${U1}', now(), '${U1}');
        insert into room_members (room_id, member_type, member_id, role) values ('${R1}', 'user', '${U1}', 'owner');
        insert into room_members (room_id, member_type, member_id, role) values ('${R1}', 'user', '${U2}', 'member');
        insert into room_members (room_id, member_type, member_id, role) values ('${R1}', 'agent', '${A1}', 'member');
        insert into parked_room_members (room_id, member_type, member_id, role, permissions, joined_at)
          values ('${R2}', 'user', '${U1}', 'owner', '{}', now());
      `);
      const dump = async (table: string) => (await client.query(`select * from ${table} order by room_id, member_id`)).rows as Record<string, unknown>[];
      const members = await dump("room_members");
      const parked = await dump("parked_room_members");
      expect(members).toHaveLength(3);
      expect(parked).toHaveLength(1);

      await migrate(drz, { migrationsFolder: upTo });

      expect(await dump("room_members")).toEqual(members.map((r) => ({ ...r, trusted: false })));
      expect(await dump("parked_room_members")).toEqual(parked.map((r) => ({ ...r, trusted: false })));
      await client.exec(`update room_members set trusted = true where member_id = '${A1}'`); // an agent: allowed
      let refused = false;
      try { await client.exec(`update room_members set trusted = true where member_id = '${U2}'`); } catch { refused = true; }
      expect(refused, "the CHECK: only an agent's row is trusted").toBe(true);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  });
});
