// What: the test stores refuse a JavaScript Date handed to the database driver as a raw query parameter, as the
// production driver does. vitest.config.ts installs it before every test file (testing/setup.ts), so it covers
// testDb() and every test that builds its own PGlite: it sits on drizzle's PGlite query class, not on one database.
// Why: production runs drizzle over postgres-js; tests run drizzle over PGlite. PGlite serializes a Date parameter
// itself. postgres-js types every Date parameter as timestamptz (its inferType: Date -> 1184), and drizzle's
// postgres-js driver replaces the timestamptz serializer with one that passes the value through unchanged (drizzle
// formats its own timestamps), so the Date reaches the wire writer as an object and Bind fails:
//   TypeError [ERR_INVALID_ARG_TYPE]: The "string" argument must be of type string ... Received an instance of Date
//     at Buffer.byteLength <- postgres/src/bytes.js str <- connection.js Bind
// That is true wherever the Date sits in the query (the type comes from the JavaScript value, not from the SQL), so
// the rule here is exactly the box's: any Date in the parameter list fails. Seen live on 2026-12-04: GET /matches and
// the MCP list_matches with status=invited or declined answered 500 while every test passed.
// The boundary (drizzle-orm 0.36): the parameter list a driver gets is built once, by PgDialect, for both drivers, so
// what this sees is what postgres-js would get. A Date reaches it RAW (refused here and on the box) from:
//   - a value in a sql`` template: sql`${t.createdAt} > ${date}`, also inside db.execute(sql`...`);
//   - an array in a sql`` template (drizzle spreads it into one raw parameter per element);
//   - sql.param(date) with no column, a sql.placeholder's value, and new Param(date);
//   - an operator whose left side is SQL, not a column: gt(sql`coalesce(...)`, date) (bindIfParam maps only through
//     a column; with SQL on the left it leaves the value as it is).
// drizzle CONVERTS it (taken, here and on the box), through the column's mapToDriverValue (timestamp and date columns:
// toISOString()), on:
//   - an operator on a column: eq, ne, gt, gte, lt, lte, between, inArray(t.col, date or dates);
//   - insert().values({ col: date }) and update().set({ col: date }); sql.param(date, t.col);
//   - and a string is a string: sql`${date.toISOString()}::timestamptz` (core/clock.ts stamp() writes this way).
// How to tell it works: core/drivers.test.ts runs the same expectations on PGlite (this guard) and, with PG_TEST_URL,
// on real PostgreSQL through postgres-js (the driver itself): the raw forms are refused with the same TypeError and
// code on both, the converted forms are taken. games/list-filters.test.ts is the case seen live.
// What makes it stale: a drizzle upgrade that serializes Dates itself in the postgres-js driver or wraps driver errors
// (the parity test says so), production moving off postgres-js, or drizzle renaming PglitePreparedQuery's execute/all
// (then the patch below finds nothing to wrap and throws at install, rather than guarding nothing).
import { fillPlaceholders } from "drizzle-orm";
import { PglitePreparedQuery } from "drizzle-orm/pglite/session";

/** The code the box's error carries; the guard's error carries it too, so a test can expect one shape on both drivers. */
export const RAW_DATE_CODE = "ERR_INVALID_ARG_TYPE";

/** The sentence the guard throws for the parameter at `index` (0-based) of `query`. */
export function rawDateMessage(query: string, index: number): string {
  const text = query.length > 400 ? `${query.slice(0, 400)} ...` : query;
  return (
    `A JavaScript Date was passed to the database as raw parameter $${index + 1} of: ${text}\n` +
    "Production's driver (postgres-js under drizzle) refuses this (TypeError ERR_INVALID_ARG_TYPE at Bind, a 500); " +
    "PGlite would have taken it. Compare through a drizzle operator on the column (gt(table.col, date)), or send " +
    "date.toISOString() with a cast (sql`${d.toISOString()}::timestamptz`). (apps/api/src/testing/driver-guard.ts)"
  );
}

const told = new Set<string>();

/** Throws the box's TypeError (with the reason spelled out) when any parameter is a Date. */
export function assertNoRawDates(query: string, params: readonly unknown[]): void {
  const index = params.findIndex((p) => p instanceof Date);
  if (index < 0) return;
  const err = Object.assign(new TypeError(rawDateMessage(query, index)), { code: RAW_DATE_CODE });
  // A route turns this into a bare 500 ("Internal error") and the test only sees the status: say why where it shows,
  // once per query text (a failing flow repeats the same query many times).
  if (!told.has(query)) {
    told.add(query);
    console.error(err.message);
  }
  throw err;
}

interface Guarded {
  queryString: string;
  params: unknown[];
}
type Run = (this: Guarded, placeholderValues?: Record<string, unknown>) => Promise<unknown>;
const INSTALLED = Symbol.for("commons.testing.rawDateGuard");

/**
 * Wrap PglitePreparedQuery's execute and all (the only two places drizzle hands parameters to PGlite: every select,
 * insert, update, delete, db.execute and transaction query goes through one of them) so a Date parameter rejects the
 * query before PGlite sees it. Idempotent: setupFiles runs per test file, and the module may be shared.
 */
export function installRawDateGuard(): void {
  const proto = PglitePreparedQuery.prototype as unknown as Record<string, Run> & { [INSTALLED]?: true };
  if (proto[INSTALLED]) return;
  for (const name of ["execute", "all"]) {
    const original = proto[name];
    if (typeof original !== "function") throw new Error(`driver-guard: PglitePreparedQuery.${name} is gone (drizzle upgrade?)`);
    proto[name] = function guarded(this: Guarded, placeholderValues: Record<string, unknown> = {}) {
      try {
        assertNoRawDates(this.queryString, fillPlaceholders(this.params, placeholderValues));
      } catch (err) {
        return Promise.reject(err); // a rejection, as the box gives (the driver fails inside the query, not at the call)
      }
      return original.call(this, placeholderValues);
    };
  }
  proto[INSTALLED] = true;
}
