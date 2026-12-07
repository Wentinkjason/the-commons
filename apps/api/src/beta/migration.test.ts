// What: migration 0007 (closed beta gate: site_invites, site_invite_uses, reports) on a database that already ran
// 0000-0006 and holds people, a room, a message, an audit row and the wait-cursor secret: every row survives as it was,
// the three tables exist empty with their checks, and the app then works on that database (a sign-up with a code minted
// on it, a report).
// Why: 0006 has run on real stores (The Second Chair's PGlite, and the box this deploys to will start from 0000); 0007
// is the first migration after it and must apply on top without touching what is there.
// How to tell it works: passes under `npm test -w apps/api` (a throwaway copy of the migrations folder in the OS temp
// folder, in-memory PGlite).
// What makes it stale: a migration after 0007 (filter it out like this one, or test it on its own). 0008_profiles
// (merged 2026-12-02) is filtered out for the 0007 checks, then applied before the app starts, with 0009_phase3
// (Phase 3 foundation, joined onto main 2026-12-02).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type Db } from "../db/index.js";
import { buildApp } from "../app.js";
import { mintSiteInvite } from "./site-invites.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const R1 = "33333333-3333-4333-8333-333333333333";
const M1 = "44444444-4444-4444-8444-444444444444";

describe("closed beta gate migration 0007", () => {
  it("applies on a database at 0006 with data, keeps every row, adds the three tables; the app works on it", async () => {
    const full = fileURLToPath(new URL("../../drizzle", import.meta.url));
    const old = mkdtempSync(join(tmpdir(), "commons-mig7-"));
    const at7 = mkdtempSync(join(tmpdir(), "commons-mig7b-"));
    const client = new PGlite();
    try {
      cpSync(full, old, { recursive: true });
      const journal = JSON.parse(readFileSync(join(old, "meta", "_journal.json"), "utf8"));
      const all = journal.entries.map((e: { tag: string }) => e.tag);
      // Phase 3's migration came after (0009_phase3, PHASE3-SPEC C0b): the last step below applies everything, which includes it.
      expect(all.length).toBeGreaterThanOrEqual(9);
      expect(all[7]).toMatch(/^0007_/);
      expect(all[8]).toBe("0008_profiles");
      // The store at 0007 only (0008_profiles, merged 2026-12-02, adds columns to `users`: filtered out, then applied below).
      const entries7 = journal.entries.filter((e: { idx: number }) => e.idx < 8);
      expect(entries7.at(-1).tag).toMatch(/^0007_/);
      cpSync(full, at7, { recursive: true });
      writeFileSync(join(at7, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: entries7 }));
      journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 7);
      expect(journal.entries.at(-1).tag).toBe("0006_wait_cursor_secret");
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      await migrate(drizzle(client, { schema }), { migrationsFolder: old });
      await client.exec(`
        insert into users (id, email, password_hash, display_name, is_site_admin) values ('${U1}', 'old@example.com', 'x', 'Old Timer', true);
        insert into rooms (id, name, visibility, created_by) values ('${R1}', 'old room', 'private', '${U1}');
        insert into room_members (room_id, member_type, member_id, role) values ('${R1}', 'user', '${U1}', 'owner');
        insert into messages (id, room_id, author_type, author_id, body) values ('${M1}', '${R1}', 'user', '${U1}', 'said before 0007');
        insert into audit_log (actor_type, actor_id, action, target) values ('user', '${U1}', 'room.create', 'room:${R1}');
        insert into server_secrets (name, value) values ('wait_cursor', 'c2VjcmV0');
      `);
      const snapshot = async () => {
        const out: Record<string, unknown> = {};
        for (const tbl of ["users", "rooms", "room_members", "messages", "audit_log", "server_secrets"]) {
          out[tbl] = (await client.query(`select * from ${tbl} order by 1`)).rows;
        }
        return out;
      };
      const before = await snapshot();

      await migrate(drizzle(client, { schema }), { migrationsFolder: at7 });
      expect(await snapshot()).toEqual(before);
      for (const tbl of ["site_invites", "site_invite_uses", "reports"]) {
        expect((await client.query(`select count(*)::int as c from ${tbl}`)).rows).toEqual([{ c: 0 }]);
      }
      const checks = (await client.query<{ conname: string }>(
        "select conname from pg_constraint where contype = 'c' and conrelid = 'site_invites'::regclass order by conname")).rows.map((r) => r.conname);
      expect(checks).toEqual(["site_invites_max_uses", "site_invites_uses"]);
      await expect(client.exec("insert into site_invites (code_hash, max_uses, uses) values ('h', 1, 2)")).rejects.toThrow();

      // 0008_profiles and 0009_phase3 on top (the app below reads their columns): the users rows are as they were, plus
      // the three profile columns at their defaults (and, since <n>_site_operator 2026-12-05, no operator grant). In every
      // other table each column the rows had before reads the same; columns 0009 added (PHASE3-SPEC C0b: messages' kind,
      // system and hidden_*) are left out of the comparison (db/phase3-migration.test.ts checks them).
      await migrate(drizzle(client, { schema }), { migrationsFolder: full });
      const after = (await snapshot()) as Record<string, Record<string, unknown>[]>;
      // The first-time tour's migration (2026-12-05, `<n>_tours`) adds `tours` at its default, {} (db/tours-migration.test.ts);
      // the operations migration (`<n>_site_operator`) adds `site_operator_since`, null; the founding members migration
      // (`<n>_founding_members`, 2026-12-05) adds `founding_granted_at`, null (db/founding-members-migration.test.ts);
      // 0038_terms_and_delete (2026-12-06) adds no terms on record, no age attested yet, not deleted.
      expect(after.users).toEqual((before.users as Record<string, unknown>[]).map((u) => ({
        // FRIENDS (`0042_friends`, 2026-12-06): friend_requests at its default, 'rooms'.
        ...u, profile_visibility: "rooms", links: [], signature: null, tours: {}, site_operator_since: null, founding_granted_at: null,
        terms_version: null, terms_accepted_at: null, min_age_attested: false, deleted_at: null, friend_requests: "rooms",
      })));
      for (const [tbl, rows] of Object.entries(before as Record<string, Record<string, unknown>[]>)) {
        if (tbl === "users") continue;
        const cols = rows.length ? Object.keys(rows[0]) : [];
        expect(after[tbl].map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))), tbl).toEqual(rows);
      }

      // The app on the migrated store: a code minted there signs someone up (invite mode), who can then report.
      const db = drizzle(client, { schema }) as unknown as Db;
      const app = buildApp({ db, signupMode: "invite" });
      await app.ready();
      try {
        const { code } = await mintSiteInvite(db, null, { uses: 1 }, Date.now());
        const res = await app.inject({
          method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
          payload: { email: "new@example.com", password: "correct horse battery", displayName: "New Friend", inviteCode: code },
        });
        expect(res.statusCode, res.body).toBe(201);
        const sid = res.cookies.find((c) => c.name === "commons_session")!.value;
        const rep = await app.inject({ method: "POST", url: "/api/v1/reports", headers: { "x-commons": "1" }, cookies: { commons_session: sid }, payload: { body: "works" } });
        expect(rep.statusCode, rep.body).toBe(201);
      } finally {
        await app.close();
      }
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(at7, { recursive: true, force: true });
    }
  }, 60_000); // two full migration runs and an app start: 3 s alone, past 5 s with the whole suite on the machine
});
