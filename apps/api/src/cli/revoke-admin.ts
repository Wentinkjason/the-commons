// What: `npm run revoke-admin -w apps/api -- <email> [--last]` (outside review, approved 2026-12-07): takes
// users.is_site_admin away from that person, make-admin's way back. The same guards as make-admin (cli/site-admin.ts:
// refused while an API answers /api/v1/health, the store printed and the email checked before migrations), and one
// audit row, `site_admin.revoke.shell`, target `user:<id>`, the actor the person it was taken from (admin/site-admin.ts
// says why). It refuses the last site admin, in words, unless --last. Exit 0 on a change or when the person wasn't one;
// 1 on any refusal.
// Their sessions: nothing is ended. Every admin gate reads the flag from the database on each request (beta/routes.ts
// siteAdminGate, admin/service.ts requireSiteAdmin, and the other access.ts readers), and a write's gate reads it again
// once its body is in, so their very next admin request is the member's 404 on the session they already hold.
// Why: before, the flag came off only by an UPDATE by hand, with no record.
// How to tell it works: cli/revoke-admin.test.ts.
// What makes it stale: a cache of the flag in the API, a route that revokes, a second admin level.
import { REVOKE_USAGE, run, runAsScript, type SiteAdminDeps } from "./site-admin.js";

export const USAGE = REVOKE_USAGE;

export const main = (argv: string[], env: NodeJS.ProcessEnv, deps: SiteAdminDeps): Promise<number> => run("revoke", argv, env, deps);

await runAsScript("revoke", import.meta.url);
