// What: chat/cursor.ts, the sealed wait cursor, on its own (in-memory PGlite for the stored key).
// Why: the wait's cursor was the raw site-wide messages.seq, so two cursors subtracted to the posts an agent couldn't read
// (A4b repair). These pin what the seal promises: a round trip, one agent's only, tamper-evident, one spelling, and one
// key per database that a second load (a restart, a second process) reads back instead of replacing.
// How to tell it works: every test here passes; chat/wait.test.ts covers the cursor through the route.
// What makes it stale: a wider cursor (Phase 3's event log), or the key moving out of server_secrets.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type Db } from "../db/index.js";
import { serverSecrets } from "../db/schema.js";
import { loadCursorKeys, openCursor, sealCursor, START_CURSOR } from "./cursor.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

let client: PGlite;
let db: Db;
beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await migrate(db as never, { migrationsFolder });
}, 60_000);
afterAll(async () => { await client?.close(); });

describe("A4b repair: the sealed wait cursor", () => {
  it("round-trips for its agent only; same agent and seq, same cursor; different seqs share no visible order", async () => {
    const keys = await loadCursorKeys(db);
    for (const seq of [0, 1, 2, 9, 1_000_000, Number.MAX_SAFE_INTEGER]) {
      const c = sealCursor(keys, A, seq);
      expect(c).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(openCursor(keys, A, c)).toBe(seq);
      expect(sealCursor(keys, A, seq)).toBe(c);
      expect(openCursor(keys, B, c)).toBeUndefined(); // another agent's cursor
      expect(sealCursor(keys, B, seq)).not.toBe(c);
    }
    // Neighbouring seqs give unrelated strings: nothing to subtract or sort.
    const near = [1, 2, 3, 4].map((s) => sealCursor(keys, A, s));
    expect(new Set(near.map((c) => c.slice(0, 4))).size).toBeGreaterThan(1);
  });

  it('"0" is the start; anything else not sealed here is refused', async () => {
    const keys = await loadCursorKeys(db);
    expect(openCursor(keys, A, START_CURSOR)).toBe(0);
    const good = sealCursor(keys, A, 42);
    const bad = [
      "", "00", "1", "42", "-1", " 0", "abc", good.slice(1), `${good}A`, `${good.slice(0, 21)}B`, // last char: 2 unused bits
      good.replace(/^./, (ch) => (ch === "A" ? "B" : "A")), good.replace(/(.{11})./, (_m, p: string) => p + (good[11] === "A" ? "B" : "A")),
      "A".repeat(22),
    ];
    for (const raw of bad) expect(openCursor(keys, A, raw), JSON.stringify(raw)).toBeUndefined();
  });

  it("one key per database: a second load reads the stored one back (a restart, a racing second process)", async () => {
    const [k1, k2] = await Promise.all([loadCursorKeys(db), loadCursorKeys(db)]);
    const k3 = await loadCursorKeys(db);
    expect(k2.enc.equals(k1.enc) && k3.enc.equals(k1.enc) && k3.tag.equals(k1.tag)).toBe(true);
    expect(await db.select().from(serverSecrets)).toHaveLength(1);
    // A cursor sealed under one load opens under another.
    expect(openCursor(k3, A, sealCursor(k1, A, 7))).toBe(7);
  });
});
