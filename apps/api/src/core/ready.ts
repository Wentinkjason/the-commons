// What: GET /api/v1/ready's check (outside review 2026-12-02, M18). Ready means three things, read on every call: the
// database answers a query (SELECT 1), every migration in apps/api/drizzle/meta/_journal.json is applied (drizzle's
// own bookkeeping table, drizzle.__drizzle_migrations, holds at least that many rows), and the name-key backfill has
// succeeded once (ctx.names.ready; until then sign-up and renames are 503 STARTING_UP). Not ready is 503 with
// Retry-After 5 and a fixed sentence: never the driver's error text (core/edge.test.ts bug 7's rule for /health).
// Why: /api/v1/health answers 200 without touching the database (it must, bug 7), so the compose healthcheck and
// restore.sh's wait called a dead database or unapplied migrations "healthy". The compose healthcheck
// (infra/docker-compose.prod.yml) and restore.sh's wait now ask /ready; /health stays the plain "the process is up".
// How to tell it works: core/ready.test.ts (ready on a migrated database; 503 with a dead one, a missing migration row,
// a closed name gate; /health still 200 beside a dead database).
// What makes it stale: drizzle's migrations table moving (drizzle.config.ts migrations.table/schema), migrations no
// longer in apps/api/drizzle, a new thing the API needs before it can serve (add it here).
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import type { NameGate } from "./names.js";

export const READY_URL = "/api/v1/ready";
export const NOT_READY_DB = "The database isn't answering";
export const NOT_READY_MIGRATIONS = "The database is missing migrations: run db:migrate";
export const NOT_READY_NAMES = "Starting up";
export const NOT_READY_NO_DB = "No database configured";

/** How many migrations the code expects: the journal's entries (null when the journal can't be read). */
export function expectedMigrations(journal: URL = new URL("../../drizzle/meta/_journal.json", import.meta.url)): number | null {
  try {
    const parsed = JSON.parse(readFileSync(journal, "utf8")) as { entries?: unknown[] };
    return Array.isArray(parsed.entries) ? parsed.entries.length : null;
  } catch {
    return null;
  }
}

/** null when ready, else the sentence /ready answers with. `wanted` null skips the migration count (no journal). */
export async function notReady(db: Db | undefined, names: NameGate | undefined, wanted: number | null): Promise<string | null> {
  if (!db) return NOT_READY_NO_DB;
  try {
    await db.execute(sql`select 1`);
  } catch {
    return NOT_READY_DB;
  }
  if (wanted !== null) {
    let applied: number;
    try {
      const res = await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
      const rows = (Array.isArray(res) ? res : (res as { rows?: unknown[] }).rows ?? []) as { n: number | string }[];
      applied = Number(rows[0]?.n ?? 0);
    } catch {
      applied = 0; // no bookkeeping table: nothing was ever migrated
    }
    if (applied < wanted) return NOT_READY_MIGRATIONS;
  }
  if (names && !names.ready) return NOT_READY_NAMES;
  return null;
}
