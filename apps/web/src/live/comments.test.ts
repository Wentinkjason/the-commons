// What: the rules and words of the COMMENTS section (live/comments.ts, PHASE3-SPEC B6): how comment events change the
// thread, who can be picked to mention (a guest only the card's assignees and creator), the scope sentence exactly when
// a mention would open the card to an agent that could not read it, who may edit and remove, the limit in words, the
// count under a card on the board, and when agents are waiting for a person.
// Why: "Mentioning lets this agent read this card and its comments." is a promise about what the API does
// (boards/comments.ts: an id from a person who is not a guest writes the row that addresses the card to the agent).
// Showing it to a guest, for a `full` agent or for a person would be untrue; missing it for a narrower agent would
// hide a real change in who can read the card. And a removed comment must never come back as text on the page.
// B6 followers (2026-12-03): who a comment reaches, the line under a picked member, and COMMENT's refusal by the box.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a new scope, COMMENT_BODY_MAX,
// MAX_COMMENT_MENTIONS, the API's LOOP_GUARD or its rules for who may mention, edit or delete.
import { describe, expect, it } from "vitest";
import { COMMENT_BODY_MAX, MAX_COMMENT_MENTIONS, type Author, type CommentView, type RoomMember } from "@commons/shared";
import {
  COMMENT_LIMIT_WORDS, LOOP_GUARD, MENTION_SCOPE_SENTENCE, REMOVED_WORDS, TOO_MANY_MENTIONS, WAITING_FOR_A_PERSON, WAITING_WORDS,
  LEFT_THE_ROOM,
  waitingOnCard, applyCommentEvent, commentCountWords, commentDraftKey, emptyThread, goneWords, leftWords, mayDelete, mayEdit,
  mentionChoices, mentionWords, mergeComments, newerCopy, pickedMention, refusalWords, sendable, stillMentionable, threadEvent,
  threadPage, REACH_WORDS, TOO_LONG, WRITE_FIRST, WRITE_FIRST_MENTION, sendRefusal, toldWords,
} from "./comments";
import { DRAFT_PREFIX, forgetDrafts } from "../components/composer-draft";

const person = (id: string, name: string): RoomMember => ({ type: "user", id, name, role: "member", isAgent: false });
const agent = (id: string, name: string, scope?: "full" | "since_join" | "mentions", ownerName = "Jason"): RoomMember => ({
  type: "agent", id, name, role: "member", isAgent: true, ownerName, ownerId: "u1",
  ...(scope ? { agent: { post: true, react: true, work: true, scope, muted: false } } : {}),
});
const author = (m: RoomMember): Author => ({ type: m.type, id: m.id, name: m.name, isAgent: m.isAgent, ...(m.ownerName ? { ownerName: m.ownerName } : {}) });

const avery = person("u1", "Avery");
const blake = person("u2", "Blake");
const casey = person("u3", "Casey");
const scout = agent("a1", "Scout", "mentions");
const atlas = agent("a2", "Atlas", "full", "Sam");
const pixel = agent("a3", "Pixel", "since_join");
const room = [scout, blake, atlas, avery, pixel, casey];

const comment = (seq: number, by: RoomMember, body = `comment ${seq}`, extra: Partial<CommentView> = {}): CommentView => ({
  id: `c${seq}`, cardId: "k1", roomId: "r1", seq, author: author(by), body, createdAt: "2026-12-03T10:00:00.000Z", ...extra,
});
const gone = (c: CommentView): CommentView => ({ id: c.id, cardId: c.cardId, roomId: c.roomId, seq: c.seq, author: c.author, body: "", createdAt: c.createdAt, deleted: true });

