// What: the forums migration (SPACES-SPEC 4 "Data" and 5.3's link_refs, slice F1, tag `<n>_forums`): it exists once, is
// drizzle-kit's own output for schema.ts (a second generate finds nothing; no hand-written SQL: no UPDATE, DELETE,
// INSERT, function or trigger, and no existing table changed), the schema's lists equal packages/shared's, and on a
// database at the migration before it every existing row survives as it was; the seven new tables are empty; the list
// below is every CHECK it adds and each refuses a bad row while the good ones go in; a thread's post numbers are unique.
// Why: the live store is at the migration before this one and must come through untouched; the CHECKs are the forums'
// last line of defence (titles 1-120, bodies up to 20,000, a hidden post's reason, a line's shape).
// How to tell it works: `npm test -w apps/api -- forums-migration` (a throwaway copy of the migrations folder, PGlite).
// What makes it stale: the migration regenerated under another number at merge (this test finds it by its `_forums`
// suffix, never its number), a migration after it (the copy is cut at `_forums`), F3's agents.forum_access (its own).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { FORUM_LINE_KINDS, FORUM_WHO_STARTS, LINK_TYPES } from "@commons/shared";
import * as schemaModule from "./schema.js";
import { schema } from "./index.js";

const kit = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const forumsIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_forums$/.test(e.tag));
const migrationText = () => readFileSync(join(FOLDER, `${journalOf(FOLDER).entries[forumsIndex()].tag}.sql`), "utf8");

const U1 = "11111111-1111-4111-8111-111111111111";
const R1 = "33333333-3333-4333-8333-333333333331";
const C1 = "c0000000-0000-4000-8000-000000000001";
const C2 = "c0000000-0000-4000-8000-000000000002";
const T1 = "f0000000-0000-4000-8000-000000000001";
const P1 = "e0000000-0000-4000-8000-000000000001";
const NEW_TABLES = ["forum_categories", "forum_threads", "forum_posts", "forum_post_revisions", "forum_follows", "forum_thread_lines", "link_refs"];
const UNTOUCHED = ["users", "rooms", "room_members", "agents", "messages", "reports", "notifications", "audit_log"];

const cat = (id: string, slug: string, extra = "") =>
  `insert into forum_categories (id, slug, name, position, created_at, updated_at${extra ? ", who_starts" : ""}) values ('${id}', '${slug}', 'N', 0, now(), now()${extra ? `, '${extra}'` : ""});`;
const thread = (over: Record<string, string> = {}) => {
  const v = { id: `'${T1}'`, short_id: "'ABCDEFGH'", category_id: `'${C1}'`, title: "'t'", author_type: "'user'", author_id: `'${U1}'`, created_at: "now()", last_post_at: "now()", post_count: "1", ...over };
  return `insert into forum_threads (${Object.keys(v).join(", ")}) values (${Object.values(v).join(", ")});`;
};
const post = (over: Record<string, string> = {}) => {
  const v = { id: `'${P1}'`, thread_id: `'${T1}'`, number: "1", author_type: "'user'", author_id: `'${U1}'`, body: "'b'", created_at: "now()", ...over };
  return `insert into forum_posts (${Object.keys(v).join(", ")}) values (${Object.values(v).join(", ")});`;
};
const line = (over: Record<string, string> = {}) => {
  const v = { thread_id: `'${T1}'`, n: "1", kind: "'locked'", after_number: "1", at: "now()", ...over };
  return `insert into forum_thread_lines (${Object.keys(v).join(", ")}) values (${Object.values(v).join(", ")});`;
};
const ref = (over: Record<string, string> = {}) => {
  const v = { source_type: "'forum_post'", source_id: `'${P1}'`, target_type: "'work'", target_id: "'7KQ2M9AB'", created_at: "now()", ...over };
  return `insert into link_refs (${Object.keys(v).join(", ")}) values (${Object.values(v).join(", ")});`;
};

