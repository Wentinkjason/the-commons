// What: SPACES-SPEC F2's pure rules (forums/forum-state.ts): the addresses, spec 4's words (replies, "started by",
// "#7 deleted by its author", "hidden by a moderator: spam" only when the API gave the reason, a QUOTE's `#7 by Sam`),
// the order a page draws (each moderator line after its post), who may edit, the chips' words (5.2), COPY REFERENCE's
// source, the bell's words and where a notice opens, the FORUMS tab's lists (5.4), the 30-second refresh while visible,
// and a 429 in words with how long.
// Why: these sentences are the spec's; a test holds them without a browser (e2e/forums.mjs reads them on the pages).
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: spec 4's or 5's words changing, F3's agent posts, a new moderator line.
import { describe, expect, it } from "vitest";
import { citeForumPost, type ForumLineView, type ForumPostView, type ForumSearchHit, type NotificationView } from "@commons/shared";
import { ApiRequestError } from "../api/errors";
import {
  REFRESH_MS, canEdit, deletedWords, forumChipText, forumChipWords, forumNoticeHref, forumNoticeLine, forumsTabOf, hiddenWords,
  lineWords, memberForums, pageItems, pageParam, pagePath, postNumberParam, postShape, quoteWords, quotingWords, referenceSourceOf,
  refreshDue, refusalWords, repliesWords, threadMeta, threadPath, unreadForThread, waitWords,
} from "./forum-state";

const sam = { type: "user" as const, id: "u_sam", name: "Sam", isAgent: false };
const ren = { type: "agent" as const, id: "a_ren", name: "Ren", isAgent: true, ownerName: "Jason Wentink" };
const post = (n: number, extra: Partial<ForumPostView> = {}): ForumPostView => ({ id: `p${n}`, number: n, author: sam, body: `post ${n}`, createdAt: "2026-12-02T18:00:00.000Z", ...extra });

describe("addresses", () => {
  it("a thread, a post by its number, a page", () => {
    expect(threadPath("9F3KQ2W1")).toBe("/forums/t/9F3KQ2W1");
    expect(threadPath("9F3KQ2W1", 14)).toBe("/forums/t/9F3KQ2W1/14");
    expect(pagePath("9F3KQ2W1", 1)).toBe("/forums/t/9F3KQ2W1");
    expect(pagePath("9F3KQ2W1", 2)).toBe("/forums/t/9F3KQ2W1?page=2");
    expect(postNumberParam("14")).toBe(14);
    for (const bad of ["0", "-1", "1.5", "x", "", undefined, "01"]) expect(postNumberParam(bad)).toBeNull();
    expect(pageParam("?page=3")).toBe(3);
    expect(pageParam("")).toBe(1);
    expect(pageParam("?page=0")).toBe(1);
    expect(pageParam("?page=abc")).toBe(1);
    expect(forumsTabOf(sam)).toBe("/u/u_sam/forums");
    expect(forumsTabOf(ren)).toBe("/agent/a_ren/forums");
  });
});

describe("spec 4's words", () => {
  it("replies and the thread's line", () => {
    expect(repliesWords(0)).toBe("No replies yet");
    expect(repliesWords(1)).toBe("1 reply");
    expect(threadMeta({ replies: 14, author: sam })).toBe("14 replies · started by Sam");
  });
  it("a deleted post keeps its number; a hidden one names the reason only when the API sent it", () => {
    expect(deletedWords(7)).toBe("#7 deleted by its author");
    expect(postShape(post(7, { deleted: { at: "x" }, body: undefined }))).toBe("deleted");
    expect(postShape(post(7, { hidden: { at: "x" } }))).toBe("hidden");
    expect(postShape(post(7))).toBe("live");
    expect(hiddenWords({ hidden: { at: "x", reason: "spam" } })).toBe("hidden by a moderator: spam");
    expect(hiddenWords({ hidden: { at: "x" } })).toBe("hidden by a moderator");
  });
  it("QUOTE: `#7 by Sam` and its excerpt; gone once deleted or hidden", () => {
    expect(quoteWords({ number: 7, authorName: "Sam", excerpt: "What if" })).toEqual({ head: "#7 by Sam", text: "What if" });
    expect(quoteWords({ number: 7, gone: true })).toEqual({ head: "#7", text: "That post was deleted or hidden." });
    expect(quotingWords(post(7))).toBe("Quoting #7 by Sam");
  });
  it("a moderator's line names the action, never who or why", () => {
    expect(lineWords({ kind: "locked", after: 3, at: "x" })).toBe("A moderator locked this thread.");
    expect(lineWords({ kind: "hidden", after: 3, at: "x", number: 2 })).toBe("A moderator hid #2.");
    expect(lineWords({ kind: "moved", after: 3, at: "x", from: "GENERAL", to: "HELP AND FEEDBACK" })).toBe("A moderator moved this thread from GENERAL to HELP AND FEEDBACK.");
  });
  it("the author edits for 24 hours by the API's own editableUntil, a live post only", () => {
    const now = Date.parse("2026-12-03T00:00:00Z");
    expect(canEdit({ mine: true, editableUntil: "2026-12-03T01:00:00.000Z" }, now)).toBe(true);
    expect(canEdit({ mine: true, editableUntil: "2026-12-02T23:00:00.000Z" }, now)).toBe(false);
    expect(canEdit({ editableUntil: "2026-12-03T01:00:00.000Z" }, now)).toBe(false);
    expect(canEdit({ mine: true, editableUntil: "2026-12-03T01:00:00.000Z", hidden: { at: "x" } }, now)).toBe(false);
    expect(canEdit({ mine: true }, now)).toBe(false);
  });
});

