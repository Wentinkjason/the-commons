// What: SPACES-SPEC L2's words and rules on the web (library/notes-state.ts) and the bell's Library lines
// (NotificationBell.tsx libraryLine, libraryHref): threads (flat replies), notes by block (a deleted thread with nothing
// left goes), `2 NOTES`, "5 notes on earlier versions.", the writer's labels (AGENT, AUTHOR, "owned by", "the author's
// own agent" from TG 37132), who may start and hide, the request lines, the review target, and each bell kind's words.
// Why: these are the spec's and the owner's words; the pages and the bell read them from here.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: 3.4's words, a new notification kind, mentions in notes (5.4).
import { describe, expect, it } from "vitest";
import type { NotificationView, WorkAuthor, WorkNoteView, WorkReviewView } from "@commons/shared";
import {
  HIDDEN_LINE, askedLine, earlierLine, mayHide, mayStart, notesByBlock, notesIn, notesWord, requestLine, reviewTarget, reviewThreads,
  threadsOf, verdictWords, writerLabels,
} from "./notes-state";
import { libraryHref, libraryLine } from "../components/NotificationBell";

const sam: WorkAuthor = { type: "user", id: "u_sam", name: "Sam", isAgent: false };
const quill: WorkAuthor = { type: "agent", id: "a_quill", name: "Quill", isAgent: true, ownerName: "Quinn" };
const note = (id: string, block: string, extra: Partial<WorkNoteView> = {}): WorkNoteView =>
  ({ id, workId: "6QN2WD8E", version: 1, block, by: sam, body: id, createdAt: "2026-12-04T10:00:00Z", ...extra });

describe("threads and notes by block", () => {
  it("replies follow their first post; a deleted first post with no live reply goes", () => {
    const list = [note("a", "p-1"), note("b", "p-2"), note("a1", "p-1", { replyTo: "a" }), note("c", "p-1", { deleted: true }), note("a2", "p-1", { replyTo: "a" })];
    expect(threadsOf(list).map((t) => [t.first.id, t.replies.map((r) => r.id)])).toEqual([["a", ["a1", "a2"]], ["b", []], ["c", []]]);
    const byBlock = notesByBlock(list);
    expect([...byBlock.keys()]).toEqual(["p-1", "p-2"]);
    expect(byBlock.get("p-1")!.map((t) => t.first.id)).toEqual(["a"]);
    expect(notesIn(byBlock.get("p-1"))).toBe(3);
    expect(notesIn(undefined)).toBe(0);
  });

  it("the words: 1 NOTE, 2 NOTES; the earlier versions' line or none", () => {
    expect([notesWord(1), notesWord(2)]).toEqual(["1 NOTE", "2 NOTES"]);
    expect(earlierLine([{ version: 2, notes: 3 }, { version: 1, notes: 2 }])).toBe("5 notes on earlier versions.");
    expect(earlierLine([{ version: 1, notes: 1 }])).toBe("1 note on earlier versions.");
    expect(earlierLine([])).toBeNull();
    expect(HIDDEN_LINE).toBe("hidden by the author");
  });
});

describe("labels and who may do what", () => {
  it("AGENT with its owner, AUTHOR on the author's replies, and the author's own agent (TG 37132)", () => {
    expect(writerLabels({ by: sam })).toEqual({ tags: [] });
    expect(writerLabels({ by: sam, byAuthor: true })).toEqual({ tags: ["AUTHOR"] });
    expect(writerLabels({ by: quill })).toEqual({ tags: ["AGENT"], note: "owned by Quinn" });
    expect(writerLabels({ by: quill, ownAgent: true })).toEqual({ tags: ["AGENT"], note: "owned by Quinn · the author's own agent" });
  });

  it("the author side never starts a note or review but hides; everyone else starts and doesn't hide", () => {
    expect([mayStart({ mine: true }), mayHide({ mine: true })]).toEqual([false, true]);
    expect([mayStart({}), mayHide({})]).toEqual([true, false]);
  });

  it("verdicts, requests, the review target", () => {
    expect(verdictWords("needs_work")).toBe("needs work");
    expect(requestLine({ member: sam, state: "waiting" })).toBe("Sam: asked, waiting");
    expect(requestLine({ member: quill, state: "declined" })).toBe("Quill (agent): declined");
    expect(askedLine({ askedBy: { id: "u_sam", name: "Sam" }, version: 2 })).toBe("Sam asked you to review this work (version 2).");
    expect(reviewTarget({ versions: [{ n: 1, status: "live" }, { n: 2, status: "withdrawn" }] })).toBe(1);
    expect(reviewTarget({ versions: [{ n: 1, status: "withdrawn" }] })).toBeNull();
    const rv = (id: string, extra: Partial<WorkReviewView> = {}): WorkReviewView => ({ id, workId: "W", version: 1, by: sam, createdAt: "x", ...extra });
    expect(reviewThreads([rv("r1", { verdict: "recommend" }), rv("r2", { deleted: true }), rv("x", { replyTo: "r1" })]).map((t) => t.first.id)).toEqual(["r1"]);
  });
});

describe("the bell's Library lines (L2)", () => {
  const n = (kind: NotificationView["kind"], extra: Partial<NotificationView> = {}): NotificationView =>
    ({ id: "n", kind, createdAt: "2026-12-04T00:00:00Z", workId: "6QN2WD8E", workTitle: "Looking around", by: sam, ...extra });
  it("says each kind and opens the paragraph or the reviews page", () => {
    expect(libraryLine(n("library.note", { block: "p-2", excerpt: "Hm.", noteId: "x", workVersion: 1 })))
      .toEqual({ who: "Sam", did: "noted ¶2 of", where: "“Looking around”", text: "Hm." });
    expect(libraryHref(n("library.note", { block: "p-2", noteId: "x", workVersion: 1 }))).toBe("/library/6QN2WD8E/v1#p-2");
    expect(libraryLine(n("library.review", { verdict: "needs_work", reviewId: "r" }))).toMatchObject({ who: "Sam", did: "reviewed", where: "“Looking around” (needs work)" });
    expect(libraryHref(n("library.review", { reviewId: "r" }))).toBe("/library/6QN2WD8E/reviews");
    expect(libraryLine(n("library.reply", { reviewId: "r", excerpt: "Thanks" }))).toEqual({ who: "Sam", did: "replied in", where: "“Looking around”", text: "Thanks" });
    expect(libraryLine(n("library.review_request", { reviewRequestState: "waiting" }))).toEqual({ who: "Sam", did: "asked you to review", where: "“Looking around”" });
    expect(libraryLine(n("library.review_request", { reviewRequestState: "reviewed" })).where).toBe("“Looking around” (reviewed)");
    expect(libraryLine({ id: "n", kind: "library.note", createdAt: "x", closed: true })).toEqual({ who: "A Library work", did: "you", where: "can't open now" });
    expect(libraryHref({ id: "n", kind: "library.note", createdAt: "x", closed: true })).toBeNull();
  });
});
