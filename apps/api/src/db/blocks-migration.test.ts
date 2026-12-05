// What: the blocks migration (owner decisions 2026-12-04 items 7 and 8, tag `<n>_blocks`): it exists once, is
// drizzle-kit's own output for schema.ts (a second generate finds nothing; no hand-written SQL: no UPDATE, DELETE,
// INSERT, function or trigger, and no existing table changed), its state list is the schema's, and on a database at the
// migration before it every existing row survives as it was; the two new tables are empty; the list below is every
// CHECK it adds and each refuses a bad row while the good ones go in; a pair has one request and one block.
// Why: the live store is at the migration before this one and must come through untouched; the CHECKs are the last line
// of defence (nobody blocks or asks themselves; `answered_at` is set exactly when a request is no longer open).
// How to tell it works: `npm test -w apps/api -- blocks-migration` (a throwaway copy of the migrations folder, PGlite).
// What makes it stale: the migration regenerated under another number at merge (this test finds it by its `_blocks`
// suffix, never its number), a migration after it (the copy is cut at `_blocks`), FRIENDS-SPEC's tables (their own).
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
const blocksIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_blocks$/.test(e.tag));
const migrationText = () => readFileSync(join(FOLDER, `${journalOf(FOLDER).entries[blocksIndex()].tag}.sql`), "utf8");

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "11111111-1111-4111-8111-111111111112";
const U3 = "11111111-1111-4111-8111-111111111113";
const R1 = "33333333-3333-4333-8333-333333333331";
const NEW_TABLES = ["user_blocks", "dm_requests"];
const UNTOUCHED = ["users", "rooms", "room_members", "messages", "reactions", "notifications", "audit_log"];

const block = (a: string, b: string) => `insert into user_blocks (blocker_id, blocked_id, created_at) values ('${a}', '${b}', now());`;
const request = (over: Record<string, string> = {}) => {
  const v = { from_user_id: `'${U1}'`, to_user_id: `'${U2}'`, state: "'open'", created_at: "now()", ...over };
  return `insert into dm_requests (${Object.keys(v).join(", ")}) values (${Object.values(v).join(", ")});`;
};

/** Every CHECK the migration adds, with rows each must refuse. */
const BAD: Record<string, string[]> = {
  user_blocks_not_self: [block(U1, U1)],
  dm_requests_not_self: [request({ to_user_id: `'${U1}'` })],
  dm_requests_state: [request({ state: "'lapsed'", answered_at: "now()" }), request({ state: "'OPEN'", answered_at: "now()" })],
  dm_requests_answered: [request({ answered_at: "now()" }), request({ state: "'declined'" }), request({ state: "'accepted'" })],
};
const GOOD = [
  block(U2, U1), // the other way round is its own row
  request({ from_user_id: `'${U2}'`, to_user_id: `'${U1}'` }),
  request({ from_user_id: `'${U3}'`, state: "'declined'", answered_at: "now()" }),
  request({ from_user_id: `'${U3}'`, state: "'cancelled'", answered_at: "now()" }),
  request({ from_user_id: `'${U3}'`, state: "'accepted'", answered_at: "now()" }),
];