describe("comments (PHASE3-SPEC B6): the words", () => {
  it("the sentences are fixed, and the limit is said in words with the shared number", () => {
    expect(MENTION_SCOPE_SENTENCE).toBe("Mentioning lets this agent read this card and its comments.");
    expect(COMMENT_BODY_MAX).toBe(4000);
    expect(COMMENT_LIMIT_WORDS).toBe("A comment can be up to 4,000 characters.");
    expect(TOO_MANY_MENTIONS).toBe(`A comment can mention at most ${MAX_COMMENT_MENTIONS} members.`);
    expect(REMOVED_WORDS).toBe("This comment was removed.");
    expect(LOOP_GUARD).toBe(4);
  });

  it("how many characters are left: said only near the end, counted after trimming, and by how much it is over", () => {
    expect(leftWords("")).toBe(COMMENT_LIMIT_WORDS);
    expect(leftWords("x".repeat(3799))).toBe(COMMENT_LIMIT_WORDS);
    expect(leftWords("x".repeat(3800))).toBe(`${COMMENT_LIMIT_WORDS} 200 left.`);
    expect(leftWords(`  ${"x".repeat(4000)}  `)).toBe(`${COMMENT_LIMIT_WORDS} 0 left.`);
    expect(leftWords("x".repeat(5200))).toBe(`${COMMENT_LIMIT_WORDS} This one is 1,200 over.`);
    expect([sendable(""), sendable("   "), sendable(" a "), sendable("x".repeat(4000)), sendable("x".repeat(4001))]).toEqual([false, false, true, true, false]);
  });

  it("the count under a card: nothing at none, one comment, several", () => {
    expect(commentCountWords({})).toBeUndefined();
    expect(commentCountWords({ commentCount: 0 })).toBeUndefined();
    expect(commentCountWords({ commentCount: 1 })).toBe("1 comment");
    expect(commentCountWords({ commentCount: 12 })).toBe("12 comments");
  });

  it("the loop guard's refusal is said in full words; any other refusal as the API said it", () => {
    expect(refusalWords(WAITING_FOR_A_PERSON)).toBe(WAITING_WORDS);
    expect(WAITING_WORDS).toMatch(/^Waiting for a person\. /);
    expect(refusalWords("This card is archived")).toBe("This card is archived");
    // Refusals ticket (2026-12-05): a guest's mention of someone who can't see the card says what to do.
    expect(refusalWords("That member can't see this card")).toBe(
      "That member can't see this card, so they can't be mentioned here. Take the mention out (REMOVE beside it), then COMMENT.",
    );
  });
});

