// What: how the operator CLIs (make-admin, revoke-admin and the others in cli/; A8's convert-user-to-agent later) open the store (PHASE2-SPEC
// "Converting Ren": DATABASE_URL with postgres-js when set, else PGLITE_DIR, default apps/api/.data/pglite, PGlite by
// dynamic import since it is a devDependency), say which store they opened, and run the migrations as a separate
// step after that. Plus the safety checks: refuse while an API answers /api/v1/health on the configured port (PGlite is
// one process's data directory, and a running API would not see a change behind its back).
// Repair (2026-12-02): a PGLITE_DIR without PG_VERSION is refused (an existing empty or wrong folder too, not only a
// missing one); the PGlite directory's lock (db/pglite-lock.ts, held by dev-server.ts) is taken and a held one refused,
// so the guard is the store itself, not only a port the CLI's shell happens to name; `migrate` is its own step.
// Why: one place, so every CLI opens the same store the API would and never a second copy by accident.
// How to tell it works: cli/make-admin.test.ts (throwaway PGlite directories in the OS temp folder; the health check
// with a fake fetch). Never pointed at apps/api/.data by a test.
// What makes it stale: the API's own store choice changing (server.ts, dev-server.ts), or a new migrations folder.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "../db/index.js";
import { schema } from "../db/index.js";
import { lockPgliteDir } from "../db/pglite-lock.js";

export const DEFAULT_PGLITE_DIR = fileURLToPath(new URL("../../.data/pglite", import.meta.url));
const MIGRATIONS = fileURLToPath(new URL("../../drizzle", import.meta.url));

export interface Store {
  db: Db;
  /** Which store this is, for the operator to read before anything changes (no password). */
  describe: string;
  /** Run the migrations: a separate step, so the caller prints `describe` and checks its input first (repair). */
  migrate: () => Promise<void>;
  close: () => Promise<void>;
}

/** "postgres://user:***@host:5432/name": the URL with any password hidden. */
export function describeUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = "***";
    return u.toString();
  } catch {
    return "(a DATABASE_URL that isn't a URL)";
  }
}

/**
 * DATABASE_URL (Postgres) when set, else PGLITE_DIR (or the default). Opens only: nothing is migrated until the caller
 * runs `migrate()` (repair 2026-12-02: before, the store was migrated before the operator saw which one it was).
 */
export async function openStore(env: NodeJS.ProcessEnv): Promise<Store> {
  if (env.DATABASE_URL) {
    const { default: postgres } = await import("postgres");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    const client = postgres(env.DATABASE_URL, { max: 1, onnotice: () => {} });
    const db = drizzle(client, { schema });
    return {
      db: db as unknown as Db, describe: `Postgres ${describeUrl(env.DATABASE_URL)}`,
      migrate: () => migrate(db, { migrationsFolder: MIGRATIONS }), close: () => client.end(),
    };
  }
  const dir = env.PGLITE_DIR || DEFAULT_PGLITE_DIR;
  // Never create a store by accident: a mistyped PGLITE_DIR (missing, empty, or a folder above the store) would
  // otherwise be initialised as a fresh, empty database. A PGlite store has PG_VERSION at its top (repair 2026-12-02:
  // only a missing folder was refused before).
  if (!existsSync(join(dir, "PG_VERSION"))) throw new Error(`No PGlite store at ${dir} (no PG_VERSION there; set PGLITE_DIR or DATABASE_URL)`);
  // PGlite doesn't stop a second process opening the directory; the API (dev-server.ts) holds this lock while it runs.
  const release = lockPgliteDir(dir, "cli");
  try {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    const client = new PGlite(dir);
    const db = drizzle(client, { schema });
    return {
      db: db as unknown as Db, describe: `PGlite ${dir}`,
      migrate: () => migrate(db, { migrationsFolder: MIGRATIONS }),
      close: async () => {
        try {
          await client.close();
        } finally {
          release();
        }
      },
    };
  } catch (err) {
    release();
    throw err;
  }
}

/** Where the API would answer: HOST (0.0.0.0 means this machine) and PORT, as server.ts and dev-server.ts read them. */
export function healthUrl(env: NodeJS.ProcessEnv): string {
  const host = !env.HOST || env.HOST === "0.0.0.0" || env.HOST === "::" ? "127.0.0.1" : env.HOST;
  const port = Number(env.PORT ?? 3000);
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}/api/v1/health`;
}

/**
 * True when anything answers the health URL (any HTTP status: something is listening there), and when the check
 * times out (can't tell, so assume yes). False only when the connection is refused or fails outright.
 */
export async function apiAnswers(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch, timeoutMs = 2000): Promise<boolean> {
  try {
    await fetchImpl(healthUrl(env), { signal: AbortSignal.timeout(timeoutMs) });
    return true;
  } catch (err) {
    const name = (err as { name?: string }).name;
    return name === "TimeoutError" || name === "AbortError";
  }
}
