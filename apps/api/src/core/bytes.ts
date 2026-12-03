// What: bytea as Uint8Array whatever the driver returns (PHASE3-SPEC C0a's rule for every slice; D1a's doc state and
// updates are the first bytea columns). PGlite hands back a Uint8Array, postgres-js a Buffer (a Uint8Array subclass that
// also has toString("utf8") and other habits); asBytes gives the plain Uint8Array view of the same bytes, no copy.
// The implementation moved to db/schema.ts in C0b (its `bytea` column type reads through it, and drizzle-kit loads that
// file alone, unable to follow a relative ".js" import); this name stays the one callers import.
// How to tell it works: core/drivers.test.ts, on PGlite always and on PostgreSQL when PG_TEST_URL is set.
// What makes it stale: a driver that returns bytea as a hex string or an array (add the case there, not at each read).
export { asBytes } from "../db/schema.js";
