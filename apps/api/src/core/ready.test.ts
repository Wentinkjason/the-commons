// What: GET /api/v1/ready (outside review 2026-12-02, M18): 200 on a migrated database with the name gate open; 503 +
// Retry-After and a fixed sentence when the database doesn't answer, when a migration is missing, when the name gate is
// closed, or with no database; /health stays 200 beside a dead database; a junk cookie or a bearer changes nothing.
// Why: the compose healthcheck and restore.sh asked /health, which never reads the database (bug 7), so a dead
// database or unapplied migrations still read "healthy".
// How to tell it works: `npm test -w apps/api -- ready` passes; before core/ready.ts, /ready was the edge's 404.
// What makes it stale: what core/ready.ts's header says.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { InProcessBus } from "../live/bus.js";
import { expectedMigrations, NOT_READY_DB, NOT_READY_MIGRATIONS, NOT_READY_NAMES, NOT_READY_NO_DB, notReady } from "./ready.js";

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => {
  await close?.();
});

describe("M18: /api/v1/ready reads the database, the migrations and the name gate", () => {
  it("the journal is read: as many migrations as apps/api/drizzle holds", () => {
    expect(expectedMigrations()).toBeGreaterThanOrEqual(13);
  });

  it("200 on a migrated database once the app is ready; a junk cookie or a bearer doesn't change it", async () => {
    const app = buildApp({ db, bus: new InProcessBus() });
    try {
      const res = await app.inject({ method: "GET", url: "/api/v1/ready" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ok: true });
      const junk = await app.inject({ method: "GET", url: "/api/v1/ready", headers: { cookie: "commons_session=x", authorization: "Bearer nope" } });
      expect(junk.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("a dead database: /ready 503 with Retry-After and a fixed sentence (no driver text); /health still 200", async () => {
    const driverError = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432 secret-host"), { code: "ECONNREFUSED" });
    const broken = new Proxy({}, {
      get: (_t, prop) => (typeof prop === "string" && prop !== "then" ? () => { throw driverError; } : undefined),
    }) as unknown as Db;
    const app = buildApp({ db: broken, bus: new InProcessBus() });
    try {
      const ready = await app.inject({ method: "GET", url: "/api/v1/ready" });
      expect(ready.statusCode).toBe(503);
      expect(ready.headers["retry-after"]).toBe("5");
      expect(ready.json()).toMatchObject({ ok: false, error: NOT_READY_DB });
      expect(ready.body).not.toContain("ECONNREFUSED");
      const health = await app.inject({ method: "GET", url: "/api/v1/health" });
      expect(health.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("a migration missing from the database: 503 naming db:migrate", async () => {
    const wanted = expectedMigrations()!;
    expect(await notReady(db, { ready: true }, wanted)).toBeNull();
    expect(await notReady(db, { ready: true }, wanted + 1)).toBe(NOT_READY_MIGRATIONS);
    // The app's own route on a database whose newest migration row is gone (as if db:migrate never ran for it).
    const { db: other, close: closeOther } = await testDb();
    try {
      await other.execute(sql`delete from drizzle.__drizzle_migrations where id = (select max(id) from drizzle.__drizzle_migrations)`);
      const app = buildApp({ db: other, bus: new InProcessBus() });
      try {
        const res = await app.inject({ method: "GET", url: "/api/v1/ready" });
        expect(res.statusCode).toBe(503);
        expect(res.json().error).toBe(NOT_READY_MIGRATIONS);
      } finally {
        await app.close();
      }
    } finally {
      await closeOther();
    }
  }, 60_000);

  it("the name gate still closed: 503 Starting up; no database at all: 503", async () => {
    expect(await notReady(db, { ready: false }, expectedMigrations())).toBe(NOT_READY_NAMES);
    expect(await notReady(undefined, undefined, 1)).toBe(NOT_READY_NO_DB);
    const bare = buildApp();
    try {
      const res = await bare.inject({ method: "GET", url: "/api/v1/ready" });
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toBe(NOT_READY_NO_DB);
    } finally {
      await bare.close();
    }
  });
});
