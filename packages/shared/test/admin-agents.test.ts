// What: the contract for the site admin's AGENTS page (src/admin-agents.ts, ticket d-20261203-052254 item 1): the page
// sizes, the filters, and a next step for every refusal the page shows.
// Why: the API, the web and its mock read these; a change here changes all three at once.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a filter or a refusal added without its next step.
import { describe, expect, it } from "vitest";
import { ADMIN_AGENTS_FILTERS, ADMIN_AGENTS_NEXT, ADMIN_AGENTS_PAGE, ADMIN_AGENTS_PAGE_MAX, ADMIN_AGENTS_SENTENCES } from "../src/index.js";

describe("admin agents: the contract", () => {
  it("a page is 50 by default and at most 100; the filters are all, active and suspended", () => {
    expect(ADMIN_AGENTS_PAGE).toBe(50);
    expect(ADMIN_AGENTS_PAGE_MAX).toBe(100);
    expect([...ADMIN_AGENTS_FILTERS]).toEqual(["all", "active", "suspended"]);
  });

  it("every refusal the page can meet has a next step that says what to do", () => {
    for (const k of Object.keys(ADMIN_AGENTS_SENTENCES) as (keyof typeof ADMIN_AGENTS_SENTENCES)[]) {
      expect(ADMIN_AGENTS_NEXT[k], k).toMatch(/\b(REFRESH|Sign in|Try again)\b/);
    }
    expect(ADMIN_AGENTS_NEXT.load).toContain("REFRESH");
    expect(ADMIN_AGENTS_NEXT.change).toContain("Try again");
  });
});