describe("the blocks migration (decisions 7 and 8)", () => {
  it("exists once (found by its `_blocks` suffix), and isn't the first", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_blocks$/.test(e.tag))).toHaveLength(1);
    expect(blocksIndex()).toBeGreaterThan(0);
  });

  it("is drizzle-kit's output: a second generate finds nothing; no hand-written SQL; only its own tables", async () => {
    const snaps = journalOf(FOLDER).entries.map((e) => e.tag.slice(0, 4));
    const prev = JSON.parse(readFileSync(join(FOLDER, "meta", `${snaps.at(-1)}_snapshot.json`), "utf8"));
    const cur = kit.generateDrizzleJson(schemaModule as Record<string, unknown>, prev.id);
    expect(await kit.generateMigration(prev, cur)).toEqual([]);
    const text = migrationText();
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE FUNCTION|TRIGGER)/);
    const altered = [...text.matchAll(/ALTER TABLE "([a-z_]+)"/g)].map((m) => m[1]);
    expect(altered.every((tbl) => NEW_TABLES.includes(tbl))).toBe(true);
    const created = [...text.matchAll(/CREATE TABLE IF NOT EXISTS "([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(created).toEqual([...NEW_TABLES].sort());
    // No timestamp default (Phase 3's rule: every write stamps from the app clock).
    expect(text).not.toMatch(/timestamp with time zone[^,\n]*DEFAULT/i);
  });

  it("the state list is the one the code writes", () => {
    expect([...schemaModule.DM_REQUEST_STATE_LIST]).toEqual(["open", "accepted", "declined", "cancelled"]);
  });

  it("applies on a database at the migration before it: every row kept, the new tables empty, each CHECK refuses its bad rows", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-blocks-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-blocks-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, blocksIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, blocksIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const db = drizzle(client, { schema });
      await migrate(db, { migrationsFolder: old });
      const checksBefore = new Set((await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows.map((r) => r.conname));
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'one@example.com', 'x', 'One');
        insert into users (id, email, password_hash, display_name) values ('${U2}', 'two@example.com', 'x', 'Two');
        insert into users (id, email, password_hash, display_name) values ('${U3}', 'three@example.com', 'x', 'Three');
        insert into rooms (id, name, visibility, created_by, settings) values ('${R1}', 'old room', 'public', '${U1}', '{}');
        insert into room_members (room_id, member_type, member_id, role, permissions) values ('${R1}', 'user', '${U1}', 'owner', '{}');
        insert into messages (room_id, author_type, author_id, body) values ('${R1}', 'user', '${U1}', 'said before blocks');
        insert into notifications (user_id, kind, payload) values ('${U1}', 'mention', '{}');
        insert into audit_log (actor_type, actor_id, action) values ('user', '${U1}', 'room.create');
      `);
      const dump = async (tbl: string) => (await client.query(`select * from ${tbl} order by 1, 2`)).rows;
      const before: Record<string, unknown> = {};
      for (const tbl of UNTOUCHED) before[tbl] = await dump(tbl);

      await migrate(db, { migrationsFolder: upTo });

      for (const tbl of UNTOUCHED) expect(await dump(tbl), tbl).toEqual(before[tbl]);
      for (const tbl of NEW_TABLES) expect((await client.query(`select count(*)::int as c from ${tbl}`)).rows, tbl).toEqual([{ c: 0 }]);
      await client.exec(block(U1, U2) + request());
      const added = (await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows
        .map((r) => r.conname).filter((c) => !checksBefore.has(c)).sort();
      expect(added).toEqual(Object.keys(BAD).sort());
      for (const [name, stmts] of Object.entries(BAD)) {
        for (const stmt of stmts) await expect(client.exec(stmt), `${name}: ${stmt.slice(0, 120)}`).rejects.toThrow(new RegExp(`"${name}"`));
      }
      for (const stmt of GOOD) {
        await client.exec("begin");
        try {
          await expect(client.exec(stmt), stmt.slice(0, 120)).resolves.toBeDefined();
        } finally {
          await client.exec("rollback");
        }
      }
      // One block and one request a pair (each way); an account's delete takes its rows with it.
      await expect(client.exec(block(U1, U2))).rejects.toThrow(/user_blocks_blocker_id_blocked_id_pk/);
      await expect(client.exec(request({ state: "'declined'", answered_at: "now()" }))).rejects.toThrow(/dm_requests_pair/);
      await client.exec(`delete from users where id = '${U2}'`);
      expect((await client.query("select count(*)::int as c from user_blocks")).rows).toEqual([{ c: 0 }]);
      expect((await client.query("select count(*)::int as c from dm_requests")).rows).toEqual([{ c: 0 }]);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  }, 60_000);
});
