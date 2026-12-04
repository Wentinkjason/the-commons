// What: the files migration (UPLOADS-SPEC F1a, tag `0010_files`) on a database at the migration before it (0009_phase3)
// holding people, rooms (a DM and a deleted one among them), messages, agents with their room standing, and a report:
// every row survives as it was; the new columns read their defaults on old rows (room_agent_state.upload false,
// reports.file_id and room_id NULL); the two new tables exist and are empty; each new CHECK refuses a bad value and the
// list below is every CHECK the migration adds; a good row (and every unit type, so card, comment and doc are in from the
// start) goes in; a file's room going away sets room_id NULL (its bytes wait for the sweeper); and a second generate
// finds nothing.
// Why: the live store is at 0009; F1a lands every files table and column for all slices at once, so later slices
// change code and not schema.
// How to tell it works: `npm test -w apps/api -- files-migration` (a throwaway copy of the migrations folder, PGlite).
// Models (MODEL-DOCS-SPEC CAD1a, 2026-12-03): the models migration now follows this one, so the migration is applied
// from a copy of the folder cut after the files entry (the CHECK list below is the files migration's alone;
// db/models-migration.test.ts has the models').
// What makes it stale: a migration after this one (cut the copy at `_files` as phase3-migration.test.ts does), or the
// migration regenerated under another number at merge (the tag's `_files` part is what this test finds).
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
const filesIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_files$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "11111111-1111-4111-8111-111111111112";
const R1 = "33333333-3333-4333-8333-333333333331";
const RDM = "33333333-3333-4333-8333-333333333332";
const RGONE = "33333333-3333-4333-8333-333333333333";
const M1 = "44444444-4444-4444-8444-444444444441";
const A1 = "55555555-5555-4555-8555-555555555551";
const F1 = "66666666-6666-4666-8666-666666666661";

/** Tables the migration adds no column to: compared whole. */
const UNTOUCHED = ["users", "rooms", "room_members", "parked_room_members", "messages", "agents", "audit_log", "server_secrets", "notifications"];

describe("the files migration (0010_files)", () => {
  it("exists once, right after 0009_phase3 (the models migration follows it)", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_files$/.test(e.tag))).toHaveLength(1);
    expect(entries[filesIndex() + 1]?.tag).toMatch(/^\d{4}_models$/);
    expect(entries[filesIndex() - 1].tag).toBe("0009_phase3");
  });

  it("a second generate finds nothing (the schema equals the newest snapshot)", async () => {
    const snaps = journalOf(FOLDER).entries.map((e) => e.tag.slice(0, 4));
    const prev = JSON.parse(readFileSync(join(FOLDER, "meta", `${snaps.at(-1)}_snapshot.json`), "utf8"));
    const cur = kit.generateDrizzleJson(schemaModule as Record<string, unknown>, prev.id);
    expect(await kit.generateMigration(prev, cur)).toEqual([]);
  }, 30_000);

  it("holds no hand-written SQL (no UPDATE, no DELETE: old rows are only given defaults)", () => {
    const tag = journalOf(FOLDER).entries[filesIndex()].tag;
    const text = readFileSync(join(FOLDER, `${tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
  });

  it("applies on a database at 0009_phase3, keeps every row, gives old rows the defaults; each CHECK refuses a bad value", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-files-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-files-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      // The folder as it stood with the files migration last (later ones, the models migration on, are cut).
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, filesIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, filesIndex());
      expect(journal.entries.at(-1)!.tag).toBe("0009_phase3");
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      await migrate(drizzle(client, { schema }), { migrationsFolder: old });
      const checksBefore = new Set((await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows.map((r) => r.conname));
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values
          ('${U1}', 'owner@example.com', 'x', 'Owner'), ('${U2}', 'friend@example.com', 'x', 'Friend');
        insert into rooms (id, name, visibility, created_by, settings) values
          ('${R1}', 'old room', 'private', '${U1}', '{"agents": {"policy": "members"}}'),
          ('${RDM}', 'dm', 'private', '${U1}', '{"dm": true}'),
          ('${RGONE}', 'deleted room', 'private', '${U1}', '{}');
        update rooms set deleted_at = now(), deleted_by = '${U1}' where id = '${RGONE}';
        insert into agents (id, owner_user_id, name) values ('${A1}', '${U1}', 'Bot');
        insert into room_members (room_id, member_type, member_id, role, permissions) values
          ('${R1}', 'user', '${U1}', 'owner', '{}'), ('${R1}', 'user', '${U2}', 'member', '{}'),
          ('${R1}', 'agent', '${A1}', 'member', '{"post": true, "react": true, "work": true, "scope": "full", "muted": false}'),
          ('${RDM}', 'user', '${U1}', 'member', '{}'), ('${RDM}', 'user', '${U2}', 'member', '{}');
        insert into parked_room_members (room_id, member_type, member_id, role, permissions, joined_at) values
          ('${RGONE}', 'user', '${U1}', 'owner', '{}', now());
        insert into room_agent_state (room_id, agent_id, owner_user_id, post, react, scope, muted, blocked, set_by, work) values
          ('${R1}', '${A1}', '${U1}', true, true, 'full', false, false, 'user:${U2}', true);
        insert into messages (id, room_id, author_type, author_id, body) values ('${M1}', '${R1}', 'user', '${U2}', 'said before files');
        insert into notifications (user_id, kind, payload) values ('${U1}', 'mention', '{"roomId": "${R1}", "messageId": "${M1}"}');
        insert into audit_log (actor_type, actor_id, action, target) values ('user', '${U1}', 'room.create', 'room:${R1}');
        insert into server_secrets (name, value) values ('wait_cursor', 'c2VjcmV0');
        insert into reports (user_id, body, page) values ('${U2}', 'the button', '/r/x');
      `);
      const dump = async (tbl: string, order = "1") => (await client.query(`select * from ${tbl} order by ${order}`)).rows;
      const before: Record<string, unknown> = {};
      for (const t of UNTOUCHED) before[t] = await dump(t, t.includes("members") ? "1, 2, 3" : "1");
      const reportsBefore = await dump("reports");
      const stateBefore = await dump("room_agent_state", "1, 2");

      await migrate(drizzle(client, { schema }), { migrationsFolder: upTo });

      for (const t of UNTOUCHED) expect(await dump(t, t.includes("members") ? "1, 2, 3" : "1"), t).toEqual(before[t]);
      // The two tables with new columns: every old column as it was, the new ones at their defaults.
      const reports = (await dump("reports")) as Record<string, unknown>[];
      expect(reports).toEqual((reportsBefore as Record<string, unknown>[]).map((r) => ({ ...r, file_id: null, room_id: null })));
      const state = (await dump("room_agent_state", "1, 2")) as Record<string, unknown>[];
      expect(state).toEqual((stateBefore as Record<string, unknown>[]).map((r) => ({ ...r, upload: false })));

      // The new tables exist and are empty.
      for (const t of ["files", "file_tombstones"]) {
        expect((await client.query(`select count(*)::int as c from ${t}`)).rows, t).toEqual([{ c: 0 }]);
      }

      // Each new CHECK refuses a bad value, and the list below is every CHECK the migration adds.
      const added = (await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows
        .map((r) => r.conname).filter((c) => !checksBefore.has(c)).sort();
      expect(added).toEqual(Object.keys(BAD).sort());
      for (const [name, stmt] of Object.entries(BAD)) {
        await expect(client.exec(stmt), name).rejects.toThrow(new RegExp(`"${name}"`));
      }
      // ... and the rows they must let through: every unit type, every kind, a removal by an agent, a held file.
      for (const stmt of GOOD) {
        await client.exec("begin");
        try {
          await expect(client.exec(stmt), stmt).resolves.toBeDefined();
        } finally {
          await client.exec("rollback");
        }
      }

      // A storage key is unique; a purged room's files keep their row with room_id NULL (the sweeper's to finish).
      await client.exec(fileRow({ id: `'${F1}'`, storage_key: "'f/66/x/o'" }));
      await expect(client.exec(fileRow({ storage_key: "'f/66/x/o'" }))).rejects.toThrow(/files_storage_key/);
      await client.exec(`delete from rooms where id = '${R1}'`);
      expect((await client.query(`select room_id from files where id = '${F1}'`)).rows).toEqual([{ room_id: null }]);
      // A held file's admin may go; the hold stays (held_by NULL).
      await client.exec(`update files set held_at = now(), held_by = '${U2}' where id = '${F1}'`);
      await client.exec(`delete from reports; delete from users where id = '${U2}'`);
      expect((await client.query(`select held_by, held_at is not null as held from files where id = '${F1}'`)).rows).toEqual([{ held_by: null, held: true }]);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  }, 120_000);
});

