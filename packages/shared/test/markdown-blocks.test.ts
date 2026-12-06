// What: src/markdown-blocks.ts gives the old block expressions' answers exactly (B-01, 2026-12-06): every rule is checked
// against the regular expression it replaced, on a hand corpus and on 200,000 random short lines over the characters
// the rules care about (spaces, tabs, #, `, ~, -, *, +, _, >, digits, . and ), U+2028, U+2029, letters).
// Why: the scans replaced backtracking expressions for speed; no body may split or render differently for it.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a rule changing on purpose (then change it here too, and say so in the change).
import { describe, expect, it } from "vitest";
import { mdBlank, mdFenceCloses, mdFenceOpen, mdHeading, mdItem, mdQuote, mdRule } from "../src/index.js";

// The expressions as they stood at int-35 (packages/shared/src/library.ts, apps/web/src/components/markdown.ts).
const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t#]*$/;
const RULE = /^ {0,3}((?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( {0,12})([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const BLANK = /^[ \t]*$/;
const close = (mark: string) => new RegExp(`^ {0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`);

const MARKS = ["```", "````", "~~~", "~~~~~"];
const CLOSES = MARKS.map(close);

/** The rules where the scans and the expressions disagree on `line` (none, when they agree). */
function differ(line: string): string[] {
  const bad: string[] = [];
  const j = JSON.stringify;
  const f = FENCE.exec(line);
  if (j(mdFenceOpen(line)) !== j(f ? { mark: f[1], info: f[2] } : null)) bad.push("fence");
  MARKS.forEach((mark, k) => { if (mdFenceCloses(line, mark) !== CLOSES[k].test(line)) bad.push(`close ${mark}`); });
  const h = HEADING.exec(line);
  if (j(mdHeading(line)) !== j(h ? { level: h[1].length, text: h[2] ?? "" } : null)) bad.push("heading");
  if (mdRule(line) !== RULE.test(line)) bad.push("rule");
  const q = QUOTE.exec(line);
  if (mdQuote(line) !== (q ? q[1] : null)) bad.push("quote");
  const it = ITEM.exec(line);
  if (j(mdItem(line)) !== j(it ? { indent: it[1].length, marker: it[2], ordered: /\d/.test(it[2]), text: it[3] } : null)) bad.push("item");
  if (mdBlank(line) !== BLANK.test(line)) bad.push("blank");
  return bad;
}

const same = (line: string): void => expect(differ(line), JSON.stringify(line)).toEqual([]);

const CORPUS = [
  "", " ", "\t", "   ", "    ", "# a", "#a", "## a ##", "# C#", "#", "######", "#######", "####### ", "####### x", "#\tx\t#",
  "   # x", "    # x", "# x ", "# ", "#  ", "####### #", "##### \t ", "# a # b #", "```", "```js", "``` js extra",
  "````", "``", "```js`", "~~~", "~~~ py `x`", "~~~~~", "   ```", "    ```", "``` ", "```  x ", "``` \t ", "```` `",
  "***", "* * *", "- - -", "___", "**", "*-*", "  ***  ", "    ***", "*** ", "--- x", "> q", ">q", ">  q", "   > q", "    > q",
  "> q ", ">", "- a", "-a", "-", "- ", "-\ta", "* a", "+ a", "1. a", "1) a", "1.a", "123456789. a", "1234567890. a",
  "            - a", "             - a", "\t- a", "- a ", "-  \t a", "-  ", "12. x", "0) x", "a", "plain text", " ",
];

describe("the block scans answer as the old expressions did", () => {
  it("on the hand corpus", () => {
    for (const line of CORPUS) same(line);
  });

  it("on 200,000 random short lines", () => {
    const alphabet = [" ", " ", " ", "\t", "#", "#", "`", "`", "~", "~", "-", "*", "+", "_", ">", "1", "9", ".", ")", "a", "x", " ", " ", " "];
    let seed = 0x2b01;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const wrong: string[] = [];
    for (let k = 0; k < 200_000 && wrong.length < 5; k++) {
      const len = rand(14);
      let line = "";
      for (let j = 0; j < len; j++) line += alphabet[rand(alphabet.length)];
      const bad = differ(line);
      if (bad.length) wrong.push(`${JSON.stringify(line)}: ${bad.join(", ")}`);
    }
    expect(wrong).toEqual([]);
  });
});
