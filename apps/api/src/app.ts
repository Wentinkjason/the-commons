// The app factory. server.ts listens; tests call buildApp() and inject requests without a port.
// The database is passed in (postgres-js in server.ts, in-memory PGlite in tests) so nothing here opens a socket.
// Without a db, only /health is served (smoke tests, container healthchecks before the DB is reachable).
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { API_VERSION } from "@commons/shared";
import type { Db } from "./db/index.js";
import { accountsPlugin } from "./accounts/routes.js";
import type { LoginLimiter } from "./accounts/rate-limit.js";

export interface BuildAppOptions {
  db?: Db;
  /** Override for tests; default is 10 tries / 15 min per IP+email. */
  loginLimiter?: LoginLimiter;
  /** Trust X-Forwarded-For (set when running behind Caddy). Default: env TRUST_PROXY=1. */
  trustProxy?: boolean;
}

export function buildApp(opts: BuildAppOptions = {}) {
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test" && !process.env.VITEST,
    trustProxy: opts.trustProxy ?? process.env.TRUST_PROXY === "1",
  });

  app.get("/api/v1/health", async () => ({ ok: true, version: API_VERSION }));

  if (opts.db) {
    app.register(cookie);
    app.register(accountsPlugin, { db: opts.db, limiter: opts.loginLimiter });
  }

  return app;
}