// ---------------------------------------------------------------- one bad row each

function fileRow(over: Record<string, string>): string {
  const row: Record<string, string> = {
    room_id: `'${R1}'`, uploader_type: "'user'", uploader_id: `'${U1}'`, owner_user_id: `'${U1}'`, state: "'uploading'",
    declared_size: "100", created_at: "now()", touched_at: "now()", ...over,
  };
  return `insert into files (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")})`;
}

const BAD: Record<string, string> = {
  files_state: fileRow({ state: "'deleted'" }),
  files_kind: fileRow({ kind: "'video'" }),
  files_store: fileRow({ store: "'ftp'" }),
  files_unit_type: fileRow({ unit_type: "'board'", unit_id: `'${M1}'` }),
  files_unit: fileRow({ unit_type: "'message'" }),
  files_removed_how: fileRow({ state: "'removed'", removed_how: "'whim'" }),
  files_removed_by: fileRow({ removed_by_type: "'user'" }),
  files_declared_size: fileRow({ declared_size: "0" }),
  files_received: fileRow({ received: "101" }),
  file_tombstones_cause: "insert into file_tombstones (storage_key, due_at, cause, created_at) values ('f/aa/x/o', now(), 'tidy', now())",
};

const GOOD: string[] = [
  ...["message", "card", "comment", "doc"].map((u) => fileRow({ state: "'ready'", kind: "'image'", unit_type: `'${u}'`, unit_id: `'${M1}'`, position: "0", received: "100", size: "90" })),
  ...["image", "pdf", "text", "other"].map((k) => fileRow({ kind: `'${k}'` })),
  fileRow({ state: "'removed'", removed_at: "now()", removed_by_type: "'agent'", removed_by_id: `'${A1}'`, removed_how: "'mod'", remove_reason: "'spam spam'" }),
  fileRow({ state: "'gone'", received: "0" }),
  fileRow({ store: "'s3'", room_id: "null" }),
  ...["removed", "expired", "message", "room", "orphan", "upload"].map((c, i) =>
    `insert into file_tombstones (storage_key, due_at, cause, created_at) values ('f/aa/${i}/o', now(), '${c}', now())`),
];
