// What: the bounded diff (PHASE3-SPEC D1a), the one path from "old text, new text" to Yjs operations. Every whole-text
// write goes through it: D1b's PUT /docs/:id/text, D4b's replace_doc, D4a's version restore and the narrowing in
// `edits`. diff-match-patch's diff_main runs with a 50 ms deadline (Diff_Timeout = 0.05); its answer is turned into
// hunks (a place in the old text, how many units to delete there, what to insert), each hunk's edges are moved off
// surrogate pairs, and the hunks are applied to the Y.Text in ONE Yjs transaction, last hunk first so earlier places
// stay true. A diff of more than 2,000 operations (an operation is one delete or one insert) is applied as one delete
// and one insert of the changed span instead.
// Why: a person or an agent who sends a whole new text should not wipe every character's identity (a collaborator's
// cursor and their unsent edits hang on those ids), and no request may hold the event loop on a diff: diff_main past its
// deadline returns a coarser diff that is still correct. A surrogate pair split between a kept and a changed part would
// reach Yjs as half a character, which Yjs replaces with U+FFFD. fast-diff is not used: it has no deadline (measured for
// the spec at 380 ms on 5,000 unlike characters).
// How to tell it works: docs/diff.test.ts (the deadline on 200,000 unlike characters, a surrogate pair never split,
// emoji and ZWJ families, the 2,000-op fallback, an edit far from the change keeping its item ids, the result always
// equal to the new text).
// What makes it stale: a second root type in a doc (K1a's canvas keeps its own), a change of diff library, or Yjs
// changing how it counts positions (UTF-16 units today, as JavaScript strings do).
import DiffMatchPatch from "diff-match-patch";
import type * as Y from "yjs";

/** diff_main's deadline in seconds (diff-match-patch's unit). */
export const DIFF_TIMEOUT_SEC = 0.05;
/** Above this many operations (deletes plus inserts) a diff is applied as one delete and one insert of the changed span. */
export const MAX_DIFF_OPS = 2_000;

/** One change: at `at` in the old text, delete `del` UTF-16 units, then insert `ins`. */
export interface Hunk { at: number; del: number; ins: string }

export interface TextDiff {
  /** The hunks in order, each starting and ending on a whole character in both texts. Empty when the texts are equal. */
  hunks: Hunk[];
  /** Deletes plus inserts the hunks stand for, before any fallback. */
  ops: number;
  /** True when ops was over MAX_DIFF_OPS and the hunks were folded into one. */
  spanned: boolean;
}

const dmp = new DiffMatchPatch();
dmp.Diff_Timeout = DIFF_TIMEOUT_SEC;

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * The bounded diff of two texts as hunks. Both texts must be well-formed UTF-16 (callers refuse a lone surrogate first:
 * core/text.ts unstorable); then a hunk edge inside a pair is always inside the same pair in both texts, and moving it
 * one unit out makes both sides whole.
 */
export function diffText(oldText: string, newText: string, opts: { timeoutSec?: number } = {}): TextDiff {
  if (oldText === newText) return { hunks: [], ops: 0, spanned: false };
  // `timeoutSec` is for tests only (the 2,000-op fallback needs a diff that finishes, whatever the machine's speed);
  // every caller in the app takes DIFF_TIMEOUT_SEC.
  const timeout = opts.timeoutSec ?? DIFF_TIMEOUT_SEC;
  // Real elapsed time on purpose, not the app clock (core/clock.ts): this bounds how long the event loop is held.
  const deadline = timeout > 0 ? Date.now() + timeout * 1000 : Number.MAX_VALUE;
  const diffs = dmp.diff_main(oldText, newText, true, deadline);
  let ops = 0;
  const raw: Hunk[] = [];
  let at = 0; // place in the old text
  let open: Hunk | null = null;
  for (const [kind, s] of diffs) {
    if (kind === 0) {
      if (open) { raw.push(open); open = null; }
      at += s.length;
      continue;
    }
    ops++;
    if (!open) open = { at, del: 0, ins: "" };
    if (kind < 0) { open.del += s.length; at += s.length; } else open.ins += s;
  }
  if (open) raw.push(open);

  // Move each hunk's edges off surrogate pairs. Before the hunk sits kept text; if its last unit is a high surrogate, the
  // pair's low half is the first unit of both the deleted and the inserted part, so take the high half into the hunk.
  // After the hunk, a low surrogate in the old text means the hunk ended inside a pair: take that low half in too.
  const fixed: Hunk[] = [];
  for (const h0 of raw) {
    const h = { ...h0 };
    while (h.at > 0 && isHigh(oldText.charCodeAt(h.at - 1))) {
      h.ins = oldText[h.at - 1] + h.ins;
      h.at--;
      h.del++;
    }
    while (h.at + h.del < oldText.length && isLow(oldText.charCodeAt(h.at + h.del))) {
      h.ins += oldText[h.at + h.del];
      h.del++;
    }
    const prev = fixed[fixed.length - 1];
    if (prev && prev.at + prev.del >= h.at) {
      // Widening met the previous hunk: one hunk now. The kept units between them (none, or the pair half moved above)
      // are already inside one of the two, so the old span is simply from prev.at to h's end.
      const gap = oldText.slice(prev.at + prev.del, h.at);
      prev.ins += gap + h.ins;
      prev.del = h.at + h.del - prev.at;
    } else fixed.push(h);
  }
  // Drop hunks that the widening made into no change (the same pair deleted and put back).
  const hunks = fixed.filter((h) => oldText.slice(h.at, h.at + h.del) !== h.ins);

  if (ops > MAX_DIFF_OPS && hunks.length > 1) {
    const first = hunks[0];
    const last = hunks[hunks.length - 1];
    const end = last.at + last.del; // end of the changed span in the old text
    const tail = oldText.length - end; // kept units after it, the same in both texts
    const ins = newText.slice(first.at, newText.length - tail);
    return { hunks: [{ at: first.at, del: end - first.at, ins }], ops, spanned: true };
  }
  return { hunks, ops, spanned: false };
}

/** The text the hunks make from `oldText` (a check, and what tests compare). */
export function applyHunks(oldText: string, hunks: readonly Hunk[]): string {
  let out = "";
  let from = 0;
  for (const h of hunks) {
    out += oldText.slice(from, h.at) + h.ins;
    from = h.at + h.del;
  }
  return out + oldText.slice(from);
}

/**
 * Make `ytext` read `newText` through the bounded diff, in one Yjs transaction on its doc. Returns the diff it used.
 * If the hunks would not give `newText` (they always should), the whole text is replaced in the same transaction, so
 * the result is right whatever the diff did.
 */
export function replaceYText(ytext: Y.Text, newText: string, opts: { timeoutSec?: number } = {}): TextDiff {
  const oldText = ytext.toString();
  const diff = diffText(oldText, newText, opts);
  if (!diff.hunks.length) return diff;
  const safe = applyHunks(oldText, diff.hunks) === newText;
  const doc = ytext.doc;
  if (!doc) throw new Error("replaceYText: the Y.Text is not in a Y.Doc");
  doc.transact(() => {
    if (!safe) {
      ytext.delete(0, ytext.length);
      ytext.insert(0, newText);
      return;
    }
    for (let i = diff.hunks.length - 1; i >= 0; i--) {
      const h = diff.hunks[i];
      if (h.del) ytext.delete(h.at, h.del);
      if (h.ins) ytext.insert(h.at, h.ins);
    }
  });
  return diff;
}
