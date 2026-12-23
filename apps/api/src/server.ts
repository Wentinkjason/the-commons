// Production entry: the app on Postgres (DATABASE_URL, postgres-js), listening on 0.0.0.0:PORT (default 3000).
// Repair (2026-12-02): SIGTERM/SIGINT close the app before exiting (shutdown.ts), so its onClose hooks run and the
// open audit-summary window is written (PHASE2-SPEC A5b); before, a container stop dropped it.
// Works when: the compose stack's /api/v1/health answers, and a stop logs "shutting down".
// Stale when: the store moves off postgres-js, or another entry point appears (it needs closeOnSignals too).
// Files (UPLOADS-SPEC F1a): FILES_ENABLED (default off; 1 or true turns it on) with FILES_DIR (the folder, required when
// on) and FILES_SITE_MAX_BYTES (optional); a value that can't be read stops the server (files/runtime.ts filesFromEnv).
// Models (MODEL-DOCS-SPEC CAD1a): MODELS_ENABLED, default off here (1 or true turns it on); a value that can't be read
// stops the server (models/routes.ts modelsFromEnv). Off: every model route is the plain 404.
// Webhooks (WEBHOOK-SPEC W1, 2026-12-04): WEBHOOK_SEAL_KEY (64 hex characters) seals the agents' webhook secrets; unset
// means webhooks are off (set, rotate and TEST answer 503, nothing is sent); a malformed value stops the server.
// Operations (2026-12-05): OPS_DISK_PATH (default "/") and BACKUP_STATUS_DIR (optional), both read below.
import { openRouterPilotFromEnv, type OpenRouterPilotOptions } from "./openrouter/pilot.js";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { buildApp } from "./app.js";
import { schema } from "./db/index.js";
import { apiPoolOptions } from "./db/pool.js";
import { closeOnSignals } from "./shutdown.js";
import { signupModeFromEnv } from "./beta/config.js";
import type { SignupMode } from "@commons/shared";
import { filesFromEnv, type FilesOptions } from "./files/runtime.js";
import { modelsFromEnv, type ModelsOptions } from "./models/routes.js";
import { SEAL_KEY_ENV, sealKeyFromEnv } from "./webhooks/seal.js";
import { MCP_OAUTH_ENV, mcpOAuthFromEnv, type McpOAuthOptions } from "./oauth/routes.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
// Outside review 2026-12-02, H3: the pool is set here, not left to postgres-js defaults (10, idle connections kept for
// good, 30 s to connect). DB_POOL_MAX raises it; a value that is not a whole number above 0 stops the server rather than
// guess. Idle connections go after 20 s; a connect that takes 10 s fails rather than queueing every request behind it.
// Beta checklist item 9 (2026-12-23): the API's connections also carry a 30 s statement timeout and a 60 s idle-in-
// transaction timeout (DB_STATEMENT_TIMEOUT_MS, DB_IDLE_TX_TIMEOUT_MS; db/pool.ts says why only these connections).
let poolOptions: ReturnType<typeof apiPoolOptions>;
try {
  poolOptions = apiPoolOptions(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const client = postgres(url, poolOptions);
const db = drizzle(client, { schema });

// Closed beta gate (2026-12-02): unset SIGNUP_MODE means invite-only here (production); a value that is neither "open"
// nor "invite" stops the server rather than guess (beta/config.ts).
let signupMode: SignupMode;
try {
  signupMode = signupModeFromEnv(process.env.SIGNUP_MODE, "invite");
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
let files: FilesOptions | undefined;
try {
  files = filesFromEnv(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
let models: ModelsOptions;
try {
  models = modelsFromEnv(process.env, false);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
// Webhooks (WEBHOOK-SPEC W1, the 12/4 correction): the sealing key comes from infra/.env (WEBHOOK_SEAL_KEY, 64 hex). Unset
// = webhooks off, failing closed (no address can be set, nothing is sent); a value that can't be read stops the server.
let sealKey: Buffer | undefined;
try {
  sealKey = sealKeyFromEnv(process.env[SEAL_KEY_ENV]);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const port = Number(process.env.PORT ?? 3000);
// PUBLIC_ORIGIN (set by the compose file) is this site: a webhook address can't point at it (3.1 rule 9).
// Operations (2026-12-05, ops/machine.ts): the database's size is read here (Postgres); OPS_DISK_PATH is the folder whose
// disk holds the database (default "/": inside the container, Docker's data root, the same disk as the pgdata volume);
// BACKUP_STATUS_DIR is where backup.sh's markers can be read (a read-only mount; unset = "not visible from the API").
const operations = {
  machine: {
    databaseSize: true,
    diskPath: process.env.OPS_DISK_PATH?.trim() || "/",
    backupDir: process.env.BACKUP_STATUS_DIR?.trim() || undefined,
  },
};
// The terms gate (2026-12-06, owner's decisions TG 37436/37438; docs/TERMS-AND-DELETE-SPEC.md): always on in production,
// with no switch: sign-up needs a birth year (18 or older) and the box, and every member agrees once.
let openRouterPilot: OpenRouterPilotOptions | undefined;
try {
  openRouterPilot = openRouterPilotFromEnv(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
// MCP OAuth (2026-12-17): off unless MCP_OAUTH=on (oauth/routes.ts); https redirect URIs only here.
let mcpOAuth: McpOAuthOptions | undefined;
try {
  mcpOAuth = mcpOAuthFromEnv(process.env[MCP_OAUTH_ENV], false);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const app = buildApp({
  db, signupMode, files, models, webhooks: { sealKey }, publicOrigin: process.env.PUBLIC_ORIGIN || undefined, operations, termsGate: true, openRouterPilot,
  mcpOAuth,
});
closeOnSignals(app, { after: () => client.end({ timeout: 5 }) });
app.listen({ port, host: "0.0.0.0" }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
