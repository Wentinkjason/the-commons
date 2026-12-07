// What: `npm run reset-code -w apps/api -- <email>` (review B-11, 2026-12-06): a password reset code for any account,
// made at the box's shell, printed once. The one way to make a site admin's code: /admin refuses another admin's
// account (accounts/reset.ts makeResetCodeNoticed, 403 resetCodeAdmin), so one admin can't take over another. Like
// make-admin: it refuses while an API answers /api/v1/health on the configured port, opens DATABASE_URL when set, else
// PGLITE_DIR, prints which store it opened, checks the email is there, and only then runs the migrations and makes the
// code (good for 24 hours, once; the person's unused codes go first). The person's bell says a code was made
// (`account.reset_code`), as from /admin. created_by is NULL and no audit row is written: the shell is the record.
// Exit 0 with the code printed; 1 on any refusal.
// Why: an admin locked out needs a way back that no other admin holds; the shell already holds make-admin's power.
// How to tell it works: cli/reset-code.test.ts (main() with an injected store and health check).
// What makes it stale: an email service (the code could then go by mail), a second kind of site admin.
import { pathToFileURL } from "node:url";
import { eq } from "drizzle-orm";
import { users } from "../db/schema.js";
import { normalizeEmail } from "../accounts/service.js";
import { makeResetCodeNoticed } from "../accounts/reset.js";
import { apiAnswers, openStore, type Store } from "./store.js";

export const USAGE = "Usage: npm run reset-code -w apps/api -- <email>";

export interface ResetCodeDeps {
  open: (env: NodeJS.ProcessEnv) => Promise<Store>;
  apiAnswers: (env: NodeJS.ProcessEnv) => Promise<boolean>;
  out: (line: string) => void;
  err: (line: string) => void;
  now?: () => number;
}

export async function main(argv: string[], env: NodeJS.ProcessEnv, deps: ResetCodeDeps): Promise<number> {
  const args = argv.filter((a) => a !== "--");
  if (args.length !== 1 || !args[0].includes("@")) {
    deps.err(USAGE);
    return 1;
  }
  if (await deps.apiAnswers(env)) {
    deps.err("An API is answering /api/v1/health on the configured port. Stop it first, then run this again.");
    return 1;
  }
  let store: Store;
  try {
    store = await deps.open(env);
  } catch (e) {
    deps.err(`Couldn't open the store: ${(e as Error).message}`);
    return 1;
  }
  try {
    deps.out(`Store: ${store.describe}`);
    let known: boolean;
    try {
      known = (await store.db.select({ id: users.id }).from(users).where(eq(users.email, normalizeEmail(args[0]))).limit(1)).length > 0;
    } catch {
      deps.err("That store has no users table (is it the right store?). Nothing was changed.");
      return 1;
    }
    if (!known) {
      deps.err("No person has that email in this store.");
      return 1;
    }
    await store.migrate();
    const { made } = await makeResetCodeNoticed(store.db, null, args[0], (deps.now ?? Date.now)());
    deps.out(`Reset code for ${made.user.name} (${made.user.email}), good once until ${made.expiresAt}:`);
    deps.out(made.code);
    deps.out("Give it to them directly; they type it on /reset with their email and a new password.");
    return 0;
  } finally {
    await store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), process.env, {
    open: openStore,
    apiAnswers: (env) => apiAnswers(env),
    out: (l) => console.log(l),
    err: (l) => console.error(l),
  });
}
