// What: the one run of both site-admin shell commands, make-admin (grant) and revoke-admin (take away). It refuses
// while an API answers /api/v1/health on the configured port, opens the store (cli/store.ts: DATABASE_URL when set, else
// PGLITE_DIR, refused while the API holds its lock), prints which store it opened, checks the email is there, and only
// then runs the migrations and changes the flag through admin/site-admin.ts (one UPDATE and one audit row). Exit 0 on a
// change or when there was nothing to change; 1 on any refusal, the last-admin refusal included.
// Why: the two commands must open, guard and word things the same way; one place, so they can't drift.
// How to tell it works: cli/make-admin.test.ts, cli/revoke-admin.test.ts (main() with an injected store and health check).
// What makes it stale: a third flag command, or a change to how the API picks its store or port.
import { pathToFileURL } from "node:url";
import { eq } from "drizzle-orm";
import { users } from "../db/schema.js";
import { normalizeEmail } from "../accounts/service.js";
import { grantSiteAdmin, revokeSiteAdmin } from "../admin/site-admin.js";
import { apiAnswers, openStore, type Store } from "./store.js";

export interface SiteAdminDeps {
  open: (env: NodeJS.ProcessEnv) => Promise<Store>;
  apiAnswers: (env: NodeJS.ProcessEnv) => Promise<boolean>;
  out: (line: string) => void;
  err: (line: string) => void;
}

export const GRANT_USAGE = "Usage: npm run make-admin -w apps/api -- <email>";
export const REVOKE_USAGE = "Usage: npm run revoke-admin -w apps/api -- <email> [--last]";
export const LAST_FLAG = "--last";

/** "They keep their session": what a revoke means for someone signed in, said where the operator reads it. */
export const REVOKE_TAKES_EFFECT =
  "Their next request to an admin route is refused; they stay signed in as an ordinary member. An admin page already open shows its links until it reloads.";

export async function run(mode: "grant" | "revoke", argv: string[], env: NodeJS.ProcessEnv, deps: SiteAdminDeps): Promise<number> {
  const args = argv.filter((a) => a !== "--");
  const flags = args.filter((a) => a.startsWith("--"));
  const rest = args.filter((a) => !a.startsWith("--"));
  const allowLast = mode === "revoke" && flags.length === 1 && flags[0] === LAST_FLAG;
  const flagsOk = flags.length === 0 || allowLast;
  if (!flagsOk || rest.length !== 1 || !rest[0].includes("@")) {
    deps.err(mode === "grant" ? GRANT_USAGE : REVOKE_USAGE);
    return 1;
  }
  const email = rest[0];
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
      known = (await store.db.select({ id: users.id }).from(users).where(eq(users.email, normalizeEmail(email))).limit(1)).length > 0;
    } catch {
      deps.err("That store has no users table (is it the right store?). Nothing was changed.");
      return 1;
    }
    if (!known) {
      deps.err("No person has that email in this store.");
      return 1;
    }
    await store.migrate();
    const r = mode === "grant" ? await grantSiteAdmin(store.db, email) : await revokeSiteAdmin(store.db, email, { allowLast });
    if (r.result === "unknown") {
      deps.err("No person has that email in this store.");
      return 1;
    }
    const who = `${r.name} (${r.id})`;
    switch (r.result) {
      case "made":
        deps.out(`${who} is now a site admin.`);
        return 0;
      case "already":
        deps.out(`${who} already is a site admin.`);
        return 0;
      case "not":
        deps.out(`${who} is not a site admin. Nothing was changed.`);
        return 0;
      case "last":
        deps.err(
          `${who} is the last site admin. Without one, nobody can open the admin pages until make-admin is run here again. ` +
            `Nothing was changed. To take it away anyway, add ${LAST_FLAG}.`,
        );
        return 1;
      case "taken":
        deps.out(`${who} is no longer a site admin. ${REVOKE_TAKES_EFFECT}`);
        if (r.adminsLeft === 0) deps.out("There is now no site admin. make-admin gives the flag to someone again.");
        return 0;
    }
  } finally {
    await store.close();
  }
}

/** Run as a script: `mode` from the command's own file (make-admin.ts, revoke-admin.ts). */
export async function runAsScript(mode: "grant" | "revoke", moduleUrl: string): Promise<void> {
  if (!process.argv[1] || moduleUrl !== pathToFileURL(process.argv[1]).href) return;
  process.exitCode = await run(mode, process.argv.slice(2), process.env, {
    open: openStore,
    apiAnswers: (env) => apiAnswers(env),
    out: (l) => console.log(l),
    err: (l) => console.error(l),
  });
}
