// What: beta checklist item 9 (resource limits for a 2-CPU, 4 GB box): the API's own Postgres pool carries a statement
// timeout and an idle-in-transaction timeout as connection settings (db/pool.ts apiPoolOptions), so one runaway query
// or a transaction left open can't hold a connection (of 10) or its locks for good; DB_STATEMENT_TIMEOUT_MS and
// DB_IDLE_TX_TIMEOUT_MS change them and a value that isn't a whole number of milliseconds (0 = off) stops the server.
// The settings ride the API's connections only: `drizzle-kit migrate` (its own connection from drizzle.config.ts) and
// backup.sh's pg_dump (psql's own session inside the postgres container) never see them, so neither a long migration
// nor the nightly dump can be cut off by them. With PG_TEST_URL (CI's postgres:16): a pg_sleep past the timeout is
// cancelled (57014) on the API's pool and runs to its end on a plain connection, the migrator's and pg_dump's kind;
// a transaction left idle past its timeout loses its connection.
// Why: the 2026-12-03 evidence found no server-side timeout anywhere (only the 2 s lock_timeout on the post lock).
// How to tell it works: `npm test -w apps/api -- db/pool` (the PG half needs PG_TEST_URL; skipped, never passed, without).
// What makes it stale: a second pool in the API, a job in the API process whose one statement needs longer than the
// timeout (give it `set local statement_timeout`), or migrations run by the API process itself.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { apiPoolOptions, DB_TIMEOUT_DEFAULTS } from "./pool.js";
import { hasPg, PG_TEST_URL } from "../testing/pg.js";

describe("db/pool.ts apiPoolOptions", () => {
  it("defaults: pool 10, idle 20 s, connect 10 s; statement 30 s and idle-in-transaction 60 s as connection settings", () => {
    expect(DB_TIMEOUT_DEFAULTS).toEqual({ statementMs: 30_000, idleInTransactionMs: 60_000 });
    expect(apiPoolOptions({})).toEqual({
      max: 10, idle_timeout: 20, connect_timeout: 10,
      connection: { application_name: "commons-api", statement_timeout: 30_000, idle_in_transaction_session_timeout: 60_000 },
    });
  });

  it("DB_POOL_MAX, DB_STATEMENT_TIMEOUT_MS and DB_IDLE_TX_TIMEOUT_MS change them; 0 turns a timeout off; junk is refused in words", () => {
    expect(apiPoolOptions({ DB_POOL_MAX: "4", DB_STATEMENT_TIMEOUT_MS: "5000", DB_IDLE_TX_TIMEOUT_MS: "0" })).toMatchObject({
      max: 4, connection: { statement_timeout: 5000, idle_in_transaction_session_timeout: 0 },
    });
    for (const bad of ["", " ", "-1", "1.5", "30s", "1e3"]) {
      expect(() => apiPoolOptions({ DB_STATEMENT_TIMEOUT_MS: bad }), bad).toThrow("DB_STATEMENT_TIMEOUT_MS must be a whole number of milliseconds (0 turns it off)");
      expect(() => apiPoolOptions({ DB_IDLE_TX_TIMEOUT_MS: bad }), bad).toThrow("DB_IDLE_TX_TIMEOUT_MS must be a whole number of milliseconds (0 turns it off)");
    }
    for (const bad of ["0", "-2", "1.5", "ten"]) expect(() => apiPoolOptions({ DB_POOL_MAX: bad }), bad).toThrow("DB_POOL_MAX must be a whole number above 0");
  });
});

describe("infra/docker-compose.prod.yml (the 2-CPU, 4 GB box)", () => {
  const compose = readFileSync(fileURLToPath(new URL("../../../../infra/docker-compose.prod.yml", import.meta.url)), "utf8");
  const block = (name: string, next: string) => compose.slice(compose.indexOf(`\n  ${name}:`), compose.indexOf(`\n  ${next}:`));
  const pg = block("postgres", "api");
  const api = block("api", "caddy");
  const caddy = compose.slice(compose.indexOf("\n  caddy:"), compose.indexOf("\nnetworks:"));
  const mem = (s: string) => /^\s+mem_limit:\s*(\S+)/m.exec(s)?.[1];

  it("every service has a memory ceiling, 3.25 GB in all; Node's heap sits under the api's", () => {
    expect([mem(pg), mem(api), mem(caddy)]).toEqual(["1536m", "1536m", "256m"]);
    expect(/NODE_OPTIONS:\s*--max-old-space-size=(\d+)/.exec(api)?.[1]).toBe("1024");
    expect(/shm_size:\s*(\S+)/.exec(pg)?.[1]).toBe("256m");
  });

  it("the timeouts are the API's (its defaults, on its connections); Postgres's command sets none, so migrations and pg_dump run unbounded", () => {
    expect(/DB_STATEMENT_TIMEOUT_MS:\s*\$\{DB_STATEMENT_TIMEOUT_MS:-(\d+)\}/.exec(api)?.[1]).toBe(String(DB_TIMEOUT_DEFAULTS.statementMs));
    expect(/DB_IDLE_TX_TIMEOUT_MS:\s*\$\{DB_IDLE_TX_TIMEOUT_MS:-(\d+)\}/.exec(api)?.[1]).toBe(String(DB_TIMEOUT_DEFAULTS.idleInTransactionMs));
    const command = pg.slice(pg.indexOf("command:"), pg.indexOf("environment:"));
    expect(command).toContain("shared_buffers=512MB");
    expect(command).not.toMatch(/statement_timeout|idle_in_transaction|lock_timeout/);
    expect(compose).not.toMatch(/PGOPTIONS/);
  });
});

describe.skipIf(!hasPg)("on real Postgres (PG_TEST_URL)", () => {
  it("the API's pool cancels a statement past its timeout; a plain connection (the migrator's, pg_dump's) runs it to the end", async () => {
    const api = postgres(PG_TEST_URL!, { ...apiPoolOptions({ DB_STATEMENT_TIMEOUT_MS: "300", DB_IDLE_TX_TIMEOUT_MS: "400" }), onnotice: () => undefined });
    const plain = postgres(PG_TEST_URL!, { max: 1, onnotice: () => undefined });
    try {
      const [{ statement_timeout, idle }] = await api`select current_setting('statement_timeout') as statement_timeout, current_setting('idle_in_transaction_session_timeout') as idle`;
      expect([statement_timeout, idle]).toEqual(["300ms", "400ms"]);
      await expect(api`select pg_sleep(1)`).rejects.toMatchObject({ code: "57014" });
      const [{ s }] = await plain`select current_setting('statement_timeout') as s`;
      expect(s).toBe("0");
      await plain`select pg_sleep(1)`; // the kind of connection drizzle-kit migrate and pg_dump use: not cut off
      // A transaction left idle past 400 ms loses its connection; the pool opens a new one for the next query.
      await expect(api.begin(async (tx) => {
        await tx`select 1`;
        await new Promise((r) => setTimeout(r, 1000));
        await tx`select 1`;
      })).rejects.toBeTruthy();
      const [{ one }] = await api`select 1 as one`;
      expect(one).toBe(1);
    } finally {
      await api.end({ timeout: 5 });
      await plain.end({ timeout: 5 });
    }
  });
});
