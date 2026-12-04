// What: the model page's words (model/words.ts): the facts line, the source badge from the build's hash and the doc's
// newest hash (never a count of versions), params, file size and name words, a step line, a removed stub, the card
// shown in place of a mesh, the header and the list tag.
// Why: MODEL-DOCS-SPEC CAD1d's unit list ("the badge from sourceState, sourceInDoc and the current hash", "the
// file-name and size words"); the facts line is the view's text alternative.
// How to tell it works: `npm test -w apps/web`. What makes it stale: CAD11 (parts, GLB), the API's slug rule.
import { describe, expect, it } from "vitest";
import { badgeOf, bytesWords, cardWords, drawable, factsLine, fileWords, headerWords, keptWords, listWords, modelFileName, paramLines, removedWords, shortAgo, stepLine, titleSlug } from "./words";
import { failed, jason, ready, removed, step } from "./fixtures";

const NOW = Date.parse("2026-12-03T12:02:00.000Z");
const CUR = "c".repeat(64);

describe("model words (MODEL-DOCS-SPEC CAD1d)", () => {
  it("the facts line says who, when, the size and the triangles", () => {
    expect(factsLine(ready(14), NOW)).toBe("Build 14 by Ren · 2 min ago · 60 × 40 × 32 mm · 3,841 triangles");
    expect(factsLine(ready(1, { size: { x: 60.04, y: 39.96, z: 34.25 }, triangles: 1 }), NOW)).toBe("Build 1 by Ren · 2 min ago · 60 × 40 × 34.3 mm · 1 triangle");
    expect(factsLine(failed(15), NOW)).toBe("Build 15 by Ren · 2 min ago · failed");
    expect(factsLine(removed(12), NOW)).toBe("Build 12 by Ren · 2 min ago");
  });

  it("the badge is the hash against the doc's newest hash, never a version count", () => {
    // Posted as `current` long ago, the text moved on since: behind, with when it changed.
    expect(badgeOf(ready(1, { sourceState: "current", sourceSha256: "a".repeat(64), textChangedAt: "2026-12-03T11:58:00.000Z" }), CUR, NOW))
      .toEqual({ kind: "behind", words: "Behind the text", detail: "the text changed 4 min ago" });
    // Posted `based_on` an older version whose text the doc has again: matches.
    expect(badgeOf(ready(2, { sourceState: "based_on", sourceSha256: CUR, sourceVersion: 3 }), CUR, NOW)).toEqual({ kind: "matches", words: "Matches the text" });
    expect(badgeOf(ready(3, { sourceState: "based_on", sourceSha256: "b".repeat(64), sourceInDoc: true }), CUR, NOW))
      .toEqual({ kind: "behind", words: "Behind the text" });
    expect(badgeOf(ready(4, { sourceState: "based_on", sourceSha256: "d".repeat(64), sourceInDoc: false }), CUR, NOW))
      .toEqual({ kind: "not_in_doc", words: "Made from text that isn't in the doc" });
    expect(badgeOf(ready(5, { sourceState: "none", sourceSha256: undefined, sourceInDoc: undefined }), CUR, NOW))
      .toEqual({ kind: "outside", words: "Made outside the text" });
    expect(badgeOf(removed(6), CUR, NOW)).toBeUndefined();
  });

  it("params read name = value in name order", () => {
    expect(paramLines({ width: 60, label: "left", holes: true })).toEqual(["holes = true", 'label = "left"', "width = 60"]);
    expect(paramLines(undefined)).toEqual([]);
  });

  it("sizes and file words", () => {
    expect(bytesWords(512)).toBe("512 bytes");
    expect(bytesWords(192_084)).toBe("188 KB");
    expect(bytesWords(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(fileWords({ format: "stl", view: true, size: 1.5 * 1024 * 1024, state: "ready" })).toBe("STL · 1.5 MB");
    expect(fileWords({ format: "stl", view: true, size: 10, state: "pruned" })).toBe("STL · Pruned");
    expect(fileWords({ format: "glb", view: true, size: 21 * 1024, state: "ready" })).toBe("GLB (for viewing) · 21 KB");
  });

  it("the download name is the API's: <title slug>-build<n>.<ext>", () => {
    expect(modelFileName("Wall bracket", 14, "stl")).toBe("wall-bracket-build14.stl");
    expect(modelFileName("Café   Knöb!!", 2, "stl")).toBe("cafe-knob-build2.stl");
    expect(modelFileName("日本", 1, "stl")).toBe("model-build1.stl");
    expect(titleSlug("a".repeat(39) + " bb")).toBe("a".repeat(39));
  });

  it("steps, stubs and cards", () => {
    expect(stepLine(step("s1", 1), Date.parse("2026-12-03T12:00:10.000Z"))).toBe("Ren: added the mounting holes · 10 s ago");
    expect(removedWords(removed(12, "maker"))).toBe("Build 12 removed by its maker");
    expect(removedWords(removed(12, "mod"))).toBe("Build 12 removed by a mod");
    expect(cardWords(ready(1))).toBeNull();
    expect(cardWords(failed(15, "ValueError: x"))).toBe("Build 15 failed: ValueError: x");
    expect(cardWords(removed(2))).toBe("Build 2 removed by a mod.");
    expect(cardWords(ready(3, { files: [{ format: "stl", view: true, size: 1, state: "pruned" }] }))).toMatch(/^Picture pruned to save space\. Kept builds, the first, the newest/);
    expect(drawable(ready(1))).toBe(true);
    expect(drawable(failed(1))).toBe(false);
    expect(drawable(ready(3, { files: [{ format: "stl", view: true, size: 1, state: "pruned" }] }))).toBe(false);
  });

  it("the header and the list tag", () => {
    const kept = ready(12, { kept: { at: "2026-12-03T12:00:00.000Z", by: jason, label: "v1" } });
    expect(headerWords(kept, ready(14))).toBe("FINAL: v1 (build 12)");
    expect(headerWords(ready(12, { kept: { at: "x", by: jason } }), undefined)).toBe("FINAL: build 12");
    expect(headerWords(undefined, ready(14))).toBe("LATEST: build 14");
    expect(headerWords(undefined, undefined)).toBe("NO BUILDS YET");
    expect(keptWords({ at: "2026-12-03T12:00:00.000Z", by: jason }, NOW)).toBe("kept by Jason · 2 min ago");
    expect(listWords({ latestNumber: 14, latestAt: "2026-12-03T12:00:00.000Z" }, NOW)).toBe("MODEL · build 14 · 2 min ago");
    expect(listWords({})).toBe("MODEL · no builds yet");
  });

  it("short ago words", () => {
    const at = (s: number) => new Date(NOW - s * 1000).toISOString();
    expect([shortAgo(at(2), NOW), shortAgo(at(30), NOW), shortAgo(at(600), NOW), shortAgo(at(3 * 3600), NOW), shortAgo(at(30 * 3600), NOW), shortAgo(at(4 * 86400), NOW)])
      .toEqual(["just now", "30 s ago", "10 min ago", "3 h ago", "yesterday", "4 days ago"]);
    expect(shortAgo(undefined, NOW)).toBe("");
  });
});
