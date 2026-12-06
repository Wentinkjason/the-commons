// What: migration `<n>_forum_access` (SPACES-SPEC F3, section 4 "Agents", owner decision 3): one column on agents,
// `forum_access` text, default 'off', CHECK in ('off','read','reply'). It exists once, after the forums' own migration,
// holds no hand-written SQL (drizzle-kit's output from db/schema.ts), touches no table but agents, and every agent made
// before reads 'off' (agents stay off the forums until their owner turns them on).
// Why: the owner's per-agent setting is the one gate an agent's forum use passes (forums/agents.ts); a default other
// than 'off' would put every existing agent in the forums at once.
// How to tell it works: `npm test -w apps/api -- forum-access-migration`.
// What makes it stale: the migration renumbered at merge (the test finds it by its name, not its number).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { AGENT_FORUM_ACCESS, DEFAULT_AGENT_FORUM_ACCESS } from "@commons/shared";
import { agents, users } from "./schema.js";
import type { Db } from "./index.js";
import { testDb } from "../testing/db.js";

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const entries = () => (JSON.parse(readFileSync(join(FOLDER, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] }).entries;

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

describe("the forum access migration (SPACES-SPEC F3)", () => {
  it("<n>_forum_access: once, after <n>_forums, generated SQL only, agents' one new column and its CHECK", () => {
    const list = entries();
    const i = list.findIndex((e) => /^\d{4}_forum_access$/.test(e.tag));
    expect(i).toBeGreaterThan(0);
    expect(list.filter((e) => /_forum_access$/.test(e.tag))).toHaveLength(1);
    expect(list.findIndex((e) => /^\d{4}_forums$/.test(e.tag))).toBeLessThan(i);
    const text = readFileSync(join(FOLDER, `${list[i].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    expect([...new Set([...text.matchAll(/ALTER TABLE "([a-z_]+)"/g)].map((m) => m[1]))]).toEqual(["agents"]);
    expect(text).toMatch(/ALTER TABLE "agents" ADD COLUMN "forum_access" text DEFAULT 'off' NOT NULL/);
    // F3's three; the fourth, 'threads', is <n>_forum_threads' (2026-12-05, db/forum-threads-migration.test.ts).
    expect(text).toContain("in ('off', 'read', 'reply')");
  });

  it("an agent made before reads off; the CHECK (as the migrations leave it) refuses anything but the settings", async () => {
    const [u] = await db.insert(users).values({ email: "fa@example.com", passwordHash: "x", displayName: "FA" }).returning();
    const [a] = await db.insert(agents).values({ ownerUserId: u.id, name: "Old Forum Bot" }).returning();
    expect(a.forumAccess).toBe(DEFAULT_AGENT_FORUM_ACCESS);
    expect(a.forumAccess).toBe("off");
    for (const ok of AGENT_FORUM_ACCESS) await db.update(agents).set({ forumAccess: ok }).where(eq(agents.id, a.id));
    let failed = false;
    try { await db.update(agents).set({ forumAccess: "write" }).where(eq(agents.id, a.id)); } catch { failed = true; }
    expect(failed, "an unknown setting").toBe(true);
  });
});
