// Local dev server with no Docker: the real app (same buildApp as production) on PGlite persisted to disk.
// WHY: Docker/Postgres isn't always available on the dev box, and two people should still be able to sign up and
// chat in a real browser. server.ts (postgres-js + DATABASE_URL) stays the production entry; this one is dev only.
// Data: apps/api/.data/pglite (gitignored; delete the folder to start fresh, or set PGLITE_DIR).
// Migrations: the same drizzle-kit SQL in apps/api/drizzle that tests and production use, applied at startup.
// Listens on 127.0.0.1:3000 (PORT/HOST override), which is where the vite dev proxy sends /api and /ws.
// Works when: `npm run dev:local -w apps/api` then GET http://127.0.0.1:3000/api/v1/health -> {"ok":true}.
// Repair (2026-12-02): holds `<data dir>/commons.lock` while running (db/pglite-lock.ts; a second dev-server or an
// operator CLI on the same directory is refused), and stops through shutdown.ts like server.ts.
// Phase 3 C0a (2026-12-02): CLOCK_OFFSET_MS (milliseconds, may be negative) runs this server's clock ahead or behind
// (points.mjs); refused with NODE_ENV=production or a value that isn't a whole number (core/clock.ts clockFromEnv).
// Files (UPLOADS-SPEC F1a): on by default here, in apps/api/.data/files (FILES_DIR overrides; FILES_ENABLED=0 turns it
// off), with an injected disk probe that reports a half-used disk, so the dev box's own disk never trips a level.
// Models (MODEL-DOCS-SPEC CAD1a): on by default here (MODELS_ENABLED=0 turns it off; models/routes.ts modelsFromEnv).
// Stale when: production moves off postgres-js, or PGlite can't open a data dir written by an older version
// (then wipe .data/pglite).
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildApp } from "./app.js";
import { schema, type Db } from "./db/index.js";
import { lockPgliteDir } from "./db/pglite-lock.js";
import { closeOnSignals } from "./shutdown.js";
import { signupModeFromEnv } from "./beta/config.js";
import type { SignupMode } from "@commons/shared";
import { clockFromEnv, type Clock } from "./core/clock.js";
import { HALF_USED_DISK, type FilesOptions } from "./files/runtime.js";
import { LocalDiskStore } from "./files/local-store.js";
import { modelsFromEnv, type ModelsOptions } from "./models/routes.js";
import { SEAL_KEY_ENV, sealKeyFromEnv } from "./webhooks/seal.js";
import { MCP_OAUTH_ENV, mcpOAuthFromEnv, type McpOAuthOptions } from "./oauth/routes.js";

const apiRoot = fileURLToPath(new URL("..", import.meta.url));
const dataDir = process.env.PGLITE_DIR ?? fileURLToPath(new URL("../.data/pglite", import.meta.url));
const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

mkdirSync(dataDir, { recursive: true });
// Repair (2026-12-02): hold the directory's lock while running, so make-admin (and A8's convert) refuse to open it
// behind our back whatever port their shell names; PGlite itself doesn't stop a second process (db/pglite-lock.ts).
let releaseLock: () => void;
try {
  releaseLock = lockPgliteDir(dataDir, "dev-server");
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
process.on("exit", () => releaseLock());
const client = new PGlite(dataDir);
const pg = drizzle(client, { schema });
await migrate(pg, { migrationsFolder });

// Closed beta gate (2026-12-02): unset SIGNUP_MODE means open here (dev); SIGNUP_MODE=invite tries the gate locally.
let signupMode: SignupMode;
try {
  signupMode = signupModeFromEnv(process.env.SIGNUP_MODE, "open");
} catch (err) {
  console.error((err as Error).message);
  await client.close().catch(() => undefined);
  releaseLock();
  process.exit(1);
}
// PHASE3-SPEC C0a: CLOCK_OFFSET_MS moves this server's clock (Phase 3's points.mjs runs the site days ahead); unset is the
// real time. Refused under NODE_ENV=production, and a value that isn't a whole number stops the server (core/clock.ts).
let clock: Clock;
try {
  clock = clockFromEnv(process.env);
} catch (err) {
  console.error((err as Error).message);
  await client.close().catch(() => undefined);
  releaseLock();
  process.exit(1);
}
// Files: on unless FILES_ENABLED is 0 or false; the folder is apps/api/.data/files (gitignored) or FILES_DIR.
const filesOff = ["0", "false"].includes(process.env.FILES_ENABLED?.trim().toLowerCase() ?? "");
const filesDir = process.env.FILES_DIR?.trim() || fileURLToPath(new URL("../.data/files", import.meta.url));
const files: FilesOptions | undefined = filesOff
  ? undefined
  : { store: new LocalDiskStore(filesDir), disk: { probe: async () => HALF_USED_DISK } };
// Models: on unless MODELS_ENABLED is 0 or false (a value that can't be read stops the server, as server.ts does).
let models: ModelsOptions;
try {
  models = modelsFromEnv(process.env, true, dataDir); // the disk levels read the PGlite folder's filesystem
} catch (err) {
  console.error((err as Error).message);
  await client.close().catch(() => undefined);
  releaseLock();
  process.exit(1);
}
// Webhooks (WEBHOOK-SPEC W1): off unless WEBHOOK_SEAL_KEY is set (64 hex: `openssl rand -hex 32`), as on the box; a
// malformed one stops the server. PUBLIC_ORIGIN, when set, is this site for the address rule "That address is this site".
let sealKey: Buffer | undefined;
try {
  sealKey = sealKeyFromEnv(process.env[SEAL_KEY_ENV]);
} catch (err) {
  console.error((err as Error).message);
  await client.close().catch(() => undefined);
  releaseLock();
  process.exit(1);
}
// Operations (2026-12-05): PGlite has no database size to read; the disk is the PGlite folder's (or OPS_DISK_PATH's);
// BACKUP_STATUS_DIR as on the box (unset here: the page says the backup is not visible from the API).
const operations = {
  machine: { diskPath: process.env.OPS_DISK_PATH?.trim() || dataDir, backupDir: process.env.BACKUP_STATUS_DIR?.trim() || undefined },
};
// MCP OAuth (2026-12-17): off unless MCP_OAUTH=on (oauth/routes.ts); here http loopback redirect URIs are accepted too.
let mcpOAuth: McpOAuthOptions | undefined;
try {
  mcpOAuth = mcpOAuthFromEnv(process.env[MCP_OAUTH_ENV], true);
} catch (err) {
  console.error((err as Error).message);
  await client.close().catch(() => undefined);
  releaseLock();
  process.exit(1);
}
const app = buildApp({
  db: pg as unknown as Db, signupMode, clock, files, models, webhooks: { sealKey }, publicOrigin: process.env.PUBLIC_ORIGIN || undefined,
  operations,
  // The terms gate (2026-12-06): on in production always (server.ts); here only with TERMS_GATE=on, so the browser checks
  // written before it keep signing up as they do (e2e/terms-and-delete.mjs turns it on).
  termsGate: process.env.TERMS_GATE === "on",
  mcpOAuth,
});
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";

// app.close() (its onClose hooks: the audit summaries' last flush), then PGlite (flushes to disk), then the lock.
closeOnSignals(app, {
  after: async () => {
    await client.close().catch(() => undefined);
    releaseLock();
  },
});

try {
  await app.listen({ port, host });
  app.log.info({ dataDir: dataDir.replace(apiRoot, ""), migrationsFolder }, "dev:local on PGlite");
} catch (err) {
  app.log.error(err);
  await client.close().catch(() => undefined);
  releaseLock();
  process.exit(1);
}