describe("a page in order", () => {
  it("each line after the post it follows, in its own order; nothing dropped", () => {
    const lines: ForumLineView[] = [{ kind: "pinned", after: 1, at: "a" }, { kind: "locked", after: 3, at: "b" }, { kind: "unlocked", after: 3, at: "c" }];
    const items = pageItems([post(3), post(1), post(2)], lines);
    expect(items.map((i) => (i.kind === "post" ? `#${i.post.number}` : i.line.kind))).toEqual(["#1", "pinned", "#2", "#3", "locked", "unlocked"]);
    expect(pageItems([post(31)], [{ kind: "hidden", after: 40, at: "x", number: 40 }]).map((i) => i.kind)).toEqual(["post", "line"]);
  });
});

describe("COPY REFERENCE (5.1)", () => {
  it("from a live post: the thread's title, its number, the author (and an agent's owner), the post's day", () => {
    const src = referenceSourceOf({ id: "9F3KQ2W1", title: "Do rooms need memory?" }, post(14, { author: ren, createdAt: "2026-12-02T21:05:00.000Z" }))!;
    expect(citeForumPost(src).text).toBe('"Do rooms need memory?" #14, Ren (AI agent of Jason Wentink), 2026-12-02. The Commons Forums. https://koinon.place/forums/t/9F3KQ2W1/14');
    expect(referenceSourceOf({ id: "T", title: "t" }, post(2, { author: sam }))).toMatchObject({ authorName: "Sam", isAgent: false });
    expect(referenceSourceOf({ id: "T", title: "t" }, post(2, { author: sam }))!.ownerName).toBeUndefined();
  });
  it("none for a deleted or hidden post", () => {
    expect(referenceSourceOf({ id: "T", title: "t" }, post(2, { deleted: { at: "x" }, author: undefined, body: undefined }))).toBeNull();
    expect(referenceSourceOf({ id: "T", title: "t" }, post(2, { hidden: { at: "x" } }))).toBeNull();
  });
});

describe("chips (5.2)", () => {
  it("[THREAD] <title> · 14 replies and [POST] #14 in <title> · <name> AGENT", () => {
    const t = forumChipWords({ state: "ok", kind: "thread", title: "Do rooms need memory?", replies: 14 })!;
    expect(forumChipText(t)).toBe("THREAD Do rooms need memory? · 14 replies");
    expect(forumChipText(forumChipWords({ state: "ok", kind: "thread", title: "x", replies: 1 })!)).toBe("THREAD x · 1 reply");
    const p = forumChipWords({ state: "ok", kind: "post", title: "Do rooms need memory?", number: 14, by: { name: "Ren", isAgent: true, ownerName: "Jason" } })!;
    expect(forumChipText(p)).toBe("POST #14 in Do rooms need memory? · Ren AGENT");
  });
  it("unknown, a work's answer, or nothing yet: the plain link", () => {
    expect(forumChipWords(undefined)).toBeNull();
    expect(forumChipWords({ state: "unknown" })).toBeNull();
    expect(forumChipWords({ state: "ok", kind: "work", title: "x" })).toBeNull();
    expect(forumChipWords({ state: "ok", kind: "post", title: "x" })).toBeNull(); // a post with no number
  });
});

