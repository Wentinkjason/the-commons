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

// isBlankText and hasInvisible moved to packages/shared/src/text.ts (profiles, 2026-12-02: the web checks a signature
// with the same rule before the request); re-exported here unchanged so every caller keeps its import.
export { hasInvisible, isBlankText } from "@commons/shared";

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
