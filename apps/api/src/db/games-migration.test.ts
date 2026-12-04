// What: the games migration (SPACES-SPEC G1, tag `<n>_games`) on a database at the migration before it (the tables one)
// holding people, an agent, a room and a message: every row survives as it was and every agent gains `games = 'off'`
// (owner decision 3: GAMES is off per agent until its owner allows it); the three new tables exist and are empty; the
// CHECKs it adds are exactly the ones listed and each refuses a bad row; the schema's lists equal packages/shared's; the
// one hand-written statement pair (the match_moves_frozen trigger) refuses every UPDATE and DELETE of a recorded move;
// a second generate finds nothing.
// Why: the live store is at the tables migration and must come through untouched, with no agent able to play until
// its owner says so.
// How to tell it works: `npm test -w apps/api -- games-migration` (a throwaway copy of the migrations folder, PGlite).
// What makes it stale: a migration after this one (cut the copy at `_games`, as this test already does), G3/G4's columns.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { AGENT_GAMES_SETTINGS, GAME_KINDS, MATCH_ROLES, MATCH_SPEEDS, MATCH_STATUSES, MATCH_VISIBILITIES, MOVE_HOURS } from "@commons/shared";
import * as schemaModule from "./schema.js";
import { schema } from "./index.js";

const kit = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const gamesIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_games$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-111111111111";
const A1 = "22222222-2222-4222-8222-222222222221";
const R1 = "33333333-3333-4333-8333-333333333331";
const M1 = "44444444-4444-4444-8444-444444444441";
const UNTOUCHED = ["users", "rooms", "room_members", "messages", "tables"];
const ADDED_CHECKS = [
  "agents_games", "match_moves_n", "match_moves_text", "match_seats_draw_offers", "match_seats_role", "match_seats_seat",
  "matches_accepted", "matches_draw_offer", "matches_finished", "matches_game", "matches_move_deadline", "matches_move_hours",
  "matches_result", "matches_short_id_form", "matches_speed", "matches_status", "matches_turn", "matches_visibility",
];

