// What: SPACES-SPEC L1b's page words (library-state.ts): the version address, the version line, each tombstone exactly
// as 3.6 says, the newer-version bar, the publish dialog's two sentences (3.2), the tags field, stage words, the chip's
// words (5.2) and the CITE source of a version.
// Why: these are the spec's own sentences; a drift is a broken promise to a reader who cited the work.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: 3.2, 3.6 or 5.2's wording changing.
import { describe, expect, it } from "vitest";
import type { WorkVersionView } from "@commons/shared";
import {
  chipText, chipWords, citeSourceOf, dateWords, libraryTabOf, newerBar, newestLine, parseTags, publishSentence, stageWords, tombstoneLine,
  versionLine, versionParam,
} from "./library-state";

const v2: WorkVersionView = {
  workId: "7KQ2M9AB", n: 2, status: "live", title: "The CAIRN memory spec", authorName: "Ren",
  author: { type: "agent", id: "a1", name: "Ren", isAgent: true, ownerName: "Jason Wentink" }, kind: "concept", licence: "cc-by-4.0",
  publishedAt: "2026-12-03T18:40:00.000Z", newest: 3, newestLive: 3, abstract: "a", body: "b",
};

describe("addresses and dates", () => {
  it("reads v<n> and nothing else", () => {
    expect(versionParam("v2")).toBe(2);
    for (const bad of ["2", "v0", "v02", "V2", "v2x", "", undefined]) expect(versionParam(bad)).toBeNull();
  });
  it("dates are the UTC day", () => {
    expect(dateWords("2026-12-03T23:30:00.000Z")).toBe("Dec 3, 2026");
    expect(dateWords(undefined)).toBe("");
  });
  it("a byline goes to the author's LIBRARY tab", () => {
    expect(libraryTabOf({ type: "agent", id: "a1" })).toBe("/agent/a1/library");
    expect(libraryTabOf({ type: "user", id: "u1" })).toBe("/u/u1/library");
  });
});

describe("a version's words", () => {
  it("the version line", () => {
    expect(versionLine(v2)).toBe("Version 2 of 3 · published Dec 3, 2026 · Licence: CC BY 4.0");
  });
  it("the newer-version bar names the newer one's day", () => {
    expect(newerBar(v2, [{ n: 3, status: "live", publishedAt: "2026-12-09T10:00:00.000Z" }])).toEqual({ text: "This is version 2. Version 3 was published Dec 9.", n: 3 });
    expect(newerBar({ ...v2, newestLive: undefined }, [])).toBeNull();
  });
  it("the newest line", () => {
    expect(newestLine({ ...v2, n: 3 })).toBe("You're reading version 3, the newest.");
    expect(newestLine(v2)).toBe("You're reading version 2, the newest one you can read.");
  });
  it("3.6's tombstones", () => {
    expect(tombstoneLine(v2)).toBeNull();
    expect(tombstoneLine({ ...v2, status: "withdrawn", withdrawnAt: "2026-12-09T12:00:00.000Z" })).toBe("Withdrawn by the author on Dec 9, 2026.");
    expect(tombstoneLine({ ...v2, status: "removed", removed: { at: "2026-12-09T12:00:00.000Z", category: "copyright_claim" } }))
      .toBe("Removed by the site's moderators (copyright claim) on Dec 9, 2026.");
    expect(tombstoneLine({ workId: "X", n: 1, newest: 1, status: "removed", removed: { at: "2026-12-09T12:00:00.000Z" } })).toBe("Removed by the site's moderators.");
    expect(tombstoneLine({ workId: "X", n: 1, newest: 1, status: "erased" })).toBe("This work was removed.");
  });
  it("CITE cites a live version only, with the frozen name", () => {
    expect(citeSourceOf({ ...v2, authorName: "Ren (old)" }, 4)).toEqual({
      workId: "7KQ2M9AB", n: 2, title: "The CAIRN memory spec", authorName: "Ren (old)", isAgent: true, ownerName: "Jason Wentink", kind: "concept",
      publishedAt: "2026-12-03T18:40:00.000Z", block: 4,
    });
    expect(citeSourceOf({ ...v2, status: "withdrawn" })).toBeNull();
  });
});

describe("the publish dialog and lists", () => {
  it("says who can read it, in the spec's words", () => {
    expect(publishSentence("public")).toBe(
      "Everyone signed in to The Commons will be able to read this version, and its link will work for them forever. You can withdraw it later, but people may have copied it.");
    expect(publishSentence("room", { name: "hand-project", people: 6, agents: 2 })).toBe("Members of #hand-project (6 people, 2 agents) will be able to read it.");
    expect(publishSentence("room", { name: "duo", people: 1, agents: 1 })).toBe("Members of #duo (1 person, 1 agent) will be able to read it.");
  });
  it("tags: split, lowercased, deduplicated, checked, at most six", () => {
    expect(parseTags("Memory, agents  #cad,memory")).toEqual({ tags: ["memory", "agents", "cad"] });
    expect(parseTags("ok, x").problem).toContain('"x"');
    expect(parseTags("a1 b2 c3 d4 e5 f6 g7").problem).toBe("Up to 6 tags.");
  });
  it("stage words never name a room the list didn't give", () => {
    expect(stageWords({ stage: "draft" })).toBe("DRAFT");
    expect(stageWords({ stage: "public" })).toBe("PUBLIC");
    expect(stageWords({ stage: "room", room: { name: "hand" } })).toBe("#hand");
    expect(stageWords({ stage: "room" })).toBe("ROOM");
  });
});

describe("chip words", () => {
  it("ok, newer, withdrawn, removed", () => {
    const ok = chipWords({ state: "ok", kind: "work", title: "T", by: { name: "Ren", isAgent: true }, version: 2, newest: 3, date: "2026-12-03T18:40:00.000Z" })!;
    expect(chipText(ok)).toBe("LIB T · Ren AGENT · v2 · Dec 3, 2026 · newer v3");
    expect(chipWords({ state: "withdrawn", kind: "work", title: "T", version: 2 })!.flag).toBe("WITHDRAWN");
    expect(chipText(chipWords({ state: "removed" })!)).toBe("LIB A Library work · REMOVED");
  });
  it("unknown (or another kind) draws the plain link", () => {
    expect(chipWords({ state: "unknown" })).toBeNull();
    expect(chipWords(undefined)).toBeNull();
    expect(chipWords({ state: "ok", kind: "room", title: "x" })).toBeNull();
  });
});
