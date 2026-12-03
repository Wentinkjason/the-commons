// What: Phase 3's one migration (PHASE3-SPEC C0b, tag `<next free number>_phase3`) on a database at the migration
// before it holding people, rooms (a DM among them), messages, agents (one held to post:false, one with junk
// permissions, one held out of the room, one parked in a deleted room), invites, notifications, site invites and
// reports: every row survives as it was; the agent `work` backfill copies each agent's `post` into
// room_agent_state.work and into its member row's permissions (parked rows too) and touches nothing else (S4's `dm`
// setting included); every position column is COLLATE "C" and orders fractional keys as JavaScript `<` does; each new
// CHECK refuses a bad value; and a second generate finds nothing. On PG_TEST_URL the same migrations apply on
// PostgreSQL 16 and its "C" collation orders the keys the same way.
// Why: the live store (and the box this deploys to) is at the migration before this one; the backfill is the only
// hand-written SQL and decides whether an agent a mod held to no-post wakes up able to write.
// How to tell it works: `npm test -w apps/api` (a throwaway copy of the migrations folder, in-memory PGlite). The
// PostgreSQL block is SKIPPED without PG_TEST_URL: skipped is not passed.
// Files (UPLOADS-SPEC F1a, 2026-12-03): 0010_files now follows Phase 3's, so the migration is applied from a copy of the
// folder cut after Phase 3's own entry (the CHECK list below is Phase 3's alone; db/files-migration.test.ts has the files').
// What makes it stale: a migration after Phase 3's (find the one before by tag, as here); the migration being
// regenerated at merge under another number (the tag stays `_phase3`: PHASE3-SPEC C0b "Regenerating at merge").
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { sql } from "drizzle-orm";
import * as schemaModule from "./schema.js";
import { schema, type Db } from "./index.js";
import { agentPerms, assertCan } from "../core/access.js";
import { hasPg, pgTestDb, rowsOf } from "../testing/pg.js";

// drizzle-kit's ESM build can't load under Node 24 ("Dynamic require of fs"); its CommonJS build can.
const kit = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const phase3Index = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_phase3$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "11111111-1111-4111-8111-111111111112";
const R1 = "33333333-3333-4333-8333-333333333331";
const RDM = "33333333-3333-4333-8333-333333333332";
const RGONE = "33333333-3333-4333-8333-333333333333";
const M1 = "44444444-4444-4444-8444-444444444441";
const A_POST = "55555555-5555-4555-8555-555555555551";
const A_NOPOST = "55555555-5555-4555-8555-555555555552";
const A_JUNK = "55555555-5555-4555-8555-555555555553";
const A_HELD = "55555555-5555-4555-8555-555555555554";
const A_PARKED = "55555555-5555-4555-8555-555555555555";

const FULL = { post: true, react: true, scope: "full", muted: false };
const NOPOST = { post: false, react: true, scope: "since_join", muted: false };

/** The tables the backfill must not change at all, and the columns of the ones it may (compared without new columns). */
const UNTOUCHED = ["users", "rooms", "messages", "message_mentions", "invites", "notifications", "audit_log", "site_invites",
  "site_invite_uses", "reports", "agents", "server_secrets", "name_keys"];

