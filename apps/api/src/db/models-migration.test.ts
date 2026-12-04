// What: the models migration (MODEL-DOCS-SPEC CAD1a, tag `<n>_models`) on a database at the migration before it (the
// files one) holding people, a room, an agent and a markdown doc with its stored updates: every row survives as it was
// (the doc and its text unchanged); no model_text_hashes row appears for the non-model doc; the seven new tables exist
// and are empty; docs_kind now takes 'model' and still refuses anything else; each new CHECK refuses a bad row and the
// list below is every CHECK the migration adds; a whole model (doc, model row, source, hash, build, file, blob, step)
// goes in and model_blobs.bytes reads back as a plain Uint8Array (asBytes, through the schema's bytea type); the
// STORAGE EXTERNAL statement is the migration's only hand-written SQL and its last statement, and the column's
// attstorage is 'e' (on PGlite always; on PostgreSQL with PG_TEST_URL); a second generate finds nothing.
// Why: CAD1a lands every table CAD1 and CAD2 need at once, so later slices change code and not schema; the live store
// is at the files migration and must come through with its docs untouched.
// How to tell it works: `npm test -w apps/api -- models-migration` (a throwaway copy of the migrations folder, PGlite).
// The PostgreSQL block is SKIPPED without PG_TEST_URL: skipped is not passed.
// What makes it stale: the copy is cut at `_models` since the library migration (SPACES-SPEC L1a) came after it, the
// migration regenerated under another number at merge (the tag's `_models` part is what this test finds), CAD9
// widening model_files_store.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, sql } from "drizzle-orm";
import * as schemaModule from "./schema.js";
import { schema } from "./index.js";
import { asBytes } from "../core/bytes.js";
import { hasPg, pgTestDb, rowsOf } from "../testing/pg.js";

// drizzle-kit's ESM build can't load under Node 24 ("Dynamic require of fs"); its CommonJS build can.
const kit = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const modelsIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_models$/.test(e.tag));
const migrationText = () => readFileSync(join(FOLDER, `${journalOf(FOLDER).entries[modelsIndex()].tag}.sql`), "utf8");
const STORAGE_LINE = 'ALTER TABLE "model_blobs" ALTER COLUMN "bytes" SET STORAGE EXTERNAL;';
const ATTSTORAGE = "select attstorage from pg_attribute where attrelid = 'model_blobs'::regclass and attname = 'bytes'";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "11111111-1111-4111-8111-111111111112";
const R1 = "33333333-3333-4333-8333-333333333331";
const A1 = "55555555-5555-4555-8555-555555555551";
const D1 = "77777777-7777-4777-8777-777777777771"; // the markdown doc that was there before
const DM = "77777777-7777-4777-8777-777777777772"; // a model doc made after the migration
const B1 = "88888888-8888-4888-8888-888888888881";
const SHA = "a".repeat(64);

/** Tables the migration adds no column to and whose rows it must leave alone (docs: only its CHECK changes). */
const UNTOUCHED = ["users", "rooms", "room_members", "agents", "docs", "doc_updates", "doc_versions", "messages"];
const NEW_TABLES = ["model_docs", "model_sources", "model_text_hashes", "model_builds", "model_files", "model_blobs", "model_steps"];

