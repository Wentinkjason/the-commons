// What: the rule for the room header's tag (components/compact-tag.ts, repair 2026-12-02): words while the name shows at
// least 12 characters (or all of a shorter one), an icon when the words would cut it shorter, words again only when they
// would fit; stacked under the name, always words.
// How to tell it works: `npm test -w apps/web`. Stale when: NAME_MIN_CHARS changes.
import { describe, expect, it } from "vitest";
import { NAME_MIN_CHARS, tagShouldBeCompact } from "./compact-tag";

const fit = (o: Partial<Parameters<typeof tagShouldBeCompact>[0]>) =>
  ({ nameChars: 41, visibleChars: 20, compact: false, sameRow: true, fullTagExtraChars: 5, ...o });

describe("the header tag shrinks to an icon before the name is cut short", () => {
  it("words while the name shows 12 or more characters; an icon below that", () => {
    expect(NAME_MIN_CHARS).toBe(12);
    expect(tagShouldBeCompact(fit({ visibleChars: 12 }))).toBe(false);
    expect(tagShouldBeCompact(fit({ visibleChars: 11 }))).toBe(true);
  });

  it("a short name shown whole never needs the icon", () => {
    expect(tagShouldBeCompact(fit({ nameChars: 8, visibleChars: 8 }))).toBe(false);
    expect(tagShouldBeCompact(fit({ nameChars: 8, visibleChars: 7 }))).toBe(true);
  });

  it("back to words only when the words would still leave 12", () => {
    expect(tagShouldBeCompact(fit({ compact: true, visibleChars: 16, fullTagExtraChars: 5 }))).toBe(true); // 11 with words
    expect(tagShouldBeCompact(fit({ compact: true, visibleChars: 17, fullTagExtraChars: 5 }))).toBe(false);
  });

  it("stacked under the name, the tag costs the name nothing: words", () => {
    expect(tagShouldBeCompact(fit({ sameRow: false, visibleChars: 3 }))).toBe(false);
  });
});
