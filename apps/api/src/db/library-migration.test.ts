// What: the library migration (SPACES-SPEC 3.8, slice L1a, tag `<n>_library`) on a database at the migration before it
// (the models one) holding people, rooms, an agent, a doc, a message and a report: every row survives as it was, the
// reports row gains the five new columns as NULL; the three new tables exist and are empty; the list below is every
// CHECK the migration adds and each refuses a bad row (and lets the good ones through); the hand-written part is the
// frozen-version function and its trigger, last, and nothing else (no UPDATE, DELETE or INSERT); the trigger refuses an
// UPDATE of each frozen column of a published version, lets the withdrawal columns change, lets an account deletion's
// erasure through once and nothing after it; the full-text index exists (GIN over the three texts, partial on live
// versions); a purged room leaves a room-stage work's stage with no room; a second generate finds nothing.
// Why: rule 1 ("a version, once published, never changes") is held by the database as well as the code, and the live
// store is at the models migration and must come through untouched.
// How to tell it works: `npm test -w apps/api -- library-migration` (a throwaway copy of the migrations folder, PGlite).
// What makes it stale: a migration after this one (cut the copy at `_library`, as the models and files tests do), the
// migration regenerated under another number at merge (the tag's `_library` part is what this test finds), L2's notes
// and reviews tables (their own migration).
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
const libraryIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_library$/.test(e.tag));
const migrationText = () => readFileSync(join(FOLDER, `${journalOf(FOLDER).entries[libraryIndex()].tag}.sql`), "utf8");

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "11111111-1111-4111-8111-111111111112";
const R1 = "33333333-3333-4333-8333-333333333331";
const A1 = "55555555-5555-4555-8555-555555555551";
const D1 = "77777777-7777-4777-8777-777777777771";
const W1 = "99999999-9999-4999-8999-999999999991";
const SHA = "a".repeat(64);

const UNTOUCHED = ["users", "rooms", "room_members", "agents", "docs", "messages"];
const NEW_TABLES = ["works", "work_versions", "work_publish_requests"];

