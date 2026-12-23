// What: the API's Postgres pool options (server.ts): size, idle and connect limits (outside review 2026-12-02, H3), and
// since 2026-12-23 (beta checklist item 9) two server-side timeouts sent as connection settings at connect time:
// statement_timeout (default 30 s: one statement that runs longer is cancelled, 57014, and its request answers 500)
// and idle_in_transaction_session_timeout (default 60 s: a transaction left open with nothing running loses its
// connection, so its locks go too). application_name "commons-api" names the API's sessions in pg_stat_activity.
// Why: the 2026-12-03 evidence found no server-side timeout anywhere; one runaway query or a forgotten transaction
// could hold one of the 10 connections, and its locks, until the process restarts. They are set on the API's
// connections only, never on the role or the server: `drizzle-kit migrate` (its own connection, drizzle.config.ts),
// backup.sh's pg_dump and restore.sh's pg_restore (psql's sessions inside the postgres container) and the CLIs
// (cli/store.ts) never see them, so a long migration or the nightly dump can't be cut off by them. Nothing the API runs
// needs a statement near 30 s today (the post lock waits 2 s; the agents' 25 s wait is in memory, not a statement).
// How to tell it works: db/pool.test.ts (the options; with PG_TEST_URL a statement past the timeout is cancelled on this
// pool and not on a plain connection). On the box: `select application_name, state, query_start from pg_stat_activity`
// shows commons-api sessions, and `docker compose exec postgres psql -U commons -c "show statement_timeout"` still 0.
// What makes it stale: a job in the API whose one statement needs longer (give it `set local statement_timeout`), a
// second pool, or migrations run inside the API process.

export const DB_TIMEOUT_DEFAULTS = { statementMs: 30_000, idleInTransactionMs: 60_000 } as const;

type Env = Record<string, string | undefined>;

function millis(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw.trim())) throw new Error(`${name} must be a whole number of milliseconds (0 turns it off)`);
  return Number(raw.trim());
}

/** The options server.ts gives postgres-js. Throws, in words, on a value it can't read (the server then stops). */
export function apiPoolOptions(env: Env) {
  const max = Number(env.DB_POOL_MAX ?? 10);
  if (!Number.isInteger(max) || max < 1) throw new Error("DB_POOL_MAX must be a whole number above 0");
  return {
    max,
    idle_timeout: 20,
    connect_timeout: 10,
    connection: {
      application_name: "commons-api",
      statement_timeout: millis(env, "DB_STATEMENT_TIMEOUT_MS", DB_TIMEOUT_DEFAULTS.statementMs),
      idle_in_transaction_session_timeout: millis(env, "DB_IDLE_TX_TIMEOUT_MS", DB_TIMEOUT_DEFAULTS.idleInTransactionMs),
    },
  };
}
