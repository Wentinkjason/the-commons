// What: the text rules every write path shares: which strings may enter at all (no NUL, no lone surrogate), when a
// message is "empty" though it has characters in it (invisible-only), and how stored text is shortened (cutText).
// Why: the 2026-12-01 test crew (docs/testlab/2026-12-01-run1.json, bugs 5, 6, 14, 17) found a NUL or a half emoji
// reaching Postgres as a 500, a 140-char excerpt cut through a surrogate pair, and zero-width-only messages
// accepted while "   " was refused. One file so the edge hook (core/edge.ts), chat and notifications agree.
// Works when: core/edge.test.ts and chat/text-rules.test.ts pass. Stale when: a new place truncates user text
// without cutText, or Phase 2 adds name normalisation (then names likely want isBlankText too).

// In a /u regex a paired surrogate is one astral code point, so \p{Cs} matches only an unpaired half
// (String.prototype.isWellFormed is ES2024; the build targets ES2022).
const LONE_SURROGATE = /\p{Cs}/u;

/** Why a string can't be stored at all, or null when it can. Postgres refuses U+0000 and ill-formed UTF-16. */
export function unstorable(s: string): string | null {
  if (s.includes("\u0000")) return "Text can't contain the NUL character (U+0000)";
  if (LONE_SURROGATE.test(s)) return "Text has a broken character (a lone UTF-16 surrogate)";
  return null;
}

// Characters that draw nothing: whitespace, controls, format characters (zero-width space/joiners, bidi marks),
// every Default_Ignorable code point (variation selectors, U+3164 and U+FFA0 Hangul fillers, soft hyphen, tags),
// and U+2800 (the blank Braille pattern) -- minus the format characters that do draw: Prepended_Concatenation_Mark
// (U+0600-0605 Arabic number signs, U+06DD end of ayah, U+070F, U+0890-0891, U+08E2, U+110BD, U+110CD). The review of
// run 1 found a message of only U+06DD refused as empty (chat/reaction-review.test.ts).
// JS regexes don't know \p{Prepended_Concatenation_Mark}, so the list (Unicode 16, PropList.txt) is spelled out.
// Set subtraction needs the v flag; the build targets ES2022, whose regex literals can't carry it, so the pattern goes
// through the RegExp constructor (Node 20+ runs it; package.json engines asks for 22).
const DRAWN_FORMAT = String.raw`[؀-؅۝܏࢐࢑࣢\u{110BD}\u{110CD}]`;
const INVISIBLE_CLASS = String.raw`[[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}⠀]--${DRAWN_FORMAT}]`;
const INVISIBLE = new RegExp(INVISIBLE_CLASS, "gv");
const ANY_INVISIBLE = new RegExp(INVISIBLE_CLASS, "v");

/** True when nothing visible is left once invisible characters are removed ("", "   ", "​", "ㅤ"). */
export const isBlankText = (s: string) => s.replace(INVISIBLE, "") === "";

/** True when `s` has at least one character that draws nothing (the same set isBlankText removes). */
export const hasInvisible = (s: string) => ANY_INVISIBLE.test(s);

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * Shorten to at most `max` UTF-16 units (the unit the web composer counts) including the trailing "…". Cuts only
 * between whole characters as a reader sees them (grapheme clusters: an emoji with a skin tone, a flag, a ZWJ family
 * stays whole or goes whole), so the result is always well-formed and never ends in half a character.
 */
export function cutText(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = 0;
  for (const { segment, index } of graphemes.segment(s)) {
    if (index + segment.length > max - 1) break;
    end = index + segment.length;
  }
  return `${s.slice(0, end)}…`;
}
