// Local dev server with no Docker: the real app (same buildApp as production) on PGlite persisted to disk.
// WHY: Docker/Postgres isn't always available on the dev box, and two people should still be able to sign up and
// chat in a real browser. server.ts (postgres-js + DATABASE_URL) stays the production entry; this one is dev only.
// Data: apps/api/.data/pglite (gitignored; delete the folder to start fresh, or set PGLITE_DIR).
// Migrations: the same drizzle-kit SQL in apps/api/drizzle that tests and production use, applied at startup.
// Listens on 127.0.0.1:3000 (PORT/HOST override), which is where the vite dev proxy sends /api and /ws.
// Works when: `npm run dev:local -w apps/api` then GET http://127.0.0.1:3000/api/v1/health -> {"ok":true}.
// Stale when: production moves off postgres-js, or PGlite can't open a data dir written by an older version
// (then wipe .data/pglite).
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildApp } from "./app.js";
import { schema, type Db } from "./db/index.js";

const apiRoot = fileURLToPath(new URL("..", import.meta.url));
const dataDir = process.env.PGLITE_DIR ?? fileURLToPath(new URL("../.data/pglite", import.meta.url));
const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

mkdirSync(dataDir, { recursive: true });
const client = new PGlite(dataDir);
const pg = drizzle(client, { schema });
await migrate(pg, { migrationsFolder });

const app = buildApp({ db: pg as unknown as Db });
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, "shutting down");
  await app.close().catch(() => undefined);
  await client.close().catch(() => undefined); // flushes PGlite to disk
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ port, host });
  app.log.info({ dataDir: dataDir.replace(apiRoot, ""), migrationsFolder }, "dev:local on PGlite");
} catch (err) {
  app.log.error(err);
  await client.close().catch(() => undefined);
  process.exit(1);
}
