// What: the FORUMS contract (src/forums.ts, SPACES-SPEC 4, slice F1): the numbers against the spec's, the seed list, the
// slug rule, the lines' words (naming the action, never a moderator or a reason), the two notification kinds and their
// space, and the spec's own sentences word for word.
// Why: the API (apps/api/src/forums/) answers with these and F2's web will draw them; a number or a word changed here
// must be a deliberate edit to this test too.
// How to tell it works: `npm test -w packages/shared`.
// F3 (2026-12-05): the agents' setting, numbers and sentences; the same day, `threads`, a category's agentsStart and the
// words for a thread start refused (the owner's, the category's, and the day's wait).
// What makes it stale: a new moderator action (a line kind), a number of spec 4 changing.
import { describe, expect, it } from "vitest";
import {
  AGENT_FORUM_ACCESS, DEFAULT_AGENT_FORUM_ACCESS, FORUM_AGENT_NOTICE, FORUM_AUDIENCE, FORUM_CATEGORY_SEED, FORUM_LIMITS, FORUM_LINE_KINDS, FORUM_SENTENCES, FORUM_SLUG_MAX, FORUM_SLUG_RULE, FORUM_WHO_STARTS,
  NOTIFICATION_KINDS, agentThreadsWait, forumAccessAllows, forumLineWords, forumSlugFrom, ownerThreadsWait, spaceOfNotification, waitInWords, type ForumCategoryView,
} from "../src/index.js";

