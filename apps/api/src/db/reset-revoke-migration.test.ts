// What: migration `<n>_reset_revoke` (card #20, 2026-12-06): `password_resets.revoked_at`, a nullable timestamptz of its
// own (a site admin's revoke of a reset code, accounts/reset.ts revokeResetCode; never `used_at`). It exists once, after
// `<n>_founding_members`, is drizzle-kit's output with no hand-written SQL, and touches no other table or column.
// Why: a revoked code and a used code are different facts (the list, the audit and the 409 tell them apart); every code
// made before the migration starts unrevoked.
// How to tell it works: `npm test -w apps/api -- reset-revoke-migration`.
// What makes it stale: the migration renumbered at a merge (the test finds it by its name suffix, not its number).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { passwordResets, users } from "./schema.js";
import type { Db } from "./index.js";
import { testDb } from "../testing/db.js";

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const entries = () => (JSON.parse(readFileSync(join(FOLDER, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] }).entries;

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

describe("the reset revoke migration (card #20, 2026-12-06)", () => {
  it("<n>_reset_revoke: once, after <n>_founding_members, generated SQL only, one column on password_resets", () => {
    const list = entries();
    const i = list.findIndex((e) => /^\d{4}_reset_revoke$/.test(e.tag));
    expect(i).toBeGreaterThan(0);
    expect(list.filter((e) => /_reset_revoke$/.test(e.tag))).toHaveLength(1);
    expect(list.findIndex((e) => /^\d{4}_founding_members$/.test(e.tag))).toBeLessThan(i);
    const text = readFileSync(join(FOLDER, `${list[i].tag}.sql`), "utf8");
    expect(text.trim()).toBe('ALTER TABLE "password_resets" ADD COLUMN "revoked_at" timestamp with time zone;');
  });

  it("a code starts unrevoked and unused; revoked_at is its own column", async () => {
    const [u] = await db.insert(users).values({ email: "rr-mig@example.com", passwordHash: "x", displayName: "RR Mig" }).returning();
    const now = new Date("2026-12-06T12:00:00Z");
    const [r] = await db.insert(passwordResets).values({
      userId: u.id, codeHash: "f".repeat(64), createdAt: now, expiresAt: new Date(now.getTime() + 3600_000),
    }).returning();
    expect(r.revokedAt).toBeNull();
    expect(r.usedAt).toBeNull();
  });
});
