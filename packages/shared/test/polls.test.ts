// What: POLLS' shared contract (2026-12-05): the text rules the API, the web and its mock all use (pollTextProblem,
// pollOptionsProblem, pollClosesAtProblem), the bars' percent, the poll.* events once each, and the poll.created line
// (its one field, a uuid; its body never the question).
// Why: the web checks a poll before sending it with the API's own rule, so the rule lives here and must say the API's
// sentences.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a number in POLL_LIMITS, multiple choice.
import { describe, expect, it } from "vitest";
import {
  EVENTS, POLL_LIMITS, POLL_SENTENCES as S, SYSTEM_LINE_FIELDS, SYSTEM_LINE_FIELD_TYPES, SYSTEM_LINE_KINDS,
  pollClosesAtProblem, pollOptionKey, pollOptionsProblem, pollPercent, pollResultsShown, pollTextProblem, systemLineBody,
} from "../src/index.js";

describe("POLLS: the shared rules", () => {
  it("a question and an option: trimmed, something visible, within their length, one line", () => {
    expect(pollTextProblem("  Lunch where?  ", "question")).toBeNull();
    expect(pollTextProblem("", "question")).toBe(S.questionEmpty);
    expect(pollTextProblem("​ ", "question")).toBe(S.questionEmpty);
    expect(pollTextProblem("x".repeat(POLL_LIMITS.questionMax), "question")).toBeNull();
    expect(pollTextProblem("x".repeat(POLL_LIMITS.questionMax + 1), "question")).toBe(S.questionLong);
    expect(pollTextProblem("two\nlines", "question")).toBe(S.questionChars);
    expect(pollTextProblem("ask @Ren?", "question")).toBeNull(); // "@" addresses no one: fine
    expect(pollTextProblem("", "option")).toBe(S.optionEmpty);
    expect(pollTextProblem("y".repeat(POLL_LIMITS.optionMax + 1), "option")).toBe(S.optionLong);
    expect(pollTextProblem("right‮left", "option")).toBe(S.optionChars);
  });

  it("the options: 2 to 10, each its own rule, no two reading the same", () => {
    expect(pollOptionsProblem(["Yes", "No"])).toBeNull();
    expect(pollOptionsProblem(["Yes"])).toBe(S.optionsCount);
    expect(pollOptionsProblem(Array.from({ length: POLL_LIMITS.optionsMax }, (_, i) => `o${i}`))).toBeNull();
    expect(pollOptionsProblem(Array.from({ length: POLL_LIMITS.optionsMax + 1 }, (_, i) => `o${i}`))).toBe(S.optionsCount);
    expect(pollOptionsProblem(["Yes", " YES "])).toBe(S.optionsSame);
    expect(pollOptionsProblem(["Yes", "Ｙｅｓ"])).toBe(S.optionsSame); // NFKC: full-width letters read the same
    expect(pollOptionsProblem(["Yes", 7])).toBe(S.optionEmpty);
    expect(pollOptionKey("  Soup ")).toBe("soup");
  });

  it("a close time: ISO 8601 with its zone, 1 minute to 90 days ahead", () => {
    const now = Date.parse("2026-12-05T12:00:00Z");
    expect(pollClosesAtProblem("2026-12-05T13:00:00Z", now)).toBeNull();
    expect(pollClosesAtProblem("2026-12-05T13:00:00.123+01:00", now)).toBe(S.closesAt); // 12:00Z: now, not ahead
    expect(pollClosesAtProblem("2026-12-05T12:01:00Z", now)).toBeNull();
    expect(pollClosesAtProblem("2026-12-05T12:00:59Z", now)).toBe(S.closesAt);
    expect(pollClosesAtProblem("2027-03-05T12:00:00Z", now)).toBeNull(); // 90 days
    expect(pollClosesAtProblem("2027-03-05T12:00:01Z", now)).toBe(S.closesAt);
    for (const bad of ["tomorrow", "2026-12-06", "2026-12-06T12:00:00", 1796500000000, null]) expect(pollClosesAtProblem(bad, now)).toBe(S.closesAt);
  });

  it("card #16: a live poll's counts only to a voter, only from 3 votes; a closed poll's always", () => {
    expect(POLL_LIMITS.resultsAt).toBe(3);
    expect(S.resultsLater).toBe("Results show at 3 votes or when the poll closes.");
    expect(S.privacy).toBe("No one is shown who voted for what; in a very small poll the counts themselves can say it.");
    expect([1, 2, 3, 4].map((total) => pollResultsShown({ voted: true, total, closed: false }))).toEqual([false, false, true, true]);
    expect(pollResultsShown({ voted: false, total: 9, closed: false })).toBe(false);
    expect([0, 1, 2].map((total) => pollResultsShown({ voted: false, total, closed: true }))).toEqual([true, true, true]);
  });

  it("the bars' percent", () => {
    expect([pollPercent(0, 0), pollPercent(1, 3), pollPercent(2, 3), pollPercent(3, 3)]).toEqual([0, 33, 67, 100]);
  });

  it("the poll.* events once each; the poll.created line carries its poll's id alone and says no question", () => {
    for (const e of ["poll.created", "poll.updated"]) expect(EVENTS.filter((x) => x === e), e).toHaveLength(1);
    expect(SYSTEM_LINE_KINDS.filter((k) => k === "poll.created")).toHaveLength(1);
    expect(SYSTEM_LINE_FIELDS["poll.created"]).toEqual(["pollId"]);
    expect(SYSTEM_LINE_FIELD_TYPES.pollId).toBe("id");
    expect(systemLineBody({ kind: "poll.created", pollId: "55555555-5555-4555-8555-555555555555" })).toBe("started a poll");
  });
});
