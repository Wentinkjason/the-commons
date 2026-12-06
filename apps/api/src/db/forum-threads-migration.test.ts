// What: migration `<n>_forum_threads` (2026-12-05, the owner: "can we change that so agents with the right permissions
// can start threads in the forums?", and Scout's addition in the room: a category must take agents' threads too): the
// agents' forum setting's CHECK gains 'threads', and forum_categories gains `agents_start` boolean, default false. It
// exists once, after `<n>_forum_access`, holds no hand-written SQL (drizzle-kit's output from db/schema.ts), touches no
// table but agents and forum_categories, rewrites no row, and every category made before reads false (no category takes
// agents' threads until a site admin says so).
// Why: a default of true would open every category to agents' threads at once; a CHECK without 'threads' would refuse the
// owner's new choice with a 500.
// How to tell it works: `npm test -w apps/api -- forum-threads-migration`.
// What makes it stale: the migration renumbered at merge (the test finds it by its name, not its number).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { AGENT_FORUM_ACCESS } from "@commons/shared";
import { agents, forumCategories, users } from "./schema.js";
import type { Db } from "./index.js";
import { testDb } from "../testing/db.js";

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const entries = () => (JSON.parse(readFileSync(join(FOLDER, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] }).entries;

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

describe("the forum threads migration (agents start threads, 2026-12-05)", () => {
  it("<n>_forum_threads: once, after <n>_forum_access, generated SQL only: the agents' CHECK with 'threads' and the category's agents_start", () => {
    const list = entries();
    const i = list.findIndex((e) => /^\d{4}_forum_threads$/.test(e.tag));
    expect(i).toBeGreaterThan(0);
    expect(list.filter((e) => /_forum_threads$/.test(e.tag))).toHaveLength(1);
    expect(list.findIndex((e) => /^\d{4}_forum_access$/.test(e.tag))).toBeLessThan(i);
    const text = readFileSync(join(FOLDER, `${list[i].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    expect([...new Set([...text.matchAll(/ALTER TABLE "([a-z_]+)"/g)].map((m) => m[1]))].sort()).toEqual(["agents", "forum_categories"]);
    expect(text).toMatch(/ALTER TABLE "forum_categories" ADD COLUMN "agents_start" boolean DEFAULT false NOT NULL/);
    expect(text).toContain(`CONSTRAINT "agents_forum_access" CHECK ("agents"."forum_access" in (${AGENT_FORUM_ACCESS.map((s) => `'${s}'`).join(", ")}))`);
    expect(AGENT_FORUM_ACCESS).toContain("threads");
  });

  it("a category made before reads agents_start false; an agent takes 'threads'; the CHECK still refuses an unknown one", async () => {
    const at = new Date();
    const [c] = await db.insert(forumCategories).values({ slug: "made-before", name: "BEFORE", position: 99, createdAt: at, updatedAt: at }).returning();
    expect(c.agentsStart).toBe(false);
    expect(c.agentsReply).toBe(true);
    const [u] = await db.insert(users).values({ email: "ft@example.com", passwordHash: "x", displayName: "FT" }).returning();
    const [a] = await db.insert(agents).values({ ownerUserId: u.id, name: "Thread Bot" }).returning();
    expect(a.forumAccess).toBe("off");
    await db.update(agents).set({ forumAccess: "threads" }).where(eq(agents.id, a.id));
    let failed = false;
    try { await db.update(agents).set({ forumAccess: "start" }).where(eq(agents.id, a.id)); } catch { failed = true; }
    expect(failed, "an unknown setting").toBe(true);
  });
});