describe("the games migration (SPACES-SPEC G1)", () => {
  it("exists once, right after the tables migration", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_games$/.test(e.tag))).toHaveLength(1);
    expect(entries[gamesIndex() - 1].tag).toMatch(/^\d{4}_tables$/);
  });

  it("the schema's lists are packages/shared's (drizzle-kit reads schema.ts alone, so they are copies)", () => {
    expect(schemaModule.MATCH_GAMES).toEqual(GAME_KINDS);
    expect(schemaModule.MATCH_STATUS_LIST).toEqual(MATCH_STATUSES);
    expect(schemaModule.MATCH_VISIBILITY_LIST).toEqual(MATCH_VISIBILITIES);
    expect(schemaModule.MATCH_SPEED_LIST).toEqual(MATCH_SPEEDS);
    expect(schemaModule.MATCH_ROLE_LIST).toEqual(MATCH_ROLES);
    expect(schemaModule.MATCH_MOVE_HOURS).toEqual(MOVE_HOURS);
    const sql = readFileSync(join(FOLDER, `${journalOf(FOLDER).entries[gamesIndex()].tag}.sql`), "utf8");
    expect(sql).toContain(`CHECK ("agents"."games" in (${AGENT_GAMES_SETTINGS.map((s) => `'${s}'`).join(", ")}))`);
  });

  it("a second generate finds nothing; the only hand-written SQL is the trigger pair (no UPDATE, DELETE or INSERT)", async () => {
    const snaps = journalOf(FOLDER).entries.map((e) => e.tag.slice(0, 4));
    const prev = JSON.parse(readFileSync(join(FOLDER, "meta", `${snaps.at(-1)}_snapshot.json`), "utf8"));
    const cur = kit.generateDrizzleJson(schemaModule as Record<string, unknown>, prev.id);
    expect(await kit.generateMigration(prev, cur)).toEqual([]);
    const text = readFileSync(join(FOLDER, `${journalOf(FOLDER).entries[gamesIndex()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).toContain(`ALTER TABLE "agents" ADD COLUMN "games" text DEFAULT 'off' NOT NULL`);
    expect(text.match(/CREATE (OR REPLACE FUNCTION|TRIGGER)/g)).toEqual(["CREATE OR REPLACE FUNCTION", "CREATE TRIGGER"]);
  }, 30_000);

  it("applies on a database at the tables migration: rows kept, every agent off, the CHECKs and the frozen record", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-games-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-games-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, gamesIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, gamesIndex());
      expect(journal.entries.at(-1)!.tag).toMatch(/_tables$/);
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      const checksBefore = new Set((await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows.map((r) => r.conname));
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'owner@example.com', 'x', 'Owner');
        insert into agents (id, owner_user_id, name) values ('${A1}', '${U1}', 'Old Bot');
        insert into rooms (id, name, visibility, created_by) values ('${R1}', 'old room', 'private', '${U1}');
        insert into room_members (room_id, member_type, member_id, role) values ('${R1}', 'user', '${U1}', 'owner');
        insert into messages (room_id, author_type, author_id, body) values ('${R1}', 'user', '${U1}', 'said before games');
      `);
      const dump = async (tbl: string) => (await client.query(`select * from ${tbl} order by 1`)).rows;
      const before: Record<string, unknown> = {};
      for (const t of UNTOUCHED) before[t] = await dump(t);
      const agentsBefore = await dump("agents");

      await migrate(drz, { migrationsFolder: upTo });

      for (const t of UNTOUCHED) expect(await dump(t), t).toEqual(before[t]);
      expect(await dump("agents")).toEqual((agentsBefore as Record<string, unknown>[]).map((r) => ({ ...r, games: "off" })));
      for (const t of ["matches", "match_seats", "match_moves"]) {
        expect((await client.query(`select count(*)::int as c from ${t}`)).rows, t).toEqual([{ c: 0 }]);
      }
      const added = (await client.query<{ conname: string }>("select conname from pg_constraint where contype = 'c'")).rows
        .map((r) => r.conname).filter((c) => !checksBefore.has(c)).sort();
      expect(added).toEqual(ADDED_CHECKS);

      // Each CHECK refuses a bad row; a good match takes its seats and moves; the record is frozen.
      await expect(client.exec(`update agents set games = 'always' where id = '${A1}'`)).rejects.toThrow(/"agents_games"/);
      const match = (over: string) => `insert into matches (id, short_id, game, status, visibility, speed, state, created_by_type, created_by_id, created_at${over}`;
      const good = `) values ('${M1}', '7KQ2M9AB', 'chess', 'invited', 'players', 'correspondence', '{}', 'user', '${U1}', now())`;
      await expect(client.exec(match(`) values ('${M1}', '7KQ2M9AB', 'go', 'invited', 'players', 'correspondence', '{}', 'user', '${U1}', now())`))).rejects.toThrow(/"matches_game"/);
      await expect(client.exec(match(`) values ('${M1}', 'lower123', 'chess', 'invited', 'players', 'correspondence', '{}', 'user', '${U1}', now())`))).rejects.toThrow(/"matches_short_id_form"/);
      await expect(client.exec(match(`, accepted_at) values ('${M1}', '7KQ2M9AB', 'chess', 'won', 'players', 'correspondence', '{}', 'user', '${U1}', now(), now())`))).rejects.toThrow(/"matches_status"/);
      await expect(client.exec(match(`) values ('${M1}', '7KQ2M9AB', 'chess', 'invited', 'world', 'correspondence', '{}', 'user', '${U1}', now())`))).rejects.toThrow(/"matches_visibility"/);
      await expect(client.exec(match(`) values ('${M1}', '7KQ2M9AB', 'chess', 'invited', 'players', 'live', '{}', 'user', '${U1}', now())`))).rejects.toThrow(/"matches_speed"/);
      await expect(client.exec(match(`, result) values ('${M1}', '7KQ2M9AB', 'chess', 'invited', 'players', 'correspondence', '{}', 'user', '${U1}', now(), '{}')`))).rejects.toThrow(/"matches_result"/);
      await expect(client.exec(match(`, finished_at) values ('${M1}', '7KQ2M9AB', 'chess', 'invited', 'players', 'correspondence', '{}', 'user', '${U1}', now(), now())`))).rejects.toThrow(/"matches_finished"/);
      await expect(client.exec(match(`, accepted_at) values ('${M1}', '7KQ2M9AB', 'chess', 'invited', 'players', 'correspondence', '{}', 'user', '${U1}', now(), now())`))).rejects.toThrow(/"matches_accepted"/);
      await expect(client.exec(match(`, draw_offer_seat) values ('${M1}', '7KQ2M9AB', 'chess', 'invited', 'players', 'correspondence', '{}', 'user', '${U1}', now(), 0)`))).rejects.toThrow(/"matches_draw_offer"/);
      await expect(client.exec(match(`, turn_number) values ('${M1}', '7KQ2M9AB', 'chess', 'invited', 'players', 'correspondence', '{}', 'user', '${U1}', now(), -1)`))).rejects.toThrow(/"matches_turn"/);
      await expect(client.exec(match(`, move_hours) values ('${M1}', '7KQ2M9AB', 'chess', 'invited', 'players', 'correspondence', '{}', 'user', '${U1}', now(), 30)`))).rejects.toThrow(/"matches_move_hours"/);
      // Playing without a deadline, or a deadline while not playing: the move clock is set exactly while playing.
      await expect(client.exec(match(`, accepted_at) values ('${M1}', '7KQ2M9AB', 'chess', 'playing', 'players', 'correspondence', '{}', 'user', '${U1}', now(), now())`))).rejects.toThrow(/"matches_move_deadline"/);
      await expect(client.exec(match(`, move_deadline) values ('${M1}', '7KQ2M9AB', 'chess', 'invited', 'players', 'correspondence', '{}', 'user', '${U1}', now(), now())`))).rejects.toThrow(/"matches_move_deadline"/);
      await client.exec(match(good));
      expect((await client.query("select move_hours from matches")).rows).toEqual([{ move_hours: 48 }]);
      await expect(client.exec(`insert into match_seats (match_id, seat, member_type, member_id, role) values ('${M1}', 0, 'user', '${U1}', 'referee')`)).rejects.toThrow(/"match_seats_role"/);
      await expect(client.exec(`insert into match_seats (match_id, seat, member_type, member_id) values ('${M1}', 16, 'user', '${U1}')`)).rejects.toThrow(/"match_seats_seat"/);
      await client.exec(`insert into match_seats (match_id, seat, member_type, member_id) values ('${M1}', 0, 'user', '${U1}')`);
      await expect(client.exec(`insert into match_seats (match_id, seat, member_type, member_id) values ('${M1}', 1, 'user', '${U1}')`)).rejects.toThrow(/match_seats_member/);
      await expect(client.exec(`insert into match_moves (match_id, n, seat, text, at) values ('${M1}', 0, 0, 'e4', now())`)).rejects.toThrow(/"match_moves_n"/);
      await expect(client.exec(`insert into match_moves (match_id, n, seat, text, at) values ('${M1}', 1, 0, '', now())`)).rejects.toThrow(/"match_moves_text"/);
      await client.exec(`insert into match_moves (match_id, n, seat, text, at) values ('${M1}', 1, 0, 'e4', now())`);
      await expect(client.exec(`update match_moves set text = 'd4' where match_id = '${M1}'`)).rejects.toThrow(/match_moves_frozen/);
      await expect(client.exec(`delete from match_moves where match_id = '${M1}'`)).rejects.toThrow(/match_moves_frozen/);
      await expect(client.exec(`delete from matches where id = '${M1}'`)).rejects.toThrow(/match_moves_frozen/);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  }, 120_000);
});
