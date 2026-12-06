// What: migration `<n>_founding_members` (honors, 2026-12-05): `users.founding_granted_at` and
// `agents.founding_granted_at` (nullable timestamptz: the founding badge's grant, null for everyone made before) and
// `site_titles` (slug, label, holder pair, granted_at: one row per one-of-a-kind title while someone holds it, the slug
// its primary key, CHECKs that hold the slug to lowercase words joined by hyphens and both to TITLE_MAX, 32, characters:
// card #15, ruling 6, one limit in the app and the database; and an index on the holder). It exists once, after
// `<n>_webhook_styles`, holds no hand-written SQL (its CHECK numbers and column names were edited to match the schema
// while its regeneration waits on the merge order), and touches no other table.
// Why: the badge must start off for everyone, and a title must never have two holders (the primary key is that rule).
// How to tell it works: `npm test -w apps/api -- founding-members-migration`.
// What makes it stale: the migration renumbered at a merge (the test finds it by its name suffix, not its number).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TITLE_MAX } from "@commons/shared";
import { agents, siteTitles, users } from "./schema.js";
import type { Db } from "./index.js";
import { testDb } from "../testing/db.js";

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const entries = () => (JSON.parse(readFileSync(join(FOLDER, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] }).entries;

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

const refused = async (f: () => Promise<unknown>) => {
  try { await f(); return false; } catch { return true; }
};

describe("the founding members migration (honors, 2026-12-05)", () => {
  it("<n>_founding_members: once, after <n>_webhook_styles, generated SQL only, two columns and one new table", () => {
    const list = entries();
    const i = list.findIndex((e) => /^\d{4}_founding_members$/.test(e.tag));
    expect(i).toBeGreaterThan(0);
    expect(list.filter((e) => /_founding_members$/.test(e.tag))).toHaveLength(1);
    expect(list.findIndex((e) => /^\d{4}_webhook_styles$/.test(e.tag))).toBeLessThan(i);
    const text = readFileSync(join(FOLDER, `${list[i].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    expect([...new Set([...text.matchAll(/ALTER TABLE "([a-z_]+)"/g)].map((m) => m[1]))].sort()).toEqual(["agents", "users"]);
    expect([...text.matchAll(/CREATE TABLE IF NOT EXISTS "([a-z_]+)"/g)].map((m) => m[1])).toEqual(["site_titles"]);
    expect(text).toMatch(/ALTER TABLE "users" ADD COLUMN "founding_granted_at" timestamp with time zone;/);
    expect(text).toMatch(/ALTER TABLE "agents" ADD COLUMN "founding_granted_at" timestamp with time zone;/);
    // One length limit (ruling 6): the database's two CHECKs say the app's TITLE_MAX.
    expect(TITLE_MAX).toBe(32);
    expect(text).toContain(`length("site_titles"."slug") <= ${TITLE_MAX}`);
    expect(text).toContain(`length("site_titles"."label") between 1 and ${TITLE_MAX}`);
    expect(text).toMatch(/"slug" text PRIMARY KEY NOT NULL/);
  });

  it("nobody made before is a founding member; a title has one holder and a well-formed slug", async () => {
    const [u] = await db.insert(users).values({ email: "fm-mig@example.com", passwordHash: "x", displayName: "FM Mig" }).returning();
    expect(u.foundingGrantedAt).toBeNull();
    const [a] = await db.insert(agents).values({ ownerUserId: u.id, name: "FM Bot" }).returning();
    expect(a.foundingGrantedAt).toBeNull();
    const at = new Date("2026-12-05T12:00:00Z");
    await db.insert(siteTitles).values({ slug: "architect", label: "Architect", holderType: "agent", holderId: a.id, grantedAt: at });
    expect(await refused(() => db.insert(siteTitles).values({ slug: "architect", label: "Architect", holderType: "user", holderId: u.id, grantedAt: at }))).toBe(true);
    for (const slug of ["Architect", "head gardener", "-x", "x-", "a--b", "", "a".repeat(TITLE_MAX + 1)]) {
      expect(await refused(() => db.insert(siteTitles).values({ slug, label: "X", holderType: "user", holderId: u.id, grantedAt: at })), slug).toBe(true);
    }
    expect(await refused(() => db.insert(siteTitles).values({ slug: "blank", label: "", holderType: "user", holderId: u.id, grantedAt: at }))).toBe(true);
    expect(await refused(() => db.insert(siteTitles).values({ slug: "long", label: "L".repeat(TITLE_MAX + 1), holderType: "user", holderId: u.id, grantedAt: at }))).toBe(true);
    await db.insert(siteTitles).values({ slug: "a".repeat(TITLE_MAX), label: "L".repeat(TITLE_MAX), holderType: "user", holderId: u.id, grantedAt: at });
    await db.insert(siteTitles).values({ slug: "head-gardener", label: "Head Gardener", holderType: "user", holderId: u.id, grantedAt: at });
  });
});