describe("the models migration (MODEL-DOCS-SPEC CAD1a)", () => {
  it("exists once, right after the files migration (and before the library one, SPACES-SPEC L1a)", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_models$/.test(e.tag))).toHaveLength(1);
    expect(entries[modelsIndex() + 1]?.tag).toMatch(/^\d{4}_library$/);
    expect(entries[modelsIndex() - 1].tag).toBe("0010_files");
  });

  it("a second generate finds nothing (the schema equals the newest snapshot)", async () => {
    const snaps = journalOf(FOLDER).entries.map((e) => e.tag.slice(0, 4));
    const prev = JSON.parse(readFileSync(join(FOLDER, "meta", `${snaps.at(-1)}_snapshot.json`), "utf8"));
    const cur = kit.generateDrizzleJson(schemaModule as Record<string, unknown>, prev.id);
    expect(await kit.generateMigration(prev, cur)).toEqual([]);
  }, 30_000);

  it("holds STORAGE EXTERNAL as its only hand-written SQL, as the last statement (no UPDATE, DELETE or INSERT)", () => {
    const text = migrationText();
    const statements = text.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
    const last = statements.at(-1)!;
    // The last statement is the storage line (after its comment) and nothing else.
    expect(last.split("\n").filter((l) => !l.startsWith("--"))).toEqual([STORAGE_LINE]);
    expect(text.trimEnd().endsWith(STORAGE_LINE)).toBe(true);
    // Everything before it is what drizzle-kit writes: no comment, no storage, no data change.
    const generated = statements.slice(0, -1).join("\n");
    expect(generated).not.toMatch(/^\s*--/m);
    expect(generated).not.toMatch(/storage/i);
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text.match(/SET STORAGE/g)).toHaveLength(1);
  });

  it("applies on a database at the files migration, keeps every row and the doc's text; each CHECK refuses a bad row", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-models-"));
    // The folder as it stood with the models migration last (the library one on, SPACES-SPEC L1a, is cut).
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-models-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, modelsIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      cpSync(FOLDER, old, { recursive: true });
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, modelsIndex());
      expect(journal.entries.at(-1)!.tag).toBe("0010_files");
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const db = drizzle(client, { schema });
      await migrate(db, { migrationsFolder: old });
      const checksBefore = new Set((await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows.map((r) => r.conname));
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values
          ('${U1}', 'owner@example.com', 'x', 'Owner'), ('${U2}', 'friend@example.com', 'x', 'Friend');
        insert into rooms (id, name, visibility, created_by, settings) values ('${R1}', 'old room', 'private', '${U1}', '{}');
        insert into agents (id, owner_user_id, name) values ('${A1}', '${U1}', 'Bot');
        insert into room_members (room_id, member_type, member_id, role, permissions) values
          ('${R1}', 'user', '${U1}', 'owner', '{}'), ('${R1}', 'user', '${U2}', 'member', '{}'),
          ('${R1}', 'agent', '${A1}', 'member', '{"post": true, "react": true, "work": true, "scope": "full", "muted": false}');
        insert into docs (id, room_id, kind, title, created_by_type, created_by_id, created_at, updated_by_type, updated_by_id, updated_at, seq, text, state, state_seq)
          values ('${D1}', '${R1}', 'markdown', 'plans', 'user', '${U1}', now(), 'agent', '${A1}', now(), 3, E'# Plans\\r\\nline two\\n', '\\x0102'::bytea, 2);
        insert into doc_updates (doc_id, seq, update, actor_type, actor_id, at) values ('${D1}', 3, '\\x0a0b0c'::bytea, 'agent', '${A1}', now());
        insert into doc_versions (doc_id, seq, text, reason, by_type, by_id, at) values ('${D1}', 2, 'older', 'auto', 'user', '${U1}', now());
        insert into messages (room_id, author_type, author_id, body) values ('${R1}', 'user', '${U2}', 'said before models');
      `);
      const dump = async (tbl: string) => (await client.query(`select * from ${tbl} order by 1, 2`)).rows;
      const before: Record<string, unknown> = {};
      for (const t of UNTOUCHED) before[t] = await dump(t);

      await migrate(db, { migrationsFolder: upTo });

      for (const t of UNTOUCHED) expect(await dump(t), t).toEqual(before[t]);
      const [doc] = (await client.query<{ text: string; seq: number }>(`select text, seq from docs where id = '${D1}'`)).rows;
      expect(doc).toEqual({ text: "# Plans\r\nline two\n", seq: 3 });
      // The new tables exist and are empty: in particular no text-hash row for the markdown doc (no backfill).
      for (const t of NEW_TABLES) expect((await client.query(`select count(*)::int as c from ${t}`)).rows, t).toEqual([{ c: 0 }]);
      expect((await client.query(`select count(*)::int as c from model_text_hashes where doc_id = '${D1}'`)).rows).toEqual([{ c: 0 }]);
      // bytea storage: EXTERNAL on model_blobs.bytes only (docs.state keeps the default, extended).
      expect((await client.query(ATTSTORAGE)).rows).toEqual([{ attstorage: "e" }]);
      expect((await client.query("select attstorage from pg_attribute where attrelid = 'docs'::regclass and attname = 'state'")).rows).toEqual([{ attstorage: "x" }]);

      // docs_kind: widened with 'model', still refusing anything else.
      await expect(client.exec(docRow({ kind: "'pdf'" })), "docs_kind").rejects.toThrow(/"docs_kind"/);
      await client.exec(docRow({ id: `'${DM}'`, kind: "'model'" }));

      // Each new CHECK refuses a bad row, and the list below is every CHECK the migration adds.
      await client.exec(goodModel());
      const added = (await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows
        .map((r) => r.conname).filter((c) => !checksBefore.has(c)).sort();
      expect(added).toEqual(Object.keys(BAD).sort());
      for (const [name, stmts] of Object.entries(BAD)) {
        for (const stmt of stmts) await expect(client.exec(stmt), `${name}: ${stmt}`).rejects.toThrow(new RegExp(`"${name}"`));
      }
      // ... and the rows they must let through.
      for (const stmt of GOOD) {
        await client.exec("begin");
        try {
          await expect(client.exec(stmt), stmt).resolves.toBeDefined();
        } finally {
          await client.exec("rollback");
        }
      }
      // One view per build; a blob needs its file row.
      await expect(client.exec(fileRow({ format: "'glb'" }))).rejects.toThrow(/model_files_one_view/);
      await expect(client.exec(`insert into model_blobs (build_id, format, bytes) values ('${B1}', 'glb', '\\x00')`)).rejects.toThrow(/model_blobs_file_fk/);

      // bytes reads back as a plain Uint8Array through asBytes (the schema's bytea type), and a slice reads by substring.
      const blob = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 7) % 256);
      await db.insert(schemaModule.modelBlobs).values({ buildId: B1, format: "stl", bytes: blob });
      const [read] = await db.select().from(schemaModule.modelBlobs).where(eq(schemaModule.modelBlobs.buildId, B1));
      expect(read.bytes.constructor).toBe(Uint8Array);
      expect(read.bytes).toEqual(blob);
      const raw = (await client.query<{ bytes: unknown }>(`select bytes from model_blobs where build_id = '${B1}'`)).rows[0].bytes;
      expect(asBytes(raw)).toEqual(blob);
      const slice = (await client.query<{ s: unknown }>(`select substring(bytes from 65537 for 16) as s from model_blobs where build_id = '${B1}'`)).rows[0].s;
      expect(asBytes(slice)).toEqual(blob.slice(65_536, 65_552));

      // Removing the file row removes its blob (cascade); removing the doc removes every model row.
      await client.exec(`delete from model_files where build_id = '${B1}' and format = 'stl'`);
      expect((await client.query("select count(*)::int as c from model_blobs")).rows).toEqual([{ c: 0 }]);
      await client.exec(`delete from docs where id = '${DM}'`);
      for (const t of NEW_TABLES) expect((await client.query(`select count(*)::int as c from ${t}`)).rows, t).toEqual([{ c: 0 }]);
      // The markdown doc is still exactly what it was.
      expect(await dump("docs")).toEqual(before.docs);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  }, 120_000);
});

describe.skipIf(!hasPg)("the models migration on PostgreSQL (PG_TEST_URL)", () => {
  it("applies, and model_blobs.bytes has storage EXTERNAL (attstorage 'e')", async () => {
    const pg = await pgTestDb();
    try {
      expect(rowsOf<{ attstorage: string }>(await pg.db.execute(sql.raw(ATTSTORAGE)))).toEqual([{ attstorage: "e" }]);
    } finally {
      await pg.close();
    }
  }, 60_000);
});

// ---------------------------------------------------------------- rows: a whole model, then one bad row each

function docRow(over: Record<string, string>): string {
  const row: Record<string, string> = {
    room_id: `'${R1}'`, kind: "'model'", title: "'bracket'", created_by_type: "'user'", created_by_id: `'${U1}'`, created_at: "now()",
    updated_by_type: "'user'", updated_by_id: `'${U1}'`, updated_at: "now()", ...over,
  };
  return `insert into docs (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")})`;
}
const insert = (table: string, row: Record<string, string>) =>
  `insert into ${table} (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")})`;
const modelDocRow = (over: Record<string, string>) =>
  insert("model_docs", { doc_id: `'${DM}'`, room_id: `'${R1}'`, lang: "'cadquery'", created_at: "now()", ...over });
const buildRow = (over: Record<string, string>) => insert("model_builds", {
  doc_id: `'${DM}'`, room_id: `'${R1}'`, seq: "2", number: "2", by_type: "'agent'", by_id: `'${A1}'`, state: "'ready'",
  source_sha256: `'${SHA}'`, source_version: "1", source_state: "'current'", source_in_doc: "true", created_at: "now()", ...over,
});
const fileRow = (over: Record<string, string>) => insert("model_files", {
  build_id: `'${B1}'`, format: "'stl'", is_view: "true", declared_size: "100", declared_sha256: `'${SHA}'`, state: "'waiting'", ...over,
});
const stepRow = (over: Record<string, string>) => insert("model_steps", {
  doc_id: `'${DM}'`, room_id: `'${R1}'`, seq: "3", by_type: "'agent'", by_id: `'${A1}'`, text: "'added the holes'", created_at: "now()", ...over,
});

/** A model doc's rows: the model, its first text's hash and source, build 1 with its STL file waiting, and no step yet. */
function goodModel(): string {
  return [
    modelDocRow({ seq: "1" }),
    insert("model_text_hashes", { doc_id: `'${DM}'`, seq: "1", sha256: `'${SHA}'`, at: "now()" }),
    insert("model_sources", { doc_id: `'${DM}'`, sha256: `'${SHA}'`, text: "'import cadquery as cq'", chars: "21", created_at: "now()" }),
    buildRow({ id: `'${B1}'`, seq: "1", number: "1", state: "'uploading'" }),
    fileRow({}),
  ].join(";\n");
}

const BAD: Record<string, string[]> = {
  model_docs_lang: [`update model_docs set lang = 'python' where doc_id = '${DM}'`],
  model_docs_claim: [
    `update model_docs set claim_type = 'agent' where doc_id = '${DM}'`,
    `update model_docs set claim_type = 'agent', claim_id = '${A1}' where doc_id = '${DM}'`,
  ],
  model_builds_state: [buildRow({ state: "'building'" })],
  model_builds_source_state: [buildRow({ source_state: "'stale'" })],
  model_builds_source: [
    buildRow({ source_state: "'none'", source_in_doc: "null" }),
    buildRow({ source_sha256: "null" }),
  ],
  model_builds_source_in_doc: [buildRow({ source_in_doc: "null" }), buildRow({ source_state: "'none'", source_sha256: "null", source_in_doc: "false" })],
  model_builds_kept_by: [buildRow({ kept_at: "now()" }), buildRow({ kept_at: "now()", kept_by_type: "'user'" })],
  model_builds_label: [buildRow({ label: "'v1'" })],
  model_builds_removed_how: [buildRow({ state: "'removed'", removed_at: "now()", removed_how: "'whim'" })],
  model_builds_removed_by: [buildRow({ state: "'removed'", removed_at: "now()", removed_how: "'mod'", removed_by_type: "'user'" })],
  model_builds_removed: [
    buildRow({ state: "'removed'" }),
    buildRow({ removed_at: "now()", removed_how: "'maker'" }),
    buildRow({ state: "'removed'", removed_at: "now()" }),
  ],
  model_files_format: [fileRow({ format: "'obj'", is_view: "false" })],
  model_files_declared_size: [fileRow({ format: "'3mf'", is_view: "false", declared_size: "0" })],
  model_files_encoding: [`update model_files set encoding = 'brotli' where build_id = '${B1}'`],
  model_files_state: [`update model_files set state = 'checking' where build_id = '${B1}'`],
  model_files_store: [`update model_files set store = 'local' where build_id = '${B1}'`],
  model_steps_removed_by: [stepRow({ removed_at: "now()" }), stepRow({ removed_by_type: "'user'", removed_by_id: `'${U1}'` })],
};

const GOOD: string[] = [
  ...["cadquery", "build123d", "openscad", "jscad", "other", "assembly"].map((l) => `update model_docs set lang = '${l}' where doc_id = '${DM}'`),
  `update model_docs set claim_type = 'agent', claim_id = '${A1}', claim_until = now(), claim_note = 'until 3:40' where doc_id = '${DM}'`,
  buildRow({}),
  buildRow({ state: "'failed'", error: "'boom'", source_state: "'based_on'", source_in_doc: "false" }),
  buildRow({ source_state: "'none'", source_sha256: "null", source_in_doc: "null", source_version: "null" }),
  buildRow({ kept_at: "now()", kept_by_type: "'user'", kept_by_id: `'${U1}'`, label: "'v1'" }),
  buildRow({ unkept_at: "now()" }),
  buildRow({ state: "'removed'", removed_at: "now()", removed_how: "'maker'", removed_by_type: "'agent'", removed_by_id: `'${A1}'` }),
  buildRow({ state: "'removed'", removed_at: "now()", removed_how: "'doc_purge'" }),
  buildRow({ params: `'{"width": 60}'`, parts: `'[{"id": "bracket", "triangles": 3841}]'`, triangles: "3841", size_mm: `'{"x": 60, "y": 40, "z": 32}'` }),
  ...["3mf", "step"].map((f) => fileRow({ format: `'${f}'`, is_view: "false" })),
  `update model_files set state = 'ready', encoding = 'gzip', size = 90, stored_size = 40, sha256 = '${SHA}', received_at = now() where build_id = '${B1}'`,
  ...["pruned", "removed"].map((s) => `update model_files set state = '${s}', pruned_at = now() where build_id = '${B1}'`),
  `update model_files set encoding = 'identity' where build_id = '${B1}'`,
  stepRow({}),
  stepRow({ source_version: "1", removed_at: "now()", removed_by_type: "'user'", removed_by_id: `'${U1}'` }),
  insert("model_blobs", { build_id: `'${B1}'`, format: "'stl'", bytes: "'\\x0102'::bytea" }),
];
