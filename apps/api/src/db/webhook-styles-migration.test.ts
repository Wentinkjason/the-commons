// What: migration `<n>_webhook_styles` (K1, 2026-12-05; WAKE-WHERE-IT-LIVES 5.1 and 5.3; WEBHOOK-SPEC 11): on
// agent_webhooks the address's `style` (standard default), `header_name`, `header_value_sealed`, `header_hint`, `gap_sec`
// (300 default, 120..3600) and `last_wake_at`; on agent_webhook_notices `session_url`; the `token` pause reason and the
// `uncertain` notice state added to their CHECKs. drizzle-kit's own output: no row written, no other table touched.
// Why: every address already set must come through as a standard one, ringing exactly as before (its 10 s gap, no
// header), and the CHECKs are the last line under the style rules (a routine without its sealed token can't be stored).
// How to tell it works: `npm test -w apps/api -- webhook-styles-migration` (a throwaway copy of the migrations, PGlite).
// What makes it stale: nothing a later migration does (the test finds this one by its name, not its number).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { WEBHOOK_NOTICE_STATES, WEBHOOK_PAUSE_REASONS, WEBHOOK_STYLES } from "@commons/shared";
import { schema } from "./index.js";
import * as schemaModule from "./schema.js";

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journalOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const stylesIndex = () => journalOf(FOLDER).entries.findIndex((e) => /^\d{4}_webhook_styles$/.test(e.tag));

const U1 = "11111111-1111-4111-8111-1111111111c1";
const A1 = "22222222-2222-4222-8222-2222222222c2";
const A2 = "33333333-3333-4333-8333-3333333333c3";