describe("Phase 3's migration", () => {
  it("exists once, as one generate tagged _phase3 (0010_files follows it)", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_phase3$/.test(e.tag))).toHaveLength(1);
    expect(entries[phase3Index() + 1]?.tag).toBe("0010_files");
    // After every migration main had (0007_closed_beta on b459f84; a regenerate at merge may put another between).
    expect(entries.findIndex((e) => e.tag === "0007_closed_beta")).toBeGreaterThanOrEqual(0);
    expect(entries.findIndex((e) => e.tag === "0007_closed_beta")).toBeLessThan(phase3Index());
  });

  it("a second generate finds nothing (the schema equals the newest snapshot)", async () => {
    const snaps = journalOf(FOLDER).entries.map((e) => e.tag.slice(0, 4));
    const prev = JSON.parse(readFileSync(join(FOLDER, "meta", `${snaps.at(-1)}_snapshot.json`), "utf8"));
    const cur = kit.generateDrizzleJson(schemaModule as Record<string, unknown>, prev.id);
    expect(await kit.generateMigration(prev, cur)).toEqual([]);
  }, 30_000);

  it("holds the agent work backfill as its only hand-written SQL, at the end", () => {
    const tag = journalOf(FOLDER).entries[phase3Index()].tag;
    const text = readFileSync(join(FOLDER, `${tag}.sql`), "utf8");
    const at = text.indexOf("-- Phase 3 (C0b): the agent `work` backfill");
    expect(at).toBeGreaterThan(0);
    expect(text.slice(at)).toMatch(/update "room_agent_state" set "work" = "post"/i);
    expect(text.slice(0, at)).not.toMatch(/^\s*update /im);
  });

  it("applies on a database at the migration before it, keeps every row, backfills work from post, nothing else", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-p3-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-p3-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      // The folder as it stood with Phase 3's migration last (later ones, 0010_files on, are cut).
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, phase3Index() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      const p3 = phase3Index();
      journal.entries = journal.entries.slice(0, p3);
      // Joined onto main 2026-12-02: the migration before Phase 3's is main's 0008_profiles (Phase 3's became 0009).
      expect(journal.entries.at(-1)!.tag).toBe("0008_profiles");
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      await migrate(drizzle(client, { schema }), { migrationsFolder: old });
      const checksBefore = new Set((await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows.map((r) => r.conname));
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values
          ('${U1}', 'owner@example.com', 'x', 'Owner'), ('${U2}', 'friend@example.com', 'x', 'Friend');
        insert into rooms (id, name, visibility, created_by, settings) values
          ('${R1}', 'old room', 'private', '${U1}', '{"agents": {"policy": "members", "max": 7}}'),
          ('${RDM}', 'dm', 'private', '${U1}', '{"dm": true}'),
          ('${RGONE}', 'deleted room', 'private', '${U1}', '{}');
        update rooms set deleted_at = now(), deleted_by = '${U1}' where id = '${RGONE}';
        insert into agents (id, owner_user_id, name) values
          ('${A_POST}', '${U1}', 'Poster'), ('${A_NOPOST}', '${U1}', 'Held'), ('${A_JUNK}', '${U2}', 'Junk'),
          ('${A_HELD}', '${U2}', 'Out'), ('${A_PARKED}', '${U1}', 'Parked');
        insert into room_members (room_id, member_type, member_id, role, permissions) values
          ('${R1}', 'user', '${U1}', 'owner', '{}'), ('${R1}', 'user', '${U2}', 'member', '{}'),
          ('${R1}', 'agent', '${A_POST}', 'member', '${JSON.stringify(FULL)}'),
          ('${R1}', 'agent', '${A_NOPOST}', 'guest', '${JSON.stringify(NOPOST)}'),
          ('${R1}', 'agent', '${A_JUNK}', 'member', '"post"'),
          ('${RDM}', 'user', '${U1}', 'member', '{}'), ('${RDM}', 'user', '${U2}', 'member', '{}');
        insert into parked_room_members (room_id, member_type, member_id, role, permissions, joined_at) values
          ('${RGONE}', 'user', '${U1}', 'owner', '{}', now()),
          ('${RGONE}', 'agent', '${A_PARKED}', 'member', '${JSON.stringify(FULL)}', now());
        insert into room_agent_state (room_id, agent_id, owner_user_id, post, react, scope, muted, blocked, set_by) values
          ('${R1}', '${A_POST}', '${U1}', true, true, 'full', false, false, null),
          ('${R1}', '${A_NOPOST}', '${U1}', false, true, 'since_join', false, false, 'user:${U2}'),
          ('${R1}', '${A_HELD}', '${U2}', true, false, 'mentions', true, false, 'user:${U1}');
        insert into messages (id, room_id, author_type, author_id, body) values ('${M1}', '${R1}', 'agent', '${A_POST}', 'said before Phase 3');
        insert into message_mentions (message_id, member_type, member_id) values ('${M1}', 'user', '${U2}');
        insert into invites (code, room_id, created_by, max_uses, uses) values ('oldcode', '${R1}', '${U1}', 5, 1);
        update users set profile_visibility = 'everyone', links = '[{"label":"site","url":"https://example.com/"}]',
          signature = 'Friend' || chr(10) || 'second line' where id = '${U2}';
        update agents set signature = 'beep' where id = '${A_POST}';
        insert into notifications (user_id, kind, payload) values ('${U2}', 'mention', '{"roomId": "${R1}", "messageId": "${M1}"}');
        insert into audit_log (actor_type, actor_id, action, target) values ('user', '${U1}', 'room.create', 'room:${R1}');
        insert into site_invites (code_hash, max_uses, uses, note) values ('h1', 3, 1, 'for a friend');
        insert into site_invite_uses (invite_id, user_id) select id, '${U2}' from site_invites;
        insert into reports (user_id, body, page) values ('${U2}', 'the button', '/r/x');
        insert into server_secrets (name, value) values ('wait_cursor', 'c2VjcmV0');
      `);
      const dump = async (tbl: string, order = "1") => (await client.query(`select * from ${tbl} order by ${order}`)).rows;
      const before: Record<string, unknown> = {};
      for (const t of UNTOUCHED) before[t] = await dump(t);
      const membersBefore = await dump("room_members", "1, 2, 3");
      const parkedBefore = await dump("parked_room_members", "1, 2, 3");
      const stateBefore = await dump("room_agent_state", "1, 2");

      await migrate(drizzle(client, { schema }), { migrationsFolder: upTo });

      // Every old column of every old table reads as it did (new columns are dropped from the comparison).
      const pick = (rows: unknown[], cols: string[]) => (rows as Record<string, unknown>[]).map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
      for (const t of UNTOUCHED) {
        const was = before[t] as Record<string, unknown>[];
        const cols = was.length ? Object.keys(was[0]) : [];
        expect(pick(await dump(t), cols), t).toEqual(was);
      }
      // main's 0008_profiles columns kept their values (users and agents are compared whole above; this says it plainly).
      expect((await client.query(`select profile_visibility, links, signature from users where id = '${U2}'`)).rows)
        .toEqual([{ profile_visibility: "everyone", links: [{ label: "site", url: "https://example.com/" }], signature: "Friend\nsecond line" }]);
      expect((await client.query(`select signature from agents where id = '${A_POST}'`)).rows).toEqual([{ signature: "beep" }]);
      // New columns on old rows: messages are chat, never hidden; invites not revoked.
      expect((await client.query("select kind, system, hidden_at, hidden_by_type, hidden_by_id from messages")).rows)
        .toEqual([{ kind: "chat", system: null, hidden_at: null, hidden_by_type: null, hidden_by_id: null }]);
      expect((await client.query("select revoked_at, revoked_by from invites")).rows).toEqual([{ revoked_at: null, revoked_by: null }]);
      expect(((await client.query<{ settings: unknown }>(`select settings from rooms where id = '${RDM}'`)).rows[0]).settings).toEqual({ dm: true });

      // room_agent_state: work = post, role_cap NULL, everything else as it was.
      const state = (await dump("room_agent_state", "1, 2")) as Record<string, unknown>[];
      expect(state.map((s) => [s.agent_id, s.work, s.role_cap])).toEqual([
        [A_POST, true, null], [A_NOPOST, false, null], [A_HELD, true, null],
      ]);
      expect(pick(state, Object.keys((stateBefore as Record<string, unknown>[])[0]))).toEqual(stateBefore);

      // Member rows: an agent's permissions gain work = its post; people's and junk permissions are untouched.
      const members = (await dump("room_members", "1, 2, 3")) as Record<string, unknown>[];
      const expectWork = (rows: Record<string, unknown>[], was: Record<string, unknown>[]) => rows.map((r, i) => {
        const old = was[i].permissions as Record<string, unknown> | string;
        if (r.member_type !== "agent" || typeof old !== "object" || old === null) return { ...was[i] };
        return { ...was[i], permissions: { ...old, work: old.post === true } };
      });
      expect(members).toEqual(expectWork(membersBefore as Record<string, unknown>[], membersBefore as Record<string, unknown>[]));
      const byId = new Map(members.map((m) => [m.member_id, m]));
      expect((byId.get(A_POST)!.permissions as { work: boolean }).work).toBe(true);
      expect((byId.get(A_NOPOST)!.permissions as { work: boolean }).work).toBe(false);
      expect(byId.get(A_JUNK)!.permissions).toBe("post");
      const parked = (await dump("parked_room_members", "1, 2, 3")) as Record<string, unknown>[];
      expect(parked).toEqual(expectWork(parkedBefore as Record<string, unknown>[], parkedBefore as Record<string, unknown>[]));

      // The verbs read it: the post:false agent can't work; the others can (a guest never works).
      const db = drizzle(client, { schema }) as unknown as Db;
      const now = new Date();
      const asMember = (id: string, role: "member" | "guest") =>
        ({ roomId: R1, memberType: "agent" as const, memberId: id, role, permissions: byId.get(id)!.permissions as Record<string, unknown> });
      expect(agentPerms(asMember(A_POST, "member")).work).toBe(true);
      await expect(assertCan(db, asMember(A_POST, "member"), "work", now)).resolves.toBeUndefined();
      await expect(assertCan(db, asMember(A_NOPOST, "member"), "work", now)).rejects.toMatchObject({ status: 403 });
      await expect(assertCan(db, asMember(A_JUNK, "member"), "work", now)).rejects.toMatchObject({ status: 403 });

      // Phase 3's tables exist and are empty.
      for (const t of ["room_member_state", "room_sanctions", "boards", "board_columns", "cards", "card_assignees", "card_comments",
        "card_events", "unit_revisions", "unit_mentions", "message_refs", "docs", "doc_updates", "doc_versions", "upvotes", "points_ledger"]) {
        expect((await client.query(`select count(*)::int as c from ${t}`)).rows, t).toEqual([{ c: 0 }]);
      }

      // Every position column is COLLATE "C".
      const positions = (await client.query<{ t: string; c: string; coll: string | null }>(`
        select table_name as t, column_name as c, collation_name as coll from information_schema.columns
        where table_schema = 'public' and column_name in ('position', 'index_key') order by 1, 2`)).rows;
      expect(positions).toEqual([{ t: "board_columns", c: "position", coll: "C" }, { t: "cards", c: "position", coll: "C" }]);
      await expectKeysOrderAsJs(db, U1, R1);

      // Each new CHECK refuses a bad value (and the list below is every new CHECK there is).
      const checksAfter = (await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows.map((r) => r.conname);
      const added = checksAfter.filter((c) => !checksBefore.has(c)).sort();
      expect(added).toEqual(Object.keys(BAD).sort());
      await seedForChecks(client);
      for (const [name, stmt] of Object.entries(BAD)) {
        await expect(client.exec(stmt), name).rejects.toThrow(new RegExp(`"${name}"`));
      }
      for (const [name, stmt] of MORE_BAD) {
        await expect(client.exec(stmt), `${name}: ${stmt}`).rejects.toThrow(new RegExp(`"${name}"`));
      }
      // ... and the rows they must still let through (each in a transaction rolled back).
      for (const stmt of STILL_GOOD) {
        await client.exec("begin");
        try {
          await expect(client.exec(stmt), stmt).resolves.toBeDefined();
        } finally {
          await client.exec("rollback");
        }
      }
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  }, 120_000); // two full migration runs: a few seconds alone, far more with the whole suite on the machine
});

// ---------------------------------------------------------------- the CHECKs, one bad row each

const B = "66666666-6666-4666-8666-666666666661";
const COL = "66666666-6666-4666-8666-666666666662";
const CARD = "66666666-6666-4666-8666-666666666663";
const DOC = "66666666-6666-4666-8666-666666666664";

async function seedForChecks(client: PGlite) {
  await client.exec(`
    insert into boards (id, room_id, name, created_by_type, created_by_id, created_at) values ('${B}', '${R1}', 'b', 'user', '${U1}', now());
    insert into board_columns (id, board_id, name, position, created_at) values ('${COL}', '${B}', 'c', 'a0', now());
    insert into cards (id, board_id, room_id, column_id, number, title, position, rev, created_by_type, created_by_id, created_at, updated_at)
      values ('${CARD}', '${B}', '${R1}', '${COL}', 1, 't', 'a0', 1, 'user', '${U1}', now(), now());
    insert into docs (id, room_id, kind, title, created_by_type, created_by_id, created_at, updated_by_type, updated_by_id, updated_at)
      values ('${DOC}', '${R1}', 'markdown', 'd', 'user', '${U1}', now(), 'user', '${U1}', now());
  `);
}

const sanction = (over: Record<string, string>) => {
  const row: Record<string, string> = {
    room_id: `'${R1}'`, room_name: "'r'", target_type: "'user'", target_id: `'${U2}'`, kind: "'mute'", reason: "'spam spam'",
    by_user_id: `'${U1}'`, by_role: "'owner'", created_at: "now()", ...over,
  };
  return `insert into room_sanctions (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")})`;
};
const ledger = (over: Record<string, string>) => {
  const row: Record<string, string> = {
    recipient_type: "'user'", recipient_id: `'${U2}'`, recipient_owner_id: `'${U2}'`, giver_user_id: `'${U1}'`, kind: "'award'",
    reason: "'upvote'", rule: "'full'", amount: "100", target_type: "'message'", target_id: `'${M1}'`, at: "now()", ...over,
  };
  return `insert into points_ledger (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")})`;
};
const by = `'user', '${U1}', now()`;

const BAD: Record<string, string> = {
  messages_kind: `insert into messages (room_id, author_type, author_id, body, kind) values ('${R1}', 'user', '${U1}', 'x', 'bulletin')`,
  messages_system: `insert into messages (room_id, author_type, author_id, body, kind) values ('${R1}', 'user', '${U1}', 'x', 'system')`,
  messages_hidden_by: `insert into messages (room_id, author_type, author_id, body, hidden_at, hidden_by_type) values ('${R1}', 'user', '${U1}', 'x', now(), 'user')`,
  room_agent_state_role_cap: `update room_agent_state set role_cap = 'mod' where agent_id = '${A_POST}'`,
  room_member_state_role_cap: `insert into room_member_state (room_id, user_id, role_cap, updated_at) values ('${R1}', '${U2}', 'member', now())`,
  room_sanctions_kind: sanction({ kind: "'kick'" }),
  room_sanctions_reason: sanction({ reason: "'  x  '" }),
  room_sanctions_by_role: sanction({ by_role: "'member'" }),
  room_sanctions_ended_how: sanction({ ended_at: "now()", ended_how: "'forgiven'" }),
  room_sanctions_expiry: sanction({ kind: "'suspend'" }),
  room_sanctions_ended: sanction({ ended_at: "now()" }),
  unit_revisions_target_type: `insert into unit_revisions (target_type, target_id, room_id, field, old_text, cause, by_type, by_id, at) values ('doc', '${CARD}', '${R1}', 'title', 'x', 'edit', ${by})`,
  unit_revisions_field: `insert into unit_revisions (target_type, target_id, room_id, field, old_text, cause, by_type, by_id, at) values ('card', '${CARD}', '${R1}', 'colour', 'x', 'edit', ${by})`,
  unit_revisions_cause: `insert into unit_revisions (target_type, target_id, room_id, field, old_text, cause, by_type, by_id, at) values ('card', '${CARD}', '${R1}', 'title', 'x', 'whim', ${by})`,
  unit_mentions_unit_type: `insert into unit_mentions (unit_type, unit_id, room_id, member_type, member_id, via, source_id, by_type, by_id, at) values ('board', '${B}', '${R1}', 'agent', '${A_POST}', 'share', '${B}', ${by})`,
  unit_mentions_via: `insert into unit_mentions (unit_type, unit_id, room_id, member_type, member_id, via, source_id, by_type, by_id, at) values ('card', '${CARD}', '${R1}', 'agent', '${A_POST}', 'name', '${CARD}', ${by})`,
  message_refs_ref_type: `insert into message_refs (message_id, ref_type, ref_id) values ('${M1}', 'board', '${B}')`,
  docs_kind: `insert into docs (room_id, kind, title, created_by_type, created_by_id, created_at, updated_by_type, updated_by_id, updated_at) values ('${R1}', 'pdf', 'd', ${by}, ${by})`,
  docs_deleted_by: `update docs set deleted_at = now(), deleted_by_type = 'user' where id = '${DOC}'`,
  doc_versions_reason: `insert into doc_versions (doc_id, seq, text, reason, by_type, by_id, at) values ('${DOC}', 1, 'x', 'whim', ${by})`,
  upvotes_target_type: `insert into upvotes (target_type, target_id, room_id, voter_type, voter_id, created_at) values ('card', '${CARD}', '${R1}', 'user', '${U2}', now())`,
  points_ledger_kind: ledger({ kind: "'bonus'", reverses: "null" }),
  points_ledger_reverses: ledger({ kind: "'undo'", amount: "-100" }),
  points_ledger_award_amount: ledger({ amount: "-1" }),
};

/**
 * C0b repair (checker finding 4): values three CHECKs let through that the data model doesn't intend. A reason of only
 * newlines or tabs (btrim strips spaces only), a stored system line whose `system` is JSON null or a string (`IS NOT
 * NULL` is true for a jsonb null), and a doc with deleted_at but no deleter or a deleter but no deleted_at.
 */
const MORE_BAD: [string, string][] = [
  ["room_sanctions_reason", sanction({ reason: "repeat(chr(10), 4)" })],
  ["room_sanctions_reason", sanction({ reason: "repeat(chr(9), 3)" })],
  ["room_sanctions_reason", sanction({ reason: "' ' || chr(10) || ' x ' || chr(13) || chr(10)" })],
  ["room_sanctions_reason", sanction({ reason: "chr(12288) || chr(160) || 'x' || chr(8233) || chr(65279)" })], // JS .trim() strips these too
  ["messages_system", `insert into messages (room_id, author_type, author_id, body, kind, system) values ('${R1}', 'user', '${U1}', 'x', 'system', 'null'::jsonb)`],
  ["messages_system", `insert into messages (room_id, author_type, author_id, body, kind, system) values ('${R1}', 'user', '${U1}', 'x', 'system', '"joined"'::jsonb)`],
  ["messages_system", `insert into messages (room_id, author_type, author_id, body, kind, system) values ('${R1}', 'user', '${U1}', 'x', 'chat', 'null'::jsonb)`],
  ["docs_deleted_by", `update docs set deleted_at = now() where id = '${DOC}'`],
  ["docs_deleted_by", `update docs set deleted_by_type = 'user', deleted_by_id = '${U1}' where id = '${DOC}'`],
];
const STILL_GOOD: string[] = [
  sanction({ reason: "'line one' || chr(10) || 'line two'" }),
  sanction({ reason: "chr(10) || ' okay ' || chr(9)" }),
  `insert into messages (room_id, author_type, author_id, body, kind, system) values ('${R1}', 'user', '${U1}', 'x', 'system', '{"kind":"joined"}'::jsonb)`,
  `update docs set deleted_at = now(), deleted_by_type = 'user', deleted_by_id = '${U1}' where id = '${DOC}'`,
];

/** Fractional keys of the shapes fractional-indexing makes (digits, upper case, lower case) ordered by the database. */
async function expectKeysOrderAsJs(db: Db, userId: string, roomId: string) {
  const keys = ["a0", "a0V", "a0l", "a1", "Zz", "b00", "a0G", "a0~", "A", "a", "zz", "a0Vx", "Zzz"];
  const [board] = await db.insert(schemaModule.boards).values({ roomId, name: "keys", createdByType: "user", createdById: userId, createdAt: new Date() }).returning();
  for (const position of keys) {
    await db.insert(schemaModule.boardColumns).values({ boardId: board.id, name: position, position, createdAt: new Date() });
  }
  const got = rowsOf<{ position: string }>(await db.execute(sql`select position from board_columns where board_id = ${board.id} order by position`)).map((r) => r.position);
  const js = [...keys].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  expect(got).toEqual(js);
  expect([...keys].sort((x, y) => x.localeCompare(y))).not.toEqual(js); // the reason for COLLATE "C"
  await db.execute(sql`delete from boards where id = ${board.id}`);
}

describe.skipIf(!hasPg)("Phase 3's migration on PostgreSQL (PG_TEST_URL)", () => {
  it("applies on PostgreSQL 16 and COLLATE \"C\" orders fractional keys as JavaScript < does", async () => {
    const pg = await pgTestDb();
    try {
      const [u] = await pg.db.insert(schemaModule.users).values({ email: "pg-keys@example.com", passwordHash: "x", displayName: "Keys" }).returning();
      const [r] = await pg.db.insert(schemaModule.rooms).values({ name: "keys", createdBy: u.id }).returning();
      await expectKeysOrderAsJs(pg.db, u.id, r.id);
      const coll = rowsOf<{ coll: string }>(await pg.db.execute(sql`select collation_name as coll from information_schema.columns
        where table_schema = 'public' and table_name = 'cards' and column_name = 'position'`));
      expect(coll).toEqual([{ coll: "C" }]);
    } finally {
      await pg.close();
    }
  }, 60_000);
});