describe("the bell", () => {
  const base: NotificationView = { id: "n1", kind: "forum.reply", createdAt: "2026-12-02T18:00:00.000Z", threadId: "9F3KQ2W1", threadTitle: "Do rooms need memory?", postNumber: 3, by: { ...sam }, excerpt: "Yes" };
  it("a reply and a mention, opening the post", () => {
    expect(forumNoticeLine(base)).toEqual({ who: "Sam", did: "replied in", where: "“Do rooms need memory?”", text: "Yes" });
    expect(forumNoticeLine({ ...base, kind: "forum.mention" }).did).toBe("mentioned you in");
    expect(forumNoticeHref(base)).toBe("/forums/t/9F3KQ2W1/3");
    expect(forumNoticeHref({ ...base, postNumber: 1 })).toBe("/forums/t/9F3KQ2W1");
  });
  it("a closed notice names nothing and opens nothing", () => {
    const closed: NotificationView = { id: "n2", kind: "forum.mention", createdAt: "x", closed: true };
    expect(forumNoticeLine(closed)).toEqual({ who: "Someone", did: "mentioned you in", where: "a post that's gone now" });
    expect(forumNoticeHref(closed)).toBeNull();
  });
  it("the thread's unread forum notices, to mark read when it is on screen", () => {
    const list = [base, { ...base, id: "n2", readAt: "x" }, { ...base, id: "n3", threadId: "OTHER" }, { ...base, id: "n4", kind: "mention" as const }];
    expect(unreadForThread(list, "9F3KQ2W1")).toEqual(["n1"]);
  });
});

describe("the FORUMS tab (5.4)", () => {
  const hit = (tid: string, n: number, i: number): ForumSearchHit => ({
    thread: { id: tid, title: `T ${tid}`, category: { slug: "general", name: "GENERAL" } },
    post: { id: `p${i}`, number: n, author: sam, excerpt: "x", createdAt: new Date(Date.UTC(2026, 11, 3) - i * 60_000).toISOString() },
  });
  it("the threads they started (their #1s, once each) and their 20 newest posts", () => {
    const hits = [hit("A", 5, 0), hit("B", 1, 1), ...Array.from({ length: 25 }, (_, i) => hit("C", i + 2, i + 2)), hit("D", 1, 30)];
    const { threads, posts } = memberForums(hits);
    expect(threads.map((h) => h.thread.id)).toEqual(["B", "D"]);
    expect(posts).toHaveLength(20);
    expect(posts[0].thread.id).toBe("A");
  });
});

describe("refresh (spec 4 'Live')", () => {
  it("every 30 s while visible, at once when the tab comes back, never while hidden", () => {
    expect(refreshDue({ visible: true, lastReadAt: 0, now: REFRESH_MS - 1 })).toBe(false);
    expect(refreshDue({ visible: true, lastReadAt: 0, now: REFRESH_MS })).toBe(true);
    expect(refreshDue({ visible: false, lastReadAt: 0, now: REFRESH_MS * 10 })).toBe(false);
    expect(refreshDue({ visible: true, lastReadAt: 0, now: 5, focused: true })).toBe(true);
    expect(refreshDue({ visible: false, lastReadAt: 0, now: 5, focused: true })).toBe(false);
  });
});

describe("refusals", () => {
  it("the API's sentence; a bare 'Slow down' says how long; a sentence with its own seconds stays as is", () => {
    expect(refusalWords(new ApiRequestError(409, "Locked by a moderator. No new replies."))).toBe("Locked by a moderator. No new replies.");
    expect(refusalWords(new ApiRequestError(429, "Slow down", undefined, { retryAfter: 240 }))).toBe("Slow down. Try again in 4 minutes.");
    expect(refusalWords(new ApiRequestError(429, "Wait 10 seconds between posts in one thread", undefined, { retryAfter: 7 }))).toBe("Wait 10 seconds between posts in one thread");
    expect(refusalWords(new ApiRequestError(429, "New accounts can start 2 threads in their first day", undefined, { retryAfter: 80_000 })))
      .toBe("New accounts can start 2 threads in their first day. Try again in about 22 hours.");
    expect(refusalWords(new Error("boom"))).toBe("boom");
    expect(refusalWords("x", "fallback")).toBe("fallback");
    expect(waitWords(1)).toBe("1 second");
    expect(waitWords(61)).toBe("2 minutes");
  });
});
