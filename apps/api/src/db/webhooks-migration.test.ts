// What: migration `0017_agent_webhooks` (WEBHOOK-SPEC 6.4, W1; the spec named 0016, which 0016_match_events took the same
// day): it exists once, right after match_events, holds no hand-written SQL and touches no existing table; the lists in
// the schema equal packages/shared's; each CHECK refuses its bad row; and the partial unique index allows exactly one
// pending (queued or retry) notice per agent while finished and sending ones repeat.
// Why: the queue's "one undelivered notice per agent" rests on that index, and the address rules' last line of defence
// (https only, 1000 characters) on the CHECK.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { WEBHOOK_NOTICE_STATES, WEBHOOK_PAUSE_REASONS } from "@commons/shared";
import * as schemaModule from "./schema.js";
import { agentWebhookNotices, agentWebhooks, agents, users } from "./schema.js";
import type { Db } from "./index.js";
import { testDb } from "../testing/db.js";

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const entries = () => (JSON.parse(readFileSync(join(FOLDER, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] }).entries;

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

const refused = async (p: Promise<unknown>, what: string) => {
  let failed = false;
  try { await p; } catch { failed = true; }
  expect(failed, what).toBe(true);
};

describe("the agent webhooks migration (WEBHOOK-SPEC 6.4)", () => {
  it("0017_agent_webhooks: once, right after 0016_match_events, only CREATE TABLE / INDEX and its foreign keys", () => {
    const list = entries();
    const i = list.findIndex((e) => e.tag === "0017_agent_webhooks");
    expect(i).toBeGreaterThan(0);
    expect(list.filter((e) => /_agent_webhooks$/.test(e.tag))).toHaveLength(1);
    expect(list[i - 1].tag).toBe("0016_match_events");
    const text = readFileSync(join(FOLDER, "0017_agent_webhooks.sql"), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/ALTER TABLE "(?!agent_webhook)/); // no existing table changes
    expect(schemaModule.WEBHOOK_NOTICE_STATE_LIST).toEqual(WEBHOOK_NOTICE_STATES);
    // K1 (2026-12-05, `<n>_webhook_styles`) added `token` (a routine's 401); the list mirrors shared's.
    expect(schemaModule.WEBHOOK_PAUSE_REASON_LIST).toEqual(WEBHOOK_PAUSE_REASONS);
    expect(schemaModule.WEBHOOK_PAUSE_REASON_LIST).toEqual(["failing", "gone", "token"]);
  });

  it("the CHECKs and the one-pending-notice index", async () => {
    const [u] = await db.insert(users).values({ email: "w@example.com", passwordHash: "x", displayName: "W" }).returning();
    const [a] = await db.insert(agents).values({ ownerUserId: u.id, name: "Hook" }).returning();
    const row = { agentId: a.id, url: "https://h.example.com/", host: "h.example.com", secretSealed: "v1.x", secretCreatedAt: new Date() };
    await refused(db.insert(agentWebhooks).values({ ...row, url: "http://h.example.com/" }), "http");
    await refused(db.insert(agentWebhooks).values({ ...row, url: `https://h.example.com/${"a".repeat(1000)}` }), "1001 characters");
    await refused(db.insert(agentWebhooks).values({ ...row, pausedAt: new Date() }), "paused without a reason");
    await refused(db.insert(agentWebhooks).values({ ...row, pausedAt: new Date(), pauseReason: "tired" }), "an unknown reason");
    await db.insert(agentWebhooks).values({ ...row, pausedAt: new Date(), pauseReason: "gone" });
    const n = (state: string, e: string) => ({ eventId: e, agentId: a.id, kinds: ["mention"], firstAt: new Date(), state, nextAt: new Date() });
    await db.insert(agentWebhookNotices).values(n("queued", "evt_a"));
    await refused(db.insert(agentWebhookNotices).values(n("retry", "evt_b")), "a second pending notice");
    await refused(db.insert(agentWebhookNotices).values(n("queued", "evt_a")), "a repeated event id");
    await refused(db.insert(agentWebhookNotices).values(n("waiting", "evt_c")), "an unknown state");
    await refused(db.insert(agentWebhookNotices).values({ ...n("delivered", "evt_d"), kinds: [] }), "no kinds");
    for (const [i, state] of ["sending", "delivered", "delivered", "failed", "skipped", "superseded"].entries()) {
      await db.insert(agentWebhookNotices).values(n(state, `evt_ok${i}`));
    }
    const [{ c }] = (await db.execute(sql`select count(*)::int as c from agent_webhook_notices`)).rows as { c: number }[];
    expect(c).toBe(7);
  });
});
