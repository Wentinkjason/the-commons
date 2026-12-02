// The app factory. server.ts listens; tests call buildApp() and inject requests without a port.
// The database is passed in (postgres-js in server.ts, in-memory PGlite in tests) so nothing here opens a socket.
// Without a db, only /health is served (smoke tests, container healthchecks before the DB is reachable).
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import { API_VERSION } from "@commons/shared";
import type { Db } from "./db/index.js";
import { edgeServerOptions, installEdge } from "./core/edge.js";
import { accountsPlugin } from "./accounts/routes.js";
import type { LoginLimiter } from "./accounts/rate-limit.js";
import { InProcessBus, type EventBus } from "./live/bus.js";
import { livePlugin } from "./live/hub.js";
import { roomsPlugin } from "./rooms/routes.js";
import { chatPlugin } from "./chat/routes.js";
import { dmsPlugin } from "./dms/routes.js";
import { notificationsPlugin } from "./notifications/routes.js";

export interface BuildAppOptions {
  db?: Db;
  /** Override for tests; default is 10 tries / 15 min per IP+email. */
  loginLimiter?: LoginLimiter;
  /** Trust X-Forwarded-For (set when running behind Caddy). Default: env TRUST_PROXY=1. */
  trustProxy?: boolean;
  /** Live-event fan-out. Default: one in-process bus per app (see live/bus.ts for the multi-process plan). */
  bus?: EventBus;
}

export function buildApp(opts: BuildAppOptions = {}) {
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test" && !process.env.VITEST,
    trustProxy: opts.trustProxy ?? process.env.TRUST_PROXY === "1",
    ...edgeServerOptions(),
  });
  // First, so every route below (health included) gets the one error handler, the 404 and the text guard.
  installEdge(app);

  app.get("/api/v1/health", async () => ({ ok: true, version: API_VERSION }));

  if (opts.db) {
    const ctx = { db: opts.db, bus: opts.bus ?? new InProcessBus() };
    app.register(cookie);
    app.register(websocket, { options: { maxPayload: 64 * 1024 } });
    app.register(accountsPlugin, { db: opts.db, limiter: opts.loginLimiter, bus: ctx.bus });
    app.register(roomsPlugin, ctx);
    app.register(chatPlugin, ctx);
    app.register(dmsPlugin, ctx); // S4 fills it
    app.register(notificationsPlugin, ctx); // S5 fills it
    app.register(livePlugin, ctx);
    app.addHook("onClose", async () => ctx.bus.close());
  }

  return app;
}