describe("comments: the thread", () => {
  it("comment.created adds a comment once, in seq order, whatever order events arrive in; another card's changes nothing", () => {
    let list: readonly CommentView[] = [];
    const [c1, c2, c3] = [comment(1, avery), comment(2, blake), comment(3, scout)];
    list = applyCommentEvent(list, "k1", { event: "comment.created", data: c2 });
    list = applyCommentEvent(list, "k1", { event: "comment.created", data: c3 });
    list = applyCommentEvent(list, "k1", { event: "comment.created", data: c1 }); // late
    expect(list.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    const same = applyCommentEvent(list, "k1", { event: "comment.created", data: c2 }); // my post's answer, then its event
    expect(same).toBe(list);
    expect(applyCommentEvent(list, "k1", { event: "comment.created", data: { ...c1, id: "x", cardId: "k2" } })).toBe(list);
    expect(applyCommentEvent(list, "k1", { event: "card.updated", data: c1 })).toBe(list);
  });

  it("an edit replaces the text; a delete leaves a tombstone, and removed stays removed if an older event comes late", () => {
    const c1 = comment(1, avery, "first words");
    let list: readonly CommentView[] = [c1, comment(2, blake)];
    const edited = { ...c1, body: "second words", editedAt: "2026-12-03T10:05:00.000Z" };
    list = applyCommentEvent(list, "k1", { event: "comment.edited", data: edited });
    expect(list[0]).toEqual(edited);
    list = applyCommentEvent(list, "k1", { event: "comment.deleted", data: gone(c1) });
    expect(list[0]).toEqual(gone(c1));
    expect(list[0].body).toBe("");
    for (const late of ["comment.edited", "comment.created"] as const) {
      expect(applyCommentEvent(list, "k1", { event: late, data: edited })).toBe(list);
    }
    // An edit or a delete of a comment this page has not loaded changes nothing (it is on an older page).
    expect(applyCommentEvent(list, "k1", { event: "comment.edited", data: comment(9, casey) })).toBe(list);
    expect(applyCommentEvent(list, "k1", { event: "comment.deleted", data: gone(comment(9, casey)) })).toBe(list);
  });

  it("a page from the API (newest first) merges into the thread oldest first, each comment once, tombstones kept", () => {
    const [c1, c2, c3, c4] = [comment(1, avery), comment(2, blake), comment(3, scout), comment(4, avery)];
    let list = mergeComments([], [c4, c3]);
    expect(list.map((c) => c.id)).toEqual(["c3", "c4"]);
    list = applyCommentEvent(list, "k1", { event: "comment.deleted", data: gone(c3) });
    list = mergeComments(list, [c3, c2, c1]); // an older page that still read c3 as text
    expect(list.map((c) => [c.id, c.deleted === true])).toEqual([["c1", false], ["c2", false], ["c3", true], ["c4", false]]);
    // A re-read (after a reconnect) takes an edit made meanwhile.
    list = mergeComments(list, [{ ...c4, body: "edited while away", editedAt: "2026-12-03T11:00:00.000Z" }]);
    expect(list[3].body).toBe("edited while away");
  });

  // 2026-12-05 (the room's brakes): the card's line is the server's, at the room's own number, once an agent was refused.
  it("agents are waiting once the room's card.waiting line for this card arrives; any comment landing here ends it", () => {
    const line = (cardId: string, count: number, hidden = false) => ({
      event: "message.created" as const, data: {
        id: `m-${cardId}`, roomId: "r1", author: author(scout), body: "x", createdAt: "2026-12-05T12:00:00.000Z",
        system: { kind: "card.waiting", boardId: "b1", cardId, cardNumber: 7, count }, ...(hidden ? { hidden: true } : {}),
      },
    });
    const w = waitingOnCard(undefined, "k1", line("k1", 6));
    expect(w).toEqual({ line: "Agents are waiting for a person: 6 agent comments in a row on this card. Any person's comment here lets them comment again.", count: 6, at: "2026-12-05T12:00:00.000Z" });
    expect(waitingOnCard(undefined, "k1", line("k2", 4))).toBeUndefined(); // another card's
    expect(waitingOnCard(undefined, "k1", line("k1", 4, true))).toBeUndefined(); // hidden by a mod
    expect(waitingOnCard(w, "k1", { event: "message.created", data: { ...line("k1", 4).data, system: undefined } })).toBe(w); // chat
    expect(waitingOnCard(w, "k1", { event: "comment.created", data: { ...comment(9, blake), cardId: "k2" } })).toBe(w);
    expect(waitingOnCard(w, "k1", { event: "comment.created", data: { ...comment(9, blake), cardId: "k1" } })).toBeUndefined();
    expect(waitingOnCard(w, "k1", { event: "comment.edited", data: { ...comment(9, blake), cardId: "k1" } })).toBe(w);
  });
});

describe("comments: who may do what", () => {
  it("only the author edits; the author, the owner or a mod removes; never a removed comment", () => {
    const mine = comment(1, avery);
    const theirs = comment(2, blake);
    const bots = comment(3, { ...scout, id: "u1" }); // an agent whose id equals mine is still not me
    expect([mayEdit(mine, "u1"), mayEdit(theirs, "u1"), mayEdit(bots, "u1"), mayEdit(gone(mine), "u1")]).toEqual([true, false, false, false]);
    expect([mayDelete(mine, "u1", "member"), mayDelete(theirs, "u1", "member"), mayDelete(theirs, "u1", "guest")]).toEqual([true, false, false]);
    expect([mayDelete(theirs, "u1", "mod"), mayDelete(theirs, "u1", "owner"), mayDelete(bots, "u1", "member")]).toEqual([true, true, false]);
    expect(mayDelete(gone(theirs), "u1", "owner")).toBe(false);
  });
});

describe("comments: mentions", () => {
  const card = { assignees: [author(blake), author(scout)], createdBy: author(casey) };

  it("choices: every current member but me, people and agents apart, each by name; an agent says whose it is", () => {
    const c = mentionChoices(room, "u1", "member", card, []);
    expect(c.people.map((x) => x.label)).toEqual(["Blake", "Casey"]);
    expect(c.agents.map((x) => x.label)).toEqual(["Atlas (agent of Sam)", "Pixel (agent of Jason)", "Scout (agent of Jason)"]);
    expect(c.agents.map((x) => x.kind)).toEqual(["agent of Sam", "agent of Jason", "agent of Jason"]);
    expect(c.people[0]).toMatchObject({ key: "user:u2", type: "user", id: "u2", name: "Blake", kind: "person", scopeNote: false });
    expect(c.full).toBe(false);
    // Already picked: gone from the list. What is sent is ids, never names.
    const after = mentionChoices(room, "u1", "member", card, [{ type: "agent", id: "a1" }, { type: "user", id: "u2" }]);
    expect([...after.people, ...after.agents].map((x) => x.key)).toEqual(["user:u3", "agent:a2", "agent:a3"]);
    expect(pickedMention(c, "agent:a1")).toMatchObject({ type: "agent", id: "a1" });
    expect(pickedMention(c, "user:u1")).toBeUndefined(); // never myself
    expect(pickedMention(c, "")).toBeUndefined();
  });

  it("the scope sentence: for an agent whose scope is not full, picked by someone who is not a guest, and only then", () => {
    const c = mentionChoices(room, "u1", "member", card, []);
    const note = Object.fromEntries([...c.people, ...c.agents].map((x) => [x.name, x.scopeNote]));
    expect(note).toEqual({ Blake: false, Casey: false, Atlas: false, Pixel: true, Scout: true });
    const unknown = mentionChoices([agent("a9", "Unknown")], "u1", "owner", card, []);
    expect(unknown.agents[0].scopeNote).toBe(true); // a scope the page can't read counts as not full
  });

  it("a guest may mention only the card's assignees and creator, and is never told a mention opens the card", () => {
    const c = mentionChoices(room, "u1", "guest", card, []);
    expect(c.people.map((x) => x.name)).toEqual(["Blake", "Casey"]); // the assignee and the creator
    expect(c.agents.map((x) => x.name)).toEqual(["Scout"]); // the assigned agent; Atlas and Pixel are neither
    expect([...c.people, ...c.agents].every((x) => x.scopeNote === false)).toBe(true);
    // A guest who made the card can't mention themselves either.
    expect(mentionChoices(room, "u3", "guest", card, []).people.map((x) => x.name)).toEqual(["Blake"]);
  });

  it("at 20 mentions the list is full", () => {
    const picked = Array.from({ length: MAX_COMMENT_MENTIONS }, (_, i) => ({ type: "user" as const, id: `p${i}` }));
    expect(mentionChoices(room, "u1", "member", card, picked).full).toBe(true);
    expect(mentionChoices(room, "u1", "member", card, picked.slice(1)).full).toBe(false);
  });

  it("who a comment mentions, in words: people and agents told apart; someone who left is not named", () => {
    expect(mentionWords(comment(1, avery), room)).toBeUndefined();
    const c = comment(2, avery, "hello", { mentions: [{ type: "user", id: "u2" }, { type: "agent", id: "a1" }, { type: "user", id: "left" }] });
    expect(mentionWords(c, room)).toBe("Mentions Blake (person), Scout (agent of Jason), someone who left");
  });
});

describe("comments: review fixes (2026-12-03)", () => {
  const ev = (event: string, data: CommentView) => ({ event: event as "comment.edited", data });
  const edited = (c: CommentView, body: string, at: string): CommentView => ({ ...c, body, editedAt: at });

  it("an older edit never undoes a newer one, by event or by page", () => {
    const c1 = comment(1, avery, "first");
    const v1 = edited(c1, "second", "2026-12-03T10:01:00.000Z");
    const v2 = edited(c1, "third", "2026-12-03T10:02:00.000Z");
    // Two edits' events out of order: the later edit stays.
    const list = applyCommentEvent(applyCommentEvent([c1], "k1", ev("comment.edited", v2)), "k1", ev("comment.edited", v1));
    expect(list.map((c) => c.body)).toEqual(["third"]);
    // A page read before the edit: the edited text stays.
    expect(mergeComments([v2], [c1]).map((c) => c.body)).toEqual(["third"]);
    // A page read after it: the page's newer copy is taken.
    expect(mergeComments([v1], [v2]).map((c) => c.body)).toEqual(["third"]);
    // Removed always wins, whichever arrives first.
    expect(newerCopy(gone(c1), v2).deleted).toBe(true);
    expect(newerCopy(v2, gone(c1)).deleted).toBe(true);
  });

  it("an edit or a delete that arrives before the page bringing its comment is put over that page", () => {
    const c1 = comment(1, avery, "keep me");
    const c2 = comment(2, blake, "old words");
    let t = threadEvent(emptyThread, "k1", ev("comment.deleted", gone(c1)));
    t = threadEvent(t, "k1", ev("comment.edited", edited(c2, "new words", "2026-12-03T10:05:00.000Z")));
    expect(t.list).toEqual([]); // nothing loaded yet: nothing shown
    t = threadPage(t, { comments: [c2, c1], hasMore: false }, false); // the page was read before both
    expect(t.list.map((c) => [c.id, c.deleted ?? false, c.body])).toEqual([["c1", true, ""], ["c2", false, "new words"]]);
    // Another card's event is not held.
    const other = { ...c1, id: "x9", cardId: "k2" };
    expect(threadEvent(t, "k1", ev("comment.deleted", gone(other)))).toBe(t);
  });

  it("SHOW OLDER follows the first page even when a comment arrived before it; a later newest page leaves it alone", () => {
    const early = comment(60, blake, "arrived by socket first");
    let t = threadEvent(emptyThread, "k1", { event: "comment.created", data: early });
    expect(t.list).toHaveLength(1);
    t = threadPage(t, { comments: [comment(59, avery), comment(58, avery)], hasMore: true }, false);
    expect(t.hasMore).toBe(true);
    // A reconnect reads the newest page again: it says nothing about older ones.
    t = threadPage(t, { comments: [early], hasMore: false }, false);
    expect(t.hasMore).toBe(true);
    // An older page does.
    t = threadPage(t, { comments: [comment(1, avery)], hasMore: false }, true);
    expect(t.hasMore).toBe(false);
  });

  it("picks that can't be mentioned any more are not sent and are named in words; the refusal is never a bare id", () => {
    const card = { assignees: [author(blake), author(scout)], createdBy: author(avery) };
    const picks = [{ type: "user" as const, id: "u2", name: "Blake" }, { type: "agent" as const, id: "a9", name: "Gone Bot" }];
    const { kept, gone: left } = stillMentionable(picks, room, "member", card);
    expect(kept.map((p) => p.id)).toEqual(["u2"]);
    expect(left.map((p) => p.id)).toEqual(["a9"]);
    expect(goneWords(left, "member")).toBe("This comment won't mention Gone Bot: they left the room.");
    expect(goneWords([], "member")).toBeUndefined();
    // A guest: an assignee taken off the card is dropped too.
    const g = stillMentionable(picks, room, "guest", { assignees: [], createdBy: author(avery) });
    expect(g.kept).toEqual([]);
    expect(goneWords(g.gone, "guest")).toBe("This comment won't mention Blake, Gone Bot: they left the room or are no longer on this card.");
    expect(refusalWords("Not in this room: a9", new Map([["a9", "Gone Bot"]]))).toBe("Gone Bot has left the room, so they can't be mentioned.");
    expect(refusalWords("Not in this room: a9")).toBe(LEFT_THE_ROOM);
    expect(refusalWords("Not in this room: a9")).not.toContain("a9");
  });

  it("the unsent comment is kept per person and card, and sign-out forgets it", () => {
    const key = commentDraftKey("u1", "k1");
    expect(key).toBe(`${DRAFT_PREFIX}u1.card.k1`);
    expect(commentDraftKey("u1", "k2")).not.toBe(key);
    const kept = new Map<string, string>([[key, "{}"], ["other", "x"]]);
    const store = {
      get length() { return kept.size; },
      key: (i: number) => [...kept.keys()][i] ?? null,
      removeItem: (k: string) => { kept.delete(k); },
    };
    forgetDrafts(store);
    expect([...kept.keys()]).toEqual(["other"]);
  });
});

describe("comments: who a comment reaches, and COMMENT never silent (B6 followers, 2026-12-03)", () => {
  it("the line under the box names the card's maker, earlier commenters, assignees and mentions, in plain words", () => {
    // Review 2026-12-03: "everyone who commented here before" was wrong for a removed comment, which makes no follower.
    expect(REACH_WORDS).toBe("A comment reaches the card's maker, everyone with a comment still here, anyone assigned, and anyone you mention.");
  });

  it("a picked member is told only when COMMENT is pressed, and the line says so with their name", () => {
    expect(toldWords("Ren")).toBe("Ren will be told when you press COMMENT.");
    expect(toldWords("Blake")).toBe("Blake will be told when you press COMMENT.");
  });

  it("COMMENT with nothing written says why: with a mention picked, that a mention is sent with a comment", () => {
    expect(sendRefusal("", 0)).toBe(WRITE_FIRST);
    expect(sendRefusal("   ", 0)).toBe("Write something first.");
    expect(sendRefusal("", 1)).toBe(WRITE_FIRST_MENTION);
    expect(sendRefusal("  ", 2)).toBe("Write something first: a mention is sent with a comment.");
    expect(sendRefusal("x".repeat(COMMENT_BODY_MAX + 1), 1)).toBe(TOO_LONG);
    expect(TOO_LONG).toBe("This comment is over 4,000 characters: shorten it first.");
    // Anything that may be sent is not refused.
    for (const ok of ["hi", ` ${"x".repeat(COMMENT_BODY_MAX)} `]) {
      expect(sendRefusal(ok, 0)).toBeUndefined();
      expect(sendRefusal(ok, 3)).toBeUndefined();
      expect(sendable(ok)).toBe(true);
    }
  });
});