/** Every CHECK the migration adds, with rows each must refuse (on top of the good rows below). */
const BAD: Record<string, string[]> = {
  forum_categories_slug_form: [cat(C2, "Bad Slug"), cat(C2, "a"), cat(C2, "-ab")],
  forum_categories_name: [`insert into forum_categories (slug, name, position, created_at, updated_at) values ('nn', '', 0, now(), now());`],
  forum_categories_description: [`insert into forum_categories (slug, name, description, position, created_at, updated_at) values ('dd', 'N', '${"x".repeat(201)}', 0, now(), now());`],
  forum_categories_who_starts: [cat(C2, "ws", "admins")],
  forum_categories_position: [`insert into forum_categories (slug, name, position, created_at, updated_at) values ('pp', 'N', -1, now(), now());`],
  forum_threads_short_id_form: [thread({ id: "gen_random_uuid()", short_id: "'abcdefgh'" }), thread({ id: "gen_random_uuid()", short_id: "'ABCDEFGI'" })],
  forum_threads_title: [thread({ id: "gen_random_uuid()", short_id: "'ZZZZZZZ1'", title: "''" }), thread({ id: "gen_random_uuid()", short_id: "'ZZZZZZZ2'", title: `'${"x".repeat(121)}'` })],
  forum_threads_post_count: [thread({ id: "gen_random_uuid()", short_id: "'ZZZZZZZ3'", post_count: "-1" })],
  forum_posts_number_min: [post({ id: "gen_random_uuid()", number: "0" })],
  forum_posts_body: [post({ id: "gen_random_uuid()", number: "5", body: `'${"x".repeat(20_001)}'` })],
  forum_posts_hidden: [post({ id: "gen_random_uuid()", number: "6", hidden_at: "now()" }), post({ id: "gen_random_uuid()", number: "7", hidden_reason: "'spam'" })],
  forum_post_revisions_cause: [`insert into forum_post_revisions (post_id, body, cause, replaced_at) values ('${P1}', 'b', 'hide', now());`],
  forum_thread_lines_n: [line({ n: "0" }), line({ n: "9", after_number: "-1" })],
  forum_thread_lines_kind: [line({ n: "2", kind: "'deleted'" })],
  forum_thread_lines_post: [line({ n: "3", kind: "'hidden'" }), line({ n: "4", post_number: "1" })],
  forum_thread_lines_move: [line({ n: "5", kind: "'moved'" }), line({ n: "6", from_category_id: `'${C1}'`, to_category_id: `'${C1}'` })],
  link_refs_source_type: [ref({ source_type: "'message'" })],
  link_refs_source_version: [ref({ source_version: "2" }), ref({ source_type: "'work_version'" })],
  link_refs_target_type: [ref({ target_type: "'category'" })],
  link_refs_target_id: [ref({ target_id: "''" })],
};
const GOOD = [
  cat(C2, "good-slug", "mods"),
  thread({ id: "gen_random_uuid()", short_id: "'ZZZZZZZZ'", title: `'${"x".repeat(120)}'` }),
  post({ id: "gen_random_uuid()", number: "2", body: `'${"x".repeat(20_000)}'`, hidden_at: "now()", hidden_reason: "'spam'", hidden_by: `'${U1}'` }),
  line({ n: "2", kind: "'hidden'", post_number: "1" }),
  line({ n: "3", kind: "'moved'", from_category_id: `'${C1}'`, to_category_id: `'${C1}'` }),
  ref({ target_type: "'post'", target_id: "'ABCDEFGH'", target_version: "3" }),
  ref({ source_type: "'work_version'", source_version: "1" }),
  `insert into forum_follows (thread_id, member_type, member_id, following, at) values ('${T1}', 'user', '${U1}', false, now());`,
];

describe("the forums migration (SPACES-SPEC F1)", () => {
  it("exists once (found by its `_forums` suffix), and isn't the first", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_forums$/.test(e.tag))).toHaveLength(1);
    expect(forumsIndex()).toBeGreaterThan(0);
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
  });

  it("the schema's lists are packages/shared's (drizzle-kit reads schema.ts alone, so they are copies)", () => {
    expect([...schemaModule.FORUM_WHO_STARTS_LIST]).toEqual([...FORUM_WHO_STARTS]);
    expect([...schemaModule.FORUM_LINE_KIND_LIST]).toEqual([...FORUM_LINE_KINDS]);
    expect([...schemaModule.LINK_TARGET_LIST]).toEqual([...LINK_TYPES]);
    expect([...schemaModule.LINK_SOURCE_LIST]).toEqual(["work_version", "forum_post"]);
  });

  it("applies on a database at the migration before it: every row kept, the new tables empty, each CHECK refuses its bad rows", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-forums-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-forums-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, forumsIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, forumsIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const db = drizzle(client, { schema });
      await migrate(db, { migrationsFolder: old });
      const checksBefore = new Set((await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows.map((r) => r.conname));
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'owner@example.com', 'x', 'Owner');
        insert into rooms (id, name, visibility, created_by, settings) values ('${R1}', 'old room', 'private', '${U1}', '{}');
        insert into room_members (room_id, member_type, member_id, role, permissions) values ('${R1}', 'user', '${U1}', 'owner', '{}');
        insert into messages (room_id, author_type, author_id, body) values ('${R1}', 'user', '${U1}', 'said before the forums');
        insert into reports (user_id, body, page) values ('${U1}', 'the button', '/r/x');
        insert into notifications (user_id, kind, payload) values ('${U1}', 'mention', '{}');
        insert into audit_log (actor_type, actor_id, action) values ('user', '${U1}', 'room.create');
      `);
      const dump = async (tbl: string) => (await client.query(`select * from ${tbl} order by 1, 2`)).rows;
      const before: Record<string, unknown> = {};
      for (const tbl of UNTOUCHED) before[tbl] = await dump(tbl);

      await migrate(db, { migrationsFolder: upTo });

      for (const tbl of UNTOUCHED) expect(await dump(tbl), tbl).toEqual(before[tbl]);
      for (const tbl of NEW_TABLES) expect((await client.query(`select count(*)::int as c from ${tbl}`)).rows, tbl).toEqual([{ c: 0 }]);
      await client.exec(cat(C1, "general") + thread() + post());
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
      // A thread's numbers are unique; a category's address is unique.
      await expect(client.exec(post({ id: "gen_random_uuid()" }))).rejects.toThrow(/forum_posts_number/);
      await expect(client.exec(cat(C2, "general"))).rejects.toThrow(/forum_categories_slug/);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  }, 60_000);
});
