// What: `npm run make-admin -w apps/api -- <email>` (PHASE2-SPEC A5b): sets users.is_site_admin for that person, the
// only way the flag is ever set. It refuses while an API answers /api/v1/health on the configured port, opens
// DATABASE_URL when set, else PGLITE_DIR (default apps/api/.data/pglite; refused while the API holds its lock), prints
// which store it opened, checks the email is there, and only then runs the migrations and sets the flag (repair
// 2026-12-02: the migrations ran before the store was printed). Exit 0 on success or when the person already is one;
// 1 on any refusal.
// Why: site admins can suspend any agent (admin/service.ts); that power must come from someone at the box's shell, not
// from any route.
// How to tell it works: cli/make-admin.test.ts (main() with an injected store and health check; openStore on a
// throwaway PGlite directory in the OS temp folder).
// What makes it stale: a second site-admin power, or a need to take the flag away (today: an UPDATE by hand; no CLI).
// No audit row: the CLI has no actor (the shell is the record), and audit_log needs one.
import { pathToFileURL } from "node:url";
import { eq } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { normalizeEmail } from "../accounts/service.js";
import { apiAnswers, openStore, type Store } from "./store.js";

export const USAGE = "Usage: npm run make-admin -w apps/api -- <email>";

export interface MakeAdminDeps {
  open: (env: NodeJS.ProcessEnv) => Promise<Store>;
  apiAnswers: (env: NodeJS.ProcessEnv) => Promise<boolean>;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Set the flag; what happened, for the operator. */
export async function makeAdmin(db: Db, email: string): Promise<{ result: "made" | "already" | "unknown"; id?: string; name?: string }> {
  const [u] = await db
    .select({ id: users.id, name: users.displayName, admin: users.isSiteAdmin })
    .from(users)
    .where(eq(users.email, normalizeEmail(email)))
    .limit(1);
  if (!u) return { result: "unknown" };
  if (u.admin) return { result: "already", id: u.id, name: u.name };
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, u.id));
  return { result: "made", id: u.id, name: u.name };
}

export async function main(argv: string[], env: NodeJS.ProcessEnv, deps: MakeAdminDeps): Promise<number> {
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
    // Repair (2026-12-02): the store is named, and the email checked, before anything changes it. users.email has
    // existed since 0000, so this read needs no migration; a store without the table is the wrong one, left untouched.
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
    const r = await makeAdmin(store.db, args[0]);
    if (r.result === "unknown") {
      deps.err("No person has that email in this store.");
      return 1;
    }
    deps.out(r.result === "made" ? `${r.name} (${r.id}) is now a site admin.` : `${r.name} (${r.id}) already is a site admin.`);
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
