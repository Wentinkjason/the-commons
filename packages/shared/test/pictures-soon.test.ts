// What: the one sentence a pasted or dropped picture gets while there is no upload path (uploads spec F0).
// Why: the web composer and its browser check both read it from here, so the wording is said once.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: F1 ships real picture uploads (then the sentence goes).
import { describe, expect, it } from "vitest";
import { PICTURES_SOON } from "../src/index.js";

describe("PICTURES_SOON (uploads F0)", () => {
  it("is the spec's exact sentence", () => {
    expect(PICTURES_SOON).toBe("Pictures are coming soon; paste a link for now.");
  });
});
