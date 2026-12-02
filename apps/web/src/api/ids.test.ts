// What: tests for canonId (api/ids.ts), the web's copy of the API's id canonicalisation, applied to the room id in
// the URL. Why (review round 2, 2026-12-01): a hand-typed uppercase /r/<ID> opened the room (the API lowercases
// it) but HomePage compared it to event room ids as plain strings, so the member panel stopped updating live and
// the room list showed no active room. How to tell it works: `npm test -w apps/web` passes.
// Stale when: room ids stop being uuids, or the API's canonId (apps/api/src/core/common.ts) changes its rule.
import { describe, expect, it } from "vitest";
import { canonId } from "./ids";

describe("canonId", () => {
  const id = "3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b";

  it("lowercases a uuid typed in any letter case, so it equals the ids events carry", () => {
    expect(canonId(id.toUpperCase())).toBe(id);
    expect(canonId("3F2b8C1e-9a4D-4e6f-8B7a-0c1D2e3f4A5b")).toBe(id);
    expect(canonId(id)).toBe(id);
  });

  it("leaves anything that isn't a uuid alone (the mock's ids, a bad link that should still 404)", () => {
    expect(canonId("r_Hand")).toBe("r_Hand");
    expect(canonId("not-a-room")).toBe("not-a-room");
    expect(canonId(undefined)).toBeUndefined();
  });
});
