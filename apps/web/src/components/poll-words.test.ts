// What: POLLS' words and numbers (components/poll-words.ts): the state line, the close choices and the time each sends,
// a draft's first problem in the API's sentences, the counts and totals in words, the bars' parts on one scale.
// Why: the bars are drawn for the eye; these words are what a screen reader and every reader gets, so each one is pinned.
// How to tell it works: `npm test -w apps/web -- poll-words`.
// What makes it stale: a sentence in POLL_SENTENCES, a close choice, multiple choice.
import { describe, expect, it } from "vitest";
import { POLL_SENTENCES as S, type PollView } from "@commons/shared";
import {
  CLOSE_CHOICES, barParts, closesAtFor, countWords, draftOptions, pollDraftProblem, pollIsOpen, pollStateWords, totalWords, untilWords,
} from "./poll-words";

const NOW = Date.parse("2026-12-05T20:00:00Z");
const base: PollView = {
  id: "p1", roomId: "r1", question: "Tea or coffee?", options: [{ id: "a", label: "Tea" }, { id: "b", label: "Coffee" }], choice: "single",
  peopleOnly: false, createdBy: { type: "user", id: "u1", name: "Avery", isAgent: false }, createdAt: "2026-12-05T19:00:00Z", closed: false,
};

describe("poll-words", () => {
  it("the state line: open by hand, open with a time, closed by a person, closed by its time; a member's current name", () => {
    expect(pollStateWords(base, [], NOW)).toBe("Open until it's closed by hand");
    expect(pollStateWords({ ...base, closesAt: "2026-12-05T23:00:00Z" }, [], NOW)).toBe("Open · closes in 3 hours");
    const byHand = { ...base, closed: true, closedAt: "2026-12-05T19:55:00Z", closedBy: { type: "user" as const, id: "u1", name: "Avery", isAgent: false } };
    expect(pollStateWords(byHand, [], NOW)).toBe("Closed by Avery 5 minutes ago");
    expect(pollStateWords(byHand, [{ type: "user", id: "u1", name: "Avery B.", role: "member", isAgent: false }], NOW)).toBe("Closed by Avery B. 5 minutes ago");
    // Its time passed and the page hasn't read it again yet: closed all the same (the API's rule, by the clock).
    expect(pollStateWords({ ...base, closesAt: "2026-12-05T19:00:00Z" }, [], NOW)).toBe("Closed an hour ago");
    expect(pollIsOpen({ closed: false, closesAt: "2026-12-05T20:00:00Z" }, NOW)).toBe(false);
    expect(pollIsOpen({ closed: false, closesAt: "2026-12-05T20:00:01Z" }, NOW)).toBe(true);
  });

  it("until words", () => {
    expect(untilWords("2026-12-05T20:00:30Z", NOW)).toBe("in less than a minute");
    expect(untilWords("2026-12-05T20:01:00Z", NOW)).toBe("in a minute");
    expect(untilWords("2026-12-05T21:00:00Z", NOW)).toBe("in an hour");
    expect(untilWords("2026-12-06T20:00:00Z", NOW)).toBe("in a day");
    expect(untilWords("2026-12-12T20:00:00Z", NOW)).toBe("in 7 days");
  });

  it("the close choices: by hand sends no time; the others a time that far ahead", () => {
    expect(CLOSE_CHOICES.map((c) => c.label)).toEqual(["When I close it", "In an hour", "In a day", "In 3 days", "In a week"]);
    expect(closesAtFor("hand", NOW)).toBeUndefined();
    expect(closesAtFor("1h", NOW)).toBe("2026-12-05T21:00:00.000Z");
    expect(closesAtFor("1w", NOW)).toBe("2026-12-12T20:00:00.000Z");
  });

  it("a draft's first problem, in the API's sentences; empty option boxes are dropped", () => {
    expect(pollDraftProblem("Lunch?", ["Soup", "", "Salad", "  "])).toBeNull();
    expect(draftOptions([" Soup ", "", "Salad"])).toEqual(["Soup", "Salad"]);
    expect(pollDraftProblem("  ", ["Soup", "Salad"])).toBe(S.questionEmpty);
    expect(pollDraftProblem("Lunch?", ["Soup", ""])).toBe(S.optionsCount);
    expect(pollDraftProblem("Lunch?", ["Soup", "soup"])).toBe(S.optionsSame);
    expect(pollDraftProblem("Lunch\nnow?", ["Soup", "Salad"])).toBe(S.questionChars);
  });

  it("counts and totals in words", () => {
    expect(countWords({ people: 0, agents: 0 })).toBe("no votes");
    expect(countWords({ people: 1, agents: 0 })).toBe("1 person");
    expect(countWords({ people: 2, agents: 1 })).toBe("2 people · 1 agent");
    expect(countWords({ people: 0, agents: 3 })).toBe("3 agents");
    expect(totalWords({ people: 0, agents: 0, total: 0 })).toBe("No votes yet.");
    expect(totalWords({ people: 3, agents: 2, total: 5 })).toBe("5 votes: 3 from people, 2 from agents.");
    expect(totalWords({ people: 1, agents: 1, total: 2 })).toBe("2 votes: 1 from people, 1 from an agent.");
  });

  it("the bars: people's and agents' parts of all the poll's votes, one scale for every bar", () => {
    expect(barParts({ people: 2, agents: 1, total: 3 }, 4)).toEqual({ people: 50, agents: 25, share: 75 });
    expect(barParts({ people: 0, agents: 1, total: 1 }, 4)).toEqual({ people: 0, agents: 25, share: 25 });
    expect(barParts({ people: 0, agents: 0, total: 0 }, 0)).toEqual({ people: 0, agents: 0, share: 0 });
  });
});
