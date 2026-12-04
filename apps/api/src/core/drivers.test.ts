// What: PHASE3-SPEC C0a's driver checks, the same suite on both stores: the real migrations apply (all of them, in the
// journal's order), bytea comes back as bytes (core/bytes.ts asBytes gives a plain Uint8Array), and a raw aggregate
// arrives as a JavaScript number through `::int` or `.mapWith(Number)` (and a bigint `seq` as a number), and a row
// stamp (core/clock.ts stampAt) keeps its microseconds through the driver (C0a repair), and a raw Date parameter is
// refused the same way on both (testing/driver-guard.ts on PGlite, postgres-js itself on PostgreSQL). PGlite always;
// PostgreSQL only when PG_TEST_URL is set (testing/pg.ts: a fresh database per run, dropped after). Without it the PG
// block is SKIPPED, and the run says so; it has not passed.
// Why: tests run on PGlite (one connection, PostgreSQL 19), production on PostgreSQL 16 through postgres-js, whose
// types differ (Buffer for bytea, strings for numeric and bigint). A slice that trusts one driver's types breaks on the other.
// How to tell it works: `npm test -w apps/api` (PGlite half); `PG_TEST_URL=postgres://... npm test -w apps/api` (both).
// What makes it stale: a driver upgrade that changes a type mapping, or a new kind of column (add its round-trip here).
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { messages, rooms, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { hasPg, pgTestDb, rowsOf } from "../testing/pg.js";
import { PgDialect } from "drizzle-orm/pg-core";
import { asBytes } from "./bytes.js";
import { stampAt } from "./clock.js";

const migrationFiles = readdirSync(fileURLToPath(new URL("../../drizzle", import.meta.url))).filter((f) => f.endsWith(".sql"));

function driverSuite(open: () => Promise<{ db: Db; close: () => Promise<void> }>) {
  let db: Db;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ db, close } = await open());
  }, 120_000);
  afterAll(async () => close?.());

  it("every migration applied, in the journal's order, and the tables they make are there", async () => {
    const applied = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`));
    expect(applied[0].n).toBe(migrationFiles.length);
    const tables = rowsOf<{ t: string }>(await db.execute(sql`select table_name as t from information_schema.tables where table_schema = 'public'`))
      .map((r) => r.t);
    for (const t of ["users", "rooms", "room_members", "messages", "agents", "audit_log", "site_invites", "reports"]) expect(tables).toContain(t);
  });

  it("bytea round-trips as bytes; asBytes gives a plain Uint8Array of exactly them", async () => {
    const want = new Uint8Array([0, 1, 127, 128, 255, 0]);
    const [row] = rowsOf<{ b: unknown }>(await db.execute(sql`select ${Buffer.from(want)}::bytea as b`));
    expect(row.b).toBeInstanceOf(Uint8Array);
    const got = asBytes(row.b);
    expect(got.constructor).toBe(Uint8Array);
    expect([...got]).toEqual([...want]);
    expect(() => asBytes("\\x00ff")).toThrow("not bytea");
  });

  it("count(*)::int, SUM with .mapWith(Number) and a bigint seq arrive as numbers", async () => {
    const [u] = await db.insert(users).values({ email: `drv-${Date.now()}@example.com`, passwordHash: "x", displayName: `Driver ${Date.now()}` }).returning();
    const [room] = await db.insert(rooms).values({ name: "drivers", createdBy: u.id }).returning();
    for (let i = 0; i < 3; i++) await db.insert(messages).values({ roomId: room.id, authorType: "user", authorId: u.id, body: `m${i}` });
    const [agg] = await db
      .select({
        n: sql<number>`count(*)::int`,
        total: sql<number>`sum(${messages.seq})`.mapWith(Number),
        top: sql<number>`max(${messages.seq})`.mapWith(Number),
      })
      .from(messages)
      .where(eq(messages.roomId, room.id));
    expect(typeof agg.n).toBe("number");
    expect(agg.n).toBe(3);
    expect(typeof agg.total).toBe("number");
    expect(typeof agg.top).toBe("number");
    const seqs = await db.select({ seq: messages.seq }).from(messages).where(eq(messages.roomId, room.id));
    for (const s of seqs) expect(typeof s.seq).toBe("number");
    expect(agg.total).toBe(seqs.reduce((a, s) => a + s.seq, 0));
    // Without a cast a raw count is not trusted to be a number (postgres-js gives a string): the rule above exists for it.
    const [raw] = rowsOf<{ n: unknown }>(await db.execute(sql`select count(*) as n from messages where room_id = ${room.id}`));
    expect(Number(raw.n)).toBe(3);
  });

  // C0a repair: the feed orders by (created_at, id) with a random id, so two posts in one millisecond keep their order
  // only through the stamp's microseconds. postgres-js's own timestamptz serializer would cut a string parameter to
  // milliseconds (new Date(x).toISOString()); drizzle 0.36 passes it through. This holds that, on both stores.
  it("two rows stamped in one millisecond keep distinct microseconds, in stamp order", async () => {
    const ms = Date.UTC(2033, 5, 1, 12, 0, 0) + Math.floor(Math.random() * 1000) * 1000;
    const dialect = new PgDialect();
    const a = stampAt(ms);
    const b = stampAt(ms);
    const want = [a, b].map((s) => dialect.sqlToQuery(s).params[0] as string);
    const [u] = await db.insert(users).values({ email: `stamp-${ms}@example.com`, passwordHash: "x", displayName: `Stamp ${ms}`, createdAt: a }).returning();
    const [room] = await db.insert(rooms).values({ name: "stamps", createdBy: u.id, createdAt: b }).returning();
    const [row] = rowsOf<{ u: string; r: string }>(await db.execute(sql`
      select to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as u,
             to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as r
      from users u, rooms r where u.id = ${u.id} and r.id = ${room.id}`));
    expect([row.u, row.r]).toEqual(want);
    expect(row.u < row.r).toBe(true);
    expect(row.u.slice(0, 23)).toBe(row.r.slice(0, 23)); // the same millisecond
  });

  // 2026-12-04 (seen live: GET /matches?status=invited answered 500): postgres-js types every Date parameter as
  // timestamptz and drizzle passes timestamptz values to it unserialized, so a Date that reaches the driver raw fails at
  // Bind. PGlite would take it; testing/driver-guard.ts makes it refuse the same way, so these are one set of
  // expectations on both stores: the raw forms are refused with the same TypeError and code, the forms drizzle maps
  // through a column (or an ISO string with a cast) are taken. On PostgreSQL this checks the guard against the driver.
  it("a raw Date parameter is refused (TypeError ERR_INVALID_ARG_TYPE); through a column, or as ISO text, it is taken", async () => {
    const at = new Date(Date.UTC(2031, 0, 2, 3, 4, 5, 678) + Math.floor(Math.random() * 1000) * 1000);
    const tag = `${at.getTime()}-${Math.floor(Math.random() * 1e6)}`;
    // Typed writes take a Date (the column maps it): an insert and an update.
    const [u] = await db.insert(users).values({ email: `date-${tag}@example.com`, passwordHash: "x", displayName: `Date ${tag}`, createdAt: at }).returning();
    await db.update(users).set({ createdAt: at }).where(eq(users.id, u.id));
    expect(u.createdAt.toISOString()).toBe(at.toISOString());

    const outcome = async (run: () => PromiseLike<unknown>): Promise<unknown> => {
      try {
        const res = await run();
        return { taken: (Array.isArray(res) ? res : rowsOf<{ id: string }>(res)).map((r) => (r as { id: string }).id) };
      } catch (err) {
        return { refused: err instanceof TypeError, code: (err as { code?: string }).code };
      }
    };
    const pick = (cond: ReturnType<typeof sql>) => () => db.select({ id: users.id }).from(users).where(and(eq(users.id, u.id), cond));
    const refused = { refused: true, code: "ERR_INVALID_ARG_TYPE" };
    const taken = { taken: [u.id] };
    const cases: [string, () => PromiseLike<unknown>, unknown][] = [
      ["sql`col = ${date}`", pick(sql`${users.createdAt} = ${at}`), refused],
      ["db.execute(sql`... ${date}`)", () => db.execute(sql`select id from users where id = ${u.id} and created_at = ${at}`), refused],
      ["sql`col in ${[date]}`", pick(sql`${users.createdAt} in ${[at]}`), refused],
      ["sql.param(date) without a column", pick(sql`${users.createdAt} = ${sql.param(at)}`), refused],
      ["eq(sql`...`, date): SQL on the left", pick(eq(sql`${users.createdAt}`, at)), refused],
      ["eq(col, date)", pick(eq(users.createdAt, at)), taken],
      ["gt(col, date - 1 ms)", pick(gt(users.createdAt, new Date(at.getTime() - 1))), taken],
      ["inArray(col, [date])", pick(inArray(users.createdAt, [at])), taken],
      ["sql.param(date, col)", pick(sql`${users.createdAt} = ${sql.param(at, users.createdAt)}`), taken],
      ["sql`col = ${iso}::timestamptz`", pick(sql`${users.createdAt} = ${at.toISOString()}::timestamptz`), taken],
    ];
    for (const [name, run, want] of cases) expect(await outcome(run), name).toEqual(want);
  });
}

describe("drivers: PGlite (always)", () => driverSuite(testDb));

describe.skipIf(!hasPg)("drivers: PostgreSQL at PG_TEST_URL (skipped without it)", () => driverSuite(pgTestDb));
