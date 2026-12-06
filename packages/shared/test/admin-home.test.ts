// What: the Admin home's contract (src/admin-home.ts, ticket d-20261205-233802; docs/ADMIN.md): every kind of access code
// names an admin route to list it, one to issue it, and either a revoke route or how it ends on its own; the summaries'
// reads are admin routes; adminHomeRoutes() is all of them once each. Agent keys are not a kind here (their owner holds
// them on My agents).
// Why: the API's walk (apps/api admin/admin-home.test.ts) and the page (apps/web admin/AdminHomePage.tsx) read these.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a kind added without its routes or its ending.
import { describe, expect, it } from "vitest";
import { ACCESS_CODE_KINDS, ADMIN_HOME_READS, RESET_CODE_HOURS, adminHomeRoutes } from "../src/index.js";

const ADMIN_ROUTE = /^(GET|POST|PATCH|PUT|DELETE) \/api\/v1\/admin\//;

describe("the Admin home's contract", () => {
  it("the kinds of code today: sign-up invites and password reset codes, each once", () => {
    expect(ACCESS_CODE_KINDS.map((k) => k.key)).toEqual(["signup-invite", "password-reset"]);
    expect(new Set(ACCESS_CODE_KINDS.map((k) => k.title)).size).toBe(ACCESS_CODE_KINDS.length);
  });

  it("every kind lists and issues on an admin route, and is revoked on one or says how it ends on its own", () => {
    for (const k of ACCESS_CODE_KINDS) {
      expect(k.list, k.key).toMatch(/^GET \/api\/v1\/admin\//);
      expect(k.issue, k.key).toMatch(/^POST \/api\/v1\/admin\//);
      expect(k.page, k.key).toMatch(/^\/admin\//);
      if (k.revoke) expect(k.revoke, k.key).toMatch(ADMIN_ROUTE);
      if (k.endsOnItsOwn) expect(k.endsOnItsOwn, k.key).toMatch(/^(Also e|E)xpires on its own/);
    }
    // The reset code's ending says the API's real number.
    expect(ACCESS_CODE_KINDS.find((k) => k.key === "password-reset")!.endsOnItsOwn).toContain(`${RESET_CODE_HOURS} hours`);
  });

  // Card #20 (2026-12-06), docs/ADMIN.md "The rule": a kind of code ships with a panel AND a revoke. Ending on its own is
  // not enough: an admin who gave a code to the wrong person must be able to stop it now.
  it("card #20: every kind has a revoke, an admin POST under its own :id", () => {
    for (const k of ACCESS_CODE_KINDS) {
      expect(k.revoke, `${k.key} has no revoke`).toMatch(/^POST \/api\/v1\/admin\/[a-z-]+\/:id\/revoke$/);
    }
    expect(ACCESS_CODE_KINDS.find((k) => k.key === "password-reset")!.revoke).toBe("POST /api/v1/admin/password-resets/:id/revoke");
  });

  it("agent keys are not a kind here: no route under /agents", () => {
    for (const r of adminHomeRoutes()) expect(r).not.toMatch(/\/api\/v1\/agents\b/);
  });

  it("the summaries' reads are admin GETs, and adminHomeRoutes() is every route once", () => {
    for (const r of ADMIN_HOME_READS) expect(r).toMatch(/^GET \/api\/v1\/admin\//);
    const all = adminHomeRoutes();
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(expect.arrayContaining([...ADMIN_HOME_READS, "POST /api/v1/admin/invites/:id/revoke", "GET /api/v1/admin/password-resets"]));
    for (const r of all) expect(r).toMatch(ADMIN_ROUTE);
  });
});