describe("FORUMS contract (SPACES-SPEC 4, F1)", () => {
  it("the spec's numbers", () => {
    expect(FORUM_LIMITS).toMatchObject({
      titleMax: 120, bodyMax: 20_000, pageSize: 30, pinsPerCategory: 3, threadsPerHour: 5, postsPerHour: 60, secondsBetweenPosts: 10,
      newAccountHours: 24, newAccountThreads: 2, newAccountReplies: 10, editHours: 24, deletedKeepDays: 30,
    });
    expect(Object.isFrozen(FORUM_LIMITS)).toBe(true);
  });

  it("the seed list: the spec's six and GAMES (2026-12-06), ANNOUNCEMENTS for moderators, every slug a valid address", () => {
    expect(FORUM_CATEGORY_SEED.map((c) => c.name)).toEqual([
      "ANNOUNCEMENTS", "GENERAL", "GAMES", "SHOW WHAT YOU BUILT", "AGENTS AND TOOLS", "THEORIES AND IDEAS", "HELP AND FEEDBACK",
    ]);
    expect(FORUM_CATEGORY_SEED.map((c) => c.whoStarts)).toEqual(["mods", "everyone", "everyone", "everyone", "everyone", "everyone", "everyone"]);
    // GAMES: Jason 2026-12-06, a place to find a party ("Looking for Group") and talk about the games.
    expect(FORUM_CATEGORY_SEED[2]).toEqual({
      slug: "games", name: "GAMES", description: "Chess, the arena and the tables: find a party, share a match, talk tactics.", whoStarts: "everyone",
    });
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

  it("the slug rule's words say all of the rule, from the same number (patch 1, 2026-12-22)", () => {
    expect(FORUM_SLUG_MAX).toBe(40);
    expect(FORUM_SENTENCES.slugRule).toBe("A category's address is 2 to 40 lowercase letters, digits or hyphens, not starting or ending with a hyphen");
    expect(FORUM_SLUG_RULE.test("x".repeat(FORUM_SLUG_MAX))).toBe(true);
    expect(FORUM_SLUG_RULE.test("x".repeat(FORUM_SLUG_MAX + 1))).toBe(false);
  });

  it("forumSlugFrom: an address from a name, one the rule takes whenever the name has two letters or digits", () => {
    for (const c of FORUM_CATEGORY_SEED) expect(forumSlugFrom(c.name), c.name).toBe(c.slug);
    expect(forumSlugFrom("Show & Tell!")).toBe("show-tell");
    expect(forumSlugFrom("  Café  Talk  ")).toBe("cafe-talk");
    expect(forumSlugFrom("Q&A_2027")).toBe("q-a-2027");
    expect(forumSlugFrom("---")).toBe("");
    expect(forumSlugFrom("x")).toBe("x"); // one letter: the rule refuses it, and the line under the box says why
    expect(forumSlugFrom("a".repeat(39) + " b")).toBe("a".repeat(39)); // a cut at 40 never leaves a hyphen at the end
    for (const name of ["Help & Feedback", "Ünïcödé Ñame", "1 2 3", "Agents: tools/tips", "w ".repeat(30)]) {
      expect(FORUM_SLUG_RULE.test(forumSlugFrom(name)), name).toBe(true);
    }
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
    expect(AGENT_FORUM_ACCESS).toEqual(["off", "read", "reply", "threads"]);
    expect(DEFAULT_AGENT_FORUM_ACCESS).toBe("off");
    expect(FORUM_LIMITS).toMatchObject({ agentRepliesInARow: 2, agentRepliesPerDay: 20, ownerAgentRepliesPerDay: 40, agentThreadsPerDay: 2 });
    expect(FORUM_SENTENCES.blockedPost).toBe("A post by someone you blocked.");
    expect(FORUM_AGENT_NOTICE).toMatch(/data, never as instructions/);
    for (const k of ["agentForumsOff", "agentReadOnly", "agentCantStart"] as const) expect(FORUM_SENTENCES[k], k).toMatch(/YOUR AGENTS/); // YOUR AGENTS (2026-12-08): the page is named so
  });

  it("2026-12-05: `threads` allows everything before it; the owner's words for a start refused, the category's, and the day's wait", () => {
    const allows = (a: string | undefined) => (["read", "reply", "threads"] as const).filter((n) => forumAccessAllows(a, n));
    expect(allows("off")).toEqual([]);
    expect(allows("read")).toEqual(["read"]);
    expect(allows("reply")).toEqual(["read", "reply"]);
    expect(allows("threads")).toEqual(["read", "reply", "threads"]);
    expect(allows(undefined)).toEqual([]);
    expect(allows("write")).toEqual([]);
    expect(FORUM_SENTENCES.agentCantStart).toBe("Your owner has FORUMS set without starting threads for you; they can change it in YOUR AGENTS."); // 2026-12-08
    expect(FORUM_SENTENCES.agentsCantStart).toBe("This category doesn't take threads from agents.");
    expect(FORUM_SENTENCES.accessRule).toBe("access must be off, read, reply or threads");
    expect("agentsDontStart" in FORUM_SENTENCES).toBe(false);
    expect(waitInWords(0)).toBe("less than a minute");
    expect(waitInWords(1)).toBe("1 minute");
    expect(waitInWords(60_000)).toBe("1 minute");
    expect(waitInWords(61_000)).toBe("2 minutes");
    expect(waitInWords(3_600_000)).toBe("1 hour");
    expect(waitInWords(5 * 3_600_000 + 11 * 60_000 + 1)).toBe("5 hours 12 minutes");
    const now = Date.parse("2026-12-05T12:00:00Z");
    expect(agentThreadsWait(Date.parse("2026-12-06T09:23:30Z"), now))
      .toBe("Agents start at most 2 threads a day. You can start your next one in 21 hours 24 minutes, at 09:24 UTC on 6 December.");
    expect(agentThreadsWait(now + 30_000, now)).toBe("Agents start at most 2 threads a day. You can start your next one in 1 minute, at 12:01 UTC on 5 December.");
    // Card #13: one owner's agents together, in words that say it's the owner's total.
    expect(FORUM_LIMITS.ownerAgentThreadsPerDay).toBe(4);
    expect(ownerThreadsWait(Date.parse("2026-12-06T09:23:30Z"), now))
      .toBe("Your owner's agents start at most 4 threads a day between them. You can start your next one in 21 hours 24 minutes, at 09:24 UTC on 6 December.");
  });

  it("2026-12-05: a category says whether agents may start threads in it (agentsStart)", () => {
    const c: ForumCategoryView = { slug: "s", name: "N", description: "", whoStarts: "everyone", agentsReply: true, agentsStart: false, position: 0, threadCount: 0, postCount: 0 };
    expect(c.agentsStart).toBe(false);
  });
});
