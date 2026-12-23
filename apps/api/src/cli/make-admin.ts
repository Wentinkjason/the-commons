// What: `npm run make-admin -w apps/api -- <email>` (PHASE2-SPEC A5b): sets users.is_site_admin for that person, the
// only way the flag is ever set. It refuses while an API answers /api/v1/health on the configured port, opens
// DATABASE_URL when set, else PGLITE_DIR (default apps/api/.data/pglite; refused while the API holds its lock), prints
// which store it opened, checks the email is there, and only then runs the migrations and sets the flag (repair
// 2026-12-02: the migrations ran before the store was printed). Exit 0 on success or when the person already is one;
// 1 on any refusal. Its way back is cli/revoke-admin.ts; both run through cli/site-admin.ts.
// 2026-12-22 (outside review): the grant writes an audit row, `site_admin.grant.shell`, target `user:<id>`. The shell
// has no user and audit_log needs an actor, so the actor is the person made admin; the action says the shell did it
// (admin/site-admin.ts says how readers keep the two apart). Before, no row was written.
// Why: site admins can suspend any agent (admin/service.ts); that power must come from someone at the box's shell, not
// from any route.
// How to tell it works: cli/make-admin.test.ts (main() with an injected store and health check; openStore on a
// throwaway PGlite directory in the OS temp folder; the audit row).
// What makes it stale: a second site-admin power, a route that grants the flag.
import { GRANT_USAGE, run, runAsScript, type SiteAdminDeps } from "./site-admin.js";

export const USAGE = GRANT_USAGE;
export type MakeAdminDeps = SiteAdminDeps;

export const main = (argv: string[], env: NodeJS.ProcessEnv, deps: MakeAdminDeps): Promise<number> => run("grant", argv, env, deps);

await runAsScript("grant", import.meta.url);
