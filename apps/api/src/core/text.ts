// What: the text rules every write path shares: which strings may enter at all (no NUL, no lone surrogate), when a
// message is "empty" though it has characters in it (invisible-only), and how stored text is shortened (cutText).
// Why: the 2026-12-01 test crew (docs/testlab/2026-12-01-run1.json, bugs 5, 6, 14, 17) found a NUL or a half emoji
// reaching Postgres as a 500, a 140-char excerpt cut through a surrogate pair, and zero-width-only messages
// accepted while "   " was refused. One file so the edge hook (core/edge.ts), chat and notifications agree.
// Works when: core/edge.test.ts and chat/text-rules.test.ts pass. Stale when: a new place truncates user text
// without cutText, or Phase 2 adds name normalisation (then names likely want isBlankText too).

import { containsAgentKey, isBlankText } from "@commons/shared";
import { HttpError } from "../errors.js";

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

/** refuseText's answer for text shaped like an agent key (Phase 2's key-shape check, worded for any field). */
export const KEY_IN_TEXT = "Text can't carry an agent key. Take it out and try again.";

/**
 * PHASE3-SPEC's one text rule for every Phase 3 text field (board and column names, card titles and bodies, comments,
 * doc and canvas text, reasons, appeals): text Postgres can't store (unstorable: a NUL, a lone surrogate) and text
 * shaped like an agent key are 400, each in its own words. One call, so no field forgets half of it. First used by
 * B1's hide reason (chat/system-lines.ts); B3a's fields call it too. Lengths stay with each field's own rule.
 */
export function refuseText(s: string): void {
  const why = unstorable(s);
  if (why) throw new HttpError(400, why);
  if (containsAgentKey(s)) throw new HttpError(400, KEY_IN_TEXT);
}

/**
 * A reason a mod types (B1's hide reason; MOD-CONTROLS-SPEC's sanction reason and lift note): `min`..`max` UTF-16 units
 * after trimming, something visible, then refuseText (storable, not shaped like a key). Anything else, a non-string
 * included, is 400 in the field's own `sentence`; refuseText's failures keep refuseText's words. Returns the trimmed text.
 * Moved here from chat/system-lines.ts (MC section 3) so every reason field shares one rule.
 */
export function reasonText(raw: unknown, min: number, max: number, sentence: string): string {
  if (typeof raw !== "string") throw new HttpError(400, sentence);
  const reason = raw.trim();
  if (reason.length < min || reason.length > max || isBlankText(reason)) throw new HttpError(400, sentence);
  refuseText(reason);
  return reason;
}
