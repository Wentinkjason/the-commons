// Test helper (PHASE3-SPEC C0a): a real PostgreSQL for the tests that need one, beside testing/db.ts's PGlite.
// PG_TEST_URL names a server and a database the tests may connect to (CI: the workflow's postgres:16 service). Each
// pgTestDb() makes a fresh database on that server (CREATE DATABASE commons_t_<random>), applies the real migrations in
// apps/api/drizzle through the postgres-js migrator, and its close() drops it. A database per call, not a schema:
// drizzle-kit writes "public"."..." into the migration SQL (0000, 0003, 0005, 0007), so the tables can only live in
// a database's public schema.
// Without PG_TEST_URL nothing here connects: `hasPg` is false and every PG test is skipped (describe.skipIf), which the
// run reports as skipped, never as passed. The role in the URL needs CREATEDB (CI's POSTGRES_USER is a superuser).
// Test-only; excluded from the tsc build with the rest of src/testing.
// Stale when: production moves off postgres-js, or the migrations stop naming "public" (then a schema per run is cheaper).
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { schema, type Db } from "../db/index.js";

export const PG_TEST_URL = process.env.PG_TEST_URL?.trim() || undefined;
/** True when PG_TEST_URL is set: the PG tests run. Use as describe.skipIf(!hasPg). */
export const hasPg = PG_TEST_URL !== undefined;

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** A fresh, migrated database on PG_TEST_URL's server; close() ends the connection and drops the database. */
export async function pgTestDb(): Promise<{ db: Db; name: string; close: () => Promise<void> }> {
  if (!PG_TEST_URL) throw new Error("pgTestDb needs PG_TEST_URL (guard the suite with describe.skipIf(!hasPg))");
  const name = `commons_t_${randomBytes(6).toString("hex")}`; // a code-made identifier: lowercase hex only
  const admin = postgres(PG_TEST_URL, { max: 1, onnotice: () => undefined });
  await admin.unsafe(`create database "${name}"`);
  const url = new URL(PG_TEST_URL);
  url.pathname = `/${name}`;
  const client = postgres(url.toString(), { max: 4, onnotice: () => undefined });
  const db = drizzle(client, { schema });
  try {
    await migrate(db, { migrationsFolder });
  } catch (err) {
    await client.end({ timeout: 5 });
    await admin.unsafe(`drop database if exists "${name}" with (force)`);
    await admin.end({ timeout: 5 });
    throw err;
  }
  return {
    db: db as unknown as Db,
    name,
    close: async () => {
      await client.end({ timeout: 5 });
      await admin.unsafe(`drop database if exists "${name}" with (force)`);
      await admin.end({ timeout: 5 });
    },
  };
}

/** Rows of a db.execute() result: PGlite's driver gives { rows }, postgres-js an array. */
export function rowsOf<T>(res: unknown): T[] {
  const r = res as { rows?: T[] } & T[];
  return r.rows ?? r;
}
