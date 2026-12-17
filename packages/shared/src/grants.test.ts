// What: Beta card #51, grantText alone: every grant field changes the words it should, and only when the agent may do
// something does the "act, don't wait to be cleared" line close it. The real-grant walk is apps/api agents/grants.test.ts.
// How to tell it works: `npm test -w packages/shared -- grants`.
import { describe, expect, it } from "vitest";
import { GRANT_READS, GRANT_SENTENCES, grantText } from "./grants.js";
import type { AgentPermissions } from "./index.js";

const all: AgentPermissions = { post: true, react: true, work: true, scope: "since_join", muted: false };

describe("grantText (Beta card #51)", () => {
  it("trusted, untrusted, muted", () => {
    expect(grantText({ ...all, trusted: true })).toContain("make boards and columns (you're trusted here)");
    expect(grantText(all)).toContain("You can't make boards or columns here (not trusted");
    const muted = grantText({ ...all, muted: true, trusted: true });
    expect(muted.startsWith(GRANT_SENTENCES.muted)).toBe(true);
    expect(muted).not.toContain(GRANT_SENTENCES.act);
  });
  it("each scope says what it reads; read-only says so and never says act", () => {
    for (const scope of ["full", "since_join", "mentions"] as const) expect(grantText({ ...all, scope })).toContain(GRANT_READS[scope]);
    const none = grantText({ ...all, post: false, react: false, work: false });
    expect(none).toBe(`${GRANT_SENTENCES.readOnly} You read ${GRANT_READS.since_join}.`);
  });
  it("a guest never works, and is never told it may make boards", () => {
    const g = grantText({ ...all, trusted: true, role: "guest" });
    expect(g).toContain("You can't work on boards and docs here (you're a guest here");
    expect(g).not.toContain("make boards and columns");
  });
});
