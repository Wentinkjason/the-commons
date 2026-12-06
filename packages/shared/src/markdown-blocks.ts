// What: the Markdown block rules, one copy, read by the Library's splitter (library.ts paragraphBlocks, on the API and in
// the browser) and the web preview (apps/web/src/components/markdown.ts): whether a line opens or closes a fenced code
// block, is an ATX heading, a rule, a quote or a list item, or is blank, and the parts each one carries.
// Why: the security review's B-01 (2026-12-06). These were regular expressions (HEADING's lazy optional group before an
// overlapping trailing [ \t#]*, FENCE's \s* then [^`]*, ITEM's [ \t]+ then .*) that backtracked cubically or
// quadratically on a long run of spaces ending in a character they can't take (U+2028): one 10,018-character body took
// 14.7 s and froze the API process. Each rule is now a single left-to-right scan of the line, so a body splits in time
// linear in its length. The answers are the old expressions' answers exactly, for every line (U+2028 and U+2029, which
// the old `.` would not take, still end a heading, quote or item the way they did), so no body renders differently;
// test/markdown-blocks.test.ts holds the old expressions and compares them line by line on a corpus.
// How to tell it works: `npm test -w packages/shared` (markdown-blocks: same answers; markdown-redos: the time budgets).
// What makes it stale: a new block kind, or the preview moving to markdown-it (then this goes with it).

const isSpaceTab = (c: string | undefined): boolean => c === " " || c === "\t";
/** U+2028 / U+2029: the line ends a JavaScript `.` would not take, so the old `(.*)$` rules failed on them. */
const hasLineSep = (s: string): boolean => s.includes(" ") || s.includes(" ");

/** Up to three leading spaces (the rules' ` {0,3}`): the index of the first other character. */
function lead3(line: string): number {
  let p = 0;
  while (p < 3 && line.charCodeAt(p) === 32) p++;
  return p;
}

/** The end of the run of `c` starting at `from`. */
function runEnd(line: string, c: string, from: number): number {
  let q = from;
  while (line[q] === c) q++;
  return q;
}

/** A blank line: spaces and tabs only (`/^[ \t]*$/`). */
export function mdBlank(line: string): boolean {
  for (let i = 0; i < line.length; i++) if (!isSpaceTab(line[i])) return false;
  return true;
}

/** An opening code fence (`/^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/`): its mark and its info word, or null. */
export function mdFenceOpen(line: string): { mark: string; info: string } | null {
  const p = lead3(line);
  const c = line[p];
  if (c !== "`" && c !== "~") return null;
  const q = runEnd(line, c, p);
  if (q - p < 3) return null;
  const rest = line.slice(q);
  if (rest.includes("`")) return null;
  const word = rest.trimStart(); // \s and trim's white space are the same set
  let e = 0;
  while (e < word.length && word[e].trim() !== "") e++;
  return { mark: line.slice(p, q), info: word.slice(0, e) };
}

/** Whether `line` closes a fence opened with `mark` (`^ {0,3}` + mark's character at least as many times + `\s*$`). */
export function mdFenceCloses(line: string, mark: string): boolean {
  const p = lead3(line);
  const c = mark[0];
  if (line[p] !== c) return false;
  const q = runEnd(line, c, p);
  return q - p >= mark.length && line.slice(q).trim() === "";
}

/**
 * An ATX heading (`/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t#]*$/`): its level and its text (the text with the spaces and
 * tabs after the #s and any run of spaces, tabs and #s at its end taken off), or null.
 */
export function mdHeading(line: string): { level: number; text: string } | null {
  const p = lead3(line);
  if (line[p] !== "#") return null;
  const q = runEnd(line, "#", p);
  const hashes = q - p;
  const rest = line.slice(q);
  if (hashes <= 6 && (rest === "" || isSpaceTab(rest[0]))) {
    if (hasLineSep(rest)) return null;
    let s = 0;
    while (s < rest.length && isSpaceTab(rest[s])) s++;
    let e = rest.length;
    while (e > s && (isSpaceTab(rest[e - 1]) || rest[e - 1] === "#")) e--;
    return { level: hashes, text: rest.slice(s, e) };
  }
  // Seven or more #s, then only spaces, tabs and #s: the old rule read it as an empty level-6 heading.
  for (let i = 0; i < rest.length; i++) if (!isSpaceTab(rest[i]) && rest[i] !== "#") return null;
  return hashes > 6 ? { level: 6, text: "" } : null;
}

/** A rule (`/^ {0,3}((?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/`). */
export function mdRule(line: string): boolean {
  const p = lead3(line);
  const c = line[p];
  if (c !== "*" && c !== "-" && c !== "_") return false;
  let count = 0;
  for (let i = p; i < line.length; i++) {
    if (line[i] === c) count++;
    else if (!isSpaceTab(line[i])) return false;
  }
  return count >= 3;
}

/** A quote line (`/^ {0,3}> ?(.*)$/`): the text after the > and one space, or null. */
export function mdQuote(line: string): string | null {
  const p = lead3(line);
  if (line[p] !== ">") return null;
  const rest = line.slice(p + 1);
  if (hasLineSep(rest)) return null;
  return rest[0] === " " ? rest.slice(1) : rest;
}

/**
 * A list item (`/^( {0,12})([-*+]|\d{1,9}[.)])[ \t]+(.*)$/`): its indent (in spaces), its marker, whether it is
 * numbered, and its text (after the spaces and tabs that follow the marker), or null.
 */
export function mdItem(line: string): { indent: number; marker: string; ordered: boolean; text: string } | null {
  let s = 0;
  while (s < line.length && line.charCodeAt(s) === 32) s++;
  if (s > 12) return null;
  const c = line[s];
  let m: number;
  if (c === "-" || c === "*" || c === "+") m = s + 1;
  else {
    let d = s;
    while (d < line.length && line.charCodeAt(d) >= 48 && line.charCodeAt(d) <= 57) d++;
    if (d === s || d - s > 9 || (line[d] !== "." && line[d] !== ")")) return null;
    m = d + 1;
  }
  if (!isSpaceTab(line[m])) return null;
  const rest = line.slice(m);
  if (hasLineSep(rest)) return null;
  let t = 0;
  while (t < rest.length && isSpaceTab(rest[t])) t++;
  return { indent: s, marker: line.slice(s, m), ordered: m - s > 1, text: rest.slice(t) };
}

/** Whether `line` starts a block that ends a paragraph (or a list item's lazy lines): a fence, heading, rule or quote. */
export const mdBreaksText = (line: string): boolean =>
  mdFenceOpen(line) !== null || mdHeading(line) !== null || mdRule(line) || mdQuote(line) !== null;
