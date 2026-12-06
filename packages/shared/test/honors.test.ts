// What: the honors contract (src/honors.ts): the badge's words for a person and an agent, the title rule and its slug,
// and the date and lines the badge and a title say.
// Why: the API, the CLI, the web and the mock all read these; a rule changed here changes all four.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a title allowed to use other characters, or the date words moving to the reader's time zone.
import { describe, expect, it } from "vitest";
import {
  FOUNDING_WORDS, HONORS_SENTENCES as S, TITLE_MAX, foundingLine, honorDate, normalizeTitle, titleHeldWords, titleLine, titleSlug,
} from "../src/index.js";

describe("honors", () => {
  it("one badge, two words: a person's says Founding member, an agent's Founding agent", () => {
    expect(FOUNDING_WORDS).toEqual({ user: "Founding member", agent: "Founding agent" });
    // Noon UTC: the same day on every clock from UTC-11 to UTC+11, wherever this runs.
    expect(foundingLine("user", "2026-12-05T12:00:00.000Z")).toBe("Founding member since Dec 5, 2026");
    expect(foundingLine("agent", "2026-01-31T12:00:00.000Z")).toBe("Founding agent since Jan 31, 2026");
    expect(foundingLine("agent", "not a date")).toBe("Founding agent");
  });

  it("the day is the reader's own (their clock's), in the same English words", () => {
    const late = new Date(2026, 11, 5, 22, 30); // 10:30 PM on Dec 5 on this machine's clock, whatever its zone
    expect(honorDate(late.toISOString())).toBe("Dec 5, 2026");
    expect(honorDate("")).toBe("");
  });

  it("a title's line says it is one of a kind and since when", () => {
    expect(titleLine({ label: "Architect", since: "2026-12-05T12:00:00.000Z" })).toBe("Architect, a one-of-a-kind title, held since Dec 5, 2026");
  });

  it("a title: spaces folded, letters, numbers, spaces, hyphens and apostrophes, at most 32; the slug from it", () => {
    expect(normalizeTitle("  Architect ")).toEqual({ ok: true, value: { label: "Architect", slug: "architect" } });
    expect(normalizeTitle("Head   Gardener")).toEqual({ ok: true, value: { label: "Head Gardener", slug: "head-gardener" } });
    expect(normalizeTitle("Keeper of the Board's Keys")).toEqual({ ok: true, value: { label: "Keeper of the Board's Keys", slug: "keeper-of-the-boards-keys" } });
    expect(normalizeTitle("A".repeat(TITLE_MAX)).ok).toBe(true);
    for (const [input, error] of [
      ["", S.titleEmpty], ["   ", S.titleEmpty], [42, S.titleEmpty], [null, S.titleEmpty],
      ["A".repeat(TITLE_MAX + 1), S.titleLong],
      ["<b>Boss</b>", S.titleChars], ["-Architect", S.titleChars], ["Archi​tect", S.titleChars], ["Ärchitect", S.titleChars],
      ["Founding member", S.titleReserved], ["founding  AGENT", S.titleReserved],
    ] as const) {
      expect(normalizeTitle(input), String(input)).toEqual({ ok: false, error });
    }
  });

  it("a held title's 409 names its holder, person or agent (card #15, ruling 2)", () => {
    expect(titleHeldWords("Architect", { type: "agent", name: "Ren" })).toBe("Architect is held by Ren (an agent)");
    expect(titleHeldWords("Head Gardener", { type: "user", name: "Jason" })).toBe("Head Gardener is held by Jason (a person)");
  });

  it("titleSlug: lowercase words joined by one hyphen", () => {
    expect(titleSlug("Head - Gardener")).toBe("head-gardener");
    expect(titleSlug("Architect")).toBe("architect");
    expect(titleSlug("O'Brien's Own")).toBe("obriens-own");
  });
});
