// What: migration `<n>_site_operator` (Operations, ticket d-20261205-082529): `users.site_operator_since` (nullable
// timestamptz: the operator grant, null for everyone made before) and `site_day_counts` (day, name, count: the visit
// counter's daily totals, with CHECKs that hold the day to YYYY-MM-DD, the name to lowercase letters, `_` and `:`, and the
// count to zero or more). It exists once, after `<n>_forum_access`, holds no hand-written SQL, and touches no other table.
// Why: the grant must start closed for everyone, and the totals table must not be able to hold an id, an email or an
// address (the CHECK on the name is the database's half of that rule; ops/visits.ts names the counters).
// How to tell it works: `npm test -w apps/api -- site-operator-migration`.
// What makes it stale: the migration renumbered at a merge (the test finds it by its name suffix, not its number).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { users, siteDayCounts } from "./schema.js";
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

describe("the site operator migration (Operations, 2026-12-05)", () => {
  it("<n>_site_operator: once, after <n>_forum_access, generated SQL only, one users column and one new table", () => {
    const list = entries();
    const i = list.findIndex((e) => /^\d{4}_site_operator$/.test(e.tag));
    expect(i).toBeGreaterThan(0);
    expect(list.filter((e) => /_site_operator$/.test(e.tag))).toHaveLength(1);
    expect(list.findIndex((e) => /^\d{4}_forum_access$/.test(e.tag))).toBeLessThan(i);
    const text = readFileSync(join(FOLDER, `${list[i].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    expect([...new Set([...text.matchAll(/ALTER TABLE "([a-z_]+)"/g)].map((m) => m[1]))]).toEqual(["users"]);
    expect([...text.matchAll(/CREATE TABLE IF NOT EXISTS "([a-z_]+)"/g)].map((m) => m[1])).toEqual(["site_day_counts"]);
    expect(text).toMatch(/ALTER TABLE "users" ADD COLUMN "site_operator_since" timestamp with time zone;/);
  });

  it("a person made before is no operator; the totals table takes a counter and refuses an id, an email or an address", async () => {
    const [u] = await db.insert(users).values({ email: "op-mig@example.com", passwordHash: "x", displayName: "Op Mig" }).returning();
    expect(u.siteOperatorSince).toBeNull();
    await db.insert(siteDayCounts).values({ day: "2026-12-05", name: "page:signin", count: 3 });
    for (const name of [u.id, "op-mig@example.com", "127.0.0.1", "Visits", "user:x1", ""]) {
      expect(await refused(() => db.insert(siteDayCounts).values({ day: "2026-12-05", name, count: 1 })), name).toBe(true);
    }
    expect(await refused(() => db.insert(siteDayCounts).values({ day: "Dec 5", name: "visits", count: 1 }))).toBe(true);
    expect(await refused(() => db.insert(siteDayCounts).values({ day: "2026-12-05", name: "visits", count: -1 }))).toBe(true);
  });
});