describe("the library migration (SPACES-SPEC L1a)", () => {
  it("exists once, right after the models migration", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_library$/.test(e.tag))).toHaveLength(1);
    expect(entries[libraryIndex() - 1].tag).toMatch(/^\d{4}_models$/);
  });

  it("a second generate finds nothing (the schema equals the newest snapshot)", async () => {
    const snaps = journalOf(FOLDER).entries.map((e) => e.tag.slice(0, 4));
    const prev = JSON.parse(readFileSync(join(FOLDER, "meta", `${snaps.at(-1)}_snapshot.json`), "utf8"));
    const cur = kit.generateDrizzleJson(schemaModule as Record<string, unknown>, prev.id);
    expect(await kit.generateMigration(prev, cur)).toEqual([]);
  }, 30_000);

  it("holds the frozen-version function and its trigger as its only hand-written SQL, last (no UPDATE, DELETE or INSERT)", () => {
    const text = migrationText();
    const statements = text.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
    const [fn, trigger] = statements.slice(-2);
    expect(fn.split("\n").filter((l) => !l.startsWith("--"))[0]).toBe('CREATE OR REPLACE FUNCTION "work_versions_frozen"() RETURNS trigger LANGUAGE plpgsql AS $$');
    expect(trigger).toBe('CREATE TRIGGER "work_versions_frozen" BEFORE UPDATE ON "work_versions" FOR EACH ROW EXECUTE FUNCTION "work_versions_frozen"();');
    const generated = statements.slice(0, -2).join("\n");
    expect(generated).not.toMatch(/^\s*--/m);
    expect(generated).not.toMatch(/trigger|function/i);
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
  });

  it("applies on a database at the models migration, keeps every row; each CHECK refuses a bad row; the trigger holds", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-library-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-library-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      // The folder as it stood with the library migration last (later ones, TT1's tables migration on, are cut).
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, libraryIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, libraryIndex());
      expect(journal.entries.at(-1)!.tag).toMatch(/_models$/);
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
          ('${R1}', 'user', '${U1}', 'owner', '{}'), ('${R1}', 'user', '${U2}', 'member', '{}');
        insert into docs (id, room_id, kind, title, created_by_type, created_by_id, created_at, updated_by_type, updated_by_id, updated_at, seq, text)
          values ('${D1}', '${R1}', 'markdown', 'paper draft', 'user', '${U1}', now(), 'user', '${U1}', now(), 1, 'the text');
        insert into messages (room_id, author_type, author_id, body) values ('${R1}', 'user', '${U2}', 'said before the library');
        insert into reports (user_id, body, page) values ('${U2}', 'the button', '/r/x');
      `);
      const dump = async (tbl: string) => (await client.query(`select * from ${tbl} order by 1, 2`)).rows;
      const before: Record<string, unknown> = {};
      for (const t of UNTOUCHED) before[t] = await dump(t);
      const reportsBefore = await dump("reports");

      await migrate(db, { migrationsFolder: upTo });

      for (const t of UNTOUCHED) expect(await dump(t), t).toEqual(before[t]);
      expect(await dump("reports")).toEqual((reportsBefore as Record<string, unknown>[]).map((r) => ({
        ...r, work_id: null, work_version: null, note_id: null, review_id: null, forum_post_id: null,
      })));
      for (const t of NEW_TABLES) expect((await client.query(`select count(*)::int as c from ${t}`)).rows, t).toEqual([{ c: 0 }]);

      // Each new CHECK refuses a bad row, and the list below is every CHECK the migration adds.
      await client.exec(goodWork());
      const added = (await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows
        .map((r) => r.conname).filter((c) => !checksBefore.has(c)).sort();
      expect(added).toEqual(Object.keys(BAD).sort());
      for (const [name, stmts] of Object.entries(BAD)) {
        for (const stmt of stmts) await expect(client.exec(stmt), `${name}: ${stmt}`).rejects.toThrow(new RegExp(`"${name}"`));
      }
      for (const stmt of GOOD) {
        await client.exec("begin");
        try {
          await expect(client.exec(stmt), stmt).resolves.toBeDefined();
        } finally {
          await client.exec("rollback");
        }
      }
      // Short ids are unique; one waiting request per work.
      await expect(client.exec(workRow({ id: "gen_random_uuid()" }))).rejects.toThrow(/works_short_id/);
      await client.exec(requestRow({}));
      await expect(client.exec(requestRow({}))).rejects.toThrow(/work_publish_requests_one_waiting/);

      // The trigger: every frozen column refuses an UPDATE; the withdrawal columns may change.
      const frozen = ["title = 'x'", "abstract = 'x'", "body = 'x'", "author_name = 'x'", "kind = 'essay'", "licence = 'cc0-1.0'",
        "change_note = 'x'", "published_at = now() - interval '1 day'", "published_by_type = 'agent'", `published_by_id = '${A1}'`,
        `approved_by = '${U2}'`, `content_sha256 = '${"b".repeat(64)}'`, "n = 9"];
      for (const set of frozen) {
        await expect(client.exec(`update work_versions set ${set} where work_id = '${W1}' and n = 1`), set).rejects.toThrow(/work_versions_frozen/);
      }
      await client.exec(`update work_versions set withdrawn_at = now(), withdrawn_reason = 'a mistake' where work_id = '${W1}' and n = 1`);
      await client.exec(`update work_versions set withdrawn_at = null, withdrawn_reason = null where work_id = '${W1}' and n = 1`);
      // An erasure must blank all four at once, with erased_at: half an erasure is refused.
      await expect(client.exec(`update work_versions set body = '', erased_at = now() where work_id = '${W1}' and n = 1`)).rejects.toThrow(/work_versions_frozen/);
      await expect(client.exec(`update work_versions set title = '', abstract = '', body = '', author_name = '' where work_id = '${W1}' and n = 1`)).rejects.toThrow(/work_versions_frozen/);
      await client.exec(`update work_versions set title = '', abstract = '', body = '', author_name = '', withdrawn_reason = null, erased_at = now() where work_id = '${W1}' and n = 1`);
      expect((await client.query(`select title, abstract, body, author_name from work_versions where work_id = '${W1}'`)).rows)
        .toEqual([{ title: "", abstract: "", body: "", author_name: "" }]);
      // Once erased, it stays erased, and nothing frozen changes.
      await expect(client.exec(`update work_versions set erased_at = null where work_id = '${W1}' and n = 1`)).rejects.toThrow(/work_versions_frozen/);
      await expect(client.exec(`update work_versions set body = 'back' where work_id = '${W1}' and n = 1`)).rejects.toThrow(/work_versions_frozen/);

      // The full-text index: GIN, over the three texts, live versions only.
      const [idx] = (await client.query<{ indexdef: string }>("select indexdef from pg_indexes where indexname = 'work_versions_search'")).rows;
      expect(idx.indexdef).toMatch(/USING gin \(to_tsvector\('english'::regconfig/);
      expect(idx.indexdef).toMatch(/WHERE \(\(erased_at IS NULL\) AND \(withdrawn_at IS NULL\)\)/);

      // A purged room leaves a room-stage work with its stage and no room (ON DELETE SET NULL, works_room relaxed).
      await client.exec(`update works set stage = 'room', room_id = '${R1}', shared_at = now() where id = '${W1}'`);
      await client.exec(`delete from rooms where id = '${R1}'`);
      expect((await client.query(`select stage, room_id from works where id = '${W1}'`)).rows).toEqual([{ stage: "room", room_id: null }]);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  }, 120_000);
});

// ---------------------------------------------------------------- rows

const insert = (table: string, row: Record<string, string>) =>
  `insert into ${table} (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")})`;
const workRow = (over: Record<string, string>) => insert("works", {
  id: `'${W1}'`, short_id: "'7KQ2M9AB'", author_type: "'user'", author_id: `'${U1}'`, owner_user_id: `'${U1}'`, kind: "'paper'",
  stage: "'public'", latest_version: "1", draft_title: "'The CAIRN memory spec'", created_at: "now()", updated_at: "now()", ...over,
});
const otherWork = (over: Record<string, string>) => workRow({ id: "gen_random_uuid()", short_id: "'ABCDEFGH'", ...over });
const versionRow = (over: Record<string, string>) => insert("work_versions", {
  work_id: `'${W1}'`, n: "1", title: "'The CAIRN memory spec'", abstract: "''", body: "'Memory is a pyramid.'", author_name: "'Owner'",
  kind: "'paper'", licence: "'cc-by-4.0'", published_at: "now()", published_by_type: "'user'", published_by_id: `'${U1}'`,
  content_sha256: `'${SHA}'`, ...over,
});
const requestRow = (over: Record<string, string>) => insert("work_publish_requests", {
  work_id: `'${W1}'`, agent_id: `'${A1}'`, owner_user_id: `'${U1}'`, draft_rev: "1", requested_at: "now()", ...over,
});
const goodWork = () => [workRow({}), versionRow({})].join(";\n");

const BAD: Record<string, string[]> = {
  works_short_id_form: [otherWork({ short_id: "'abcdefgh'" }), otherWork({ short_id: "'ABCDEFGU'" }), otherWork({ short_id: "'ABCDEFG'" })],
  works_kind: [otherWork({ kind: "'novel'" })],
  works_stage: [otherWork({ stage: "'secret'" })],
  works_licence: [otherWork({ licence: "'mit'" })],
  works_tags: [otherWork({ tags: "'{a,b,c,d,e,f,g}'" })],
  works_room: [
    otherWork({ room_id: `'${R1}'` }),
    otherWork({ stage: "'room'" }),
  ],
  works_stage_versions: [otherWork({ stage: "'draft'" }), otherWork({ stage: "'public'", latest_version: "0" }), otherWork({ stage: "'draft'", latest_version: "-1" })],
  works_draft_rev: [otherWork({ draft_rev: "0" })],
  works_removed: [otherWork({ removed_at: "now()" }), otherWork({ removed_category: "'spam'" }), otherWork({ removed_at: "now()", removed_category: "'boring'" })],
  works_withdrawn: [otherWork({ withdrawn_reason: "'oops'" })],
  work_versions_n: [versionRow({ n: "0" })],
  work_versions_kind: [versionRow({ n: "2", kind: "'novel'" })],
  work_versions_licence: [versionRow({ n: "2", licence: "'mit'" })],
  work_versions_withdrawn: [versionRow({ n: "2", withdrawn_reason: "'oops'" })],
  work_publish_requests_decision: [
    requestRow({ decision: "'approved'" }),
    requestRow({ decided_at: "now()" }),
    requestRow({ decided_at: "now()", decision: "'maybe'" }),
  ],
};

const GOOD: string[] = [
  otherWork({ stage: "'draft'", latest_version: "0" }),
  otherWork({ stage: "'room'", room_id: `'${R1}'`, shared_at: "now()" }),
  otherWork({ stage: "'room'", shared_at: "now()" }), // its room was purged
  otherWork({ tags: "'{memory,agents,cad,a1,b2,c3}'" }),
  ...["essay", "concept", "theory", "other"].map((k) => otherWork({ kind: `'${k}'` })),
  ...["all-rights-reserved", "cc-by-sa-4.0", "cc-by-nc-4.0", "cc0-1.0"].map((l) => otherWork({ licence: `'${l}'` })),
  ...["copyright_claim", "harassment", "spam", "illegal_content", "other"].map((c) => otherWork({ removed_at: "now()", removed_category: `'${c}'`, removed_by: `'${U2}'` })),
  otherWork({ withdrawn_at: "now()", withdrawn_reason: "'superseded'" }),
  otherWork({ deleted_at: "now()" }),
  versionRow({ n: "2", change_note: "'fixed a typo'", approved_by: `'${U1}'`, published_by_type: "'agent'", published_by_id: `'${A1}'` }),
  versionRow({ n: "2", withdrawn_at: "now()", withdrawn_reason: "'wrong'" }),
  requestRow({ decided_at: "now()", decision: "'declined'", decided_by: `'${U1}'` }),
  requestRow({ decided_at: "now()", decision: "'stale'" }),
];
