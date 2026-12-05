// What: the OPERATIONS contract's fixed parts (src/operations.ts): every counted page has a label and a name the API's
// counter table accepts (lowercase letters only), the time scale only rises, every measure is one sentence, the doors
// are the four the API counts.
// Why: the API names its daily counters `page:<page>` under a CHECK of [a-z_:]; the page prints every sentence as is.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a page, a door or a measure added.
import { describe, expect, it } from "vitest";
import { AGENT_DOORS, COUNTED_PAGES, COUNTED_PAGE_LABELS, OPERATIONS_MEASURES, OPS_TIME_STEPS_MS } from "../src/index.js";

describe("operations contract", () => {
  it("pages, doors, the time scale and the sentences", () => {
    for (const p of COUNTED_PAGES) {
      expect(p).toMatch(/^[a-z]+$/);
      expect(`page:${p}`).toMatch(/^[a-z_:]{1,40}$/);
      expect(COUNTED_PAGE_LABELS[p]).toBeTruthy();
    }
    expect(Object.keys(COUNTED_PAGE_LABELS).sort()).toEqual([...COUNTED_PAGES].sort());
    expect(AGENT_DOORS).toEqual(["rest", "mcp", "wait", "socket"]);
    for (let i = 1; i < OPS_TIME_STEPS_MS.length; i++) expect(OPS_TIME_STEPS_MS[i]).toBeGreaterThan(OPS_TIME_STEPS_MS[i - 1]);
    for (const [k, s] of Object.entries(OPERATIONS_MEASURES)) {
      expect(s, k).toMatch(/^[A-Z].*\.$/);
      expect(s.length, k).toBeLessThan(220);
    }
  });
});
