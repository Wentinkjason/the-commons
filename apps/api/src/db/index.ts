// The one database type the app accepts. Production passes a postgres-js instance (server.ts),
// tests pass PGlite (testing/db.ts); both are PgDatabase underneath, so routes never know which.
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema.js";

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
export { schema };
