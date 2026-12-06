// What: the security review's B-01 (2026-12-06 hotfix): the Markdown block rules (a heading, a fence, a list item, a
// rule, a quote) split a body in time linear in its length, whatever the body holds. The reviewer's 4-line 10,018-char
// body (a heading of 2,500 spaces ending in U+2028) parsed in 14.7 s on ship 36; it must take well under 50 ms. Then a
// fuzz of the hostile shapes (long runs of spaces, tabs, #, backticks, ~, list markers, U+2028/U+2029) on a budget.
// Why: paragraphIds runs on the server (create_work, read_work, a margin note) and the same rules in the browser: one
// slow body froze the whole API process, and stayed in the database to do it again after a restart.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: the block rules moving out of src/markdown-blocks.ts.
import { describe, expect, it } from "vitest";
import { blockPage, paragraphIds } from "../src/index.js";

const time = (f: () => unknown): number => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

/** The reviewer's body: four lines of "# " + 2,500 spaces + U+2028, each followed by a blank line (10,020 chars). */
export const REVIEW_BODY = ("# " + " ".repeat(2500) + " \n\n").repeat(4);

/** Hostile one-line shapes of about `n` characters each; every one ends in a character that makes the old rules fail late. */
export function hostileShapes(n: number): string[] {
  const sp = " ".repeat(n), tab = "\t".repeat(n);
  const ends = [" ", " ", "`", "x"];
  const heads = ["# ", "###### ", "#".repeat(7), "   #\t", "```", "~~~", "````` ", "- ", "* ", "1. ", "123456789) ", "            - ", "> ", "***", "- - -"];
  const out: string[] = [];
  for (const h of heads) for (const e of ends) {
    out.push(h + sp + e, h + tab + e, h + " \t".repeat(n / 2) + e, h + "#".repeat(n) + e, h + " #".repeat(n / 2) + e);
    out.push(h + "`".repeat(n) + e, h + "~".repeat(n) + e, h + " a".repeat(n / 2) + " ".repeat(n) + e, h + "- ".repeat(n / 2) + e);
  }
  out.push("#".repeat(n), "`".repeat(n), "~".repeat(n), "- ".repeat(n / 2), "1.".repeat(n / 2), " ".repeat(n), " ".repeat(n) + " ");
  return out;
}

describe("B-01: the block rules can't backtrack catastrophically", () => {
  it("the reviewer's 10,020-character body splits in well under 50 ms", () => {
    expect(REVIEW_BODY.length).toBe(10_020); // 4 x (# + space + 2,500 spaces + U+2028 + two line ends); the review said 10,018
    paragraphIds("# warm\n\n- up\n\n```\nx\n```"); // the first call pays for compiling, not the rules
    const ms = time(() => paragraphIds(REVIEW_BODY));
    expect(ms, `paragraphIds took ${ms.toFixed(1)} ms`).toBeLessThan(50);
    expect(time(() => blockPage(REVIEW_BODY))).toBeLessThan(50);
  });

  it("48 KB of the reviewer's line (one MCP call's worth) still splits in under 50 ms", () => {
    const body = ("# " + " ".repeat(2500) + " \n\n").repeat(19);
    const ms = time(() => paragraphIds(body));
    expect(ms, `paragraphIds took ${ms.toFixed(1)} ms`).toBeLessThan(50);
  });

  it("every hostile shape, alone, as a following line, and as a list's next line, splits fast", () => {
    for (const line of hostileShapes(10_000)) {
      for (const body of [line, "para\n" + line, "- item\n" + line, "- item\n\n" + line, "> q\n" + line]) {
        const ms = time(() => paragraphIds(body));
        expect(ms, `${JSON.stringify(body.slice(0, 16))}... took ${ms.toFixed(1)} ms`).toBeLessThan(100);
      }
    }
  });

  it("a body at the 200,000-character limit of the worst shape splits in under 250 ms", () => {
    const body = ("# " + " ".repeat(5000) + " \n").repeat(39);
    const ms = time(() => paragraphIds(body));
    expect(ms, `paragraphIds took ${ms.toFixed(1)} ms`).toBeLessThan(250);
  });
});
