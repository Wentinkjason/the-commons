// What: migration `<n>_owners_agents_trusted` (Beta card #49, 2026-12-17: "An owner's own agents start trusted in rooms
// the owner makes"). A data-only migration (drizzle-kit generate --custom; its snapshot is the one before it): agents
// already sitting in a room whose OWNER is their own owner are made trusted, once, as rooms/agents.ts now does at the add.
// Why: the card's case was an agent already in its owner's room (403 on create_board until MAKE TRUSTED); a rule only for
// new adds would leave every such agent where it was. It must never re-grant a trust the room took away in this stay,
// never trust someone else's agent, a deleted agent, or anything in a deleted room.
// How to tell it works: `npm test -w apps/api -- owners-agents-trusted-migration` (a throwaway copy of the migrations
// folder, PGlite, rows written at the migration before it, then this one applied).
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
const index = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_owners_agents_trusted$/.test(e.tag));
const cut = (to: string, upTo: number) => {
  cpSync(FOLDER, to, { recursive: true });
  const j = journalOf(to);
  j.entries = j.entries.slice(0, upTo);
  writeFileSync(join(to, "meta", "_journal.json"), JSON.stringify(j));
};

const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = id(1), OTHER = id(2);
const ROOM = id(10), THEIRS = id(11), GONE = id(12);
const MINE = id(20), REVOKED = id(21), FORMER = id(22), DEAD = id(23), VISITOR = id(24), IN_GONE = id(25);

describe("the owners' agents trusted migration (Beta card #49)", () => {
  it("exists once, after trusted_agents; one UPDATE of room_members, no DDL", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_owners_agents_trusted$/.test(e.tag))).toHaveLength(1);
    expect(entries.findIndex((e) => /^\d{4}_trusted_agents$/.test(e.tag))).toBeLessThan(index());
    const text = readFileSync(join(FOLDER, `${entries[index()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(create|alter|drop|delete|insert) /im);
    expect(text.match(/^UPDATE "room_members"/gm)).toHaveLength(1);
  });

  it("trusts the room owner's own agents already here; leaves a revoked one, another's, a deleted one and a deleted room's alone", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-owners-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-owners-to-"));
    const client = new PGlite();
    try {
      cut(old, index());
      cut(upTo, index() + 1);
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${OWNER}', 'o@example.com', 'x', 'Owen');
        insert into users (id, email, password_hash, display_name) values ('${OTHER}', 'p@example.com', 'x', 'Pat');
        insert into agents (id, owner_user_id, name) values ('${MINE}', '${OWNER}', 'Mine');
        insert into agents (id, owner_user_id, name) values ('${REVOKED}', '${OWNER}', 'Revoked');
        insert into agents (id, owner_user_id, name) values ('${FORMER}', '${OWNER}', 'Revoked last stay');
        insert into agents (id, owner_user_id, name, status) values ('${DEAD}', '${OWNER}', 'Dead', 'deleted');
        insert into agents (id, owner_user_id, name) values ('${VISITOR}', '${OTHER}', 'Visitor');
        insert into agents (id, owner_user_id, name) values ('${IN_GONE}', '${OWNER}', 'In a gone room');
        insert into rooms (id, name, created_by) values ('${ROOM}', 'shop', '${OWNER}');
        insert into rooms (id, name, created_by) values ('${THEIRS}', 'theirs', '${OTHER}');
        insert into rooms (id, name, created_by, deleted_at, deleted_by) values ('${GONE}', 'gone', '${OWNER}', now(), '${OWNER}');
        insert into room_members (room_id, member_type, member_id, role) values
          ('${ROOM}', 'user', '${OWNER}', 'owner'), ('${ROOM}', 'user', '${OTHER}', 'member'),
          ('${THEIRS}', 'user', '${OTHER}', 'owner'), ('${THEIRS}', 'user', '${OWNER}', 'member'),
          ('${GONE}', 'user', '${OWNER}', 'owner');
        insert into room_members (room_id, member_type, member_id, role, joined_at) values
          ('${ROOM}', 'agent', '${MINE}', 'member', now()), ('${ROOM}', 'agent', '${REVOKED}', 'member', now() - interval '2 days'),
          ('${ROOM}', 'agent', '${FORMER}', 'member', now() - interval '1 day'), ('${ROOM}', 'agent', '${DEAD}', 'member', now()),
          ('${ROOM}', 'agent', '${VISITOR}', 'member', now()), ('${THEIRS}', 'agent', '${MINE}', 'member', now()),
          ('${GONE}', 'agent', '${IN_GONE}', 'member', now());
        insert into audit_log (actor_type, actor_id, action, room_id, target, at) values
          ('user', '${OWNER}', 'room.agent.untrust', '${ROOM}', 'agent:${REVOKED}', now() - interval '1 day'),
          ('user', '${OWNER}', 'room.agent.untrust', '${ROOM}', 'agent:${FORMER}', now() - interval '3 days');
      `);
      await migrate(drz, { migrationsFolder: upTo });
      const rows = (await client.query<{ room_id: string; member_id: string; trusted: boolean }>(
        `select room_id, member_id, trusted from room_members where member_type = 'agent'`)).rows;
      const trusted = (room: string, agent: string) => rows.find((r) => r.room_id === room && r.member_id === agent)?.trusted;
      expect(trusted(ROOM, MINE), "the owner's own agent in the owner's room").toBe(true);
      expect(trusted(ROOM, FORMER), "revoked in an earlier stay only").toBe(true);
      expect(trusted(ROOM, REVOKED), "revoked in this stay").toBe(false);
      expect(trusted(ROOM, DEAD), "a deleted agent").toBe(false);
      expect(trusted(ROOM, VISITOR), "another member's agent").toBe(false);
      expect(trusted(THEIRS, MINE), "the owner's agent in a room someone else owns").toBe(false);
      expect(trusted(GONE, IN_GONE), "a deleted room").toBe(false);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  });
});
