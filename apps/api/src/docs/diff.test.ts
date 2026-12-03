// What: PHASE3-SPEC D1a's bounded diff (docs/diff.ts): the 50 ms deadline on 200,000 unlike characters, surrogate pairs
// never split, emoji and ZWJ families kept whole, the 2,000-op fallback to one delete and one insert, an edit far from the
// change keeping its Yjs item ids, and every result equal to the new text in one Yjs transaction.
// Why: this is the one path from a whole new text to Yjs operations; a diff with no deadline could hold the event loop
// for seconds, and a split pair reaches Yjs as U+FFFD.
// How to tell it works: `npm test -w apps/api -- docs/diff`.
// What makes it stale: a change of diff library, DIFF_TIMEOUT_SEC or MAX_DIFF_OPS (docs/diff.ts).
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { applyHunks, diffText, MAX_DIFF_OPS, replaceYText, type Hunk } from "./diff.js";

/** A seeded generator, so a failure can be run again exactly. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function randomText(n: number, seed: number, alphabet = "abcdefghij"): string {
  const r = rng(seed);
  let s = "";
  for (let i = 0; i < n; i++) s += alphabet[Math.floor(r() * alphabet.length)];
  return s;
}

function ydoc(text: string): { doc: Y.Doc; t: Y.Text } {
  const doc = new Y.Doc();
  const t = doc.getText("content");
  t.insert(0, text);
  return { doc, t };
}

/** A line with its ":" and its last letter changed: two separate changes, four ops. */
const twoChanged = (l: string) => `${l.replace(":", ";").slice(0, -2)}Z\n`;

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Every hunk edge sits between whole characters of the old text, and every inserted string is well-formed. */
function wholeEdges(oldText: string, hunks: Hunk[]): boolean {
  for (const h of hunks) {
    const end = h.at + h.del;
    if (h.at > 0 && isHigh(oldText.charCodeAt(h.at - 1))) return false;
    if (end < oldText.length && isLow(oldText.charCodeAt(end))) return false;
    if (/\p{Cs}/u.test(h.ins)) return false;
  }
  return true;
}

