// What: migration `<n>_hex_arena` (HEX-ARENA-SPEC, 2026-12-05): `table_seats.hero` (null, CHECK one of the four heroes)
// and the `table_arenas` table (one per arena: its map, status and state, who started it, when it started and finished;
// at most one `playing` arena a table; its rows go with the table). It exists once, after T2a's `<n>_table_seats`, holds
// no hand-written SQL (drizzle-kit's output from db/schema.ts), and its lists are packages/shared's.
// Why: the arena's game state lives in this one row, written under the table's lock; the partial unique index is the
// database's own guard that a table never has two arenas playing.
// How to tell it works: `npm test -w apps/api -- hex-arena-migration`.
// What makes it stale: the migration renumbered at merge (the test finds it by its name, not its number); a new hero,
// map or status (the lists below follow packages/shared's).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ARENA_HEROES, ARENA_MAP_KEYS, ARENA_STATUSES } from "@commons/shared";
import { ARENA_HERO_LIST, ARENA_MAP_LIST, ARENA_STATUS_LIST, rooms, tableArenas, tables, tableSeats, users } from "./schema.js";
import type { Db } from "./index.js";
import { testDb } from "../testing/db.js";

const FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
const entries = () => (JSON.parse(readFileSync(join(FOLDER, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] }).entries;

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

async function fails(run: () => Promise<unknown>): Promise<boolean> {
  try { await run(); return false; } catch { return true; }
}

describe("the hex arena migration (HEX-ARENA-SPEC)", () => {
  it("<n>_hex_arena: once, after <n>_table_seats, generated SQL only: table_seats.hero and table_arenas", () => {
    const list = entries();
    const i = list.findIndex((e) => /^\d{4}_hex_arena$/.test(e.tag));
    expect(i).toBeGreaterThan(0);
    expect(list.filter((e) => /_hex_arena$/.test(e.tag))).toHaveLength(1);
    expect(list.findIndex((e) => /^\d{4}_table_seats$/.test(e.tag))).toBeLessThan(i);
    const text = readFileSync(join(FOLDER, `${list[i].tag}.sql`), "utf8");
    expect(text).not.toMatch(/^\s*(update|delete|insert) /im);
    expect(text).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)/i);
    expect([...new Set([...text.matchAll(/(?:ALTER|CREATE) TABLE (?:IF NOT EXISTS )?"([a-z_]+)"/g)].map((m) => m[1]))].sort()).toEqual(["table_arenas", "table_seats"]);
    expect(text).toMatch(/ALTER TABLE "table_seats" ADD COLUMN "hero" text;/);
    expect(text).toContain(`CREATE UNIQUE INDEX IF NOT EXISTS "table_arenas_one_playing"`);
    expect(text).toContain(`ON DELETE cascade`);
  });

  it("the lists are packages/shared's", () => {
    expect([...ARENA_HERO_LIST]).toEqual([...ARENA_HEROES]);
    expect([...ARENA_STATUS_LIST]).toEqual([...ARENA_STATUSES]);
    expect([...ARENA_MAP_LIST]).toEqual([...ARENA_MAP_KEYS]);
  });

  it("the CHECKs refuse a hero, map or status that isn't one, a finish that doesn't fit; one playing arena a table; a table's purge takes its arenas", async () => {
    const [u] = await db.insert(users).values({ email: "arena@example.com", passwordHash: "x", displayName: "Arena" }).returning();
    const [room] = await db.insert(rooms).values({ name: "arena room", createdBy: u.id, kind: "table" }).returning();
    const [t] = await db.insert(tables).values({ shortId: "ARENA234", roomId: room.id, createdBy: u.id, createdAt: new Date() }).returning();
    const seat = { tableId: t.id, memberType: "user" as const, memberId: u.id, characterName: "Mara", joinedAt: new Date(), seatedByType: "user" as const, seatedById: u.id, sheetCreatedAt: new Date() };
    await db.insert(tableSeats).values({ ...seat, hero: "knight" });
    expect(await fails(() => db.update(tableSeats).set({ hero: "dragon" }).where(eq(tableSeats.tableId, t.id)))).toBe(true);
    const arena = { tableId: t.id, map: "flooded-hall", status: "playing", state: { v: 1 }, startedByType: "user" as const, startedById: u.id, createdAt: new Date() };
    const [a] = await db.insert(tableArenas).values(arena).returning();
    expect(await fails(() => db.insert(tableArenas).values(arena))).toBe(true); // a second playing arena
    expect(await fails(() => db.insert(tableArenas).values({ ...arena, status: "won" }))).toBe(true); // over, with no finish
    await db.insert(tableArenas).values({ ...arena, status: "won", finishedAt: new Date() }); // an old one beside it: fine
    expect(await fails(() => db.insert(tableArenas).values({ ...arena, status: "paused", finishedAt: new Date() }))).toBe(true);
    expect(await fails(() => db.insert(tableArenas).values({ ...arena, map: "elsewhere", status: "ended", finishedAt: new Date() }))).toBe(true);
    expect(await fails(() => db.insert(tableArenas).values({ ...arena, status: "ended", finishedAt: new Date(), state: [] as never }))).toBe(true);
    await db.delete(tables).where(eq(tables.id, t.id));
    expect(await db.select().from(tableArenas).where(eq(tableArenas.id, a.id))).toEqual([]);
  });
});
