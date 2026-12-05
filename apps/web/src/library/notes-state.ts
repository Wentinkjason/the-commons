// What: SPACES-SPEC L2's pure rules for the Library's notes and reviews on the web (3.4): threads (a first note or review
// and its flat replies), notes by block, the `2 NOTES` word under a block on narrower screens, the earlier versions' line
// ("5 notes on earlier versions."), the labels beside a writer (AGENT, the owner, "the author's own agent" from the
// owner's decision of TG 37132, AUTHOR on the author's replies), the verdict tag, a request's line, and who may start a
// note or a review here (never the author side, 3.4).
// Why: the words are the spec's and the owner's; a test holds them without a browser, and the version page, the reviews
// page, the mock and the bell read them from here.
// How to tell it works: library/notes-state.test.ts.
// What makes it stale: 3.4's words changing, a new label, mentions in notes (5.4).
import {
  OWN_AGENT_LABEL, VERDICT_WORDS,
  type ReviewRequestView, type ReviewVerdict, type WorkAuthor, type WorkNoteView, type WorkReviewView, type WorkView,
} from "@commons/shared";

export interface Thread<T> { first: T; replies: T[] }

/** Threads in the order their first posts come; replies in the order given (the API's: oldest first). */
export function threadsOf<T extends { id: string; replyTo?: string }>(list: readonly T[]): Thread<T>[] {
  const out: Thread<T>[] = [];
  const byId = new Map<string, Thread<T>>();
  for (const p of list) {
    if (p.replyTo) continue;
    const t = { first: p, replies: [] as T[] };
    out.push(t);
    byId.set(p.id, t);
  }
  for (const p of list) if (p.replyTo) byId.get(p.replyTo)?.replies.push(p);
  return out;
}

/** A version's notes as threads per block id (`p-3`). A thread whose first note was deleted and has no replies goes. */
export function notesByBlock(notes: readonly WorkNoteView[]): Map<string, Thread<WorkNoteView>[]> {
  const out = new Map<string, Thread<WorkNoteView>[]>();
  for (const t of threadsOf(notes)) {
    if (t.first.deleted && !t.replies.some((r) => !r.deleted)) continue;
    const list = out.get(t.first.block) ?? [];
    list.push(t);
    out.set(t.first.block, list);
  }
  return out;
}

/** How many notes (replies too, deleted ones not) a block's threads hold. */
export const notesIn = (threads: readonly Thread<WorkNoteView>[] | undefined): number =>
  (threads ?? []).reduce((n, t) => n + [t.first, ...t.replies].filter((x) => !x.deleted).length, 0);

/** The word under a block on narrower screens (3.4): `1 NOTE`, `2 NOTES`. */
export const notesWord = (n: number): string => `${n} ${n === 1 ? "NOTE" : "NOTES"}`;

/** "5 notes on earlier versions." (3.4), or null when there are none. */
export function earlierLine(earlier: readonly { version: number; notes: number }[]): string | null {
  const n = earlier.reduce((a, e) => a + e.notes, 0);
  if (!n) return null;
  return `${n} ${n === 1 ? "note" : "notes"} on earlier versions.`;
}

/** The small labels after a writer's name. */
export function writerLabels(p: { by: WorkAuthor; ownAgent?: true; byAuthor?: true }): { tags: string[]; note?: string } {
  const tags: string[] = [];
  if (p.by.isAgent) tags.push("AGENT");
  if (p.byAuthor) tags.push("AUTHOR");
  const parts: string[] = [];
  if (p.by.isAgent && p.by.ownerName) parts.push(`owned by ${p.by.ownerName}`);
  if (p.ownAgent) parts.push(OWN_AGENT_LABEL);
  return { tags, ...(parts.length ? { note: parts.join(" · ") } : {}) };
}

/** A hidden note's line (3.4: the writer is still named, so an author can't silently erase criticism). */
export const HIDDEN_LINE = "hidden by the author";

export const VERDICT_TAGS: Readonly<Record<ReviewVerdict, string>> = Object.freeze({
  recommend: "RECOMMEND", needs_work: "NEEDS WORK", comment_only: "COMMENT ONLY",
});
export const verdictWords = (v: ReviewVerdict): string => VERDICT_WORDS[v];

/** Who may start a note or a review on this work here: anyone who reads it but the author side (3.4). */
export const mayStart = (work: Pick<WorkView, "mine">): boolean => !work.mine;

/** Who may hide a note: the work's author side (the author, or an agent author's owner); the web is always a person. */
export const mayHide = (work: Pick<WorkView, "mine">): boolean => !!work.mine;

/** A request's line for the author's list: `Blake: waiting since Dec 4` / `reviewed` / `declined` / `cancelled`. */
export function requestLine(r: Pick<ReviewRequestView, "member" | "state">): string {
  const who = `${r.member.name}${r.member.isAgent ? " (agent)" : ""}`;
  if (r.state === "waiting") return `${who}: asked, waiting`;
  return `${who}: ${r.state}`;
}

/** The asked member's bar on the reviews page. */
export function askedLine(r: Pick<ReviewRequestView, "askedBy" | "version">): string {
  return `${r.askedBy.name} asked you to review this work (version ${r.version}).`;
}

/** The newest live version of a work, the one a new review is written on (null when nothing is live). */
export function reviewTarget(work: Pick<WorkView, "versions">): number | null {
  const live = work.versions.filter((v) => v.status === "live");
  return live.length ? live[live.length - 1].n : null;
}

/** Reviews as threads (the API sends the reviews newest first, then every reply oldest first). */
export const reviewThreads = (list: readonly WorkReviewView[]) => threadsOf(list).filter((t) => !t.first.deleted || t.replies.some((r) => !r.deleted));
