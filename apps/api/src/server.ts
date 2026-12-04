// Production entry: the app on Postgres (DATABASE_URL, postgres-js), listening on 0.0.0.0:PORT (default 3000).
// Repair (2026-12-02): SIGTERM/SIGINT close the app before exiting (shutdown.ts), so its onClose hooks run and the
// open audit-summary window is written (PHASE2-SPEC A5b); before, a container stop dropped it.
// Works when: the compose stack's /api/v1/health answers, and a stop logs "shutting down".
// Stale when: the store moves off postgres-js, or another entry point appears (it needs closeOnSignals too).
// Files (UPLOADS-SPEC F1a): FILES_ENABLED (default off; 1 or true turns it on) with FILES_DIR (the folder, required when
// on) and FILES_SITE_MAX_BYTES (optional); a value that can't be read stops the server (files/runtime.ts filesFromEnv).
// Models (MODEL-DOCS-SPEC CAD1a): MODELS_ENABLED, default off here (1 or true turns it on); a value that can't be read
// stops the server (models/routes.ts modelsFromEnv). Off: every model route is the plain 404.
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { buildApp } from "./app.js";
import { schema } from "./db/index.js";
import { closeOnSignals } from "./shutdown.js";
import { signupModeFromEnv } from "./beta/config.js";
import type { SignupMode } from "@commons/shared";
import { filesFromEnv, type FilesOptions } from "./files/runtime.js";
import { modelsFromEnv, type ModelsOptions } from "./models/routes.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
// Outside review 2026-12-02, H3: the pool is set here, not left to postgres-js defaults (10, idle connections kept for
// good, 30 s to connect). DB_POOL_MAX raises it; a value that is not a whole number above 0 stops the server rather than
// guess. Idle connections go after 20 s; a connect that takes 10 s fails rather than queueing every request behind it.
const poolMax = Number(process.env.DB_POOL_MAX ?? 10);
if (!Number.isInteger(poolMax) || poolMax < 1) {
  console.error("DB_POOL_MAX must be a whole number above 0");
  process.exit(1);
}
const client = postgres(url, { max: poolMax, idle_timeout: 20, connect_timeout: 10 });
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
const port = Number(process.env.PORT ?? 3000);
const app = buildApp({ db, signupMode, files, models });
closeOnSignals(app, { after: () => client.end({ timeout: 5 }) });
app.listen({ port, host: "0.0.0.0" }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
