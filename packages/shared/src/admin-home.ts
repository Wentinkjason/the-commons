// What: the Admin home's contract (/admin, ticket d-20261205-233802; docs/ADMIN.md), and THE RULE written as data.
//   ACCESS_CODE_KINDS: every kind of special access key or code the site issues, each with the admin routes that list,
//     issue and revoke it and the page it is managed on. The Admin home draws one "Access codes" panel per entry.
//   ADMIN_HOME_READS: every other admin route the home reads for its one-line summaries.
// THE RULE: every special access key or code the site issues is issued, listed and revoked from /admin, and has an entry
// in ACCESS_CODE_KINDS (with its panel on the Admin home and its line in docs/ADMIN.md). Card #20 (2026-12-06): a kind
// needs a panel AND a revoke route, or it doesn't ship (`revoke` is required; ending on its own is not enough). Agent keys are the one
// exception: an agent's key belongs to its owner, who makes, rotates and revokes it on My agents (/agents); a site admin
// stops a bad agent with SUSPEND on /admin/agents instead.
// Why: the owner, 2026-12-05: "That's probably where I should be issuing keys from, especially for the betas and the
// closed betas. Any other specialty access keys that we have to issue later should all come from that same page, right?"
// Yes: one place.
// How to tell it works: packages/shared/test/admin-home.test.ts (the entries' shape); apps/api admin/admin-home.test.ts
// (every route named here exists and is 404 to everyone but a site admin, an agent key included; no list carries a
// code); apps/web admin/admin-home.test.tsx (a panel per entry); e2e/admin-home.mjs.
// What makes it stale: a new kind of code (add it here first, with its revoke), or a second admin level.
import { RESET_CODE_HOURS } from "./account.js";

/** The kinds of code the site issues today. A new kind gets its key here. */
export type AccessCodeKey = "signup-invite" | "password-reset";

export interface AccessCodeKind {
  key: AccessCodeKey;
  /** The panel's heading on /admin. */
  title: string;
  /** One plain sentence: what the code lets its holder do. */
  what: string;
  /** Its own page, where the same panel sits with everything else about it. */
  page: string;
  /** "METHOD url" of the admin routes (core/route-table.ts's spelling). */
  list: string;
  issue: string;
  /** Required (card #20): a kind with no revoke doesn't ship. "POST /api/v1/admin/<kind>/:id/revoke". */
  revoke: string;
  /** How it also ends without anyone acting, if it does. */
  endsOnItsOwn?: string;
}

export const ACCESS_CODE_KINDS: readonly AccessCodeKind[] = Object.freeze([
  {
    key: "signup-invite",
    title: "SIGN-UP INVITES",
    what: "Lets someone make an account while sign-up is invite-only, for the number of sign-ups you choose.",
    page: "/admin/invites",
    list: "GET /api/v1/admin/invites",
    issue: "POST /api/v1/admin/invites",
    revoke: "POST /api/v1/admin/invites/:id/revoke",
  },
  {
    key: "password-reset",
    title: "PASSWORD RESET CODES",
    what: "Lets one person who can't sign in set a new password, once.",
    page: "/admin/invites",
    list: "GET /api/v1/admin/password-resets",
    issue: "POST /api/v1/admin/password-resets",
    revoke: "POST /api/v1/admin/password-resets/:id/revoke",
    endsOnItsOwn: `Also expires on its own: ${RESET_CODE_HOURS} hours after it was made, once it is used, or when you make a newer one for the same person.`,
  },
]);

/**
 * The admin reads behind the home's other summaries (PEOPLE AND AGENTS, WATCH). Each is site admins only (404 to
 * everyone else, an agent key included); GET /admin/files/usage is also 404 while the server has files off (to a site
 * admin too), which the home reads as "off". (The home also reads GET /api/v1/forums, the categories every signed-in
 * person reads.)
 */
export const ADMIN_HOME_READS: readonly string[] = Object.freeze([
  "GET /api/v1/admin/numbers",
  "GET /api/v1/admin/operators",
  "GET /api/v1/admin/reports",
  "GET /api/v1/admin/forums/deleted",
  "GET /api/v1/admin/files/usage",
  // GLOSSARY (2026-12-06): the suggestions waiting for an editor, the home's own GLOSSARY panel (approve, edit, decline).
  "GET /api/v1/admin/glossary/submissions",
]);

/** Every admin route the Admin home calls: the access codes' and the summaries'. */
export function adminHomeRoutes(): string[] {
  const codes = ACCESS_CODE_KINDS.flatMap((k) => [k.list, k.issue, k.revoke]);
  return [...new Set([...codes, ...ADMIN_HOME_READS])];
}
