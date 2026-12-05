// What: migration `<n>_hide_reason` (the owner's call of 2026-12-02, TG 36722, "Keep it": a mod's hide stores its
// reason): one nullable column on messages, `hidden_reason` text, and its CHECK (a reason only on a hidden line, 1..500
// characters). It exists once, after the forum access migration (main's newest when it was made), holds no hand-written
// SQL (drizzle-kit's output from db/schema.ts), touches no table but messages, and every row made before reads NULL.
// Why: a NOT NULL column, a default or a backfill would invent reasons for lines hidden before; the readers
// (chat/hide-reason.test.ts) show nothing for NULL.
// How to tell it works: `npm test -w apps/api -- hide-reason-migration`.
// What makes it stale: the migration renumbered at merge (expected: two other branches take 0025 and 0026 first; the
// test finds it by its name, not its number).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { messages, rooms, users } from "./schema.js";
import type { Db } from "./index.js";
import { testDb } from "../testing/db.js";

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const entries = () => (JSON.parse(readFileSync(join(FOLDER, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] }).entries;

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

describe("the hide reason migration (owner's call TG 36722)", () => {
  it("<n>_hide_reason: once, after <n>_forum_access, generated SQL only, messages' one nullable column and its CHECK", () => {
    const list = entries();
    const i = list.findIndex((e) => /^\d{4}_hide_reason$/.test(e.tag));
    expect(i).toBeGreaterThan(0);
    expect(list.filter((e) => /_hide_reason$/.test(e.tag))).toHaveLength(1);
    expect(list.findIndex((e) => /^\d{4}_forum_access$/.test(e.tag))).toBeLessThan(i);
    const text = readFileSync(join(FOLDER, `${list[i].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    expect([...new Set([...text.matchAll(/ALTER TABLE "([a-z_]+)"/g)].map((m) => m[1]))]).toEqual(["messages"]);
    expect(text).toMatch(/ALTER TABLE "messages" ADD COLUMN "hidden_reason" text;/);
    expect(text).not.toMatch(/hidden_reason" text (NOT NULL|DEFAULT)/);
    expect(text).toMatch(/ADD CONSTRAINT "messages_hidden_reason" CHECK/);
  });

  it("a message made before reads NULL", async () => {
    const [u] = await db.insert(users).values({ email: "hr@example.com", passwordHash: "x", displayName: "HR" }).returning();
    const [r] = await db.insert(rooms).values({ name: "hr room", createdBy: u.id }).returning();
    const [m] = await db.insert(messages).values({ roomId: r.id, authorType: "user", authorId: u.id, body: "before" }).returning();
    expect(m.hiddenReason).toBeNull();
  });
});