describe("the webhook styles migration (K1, 2026-12-05)", () => {
  it("exists once, after agent_webhooks and room_notify; generated SQL only: columns and CHECKs on the two webhook tables", () => {
    const entries = journalOf(FOLDER).entries;
    expect(entries.filter((e) => /_webhook_styles$/.test(e.tag))).toHaveLength(1);
    expect(stylesIndex()).toBeGreaterThan(0);
    expect(entries.findIndex((e) => /^\d{4}_agent_webhooks$/.test(e.tag))).toBeLessThan(stylesIndex());
    expect(entries.findIndex((e) => /^\d{4}_room_notify$/.test(e.tag))).toBeLessThan(stylesIndex());
    const text = readFileSync(join(FOLDER, `${entries[stylesIndex()].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    const statements = text.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
    for (const s of statements) expect(s, s).toMatch(/^ALTER TABLE "agent_webhook(s|_notices)" /);
    // The lists in the schema mirror shared's (drizzle-kit reads schema.ts alone, so it can't import them).
    expect(schemaModule.WEBHOOK_STYLE_LIST).toEqual(WEBHOOK_STYLES);
    expect(schemaModule.WEBHOOK_PAUSE_REASON_LIST).toEqual(WEBHOOK_PAUSE_REASONS);
    expect(schemaModule.WEBHOOK_NOTICE_STATE_LIST).toEqual(WEBHOOK_NOTICE_STATES);
  });

  it("applies on a database at the migration before it: an address kept as it was, reading standard with a 300 s gap; each CHECK refuses its bad row", async () => {
    const old = mkdtempSync(join(tmpdir(), "commons-mig-styles-"));
    const upTo = mkdtempSync(join(tmpdir(), "commons-mig-styles-to-"));
    const client = new PGlite();
    try {
      cpSync(FOLDER, old, { recursive: true });
      cpSync(FOLDER, upTo, { recursive: true });
      const toJournal = journalOf(upTo);
      toJournal.entries = toJournal.entries.slice(0, stylesIndex() + 1);
      writeFileSync(join(upTo, "meta", "_journal.json"), JSON.stringify(toJournal));
      const journal = journalOf(old);
      journal.entries = journal.entries.slice(0, stylesIndex());
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));
      const drz = drizzle(client, { schema });
      await migrate(drz, { migrationsFolder: old });
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U1}', 'k1@example.com', 'x', 'Kay');
        insert into agents (id, owner_user_id, name) values ('${A1}', '${U1}', 'Juno K1');
        insert into agents (id, owner_user_id, name) values ('${A2}', '${U1}', 'Grok K1');
        insert into agent_webhooks (agent_id, url, host, secret_sealed, secret_created_at, paused_at, pause_reason)
          values ('${A1}', 'https://hooks.example.com/x', 'hooks.example.com', 'v1.x', now(), now(), 'gone');
        insert into agent_webhook_notices (event_id, agent_id, kinds, first_at, state, next_at)
          values ('evt_k1_old', '${A1}', '{mention}', now(), 'delivered', now());
      `);
      const hooks = (await client.query(`select * from agent_webhooks`)).rows as Record<string, unknown>[];
      const notices = (await client.query(`select * from agent_webhook_notices`)).rows as Record<string, unknown>[];

      await migrate(drz, { migrationsFolder: upTo });

      expect((await client.query(`select * from agent_webhooks`)).rows).toEqual(hooks.map((r) => ({
        ...r, style: "standard", header_name: null, header_value_sealed: null, header_hint: null, gap_sec: 300, last_wake_at: null,
      })));
      expect((await client.query(`select * from agent_webhook_notices`)).rows).toEqual(notices.map((r) => ({ ...r, session_url: null })));

      const refused = async (sql: string, what: string) => {
        let failed = false;
        try { await client.exec(sql); } catch { failed = true; }
        expect(failed, what).toBe(true);
      };
      const base = `insert into agent_webhooks (agent_id, url, host, secret_sealed, secret_created_at`;
      await refused(`${base}, style) values ('${A2}', 'https://h.example.com/', 'h.example.com', 'v1.x', now(), 'carrier_pigeon')`, "an unknown style");
      await refused(`${base}, style) values ('${A2}', 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire', 'api.anthropic.com', 'v1.x', now(), 'claude_routine')`, "a routine with no token");
      await refused(`${base}, style, header_value_sealed, header_hint) values ('${A2}', 'https://h.example.com/', 'h.example.com', 'v1.x', now(), 'header', 'v1.y', 'abcd')`, "a header address with no name");
      await refused(`${base}, header_name) values ('${A2}', 'https://h.example.com/', 'h.example.com', 'v1.x', now(), 'x-key')`, "a standard address with a header");
      await refused(`${base}, style, header_name, header_value_sealed, header_hint) values ('${A2}', 'https://h.example.com/', 'h.example.com', 'v1.x', now(), 'header', 'x-key', 'v1.y', 'abcde')`, "a hint of 5 characters");
      await refused(`${base}, gap_sec) values ('${A2}', 'https://h.example.com/', 'h.example.com', 'v1.x', now(), 119)`, "a gap of 119 s");
      await refused(`${base}, gap_sec) values ('${A2}', 'https://h.example.com/', 'h.example.com', 'v1.x', now(), 3601)`, "a gap of 3601 s");
      await refused(`update agent_webhooks set pause_reason = 'tired' where agent_id = '${A1}'`, "an unknown pause reason");
      await refused(`update agent_webhook_notices set session_url = 'https://evil.example.com/session_x' where event_id = 'evt_k1_old'`, "a session URL that isn't claude.ai's");
      await refused(`insert into agent_webhook_notices (event_id, agent_id, kinds, first_at, state, next_at) values ('evt_k1_bad', '${A1}', '{mention}', now(), 'maybe', now())`, "an unknown state");
      // And the good rows: a routine, a header address, a token pause, an uncertain notice with no link, a session link.
      await client.exec(`
        update agent_webhooks set pause_reason = 'token' where agent_id = '${A1}';
        ${base}, style, header_name, header_value_sealed, header_hint, gap_sec) values ('${A2}', 'https://h.example.com/', 'h.example.com', 'v1.x', now(), 'header', 'Authorization', 'v1.y', 'abcd', 120);
        update agent_webhooks set style = 'claude_routine', header_value_sealed = 'v1.z', header_hint = 'wxyz',
          url = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire', host = 'api.anthropic.com', gap_sec = 3600 where agent_id = '${A1}';
        update agent_webhook_notices set session_url = 'https://claude.ai/code/session_01ABC' where event_id = 'evt_k1_old';
        insert into agent_webhook_notices (event_id, agent_id, kinds, first_at, state, next_at) values ('evt_k1_unc', '${A1}', '{mention}', now(), 'uncertain', now());
      `);
      expect((await client.query(`select style from agent_webhooks order by agent_id`)).rows).toEqual([{ style: "claude_routine" }, { style: "header" }]);
    } finally {
      await client.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(upTo, { recursive: true, force: true });
    }
  });
});
