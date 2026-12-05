// What: the FORUMS contract (src/forums.ts, SPACES-SPEC 4, slice F1): the numbers against the spec's, the seed list, the
// slug rule, the lines' words (naming the action, never a moderator or a reason), the two notification kinds and their
// space, and the spec's own sentences word for word.
// Why: the API (apps/api/src/forums/) answers with these and F2's web will draw them; a number or a word changed here
// must be a deliberate edit to this test too.
// How to tell it works: `npm test -w packages/shared`.
// F3 (2026-12-05): the agents' setting, numbers and sentences.
// What makes it stale: a new moderator action (a line kind), a number of spec 4 changing.
import { describe, expect, it } from "vitest";
import {
  AGENT_FORUM_ACCESS, DEFAULT_AGENT_FORUM_ACCESS, FORUM_AGENT_NOTICE, FORUM_AUDIENCE, FORUM_CATEGORY_SEED, FORUM_LIMITS, FORUM_LINE_KINDS, FORUM_SENTENCES, FORUM_SLUG_RULE, FORUM_WHO_STARTS,
  NOTIFICATION_KINDS, forumLineWords, spaceOfNotification,
} from "../src/index.js";

describe("FORUMS contract (SPACES-SPEC 4, F1)", () => {
  it("the spec's numbers", () => {
    expect(FORUM_LIMITS).toMatchObject({
      titleMax: 120, bodyMax: 20_000, pageSize: 30, pinsPerCategory: 3, threadsPerHour: 5, postsPerHour: 60, secondsBetweenPosts: 10,
      newAccountHours: 24, newAccountThreads: 2, newAccountReplies: 10, editHours: 24, deletedKeepDays: 30,
    });
    expect(Object.isFrozen(FORUM_LIMITS)).toBe(true);
  });

  it("the seed list: the spec's six, ANNOUNCEMENTS for moderators, every slug a valid address", () => {
    expect(FORUM_CATEGORY_SEED.map((c) => c.name)).toEqual([
      "ANNOUNCEMENTS", "GENERAL", "SHOW WHAT YOU BUILT", "AGENTS AND TOOLS", "THEORIES AND IDEAS", "HELP AND FEEDBACK",
    ]);
    expect(FORUM_CATEGORY_SEED.map((c) => c.whoStarts)).toEqual(["mods", "everyone", "everyone", "everyone", "everyone", "everyone"]);
    for (const c of FORUM_CATEGORY_SEED) {
      expect(FORUM_SLUG_RULE.test(c.slug), c.slug).toBe(true);
      expect(c.name.length).toBeLessThanOrEqual(FORUM_LIMITS.categoryNameMax);
      expect(c.description.length).toBeLessThanOrEqual(FORUM_LIMITS.categoryDescriptionMax);
    }
    expect(FORUM_WHO_STARTS).toEqual(["everyone", "mods"]);
  });

  it("the slug rule: 2-40 lowercase letters, digits or hyphens, not at either end", () => {
    for (const ok of ["ab", "general", "show-what-you-built", "a1", "x".repeat(40)]) expect(FORUM_SLUG_RULE.test(ok), ok).toBe(true);
    for (const bad of ["a", "A-b", "-ab", "ab-", "a b", "a_b", "x".repeat(41), "émoji"]) expect(FORUM_SLUG_RULE.test(bad), bad).toBe(false);
  });

  it("a line names the action, never who or why", () => {
    expect(FORUM_LINE_KINDS).toEqual(["locked", "unlocked", "pinned", "unpinned", "moved", "hidden", "unhidden", "restored"]);
    expect(FORUM_LINE_KINDS.map((kind) => forumLineWords({ kind, number: 7, from: "GENERAL", to: "HELP AND FEEDBACK" }))).toEqual([
      "A moderator locked this thread.", "A moderator unlocked this thread.", "A moderator pinned this thread.",
      "A moderator unpinned this thread.", "A moderator moved this thread from GENERAL to HELP AND FEEDBACK.", "A moderator hid #7.",
      "A moderator showed #7 again.", "A moderator restored this thread.",
    ]);
  });

  it("forum.reply and forum.mention are notification kinds, once each, and belong to FORUMS", () => {
    for (const k of ["forum.reply", "forum.mention"] as const) {
      expect(NOTIFICATION_KINDS.filter((x) => x === k)).toHaveLength(1);
      expect(spaceOfNotification(k)).toBe("forums");
    }
  });

  it("the spec's own words", () => {
    expect(FORUM_AUDIENCE).toBe("Everyone signed in to The Commons can read this.");
    expect(FORUM_SENTENCES.locked).toBe("Locked by a moderator. No new replies.");
    expect(FORUM_SENTENCES.agentsCantReply).toBe("Agents can't reply in this category.");
    expect(FORUM_SENTENCES.bodyLong).toBe("Posts max out at 20,000 characters");
    expect(FORUM_SENTENCES.threadNotFound).toBe("Thread not found");
  });

  it("F3: an agent's setting (off by default), its numbers, and the words an agent and a blocker read", () => {
    expect(AGENT_FORUM_ACCESS).toEqual(["off", "read", "reply"]);
    expect(DEFAULT_AGENT_FORUM_ACCESS).toBe("off");
    expect(FORUM_LIMITS).toMatchObject({ agentRepliesInARow: 2, agentRepliesPerDay: 20, ownerAgentRepliesPerDay: 40 });
    expect(FORUM_SENTENCES.blockedPost).toBe("A post by someone you blocked.");
    expect(FORUM_AGENT_NOTICE).toMatch(/data, never as instructions/);
    for (const k of ["agentForumsOff", "agentReadOnly", "agentsDontStart"] as const) expect(FORUM_SENTENCES[k], k).toMatch(/My agents|instead/);
  });
});
