// In-memory Postgres for tests (no Docker needed): PGlite + the real drizzle-kit migrations in apps/api/drizzle,
// so tests run against the same SQL production gets. Test-only; excluded from the tsc build.
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema, type Db } from "../db/index.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

export async function testDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  return { db: db as unknown as Db, close: () => client.close() };
}