describe("D1a bounded diff", () => {
  it("the diff deadline holds on 200,000 unlike characters (bound: 1,000 ms for the diff and 1,500 ms for the whole replace)", () => {
    // The spec measured 51 ms for the diff alone; the bounds here are generous so a busy machine doesn't fail the test,
    // and still far below what diff_main takes on this input with no deadline (it does not finish in seconds).
    const a = randomText(200_000, 1);
    const b = randomText(200_000, 2);
    let t0 = performance.now();
    const d = diffText(a, b);
    const diffMs = performance.now() - t0;
    expect(applyHunks(a, d.hunks)).toBe(b);
    const { doc, t } = ydoc(a);
    let updates = 0;
    doc.on("update", () => updates++);
    t0 = performance.now();
    replaceYText(t, b);
    const replaceMs = performance.now() - t0;
    expect(t.toString()).toBe(b);
    expect(updates).toBe(1); // one Yjs transaction
    expect(diffMs).toBeLessThan(1_000);
    expect(replaceMs).toBeLessThan(1_500);
    console.info(`D1a diff: 200,000 unlike characters, diff ${diffMs.toFixed(0)} ms, whole replace ${replaceMs.toFixed(0)} ms`);
  });

  it("200,000 characters with 50 scattered edits keep everything else (a few hundred ops, not a full replace)", () => {
    const a = randomText(200_000, 3);
    const r = rng(4);
    const chars = [...a];
    for (let i = 0; i < 50; i++) chars[Math.floor(r() * chars.length)] = "Z";
    const b = chars.join("");
    const d = diffText(a, b);
    expect(d.spanned).toBe(false);
    expect(d.ops).toBeLessThanOrEqual(100);
    expect(applyHunks(a, d.hunks)).toBe(b);
  });

  it("a surrogate pair is never split: two emoji sharing a high surrogate", () => {
    const hi = String.fromCharCode(0xd83d);
    const grin = hi + String.fromCharCode(0xde00); // 😀
    const beam = hi + String.fromCharCode(0xde01); // 😁
    const a = `a${grin}b`;
    const b = `a${beam}b`;
    const d = diffText(a, b);
    expect(wholeEdges(a, d.hunks)).toBe(true);
    expect(d.hunks).toEqual([{ at: 1, del: 2, ins: beam }]);
    const { t } = ydoc(a);
    replaceYText(t, b);
    expect(t.toString()).toBe(b);
    expect(t.toString()).not.toContain("�");
  });

  it("a surrogate pair is never split: pairs sharing a low surrogate, and changes on both sides of a pair", () => {
    const x = String.fromCodePoint(0x1f600); // D83D DE00
    const y = String.fromCodePoint(0x1f400); // D83D DC00 (high half shared with x)
    const z = String.fromCodePoint(0x1d600); // D835 DE00 (low half shared with x)
    const cases: [string, string][] = [
      [`${x}${x}${x}`, `${x}${z}${x}`],
      [`q${x}r`, `Q${x}R`],
      [`${x}`, `${y}`],
      [`${x}${y}${z}`, `${z}${y}${x}`],
      [`ab${x}cd`, `ab${z}cd${x}`],
    ];
    for (const [a, b] of cases) {
      const d = diffText(a, b);
      expect(wholeEdges(a, d.hunks), JSON.stringify([a, b])).toBe(true);
      expect(applyHunks(a, d.hunks)).toBe(b);
      const { t } = ydoc(a);
      replaceYText(t, b);
      expect(t.toString()).toBe(b);
    }
  });

  it("a surrogate pair is never split: a seeded walk of 500 random emoji edits", () => {
    const pool = ["a", "b", "😀", "😁", "🐀", "𝘀", "👩‍👩‍👧‍👦", "🇺🇸", "👍🏽", "é", "é"];
    const r = rng(42);
    const pick = () => pool[Math.floor(r() * pool.length)];
    let text = Array.from({ length: 40 }, pick).join("");
    const { t } = ydoc(text);
    for (let round = 0; round < 500; round++) {
      const parts = [...text]; // code points
      const at = Math.floor(r() * (parts.length + 1));
      const cut = Math.floor(r() * 3);
      parts.splice(at, cut, ...Array.from({ length: Math.floor(r() * 3) }, pick));
      const next = parts.join("");
      const d = diffText(text, next);
      expect(wholeEdges(text, d.hunks)).toBe(true);
      replaceYText(t, next);
      expect(t.toString()).toBe(next);
      text = next;
    }
    expect(t.toString()).not.toContain("�");
  });

  it("emoji and ZWJ families survive a replace", () => {
    const family = "👨‍👩‍👧‍👦";
    const a = `Our team ${family} and flags 🇯🇵🇫🇷 and skin tones 👋🏿👋🏻`;
    const b = `Our team ${"👩‍👩‍👧‍👦"} and flags 🇫🇷🇯🇵 and skin tones 👋🏻👋🏿!`;
    const { t } = ydoc(a);
    replaceYText(t, b);
    expect(t.toString()).toBe(b);
    const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
    expect([...seg.segment(t.toString())].map((s) => s.segment)).toEqual([...seg.segment(b)].map((s) => s.segment));
  });

  it("over 2,000 ops is applied as one delete and one insert of the changed span", () => {
    // 1,100 lines with two characters changed in every other line (from the second): 550 changed lines, 2,200 ops.
    // The diff runs with no deadline here (timeoutSec 0, a test-only switch) so it finishes with its fine-grained answer
    // on any machine: with the app's 50 ms deadline a slow or busy machine gets a coarser answer, which is correct but
    // says nothing about the fallback. The fallback itself is the same code either way.
    const lines = Array.from({ length: 1_100 }, (_, i) => `line ${i}: ${randomText(20, 100 + i)}\n`);
    const a = lines.join("");
    const b = lines.map((l, i) => (i % 2 === 1 ? twoChanged(l) : l)).join("");
    const d = diffText(a, b, { timeoutSec: 0 });
    expect(d.ops).toBe(2_200);
    expect(d.spanned).toBe(true);
    expect(d.hunks).toHaveLength(1);
    expect(d.hunks[0].at).toBe(lines[0].length + lines[1].indexOf(":")); // the unchanged first line and a half is kept
    expect(applyHunks(a, d.hunks)).toBe(b);
    const { doc, t } = ydoc(a);
    const keep = Y.createRelativePositionFromTypeIndex(t, 1); // inside the kept prefix
    let updates = 0;
    doc.on("update", () => updates++);
    replaceYText(t, b, { timeoutSec: 0 });
    expect(t.toString()).toBe(b);
    expect(updates).toBe(1);
    expect(Y.createAbsolutePositionFromRelativePosition(keep, doc)?.index).toBe(1);
  });

  it("2,000 ops or fewer is applied as the diff itself", () => {
    const lines = Array.from({ length: 1_100 }, (_, i) => `line ${i}: ${randomText(20, 100 + i)}\n`);
    const a = lines.join("");
    const b = lines.map((l, i) => (i % 4 === 1 ? twoChanged(l) : l)).join(""); // 275 changed lines, 1,100 ops
    const d = diffText(a, b, { timeoutSec: 0 });
    expect(applyHunks(a, d.hunks)).toBe(b);
    expect(d.ops).toBe(1_100);
    expect(d.spanned).toBe(false);
    expect(d.hunks.length).toBeGreaterThan(1);
  });

  it("an edit far from the change keeps its Yjs item ids", () => {
    const a = randomText(200_000, 7);
    const b = `${a.slice(0, 150_000)}CHANGED${a.slice(150_010)}`;
    const { doc, t } = ydoc(a);
    // Another client's edit near the start, merged in: its item must survive the replace untouched.
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    other.getText("content").insert(100, "HELLO");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)));
    const withHello = t.toString();
    const target = `${withHello.slice(0, 150_005)}CHANGED${withHello.slice(150_015)}`;
    expect(target.length).toBe(b.length + 5);
    const marks = [0, 50, 100, 102, 104, 120_000].map((i) => ({ i, rel: Y.createRelativePositionFromTypeIndex(t, i) }));
    const idsBefore = marks.map((m) => JSON.stringify(m.rel.item));
    replaceYText(t, target);
    expect(t.toString()).toBe(target);
    for (const m of marks) expect(Y.createAbsolutePositionFromRelativePosition(m.rel, doc)?.index).toBe(m.i);
    expect(marks.map((m) => JSON.stringify(m.rel.item))).toEqual(idsBefore);
    // and the other client's insert is still its own item (client id), not re-made by the replace
    const helloAt = Y.createRelativePositionFromTypeIndex(t, 101);
    expect(helloAt.item?.client).toBe(other.clientID);
  });

  it("equal texts give no hunks and no Yjs update", () => {
    const { doc, t } = ydoc("same");
    let updates = 0;
    doc.on("update", () => updates++);
    expect(replaceYText(t, "same").hunks).toEqual([]);
    expect(updates).toBe(0);
  });
});
